/**
 * examples/school — a school-grades domain onboarded by following docs/WRITING_A_HOST.md alone.
 *  Zero edits to the core (packages/core). Injected: schema school_hc · permissions (GRADE_) · scope dimension CLASS.
 *  ★After hospital (DEPT) and library (BRANCH), this example additionally proves:
 *   declared GuardPolicy blocking (grades A–F are a natural closed set) · observed values capped at MEDIUM ·
 *   all-unique free text demoted · non-blocking advice.
 *  Run (repo root): ACTIONGATE_TEST_DB=1 PGPASSWORD=… npm test -- school-smoke
 */
import { runHandler, defineHandler, learnFromEvents, guard, makeInputGuard, invalidateGuard, loadProfiles } from '../../packages/core/src/index';
import { makeScopeEnforce, invalidatePdp } from '../../packages/core/src/pdp/index';
import { advise, newAdviceSession, adviceKey } from '../../packages/core/src/advise/index';
import type { GuardEvent } from '../../packages/core/src/index';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg');

const S = 'school_hc';
const DDL = `
DROP SCHEMA IF EXISTS ${S} CASCADE;
CREATE SCHEMA ${S};
SET search_path = ${S};
CREATE TABLE tenant(tenant_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code text UNIQUE);
CREATE TABLE app_user(user_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id bigint NOT NULL REFERENCES tenant, login_id text, UNIQUE(tenant_id,user_id));
CREATE TABLE role(role_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id bigint NOT NULL REFERENCES tenant, code text, UNIQUE(tenant_id,role_id));
CREATE TABLE permission(perm_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id bigint NOT NULL REFERENCES tenant, code text, is_write boolean NOT NULL DEFAULT false, UNIQUE(tenant_id,perm_id));
CREATE TABLE user_role(tenant_id bigint NOT NULL, user_id bigint NOT NULL, role_id bigint NOT NULL, PRIMARY KEY(user_id,role_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES app_user(tenant_id,user_id), FOREIGN KEY(tenant_id,role_id) REFERENCES role(tenant_id,role_id));
CREATE TABLE role_permission(tenant_id bigint NOT NULL, role_id bigint NOT NULL, perm_id bigint NOT NULL, effect text NOT NULL DEFAULT 'allow', PRIMARY KEY(role_id,perm_id),
  FOREIGN KEY(tenant_id,role_id) REFERENCES role(tenant_id,role_id), FOREIGN KEY(tenant_id,perm_id) REFERENCES permission(tenant_id,perm_id));
CREATE TABLE user_permission_deny(tenant_id bigint NOT NULL, user_id bigint NOT NULL, perm_id bigint NOT NULL, PRIMARY KEY(user_id,perm_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES app_user(tenant_id,user_id), FOREIGN KEY(tenant_id,perm_id) REFERENCES permission(tenant_id,perm_id));
CREATE TABLE role_scope(role_id bigint NOT NULL REFERENCES role, scope_type text, scope_value text, PRIMARY KEY(role_id,scope_type,scope_value));
CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, event text NOT NULL, detail jsonb NOT NULL);
CREATE TABLE grade_record(grade_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id bigint NOT NULL REFERENCES tenant, student_no text, subject text, grade text, class_code text);
`;

async function main() {
  // This script drops and recreates the schema school_hc: it touches a database only when asked to explicitly.
  if (process.env.ACTIONGATE_TEST_DB !== '1') {
    console.log('school-smoke: not run — it drops and recreates the schema school_hc on the PostgreSQL server the PG* variables name. Set ACTIONGATE_TEST_DB=1 to run it.');
    return process.exit(0);
  }
  // Credentials come only from the PG* variables: pg reads PGPASSWORD itself, so no password is written here. Host and port
  // default to the server the test runner probes before it runs this script (localhost:5432).
  const env = process.env;
  const c = new Client({ host: env.PGHOST || 'localhost', port: Number(env.PGPORT) || 5432, user: env.PGUSER || 'postgres', database: env.PGDATABASE || 'postgres' });
  await c.connect();
  const q = (sql: string, p?: any[]) => c.query(sql, p).then((r: any) => r.rows);
  let pass = 0, tot = 0;
  const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

  try {
    console.log('== examples/school — onboarding with scope dimension CLASS: runtime + PDP · declared/observed/demoted guard · advice ==\n');
    await c.query(DDL); await c.query(`SET search_path = ${S}`);
    const [t] = await q(`INSERT INTO tenant(code) VALUES('SCH') RETURNING tenant_id`); const T = t.tenant_id;
    const [u] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'teacher_kim') RETURNING user_id`, [T]);
    const [r] = await q(`INSERT INTO role(tenant_id,code) VALUES($1,'TEACHER_3_1') RETURNING role_id`, [T]);
    const [p] = await q(`INSERT INTO permission(tenant_id,code,is_write) VALUES($1,'GRADE_MANAGE',true) RETURNING perm_id`, [T]);
    await q(`INSERT INTO role_permission(tenant_id,role_id,perm_id) VALUES($1,$2,$3)`, [T, r.role_id, p.perm_id]);
    await q(`INSERT INTO user_role(tenant_id,user_id,role_id) VALUES($1,$2,$3)`, [T, u.user_id, r.role_id]);
    await q(`INSERT INTO role_scope(role_id,scope_type,scope_value) VALUES($1,'CLASS','3-1')`, [r.role_id]);

    invalidatePdp();
    const src = { schema: S, scopeType: 'CLASS' }; // ← the whole injection: schema name + scope dimension
    // one handle for the whole run: the PDP and the input guard cache per handle
    const pg = (sql: string, pp?: any[]) => q(sql, pp);
    // the core passes the scope type each handler declares; makeScopeEnforce asks the policy in that dimension
    const scopeEnforce = makeScopeEnforce(pg, src);
    const deps: any = { db: pg, audit: () => {}, scopeEnforce };
    const Assign = defineHandler({
      name: 'Grade.assign', kind: 'command', permission: 'GRADE_MANAGE', scope: { type: 'CLASS', field: 'classCode' },
      input: { classCode: { type: 'string', required: true }, studentNo: { type: 'string', required: true }, grade: { type: 'string', required: true } },
      async run() { return { ok: true }; },
    });
    const prin = { id: String(u.user_id), ip: 't', perms: ['GRADE_MANAGE'] };
    const run = (input: any) => runHandler(Assign, input, prin, deps, () => Date.now());

    console.log('[1] runtime + PDP — scope dimension CLASS (after hospital DEPT and library BRANCH)');
    chk('teacher@3-1 entering a grade for 3-1 → success', (await run({ classCode: '3-1', studentNo: 'S001', grade: 'A' })).success === true);
    chk('teacher@3-1 entering a grade for 3-2 → DENIED (out of scope)', (await run({ classCode: '3-2', studentNo: 'S001', grade: 'A' })).code === 'DENIED');
    chk('missing required input → INVALID (core unchanged)', (await run({ classCode: '3-1', studentNo: 'S001' })).code === 'INVALID');
    await q(`INSERT INTO user_permission_deny(tenant_id,user_id,perm_id) VALUES($1,$2,$3)`, [T, u.user_id, p.perm_id]);
    chk('a user deny added without invalidatePdp() is not seen yet (cached policy)', (await run({ classCode: '3-1', studentNo: 'S001', grade: 'A' })).success === true);
    invalidatePdp();
    chk('after invalidatePdp(): the user deny wins over the role allow → DENIED', (await run({ classCode: '3-1', studentNo: 'S001', grade: 'A' })).code === 'DENIED');
    await q(`DELETE FROM user_permission_deny WHERE user_id=$1`, [u.user_id]);
    invalidatePdp();

    console.log('\n[2] input guard — only declarations (closedDomains) block, observations cap at MEDIUM, all-unique is demoted');
    // 20 observed events: grade A/B (declared), subject with 2 values (low cardinality), memo all unique (free text)
    const events: GuardEvent[] = Array.from({ length: 20 }, (_, i) => ({
      key: 'Grade.assign',
      fields: { grade: i % 2 ? 'A' : 'B', subject: i % 2 ? 'MATH' : 'ENG', memo: `note-${i}-${i * 7}` },
    }));
    const profiles = learnFromEvents(events);
    const policy = { closedDomains: { 'Grade.assign.grade': ['A', 'B', 'C', 'D', 'F'] } };
    const gOk = guard(profiles, 'Grade.assign', { grade: 'D' }, policy);
    chk("'D' inside the declared set (absent from the sample) → passes (membership is deterministic, sample-independent)", gOk.level === 'NONE');
    const gBad = guard(profiles, 'Grade.assign', { grade: 'Z' }, policy);
    chk("declared violation 'Z' → HIGH block (src=declared)", gBad.level === 'HIGH' && gBad.reasons[0]?.src === 'declared');
    const gObs = guard(profiles, 'Grade.assign', { subject: 'SCIENCE' }, policy);
    chk("new value 'SCIENCE' on an undeclared observed field → capped at MEDIUM (no block)", gObs.level === 'MEDIUM' && gObs.reasons[0]?.src === 'observed');
    const gMemo = guard(profiles, 'Grade.assign', { memo: 'brand-new-note' }, policy);
    chk('new value on an all-unique free-text field (memo) → demoted to LOW (incident feedback rule)', gMemo.level === 'LOW');

    console.log('\n[3] advice — non-blocking · budget · dismiss (only MEDIUM draws advice)');
    const sess = newAdviceSession();
    const items1 = advise(gObs, { subject: 'SCIENCE' }, sess);
    chk('MEDIUM observed suspicion → 1 advice item (non-blocking)', items1.length === 1 && !('block' in (items1[0] as any)));
    const items2 = advise(guard(profiles, 'Grade.assign', { subject: 'ART' }, policy), { subject: 'ART' }, sess);
    chk('advice again on the same action → 0 items (session budget of 1 spent)', items2.length === 0);
    const sessD = newAdviceSession([adviceKey('Grade.assign', 'subject', 'SCIENCE')]);
    chk('session seeded with a dismiss → 0 items for the same (field, value)', advise(gObs, { subject: 'SCIENCE' }, sessD).length === 0);
    chk('LOW demotion (memo) → not an advice target (non-intrusive)', advise(gMemo, { memo: 'brand-new-note' }, newAdviceSession()).length === 0);

    console.log('\n[4] makeInputGuard against a real audit table — the loader SQL, learning filter and caller-safe reasons');
    // 40 successful commands by other teachers (qty-like score field 50..89, subject from a small set) + flagged and failed rows
    for (let i = 0; i < 40; i++) {
      await q(`INSERT INTO audit_log(event, detail) VALUES('Grade.assign', $1)`, [{ ok: true, guardLevel: 'NONE', input: { score: 50 + i, subject: i % 2 ? 'MATH' : 'ENG', grade: 'A' } }]);
    }
    await q(`INSERT INTO audit_log(event, detail) VALUES('Grade.assign', $1)`, [{ ok: true, guardLevel: 'MEDIUM', input: { score: 5000, subject: 'POISON' } }]);
    await q(`INSERT INTO audit_log(event, detail) VALUES('Grade.assign', $1)`, [{ ok: false, input: { score: 7000 } }]);
    process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
    const ig = makeInputGuard(pg, policy, { table: `${S}.audit_log` });
    const hi = await ig('Grade.assign', { score: 990 });
    chk('score 990 against an observed 50..89 → HIGH, blocks under enforce', hi.level === 'HIGH' && hi.block === true, hi.top ?? '');
    // a flagged execution is admitted field by field: its outlying score stays out, its executed subject is learned
    chk("the flagged row's outlying score (5000) and the failed row (7000) were not learned", (await ig('Grade.assign', { score: 5000 })).level === 'HIGH');
    chk('the flagged row\'s executed subject was learned (exclusion is per field, not per event)', (await ig('Grade.assign', { subject: 'POISON' })).level === 'NONE');
    const sci = await ig('Grade.assign', { subject: 'SCIENCE', score: 990 });
    chk("reasons name the caller's own values only — no other teacher's subject, no observed maximum", !/MATH|ENG|89/.test(sci.reasons.join(' ')), sci.reasons.join(' | '));
    chk('operators get the statistics in detail', sci.detail.some((d) => /max=89/.test(d)));
    chk('declared closed set judged from the policy (grade Z → HIGH)', (await ig('Grade.assign', { grade: 'Z' })).level === 'HIGH');
    chk('an optional declared field left empty → NONE', (await ig('Grade.assign', { grade: null, score: 60 })).level === 'NONE');
    for (let i = 0; i < 40; i++) await q(`INSERT INTO audit_log(event, detail) VALUES('Grade.assign', $1)`, [{ ok: true, guardLevel: 'NONE', input: { score: 900 + i } }]);
    chk('new history is not seen before the TTL or an invalidation (cached per guard)', (await ig('Grade.assign', { score: 990 })).level === 'HIGH');
    invalidateGuard();
    chk('after invalidateGuard(): 990 is within the learned range', (await ig('Grade.assign', { score: 990 })).level !== 'HIGH');
    // ★the learning loop keeps widening once the guard is on: every row below is flagged (the memo is always new),
    //  yet the steady growth of score is learned; an isolated slip executed in shadow mode is not
    for (let i = 0; i < 60; i++) await q(`INSERT INTO audit_log(event, detail) VALUES('Grade.assign', $1)`, [{ ok: true, guardLevel: 'LOW', input: { score: 940 + i * 20, memo: `note ${i}` } }]);
    await q(`INSERT INTO audit_log(event, detail) VALUES('Grade.assign', $1)`, [{ ok: true, guardLevel: 'HIGH', input: { score: 990000 } }]);
    invalidateGuard();
    chk('★growth carried only by flagged executions is learned (2100 → NONE)', (await ig('Grade.assign', { score: 2100 })).level === 'NONE');
    chk('★the shadow-executed slip (990000) is not learned → still HIGH', (await ig('Grade.assign', { score: 990000 })).level === 'HIGH');
    const recent = await loadProfiles(pg, { table: `${S}.audit_log`, orderBy: 'id', maxRows: 30 }) as any;
    chk('maxRows with orderBy reads only the most recent rows on PostgreSQL', recent['Grade.assign']?.score?.n === 29 && recent['Grade.assign'].score.min >= 1540, JSON.stringify(recent['Grade.assign']?.score));
    const byCtid = await loadProfiles(pg, { table: `${S}.audit_log`, maxRows: 30 }) as any;
    chk('the default recency order (ctid) runs on PostgreSQL and picks the same rows', byCtid['Grade.assign']?.score?.min === recent['Grade.assign']?.score?.min);
    // the window is taken per action: a burst of another command newer than every grade row must not push Grade.assign's history out
    for (let i = 0; i < 35; i++) await q(`INSERT INTO audit_log(event, detail) VALUES('Attendance.mark', $1)`, [{ ok: true, guardLevel: 'NONE', input: { status: 'P' } }]);
    const flooded = await loadProfiles(pg, { table: `${S}.audit_log`, orderBy: 'id', maxRows: 30 }) as any;
    chk('the maxRows window is per action on PostgreSQL: 35 newer rows of another event leave the Grade.assign profile unchanged',
      JSON.stringify(flooded['Grade.assign']?.score) === JSON.stringify(recent['Grade.assign']?.score) && flooded['Attendance.mark']?.status !== undefined,
      JSON.stringify(flooded['Grade.assign']?.score));
    delete process.env.ACTIONGATE_GUARD_ENFORCE;

    console.log(`\n${pass}/${tot} PASS — zero core edits, zero workarounds; onboarded by the docs/WRITING_A_HOST.md procedure alone`);
  } finally {
    invalidatePdp();
    await c.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`).catch(() => {});
    await c.end();
  }
  process.exit(pass === tot ? 0 : 1);
}
main().catch((e) => { console.error('SMOKE_ERR', e?.message || e); process.exit(1); });
