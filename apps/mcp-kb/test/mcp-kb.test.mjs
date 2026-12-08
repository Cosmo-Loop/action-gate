/**
 * mcp-kb end to end: the real MCP server (from source, over stdio) against a stand-in for the server API.
 * Covers what an MCP client model actually sees — grade words, the default grade filter, output caps,
 * honest truncation of the session map, auth failures named as such, and partition pinning.
 *   node apps/mcp-kb/test/mcp-kb.test.mjs
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakeApi } from './fake-api.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const mapEntry = fileURLToPath(new URL('../src/session-map.ts', import.meta.url));
const TOKEN = 'right-token';

let api;
const clients = [];
before(async () => { api = await startFakeApi({ token: TOKEN }); });
after(async () => { for (const c of clients) await c.close().catch(() => {}); api.server.close(); });

async function connect(env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', 'tsx', entry], cwd: root,
    env: { ...process.env, ACTIONGATE_API: api.base, ACTIONGATE_API_TOKEN: TOKEN, ACTIONGATE_MCP_DOMAINS: '', ...env }, stderr: 'pipe',
  });
  const client = new Client({ name: 'mcp-kb-test', version: '0.0.0' });
  await client.connect(transport);
  clients.push(client);
  return client;
}
const call = async (client, name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
};

test('kb_search prints the full grade word and returns verified + dictionary by default', async () => {
  const c = await connect();
  const r = await call(c, 'kb_search', { q: 'order status transition' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /\bVERIFIED\b.*demo\/doc\/alpha/);
  assert.match(r.text, /\bDICTIONARY\b.*demo\/doc\/gamma/);
  assert.doesNotMatch(r.text, /demo\/doc\/beta/, 'a DRAFT must not be returned unless asked for');
  assert.doesNotMatch(r.text, /demo\/doc\/delta/, 'an INFERRED node must not be returned unless asked for');
  assert.doesNotMatch(r.text, /^\S+\t[VDI] /m, 'no single-letter grade');
});

test('kb_search returns drafts only when asked, and marks them unreviewed', async () => {
  const c = await connect();
  const d = await call(c, 'kb_search', { q: 'order status transition', grade: 'DRAFT' });
  assert.match(d.text, /DRAFT \(unreviewed\) demo\/doc\/beta/);
  assert.doesNotMatch(d.text, /demo\/doc\/alpha/);
  const all = await call(c, 'kb_search', { q: 'order status transition', grade: 'all' });
  for (const id of ['alpha', 'beta', 'gamma', 'delta']) assert.match(all.text, new RegExp(`demo/doc/${id}`));
  assert.match(all.text, /INFERRED \(unreviewed\) demo\/doc\/delta/);
  const bad = await call(c, 'kb_search', { q: 'order', grade: 'GOLD' });
  assert.equal(bad.isError, true);
});

test('tool descriptions carry no first-host vocabulary and do not present results as gate-approved', async () => {
  const c = await connect();
  const { tools } = await c.listTools();
  const all = tools.map((t) => `${t.description} ${JSON.stringify(t.inputSchema)}`).join('\n');
  for (const word of ['component contracts', 'props', 'hooks', 'example screens', 'framework|rules', 'vault', 'the same search the citation gate uses']) {
    assert.ok(!all.includes(word), `description mentions '${word}'`);
  }
  const map = await call(c, 'kb_map', { domain: 'demo' });
  assert.doesNotMatch(map.text, /component contracts|example screens|deployment configs/);
});

test('kb_get caps its output and pages with offset', async () => {
  const c = await connect();
  const r = await call(c, 'kb_get', { id: 'demo/doc/big' });
  assert.ok(r.text.length < 25_000, `kb_get returned ${r.text.length} chars`);
  assert.match(r.text, /truncated/);
  assert.doesNotMatch(r.text, /TAIL-MARKER/);
  const next = await call(c, 'kb_get', { id: 'demo/doc/big', offset: 95_000, max_chars: 10_000 });
  assert.match(next.text, /TAIL-MARKER/);
  const small = await call(c, 'kb_get', { id: 'demo/doc/alpha' });
  assert.doesNotMatch(small.text, /truncated/);
});

test('kb_map lists verified documents even when sections fill the first page, and says when it truncates', async () => {
  const c = await connect();
  const r = await call(c, 'kb_map', { domain: 'demo' });
  assert.match(r.text, /zeta\/doc\/important/);
  assert.doesNotMatch(r.text, /aaa\/section\//, 'sections are not listed one by one');
  assert.match(r.text, /450 sections not listed/);
  const wide = await call(c, 'kb_map', { domain: 'wide' });
  assert.match(wide.text, /… and 5 more not listed/);
});

test('a rejected token is reported as an auth problem, not as an empty result or a crash', async () => {
  const c = await connect({ ACTIONGATE_API_TOKEN: 'wrong-token' });
  const r = await call(c, 'kb_search', { q: 'order' });
  assert.equal(r.isError, true);
  assert.match(r.text, /401/);
  assert.match(r.text, /ACTIONGATE_API_TOKEN/);
  assert.ok(r.text.includes(api.base), 'names the server it talked to');
});

test('session-map: success prints the map; a 401 names the token and the real base URL', async () => {
  // async on purpose: the stand-in API lives in this process and must keep answering
  const run = (env) => promisify(execFile)(process.execPath, ['--import', 'tsx', mapEntry], { cwd: root, encoding: 'utf8',
    env: { ...process.env, ACTIONGATE_API: api.base, ACTIONGATE_MCP_DOMAINS: 'demo', ...env } });
  const ok = await run({ ACTIONGATE_API_TOKEN: TOKEN });
  assert.match(ok.stdout, /ActionGate KB map/);
  const bad = await run({ ACTIONGATE_API_TOKEN: 'wrong-token' });
  assert.doesNotMatch(bad.stdout, /ActionGate KB map|MCP actiongate-kb:/, 'no map header before the map succeeded');
  assert.doesNotMatch(bad.stdout, /8790|is not running/);
  assert.match(bad.stdout, /401/);
  assert.ok(bad.stdout.includes(api.base));
  const down = await run({ ACTIONGATE_API: 'http://127.0.0.1:9', ACTIONGATE_API_TOKEN: TOKEN });
  assert.match(down.stdout, /cannot reach/);
  assert.ok(down.stdout.includes('http://127.0.0.1:9'));
});

test('ACTIONGATE_MCP_DOMAINS pins the partitions every tool can read', async () => {
  const c = await connect({ ACTIONGATE_MCP_DOMAINS: 'demo' });
  const s = await call(c, 'kb_search', { q: 'order status transition', grade: 'all' });
  assert.doesNotMatch(s.text, /secret\/doc\/hidden/);
  const outside = await call(c, 'kb_search', { q: 'order', domain: 'secret' });
  assert.equal(outside.isError, true);
  const g = await call(c, 'kb_get', { id: 'secret/doc/hidden' });
  assert.match(g.text, /not found/);
  const stats = await call(c, 'kb_stats');
  assert.doesNotMatch(stats.text, /secret/);
});

test('an empty search says when the filters caused it', async () => {
  const c = await connect();
  const tier = await call(c, 'kb_search', { q: 'order status transition', tier: 'nope' });
  assert.equal(tier.isError, false, tier.text);
  assert.match(tier.text, /No results with grade VERIFIED\+DICTIONARY, tier=nope/);
  assert.match(tier.text, /the filters caused this: \d+ hits without/);
  // only a DRAFT matches 'draft': the default grades hide it, and the message says so instead of 'no such content'
  const grade = await call(c, 'kb_search', { q: 'transition (draft)' });
  assert.match(grade.text, /the filters caused this: 1 hit without/);
  const none = await call(c, 'kb_search', { q: 'nothing like this' });
  assert.doesNotMatch(none.text, /filters caused/);
  assert.match(none.text, /retry with other wording/);
});

test('a node id is a path of segments: a dot segment cannot reach another route, and a non-node answer is not found', async () => {
  const c = await connect();
  for (const id of ['demo/../../stats', '../stats', 'demo//alpha']) {
    const r = await call(c, 'kb_get', { id });
    assert.match(r.text, /not found/, id);
    assert.doesNotMatch(r.text, /undefined/, id);
  }
  const b = await call(c, 'kb_backlinks', { id: 'demo/../../stats' });
  assert.match(b.text, /not found/);
  assert.match((await call(c, 'kb_get', { id: 'demo/doc/alpha' })).text, /# Order status transition/);
});

test('each id segment is percent-encoded on the wire, and a dot segment is never sent', async () => {
  const c = await connect();
  api.requests.length = 0;
  const r = await call(c, 'kb_get', { id: 'demo/rule/R?1' });
  assert.match(r.text, /# Rule with a query mark/, r.text);
  assert.ok(api.requests.includes('/api/kb/nodes/demo/rule/R%3F1'), api.requests.join(' '));
  api.requests.length = 0;
  // unencoded, this resolves to /api/kb/nodes/demo/doc/alpha and would return a real node under a forged id
  const dot = await call(c, 'kb_get', { id: 'x/../demo/doc/alpha' });
  assert.match(dot.text, /not found/);
  assert.equal(api.requests.filter((u) => u.startsWith('/api/kb/nodes')).length, 0, `a dot-segment id reached the server: ${api.requests.join(' ')}`);
});

test('a 200 answer that is not a node (no id) reads as not found', async () => {
  const c = await connect();
  for (const tool of ['kb_get', 'kb_backlinks']) {
    const r = await call(c, tool, { id: 'demo/doc/not-a-node' });
    assert.match(r.text, /not found: demo\/doc\/not-a-node/, `${tool}: ${r.text}`);
    assert.doesNotMatch(r.text, /undefined/);
  }
});
