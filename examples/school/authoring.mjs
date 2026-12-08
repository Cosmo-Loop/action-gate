// examples/school (authoring) — drives @cosmo-loop/action-gate-authoring with an injected school catalog (full CRUD).
//  ★Code-identical to the hospital and library examples; **only the data is the school's** (schema school). The generated
//   handlers are tenant-scoped only: the school's CLASS scope dimension is not enforced by generated code.
//   Zero edits to the generator (genHandler·validateHreq·verifyHandler); follows the docs/WRITING_A_HOST.md procedure as written.
//  Run: node examples/school/authoring.mjs   (no DB, no build — pure generation and verification)
import { genHandler, validateHreq, verifyHandler } from '../../packages/authoring/src/index.mjs';

// ── domain swap: the school's closed catalog ──
const wl = {
  student: { pk: 'student_id', list: ['student_id', 'name', 'class_code'], insert: ['name', 'class_code'], update: ['name', 'class_code'], softDeleteCol: 'is_removed' },
  grade_record: { pk: 'grade_id', list: ['grade_id', 'student_id', 'subject', 'grade', 'class_code'], insert: ['student_id', 'subject', 'grade', 'class_code'], update: ['grade'], hardDelete: true },
};
const perms = { STUDENT_VIEW: { write: false }, STUDENT_EDIT: { write: true }, GRADE_MANAGE: { write: true }, GRADE_CANCEL: { write: true } };
const cat = { wl, schema: 'school', runtimeImport: '@cosmo-loop/action-gate' };

let pass = 0, tot = 0;
const chk = (l, c, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

console.log('== examples/school (authoring) — @cosmo-loop/action-gate-authoring with the school catalog injected (full CRUD) ==\n');

const stuList = {
  name: 'Student.listView', kind: 'query', permission: 'STUDENT_VIEW',
  input: { classCode: { type: 'string' } },
  pg: { op: 'listScoped', table: 'student', columns: ['student_id', 'name', 'class_code'], orderBy: 'name', filters: [{ col: 'class_code', input: 'classCode' }] },
};
const stuDetail = {
  name: 'Student.detail', kind: 'query', permission: 'STUDENT_VIEW',
  input: { studentId: { type: 'number', required: true } },
  pg: { op: 'getScoped', table: 'student', key: 'studentId', columns: ['student_id', 'name', 'class_code'] },
};
const gradeAssign = {
  name: 'Grade.assign', kind: 'command', permission: 'GRADE_MANAGE',
  input: { studentId: { type: 'number', required: true }, subject: { type: 'string', required: true }, grade: { type: 'string', required: true }, classCode: { type: 'string', required: true } },
  pg: { op: 'insertScoped', table: 'grade_record', values: { student_id: 'studentId', subject: 'subject', grade: 'grade', class_code: 'classCode' } },
};
const stuTransfer = {
  name: 'Student.transfer', kind: 'command', permission: 'STUDENT_EDIT',
  input: { studentId: { type: 'number', required: true }, classCode: { type: 'string', required: true } },
  pg: { op: 'updateScoped', table: 'student', key: 'studentId', set: { class_code: 'classCode' } },
};
const stuRemove = { // soft — student.softDeleteCol=is_removed
  name: 'Student.remove', kind: 'command', permission: 'STUDENT_EDIT',
  input: { studentId: { type: 'number', required: true } },
  pg: { op: 'deleteScoped', table: 'student', key: 'studentId' },
};
const gradeCancel = { // hard — grade_record.hardDelete=true
  name: 'Grade.cancel', kind: 'command', permission: 'GRADE_CANCEL',
  input: { gradeId: { type: 'number', required: true } },
  pg: { op: 'deleteScoped', table: 'grade_record', key: 'gradeId', mode: 'hard' },
};

console.log('[0] input gate validateHreq (school catalog) — 5 ops');
chk('Student.listView (list) → passes', validateHreq(stuList, { wl, perms }).length === 0);
chk('Student.detail (get) → passes', validateHreq(stuDetail, { wl, perms }).length === 0, validateHreq(stuDetail, { wl, perms }).join('; '));
chk('Grade.assign (insert) → passes', validateHreq(gradeAssign, { wl, perms }).length === 0, validateHreq(gradeAssign, { wl, perms }).join('; '));
chk('Student.transfer (update) → passes', validateHreq(stuTransfer, { wl, perms }).length === 0, validateHreq(stuTransfer, { wl, perms }).join('; '));
chk('Student.remove (delete soft) → passes', validateHreq(stuRemove, { wl, perms }).length === 0, validateHreq(stuRemove, { wl, perms }).join('; '));
chk('Grade.cancel (delete hard) → passes', validateHreq(gradeCancel, { wl, perms }).length === 0, validateHreq(gradeCancel, { wl, perms }).join('; '));

console.log('\n[1] generation genHandler (school schema injected)');
const listSrc = genHandler(stuList, cat);
const detailSrc = genHandler(stuDetail, cat);
const insertSrc = genHandler(gradeAssign, cat);
const updateSrc = genHandler(stuTransfer, cat);
const softSrc = genHandler(stuRemove, cat);
const hardSrc = genHandler(gradeCancel, cat);
chk('list → school.student SELECT', listSrc.includes('FROM school.student') && listSrc.includes('defineHandler'));
chk('get → single row WHERE t.student_id = $2', detailSrc.includes('WHERE t.student_id = $2') && detailSrc.includes('rows[0] ?? null'));
chk('insert → school.grade_record INSERT + @cosmo-loop/action-gate import', insertSrc.includes('INSERT INTO school.grade_record') && insertSrc.includes("from '@cosmo-loop/action-gate'"));
chk('update → school.student UPDATE + tenant guard', updateSrc.includes('UPDATE school.student t') && updateSrc.includes('t.tenant_id = me.tenant_id'));
chk('delete soft → is_removed = true UPDATE + tenant guard', softSrc.includes('SET is_removed = true') && softSrc.includes('t.tenant_id = me.tenant_id'));
chk('delete hard → DELETE FROM school.grade_record + tenant guard', hardSrc.includes('DELETE FROM school.grade_record t') && hardSrc.includes('t.tenant_id = me.tenant_id'));
chk('the 3 generated commands state scopeExempt per op', /scopeExempt: 'updateScoped=/.test(updateSrc) && /scopeExempt: 'deleteScoped=/.test(softSrc) && /scopeExempt: 'deleteScoped=/.test(hardSrc));

console.log('\n[2] output gate verifyHandler (re-checks the generated source) — 0 violations across 6');
for (const [n, s] of [['list', listSrc], ['get', detailSrc], ['insert', insertSrc], ['update', updateSrc], ['soft', softSrc], ['hard', hardSrc]]) {
  chk(`${n} → 0 violations`, verifyHandler(s).length === 0, verifyHandler(s).join('; '));
}

console.log('\n[negative] the gates are not vacuous — domain-independent blocking + fail-safe delete policy');
chk('table outside the catalog → validateHreq rejects', validateHreq({ name: 'X.y', kind: 'query', pg: { op: 'listScoped', table: 'secret', columns: ['x'] } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)));
chk('write op (update) with a read-only perm → rejected', validateHreq({ ...stuTransfer, permission: 'STUDENT_VIEW' }, { wl, perms }).some((m) => /read-only permission/.test(m)));
chk('update column outside the catalog (student_id) → rejected', validateHreq({ ...stuTransfer, pg: { op: 'updateScoped', table: 'student', key: 'studentId', set: { student_id: 'classCode' } } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)));
chk('soft delete on a table without softDeleteCol (grade_record) → rejected', validateHreq({ name: 'Grade.softdel', kind: 'command', permission: 'GRADE_CANCEL', input: { gradeId: { type: 'number' } }, pg: { op: 'deleteScoped', table: 'grade_record', key: 'gradeId' } }, { wl, perms }).some((m) => /does not allow soft delete/.test(m)));
chk('hard delete on a table that did not opt in (student) → rejected', validateHreq({ ...stuRemove, pg: { op: 'deleteScoped', table: 'student', key: 'studentId', mode: 'hard' } }, { wl, perms }).some((m) => /does not allow hard delete/.test(m)));
chk('generated source with string interpolation injected → verifyHandler blocks', verifyHandler(listSrc.replace('ctx.db(`SELECT', 'ctx.db(`SELECT ${input.classCode}')).length > 0);
chk('UPDATE tampered to drop the tenant guard → verifyHandler blocks', verifyHandler(updateSrc.replace('AND t.tenant_id = me.tenant_id', '')).some((m) => /tenant guard/.test(m)));
chk('table "constructor" → validateHreq returns errors (own-property lookup, no TypeError)', (() => { try { return validateHreq({ ...stuList, pg: { ...stuList.pg, table: 'constructor' } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)); } catch { return false; } })());
chk('permission "toString" → not in the catalogue', validateHreq({ ...stuList, permission: 'toString' }, { wl, perms }).some((m) => /permission not in the catalogue/.test(m)));
chk('no catalog injected → genHandler throws', (() => { try { genHandler(gradeAssign, { schema: 'x' }); return false; } catch { return true; } })());
// regression: DDL and TRUNCATE verbs, which genHandler never emits, are caught in a tampered source
chk('DDL injected (DROP TABLE) → verifyHandler blocks', verifyHandler(listSrc.replace('ctx.db(`SELECT', 'ctx.db(`DROP TABLE school.student; SELECT')).some((m) => /DDL is forbidden/.test(m)));
chk('TRUNCATE injected → verifyHandler blocks', verifyHandler(listSrc.replace('ctx.db(`SELECT', 'ctx.db(`TRUNCATE school.student; SELECT')).some((m) => /TRUNCATE is forbidden/.test(m)));

console.log(`\n${pass}/${tot} PASS — school: same generator as hospital and library, only the catalog injected`);
process.exit(pass === tot ? 0 : 1);
