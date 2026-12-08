/**
 * StatusDot — a state in 8 px. Form first, colour second:
 *   ok    a solid disc           connected, done
 *   live  a disc with a ping     a run is live (machine activity never borrows the orange)
 *   wait  an orange ring         waits for a person
 *   err   a red square           failed, unauthorized
 *   idle  a hollow ring          nothing yet
 * `label` is read by assistive technology; the visible text beside the dot usually says the same.
 */
export type DotState = 'ok' | 'live' | 'wait' | 'err' | 'idle';
export function StatusDot({ state, label }: { state: DotState; label?: string }) {
  return <span className={`dotst ${state}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}
