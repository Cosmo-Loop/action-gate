// @action-gate ui — host-agnostic conversation contract (same shape as the core runAgent result). The host may add fields (generic R).
/** One observation of the loop. summary is cut at a token boundary and ends with ' …[truncated]' when it was too long; omitted is then the number of characters left out.
 *  auto: the step ran without a person (sandboxed auto command or client auto-run) — its input is not evidence.
 *  client: set by the host's server (never by the core) on the observation of an action it resolved for the browser; only an
 *  observation marked exactly `true` runs a `clientActions` handler */
export interface AgentObservation {
  step: number; name: string; input?: unknown; kind?: 'query' | 'command'; ok: boolean; summary: string; omitted?: number; rejected?: boolean; auto?: boolean; client?: boolean;
  /** Failure code of an execution, or on a refusal the gate's reason code (DENIED, UNKNOWN_HANDLER, …) */
  code?: string;
  /** On a refusal: the input as proposed (not evidence) */
  proposed?: unknown;
}
/** An input-guard verdict other than NONE (suspicious input the gate still allowed, or the reason of a GUARD refusal) */
export interface AgentGuardNote { level: string; reasons: string[] }
export interface AgentClaim { text: string; evidence: string; cites?: string[]; requiresConfirm?: boolean; note?: string }
/** A claim the gate dropped. reason starts with the stable code; code is that code alone */
export interface AgentDroppedClaim { text: string; reason: string; code?: string; cites?: string[] }
export interface AgentStep {
  step: number;
  proposal: {
    claims: number;
    action: { name?: string; kind?: string; input?: unknown; rejected?: boolean; code?: string; permission?: string; scope?: string; reason?: string; guard?: AgentGuardNote } | null;
    /** How the model adapter read the response; 'failed' = it was not a proposal */
    meta?: { format: 'structured' | 'scan' | 'failed'; note?: string };
    /** Entries of the model output that were not shaped like a proposal and were dropped or reshaped */
    malformed?: number;
  };
  answer: AgentClaim[] | null;
  dropped: AgentDroppedClaim[];
  observation?: AgentObservation;
  retrieved: string[];
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  ms: number;
  /** Time the step's action took to run (absent when nothing ran) */
  execMs?: number;
  auto?: boolean;
}
export type AgentStatus = 'answered' | 'needs-confirm' | 'rejected' | 'budget' | 'error';
/** What the status alone does not say: refused (the gate refused the last proposal and nothing ran after it), model-output (the
 *  response could not be read as a proposal), steps / time (which budget ended the turn) */
export type AgentEndReason = 'refused' | 'model-output' | 'steps' | 'time';
export interface PendingAction {
  name: string; input?: unknown; kind: string; requiresConfirm: true; note?: string;
  /** Action performed by the browser (the server only resolves it and decides permission). auto exactly true: the host handler runs it immediately without confirmation and the loop auto-resumes with the observation; any other value: [Execute] on the confirmation card calls the handler */
  client?: { auto: boolean };
  /** The gate's guard verdict on the input when it was not NONE (suspicious input the gate still allowed). The host shows it on the confirmation card */
  guard?: AgentGuardNote;
  /** What the action does, from its definition (the core's `HandlerDef.desc`) */
  desc?: string;
  /** The permission the gate checked for this principal */
  permission?: string;
  /** The scope the permission was checked on: the dimension, the input field that carries the value, and the value as proposed.
   *  Absent for a command declared scope-free. If the person changes that field, the executor asks the decision function again */
  scope?: { type: string; field: string; value: string };
  /** Steps of the observations (results, not refusals) the model had been shown when it proposed this. A proposal that follows
   *  observations may have been steered by text inside them, so a card should say so. The core always sends it (empty when the
   *  proposal followed none); optional here because the hook also serves other servers */
  afterObservations?: number[];
  /** Host-defined data the server attached for the confirmation card (what the action does, the object as it is now, …). The hook never reads it */
  card?: unknown;
  /** One-time proposal↔execution token: the id the server attached to a server-executed proposal it allowed. The host transport returns it unchanged on execute and the server consumes it exactly once (no UI logic) */
  proposalId?: string;
}
export interface AgentResult {
  request: string;
  status: AgentStatus;
  answer: AgentClaim[] | null;
  answerRequiresConfirm: boolean;
  droppedClaims: AgentDroppedClaim[];
  pendingAction: PendingAction | null;
  history: AgentObservation[];
  trace: AgentStep[];
  usage: { input: number; output: number; steps: number; cacheRead?: number; cacheWrite?: number };
  error?: string;
  /** Qualifies the status. An 'answered' turn with reason 'refused' or 'model-output' did not carry out the request (turnOutcome says failed) */
  reason?: AgentEndReason;
  /** True when a command of this run executed without a person's confirmation (the server's autoCommands) */
  autonomous?: boolean;
  /** How many commands of this run executed without a person's confirmation */
  autoRuns?: number;
  /** The time budget ran out while a call was in flight; for phase 'execution' the action's outcome is unknown */
  abandoned?: { step: number; phase: 'proposal' | 'execution'; action?: string };
  model?: string;
  /** Server-issued id of this turn — a resume sends it back so the server replays ITS record of the observations instead of trusting the client's copy */
  requestId?: string;
}
export interface ExecResult { success: boolean; data?: unknown; code?: string; error?: string }

/** Transport supplied by the host — server routes and authentication (cookies/CSRF/tokens) are the host's responsibility */
export interface AgentTransport<R extends AgentResult = AgentResult> {
  /** signal is aborted when the turn is stopped, cleared or the hook unmounts — pass it to fetch so the server request ends too. After an abort the hook ignores the result */
  askStream(body: { request: string; context?: Record<string, unknown>; history?: AgentObservation[]; maxSteps?: number; model?: string; requestId?: string }, onStep: (s: AgentStep) => void, signal?: AbortSignal): Promise<R>;
  /** Third argument = the turn's pendingAction — the host transport forwards server-attached values such as proposalId with the execution (it does not look them up by action name) */
  execute(name: string, input: Record<string, unknown>, pa?: PendingAction): Promise<ExecResult>;
}

/** Client action protocol — an action the server 'resolved' and returned as an observation marked `client: true` (e.g. Ui.openScreen → {screen, path}) is performed by the host in the browser.
 *  Permission and audit stay on the server (resolution step); the side effect belongs to the host and must be browser-local and reversible (never transport.execute). The handler receives the observation data (parsed JSON) and the observation, and may return a one-line note */
export type ClientActionHandler = (data: unknown, obs: AgentObservation, turnId: number) => Promise<string | void> | string | void;
/** Handler for a client-executed pending action — takes the input, performs it in the browser and returns a result (ExecResult shape). That result becomes the observation that continues the loop */
export type ClientPendingHandler = (input: Record<string, unknown>, pa: PendingAction, turnId: number) => Promise<ExecResult> | ExecResult;
export interface ClientEffect { step: number; name: string; ok: boolean; note?: string }
/** One execution of a pending action in a turn (confirmed by a person, or a client auto-run with auto=true). Kept across resumes so the outcome stays judged on it */
export interface TurnExecution { name: string; input: Record<string, unknown>; result: ExecResult; obs: AgentObservation; auto?: boolean }

export interface Turn<R extends AgentResult = AgentResult> {
  id: number;
  at: string;
  request: string;
  model?: string;
  context?: Record<string, unknown>;
  out?: R;
  live: AgentStep[];
  running: boolean;
  continuing: boolean;
  /** An execution of the pending action is in flight (confirmation dialog, server execute or browser handler). execute() refuses while it is set; render the confirm control disabled */
  executing: boolean;
  error?: string;
  /** Input of the confirmation card (JSON text) — the user may edit it */
  actionText: string;
  exec?: ExecResult;
  execErr?: string;
  execObs?: AgentObservation;
  /** Every execution of this turn, oldest first. exec/execObs are cleared when the turn resumes; this list is not */
  executions: TurnExecution[];
  clientEffects: ClientEffect[];
  /** Host-only state (e.g. the selected index of a result grid) — the headless layer only preserves it */
  meta: Record<string, unknown>;
}
