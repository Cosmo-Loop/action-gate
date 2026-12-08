/**
 * examples/hospital — a hospital domain adapter that drives @cosmo-loop/action-gate by injection only.
 *  Zero edits to the core (packages/core). The domain contributes a schema, permissions (RX_/CHART_) and the scope
 *  dimension DEPT (department) — nothing else.
 *  ★A high-stakes domain: autonomous prescribing is structurally impossible (copilot) · fabricated clinical advice is dropped (claim gate).
 *  Run (repo root): ACTIONGATE_TEST_DB=1 PGPASSWORD=… npm test -- hospital-smoke
 *   (pg resolves from node_modules after npm install; the core's only runtime dependency is axios, and casbin is an optional
 *   peer that the pdp entry needs)
 */
import { runHandler, defineHandler, HandlerRegistry, guard, learnFromEvents, runCopilot, heuristicModel, verifyClaim, tokenize } from '../../packages/core/src/index';
import { makeScopeEnforce, invalidatePdp } from '../../packages/core/src/pdp/index';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg');

const S = 'hospital_hc'; // scratch schema, dropped before and after the run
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
CREATE TABLE patient(patient_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id bigint NOT NULL REFERENCES tenant, name text, dept_code text);
`;

async function main() {
  // This script drops and recreates the schema hospital_hc: it touches a database only when asked to explicitly.
  if (process.env.ACTIONGATE_TEST_DB !== '1') {
    console.log('hospital-smoke: not run — it drops and recreates the schema hospital_hc on the PostgreSQL server the PG* variables name. Set ACTIONGATE_TEST_DB=1 to run it.');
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
    console.log('== @cosmo-loop/action-gate standalone proof — the whole pipeline from the package barrel alone (hospital domain) ==\n');
    await c.query(DDL); await c.query(`SET search_path = ${S}`);
    const [t] = await q(`INSERT INTO tenant(code) VALUES('HOSP') RETURNING tenant_id`); const T = t.tenant_id;
    const [uDoc] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'dr') RETURNING user_id`, [T]);
    const [uNur] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'nurse') RETURNING user_id`, [T]);
    const [rDoc] = await q(`INSERT INTO role(tenant_id,code) VALUES($1,'DOC_INTERNAL') RETURNING role_id`, [T]);
    const [pRx] = await q(`INSERT INTO permission(tenant_id,code,is_write) VALUES($1,'RX_PRESCRIBE',true) RETURNING perm_id`, [T]);
    await q(`INSERT INTO role_permission(tenant_id,role_id,perm_id) VALUES($1,$2,$3)`, [T, rDoc.role_id, pRx.perm_id]);
    await q(`INSERT INTO user_role(tenant_id,user_id,role_id) VALUES($1,$2,$3)`, [T, uDoc.user_id, rDoc.role_id]);
    await q(`INSERT INTO role_scope(role_id,scope_type,scope_value) VALUES($1,'DEPT','INTERNAL')`, [rDoc.role_id]);
    await q(`INSERT INTO patient(tenant_id,name,dept_code) VALUES($1,'홍길동','INTERNAL')`, [T]);

    // ── PDP: the package's makeScopeEnforce over a PdpSource (DEPT) ──
    invalidatePdp();
    const src = { schema: S, scopeType: 'DEPT' };
    // one handle for the whole run: the PDP caches policy per handle, so a fresh closure per call would reload every time
    const pg = (sql: string, p?: any[]) => q(sql, p);
    // the core passes the scope type each handler declares; makeScopeEnforce asks the policy in that dimension
    const scopeEnforce = makeScopeEnforce(pg, src);
    const deps: any = { db: pg, audit: () => {}, scopeEnforce };

    // ── runtime: the package's runHandler + defineHandler ──
    const Rx = defineHandler({
      name: 'Rx.prescribe', kind: 'command', permission: 'RX_PRESCRIBE', scope: { type: 'DEPT', field: 'dept' },
      input: { dept: { type: 'string', required: true }, drug: { type: 'string', required: true } },
      async run(ctx: any) { return { ok: true }; },
    });
    const prin = (id: string) => ({ id, ip: 't', perms: ['RX_PRESCRIBE'] });
    const run = (id: string, input: any) => runHandler(Rx, input, prin(id), deps, () => Date.now());

    console.log('[runtime + PDP] execution and authorisation (runHandler · enforceScope DEPT)');
    chk('internist prescribing in INTERNAL → success', (await run(String(uDoc.user_id), { dept: 'INTERNAL', drug: '아스피린' })).success === true);
    chk('internist prescribing in SURGERY → DENIED (out of scope)', (await run(String(uDoc.user_id), { dept: 'SURGERY', drug: 'x' })).code === 'DENIED');
    chk('user without the permission → DENIED (fail-safe)', (await run(String(uNur.user_id), { dept: 'INTERNAL', drug: 'x' })).code === 'DENIED');

    console.log('\n[deny wins] a user deny and a role deny each override the role allow (real policy tables)');
    const [uSus] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'dr_suspended') RETURNING user_id`, [T]);
    const [uLock] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'dr_locked') RETURNING user_id`, [T]);
    const [rLock] = await q(`INSERT INTO role(tenant_id,code) VALUES($1,'RX_LOCKED') RETURNING role_id`, [T]);
    for (const uid of [uSus.user_id, uLock.user_id]) await q(`INSERT INTO user_role(tenant_id,user_id,role_id) VALUES($1,$2,$3)`, [T, uid, rDoc.role_id]);
    await q(`INSERT INTO user_role(tenant_id,user_id,role_id) VALUES($1,$2,$3)`, [T, uLock.user_id, rLock.role_id]);
    await q(`INSERT INTO role_permission(tenant_id,role_id,perm_id,effect) VALUES($1,$2,$3,'deny')`, [T, rLock.role_id, pRx.perm_id]);
    await q(`INSERT INTO user_permission_deny(tenant_id,user_id,perm_id) VALUES($1,$2,$3)`, [T, uSus.user_id, pRx.perm_id]);
    invalidatePdp(); // the policy changed
    chk('internist with a user deny on RX_PRESCRIBE → DENIED (deny wins)', (await run(String(uSus.user_id), { dept: 'INTERNAL', drug: 'x' })).code === 'DENIED');
    chk('internist holding a role whose RX_PRESCRIBE effect is deny → DENIED (role deny wins)', (await run(String(uLock.user_id), { dept: 'INTERNAL', drug: 'x' })).code === 'DENIED');
    chk('the unaffected internist is still allowed', (await run(String(uDoc.user_id), { dept: 'INTERNAL', drug: 'x' })).success === true);

    console.log('\n[input guard] fat-finger guard (the package\'s fatfinger.guard) — no DB, learned distribution');
    const prof = learnFromEvents(Array.from({ length: 30 }, () => ({ key: 'Rx.prescribe', fields: { qty: 2 } })));
    chk('after learning qty≈2, qty=9999 → HIGH', guard(prof, 'Rx.prescribe', { qty: 9999 }).level === 'HIGH');
    chk('normal qty=3 → NONE/LOW (not blocking)', ['NONE', 'LOW'].includes(guard(prof, 'Rx.prescribe', { qty: 3 }).level));

    console.log('\n[claim gate] citation gate (the package\'s verifyClaim) — ungrounded clinical claims are dropped');
    const mk = (id: string, body: string) => ({ id, title: id, status: 'verified', source: 's', type: 'rule', tier: 'framework', body, tokens: new Set([...tokenize(id), ...tokenize(body)]) });
    const kb: any = { 'rx-rule': mk('rx-rule', '항생제 처방은 감염 확진 이후 가능하며 투여기간 십사일 이다') };
    chk('grounded claim → grounded', verifyClaim(kb, { text: '항생제 처방은 감염 확진 이후 가능하고 투여기간 십사일', cites: ['rx-rule'] }).ok === true);
    chk('claim without citation → dropped', verifyClaim(kb, { text: '아무 처방 가능', cites: [] }).ok === false);

    console.log('\n[copilot] the package\'s runCopilot + an independently injected catalog');
    const cat = new HandlerRegistry(); cat.register(Rx);
    const cop = (id: string, input: any) => runCopilot({ request: 'x' }, prin(id) as any, { model: heuristicModel({ proposedAction: { name: 'Rx.prescribe', input } }), deps, catalog: cat });
    const okc = await cop(String(uDoc.user_id), { dept: 'INTERNAL', drug: 'x' });
    chk('prescription proposal → requiresConfirm · autonomous=false (no autonomous execution)', okc.action?.requiresConfirm === true && okc.autonomous === false);
    chk('fabricated action → rejected', (await runCopilot({ request: 'x' }, prin(String(uDoc.user_id)) as any, { model: heuristicModel({ proposedAction: { name: 'No.such', input: {} } }), deps, catalog: cat })).action?.rejected === true);

    console.log(`\n${pass}/${tot} PASS — the whole pipeline works from the @cosmo-loop/action-gate barrel alone (no host build used)`);
  } finally {
    invalidatePdp();
    await c.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`).catch(() => {});
    await c.end();
  }
  process.exit(pass === tot ? 0 : 1);
}
main().catch((e) => { console.error('SMOKE_ERR', e?.message || e); process.exit(1); });
