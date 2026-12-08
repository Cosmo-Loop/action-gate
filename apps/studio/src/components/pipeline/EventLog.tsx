/**
 * The events of one ingest run: one line per event the server sent, in the order it sent them.
 *   FarSquares  how far the line got, as four squares: capture · extract · gate · promote (lib/pipeline.ts farOf)
 *   Line        one event in words. The outcome comes first, in a column of its own, so that it is never cut: `created`,
 *               `rewritten`, `protected`, `refused`, `unchanged`. Then what it is about: a long id is cut in the middle and
 *               gives way to nothing else on the line. Reasons and errors stand under the line and wrap. A rejected draft
 *               is red and carries its reasons; an id that belongs to another origin waits for a person (orange).
 *               What ingest wrote is "written" (created or rewritten), never "promoted": promoting is a person's act.
 *   EventPanel  the panel: whose events these are, the filters, the stream's status, the log. The log never scrolls sideways.
 * Nothing here is drawn from anything but the events and the run record they carry.
 */
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import type { IngestEvent } from '../../lib/api';
import { REJECT_LABEL, rejectClass } from '../../lib/ingest';
import { EVENT_FILTERS, cleanError, farOf, farText, filterLog, fmtTook, type EventFilter, type Far, type StreamStatus } from '../../lib/pipeline';
import type { WatchedStream } from '../../lib/useRunStream';
import { go } from '../../lib/route';
import { Button } from '../Button';
import { rove } from './rove';
import { GradeGlyph } from '../Grade';
import { Icon } from '../Icon';
import { MidEllipsis } from '../MidEllipsis';
import { Empty } from '../States';
import { StatusDot, type DotState } from '../StatusDot';
import { StatusPill, type StatusTone } from '../Tag';
import { fmtTime, IcPlay, IcRotate, IcStop } from '../ui';

/** The four squares. They repeat what the line says in words, so assistive technology is given the words only. */
export function FarSquares({ far }: { far: Far | null }) {
  return <span className="pl-far" aria-hidden="true" title={far ? farText(far) : undefined}>{far ? far.map((m, i) => <i key={i} className={m ? `is-${m}` : undefined} />) : null}</span>;
}

/** A node id that opens the node. Not a tab stop of its own: the log is one stop and the arrow keys move through its ids (rove.ts). */
const NodeLink = ({ id }: { id: string }) => <button type="button" tabIndex={-1} className="pl-ev-id" onClick={() => go('nodes', id)} title={`${id}\nOpen in Nodes`}><MidEllipsis text={id} title="" /></button>;
const G = ({ children }: { children: ReactNode }) => <span className="pl-ev-g" aria-hidden="true">{children}</span>;
/** The outcome of a line: first after the squares, never cut. */
const What = ({ children }: { children: ReactNode }) => <span className="pl-ev-w">{children}</span>;
/** What stands under a line and wraps: reasons, an error, the counts of a run. */
const Why = ({ children }: { children: ReactNode }) => <span className="pl-ev-y">{children}</span>;
const REJECT_WORD = { conflict: 'conflict', error: 'store error', refused: 'refused' } as const;

/** One event as a line. `forced`: the run is known to have been forced (the event does not say). `enter`: the line arrived
 *  just now with the live stream. `root`: the source's root as configured, so an error does not print the server's own path. */
export function Line({ e, forced, enter, root }: { e: IngestEvent; forced?: boolean; enter?: boolean; root?: string }) {
  const far = <FarSquares far={farOf(e)} />;
  const cls = (kind: string) => `pl-ev ${kind}${enter ? ' is-enter' : ''}`;
  switch (e.type) {
    case 'run-start':
      return <div className={cls('is-run')}>{far}<G><IcPlay size={11} /></G><span className="pl-ev-s">run {e.run.runId} · {e.run.sourceId}{forced ? ' · forced' : ''} · {fmtTime(e.run.startedAt)}</span></div>;
    case 'run-end': {
      const c = e.run.counts; const took = fmtTook(e.run.startedAt, e.run.finishedAt);
      return (
        <div className={cls(`is-run is-end is-${e.run.status}`)} data-status={e.run.status}>
          {far}<G><IcStop size={11} /></G>
          <span className="pl-ev-s"><b>{e.run.status}</b>{e.run.status === 'cancelled' ? ' (stopped before every unit was processed)' : ''}{e.run.error ? ` — ${cleanError(e.run.error, root)}` : ''}</span>
          <Why>written {c.promoted} · rejected {c.rejected} · protected {c.protected ?? 0} · unchanged {c.unchanged} · stale {c.stale}{c.failed ? ` · failed ${c.failed}` : ''}{took ? ` · ${took}` : ''}</Why>
        </div>
      );
    }
    case 'unit': {
      const failed = e.status === 'failed'; const same = e.status === 'unchanged';
      return (
        <div className={cls(failed ? 'is-unit is-fail' : 'is-unit')}>
          {far}<G>{same ? '=' : failed ? '!' : '·'}</G><What>{same ? 'unchanged' : failed ? 'failed' : `${e.drafts} ${e.drafts === 1 ? 'draft' : 'drafts'}`}</What>
          <span className="pl-ev-s"><MidEllipsis className={failed ? undefined : 'pl-ev-k'} text={e.unitKey} /></span>
          {failed ? <Why>extraction failed{e.error ? `: ${cleanError(e.error, root)}` : ''}</Why> : null}
        </div>
      );
    }
    case 'node':
      return (
        <div className={cls('is-node')}>
          {far}<G>{e.created ? <Icon name="plus" size={11} /> : <IcRotate size={11} />}</G><What>{e.created ? 'created' : 'rewritten'}</What>
          <span className="pl-ev-s"><span className="pl-ev-x"><GradeGlyph grade={e.grade} /><span className="pl-ev-gw">{e.grade}</span></span><NodeLink id={e.id} /></span>
        </div>
      );
    case 'reject': {
      const k = rejectClass(e.reasons);
      return (
        <div data-reject={k} className={cls(k === 'conflict' ? 'is-conflict' : 'is-reject')}>
          {far}<G><Icon name={k === 'conflict' ? 'wait' : 'cross'} size={11} /></G><What>{REJECT_WORD[k]}</What>
          <span className="pl-ev-s">{k === 'conflict' ? <NodeLink id={e.id} /> : <MidEllipsis text={e.id} />}</span>
          <Why>{e.reasons.join(', ')} · {REJECT_LABEL[k]}</Why>
        </div>
      );
    }
    case 'protected':
      return (
        <div className={cls('is-protected')}>
          {far}<G>=</G><What>protected</What>
          <span className="pl-ev-s"><span className="pl-ev-x"><GradeGlyph grade="VERIFIED" /><span className="pl-ev-gw">VERIFIED</span></span><NodeLink id={e.id} /></span>
          <Why>same content: the existing VERIFIED node was kept, nothing was written</Why>
        </div>
      );
    case 'stale':
      return <div className={cls('is-stale')}>{far}<G>~</G><What>stale</What><span className="pl-ev-s"><NodeLink id={e.id} /></span><Why>its source is gone: marked stale</Why></div>;
  }
}

const PILL: Record<StreamStatus, { tone: StatusTone; label: string; dot: DotState }> = {
  idle: { tone: 'dashed', label: 'idle', dot: 'idle' },
  connecting: { tone: 'running', label: 'connecting', dot: 'idle' },
  live: { tone: 'running', label: 'live', dot: 'live' },
  done: { tone: 'neutral', label: 'done', dot: 'ok' },
  failed: { tone: 'error', label: 'failed', dot: 'err' },
  cancelled: { tone: 'dashed', label: 'cancelled', dot: 'idle' },
  lost: { tone: 'refuse', label: 'stream lost', dot: 'err' },
  gone: { tone: 'dashed', label: 'no events', dot: 'idle' },
};
/** A line that arrived this long after the stream opened is news; anything earlier came with the replay. */
const REPLAY_MS = 400;
const ENTER_MS = 600;

export function EventPanel({ stream, status, filter, onFilter, forced, root }: {
  stream: WatchedStream & { reconnect: () => void }; status: StreamStatus; filter: EventFilter; onFilter: (f: EventFilter) => void; forced: boolean;
  /** the watched source's root as configured */ root?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shown = filterLog(stream.log, filter);
  // follow the newest line unless the reader scrolled up
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [stream.total, filter, status]);
  useEffect(() => { stick.current = true; }, [stream.runId]);
  const onScroll = useCallback(() => { const el = scroller.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }, []);
  const pill = PILL[status];
  const now = typeof performance === 'undefined' ? 0 : performance.now();
  const run = stream.run;
  const only = filter !== 'all' && !shown.some((x) => x.e.type === filter);

  return (
    <section className="panel pl-events" aria-label="Events of a run">
      <header className="panel-h">
        <StatusDot state={pill.dot} />
        {/* the pill says whether the run is live: the title does not claim it over a run that is over */}
        <h2>Run events</h2>
        {stream.runId && <span className="pl-cap">{stream.runId}{run ? ` · ${run.sourceId}` : ''}{forced ? ' · forced' : ''}</span>}
        <span className="pl-filters" role="group" aria-label="Show events of one kind">
          {EVENT_FILTERS.map((f) => (
            <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => onFilter(f)}>
              {f}{f !== 'all' && stream.seen[f] > 0 ? <span className="pl-chip-n"> {stream.seen[f]}</span> : null}
            </button>
          ))}
        </span>
        <span className="pl-pill"><StatusPill tone={pill.tone}>{pill.label}</StatusPill></span>
      </header>
      <div className="pl-key"><span className="pl-far" aria-hidden="true"><i className="is-on" /><i className="is-on" /><i className="is-on" /><i className="is-on" /></span><span>how far each line got: capture · extract · gate · promote</span></div>
      <div className="panel-b" ref={scroller} onScroll={onScroll} onKeyDown={rove('.pl-ev-id')} tabIndex={0} role="log" aria-live="off"
        aria-label={stream.runId ? `Events of run ${stream.runId}. The arrow keys move through the node ids; Enter opens one.` : 'Events'}>
        {!stream.runId ? <Empty title="No run to watch">Run a source to see its events arrive, one line per event.</Empty>
          : status === 'gone' ? (
            <Empty title="The server holds no events for this run"
              action={<Button size="sm" onClick={stream.reconnect}>Try again</Button>}>
              {stream.message ? <><span className="mono">{stream.message}</span><br /></> : null}
              The server keeps the events of a run in its memory, until it is restarted. After a restart the run history can still list the run and its counts, without its events.
            </Empty>
          ) : stream.total === 0 ? <Empty>Waiting for events…</Empty>
          : (
            <div className="pl-log">
              {stream.dropped > 0 && filter === 'all' && <div className="pl-ev is-note">{stream.dropped} earlier lines are not kept on screen; the counts include them.</div>}
              {!stream.complete && <div className="pl-ev is-note">The server no longer holds the beginning of this run: the lines start where its buffer starts.</div>}
              {shown.map((x) => <Line key={x.n} e={x.e} forced={forced} root={root} enter={status === 'live' && x.at - stream.openedAt > REPLAY_MS && now - x.at < ENTER_MS} />)}
              {only && <div className="pl-ev is-note">No {filter} event in this run{status === 'live' ? ' so far' : ''}.</div>}
              {stream.ended && stream.complete && stream.created + stream.rewritten > 0 && (filter === 'all' || filter === 'node') && (
                <div className="pl-ev is-note">of the {stream.created + stream.rewritten} written: {stream.created} created · {stream.rewritten} rewritten</div>
              )}
              {status === 'lost' && (
                <div className="pl-ev is-lost" role="alert">
                  <FarSquares far={null} /><G>!</G><What>lost</What><span className="pl-ev-s"><button type="button" className="link" onClick={stream.reconnect}>reconnect</button></span>
                  <Why>the stream closed before the run reported its end{stream.message ? ` — ${stream.message}` : ''}</Why>
                </div>
              )}
            </div>
          )}
      </div>
    </section>
  );
}
