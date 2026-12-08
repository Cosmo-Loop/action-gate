// Retrieval quality regression — BM25-lite (idf weighting) + the retriever injection seam.
//  Background: a plain overlap-count score lets generic tokens ('screen/feature/register' and the like) pull up
//  unrelated nodes — observed live with a real model, where unrelated nodes ranked as top evidence candidates for an
//  unrelated query. idf weighting corrects this.
//  Fixture queries are Korean on purpose (the fixture KB under fixtures/kb-rq is Korean).
//  Run: npx tsx examples/knowledge/retrieval-quality.ts (no PG)
import { join } from 'path';
process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'true';
process.env.ACTIONGATE_KB_PATH = join(__dirname, 'fixtures', 'kb-rq');
process.env.ACTIONGATE_COPILOT_ENABLED = 'true';
import { retrieve, invalidateKB, runCopilot } from '../../packages/core/src/index';
import type { CopilotRetriever } from '../../packages/core/src/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

async function main() {
  console.log('== retrieval quality — idf weighting (BM25-lite) + retriever injection ==\n');
  invalidateKB();

  console.log('[1] idf — one rare token beats a crowd of generic tokens');
  // query = 1 rare token (casbin) + 3 tokens shared by every node (화면/기능/등록).
  // old (overlap count): line-hub (holds all 3 shared tokens) beats pdp-scope (casbin + some) → wrong top hit.
  // idf: shared tokens weigh ≈0 → the node holding casbin ranks first.
  const r1 = retrieve('casbin 화면 기능 등록', 5);
  chk("'casbin 화면 기능 등록' → pdp-scope first (line-hub under the old rule)", r1[0]?.id === 'pdp-scope', JSON.stringify(r1.map((x) => x.id)));
  chk('a node holding only generic tokens scores low (not first)', r1.findIndex((x) => x.id === 'line-hub') !== 0);

  console.log('\n[2] existing contract kept — id boost · no match · tiers');
  const r2 = retrieve('드리프트 레시피 동기', 5);
  chk("topical query → recipe-drift first", r2[0]?.id === 'recipe-drift', JSON.stringify(r2.map((x) => x.id)));
  chk('query with no match → empty result', retrieve('전혀무관한외계어질의문', 5).length === 0);
  const r3 = retrieve('casbin', 5, { tiers: ['framework'] });
  chk('tiers filter — internal node (secret-tier) excluded', r3.every((x) => x.id !== 'secret-tier') && r3.some((x) => x.id === 'pdp-scope'));

  console.log('\n[3] retriever injection seam — the search itself is injectable (where an embedding adapter plugs in)');
  const injected: CopilotRetriever = () => [{ id: 'pdp-scope', title: 'injected retriever result' }];
  const out = await runCopilot(
    { request: 'casbin 판정' },
    { id: '1', ip: 't', perms: [] },
    { model: async () => ({ answerClaims: [] }), deps: {} as any, retriever: injected },
  );
  chk('the injected retriever\'s result flows through as retrieved', out.retrieved.length === 1 && out.retrieved[0] === 'pdp-scope');
  const out2 = await runCopilot(
    { request: 'casbin 판정' },
    { id: '1', ip: 't', perms: [] },
    { model: async () => ({ answerClaims: [] }), deps: {} as any },
  );
  chk('nothing injected → falls back to the core lexical retrieve (backward compatible)', out2.retrieved.includes('pdp-scope'));

  console.log(`\n${pass}/${tot} PASS — idf weighting removes generic-token noise; semantic search goes through the retriever seam`);
  process.exit(pass === tot ? 0 : 1);
}
main().catch((e) => { console.error('SMOKE_ERR', e?.message || e); process.exit(1); });
