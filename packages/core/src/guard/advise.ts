// @cosmo-loop/action-gate core (guard) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Advice engine — a non-blocking layer that turns guard verdicts into "ask the human" prompts,
 *  and collects the labels those prompts produce.
 *
 *  Why it exists — a procedural correction after an incident in which an observation-based guard
 *  verdict was promoted straight to blocking, skipping this step. Replaying already-executed logs can
 *  never measure the false-block rate in principle. Advice does not block, so it is safe to run live,
 *  and it earns the only real precision measurement there is: the "acceptance rate" (how often a
 *  person who was prompted actually corrected the value). That rate is the only legitimate basis for
 *  promoting a field to blocking. A dismissed value is also hard evidence that the value "exists in
 *  the domain", so this module doubles as the label collector that backs GuardPolicy declarations.
 *
 *  Invariant (design property 1): no return type in this module has a `block` field.
 *   Advice structurally cannot stop execution — enforced by the types, not by comment discipline.
 *
 *  Design decisions:
 *   (1) intervention budget = one per action per session (default) — for observed suspicion only. A declared
 *       violation or a HIGH signal is always advised (only the same (field, value) is never asked twice):
 *       otherwise one harmless suspicion could spend the budget and silence the advice that matters.
 *   (2) abandoned outcomes do not count toward the acceptance rate (tallied separately)
 *   (3) promotion to blocking = acceptance rate >= 90% with >= 30 samples from at least two distinct people;
 *       one dismiss after promotion demotes automatically
 *   (4) label persistence belongs to the adapter — the core only provides types, aggregation and session suppression.
 ******************************************************************************/
import { LEVELS, VerdictSource, GuardEvent, Profiles, toNumber, learnFromEvents } from './fatfinger';

/** One piece of advice — it has no `block` field (non-blocking invariant). */
export interface AdviceItem {
  /** The action (handler name). */
  key: string;
  /** The field path the advice is about. */
  field: string;
  /** The submitted value as a string — with `key` and `field` it identifies the label. */
  value: string;
  /** `declared`: the value violates a declaration (high confidence). `observed`: it deviates from what was seen (low confidence). */
  confidence: VerdictSource;
  /** The severity of the underlying guard signal (`MEDIUM` or `HIGH`). */
  level: string;
  /** What is unusual about the value, for the person. */
  msg: string | null;
}

/** How often advice may interrupt. */
export interface AdvicePolicy {
  /** Max interventions (advice-shown events) per action within a session. Default 1 — decision (1).
   *  Declared violations and HIGH signals are exempt: they are advised regardless of the budget and do not spend it. */
  budgetPerAction?: number;
}

/** Session suppression state — what keeps advice from nagging. The host keeps it for the session's lifetime; `advise` and
 *  `recordOutcome` update it in place. */
export interface AdviceSession {
  /** Action → number of times advice was shown for it in this session. */
  shown: Record<string, number>;
  /** `adviceKey` → advice for this (action, field, value) was already shown; it is never shown twice. */
  seen: Record<string, true>;
  /** `adviceKey` → the person said the value is normal. The host loads persisted dismissals into it. */
  dismissed: Record<string, true>;
}

/** A fresh session. @param dismissedKeys the `adviceKey`s of dismissals the host has stored for this person. @default [] */
export function newAdviceSession(dismissedKeys: string[] = []): AdviceSession {
  // prototype-less maps — an action named __proto__ must still spend its budget
  const dismissed: Record<string, true> = Object.create(null);
  for (const k of dismissedKeys) dismissed[k] = true;
  return { shown: Object.create(null), seen: Object.create(null), dismissed };
}
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** Composite key of (action, field, value). JSON-encoded, so no character inside a part can make two triples collide
 *  (a separator character can always appear in a value). Persisted dismissals store this string. */
export const adviceKey = (key: string, field: string, value: unknown): string =>
  JSON.stringify([String(key), String(field), String(value)]);

/**
 * guard() verdict → list of advice. Call once, right before submit (only at the decision moment — property 3; "no modals" is the UI's job).
 *  - Below MEDIUM (LOW/NONE) nothing is advised (non-intrusive).
 *  - Persisted dismissals / no second intervention for the same (field, value) / per-action budget — three layers of session suppression.
 *  - The budget counts "intervention events": several fields flagged in one submit surface together as one event.
 *  The return value is only a list of advice; it carries no means of blocking execution.
 *  @param g the verdict of `guard` for this input (only `key` and `reasons` are read).
 *  @param fields the submitted input, read only for a reason that carries no `value`.
 *  @param session updated in place: what was shown counts against the budget and is not shown again.
 *  @param policy @default { budgetPerAction: 1 }
 */
export function advise(
  g: { key: string; reasons: { field: string; levelNum: number; level: string; msg: string | null; src: VerdictSource; value?: string }[] },
  fields: Record<string, unknown>,
  session: AdviceSession,
  policy?: AdvicePolicy,
): AdviceItem[] {
  const budget = policy?.budgetPerAction ?? 1;
  const budgetLeft = (own(session.shown, g.key) || 0) < budget;
  const items: AdviceItem[] = [];
  let budgeted = 0;
  for (const r of g.reasons) {
    if (r.levelNum < LEVELS.MEDIUM) continue;                       // non-intrusive
    // the verdict carries the value it judged (nested paths have no top-level field); older verdicts fall back to the input
    const value = r.value !== undefined ? r.value : String(fields?.[r.field]);
    const k = adviceKey(g.key, r.field, value);
    if (own(session.dismissed, k) || own(session.seen, k)) continue; // persisted dismissal · no repeat intervention
    const exempt = r.src === 'declared' || r.levelNum >= LEVELS.HIGH;
    if (!exempt && !budgetLeft) continue;                           // budget applies to observed suspicion only
    if (!exempt) budgeted += 1;
    items.push({ key: g.key, field: r.field, value, confidence: r.src, level: r.level, msg: r.msg });
  }
  if (budgeted) session.shown[g.key] = (own(session.shown, g.key) || 0) + 1;
  for (const it of items) session.seen[adviceKey(it.key, it.field, it.value)] = true;
  return items;
}

// ── Labels — the real output of the advice layer ───────────────────────────
//  accepted  = the user said "that was a typo" and corrected the value → true positive (candidate for exclusion from learning)
//  dismissed = "that value is normal" → hard evidence the value exists in the domain (drop from declaration candidates · candidate for learning)
//  abandoned = the user gave up the submit after the prompt → uninterpretable, not used in the verdict (decision (2))

/** A person's answer to advice: `accepted` = it was a typo and I corrected it · `dismissed` = the value is normal ·
 *  `abandoned` = I gave up the submit (not interpretable; never used in a verdict). */
export type AdviceOutcome = 'accepted' | 'dismissed' | 'abandoned';
/** A person's answer to one piece of advice. `user` (who answered) and `at` (when) let the aggregations count distinct people.
 *  People are counted by name after NFKC normalisation, removal of invisible format characters (zero-width space, soft
 *  hyphen), trimming and case folding, so `mallory`, `Mallory ` and `ｍａｌｌｏｒｙ` are one person; telling apart two accounts of one person is the host's job. A label without a usable `user` (absent, not a
 *  string, or blank after trimming) is anonymous: it counts toward sample sizes and rates, but never toward the
 *  number of distinct people — an anonymous label cannot be told apart from a named person's, so counting it as a second
 *  person would let one actor promote a field or move a numeric baseline alone. An adapter whose labels carry no user
 *  therefore never promotes and never applies numeric feedback (fail closed). */
export interface AdviceLabel {
  /** The action (handler name). */
  key: string;
  /** The field path the advice was about. */
  field: string;
  /** The value the advice was about, as a string. */
  value: string;
  /** What the person answered. */
  outcome: AdviceOutcome;
  /** Who answered. Absent, not a string, or blank = anonymous. */
  user?: string;
  /** When the person answered. The aggregations rely on the order of the list, not on this field. */
  at?: string | number;
}
// The person behind a label, as the quorums count people: one spelling per name. A value that is not a string names nobody —
//  `0`, `false` or an object would otherwise count as further people next to a real name.
const actorOf = (l: AdviceLabel): string | null => {
  const u: unknown = l?.user;
  if (typeof u !== 'string') return null;
  // Format characters (zero-width space, soft hyphen, joiners) are invisible: a name written with one is the same name
  const name = u.normalize('NFKC').replace(/\p{Cf}/gu, '').trim().toLowerCase();
  return name === '' ? null : name;
};

/** Record an outcome — a dismissal is applied to session suppression immediately. Persistence is the adapter's job (decision (4)). */
export function recordOutcome(session: AdviceSession, label: AdviceLabel): void {
  if (label.outcome === 'dismissed') session.dismissed[adviceKey(label.key, label.field, label.value)] = true;
}

/** What `acceptanceRate` returns. */
export interface AcceptanceRate {
  /** Labels that count: accepted + dismissed. */
  n: number;
  /** Labels with outcome `accepted`. */
  accepted: number;
  /** Labels with outcome `dismissed`. */
  dismissed: number;
  /** Counted separately; not part of `n` or `rate`. */
  abandoned: number;
  /** accepted / n, or 0 when n is 0. */
  rate: number;
}

/** Acceptance rate — the measured precision of advice. Abandoned outcomes are excluded from the denominator and only counted separately.
 *  @param actionKey count only the labels of this action. @default every label */
export function acceptanceRate(labels: AdviceLabel[], actionKey?: string): AcceptanceRate {
  let accepted = 0, dismissed = 0, abandoned = 0;
  for (const l of labels) {
    if (actionKey && l.key !== actionKey) continue;
    if (l.outcome === 'accepted') accepted += 1;
    else if (l.outcome === 'dismissed') dismissed += 1;
    else abandoned += 1;
  }
  const n = accepted + dismissed;
  return { n, accepted, dismissed, abandoned, rate: n ? accepted / n : 0 };
}

/** What `evaluatePromotion` returns. */
export interface PromotionEvaluation {
  /** True when the labels reached the thresholds and no dismissal followed. Eligibility is a statement for a person: nothing is
   *  declared or blocked by this function. */
  eligible: boolean;
  /** accepted / n over the labels read. */
  rate: number;
  /** Accepted and dismissed labels read (reading stops at the dismissal that demotes). */
  n: number;
  /** Distinct named people among the accepted labels. */
  users: number;
  /** Index (in the filtered list) of the label at which the thresholds were first met, or null. */
  promotedAt: number | null;
  /** Index of the first dismissal after that point, or null. */
  demotedAt: number | null;
}

/**
 * Is a field's advice precise enough that a person may declare the field (and so make its violations block)? The verdict is
 *  eligibility only: declarations are written by people, and nothing is edited automatically.
 *  Thresholds: acceptance rate >= `minRate` over >= `minN` accepted-or-dismissed labels, accepted by at least
 *  `minDistinctUsers` different named people (anonymous labels count toward n, not toward people) — one person must not be able to promote a field alone.
 *  `labels` must be in chronological order and concern one (key, field): pass `key`/`field` to filter a mixed list;
 *  a list that spans several (key, field) pairs without a filter throws (one field's labels must not promote another).
 *  One dismissal after the thresholds were met = demotion (demotedAt): keeping a block in place in the face of
 *   false-positive evidence is the mistake this rule exists to prevent, so demotion does not wait for the rate to be recomputed.
 *  @param opts.minRate @default 0.9
 *  @param opts.minN @default 30
 *  @param opts.minDistinctUsers @default 2 — a lower value is raised to 2
 */
export function evaluatePromotion(
  labels: AdviceLabel[],
  opts: { minRate?: number; minN?: number; minDistinctUsers?: number; key?: string; field?: string } = {},
): PromotionEvaluation {
  const minRate = opts.minRate ?? 0.9;
  const minN = opts.minN ?? 30;
  // the people floor is not lowered below two by an option: promotion by one person is what it exists to prevent
  const minUsers = Math.max(opts.minDistinctUsers ?? 2, 2);
  const list = labels.filter((l) => (opts.key === undefined || l.key === opts.key) && (opts.field === undefined || l.field === opts.field));
  const pairs = new Set(list.map((l) => JSON.stringify([l.key, l.field])));
  if (pairs.size > 1) throw new Error(`evaluatePromotion: labels span ${pairs.size} (key, field) pairs — pass opts.key and opts.field`);
  let accepted = 0, n = 0, promotedAt: number | null = null, demotedAt: number | null = null;
  const users = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const o = list[i].outcome;
    if (o !== 'accepted' && o !== 'dismissed') continue;             // abandoned (or unknown) is not used in the verdict
    if (promotedAt !== null && o === 'dismissed') { demotedAt = i; break; }
    n += 1;
    if (o === 'accepted') { accepted += 1; const a = actorOf(list[i]); if (a !== null) users.add(a); }
    if (promotedAt === null && n >= minN && accepted / n >= minRate && users.size >= minUsers) promotedAt = i;
  }
  const rate = n ? accepted / n : 0;
  return { eligible: promotedAt !== null && demotedAt === null, rate, n, users: users.size, promotedAt, demotedAt };
}

/**
 * Labels → learning feedback — a pure pre-processing step for learnFromEvents (input is not mutated).
 *  The self-improvement loop: people's answers to advice correct the sample for the next learning pass.
 *
 *  - accepted  (was a typo)    → **remove** the matching (key, field, value) field from the sample — a typo left in the
 *                                sample would pose as a normal value (a finer-grained form of the poisoning filter).
 *  - dismissed (normal value)  → **add one** synthetic sample — hard evidence the value exists in the domain. Membership is
 *                                what matters, so one is enough (the count is not evidence strength). Categorical: joins
 *                                `values`, so the "unseen" MEDIUM advice disappears for every user / numeric: the observed
 *                                anchor extends to that value.
 *  - abandoned                 → ignored (decision (2) — not used in the verdict).
 *  Conflicting labels for the same (key, field, value): **the chronologically last label wins** (labels are ordered by contract).
 *  A numeric field moves the magnitude anchor that decides blocking, so a label on a numeric field — whatever its value
 *   looks like — and a label on a numeric value take effect only when `numericQuorum` (default 2) distinct named people
 *   (labels with a user) gave that final outcome since the last opposite label. Otherwise one click could raise the 10×
 *   threshold for everyone (dismissed) or shrink it (accepted on a legitimate value). A dismissed value that is not a number
 *   never joins a numeric field (the same rule as for flagged history).
 *  Labels never change what kind a field is: when the labelled history would learn a field as another kind than the
 *   history without labels (numeric ↔ categorical) or not at all, the labels of that field are not applied. A field the
 *   history does not know yet is learned from its labels.
 *
 *  Feedback only acts on the observed path — the verdict is still capped at MEDIUM, and a closedDomains declaration
 *   violation (HIGH) is **not** lowered by labels because scoreField gives declarations precedence (structural guarantee).
 *   Dismissed evidence is only "data" for fixing a declaration; declarations are never auto-edited — that is a human's job.
 *  @param events the history. A label matches a top-level key of `fields`, so flatten nested inputs first (`flattenEvents`).
 *  @param labels in chronological order.
 *  @param opts.numericQuorum distinct named people a numeric label needs: a positive integer. @default 2
 *  @throws TypeError when `opts.numericQuorum` is given and is not a positive integer — a quorum that cannot be read is refused,
 *    never read as "no quorum"
 */
export function applyLabelsToEvents(events: GuardEvent[], labels: AdviceLabel[], opts: { numericQuorum?: number } = {}): GuardEvent[] {
  quorumOf(opts);
  if (!labels.some((l) => l.outcome === 'accepted' || l.outcome === 'dismissed')) return events.slice();
  const before = learnFromEvents(events);
  const kindOf = (k: string, f: string) => own(own(before, k) || {}, f)?.kind;
  const out = applyLabelsByKind(events, labels, opts, kindOf);
  const frozen = kindsChanged(before, learnFromEvents(out));
  return frozen.size ? applyLabelsByKind(events, labels.filter((l) => !frozen.has(JSON.stringify([l.key, l.field]))), opts, kindOf) : out;
}

// NaN, a string or an object would compare false against every count and switch the quorum off: refused instead
function quorumOf(opts: { numericQuorum?: number } | undefined): number {
  const q: unknown = opts?.numericQuorum;
  if (q === undefined) return 2;
  if (typeof q === 'number' && Number.isInteger(q) && q >= 1) return q;
  throw new TypeError(`numericQuorum must be a positive integer, got ${typeof q === 'number' ? String(q) : typeof q}`);
}

/** @internal — the (key, field) pairs, as JSON pairs, whose kind differs between two learnings, and the numeric fields that
 *  vanished from the second (a numeric profile is what the 10× check reads; a categorical field without a profile only loses
 *  advice). */
export function kindsChanged(before: Profiles, after: Profiles): Set<string> {
  const changed = new Set<string>();
  for (const k of Object.keys(before)) {
    for (const f of Object.keys(before[k])) {
      const now = own(own(after, k) || {}, f)?.kind;
      if (now === undefined ? before[k][f].kind === 'numeric' : now !== before[k][f].kind) changed.add(JSON.stringify([k, f]));
    }
  }
  return changed;
}

/** @internal — `applyLabelsToEvents` with the kind of each field given by the caller (the loader reads it from the whole
 *  history, flagged executions included). No check that the result keeps each field's kind: the caller does it. */
export function applyLabelsByKind(events: GuardEvent[], labels: AdviceLabel[], opts: { numericQuorum?: number }, kindOf: (key: string, field: string) => string | undefined): GuardEvent[] {
  const quorum = quorumOf(opts);
  // final label per value (chronologically last wins) and the distinct people behind that final outcome
  //  (anonymous labels count toward the final outcome but not toward the people behind it)
  const runs = new Map<string, { label: AdviceLabel; actors: Set<string> }>();
  for (const l of labels) {
    if (l.outcome !== 'accepted' && l.outcome !== 'dismissed') continue;
    const k = adviceKey(l.key, l.field, l.value);
    let cur = runs.get(k);
    if (cur && cur.label.outcome === l.outcome) cur.label = l;
    else runs.set(k, (cur = { label: l, actors: new Set() }));
    const a = actorOf(l);
    if (a !== null) cur.actors.add(a);
  }
  const final = new Map<string, AdviceLabel>();
  for (const [k, r] of runs) {
    const x = toNumber(r.label.value);
    const numericValue = x !== null && Number.isFinite(x);
    // whether a label touches the blocking anchor is decided by the field, not by how the label's value is written
    const numericField = kindOf(r.label.key, r.label.field) === 'numeric';
    if (numericField && !numericValue && r.label.outcome === 'dismissed') continue;
    if ((numericValue || numericField) && r.actors.size < quorum) continue;
    final.set(k, r.label);
  }
  const out: GuardEvent[] = [];
  for (const ev of events) {
    let fields = ev.fields;
    for (const [f, v] of Object.entries(ev.fields || {})) {
      if (final.get(adviceKey(ev.key, f, String(v)))?.outcome === 'accepted') {
        if (fields === ev.fields) fields = { ...ev.fields };  // copy-on-write (input stays immutable)
        delete fields[f];
      }
    }
    out.push(fields === ev.fields ? ev : { key: ev.key, fields });
  }
  for (const l of final.values()) {
    if (l.outcome === 'dismissed') out.push({ key: l.key, fields: { [l.field]: l.value } });
  }
  return out;
}
