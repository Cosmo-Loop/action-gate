// examples/hospital (authoring, closed loop) — registers and runs the generated CRUD handlers on the real @cosmo-loop/action-gate runtime.
//  Beyond authoring.mjs (string checks): proves that genHandler output **passes the runtime lint** as a real defineHandler
//  and **actually executes** through runHandler, with a mock ctx.db (no PG, no casbin).
//  Under test: ① registration-time lint (scopeExempt XOR) ② $1 = sealed identity (not input) ③ tenant guard SQL on writes
//              ④ deny-wins (no run without permission) ⑤ audit wiring.
//  Run: node examples/hospital/authoring-live.mjs
//   Runtime: '@cosmo-loop/action-gate' (the dist from `npm run build` of packages/core). Without it test-all SKIPs this suite.
import { genHandler } from '../../packages/authoring/src/index.mjs';

const core = await import('@cosmo-loop/action-gate'); // after building packages/core
const { runHandler, defineHandler, HandlerRegistry } = core.runHandler ? core : (core.default ?? core);

// ── hospital catalog (same as authoring.mjs) ──
const wl = {
  patient:      { pk: 'patient_id', list: ['patient_id', 'mrn', 'name', 'dept_code'], insert: ['mrn', 'name', 'dept_code'], update: ['name', 'dept_code'], softDeleteCol: 'is_deleted' },
  prescription: { pk: 'rx_id',      list: ['rx_id', 'patient_id', 'drug', 'dept_code'], insert: ['patient_id', 'drug', 'dept_code'], update: ['drug'], hardDelete: true },
};
const cat = { wl, schema: 'hospital', runtimeImport: '@cosmo-loop/action-gate' };

// generated source (.ts string) → a real HandlerDef: strip the import, export default → return, inject defineHandler.
//  (the generated run body is plain JS — the tenant-guard join and $n bindings run as generated)
const build = (h) => {
  const src = genHandler(h, cat);
  const factory = new Function('defineHandler', src.replace(/^import[^\n]*\n/m, '').replace('export default', 'return'));
  return factory(defineHandler);
};

let pass = 0, tot = 0;
const chk = (l, c, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

// mock dependency injection — db records SQL/params and returns a stub RETURNING/SELECT row (wiring only, no DB)
const mkDeps = () => {
  const calls = [], audits = [];
  const deps = {
    db: async (sql, params) => { calls.push({ sql, params }); return [{ patient_id: 1, rx_id: 1, mrn: 'M1', name: 'kim', dept_code: 'ER', drug: 'asp' }]; },
    audit: (e) => audits.push(e),
    logger: () => {},
  };
  return { deps, calls, audits };
};
const ADMIN = { id: '7', ip: '10.0.0.1', perms: ['CHART_VIEW', 'CHART_EDIT', 'RX_PRESCRIBE', 'RX_CANCEL'] };
const GUEST = { id: '9', ip: '10.0.0.2', perms: [] };
const NOW = () => 0;

// six hreqs (same specs as authoring.mjs)
const H = {
  list:    { name: 'Chart.listView', kind: 'query', permission: 'CHART_VIEW', input: { dept: { type: 'string' } }, pg: { op: 'listScoped', table: 'patient', columns: ['patient_id', 'name', 'dept_code'], orderBy: 'name', filters: [{ col: 'dept_code', input: 'dept' }] } },
  detail:  { name: 'Chart.detail', kind: 'query', permission: 'CHART_VIEW', input: { patientId: { type: 'number', required: true } }, pg: { op: 'getScoped', table: 'patient', key: 'patientId', columns: ['patient_id', 'mrn', 'name', 'dept_code'] } },
  insert:  { name: 'Rx.create', kind: 'command', permission: 'RX_PRESCRIBE', input: { patientId: { type: 'number', required: true }, drug: { type: 'string', required: true }, dept: { type: 'string', required: true } }, pg: { op: 'insertScoped', table: 'prescription', values: { patient_id: 'patientId', drug: 'drug', dept_code: 'dept' } } },
  update:  { name: 'Patient.rename', kind: 'command', permission: 'CHART_EDIT', input: { patientId: { type: 'number', required: true }, name: { type: 'string', required: true } }, pg: { op: 'updateScoped', table: 'patient', key: 'patientId', set: { name: 'name' } } },
  softDel: { name: 'Patient.archive', kind: 'command', permission: 'CHART_EDIT', input: { patientId: { type: 'number', required: true } }, pg: { op: 'deleteScoped', table: 'patient', key: 'patientId' } },
  hardDel: { name: 'Rx.cancel', kind: 'command', permission: 'RX_CANCEL', input: { rxId: { type: 'number', required: true } }, pg: { op: 'deleteScoped', table: 'prescription', key: 'rxId', mode: 'hard' } },
};

console.log('== examples/hospital (authoring, closed loop) — generated CRUD handlers registered and executed on @cosmo-loop/action-gate ==\n');

console.log('[register] genHandler output → defineHandler → HandlerRegistry.register (runtime lint = scopeExempt XOR)');
const reg = new HandlerRegistry();
const def = {};
for (const [k, h] of Object.entries(H)) {
  try { def[k] = build(h); reg.register(def[k]); chk(`${h.name} registers`, !!reg.get(h.name)); }
  catch (e) { chk(`${h.name} registers`, false, e.message); }
}

console.log('\n[execute] runHandler(ADMIN, mock db) — the generated run bodies actually run');
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.list, { dept: 'ER' }, ADMIN, deps, NOW);
  chk('list → success + row array', r.success === true && Array.isArray(r.data));
  chk('list → $1 = sealed identity (7), not input', calls[0].params[0] === 7);
}
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.detail, { patientId: 42 }, ADMIN, deps, NOW);
  chk('get (detail) → success + single object', r.success === true && r.data && !Array.isArray(r.data));
  chk('get → input key (42) bound to WHERE pk=$2', calls[0].params[0] === 7 && calls[0].params[1] === 42);
}
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.insert, { patientId: 42, drug: 'asp', dept: 'ER' }, ADMIN, deps, NOW);
  chk('insert → success + {created:true}', r.success === true && r.data.created === true);
  chk('insert → INSERT SQL + tenant_id=me.tenant_id stamp', /INSERT INTO hospital\.prescription/.test(calls[0].sql) && /SELECT me\.tenant_id/.test(calls[0].sql));
}
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.update, { patientId: 42, name: 'lee' }, ADMIN, deps, NOW);
  chk('update → success + {updated:true}', r.success === true && r.data.updated === true);
  chk('update → tenant guard SQL + params [$1 identity, $2 value, $3 key]', /UPDATE hospital\.patient t/.test(calls[0].sql) && /t\.tenant_id = me\.tenant_id/.test(calls[0].sql) && calls[0].params[0] === 7 && calls[0].params[1] === 'lee' && calls[0].params[2] === 42);
}
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.softDel, { patientId: 42 }, ADMIN, deps, NOW);
  chk('delete soft → success + {deleted:true}', r.success === true && r.data.deleted === true);
  chk('delete soft → is_deleted=true UPDATE + tenant guard', /SET is_deleted = true/.test(calls[0].sql) && /t\.tenant_id = me\.tenant_id/.test(calls[0].sql));
}
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.hardDel, { rxId: 88 }, ADMIN, deps, NOW);
  chk('delete hard → success + {deleted:true}', r.success === true && r.data.deleted === true);
  chk('delete hard → DELETE FROM + tenant guard + $2 = key (88)', /DELETE FROM hospital\.prescription t/.test(calls[0].sql) && /t\.tenant_id = me\.tenant_id/.test(calls[0].sql) && calls[0].params[1] === 88);
}

console.log('\n[optional filter · soft delete] an absent optional input is no filter; archived rows stay hidden');
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.list, {}, ADMIN, deps, NOW);
  chk('list without dept → success, the dept parameter is NULL', r.success === true && calls[0].params.length === 2 && calls[0].params[1] === null);
  chk('list SQL: (dept_code = $2 OR $2 IS NULL) — NULL means no filter, not zero rows', /\(t\.dept_code = \$2 OR \$2 IS NULL\)/.test(calls[0].sql));
  chk('list SQL excludes soft-deleted rows (t.is_deleted IS NOT TRUE)', /t\.is_deleted IS NOT TRUE/.test(calls[0].sql));
}
{
  const { deps, calls } = mkDeps();
  await runHandler(def.detail, { patientId: 42 }, ADMIN, deps, NOW);
  await runHandler(def.update, { patientId: 42, name: 'lee' }, ADMIN, deps, NOW);
  await runHandler(def.softDel, { patientId: 42 }, ADMIN, deps, NOW);
  chk('detail, update and soft delete skip soft-deleted rows', calls.length === 3 && calls.every((c) => /t\.is_deleted IS NOT TRUE/.test(c.sql)));
}

console.log('\n[principal id] the integer user id is checked, never coerced');
for (const id of ['manager', '', ' ', '0x1F', '1e3', '7.0', null]) {
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.list, { dept: 'ER' }, { ...ADMIN, id }, deps, NOW);
  chk(`principal id ${JSON.stringify(id)} → fails, db never touched`, r.success === false && calls.length === 0, JSON.stringify(r));
}

console.log('\n[deny-wins] principal without permission (GUEST) — the gate blocks before run executes');
{
  const { deps, calls } = mkDeps();
  const r = await runHandler(def.update, { patientId: 42, name: 'x' }, GUEST, deps, NOW);
  chk('update (GUEST) → DENIED', r.success === false && r.code === 'DENIED');
  chk('★DENIED → db never touched (run not executed, 0 side effects)', calls.length === 0);
}
{
  const { deps } = mkDeps();
  const r = await runHandler(def.hardDel, { rxId: 88 }, GUEST, deps, NOW);
  chk('delete hard (GUEST) → DENIED', r.success === false && r.code === 'DENIED');
}

console.log('\n[sealed identity · audit] $1 = principal (input forgery irrelevant) + audit wiring');
{
  const { deps, calls, audits } = mkDeps();
  // no identity field in the input (undeclared fields are rejected anyway) — $1 is always principal.id
  const r = await runHandler(def.update, { patientId: 99, name: 'z' }, ADMIN, deps, NOW);
  chk('$1 = principal.id (7); the input patientId (99) only reaches $3 (key)', calls[0].params[0] === 7 && calls[0].params[2] === 99);
  chk('successful command → audit ok:true · user=7', audits.length === 1 && audits[0].ok === true && audits[0].user === '7');
}
{
  const { deps, audits } = mkDeps();
  await runHandler(def.update, { patientId: 1, name: 'z' }, GUEST, deps, NOW);
  chk('DENIED → audit ok:false', audits.length === 1 && audits[0].ok === false);
}

console.log(`\n${pass}/${tot} PASS — generated CRUD handlers register, execute and are gated on the @cosmo-loop/action-gate runtime (closed loop)`);
process.exit(pass === tot ? 0 : 1);
