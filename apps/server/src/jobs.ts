/** Job manager — one concurrent run per source. Event ring buffer (replay on reconnect) + subscriptions (SSE). */
import { EventEmitter } from 'node:events';
import type { IngestEvent, IngestRun } from '@cosmo-loop/action-gate/ingest';
import { runIngest } from '@cosmo-loop/action-gate/ingest';
import { buildConnector, extractorsFor, loadSourceDefs } from './registry.js';
import { domainOf, externalIdsFor, storeOf } from './domains.js';
import { invalidateKbCache } from './kbquery.js';
import { getJournal } from './db.js';
import { config } from './config.js';

/** events keeps at most RING entries; firstSeq is the absolute sequence number of events[0], so an event's SSE id
 *  (firstSeq + index) stays the same for every subscriber and across trimming of the buffer */
interface Job { run: IngestRun; events: IngestEvent[]; firstSeq: number; emitter: EventEmitter; done: boolean }
const jobs = new Map<string, Job>();
const active = new Map<string, string>(); // sourceId → runId ('starting' while the run is being set up)
const RING = config.sseRing;
const STARTING = 'starting';

export function getJob(runId: string) { return jobs.get(runId) || null; }
export function activeRunOf(sourceId: string) { return active.get(sourceId) || null; }
export function listJobs() { return [...jobs.values()].map((j) => j.run); }

export async function startJob(sourceId: string, force = false, opts: { only?: string[] } = {}): Promise<IngestRun> {
  if (active.has(sourceId)) throw new Error(`source ${sourceId} already running: ${active.get(sourceId)}`);
  // claim the source before the first await: two requests arriving together must not both pass the check above
  active.set(sourceId, STARTING);
  let job: Job;
  let it: ReturnType<typeof runIngest>;
  let connector: ReturnType<typeof buildConnector>;
  try {
    const def = loadSourceDefs().find((d) => d.id === sourceId);
    if (!def) throw new Error(`unknown source: ${sourceId}`);
    connector = buildConnector(def);
    if (opts.only?.length) { const c = connector as { setOnly?(k: string[]): void }; if (typeof c.setOnly !== 'function') throw new Error('this connector does not support partial runs'); c.setOnly(opts.only); }
    const journal0 = await getJournal();
    // partial run (only): the STALE check would misjudge units the journal did not see as stale, so unitsOf is emptied to skip it
    //  (same effect as core IngestOptions.partial — done via a journal proxy on the server)
    const journal = opts.only?.length
      ? { startRun: journal0.startRun.bind(journal0), finishRun: journal0.finishRun.bind(journal0), lastUnit: journal0.lastUnit.bind(journal0), recordUnit: journal0.recordUnit.bind(journal0), unitsOf: async () => [] }
      : journal0;
    // write to the source's domain partition store; link resolution includes ids of other partitions (cross-domain links allowed)
    const store = storeOf(domainOf(def));
    const externalIds = await externalIdsFor(domainOf(def));
    it = runIngest({ connector, extractors: extractorsFor(def), store, journal, force, externalIds });
    const first = await it.next();
    if (first.done || first.value.type !== 'run-start') throw new Error('run did not start');
    job = { run: first.value.run, events: [first.value], firstSeq: 0, emitter: new EventEmitter(), done: false };
  } catch (e) {
    active.delete(sourceId);
    throw e;
  }
  job.emitter.setMaxListeners(100);
  jobs.set(job.run.runId, job); active.set(sourceId, job.run.runId);
  const runId = job.run.runId;
  (async () => {
    try {
      for (;;) {
        const r = await it.next();
        if (r.done) { job.run = r.value; break; }
        if (r.value.type === 'run-end') job.run = r.value.run;
        pushEvent(job, r.value);
      }
    } catch (e) {
      // the engine rethrows what fails after its own catch (e.g. the journal's finishRun when the database connection drops).
      // That ends this run as failed; it must not become an unhandled rejection that takes the whole server down
      const error = String((e as Error)?.message ?? e);
      console.error(`[ingest] ${sourceId} ${runId}: run failed outside the engine — ${error}`);
      job.run = { ...job.run, status: 'failed', error, finishedAt: job.run.finishedAt ?? new Date().toISOString() };
      if (!job.events.some((x) => x.type === 'run-end')) pushEvent(job, { type: 'run-end', run: job.run });
    } finally {
      try {
        // entries the connector left out (symbolic links, unreadable files) are reported, not silently absent
        const skipped = (connector as { skipped?: { key: string; reason: string }[] }).skipped;
        if (skipped?.length) console.warn(`[ingest] ${sourceId}: ${skipped.length} entr${skipped.length === 1 ? 'y' : 'ies'} skipped — ${skipped.slice(0, 10).map((x) => `${x.key} (${x.reason})`).join(', ')}${skipped.length > 10 ? ', …' : ''}`);
      } catch { /* reporting only */ }
      job.done = true; active.delete(sourceId); job.emitter.emit('end');
      invalidateKbCache(); // query cache — this run may have changed the partition
    }
  })();
  return job.run;
}

/** Append an event to the ring buffer and publish it with its absolute sequence number */
export function pushEvent(job: Pick<Job, 'events' | 'firstSeq' | 'emitter'>, e: IngestEvent, ring = RING) {
  job.events.push(e);
  if (job.events.length > ring) { const drop = job.events.length - ring; job.events.splice(0, drop); job.firstSeq += drop; }
  job.emitter.emit('event', e, job.firstSeq + job.events.length - 1);
}

/* ───────── Batch run — sources one at a time. Running many at once hammers the PG journal and CPU, so a queue is used. ───────── */
export interface Batch {
  batchId: string; domain: string | null; force: boolean; startedAt: string; finishedAt?: string;
  queued: string[]; skipped: { sourceId: string; reason: string }[];
  done: { sourceId: string; runId: string; status: RunOutcome }[];
  current: { sourceId: string; runId: string } | null;
  status: 'running' | 'done' | 'cancelled';
}
let batch: Batch | null = null;

export function getBatch() { return batch; }

/** Clears only the remaining queue of the running batch. The current run finishes (a run is atomic). */
export function cancelBatch() {
  if (!batch || batch.status !== 'running') return null;
  batch.queued = []; batch.status = 'cancelled';
  return batch;
}

/** How a finished run ended, as the batch reports it. A run the engine finished as `cancelled` (its consumer stopped iterating) is reported
 *  as cancelled, not as done: its sources were not fully processed. A run still marked running when it ended counts as failed. */
export type RunOutcome = 'done' | 'failed' | 'cancelled';
export function runOutcome(run: Pick<IngestRun, 'status'>): RunOutcome {
  return run.status === 'done' || run.status === 'cancelled' ? run.status : 'failed';
}

function waitJob(runId: string): Promise<RunOutcome> {
  const job = jobs.get(runId);
  if (!job) return Promise.resolve('failed');
  if (job.done) return Promise.resolve(runOutcome(job.run));
  return new Promise((res) => job.emitter.once('end', () => res(runOutcome(job.run))));
}

/**
 * Start a batch — in source definition order (only that partition when a domain is given). Sources already running are skipped.
 * One batch at a time. Returns immediately and proceeds sequentially in the background; status via getBatch().
 */
export function startBatch(opts: { domain?: string; force?: boolean }): Batch {
  if (batch && batch.status === 'running') throw new Error(`batch already running: ${batch.batchId}`);
  const defs = loadSourceDefs().filter((d) => !opts.domain || domainOf(d) === opts.domain);
  if (defs.length === 0) throw new Error(opts.domain ? `no sources in domain: ${opts.domain}` : 'no sources');
  const b: Batch = {
    batchId: `b_${Date.now().toString(36)}`, domain: opts.domain ?? null, force: !!opts.force, startedAt: new Date().toISOString(),
    queued: [], skipped: [], done: [], current: null, status: 'running',
  };
  for (const d of defs) {
    if (d.ondemand) { b.skipped.push({ sourceId: d.id, reason: 'ondemand (on demand only — cost)' }); continue; }
    if (active.has(d.id)) b.skipped.push({ sourceId: d.id, reason: `already running: ${active.get(d.id)}` });
    else b.queued.push(d.id);
  }
  batch = b;
  (async () => {
    try {
      while (b.queued.length > 0) {
        const sourceId = b.queued.shift()!;
        let runId: string;
        try { runId = (await startJob(sourceId, b.force)).runId; }
        catch (e: any) { b.skipped.push({ sourceId, reason: String(e?.message ?? e) }); continue; }
        b.current = { sourceId, runId };
        const status = await waitJob(runId);
        b.done.push({ sourceId, runId, status });
        b.current = null;
      }
    } catch (e) {
      console.error(`[ingest] batch ${b.batchId} stopped — ${String((e as Error)?.message ?? e)}`);
    } finally {
      b.current = null; b.finishedAt = new Date().toISOString();
      if (b.status === 'running') b.status = 'done';
    }
  })();
  return b;
}
