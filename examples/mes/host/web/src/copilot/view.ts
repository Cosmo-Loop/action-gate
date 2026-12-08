// What the copilot panel shows for a turn, as pure functions (no React) so the rules can be tested: which steps to draw, what each
//  step's badge says, and which executions happened. The panel never guesses from the first matching step: it reads every step.
import { mergeTrace, summarizeObservation, type AgentObservation, type AgentResult, type AgentStep, type Turn } from '@cosmo-loop/action-gate-ui';

/** A text the panel draws, cut to max characters by the core's observation rule: never part of a figure (not "1" of "1 000 000",
 *  not "98" of 98765), and a cut text ends in the truncation marker. The panel never uses a bare slice */
export const shown = (text: string, max: number): string => summarizeObservation(text, max).summary;

/** refused: the gate said no · waiting: the command on the open card · executed / failed: what its observation says ·
 *  not-run: a command that was proposed but neither confirmed nor refused (the turn moved on or stopped) · query: ran by itself */
export type StepState = 'refused' | 'waiting' | 'executed' | 'failed' | 'not-run' | 'query';

/** The steps to draw: while a turn continues after a confirmation, the earlier trace with the execution attached, then the steps that
 *  are streaming in now; before the first result, only the streamed steps. */
export function viewSteps(t: Pick<Turn, 'out' | 'live' | 'execObs'>): AgentStep[] {
  if (!t.out) return t.live;
  return [...mergeTrace(t.out.trace, t.execObs, []), ...t.live];
}

export function stepState(s: AgentStep, waitingFor: string | null): StepState {
  const a = s.proposal.action;
  if (a?.rejected) return 'refused';
  // the observation says what ran: the core marks every observation with its kind, and anything that is not exactly a query is a command
  if (s.observation) return s.observation.rejected ? 'refused' : s.observation.kind === 'query' ? 'query' : s.observation.ok ? 'executed' : 'failed';
  if (a?.kind !== 'query' && a?.name && a.name === waitingFor) return 'waiting';
  return a?.kind === 'query' ? 'query' : 'not-run';
}

/** The name of the command whose card is open, or null: a pending action that has not been executed yet. Only the last step can be it. */
export function waitingFor(t: Pick<Turn, 'out' | 'execObs' | 'running'>): string | null {
  const pa = t.out?.pendingAction;
  return pa && !t.execObs && !t.running ? pa.name : null;
}

/** Every command a person confirmed in this turn, in order, with its own outcome — not only the first one. */
export function executions(steps: AgentStep[]): AgentObservation[] {
  return steps.map((s) => s.observation).filter((o): o is AgentObservation => !!o && !o.rejected && o.kind !== 'query');
}

/** Whether the confirm control is disabled: while the turn streams, while an execution of its card is in flight (the hook would
 *  ignore a second call anyway; the control says so), and while the card's JSON is not an object. */
export function confirmDisabled(t: Pick<Turn, 'running' | 'executing'>, parsedOk: boolean): boolean {
  return t.running || t.executing || !parsedOk;
}

/** A turn that ended 'answered' but did not carry out the request: 'refused' (the gate refused the last proposal and nothing ran
 *  after it — the text is that refusal's code and reason, the last entry of history) or 'model-output' (the model's response could
 *  not be read, so there is no answer; asking again may work). null for every other turn. */
export function endNotice(out: Pick<AgentResult, 'reason' | 'history' | 'error'> | undefined): { kind: 'refused' | 'model-output'; text: string } | null {
  if (out?.reason === 'refused') {
    const last = [...(out.history ?? [])].reverse().find((h) => h.rejected);
    return { kind: 'refused', text: last ? `${last.code ? `${last.code}: ` : ''}${last.summary}` : (out.error ?? '') };
  }
  if (out?.reason === 'model-output') return { kind: 'model-output', text: out.error ?? '' };
  return null;
}

/** Rows for an editable value on the card: enough to show the whole value without scrolling inside the field (a long reason is the
 *  thing a person must read), capped so one field cannot push the rest of the card away — the card's table scrolls beyond that. */
export function fieldRows(text: string, cols = 36, max = 8): number {
  const lines = text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / cols)), 0);
  return Math.min(max, Math.max(1, lines));
}

/** How the card shows an execution error. 'unknown': the answer was lost and the command may have run. 'alreadyRan': the server
 *  refused a second confirmation because the proposal was already used — after an unknown outcome this is the answer that it did
 *  run, so it is a notice, not a failure. Anything else is an error. */
export type ExecErrKind = 'unknown' | 'alreadyRan' | 'error';
export function execErrKind(execErr: string, unknownCode = 'OUTCOME_UNKNOWN'): ExecErrKind {
  if (execErr.startsWith(unknownCode)) return 'unknown';
  if (/already executed/.test(execErr)) return 'alreadyRan';
  return 'error';
}
