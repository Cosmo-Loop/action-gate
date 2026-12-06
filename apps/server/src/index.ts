import Fastify from 'fastify';
import cors from '@fastify/cors';
import { ZodError } from 'zod';
import { config } from './config.js';
import { listDomains } from './domains.js';
import { getJournal, journalKind } from './db.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerKbRoutes } from './routes/kb.js';
import { registerAgentRoutes } from './routes/agent.js';
import { resolvePrincipal } from './principal.js';
import { isAuthorized, registerAuth } from './auth.js';

const app = Fastify({ logger: { level: 'info' } });
// cross-origin only from the allow list (requests without Origin = same origin / CLI pass). origin:true would let any site's browser call localhost:8790
await app.register(cors, { origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)), credentials: true });
registerAuth(app);
// production serves nothing until a login module has replaced the single-operator identity seam (principal.ts): refusing to start
// is the fail-closed reading of that rule — otherwise reads would be served while every write and /api/me answered 500
if (config.isProd) {
  try { resolvePrincipal(); }
  catch (e) { throw new Error(`production does not start without a login module: ${(e as Error).message}`); }
}
// request validation (zod) failures are the caller's error: 400, never a 500. `error` is one readable line ('<path>: <message>; …')
// like every other error answer; `issues` keeps the structured list
app.setErrorHandler((err, _req, reply) => {
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return reply.code(400).send({ error: issues.map((i) => `${i.path || '(request)'}: ${i.message}`).join('; '), issues });
  }
  const status = typeof (err as { statusCode?: number }).statusCode === 'number' ? (err as { statusCode: number }).statusCode : 500;
  if (status >= 500) app.log.error(err);
  return reply.code(status).send({ error: status >= 500 ? 'internal error' : String((err as Error).message) });
});

await getJournal();
// read the source registration once at start, so a missing sources file is reported now rather than on the first request
listDomains();

app.get('/api/health', async (req) => isAuthorized(req)
  ? { ok: true, kbRoot: config.kbRoot, domains: listDomains(), journal: journalKind, operator: safeOperator(), auth: !!config.apiToken, time: new Date().toISOString() }
  : { ok: true, auth: true, time: new Date().toISOString() }); // the unauthenticated liveness check exposes neither paths nor the operator
app.get('/api/me', async () => resolvePrincipal());

registerIngestRoutes(app);
registerKbRoutes(app);
registerAgentRoutes(app); // Studio agent (operations copilot) — 404 without a model key

function safeOperator() { try { return resolvePrincipal().id; } catch { return null; } }

await app.listen({ port: config.port, host: '127.0.0.1' });
app.log.info(`@cosmo-loop/action-gate-server kb=${config.kbRoot} journal=${journalKind}`);
