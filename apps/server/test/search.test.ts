// Source.search bounds and extractor patterns on hostile input — both run on the server's event loop.
//  Source.search runs without a click with a model-written pattern; extractors run on every ingested file.
//  Run: npx tsx apps/server/test/search.test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter } from './helpers.js';

const { chk, fail, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-search-'));
const src = join(root, 'src'); mkdirSync(src);
writeFileSync(join(src, 'a.txt'), 'alpha line\n' + 'a'.repeat(40) + '!\nanother Alpha\n');
writeFileSync(join(src, 'b.txt'), 'beta\n');
const sourcesFile = join(root, 'sources.json');
writeFileSync(sourcesFile, JSON.stringify({ sources: [{ id: 'r', kind: 'fs', domain: 'd', tier: 'tenant', ns: 'r', root: src, include: ['\\.txt$'] }] }));
Object.assign(process.env, { ACTIONGATE_KB_ROOT: join(root, 'kb'), ACTIONGATE_SOURCES: sourcesFile, ACTIONGATE_DB_URL: '', ACTIONGATE_SEARCH_BUDGET_MS: '400' });

const { sourceSearch } = await import('../src/sourceread.js');
const { analyzePlsql } = await import('../src/extractors/plsql.js');
const { markdownExtractor } = await import('../src/extractors/markdown.js');
const { bannerComment } = await import('../src/extractors/peers.js');
const ms = (f: () => unknown) => { const t0 = Date.now(); const r = f(); return { r, t: Date.now() - t0 }; };
const fakeFs: any = { ns: 'n', tier: 't', root: '/nonexistent', accepts: () => true, keys: () => [], linkKeys: () => [], peerConnectors: () => [], resolveInPeers: () => null };

try {
  console.log('== Source.search bounds ==\n');
  const plain = sourceSearch('r', 'alpha');
  chk('plain search is case-insensitive and finds both lines', plain.total === 2, JSON.stringify(plain.hits));
  const lit = sourceSearch('r', 'a.b');
  chk('plain search treats the query literally', lit.total === 0);
  const rx = sourceSearch('r', '^be+ta$', { regex: true });
  chk('regex search works', rx.total === 1 && rx.hits[0].key === 'b.txt');
  const { r: evil, t } = ms(() => sourceSearch('r', '(a+)+$', { regex: true }));
  chk('a catastrophic pattern stops at the time budget', t < 1500 && (evil as any).stopped === 'time-limit' && (evil as any).truncated === true, `${t}ms ${JSON.stringify(evil).slice(0, 120)}`);
  let long = '';
  try { sourceSearch('r', 'x'.repeat(501), { regex: true }); } catch (e) { long = String((e as Error).message); }
  chk('an over-long pattern is refused', /query-too-long/.test(long), long);
  let bad = '';
  try { sourceSearch('r', '(', { regex: true }); } catch (e) { bad = String((e as Error).message); }
  chk('an invalid pattern is refused', /bad-regex/.test(bad));
  const after = sourceSearch('r', 'beta');
  chk('the server keeps answering after a timed-out search', after.total === 1);

  console.log('\n== extractor patterns on hostile input ==\n');
  const banner = ms(() => analyzePlsql('CREATE OR REPLACE PROCEDURE SP_X AS\n/***' + '*'.repeat(8000) + '\nBEGIN NULL; END;\n'));
  chk('plsql: an unterminated banner of 8000 stars is linear', banner.t < 500, `${banner.t}ms`);
  const good = analyzePlsql('CREATE OR REPLACE PROCEDURE SP_Y (\n P_CASE IN VARCHAR2\n) AS\n/******\n * DESCRIPTION : moves a pallet\n *   between racks\n ******/\nBEGIN NULL; END;\n');
  chk('plsql: the banner description is still read', good?.desc.join(' ') === 'moves a pallet between racks', JSON.stringify(good?.desc));
  const callers = analyzePlsql("CREATE OR REPLACE PROCEDURE SP_WO_CLOSE AS\nBEGIN\n  SP_AUDIT_LOG('close');\n  SP_WO_CLOSE();\n  PKG_WO.REFRESH(1);\nEND;\n");
  chk('plsql: calls lists every routine called except the object itself', JSON.stringify(callers?.calls) === JSON.stringify(['PKG_WO.REFRESH', 'SP_AUDIT_LOG']), JSON.stringify(callers?.calls));
  chk('bannerComment: content between the star runs', bannerComment('x /*** a ** b ****/ c ***/', 3) === ' a ** b ' && bannerComment('/** only open', 2) === '');
  const wiki = ms(() => markdownExtractor.extract({ key: 'a.md', kind: 'file', content: '[['.repeat(100000) } as any, fakeFs));
  await wiki.r;
  chk("markdown: 100000 unterminated '[[' are linear", wiki.t < 500, `${wiki.t}ms`);
  const md = ms(() => markdownExtractor.extract({ key: 'a.md', kind: 'file', content: '[]('.repeat(100000) } as any, fakeFs));
  await md.r;
  chk("markdown: 100000 '[](' are linear", md.t < 500, `${md.t}ms`);
} catch (e) { fail(`harness: ${(e as Error).stack}`); }
finally { rmSync(root, { recursive: true, force: true }); }
end();
