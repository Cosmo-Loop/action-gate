/**
 * Panel — a framed region of a screen: a surface, a hairline, an optional header (title on the left, tools on the right).
 * The body scrolls; `pad` gives it the standard inner padding. `live` puts the "something is running" dot before the title.
 * ScreenHeader — the first line of every screen: an uppercase display title, one line that says what the screen is for,
 * and the screen's tools on the right.
 */
import type { ReactNode } from 'react';
import { StatusDot } from './StatusDot';

export function Panel({ title, right, children, className = '', pad = true, live, label }: {
  title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; pad?: boolean; live?: boolean; /** accessible name when there is no visible title */ label?: string;
}) {
  return (
    <section className={`panel ${className}`.trim()} aria-label={label}>
      {(title || right) && (
        <header className="panel-h">
          {live && <StatusDot state="live" label="running" />}
          <h2>{title}</h2>
          {right ? <span className="r">{right}</span> : null}
        </header>
      )}
      <div className={pad ? 'panel-b pad' : 'panel-b'}>{children}</div>
    </section>
  );
}

export function ScreenHeader({ title, children, tools, wide }: { title: string; /** the description */ children?: ReactNode; tools?: ReactNode; /** let the description run wider than the default 44 characters */ wide?: boolean }) {
  return (
    <div className="scr-head">
      <h1 className="scr-title">{title}</h1>
      {children ? <p className={wide ? 'scr-cap wide' : 'scr-cap'}>{children}</p> : null}
      {tools ? <div className="scr-tools">{tools}</div> : null}
    </div>
  );
}

/** A row of a list that can be chosen (a node, a search hit, a request): a full-width button. The chosen one carries a 2 px ink
 *  bar and `aria-current`. `stacked` lays the content out as lines of its own instead of one line. For tabular data use a
 *  <table className="tbl"> and mark the chosen <tr> with `is-sel`. */
export function ListRow({ selected, onClick, stacked, title, children }: { selected?: boolean; onClick: () => void; stacked?: boolean; title?: string; children: ReactNode }) {
  return <button type="button" onClick={onClick} aria-current={selected || undefined} title={title} className={`row-btn${stacked ? ' is-stacked' : ''}${selected ? ' is-sel' : ''}`}>{children}</button>;
}

/** A number with its label: the counters of a run. `tone="refuse"` colours a non-zero count of failures or refusals. */
export function Stat({ label, value, tone, live }: { label: string; value: number | string; tone?: 'refuse'; live?: boolean }) {
  const zero = value === 0 || value === '0';
  return (
    <div className="stat">
      <div className="stat-l">{live && <StatusDot state="live" label="running" />}{label}</div>
      <div className={`stat-v${zero ? ' is-zero' : tone === 'refuse' ? ' is-refuse' : ''}`}>{value}</div>
    </div>
  );
}
