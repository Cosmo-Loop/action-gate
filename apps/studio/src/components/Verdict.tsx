/**
 * Verdicts. A verdict is the gate's, so a badge is only ever drawn on the gate: inside a lane's gate cell (`c-gate`) or a
 * GateStrip. A badge is a function of the proposal and the state: it never animates on its own.
 *   allowed        a query or a sandboxed command the gate let run
 *   needs-confirm  a command the gate allowed: it waits for a person (orange on the gate)
 *   refused        a refusal: red, and always with its reason code
 *   accepted       a claim the gate accepted by its rules (lexical: shared words, numbers and codes present; not a proof)
 *   kept           kept · unchecked: a claim the gate let through but could not settle. It needs a human check (orange on the gate)
 *   dropped        a claim the gate removed, with its code
 *   none           nothing to judge (the model's response could not be read as a proposal)
 */
import type { ReactNode } from 'react';
import { Icon } from './Icon';

export type Verdict = 'allowed' | 'needs-confirm' | 'refused' | 'accepted' | 'kept' | 'dropped' | 'none';
export const VERDICT_LABEL: Record<Verdict, string> = {
  allowed: 'Allowed', 'needs-confirm': 'Needs confirm', refused: 'Refused', accepted: 'Accepted', kept: 'Kept · unchecked', dropped: 'Dropped', none: 'Nothing to judge',
};

export function VerdictBadge({ verdict, code }: { verdict: Verdict; /** the reason code of a refusal or a drop; a refusal without one says so */ code?: string }) {
  const badge = verdict === 'refused' ? <span className="vd vd-refuse"><Icon name="cross" size={12} />{VERDICT_LABEL.refused}</span>
    : verdict === 'dropped' ? <span className="vd vd-drop"><Icon name="cross" size={12} />{VERDICT_LABEL.dropped}</span>
    : verdict === 'needs-confirm' || verdict === 'kept' ? <span className="vd vd-confirm"><Icon name="wait" size={12} />{VERDICT_LABEL[verdict]}</span>
    : verdict === 'none' ? <span className="vd vd-none">{VERDICT_LABEL.none}</span>
    : <span className="vd"><Icon name="check" size={12} />{VERDICT_LABEL[verdict]}</span>;
  if (verdict === 'refused') return <span className="vd-row">{badge}<span className="vd-code">{code || 'NO CODE GIVEN'}</span></span>;
  if (verdict === 'dropped') return <span className="vd-row">{badge}{code ? <span className="vd-code quiet">{code}</span> : null}</span>;
  return badge;
}

/** What the gate checked, as it is known: `pass` a filled square, `fail` red, `warn` a suspicion the gate let through (orange). */
export function GateChecks({ items }: { items: { label: string; state?: 'pass' | 'fail' | 'warn'; title?: string }[] }) {
  if (!items.length) return null;
  return (
    <ul className="gchk" aria-label="Checked by the gate">
      {items.map((it) => (
        <li key={it.label} className={it.state === 'fail' ? 'fail' : it.state === 'warn' ? 'warn' : undefined} title={it.title}>
          {it.label}<span className="sr">{it.state === 'fail' ? ': failed' : it.state === 'warn' ? ': allowed, marked as unusual' : ': passed'}</span>
        </li>
      ))}
    </ul>
  );
}

/** A piece of the gate outside the lanes: the ground a VerdictBadge needs when it is shown on its own. */
export function GateStrip({ children }: { children: ReactNode }) {
  return <div className="gate-strip">{children}</div>;
}
