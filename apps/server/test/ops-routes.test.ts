// apps/server operational routes against the real server (no database, no model provider, scratch KB root, token set):
//  concurrent ingest starts · SSE event ids and resume · CORS headers on SSE · stale/orphan cleanup keeps VERIFIED nodes ·
//  SSE ids after the ring buffer was trimmed · production does not start with the single-operator identity.
//  Run: npx tsx apps/server/test/ops-routes.test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MarkdownKbStore, type KbNodeRecord } from '@cosmo-loop/action-gate/ingest';
import { counter, http, startServer, stopServer } from './helpers.js';

const { chk, fail, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-ops-'));
const kbRoot = join(root, 'kb'); const src = join(root, 'src'); mkdirSync(kbRoot); mkdirSync(src);
for (let i = 0; i < 40; i++) writeFileSync(join(src, `doc${i}.md`), `# Doc ${i}\n\nBody ${i}.\n`);
const sourcesFile = join(root, 'sources.json');
writeFileSync(sourcesFile, JSON.stringify({ sources: [{ id: 'docs', kind: 'fs', domain: 'docs', tier: 'tenant', ns: 'doc', root: src, include: ['\\.md$'] }] }));

// nodes a person verified, and drafts, in both cleanup classes (stale; orphan = source no longer defined)
const at = new Date().toISOString();
const rec = (id: string, sourceId: string, grade: KbNodeRecord['grade'], stale: boolean): KbNodeRecord => ({ id, type: 'doc', title: id, body: 'x', grade, tier: 'tenant',
  provenance: { sourceId, unitKey: `${id}.md`, fingerprint: 'f', capturedAt: at, method: grade === 'VERIFIED' ? 'human' : 'llm' }, stale, updatedAt: at,
  ...(grade === 'VERIFIED' ? { verifiedBy: 'reviewer', verifiedAt: at } : {}) } as KbNodeRecord);
const store = new MarkdownKbStore(join(kbRoot, 'docs'));
for (const r of [rec('doc/doc/kept-stale', 'docs', 'VERIFIED', true), rec('old/doc/kept-orphan', 'gone', 'VERIFIED', false), rec('doc/doc/drop-stale', 'docs', 'DRAFT', true), rec('old/doc/drop-orphan', 'gone', 'DRAFT', false)]) await store.upsert(r);

const TOKEN = 'tok-' + 'z'.repeat(28);
const auth = { authorization: `Bearer ${TOKEN}` };
const env = { ACTIONGATE_API_TOKEN: TOKEN, ACTIONGATE_KB_ROOT: kbRoot, ACTIONGATE_SOURCES: sourcesFile, ACTIONGATE_AGENT_LOG_DIR: root };
const sseIds = (body: string) => body.split('\n').filter((l) => l.startsWith('id: ')).map((l) => Number(l.slice(4)));

try {
  console.log('== apps/server operational routes ==\n');
  const { port, child } = await startServer(env);
  try {
    console.log('[1] ingest');
    const post = () => http(port, 'POST', '/api/ingest/runs', auth, JSON.stringify({ sourceId: 'docs', force: true }));
    const rs = await Promise.all([post(), post(), post(), post()]);
    // with the in-memory journal a run may finish before the next request is read, so starts can also be sequential;
    // the invariant is that runs of one source never overlap (the interleaved case is pinned in jobs.test.ts)
    chk('each simultaneous start either runs or gets 409', rs.every((r) => r.status === 200 || r.status === 409), rs.map((r) => r.status).join(','));
    const ids200 = rs.filter((r) => r.status === 200).map((r) => r.json?.runId as string);
    let runs: any[] = [];
    for (let i = 0; i < 200; i++) { runs = (await http(port, 'GET', '/api/ingest/runs', auth)).json ?? []; if (runs.every((r) => r.status !== 'running')) break; await new Promise((r) => setTimeout(r, 50)); }
    const mine = runs.filter((r) => ids200.includes(r.runId)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    chk('runs of one source never overlap in time', mine.length === ids200.length && mine.every((r, i) => i === 0 || mine[i - 1].finishedAt <= r.startedAt), JSON.stringify(mine.map((r) => [r.startedAt, r.finishedAt])));
    const runId = ids200[0];
    const all = await http(port, 'GET', `/api/ingest/runs/${runId}/events`, auth);
    const ids = sseIds(all.body);
    chk('SSE ids number the run\'s events 0..n-1', ids.length > 3 && ids.every((v, i) => v === i), ids.join(','));
    const resumed = await http(port, 'GET', `/api/ingest/runs/${runId}/events`, { ...auth, 'last-event-id': '2' });
    const rids = sseIds(resumed.body);
    chk('Last-Event-ID resumes after that id with the same numbering', rids[0] === 3 && rids.join(',') === ids.slice(3).join(','), rids.join(','));
    const junk = await http(port, 'GET', `/api/ingest/runs/${runId}/events`, { ...auth, 'last-event-id': 'abc' });
    chk('an unreadable Last-Event-ID replays everything', sseIds(junk.body).length === ids.length);
    const cors = await new Promise<Record<string, unknown>>((ok, bad) => {
      import('node:http').then(({ request }) => {
        const req = request({ host: '127.0.0.1', port, path: `/api/ingest/runs/${runId}/events`, headers: { ...auth, origin: 'http://localhost:8791' } }, (res) => { ok(res.headers); res.resume(); });
        req.on('error', bad); req.end();
      });
    });
    chk('the SSE response carries the CORS allow-origin for an allowed origin', cors['access-control-allow-origin'] === 'http://localhost:8791', JSON.stringify(cors));

    console.log('\n[2] stale and orphan cleanup');
    const pre = await http(port, 'GET', '/api/kb/orphans', auth);
    chk('the orphan preview counts the VERIFIED orphans', pre.json?.total === 2 && pre.json?.verified === 1, pre.body);
    const del = await http(port, 'DELETE', '/api/kb/stale?orphans=true', auth);
    chk('cleanup deletes the stale and orphan drafts', del.status === 200 && del.json?.deleted === 2, del.body);
    chk('cleanup keeps both VERIFIED nodes and says so', del.json?.keptVerified === 2, del.body);
    const kept = await Promise.all(['doc/doc/kept-stale', 'old/doc/kept-orphan', 'doc/doc/drop-stale', 'old/doc/drop-orphan'].map((id) => http(port, 'GET', `/api/kb/nodes/${id}`, auth)));
    chk('the VERIFIED nodes are still there with their verifier', kept[0].json?.verifiedBy === 'reviewer' && kept[1].json?.grade === 'VERIFIED', `${kept[0].status} ${kept[1].status}`);
    chk('the drafts are gone', kept[2].status === 404 && kept[3].status === 404);
  } finally { await stopServer(child); }

  console.log('\n[3] SSE replay after the ring buffer was trimmed (ACTIONGATE_SSE_RING=5)');
  {
    const s = await startServer({ ...env, ACTIONGATE_SSE_RING: '5' });
    try {
      const r = await http(s.port, 'POST', '/api/ingest/runs', auth, JSON.stringify({ sourceId: 'docs', force: true }));
      const runId = r.json?.runId as string;
      for (let i = 0; i < 200; i++) { const runs = (await http(s.port, 'GET', '/api/ingest/runs', auth)).json ?? []; if (runs.every((x: any) => x.status !== 'running')) break; await new Promise((ok) => setTimeout(ok, 50)); }
      const all = sseIds((await http(s.port, 'GET', `/api/ingest/runs/${runId}/events`, auth)).body);
      // 40 files make far more than 5 events: the buffer holds the last 5, numbered by their place in the whole run
      chk('the replay holds the last 5 events under their absolute ids (not 0..4)', all.length === 5 && all[0] > 40 && all.every((v, i) => v === all[0] + i), all.join(','));
      const resumed = sseIds((await http(s.port, 'GET', `/api/ingest/runs/${runId}/events`, { ...auth, 'last-event-id': String(all[0] + 1) })).body);
      chk('Last-Event-ID = firstSeq+1 resumes at firstSeq+2', resumed[0] === all[0] + 2 && resumed.join(',') === all.slice(2).join(','), resumed.join(','));
      const old = sseIds((await http(s.port, 'GET', `/api/ingest/runs/${runId}/events`, { ...auth, 'last-event-id': '2' })).body);
      chk('a Last-Event-ID older than the buffer gets what is left, never an id already seen', old.join(',') === all.join(','), old.join(','));
    } finally { await stopServer(s.child); }
  }

  console.log('\n[4] production');
  {
    let exit = '';
    try { const s = await startServer({ ...env, NODE_ENV: 'production' }); exit = 'started'; await stopServer(s.child); }
    catch (e) { exit = String((e as Error).message); }
    chk('production refuses to start with the environment operator identity', /server exited/.test(exit) && /login module/.test(exit), exit.slice(0, 200));
  }
} catch (e) { fail(`harness: ${(e as Error).stack}`); }
finally { rmSync(root, { recursive: true, force: true }); }
end();
