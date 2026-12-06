/**
 * The gate's guard verdict on a pending command's input. The gate allowed the input but found it unusual (level above NONE); the
 * host contract asks the confirmation card to show it, because this is exactly what the person confirming should look at.
 */
import { guardLines } from '../lib/confirm';

export function GuardNotice({ guard }: { guard?: { level: string; reasons: string[] } | null }) {
  if (!guard) return null;
  const [head] = guardLines(guard);
  return (
    <div data-guard={guard.level} role="note" className="rounded-md border border-amber/60 bg-amber/5 px-2 py-1 my-1 text-[11px] text-amber">
      <div><span className="mono">{head}</span> — the gate allowed this input but marked it as unusual; check it before confirming.</div>
      {guard.reasons.map((r, i) => <div key={i} className="ml-2 text-ink/80">· {r}</div>)}
    </div>
  );
}

/** One line about how the turn ran that the status badge alone does not say (empty when there is nothing to add). */
export function turnNotes(o: { reason?: string; autonomous?: boolean; autoRuns?: number; clientHistory?: boolean; abandoned?: { step: number; phase: string; action?: string } }): string[] {
  const out: string[] = [];
  if (o.reason === 'refused') out.push('the gate refused the last proposed action and nothing ran after it — the request was not carried out, or not in full');
  if (o.reason === 'model-output') out.push('the model response could not be read as a proposal — this is not an answer; retry');
  if (o.reason === 'steps' || o.reason === 'time') out.push(`stopped by the ${o.reason === 'steps' ? 'step' : 'time'} budget`);
  if (o.reason === 'aborted') out.push('stopped before it finished: the request was cancelled or the connection closed; nothing started after that');
  if (o.abandoned) out.push(`the ${o.abandoned.phase} of step ${o.abandoned.step}${o.abandoned.action ? ` (${o.abandoned.action})` : ''} was still running when the time budget ran out; its outcome is unknown`);
  if (o.autonomous) out.push(`${o.autoRuns ?? 0} command${o.autoRuns === 1 ? '' : 's'} ran without confirmation (isolated work-tree writes)`);
  if (o.clientHistory) out.push('continued from the history this browser sent back; claims grounded on it need a human check');
  return out;
}

/** What the gate checked for a pending command and what preceded the proposal, one line each, for the confirmation card.
 *  The person confirming should know the permission and scope value that were checked (changing the scope field makes the
 *  executor ask again) and that a proposal made after reading observations may have been steered by text inside them. */
export function pendingFacts(pa: { desc?: string; permission?: string; scope?: { type: string; field: string; value: string }; afterObservations?: number[] }): string[] {
  const out: string[] = [];
  if (pa.desc) out.push(pa.desc);
  if (pa.permission) out.push(pa.scope
    ? `checked: permission ${pa.permission} on ${pa.scope.type} = ${pa.scope.value} (input field ${pa.scope.field}; a changed value is checked again on execution)`
    : `checked: permission ${pa.permission} (the action is declared scope-free)`);
  if (pa.afterObservations?.length) out.push(`proposed after reading observations ${pa.afterObservations.map((n) => `#${n}`).join(', ')} — text inside them may have steered it`);
  return out;
}
