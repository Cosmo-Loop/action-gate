// @cosmo-loop/action-gate core (guard) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Guard provider — learns field profiles from the host's audit history and exposes the runHandler input hook.
 *  Switches: `isGuardEnabled()` reads `ACTIONGATE_GUARD_ENABLED` for the host, which decides whether to inject the hook;
 *         makeInputGuard itself is not gated by it. Variables are read under the ACTIONGATE_ prefix only.
 *         What blocks: a violation of a declaration (a closed set the host wrote down, GuardPolicy.closedDomains) always
 *         does — a person stated the complete set, so there is nothing to trial. A HIGH that comes from observation (a number
 *         ten times beyond everything seen) blocks only when `ACTIONGATE_GUARD_ENFORCE=true` (read on every call); without
 *         it that verdict is reported and not blocked (shadow mode), because a sample can be wrong about what is normal.
 *  Learning source = the audit table's input of successful commands. Profiles are cached per guard instance (one per
 *         makeInputGuard call, so per database handle) with a TTL read at call time; an expired cache answers while one
 *         background load refreshes it, so no request waits for a reload after the first. An action with no history scores NONE.
 ******************************************************************************/
import { learnFromHistory, flattenEvents, guard, checkGuardPolicy, LEVELS, Profiles, GuardEvent, GuardLevel, GuardPolicy } from './fatfinger';
import { applyLabelsByKind, kindsChanged, AdviceLabel } from './advise';
import { envOf, settleHook } from '../runtime/runtime';
import type { PgQuery } from '../pg';

/** Helper for a host-side switch: true when `ACTIONGATE_GUARD_ENABLED` is exactly `true`. The core never consults it —
 *  `makeInputGuard` works whenever it is called; the host reads this to choose whether to inject the hook. */
export function isGuardEnabled(): boolean { return envOf('GUARD_ENABLED') === 'true'; }
/** Is enforce mode on? True when `ACTIONGATE_GUARD_ENFORCE` is exactly `true`. `makeInputGuard` reads it on every call: under
 *  enforce mode a HIGH that comes from observation blocks; without it that verdict is reported and not blocked. A declared
 *  closed-set violation blocks in either mode. */
export function isGuardEnforced(): boolean { return envOf('GUARD_ENFORCE') === 'true'; }

// Command execution history (audit table) → learning events.
//  Each execution carries the guard's verdict (guardLevel). Executions scored NONE — and history from before the guard,
//   which has no guardLevel — count whole. Flagged executions are admitted field by field (learnFromHistory): an
//   isolated numeric outlier never joins the baseline (otherwise LOW/MEDIUM non-blocked outliers would raise the ceiling
//   cycle by cycle — "boiling frog" poisoning), while new categorical values and steady growth are still learned.
//  Failed executions (ok=false, including guard blocks) are never learned.
const IDENT_RE = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/; // the audit table name is interpolated as an identifier — whitelist it
const COLUMN_RE = /^[a-z_][a-z0-9_]*$/;

/** Where and how much the guard learns from: the host's audit of executions, in a PostgreSQL table. */
export interface GuardSource {
  /** The audit table, optionally schema-qualified (interpolated as an identifier: lower-case letters, digits and `_` only, or
   *  the load throws). It must have a column `event` (the handler name) and a jsonb column `detail` holding what `runHandler`
   *  hands to `Deps.audit`: `input`, `ok`, `guardLevel`. @default env `ACTIONGATE_AUDIT_TABLE`, else `actiongate.audit_log` */
  table?: string;
  /** A prefix the host writes before the handler name in `event` (for example `app.` in `app.Order.cancel`); it is stripped
   *  to get the handler name. @default env `ACTIONGATE_AUDIT_EVENT_PREFIX`, else none */
  eventPrefix?: string;
  /** How many of the most recent successful executions of each action are read, so a load is bounded however long the audit
   *  grows. The window is per action: a busy action cannot push another action's history out of it.
   *  @default env `ACTIONGATE_GUARD_MAX_ROWS`, else 5000 (also for a value that is not a positive integer) */
  maxRows?: number;
  /** The column that orders rows by recency (an identity or a timestamp). The default is the physical row order, which
   *  follows insertion for an append-only table; a view has no `ctid`, so name a column there.
   *  @default env `ACTIONGATE_AUDIT_ORDER_COLUMN`, else `ctid` */
  orderBy?: string;
  /** People's answers to advice (accepted = was a typo, dismissed = normal value), read on every load and applied to the
   *  history before learning — the feedback path of the advice layer (`@cosmo-loop/action-gate/advise`). @default none */
  labels?: () => AdviceLabel[] | Promise<AdviceLabel[]>;
  /** How long a load may take. A load that has not settled by then counts as failed: a caller that waits for it gets a
   *  verdict from the declarations alone (level at least LOW, with a reason saying so), and the next call retries. A result
   *  that arrives later is still used. At most two timed-out loads stay open: while two are, or for a short back-off after a
   *  timeout (the TTL, between 1 and 30 seconds), a caller is judged on the declarations at once and no query is started; the
   *  first call after that retries. A load that failed outright is retried by the next call as before. A finite value above
   *  2147483647 (the longest timer delay) is read as that. @default 10000 (also for a value that is not a finite positive
   *  number, `Infinity` and `NaN` included) */
  loadTimeoutMs?: number;
  /** Called when a background refresh fails and when a load times out (the guard keeps answering meanwhile). It may return a
   *  promise; a throw or a rejection is ignored. @default console.warn */
  onError?: (e: unknown) => void;
}

function maxRowsOf(s: GuardSource): number {
  const v = s.maxRows ?? Number(envOf('GUARD_MAX_ROWS'));
  return Number.isInteger(v) && v > 0 ? v : 5000;
}

/** Learn field profiles from the host's audit table: the most recent `maxRows` successful executions of each action that
 *  recorded an input. Executions the guard scored NONE (and history from before the guard) count whole; executions it flagged
 *  are admitted field by field (`learnFromHistory`); failed executions are never learned. Labels are applied by the rules of
 *  `applyLabelsToEvents`, with each field's kind read from the history without labels: they never change a field's kind.
 *  Throws a TypeError, before any query, when `src` is given and is not an object (a bare table name, for example); throws
 *  when the table or order column is not a plain identifier, and when the query or the `labels` function fails.
 *  @param pg the host's PostgreSQL query function.
 *  @param src where to read. @default {} — the environment, else the defaults of `GuardSource` */
export async function loadProfiles(pg: PgQuery, src: GuardSource = {}): Promise<Profiles> {
  // A JavaScript caller's bare table name is refused rather than guessed at: reading the wrong table would teach the guard the
  // wrong history without any error.
  if (src != null && typeof src !== 'object') throw new TypeError('loadProfiles: src must be a GuardSource object (for example { table })');
  const s: GuardSource = src || {};
  const table = s.table ?? envOf('AUDIT_TABLE') ?? 'actiongate.audit_log';
  const prefix = s.eventPrefix ?? envOf('AUDIT_EVENT_PREFIX') ?? '';
  const order = s.orderBy ?? envOf('AUDIT_ORDER_COLUMN') ?? 'ctid';
  if (!IDENT_RE.test(table)) throw new Error(`audit table identifier invalid: ${table}`);
  if (!COLUMN_RE.test(order)) throw new Error(`audit order column invalid: ${order}`);
  // The window is taken per action: with one window for all actions, a flood of one cheap command would push every other
  //  action's history out, and an action without history scores NONE.
  const rows = await pg<{ event: string; input: unknown; level?: string | null }>(`
    SELECT event, input, level FROM (
      SELECT event, detail->'input' AS input, coalesce(detail->>'guardLevel','NONE') AS level,
             row_number() OVER (PARTITION BY event ORDER BY ${order} DESC) AS recent
      FROM ${table}
      WHERE detail ? 'input' AND detail->>'ok' = 'true'
    ) per_action
    WHERE recent <= $1
    ORDER BY event, recent`, [maxRowsOf(s)]);
  // The order is fixed so the same history always teaches the same profiles: past MAX_TRACKED_VALUES distinct values a
  //  categorical set is dropped, and which rows were read first must not depend on the query plan.
  const trusted: GuardEvent[] = [], flagged: GuardEvent[] = [];
  for (const r of rows) {
    if (!r.input || typeof r.input !== 'object' || Array.isArray(r.input)) continue; // an input is a field map; a bare array has no field names
    const ev = String(r.event);
    const e: GuardEvent = { key: prefix && ev.startsWith(prefix) ? ev.slice(prefix.length) : ev, fields: r.input as Record<string, unknown> };
    (r.level === undefined || r.level === null || r.level === 'NONE' ? trusted : flagged).push(e);
  }
  const labels = s.labels ? await s.labels() : [];
  const plain = learnFromHistory(trusted, flagged);
  if (!labels.length) return plain;
  // Labels match (key, path, value), so the history is flattened to paths first. A dismissal adds evidence to the
  //  trusted side; an acceptance removes the value from both sides (the synthetic dismissals appended to the flagged
  //  side are dropped — they are already on the trusted side). A field's kind is what the history without labels learns,
  //  flagged executions included, so a label on a numeric field needs the quorum however its value is written.
  const kindOf = (k: string, f: string) => (Object.prototype.hasOwnProperty.call(plain, k) && Object.prototype.hasOwnProperty.call(plain[k], f) ? plain[k][f].kind : undefined);
  const fl = flattenEvents(flagged);
  const labelled = learnFromHistory(applyLabelsByKind(flattenEvents(trusted), labels, {}, kindOf), applyLabelsByKind(fl, labels, {}, kindOf).slice(0, fl.length));
  // Labels never change a field's kind or remove a numeric profile: such a field keeps the profile it has without labels.
  for (const pair of kindsChanged(plain, labelled)) {
    const [k, f] = JSON.parse(pair) as [string, string];
    if (!Object.prototype.hasOwnProperty.call(labelled, k)) labelled[k] = Object.create(null);
    labelled[k][f] = plain[k][f];
  }
  return labelled;
}

// TTL read at call time (a host that loads its env after importing the package still gets its value); an invalid value falls back to the default.
function ttlMs(): number { const v = Number(envOf('GUARD_TTL_MS')); return Number.isFinite(v) && v > 0 ? v : 300000; }

// Profiles older than this many TTLs are not used: a refresh that keeps failing must not let the guard judge on ever
//  older history without anyone noticing, so past this age the caller waits for a load (and gets its error).
const MAX_STALE_TTLS = 10;

// A load that never settles (a lock wait, a connection that died without a reset) must not hold the guard: past this time
//  it counts as failed, so the shared load is released and the next call starts another.
const DEFAULT_LOAD_TIMEOUT_MS = 10000;
// setTimeout holds a signed 32-bit delay: a longer one fires after 1 ms, which would turn "wait as long as it takes" into
//  "every load times out". A longer bound waits for the longest delay a timer can hold.
const MAX_TIMER_MS = 2_147_483_647;
// Loads that timed out but have not settled keep a connection busy. At most this many stay open: past it, a caller re-waits
//  on the newest of them instead of opening another query, so a database that hangs cannot drain the host's pool.
const MAX_HUNG_LOADS = 2;
class GuardLoadTimeout extends Error {
  constructor(ms: number) { super(`input guard: profile load did not settle within ${ms} ms`); this.name = 'GuardLoadTimeout'; }
}

// invalidateGuard() bumps a generation that every guard instance compares against, so one call drops every instance's
//  profiles — including a load that is in flight when it is called (its result is discarded, not cached).
let _generation = 0;
/** Drop the learned profiles of every guard made by `makeInputGuard`, including a load in flight: the next call of each guard
 *  waits for a fresh load. Call it when the audit history was corrected and the correction must take effect at once. */
export function invalidateGuard(): void { _generation += 1; }

/** What the guard made by `makeInputGuard` returns — an `InputGuardVerdict` with two more fields. */
export interface InputGuardResult {
  /** True when the command must not run: the level is HIGH and it comes from a declaration, or enforce mode is on. */
  block: boolean;
  /** The highest level among the fields. */
  level: GuardLevel;
  /** Per-field reasons (`field: message`), most severe first, for the caller, the audit and the model: they describe the
   *  submitted value only. When the history did not load in time, a last reason says that only declarations were checked. */
  reasons: string[];
  /** The deciding reason (`reasons[0]`), or null when nothing was flagged. */
  top: string | null;
  /** Operator detail (observed statistics behind each reason). Other users' data — log it, never show it to a caller or a model. */
  detail: string[];
}

/** Build the input guard a host injects as `Deps.inputGuard`: `guard` over profiles learned from the host's audit table.
 *  `block` is true for a HIGH that comes from a declaration (a closed set the host wrote down) whatever the environment says,
 *  and for a HIGH that comes from observation only when `ACTIONGATE_GUARD_ENFORCE=true` (read on every call); otherwise an
 *  observed HIGH is returned as suspicion, which `runHandler` and `runCopilot` pass on to the audit, the decision trail and
 *  the confirmation card. Without a policy only observation remains: a categorical field never reaches HIGH, and a numeric
 *  field reaches it only at 10× or more beyond every observed magnitude over a minimum sample.
 *
 *  Profiles are kept per guard (create one per database handle, once — not per request) for `ACTIONGATE_GUARD_TTL_MS`
 *  (default 300000, read at call time). The first call, and the first after `invalidateGuard()`, wait for a load; after the
 *  TTL the current profiles keep answering while one background load refreshes them. Profiles older than ten TTLs are not
 *  used: the call waits for a load. The returned function rejects when a load it has to wait for fails — `runHandler` then
 *  refuses the command with code `ERROR` (fail closed). A load that does not settle within `GuardSource.loadTimeoutMs`
 *  (default 10000) counts as failed and is reported to `onError`; a caller that waits for it gets a verdict from the
 *  declarations alone, at least LOW (so it is never run without a person), with a reason that says so. A later call retries
 *  the load, except within a short back-off after a timeout or while two timed-out loads are still open: then it is judged
 *  on the declarations at once and starts no query, so a database that hangs cannot take more of the host's connections.
 *  @param pg the host's PostgreSQL query function (see `GuardSource` for the table it reads).
 *  @param policy the host's declarations: closed sets and identifier fields. @default none — observation only
 *  @param src where and how much to learn from. @default the environment, else the defaults of `GuardSource`
 *  @throws TypeError at once when `policy` does not have the shape `GuardPolicy` declares (see `guard`): a host learns of a
 *    mistyped declaration when it builds the guard, not from a command that was let through */
export function makeInputGuard(pg: PgQuery, policy?: GuardPolicy, src?: GuardSource): (key: string, input: Record<string, unknown>) => Promise<InputGuardResult> {
  // The copy that was checked is the one every call uses: the host's object is not read again
  const pol = checkGuardPolicy(policy);
  let profiles: Profiles | null = null;
  let at = 0;
  let gen = -1;
  let failedAt = -Infinity;
  let loading: Promise<{ p: Profiles; startGen: number }> | null = null;
  // Loads that timed out and are still open, oldest first.
  const hung: { settled: boolean }[] = [];
  // The reporter is the host's: whether it throws or returns a promise that rejects (an async alert sender, called exactly when
  //  the database hangs), its failure must not surface as an exception or an unhandled rejection that ends the process
  const report = (e: unknown) => {
    const ignore = () => { /* nowhere left to report it */ };
    try { settleHook((src?.onError ?? ((x: unknown) => console.warn('[action-gate] input guard: profile load failed', x)))(e), ignore); } catch { ignore(); }
  };
  const timeoutMs = () => { const v = src?.loadTimeoutMs; return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, MAX_TIMER_MS) : DEFAULT_LOAD_TIMEOUT_MS; };
  const backoff = (ttl: number) => Math.max(1000, Math.min(ttl, 30000));
  // One load at a time per instance: concurrent callers share it; a failed or timed-out load is not cached. A result that
  //  arrives after its timeout is still taken (it is the newest history there is), unless the profiles were invalidated.
  // A new load may start unless timed-out loads are still open and either MAX_HUNG_LOADS of them are, or the last one timed
  //  out within the back-off: a database that hangs then holds at most that many connections, and a caller is not made to
  //  wait out another timeout on it. A load that failed outright left nothing open, so it never holds the next one back.
  const mayStart = (ttl: number) => hung.length === 0 || (hung.length < MAX_HUNG_LOADS && Date.now() - failedAt > backoff(ttl));
  const start = () => {
    const startGen = _generation;
    const ms = timeoutMs();
    const entry = { settled: false };
    const done = () => { entry.settled = true; const i = hung.indexOf(entry); if (i >= 0) hung.splice(i, 1); };
    const run = loadProfiles(pg, src).then((p) => {
      done();
      if (startGen === _generation) { profiles = p; at = Date.now(); gen = startGen; }
      return { p, startGen };
    }, (e) => { done(); failedAt = Date.now(); throw e; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (entry.settled) return;
        failedAt = Date.now(); hung.push(entry);
        const e = new GuardLoadTimeout(ms); report(e); reject(e);
      }, ms); // not unref'd: a caller awaiting a verdict must get one even when nothing else keeps the process alive
    });
    const tracked = Promise.race([run, expired]).finally(() => { clearTimeout(timer); if (loading === tracked) loading = null; });
    run.catch(() => { /* after a timeout nobody waits on the load itself; its failure was the timeout's */ });
    loading = tracked;
    return tracked;
  };
  // null = the load timed out: the caller judges on declarations alone
  const load = async (): Promise<Profiles | null> => {
    for (let attempt = 0; ; attempt++) {
      const ttl = ttlMs();
      if (profiles && gen === _generation && Date.now() - at <= ttl * MAX_STALE_TTLS) {
        // Expired by TTL only: answer from the current profiles and refresh in the background (stale-while-revalidate),
        //  so no request waits for a reload. A failed refresh is reported and retried no sooner than a short back-off.
        if (Date.now() - at > ttl && !loading && Date.now() - failedAt > backoff(ttl) && mayStart(ttl)) {
          start().catch((e) => { if (!(e instanceof GuardLoadTimeout)) report(e); }); // a timeout was reported when it fired
        }
        return profiles;
      }
      // No profiles yet, invalidated, or older than MAX_STALE_TTLS: the caller waits — a decision is never made on profiles
      //  known to be outdated.
      if (attempt > 3) throw new Error('input guard: profiles kept being invalidated while loading');
      if (!loading && !mayStart(ttl)) return null; // the history is not loading in time: judge on declarations, open no query
      let r: { p: Profiles; startGen: number };
      try { r = await (loading ?? start()); } catch (e) { if (e instanceof GuardLoadTimeout) return null; throw e; }
      if (r.startGen === _generation) return r.p;
      // invalidated while loading: the result may predate the change — load again
    }
  };
  return async (key: string, input: Record<string, unknown>): Promise<InputGuardResult> => {
    const loaded = await load();
    const g = guard(loaded ?? {}, key, input || {}, pol);
    const reasons = g.reasons.map((r) => `${r.field}: ${r.msg}`);
    const detail = g.reasons.filter((r) => r.detail).map((r) => `${r.field}: ${r.detail}`);
    // A declaration is the host's own statement of what is allowed: its violation is refused in every mode
    const declared = g.reasons.some((r) => r.levelNum === LEVELS.HIGH && r.src === 'declared');
    let level = g.level;
    if (!loaded) {
      // The observed checks could not run. That is not a clean verdict: at least LOW, so the command is shown to a person
      //  (an automatic run needs a guard that saw nothing), and the reason says why.
      reasons.push('input guard: the history did not load in time — only declarations were checked');
      detail.push(`observed checks skipped: profile load exceeded ${timeoutMs()} ms`);
      if (LEVELS[level] < LEVELS.LOW) level = 'LOW';
    }
    return { block: g.level === 'HIGH' && (declared || isGuardEnforced()), level, reasons, top: reasons[0] || null, detail };
  };
}
