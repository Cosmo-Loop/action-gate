/**
 * The sources as rows of one table, the stages as its columns: capture → extract → gate → promote. The gate column is the
 * screen's one black block and runs through every row.
 *   SourceHeads  the column titles (the gate's is the block's title)
 *   SourceRow    one source: what it is, the counters of its last run at each stage on a thin line with a dot per stage,
 *                the last run, and the buttons that start one. A failed run says what failed and what to fix, in the row
 *                (lib/pipeline.ts runFailure). [Force…] only opens the statement of what a forced run does
 * A stage shows a number only when the run carries it: a source with no run listed shows hollow dots and no figures.
 * Narrower than 900 px the rows become stacked cards and each stage carries its own label (styles/pipeline.css).
 */
import type { ReactNode } from 'react';
import type { Run, SourceInfo } from '../../lib/api';
import { fmtTook, runFailure, STAGES, stagesOf, type BatchPlace, type EventFilter, type ReasonTally, type StageNote, type StageView } from '../../lib/pipeline';
import { Button } from '../Button';
import { GradeGlyph } from '../Grade';
import { PartitionChip } from '../PartitionChip';
import { StatusDot } from '../StatusDot';
import { Tag } from '../Tag';
import { fmtDT, IcEye, IcPlay, IcRotate } from '../ui';

export function SourceHeads({ children }: { /** what stands beside the word Source: how many, the filters */ children?: ReactNode }) {
  return (
    <div className="pl-src is-heads">
      <div className="pl-info"><span className="lbl">Source</span>{children}</div>
      <div className="pl-sg" data-s="capture" aria-hidden="true"><span className="lbl">Capture</span></div>
      <div className="pl-sg" data-s="extract" aria-hidden="true"><span className="lbl">Extract</span></div>
      <div className="pl-sg pl-gate" data-s="gate" aria-hidden="true"><span className="pl-gate-t">The gate <b>judges</b></span></div>
      <div className="pl-sg" data-s="promote" aria-hidden="true"><span className="lbl">Promote</span></div>
      <div className="pl-run" aria-hidden="true"><span className="lbl">Last run</span></div>
    </div>
  );
}

/** The table with nothing in it: the columns stand, the gate still runs through, and the place of the sources says why it is
 *  empty (no source is configured, the server did not answer, the answer is on its way). */
export function SourceBlank({ children }: { children: ReactNode }) {
  return (
    <section className="pl-srcs is-blank" aria-label="Sources">
      <div className="pl-top"><SourceHeads /></div>
      <div className="pl-src pl-blank">
        <div className="pl-info">{children}</div>
        <div className="pl-sg pl-gate" data-s="gate" aria-hidden="true" />
      </div>
    </section>
  );
}

function Note({ note, onShow }: { note: StageNote; onShow?: (f: EventFilter) => void }) {
  const body = <>{note.tone === 'kept' ? <GradeGlyph grade="VERIFIED" size={10} title="VERIFIED nodes the gate kept as they are" /> : null}{note.n} {note.label}</>;
  const cls = `pl-u${note.tone === 'refuse' ? ' pl-no' : ''}`;
  return note.show && note.n > 0 && onShow
    ? <button type="button" className={`${cls} pl-u-btn`} onClick={() => onShow(note.show!)} title={`Show the ${note.label} lines of this run in the event log`}>{body}</button>
    : <span className={cls}>{body}</span>;
}

/** How many reason codes a gate cell lists before it says how many more there are */
const REASONS_SHOWN = 3;

function Stage({ v, go, live, onShow, reasons }: {
  v: StageView; /** the next stage was reached: the line leaving this one is drawn dark */ go: boolean; live: boolean; onShow?: (f: EventFilter) => void;
  /** the gate only: why drafts were rejected, when the run's events are in hand */ reasons?: readonly ReasonTally[];
}) {
  return (
    <div className={`pl-sg${v.stage === 'gate' ? ' pl-gate' : ''}${v.on ? ' is-on' : ''}${go ? ' is-go' : ''}`} data-s={v.stage}>
      {/* the dot is drawn again when its figure changes while the run is live: that is the tick of an arriving event */}
      <span key={live ? v.n : 'still'} className={live && v.on ? 'pl-dot is-tick' : 'pl-dot'} aria-hidden="true" />
      <span className="pl-lbl" aria-hidden="true">{v.stage}</span>
      <span className="sr">{v.stage}: </span>
      <span className="pl-n">{v.n}</span>
      {v.unit ? <span className="pl-u pl-unit">{v.unit}</span> : null}
      {v.notes.map((n) => <Note key={n.label} note={n} onShow={onShow} />)}
      {reasons?.slice(0, REASONS_SHOWN).map((r) => <span key={r.code} className={`pl-u pl-why-code is-${r.kind}`} title={r.kind === 'conflict' ? 'The id belongs to another origin: a person must resolve it' : undefined}>{r.code} × {r.n}</span>)}
      {reasons && reasons.length > REASONS_SHOWN ? <span className="pl-u pl-why-code">+ {reasons.length - REASONS_SHOWN} more {reasons.length - REASONS_SHOWN === 1 ? 'reason' : 'reasons'}</span> : null}
    </div>
  );
}

/** A stage of a source with no run to show: the dot stays hollow and no figure is written. */
function NoStage({ stage }: { stage: (typeof STAGES)[number] }) {
  return (
    <div className={`pl-sg${stage === 'gate' ? ' pl-gate' : ''}`} data-s={stage}>
      <span className="pl-dot" aria-hidden="true" /><span className="pl-lbl" aria-hidden="true">{stage}</span>
      <span className="pl-n is-none" aria-hidden="true">–</span><span className="sr">{stage}: no figure</span>
    </div>
  );
}

export interface SourceRowProps {
  s: SourceInfo;
  hue: string;
  /** the run the row draws: the last one listed, or the live one */
  run?: Run;
  live: boolean;
  /** the event log is showing this row's run */
  watched: boolean;
  /** the run is known to have been forced */
  forced: boolean;
  place: BatchPlace;
  dense: boolean;
  /** a start request is in flight (for this row: `starting`) */
  busy: boolean;
  starting: boolean;
  onRun: () => void;
  /** opens the statement of what a forced run does; the run is sent from there */
  onForce: () => void;
  onWatch: () => void;
  /** show this row's run in the event log, filtered */
  onShow?: (f: EventFilter) => void;
  /** why the gate rejected drafts of this run: known only while the event log holds this run */
  reasons?: readonly ReasonTally[];
  /** what waits for a person on this row: a `pl-waits` block behind the gate and, while candidates are being read, a
   *  `pl-read` block under the source */
  children?: ReactNode;
}

const ONDEMAND = 'On demand only (costly): Run all and the partition runs leave it out';
const NO_UNITS = 'The server could not list the units of this source (for example, its root is missing)';

export function SourceRow({ s, hue, run, live, watched, forced, place, dense, busy, starting, onRun, onForce, onWatch, onShow, reasons, children }: SourceRowProps) {
  const stages = run ? stagesOf(run.counts) : null;
  const units = s.unitCount === null ? 'units unknown' : `${s.unitCount} ${s.unitCount === 1 ? 'unit' : 'units'}`;
  const took = run ? fmtTook(run.startedAt, run.finishedAt) : '';
  const failure = !live && run?.error ? runFailure(run.error, s) : null;
  return (
    <article className={`pl-src${live ? ' is-live' : ''}${watched ? ' is-watched' : ''}`} data-src={s.id} aria-label={`Source ${s.id}`}>
      <div className="pl-info">
        <div className="pl-h">
          <h2 className="pl-id" title={s.id}>{s.id}</h2>
          {dense ? null : <PartitionChip id={s.domain} hue={hue} size="sm" title={`partition ${s.domain}`} />}
          {s.ondemand && !dense && <Tag dashed title={ONDEMAND}>on-demand</Tag>}
          {live && <StatusDot state="live" label="running" />}
        </div>
        <div className="pl-sub" title={dense ? `${s.note || s.root}\n${units}` : undefined}>
          {/* compact rows name the partition here, with its square, so that the id keeps the first line to itself */}
          {dense
            ? <span className="pl-meta"><span className="pl-part" title={`partition ${s.domain}`}><span className="sw" style={{ background: hue }} />{s.domain}</span>{s.unitCount === null ? <span title={NO_UNITS}> · units unknown</span> : null}{s.ondemand ? <span title={ONDEMAND}> · on-demand</span> : null} · ns={s.ns} · {s.tier}</span>
            : <span className="pl-meta" title={s.unitCount === null ? NO_UNITS : `${s.kind} connector`}>{s.tier} · ns={s.ns} · {units}</span>}
          <p className="pl-note" title={s.note ? `${s.note}\n${s.root}` : s.root}>{s.note || <span className="mono">{s.root}</span>}</p>
        </div>
        {/* why the last run failed and what to fix: with the source, whose root it names; said whole, not left to a title */}
        {failure ? <p className="pl-why" role="note"><b>{failure.what}</b> <span className="pl-fix">{failure.fix}</span></p> : null}
      </div>

      {stages ? stages.map((v, i) => <Stage key={v.stage} v={v} go={!!stages[i + 1]?.on} live={live} onShow={run && onShow ? onShow : undefined} reasons={v.stage === 'gate' ? reasons : undefined} />) : STAGES.map((st) => <NoStage key={st} stage={st} />)}

      <div className="pl-run">
        <div className="pl-last">
          {live ? (
            <span className="pl-when">running{run ? <> · <b className="mono">{run.counts.captured}{s.unitCount !== null ? ` / ${s.unitCount}` : ''}</b> units</> : null}</span>
          ) : run ? (
            <span className="pl-when" title={`${run.runId}${took ? ` · took ${took}` : ''}`}>
              <span className="pl-word">last </span><b className="mono">{fmtDT(run.startedAt)}</b> · <span className={`pl-status is-${run.status}`} title={run.status === 'cancelled' ? 'The run stopped before every unit was processed' : undefined}>{run.status}</span>{forced ? ' · forced' : ''}
            </span>
          ) : (
            <span className="pl-when" title="The server lists no run of this source: it lists the runs since it started and, with a database journal, the latest runs before that">no run listed</span>
          )}
          {place?.state === 'queued' ? <Tag dashed title={`In the queue of the running batch: ${place.place} of ${place.of}`}>queued · {place.place === 1 ? 'next' : `${place.place - 1} ahead`}</Tag> : null}
          {place?.state === 'skipped' ? <span className="pl-skip" title={place.reason}>skipped by the batch — {place.reason}</span> : null}
        </div>
        <div className="pl-acts">
          {live && !watched ? (
            <Button size="sm" icon={dense} onClick={onWatch} aria-label={`Watch the run of ${s.id}`} title="Show this run in the event log"><IcEye size={11} />{dense ? null : 'Watch'}</Button>
          ) : (
            <>
              <Button size="sm" icon={dense} disabled={live || busy} loading={starting} onClick={onRun} aria-label={`Run ${s.id}`} title="Run: capture the source and process the units that changed">
                {starting ? null : <IcPlay size={11} />}{dense ? null : 'Run'}
              </Button>
              <Button size="sm" variant="ghost" icon={dense} disabled={live || busy} onClick={onForce} aria-label={`Force re-extraction of ${s.id}…`} title="Force: re-extract every unit, also the unchanged ones. Opens the statement of what that does; nothing is sent yet">
                <IcRotate size={11} />{dense ? null : 'Force…'}
              </Button>
            </>
          )}
        </div>
      </div>

      {children}
    </article>
  );
}
