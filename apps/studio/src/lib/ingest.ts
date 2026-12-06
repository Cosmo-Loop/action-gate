/**
 * How the pipeline screen classifies what the ingest engine reports. A rejected draft is not one kind of event: an id that already
 * belongs to another origin (a VERIFIED node of another source or written by hand, or a live node of another source) is a conflict
 * only a person can resolve, a store failure is an operational error, and everything else is the promotion gate refusing a draft.
 */
export type RejectClass = 'conflict' | 'error' | 'refused';

const CONFLICT = /^(verified-foreign|id-collision):/;
const ERROR = /^store-error:/;

export function rejectClass(reasons: readonly string[]): RejectClass {
  if (reasons.some((r) => CONFLICT.test(r))) return 'conflict';
  if (reasons.some((r) => ERROR.test(r))) return 'error';
  return 'refused';
}

export const REJECT_LABEL: Record<RejectClass, string> = {
  conflict: 'id conflict — a person must resolve it (rename the source key or retire the other origin)',
  error: 'store error — the node was not written',
  refused: 'refused by the promotion gate',
};

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
/** Colour class of a run status. `cancelled` means the run stopped before every unit was processed: neither done nor failed. */
export const runTone = (status: string): string =>
  status === 'done' ? 'text-green' : status === 'failed' ? 'text-red' : status === 'cancelled' ? 'text-muted' : 'text-amber';
