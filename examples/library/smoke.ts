/**
 * examples/library — a library domain adapter that drives @cosmo-loop/action-gate by injection only.
 *  Zero edits to the core (packages/core). The domain contributes a schema, permissions (BOOK_/LOAN_) and the scope
 *  dimension BRANCH — nothing else.
 *  ★The same core runs the hospital (examples/hospital, DEPT) and the library (BRANCH) with only the scope dimension
 *  swapped = domain independence.
 *  Run (repo root): ACTIONGATE_TEST_DB=1 PGPASSWORD=… npm test -- library-smoke
 */
import { runHandler, defineHandler } from '../../packages/core/src/index';
import { enforceScope, makeScopeEnforce, invalidatePdp } from '../../packages/core/src/pdp/index';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg');

const S = 'library_hc';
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
CREATE TABLE book(book_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id bigint NOT NULL REFERENCES tenant, title text, branch_code text);
`;

async function main() {
  // This script drops and recreates the schema library_hc: it touches a database only when asked to explicitly.
  if (process.env.ACTIONGATE_TEST_DB !== '1') {
    console.log('library-smoke: not run — it drops and recreates the schema library_hc on the PostgreSQL server the PG* variables name. Set ACTIONGATE_TEST_DB=1 to run it.');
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
    console.log('== examples/library — runtime + PDP from @cosmo-loop/action-gate by injection only (scope dimension BRANCH) ==\n');
    await c.query(DDL); await c.query(`SET search_path = ${S}`);
    const [t] = await q(`INSERT INTO tenant(code) VALUES('LIB') RETURNING tenant_id`); const T = t.tenant_id;
    const [u] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'librarian') RETURNING user_id`, [T]);
    const [r] = await q(`INSERT INTO role(tenant_id,code) VALUES($1,'LIBRARIAN_GANGNAM') RETURNING role_id`, [T]);
    const [p] = await q(`INSERT INTO permission(tenant_id,code,is_write) VALUES($1,'LOAN_MANAGE',true) RETURNING perm_id`, [T]);
    await q(`INSERT INTO role_permission(tenant_id,role_id,perm_id) VALUES($1,$2,$3)`, [T, r.role_id, p.perm_id]);
    await q(`INSERT INTO user_role(tenant_id,user_id,role_id) VALUES($1,$2,$3)`, [T, u.user_id, r.role_id]);
    await q(`INSERT INTO role_scope(role_id,scope_type,scope_value) VALUES($1,'BRANCH','GANGNAM')`, [r.role_id]);

    invalidatePdp();
    const src = { schema: S, scopeType: 'BRANCH' }; // ← only DEPT from the hospital example becomes BRANCH
    // one handle for the whole run: the PDP caches policy per handle
    const pg = (sql: string, pp?: any[]) => q(sql, pp);
    // the core passes the scope type each handler declares; makeScopeEnforce asks the policy in that dimension
    const scopeEnforce = makeScopeEnforce(pg, src);
    const deps: any = { db: pg, audit: () => {}, scopeEnforce };
    const Loan = defineHandler({
      name: 'Loan.checkout', kind: 'command', permission: 'LOAN_MANAGE', scope: { type: 'BRANCH', field: 'branch' },
      input: { branch: { type: 'string', required: true }, bookId: { type: 'number', required: true } },
      async run() { return { ok: true }; },
    });
    const prin = { id: String(u.user_id), ip: 't', perms: ['LOAN_MANAGE'] };
    const run = (input: any) => runHandler(Loan, input, prin, deps, () => Date.now());

    chk('librarian@GANGNAM lending at GANGNAM → success', (await run({ branch: 'GANGNAM', bookId: 1 })).success === true);
    chk('librarian@GANGNAM lending at BUNDANG → DENIED (out of scope, BRANCH dimension)', (await run({ branch: 'BUNDANG', bookId: 1 })).code === 'DENIED');
    chk('missing required input → INVALID (core unchanged)', (await run({ branch: 'GANGNAM' })).code === 'INVALID');

    console.log('\n[fail closed] the PDP never reads an unknown scope dimension as "unrestricted"');
    const err = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e: any) { return String(e?.message || e); } };
    chk("librarian@GANGNAM asking for '*' (every branch) → denied", (await enforceScope(pg, String(u.user_id), '*', 'LOAN_MANAGE', src)) === false);
    const lower = await err(() => enforceScope(pg, String(u.user_id), 'BUNDANG', 'LOAN_MANAGE', { schema: S, scopeType: 'branch' }));
    chk("scope type 'branch' (case mismatch with the 'BRANCH' rows) → refused, not unrestricted", lower !== null && /none of scope type/.test(lower), lower ?? 'allowed');
    const dflt = await err(() => enforceScope(pg, String(u.user_id), 'BUNDANG', 'LOAN_MANAGE', { schema: S }));
    chk('scope type left to the default while BRANCH rows exist → refused', dflt !== null, dflt ?? 'allowed');
    const empty = await err(() => enforceScope(pg, String(u.user_id), 'GANGNAM', 'LOAN_MANAGE', { schema: S, scopeType: '' }));
    chk('empty scope type → rejected', empty !== null, empty ?? 'allowed');
    // a second role whose only scope row is a case variant of the dimension ('branch'): the real SQL must refuse it
    const [r2] = await q(`INSERT INTO role(tenant_id,code) VALUES($1,'LIBRARIAN_TYPO') RETURNING role_id`, [T]);
    const [u2] = await q(`INSERT INTO app_user(tenant_id,login_id) VALUES($1,'typo') RETURNING user_id`, [T]);
    await q(`INSERT INTO role_permission(tenant_id,role_id,perm_id) VALUES($1,$2,$3)`, [T, r2.role_id, p.perm_id]);
    await q(`INSERT INTO user_role(tenant_id,user_id,role_id) VALUES($1,$2,$3)`, [T, u2.user_id, r2.role_id]);
    await q(`INSERT INTO role_scope(role_id,scope_type,scope_value) VALUES($1,'branch','BUNDANG')`, [r2.role_id]);
    invalidatePdp();
    const typo = await err(() => enforceScope(pg, String(u2.user_id), 'GANGNAM', 'LOAN_MANAGE', src));
    chk("★a role scoped only by 'branch' next to 'BRANCH' rows → policy refused (not unrestricted at every branch)", typo !== null && /letter case/.test(typo), typo ?? 'allowed');
    await q(`DELETE FROM role_scope WHERE role_id=$1`, [r2.role_id]);
    invalidatePdp();

    console.log(`\n${pass}/${tot} PASS — same core as the hospital example, only the scope dimension swapped DEPT→BRANCH`);
  } finally {
    invalidatePdp();
    await c.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`).catch(() => {});
    await c.end();
  }
  process.exit(pass === tot ? 0 : 1);
}
main().catch((e) => { console.error('SMOKE_ERR', e?.message || e); process.exit(1); });
