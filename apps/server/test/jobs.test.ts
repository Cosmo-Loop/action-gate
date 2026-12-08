// apps/server job manager, in process (no database, scratch KB root):
//  one run per source even when starts arrive together · a journal failure after the run ends the run, not the process ·
//  event sequence numbers stay absolute when the ring buffer trims.
//  Run: npx tsx apps/server/test/jobs.test.ts
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter } from './helpers.js';

const { chk, fail, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-jobs-'));
const kbRoot = join(root, 'kb'); const src = join(root, 'src'); mkdirSync(kbRoot); mkdirSync(src);
for (let i = 0; i < 20; i++) writeFileSync(join(src, `doc${i}.md`), `# Doc ${i}\n\nBody ${i}.\n`);
const sourcesFile = join(root, 'sources.json');
writeFileSync(sourcesFile, JSON.stringify({ sources: [{ id: 'docs', kind: 'fs', domain: 'docs', tier: 'tenant', ns: 'doc', root: src, include: ['\\.md$'] }] }));
Object.assign(process.env, { ACTIONGATE_KB_ROOT: kbRoot, ACTIONGATE_SOURCES: sourcesFile, ACTIONGATE_DB_URL: '', NODE_ENV: 'development' });

let unhandled: unknown = null;
process.on('unhandledRejection', (e) => { unhandled = e; });
const jobs = await import('../src/jobs.js');
const { getJournal } = await import('../src/db.js');
const waitEnd = (runId: string) => new Promise<void>((ok) => { const j = jobs.getJob(runId)!; if (j.done) return ok(); j.emitter.once('end', () => ok()); });

try {
  console.log('== apps/server jobs ==\n');
  console.log('[1] concurrent starts of one source');
  {
    const rs = await Promise.allSettled([1, 2, 3, 4].map(() => jobs.startJob('docs', true)));
    const ok = rs.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ runId: string }>[];
    chk('exactly one of four simultaneous starts runs', ok.length === 1, rs.map((r) => r.status).join(','));
    chk('the others are refused as already running', rs.filter((r) => r.status === 'rejected').every((r) => /already running/.test(String((r as PromiseRejectedResult).reason))));
    if (ok[0]) await waitEnd(ok[0].value.runId);
    chk('the source is free again after the run', jobs.activeRunOf('docs') === null);
    const bad = await jobs.startJob('nope').then(() => 'started', (e) => String(e.message));
    chk('a failed start releases its claim (unknown source)', /unknown source/.test(bad) && jobs.activeRunOf('nope') === null, bad);
  }

  console.log('\n[2] the journal fails when the run finishes');
  {
    const j = await getJournal() as { finishRun: (...a: unknown[]) => Promise<void> };
    const orig = j.finishRun;
    j.finishRun = async () => { throw new Error('simulated: connection terminated unexpectedly'); };
    const run = await jobs.startJob('docs', true);
    await waitEnd(run.runId);
    await new Promise((r) => setTimeout(r, 50));
    j.finishRun = orig;
    chk('no unhandled rejection (the process would exit)', unhandled === null, String(unhandled));
    const job = jobs.getJob(run.runId)!;
    chk('the run is recorded as failed with the error', job.run.status === 'failed' && /connection terminated/.test(job.run.error ?? ''), JSON.stringify({ s: job.run.status, e: job.run.error }));
    chk('a run-end event closes the stream', job.events.some((e) => e.type === 'run-end'));
    chk('the source can run again', jobs.activeRunOf('docs') === null);
    const again = await jobs.startJob('docs', true); await waitEnd(again.runId);
    chk('the next run completes normally', jobs.getJob(again.runId)!.run.status === 'done', jobs.getJob(again.runId)!.run.status);
  }

  console.log('\n[3] absolute event numbers across ring-buffer trimming');
  {
    const job = { events: [] as any[], firstSeq: 0, emitter: new EventEmitter() };
    const seen: number[] = [];
    job.emitter.on('event', (_e: unknown, seq: number) => seen.push(seq));
    for (let i = 0; i < 25; i++) jobs.pushEvent(job, { type: 'stale', id: `n${i}`, unitKey: `u${i}` }, 10);
    chk('emitted sequence numbers run 0..24 without restarting', seen.join(',') === Array.from({ length: 25 }, (_, i) => i).join(','));
    chk('the buffer keeps the last 10, firstSeq names the first of them', job.events.length === 10 && job.firstSeq === 15 && job.events[0].id === 'n15');
  }
  console.log('\n[4] how a finished run is reported to a batch');
  {
    chk('a done run is done', jobs.runOutcome({ status: 'done' }) === 'done');
    chk('a cancelled run is reported as cancelled, not done', jobs.runOutcome({ status: 'cancelled' }) === 'cancelled');
    chk('a failed run is failed', jobs.runOutcome({ status: 'failed' }) === 'failed');
    chk('a run that ended while still marked running counts as failed', jobs.runOutcome({ status: 'running' }) === 'failed');
  }
} catch (e) { fail(`harness: ${(e as Error).stack}`); }
finally { rmSync(root, { recursive: true, force: true }); }
end();
