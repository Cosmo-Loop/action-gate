/**
 * Empty, loading and error states, and notices.
 *   Empty    nothing to show yet: a headline (`title`), a sentence, optionally an action
 *   Loading  work in flight: three dots and what is being waited for
 *   Skeleton placeholder lines while a region loads
 *   Notice   a failure. It is red, it says what failed and why, and it stays until dismissed (`onDismiss`)
 *   Note     not a failure: a plain remark, or with `person` something that waits for a person (orange frame)
 */
import type { ReactNode } from 'react';
import { Icon } from './Icon';

export function Empty({ title, children, action }: { title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty">{title ? <b>{title}</b> : null}{children ? <p>{children}</p> : null}{action}</div>;
}

export function Loading({ children = 'Loading' }: { children?: ReactNode }) {
  return <div className="loading" role="status"><span className="dots3" aria-hidden="true"><i /><i /><i /></span>{children}</div>;
}

export function Skeleton({ lines = [72, 54, 63] }: { /** width of each line in percent */ lines?: number[] }) {
  return <div className="flex flex-col gap-2.5 p-3" aria-hidden="true">{lines.map((w, i) => <span key={i} className="skel" style={{ width: `${w}%` }} />)}</div>;
}

export function Notice({ label, children, onDismiss }: { /** what failed, e.g. "Run source failed" or a status code */ label: ReactNode; children: ReactNode; onDismiss?: () => void }) {
  return (
    <div className="notice" role="alert">
      <b>{label}</b><span>{children}</span>
      {onDismiss && <button type="button" onClick={onDismiss} aria-label="Dismiss" title="Dismiss"><Icon name="cross" size={12} /></button>}
    </div>
  );
}

export function Note({ person, children, action }: { /** it waits for a person: orange frame */ person?: boolean; children: ReactNode; action?: ReactNode }) {
  return <div className={person ? 'note note-person' : 'note'} role="note"><div className="min-w-0 flex-1">{children}</div>{action}</div>;
}
