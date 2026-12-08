// examples/hospital (authoring) — drives @cosmo-loop/action-gate-authoring with an injected hospital catalog (full CRUD).
//  Zero edits to the generator. The domain contributes a closed catalog (wl/perms) and a schema name — nothing else.
//  All five ops are exercised: list · get (detail) · insert · update · delete (soft/hard).
//  Run: node examples/hospital/authoring.mjs   (no DB, no build — pure generation and verification)
import { genHandler, validateHreq, verifyHandler } from '../../packages/authoring/src/index.mjs';

// ── domain swap: the hospital's closed catalog (same shape as any host whitelist, hospital data) ──
//  update = editable columns · softDeleteCol = soft-delete marker column · hardDelete = opt-in to physical deletion
const wl = {
  patient:      { pk: 'patient_id', list: ['patient_id', 'mrn', 'name', 'dept_code'], insert: ['mrn', 'name', 'dept_code'], update: ['name', 'dept_code'], softDeleteCol: 'is_deleted' },
  prescription: { pk: 'rx_id',      list: ['rx_id', 'patient_id', 'drug', 'dept_code'], insert: ['patient_id', 'drug', 'dept_code'], update: ['drug'], hardDelete: true },
};
const perms = { CHART_VIEW: { write: false }, CHART_EDIT: { write: true }, RX_PRESCRIBE: { write: true }, RX_CANCEL: { write: true } };
const cat = { wl, schema: 'hospital', runtimeImport: '@cosmo-loop/action-gate' };

let pass = 0, tot = 0;
const chk = (l, c, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

console.log('== examples/hospital (authoring) — @cosmo-loop/action-gate-authoring with the hospital catalog injected (full CRUD) ==\n');

// ── hreq specs (references into the closed catalog only) ──
const chartList = {
  name: 'Chart.listView', kind: 'query', permission: 'CHART_VIEW',
  input: { dept: { type: 'string' } },
  pg: { op: 'listScoped', table: 'patient', columns: ['patient_id', 'name', 'dept_code'], orderBy: 'name', filters: [{ col: 'dept_code', input: 'dept' }] },
};
const chartDetail = { // getScoped = single-row detail
  name: 'Chart.detail', kind: 'query', permission: 'CHART_VIEW',
  input: { patientId: { type: 'number', required: true } },
  pg: { op: 'getScoped', table: 'patient', key: 'patientId', columns: ['patient_id', 'mrn', 'name', 'dept_code'] },
};
const rxCreate = {
  name: 'Rx.create', kind: 'command', permission: 'RX_PRESCRIBE',
  input: { patientId: { type: 'number', required: true }, drug: { type: 'string', required: true }, dept: { type: 'string', required: true } },
  pg: { op: 'insertScoped', table: 'prescription', values: { patient_id: 'patientId', drug: 'drug', dept_code: 'dept' } },
};
const patientRename = { // updateScoped
  name: 'Patient.rename', kind: 'command', permission: 'CHART_EDIT',
  input: { patientId: { type: 'number', required: true }, name: { type: 'string', required: true } },
  pg: { op: 'updateScoped', table: 'patient', key: 'patientId', set: { name: 'name' } },
};
const patientArchive = { // deleteScoped soft (mode omitted → soft) — patient.softDeleteCol=is_deleted
  name: 'Patient.archive', kind: 'command', permission: 'CHART_EDIT',
  input: { patientId: { type: 'number', required: true } },
  pg: { op: 'deleteScoped', table: 'patient', key: 'patientId' },
};
const rxCancel = { // deleteScoped hard (opt-in) — prescription.hardDelete=true
  name: 'Rx.cancel', kind: 'command', permission: 'RX_CANCEL',
  input: { rxId: { type: 'number', required: true } },
  pg: { op: 'deleteScoped', table: 'prescription', key: 'rxId', mode: 'hard' },
};

console.log('[0] input gate validateHreq (hospital catalog) — 5 ops');
chk('Chart.listView (list) → passes', validateHreq(chartList, { wl, perms }).length === 0);
chk('Chart.detail (get) → passes', validateHreq(chartDetail, { wl, perms }).length === 0, validateHreq(chartDetail, { wl, perms }).join('; '));
chk('Rx.create (insert) → passes', validateHreq(rxCreate, { wl, perms }).length === 0);
chk('Patient.rename (update) → passes', validateHreq(patientRename, { wl, perms }).length === 0, validateHreq(patientRename, { wl, perms }).join('; '));
chk('Patient.archive (delete soft) → passes', validateHreq(patientArchive, { wl, perms }).length === 0, validateHreq(patientArchive, { wl, perms }).join('; '));
chk('Rx.cancel (delete hard) → passes', validateHreq(rxCancel, { wl, perms }).length === 0, validateHreq(rxCancel, { wl, perms }).join('; '));

console.log('\n[1] generation genHandler (hospital schema injected)');
const listSrc = genHandler(chartList, cat);
const detailSrc = genHandler(chartDetail, cat);
const insertSrc = genHandler(rxCreate, cat);
const updateSrc = genHandler(patientRename, cat);
const softSrc = genHandler(patientArchive, cat);
const hardSrc = genHandler(rxCancel, cat);
chk('list → hospital.patient SELECT', listSrc.includes('FROM hospital.patient') && listSrc.includes('defineHandler'));
chk('get → single row WHERE t.patient_id = $2', detailSrc.includes('WHERE t.patient_id = $2') && detailSrc.includes('rows[0] ?? null'));
chk('insert → hospital.prescription INSERT + @cosmo-loop/action-gate import', insertSrc.includes('INSERT INTO hospital.prescription') && insertSrc.includes("from '@cosmo-loop/action-gate'"));
chk('update → hospital.patient UPDATE + tenant guard', updateSrc.includes('UPDATE hospital.patient t') && updateSrc.includes('t.tenant_id = me.tenant_id'));
chk('delete soft → is_deleted = true UPDATE + tenant guard', softSrc.includes('SET is_deleted = true') && softSrc.includes('t.tenant_id = me.tenant_id'));
chk('delete hard → DELETE FROM hospital.prescription + tenant guard', hardSrc.includes('DELETE FROM hospital.prescription t') && hardSrc.includes('t.tenant_id = me.tenant_id'));
chk('the 3 generated commands state scopeExempt per op', /scopeExempt: 'updateScoped=/.test(updateSrc) && /scopeExempt: 'deleteScoped=/.test(softSrc) && /scopeExempt: 'deleteScoped=/.test(hardSrc));

console.log('\n[2] output gate verifyHandler (re-checks the generated source) — 0 violations across 6');
for (const [n, s] of [['list', listSrc], ['get', detailSrc], ['insert', insertSrc], ['update', updateSrc], ['soft', softSrc], ['hard', hardSrc]]) {
  chk(`${n} → 0 violations`, verifyHandler(s).length === 0, verifyHandler(s).join('; '));
}

console.log('\n[negative] the gates are not vacuous — domain-independent blocking + fail-safe delete policy');
chk('table outside the catalog → validateHreq rejects', validateHreq({ name: 'X.y', kind: 'query', pg: { op: 'listScoped', table: 'secret', columns: ['x'] } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)));
chk('write op (update) with a read-only perm → rejected', validateHreq({ ...patientRename, permission: 'CHART_VIEW' }, { wl, perms }).some((m) => /read-only permission/.test(m)));
chk('update column outside the catalog (mrn) → rejected', validateHreq({ ...patientRename, pg: { op: 'updateScoped', table: 'patient', key: 'patientId', set: { mrn: 'name' } } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)));
chk('soft delete on a table without softDeleteCol (prescription) → rejected', validateHreq({ name: 'Rx.softdel', kind: 'command', permission: 'RX_CANCEL', input: { rxId: { type: 'number' } }, pg: { op: 'deleteScoped', table: 'prescription', key: 'rxId' } }, { wl, perms }).some((m) => /does not allow soft delete/.test(m)));
chk('hard delete on a table that did not opt in (patient) → rejected', validateHreq({ ...patientArchive, pg: { op: 'deleteScoped', table: 'patient', key: 'patientId', mode: 'hard' } }, { wl, perms }).some((m) => /does not allow hard delete/.test(m)));
chk('generated source with string interpolation injected → verifyHandler blocks', verifyHandler(listSrc.replace('ctx.db(`SELECT', 'ctx.db(`SELECT ${input.dept}')).length > 0);
chk('UPDATE tampered to drop the tenant guard → verifyHandler blocks', verifyHandler(updateSrc.replace('AND t.tenant_id = me.tenant_id', '')).some((m) => /tenant guard/.test(m)));
chk('table "constructor" → validateHreq returns errors (own-property lookup, no TypeError)', (() => { try { return validateHreq({ ...chartList, pg: { ...chartList.pg, table: 'constructor' } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)); } catch { return false; } })());
chk('permission "toString" → not in the catalogue', validateHreq({ ...chartList, permission: 'toString' }, { wl, perms }).some((m) => /permission not in the catalogue/.test(m)));
chk('no catalog injected → genHandler throws', (() => { try { genHandler(rxCreate, { schema: 'x' }); return false; } catch { return true; } })());

console.log(`\n${pass}/${tot} PASS — generator (genHandler·validateHreq·verifyHandler) untouched, hospital catalog injected only · full CRUD`);
process.exit(pass === tot ? 0 : 1);
