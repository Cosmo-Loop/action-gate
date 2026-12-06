/**
 * Guard for the Studio's /api proxy. The proxy attaches the server's Bearer token, so the Studio port is as powerful as
 * the token: without this guard any web page the operator opens could send a simple cross-site request (a no-cors POST
 * needs no preflight) through it and act with the operator's rights. Only requests from the Studio page itself pass.
 *  · An Origin header must name this very host (scheme ignored; the dev server is plain HTTP on loopback).
 *  · Fetch metadata (Sec-Fetch-Site), when the browser sends it, must say same-origin (or none: typed into the address bar).
 *  · A state-changing method must prove it comes from the page: a matching Origin or Sec-Fetch-Site: same-origin.
 *    A client that sends neither (curl, a script) is not a browser page; it can read apps/server/.env just as well and
 *    should call the server with the token itself.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

type Req = Pick<IncomingMessage, 'method' | 'headers'>;
export type Verdict = { ok: true } | { ok: false; reason: string };

const SAFE = new Set(['GET', 'HEAD']);
const header = (req: Req, name: string): string | undefined => { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v; };

export function proxyVerdict(req: Req): Verdict {
  const host = header(req, 'host')?.toLowerCase();
  const origin = header(req, 'origin');
  const site = header(req, 'sec-fetch-site')?.toLowerCase();
  let sameOrigin = false;
  if (origin !== undefined) {
    let originHost: string | null = null;
    try { originHost = origin === 'null' ? null : new URL(origin).host.toLowerCase(); } catch { /* unparsable: treated as foreign */ }
    if (!host || originHost !== host) return { ok: false, reason: `cross-origin request from ${origin}` };
    sameOrigin = true;
  }
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return { ok: false, reason: `cross-site request (Sec-Fetch-Site: ${site})` };
  if (!SAFE.has((req.method ?? 'GET').toUpperCase()) && !sameOrigin && site !== 'same-origin') {
    return { ok: false, reason: 'a state-changing request must come from the Studio page (same origin)' };
  }
  return { ok: true };
}

/** Rejects foreign requests to `prefix` before Vite's proxy (which runs after plugin middlewares) can forward them. */
export function proxyGuard(prefix = '/api'): Plugin {
  const mw = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!(req.url ?? '').startsWith(prefix)) return next();
    const v = proxyVerdict(req);
    if (v.ok) return next();
    res.statusCode = 403;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: `forbidden — ${v.reason}` }));
  };
  return {
    name: 'actiongate-studio-proxy-guard',
    configureServer(server) { server.middlewares.use(mw); },
    configurePreviewServer(server) { server.middlewares.use(mw); },
  };
}
