/**
 * Run history: the runs the server lists, newest first. One row per run: how it ended, the source, when it started and the
 * four counters (+ written, = unchanged, × rejected, ~ stale). Choosing a row shows that run's events in the panel beside it.
 * A failed run carries the server's reason under its source, with the root as the configuration gives it; a run known to
 * have been forced says so.
 */
import type { Run } from '../../lib/api';
import { cleanError, fmtTook } from '../../lib/pipeline';
import { Empty, Loading } from '../States';
import { rove } from './rove';
import { StatusDot, type DotState } from '../StatusDot';
import { fmtDT } from '../ui';

const DOT: Record<Run['status'], DotState> = { running: 'live', done: 'ok', failed: 'err', cancelled: 'idle' };
const SAY: Record<Run['status'], string> = {
  running: 'running', done: 'done', failed: 'failed',
  cancelled: 'cancelled: the run stopped before every unit was processed',
};

export function RunHistory({ runs, loading, error, selected, onSelect, forced, rootOf }: {
  runs: readonly Run[] | undefined; loading: boolean; /** why the list could not be read */ error?: string | null; selected: string | null; onSelect: (runId: string) => void; forced: (runId: string) => boolean;
  /** a source's root as configured, so an error names that and not the path the server resolved */ rootOf?: (sourceId: string) => string | undefined;
}) {
  const entry = runs?.some((r) => r.runId === selected) ? selected : runs?.[0]?.runId;
  return (
    <section className="panel pl-history" aria-label="Run history">
      <header className="panel-h">
        <h2>Run history</h2>
        {runs && runs.length > 0 ? <span className="count">{runs.length}</span> : null}
        <span className="r pl-legend" aria-hidden="true">+ written · = unchanged · × rejected · ~ stale</span>
      </header>
      <div className="panel-b">
        {runs && runs.length > 0 && (
          <table className="tbl pl-hist">
            <thead>
              <tr>
                <th>status</th><th>source</th><th className="pl-when">started</th>
                <th className="num" title="written">+<span className="sr"> written</span></th>
                <th className="num" title="unchanged">=<span className="sr"> unchanged</span></th>
                <th className="num" title="rejected">×<span className="sr"> rejected</span></th>
                <th className="num" title="stale">~<span className="sr"> stale</span></th>
              </tr>
            </thead>
            {/* one tab stop: the chosen run (else the newest); the arrow keys move through the others */}
            <tbody onKeyDown={rove('.pl-pick')}>
              {runs.map((r) => {
                const c = r.counts; const took = fmtTook(r.startedAt, r.finishedAt); const isForced = forced(r.runId);
                return (
                  <tr key={r.runId} className={r.runId === selected ? 'is-sel' : undefined} onClick={() => onSelect(r.runId)}
                    title={`${r.runId}${took ? ` · took ${took}` : ''} · protected ${c.protected ?? 0} · failed units ${c.failed}`}>
                    <td><span className={`pl-st is-${r.status}`} title={SAY[r.status]}><StatusDot state={DOT[r.status]} />{r.status}</span></td>
                    <td className="t1 pl-src-cell">
                      <button type="button" className="pl-pick" tabIndex={r.runId === entry ? 0 : -1} aria-current={r.runId === selected || undefined} aria-label={`Show the events of run ${r.runId} of ${r.sourceId}`}
                        onClick={(ev) => { ev.stopPropagation(); onSelect(r.runId); }}>{r.sourceId}</button>
                      {isForced ? <span className="pl-tagline"> forced</span> : null}
                      <span className="pl-when-in">{fmtDT(r.startedAt)}</span>
                      {r.error ? <span className="pl-why">{cleanError(r.error, rootOf?.(r.sourceId))}</span> : null}
                    </td>
                    <td className="pl-when">{fmtDT(r.startedAt)}</td>
                    <td className="num t1">{c.promoted}</td>
                    <td className="num">{c.unchanged}</td>
                    <td className={c.rejected ? 'num pl-no' : 'num'}>{c.rejected}</td>
                    <td className="num">{c.stale}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {runs && runs.length === 0 && <Empty title="No runs listed">The server lists the runs since it started (and, with a database journal, the latest runs before that). Run a source to see one here.</Empty>}
        {!runs && loading && <Loading>Loading the runs</Loading>}
        {!runs && !loading && error && <Empty title="The runs could not be read"><span className="pl-why">{error}</span></Empty>}
      </div>
    </section>
  );
}
