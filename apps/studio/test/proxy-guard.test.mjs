/**
 * The Studio's /api proxy carries the server token, so only the Studio page itself may use it. Starts the real Vite dev
 * server from vite.config.ts against a recording upstream and sends what a foreign web page could send.
 *   npx tsx apps/studio/test/proxy-guard.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { proxyVerdict } from '../proxy-guard.ts';

const studio = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.STUDIO_TEST_PORT || 9892);
const UP = PORT + 1;
const TOKEN = 'proxy-guard-test-token';
const seen = [];
let upstream, vite;

before(async () => {
  process.env.ACTIONGATE_API_TOKEN = TOKEN;
  upstream = http.createServer((req, res) => { seen.push({ method: req.method, url: req.url, auth: req.headers.authorization }); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  await new Promise((r) => upstream.listen(UP, '127.0.0.1', r));
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: `${studio}/vite.config.ts`, root: studio, logLevel: 'silent', server: { port: PORT, strictPort: true, host: '127.0.0.1', proxy: { '/api': { target: `http://127.0.0.1:${UP}` } } } });
  await vite.listen();
});
after(async () => { await vite?.close(); await new Promise((r) => upstream?.close(r)); });

function send(method, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path, headers: { host: `localhost:${PORT}`, ...headers } }, (res) => {
      let data = ''; res.on('data', (c) => (data += c)); res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const hits = (url) => seen.filter((s) => s.url === url);

test('a cross-site no-cors POST (the run-all attack) is rejected before it reaches the server', async () => {
  const r = await send('POST', '/api/ingest/run-all', { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site', 'content-length': '0' });
  assert.equal(r.status, 403);
  assert.equal(hits('/api/ingest/run-all').length, 0);
});

test('a page on another local port is foreign too', async () => {
  const r = await send('POST', '/api/ingest/run-all?x=1', { origin: 'http://localhost:5173', 'sec-fetch-site': 'same-site', 'content-type': 'application/json' }, '{}');
  assert.equal(r.status, 403);
  const g = await send('GET', '/api/kb/stats?x=2', { 'sec-fetch-site': 'cross-site' });
  assert.equal(g.status, 403);
  assert.equal(seen.filter((s) => s.url.includes('x=')).length, 0);
});

test('a write without any proof of origin is not forwarded with the token', async () => {
  const r = await send('DELETE', '/api/ingest/batch');
  assert.equal(r.status, 403);
  assert.equal(hits('/api/ingest/batch').length, 0);
});

test('the Studio page itself gets through, with the token attached by the proxy', async () => {
  const p = await send('POST', '/api/kb/verify', { origin: `http://localhost:${PORT}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, '{"id":"a"}');
  assert.equal(p.status, 200);
  const g = await send('GET', '/api/kb/stats', { 'sec-fetch-site': 'same-origin' });
  assert.equal(g.status, 200);
  assert.deepEqual(hits('/api/kb/verify').map((s) => s.auth), [`Bearer ${TOKEN}`]);
  assert.deepEqual(hits('/api/kb/stats').map((s) => s.auth), [`Bearer ${TOKEN}`]);
});

test('proxyVerdict rules', () => {
  const h = (headers, method = 'GET') => proxyVerdict({ method, headers: { host: 'localhost:8791', ...headers } }).ok;
  assert.equal(h({}), true, 'a plain GET without fetch metadata (old browser, curl) only reads');
  assert.equal(h({ 'sec-fetch-site': 'none' }), true, 'typed into the address bar');
  assert.equal(h({ origin: 'null' }, 'POST'), false, 'opaque origin (sandboxed frame, file:)');
  assert.equal(h({ origin: 'http://localhost:8791.evil.example' }, 'POST'), false);
  assert.equal(h({ origin: 'not a url' }, 'POST'), false);
  assert.equal(h({ origin: 'http://localhost:8791' }, 'POST'), true);
  assert.equal(h({ 'sec-fetch-site': 'same-origin' }, 'DELETE'), true);
  assert.equal(h({ origin: 'http://localhost:8791', 'sec-fetch-site': 'cross-site' }, 'POST'), false, 'metadata wins over a matching Origin');
  assert.equal(h({}, 'POST'), false);
  assert.equal(h({ origin: 'http://127.0.0.1:8791' }, 'POST'), false, 'a different host name is a different origin');
});
