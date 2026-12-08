/**
 * Tags, pills and references.
 *   Tag         an outlined uppercase pill: a kind, a tier, a state. Tone `person` is an orange frame (it waits for a person),
 *               `refuse` a red one (always beside its reason), `command` the ink frame.
 *   KindTag     the kind of an action: `query` is quiet, `command` is framed in ink; anything else is shown as it is.
 *   Ref         a reference a claim cites or a step produced: `obs:3`, a node id. A button when it opens something.
 *   StatusPill  how something ended: a turn, a run.
 *   Need        a count of things that wait for a person (solid orange, dark figure).
 */
import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type TagTone = 'neutral' | 'command' | 'person' | 'refuse';
export function Tag({ tone = 'neutral', dashed, title, children }: { tone?: TagTone; dashed?: boolean; title?: string; children: ReactNode }) {
  const cls = ['tag', tone === 'command' ? 'tag-cmd' : tone === 'person' ? 'tag-person' : tone === 'refuse' ? 'tag-refuse' : '', dashed ? 'tag-dash' : ''].filter(Boolean).join(' ');
  return <span className={cls} title={title}>{children}</span>;
}

export function KindTag({ kind }: { kind?: string }) {
  if (!kind) return <Tag dashed title="The action is not in the catalogue, so it has no kind">unknown</Tag>;
  return <Tag tone={kind === 'command' ? 'command' : 'neutral'}>{kind}</Tag>;
}

export function Ref({ children, onClick, title }: { children: ReactNode; onClick?: () => void; title?: string }) {
  return onClick
    ? <button type="button" className="obs" onClick={onClick} title={title}>{children}</button>
    : <span className="obs" title={title}>{children}</span>;
}

export type StatusTone = 'neutral' | 'wait' | 'refuse' | 'error' | 'dashed' | 'running';
const ST_CLASS: Record<StatusTone, string> = { neutral: '', wait: 'st-wait', refuse: 'st-no', error: 'st-err', dashed: 'st-dash', running: 'st-run' };
export function StatusPill({ tone = 'neutral', icon, title, children }: { tone?: StatusTone; icon?: IconName; title?: string; children: ReactNode }) {
  return (
    <span className={`st ${ST_CLASS[tone]}`.trim()} title={title}>
      {tone === 'running' ? <span className="spin" aria-hidden="true" /> : icon ? <Icon name={icon} size={11} /> : null}{children}
    </span>
  );
}

export function Need({ n, label }: { n: number; label: string }) {
  return <span className="need" title={label}>{n}<span className="sr"> {label}</span></span>;
}
