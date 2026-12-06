// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Agent loop (runAgent) — chains single-shot runCopilot proposals into steps: "propose → gate → (auto-run query) → observe → re-propose".
 *  · One step = one runCopilot call. The gates (citation, PDP, input guard, tiering) are unchanged — the loop only feeds results
 *    forward outside the gate and holds no authority of its own.
 *  · Only an action whose kind is exactly 'query' runs automatically. Anything else is a command: the loop stops and returns
 *    `needs-confirm` (a person runs it, appends the observation to history and calls runAgent again to continue). The one
 *    exception is the host's opt-in for sandboxed commands (autoCommands); a run that used it reports `autonomous: true`.
 *  · Termination: `answered` when the model replies without an action, `needs-confirm` on a command, `rejected` after
 *    consecutive refusals, `budget` when the step budget or the time budget is spent or the host aborts the turn, `error`
 *    when something threw. runAgent itself never rejects: whatever happened, the caller gets the history and trace so far.
 *    Where the status alone does not say what happened (an answer that follows a refusal, a response that could not be read,
 *    which budget, an abort) `reason` does.
 *  · Observation evidence (obs:N): when the model grounds a claim in an observation of this run it marks `cites:["obs:2"]`.
 *    The deterministic check (groundInObservation, in ./grounding) requires the claim's numbers, dates, status tokens and codes to appear,
 *    as whole tokens, in the result of the cited observation; otherwise the claim is dropped as OBS_MISMATCH, or kept with
 *    requiresConfirm where the evidence is real but ambiguous or the sentence holds something the check cannot read. Knowledge-node citations go through the knowledge gate as before;
 *    a claim that cites both is judged by both, and the answer keeps the order the model wrote it in. Every observation is
 *    read once per judged step; a claim is compared one by one with the first 16 observations it cites, and what it states of
 *    any further one is looked for in the results of the whole run (found there, it goes to a person).
 *  · The trace records the proposal, gate verdict, observation summary and token usage per step (a human-readable decision log).
 ******************************************************************************/
import { runCopilot, type CopilotModel, type CopilotRequest, type CopilotRetriever, type HandlerCatalog, type ModelInput, type ModelProposal, type ModelReadMeta, type ProposalRejectCode, type TokenUsage } from './copilot';
import { normalizeProposal, type NormalizedAction, type NormalizedClaim } from './normalize';
import type { KB } from '../knowledge/kb';
import type { TierPolicy } from '../knowledge/gate';
import { compactHistory } from './prompt';
import { summarizeObservation } from './summarize';
import { canonText, ground, indexView, mergeIndex, newIndex, readClaim, readEvidence, scan, isStatusWord, writtenDates, type Evidence, type Grounding, type ObsIndex } from './grounding';
export { summarizeObservation } from './summarize';
import { runHandler, lintHandlerDefCached, gateDef, safeLog, monotonicNow, type Deps, type HandlerDef, type Principal, type StdResult } from '../runtime/runtime';
import { registry } from '../runtime/registry';

/** One thing that happened in the run: a query result, a command result, a refusal. `obs:N` in a claim's cites names its `step`. */
export interface AgentObservation {
  /** Step number — the N of `obs:N`. */
  step: number;
  /** Action that ran, or the name of the refused proposal. */
  name: string;
  /** Input the action ran with. It counts as evidence only for a command a person confirmed (`kind: 'command'` and not `auto`):
   *  a query's input and an auto-run command's input are text the model wrote and nobody checked. */
  input?: unknown;
  /** Whether the action succeeded. A claim citing a failed observation must state the failure. */
  ok: boolean;
  /** Result JSON, or the refusal / error reason. Shown to the model verbatim. A result longer than `summaryChars` is cut at a
   *  token boundary and ends with ` …[truncated]` (the summary, mark included, is then at most `summaryChars` characters). */
  summary: string;
  /** Number of characters left out of `summary`. Kept in its own field on purpose: a number written by the loop must never be
   *  mistaken for something the action returned. */
  omitted?: number;
  /** Failure code of an execution that did not succeed (`DENIED`, `INVALID`, `GUARD`, `ERROR`, or `ABANDONED` when the time budget
   *  ran out first) — or, on a refusal (`rejected`), the gate's reason code for the proposal (`UNKNOWN_HANDLER`, `DENIED`, …). */
  code?: string;
  /** Refused by the gate — nothing ran. A refusal is evidence of one thing only, that it happened: a claim citing it is never
   *  accepted as grounded. It is kept for a person (`requiresConfirm`) at best, and dropped when it rests on refusals alone
   *  without saying that they were refused. */
  rejected?: boolean;
  /** On a refusal: the input as proposed. It is not shown to the model and it is not evidence; the names in it let a sentence
   *  that reports the refusal say what was refused. */
  proposed?: unknown;
  /** Kind of the action that ran. A host that appends an observation to `history` MUST set it: without `kind: 'command'` the input is not evidence. */
  kind?: 'query' | 'command';
  /** The command ran without a person's confirmation (autoCommands). A host MUST keep this flag when it passes the observation back. */
  auto?: boolean;
}

/** An input-guard verdict other than NONE, carried to whoever decides next (the confirmation card, the record). */
export interface AgentGuardNote {
  /** The guard's level as the host's guard names it (anything but `NONE`). */
  level: string;
  /** The guard's reasons, as text. */
  reasons: string[];
}

/** A command the gate allowed and a person has to decide on. It carries what a confirmation card needs to show so that the
 *  click is a decision: what the action does, what it will act on, which permission and scope the gate checked, and whether the
 *  proposal followed text the model had read from the system. The host adds what only it knows (the object's current state, the
 *  person's own request). */
export interface AgentPendingAction {
  /** Handler name. */
  name: string;
  /** The input as proposed. The person may edit it; the executor (`runHandler`) checks whatever is submitted again. */
  input: Record<string, unknown>;
  /** Always `'command'`: only a command waits for a person. */
  kind: 'command';
  /** Always true: the action has not run and must not run before a person confirms it. */
  requiresConfirm: true;
  /** Human-readable remark of the gate (why it waits, for example that the auto-run limit was reached). */
  note?: string;
  /** The gate's suspicion about the input, when the input guard raised anything above NONE without blocking: show it on the card. */
  guard?: AgentGuardNote;
  /** What the action does, from its definition (`HandlerDef.desc`). */
  desc?: string;
  /** The permission the gate checked for this principal. */
  permission?: string;
  /** The scope the permission was checked on: the dimension, the input field that carries the value, and the value as proposed.
   *  Absent for a command that is declared scope-free. If the person changes that field, the executor asks the decision function again. */
  scope?: { type: string; field: string; value: string };
  /** Steps of the observations (results, not refusals) the model had been shown when it proposed this — in this call and in the
   *  history passed in. A proposal that follows observations may have been steered by text inside them, so a card should say so.
   *  Empty when the proposal followed none. */
  afterObservations: number[];
}

/** A claim the gate kept. `requiresConfirm` means "not proven — show it as needing a human check and never act on it automatically". */
export interface AgentClaim {
  /** The sentence, exactly as the model wrote it. */
  text: string;
  /** Human-readable account of what was checked. Not a contract: branch on `requiresConfirm` and `cites`, not on this text. */
  evidence: string;
  /** What the claim cited, normalised (`obs:N` for observations). */
  cites?: string[];
  /** Present (and true) when the claim was kept without being proven: its evidence is real but ambiguous, or there was nothing to check. */
  requiresConfirm?: boolean;
  /** Why the claim needs a person, for a person. Human-readable; present with `requiresConfirm`. */
  note?: string;
}
/** A claim the gate dropped. Branch on `code`; `reason` is the same code followed by `:` and the detail, kept as one string for
 *  readers that log it. */
export interface AgentDroppedClaim {
  /** The sentence, exactly as the model wrote it. */
  text: string;
  /** `code`, or `code:detail` — `OBS_MISMATCH:<tokens>`, `OBS_FAILED:<steps>`, `OBS_REFUSED:<steps>`, `OBS_NOT_FOUND`, or a
   *  knowledge-gate code. */
  reason: string;
  /** The stable code alone: `OBS_NOT_FOUND`, `OBS_REFUSED`, `OBS_FAILED`, `OBS_MISMATCH`, a knowledge-gate code
   *  (`UNGROUNDED`, `FABRICATED`, `UNVERIFIED`, `TIER_DENIED`, `MISMATCH`, `MALFORMED`, `KNOWLEDGE_OFF`) or `UNJUDGED`. */
  code: string;
  /** What follows the code in `reason`, when anything does: the tokens that were not found (`OBS_MISMATCH`, the first five), or
   *  the steps cited (`OBS_FAILED`, `OBS_REFUSED`, written `#N`: the first 16, then `+M` for the rest). For display — it
   *  contains text the model wrote. */
  detail?: string;
  /** What the claim cited, normalised (`obs:N` for observations). */
  cites?: string[];
}

/** The action a step proposed and the gate's verdict on it, as recorded in the trace. */
export interface AgentStepAction {
  /** Handler name as proposed. */
  name?: string;
  /** `'query'` or `'command'` as the core handles the action; absent when the handler is unknown. */
  kind?: string;
  /** The input as proposed — also for a refused proposal. */
  input?: Record<string, unknown>;
  /** True when the gate refused the proposal. */
  rejected?: boolean;
  /** On a refusal: the reason code. */
  code?: ProposalRejectCode;
  /** The permission the handler declares. */
  permission?: string;
  /** The scope value the gate checked, when the input carried a valid one. */
  scope?: string;
  /** On a refusal: human-readable detail. Not a contract. */
  reason?: string;
  /** Present when the input guard raised anything above NONE: on a refusal with code `GUARD`, or as suspicion on an allowed command. */
  guard?: AgentGuardNote;
}

/** One step of the turn, as recorded in `AgentResult.trace`: what the model proposed, what the gate said, what was observed. */
export interface AgentStep {
  /** Step number, continuing from the history passed in. */
  step: number;
  /** What the model proposed in this step. */
  proposal: {
    /** Number of claims the model made (kept + dropped). */
    claims: number;
    /** The proposed action and the gate's verdict on it (null = the step proposed none). */
    action: AgentStepAction | null;
    /** How the model adapter read the response, when it says: `failed` = it was not a proposal (not JSON, cut off at the token
     *  limit, a refusal) and the step carries an empty one. */
    meta?: ModelReadMeta;
    /** Entries of the model output that were not shaped like a proposal and were dropped or reshaped before the gate saw it. */
    malformed?: number;
  };
  /** Claims of this step the gate kept, in the order the model wrote them (null = none). */
  answer: AgentClaim[] | null;
  /** Claims of this step the gate dropped, with the reason code. */
  dropped: AgentDroppedClaim[];
  /** What running (or refusing) the proposed action produced. Absent when the step proposed no action or stopped at a command. */
  observation?: AgentObservation;
  /** This step's command ran without confirmation (autoCommands). */
  auto?: boolean;
  /** Ids of the knowledge nodes retrieved for the model in this step. */
  retrieved: string[];
  /** Token usage of this step's model call, when the adapter reports it. */
  usage?: TokenUsage;
  /** Time spent on the proposal and its gating, in milliseconds. The action's own run time is `execMs`. */
  ms: number;
  /** Time the step's action took to run, in milliseconds (absent when nothing ran). */
  execMs?: number;
}

/** How a turn ended. See `AgentResult.status`. */
export type AgentStatus = 'answered' | 'needs-confirm' | 'rejected' | 'budget' | 'error';

/** What the status alone does not say about how a turn ended. See `AgentResult.reason`. */
export type AgentEndReason = 'refused' | 'model-output' | 'steps' | 'time' | 'aborted';

/** What `runAgent` returns — always, whatever happened during the turn. */
export interface AgentResult {
  /** The request text this turn answered. */
  request: string;
  /** How the turn ended: `answered` (no further action), `needs-confirm` (a command waits in `pendingAction`), `rejected`
   *  (the gate refused `maxRejects` proposals in a row), `budget` (cut short by the step budget, the time budget or the host's
   *  abort signal — `reason` says which), `error` (something threw; see `error`). */
  status: AgentStatus;
  /** Set when `status` needs a qualifier — machine-readable, branch on it rather than on `error`:
   *  - `refused`: the gate refused the last action the model proposed and nothing ran after it, so what was asked was not
   *    carried out, or not in full. Comes with `rejected` (the model kept proposing) and with `answered` (the model stopped
   *    proposing; its account of the refusal, if any, is in `answer` marked `requiresConfirm`). The refusal is the last entry
   *    of `history`.
   *  - `model-output`: an `answered` turn with nothing in it because the model's response could not be read as a proposal
   *    (see `trace[n].proposal.meta`). Not an answer: retry, or raise the adapter's token limit.
   *  - `steps` / `time` / `aborted`: what cut a `budget` turn short — the step budget, the time budget, or the host's abort
   *    signal (`RunAgentOptions.signal`). The history and trace so far are valid, and the run can be continued from them.
   *  Absent on a plain answer, a pending command and an error. */
  reason?: AgentEndReason;
  /** Claims the gate kept, in the order the model wrote them (null = nothing survived). */
  answer: AgentClaim[] | null;
  /** True when any kept claim carries `requiresConfirm`. */
  answerRequiresConfirm: boolean;
  /** Claims of the last step the gate dropped, each with its reason code. */
  droppedClaims: AgentDroppedClaim[];
  /** The proposed command awaiting a person, with what a confirmation card needs to show (see `AgentPendingAction`). */
  pendingAction: AgentPendingAction | null;
  /** Every observation of the run so far — pass it as `history` to continue the run. */
  history: AgentObservation[];
  /** One entry per step of this call: the decision log. */
  trace: AgentStep[];
  /** Token totals of this call; `steps` counts the model calls that returned. */
  usage: TokenUsage & { steps: number };
  /** Why the turn ended, for `rejected`, `budget`, `error` and an unreadable model response. Human-readable: branch on `status` and `reason`. */
  error?: string;
  /** Measured, not declared: true when at least one command of this run (this call or the history passed in) executed without
   *  a person's confirmation. Always false unless the host opted in through `autoCommands`. */
  autonomous: boolean;
  /** How many commands of this run executed without a person's confirmation. */
  autoRuns: number;
  /** Set when the time budget ran out, or the host aborted the turn, while a call was still in flight. The loop stopped waiting.
   *  `phase: 'proposal'`: the model call was told to stop through the signal it was given (an adapter that ignores the signal
   *  keeps running until its own timeout; its answer is discarded). `phase: 'execution'`: a handler cannot be cancelled — it
   *  may still complete, and the action's outcome is unknown to this result. */
  abandoned?: { step: number; phase: 'proposal' | 'execution'; action?: string };
}

/** Options of `runAgent`. `model` and `deps` are required; everything else has a default. */
export interface RunAgentOptions {
  /** The proposer. Untrusted: whatever it returns is shape-normalised and gated. */
  model: CopilotModel;
  /** The host's hooks: decision function, input guard, audit, database handle, logger. */
  deps: Deps;
  /** Action catalogue. Every entry is linted; an invalid definition is refused as `HANDLER_INVALID`. @default the global registry */
  catalog?: HandlerCatalog;
  /** Evidence retriever. It changes what the model sees, never whether a claim is accepted. The request does not change during
   *  a call, so it is asked once and every step sees the same evidence. @default the core's lexical retriever */
  retriever?: CopilotRetriever;
  /** Knowledge corpus held by the host — falls back to the env path when omitted. */
  kb?: KB;
  /** Audience → citable tiers, applied to `req.context.audience` in every step. Passing a policy opts the host in to tiers: a
   *  request without an audience may then cite nothing. @default TIER_POLICY without opting in: an audience is mapped by it, and
   *  a request without an audience is not restricted. Passing any policy, TIER_POLICY included, opts in */
  tierPolicy?: TierPolicy;
  /** Observations from a previous call of the same run, including the result of a command a person ran. Server-held: never the client's copy. */
  history?: AgentObservation[];
  /** Step budget. @default 8 */
  maxSteps?: number;
  /** Consecutive refusals allowed before the run ends as `rejected`. @default 2 */
  maxRejects?: number;
  /** Time budget for the whole call in milliseconds (positive, finite). It also bounds a model call or an action that is still
   *  in flight: the loop stops waiting and reports the call in `AgentResult.abandoned`. Once it is spent no action is started,
   *  also not one whose execution-time checks were still running. @default 180000 */
  timeoutMs?: number;
  /** Longest observation summary in characters, truncation mark included; a longer result is cut at a token boundary. @default 4000 */
  summaryChars?: number;
  /** Truncate older observations shown to the model (per-step cost): only the last one is verbatim, earlier ones are cut to this
   *  many chars (0 = no truncation). The loop's history and grounding checks use the full text. @default 800 */
  olderObsChars?: number;
  /** Sandboxed auto-run: a command for which this returns exactly `true` does not stop at needs-confirm but runs like a query and feeds its observation forward.
   *  It is asked only about definitions that declare `sandbox: true`, and never when the input guard raised suspicion — those wait for a person.
   *  It answers at once: a predicate that throws, or returns anything but `true` — a promise included — leaves the command to a person.
   *  It receives the definition the step acts on: the catalogue's own object when defineHandler made it, otherwise a frozen copy.
   *  Permission, input validation, guard and audit still go through runHandler. What the click also provided is gone, though: nobody
   *  confirmed the input, so an auto-run command's input is not evidence for a claim. @default none — every command stops */
  autoCommands?: (def: HandlerDef) => boolean;
  /** Cap on auto-run commands per run; beyond it the loop falls back to needs-confirm. The run includes the `history` passed in:
   *  its entries marked `auto` count, and so does any other entry this call's predicate would run without a person — a host that
   *  rebuilt its history may have lost the mark, and a cap that restarts with every call is no cap. @default 40 */
  maxAuto?: number;
  /** Abort the turn from outside (the client went away, the person pressed stop). The loop checks it before every step and
   *  before running an action, and stops waiting for a call in flight when it fires: the turn ends as `budget` with
   *  `reason: 'aborted'` and the history and trace so far. An action is never started after the signal fired; a model call in
   *  flight is told to stop through the signal the model function receives. Whatever is passed is asked for its `aborted` property
   *  and only exactly `false` means "not fired": a value of another shape, or one that cannot be read, stops the turn. Only a
   *  signal that can be listened to interrupts a call in flight. @default none */
  signal?: AbortSignal;
  /** Clock in milliseconds, for tests. Only differences are used (the time budget, step and action durations).
   *  @default a monotonic clock — the time budget is not affected when the system clock is set back or forward */
  now?: () => number;
  /** Called once per step, when the step is complete — after its action ran or was refused, so a slow action delays the call.
   *  It is not awaited. A callback that throws, or whose promise rejects, is logged and never ends the turn. */
  onStep?: (s: AgentStep) => void | Promise<void>;
}

const OBS_REF = /^obs:(\d+)$/i;
/** Expressions that state the failure of the cited attempt — a claim citing a failed observation must contain one of them to be
 *  accepted (Korean and English). The list holds no word that is the success report of some action: "취소됐습니다" is what a
 *  cancellation that worked sounds like, and so are "rejected", "denied" and "refused" for an action that rejects, denies or
 *  refuses. Those words report a refusal by the gate (REFUSAL_WORDS); they do not unlock a failed step's error text. */
const FAIL_WORDS = /실패|못했|못 했|못함|않았|안 됐|안됐|안 되|오류|에러|권한 없|불가|시간 초과|fail|error|(?:permission|access) (?:was |is )?denied|could not|couldn't|unable|timed out|did not (?:finish|complete)|outcome (?:is )?unknown|not (?:saved|done|performed|applied)/i;
/** Phrases that negate a failure word. A success statement citing a failed observation would otherwise pass FAIL_WORDS on the very
 *  word it negates: "no error", "without any errors or failures", "error-free", "errors: 0", "did not fail", "never failed" ·
 *  "오류 없이", "오류는 없습니다", "에러가 없었습니다", "실패가 아닙니다", "오류가 발생하지 않았습니다", "실패하지 않았습니다" (the noun,
 *  a particle or none, then a form of 없다 or 아니다, or a verb in its negative form).
 *  No two adjacent quantifiers may match the same whitespace: the text is the model's, of any length, and such a pair backtracks quadratically. */
const NEGATED_FAIL = new RegExp([
  String.raw`\b(?:no|without|zero|0)\s+(?:any\s+)?(?:errors?|failures?|problems?)(?:\s+(?:or|and|nor)\s+(?:errors?|failures?|problems?))*\b`,
  String.raw`\b(?:errors?|failures?|problems?)[- ]free\b`,
  String.raw`\b(?:errors?|failures?)\s*(?:[:=]\s*)?(?:0|none|nil)\b`,
  String.raw`(?:\b(?:not|never)|n(?:'|’)t)\s+fail(?:ed|s|ing)?\b`,
  String.raw`(?:오류|에러|실패|문제)(?:가|는|도|이|은)?\s*(?:없|아니|아님|아닙|(?:발생하|일어나|생기|나|하|되)지\s*않)`,
].join('|'), 'gi');
const failed = (text: string) => FAIL_WORDS.test(String(text).replace(NEGATED_FAIL, ' '));
/** More ways of saying that something was not allowed or did not happen ("cannot", "was not executed", "lacks the permission",
 *  "권한이 없어", "was denied", "거부"). Read only for a claim that cites a refused proposal: such a claim is never accepted as
 *  grounded, so this list can be wider than FAIL_WORDS, which unlocks a failed observation's error text as evidence. */
const REFUSAL_WORDS = new RegExp([
  String.raw`\bcannot\b|\bcan(?:'|’)?t\b|\bcan not\b|\bnot (?:allowed|permitted|authori[sz]ed|possible|available)\b|\bblocked\b|\bforbidden\b|\bprohibited\b|\bunauthori[sz]ed\b`,
  String.raw`\b(?:was|were|is|are|been|be)(?: not|n(?:'|’)t) (?:\w+(?:ed|en)|made|done|run|shown|sent|put)\b`,
  String.raw`\b(?:no|without|lacks?|lacking|missing|insufficient)\s+(?:\S+\s+){0,3}?(?:permissions?|access|rights?|authori[sz]ation|privileges?)\b`,
  String.raw`\b(?:do(?:es)?(?: not|n(?:'|’)t)) (?:have|hold)\b`,
  String.raw`권한(?:이|은|도|을)?\s*(?:없|부족)|수\s*없|거절|거부|차단|취소됐`,
  String.raw`\bdenied\b|\breject|\brefus`,
].join('|'), 'i');
const saysRefused = (text: string) => failed(text) || REFUSAL_WORDS.test(String(text).replace(NEGATED_FAIL, ' '));
/** Words that state the failure of an attempt for most actions and the success of a few: "the cancellation was denied" reports
 *  a failure, "the request was rejected" is what a rejection that worked sounds like — and words that say something cannot be
 *  done ("cannot", "can't", "수 없"), which is how an executor words its refusal ("status PLANNED cannot be cancelled") and how
 *  an honest answer repeats it, but also what a success story may say about something else ("it was cancelled and cannot be
 *  restored") — and the plain negation of a predicate, which is how a sentence says that something was not done ("was not
 *  cancelled", "wasn't", "never"; 않-, 못, 안 되- in any ending). They are not failure words (FAIL_WORDS), so they never make
 *  a failed step's error text plain evidence. A sentence that cites a failed step and says no more than this may be the
 *  honest report of that failure: it is compared with the step like a failure report and always handed to a person.
 *  The Korean stems are matched whatever ending follows: 않 is a syllable of no other word, 못 of 잘못 ("by mistake") only,
 *  and 안 되- is 안 before any syllable that begins 되 or 돼 (됩, 된, 될, 됐, 돼 …: the syllables U+B3FC to U+B433). */
const MAYBE_FAIL_WORDS = /거부|거절|반려|\bdenied\b|\breject|\brefus|\bcannot\b|\bcan(?:'|’)?t\b|\bcan not\b|\bnot\b|n(?:'|’)t\b|\bnever\b|수(?:가|는|도)?\s{0,3}없|않|(?<!잘)못|(?<![가-힣])안\s?[\uB3FC-\uB433]/i;
const maybeFailed = (text: string) => MAYBE_FAIL_WORDS.test(String(text).replace(NEGATED_FAIL, ' '));
/** A sentence repeats an error text when it holds this many consecutive telling words of it (all of them when the text has fewer) */
const QUOTE_WORDS = 3;
/** The loop's own lead of a failed step's summary; what follows it is the action's error text */
const FAILED_LEAD = /^execution failed [A-Z_]{1,40}: /;
/** A word, or words and digits joined into one code or figure by a hyphen, a point, a slash or a colon */
const QUOTE_TOKEN = /[\p{L}\p{N}_]+(?:[-./:][\p{L}\p{N}_]+)*/gu;
/** The telling words of a text, in lower case: the words that say what happened. What names the object is left out — a code
 *  or a figure (anything that holds a digit: "WO-102" is one name, not the words "wo" and "102") and a word in capitals (a
 *  status, a code) — because a sentence about the same object holds those whatever it says: "order WO-102 was cancelled"
 *  repeats nothing of "order WO-102 is locked by planning". `capitals`: keep the words in capitals, for comparing with an
 *  error text that is written in capitals throughout and so has no status words to tell by. */
function tellingWords(text: string, capitals = false): string[] {
  const out: string[] = [];
  for (const m of canonText(text).matchAll(QUOTE_TOKEN)) {
    if (/\p{N}/u.test(m[0])) continue;
    for (const part of m[0].split(/[-./:_]+/)) if (part && (capitals || !/^\p{Lu}{2,}$/u.test(part))) out.push(part.toLowerCase());
  }
  return out;
}
/** Every run of `n` consecutive words, joined */
function runsOf(words: string[], n: number): Set<string> {
  const runs = new Set<string>();
  for (let i = 0; i + n <= words.length; i++) runs.add(words.slice(i, i + n).join(' '));
  return runs;
}
/** The runs of QUOTE_WORDS consecutive telling words of a failed step's error text — of two words when it has no more; an
 *  error text with a single telling word is too little to recognise a quotation by. */
function errorRuns(o: AgentObservation): ErrorRuns {
  const text = resultText(o).replace(FAILED_LEAD, '');
  const capitals = /\p{Lu}/u.test(text) && !/[\p{Ll}\p{Lo}]/u.test(text);
  const words = tellingWords(text, capitals);
  const n = Math.min(QUOTE_WORDS, words.length);
  return { n, capitals, runs: n >= 2 ? runsOf(words, n) : new Set() };
}
/** `n`: how many words make a run · `capitals`: the error text is written in capitals throughout (see tellingWords) */
interface ErrorRuns { n: number; capitals: boolean; runs: Set<string> }

// ───────────────────────── Observation summaries ─────────────────────────
// The cut itself lives in ./summarize (the prompt side shortens text by the same rule). What stays here is reading a summary back:
// the mark at its end is the loop's, not something the action returned.
/** The loop's own truncation mark (the current literal, and the counted form older histories carry) */
const TRUNCATION_MARK = /^…(?:\[truncated\]|\(\+\d{1,16} chars (?:omitted|truncated)\))$/;
/** No text TRUNCATION_MARK matches is longer than this */
const TRUNCATION_MARK_MAX = 40;
/** `s` without the loop's truncation mark at its end. The mark is looked for where it can be — the last few characters — and not
 *  with a pattern over the whole text: a summary is a result of any length, and a pattern that starts with optional whitespace
 *  backtracks quadratically on a long run of it. */
function withoutTruncationMark(s: string): string {
  const body = s.trimEnd();
  const at = body.lastIndexOf('…');
  return at !== -1 && body.length - at <= TRUNCATION_MARK_MAX && TRUNCATION_MARK.test(body.slice(at)) ? body.slice(0, at) : s;
}

/** What an observation's result says, without the loop's truncation mark (a mark is not something the action returned) */
const resultText = (o: AgentObservation): string => withoutTruncationMark(String(o.summary ?? ''));
/** The texts of one observation that count as evidence for a claim.
 *  - A failed observation is evidence only for a claim that states the failure ("pressed SAVE but it was refused" is a fact about the attempt).
 *  - The result always counts. The input counts only for a command a person confirmed: a write's result usually lacks the changed
 *    values (request number, column, new value), they live in the input, and the person saw that input on the card. A query's input
 *    and an auto-run command's input are free text the model composed and nobody checked — citing figures carried in them would
 *    launder them (Perf.byLine{date:"999 good units"} → empty result → "999" cited as an observation). An observation without
 *    `kind` (history restored by a host) is treated as a query (fail closed).
 *  - Of a failed confirmed command only the names in the input count, neither its figures nor its status words: "the update
 *    failed, but it has 99999" must not pull a number out of the input on the strength of one failure word, nor "…but it is
 *    PASS" a state. The input is read by the same reader as a claim, so a figure is left out in whatever form the claim could
 *    quote it — full-width, with a unit, as a date. A sentence that names a status word of such an input is never accepted as
 *    grounded and is not dropped for it either: it goes to a person as naming what was asked for.
 *  The result and the input are read separately (TurnEvidence), each once per judged turn; this function gives the input's part. */
function inputEvidence(o: AgentObservation): Evidence | undefined {
  if (o.kind !== 'command' || o.auto === true || o.input === undefined || o.input === null) return undefined;
  let inp = '';
  try { inp = typeof o.input === 'string' ? o.input : JSON.stringify(o.input) ?? ''; } catch { inp = ''; }
  // What a failed command was asked to set is not what the system holds: "the override failed, but LOT-0919 is PASS" must not
  // take its PASS from the input any more than "…but it has 99999" its number. A status word of such an input is kept apart
  // as what was asked for: the honest report names it too ("could not set LOT-0919 to PASS"), so the sentence goes to a person
  return { text: inp, namesOnly: !o.ok, asked: !o.ok };
}

/** The figures and status words a text holds, as the reader names them (the digits of a number or chain, a date, a figure with
 *  its magnitude; a word that is, or carries, a status) */
function valuesIn(text: string): Set<string> {
  const out = new Set<string>();
  scan(writtenDates(canonText(text)), (t) => {
    if (t.kind === 'figure') out.add(t.run);
    else if (t.kind === 'scaled' || t.kind === 'date') out.add(t.text.toLowerCase());
    else if (t.kind === 'monthday') out.add(`--${t.text}`);
    else if (t.kind === 'word' && isStatusWord(t.text)) out.add(t.text);
  });
  return out;
}

/** What a refused proposal leaves behind for a sentence that reports the refusal: the gate's reason and code, the action's name and
 *  the names in the input as proposed. The figures of the proposal do not count — nobody confirmed it, and "the change to 900 was
 *  refused" and "it was refused; the total is 900" are the same tokens. That holds wherever the model put them: in the input, in
 *  the action's name, in the name of an input field — and where the gate's reason repeats that name ("handler not found:
 *  Wo.adjustQty 900"). The status words of the proposal do not count either: "it is PASS now, although the override was denied"
 *  names a state nobody set. A status counts when the gate's reason or code states it of its own accord, not when the reason
 *  repeats the action's name or a field name the model made up. The input is model text of any length, so it is cut like an
 *  observation. */
function refusalRecord(o: AgentObservation): Evidence[] {
  let inp = '';
  try { inp = o.proposed === undefined || o.proposed === null ? '' : typeof o.proposed === 'string' ? o.proposed : JSON.stringify(o.proposed) ?? ''; } catch { inp = ''; }
  const name = String(o.name ?? '');
  let keys = '';
  try { keys = o.proposed !== null && typeof o.proposed === 'object' ? Object.keys(o.proposed).join('\n') : ''; } catch { keys = ''; }
  const written = valuesIn(`${name}\n${keys}`);
  return [
    { text: resultText(o), skip: written },
    { text: String(o.code ?? '') },
    { text: name, namesOnly: true, noStatus: true },
    { text: withoutTruncationMark(summarizeObservation(inp, 4000).summary), namesOnly: true, noStatus: true },
  ];
}

const NOTE_PROSE = 'no number or identifier to check against the observation — grounding cannot reach this sentence, needs a human check';
const NOTE_ELSEWHERE = 'not grounded in the observation it cites — its numbers and identifiers were found in other observations of this run; check which result the sentence is about';
const NOTE_REFUSAL = 'reports a proposal the gate refused — nothing ran, and what the sentence names is what was proposed, not what the system holds; needs a human check';
const NOTE_COCITED = 'cites a proposal the gate refused without saying so — check that the sentence does not describe it as done';
const NOTE_MAYBE_FAILED = 'cites an attempt that failed and says it was denied, rejected or refused, or that something cannot be done or was not done, or repeats the error text — that may report the failure, or be said beside a success story; needs a human check';
/** How many of the observations a claim cites are compared with it one by one. A claim may cite any number of steps, and
 *  what it states is looked up in the result of each: without a bound the cost of one claim is its tokens times its
 *  citations. The first CITED_SPAN — in the order of the run — are compared one by one; what a claim states of the others
 *  is looked for in the results of the whole run (one merged index), and found there it goes to a person. The check that a
 *  cited step failed or was refused reads every citation. */
const CITED_SPAN = 16;
const noteBeyondSpan = (cited: number) => `cites ${cited} observations and is compared one by one with the first ${CITED_SPAN} only — its numbers and identifiers were found in the results of this run, not in those ${CITED_SPAN}; check which results the sentence is about`;
const NOTE_NODE_WEAK = 'the cited knowledge node shares too little with the sentence to support it — grounded in the observation only, needs a human check';

/** The kinds of doubt of a soft verdict, for the evidence line (the order is fixed so the line reads the same from run to run) */
const DOUBT_ORDER = ['short tokens', 'letter case', 'joined statuses', 'asked values', 'longer tokens', 'range ends', 'signs', 'magnitudes', 'suffixes', 'number readings', 'half days', 'attached numbers', 'spaced groups', 'spaced marks', 'decimal commas', 'list markers', 'spaced letters', 'unreadable characters'];
const softKind = (g: Grounding): string => DOUBT_ORDER.filter((label) => g.doubts?.some((d) => d.label === label)).join(' and ');
/** Why a sentence with a soft verdict goes to a person. It names the tokens — the first few: they are the model's text, and a note is for reading */
const softNote = (g: Grounding): string => (g.doubts ?? []).map((d) => d.note).join(' · ');

/** A dropped claim before its reason is split into code and detail (done once, where the verdicts are merged) */
type Dropped = Omit<AgentDroppedClaim, 'code' | 'detail'>;
type Judged = { keep: AgentClaim; unchecked?: true } | { drop: Dropped };
/** The observations of the history that carry one step number, in the order of the run: the ones that ran, the refused
 *  proposals, and whether one of those that ran failed. `at`: where the first of them stands in the history. */
interface StepGroup { step: number; at: number; ran: AgentObservation[]; refused: AgentObservation[]; failed: boolean }
/** The evidence of one judged turn, read once. Every text that can be evidence — the result of an observation, the input of a
 *  confirmed command, the record of a refusal — is read into an index of its own the first time a claim needs it, and every
 *  later claim of the turn reuses that index, whichever observations it cites together. Nothing is read per claim or per set
 *  of citations: a claim is compared with a view over the indices of what it cites. */
interface TurnEvidence {
  result: Map<AgentObservation, ObsIndex>;
  input: Map<AgentObservation, ObsIndex | null>;
  record: Map<AgentObservation, ObsIndex>;
  /** The word runs of a failed step's error text (errorRuns) */
  errors: Map<AgentObservation, ErrorRuns>;
  /** The history by step number, so that a claim finds what it cites without reading the history */
  steps?: Map<number, StepGroup>;
  /** The results of every step of the run that ran, merged: the ones that succeeded, and the ones that failed */
  ranOk?: ObsIndex;
  ranFailed?: ObsIndex;
}
const newTurnEvidence = (): TurnEvidence => ({ result: new Map(), input: new Map(), record: new Map(), errors: new Map() });
const indexOfTexts = (texts: Evidence[]): ObsIndex => { const ix = newIndex(); for (const ev of texts) readEvidence(ix, ev); return ix; };
function resultIndex(cache: TurnEvidence, o: AgentObservation): ObsIndex {
  let ix = cache.result.get(o);
  if (!ix) { ix = indexOfTexts([{ text: resultText(o) }]); cache.result.set(o, ix); }
  return ix;
}
function inputIndex(cache: TurnEvidence, o: AgentObservation): ObsIndex | null {
  let ix = cache.input.get(o);
  if (ix === undefined) { const ev = inputEvidence(o); ix = ev ? indexOfTexts([ev]) : null; cache.input.set(o, ix); }
  return ix;
}
function recordIndex(cache: TurnEvidence, o: AgentObservation): ObsIndex {
  let ix = cache.record.get(o);
  if (!ix) { ix = indexOfTexts(refusalRecord(o)); cache.record.set(o, ix); }
  return ix;
}
/** The merged results of every step that ran and succeeded (`ok`) or failed: built once per turn from the per-step indices */
function ranIndex(cache: TurnEvidence, history: AgentObservation[], ok: boolean): ObsIndex {
  const have = ok ? cache.ranOk : cache.ranFailed;
  if (have) return have;
  const all = newIndex();
  for (const h of history) if (h && !h.rejected && !!h.ok === ok) mergeIndex(all, resultIndex(cache, h));
  if (ok) cache.ranOk = all; else cache.ranFailed = all;
  return all;
}
/** The history by step number: built once per turn, in one pass */
function stepGroups(cache: TurnEvidence, history: AgentObservation[]): Map<number, StepGroup> {
  if (cache.steps) return cache.steps;
  const steps = new Map<number, StepGroup>();
  history.forEach((h, at) => {
    if (!h) return;
    const step = Number(h.step);
    let group = steps.get(step);
    if (!group) { group = { step, at, ran: [], refused: [], failed: false }; steps.set(step, group); }
    if (h.rejected === true) group.refused.push(h);
    else { group.ran.push(h); if (!h.ok) group.failed = true; }
  });
  cache.steps = steps;
  return steps;
}
/** True when the sentence repeats the error text of one of the failed steps (see errorRuns): it holds a run of the telling
 *  words of that text. The runs of the sentence are made once, and each step costs one lookup per run of the shorter side. */
function repeatsError(text: string, failedSteps: AgentObservation[], cache: TurnEvidence): boolean {
  const mine = new Map<string, Set<string>>();
  return failedSteps.some((o) => {
    let theirs = cache.errors.get(o);
    if (!theirs) { theirs = errorRuns(o); cache.errors.set(o, theirs); }
    if (!theirs.runs.size) return false;
    const kind = `${theirs.n}${theirs.capitals}`;
    let runs = mine.get(kind);
    if (!runs) { runs = runsOf(tellingWords(text, theirs.capitals), theirs.n); mine.set(kind, runs); }
    const [few, many] = runs.size <= theirs.runs.size ? [runs, theirs.runs] : [theirs.runs, runs];
    for (const run of few) if (many.has(run)) return true;
    return false;
  });
}

/** Verdict on one observation-citing claim: kept (clean or marked for a person) or dropped with a reason code. `unchecked` marks a
 *  kept sentence with no token to compare (plain prose), so that a second gate judging the same sentence can speak for it.
 *  Cost. Reading: the claim is read once, and so is each observation of the run, however many claims of the turn cite it and
 *  in whatever combinations (`cache`) — no text is read again for another claim or another set of citations. Comparing: set
 *  lookups, a bounded number for each token of the claim — the claim is compared with a view over at most CITED_SPAN results,
 *  as many confirmed inputs and as many refusal records, and with one merged index of the whole run — so the number of
 *  observations it cites adds to the cost (one map lookup each, and putting them in the order of the run) and never
 *  multiplies it. Judging a turn is therefore linear in the total length of the observations plus the total length of the
 *  claims, citations included. */
function judgeObservationClaim(c: NormalizedClaim, history: AgentObservation[], cache: TurnEvidence = newTurnEvidence()): Judged {
  const steps = c.cites.map((x) => x.trim().match(OBS_REF)).filter((m): m is RegExpMatchArray => !!m).map((m) => Number(m[1]));
  const cites = c.cites.map((x) => { const m = x.trim().match(OBS_REF); return m ? `obs:${Number(m[1])}` : x.trim(); });
  const drop = (reason: string): Judged => ({ drop: { text: c.text, reason, cites } });
  const stepSet = new Set(steps);
  // What the claim names, in the order of the run. Counted in full; listed up to CITED_SPAN: those are what the claim is
  // compared with one by one
  const all = stepGroups(cache, history);
  const named = [...stepSet].map((s) => all.get(s)).filter((g): g is StepGroup => !!g).sort((a, b) => a.at - b.at);
  if (!named.length) return drop('OBS_NOT_FOUND');
  const obs: AgentObservation[] = [], refusals: AgentObservation[] = [];
  const ranSteps: number[] = [], refusedSteps: number[] = [];
  let ran = 0, anyFailed = false;
  for (const group of named) {
    ran += group.ran.length;
    if (group.failed) anyFailed = true;
    if (group.ran.length) ranSteps.push(group.step);
    if (group.refused.length) refusedSteps.push(group.step);
    for (let i = 0; i < group.ran.length && obs.length < CITED_SPAN; i++) obs.push(group.ran[i]);
    for (let i = 0; i < group.refused.length && refusals.length < CITED_SPAN; i++) refusals.push(group.refused[i]);
  }
  const more = (count: number) => (count > CITED_SPAN ? ` and ${count - CITED_SPAN} more` : '');
  const tags = (list: number[]) => `${list.slice(0, CITED_SPAN).map((s) => `#${s}`).join(',')}${list.length > CITED_SPAN ? `,+${list.length - CITED_SPAN}` : ''}`;
  // Truthfulness: a claim that cites failed observations yet does not state failure is false ("saved" citing a permission-denied observation).
  //  Citing even one failed observation is treated the same — co-citing a successful observation must not dodge the check
  const statesFailure = failed(c.text);
  // "was denied", "was rejected", "cannot be cancelled", "was not cancelled", or the error text itself repeated: the report of
  // the failure in most sentences, something said beside a success story in a few — never dropped as a success story, never
  // accepted as a failure report
  const failedSteps = obs.filter((o) => !o.ok);
  const hedged = !statesFailure && anyFailed && (maybeFailed(c.text) || repeatsError(c.text, failedSteps, cache));
  const claimIsFailure = statesFailure || hedged;
  // A refused proposal ran nothing. A sentence that rests on refusals alone must say so, or it is a success story about nothing
  const reportsRefusal = refusals.length > 0 && saysRefused(c.text);
  if (refusals.length && !ran && !reportsRefusal) return drop(`OBS_REFUSED:${tags(refusedSteps)}`);
  if (anyFailed && !claimIsFailure) return drop(`OBS_FAILED:${tags(ranSteps)}`);
  const nums = tags(ranSteps);
  // A sentence that cites a refusal is never accepted as grounded. `mark` says why it goes to a person even when every token
  // matches: it reports the refusal — then the refusal's own record joins the evidence, and part of that record is the model's own
  // words — or it cites the refusal without a word about it, and is judged on what did run
  const mark = [!refusals.length ? undefined : reportsRefusal ? NOTE_REFUSAL : NOTE_COCITED, hedged ? NOTE_MAYBE_FAILED : undefined].filter(Boolean).join(' · ') || undefined;
  const record = reportsRefusal;
  // What the claim cites: the result of every cited step (a failed one only got this far for a failure report) and the input
  // of a cited command a person confirmed; the record of a refusal the sentence reports
  const inputs = obs.map((o) => inputIndex(cache, o)).filter((ix): ix is ObsIndex => ix !== null);
  const records = record ? refusals.map((o) => recordIndex(cache, o)) : [];
  const claim = readClaim(c.text, stepSet);
  const g = ground(claim, indexView([...obs.map((o) => resultIndex(cache, o)), ...inputs, ...records]));
  const keep = (evidence: string, note?: string, unchecked = false): Judged => {
    const notes = [mark, note].filter(Boolean).join(' · ');
    return { keep: { text: c.text, evidence, cites, ...(notes ? { requiresConfirm: true as const, note: notes } : {}) }, ...(unchecked && !mark ? { unchecked: true as const } : {}) };
  };
  const named1 = (list: AgentObservation[]) => list.map((o) => `#${o.step} ${o.name}`).join(', ');
  const what = record ? `the record of refused proposal ${named1(refusals)}${ran ? ` and observations ${nums}` : ''}` : '';
  if (g.ok) {
    // Prose with no numbers or identifiers ("everything is fine") has nothing to check and passes — kept, but marked for a person
    if (g.checked === 0) return keep(record ? `cites ${what} — no tokens to check` : `cites observations ${nums} — no tokens to check`, record ? undefined : NOTE_PROSE, true);
    return keep(record ? `matches ${what} (${g.checked} checked)`
      : `grounded in observations ${named1(obs)}${more(ran)} (${g.checked} checked — numbers and identifiers match)`);
  }
  // Nothing is refuted, but something is in doubt — a two-character token that is not there, a status the observation has in
  // another letter case, a range found by its ends, characters that cannot be compared: too little to call the sentence false,
  // too much to accept it silently
  if (g.soft) return keep(record ? `matches ${what} except ${softKind(g)}` : `cites observations ${nums} — numbers and identifiers match except ${softKind(g)}`, softNote(g));
  // The cited number may be off (the error string of failed observation #4 cited as #5). Compare once more with the results of every
  //  observation of the run — results only: the input of a step the claim did not cite is not evidence for it. A match there is real
  //  but it is not what the citation says, so the sentence goes to a person instead of being accepted as grounded
  const g2 = ground(claim, indexView([ranIndex(cache, history, true), ...(claimIsFailure ? [ranIndex(cache, history, false)] : []), ...inputs, ...records]));
  const elsewhere = ran > CITED_SPAN ? noteBeyondSpan(ran) : NOTE_ELSEWHERE;
  if (g2.ok || g2.soft) return keep(`cites ${record ? what : `observations ${nums}`} — matched across all observations of this run, not in the cited one`, g2.soft ? `${elsewhere} · ${softNote(g2)}` : elsewhere);
  return drop(`OBS_MISMATCH:${g2.missing.slice(0, 5).join(',')}`);
}

/** runCopilot returns the claims it kept and the claims it dropped as two lists, each in the order the claims were given. Put every
 *  verdict back beside the claim it belongs to, so the loop can merge it with its own and keep the model's order. When the same
 *  sentence was given more than once and the lists disagree about it, they do not say which copy was kept — none is (deny wins). */
function knowledgeVerdicts(sent: NormalizedClaim[], keptList: AgentClaim[], droppedList: { text: string; reason: string; cites?: string[] }[]): Judged[] {
  const byText = <T extends { text: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) { const q = m.get(x.text); if (q) q.push(x); else m.set(x.text, [x]); }
    return m;
  };
  const kept = byText(keptList), dropped = byText(droppedList);
  return sent.map((c) => {
    const k = kept.get(c.text), d = dropped.get(c.text);
    // the gate's own (normalised) cites when it returned them, the claim's otherwise
    if (d?.length && k?.length) return { drop: { ...d[0], cites: d[0].cites ?? c.cites } };
    if (d?.length) { const x = d.shift()!; return { drop: { ...x, cites: x.cites ?? c.cites } }; }
    if (k?.length) { const a = k.shift()!; return { keep: { ...a, cites: Array.isArray(a.cites) ? a.cites : c.cites } }; }
    // No verdict came back for this claim. It was not judged, so it is not kept
    return { drop: { text: c.text, reason: 'UNJUDGED', cites: c.cites } };
  });
}

/** One sentence, two kinds of citation: the knowledge gate judged its node citations, the observation check its `obs:N` citations.
 *  It is kept only when neither refuses it.
 *  - A node that may not be cited at all (unknown, unverified, outside the audience's tiers, knowledge off) drops the sentence,
 *    whatever the observation says: the same rule as for a sentence that cites only nodes.
 *  - A citable node that merely shares too little text with the sentence (MISMATCH) does not undo real observation evidence: the
 *    sentence is kept for a person. With nothing checkable on the observation side either, no gate supports it and it is dropped.
 *  - Plain prose on the observation side leaves the verdict to the knowledge gate, which can read prose. */
function bothGates(k: Judged, o: Judged, cites: string[]): Judged {
  const nodeIsWeak = 'drop' in k && /^MISMATCH\b/.test(k.drop.reason);
  if ('drop' in k && !nodeIsWeak) return { drop: { ...k.drop, cites } };
  if ('drop' in o) return o;
  if ('drop' in k) {
    if (o.unchecked) return { drop: { ...k.drop, cites } };
    return { keep: { ...o.keep, cites, requiresConfirm: true, note: [o.keep.note, NOTE_NODE_WEAK].filter(Boolean).join(' · ') } };
  }
  if (o.unchecked) return { keep: { ...k.keep, cites, evidence: `${k.keep.evidence} · ${o.keep.evidence}` } };
  const notes = [o.keep.note, k.keep.note].filter(Boolean).join(' · ');
  return { keep: { text: o.keep.text, evidence: `${o.keep.evidence} · ${k.keep.evidence}`, cites, ...(notes ? { requiresConfirm: true as const, note: notes } : {}) } };
}

/** Exception → error string (never empty). name + ': ' + message. If message is empty, the code/message of each entry in errors (AggregateError) joined by ', ';
 *  failing that, String(e) plus the first two stack lines. (Observed: axios threw an AggregateError with an empty message, which left error as an empty string) */
function errorText(err: unknown): string {
  const e = err as { name?: unknown; message?: unknown; errors?: unknown; stack?: unknown } | null | undefined;
  const name = String(e?.name || 'Error');
  const msg = String(e?.message ?? '').trim();
  if (msg) return `${name}: ${msg}`;
  if (Array.isArray(e?.errors) && e.errors.length) {
    const parts = e.errors.map((x: { code?: unknown; message?: unknown } | null | undefined) => String(x?.code || x?.message || x || '').trim()).filter(Boolean);
    if (parts.length) return `${name}: ${parts.join(', ')}`;
  }
  let head = '';
  try { head = String(e ?? '').trim(); } catch { head = ''; }
  const stack = typeof e?.stack === 'string' ? e.stack.split('\n').slice(0, 2).map((l: string) => l.trim()).filter(Boolean).join(' | ') : '';
  const s = [head, stack].filter(Boolean).join(' — ');
  return s || `${name}: (no message)`;
}

/** Lint verdict of a catalogue entry: a definition that did not go through defineHandler (a hand-written catalogue) gets the same
 *  checks before the loop lets it run or reach the card. A definition defineHandler returned is frozen and was linted when it
 *  was made, so it is not linted again; any other definition is linted on every use (lintHandlerDefCached), as runCopilot and
 *  runHandler do. */
function lintOf(def: unknown): string[] {
  if (def === null || typeof def !== 'object') return ['a handler definition must be an object'];
  try { return lintHandlerDefCached(def as HandlerDef); } catch (e) { return [`lint failed: ${errorText(e)}`]; }
}

type StepUsage = NonNullable<AgentStep['usage']>;
/** Token usage as reported by the adapter, kept only when it is made of real numbers (a malformed report must not turn the totals into NaN) */
function usageOf(raw: unknown): StepUsage | undefined {
  const u = (raw as { usage?: unknown } | null | undefined)?.usage as Record<string, unknown> | null | undefined;
  if (!u || typeof u !== 'object') return undefined;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  return { input: n(u.input), output: n(u.output), ...(u.cacheRead !== undefined ? { cacheRead: n(u.cacheRead) } : {}), ...(u.cacheWrite !== undefined ? { cacheWrite: n(u.cacheWrite) } : {}) };
}

const intOpt = (v: unknown, dflt: number, min: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.floor(v)) : dflt);
const OUT_OF_TIME = Symbol('out of time');
const ABORTED = Symbol('aborted by the host');
/** setTimeout fires immediately for a delay beyond a signed 32-bit integer */
const MAX_TIMER_MS = 2_147_483_647;

/** Run one request as a multi-step turn. Never rejects: every way a turn can end — an answer, a pending command, repeated refusals,
 *  a spent budget, a thrown error in the model, the gate, the catalogue, a hook or a handler — comes back as an `AgentResult`
 *  whose `status` says which, with the history and trace gathered so far. */
export async function runAgent(req: CopilotRequest, principal: Principal, opts: RunAgentOptions): Promise<AgentResult> {
  const o = (opts ?? {}) as RunAgentOptions;
  const { model, deps, catalog, retriever, kb, tierPolicy } = o;
  // A budget that is not a usable number falls back to its default: NaN would silently disable the check it feeds
  const maxSteps = intOpt(o.maxSteps, 8, 1);
  const maxRejects = intOpt(o.maxRejects, 2, 1);
  const maxAuto = intOpt(o.maxAuto, 40, 0);
  const summaryChars = intOpt(o.summaryChars, 4000, 1);
  const olderObsChars = intOpt(o.olderObsChars, 800, 0);
  const timeoutMs = typeof o.timeoutMs === 'number' && Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : 180_000;
  // The budget is measured on a clock that only moves forward: a wall clock that is set back mid-turn (a time-sync step) would
  // otherwise make the turn believe it has all the time it was set back by
  const now = typeof o.now === 'function' ? o.now : monotonicNow;
  let t0 = 0;
  const history: AgentObservation[] = Array.isArray(o.history) ? [...o.history] : [];
  const trace: AgentStep[] = [];
  const usage: AgentResult['usage'] = { input: 0, output: 0, steps: 0, cacheRead: 0, cacheWrite: 0 };
  let rejects = 0;
  let autos = history.filter((h) => h?.auto === true).length;
  // Entries carried in without the auto mark although the predicate would run them without a person now. They count against the
  // cap (not in the reported autoRuns, which is measured): the mark may have been lost on the way back, and the worst a wrong
  // guess costs is a confirmation. Counted once, the first time the cap is consulted
  const carried = history.length;
  let unmarked: number | null = null;
  const lostMarks = (): number => {
    if (unmarked === null) {
      unmarked = history.slice(0, carried).filter((h) => {
        if (!h || h.auto === true || h.rejected === true) return false;
        try { const d = (catalog ?? registry).get(String(h.name)); return !!d && d.kind !== 'query' && d.sandbox === true && allowsAuto(d); } catch { return false; }
      }).length;
    }
    return unmarked;
  };
  // Steps continue after the highest step of the history. Only a non-negative safe integer counts: beyond 2^53 an increment is
  // lost (2^53 + 1 is 2^53) and Infinity stays Infinity, so every later step would share one number and `obs:N` would name
  // several observations. A step that does not count cannot collide with a new one, which is always a safe integer
  const stepOf = (h: AgentObservation | null | undefined): number => { const n = Number(h?.step); return Number.isSafeInteger(n) && n >= 0 ? n : 0; };
  let stepNo = history.reduce((m, h) => Math.max(m, stepOf(h)), 0);
  type GateOut = Awaited<ReturnType<typeof runCopilot>>;
  let lastOut: GateOut | null = null;
  // The evidence nodes the first step retrieved. The request and the audience do not change during a call, so later steps reuse
  // them instead of searching again (an injected retriever may be a network round trip per call), and the evidence part of the
  // prompt stays byte-identical from step to step, which a provider's prefix cache needs
  type Evidence = Parameters<CopilotModel>[0]['retrieved'];
  let evidence = null as Evidence | null;   // assigned inside the model wrapper

  const done = (status: AgentStatus, last: GateOut | null, extra: Partial<AgentResult> = {}): AgentResult => ({
    request: String(req?.request ?? ''), status,
    answer: last?.answer ?? null, answerRequiresConfirm: last?.answerRequiresConfirm ?? false, droppedClaims: last?.droppedClaims ?? [],
    pendingAction: null, history, trace, usage, autonomous: autos > 0, autoRuns: autos, ...extra,
  });
  // Diagnostics must not be able to end the turn either: a logger that throws or returns a promise that rejects is ignored
  const log = (level: string, msg: string, data?: unknown) => safeLog(deps, level, msg, data);
  // The host's opt-in for sandboxed commands, read strictly: only the value `true` allows a run without a person. A predicate
  // that throws leaves the command to a person, and so does one that returns anything else — a promise included: a predicate
  // answers at once, and the promise's rejection is taken here so that it cannot end the process as an unhandled one.
  const allowsAuto = (d: HandlerDef): boolean => {
    if (typeof o.autoCommands !== 'function') return false;
    try {
      const answer: unknown = o.autoCommands(d);
      if (answer === true) return true;
      if (answer !== null && typeof answer === 'object' && typeof (answer as PromiseLike<unknown>).then === 'function') {
        (answer as PromiseLike<unknown>).then(undefined, (e) => log('warn', 'autoCommands returned a promise that rejected', errorText(e)));
        log('warn', 'autoCommands returned a promise — only the value true allows an automatic run; the command waits for confirmation');
      }
      return false;
    } catch (e) { log('warn', 'autoCommands predicate threw — the command waits for confirmation', errorText(e)); return false; }
  };
  // A host callback that throws, or returns a promise that rejects, must not lose the turn (or, unhandled, the process)
  const emit = (st: AgentStep) => {
    try {
      const r: unknown = o.onStep?.(st);
      if (r && typeof (r as PromiseLike<unknown>).then === 'function') (r as PromiseLike<unknown>).then(undefined, (e) => log('warn', 'onStep callback rejected', errorText(e)));
    } catch (e) { log('warn', 'onStep callback threw', errorText(e)); }
  };
  const addUsage = (u: StepUsage | undefined) => {
    if (!u) return;
    usage.input += u.input; usage.output += u.output;
    usage.cacheRead = (usage.cacheRead ?? 0) + (u.cacheRead ?? 0); usage.cacheWrite = (usage.cacheWrite ?? 0) + (u.cacheWrite ?? 0);
  };
  // The host's abort signal, read the way runHandler reads it: whatever was passed is asked for its `aborted` property, and only
  // exactly `false` means "not fired". A value of another shape (a token without the property, `{ aborted: 'true' }`, a string)
  // or one that cannot be read counts as fired — nothing is started on a guess, and a host that passed the wrong thing sees it
  // at once. Only a signal that can also be listened to interrupts a call that is already in flight.
  const given: unknown = o.signal;
  const external = given !== null && typeof given === 'object' && typeof (given as AbortSignal).addEventListener === 'function' && typeof (given as AbortSignal).removeEventListener === 'function' ? given as AbortSignal : undefined;
  const hostAborted = (): boolean => {
    if (given === undefined || given === null) return false;
    try { return (given as { aborted?: unknown }).aborted !== false; } catch { return true; }
  };
  // Handed to the model function with every call, and aborted when the loop stops waiting for that call — so an adapter that
  // honours it ends its request instead of running on to its own timeout
  const calling = new AbortController();
  // The time budget and the host's abort also bound a call that is in flight. A model request can be told to stop (the signal
  // above); a handler cannot be cancelled, so there the loop only stops waiting: the call may still complete, and the result
  // says so (AgentResult.abandoned).
  // `giveUp` is aborted the moment the loop stops waiting (budget spent or host abort), so a call that was handed its signal and
  // has not yet reached its point of no return — runHandler before run() — does not start what nobody waits for any more
  const withinBudget = async <T>(call: Promise<T>, giveUp?: AbortController): Promise<T | typeof OUT_OF_TIME | typeof ABORTED> => {
    // Should reading the clock fail below, the call is left behind before anything waits on it: a rejection of it must not
    // surface later as an unhandled one
    call.then(undefined, () => undefined);
    // Never wait longer than the whole budget for one call, whatever an injected clock says
    const left = Math.min(timeoutMs, timeoutMs - (now() - t0));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const expiry = new Promise<typeof OUT_OF_TIME>((resolve) => { timer = setTimeout(() => { giveUp?.abort(); resolve(OUT_OF_TIME); }, Math.min(Math.max(0, left), MAX_TIMER_MS)); });
    const stop = new Promise<typeof ABORTED>((resolve) => {
      if (!external) return;
      if (hostAborted()) { giveUp?.abort(); resolve(ABORTED); return; }
      onAbort = () => { giveUp?.abort(); resolve(ABORTED); };
      external.addEventListener('abort', onAbort, { once: true });
    });
    try { return await Promise.race([call, expiry, stop]); }
    finally { clearTimeout(timer); if (onAbort) external!.removeEventListener('abort', onAbort); }
  };
  const abortedResult = (last: GateOut | null, extra: Partial<AgentResult> = {}) => done('budget', last, { reason: 'aborted', error: 'the turn was aborted by the host', ...extra });

  try {
    t0 = now();
    for (let i = 0; i < maxSteps; i++) {
      if (hostAborted()) return abortedResult(trace.length ? lastOut : null);
      if (now() - t0 > timeoutMs) return done('budget', trace.length ? lastOut : null, { reason: 'time', error: `time budget exceeded (${timeoutMs}ms)` });
      // The next number would no longer be exact: end the turn rather than give two steps one number
      if (stepNo >= Number.MAX_SAFE_INTEGER) return done('error', trace.length ? lastOut : null, { error: 'the history\'s step numbers leave no room for another step' });
      stepNo++;
      const ts = now();
      // What the model returned for this step, captured by the wrapper below: every claim in the order it was written, the action
      // as proposed (for the trace), the token usage and how the adapter read the response
      const got: {
        claims: NormalizedClaim[]; toKnowledge: (NormalizedClaim | null)[]; action: NormalizedAction | null;
        usage?: StepUsage; answered: boolean; meta?: NonNullable<AgentStep['proposal']['meta']>; malformed: number;
      } = { claims: [], toKnowledge: [], action: null, answered: false, malformed: 0 };
      const wrapped: CopilotModel = async (p) => {
        if (!evidence && Array.isArray(p?.retrieved)) evidence = p.retrieved.map((r) => ({ ...r }));
        const raw: unknown = await model({ ...p, history: olderObsChars > 0 ? compactHistory(history, olderObsChars, 1) : history, signal: calling.signal });
        got.answered = true;
        got.usage = usageOf(raw);
        // The model is untrusted down to the shape of its output: normalise before anything reads it, so a malformed proposal
        // (claims that are not an array, a null entry, a string where an object belongs) is an empty proposal, not an exception
        const norm = normalizeProposal(raw);
        if (norm.malformed) log('warn', 'model proposal was malformed and has been reshaped', { step: stepNo, entries: norm.malformed });
        got.malformed = norm.malformed;
        got.action = norm.proposedAction;
        got.claims = norm.answerClaims;
        // Each kind of citation goes to the gate that can judge it. The knowledge gate gets a claim's node citations (and a claim
        // that cites nothing, which it drops); `obs:N` citations are checked here. A claim that cites both is judged by both
        got.toKnowledge = norm.answerClaims.map((c) => {
          const nodes = c.cites.map((x) => x.trim()).filter((x) => !OBS_REF.test(x));
          return nodes.length || !c.cites.length ? { text: c.text, cites: nodes } : null;
        });
        const meta = (raw as ModelProposal | null | undefined)?.meta;
        if (meta && typeof meta === 'object' && (meta.format === 'structured' || meta.format === 'scan' || meta.format === 'failed')) {
          got.meta = { format: meta.format, ...(typeof meta.note === 'string' && meta.note ? { note: meta.note } : {}) };
        }
        return {
          answerClaims: got.toKnowledge.filter((c): c is NormalizedClaim => c !== null), proposedAction: norm.proposedAction,
          ...(meta && typeof meta === 'object' ? { meta } : {}), ...(got.usage ? { usage: got.usage } : {}),
        };
      };
      // The first step searches with the retriever as given (or the core's default); every later step is handed what it found
      const found = evidence;
      const sameEvidence: CopilotRetriever | undefined = found ? () => found.map((r) => ({ ...r })) : retriever;
      let out: GateOut;
      try {
        const res = await withinBudget(runCopilot(req, principal, { model: wrapped, deps, catalog, retriever: sameEvidence, kb, tierPolicy }));
        if (res === OUT_OF_TIME || res === ABORTED) {
          // Nobody waits for this proposal any more: tell the model call to stop. Whatever it still returns is discarded
          calling.abort();
          const abandoned = { step: stepNo, phase: 'proposal' as const };
          if (res === ABORTED) return abortedResult(trace.length ? lastOut : null, { abandoned });
          return done('budget', trace.length ? lastOut : null, { reason: 'time', error: `time budget exceeded (${timeoutMs}ms) while waiting for the proposal of step ${stepNo}`, abandoned });
        }
        out = res;
      } catch (e) {
        // The model may have answered before the gate threw: those tokens were spent
        if (got.answered) { addUsage(got.usage); usage.steps++; }
        return done('error', null, { error: errorText(e) });
      }
      lastOut = out;
      addUsage(got.usage);
      usage.steps++;

      // Merge the two gates' verdicts claim by claim, in the order the model wrote the claims
      const fromKnowledge = knowledgeVerdicts(got.toKnowledge.filter((c): c is NormalizedClaim => c !== null), out.answer ?? [], out.droppedClaims);
      const kept: AgentClaim[] = [];
      const dropped: AgentDroppedClaim[] = [];
      // What the observations hold is read once for all claims of this step
      const evidenceRead = newTurnEvidence();
      let k = 0;
      got.claims.forEach((c, i) => {
        const byNodes = got.toKnowledge[i] ? fromKnowledge[k++] : undefined;
        const byObs = c.cites.some((x) => OBS_REF.test(x.trim())) ? judgeObservationClaim(c, history, evidenceRead) : undefined;
        const v = byNodes && byObs ? bothGates(byNodes, byObs, 'keep' in byObs ? byObs.keep.cites ?? [] : byObs.drop.cites ?? []) : (byNodes ?? byObs)!;
        if ('keep' in v) { kept.push(v.keep); return; }
        // `reason` is "CODE" or "CODE:detail" — hand both parts out separately so nobody has to parse the string
        const at = v.drop.reason.indexOf(':');
        const detail = at === -1 ? '' : v.drop.reason.slice(at + 1);
        dropped.push({ ...v.drop, code: at === -1 ? v.drop.reason : v.drop.reason.slice(0, at), ...(detail ? { detail } : {}) });
      });
      out.answer = kept.length ? kept : null;
      out.droppedClaims = dropped;
      out.answerRequiresConfirm = kept.some((a) => a.requiresConfirm === true);

      const mkStep = (): AgentStep => {
        const a = out.action;
        const guard: AgentGuardNote | undefined = a?.guard && typeof a.guard === 'object' && a.guard.level !== undefined && String(a.guard.level) !== 'NONE'
          ? { level: String(a.guard.level), reasons: Array.isArray(a.guard.reasons) ? a.guard.reasons.map(String) : [] } : undefined;
        return {
          step: stepNo,
          proposal: {
            claims: (out.answer?.length ?? 0) + out.droppedClaims.length,
            action: a ? { name: a.name, kind: a.kind, input: a.rejected ? got.action?.input : a.input, rejected: a.rejected, code: a.code, permission: a.permission, scope: a.scope, reason: a.reason, ...(guard ? { guard } : {}) } : null,
            ...(got.meta ? { meta: got.meta } : {}), ...(got.malformed ? { malformed: got.malformed } : {}),
          },
          answer: out.answer, dropped: out.droppedClaims, retrieved: out.retrieved, usage: got.usage, ms: now() - ts,
        };
      };

      // The gate allowed an action: resolve its definition, and hold a hand-written catalogue entry to the same declaration rules
      // as one made with defineHandler. An invalid definition is a refusal like any other (the model may propose something else)
      let def: HandlerDef | undefined;
      if (out.action && !out.action.rejected) {
        try { def = (catalog ?? registry).get(out.action.name); }
        catch (e) { const step = mkStep(); trace.push(step); emit(step); return done('error', out, { error: `catalogue lookup failed: ${errorText(e)}` }); }
        // One frozen copy for the rest of the step: the lint, the kind that decides whether a person is asked, the card and
        // runHandler all read it. A member read again from the catalogue's object (a getter) could answer each of them differently
        let invalid: string[] = [];
        try { def = def ? gateDef(def) : undefined; invalid = def ? lintOf(def) : []; }
        catch (e) { def = undefined; invalid = [`definition could not be read: ${errorText(e)}`]; }
        if (invalid.length) out.action = { name: out.action.name, input: got.action?.input ?? {}, rejected: true, code: 'HANDLER_INVALID', reason: `handler definition is invalid: ${invalid.join('; ')}` };
      }
      const step = mkStep();

      // Exit 1: no action = final answer. Two endings look like an answer and are not one: the model stopped right after the gate
      // refused what it proposed (the request was not carried out), and the model's response could not be read at all
      if (!out.action) {
        trace.push(step); emit(step);
        if (!got.claims.length && (got.meta?.format === 'failed' || got.malformed > 0)) {
          return done('answered', out, { reason: 'model-output', error: `the model's response could not be read as a proposal${got.meta?.note ? `: ${got.meta.note}` : ''}` });
        }
        return done('answered', out, history[history.length - 1]?.rejected === true ? { reason: 'refused' } : {});
      }

      // Refusal (fabrication, permission, anomalous input, invalid definition) — report it to the model as an observation and allow a re-proposal (up to maxRejects in a row)
      if (out.action.rejected) {
        rejects++;
        // The reason can echo model text (a made-up action name), so it is cut like any other summary
        const why = summarizeObservation(`gate refused: ${out.action.reason}`, summaryChars);
        const obs: AgentObservation = {
          step: stepNo, name: out.action.name ?? '?', ok: false, rejected: true, ...(out.action.code ? { code: String(out.action.code) } : {}),
          summary: why.summary, ...(why.omitted ? { omitted: why.omitted } : {}), ...(got.action ? { proposed: got.action.input } : {}),
        };
        history.push(obs); step.observation = obs; trace.push(step); emit(step);
        if (rejects >= maxRejects) return done('rejected', out, { reason: 'refused', error: `gate refused ${rejects} times in a row` });
        continue;
      }
      rejects = 0;

      if (!def) {
        const obs: AgentObservation = { step: stepNo, name: out.action.name, ok: false, rejected: true, summary: 'handler not found in the catalogue' };
        history.push(obs); step.observation = obs; trace.push(step); emit(step); return done('error', out, { error: `handler not found: ${out.action.name}` });
      }

      // Exit 2: a command waits for a person. Only a kind that is exactly 'query' runs by itself; anything else is treated as a command.
      //   Exception = sandboxed auto-run: the definition declares sandbox, the host's predicate returns exactly true, the cap is not
      //   reached and the input guard raised nothing. Suspicion, a failing predicate and the cap all fall back to the person.
      // Both readings must say query: the gate's verdict on its own copy and the loop's copy (a catalogue may hand out a new
      // object per lookup). Where they differ, the person decides
      const isCommand = def.kind !== 'query' || out.action.kind !== 'query';
      const guard = step.proposal.action?.guard;
      let wantsAuto = false;
      if (isCommand && def.sandbox === true && typeof o.autoCommands === 'function') {
        wantsAuto = allowsAuto(def);
      }
      const capReached = wantsAuto && autos + lostMarks() >= maxAuto;
      const isAuto = wantsAuto && !capReached && !guard;
      if (isCommand && !isAuto) {
        trace.push(step); emit(step);
        const why = !wantsAuto ? undefined : capReached ? `auto-run limit (${maxAuto}) reached — needs confirmation` : `the input guard raised ${guard!.level} — not run automatically, needs confirmation`;
        const note = why ? (out.action.note ? `${why} · ${out.action.note}` : why) : out.action.note;
        // What the card needs besides the input: the definition's own description, the permission and scope the gate just checked
        // (the scope value is the one runCopilot validated), and which observations the model had read when it proposed this
        const scope = def.scope && typeof out.action.scope === 'string' ? { type: String(def.scope.type), field: String(def.scope.field), value: out.action.scope } : undefined;
        const pendingAction: AgentPendingAction = {
          name: out.action.name, input: out.action.input, kind: 'command', requiresConfirm: true, note, ...(guard ? { guard } : {}),
          ...(typeof def.desc === 'string' && def.desc ? { desc: def.desc } : {}), ...(def.permission ? { permission: def.permission } : {}), ...(scope ? { scope } : {}),
          afterObservations: history.filter((h) => h && h.rejected !== true).map((h) => Number(h.step)),
        };
        return done('needs-confirm', out, { pendingAction });
      }

      // The host aborted, or the time budget ran out, while the proposal was being judged: nothing is started after that. The
      // step is recorded as proposed
      if (hostAborted()) { trace.push(step); emit(step); return abortedResult(out); }
      if (now() - t0 > timeoutMs) { trace.push(step); emit(step); return done('budget', out, { reason: 'time', error: `time budget exceeded (${timeoutMs}ms) before ${out.action.name} was started` }); }
      // query (or sandboxed auto command) = run it and return the observation (runHandler re-checks permission, input validation and audit)
      if (isAuto) { autos++; step.auto = true; }
      const ran = { step: stepNo, name: out.action.name, input: out.action.input, kind: isCommand ? 'command' as const : 'query' as const, ...(isAuto ? { auto: true } : {}) };
      let obs: AgentObservation;
      let end: AgentResult | null = null;
      const started = now();
      try {
        // runHandler gets a signal that fires when the host aborts or the time budget runs out: either one arriving while the
        // execution-time checks run keeps run() from starting
        const giveUp = new AbortController();
        const r: StdResult | typeof OUT_OF_TIME | typeof ABORTED = await withinBudget(runHandler(def, out.action.input ?? {}, principal, deps, now, { signal: giveUp.signal }), giveUp);
        if (r === OUT_OF_TIME || r === ABORTED) {
          // The action was started and not cancelled: whether it took effect is unknown here, and the observation must say exactly that
          const why = r === ABORTED ? 'the turn was aborted' : 'the time budget ran out';
          obs = { ...ran, ok: false, code: 'ABANDONED', summary: `outcome unknown: ${why} while the action was still running (it was not cancelled and may still complete)` };
          history.push(obs);
          const abandoned = { step: stepNo, phase: 'execution' as const, action: obs.name };
          end = r === ABORTED ? abortedResult(out, { error: `the turn was aborted by the host while ${obs.name} was still running`, abandoned })
            : done('budget', out, { reason: 'time', error: `time budget exceeded (${timeoutMs}ms) while ${obs.name} was still running`, abandoned });
        } else if (r.success) {
          const s = summarizeObservation(r.data, summaryChars);
          obs = { ...ran, ok: true, summary: s.summary, ...(s.omitted ? { omitted: s.omitted } : {}) };
          history.push(obs);
        } else {
          const code = String(r.code ?? 'ERROR');
          const s = summarizeObservation(`execution failed ${code}: ${r.error ?? ''}`, summaryChars);
          obs = { ...ran, ok: false, code, summary: s.summary, ...(s.omitted ? { omitted: s.omitted } : {}) };
          history.push(obs);
        }
      } catch (e) {
        // A hook or the handler runtime threw instead of returning a result. The attempt is still part of the run's record
        const s = summarizeObservation(`execution failed ERROR: ${errorText(e)}`, summaryChars);
        obs = { ...ran, ok: false, code: 'ERROR', summary: s.summary, ...(s.omitted ? { omitted: s.omitted } : {}) };
        history.push(obs);
        end = done('error', out, { error: errorText(e) });
      }
      // The action has run and its observation is in the history: a clock that fails now must not lose the step
      try { step.execMs = Math.max(0, now() - started); } catch { /* the step is recorded without its run time */ }
      step.observation = obs; trace.push(step); emit(step);
      if (end) return end;
    }
    return done('budget', lastOut, { reason: 'steps', error: `step budget exceeded (${maxSteps})` });
  } catch (e) {
    return done('error', lastOut, { error: errorText(e) });
  }
}

/** Deterministic model for tests and demos — returns the proposals in step order, repeating the last one once the script is
 *  spent. An entry may be a function of the model input (history included). The returned model keeps its position: build a
 *  new one per turn. No network. */
export function scriptedModel(steps: (ModelProposal | ((p: ModelInput) => ModelProposal))[]): CopilotModel {
  let i = 0;
  return async (p) => { const s = steps[Math.min(i++, steps.length - 1)]; return typeof s === 'function' ? s(p) : s; };
}
