import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sseHeaders } from './ingest.js';
import { agentAsk, agentAskStream, agentAudit, agentCatalog, agentEnabled, agentExecute, agentInfo, agentModels, agentProviders, agentModelTest } from '../agent.js';

/** Studio agent — 404 (inert) without a model key. There is no promotion action (human only). */
/** An observation of an earlier step, as the client sends it back. Every field the core reads is kept (zod would strip the rest):
 *  kind decides whether a step's input counts as evidence, auto marks auto-run commands (and counts against the auto-run cap),
 *  rejected/code/proposed describe a refusal, omitted is the length cut from summary. The whole history is the client's copy, so
 *  answers grounded on it are marked requiresConfirm (agent.ts). */
export const observationSchema = z.object({ step: z.number().int().min(1), name: z.string().min(1).max(200), input: z.unknown().optional(), ok: z.boolean(), summary: z.string().max(20000),
  omitted: z.number().int().min(0).optional(), code: z.string().max(64).optional(), rejected: z.boolean().optional(), proposed: z.unknown().optional(),
  kind: z.enum(['query', 'command']).optional(), auto: z.boolean().optional() });

export function registerAgentRoutes(app: FastifyInstance) {
  const gate = (reply: { code(n: number): unknown }) => { if (!agentEnabled()) { reply.code(404); return { error: 'agent-disabled: configure actiongate.providers.json or ANTHROPIC_API_KEY / OPENAI_BASE_URL in apps/server/.env' }; } return null; };
  app.get('/api/agent/info', async () => agentInfo());
  app.get('/api/agent/catalog', async (_req, reply) => gate(reply) ?? agentCatalog());
  // selectable models = the list the providers returned (closed set). ?refresh=1 refreshes the cache
  app.get('/api/agent/models', async (req, reply) => gate(reply) ?? agentModels(String((req.query as { refresh?: string })?.refresh ?? '') === '1'));
  // provider status (reachability, latency, model count, Ollama loaded models). No device metrics — not ActionGate's concern
  app.get('/api/agent/providers', async (req, reply) => gate(reply) ?? agentProviders(String((req.query as { refresh?: string })?.refresh ?? '') === '1'));
  // model test call (one round trip with a minimal prompt) — reachable and 'can produce a proposal' are different things
  app.post('/api/agent/models/test', async (req, reply) => {
    const g = gate(reply); if (g) return g;
    const body = z.object({ model: z.string().min(1).max(160) }).parse(req.body ?? {});
    return agentModelTest(body.model);
  });
  app.post('/api/agent/ask', async (req, reply) => {
    const g = gate(reply); if (g) return g;
    const body = z.object({
      request: z.string().min(1).max(2000), context: z.record(z.string(), z.unknown()).optional(),
      model: z.string().min(1).max(160).optional(), history: z.array(observationSchema).max(40).optional(), maxSteps: z.number().int().min(1).max(12).optional(),
    }).parse(req.body ?? {});
    try { return await agentAsk(body); } catch (e: any) { reply.code(502); return { error: String(e?.message ?? e) }; }
  });
  // step streaming (SSE over POST): steps are visible while the loop runs. Body is the same as /api/agent/ask
  app.post('/api/agent/ask-stream', async (req, reply) => {
    const g = gate(reply); if (g) return g;
    const body = z.object({
      request: z.string().min(1).max(4000), context: z.record(z.string(), z.unknown()).optional(),
      model: z.string().min(1).max(160).optional(), history: z.array(observationSchema).max(80).optional(), maxSteps: z.number().int().min(1).max(40).optional(),
    }).parse(req.body ?? {});
    // raw.writeHead bypasses Fastify's reply headers, so carry over what hooks set (the @fastify/cors headers)
    reply.raw.writeHead(200, { ...sseHeaders(reply.getHeaders()), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    // a closed connection ends the turn: nobody reads the steps any more, so no further model calls or auto-run commands
    const ac = new AbortController();
    const onClose = () => { if (!reply.raw.writableEnded) ac.abort(); };
    reply.raw.on('close', onClose);
    const send = (e: unknown) => { if (ac.signal.aborted) return; try { reply.raw.write(`data: ${JSON.stringify(e)}\n\n`); } catch { /* connection closed */ } };
    const keep = setInterval(() => { try { reply.raw.write(': keep\n\n'); } catch { /* */ } }, 15000);
    try { await agentAskStream(body, send, ac.signal); }
    finally { clearInterval(keep); reply.raw.off('close', onClose); if (!reply.raw.writableEnded) reply.raw.end(); }
    return reply;
  });
  app.post('/api/agent/execute', async (req, reply) => {
    const g = gate(reply); if (g) return g;
    const body = z.object({ name: z.string().min(1), input: z.record(z.string(), z.unknown()).optional() }).parse(req.body ?? {});
    return agentExecute(body);
  });
  app.get('/api/agent/audit', async (_req, reply) => gate(reply) ?? agentAudit());
}
