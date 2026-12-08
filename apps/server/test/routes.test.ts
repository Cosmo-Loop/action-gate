// apps/server route tests — starts the real server (no database, no model provider, scratch KB root) and talks raw HTTP.
//  Raw http.request keeps the request target byte-for-byte (fetch would normalise some of the path variants under test).
//  Run: npx tsx apps/server/test/routes.test.ts
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter, http, startServer, stopServer } from './helpers.js';

const { chk, fail, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-routes-'));
const kbRoot = join(root, 'kb'); const src = join(root, 'src'); mkdirSync(kbRoot); mkdirSync(src);
writeFileSync(join(src, 'guide.md'), '# Guide\n\nThe line stops when the andon is pulled.\n');
const sourcesFile = join(root, 'sources.json');
writeFileSync(sourcesFile, JSON.stringify({ sources: [{ id: 'docs', kind: 'fs', domain: 'docs', tier: 'tenant', ns: 'doc', root: src, include: ['\\.md$'] }] }));

const start = (token: string) => startServer({ ACTIONGATE_API_TOKEN: token, ACTIONGATE_KB_ROOT: kbRoot, ACTIONGATE_SOURCES: sourcesFile, ACTIONGATE_AGENT_LOG_DIR: root });
const stop = stopServer;

const TOKEN = 'tok-' + 'x'.repeat(28);
const auth = { authorization: `Bearer ${TOKEN}` };

try {
  console.log('== apps/server routes ==\n');
  console.log('[1] token set — every route needs the token, whatever the path spelling');
  {
    const { port, child } = await start(TOKEN);
    try {
      chk('GET /api/kb/stats without token → 401', (await http(port, 'GET', '/api/kb/stats')).status === 401);
      chk('GET /api/kb/stats with token → 200', (await http(port, 'GET', '/api/kb/stats', auth)).status === 200);
      for (const p of ['/%61pi/kb/stats', '/ap%69/kb/stats', '/%61%70%69/me', '/api/kb/%73tats', '//api/kb/stats', '/API/kb/stats', '/api/kb/stats;x', '/api//kb/stats', '/api/kb/stats/', '/./api/kb/stats']) {
        const r = await http(port, 'GET', p);
        chk(`GET ${p} without token is never served (${r.status})`, r.status === 401 || (r.status === 404 && !/total|operator/.test(r.body)), r.body.slice(0, 80));
      }
      const w = await http(port, 'POST', '/%61pi/ingest/runs', {}, JSON.stringify({ sourceId: 'docs' }));
      chk('POST /%61pi/ingest/runs without token → 401', w.status === 401, w.body.slice(0, 80));
      chk('DELETE /a%70i/kb/stale without token → 401', (await http(port, 'DELETE', '/a%70i/kb/stale?orphans=true')).status === 401);
      chk('POST /%61pi/kb/verify without token → 401', (await http(port, 'POST', '/%61pi/kb/verify', {}, JSON.stringify({ id: 'x' }))).status === 401);
      chk('unknown route without token → 401', (await http(port, 'GET', '/nowhere')).status === 401);
      chk('wrong token of the same length → 401', (await http(port, 'GET', '/api/me', { authorization: `Bearer ${'y'.repeat(TOKEN.length)}` })).status === 401);
      chk('wrong token of another length → 401', (await http(port, 'GET', '/api/me', { authorization: 'Bearer short' })).status === 401);
      chk('token in the query string is ignored → 401', (await http(port, 'GET', `/api/me?token=${TOKEN}`)).status === 401);
      const h = await http(port, 'GET', '/api/health');
      chk('/api/health is open but says nothing about paths or the operator', h.status === 200 && h.json?.ok === true && !('kbRoot' in (h.json ?? {})) && !('operator' in (h.json ?? {})), h.body);
      const he = await http(port, 'GET', '/%61pi/health');
      chk('an encoded /api/health is the same open route, same limited answer', he.status === 200 && !('kbRoot' in (he.json ?? {})), he.body);
      const ha = await http(port, 'GET', '/api/health', auth);
      chk('/api/health with token reports the details', ha.status === 200 && 'kbRoot' in (ha.json ?? {}));
      chk('CORS preflight is answered without a token', (await http(port, 'OPTIONS', '/api/kb/stats', { origin: 'http://localhost:8791', 'access-control-request-method': 'GET' })).status < 300);
      // validation failures are client errors, not server errors
      const v = await http(port, 'POST', '/api/kb/verify', auth, JSON.stringify({}));
      chk('invalid body → 400 (not 500)', v.status === 400, `${v.status} ${v.body.slice(0, 80)}`);
      chk('… with one readable line naming the field', typeof v.json?.error === 'string' && /^id: /.test(v.json.error) && Array.isArray(v.json?.issues), v.body.slice(0, 120));
      const us = await http(port, 'POST', '/api/ingest/runs', auth, JSON.stringify({ sourceId: 'no-such-source' }));
      chk('starting an unknown source → 404 (not 409)', us.status === 404 && /unknown source/.test(us.body), `${us.status} ${us.body.slice(0, 80)}`);
      const vq = await http(port, 'GET', '/api/kb/query?k=abc', auth);
      chk('invalid query string → 400', vq.status === 400, `${vq.status}`);
      // agent surface without a model provider
      chk('agent/info answers without a provider', (await http(port, 'GET', '/api/agent/info', auth)).status === 200);
      const au = await http(port, 'GET', '/api/agent/audit', auth);
      chk('agent/audit is 404 without a provider, like the rest of the agent surface', au.status === 404, `${au.status}`);
      // reading does not create partitions
      const before = readdirSync(kbRoot).sort().join(',');
      const vc = await http(port, 'GET', '/api/kb/verified-candidates?source=no-such-source', auth);
      chk('verified-candidates for an unknown source → 404', vc.status === 404, `${vc.status} ${vc.body.slice(0, 80)}`);
      chk('… and creates no partition directory', readdirSync(kbRoot).sort().join(',') === before, readdirSync(kbRoot).join(','));
      const parts = await http(port, 'GET', '/api/kb/partitions', auth);
      chk('no built-in partition name appears', !(parts.json?.partitions ?? []).some((p: any) => p.id === 'df' || p.id === 'default'), parts.body.slice(0, 120));
    } finally { await stop(child); }
  }

  console.log('\n[2] no token — loopback Host only');
  {
    const { port, child } = await start('');
    try {
      chk('Host 127.0.0.1:<port> → 200', (await http(port, 'GET', '/api/kb/stats', { host: `127.0.0.1:${port}` })).status === 200);
      chk('Host localhost:<port> → 200', (await http(port, 'GET', '/api/kb/stats', { host: `localhost:${port}` })).status === 200);
      chk('Host [::1]:<port> → 200', (await http(port, 'GET', '/api/kb/stats', { host: `[::1]:${port}` })).status === 200);
      const ev = await http(port, 'GET', '/api/kb/stats', { host: 'evil.example' });
      chk('Host evil.example (DNS rebinding) → 403', ev.status === 403, `${ev.status}`);
      chk('Host localhost.evil.example → 403', (await http(port, 'GET', '/api/me', { host: 'localhost.evil.example:80' })).status === 403);
      chk('Host 127.0.0.1.evil.example → 403', (await http(port, 'GET', '/api/me', { host: '127.0.0.1.evil.example' })).status === 403);
      chk('POST with a foreign Host → 403', (await http(port, 'POST', '/api/ingest/runs', { host: 'evil.example' }, JSON.stringify({ sourceId: 'docs' }))).status === 403);
      chk('health with a foreign Host → 403 as well', (await http(port, 'GET', '/api/health', { host: 'evil.example' })).status === 403);
      // a page on another site posting to 127.0.0.1 (no-cors fetch: loopback Host, no preflight) must not change anything
      const host = { host: `127.0.0.1:${port}` };
      const evil = await http(port, 'POST', '/api/ingest/run-all', { ...host, origin: 'http://evil.example' });
      chk('POST run-all, Origin evil.example, no body → 403', evil.status === 403, `${evil.status} ${evil.body.slice(0, 80)}`);
      chk('POST run-all, Origin evil.example, text/plain body → 403', (await http(port, 'POST', '/api/ingest/run-all', { ...host, origin: 'http://evil.example', 'content-type': 'text/plain' }, '{}')).status === 403);
      chk('POST run-all, Origin null (sandboxed frame) → 403', (await http(port, 'POST', '/api/ingest/run-all', { ...host, origin: 'null', 'content-type': 'application/json' }, '{}')).status === 403);
      const bare = await http(port, 'POST', '/api/ingest/run-all', host);
      chk('POST without Content-Type → 415', bare.status === 415, `${bare.status} ${bare.body.slice(0, 80)}`);
      chk('POST with Content-Type text/plain → 415', (await http(port, 'POST', '/api/kb/verify', { ...host, 'content-type': 'text/plain' }, JSON.stringify({ id: 'x' }))).status === 415);
      chk('POST with form encoding → 415', (await http(port, 'POST', '/api/kb/verify', { ...host, 'content-type': 'application/x-www-form-urlencoded' }, 'id=x')).status === 415);
      chk('DELETE with a foreign Origin → 403', (await http(port, 'DELETE', '/api/ingest/batch', { ...host, origin: 'http://evil.example' })).status === 403);
      chk('… and no batch was started by any of them', (await http(port, 'GET', '/api/ingest/batch', host)).body.trim() === '' || (await http(port, 'GET', '/api/ingest/batch', host)).json === null);
      const ok = await http(port, 'POST', '/api/ingest/run-all', { ...host, origin: 'http://localhost:8791' }, '{}');
      chk('POST JSON from an allowed origin → 200', ok.status === 200, `${ok.status} ${ok.body.slice(0, 80)}`);
      chk('POST JSON with no Origin (CLI) → served (not 403/415)', ![403, 415].includes((await http(port, 'POST', '/api/kb/verify', host, JSON.stringify({ id: 'nope' }))).status));
      chk('a DELETE without body from an allowed origin is served (not 415)', ![403, 415].includes((await http(port, 'DELETE', '/api/ingest/batch', { ...host, origin: 'http://localhost:8791' })).status));
    } finally { await stop(child); }
  }

  console.log('\n[3] no sources file — the server runs with an empty source list');
  {
    const { port, child, log } = await startServer({ ACTIONGATE_KB_ROOT: kbRoot, ACTIONGATE_SOURCES: join(root, 'missing-sources.json'), ACTIONGATE_AGENT_LOG_DIR: root });
    try {
      chk('/api/health → 200', (await http(port, 'GET', '/api/health')).status === 200);
      const s = await http(port, 'GET', '/api/sources');
      chk('/api/sources → 200 []', s.status === 200 && Array.isArray(s.json) && s.json.length === 0, `${s.status} ${s.body.slice(0, 80)}`);
      const p = await http(port, 'GET', '/api/kb/partitions');
      chk('/api/kb/partitions → 200', p.status === 200, `${p.status} ${p.body.slice(0, 80)}`);
      chk('no answer names the absolute path of the missing file', !s.body.includes(root) && !p.body.includes(root));
      const warns = log().split('\n').filter((l) => /missing-sources\.json not found/.test(l));
      chk('one warning, at start', warns.length === 1, String(warns.length));
    } finally { await stop(child); }
  }
} catch (e) {
  fail(`harness: ${(e as Error).message}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
end();
