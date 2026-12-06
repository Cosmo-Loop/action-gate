/**
 * Minimal token auth. Every request requires `Authorization: Bearer <ACTIONGATE_API_TOKEN>`.
 *  · The decision is made on the route the router MATCHED, never on the raw URL: the router decodes percent-escapes
 *    (`/%61pi/...` reaches `/api/...`), so a prefix test on `req.url` can be walked around. Unmatched requests need the
 *    token too (fail closed) — they only ever get a 404, but nothing is served without the token.
 *  · Open routes: /api/health (liveness — unauthenticated callers get only { ok, auth, time }) and the CORS preflight.
 *  · Token not set: development warns and runs without auth, but only for loopback Host headers (a page on another site
 *    that rebinds its DNS name to 127.0.0.1 sends its own name as Host, so it is refused); production refuses to start.
 *    A page on another site can still send a "simple" cross-site request to 127.0.0.1 (a no-cors POST has no preflight, and
 *    CORS only hides the answer, it does not stop the request). So without a token every state-changing request must also
 *    carry no foreign Origin (403) and, when it has a body method, Content-Type application/json (415) — a type a page
 *    cannot send cross-site without a preflight. With a token the bearer header plays that role (a browser never adds it).
 *  · Token comparison is constant-time over fixed-length digests (no early exit, no length leak).
 *  · Query-string tokens are not accepted (they end up in request logs). For EventSource the Studio dev proxy adds the header (vite.config.ts)
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';

/** Route patterns (as registered) that need no token */
const OPEN_ROUTES = new Set(['/api/health']);

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();
const eq = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** Does the request carry a valid token (always true when no token is configured) */
export function isAuthorized(req: FastifyRequest): boolean {
  if (!config.apiToken) return true;
  const h = req.headers.authorization;
  const given = typeof h === 'string' && /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '';
  return !!given && eq(given, config.apiToken);
}

/** Host header names this machine's loopback interface: localhost, 127.0.0.0/8 or [::1], with an optional port */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const m = host.trim().toLowerCase().match(/^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/);
  if (!m) return false;
  const name = m[1];
  if (name === 'localhost' || name === '[::1]') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name) && name.split('.').every((o) => Number(o) <= 255);
}

/** Is this request the CORS preflight answered by @fastify/cors (its catch-all OPTIONS route), which returns headers only */
const isPreflight = (req: FastifyRequest) => req.method === 'OPTIONS' && req.routeOptions?.url === '*';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const WITH_BODY = new Set(['POST', 'PUT', 'PATCH']);

/** Without a token: why a state-changing request is refused as a possible cross-site write, or null when it may pass.
 *  Origin, when present, must be one of the CORS origins (browsers send it on every cross-origin POST, and the literal
 *  "null" from sandboxed frames and files is not on the list). A body method must declare application/json. */
export function crossSiteWrite(req: FastifyRequest): { code: 403 | 415; error: string } | null {
  if (!UNSAFE.has(req.method)) return null;
  const origin = req.headers.origin;
  if (origin !== undefined && !config.corsOrigins.includes(String(origin))) return { code: 403, error: `forbidden — origin ${String(origin)} is not in ACTIONGATE_CORS_ORIGINS` };
  if (WITH_BODY.has(req.method)) {
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return { code: 415, error: 'unsupported media type — state-changing requests must send Content-Type: application/json (send {} when there is nothing to say)' };
  }
  return null;
}

export function registerAuth(app: FastifyInstance) {
  if (!config.apiToken) {
    if (config.isProd) throw new Error('ACTIONGATE_API_TOKEN not set — production does not start without a token (see .env.example)');
    app.log.warn('ACTIONGATE_API_TOKEN not set — the server runs without auth and answers loopback Host headers only (development only). Once a token is set, the Studio proxy and mcp-kb attach it automatically');
    app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isLoopbackHost(req.headers.host)) return reply.code(403).send({ error: 'forbidden — without ACTIONGATE_API_TOKEN only loopback Host headers are served' });
      const why = crossSiteWrite(req);
      if (why) return reply.code(why.code).send({ error: why.error });
    });
    return;
  }
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const route = req.routeOptions?.url; // undefined when no route matched
    if (isPreflight(req) || (route !== undefined && OPEN_ROUTES.has(route))) return;
    if (isAuthorized(req)) return;
    return reply.code(401).send({ error: 'unauthorized — Authorization: Bearer <ACTIONGATE_API_TOKEN> required' });
  });
}
