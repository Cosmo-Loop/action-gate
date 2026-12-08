// @cosmo-loop/action-gate core (guard) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Fat-finger engine — learns input patterns and scores anomalous inputs. Deterministic, no LLM, no GPU.
 *  Learning = per-field value distributions (numeric percentiles / categorical value sets).
 *  Scoring = anchored on the observed distribution, not on fixed constants.
 *
 * Design rationale — a redesign forced by a production incident. Read before changing anything here.
 *  [Incident] This engine was promoted to enforce mode on a live write path, and the next day it blocked
 *         real users: a legitimate location code was scored HIGH. The old rule was
 *         `prof.distinct <= 10 ? HIGH : MEDIUM`, i.e. "the sample showed only 9 distinct values, so this
 *         field is a closed set of 9". The real domain was an open set of more than 160 values over six
 *         months, and the tenth code was judged a typo.
 *  [Root cause] Observation cannot prove a set is complete. However large the sample, it cannot tell
 *         a value that is merely unseen and a value that does not exist — a limit in principle, not a tuning
 *         problem. (The adapter's `n>=200 && n/distinct>=20` safety net passed comfortably at ~1000 rows /
 *         9 values = 110; the more samples, the more confident it was that it had "seen everything", which
 *         made the false positive worse.) "Zero HIGH in replay" was no evidence of safety either: a new
 *         value is by construction absent from the training set, and blocking happens exactly on new values.
 *  [Principle] The first principle of ActionGate (models and inference propose; the deterministic gate has
 *         authority), applied to the guard:
 *         ▸ On **categorical fields**, a verdict derived from observation goes **no higher than suspicion
 *           (MEDIUM)** — never to blocking (HIGH). (Numeric fields differ: a value whose magnitude is 10x or
 *           more beyond anything observed keeps HIGH as a digit-count fat-finger, provided the profile has at
 *           least `minNumericSamples` observations and a non-zero scale. That exception is the engine's
 *           reason to exist, and the open-set regression test protects it. A numeric-looking *code* field —
 *           warehouse 10/20/30, a serial — must be declared in identifierFields, or a new code can block.)
 *         ▸ Blocking (HIGH) comes **only from declarations (GuardPolicy)**. Violating a declared closed set
 *           is a membership test, not an inference, so it is deterministic and carries authority.
 *         ▸ Inference is used **only to lower** severity (fail-open), never to raise it.
 *  [Side fixes] (1) Monotonically increasing identifiers (order numbers, date stamps) necessarily exceed the
 *         "observed maximum" every day and were a constant source of warnings → exempt by declaration
 *         (identifierFields). An earlier inference that demoted all-unique large numbers on its own was
 *         removed: unique large amounts look exactly like serials, and a writer could manufacture the
 *         uniqueness with in-range writes to switch the 10x rule off. Only a declaration demotes.
 *         (2) `reasons` was in field order, so a consumer that built its message from `reasons[0]` showed
 *         the LOW identifier instead of the HIGH field, and neither users nor developers could trace the
 *         cause → the core now sorts by severity (descending) and provides `top` (the deciding reason).
 ******************************************************************************/
/** A guard level by name, in rising order of severity. */
export type GuardLevel = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';
/** Level name → number (`NONE` 0 · `LOW` 1 · `MEDIUM` 2 · `HIGH` 3), for comparing severities. Frozen. */
export const LEVELS: Readonly<Record<GuardLevel, number>> = Object.freeze({ NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3 });
const NAME: readonly GuardLevel[] = ['NONE', 'LOW', 'MEDIUM', 'HIGH'];

// One numeric reading for learning and scoring alike. If learning and scoring disagreed on what a number is,
//  a writer could submit values the scorer accepts as numbers but the learner counts as text ("7 ") and flip the
//  profile to categorical, which caps every verdict at MEDIUM.
const NUM_RE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
/** @internal — the one numeric reading shared by learning, scoring and label feedback: a number (NaN excluded), or a string in
 *  decimal or exponent notation; anything else is null. */
export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isNaN(v) ? null : v;
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return NUM_RE.test(t) ? Number(t) : null;
}
const digits = (n: number) => String(Math.trunc(Math.abs(n))).length;

/** Absent values (null, undefined, '') say nothing about a field's domain — whether a field is required is the input
 *  spec's concern, not the guard's — so they are neither learned nor scored. */
const isAbsent = (v: unknown) => v === null || v === undefined || v === '';
const isScalar = (v: unknown) => v === null || (typeof v !== 'object' && typeof v !== 'function');

// Echoed input is clipped: a reason travels to the caller, the audit and the model.
const ECHO_MAX = 64;
const show = (v: unknown) => { const s = String(v); return s.length > ECHO_MAX ? `${s.slice(0, ECHO_MAX)}…` : s; };

/** One executed action as the guard learns from it. */
export interface GuardEvent {
  /** The action (handler name). */
  key: string;
  /** The input it ran with: field name → value. Nested objects and arrays are walked (`a.b`, `a[]`). */
  fields: Record<string, unknown>;
}
/** What was observed of a numeric field (at least 90 % of its values read as numbers). */
export interface NumericProfile {
  /** The discriminant. */
  kind: 'numeric';
  /** Number of observations. */
  n: number;
  /** Number of distinct values. */
  distinct: number;
  /** Smallest observed value. */
  min: number;
  /** Largest observed value. */
  max: number;
  /** The 50th percentile of the observed values. */
  median: number;
  /** The 90th percentile. */
  p90: number;
  /** The 95th percentile. */
  p95: number;
  /** The 99th percentile: a value up to it scores NONE. */
  p99: number;
}
/** What was observed of any other field. */
export interface CategoricalProfile {
  /** The discriminant. */
  kind: 'categorical';
  /** Number of observations. */
  n: number;
  /** Number of distinct values. */
  distinct: number;
  /** The observed values as strings, or null when there are more than 5000 distinct ones (free text, identifiers): membership
   *  then says nothing and the set is not kept. */
  values: Set<string> | null;
  /** The most frequent value. */
  top: string;
}
/** The learned profile of one field. */
export type FieldProfile = NumericProfile | CategoricalProfile;
/** Learned profiles: action → field path → profile. The objects have no prototype, so a field named `constructor` is an
 *  ordinary key; look entries up as own properties. */
export type Profiles = Record<string, Record<string, FieldProfile>>;

/**
 * Guard policy = facts the domain **declares**. Injected by the adapter.
 *  It is the one kind of information observation can never yield: "this set is closed" / "this field is an identifier".
 *  Without a declaration a field is treated as an open set / a quantity: categorical fields are never blocked, and
 *  a numeric field blocks only on a value whose magnitude is ≥ 10× anything observed (over at least
 *  `minNumericSamples` observations). A numeric-looking code field must therefore be declared in identifierFields.
 *  Nested inputs are walked: an object field `a` with key `b` is the path `a.b`, array elements are `a[]`,
 *  so a declaration for line items reads `'KEY.items[].qty'`.
 */
export interface GuardPolicy {
  /** Closed-set declarations: `'KEY.FIELD'` → the complete list of allowed values (compared as strings). Only declared fields get HIGH on an unknown value.
   *  A plain object whose values are arrays; any other shape (a list of names, a string, a Set, null) is refused when the policy is checked. */
  closedDomains?: Record<string, readonly (string | number | boolean)[]>;
  /** Identifier / serial-number declarations: `'KEY.FIELD'`. Monotonic growth is normal, so they are exempt from the numeric magnitude check.
   *  An array of strings; any other value (a lone string, a Set) is refused when the policy is checked. */
  identifierFields?: readonly string[];
  /** Observations a numeric profile needs before a magnitude outlier may be HIGH: a positive integer. Default 20; below it the
   *  verdict caps at MEDIUM. */
  minNumericSamples?: number;
}

const POLICY_KEYS: ReadonlySet<string> = new Set(['closedDomains', 'identifierFields', 'minNumericSamples']);
const isPlainObject = (o: unknown): o is Record<string, unknown> => {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return false;
  const proto = Object.getPrototypeOf(o);
  return proto === Object.prototype || proto === null;
};
const shapeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'an array' : v instanceof Set ? 'a Set' : typeof v === 'object' ? 'an object' : `a ${typeof v}`);

/** @internal — refuse a guard policy that does not have the shape `GuardPolicy` declares, with a TypeError naming the first part
 *  that does not, and return a frozen copy of what was checked. A policy is the host's statement of what blocks and what is
 *  exempt: read loosely, a mistyped declaration would switch itself off without a word (a closed set given as a string or a
 *  list of names, an identifier list given as one string that matches by substring, a misspelt key). Every part is read once,
 *  and the caller uses the copy only, so a getter cannot answer the check one way and the guard another. `undefined` and
 *  `null` mean "no policy" (an empty copy). Linear in the size of the policy. */
export function checkGuardPolicy(policy: unknown): Readonly<GuardPolicy> {
  if (policy === undefined || policy === null) return EMPTY_POLICY;
  const refuse = (what: string): never => { throw new TypeError(`guard policy: ${what}`); };
  if (!isPlainObject(policy)) refuse(`must be a plain object { closedDomains?, identifierFields?, minNumericSamples? }, got ${shapeOf(policy)}`);
  const p = policy as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!POLICY_KEYS.has(k)) refuse(`unknown key '${k}' (expected closedDomains, identifierFields or minNumericSamples)`);
  const out: { closedDomains?: Record<string, readonly (string | number | boolean)[]>; identifierFields?: readonly string[]; minNumericSamples?: number } = {};
  const ids = p.identifierFields;
  if (ids !== undefined) {
    if (!Array.isArray(ids)) refuse(`identifierFields must be an array of 'Action.field' paths, got ${shapeOf(ids)}`);
    const list = Array.from(ids as unknown[]);
    for (const x of list) if (typeof x !== 'string') refuse(`identifierFields must hold strings only, got ${shapeOf(x)}`);
    out.identifierFields = Object.freeze(list as string[]);
  }
  const cd = p.closedDomains;
  if (cd !== undefined) {
    if (!isPlainObject(cd)) refuse(`closedDomains must be a plain object of 'Action.field' → array of allowed values, got ${shapeOf(cd)}`);
    // Keyed by host-chosen names: no prototype, so a name like `constructor` finds only what was declared
    const copy: Record<string, readonly (string | number | boolean)[]> = Object.create(null);
    for (const k of Object.keys(cd as object)) {
      const v = (cd as Record<string, unknown>)[k];
      if (!Array.isArray(v)) refuse(`closedDomains['${k}'] must be an array of allowed values, got ${shapeOf(v)}`);
      const list = Array.from(v as unknown[]);
      for (const x of list) if (typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean') refuse(`closedDomains['${k}'] must hold strings, numbers or booleans, got ${shapeOf(x)}`);
      copy[k] = Object.freeze(list as (string | number | boolean)[]);
    }
    out.closedDomains = Object.freeze(copy);
  }
  const m = p.minNumericSamples;
  if (m !== undefined && !(typeof m === 'number' && Number.isInteger(m) && m >= 1)) refuse(`minNumericSamples must be a positive integer, got ${typeof m === 'number' ? String(m) : shapeOf(m)}`);
  if (m !== undefined) out.minNumericSamples = m as number;
  return Object.freeze(out);
}
const EMPTY_POLICY: Readonly<GuardPolicy> = Object.freeze({});

/** Declaration for a single field (guard extracts it from the policy and hands it to scoreField). */
export interface FieldDecl {
  /** The complete list of allowed values (compared as strings): any other value is HIGH. */
  closed?: readonly (string | number | boolean)[];
  /** The field is an identifier or serial number: it is never scored. @default false */
  identifier?: boolean;
}

const DEFAULT_MIN_NUMERIC_SAMPLES = 20;
const MAX_DEPTH = 4;       // nested inputs are walked this deep
const MAX_ELEMENTS = 200;  // and this many array elements per array — bounds the cost of a hostile input
// Values visited again per guard() call. Depth and width bound a tree, but not an input that reaches the same object by many
//  paths (a JavaScript value can share objects; JSON cannot): five objects that each refer fifty times to the next make 50^4
//  paths. Only a visit to an object already walked, and every value under it, counts toward this bound: a tree is always
//  walked in full, whatever its size, and the whole walk is linear in the number of distinct objects (each is walked once
//  for at most MAX_ELEMENTS keys) plus this bound. Past it the rest is not walked and is reported.
const MAX_REVISITS = 100_000;
// A list of one element is read as that element this many levels deep — the plain-data bound of the runtime's input copy
const MAX_UNWRAP = 64;

/** The text String() makes of the first value of a list, which is where parseFloat and parseInt start reading the list's text
 *  ("10000000,1" for [10000000, 1]): neither reads past the comma, so the rest of the list never changes what they read. null
 *  when nothing numeric can begin there — an empty first value (null, a hole, an empty list: the text then begins with a
 *  comma), a boolean, an object, or lists nested deeper than MAX_UNWRAP. Constant time: only first values are followed. */
function leadText(v: unknown): string | null {
  let cur = v;
  for (let i = 0; i < MAX_UNWRAP && Array.isArray(cur); i++) {
    if (cur.length === 0) return null;
    cur = cur[0];
  }
  if (typeof cur === 'string') return cur;
  if (typeof cur === 'number' || typeof cur === 'bigint') return String(cur);
  return null;
}

/** @internal — the numeric profile of a value histogram (value, count). The histogram must not be empty. */
export function learnNumeric(hist: [number, number][]): NumericProfile {
  const sorted = [...hist].sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((s, [, c]) => s + c, 0);
  const pct = (q: number) => {
    const rank = q * total; let cum = 0;
    for (const [v, c] of sorted) { cum += c; if (cum >= rank) return v; }
    return sorted[sorted.length - 1][0];
  };
  return { kind: 'numeric', n: total, distinct: sorted.length, min: sorted[0][0], max: sorted[sorted.length - 1][0], median: pct(0.5), p90: pct(0.9), p95: pct(0.95), p99: pct(0.99) };
}

// A categorical profile keeps its value set up to this many distinct values. Beyond it the field is an open text field
//  (free text, identifiers): membership says nothing, memory would grow with every row, and the set is dropped.
export const MAX_TRACKED_VALUES = 5000;

/** @internal — the categorical profile of a value histogram (value, count). The histogram must not be empty. */
export function learnCategorical(hist: [string, number][]): CategoricalProfile {
  const total = hist.reduce((s, [, c]) => s + c, 0);
  const top = [...hist].sort((a, b) => b[1] - a[1])[0][0];
  const values = hist.length <= MAX_TRACKED_VALUES ? new Set(hist.map(([v]) => String(v))) : null;
  return { kind: 'categorical', n: total, distinct: hist.length, values, top };
}

/** Walk one input value into (path, scalar) leaves. Objects add `.key`, arrays add `[]`. Absent leaves are dropped. */
function leaves(path: string, v: unknown, depth: number, out: [string, unknown][]): void {
  if (isAbsent(v)) return;
  if (isScalar(v)) { out.push([path, v]); return; }
  if (depth >= MAX_DEPTH || typeof v === 'function') return;
  if (Array.isArray(v)) { for (const el of v.slice(0, MAX_ELEMENTS)) leaves(`${path}[]`, el, depth + 1, out); return; }
  for (const k of Object.keys(v as object).slice(0, MAX_ELEMENTS)) leaves(`${path}.${k}`, (v as Record<string, unknown>)[k], depth + 1, out);
}

/** Events → per-field profiles. Every event counts whole: use it for history a host trusts, or for tests; `learnFromHistory`
 *  is the rule for an audit that carries the guard's own verdicts. A field is numeric when at least 90 % of its values read as
 *  numbers, categorical otherwise. Absent values (null, undefined, '') are not learned. Never throws on odd field names. */
export function learnFromEvents(events: GuardEvent[]): Profiles {
  // prototype-less objects — a field named constructor or __proto__ must not reach Object.prototype
  const acc: Record<string, Record<string, Map<string, number>>> = Object.create(null);
  for (const ev of events) {
    const byField = (acc[ev.key] ||= Object.create(null));
    const out: [string, unknown][] = [];
    for (const [f, v] of Object.entries(ev.fields || {})) leaves(f, v, 0, out);
    for (const [f, v] of out) {
      const m = (byField[f] ||= new Map());
      m.set(String(v), (m.get(String(v)) || 0) + 1);
    }
  }
  const profiles: Profiles = Object.create(null);
  for (const [key, fields] of Object.entries(acc)) {
    profiles[key] = Object.create(null);
    for (const [f, m] of Object.entries(fields)) {
      const hist = [...m.entries()];
      const tot = hist.reduce((s, [, c]) => s + c, 0);
      const nums = new Map<number, number>();
      for (const [v, c] of hist) { const x = toNumber(v); if (x !== null && Number.isFinite(x)) nums.set(x, (nums.get(x) || 0) + c); }
      const numTot = [...nums.values()].reduce((s, c) => s + c, 0);
      profiles[key][f] = numTot / tot >= 0.9 ? learnNumeric([...nums.entries()]) : learnCategorical(hist as [string, number][]);
    }
  }
  return profiles;
}

/** Flatten events into (path → scalar) events, the form the learner counts. An input whose array yields the same path
 *  several times becomes several events, so every value is counted once. Labels (applyLabelsToEvents) match these paths. */
export function flattenEvents(events: GuardEvent[]): GuardEvent[] {
  const out: GuardEvent[] = [];
  for (const ev of events) {
    const ls: [string, unknown][] = [];
    for (const [f, v] of Object.entries(ev.fields || {})) leaves(f, v, 0, ls);
    let cur: Record<string, unknown> = {};
    for (const [p, v] of ls) {
      if (Object.prototype.hasOwnProperty.call(cur, p)) { out.push({ key: ev.key, fields: cur }); cur = {}; }
      cur[p] = v;
    }
    if (Object.keys(cur).length) out.push({ key: ev.key, fields: cur });
  }
  return out;
}

/** The part of a numeric profile a verdict reads */
type NumericRange = Pick<NumericProfile, 'kind' | 'n' | 'min' | 'max' | 'p99'>;
// Smallest verdict-faithful numeric profile: whether a value is admitted depends only on the observed min and max.
const rangeProfile = (min: number, max: number): NumericRange => ({ kind: 'numeric', n: Infinity, min, max, p99: max });

/** Admit numbers that connect to the range [min, max] through executed values: a value is admitted when, against the
 *  range admitted so far, it would score at most LOW (inside the range, below it in magnitude, or less than 2× beyond).
 *  Repeated to a fixed point, so steady growth is followed while an isolated outlier (an extra digit) is not. */
function admitNumeric(min: number, max: number, xs: number[]): Set<number> {
  const ok = new Set<number>();
  const rest = [...new Set(xs)].sort((a, b) => Math.abs(a) - Math.abs(b));
  for (let changed = true; changed;) {
    changed = false;
    for (const x of rest) {
      if (ok.has(x)) continue;
      if (score(rangeProfile(min, max), x).level <= LEVELS.LOW) {
        ok.add(x); min = Math.min(min, x); max = Math.max(max, x); changed = true;
      }
    }
  }
  return ok;
}

/**
 * Learn from reviewed history — the production learning rule (loadProfiles uses it).
 *  `trusted` = executions the guard scored NONE (and history from before the guard): counted whole.
 *  `flagged` = executions that carried a LOW/MEDIUM/HIGH verdict. Excluding them whole would freeze the baseline: one
 *   always-new field (an order number, a note) flags every event, and nothing would ever be learned again. They are
 *   admitted field by field instead:
 *   ▸ categorical fields: admitted (observation never blocks a categorical value; a new value that keeps being executed
 *     is part of the domain);
 *   ▸ numeric fields: admitted when connected to the trusted range by executed values each less than 2× beyond it
 *     (admitNumeric). An isolated value far outside — the fat-finger the guard exists for — stays out, so the 10×
 *     ceiling does not creep upward from a single slip. A deliberate ramp of executed values does widen the range:
 *     the guard catches slips, not insiders (that is the permission check's and the confirmation's job);
 *   ▸ a non-number in a numeric field is never admitted (it could flip the field to categorical, which caps at MEDIUM).
 *  A field with no trusted history is seeded with the smaller half of its flagged values, then admitted the same way.
 *  A host whose audit is not the PostgreSQL table `loadProfiles` reads builds its profiles with this function.
 */
export function learnFromHistory(trusted: GuardEvent[], flagged: GuardEvent[]): Profiles {
  const base = learnFromEvents(trusted);
  const groups = new Map<string, { key: string; path: string; vals: unknown[] }>();
  for (const ev of flattenEvents(flagged)) {
    for (const [path, v] of Object.entries(ev.fields)) {
      const gk = JSON.stringify([ev.key, path]);
      let g = groups.get(gk);
      if (!g) groups.set(gk, (g = { key: ev.key, path, vals: [] }));
      g.vals.push(v);
    }
  }
  const admitted: GuardEvent[] = [];
  for (const { key, path, vals } of groups.values()) {
    const prof = own(own(base, key), path);
    const nums = vals.map(toNumber).filter((x): x is number => x !== null && Number.isFinite(x));
    let take: (v: unknown) => boolean;
    if (prof?.kind === 'categorical' || (!prof && nums.length / vals.length < 0.9)) take = () => true;
    else {
      let lo: number, hi: number;
      if (prof) { lo = prof.min; hi = prof.max; }
      else {
        const byMag = [...nums].sort((a, b) => Math.abs(a) - Math.abs(b));
        const seed = byMag.slice(0, Math.ceil(byMag.length / 2));
        lo = Math.min(...seed); hi = Math.max(...seed);
      }
      const ok = admitNumeric(lo, hi, nums);
      take = (v) => { const x = toNumber(v); return x !== null && Number.isFinite(x) && (ok.has(x) || (x >= lo && x <= hi)); };
    }
    for (const v of vals) if (take(v)) admitted.push({ key, fields: { [path]: v } });
  }
  return learnFromEvents(trusted.concat(admitted));
}

/** Verdict source — 'declared' (membership test against a declaration = high confidence) / 'observed' (deviation from the observed distribution = low confidence).
 *  The advice layer derives its confidence from this tag, not from the message string (design property 4). */
export type VerdictSource = 'declared' | 'observed';

/** One field's verdict. `msg` describes only the caller's own value — it goes to the caller, the audit and the model, so it never
 *  carries other users' statistics (observed maxima, percentiles, most frequent values). `detail` carries those numbers for operators. */
export interface FieldVerdict {
  /** The severity as a number (see `LEVELS`). */
  level: number;
  /** What is unusual about the submitted value; null at level NONE. */
  msg: string | null;
  /** Where the verdict comes from: a declaration, or the observed distribution. */
  src: VerdictSource;
  /** Operator detail (observed statistics). Other users' data: log it, never show it to a caller or a model. */
  detail?: string;
}

/** Own-property lookup: profiles and policies are keyed by caller-chosen names, and `constructor` must not find Object's */
function own<T>(o: Record<string, T> | null | undefined, k: string): T | undefined {
  return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

const closedList = (c: unknown): string[] => {
  if (Array.isArray(c)) return c.map(String);
  if (c instanceof Set) return [...c].map(String);
  return [String(c)]; // a lone string is one allowed value, never a substring pattern
};

/** Score one value against one field's profile and declaration — the rule behind `guard`.
 *  A declaration decides first: a value outside a declared closed set is HIGH (`src: 'declared'`), a declared identifier is
 *  never scored. Otherwise the observed profile decides (`src: 'observed'`): a numeric value whose magnitude is at least 10×
 *  beyond everything observed is HIGH when the profile has at least `minNumericSamples` observations and a non-zero scale,
 *  MEDIUM below that; every other deviation is at most MEDIUM. A string in a numeric field that is not a decimal number is
 *  MEDIUM, or the verdict of the number `Number()`, `parseFloat` or `parseInt` reads from it (0x…, 'Infinity', '1e7kg') when that
 *  is higher.
 *  No profile, an absent value or a non-scalar value scores NONE.
 *  @param prof the field's learned profile, or nothing when the field has no history.
 *  @param raw the submitted value.
 *  @param decl what the host declared about the field.
 *  @param opts.minNumericSamples @default 20 (also used for a value that is not a non-negative integer) */
export function scoreField(prof: FieldProfile | null | undefined, raw: unknown, decl?: FieldDecl, opts: { minNumericSamples?: number } = {}): FieldVerdict {
  return score(prof, raw, decl, opts);
}

function score(prof: CategoricalProfile | NumericRange | null | undefined, raw: unknown, decl?: FieldDecl, opts: { minNumericSamples?: number } = {}): FieldVerdict {
  // ── Declarations first. A closed set is **declared, not observed**, so it is judged even without learning history. ──
  if (decl?.closed) {
    if (isAbsent(raw)) return { level: LEVELS.NONE, msg: null, src: 'declared' };
    if (!isScalar(raw)) return { level: LEVELS.HIGH, msg: 'not a single value (closedDomains declares single values)', src: 'declared' };
    const allowed = closedList(decl.closed);
    if (allowed.includes(String(raw))) return { level: LEVELS.NONE, msg: null, src: 'declared' };
    return { level: LEVELS.HIGH, msg: `'${show(raw)}' is not one of the declared values (closedDomains violation)`, src: 'declared', detail: `allowed: ${allowed.length} values` };
  }
  // Magnitude and novelty mean nothing for identifiers (tomorrow's order number always exceeds today's maximum).
  if (decl?.identifier) return { level: LEVELS.NONE, msg: null, src: 'declared' };
  if (!prof || isAbsent(raw) || !isScalar(raw)) return { level: LEVELS.NONE, msg: null, src: 'observed' };
  if (prof.kind === 'numeric') {
    const x = toNumber(raw);
    if (x === null) {
      // A handler that converts the string acts on whatever its conversion reads, and JavaScript has three readings: Number()
      //  and arithmetic read the whole string in more notations than the learner does (0x…, 0b…, 0o…, 'Infinity'); parseFloat
      //  reads the decimal number the string begins with ('10000000abc', '1e7kg'); parseInt without a radix reads the integer
      //  it begins with, a hexadecimal one included ('0x989680zz'). The magnitude is judged under each: the verdict is never
      //  below MEDIUM, and the highest one when a reading is higher.
      if (typeof raw === 'string') {
        let worst: FieldVerdict | null = null;
        for (const read of [Number(raw), parseFloat(raw), parseInt(raw)]) {
          if (Number.isNaN(read)) continue;
          const s = score(prof, read, undefined, opts);
          if (s.level > LEVELS.MEDIUM && (!worst || s.level > worst.level)) worst = s;
        }
        if (worst) return { ...worst, msg: `'${show(raw)}' is not written as a decimal number; read as a number, ${worst.msg}` };
      }
      return { level: LEVELS.MEDIUM, msg: `'${show(raw)}' is not a number, but this field holds numbers`, src: 'observed' };
    }
    // a floor that is not a non-negative integer (NaN, -1, 2.5) is a configuration mistake: use the default, never switch HIGH off
    const floor = Number.isInteger(opts.minNumericSamples) && (opts.minNumericSamples as number) >= 0 ? (opts.minNumericSamples as number) : DEFAULT_MIN_NUMERIC_SAMPLES;
    const enough = prof.n >= floor;
    if (!Number.isFinite(x)) return { level: LEVELS.HIGH, msg: `${String(raw)} is not a finite number`, src: 'observed' };
    // The magnitude check is symmetric: an extra digit on a negative adjustment is the same fat-finger as on a positive one.
    const scale = Math.max(Math.abs(prof.min), Math.abs(prof.max));
    const stats = `n=${prof.n} min=${prof.min} p99=${prof.p99} max=${prof.max}`;
    if (x >= prof.min && x <= prof.p99) return { level: LEVELS.NONE, msg: null, src: 'observed' };
    if (x >= prof.min && x <= prof.max) return { level: LEVELS.LOW, msg: `${x} is higher than this field usually takes (rare, but within what has been seen)`, src: 'observed', detail: stats };
    if (Math.abs(x) <= scale) {
      // outside the observed range on the low side, but not larger in magnitude than anything seen
      return x <= 0 && prof.min > 0
        ? { level: LEVELS.MEDIUM, msg: `${x} is outside the range this field has taken`, src: 'observed', detail: `${stats} (only positive values observed)` }
        : { level: LEVELS.LOW, msg: `${x} is below the range this field usually takes`, src: 'observed', detail: stats };
    }
    // |x| exceeds every observed magnitude. A zero scale (all observations 0) has no ratio: suspicion, not a block.
    const r = scale > 0 ? Math.abs(x) / scale : Infinity;
    let level = r >= 10 ? LEVELS.HIGH : r >= 2 ? LEVELS.MEDIUM : LEVELS.LOW;
    // A block from observation needs a real sample and a real scale; otherwise the outlier is only suspicion.
    if (level === LEVELS.HIGH && (!enough || scale === 0)) level = LEVELS.MEDIUM;
    const dj = scale > 0 ? digits(x) - digits(scale) : 0;
    const msg = scale === 0 ? `${x} is outside the range this field has taken`
      : r >= 10
      ? `${x} is more than 10× larger than any value this field has taken — possible extra digit`
      : r >= 2 ? `${x} is well beyond the range this field has taken` : `${x} is slightly beyond the range this field has taken`;
    return { level, msg, src: 'observed', detail: `${stats}${scale === 0 ? ' (only 0 observed)' : ''} ratio=${Number.isFinite(r) ? r.toFixed(1) : 'inf'}${dj >= 1 ? ` +${dj} digits` : ''}${enough ? '' : ' (sample below minNumericSamples: capped at MEDIUM)'}` };
  }
  if (!prof.values) {
    return { level: LEVELS.LOW, msg: `'${show(raw)}' — this field takes too many different values to judge one (free text or identifier)`, src: 'observed', detail: `n=${prof.n} distinct=${prof.distinct} (above ${MAX_TRACKED_VALUES}: values not tracked)` };
  }
  if (prof.values.has(String(raw))) return { level: LEVELS.NONE, msg: null, src: 'observed' };
  // All-unique text (free input or a presumed identifier: nearly every sample differs) — an unseen value is the normal
  //  state, so demote to LOW (observed live: free-text code/name fields produced constant advice noise).
  //  Inference only lowers (fail-open). Below the threshold, the MEDIUM cap below still applies.
  if (prof.n >= 20 && prof.distinct / prof.n >= 0.9) {
    return { level: LEVELS.LOW, msg: `'${show(raw)}' is new, but this field's values are nearly all unique (free text or identifier) — downgraded; declare closedDomains or identifierFields to get advice`, src: 'observed', detail: `n=${prof.n} distinct=${prof.distinct}` };
  }
  // Absent from the observed sample ≠ absent from the domain. Observation alone caps at MEDIUM (suspicion) — never blocks.
  //  (The old `distinct<=10 ? HIGH` rule was the direct cause of the production blocking incident. See the header.)
  return {
    level: LEVELS.MEDIUM,
    msg: `'${show(raw)}' has not been used for this field before — open-set assumption, not blocked (declare closedDomains if the set is closed)`,
    src: 'observed',
    detail: `n=${prof.n} distinct=${prof.distinct}`,
  };
}

/** One flagged field of a guard verdict. */
export interface GuardReason {
  /** The field path (`qty`, `items[].qty`). */
  field: string;
  /** The field's level by name. */
  level: GuardLevel;
  /** The field's level as a number (see `LEVELS`). */
  levelNum: number;
  /** What is unusual about the submitted value. It describes that value only, so it may be shown to the caller and the model. */
  msg: string | null;
  /** Where the verdict comes from: a declaration, or the observed distribution. */
  src: VerdictSource;
  /** The submitted value as a string ('' for a value that is not a scalar). */
  value: string;
  /** Operator detail (observed statistics). Other users' data: log it, never show it to a caller or a model. */
  detail?: string;
}

/** What `guard` returns. */
export interface GuardResult {
  /** The action that was scored. */
  key: string;
  /** The highest level among the fields, by name. */
  level: GuardLevel;
  /** The same level as a number (see `LEVELS`). */
  levelNum: number;
  /** One entry per flagged field (level above NONE), most severe first. */
  reasons: GuardReason[];
  /** The deciding reason (`reasons[0]`), or null when nothing was flagged. */
  top: GuardReason | null;
}

/** Score one input against the learned profiles and the host's declarations. Pure: no I/O, no state, never blocks by itself —
 *  what a level means for execution is decided by the caller (`makeInputGuard` blocks a declared HIGH always and an observed
 *  HIGH under enforce mode).
 *  Nested inputs are walked up to 4 levels and 200 elements per nested array or object; an object reached again by another
 *  path (a shared object, which JSON never makes) is walked again, but such visits stop after 100,000 values, so an input
 *  that reaches the same object by many paths is not walked once per path while a tree is always walked in full. A part
 *  that was not walked is reported as MEDIUM, or HIGH when a closed set is declared inside it (anywhere in the action, for
 *  the bound on shared objects). A value whose
 *  shape diverges from a declared closed path (an object or a scalar where the path has a list, one more list level) is HIGH
 *  as a violation of that declaration; a list or object where the history holds single values is at least MEDIUM, and is
 *  judged as its element when it is a list of one element (at any depth of such lists); in a numeric field a longer list is
 *  judged by the number parseFloat or parseInt reads from its text, the value it begins with. An own `__proto__` key is reported
 *  (HIGH when a closed set is declared on that object, MEDIUM otherwise) and the fields under it are judged as fields of that
 *  object, which is how a copy made by assignment reads them. An action without history and without declarations scores NONE.
 *  @param key the action (handler name).
 *  @param fields the submitted input.
 *  @param policy the host's declarations, read once. @default none — observation only
 *  @throws TypeError when `policy` does not have the shape `GuardPolicy` declares (identifierFields an array of strings,
 *    closedDomains a plain object of arrays of strings, numbers or booleans, minNumericSamples a positive integer, no other
 *    key): a declaration that cannot be read is refused rather than read loosely. */
export function guard(profiles: Profiles, key: string, fields: Record<string, unknown>, policy?: GuardPolicy): GuardResult {
  // Everything below reads this copy, never `policy` again
  const pol = checkGuardPolicy(policy);
  const prof = own(profiles, key) || {};
  const reasons: GuardReason[] = [];
  let level = LEVELS.NONE;
  const opts = { minNumericSamples: pol.minNumericSamples };
  const push = (path: string, raw: unknown, s: FieldVerdict) => {
    reasons.push({ field: path, level: NAME[s.level], levelNum: s.level, msg: s.msg, src: s.src, value: isScalar(raw) ? String(raw) : '', ...(s.detail ? { detail: s.detail } : {}) });
    level = Math.max(level, s.level);
  };
  // The walk is bounded (MAX_DEPTH, MAX_ELEMENTS) so a hostile input cannot make it expensive — but what it skips is never
  //  silently passed: an unchecked part is suspicion (MEDIUM), and HIGH (fail closed) when a closed set is declared
  //  under it, since padding an array with valid items must not hide a declared violation. Reported once per path.
  const closedKeys = Object.keys(pol.closedDomains || {});
  // An array of names (checkGuardPolicy refused every other shape): matched whole, never by substring, in constant time each
  const idFields: ReadonlySet<string> = new Set(pol.identifierFields ?? []);
  // The shape each declared closed path promises on the way down: for 'items[].code', `items` must be an array and each
  //  `items[]` an object. A value of another shape (an object keyed "0", one more array level, a scalar) never reaches the
  //  declared path, so the walk would pass it without a word — and an executor that reads it with Object.values or flat()
  //  would act on a value the declaration never saw. A diverging shape is therefore a violation of the declaration.
  const shapes = new Map<string, Set<'array' | 'object'>>();
  const own0 = `${key}.`;
  for (const d of closedKeys) {
    if (!d.startsWith(own0)) continue;
    const rel = d.slice(own0.length);
    for (let i = 1; i < rel.length; i++) {
      const step = rel.startsWith('[]', i) ? 'array' : rel[i] === '.' ? 'object' : null;
      if (!step) continue;
      const at = rel.slice(0, i);
      let set = shapes.get(at);
      if (!set) shapes.set(at, (set = new Set()));
      set.add(step);
    }
  }
  const closedUnder = (path: string) => {
    const dk = path === '' ? key : `${key}.${path}`;
    return closedKeys.some((d) => d.startsWith(dk) && (d.length === dk.length || d[dk.length] === '.' || d[dk.length] === '['));
  };
  const truncated = new Set<string>();
  const unchecked = (path: string, why: string) => {
    if (truncated.has(path)) return;
    truncated.add(path);
    push(path, undefined, closedUnder(path)
      ? { level: LEVELS.HIGH, msg: `input too large to check fully (${why}) and a closed set is declared inside it`, src: 'declared' }
      : { level: LEVELS.MEDIUM, msg: `input too large to check fully (${why})`, src: 'observed' });
  };
  // An own key `__proto__` (JSON.parse makes one) is not a field the object reads, but a copy made with Object.assign or a
  //  plain assignment turns it into the copy's prototype, and the copy then reads the fields under it as its own. What is
  //  under it is not walked; the key itself is reported — as a violation when a closed set is declared on that object.
  //  The fields under it are then judged as fields of that object too, since that is how such a copy reads them.
  const reservedKey = (parent: string, inner: unknown, depth: number, again: boolean) => {
    const path = parent === '' ? '__proto__' : `${parent}.__proto__`;
    push(path, undefined, closedUnder(parent)
      ? { level: LEVELS.HIGH, msg: "a '__proto__' key can change what a copy of this object reads, and a closed set is declared on it", src: 'declared' }
      : { level: LEVELS.MEDIUM, msg: "a '__proto__' key can change what a copy of this object reads", src: 'observed' });
    if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) return;
    if (depth >= MAX_DEPTH) { unchecked(path, `nested deeper than ${MAX_DEPTH} levels`); return; }
    const a = enter(path, inner, again);
    if (a === null) return;
    walkKeys(parent, inner as Record<string, unknown>, depth + 1, a);
  };
  // The fields of one object, at `depth`. `parent` is the object's own path ('' for the input itself). `again`: the object
  //  was reached by a path that passed through an object already walked.
  const walkKeys = (parent: string, obj: Record<string, unknown>, depth: number, again: boolean) => {
    // The input's own fields are all judged (the input spec bounds them); nested objects are cut at MAX_ELEMENTS keys
    const ks = Object.keys(obj);
    const cut = depth > 0 && ks.length > MAX_ELEMENTS;
    if (cut) unchecked(parent, `more than ${MAX_ELEMENTS} keys`);
    for (const k of cut ? ks.slice(0, MAX_ELEMENTS) : ks) {
      if (k === '__proto__') reservedKey(parent, obj[k], depth, again);
      else visit(parent === '' ? k : `${parent}.${k}`, obj[k], depth, again);
    }
  };
  // Objects already walked. Reaching one of them again (shared, by another path) is walked again — the path decides which
  //  profile and declaration apply — but that visit and every value under it count toward MAX_REVISITS. A tree never counts.
  const walked = new Set<object>();
  let revisits = 0;
  let exhausted = false;
  // Whether the walk goes on at `path`, and whether what is below it is a revisit; null once the bound is spent
  const enter = (path: string, raw: unknown, again: boolean): boolean | null => {
    if (exhausted) return null;
    if (raw !== null && typeof raw === 'object') {
      if (walked.has(raw)) again = true;
      else walked.add(raw);
    }
    if (again && ++revisits > MAX_REVISITS) {
      // What is left is not walked. Any closed set of this action could lie in it, so the cut is a violation when one is declared
      exhausted = true;
      const why = `objects reached again by more than ${MAX_REVISITS} paths`;
      push(path, undefined, closedUnder('')
        ? { level: LEVELS.HIGH, msg: `input too large to check fully (${why}) and a closed set is declared for this action`, src: 'declared' }
        : { level: LEVELS.MEDIUM, msg: `input too large to check fully (${why})`, src: 'observed' });
      return null;
    }
    return again;
  };
  const visit = (path: string, raw: unknown, depth: number, again0: boolean) => {
    const again = enter(path, raw, again0);
    if (again === null) return;
    const dk = `${key}.${path}`;
    const closed = own(pol.closedDomains, dk);
    // An identifier declaration switches scoring off for its own value, never for a closed set declared below it: the two
    //  contradict each other there, and the closed set is the stricter statement, so the walk goes on and judges it.
    const identifier = idFields.has(dk) && !closedKeys.some((d) => d.length > dk.length && d.startsWith(dk) && (d[dk.length] === '.' || d[dk.length] === '['));
    // Containers are walked unless the path itself is declared — then the declaration judges the whole value.
    if (!isScalar(raw) && !closed && !identifier) {
      if (typeof raw === 'function') return;
      const arr = Array.isArray(raw);
      const expected = shapes.get(path);
      if (expected && !expected.has(arr ? 'array' : 'object')) {
        push(path, raw, { level: LEVELS.HIGH, msg: `${arr ? 'a list' : 'an object'} where the declaration expects ${expected.has('array') ? 'a list' : 'an object'} — a closed set is declared inside it`, src: 'declared' });
        return;
      }
      // History holds single values here: a container is another shape, and a handler that converts it reads what
      //  String() makes of it — a one-element list ([10000000]) reads as its element, and parseFloat or parseInt read a longer
      //  list ([10000000, 1] → "10000000,1") by the value it begins with. Judged as what is read, never below MEDIUM.
      const p = own(prof, path);
      if (p) {
        let v: unknown = raw;
        for (let i = 0; i < MAX_UNWRAP && Array.isArray(v) && v.length === 1; i++) v = v[0];
        let s: FieldVerdict | null = null;
        let how = 'a list holding one value; read as that value';
        if (isScalar(v)) s = isAbsent(v) ? null : score(p, v, undefined, opts);
        else if (p.kind === 'numeric') {
          const lead = leadText(v);
          if (lead !== null && !isAbsent(lead)) { s = score(p, lead, undefined, opts); how = 'a list read as a number by the value it begins with'; }
        }
        push(path, raw, s && s.level > LEVELS.MEDIUM
          ? { ...s, msg: `${how}, ${s.msg}` }
          : { level: LEVELS.MEDIUM, msg: 'not a single value, but this field has held single values', src: 'observed', ...(s?.detail ? { detail: s.detail } : {}) });
      }
      const ks = arr ? [] : Object.keys(raw as object);
      if ((arr ? (raw as unknown[]).length : ks.length) === 0) return;
      if (depth >= MAX_DEPTH) { unchecked(path, `nested deeper than ${MAX_DEPTH} levels`); return; }
      if (arr) {
        if ((raw as unknown[]).length > MAX_ELEMENTS) unchecked(path, `more than ${MAX_ELEMENTS} elements`);
        for (const el of (raw as unknown[]).slice(0, MAX_ELEMENTS)) visit(`${path}[]`, el, depth + 1, again);
        return;
      }
      walkKeys(path, raw as Record<string, unknown>, depth + 1, again);
      return;
    }
    // A scalar where a declared closed path continues below (items: 'ZZZ' for items[].code) is the same divergence.
    const expected = !closed && !identifier && !isAbsent(raw) ? shapes.get(path) : undefined;
    if (expected) {
      push(path, raw, { level: LEVELS.HIGH, msg: `a single value where the declaration expects ${expected.has('array') ? 'a list' : 'an object'} — a closed set is declared inside it`, src: 'declared' });
      return;
    }
    const s = score(own(prof, path), raw, (closed || identifier) ? { closed, identifier } : undefined, opts);
    if (s.level > LEVELS.NONE) push(path, raw, s);
  };
  if (fields && typeof fields === 'object') { walked.add(fields); walkKeys('', fields, 0, false); }
  // Sort by severity, descending, so a consumer that uses reasons[0] as-is gets the deciding reason (prevents the untraceable-cause incident from recurring).
  reasons.sort((a, b) => b.levelNum - a.levelNum);
  return { key, level: NAME[level], levelNum: level, reasons, top: reasons[0] || null };
}
