// @action-gate ui — the conversation state machine without React. useAgentTurns is a thin subscription over it, and tests drive it directly.
//   Every decision reads the CURRENT turn (never a caller's snapshot), and every async continuation checks that its turn is still alive:
//   stop(id), clear() and dispose() bump the turn's epoch and abort its stream, so nothing started before them performs a side effect afterwards.
import type { AgentObservation, AgentResult, AgentStep, AgentTransport, ClientActionHandler, ClientPendingHandler, ExecResult, PendingAction, Turn } from './types';
import { asExecResult, canExecute, canResume, clientActionDecision, clientAutoDecision, execObservation, mergeResumeDefault, ownHandler, parseActionText, parseObservationData, seedActionInput, type ClientAutoState } from './turns';

export interface UseAgentTurnsOptions<R extends AgentResult> {
  model?: string;
  maxSteps?: number;
  /** Confirmation before a pending action is executed. Omitted = never asks (the host renders the confirmation card) */
  confirm?: (pa: PendingAction, input: Record<string, unknown>) => Promise<boolean> | boolean;
  /** Normalizes the proposed input (alias keys → canonical keys etc.) before it is shown on the card */
  normalizeInput?: (o: Record<string, unknown>) => Record<string, unknown>;
  /** Resume merge (anything to merge beyond the trace — e.g. result row arrays) */
  mergeResume?: (prev: R, next: R, execObs: AgentObservation | undefined) => R;
  /** Action name → browser handler. Runs once when a successful observation of that action arrives (streamed step or final trace)
   *  and the server marked that observation `client: true` — an observation without the mark runs nothing. Each run counts against
   *  maxClientAuto; none runs once the cap is reached. A third path without a click: browser-local, reversible effects only */
  clientActions?: Record<string, ClientActionHandler>;
  /** Action name → browser execution handler (client-executed pending actions). When pendingAction.client is set, only this handler runs it — never the server execute;
   *  with client.auto it runs without confirmation (up to maxClientAuto per turn) and the loop auto-resumes with the observation */
  clientPending?: Record<string, ClientPendingHandler>;
  /** Cap per turn on what runs in the browser without a click — client-pending auto-runs and client actions together (default 20).
   *  When reached — or when the same action and input come back right after their auto-run — the turn stops with the card for a person */
  maxClientAuto?: number;
  /** Auto-resume after [Execute] (default true) — one confirmation carries the turn to the end. false keeps the explicit [Continue] button */
  autoResume?: boolean;
  onResult?: (t: Turn<R>) => void;
  onExecuted?: (t: Turn<R>, obs: AgentObservation) => void;
  onError?: (t: Turn<R>, e: unknown) => void;
}

export const DEFAULT_MAX_CLIENT_AUTO = 20;
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const idOf = (ref: Turn | number): number => (typeof ref === 'number' ? ref : ref.id);

export interface TurnsSnapshot<R extends AgentResult> { turns: Turn<R>[]; busy: boolean }

export class TurnsController<R extends AgentResult = AgentResult> {
  private snap: TurnsSnapshot<R> = { turns: [], busy: false };
  private readonly listeners = new Set<() => void>();
  private seq = 0;
  private readonly effected = new Set<string>(); // `${turnId}:${step}` — each client action runs once; ids are never reused, so clear() keeps it
  private readonly epochs = new Map<number, number>();
  private readonly aborts = new Map<number, AbortController>();
  private readonly autoRuns = new Map<number, ClientAutoState>();
  // busy = number of in-flight operations > 0 (nested stream → auto-run → resume keeps it true). clear/dispose start a new generation so late releases of cancelled work do not count
  private busyCount = 0;
  private busyGen = 0;
  private disposed = false;

  constructor(private readonly transport: () => AgentTransport<R>, private readonly options: () => UseAgentTurnsOptions<R>) {}

  // ── store ──
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = (): TurnsSnapshot<R> => this.snap;
  private emit(turns = this.snap.turns): void {
    this.snap = { turns, busy: this.busyCount > 0 };
    for (const l of [...this.listeners]) l();
  }
  turnOf = (id: number): Turn<R> | null => this.snap.turns.find((x) => x.id === id) ?? null;
  patch = (id: number, f: (t: Turn<R>) => Turn<R>): void => {
    if (!this.turnOf(id)) return;
    this.emit(this.snap.turns.map((x) => (x.id === id ? f(x) : x)));
  };
  private note(id: number, name: string, ok: boolean, note: string, step = -1): void {
    this.patch(id, (t) => ({ ...t, clientEffects: [...t.clientEffects, { step, name, ok, note }] }));
  }
  private hold(): () => void {
    const gen = this.busyGen; let released = false;
    this.busyCount++; this.emit();
    return () => {
      if (released) return; released = true;
      if (gen !== this.busyGen) return;
      this.busyCount = Math.max(0, this.busyCount - 1); this.emit();
    };
  }

  // ── liveness ──
  private epoch(id: number): number { return this.epochs.get(id) ?? 0; }
  private alive(id: number, ep: number): boolean { return !this.disposed && this.epoch(id) === ep && !!this.turnOf(id); }
  private cancel(id: number): void {
    this.epochs.set(id, this.epoch(id) + 1);
    this.aborts.get(id)?.abort(); this.aborts.delete(id);
  }

  /** The host component mounted (again — React StrictMode mounts twice) */
  attach = (): void => { this.disposed = false; };
  /** Unmount: cancel every stream, auto-run and resume; nothing started before performs a side effect afterwards */
  dispose = (): void => {
    for (const t of this.snap.turns) this.cancel(t.id);
    this.disposed = true; this.busyGen++; this.busyCount = 0; this.autoRuns.clear();
  };

  // ── operations ──
  ask = (request: string, context?: Record<string, unknown>): number => {
    const id = ++this.seq;
    this.emit([{ id, at: new Date().toISOString(), request, model: this.options().model, context, live: [], running: true, continuing: false, executing: false, actionText: '', executions: [], clientEffects: [], meta: {} }, ...this.snap.turns]);
    void this.stream(id, request, context, undefined, false);
    return id;
  };

  /** Stop the turn's stream and any auto-run or resume that would follow. An execution already sent is still recorded, but the turn does not continue */
  stop = (ref: Turn | number): void => {
    const id = idOf(ref); const t = this.turnOf(id); if (!t) return;
    this.cancel(id);
    if (t.running || t.continuing) this.patch(id, (x) => ({ ...x, running: false, continuing: false, live: [], error: 'stopped' }));
  };

  clear = (): void => {
    for (const t of this.snap.turns) this.cancel(t.id);
    this.busyGen++; this.busyCount = 0; this.autoRuns.clear();
    this.emit([]);
  };

  setActionText = (id: number, v: string): void => this.patch(id, (x) => ({ ...x, actionText: v, execErr: x.execErr === 'INVALID_JSON' ? undefined : x.execErr }));
  setMeta = (id: number, meta: Record<string, unknown>): void => this.patch(id, (x) => ({ ...x, meta: { ...x.meta, ...meta } }));

  /** If the observation is a client action — the server marked it `client: true` and the host has a handler — perform it through
   *  the host handler (once), within the turn's cap on runs without a click */
  private async effect(id: number, ep: number, step: AgentStep): Promise<void> {
    const ob = step.observation;
    if (!ob || !ob.ok || ob.client !== true || !this.alive(id, ep)) return;
    const o = this.options();
    const h = ownHandler(o.clientActions, ob.name);
    if (!h) return;
    const key = `${id}:${ob.step}`;
    if (this.effected.has(key)) return;
    this.effected.add(key);
    const d = clientActionDecision(this.autoRuns.get(id), o.maxClientAuto ?? DEFAULT_MAX_CLIENT_AUTO);
    if (!d.run) { this.note(id, ob.name, false, d.reason, ob.step); return; }
    this.autoRuns.set(id, d.next);
    let ok = true; let note: string | undefined;
    try { const r = await h(parseObservationData(ob.summary), ob, id); note = r || undefined; }
    catch (e) { ok = false; note = errText(e); }
    this.patch(id, (t) => ({ ...t, clientEffects: [...t.clientEffects, { step: ob.step, name: ob.name, ok, note }] }));
  }

  private async stream(id: number, request: string, context: Record<string, unknown> | undefined, history: AgentObservation[] | undefined, isResume: boolean, requestId?: string): Promise<void> {
    const ep = this.epoch(id);
    const ac = new AbortController();
    this.aborts.get(id)?.abort(); this.aborts.set(id, ac);
    const release = this.hold();
    const o = this.options();
    try {
      const out = await this.transport().askStream({ request, context, history, maxSteps: o.maxSteps, model: o.model, ...(requestId ? { requestId } : {}) }, (st) => {
        if (!this.alive(id, ep)) return;
        this.patch(id, (t) => ({ ...t, live: [...t.live, st] }));
        void this.effect(id, ep, st);
      }, ac.signal);
      if (!this.alive(id, ep)) return;
      for (const st of out.trace ?? []) void this.effect(id, ep, st); // also guaranteed once when no steps were streamed (non-streaming transport)
      this.patch(id, (t) => {
        const merged = isResume && t.out ? (o.mergeResume ?? mergeResumeDefault)(t.out, out, t.execObs) : out;
        const seed = merged.pendingAction ? seedActionInput(merged.pendingAction.input, o.normalizeInput) : null;
        return { ...t, out: merged, live: [], running: false, continuing: false, exec: undefined, execErr: undefined, execObs: undefined, actionText: seed ? JSON.stringify(seed, null, 1) : '' };
      });
      const done = this.turnOf(id);
      if (done) o.onResult?.(done);
      await this.autoRunClient(id, ep);
    } catch (e) {
      if (!this.alive(id, ep)) return;
      this.patch(id, (t) => ({ ...t, running: false, continuing: false, error: errText(e) }));
      const t0 = this.turnOf(id);
      if (t0) o.onError?.(t0, e);
    } finally {
      if (this.aborts.get(id) === ac) this.aborts.delete(id);
      release();
    }
  }

  /** client-executed pending + auto: run without confirmation and resume with the observation (browser-local, reversible actions such as screen navigation), within the per-turn cap */
  private async autoRunClient(id: number, ep: number): Promise<void> {
    const t = this.turnOf(id); const pa = t?.out?.pendingAction;
    // exactly true: a mark that arrives as "false", 1 or {} (a flag serialised on the way) is not permission to run without a click
    if (!t || pa?.client?.auto !== true || !this.alive(id, ep)) return;
    const o = this.options(); // the handler comes from the current options — host state (tabs etc.) may have changed while the stream ran
    const h = ownHandler(o.clientPending, pa.name);
    if (!h) { this.note(id, pa.name, false, 'no client handler — cannot auto-run'); return; }
    const input = seedActionInput(pa.input, o.normalizeInput);
    const d = clientAutoDecision(this.autoRuns.get(id), pa.name, input, o.maxClientAuto ?? DEFAULT_MAX_CLIENT_AUTO);
    if (!d.run) { this.note(id, pa.name, false, d.reason); return; } // the card stays: a person decides
    this.autoRuns.set(id, d.next);
    this.patch(id, (x) => ({ ...x, executing: true, execErr: undefined }));
    const ran = await this.runClient(id, ep, pa, h, input, true);
    if (!ran) { if (this.alive(id, ep)) this.note(id, pa.name, false, `auto-run failed: ${this.turnOf(id)?.execErr ?? '?'}`); return; }
    this.note(id, pa.name, !!ran.execObs?.ok, 'auto-run → resumed', ran.execObs?.step ?? -1);
    this.resume(id);
  }

  /** Perform the pending action in the browser with exactly this input → record the observation. Returns the turn to resume with, or null (failure, or the turn was stopped) */
  private async runClient(id: number, ep: number, pa: PendingAction, handler: ClientPendingHandler, input: Record<string, unknown>, auto: boolean): Promise<Turn<R> | null> {
    const release = this.hold();
    let res: ExecResult;
    try { res = asExecResult(await handler(input, pa, id)); }
    catch (e) { this.patch(id, (x) => ({ ...x, executing: false, execErr: errText(e) })); return null; }
    finally { release(); }
    return this.record(id, ep, pa, input, res, auto);
  }

  /** Record an execution on the turn (also when the turn was stopped meanwhile: what ran must show). Returns the turn when it may continue */
  private record(id: number, ep: number, pa: PendingAction, input: Record<string, unknown>, res: ExecResult, auto: boolean): Turn<R> | null {
    const cur = this.turnOf(id);
    if (!cur || this.disposed) return null;
    const base = execObservation(cur.out?.history ?? [], pa.name, input, res);
    // an auto-run had no person: the core must not treat its input as confirmed evidence
    const obs: AgentObservation = auto ? { ...base, auto: true } : base;
    this.patch(id, (x) => ({ ...x, executing: false, exec: res, execErr: undefined, execObs: obs, executions: [...x.executions, { name: pa.name, input, result: res, obs, ...(auto ? { auto: true } : {}) }] }));
    const t1 = this.turnOf(id);
    if (t1) this.options().onExecuted?.(t1, obs);
    return this.alive(id, ep) ? this.turnOf(id) : null;
  }

  /** Execute the turn's pending action with the card's current text. Accepts the turn or its id; a stale snapshot (another pending action), a second call while one
   *  is in flight, or a turn that already executed is ignored. Exactly the input that was confirmed is what the transport or the browser handler receives */
  execute = async (ref: Turn<R> | number): Promise<void> => {
    const id = idOf(ref);
    const cur = this.turnOf(id);
    const pa = canExecute(cur, ref);
    if (!cur || !pa) return;
    const parsed = parseActionText(cur.actionText);
    if (!parsed.ok) { this.patch(id, (x) => ({ ...x, execErr: parsed.code })); return; }
    const input = parsed.input;
    const ep = this.epoch(id);
    // mark before the first await so a second click during the confirmation dialog is refused too
    this.patch(id, (x) => ({ ...x, executing: true, execErr: undefined }));
    const o = this.options();
    let yes = true;
    if (o.confirm) { try { yes = !!(await o.confirm(pa, input)); } catch { yes = false; } }
    if (!yes || !this.alive(id, ep) || this.turnOf(id)?.out?.pendingAction !== pa) { this.patch(id, (x) => ({ ...x, executing: false })); return; }
    if (pa.client) {
      // client-executed pending action: only the browser handler may run it, never the server execute
      const h = ownHandler(o.clientPending, pa.name);
      if (!h) { this.patch(id, (x) => ({ ...x, executing: false, execErr: 'NO_CLIENT_HANDLER' })); return; }
      const ran = await this.runClient(id, ep, pa, h, input, false);
      if (ran && o.autoResume !== false) this.resume(id);
      return;
    }
    const release = this.hold();
    let res: ExecResult;
    try { res = asExecResult(await this.transport().execute(pa.name, input, pa)); }
    catch (e) { this.patch(id, (x) => ({ ...x, executing: false, execErr: errText(e) })); return; }
    finally { release(); }
    const ran = this.record(id, ep, pa, input, res, false);
    if (ran && o.autoResume !== false) this.resume(id);
  };

  /** Continue the turn with the recorded execution. Accepts the turn or its id and decides on the current state: a second call while one runs is ignored */
  resume = (ref: Turn<R> | number): void => {
    const id = idOf(ref);
    const cur = this.turnOf(id);
    if (!cur || !canResume(cur) || this.disposed) return;
    this.patch(id, (x) => ({ ...x, continuing: true, running: true, error: undefined }));
    // the server's record wins over our copy when it knows the request
    void this.stream(id, cur.request, cur.context, [...cur.out!.history, cur.execObs!], true, cur.out!.requestId);
  };
}
