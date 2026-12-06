import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadSourceDefs, buildConnector } from '../registry.js';
import { domainOf } from '../domains.js';
import { activeRunOf, cancelBatch, getBatch, getJob, listJobs, startBatch, startJob } from '../jobs.js';
import { getJournal } from '../db.js';
import { PgJournal } from '../pg-journal.js';

/** Headers already set on the reply (by hooks such as @fastify/cors), for responses written with reply.raw */
export function sseHeaders(h: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(h)) if (typeof v === 'string' || Array.isArray(v)) out[k] = v as string | string[]; else if (typeof v === 'number') out[k] = String(v);
  return out;
}

export function registerIngestRoutes(app: FastifyInstance) {
  app.get('/api/sources', async () => loadSourceDefs().map((d) => {
    let unitCount: number | null = null;
    try { const c = buildConnector(d) as any; unitCount = typeof c.keys === 'function' ? c.keys().length : null; } catch { /* e.g. root missing */ }
    return { id: d.id, kind: d.kind, domain: domainOf(d), tier: d.tier, ns: d.ns, root: d.root, note: d.note, unitCount, activeRun: activeRunOf(d.id), ondemand: !!d.ondemand };
  }));

  app.post('/api/ingest/runs', async (req, reply) => {
    const body = z.object({ sourceId: z.string().min(1), force: z.boolean().optional(), only: z.array(z.string().min(1)).max(50).optional() }).parse(req.body ?? {});
    try { return await startJob(body.sourceId, body.force, { only: body.only }); }
    catch (e: any) {
      const error = String(e?.message ?? e);
      // a source that is not defined is a missing resource, a partial run the connector cannot do is a bad request;
      // everything else (already running, the run failed to start) is a conflict with the current state
      reply.code(/^unknown source:/.test(error) ? 404 : /does not support partial runs/.test(error) ? 400 : 409);
      return { error };
    }
  });

  /** Batch run — all sources (or one domain partition) as a sequential queue. One batch at a time; sources already running are skipped. */
  app.post('/api/ingest/run-all', async (req, reply) => {
    const body = z.object({ domain: z.string().min(1).optional(), force: z.boolean().optional() }).parse(req.body ?? {});
    try { return startBatch(body); }
    catch (e: any) { reply.code(409); return { error: String(e?.message ?? e) }; }
  });
  app.get('/api/ingest/batch', async () => getBatch());
  app.delete('/api/ingest/batch', async (_req, reply) => {
    const b = cancelBatch();
    if (!b) { reply.code(404); return { error: 'no running batch' }; }
    return b;
  });

  app.get('/api/ingest/runs', async () => {
    const j = await getJournal();
    const persisted = j instanceof PgJournal ? await j.listRuns(50) : [];
    const live = listJobs();
    const map = new Map(persisted.map((r) => [r.runId, r]));
    for (const r of live) map.set(r.runId, r);
    return [...map.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  });

  /** SSE — ring-buffer replay, then live. Event ids are the run's absolute event numbers, so Last-Event-ID resumes correctly
   *  even after the buffer was trimmed (events trimmed before the reconnect are gone; later ones are never skipped). */
  app.get('/api/ingest/runs/:runId/events', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const job = getJob(runId);
    if (!job) { reply.code(404); return { error: 'run not found (no live events after a restart)' }; }
    // raw.writeHead bypasses Fastify's reply headers, so carry over what hooks set (the @fastify/cors headers). No ACAO '*'
    reply.raw.writeHead(200, { ...sseHeaders(reply.getHeaders()), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const raw = Number(req.headers['last-event-id']);
    const lastId = Number.isInteger(raw) && raw >= 0 ? raw : -1;
    const send = (e: unknown, seq: number) => { if (seq > lastId) reply.raw.write(`id: ${seq}\ndata: ${JSON.stringify(e)}\n\n`); };
    job.events.forEach((e, i) => send(e, job.firstSeq + i));
    if (job.done) { reply.raw.write('event: end\ndata: {}\n\n'); reply.raw.end(); return reply; }
    const onEvent = (e: unknown, seq: number) => send(e, seq);
    const onEnd = () => { reply.raw.write('event: end\ndata: {}\n\n'); cleanup(); reply.raw.end(); };
    const cleanup = () => { job.emitter.off('event', onEvent); job.emitter.off('end', onEnd); };
    job.emitter.on('event', onEvent); job.emitter.on('end', onEnd);
    req.raw.on('close', cleanup);
    return reply;
  });
}
