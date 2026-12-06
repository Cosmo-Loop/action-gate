// examples/mes/test/server — the HTTP edge of the reference host: requests that must not take the process down, who may talk to it
//  (Host and Origin), and the Vite dev proxy that the documented `mes:web:dev` path goes through.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createHost } from '../host/server.mjs';
import { pickModel } from '../host/agent.mjs';

let h, port;
before(async () => { h = createHost({ today: '2026-12-02', scale: 'fixtures', model: pickModel({ MES_MODEL: 'demo' }), publicOrigins: 'https://mes.example.test' }); port = await h.listen(0); });
after(async () => { await h.close(); });

/** a raw request, so Host, Origin and the request target are exactly what the test says */
const raw = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, ko) => {
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
    let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* not json */ } ok({ status: res.statusCode, json: j }); });
  });
  req.on('error', ko); if (body) req.write(JSON.stringify(body)); req.end();
});
const alive = async () => (await raw('/api/health')).status;

test('a request target that is not a valid URL path is a 400, and the process keeps serving', async () => {
  for (const target of ['//', '///', '//[', '/\\\\\\\\']) {
    assert.equal((await raw(target)).status, 400, target);
    assert.equal(await alive(), 200, `still serving after ${target}`);
  }
  // the same through a raw socket, where nothing normalises the target
  await new Promise((ok) => { const s = net.connect(port, '127.0.0.1', () => s.end(`GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)); s.on('data', () => {}); s.on('close', ok); s.on('error', ok); });
  assert.equal(await alive(), 200);
});

test('a page that rebinds its own name to this host is refused on every method; a public name must be configured', async () => {
  const evil = { host: `evil.example:${port}`, origin: `http://evil.example:${port}` };
  assert.equal((await raw('/api/records', { headers: { host: evil.host } })).status, 403);
  assert.equal((await raw('/api/demo/switch-user', { method: 'POST', headers: evil, body: { user: 'admin' } })).status, 403);
  assert.equal((await raw('/api/execute', { method: 'POST', headers: evil, body: { name: 'Role.grant', input: { user: 'operator_l1', role: 'ADMIN' } } })).status, 403);
  assert.equal(h.store.query("SELECT COUNT(*) AS n FROM ag_decision WHERE action = 'Demo.switchUser'")[0].n, 0, 'nothing was switched');
  // loopback names and the configured public origin are accepted
  assert.equal((await raw('/api/me', { headers: { host: `localhost:${port}` } })).status, 200);
  assert.equal((await raw('/api/me', { headers: { host: 'mes.example.test' } })).status, 200);
  assert.equal((await raw('/api/demo/switch-user', { method: 'POST', headers: { host: 'mes.example.test', origin: 'https://mes.example.test' }, body: { user: 'viewer' } })).status, 200);
});

test('an Origin is accepted only when it is this server itself or a configured public origin — the Host header is not the reference', async () => {
  const post = (origin, host = `127.0.0.1:${port}`) => raw('/api/demo/switch-user', { method: 'POST', headers: { host, ...(origin === undefined ? {} : { origin }) }, body: { user: 'viewer' } });
  assert.equal((await post(`http://127.0.0.1:${port}`)).status, 200);
  assert.equal((await post(`http://localhost:${port}`)).status, 200);
  assert.equal((await post(undefined)).status, 200, 'no Origin: a CLI tool');
  assert.equal((await post('http://localhost:8801')).status, 403, 'another local port is another site');
  assert.equal((await post('http://evil.example', 'evil.example')).status, 403, 'Origin and Host agreeing is not enough');
  assert.equal((await post('null')).status, 403);
  assert.equal((await post(`https://127.0.0.1:${port}`)).status, 403);
});

test('dev: a POST through the Vite dev proxy (mes:web:dev) reaches the host; another origin through the same proxy is still refused', async () => {
  const { createServer } = await import('vite');
  const root = fileURLToPath(new URL('../host/web/', import.meta.url));
  const prev = process.env.MES_PORT; process.env.MES_PORT = String(port);
  let vite;
  try {
    vite = await createServer({ root, configFile: `${root}vite.config.ts`, logLevel: 'silent', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
    await vite.listen();
  } finally { if (prev === undefined) delete process.env.MES_PORT; else process.env.MES_PORT = prev; }
  try {
    const devPort = vite.httpServer.address().port;
    const viaDev = (origin) => new Promise((ok, ko) => {
      const req = http.request({ host: '127.0.0.1', port: devPort, path: '/api/demo/switch-user', method: 'POST', headers: { host: `localhost:${devPort}`, origin, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
      req.on('error', ko); req.end(JSON.stringify({ user: 'manager' }));
    });
    assert.equal(await viaDev(`http://localhost:${devPort}`), 200, 'the dev page itself');
    assert.equal(await viaDev('http://localhost:3999'), 403, 'another local page through the proxy');
    assert.equal(await viaDev('http://evil.example'), 403);
  } finally { await vite.close(); }
});

test('a cross-site request is refused before it is resolved or recorded — GET included, with or without the person\'s cookie', async () => {
  const decisions = () => h.store.query('SELECT COUNT(*) AS n FROM ag_decision')[0].n;
  const before = decisions();
  const crossSite = [
    { 'sec-fetch-site': 'cross-site' },                                        // an <img> or a link on another site
    { 'sec-fetch-site': 'cross-site', cookie: 'mes_user=quality' },            // a top-level navigation carries the Lax cookie
    { 'sec-fetch-site': 'same-site' },                                         // another port of the same machine is another origin
    { origin: 'http://evil.example' },
    { origin: `http://localhost:${port + 1}`, 'sec-fetch-site': 'same-site' },
  ];
  for (const headers of crossSite) {
    for (const path of ['/api/data/work-orders?line=L2', '/api/data/perf?line=PLANT-ALL-DUMP', '/api/data/equipment?line=L1', '/api/data/lots?wo=WO-311', '/api/records', '/api/me']) {
      assert.equal((await raw(path, { headers })).status, 403, `${path} ${JSON.stringify(headers)}`);
    }
    assert.equal((await raw('/api/execute', { method: 'POST', headers, body: { name: 'Wo.hold', input: { wo: 'WO-101', line: 'L1', reason: 'x' } } })).status, 403);
  }
  assert.equal(decisions(), before, 'nothing was recorded for any of them');
  // this site, the person (an address typed in), and a tool without browser headers are served and recorded as before
  for (const headers of [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, {}, { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' }]) {
    assert.equal((await raw('/api/data/work-orders?line=L1', { headers: { cookie: 'mes_user=operator_l1', ...headers } })).status, 200, JSON.stringify(headers));
  }
  assert.equal(decisions(), before + 4);
});
