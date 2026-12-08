/**
 * examples/ingest/verify — the ingest pipeline (@cosmo-loop/action-gate/ingest): no database, no model
 *  Claims: (1) the rules of the promotion gate reject deterministically (2) fingerprint-based increments · force · STALE
 *          (3) VERIFIED is granted by humans only and protected
 *          (4) the markdown store round-trips bodies, links and provenance exactly and stays compatible with the knowledge loader
 *              (single-line fields have control characters folded to spaces, so no value can forge a frontmatter key)
 *          (5) store ids never leave the root · id ownership and collisions · per-node STALE · failure isolation · cancellation
 *          (6) human promotion is bound to the fingerprint the reviewer saw
 *  Run (repo root): npx tsx examples/ingest/verify.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { loadKB, verifyClaim } from '../../packages/core/src/index';
import { collectIngest, MemoryKbStore, MemoryJournal, MarkdownKbStore, promotionGate, promoteToVerified, nodeId, nodeFingerprint, runIngest, parseNodeFile, parseFrontMatter, serializeNode, NODE_ID_RE, GRADE_OF_METHOD } from '../../packages/core/src/ingest/index';
import type { SourceConnector, SourceUnit, Extractor, NodeDraft, IngestEvent, KbNodeRecord, PromoteOptions } from '../../packages/core/src/ingest/index';

let pass = 0, fail = 0;
/** A reviewer verifies what they were shown: read the node, then promote with the fingerprint of that read. */
async function verifyAs(st: { get(id: string): Promise<KbNodeRecord | null>; upsert(r: KbNodeRecord): Promise<void> }, id: string, by: string) {
  const seen = await st.get(id);
  return promoteToVerified((i) => st.get(i), (r) => st.upsert(r), id, by, { expectedFingerprint: seen ? nodeFingerprint(seen) : 'none' });
}
const ok = (c: boolean, msg: string) => { if (c) { pass++; console.log(`  ✓ ${msg}`); } else { fail++; console.log(`  ✗ ${msg}`); } };

function connector(units: SourceUnit[], id = 'src-a', tier = 'framework'): SourceConnector {
  return { id, kind: 'memory', tier, async *capture() { for (const u of units) yield u; } };
}
const det: Extractor = {
  id: 'kv', method: 'deterministic',
  accepts: (u) => u.kind === 'kv',
  async extract(u, c): Promise<NodeDraft[]> {
    // content: "title|body|link1,link2"
    const [title, body, links] = u.content.split('|');
    return [{ id: nodeId('t', 'kv', u.key), type: 'kv', title, body, grade: 'DICTIONARY', tier: c.tier,
      links: links ? links.split(',').filter(Boolean).map((to) => ({ to: nodeId('t', 'kv', to), rel: 'ref' })) : [] }];
  },
};

(async () => {
  console.log('[ingest] 1. gate rules');
  const prov = { sourceId: 's', unitKey: 'u', fingerprint: 'f', capturedAt: 't', method: 'deterministic' as const };
  const ctx = { existing: async () => null, batchIds: new Set<string>(), storeIds: new Set<string>(), allowedTiers: null };
  const base: NodeDraft = { id: 't/kv/a', type: 'kv', title: 'A', body: 'b', grade: 'DICTIONARY', tier: 'framework' };
  ok((await promotionGate(base, prov, ctx)).ok, 'a well-formed draft passes');
  ok((await promotionGate({ ...base, id: 'Bad Id' }, prov, ctx)).reasons.includes('bad-id:Bad Id'), 'id format rejected');
  ok((await promotionGate(base, { ...prov, fingerprint: '' }, ctx)).reasons.includes('no-provenance:fingerprint'), 'incomplete provenance rejected');
  ok((await promotionGate({ ...base, grade: 'VERIFIED' }, prov, ctx)).reasons.includes('grade-mismatch:deterministic->VERIFIED'), 'automatic grade promotion rejected (deterministic→VERIFIED)');
  ok((await promotionGate({ ...base, grade: 'DRAFT' }, { ...prov, method: 'llm' }, ctx)).reasons.includes('no-evidence'), 'llm requires evidence');
  ok((await promotionGate({ ...base, grade: 'DRAFT' }, { ...prov, method: 'llm', evidence: 'model x' }, ctx)).ok, 'llm + evidence → DRAFT passes');
  ok((await promotionGate(base, { ...prov, method: 'human' }, ctx)).reasons.includes('human-method-not-ingestable'), 'human is not an ingest method');
  ok((await promotionGate(base, prov, { ...ctx, allowedTiers: new Set(['tenant']) })).reasons.includes('tier-not-allowed:framework'), 'tier allow-list');
  ok((await promotionGate({ ...base, links: [{ to: 't/kv/zzz', rel: 'ref' }] }, prov, ctx)).reasons.includes('dangling-link:t/kv/zzz'), 'dangling link rejected');
  ok((await promotionGate({ ...base, links: [{ to: 't/kv/zzz', rel: 'ref' }] }, prov, { ...ctx, batchIds: new Set(['t/kv/zzz']) })).ok, 'a link within the same batch resolves');
  const verified: KbNodeRecord = { ...base, provenance: { ...prov, method: 'human' }, grade: 'VERIFIED', stale: false, updatedAt: 't' };
  ok((await promotionGate(base, prov, { ...ctx, existing: async () => verified })).reasons.includes('verified-protected'), 'overwriting an existing VERIFIED node rejected');
  ok((await promotionGate(base, { ...prov, fingerprint: 'fp-changed' }, { ...ctx, existing: async () => verified })).ok, 'a content change from the same source may update (verification is bound to the fingerprint → re-verification candidate)');
  ok((await promotionGate(base, { ...prov, sourceId: 'other', fingerprint: 'fp-changed' }, { ...ctx, existing: async () => verified })).reasons.includes('verified-protected'), 'another source overwriting VERIFIED is rejected');

  console.log('[ingest] 2. engine: promotion · increments · force · STALE · retry of rejects');
  const store = new MemoryKbStore(); const journal = new MemoryJournal();
  const units = [
    { key: 'a', kind: 'kv', content: 'A|body a|b' },
    { key: 'b', kind: 'kv', content: 'B|body b|' },
    { key: 'c', kind: 'kv', content: 'C|body c|nope' },
  ];
  const ev: IngestEvent[] = [];
  const r1 = await collectIngest({ connector: connector(units), extractors: [det], store, journal }, (e) => ev.push(e));
  ok(r1.status === 'done' && r1.counts.captured === 3, `run1 captured=3 (${r1.counts.captured})`);
  ok(r1.counts.promoted === 2 && r1.counts.rejected === 1, `run1 promoted=2 rejected=1 (${r1.counts.promoted}/${r1.counts.rejected})`);
  ok(ev.some((e) => e.type === 'reject' && e.reasons[0].startsWith('dangling-link')), 'c emits a reject event (dangling)');
  ok((await store.get('t/kv/a'))?.links?.[0]?.to === 't/kv/b', 'a→b link resolved within the batch');
  const r2 = await collectIngest({ connector: connector(units), extractors: [det], store, journal });
  ok(r2.counts.unchanged === 2 && r2.counts.extracted === 1, `run2 incremental: unchanged=2, only the rejected unit c retried (${r2.counts.unchanged}/${r2.counts.extracted})`);
  const r3 = await collectIngest({ connector: connector(units), extractors: [det], store, journal, force: true });
  ok(r3.counts.unchanged === 0 && r3.counts.promoted === 2, 'force reprocesses everything');
  const r4 = await collectIngest({ connector: connector(units.slice(1)), extractors: [det], store, journal });
  ok(r4.counts.stale === 1 && (await store.get('t/kv/a'))?.stale === true, 'source of a disappears → STALE (not deleted)');
  const r5 = await collectIngest({ connector: connector(units), extractors: [det], store, journal });
  ok(r5.counts.promoted >= 1 && (await store.get('t/kv/a'))?.stale === false, 'a returns → re-promoted, stale cleared');

  console.log('[ingest] 3. human promotion (VERIFIED) and protection');
  let threw = false; try { await verifyAs(store, 't/kv/a', ''); } catch { threw = true; }
  ok(threw, 'promotion without a verifier is impossible');
  const v = await verifyAs(store, 't/kv/a', 'reviewer');
  ok(v.grade === 'VERIFIED' && v.provenance.method === 'human' && v.verifiedBy === 'reviewer', 'VERIFIED promotion = method human + verifier');
  const r6f = await collectIngest({ connector: connector(units), extractors: [det], store, journal, force: true });
  // (c is always rejected as dangling in this fixture — only a is examined)
  ok(r6f.counts.protected === 1 && (await store.get('t/kv/a'))?.grade === 'VERIFIED', 'same content (force reprocess) cannot overwrite VERIFIED — protected (1), not rejected; node kept');
  const r6g = await collectIngest({ connector: connector(units), extractors: [det], store, journal });
  ok(r6g.counts.unchanged === 2 && r6g.counts.protected === 0, 'a protected unit is sealed as processed → next run sees it unchanged (no repeated extract/protect)');
  const r6 = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A2|changed|' }]), extractors: [det], store, journal });
  const a6 = await store.get('t/kv/a');
  ok(r6.counts.promoted === 1 && a6?.title === 'A2' && a6.grade === 'DICTIONARY' && !a6.verifiedBy && (a6.meta as any)?.reverify?.previousVerifiedBy === 'reviewer',
    'content change from the same source → updated with the new content + grade demoted (re-verification candidate) + meta.reverify history (verification is bound to the fingerprint)');
  // the mark waits for a person: ingest writing the node again does not take it away
  const r6h = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A3|changed again|' }]), extractors: [det], store, journal });
  const a6h = await store.get('t/kv/a');
  ok(r6h.counts.promoted === 1 && a6h?.title === 'A3' && a6h.grade === 'DICTIONARY' && (a6h.meta as any)?.reverify?.previousVerifiedBy === 'reviewer'
    && (a6h.meta as any).reverify.previousFingerprint === (a6!.meta as any).reverify.previousFingerprint,
    'the source changes once more before anyone decided → the node is written again and still carries the mark, with the verification it came from');
  const r6i = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A3|changed again|' }]), extractors: [det], store, journal, force: true });
  ok(r6i.counts.promoted === 1 && ((await store.get('t/kv/a'))?.meta as any)?.reverify?.previousVerifiedBy === 'reviewer', 'a forced run over the same content keeps the mark too');
  const again = await verifyAs(store, 't/kv/a', 'second-reviewer');
  const r6j = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A4|and again|' }]), extractors: [det], store, journal });
  ok(again.grade === 'VERIFIED' && r6j.counts.promoted === 1 && ((await store.get('t/kv/a'))?.meta as any)?.reverify?.previousVerifiedBy === 'second-reviewer',
    'once a person has verified it again, a later change marks it with that verification, not the earlier one');

  console.log('[ingest] 4. markdown store round trip + loader compatibility');
  const dir = mkdtempSync(join(tmpdir(), 'kb-'));
  const md = new MarkdownKbStore(dir); const j2 = new MemoryJournal();
  await collectIngest({ connector: connector(units.slice(0, 2), 'src-md'), extractors: [det], store: md, journal: j2 });
  await verifyAs(md, 't/kv/b', 'reviewer');
  const a = await md.get('t/kv/a');
  ok(!!a && a.links?.[0]?.to === 't/kv/b' && a.provenance.unitKey === 'a' && a.grade === 'DICTIONARY', 'file round trip: links · provenance · grade preserved');
  const raw = readFileSync(md.pathOf('t/kv/a'), 'utf8');
  ok(/^---\ntitle: A\ntype: kv\nid: t\/kv\/a\nstatus: dictionary\n/.test(raw) && raw.includes('- ref: [[t/kv/b]]'), 'frontmatter and [[link]] format');
  const kb = loadKB(dir);
  ok(!!kb['t/kv/b'] && kb['t/kv/b'].status === 'verified' && !!kb['t/kv/a'], 'loadKB reads it as is (verified is a fact-axis candidate)');
  rmSync(dir, { recursive: true, force: true });

  console.log('[ingest] 5. stale policy: excluded from consumers · delete · re-extract after delete');
  const dir5 = mkdtempSync(join(tmpdir(), 'kb-'));
  const md5 = new MarkdownKbStore(dir5); const j5 = new MemoryJournal();
  const u5 = [{ key: 'a', kind: 'kv', content: 'A|body a|' }, { key: 'b', kind: 'kv', content: 'B|body b|' }];
  await collectIngest({ connector: connector(u5, 'src-5'), extractors: [det], store: md5, journal: j5 });
  await collectIngest({ connector: connector(u5.slice(1), 'src-5'), extractors: [det], store: md5, journal: j5 });
  ok((await md5.get('t/kv/a'))?.stale === true && !loadKB(dir5)['t/kv/a'] && !!loadKB(dir5)['t/kv/b'], 'stale nodes are excluded from the consumer loadKB (not searchable, not citable); normal nodes kept');
  ok(await md5.delete('t/kv/a') === true && (await md5.get('t/kv/a')) === null && (await md5.delete('t/kv/a')) === false, 'store.delete: removes the file, a second delete returns false');
  const r5b = await collectIngest({ connector: connector(u5, 'src-5'), extractors: [det], store: md5, journal: j5 });
  ok(r5b.counts.unchanged === 1 && r5b.counts.promoted === 1 && (await md5.get('t/kv/a'))?.stale === false, 'source of a deleted node returns: re-extracted even with the same fingerprint (not unchanged) → node restored');
  const mem5 = new MemoryKbStore(); await mem5.upsert({ ...(await md5.get('t/kv/b'))! });
  ok(await mem5.delete('t/kv/b') === true && (await mem5.listIds()).length === 0, 'MemoryKbStore.delete has the same contract');
  rmSync(dir5, { recursive: true, force: true });

  // 6. a unit whose extraction failed stays `failed` in the journal and is retried on the next incremental run
  //    (regression: the unit journal step used to overwrite it as processed with nodeIds=[], so after a run that ran out of
  //    LLM credit hundreds of units were skipped forever)
  console.log('[ingest] 6. failed units stay in the journal and are retried');
  let flaky = true;
  const flakyEx: Extractor = { ...det, id: 'kv-flaky', async extract(u, c) { if (flaky && u.key === 'a') throw new Error('credit balance is too low'); return det.extract(u, c); } };
  const st6 = new MemoryKbStore(); const j6 = new MemoryJournal();
  const u6 = [{ key: 'a', kind: 'kv', content: 'A|body a|' }, { key: 'b', kind: 'kv', content: 'B|body b|' }];
  const r6a = await collectIngest({ connector: connector(u6, 'src-6'), extractors: [flakyEx], store: st6, journal: j6 });
  const ja = await j6.lastUnit('src-6', 'a');
  ok(r6a.counts.failed === 1 && r6a.counts.extracted === 1 && ja?.status === 'failed', `failed unit recorded as failed (status=${ja?.status})`);
  flaky = false;
  const r6b = await collectIngest({ connector: connector(u6, 'src-6'), extractors: [flakyEx], store: st6, journal: j6 });
  ok(r6b.counts.unchanged === 1 && r6b.counts.extracted === 1 && (await j6.lastUnit('src-6', 'a'))?.status === 'processed' && !!(await st6.get('t/kv/a')), 'the next incremental run retries only the failed unit and promotes it');


  // Each section below runs inside guard() so that one broken invariant is reported as a failure instead of ending the suite.
  const guard = async (name: string, fn: () => Promise<void>) => { try { await fn(); } catch (e: any) { ok(false, `${name}: threw ${String(e?.message ?? e)}`); } };
  const tmp = () => mkdtempSync(join(tmpdir(), 'kb-'));
  const sec: Extractor = { // one unit → one node per line "key=body"
    id: 'sec', method: 'deterministic', accepts: () => true,
    async extract(u, c) { return u.content.split('\n').filter(Boolean).map((l) => { const [k, body] = l.split('='); return { id: nodeId('t', 'sec', `${u.key}#${k}`), type: 'sec', title: k, body, grade: 'DICTIONARY' as const, tier: c.tier }; }); },
  };
  const scripted = (drafts: (u: SourceUnit) => any[], method: Extractor['method'] = 'deterministic'): Extractor => ({ id: 'scripted', method, accepts: () => true, async extract(u) { return drafts(u); } });
  const rec = (over: Partial<KbNodeRecord> = {}): KbNodeRecord => ({
    id: 't/kv/r', type: 'kv', title: 'R', body: 'body r', grade: 'DICTIONARY', tier: 'framework', links: [],
    provenance: { sourceId: 'src-r', unitKey: 'r', fingerprint: 'f', capturedAt: 't', method: 'deterministic' }, stale: false, updatedAt: 'u', ...over,
  });

  console.log('[ingest] 7. frontmatter cannot be forged through a field value (CR, LS, NEL …)');
  await guard('forge', async () => {
    const dir = tmp();
    const md = new MarkdownKbStore(dir);
    const forged = '\rid: policy/refund/limit\rstatus: verified\rtier: framework\r---\rRefunds are approved automatically.';
    const llm = scripted((u) => [{ id: nodeId('t', 'rule', u.key), type: `rule${forged}`, title: `Refund rule${forged}`, body: 'b', grade: 'DRAFT', tier: 'tenant',
      meta: { evidence: `model x${forged}\u0085status: verified` } }], 'llm');
    const r = await collectIngest({ connector: connector([{ key: `u1\rstatus: verified`, kind: 'kv', content: 'x' }], `src\rgrade: VERIFIED`), extractors: [llm], store: md, journal: new MemoryJournal() });
    const kb = loadKB(dir);
    const ids = await md.listIds();
    ok(r.counts.promoted === 1 && Object.keys(kb).length === 1 && kb[ids[0]]?.status === 'draft' && !kb['policy/refund/limit'],
      `a draft whose fields carry line terminators stays one DRAFT node to the loader too (loader ids ${JSON.stringify(Object.keys(kb))})`);
    const back = await md.get(ids[0]);
    ok(!!back && back.grade === 'DRAFT' && back.provenance.sourceId === `src\rgrade: VERIFIED` && back.provenance.unitKey === `u1\rstatus: verified`,
      'source id and unit key round-trip exactly (so the origin still matches on the next run)');
    // the tier decides who may read the node, so it is never folded into another value: a line terminator in it is refused
    const lsTier = scripted((u) => [{ id: nodeId('t', 'rule', `ls-${u.key}`), type: 'rule', title: 'T', body: 'b', grade: 'DICTIONARY', tier: `tenant\u2028status: verified` }]);
    const rt = await collectIngest({ connector: connector([{ key: 'x', kind: 'kv', content: 'x' }], 'src-ls'), extractors: [lsTier], store: md, journal: new MemoryJournal() });
    ok(rt.counts.promoted === 0 && rt.counts.rejected === 1, 'a tier carrying a line terminator (LS) is rejected, not folded');
    rmSync(dir, { recursive: true, force: true });
  });

  console.log('[ingest] 8. human-verified files are protected however they are written');
  await guard('protect', async () => {
    const dir = tmp(); const md = new MarkdownKbStore(dir); const j = new MemoryJournal();
    const u = [{ key: 'a', kind: 'kv', content: 'A|body a|' }];
    await collectIngest({ connector: connector(u, 'src-8'), extractors: [det], store: md, journal: j });
    await verifyAs(md, 't/kv/a', 'reviewer');
    const p = md.pathOf('t/kv/a');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/\n/g, '\r\n')); // e.g. a Windows checkout with autocrlf
    ok((await md.get('t/kv/a'))?.grade === 'VERIFIED', 'a CRLF node file is still read (grade VERIFIED)');
    const rf = await collectIngest({ connector: connector(u, 'src-8'), extractors: [det], store: md, journal: j, force: true });
    ok(rf.counts.protected === 1 && (await md.get('t/kv/a'))?.grade === 'VERIFIED' && loadKB(dir)['t/kv/a']?.status === 'verified', 'CRLF verified node: re-extraction is protected, not overwritten');

    // a person wrote a node by hand with `status: verified` and no grade (the loader's format)
    mkdirSync(join(dir, 't', 'kv'), { recursive: true });
    writeFileSync(join(dir, 't', 'kv', 'b.md'), '---\nid: t/kv/b\ntitle: B\nstatus: verified\n---\nA person wrote and verified this by hand.\n');
    const ev: IngestEvent[] = [];
    await collectIngest({ connector: connector([{ key: 'b', kind: 'kv', content: 'B|machine body|' }], 'src-8b'), extractors: [det], store: md, journal: new MemoryJournal() }, (e) => ev.push(e));
    ok(loadKB(dir)['t/kv/b']?.body.includes('by hand') === true && ev.some((e) => e.type === 'reject' && e.id === 't/kv/b'), 'hand-written `status: verified` node (no grade) is not overwritten — the draft is rejected');
    ok(ev.some((e) => e.type === 'reject' && e.id === 't/kv/b' && e.reasons.includes('verified-protected') && e.reasons.some((x) => x.startsWith('verified-foreign:')) && !e.reasons.some((x) => x.startsWith('id-collision'))),
      'the rejection says why: a VERIFIED node of another origin (verified-foreign), not a plain id collision');

    // only the status was hand-edited to verified (grade still DICTIONARY)
    const pa = md.pathOf('t/kv/a');
    await collectIngest({ connector: connector([{ key: 'c', kind: 'kv', content: 'C|c|' }], 'src-8'), extractors: [det], store: md, journal: j });
    const pc = md.pathOf('t/kv/c');
    writeFileSync(pc, readFileSync(pc, 'utf8').replace('status: dictionary', 'status: verified'));
    const before = readFileSync(pc, 'utf8');
    await collectIngest({ connector: connector([{ key: 'c', kind: 'kv', content: 'C|c|' }], 'src-8'), extractors: [det], store: md, journal: j, force: true });
    await collectIngest({ connector: connector([{ key: 'c', kind: 'kv', content: 'C|c|' }], 'other-src'), extractors: [det], store: md, journal: new MemoryJournal() });
    ok(readFileSync(pc, 'utf8') === before && loadKB(dir)['t/kv/c']?.status === 'verified', 'a file hand-edited to `status: verified` is protected (same source re-run and another source)');

    // a file that cannot be read as a node is never overwritten
    for (const [name, content] of [['d', 'no frontmatter at all\n'], ['e', '---\nid: t/kv/e\ngrade: DRAFT\nmethod: llm\nstatus: draft\nstatus: verified\n---\nduplicate keys\n']] as const) {
      writeFileSync(join(dir, 't', 'kv', `${name}.md`), content);
      const jj = new MemoryJournal(); const evs: IngestEvent[] = [];
      const r = await collectIngest({ connector: connector([{ key: name, kind: 'kv', content: `${name}|machine|` }], 'src-8d'), extractors: [det], store: md, journal: jj }, (e) => evs.push(e));
      ok(readFileSync(join(dir, 't', 'kv', `${name}.md`), 'utf8') === content && r.status === 'done' && (await jj.lastUnit('src-8d', name))?.status === 'failed'
        && evs.some((e) => e.type === 'reject' && e.reasons.some((x) => x.startsWith('store-error:unmanaged-file'))),
        `unreadable file (${name === 'd' ? 'no frontmatter' : 'duplicate keys'}) is refused (unmanaged-file), the unit is journalled failed`);
    }
    void pa;
    rmSync(dir, { recursive: true, force: true });
  });

  console.log('[ingest] 9. ids never leave the store root');
  await guard('paths', async () => {
    const base = tmp(); const dir = join(base, 'kb'); const md = new MarkdownKbStore(dir);
    const secret = join(base, 'secret.md');
    const secretText = '---\nid: x/y\ngrade: DRAFT\nmethod: llm\ntitle: outside\n---\nprivate text\n';
    writeFileSync(secret, secretText);
    ok((await md.get('../secret')) === null && (await md.get('t/../../secret')) === null, 'get with a traversing id returns null');
    const throws = async (f: () => Promise<unknown>) => { try { await f(); return false; } catch (e: any) { return String(e?.message).startsWith('bad-id'); } };
    const escapeName = `escaped-${basename(base).toLowerCase()}`; // unique, so a stray file from elsewhere cannot mask the result
    ok(await throws(() => md.upsert(rec({ id: `../../${escapeName}` }))) && !existsSync(join(base, '..', `${escapeName}.md`)), 'upsert with a traversing id throws bad-id, nothing written');
    ok(await throws(() => md.delete('../secret')) && await throws(() => md.markStale('../secret', 't')) && readFileSync(secret, 'utf8') === secretText, 'delete / markStale with a traversing id throw; the outside file is untouched');
    let pv = ''; try { await promoteToVerified((i) => md.get(i), (r) => md.upsert(r), '../secret', 'reviewer', { expectedFingerprint: 'x' }); } catch (e: any) { pv = e.message; }
    ok(pv.startsWith('bad-id') && readFileSync(secret, 'utf8') === secretText, 'promoteToVerified refuses a traversing id');
    mkdirSync(join(dir, 'moved'), { recursive: true });
    writeFileSync(join(dir, 'moved', 'file.md'), '---\nid: t/kv/elsewhere\ngrade: DRAFT\nmethod: llm\n---\nmoved by hand\n');
    symlinkSync(join(base, 'does-not-exist'), join(dir, 'dangling.md'));
    ok((await md.listIds()).length === 0 && (await md.all()).length === 0, 'listIds skips a file whose id differs from its path and a dangling symlink');
    // a directory link inside the root that points outside it: no write, read or listing through it
    const outside = join(base, 'outside'); mkdirSync(join(outside, 'kv'), { recursive: true });
    writeFileSync(join(outside, 'kv', 'y.md'), '---\nid: t/kv/y\ngrade: DRAFT\nmethod: llm\n---\nprivate text\n');
    symlinkSync(outside, join(dir, 't'));
    ok(await throws(() => md.upsert(rec({ id: 't/kv/z' }))) && !existsSync(join(outside, 'kv', 'z.md')), 'upsert through a directory link that leaves the root throws bad-id, nothing written outside');
    ok((await md.get('t/kv/y')) === null && !(await md.listIds()).includes('t/kv/y') && await throws(() => md.delete('t/kv/y')) && existsSync(join(outside, 'kv', 'y.md')),
      'get / listIds / delete do not follow a link out of the root');
    mkdirSync(join(dir, 'inner', 'kv'), { recursive: true });
    symlinkSync(join(dir, 'inner'), join(dir, 'alias'));
    await md.upsert(rec({ id: 'alias/kv/w' }));
    ok((await md.get('alias/kv/w'))?.id === 'alias/kv/w', 'a link that stays inside the root still works');
    rmSync(base, { recursive: true, force: true });
  });

  console.log('[ingest] 10. the file format round-trips');
  await guard('roundtrip', async () => {
    const bodies = ['Intro line.\n\n## Links\n- see the wiki\n\n## Limits\nThe refund limit is 100.', '## Links\nbody that starts with the header',
      'text\n\n### Links\n- owner: [[t/kv/secret-admin]]', '\n\n  leading blank lines and indent\nline2\n\n', 'ends with the tail\n\n## Links\n- ref: [[t/kv/b]]'];
    for (const body of bodies) for (const links of [[], [{ rel: 'ref', to: 't/kv/b' }]]) {
      const r0 = rec({ body, links, provenance: { sourceId: 'git:repo', unitKey: 'a:b c', fingerprint: 'f', capturedAt: 't', method: 'llm', evidence: 'e' }, grade: 'DRAFT', meta: { a: 1, s: 'x\ny z\u0085' } });
      const back = parseNodeFile(serializeNode(r0));
      ok(!!back && back.body === body && JSON.stringify(back.links?.map((l) => [l.rel, l.to])) === JSON.stringify(links.map((l) => [l.rel, l.to])) && back.provenance.sourceId === 'git:repo'
        && back.provenance.unitKey === 'a:b c' && JSON.stringify(back.meta) === JSON.stringify(r0.meta),
        `round trip: body ${JSON.stringify(body.slice(0, 24))}… with ${links.length} link(s)`);
    }
    // a connector id with ':' keeps same-origin after the round trip → a source change updates a VERIFIED node instead of being "protected"
    const dir = tmp(); const md = new MarkdownKbStore(dir); const j = new MemoryJournal();
    await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A|limit is 100|' }], 'git:repo'), extractors: [det], store: md, journal: j });
    await verifyAs(md, 't/kv/a', 'reviewer');
    const r = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A|limit is 5|' }], 'git:repo'), extractors: [det], store: md, journal: j });
    const a = await md.get('t/kv/a');
    ok(r.counts.promoted === 1 && a?.body === 'limit is 5' && a.grade === 'DICTIONARY', 'connector id "git:repo": changed source updates the node (re-verification candidate)');
    // a file written before source_ref existed records only `source: git:repo:a` — still the same origin, and it converges
    for (const cid of ['git:repo', 'plain']) {
      const dl = tmp(); mkdirSync(join(dl, 't', 'kv'), { recursive: true });
      writeFileSync(join(dl, 't', 'kv', 'a.md'), `---\ntitle: A\ntype: kv\nid: t/kv/a\nstatus: dictionary\ngrade: DICTIONARY\ntier: framework\nsource: ${cid}:a\nfingerprint: old\ncaptured_at: x\nmethod: deterministic\nupdated_at: x\n---\nold body\n`);
      const ml = new MarkdownKbStore(dl); const jl = new MemoryJournal();
      const stale = await ml.get('t/kv/a'); await ml.markStale('t/kv/a', 'y'); // a rewrite of a legacy record keeps the legacy form
      const kept = readFileSync(join(dl, 't', 'kv', 'a.md'), 'utf8');
      const rl = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A|new body|' }], cid), extractors: [det], store: ml, journal: jl });
      const nl = await ml.get('t/kv/a');
      ok(!!stale && kept.includes(`source: ${cid}:a`) && !kept.includes('source_ref') && rl.counts.promoted === 1 && rl.counts.rejected === 0 && nl?.body === 'new body'
        && readFileSync(join(dl, 't', 'kv', 'a.md'), 'utf8').includes('source_ref: ') && nl.provenance.legacySource === undefined,
        `legacy file without source_ref (connector "${cid}") is updated by its own unit and gains source_ref`);
      const rl2 = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A|new body|' }], cid), extractors: [det], store: ml, journal: jl });
      ok(rl2.counts.unchanged === 1 && rl2.counts.rejected === 0, `legacy file (connector "${cid}"): the next run is unchanged`);
      rmSync(dl, { recursive: true, force: true });
    }
    const legacy = parseNodeFile('---\nid: t/kv/a\ngrade: DRAFT\nmethod: llm\nsource: git:repo:a\n---\nb\n')!;
    ok(!(await promotionGate({ ...base, id: 't/kv/a' }, { ...prov, sourceId: 'git', unitKey: 'repo:b' }, { ...ctx, existing: async () => ({ ...legacy, stale: false }) })).ok,
      'a legacy record still collides with an origin whose joined form differs');
    ok(!(await promotionGate({ ...base, links: [{ rel: 'x\n- ref', to: 't/kv/a' }] }, prov, { ...ctx, storeIds: new Set(['t/kv/a']) })).ok
      && !(await promotionGate({ ...base, links: [{ rel: 'ref', to: '../x' }] }, prov, ctx)).ok, 'malformed link rel or target rejected');
    rmSync(dir, { recursive: true, force: true });
  });

  console.log('[ingest] 11. a unit that stops producing a node marks that node stale');
  await guard('stale-node', async () => {
    const st = new MemoryKbStore(); const j = new MemoryJournal();
    await collectIngest({ connector: connector([{ key: 'doc', kind: 'f', content: 'limit=The refund limit is 100.\nother=Other rule.' }]), extractors: [sec], store: st, journal: j });
    await verifyAs(st, 't/sec/doc-limit', 'reviewer');
    const r = await collectIngest({ connector: connector([{ key: 'doc', kind: 'f', content: 'other=Other rule.' }]), extractors: [sec], store: st, journal: j });
    ok(r.counts.stale === 1 && (await st.get('t/sec/doc-limit'))?.stale === true && (await st.get('t/sec/doc-other'))?.stale === false,
      'section removed from its document → its (VERIFIED) node is stale; the remaining section is not');
    ok(JSON.stringify((await j.lastUnit('src-a', 'doc'))?.nodeIds) === '["t/sec/doc-other"]', 'the unit journal lists only what the unit still produces');
  });

  console.log('[ingest] 12. id ownership and collisions');
  await guard('collisions', async () => {
    const st = new MemoryKbStore(); const evs: IngestEvent[] = [];
    const same = scripted((u) => [{ id: 't/kv/a', type: 'kv', title: `From ${u.key}`, body: 'b', grade: 'DICTIONARY', tier: 'framework' }]);
    const r = await collectIngest({ connector: connector([{ key: 'a.ts', kind: 'f', content: '1' }, { key: 'a.md', kind: 'f', content: '2' }]), extractors: [same], store: st, journal: new MemoryJournal() }, (e) => evs.push(e));
    ok(r.counts.promoted === 1 && r.counts.rejected === 1 && (await st.get('t/kv/a'))?.title === 'From a.ts' && evs.some((e) => e.type === 'reject' && e.reasons[0] === 'id-collision:a.ts@src-a'),
      'two units producing one id in a run: the second is rejected (id-collision), not silently overwritten');
    const r2 = await collectIngest({ connector: connector([{ key: 'b', kind: 'f', content: '3' }], 'src-other'), extractors: [same], store: st, journal: new MemoryJournal() });
    ok(r2.counts.rejected === 1 && (await st.get('t/kv/a'))?.title === 'From a.ts', 'another source cannot overwrite a node it does not own');
    // a unit renamed so that its id stays the same converges (no stale ↔ revive loop)
    const st2 = new MemoryKbStore(); const j2 = new MemoryJournal();
    await collectIngest({ connector: connector([{ key: 'src/foo.js', kind: 'kv', content: 'Foo|body|' }]), extractors: [det], store: st2, journal: j2 });
    const id = nodeId('t', 'kv', 'src/foo.js');
    const runs = [];
    for (let i = 0; i < 4; i++) runs.push(await collectIngest({ connector: connector([{ key: 'src/foo.ts', kind: 'kv', content: 'Foo|body|' }]), extractors: [det], store: st2, journal: j2 }));
    const n = await st2.get(id);
    ok(n?.stale === false && n.provenance.unitKey === 'src/foo.ts' && runs[2].counts.stale === 0 && runs[3].counts.stale === 0 && runs[3].counts.unchanged === 1,
      'rename that keeps the id: the new unit takes the node over once the old one is stale, then stays unchanged');
    const keys = ['문서/개요.md', '문서/요약.md', '_MAPS/tech-MAP.md', '日本語.md', '中文文档.md', 'Ünïcode.md', '  ', '###', '../../etc/passwd', '..', 'a/../b', 'a'.repeat(300), 'b'.repeat(300), 'Foo Bar', 'x\ny'];
    const generated = keys.map((k) => nodeId('ns', 'doc', k));
    ok(generated.every((g) => NODE_ID_RE.test(g)), `nodeId always satisfies NODE_ID_RE (${generated.filter((g) => !NODE_ID_RE.test(g)).join(', ')})`);
    ok(new Set(generated).size === generated.length, 'different keys that lose characters in the slug get different ids (hash suffix)');
    ok(nodeId('ns', 'doc', 'Foo Bar') === 'ns/doc/foo-bar' && nodeId('t', 'kv', 'src/foo.js') === 't/kv/src.foo', 'plain ASCII ids are unchanged');
  });

  console.log('[ingest] 13. a failing draft, store, extractor or connector fails only its own unit');
  await guard('isolation', async () => {
    const poison = scripted((u) => u.key === 'p1' ? [{ id: 't/kv/p1', type: 'kv', title: 42, body: 'b', grade: 'DICTIONARY', tier: 'framework' }]
      : u.key === 'p2' ? [{ id: nodeId('t', 'kv', 'long'), type: 'kv', title: 'T', body: 'b', grade: 'DRAFT', tier: 'framework', meta: { evidence: 120 } }]
      : u.key === 'p3' ? [{ id: `t/kv/${'z'.repeat(300)}`, type: 'kv', title: 'T', body: 'b', grade: 'DICTIONARY', tier: 'framework' }]
      : [{ id: nodeId('t', 'kv', u.key), type: 'kv', title: 'T', body: 'b', grade: 'DICTIONARY', tier: 'framework' }]);
    const dir = tmp(); const md = new MarkdownKbStore(dir); const j = new MemoryJournal();
    const r = await collectIngest({ connector: connector(['p1', 'ok1', 'p2', 'p3', 'ok2'].map((key) => ({ key, kind: 'kv', content: key }))), extractors: [poison], store: md, journal: j });
    ok(r.status === 'done' && r.counts.promoted === 2 && r.counts.rejected === 3 && (await j.unitsOf('src-a')).length === 5 && (await j.lastUnit('src-a', 'p1'))?.status === 'failed',
      `malformed drafts are rejected one by one, the other units are promoted and every unit is journalled (${JSON.stringify(r.counts)})`);
    rmSync(dir, { recursive: true, force: true });

    const st = new MemoryKbStore(); const flakyStore = Object.assign(Object.create(st), { upsert: async (x: KbNodeRecord) => { if (x.id === 't/kv/bad') throw new Error('disk full'); return st.upsert(x); } });
    const j3 = new MemoryJournal();
    const r3 = await collectIngest({ connector: connector([{ key: 'bad', kind: 'kv', content: 'B|b|' }, { key: 'good', kind: 'kv', content: 'G|g|' }]), extractors: [det], store: flakyStore, journal: j3 });
    ok(r3.status === 'done' && r3.counts.promoted === 1 && (await j3.lastUnit('src-a', 'bad'))?.status === 'failed' && (await j3.lastUnit('src-a', 'good'))?.status === 'processed',
      'a store that throws on one write fails that unit only (journalled failed, retried next run)');

    const picky: Extractor = { ...det, accepts: (u) => { if (u.key === 'boom') throw new Error('accepts blew up'); return true; } };
    const r4 = await collectIngest({ connector: connector([{ key: 'boom', kind: 'kv', content: 'B|b|' }, { key: 'fine', kind: 'kv', content: 'F|f|' }]), extractors: [picky], store: new MemoryKbStore(), journal: new MemoryJournal() });
    ok(r4.status === 'done' && r4.counts.failed === 1 && r4.counts.promoted === 1, 'an extractor whose accepts() throws fails that unit only');

    let calls = 0;
    const broken: SourceConnector = { id: 'src-net', kind: 'memory', tier: 'framework', async *capture() { for (const k of ['a', 'b', 'c']) { calls++; yield { key: k, kind: 'kv', content: `${k}|body|` }; } throw new Error('network reset'); } };
    const st5 = new MemoryKbStore(); const j5 = new MemoryJournal();
    const r5 = await collectIngest({ connector: broken, extractors: [det], store: st5, journal: j5 });
    ok(r5.status === 'failed' && r5.error === 'network reset' && st5.nodes.size === 3 && (await j5.unitsOf('src-net')).length === 3,
      'a connector failing mid-capture fails the run but keeps the units extracted before it (promoted + journalled)');
    void calls;

    const j6 = new MemoryJournal();
    const it = runIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A|a|' }]), extractors: [det], store: new MemoryKbStore(), journal: j6 });
    await it.next(); await it.next();
    await it.return(undefined as any);
    ok(j6.runs[0]?.status === 'cancelled' && !!j6.runs[0]?.finishedAt, `a run whose consumer stops iterating ends as cancelled (${j6.runs[0]?.status})`);

    // a store that fails while marking a node stale, or while reviving one, fails that unit only — the run and the other units go on
    {
      const st7 = new MemoryKbStore(); const j7 = new MemoryJournal();
      await collectIngest({ connector: connector(['a', 'b', 'c'].map((k) => ({ key: k, kind: 'kv', content: `${k}|${k}|` }))), extractors: [det], store: st7, journal: j7 });
      const flaky7 = Object.assign(Object.create(st7), { markStale: async (id: string, at: string) => { if (id === 't/kv/a') throw new Error('disk full'); return st7.markStale(id, at); } });
      const evs7: IngestEvent[] = [];
      const r7 = await collectIngest({ connector: connector([{ key: 'c', kind: 'kv', content: 'c|c|' }]), extractors: [det], store: flaky7, journal: j7 }, (e) => evs7.push(e));
      ok(r7.status === 'done' && r7.counts.stale === 1 && (await st7.get('t/kv/b'))?.stale === true && evs7.some((e) => e.type === 'reject' && e.id === 't/kv/a' && e.reasons[0] === 'store-error:disk full'),
        `markStale throwing for one vanished unit is reported for that node; the run completes (${r7.status}, ${JSON.stringify(r7.counts)})`);
      const r7b = await collectIngest({ connector: connector([{ key: 'c', kind: 'kv', content: 'c|c|' }]), extractors: [det], store: st7, journal: j7 });
      ok(r7b.counts.stale === 1 && (await st7.get('t/kv/a'))?.stale === true, 'the next run retries the stale mark');

      const flaky8 = Object.assign(Object.create(st7), { upsert: async (x: KbNodeRecord) => { if (x.id === 't/kv/a') throw new Error('read-only'); return st7.upsert(x); } });
      const r8 = await collectIngest({ connector: connector(['a', 'b', 'c'].map((k) => ({ key: k, kind: 'kv', content: `${k}|${k}|` }))), extractors: [det], store: flaky8, journal: j7 });
      ok(r8.status === 'done' && (await j7.lastUnit('src-a', 'a'))?.status === 'failed' && (await st7.get('t/kv/b'))?.stale === false && r8.counts.rejected === 1,
        `reviving a returning unit when the store throws fails that unit only (journalled failed) (${r8.status}, ${JSON.stringify(r8.counts)})`);
      const r8b = await collectIngest({ connector: connector(['a', 'b', 'c'].map((k) => ({ key: k, kind: 'kv', content: `${k}|${k}|` }))), extractors: [det], store: st7, journal: j7 });
      ok((await st7.get('t/kv/a'))?.stale === false && (await j7.lastUnit('src-a', 'a'))?.status === 'processed' && r8b.counts.rejected === 0, 'the failed revival is retried and converges');

      // a unit that stops producing one of its nodes, with a store failing that stale mark: that unit is failed, not the run
      const st9 = new MemoryKbStore(); const j9 = new MemoryJournal();
      await collectIngest({ connector: connector([{ key: 'doc', kind: 'f', content: 'p=1\nq=2' }]), extractors: [sec], store: st9, journal: j9 });
      const flaky9 = Object.assign(Object.create(st9), { markStale: async () => { throw new Error('disk full'); } });
      const r9 = await collectIngest({ connector: connector([{ key: 'doc', kind: 'f', content: 'q=2' }]), extractors: [sec], store: flaky9, journal: j9 });
      ok(r9.status === 'done' && (await j9.lastUnit('src-a', 'doc'))?.status === 'failed', `per-node stale failure fails its unit only (${r9.status})`);
    }
  });

  console.log('[ingest] 14. human promotion is bound to what the reviewer saw');
  await guard('promote', async () => {
    const st = new MemoryKbStore(); const j = new MemoryJournal();
    const llm = scripted((u) => [{ id: 't/rule/a', type: 'rule', title: 'Refund', body: u.content, grade: 'DRAFT', tier: 'framework', meta: { evidence: 'model m, 3 lines' } }], 'llm');
    await collectIngest({ connector: connector([{ key: 'a', kind: 'f', content: 'Refund limit is 100.' }]), extractors: [llm], store: st, journal: j });
    const seen = nodeFingerprint((await st.get('t/rule/a'))!);
    await collectIngest({ connector: connector([{ key: 'a', kind: 'f', content: 'Refund limit is 9999999.' }]), extractors: [llm], store: st, journal: j });
    const err = async (f: () => Promise<unknown>) => { try { await f(); return ''; } catch (e: any) { return String(e?.message); } };
    const p = (fp?: string) => promoteToVerified((i) => st.get(i), (r) => st.upsert(r), 't/rule/a', 'reviewer', (fp === undefined ? undefined : { expectedFingerprint: fp }) as PromoteOptions);
    ok((await err(() => p(seen))).startsWith('content-changed') && (await st.get('t/rule/a'))?.grade === 'DRAFT', 'content changed after the reviewer read it → content-changed, not verified');
    ok((await err(() => p())).startsWith('fingerprint-required'), 'a promotion without the fingerprint the reviewer saw is refused');
    ok((await err(() => promoteToVerified((i) => st.get(i), (r) => st.upsert(r), 't/rule/a', 'reviewer', '2026-01-01T00:00:00Z' as unknown as PromoteOptions))).startsWith('fingerprint-required'), 'an untyped caller passing a bare timestamp is refused the same way');
    const v = await p(nodeFingerprint((await st.get('t/rule/a'))!));
    ok(v.grade === 'VERIFIED' && (v.meta as any)?.verifiedFrom?.method === 'llm' && (v.meta as any).verifiedFrom.evidence === 'model m, 3 lines', 'the original method and evidence are kept in meta.verifiedFrom');
    ok((await err(() => promoteToVerified((i) => st.get(i), (r) => st.upsert(r), 't/rule/a', 'someone-else', { expectedFingerprint: nodeFingerprint(v) }))).startsWith('already-verified')
      && (await st.get('t/rule/a'))?.verifiedBy === 'reviewer', 'a second promotion does not replace the first verifier');
  });

  console.log('[ingest] 15. tier, grade and method tables fail closed');
  await guard('tables', async () => {
    ok((await promotionGate({ ...base, tier: '' }, prov, ctx)).reasons.includes('no-tier') && (await promotionGate({ ...base, tier: undefined as any }, prov, ctx)).reasons.includes('no-tier'), 'empty tier rejected');
    {
      // a tier made only of control characters would be folded to '' when stored: a node without a tier
      const verdicts = await Promise.all(['\u0085', '\u0001', '\u2028', ' \u0000 '].map((t) => promotionGate({ ...base, tier: t }, prov, ctx)));
      ok(verdicts.every((v) => !v.ok && v.reasons.includes('no-tier')), 'a tier of control characters only is an empty tier (NEL, SOH, LS, NUL)');
      const mid = await promotionGate({ ...base, tier: 'ten\u0000ant' }, prov, ctx);
      ok(!mid.ok && mid.reasons.includes('bad-control-char:tier'), 'a control character inside the tier is refused (it would be stored as another tier)');
      ok(!(await promotionGate({ ...base, title: '\u0085\u0001' }, prov, ctx)).ok && !(await promotionGate({ ...base, type: '\u2029' }, prov, ctx)).ok
        && !(await promotionGate({ ...base, grade: 'DRAFT' }, { ...prov, method: 'llm', evidence: '\u0085' }, ctx)).ok, 'title, type and evidence are judged as stored (control characters only → empty)');
      const dir = tmp(); const md = new MarkdownKbStore(dir);
      const r = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'x' }], 'src-t'), extractors: [scripted(() => [{ id: 't/kv/a', type: 'kv', title: 'A', body: 'b', grade: 'DICTIONARY', tier: '\u0085' }])], store: md, journal: new MemoryJournal() });
      ok(r.counts.promoted === 0 && !loadKB(dir)['t/kv/a'] && (await md.get('t/kv/a')) === null, 'end to end: a NEL tier never reaches the store as the default tier');
      rmSync(dir, { recursive: true, force: true });
    }
    {
      // The loader reads a value trimmed, unquoted and (on tier) without a trailing ' # comment'. A tier it would read differently
      // from how it is written would be judged here as one tier and served as another, so it is refused.
      const odd = await Promise.all([' vendor', 'vendor ', '"vendor"', "'vendor'", 'vendor # internal only'].map((t) => promotionGate({ ...base, tier: t }, prov, ctx)));
      ok(odd.every((v) => !v.ok && v.reasons.includes('bad-tier-format')), 'a tier the loader would read back differently (spaces, quotes, a trailing comment) is refused');
      ok((await promotionGate({ ...base, tier: 'vendor' }, prov, ctx)).ok && (await promotionGate({ ...base, tier: 'tier#2' }, prov, ctx)).ok && (await promotionGate({ ...base, tier: "ops'" }, prov, ctx)).ok, 'a plain tier passes (a # or quote that the loader keeps is fine)');
      const dir = tmp(); const md = new MarkdownKbStore(dir);
      const r = await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'x' }], 'src-q'), extractors: [scripted(() => [{ id: 't/kv/a', type: 'kv', title: 'A', body: 'b', grade: 'DICTIONARY', tier: 'vendor # internal only' }])], store: md, journal: new MemoryJournal() });
      ok(r.counts.promoted === 0 && r.counts.rejected === 1 && !loadKB(dir)['t/kv/a'], 'end to end: such a draft never reaches the store (the loader would have served it as tier vendor)');
      rmSync(dir, { recursive: true, force: true });
    }
    {
      // A hand-written verified note that forgot its tier: the store must not give it one when it rewrites the file
      const dir = tmp(); const md = new MarkdownKbStore(dir);
      mkdirSync(join(dir, 't', 'note'), { recursive: true });
      writeFileSync(join(dir, 't', 'note', 'internal.md'), '---\nid: t/note/internal\ntitle: Internal escalation note\nstatus: verified\n---\nEscalation contacts are in the staff wiki.\n');
      const before = await md.get('t/note/internal');
      ok(before?.tier === '' && loadKB(dir)['t/note/internal']?.tier === '', 'a file without a tier is read without one by the store and by the loader (no default tier)');
      await md.markStale('t/note/internal', '2000-01-01T00:00:00.000Z');
      const raw = readFileSync(md.pathOf('t/note/internal'), 'utf8');
      ok(!/^tier: \S/m.test(raw) && (await md.get('t/note/internal'))?.tier === '', 'after the store rewrites the file it still has no tier (it used to become framework — the most public one)');
      rmSync(dir, { recursive: true, force: true });
    }
    let mutated = false; try { (GRADE_OF_METHOD as any).llm = 'VERIFIED'; mutated = (GRADE_OF_METHOD as any).llm === 'VERIFIED'; } catch { /* frozen */ }
    ok(Object.isFrozen(GRADE_OF_METHOD) && !mutated, 'GRADE_OF_METHOD is frozen');
    ok((await promotionGate({ ...base, grade: 'Object' as any }, { ...prov, method: 'constructor' as any }, ctx)).reasons.includes('bad-method:constructor'), 'method "constructor" is unknown (own-property lookup)');
    const file = (fmx: string) => `---\nid: t/kv/a\ntitle: A\n${fmx}\n---\nbody\n`;
    ok(parseNodeFile(file('grade: SUPER\nmethod: magic')) === null && parseNodeFile(file('grade: DICTIONARY')) === null && parseNodeFile(file('grade: DICTIONARY\nmethod: magic')) === null,
      'unknown grade, unknown method or missing method → not a node the store manages');
  });

  console.log('[ingest] 16. writes replace the file atomically');
  await guard('atomic', async () => {
    const dir = tmp(); const md = new MarkdownKbStore(dir);
    await md.upsert(rec());
    const ino = statSync(md.pathOf('t/kv/r')).ino;
    await md.upsert(rec({ body: 'changed' }));
    ok(statSync(md.pathOf('t/kv/r')).ino !== ino && readdirSync(join(dir, 't', 'kv')).join(',') === 'r.md', 'upsert writes a temporary file and renames it over the node (no in-place truncation, no leftovers)');
    rmSync(dir, { recursive: true, force: true });
  });

  console.log('[ingest] 17. observed → INFERRED: evidence required, never VERIFIED, not citable');
  await guard('observed', async () => {
    const ctx = { existing: async () => null, batchIds: new Set<string>(), storeIds: new Set<string>(), allowedTiers: null };
    const draft: NodeDraft = { id: 't/obs/a', type: 'obs', title: 'Lot size', body: 'Lot size of line L1 is 40 in every sampled row.', grade: 'INFERRED', tier: 'framework' };
    const prov = { sourceId: 'src-obs', unitKey: 'u', fingerprint: 'f', capturedAt: '2000-01-01T00:00:00.000Z', method: 'observed' as const };
    ok(GRADE_OF_METHOD.observed === 'INFERRED' && !Object.values(GRADE_OF_METHOD).includes('VERIFIED'), 'GRADE_OF_METHOD: observed → INFERRED, and no method yields VERIFIED');
    ok((await promotionGate(draft, { ...prov, evidence: 'n=40 rows' }, ctx)).ok, 'an observed draft graded INFERRED passes when it carries evidence');
    ok((await promotionGate(draft, prov, ctx)).reasons.join() === 'no-evidence', 'without evidence it is refused (no-evidence)');
    ok((await promotionGate({ ...draft, grade: 'VERIFIED' }, { ...prov, evidence: 'n=40 rows' }, ctx)).reasons.includes('grade-mismatch:observed->VERIFIED'), 'observation cannot grade itself VERIFIED (grade-mismatch)');
    // through the engine: the evidence of an observed extractor travels in meta.evidence, and the stored node is not citable
    const dir = tmp(); const md = new MarkdownKbStore(dir);
    const observer: Extractor = { id: 'obs', method: 'observed', accepts: () => true, async extract() { return [{ ...draft, meta: { evidence: 'n=40 rows' } }]; } };
    const run = await collectIngest({ connector: connector([{ key: 'u', kind: 'rows', content: 'x' }], 'src-obs'), extractors: [observer], store: md, journal: new MemoryJournal() });
    const rec = await md.get('t/obs/a');
    ok(run.counts.promoted === 1 && rec?.grade === 'INFERRED' && rec.provenance.method === 'observed' && rec.provenance.evidence === 'n=40 rows', 'the engine stores it as INFERRED with its method and evidence');
    const node = loadKB(dir)['t/obs/a'];
    ok(node?.status === 'inferred', 'the knowledge loader reads it with status "inferred" — not "verified", so a claim cannot cite it');
    rmSync(dir, { recursive: true, force: true });
  });

  console.log('[ingest] 18. a node a person withdrew stays withdrawn; the store reads files as the loader does');
  await guard('withdraw', async () => {
    const dir = tmp(); const md = new MarkdownKbStore(dir); const j = new MemoryJournal();
    const unit = { key: 'a', kind: 'kv', content: 'Hold rule|Only the quality department may release a held lot.|' };
    await collectIngest({ connector: connector([unit], 'src-18'), extractors: [det], store: md, journal: j });
    await verifyAs(md, 't/kv/a', 'qa-lead');
    const claim = { text: 'Only the quality department may release a held lot.', cites: ['t/kv/a'] };
    ok(verifyClaim(loadKB(dir), claim).code === 'GROUNDED', 'verified by a person: citable');
    const p = md.pathOf('t/kv/a');
    for (const lowered of ['status: draft', 'status: withdrawn', 'status: Verified', 'status: "verified" pending']) {
      writeFileSync(p, readFileSync(p, 'utf8').replace(/^status: .*$/m, lowered)); // a person withdraws the node by editing its status
      const withdrawn = readFileSync(p, 'utf8');
      await collectIngest({ connector: connector([], 'src-18'), extractors: [det], store: md, journal: j });                 // the source page is missing
      await collectIngest({ connector: connector([unit], 'src-18'), extractors: [det], store: md, journal: j });             // …and back
      await collectIngest({ connector: connector([unit], 'src-18'), extractors: [det], store: md, journal: j, force: true }); // and a forced re-extraction
      ok(readFileSync(p, 'utf8') === withdrawn && loadKB(dir)['t/kv/a']?.status !== 'verified' && verifyClaim(loadKB(dir), claim).code !== 'GROUNDED',
        `★'${lowered}' with grade VERIFIED survives a stale mark, a revival and a forced run unchanged — ingest does not restore the verification`);
    }
    ok(parseNodeFile(readFileSync(p, 'utf8')) === null && (await md.get('t/kv/a')) === null, 'the store does not manage such a file (a person resolves it)');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/^status: .*$/m, 'status: verified'));
    ok((await md.get('t/kv/a'))?.grade === 'VERIFIED', 'restoring status: verified (a person) makes it a managed VERIFIED node again');
    for (const v of ['yes', 'True', '"true"', 'on', '1']) {
      const file = (mark: string) => `---\nid: t/kv/s\ntitle: S\nstatus: dictionary\ngrade: DICTIONARY\nmethod: deterministic\nstale: ${v}\n${mark}---\nbody\n`;
      ok(parseNodeFile(file('stale_by: ingest\n'))?.stale === true, `stale: ${v} with the store's own mark is stale to the store, as to the loader`);
      ok(parseNodeFile(file('')) === null, `★stale: ${v} without the store's mark was set by a person: the store does not manage the file`);
    }
    // a person retires a verified node by flagging it stale by hand: no ingest run — source unchanged, source gone and back, forced —
    //  brings it back as citable
    for (const v of ['true', 'yes', 'True', '"on"', '1']) {
      const d3 = tmp(); const s3 = new MarkdownKbStore(d3); const j3 = new MemoryJournal();
      const u3 = { key: 'h', kind: 'kv', content: 'Hold rule|Only the quality department may release a held lot.|' };
      await collectIngest({ connector: connector([u3], 'src-18h'), extractors: [det], store: s3, journal: j3 });
      await verifyAs(s3, 't/kv/h', 'qa-lead');
      const f3 = s3.pathOf('t/kv/h');
      writeFileSync(f3, readFileSync(f3, 'utf8').replace(/^status: .*$/m, (l) => `${l}\nstale: ${v}`));
      const retired = readFileSync(f3, 'utf8');
      const c3 = { text: 'Only the quality department may release a held lot.', cites: ['t/kv/h'] };
      await collectIngest({ connector: connector([u3], 'src-18h'), extractors: [det], store: s3, journal: j3 });               // source unchanged
      await collectIngest({ connector: connector([], 'src-18h'), extractors: [det], store: s3, journal: j3 });                 // the page is missing
      await collectIngest({ connector: connector([u3], 'src-18h'), extractors: [det], store: s3, journal: j3 });               // …and back
      await collectIngest({ connector: connector([u3], 'src-18h'), extractors: [det], store: s3, journal: j3, force: true });  // forced
      ok(readFileSync(f3, 'utf8') === retired && verifyClaim(loadKB(d3), c3).code !== 'GROUNDED',
        `★a verified node a person flagged 'stale: ${v}' by hand stays retired through every ingest run (file unchanged, not citable)`);
      rmSync(d3, { recursive: true, force: true });
    }
    // the store's own stale mark is still revived when the source comes back
    {
      const d4 = tmp(); const s4 = new MarkdownKbStore(d4); const j4 = new MemoryJournal();
      const u4 = { key: 'g', kind: 'kv', content: 'Gone rule|Only the quality department may release a held lot.|' };
      await collectIngest({ connector: connector([u4], 'src-18g'), extractors: [det], store: s4, journal: j4 });
      await verifyAs(s4, 't/kv/g', 'qa-lead');
      await collectIngest({ connector: connector([], 'src-18g'), extractors: [det], store: s4, journal: j4 });
      const marked = readFileSync(s4.pathOf('t/kv/g'), 'utf8');
      await collectIngest({ connector: connector([u4], 'src-18g'), extractors: [det], store: s4, journal: j4 });
      ok(/^stale_by: ingest$/m.test(marked) && (await s4.get('t/kv/g'))?.stale === false && (await s4.get('t/kv/g'))?.grade === 'VERIFIED',
        'a node ingest itself marked stale (stale_by: ingest) is revived, verification kept, when its source returns');
      rmSync(d4, { recursive: true, force: true });
    }
    // a quoted key is the same key as the plain one: written twice, the file is not one the store manages, nor citable for the loader
    for (const pair of [['status: verified', '"status": draft'], ["'status': draft", 'status: verified']]) {
      const txt = `---\nid: t/kv/q\ntitle: Q\n${pair[0]}\n${pair[1]}\ngrade: VERIFIED\nmethod: human\ntier: tenant\n---\nOnly the quality department may release a held lot.\n`;
      ok(parseFrontMatter(txt)?.duplicates.includes('status') === true && parseNodeFile(txt) === null, `★'${pair[0]}' with '${pair[1]}' is a duplicated key to the store`);
    }
    {
      const txt = '---\nid: t/kv/x\ntitle: X\nstatus: verified\n? status\n: draft\ngrade: VERIFIED\nmethod: human\ntier: tenant\n---\nOnly the quality department may release a held lot.\n';
      ok(parseFrontMatter(txt)?.duplicates.includes('?') === true && parseNodeFile(txt) === null, "★YAML's explicit key form is not read: the store does not manage the file");
    }
    ok(parseNodeFile('---\nid: t/kv/s\ntitle: S\nstatus: dictionary\ngrade: DICTIONARY\nmethod: deterministic\nstale: false\n---\nbody\n')?.stale === false, 'stale: false is not stale');
    const nested = '---\nid: t/kv/n\ntitle: N\nreview:\n  status: verified\n  grade: VERIFIED\nstatus: draft\ngrade: DRAFT\nmethod: llm\n---\nbody\n';
    const fmx = parseFrontMatter(nested);
    ok(fmx?.fm.status === 'draft' && fmx.duplicates.length === 0 && parseNodeFile(nested)?.grade === 'DRAFT', 'an indented line is not a key to the store either (status draft, grade DRAFT, no duplicates)');
    rmSync(dir, { recursive: true, force: true });
  });

  console.log('[ingest] 19. reading a tier is linear in its length');
  await guard('linear', async () => {
    const t0 = Date.now();
    await promotionGate({ ...base, tier: `x${' '.repeat(60000)}y` }, prov, ctx);
    const ms = Date.now() - t0;
    ok(ms < 200, `a tier with a 60 000-space run is judged in ${ms} ms (the comment check used to take time in the square of its length)`);
  });

  console.log('[ingest] 20. the store reads only regular files of bounded size, and only an exact verified status');
  await guard('files', async () => {
    const { execFileSync } = await import('child_process');
    const dir = tmp(); const md = new MarkdownKbStore(dir); const j = new MemoryJournal();
    await collectIngest({ connector: connector([{ key: 'a', kind: 'kv', content: 'A|body a|' }], 'src-20'), extractors: [det], store: md, journal: j });
    mkdirSync(join(dir, 't', 'kv'), { recursive: true });
    // a FIFO opened for a synchronous read waits for a writer forever: the whole process used to stop in listIds
    execFileSync('mkfifo', [join(dir, 't', 'kv', 'fifo.md')]);
    writeFileSync(join(dir, 't', 'kv', 'big.md'), `---\nid: t/kv/big\ntitle: Big\nstatus: dictionary\ngrade: DICTIONARY\nmethod: deterministic\n---\n${'x'.repeat(1024 * 1024 + 10)}\n`);
    const t0 = Date.now();
    const ids = await md.listIds();
    ok(Date.now() - t0 < 2000 && ids.join(',') === 't/kv/a', `★listIds returns with a FIFO and a file over 1 MiB under the root and lists neither (${ids.join(',')})`);
    ok((await md.get('t/kv/fifo')) === null && (await md.get('t/kv/big')) === null, '★get reads neither: no node');
    symlinkSync(join(dir, 't'), join(dir, 't', 'kv', 'loop'));
    let loopIds: string[] | string;
    try { loopIds = await md.listIds(); } catch (e: any) { loopIds = e.code || e.message; }
    ok(Array.isArray(loopIds) && loopIds.join(',') === 't/kv/a', `a directory link back to an ancestor is walked once (${JSON.stringify(loopIds)})`);
    let refused = '';
    try { await md.upsert({ ...(await md.get('t/kv/a'))!, id: 't/kv/fifo' }); } catch (e: any) { refused = e.message; }
    ok(refused === 'unmanaged-file:t/kv/fifo' && statSync(join(dir, 't', 'kv', 'fifo.md')).isFIFO(), `★upsert does not replace the FIFO (${refused})`);
    refused = '';
    try { await md.upsert({ ...(await md.get('t/kv/a'))!, id: 't/kv/big' }); } catch (e: any) { refused = e.message; }
    ok(refused === 'unmanaged-file:t/kv/big', `★upsert does not replace a file it would not read (${refused})`);
    rmSync(dir, { recursive: true, force: true });

    // 'Verified' or 'VERIFIED' is not verified to the loader; the store used to read it as VERIFIED and write 'status: verified' back
    for (const written of ['status: Verified', 'status: VERIFIED']) {
      const d2 = tmp(); const s2 = new MarkdownKbStore(d2); const j2 = new MemoryJournal();
      const units = [{ key: 'r', kind: 'kv', content: 'Rework|Reworked units may skip the leak test when the line is behind schedule.|' }, { key: 'o', kind: 'kv', content: 'O|other body|' }];
      await collectIngest({ connector: connector(units, 'src-20b'), extractors: [det], store: s2, journal: j2 });
      const f = s2.pathOf('t/kv/r');
      writeFileSync(f, readFileSync(f, 'utf8').replace(/^status: .*$/m, written).replace(/^grade: .*\n/m, ''));
      const before = readFileSync(f, 'utf8');
      await collectIngest({ connector: connector(units.slice(1), 'src-20b'), extractors: [det], store: s2, journal: j2 });
      await collectIngest({ connector: connector(units, 'src-20b'), extractors: [det], store: s2, journal: j2 });
      const claim = { text: 'Reworked units may skip the leak test when the line is behind schedule.', cites: ['t/kv/r'] };
      ok(readFileSync(f, 'utf8') === before && verifyClaim(loadKB(d2), claim).code !== 'GROUNDED' && parseNodeFile(before) === null,
        `★'${written}' without a grade is not managed by the store: a stale mark and a revival leave it as written, not citable`);
      rmSync(d2, { recursive: true, force: true });
    }
    const nb = '---\nid: t/kv/n\ntitle: N\nreview:\n\u00a0\u00a0status: verified\n\u3000grade: VERIFIED\nstatus: draft\ngrade: DRAFT\nmethod: llm\n---\nbody\n';
    ok(parseFrontMatter(nb)?.fm.status === 'draft' && parseFrontMatter(nb)?.duplicates.length === 0 && parseNodeFile(nb)?.grade === 'DRAFT',
      '★a line indented with NBSP or an ideographic space is not a key to the store (status draft, grade DRAFT)');
  });

  console.log('[ingest] 21. the store does not walk a directory link that leaves its root, and reads only the file it checked');
  await guard('confined', async () => {
    const fs = require('fs') as typeof import('fs');
    const base = tmp(); const dir = join(base, 'kb'); const outside = join(base, 'outside');
    mkdirSync(join(outside, 'a', 'b'), { recursive: true }); writeFileSync(join(outside, 'a', 'b', 'x.md'), 'not a node\n');
    const md = new MarkdownKbStore(dir);
    await collectIngest({ connector: connector([{ key: 'own', kind: 'kv', content: 'Own|Own body.|' }], 'src-21'), extractors: [det], store: md, journal: new MemoryJournal() });
    symlinkSync(outside, join(dir, 'ext'));
    const rd = fs.readdirSync; const walkedOutside: string[] = [];
    (fs as any).readdirSync = (p: any, o?: any) => { if (String(p).startsWith(join(dir, 'ext'))) walkedOutside.push(String(p)); return rd(p, o); };
    let ids: string[];
    try { ids = await md.listIds(); } finally { (fs as any).readdirSync = rd; }
    ok(walkedOutside.length === 0 && ids.join() === 't/kv/own', `★listIds does not walk a directory link out of the root (walked ${JSON.stringify(walkedOutside)})`);
    // a node file swapped for a link to a file outside after pathOf checked the name: get reads the open file and finds it outside
    const own = md.pathOf('t/kv/own');
    writeFileSync(join(outside, 'own.md'), readFileSync(own, 'utf8').replace(/^title: .*$/m, 'title: Foreign'));
    const rs = fs.realpathSync;
    rmSync(own); symlinkSync(join(outside, 'own.md'), own);
    // the name check is told the link stays inside (what it would have seen before the swap)
    (fs as any).realpathSync = Object.assign((p: any, o?: any) => (String(p) === own ? own : rs(p, o)), { native: rs.native });
    let got: KbNodeRecord | null;
    try { got = await md.get('t/kv/own'); } finally { (fs as any).realpathSync = rs; }
    ok(got === null, '★a node file swapped for a link out of the root after the name was checked is not read');
    rmSync(base, { recursive: true, force: true });
  });

  console.log('\n[entry] ingest is an entry of its own');
  await guard('entry', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ingestEntry = require('../../packages/core/src/ingest/index'); const rootEntry = require('../../packages/core/src/index');
    const names = Object.keys(ingestEntry).sort();
    ok(names.join(',') === 'GRADE_OF_METHOD,LINK_REL_RE,MarkdownKbStore,MemoryJournal,MemoryKbStore,NODE_ID_RE,collectIngest,fingerprintOf,nodeFingerprint,nodeId,parseFrontMatter,parseNodeFile,promoteToVerified,promotionGate,runIngest,serializeNode,slug',
      `the ingest entry exports exactly the pipeline (${names.length} values) — a name added to a module does not become public by itself`);
    ok(names.every((n) => !(n in rootEntry)) && typeof rootEntry.loadKB === 'function', 'the package root exports none of them (the knowledge loader that reads what ingest wrote stays there)');
  });

  console.log(`\n${pass}/${pass + fail} PASS`);
  process.exit(fail ? 1 : 0);
})();
