/**
 * What the Pipeline screen draws, worked out from what the server sends and from nothing else. Free of React and of the DOM,
 * so every rule here is tested in Node (test/ui-logic.test.mjs).
 *
 *   stagesOf      a run's counters as the four stages of a source row: capture → extract → gate → promote
 *   farOf         how far one event line got, as the four squares of the event log
 *   applyEvents   the event stream of one run, reduced to a log and to counters
 *   lastRunBy     the newest run of every source in the list the server gave
 *   batchPlace    where a source stands in the server's batch
 *   forced runs   which runs are known to have been forced (the run itself does not say)
 *   asks          what a forced run, stopping a batch and inheriting verification do, stated before the second click
 *   runFailure    what a failed run says in the page: what failed and what to fix, with the root as the configuration gives it
 */
import type { Batch, Counts, IngestEvent, Run, SourceInfo } from './api';
import { rejectClass, type RejectClass } from './ingest';

export const STAGES = ['capture', 'extract', 'gate', 'promote'] as const;
export type StageName = (typeof STAGES)[number];

export const ZERO: Readonly<Counts> = Object.freeze({ captured: 0, unchanged: 0, extracted: 0, promoted: 0, rejected: 0, protected: 0, stale: 0, failed: 0 });

/** A line under a stage's number. `refuse`: a refusal or a failure (red, and the line leads to its reasons). `kept`: VERIFIED
 *  nodes the gate left untouched. `show` names the event filter that lists what the line counts. */
export interface StageNote { n: number; label: string; tone?: 'refuse' | 'kept'; show?: 'reject' | 'unit' | 'protected' | 'stale' }
export interface StageView { stage: StageName; n: number; unit: string; on: boolean; notes: StageNote[] }

/**
 * The four stages of one run, from its counters.
 *  · capture   units the connector yielded.
 *  · extract   drafts the extractors produced; under it the units skipped as unchanged and the units whose extraction failed.
 *  · gate      what the gate was asked to judge and what it held back. The server sends no "judged" counter: the number is
 *              the sum of the three outcomes it does send (promoted + protected + rejected), as the approved concept draws it.
 *              Once the gate was reached, `rejected` is written also at zero: an operator looks for that word first.
 *  · promote   records written (created, rewritten, or revived), at the grade the method gives; under it the nodes the run
 *              marked stale. The stage keeps its name; its count is "written": promoting is what a person does to a node.
 * A stage is `on` when the run reached it.
 */
export function stagesOf(c: Counts): StageView[] {
  const kept = c.protected ?? 0;
  const judged = c.promoted + kept + c.rejected;
  const note = (n: number, label: string, extra: Partial<StageNote> = {}): StageNote => ({ n, label, ...extra });
  return [
    { stage: 'capture', n: c.captured, unit: c.captured === 1 ? 'unit' : 'units', on: c.captured > 0, notes: [] },
    { stage: 'extract', n: c.extracted, unit: c.extracted === 1 ? 'draft' : 'drafts', on: c.extracted + c.unchanged + c.failed > 0,
      notes: [...(c.unchanged > 0 ? [note(c.unchanged, 'unchanged')] : []), ...(c.failed > 0 ? [note(c.failed, 'failed', { tone: 'refuse', show: 'unit' })] : [])] },
    { stage: 'gate', n: judged, unit: '', on: judged > 0,
      notes: judged > 0 ? [note(c.rejected, 'rejected', c.rejected > 0 ? { tone: 'refuse', show: 'reject' } : {}), ...(kept > 0 ? [note(kept, 'protected', { tone: 'kept', show: 'protected' })] : [])] : [] },
    { stage: 'promote', n: c.promoted, unit: 'written', on: c.promoted > 0, notes: c.stale > 0 ? [note(c.stale, 'stale', { show: 'stale' })] : [] },
  ];
}

/** One square of the four: reached (`on`), stopped there by a refusal or a failure (`no`), stopped there for a person (`hu`),
 *  or not reached (''). */
export type FarMark = 'on' | 'no' | 'hu' | '';
export type Far = readonly [FarMark, FarMark, FarMark, FarMark];
const FAR_NONE: Far = ['', '', '', ''];

/**
 * How far one event got: capture · extract · gate · promote.
 *  · a unit: captured; extracted unless it was skipped as unchanged; a failed unit stopped at extraction.
 *  · a node: all four. · protected: the gate kept the existing VERIFIED node, nothing was written.
 *  · a rejected draft stopped at the gate: refused, or (an id that belongs to another origin) waiting for a person.
 *    A store error is drawn at the last square: the event does not say at which step the store failed, only that the node
 *    was not written.
 *  · stale: the source no longer yields the node, so nothing was captured. Run start and end are not units of work: null.
 */
export function farOf(e: IngestEvent): Far | null {
  switch (e.type) {
    case 'unit': return e.status === 'failed' ? ['on', 'no', '', ''] : e.status === 'unchanged' ? ['on', '', '', ''] : ['on', 'on', '', ''];
    case 'node': return ['on', 'on', 'on', 'on'];
    case 'protected': return ['on', 'on', 'on', ''];
    case 'reject': { const k = rejectClass(e.reasons); return k === 'error' ? ['on', 'on', 'on', 'no'] : ['on', 'on', k === 'conflict' ? 'hu' : 'no', '']; }
    case 'stale': return FAR_NONE;
    default: return null;
  }
}
const FAR_WORD: Record<FarMark, string> = { on: 'reached', no: 'stopped', hu: 'waits for a person', '': 'not reached' };
/** The four squares in words, for assistive technology. */
export const farText = (far: Far): string => STAGES.map((s, i) => `${s} ${FAR_WORD[far[i]]}`).join(', ');

/** The stable part of a reason: what stands before the first ':' (`verified-foreign:a.md@docs` → `verified-foreign`). */
export const reasonCode = (reason: string): string => { const i = reason.indexOf(':'); return i < 0 ? reason : reason.slice(0, i); };
const DECIDES: Record<RejectClass, RegExp | null> = { conflict: /^(verified-foreign|id-collision):/, error: /^store-error:/, refused: null };
/** The one code a rejected draft is counted under: the reason that makes it a conflict or a store error when it is one,
 *  otherwise the first reason the gate gave. A draft is counted once, so the codes of a run add up to its rejections. */
export function leadReason(reasons: readonly string[]): { code: string; kind: RejectClass } {
  const kind = rejectClass(reasons);
  const re = DECIDES[kind];
  return { code: reasonCode((re && reasons.find((r) => re.test(r))) || reasons[0] || 'no reason given'), kind };
}

// ── the event stream of one run ──
export type EventFilter = 'all' | 'node' | 'protected' | 'reject' | 'stale' | 'unit';
export const EVENT_FILTERS: readonly EventFilter[] = ['all', 'node', 'protected', 'reject', 'stale', 'unit'];
/** A line of the log: the event, its place in the stream as received, and when it arrived (ms, for the entrance of a live line). */
export interface LogEntry { n: number; e: IngestEvent; at: number }
/** `connecting` nothing received yet · `live` events are arriving · `ended` the server closed the stream · `lost` the stream
 *  broke before the run reported its end · `gone` the server has no events for this run. */
export type StreamPhase = 'idle' | 'connecting' | 'live' | 'ended' | 'lost' | 'gone';
export interface ReasonTally { code: string; n: number; kind: RejectClass }
export interface StreamState {
  runId: string | null;
  phase: StreamPhase;
  /** The run as the stream named it: the source and the start from its first event, the outcome from its last. */
  run: Run | null;
  /** The run's final record, once the stream carried it. */
  ended: Run | null;
  /** Counted from the events received; replaced by the run's own counters when it ends. */
  counts: Counts;
  /** The stream began with the run's first event, so `counts` is the whole run so far. False when the server's buffer had
   *  already dropped the beginning: the counters of the run list are the ones to show then. */
  complete: boolean;
  created: number; rewritten: number;
  /** How many events of each kind arrived (the filters show these). */
  seen: Record<Exclude<EventFilter, 'all'>, number>;
  /** Why drafts were rejected: one code per rejected draft (leadReason), most frequent first. */
  reasons: ReasonTally[];
  log: LogEntry[];
  /** Lines no longer kept in `log` (the newest LOG_KEEP stay); counters include them. */
  dropped: number;
  total: number;
  /** Why the stream is `lost` or `gone`, in the server's words when it gave any. */
  message?: string;
}
export const LOG_KEEP = 800;

export const idleStream = (runId: string | null = null): StreamState => ({
  runId, phase: runId ? 'connecting' : 'idle', run: null, ended: null, counts: { ...ZERO }, complete: false, created: 0, rewritten: 0,
  seen: { node: 0, protected: 0, reject: 0, stale: 0, unit: 0 }, reasons: [], log: [], dropped: 0, total: 0,
});

/**
 * Reduce a batch of events into the state. The counters start at zero and are counted from the events themselves: the run
 * record inside `run-start` is not a snapshot of the start (a replayed stream carries the counters the run has now), so
 * taking it as a baseline would count every replayed event twice. `run-end` carries the run's own final counters.
 */
export function applyEvents(s: StreamState, events: readonly IngestEvent[], now = 0, keep = LOG_KEEP): StreamState {
  if (events.length === 0) return s;
  const counts = { ...s.counts, protected: s.counts.protected ?? 0 };
  const seen = { ...s.seen };
  const tally = new Map(s.reasons.map((r) => [r.code, { ...r }]));
  let { run, ended, complete, created, rewritten, total } = s;
  const add: LogEntry[] = [];
  for (const e of events) {
    if (total === 0) complete = e.type === 'run-start';
    add.push({ n: total++, e, at: now });
    switch (e.type) {
      // of the record inside run-start only what cannot change is kept: whose run it is and when it started
      case 'run-start': run = { runId: e.run.runId, sourceId: e.run.sourceId, startedAt: e.run.startedAt, status: 'running', counts: { ...ZERO } }; break;
      case 'run-end': ended = e.run; run = e.run; break;
      case 'unit':
        seen.unit++; counts.captured++; counts.extracted += e.drafts || 0;
        if (e.status === 'unchanged') counts.unchanged++; else if (e.status === 'failed') counts.failed++;
        break;
      case 'node': seen.node++; counts.promoted++; if (e.created) created++; else rewritten++; break;
      case 'protected': seen.protected++; counts.protected++; break;
      case 'stale': seen.stale++; counts.stale++; break;
      case 'reject': {
        seen.reject++; counts.rejected++;
        const { code, kind } = leadReason(e.reasons);
        const t = tally.get(code) ?? { code, n: 0, kind };
        t.n++; tally.set(code, t);
        break;
      }
    }
  }
  const all = s.log.concat(add);
  const over = Math.max(0, all.length - keep);
  return {
    ...s, phase: s.phase === 'connecting' || s.phase === 'idle' ? 'live' : s.phase, run, ended, complete, created, rewritten, total, seen,
    counts: ended ? { ...ZERO, ...ended.counts } : counts,
    reasons: [...tally.values()].sort((a, b) => b.n - a.n || a.code.localeCompare(b.code)),
    log: over ? all.slice(over) : all, dropped: s.dropped + over,
  };
}

/** What the stream says about the run in one word: the run's own outcome once it reported one, otherwise the stream's state.
 *  A stream that closed without the run's end is `lost`, never `done`. */
export type StreamStatus = 'idle' | 'connecting' | 'live' | 'done' | 'failed' | 'cancelled' | 'lost' | 'gone';
export function streamStatus(s: StreamState): StreamStatus {
  if (s.ended) return s.ended.status === 'running' ? 'live' : s.ended.status;
  if (s.phase === 'ended') return 'lost';
  return s.phase;
}

/** The lines a filter shows: a kind of event, with the run's first and last line kept so the log still says whose it is. */
export const filterLog = (log: readonly LogEntry[], f: EventFilter): readonly LogEntry[] =>
  f === 'all' ? log : log.filter((x) => x.e.type === f || x.e.type === 'run-start' || x.e.type === 'run-end');

// ── runs and sources ──
/** The newest run of every source in the list (the list is not assumed to be sorted). `also`: runs known from elsewhere
 *  (the final record of a run whose stream this page watched to its end), which the polled list may not carry yet. */
export function lastRunBy(runs: readonly Run[] | undefined, also: Iterable<Run> = []): Map<string, Run> {
  const m = new Map<string, Run>();
  const take = (r: Run) => { const cur = m.get(r.sourceId); if (!cur || r.startedAt > cur.startedAt || (r.runId === cur.runId && cur.status === 'running')) m.set(r.sourceId, r); };
  for (const r of runs ?? []) take(r);
  for (const r of also) take(r);
  return m;
}

/**
 * The run a source row draws, and whether it is running. The list of runs is polled, the stream is immediate, and the
 * source's own `activeRun` is polled too, so the three can disagree for a moment. The rule:
 *  · the watched stream wins for its own run: the final record once the run ended, the counters counted from its events
 *    while it runs (only when the stream holds the run from its first event);
 *  · a run this page has just started (`begun`: the server's answer to the start request, status `running`) is running
 *    until the stream or the list says how it ended, even while the server is too busy to say anything else;
 *  · otherwise the newest run the server lists for the source;
 *  · a source the server says is running under a run that is not listed yet is running with nothing known about it: the row
 *    shows no counters rather than those of the run before.
 */
export function rowRun(s: Pick<SourceInfo, 'id' | 'activeRun'>, listed: Run | undefined, stream: StreamState, begun?: Run | null): { run?: Run; live: boolean } {
  let run = listed;
  const newer = (r: Run) => !run || r.runId === run.runId || r.startedAt > run.startedAt;
  // the stream of the run this page started closed without the run's end: nothing says it is still running
  const unseen = !!begun && stream.runId === begun.runId && !stream.ended && (stream.phase === 'lost' || stream.phase === 'gone' || stream.phase === 'ended');
  const listedOver = !!begun && !!listed && listed.runId === begun.runId && listed.status !== 'running';
  if (begun && begun.sourceId === s.id && begun.status === 'running' && newer(begun) && !unseen && !listedOver) run = begun;
  const w = stream.run;
  if (w && w.sourceId === s.id && newer(w)) {
    if (stream.ended) run = stream.ended;
    else if (stream.complete && (stream.phase === 'live' || stream.phase === 'connecting')) run = { ...w, status: 'running', counts: stream.counts };
  }
  const active = s.activeRun && s.activeRun !== 'starting' ? s.activeRun : null;
  if (run && run.status !== 'running' && active && active !== run.runId && !(stream.ended && stream.ended.runId === active)) return { live: true };
  if (!run) return { live: !!s.activeRun };
  return { run, live: run.status === 'running' };
}

/** Which runs are known to have been forced. A run record does not say so, which leaves two things that do: the server's batch
 *  (its `force` flag covers every run it started) and the requests this page itself sent with `force: true`. Anything else is
 *  unknown, and unknown is drawn as nothing: the absence of the word does not mean the run was not forced. */
const sentForced = new Set<string>();
export const rememberForced = (runId: string): void => { sentForced.add(runId); };
export function isForced(runId: string, batch?: Batch | null): boolean {
  if (sentForced.has(runId)) return true;
  return !!batch?.force && (batch.current?.runId === runId || batch.done.some((d) => d.runId === runId));
}

/** Where a source stands in the server's batch. `queued` carries its place in the queue (1 = next); `skipped` the server's
 *  reason. A finished batch still says what it skipped, as long as the source has not run since. */
export type BatchPlace = { state: 'current' } | { state: 'queued'; place: number; of: number } | { state: 'skipped'; reason: string } | null;
export function batchPlace(batch: Batch | null | undefined, sourceId: string, lastRun?: Run): BatchPlace {
  if (!batch) return null;
  const live = batch.status === 'running';
  if (live && batch.current?.sourceId === sourceId) return { state: 'current' };
  const q = live ? batch.queued.indexOf(sourceId) : -1;
  if (q >= 0) return { state: 'queued', place: q + 1, of: batch.queued.length };
  const sk = batch.skipped.find((x) => x.sourceId === sourceId);
  if (sk && !(lastRun && lastRun.startedAt > batch.startedAt)) return { state: 'skipped', reason: sk.reason };
  return null;
}
/** `2 of 5` for the running batch: runs finished, and every source the batch will have run when it ends. */
export const batchProgress = (b: Batch): { done: number; total: number } => ({ done: b.done.length, total: b.done.length + b.queued.length + (b.current ? 1 : 0) });
/** The outcome of a batch as counts by status, in a fixed order; zero counts are left out except `done`. */
export function batchOutcome(b: Batch): { label: string; n: number }[] {
  const count = (s: string) => b.done.filter((d) => d.status === s).length;
  return [{ label: 'done', n: count('done') }, { label: 'failed', n: count('failed') }, { label: 'cancelled', n: count('cancelled') }, { label: 'skipped', n: b.skipped.length }]
    .filter((x, i) => i === 0 || x.n > 0);
}

/** The filters over the source rows, counted from the same data the rows draw. */
export type SourceFilter = 'all' | 'running' | 'rejected' | 'failed';
export const SOURCE_FILTERS: readonly SourceFilter[] = ['all', 'running', 'rejected', 'failed'];
export function sourceMatches(f: SourceFilter, row: { live: boolean; run?: Run }): boolean {
  if (f === 'all') return true;
  if (f === 'running') return row.live;
  if (f === 'rejected') return (row.run?.counts.rejected ?? 0) > 0;
  return row.run?.status === 'failed' || (row.run?.counts.failed ?? 0) > 0;
}
/** A source row matches the text when its id, partition, namespace or tier contains every word typed. */
export function sourceHas(s: Pick<SourceInfo, 'id' | 'domain' | 'ns' | 'tier'>, text: string): boolean {
  const hay = `${s.id} ${s.domain} ${s.ns} ${s.tier}`.toLowerCase();
  return text.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/**
 * Whether the source rows are drawn compact (one line of flow per source) instead of roomy. Compact when there are more
 * than DENSE_FROM sources, and also when the stage is too short to show every roomy row above the event log: `room` is the
 * height the table may take (null when the page flows, as on a phone, where nothing is cut off).
 */
export const DENSE_FROM = 5;
const ROOMY_ROW = 108;
const ROOMY_HEAD = 36;
export function wantDense(sources: number, room: number | null): boolean {
  if (sources > DENSE_FROM) return true;
  return room !== null && sources > 1 && ROOMY_HEAD + sources * ROOMY_ROW > room;
}

// ── steps a person confirms in the page ──
/** What a step does, stated before the second click: a title, the consequence, and the words of the button that sends it. */
export interface Ask { title: string; text: string; confirm: string; /** a destructive step: its button is outlined in red */ danger?: boolean }
/** A forced run re-extracts units whose fingerprint did not change: drafts are rewritten and model-backed extractors are called again. */
export const forceAsk = (what: string, short: string): Ask => ({
  title: `Force re-extraction of ${what}`,
  text: 'Every unit is extracted again, also the unchanged ones: unreviewed drafts are rewritten, and model-backed extractors are called (and billed) again. VERIFIED nodes are not overwritten.',
  confirm: `Confirm · Force ${short}`,
});
export const stopAsk = (remaining: number): Ask => ({
  title: 'Stop the batch', danger: true,
  text: `The ${remaining} queued ${remaining === 1 ? 'source' : 'sources'} will not run. The run in progress finishes.`,
  confirm: 'Confirm · Stop the batch',
});
/** How many ids the inherit step lists before it says how many more there are. */
export const INHERIT_LISTED = 20;
/**
 * Inheriting verification from a source's own `status: verified` mark. The mark is a declaration anyone who can write the
 * source can make, so only the candidates the person opened and ticked are sent, each with the fingerprint shown; the step
 * names them before the second click.
 */
export function inheritAsk(source: string, ids: readonly string[], listed: number): Ask & { ids: string[]; more: number } {
  const n = ids.length;
  return {
    title: `Promote the ${n} ticked of ${listed} listed ${listed === 1 ? 'candidate' : 'candidates'} of ${source} to VERIFIED`,
    text: 'It is recorded as your action. Their source marks them status: verified, but whoever can write the source can write that mark: tick only what you have read. A candidate that changed after this list was loaded is skipped and reported, not promoted.',
    confirm: `Confirm · Promote ${n} to VERIFIED`,
    ids: ids.slice(0, INHERIT_LISTED), more: Math.max(0, n - INHERIT_LISTED),
  };
}

/** Answers that may arrive out of order: `ask` hands out a ticket, and only the ticket handed out last is `current`.
 *  `drop` makes every ticket handed out so far stale. */
export function latestOnly(): { ask: () => number; current: (ticket: number) => boolean; drop: () => void } {
  let last = 0;
  return { ask: () => ++last, current: (t) => t === last, drop: () => { last++; } };
}

// ── a failed run ──
/**
 * The error of a run with the root written as the configuration gives it. The server reports the path it resolved, which is a
 * path of the machine it runs on; the source's `root` is what the operator wrote and can fix. An absolute path in the
 * message that ends where the configured root ends is replaced by the configured root. Any other absolute path (and every
 * one, when the source is no longer defined and its root is not known) keeps its last two parts behind an ellipsis: the
 * parts that tell, without the machine's own.
 */
export function cleanError(error: string, root?: string): string {
  const KEPT = '\u0000'; let out = error;
  const tail = (root ?? '').replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..').join('/');
  if (root && tail) {
    const esc = tail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[\\\\/]');
    // an absolute path (POSIX or with a drive letter) that runs up to the configured root
    out = out.replace(new RegExp(`(?:[A-Za-z]:)?[\\\\/](?:[^\\s'"\\\\/]+[\\\\/])*?${esc}(?=$|[\\s'"\\\\/,;:)])`, 'g'), KEPT);
  }
  // (not what follows a scheme, a word or another path: an address such as http://host/a/b is left as it is)
  out = out.replace(/(?<![\w.~:\\/\u0000-])(?:[A-Za-z]:)?[\\/](?:[^\s'"\\/]+[\\/]){2,}[^\s'"\\/,;:)]*/g, (path) => `…/${path.split(/[\\/]/).filter(Boolean).slice(-2).join('/')}`);
  return root ? out.split(KEPT).join(root) : out;
}
const FS_CODE = /\b(ENOENT|ENOTDIR|EACCES|EPERM|EMFILE|ENFILE|EISDIR)\b/;
/**
 * What a failed run says in the page: what failed, and what to fix. For the file-system errors a source can meet the fix is
 * known (the root is missing, is not a directory, cannot be read); for anything else the server's own words stand, and the
 * fix says where to look. The root is always the configured one.
 */
export function runFailure(error: string, s?: Pick<SourceInfo, 'id' | 'root'>): { what: string; fix: string } {
  const root = s?.root; const code = FS_CODE.exec(error)?.[1]; const where = root ? `"${root}"` : 'its root';
  const conf = `the root of ${s?.id ?? 'this source'} in actiongate.sources.json`;
  if (code === 'ENOENT') return { what: `The root ${where} does not exist (ENOENT).`, fix: `Point ${conf} at a directory that exists (a relative root is read from the folder of that file), then run again. Nothing to restart.` };
  if (code === 'ENOTDIR') return { what: `The root ${where} is not a directory (ENOTDIR).`, fix: `Point ${conf} at a directory, then run again.` };
  if (code === 'EACCES' || code === 'EPERM') return { what: `The server may not read the root ${where} (${code}).`, fix: 'Give the account the server runs under read access to that directory, then run again.' };
  return { what: cleanError(error, root), fix: 'The run stopped there. The event log of this run shows the last unit it reached; fix what the message names, then run again.' };
}

/** How long a run took, from its two timestamps: `32 ms`, `1.4 s`, `2 m 05 s`. Empty while it runs or when a time is missing. */
export function fmtTook(startedAt?: string, finishedAt?: string): string {
  if (!startedAt || !finishedAt) return '';
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
  const m = Math.floor(ms / 60000);
  return `${m} m ${String(Math.floor((ms - m * 60000) / 1000)).padStart(2, '0')} s`;
}
