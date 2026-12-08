/**
 * What a turn says about itself beyond its rows, kept free of React so it can be tested in Node.
 *   turnStatus            the pill: how the turn ended or what it is doing, and one line on what to do next
 *   restsOnBrowserHistory which steps of a turn were made after a result came back from this browser
 *   asUnchecked           the claims of such a step, drawn the way the server marks the last ones
 *   executionOf           the confirmed execution an observation belongs to (its whole result, when it was confirmed)
 */
import { turnOutcome, type TurnExecution } from '@cosmo-loop/action-gate-ui';
import type { AgentObservation, AgentStep } from './api';
import type { Turn } from './useAgentTurns';
import type { IconName } from '../components/Icon';
import type { StatusTone } from '../components/Tag';
import { plural } from './text';

export interface TurnStatus {
  tone: StatusTone; label: string; icon?: IconName;
  /** the same, as a sentence for a screen reader */
  say: string;
  /** what to do next, where the turn did not simply answer: one line, drawn at the foot of the turn */
  next?: string;
}

const clip = (s: string, max = 200) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The status of a turn as one pill. "Answered" (with its check mark) only when the gate accepted at least one claim;
 *  otherwise the pill says what happened: nothing was proposed, nothing was accepted, a command failed. Whether a command
 *  failed is the headless layer's verdict (`turnOutcome`), which reads the executions and never the model's wording. */
export function turnStatus(t: Turn, dismissed: boolean): TurnStatus {
  const o = t.out;
  if (t.executing) return { tone: 'running', label: 'Executing', say: 'Executing.' };
  if (t.running) return { tone: 'running', label: t.continuing ? 'Continuing' : 'Running', say: '' };
  if (t.error === 'stopped') return { tone: 'dashed', label: 'Stopped', say: 'The turn was stopped.' };
  if (t.error) return { tone: 'error', label: 'Error', say: `The turn failed: ${t.error}` };
  if (!o) return { tone: 'dashed', label: 'No result', say: '' };
  if (o.status === 'needs-confirm') {
    if (t.execObs) {
      return t.execObs.ok ? { tone: 'neutral', label: 'Executed', icon: 'check', say: `Executed ${t.execObs.name}.` }
        : { tone: 'refuse', label: 'Failed', icon: 'cross', say: `Execution of ${t.execObs.name} failed.`, next: 'The command a person confirmed failed; its card says why. Nothing else was run. Ask again once the cause is fixed.' };
    }
    if (dismissed) return { tone: 'dashed', label: 'Dismissed', say: 'Dismissed. Nothing ran.' };
    return { tone: 'wait', label: 'Needs confirm', icon: 'wait', say: `The turn stopped. ${o.pendingAction?.name ?? 'A command'} waits for a person: confirm it on its card, or dismiss it.` };
  }
  if (o.status === 'answered') {
    const claims = o.answer ?? [];
    const unchecked = claims.filter((a) => a.requiresConfirm).length;
    const accepted = claims.length - unchecked;
    const dropped = o.droppedClaims.length;
    if (o.reason === 'model-output') return { tone: 'dashed', label: 'No answer · unreadable response', say: 'The model response could not be read as a proposal.', next: 'The response could not be read as a proposal, so there is no answer. Ask again, or choose another model.' };
    if (o.reason === 'refused') return { tone: 'refuse', label: accepted ? 'Answered · last action refused' : 'Last action refused', icon: 'cross', say: 'The gate refused the last proposed action; nothing ran after it.' };
    const oc = turnOutcome(t);
    if (oc.outcome === 'failed') {
      return { tone: 'refuse', label: 'Failed', icon: 'cross', say: `A command failed${oc.reason ? `: ${clip(oc.reason)}` : ''}.`,
        next: `A command failed, so the request was not carried out${oc.reason ? `: ${clip(oc.reason)}` : ''}. Its row says why; ask again once the cause is fixed.` };
    }
    if (accepted > 0) return { tone: 'neutral', label: 'Answered', icon: 'check', say: `Answered: ${plural(accepted, 'accepted claim')}, ${dropped} dropped, ${unchecked} that need a human check.` };
    if (claims.length + dropped === 0) {
      // a command that ran is not undone by the silence after it: its result stands in its row
      const ran = t.executions.length > 0;
      return { tone: 'dashed', label: 'No answer', say: 'No answer: the model proposed no action and made no claim.',
        next: ran ? 'The confirmed command ran, and its result is in its row. After it the model proposed nothing more and made no claim: ask again for what is still missing.'
          : 'The model proposed no action and made no claim, so there is nothing to show. Ask again more specifically, or choose another model.' };
    }
    return unchecked
      ? { tone: 'wait', label: 'Nothing accepted', say: `Nothing accepted: ${plural(unchecked, 'claim')} kept unchecked, ${dropped} dropped.`,
        next: `The gate accepted no claim: ${unchecked === 1 ? '1 is' : `${unchecked} are`} kept unchecked${dropped ? ` and ${dropped} ${dropped === 1 ? 'was' : 'were'} dropped` : ''}. Read ${unchecked === 1 ? 'it' : 'them'} against what ${unchecked === 1 ? 'it cites' : 'they cite'} before relying on ${unchecked === 1 ? 'it' : 'them'}.` }
      : { tone: 'dashed', label: 'Nothing accepted', say: `Nothing accepted: ${plural(dropped, 'claim')} dropped.`,
        next: `The gate dropped ${dropped === 1 ? 'the only claim' : `all ${dropped} claims`}, each with its code: nothing below is an answer. Open the step a claim cites, or ask again.` };
  }
  if (o.status === 'rejected') return { tone: 'refuse', label: 'Rejected', icon: 'cross', say: `Rejected: ${o.error ?? 'the gate refused'}.` };
  if (o.status === 'budget') return { tone: 'dashed', label: (o.reason as string | undefined) === 'aborted' ? 'Stopped' : 'Budget exceeded', say: o.error ?? 'The budget ran out.' };
  return { tone: 'error', label: 'Error', say: `Error: ${o.error ?? ''}` };
}

// ── a turn that continued from the history this browser sent back ──
// The Studio server keeps no record of a turn. After a person confirms a command, the browser sends the turn's observations
// back, and the server marks every claim of that call's answer `requiresConfirm`: it may rest on observations the server
// never made. It marks the answer of the call (`out.answer`) and not the copy inside the trace, and the next call's result
// replaces `out.answer`. So the mark has to be kept here for the steps that are no longer the last: a claim that was shown
// as needing a human check must not turn into an accepted one because the turn moved on.

/** The server's own sentence for the mark (apps/server/src/agent.ts, markClientHistory); a test holds the two together. */
export const CLIENT_HISTORY_NOTE = 'grounded on client-supplied history (no server record)';

type ObsRef = { step: number; name: string };
const sameObs = (a: ObsRef, b: ObsRef) => a === b || (a.step === b.step && a.name === b.name);

/** The execution of this turn that an observation belongs to: its place among the turn's executions and the execution
 *  itself (with the whole result the server returned), or -1 for an observation of a step the server ran itself. */
export function executionOf(t: Pick<Turn, 'executions'>, ob: AgentObservation | undefined): { index: number; exec?: TurnExecution } {
  if (!ob) return { index: -1 };
  const index = t.executions.findIndex((e) => sameObs(e.obs, ob));
  return index < 0 ? { index } : { index, exec: t.executions[index] };
}

/** Where the first execution of the turn stands in the finished trace; -1 while none is merged into it. */
export function firstExecutionAt(t: Pick<Turn, 'executions'>, trace: readonly AgentStep[]): number {
  return trace.findIndex((s) => !!s.observation && t.executions.some((e) => sameObs(e.obs, s.observation!)));
}

/** Whether the step at `index` of a turn's rows (the finished trace, then the steps that are streaming in) was made after a
 *  result came back from this browser. If the server says the turn continued that way and the execution cannot be placed
 *  in the trace, every step counts: the doubt goes to a person. */
export function restsOnBrowserHistory(t: Pick<Turn, 'executions' | 'out'>, trace: readonly AgentStep[], index: number): boolean {
  if (index >= trace.length) return t.executions.length > 0;
  const first = firstExecutionAt(t, trace);
  return first >= 0 ? index > first : !!t.out?.clientHistory;
}

/** The claims of such a step as the server would have marked them: kept, not established, with the server's reason. */
export function asUnchecked<C extends { requiresConfirm?: boolean; note?: string }>(claims: readonly C[] | null | undefined): C[] | null {
  if (!claims) return null;
  return claims.map((c) => (c.requiresConfirm && c.note?.includes(CLIENT_HISTORY_NOTE) ? c : { ...c, requiresConfirm: true, note: `${c.note ? `${c.note} · ` : ''}${CLIENT_HISTORY_NOTE}` }));
}
