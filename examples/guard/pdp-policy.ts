// PDP decision engine without a database — a mock PgQuery answers the loader's queries from in-memory tables.
//  Target: the entry @cosmo-loop/action-gate/pdp (packages/core/src/pdp, imported from src; needs casbin, its optional peer).
//  Run (repo root): npx tsx examples/guard/pdp-policy.ts
//  Properties this suite protects:
//    ① deny wins — a user deny and a role deny (role_permission.effect 'deny') both override any allow
//    ② fail closed on policy the engine does not understand — a scope type no role_scope row carries, an empty scope type,
//       an unknown effect value, a scope value that is neither a string nor a finite number
//    ③ the cache is per database handle, honours an invalid TTL as the default, shares one load between concurrent
//       first calls, and invalidatePdp() during a load never leaves the old policy behind
//    ④ makeScopeEnforce decides in the dimension the handler declares (Deps.scopeEnforce's fourth argument)
//    ⑤ casbin is an optional peer dependency: without it the decision function names the missing package and nothing is allowed
import Module from 'node:module';
import { enforceScope, invalidatePdp, makeScopeEnforce } from '../../packages/core/src/pdp/index';
import * as pdpEntry from '../../packages/core/src/pdp/index';
import * as rootEntry from '../../packages/core/src/index';
import { runHandler, defineHandler } from '../../packages/core/src/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const throwsAsync = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e: any) { return String(e?.message || e); } };

interface DB {
  ur: [string, string][];                                   // user_id, role_id
  rp: { rid: string; perm: string; effect?: string }[];     // role_permission joined with permission.code
  scopes: { rid: string; type: string; value: string | null }[];
  deny: [string, string][];                                 // user_id, permission code
  delayMs?: number; calls: number; onQuery?: (sql: string) => void;
}
const mk = (db: DB) => async (sql: string, p?: any[]): Promise<any[]> => {
  db.calls++;
  db.onQuery?.(sql);
  const type = p?.[0];
  // the loader reads the whole policy in one statement (one snapshot): one row of counts and JSON lists
  if (!/scope_total/.test(sql) || !/user_role ur/.test(sql) || !/role_permission rp/.test(sql) || !/user_permission_deny/.test(sql)) throw new Error('unexpected sql: ' + sql);
  // the snapshot is taken when the statement starts; the delay is the transfer back
  const snapshot = [{
    scope_total: db.scopes.length,
    scope_matching: db.scopes.filter((s) => s.type === type).length,
    scope_case_other: db.scopes.filter((s) => s.type !== type && String(s.type).toLowerCase() === String(type).toLowerCase()).length,
    ur: db.ur.map(([uid, rid]) => [uid, rid]),
    grants: db.rp.map((g) => [g.rid, g.perm, g.effect ?? 'allow', db.scopes.filter((s) => s.rid === g.rid && s.type === type).map((s) => s.value)]),
    deny: JSON.stringify(db.deny), // a driver that returns json as text is handled too
  }];
  if (db.delayMs) await new Promise((r) => setTimeout(r, db.delayMs));
  return snapshot;
};
const base = (): DB => ({
  // role 1 = operator scoped to L1 · role 2 = manager, unrestricted · role 3 = auditor whose ORDER_CANCEL is denied at role level
  ur: [['5', '1'], ['6', '2'], ['7', '2'], ['7', '3'], ['3', '1']],
  rp: [{ rid: '1', perm: 'ORDER_CANCEL' }, { rid: '2', perm: 'ORDER_CANCEL' }, { rid: '2', perm: 'ORDER_SHIP' }, { rid: '3', perm: 'ORDER_CANCEL', effect: 'deny' }],
  scopes: [{ rid: '1', type: 'LINE', value: 'L1' }],
  deny: [['3', 'ORDER_CANCEL']],
  calls: 0,
});
const SRC = { schema: 'app', scopeType: 'LINE' };

(async () => {
  console.log('== PDP — deny wins · fail closed · cache per handle ==\n');

  console.log('[1] scope and deny');
  invalidatePdp();
  const pg = mk(base());
  chk('operator@L1 on L1 → allow', await enforceScope(pg, 5, 'L1', 'ORDER_CANCEL', SRC) === true);
  chk('operator@L1 on L2 → deny (out of scope)', await enforceScope(pg, 5, 'L2', 'ORDER_CANCEL', SRC) === false);
  chk("operator@L1 asking for '*' (all) → deny ('*' only for unrestricted grants)", await enforceScope(pg, 5, '*', 'ORDER_CANCEL', SRC) === false);
  chk("manager (unrestricted) asking for '*' → allow", await enforceScope(pg, 6, '*', 'ORDER_CANCEL', SRC) === true);
  chk('★user deny wins over the role allow (user 3 holds role 1 but is denied ORDER_CANCEL)', await enforceScope(pg, 3, 'L1', 'ORDER_CANCEL', SRC) === false);
  chk('★role-level deny (effect deny) wins over another role\'s allow', await enforceScope(pg, 7, 'L1', 'ORDER_CANCEL', SRC) === false);
  chk('the role deny is per permission — the same user keeps ORDER_SHIP', await enforceScope(pg, 7, 'L1', 'ORDER_SHIP', SRC) === true);
  chk('role id never aliases user id (user 2 has no role)', await enforceScope(pg, 2, 'L1', 'ORDER_CANCEL', SRC) === false);

  console.log('\n[2] fail closed on what the engine does not understand');
  invalidatePdp();
  const wrongType = await throwsAsync(() => enforceScope(mk(base()), 5, 'L2', 'ORDER_CANCEL', { schema: 'app', scopeType: 'line' }));
  chk('★scope type no role_scope row carries (case mismatch) → throws, never "unrestricted"', wrongType !== null && /none of scope type/.test(wrongType), wrongType ?? 'allowed');
  const defType = await throwsAsync(() => enforceScope(mk(base()), 5, 'L2', 'ORDER_CANCEL', { schema: 'app' }));
  chk('★defaulted scope type with scoped roles present → throws', defType !== null, defType ?? 'allowed');
  const empty = await throwsAsync(() => enforceScope(mk(base()), 5, 'L1', 'ORDER_CANCEL', { schema: 'app', scopeType: '' }));
  chk('★empty scope type → rejected', empty !== null && /non-empty/.test(empty), empty ?? 'allowed');
  const noScopes = { ...base(), scopes: [] };
  chk('no role_scope rows at all → plain RBAC (every grant unrestricted) still works', await enforceScope(mk(noScopes), 5, 'L9', 'ORDER_CANCEL', { schema: 'app', scopeType: 'ANY' }) === true);
  const odd = { ...base(), rp: [...base().rp, { rid: '2', perm: 'ORDER_SHIP', effect: 'Allow' }] };
  const oddErr = await throwsAsync(() => enforceScope(mk(odd), 6, 'L1', 'ORDER_SHIP', SRC));
  chk("★role_permission.effect neither 'allow' nor 'deny' → rejected at load", oddErr !== null && /neither 'allow' nor 'deny'/.test(oddErr), oddErr ?? 'allowed');
  const nullScope = { ...base(), scopes: [{ rid: '1', type: 'LINE', value: null }] };
  chk('a NULL scope value grants nothing (the role stays restricted)', await enforceScope(mk(nullScope), 5, 'L1', 'ORDER_CANCEL', SRC) === false
    && await enforceScope(mk(nullScope), 5, '*', 'ORDER_CANCEL', SRC) === false);
  const zero = { ...base(), scopes: [{ rid: '1', type: 'LINE', value: '0' }] };
  const pz = mk(zero);
  chk('scope value 0 (number) is the value 0, not "all"', await enforceScope(pz, 5, 0, 'ORDER_CANCEL', SRC) === true && await enforceScope(pz, 5, 1, 'ORDER_CANCEL', SRC) === false);
  chk("empty-string scope value → deny (never widened to '*')", await enforceScope(pg, 6, '', 'ORDER_CANCEL', SRC) === false);
  chk('non-finite or structured scope value → deny', await enforceScope(pg, 6, NaN as any, 'ORDER_CANCEL', SRC) === false && await enforceScope(pg, 6, { a: 1 } as any, 'ORDER_CANCEL', SRC) === false);
  chk('empty user id → deny', await enforceScope(pg, '', 'L1', 'ORDER_CANCEL', SRC) === false);
  const blankRows = mk({ ur: [['', '2'], ['5', '4']], rp: [{ rid: '2', perm: 'X' }, { rid: '4', perm: '' }], scopes: [], deny: [], calls: 0 });
  chk('★an empty user id is refused even when user_role holds a row for it', await enforceScope(blankRows, '', 'L1', 'X', SRC) === false);
  chk('★an empty permission is refused even when a role holds a permission with an empty code', await enforceScope(blankRows, '5', 'L1', '', SRC) === false);
  chk('★a schema name with a separator is refused before any query', (await throwsAsync(() => enforceScope(blankRows, '5', 'L1', 'X', { schema: 'app;x', scopeType: 'LINE' }))) !== null
    && (await throwsAsync(() => enforceScope(blankRows, '5', 'L1', 'X', { schema: 'app.x', scopeType: 'LINE' }))) !== null);
  const mixedCase = { ...base(), ur: [...base().ur, ['8', '4']] as [string, string][], rp: [...base().rp, { rid: '4', perm: 'ORDER_CANCEL' }],
    scopes: [...base().scopes, { rid: '4', type: 'line', value: 'L2' }] };
  const caseErr = await throwsAsync(() => enforceScope(mk(mixedCase), 8, 'L1', 'ORDER_CANCEL', SRC));
  chk("★a role scoped only by a case-variant type ('line' next to 'LINE') → policy refused, the role is not unrestricted", caseErr !== null && /only in letter case/.test(caseErr), caseErr ?? 'allowed');
  const otherDim = { ...mixedCase, scopes: [...base().scopes, { rid: '4', type: 'SHIFT', value: 'night' }] };
  chk('a role scoped only in another dimension (SHIFT) is unrestricted in this one (scopes are per dimension)', await enforceScope(mk(otherDim), 8, 'L1', 'ORDER_CANCEL', SRC) === true);

  console.log('\n[3] cache per database handle');
  invalidatePdp();
  const A = base(); const B: DB = { ...base(), ur: [['9', '2']], calls: 0 }; // in B, user 5 has no role and user 9 is the manager
  const pgA = mk(A), pgB = mk(B);
  chk('tenant A: user 5 allowed on L1', await enforceScope(pgA, 5, 'L1', 'ORDER_CANCEL', SRC) === true);
  chk('★tenant B (same schema name, other handle): user 5 denied — B\'s own policy', await enforceScope(pgB, 5, 'L1', 'ORDER_CANCEL', SRC) === false);
  chk('★tenant B: user 9 allowed (B\'s manager)', await enforceScope(pgB, 9, 'L1', 'ORDER_CANCEL', SRC) === true);
  chk('B was asked (its own load)', B.calls > 0, `B queries=${B.calls}`);

  console.log('\n[4] TTL and loads');
  const prevTtl = process.env.ACTIONGATE_PDP_TTL_MS;
  process.env.ACTIONGATE_PDP_TTL_MS = 'abc';
  invalidatePdp(); A.calls = 0;
  for (let i = 0; i < 5; i++) await enforceScope(pgA, 5, 'L1', 'ORDER_CANCEL', SRC);
  chk('★invalid TTL (abc) falls back to the default: 5 decisions = 1 load (1 query)', A.calls === 1, `queries=${A.calls}`);
  process.env.ACTIONGATE_PDP_TTL_MS = '1';
  A.calls = 0;
  await new Promise((r) => setTimeout(r, 5));
  await enforceScope(pgA, 5, 'L1', 'ORDER_CANCEL', SRC);
  chk('TTL is read at call time (set after import, 1 ms → reload)', A.calls === 1, `queries=${A.calls}`);
  if (prevTtl === undefined) delete process.env.ACTIONGATE_PDP_TTL_MS; else process.env.ACTIONGATE_PDP_TTL_MS = prevTtl;
  invalidatePdp(); A.calls = 0; A.delayMs = 5;
  await Promise.all(Array.from({ length: 20 }, () => enforceScope(pgA, 5, 'L1', 'ORDER_CANCEL', SRC)));
  chk('★20 concurrent cold decisions share one load (1 query)', A.calls === 1, `queries=${A.calls}`);
  A.delayMs = 0;
  let fail = true;
  const flaky: DB = { ...base(), calls: 0, onQuery: () => { if (fail) throw new Error('db down'); } };
  const pgF = mk(flaky);
  const down = await throwsAsync(() => enforceScope(pgF, 5, 'L1', 'ORDER_CANCEL', SRC));
  fail = false;
  chk('a failed load is not cached (the next decision loads again)', down !== null && await enforceScope(pgF, 5, 'L1', 'ORDER_CANCEL', SRC) === true);

  console.log('\n[5] invalidatePdp() during an in-flight load');
  invalidatePdp();
  const C: DB = { ...base(), calls: 0, delayMs: 40 };
  const pgC = mk(C);
  const inflight = enforceScope(pgC, 5, 'L1', 'ORDER_CANCEL', SRC);
  await new Promise((r) => setTimeout(r, 10));   // the snapshot is taken (still holds 5 → 1), the result is on its way
  C.ur = C.ur.filter(([u]) => u !== '5');           // the role is revoked …
  invalidatePdp();                                  // … and the permission-changing command invalidates
  const r1 = await inflight;
  C.delayMs = 0;
  chk('★the in-flight decision reloads instead of answering from the pre-change policy', r1 === false, `got ${r1}`);
  chk('★the next decision after invalidatePdp() sees the revocation', await enforceScope(pgC, 5, 'L1', 'ORDER_CANCEL', SRC) === false);

  console.log('\n[6] ★decision cost does not grow with the size of the policy');
  invalidatePdp();
  const perms = 50;
  // `roles` roles of 50 permissions on five lines each, `users` users with one role each
  const policyOf = (users: number, roles: number): DB => {
    const db: DB = { ur: [], rp: [], scopes: [], deny: [['42', 'P_7']], calls: 0 };
    for (let u = 0; u < users; u++) db.ur.push([String(u), String(u % roles)]);
    for (let r = 0; r < roles; r++) {
      for (let k = 0; k < perms; k++) db.rp.push({ rid: String(r), perm: `P_${k}` });
      for (let k = 0; k < 5; k++) db.scopes.push({ rid: String(r), type: 'LINE', value: `L${(r + k) % 40}` });
    }
    return db;
  };
  const big = policyOf(20000, 200);   // 10,000 grants on five lines each = 50,000 scoped rules
  const few = policyOf(10, 10);       // users 0–9 with exactly the roles they have in `big`, and nobody else: 2,500 scoped rules
  const pgBig = mk(big), pgFew = mk(few);
  chk('50,000 scoped rules: user 7 (role 7) on L7 → allow', await enforceScope(pgBig, 7, 'L7', 'P_3', SRC) === true);
  chk('… user 7 on L30 (outside its five lines) → deny', await enforceScope(pgBig, 7, 'L30', 'P_3', SRC) === false);
  chk('… the user deny of user 42 still wins', await enforceScope(pgBig, 42, 'L2', 'P_7', SRC) === false && await enforceScope(pgBig, 42, 'L2', 'P_8', SRC) === true);
  // The cost is compared, not timed against a constant (a wall-clock budget fails on a loaded machine and proves little on a
  // fast one): the same ten users ask the same questions of the large policy and of one twenty times smaller that holds only
  // them. Batches alternate between the two and the fastest batch of each counts, so whatever slows the machine slows both.
  // An engine that scanned the whole policy per decision would be about twenty times slower on the large one.
  const ask = (pg: ReturnType<typeof mk>, i: number) => enforceScope(pg, i % 10, `L${i % 40}`, `P_${i % perms}`, SRC);
  const answers = async (pg: ReturnType<typeof mk>) => { const out: boolean[] = []; for (let i = 0; i < 200; i++) out.push(await ask(pg, i)); return out.join(); }; // also warms the per-user enforcers
  const [aBig, aFew] = [await answers(pgBig), await answers(pgFew)];
  chk('the ten users get the same 200 answers from both policies (allows and denies among them)', aBig === aFew && aBig.includes('true') && aBig.includes('false'));
  const perDecision = async (pg: ReturnType<typeof mk>) => { const t = process.hrtime.bigint(); for (let i = 0; i < 100; i++) await ask(pg, i); return Number(process.hrtime.bigint() - t) / 1e6 / 100; };
  let tBig = Infinity, tFew = Infinity;
  for (let round = 0; round < 8; round++) { tFew = Math.min(tFew, await perDecision(pgFew)); tBig = Math.min(tBig, await perDecision(pgBig)); }
  chk('★a warm decision costs the same over 50,000 rules as over the 2,500 that concern the asking users (within 5×, where a full scan would be about 20×)', tBig <= tFew * 5, `${tBig.toFixed(4)} ms vs ${tFew.toFixed(4)} ms`);
  chk('one load for all of it', big.calls === 1 && few.calls === 1, `queries=${big.calls}, ${few.calls}`);

  console.log('\n[7] makeScopeEnforce: the handler\'s scope dimension selects the dimension of the policy');
  invalidatePdp();
  // role 1 = operator: line L1 and plant P1 · the action below is scoped by PLANT, the source's default dimension is LINE
  const two: DB = { ...base(), scopes: [{ rid: '1', type: 'LINE', value: 'L1' }, { rid: '1', type: 'PLANT', value: 'P1' }], calls: 0 };
  const pg2 = mk(two);
  const hook = makeScopeEnforce(pg2, SRC);
  chk('with the dimension given, the value is judged in that dimension (PLANT P1 allow · PLANT L1 deny)', await hook('5', 'P1', 'ORDER_CANCEL', 'PLANT') === true && await hook('5', 'L1', 'ORDER_CANCEL', 'PLANT') === false);
  chk('without it, the source\'s own dimension applies (LINE L1 allow · LINE P1 deny)', await hook('5', 'L1', 'ORDER_CANCEL') === true && await hook('5', 'P1', 'ORDER_CANCEL') === false);
  const closePlant = defineHandler({ name: 'Plant.close', kind: 'command', permission: 'ORDER_CANCEL', scope: { type: 'PLANT', field: 'plant' }, input: { plant: { type: 'string', required: true } }, run: async () => ({ closed: true }) });
  const who = { id: '5', ip: '127.0.0.1', perms: [] };
  const viaHook = (plant: string, scopeEnforce: any) => runHandler(closePlant, { plant }, who, { db: async () => [], audit: () => {}, scopeEnforce }, Date.now);
  chk('★through runHandler: a PLANT-scoped action is decided on the PLANT rows', (await viaHook('P1', hook)).success === true && (await viaHook('L1', hook)).code === 'DENIED');
  // the wrapper every example used to write drops the dimension: the plant action is then judged on LINE rows
  const staticWrapper = (u: string, d: string, a: string) => enforceScope(pg2, u, d, a, SRC);
  chk('… whereas a wrapper that ignores the fourth argument judges the plant value in the LINE dimension (plant P1 denied, "plant" L1 allowed)', (await viaHook('P1', staticWrapper)).code === 'DENIED' && (await viaHook('L1', staticWrapper)).success === true);
  const unknownDim = await runHandler(defineHandler({ name: 'Shift.close', kind: 'command', permission: 'ORDER_CANCEL', scope: { type: 'SHIFT', field: 'shift' }, input: { shift: { type: 'string', required: true } }, run: async () => 1 }), { shift: 'night' }, who, { db: async () => [], audit: () => {}, scopeEnforce: hook }, Date.now);
  chk('★a dimension the policy has no rows for is refused (ERROR), not treated as unrestricted', unknownDim.success === false && unknownDim.code === 'ERROR' && /none of scope type 'SHIFT'/.test(unknownDim.error || ''), JSON.stringify(unknownDim));

  console.log('\n[8] the PDP is an entry of its own, and casbin is needed only there');
  chk('the pdp entry exports the decision function, its Deps.scopeEnforce form, the cache reset and the host switch — and nothing else',
    Object.keys(pdpEntry).sort().join(',') === 'enforceScope,invalidatePdp,isPdpEnabled,makeScopeEnforce', Object.keys(pdpEntry).sort().join(','));
  chk('★the package root exports none of them (a host that writes its own decision function never loads casbin)',
    ['enforceScope', 'invalidatePdp', 'isPdpEnabled', 'makeScopeEnforce'].every((n) => !(n in rootEntry)));
  // casbin absent: make the lazy require fail the way Node fails for a package that is not installed
  const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const realLoad = loader._load;
  let recovering: ReturnType<typeof mk> | null = null;
  const missing = (what: string, stack: string) => function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === 'casbin') throw Object.assign(new Error(`Cannot find module '${what}'\nRequire stack:\n- ${stack}`), { code: 'MODULE_NOT_FOUND' });
    return realLoad.call(this, request, ...rest);
  };
  try {
    loader._load = missing('casbin', 'packages/core/dist/pdp/pdp.js');
    invalidatePdp();
    const pgNo = mk({ ...base(), calls: 0 });
    const msg = await throwsAsync(() => enforceScope(pgNo, 5, 'L1', 'ORDER_CANCEL', SRC));
    chk('★without casbin, enforceScope throws an error that names the package and both ways out',
      /'casbin' package is not installed/.test(msg || '') && /npm install casbin/.test(msg || '') && /Deps\.scopeEnforce/.test(msg || ''), msg || 'no error (a decision was made)');
    let ran = 0;
    const cancelOnLine = defineHandler({ name: 'Order.cancel', kind: 'command', permission: 'ORDER_CANCEL', scope: { type: 'LINE', field: 'line' }, input: { line: { type: 'string', required: true } }, run: async () => { ran++; return 1; } });
    const audits: { ok: boolean; code?: string }[] = [];
    const r = await runHandler(cancelOnLine, { line: 'L1' }, { id: '5', ip: '127.0.0.1', perms: [] }, { db: async () => [], audit: (a) => { audits.push(a); }, scopeEnforce: makeScopeEnforce(pgNo, SRC) });
    chk('★… and through runHandler the command is refused with ERROR, audited, and never runs (a missing engine is not an allow)',
      r.success === false && r.code === 'ERROR' && /casbin/.test(r.error) && ran === 0 && audits.length === 1 && audits[0].ok === false && audits[0].code === 'ERROR', JSON.stringify(r));
    // a casbin that is installed but broken is a different problem and keeps its own message
    loader._load = missing('csv-parse', 'node_modules/casbin/lib/cjs/index.js');
    invalidatePdp();
    const broken = await throwsAsync(() => enforceScope(mk({ ...base(), calls: 0 }), 5, 'L1', 'ORDER_CANCEL', SRC));
    chk('a broken casbin installation (one of its own modules missing) is reported as it is, not as "not installed"', /csv-parse/.test(broken || '') && !/not installed/.test(broken || ''), broken || 'no error');
    recovering = mk({ ...base(), calls: 0 });
    await throwsAsync(() => enforceScope(recovering!, 5, 'L1', 'ORDER_CANCEL', SRC));
  } finally { loader._load = realLoad; }
  chk('★a decision engine that failed for one user is not kept: once casbin loads, the same handle decides again', recovering !== null && await enforceScope(recovering, 5, 'L1', 'ORDER_CANCEL', SRC).catch(() => false) === true);
  invalidatePdp();
  chk('with casbin back, the same question is decided again', await enforceScope(mk({ ...base(), calls: 0 }), 5, 'L1', 'ORDER_CANCEL', SRC) === true);

  console.log(`\n${pass}/${tot} PASS`);
  process.exit(pass === tot ? 0 : 1);
})().catch((e) => { console.error('ERR', e); process.exit(1); });
