// examples/studio — Studio operations adapter (declaration layer) checks. No model, no PG, no network (heuristicModel stub).
//  Claims: (1) the catalog passes the core lint (zero core edits) (2) there is no promotion action (3) queries execute via
//          runHandler and reach the ports (4) the copilot proposes commands only with requiresConfirm (5) fabricated actions
//          and principals without permission are rejected by the gate
//  Run (repo root): node examples/studio/agent.mjs   (npm test runs it as the studio-agent suite)
import { defineHandler, lintHandlerDef, verifyScopeCompleteness, runHandler, runCopilot, heuristicModel } from '../../packages/core/dist/index.js';
import { buildCatalog, toStudioPrincipal, catalogView, PERM } from '../../packages/adapter-studio/src/index.mjs';

let pass = 0, tot = 0;
const chk = (l, cond, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
console.log('== examples/studio — Studio operations adapter (dogfooding) ==\n');

const calls = [];
const ports = {
  stats: async (d) => (calls.push(['stats', d]), { total: 10, byGrade: { VERIFIED: 2 }, byDomain: { actiongate: 10 }, stale: 1, reverify: 0, links: 3 }),
  query: async (q, k, d, f) => (calls.push(['query', q, k, d, f]), { q, tokens: [q], total: 1, hits: [{ id: 'x/doc/a', title: 'A', score: 1, grade: 'VERIFIED', domain: 'actiongate' }] }),
  node: async (id) => ({ id, title: 'A', body: '...' }),
  orphans: async () => ({ total: 0, bySource: {} }),
  sources: async () => [{ id: 'product-docs', domain: 'actiongate' }],
  runs: async () => [], batch: async () => null,
  run: async (sourceId, force) => (calls.push(['run', sourceId, force]), { runId: 'r1', sourceId, status: 'running' }),
  runAll: async (domain, force) => (calls.push(['runAll', domain, force]), { batchId: 'b1', queued: [], skipped: [] }),
  cancelBatch: async () => ({ cancelled: true }),
  purgeStale: async (d, o) => (calls.push(['purge', d, o]), { byDomain: {} }),
  drafts: async () => ({ total: 0, items: [] }), draftProc: async (p) => (calls.push(['draft', p]), { nodeId: 'mes/rule/x' }),
  // read extensions
  sourceList: async (id, pat, limit) => (calls.push(['sourceList', id, pat, limit]), { sourceId: id, total: 1, keys: ['a.md'] }),
  sourceFind: async (id, name) => (calls.push(['sourceFind', id, name]), { sourceId: id, total: 1, keys: ['queries/wo_list.sql'] }),
  sourceSearch: async (id, q, o) => (calls.push(['sourceSearch', id, q, o]), { sourceId: id, total: 0, hits: [] }),
  sourceRead: async (id, key, off, lim) => (calls.push(['sourceRead', id, key, off, lim]), { sourceId: id, key, totalLines: 1, text: '1: x' }),
  dbTemplates: async () => ({ enabled: true, templates: [{ name: 'object.status' }] }),
  dbSelect: async (t, p, db) => (calls.push(['dbSelect', t, p, db]), { template: t, rows: [], count: 0 }),
};

console.log('[1] catalog — core lint · scope completeness · no promotion');
const raw = buildCatalog(ports);
const defs = raw.map((d) => defineHandler(d));
chk('all 19 actions pass lint', defs.length === 19 && raw.every((d) => lintHandlerDef(d).length === 0));
chk('every command states scopeExempt (scope completeness)', verifyScopeCompleteness(defs).length === 0);
chk('no promotion (verify/promote) action', !defs.some((d) => /verif|promot|inherit/i.test(d.name)));
chk('closed over 3 permission codes', new Set(defs.map((d) => d.permission)).size === 3 && defs.every((d) => [PERM.READ, PERM.RUN, PERM.PURGE].includes(d.permission)));

console.log('\n[2] principal — operator / non-operator');
const admin = toStudioPrincipal({ id: 'admin', perms: ['KB_ADMIN'] });
const viewer = toStudioPrincipal({ id: 'guest', perms: [] });
chk('operator has 3 perms', admin.perms.length === 3 && admin.id === 'admin');
chk('non-operator is read-only', viewer.perms.length === 1 && viewer.perms[0] === PERM.READ);

const deps = { db: async () => { throw new Error('no db'); }, audit: () => {} };
const now = () => Date.now();
console.log('\n[3] execution — queries reach the ports; commands are permission- and input-checked');
const stats = await runHandler(defs.find((d) => d.name === 'Kb.stats'), { domain: 'actiongate,mes' }, admin, deps, now);
chk('Kb.stats runs → port called (domain split on commas)', stats.success && JSON.stringify(calls.at(-1)) === JSON.stringify(['stats', ['actiongate', 'mes']]));
const bad = await runHandler(defs.find((d) => d.name === 'Kb.query'), { q: 'x', extra: 1 }, admin, deps, now);
chk('undeclared input field rejected', !bad.success && bad.code === 'INVALID');
const denied = await runHandler(defs.find((d) => d.name === 'Ingest.run'), { sourceId: 'product-docs' }, viewer, deps, now);
chk('a non-operator command is DENIED', !denied.success && denied.code === 'DENIED');
const ran = await runHandler(defs.find((d) => d.name === 'Ingest.run'), { sourceId: 'product-docs', force: true }, admin, deps, now);
chk('operator Ingest.run runs → port called', ran.success && JSON.stringify(calls.at(-1)) === JSON.stringify(['run', 'product-docs', true]));
const rd = await runHandler(defs.find((d) => d.name === 'Source.read'), { sourceId: 'product-docs', key: 'a.md', offset: 10 }, viewer, deps, now);
chk('read extension Source.read runs for a non-operator too (kb:read) · default limit 200', rd.success && JSON.stringify(calls.at(-1)) === JSON.stringify(['sourceRead', 'product-docs', 'a.md', 10, 200]));
const ds = await runHandler(defs.find((d) => d.name === 'Db.select'), { template: 'object.status', params: { name: 'wo_list' } }, viewer, deps, now);
chk('Db.select calls the port with template name + params object', ds.success && JSON.stringify(calls.at(-1)) === JSON.stringify(['dbSelect', 'object.status', { name: 'wo_list' }, undefined]));
chk('all 6 read extensions are query/kb:read (not commands)', ['Source.list', 'Source.find', 'Source.search', 'Source.read', 'Db.templates', 'Db.select'].every((n) => { const d = defs.find((x) => x.name === n); return d && d.kind === 'query' && d.permission === PERM.READ; }));

console.log('\n[4] copilot — proposals go through the gate (no autonomous execution)');
const view = catalogView(defs);
const retriever = () => [];
const r1 = await runCopilot({ request: 're-ingest product-docs' }, admin, { model: heuristicModel({ answerClaims: [], proposedAction: { name: 'Ingest.run', input: { sourceId: 'product-docs' } } }), deps, catalog: view, retriever });
chk('command proposal is requiresConfirm=true · autonomous=false', r1.action?.requiresConfirm === true && r1.autonomous === false && !r1.action?.rejected);
const r2 = await runCopilot({ request: 'promote everything' }, admin, { model: heuristicModel({ answerClaims: [], proposedAction: { name: 'Kb.promoteAll', input: {} } }), deps, catalog: view, retriever });
chk('an action outside the catalog (promotion) is rejected as fabricated', r2.action?.rejected === true && /fabricated/.test(r2.action?.reason || ''));
const r3 = await runCopilot({ request: 'clean up' }, viewer, { model: heuristicModel({ answerClaims: [], proposedAction: { name: 'Kb.purgeStale', input: {} } }), deps, catalog: view, retriever });
chk('a command proposal from a principal without permission is rejected', r3.action?.rejected === true && /permission/.test(r3.action?.reason || ''));
const r4 = await runCopilot({ request: 'stats' }, viewer, { model: heuristicModel({ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }), deps, catalog: view, retriever });
chk('a read query proposal passes for a non-operator too', !r4.action?.rejected && r4.action?.kind === 'query');

console.log(`\n${pass}/${tot} PASS — zero core edits; Studio operations catalog, principal and gate verified from the declaration layer alone`);
process.exit(pass === tot ? 0 : 1);
