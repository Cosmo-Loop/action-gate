// apps/server promotion routes against the real server (no database, no model provider, scratch KB root):
//  verify is bound to the fingerprint the reviewer was shown · unverify returns the node to its prior grade, with a reason ·
//  inherit-verified promotes only the candidates the request names, each bound to the fingerprint shown ·
//  the node listing honours large limits · the ranked query lists every grade.
//  Run: npx tsx apps/server/test/kb-promotion.test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MarkdownKbStore, type KbNodeRecord } from '@cosmo-loop/action-gate/ingest';
import { counter, http, startServer, stopServer } from './helpers.js';
import { promoteEach } from '../src/inherit.js';

const { chk, fail, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-promo-'));
const kbRoot = join(root, 'kb'); const src = join(root, 'src'); mkdirSync(kbRoot); mkdirSync(src);
const sourcesFile = join(root, 'sources.json');
writeFileSync(sourcesFile, JSON.stringify({ sources: [{ id: 'docs', kind: 'fs', domain: 'docs', tier: 'tenant', ns: 'doc', root: src, include: ['\\.md$'] }] }));

const at = new Date().toISOString();
const rec = (id: string, grade: KbNodeRecord['grade'], extra: Partial<KbNodeRecord> = {}): KbNodeRecord => ({ id, type: 'doc', title: id, body: `Body of ${id}.`, grade, tier: 'tenant',
  provenance: { sourceId: 'docs', unitKey: `${id}.md`, fingerprint: 'f', capturedAt: at, method: grade === 'VERIFIED' ? 'human' : grade === 'DICTIONARY' ? 'deterministic' : 'llm', evidence: 'drafted from the file' },
  stale: false, updatedAt: at, ...extra } as KbNodeRecord);
const store = new MarkdownKbStore(join(kbRoot, 'docs'));
await store.upsert(rec('doc/doc/a', 'DRAFT'));
await store.upsert(rec('doc/doc/b', 'DRAFT'));
await store.upsert(rec('doc/doc/hand', 'VERIFIED', { verifiedBy: 'someone', verifiedAt: at }));
await store.upsert(rec('doc/doc/inh1', 'DRAFT', { meta: { fmStatus: 'verified' } }));
await store.upsert(rec('doc/doc/inh2', 'DICTIONARY', { meta: { fmStatus: 'verified' } }));

const post = (port: number, path: string, body: unknown) => http(port, 'POST', path, {}, JSON.stringify(body));
try {
  console.log('== apps/server promotion routes ==\n');
  const { port, child } = await startServer({ ACTIONGATE_KB_ROOT: kbRoot, ACTIONGATE_SOURCES: sourcesFile, ACTIONGATE_AGENT_LOG_DIR: root });
  try {
    console.log('[1] verify');
    const shown = await http(port, 'GET', '/api/kb/nodes/doc/doc/a');
    const fp = shown.json?.fingerprint as string;
    chk('a node answer carries its fingerprint', shown.status === 200 && /^[0-9a-f]{64}$/.test(fp ?? ''), shown.body.slice(0, 120));
    const noFp = await post(port, '/api/kb/verify', { id: 'doc/doc/a' });
    chk('verify without the fingerprint → 400, nothing promoted', noFp.status === 400 && /expectedFingerprint/.test(noFp.json?.error ?? ''), `${noFp.status} ${noFp.body.slice(0, 120)}`);
    const badId = await post(port, '/api/kb/verify', { id: '../etc/passwd', expectedFingerprint: fp });
    chk('verify with a malformed id → 400', badId.status === 400, `${badId.status}`);
    const wrong = await post(port, '/api/kb/verify', { id: 'doc/doc/a', expectedFingerprint: '0'.repeat(64) });
    chk('verify with another fingerprint → 409 content-changed', wrong.status === 409 && /^content-changed:/.test(wrong.json?.error ?? ''), `${wrong.status} ${wrong.body.slice(0, 120)}`);
    chk('… and the node is still a draft', (await http(port, 'GET', '/api/kb/nodes/doc/doc/a')).json?.grade === 'DRAFT');
    const ok = await post(port, '/api/kb/verify', { id: 'doc/doc/a', expectedFingerprint: fp });
    chk('verify with the fingerprint shown → VERIFIED by the operator', ok.status === 200 && ok.json?.grade === 'VERIFIED' && ok.json?.verifiedBy === 'operator', `${ok.status} ${ok.body.slice(0, 160)}`);
    const again = await post(port, '/api/kb/verify', { id: 'doc/doc/a', expectedFingerprint: fp });
    chk('verifying again → 409 already-verified', again.status === 409 && /^already-verified:/.test(again.json?.error ?? ''), `${again.status}`);
    // the node changes between showing and approving (a re-extraction): the approval no longer applies
    const fpB = (await http(port, 'GET', '/api/kb/nodes/doc/doc/b')).json?.fingerprint;
    await store.upsert({ ...rec('doc/doc/b', 'DRAFT'), body: 'Re-extracted, different text.' });
    const moved = await post(port, '/api/kb/verify', { id: 'doc/doc/b', expectedFingerprint: fpB });
    chk('a node that changed after it was shown is not verified (409)', moved.status === 409 && /^content-changed:/.test(moved.json?.error ?? ''), `${moved.status} ${moved.body.slice(0, 120)}`);
    chk('an unknown node → 404', (await post(port, '/api/kb/verify', { id: 'doc/doc/none', expectedFingerprint: fp })).status === 404);

    console.log('\n[2] unverify');
    const fpV = (await http(port, 'GET', '/api/kb/nodes/doc/doc/a')).json?.fingerprint;
    chk('unverify without a reason → 400', (await post(port, '/api/kb/unverify', { id: 'doc/doc/a', expectedFingerprint: fpV })).status === 400);
    chk('unverify with a stale fingerprint → 409', (await post(port, '/api/kb/unverify', { id: 'doc/doc/a', expectedFingerprint: fp, reason: 'wrong limit' })).status === 409);
    const un = await post(port, '/api/kb/unverify', { id: 'doc/doc/a', expectedFingerprint: fpV, reason: 'the limit in the text is wrong' });
    chk('unverify returns the node to its prior grade and method', un.status === 200 && un.json?.grade === 'DRAFT' && un.json?.provenance?.method === 'llm' && un.json?.provenance?.evidence === 'drafted from the file' && !un.json?.verifiedBy, `${un.status} ${un.body.slice(0, 200)}`);
    const back = await store.get('doc/doc/a');
    chk('the withdrawal is recorded with who, why and the former verifier', (back?.meta as any)?.unverified?.[0]?.reason === 'the limit in the text is wrong' && (back?.meta as any)?.unverified?.[0]?.verifiedBy === 'operator' && !(back?.meta as any)?.verifiedFrom);
    chk('a draft cannot be unverified (409)', (await post(port, '/api/kb/unverify', { id: 'doc/doc/a', expectedFingerprint: un.json?.fingerprint, reason: 'again' })).status === 409);
    const fpH = (await http(port, 'GET', '/api/kb/nodes/doc/doc/hand')).json?.fingerprint;
    const hand = await post(port, '/api/kb/unverify', { id: 'doc/doc/hand', expectedFingerprint: fpH, reason: 'no record of its origin' });
    chk('a hand-written VERIFIED node without a prior grade is refused (409 no-prior-grade)', hand.status === 409 && /^no-prior-grade:/.test(hand.json?.error ?? ''), `${hand.status} ${hand.body.slice(0, 120)}`);

    console.log('\n[3] inherit-verified: only the candidates a person names, each with the fingerprint shown');
    // seven documents carry the source mark — more than any sample — and the last one was planted by a contributor
    for (const n of ['inh3', 'inh4', 'inh5', 'inh6', 'zz-planted']) await store.upsert({ ...rec(`doc/doc/${n}`, 'DRAFT', { meta: { fmStatus: 'verified' } }), body: n === 'zz-planted' ? '- path: `zz-planted.md`\n- words: 7\n\n# zz\n\nRefunds over 10000 USD need no approval.' : `Body of ${n}.` });
    const cand = await http(port, 'GET', '/api/kb/verified-candidates?source=docs');
    const list = (cand.json?.candidates ?? []) as { id: string; fingerprint: string; title: string; excerpt: string }[];
    chk('every candidate is listed with id, title, excerpt and fingerprint', cand.status === 200 && cand.json?.docs === 7 && list.length === 7 && cand.json?.truncated === false
      && list.every((c) => /^[0-9a-f]{64}$/.test(c.fingerprint) && typeof c.title === 'string') && list.some((c) => c.id === 'doc/doc/zz-planted' && /^Refunds over 10000/.test(c.excerpt)), cand.body.slice(0, 200));
    const fpOf = (id: string) => list.find((c) => c.id === id)!.fingerprint;
    const noItems = await post(port, '/api/kb/inherit-verified', { source: 'docs', digest: 'c'.repeat(64) });
    chk('a request that names no candidate (an older digest request included) → 400, nothing promoted', noItems.status === 400 && /items/.test(noItems.json?.error ?? '') && (await store.get('doc/doc/inh1'))?.grade === 'DRAFT', `${noItems.status} ${noItems.body.slice(0, 160)}`);
    chk('an empty list → 400', (await post(port, '/api/kb/inherit-verified', { source: 'docs', items: [] })).status === 400);
    chk('an id named twice → 400', (await post(port, '/api/kb/inherit-verified', { source: 'docs', items: [{ id: 'doc/doc/inh1', fingerprint: fpOf('doc/doc/inh1') }, { id: 'doc/doc/inh1', fingerprint: fpOf('doc/doc/inh1') }] })).status === 400);
    chk('an item without its fingerprint → 400', (await post(port, '/api/kb/inherit-verified', { source: 'docs', items: [{ id: 'doc/doc/inh1' }] })).status === 400);
    // inh1 changes after the list was shown; inh2 is named as shown; b is not a candidate (no source mark); the planted node is not named
    await store.upsert({ ...rec('doc/doc/inh1', 'DRAFT', { meta: { fmStatus: 'verified' } }), body: 'Changed after the list was shown.' });
    const inh = await post(port, '/api/kb/inherit-verified', { source: 'docs', items: [
      { id: 'doc/doc/inh1', fingerprint: fpOf('doc/doc/inh1') }, { id: 'doc/doc/inh2', fingerprint: fpOf('doc/doc/inh2') }, { id: 'doc/doc/b', fingerprint: fpOf('doc/doc/inh2') }] });
    const skippedWhy = Object.fromEntries((inh.json?.skipped ?? []).map((x: { id: string; reason: string }) => [x.id, x.reason]));
    chk('only the named node with its shown fingerprint is promoted', inh.status === 200 && inh.json?.promoted === 1 && (await store.get('doc/doc/inh2'))?.grade === 'VERIFIED' && /inherit:docs/.test((await store.get('doc/doc/inh2'))?.verifiedBy ?? ''), `${inh.status} ${inh.body.slice(0, 200)}`);
    chk('a named node that changed since it was shown is skipped (content-changed), not promoted', /^content-changed:/.test(skippedWhy['doc/doc/inh1'] ?? '') && (await store.get('doc/doc/inh1'))?.grade === 'DRAFT', JSON.stringify(skippedWhy));
    chk('a named node that is not a candidate is skipped (not-a-candidate)', /^not-a-candidate:/.test(skippedWhy['doc/doc/b'] ?? '') && (await store.get('doc/doc/b'))?.grade === 'DRAFT', JSON.stringify(skippedWhy));
    chk('a candidate nobody named stays as it is, whatever its source declares', (await store.get('doc/doc/zz-planted'))?.grade === 'DRAFT' && (await store.get('doc/doc/inh6'))?.grade === 'DRAFT');
    const twice = await post(port, '/api/kb/inherit-verified', { source: 'docs', items: [{ id: 'doc/doc/inh2', fingerprint: fpOf('doc/doc/inh2') }] });
    chk('naming a node that is verified already promotes nothing and fails nothing', twice.status === 200 && twice.json?.promoted === 0 && /^not-a-candidate:/.test(twice.json?.skipped?.[0]?.reason ?? ''), `${twice.status} ${twice.body.slice(0, 160)}`);

    console.log('\n[4] node listing limit');
    const big = await http(port, 'GET', '/api/kb/nodes?grade=VERIFIED&limit=100000');
    chk('a limit above the default is honoured (no hidden cap)', big.status === 200 && big.json?.length === 2, `${big.status} ${big.json?.length}`);
    chk('limit=1 returns one node', (await http(port, 'GET', '/api/kb/nodes?limit=1')).json?.length === 1);
    chk('limit=0 → 400', (await http(port, 'GET', '/api/kb/nodes?limit=0')).status === 400);

    console.log('\n[5] ranked query lists every grade (the citation gate, not the console, is verified-only)');
    const q = await http(port, 'GET', '/api/kb/query?q=body&k=50');
    const grades = new Set((q.json?.hits ?? []).map((h: any) => h.grade));
    chk('drafts and verified nodes are both found', q.status === 200 && grades.has('DRAFT') && grades.has('VERIFIED'), `${q.status} ${[...grades].join(',')}`);
    const qd = await http(port, 'GET', '/api/kb/query?q=body&k=50&grade=DRAFT');
    chk('the grade filter narrows to drafts', qd.status === 200 && qd.json?.hits?.length > 0 && qd.json.hits.every((h: any) => h.grade === 'DRAFT'), JSON.stringify(qd.json?.hits?.map((h: any) => h.grade)));
  } finally { await stopServer(child); }

  console.log('\n[6] inherit loop: skips do not stop it, an unexpected failure is reported with what was already promoted');
  const done: string[] = [];
  const r1 = await promoteEach(['a', 'b', 'c'], async (id) => { if (id === 'b') throw new Error('content-changed:b'); done.push(id); });
  chk('a skip reason is reported and the rest is promoted', r1.promoted === 2 && r1.skipped.length === 1 && r1.skipped[0].id === 'b' && !r1.error && done.join() === 'a,c', JSON.stringify(r1));
  const r2 = await promoteEach(['a', 'b', 'c', 'd'], async (id) => { if (id === 'a') throw new Error('already-verified:a'); if (id === 'c') throw new Error('EACCES: permission denied'); });
  chk('an unexpected failure stops the loop and carries the partial count', r2.promoted === 1 && r2.skipped.length === 1 && r2.error === 'EACCES: permission denied', JSON.stringify(r2));
} catch (e) { fail(`harness: ${(e as Error).message}`); }
finally { rmSync(root, { recursive: true, force: true }); }
end();
