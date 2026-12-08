// @action-gate ui — pure functions (no React, unit-tested): trace merging, execution observations, observation-data parsing
import type { AgentObservation, AgentResult, AgentStep, ExecResult, PendingAction, Turn, TurnExecution } from './types';

/** Trace of a turn continued via [Continue] = previous steps + the command the person executed (observation) + new steps.
 *  If the last previous step proposed the same action and has no observation yet, attach the observation there; otherwise add one execution step */
export function mergeTrace(prev: AgentStep[], execObs: AgentObservation | undefined, next: AgentStep[]): AgentStep[] {
  if (!execObs) return [...prev, ...next];
  const last = prev[prev.length - 1];
  const withExec: AgentStep[] = last && last.proposal.action?.name === execObs.name && !last.observation
    ? [...prev.slice(0, -1), { ...last, observation: execObs }]
    : [...prev, { step: execObs.step, proposal: { claims: 0, action: { name: execObs.name, kind: 'command' } }, answer: null, dropped: [], observation: execObs, retrieved: [], ms: 0 }];
  return [...withExec, ...next];
}

// The observation rule of the core (copilot/summarize.ts: cutAtTokenBoundary and summarizeObservation), copied because this package
//  does not depend on the core. The two must give the same text for the same value: examples/ui/turns.ts compares the rule below
//  (BOUNDARY through retreat) with the core's text, comments and types aside, and runs both on shared vectors.
//  A cut must not leave half a token behind (98 of 98765, 1 of "1 000 000", 412 of "412 thousand", 2026 of "2026년 12월 2일"):
//  the fragment would read as a different value, and a claim could be grounded on it.

/** Literal appended to a cut summary. It carries no digits and no token fragment, so a cut never invents a number or code that grounding could match */
export const TRUNCATION_MARKER = ' …[truncated]';
// Token boundaries: whitespace and JSON structure. Everything between two of them is one token (a number with its sign and decimals, a code, a date, a word)
const BOUNDARY = /[\s"{}[\],]/;
// Zero-width no-break space, vertical tab and form feed match \s, but nothing is drawn for them and the grounding check removes
//  them (9\uFEFF99 reads as 999): they do not end a token
const NOT_DRAWN = /[\u000B\u000C\uFEFF]/;
const isWhite = (ch: string | undefined) => ch !== undefined && !NOT_DRAWN.test(ch) && /\s/.test(ch);
const endsToken = (ch: string) => !NOT_DRAWN.test(ch) && BOUNDARY.test(ch);
const THREE_DIGITS = /^\d{3}(?!\d)/;
const SCALE_WORD = /^(?:hundred|thousand|lakh|million|crore|billion|trillion)/i;
// A magnitude letter set apart from its number ("412 K", "412 bn") is read with it as one figure
const SCALE_LETTER = /^(?:k|K|M|B|bn|mn)(?![\p{L}\p{N}_]|[-.][\p{L}\p{N}_])/u;
const KO_MAGNITUDE = /^[십백천만억조十百千万萬億亿兆]/;
const KO_SMALL: Record<string, number> = { 십: 1, 백: 2, 천: 3, 十: 1, 百: 2, 千: 3 };
const KO_BIG: Record<string, number> = { 만: 4, 억: 8, 조: 12, 万: 4, 萬: 4, 億: 8, 亿: 8, 兆: 12 };
const koExp = (small: string | undefined, big: string | undefined) => (small ? KO_SMALL[small]! : 0) + (big ? KO_BIG[big]! : 0);
const KO_HEAD = /([십백천十百千])?([만억조万萬億亿兆])$|([십백천十百千])$/;
const KO_NEXT = /^(\d{1,4})(?:([십백천十百千])?([만억조万萬億亿兆])|([십백천十百千]))/;
// A date or time written out in parts (2026년 12월 2일, 2026年12月2日 with spaces, "2026. 12. 2.", 10시 30분, 2 Dec 2026)
const DATE_PART = /\d[년월시분年月時时点分.]$/;
const DATE_NEXT = /^\d{1,2}[월일분초月日分秒.]/;
const DAY = /\d(?:st|nd|rd|th)?$/;
const MONTH_NAME = /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/;

/** Where to try next when a cut before index `i` would split a token; `i` itself when the cut is fine */
function retreat(s: string, i: number): number {
  const a = s[i - 1]!, b = s[i]!;
  // a comma between digit groups is a thousands separator, not JSON punctuation: "1,234" must not be left as "1" or "1,"
  if (b === ',' && /\d/.test(a) && THREE_DIGITS.test(s.slice(i + 1, i + 5))) return i - 1;
  if (a === ',' && i >= 2 && /\d/.test(s[i - 2]!) && THREE_DIGITS.test(s.slice(i, i + 4))) return i - 1;
  // white space inside a figure: one space between digit groups ("1 000 000"), a magnitude word or letter after a number
  //  ("412 thousand", "412 K", "412 만"), a smaller East Asian part after a larger one ("3억 5천만"), a date or time in parts.
  //  `from`..`to` is the run of white space the cut falls into; a cut that may not fall there moves in front of the figure
  let from = i, to = i;
  while (from > 0 && isWhite(s[from - 1])) from--;
  while (to < s.length && isWhite(s[to])) to++;
  if (to > from && from > 0) {
    const before = s[from - 1]!, after = s.slice(to, to + 9);
    const oneSpace = to - from === 1 && !/[\t\n\r]/.test(s[from]!);
    if (/\d/.test(before) && ((oneSpace && THREE_DIGITS.test(after)) || SCALE_WORD.test(after) || SCALE_LETTER.test(after) || KO_MAGNITUDE.test(after))) return from - 1;
    // "1만 2만 3만" are three figures: a part joins the one before only when its magnitude is smaller and its digits fit under it
    const head = KO_HEAD.exec(s.slice(Math.max(0, from - 2), from));
    const next = head ? KO_NEXT.exec(after) : null;
    if (head && next) {
      const high = koExp(head[1] ?? head[3], head[2]), low = koExp(next[2] ?? next[4], next[3]);
      if (low < high && next[1]!.length <= high - low) return from - 1;
    }
    if (oneSpace && DATE_PART.test(s.slice(Math.max(0, from - 2), from)) && DATE_NEXT.test(after)) return from - 1;
    if (oneSpace && DAY.test(s.slice(Math.max(0, from - 3), from)) && MONTH_NAME.test(after)) return from - 1;
  }
  return !endsToken(a) && !endsToken(b) ? i - 1 : i;
}

/** Cut a summary text to at most max characters (marker included) at a token boundary. omitted = number of characters left out (kept out of the text itself).
 *  A single token longer than the limit is dropped whole; the marker is never shortened, so a limit below its length — or one
 *  that is not a number — leaves the marker alone, with omitted the whole length */
export function truncateSummary(s: string, max = 4000): { summary: string; omitted?: number } {
  if (s.length <= max) return { summary: s };
  // `room > 0` is false for NaN as well
  const room = Math.floor(max) - TRUNCATION_MARKER.length;
  let cut = room > 0 ? room : 0;
  for (let next = cut > 0 ? retreat(s, cut) : cut; next !== cut; next = cut > 0 ? retreat(s, cut) : cut) cut = Math.max(0, next);
  return { summary: s.slice(0, cut) + TRUNCATION_MARKER, omitted: s.length - cut };
}

/** Observation summary of a value, exactly as the server loop writes one: a string as it is, anything else as its JSON (a BigInt
 *  as its digits, a value JSON cannot express as a fixed text), cut by truncateSummary. max: default 4000, also when it is not a
 *  finite number of at least 1 */
export function summarizeObservation(value: unknown, max = 4000): { summary: string; omitted?: number } {
  let s: string | undefined;
  try { s = typeof value === 'string' ? value : JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)); }
  catch { return { summary: '[result could not be serialised]' }; }
  if (s === undefined) s = 'undefined';
  const limit = typeof max === 'number' && Number.isFinite(max) && max >= 1 ? Math.floor(max) : 4000;
  return truncateSummary(s, limit);
}

/** Result of a command the person executed → observation (carried into the next ask's history). summary has the same cap and marker as the server loop */
export function execObservation(history: AgentObservation[], name: string, input: Record<string, unknown>, res: ExecResult, max = 4000): AgentObservation {
  const step = history.reduce((m, h) => Math.max(m, h.step), 0) + 1;
  const { summary, omitted } = res.success ? summarizeObservation(res.data, max) : truncateSummary(`execution failed ${res.code ?? ''}: ${res.error ?? ''}`, max);
  // kind is set: the core treats an observation without kind as a query, whose input is not evidence (a confirmed card is always a command)
  return { step, name, input, kind: 'command', ok: !!res.success, summary, ...(omitted !== undefined ? { omitted } : {}) };
}

/** Whatever a transport or browser handler returned → an ExecResult. Anything that is not an object is a failed execution, never a crash of the turn */
export function asExecResult(v: unknown): ExecResult {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as ExecResult;
  return { success: false, code: 'ERROR', error: 'the executor returned no result' };
}

/** Handler lookup by own property only — an action name such as "constructor" must never reach Object.prototype */
export function ownHandler<H>(map: Record<string, H> | undefined, name: string | undefined): H | undefined {
  if (!map || typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(map, name)) return undefined;
  const h = map[name];
  return typeof h === 'function' ? h : undefined;
}

/** Confirmation card text → the input to execute. Only a JSON object is accepted; an empty or blank text is refused (it must not silently become {}) */
export function parseActionText(text: string): { ok: true; input: Record<string, unknown> } | { ok: false; code: 'INVALID_JSON' } {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, code: 'INVALID_JSON' };
  try {
    const p: unknown = JSON.parse(text);
    if (p && typeof p === 'object' && !Array.isArray(p)) return { ok: true, input: p as Record<string, unknown> };
  } catch { /* fall through */ }
  return { ok: false, code: 'INVALID_JSON' };
}

/** Whether the turn, as it is NOW, may be executed. ref is what the caller holds (a turn snapshot or an id): a snapshot whose pending action is not the current one is stale */
export function canExecute(cur: Turn | null | undefined, ref?: Turn | number): PendingAction | null {
  if (!cur || cur.running || cur.continuing || cur.executing || cur.execObs) return null;
  const pa = cur.out?.pendingAction;
  if (!pa) return null;
  if (ref && typeof ref === 'object') {
    const snap = ref.out?.pendingAction;
    const same = snap === pa || (!!snap && !!pa.proposalId && snap.proposalId === pa.proposalId);
    if (!same) return null;
  }
  return pa;
}

/** Whether the turn, as it is NOW, may be resumed (an execution is recorded and nothing is in flight) */
export function canResume(cur: Turn | null | undefined): boolean {
  return !!cur && !!cur.out && !!cur.execObs && !cur.running && !cur.continuing && !cur.executing;
}

/** Client auto-run budget of one turn: client-pending auto-runs and client actions count against the same cap */
export interface ClientAutoState { count: number; last?: string }
/** Decide whether a client-pending action marked auto may run without a person. It stops (the card stays for a person) when the per-turn cap is reached
 *  or when the same action with the same input was the previous auto-run of the turn — the server evidently did not take the result into account, and repeating it would loop */
export function clientAutoDecision(state: ClientAutoState | undefined, name: string, input: Record<string, unknown>, max: number): { run: true; next: ClientAutoState } | { run: false; reason: string } {
  const count = state?.count ?? 0;
  let key: string; try { key = `${name} ${JSON.stringify(input)}`; } catch { key = `${name} ?`; }
  if (!(count < max)) return { run: false, reason: `auto-run limit (${max} per turn) reached — waiting for confirmation` };
  if (state?.last === key) return { run: false, reason: 'the same action was proposed again right after its auto-run — waiting for confirmation' };
  return { run: true, next: { count: count + 1, last: key } };
}

/** Decide whether a client action (an observation the server marked `client: true`) may run its browser handler. It counts against
 *  the same per-turn cap as client auto-runs and runs nothing once the cap is reached */
export function clientActionDecision(state: ClientAutoState | undefined, max: number): { run: true; next: ClientAutoState } | { run: false; reason: string } {
  const count = state?.count ?? 0;
  if (!(count < max)) return { run: false, reason: `client action limit (${max} per turn) reached — not run` };
  return { run: true, next: { count: count + 1, ...(state?.last !== undefined ? { last: state.last } : {}) } };
}

/** Observation summary (JSON string) → data; otherwise the string as is */
export function parseObservationData(summary: string): unknown {
  try { return JSON.parse(summary); } catch { return summary; }
}

/** Initial input of the confirmation card — the proposed input as an object (a JSON string is accepted too). If the host supplies normalize, it is applied afterwards */
export function seedActionInput(input: unknown, normalize?: (o: Record<string, unknown>) => Record<string, unknown>): Record<string, unknown> {
  let o: Record<string, unknown> = {};
  if (input && typeof input === 'object' && !Array.isArray(input)) o = { ...(input as Record<string, unknown>) };
  else if (typeof input === 'string') { try { const p = JSON.parse(input); if (p && typeof p === 'object' && !Array.isArray(p)) o = p; } catch { /* empty object */ } }
  return normalize ? normalize(o) : o;
}

/** Token usage of two calls of one turn, added up. A cache counter appears when either call reported it */
function sumUsage(a: AgentResult['usage'] | undefined, b: AgentResult['usage'] | undefined): AgentResult['usage'] {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const out: AgentResult['usage'] = { input: n(a?.input) + n(b?.input), output: n(a?.output) + n(b?.output), steps: n(a?.steps) + n(b?.steps) };
  if (a?.cacheRead !== undefined || b?.cacheRead !== undefined) out.cacheRead = n(a?.cacheRead) + n(b?.cacheRead);
  if (a?.cacheWrite !== undefined || b?.cacheWrite !== undefined) out.cacheWrite = n(a?.cacheWrite) + n(b?.cacheWrite);
  return out;
}

/** Default resume merge: the trace (earlier steps, the execution, the new steps) and the token usage of both calls; everything else
 *  comes from the new result. Anything else the host wants merged (result rows etc.) goes through the mergeResume option */
export function mergeResumeDefault<R extends AgentResult>(prev: R, next: R, execObs: AgentObservation | undefined): R {
  return { ...next, trace: mergeTrace(prev.trace, execObs, next.trace), usage: sumUsage(prev.usage, next.usage) };
}


/** Failure reason of an execution result, or null when it succeeded. Host convention: a successful result whose data.rtnResult is set and not 'OK' is a failure (reason data.rtnMessage) */
function execFailure(r: ExecResult): string | null {
  if (!r.success) return r.error || r.code || 'execution failed';
  const d = (r.data && typeof r.data === 'object' ? r.data : {}) as { rtnResult?: unknown; rtnMessage?: unknown };
  if (d.rtnResult && d.rtnResult !== 'OK') return String(d.rtnMessage ?? d.rtnResult);
  return null;
}
/** Host convention: a command result whose top-level field outcome is 'partial' (data rows that merely contain such a field do not count) */
function isPartial(data: unknown): boolean {
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return false; } }
  return !!data && typeof data === 'object' && !Array.isArray(data) && (data as { outcome?: unknown }).outcome === 'partial';
}

/** Turn outcome verdict (truthfulness contract) — derived only from observations and execution results, never from the model's wording.
 *   running: in progress · pending: waiting on the confirmation card · failed: the last confirmed execution failed, or the last command observation failed, or the loop ended rejected/error/budget,
 *   or it ended answered with reason 'refused' (the gate refused the last proposal) or 'model-output' (the response was unreadable)
 *   · partial: the last command's result has outcome 'partial' · done: any other success.
 *   A command is any observation whose kind is not exactly 'query'. A failed query does not fail the turn; it is reported as the reason of 'done'.
 *   Executions are read from turn.executions, which survives the resume, so the verdict does not flip to 'done' after the model continues.
 *   The host shows this value as a badge separate from the model's answer (the user sees the machine verdict whatever the model says) */
export type TurnOutcome = 'running' | 'pending' | 'done' | 'partial' | 'failed';
export function turnOutcome(t: { running: boolean; continuing?: boolean; executing?: boolean; out?: AgentResult; exec?: ExecResult; execObs?: AgentObservation; executions?: TurnExecution[]; error?: string }): { outcome: TurnOutcome; reason?: string } {
  if (t.running || t.continuing || t.executing) return { outcome: 'running' };
  if (t.error) return { outcome: 'failed', reason: t.error };
  const o = t.out; if (!o) return { outcome: 'failed', reason: 'no result' };
  const execs: { result: ExecResult }[] = [...(t.executions ?? [])];
  if (t.exec && execs[execs.length - 1]?.result !== t.exec) execs.push({ result: t.exec });
  const lastExec = execs[execs.length - 1];
  const execFail = lastExec ? execFailure(lastExec.result) : null;
  if (o.status === 'needs-confirm' && !t.exec) return execFail ? { outcome: 'pending', reason: `previous command failed: ${execFail}` } : { outcome: 'pending' };
  if (execFail) return { outcome: 'failed', reason: execFail };
  if (o.status === 'rejected' || o.status === 'error' || o.status === 'budget') return { outcome: 'failed', reason: o.error ?? o.status };
  // 'answered' with a reason is not a completed request: the gate refused the last proposal and nothing ran after it, or the
  //  model's response could not be read at all. Whatever the answer text says, the request was not carried out
  if (o.reason === 'refused') {
    const last = [...o.history].reverse().find((h) => h.rejected);
    return { outcome: 'failed', reason: last ? `${last.code ? last.code + ': ' : ''}${last.summary.slice(0, 200)}` : (o.error ?? 'refused') };
  }
  if (o.reason === 'model-output') return { outcome: 'failed', reason: o.error ?? 'the model response could not be read' };
  const obs = [...o.history, ...(t.execObs && !o.history.includes(t.execObs) ? [t.execObs] : [])].filter((h) => !h.rejected);
  const cmds = obs.filter((h) => h.kind !== 'query');
  const lastCmd = cmds[cmds.length - 1];
  if (lastCmd && !lastCmd.ok) return { outcome: 'failed', reason: lastCmd.summary.slice(0, 200) };
  if ((lastExec && isPartial(lastExec.result.data)) || (lastCmd && isPartial(lastCmd.summary))) return { outcome: 'partial', reason: (lastCmd?.summary ?? '').slice(0, 200) || undefined };
  const lastQuery = obs.filter((h) => h.kind === 'query').pop();
  if (lastQuery && !lastQuery.ok) return { outcome: 'done', reason: `a query failed: ${lastQuery.summary.slice(0, 200)}` };
  return { outcome: 'done' };
}
