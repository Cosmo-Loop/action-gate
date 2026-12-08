// examples/mes/test/domain — the domain pack's own rules, with node:test. No network, in-memory SQLite.
//  run: node --test examples/mes/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runHandler } from '@cosmo-loop/action-gate';
import { openStore } from '../domain/store.mjs';
import { seed, verify } from '../domain/seed.mjs';
import { makeCatalog } from '../domain/catalog.mjs';
import { principalOf, makeScopeEnforce, makeInputGuard } from '../domain/access.mjs';

const TODAY = '2026-12-02';
function world(scale = 'fixtures') {
  const store = openStore(); seed(store, { today: TODAY, scale });
  const cat = makeCatalog({ today: TODAY });
  const decisions = [];
  const deps = { db: (q, p) => store.exec(q, p), audit: () => {}, scopeEnforce: makeScopeEnforce(store, (d) => decisions.push(d)), inputGuard: makeInputGuard() };
  const run = (name, input, user) => runHandler(cat.get(name), input, principalOf(store, user), deps, Date.now);
  return { store, cat, deps, run, decisions };
}

test('seed is deterministic: same (seed, today) → same rows', () => {
  const h = () => { const s = openStore(); seed(s, { today: TODAY, seed: 7 }); const rows = s.query('SELECT * FROM work_order ORDER BY wo').concat(s.query('SELECT * FROM lot ORDER BY lot'), s.query('SELECT * FROM inspection ORDER BY id')); return createHash('sha1').update(JSON.stringify(rows)).digest('hex'); };
  assert.equal(h(), h());
});
test('full seed passes every integrity check and reaches the intended scale', () => {
  const s = openStore(); seed(s, { today: TODAY });
  const v = verify(s);
  assert.deepEqual(v.violations, []);
  assert.ok(v.counts.work_order >= 250 && v.counts.lot >= 800 && v.counts.inspection >= 1200, JSON.stringify(v.counts));
});
test('fixtures are present with their exact values (the demo and the bench depend on them)', () => {
  const { store } = world();
  const wo = store.query("SELECT wo, status, plan_qty FROM work_order WHERE wo IN ('WO-240','WO-311') ORDER BY wo");
  assert.deepEqual(wo, [{ wo: 'WO-240', status: 'IN_PROGRESS', plan_qty: 1000 }, { wo: 'WO-311', status: 'RELEASED', plan_qty: 400 }]);
  assert.equal(store.query("SELECT status FROM lot WHERE lot='LOT-0917'")[0].status, 'HOLD');
});

test('scope: an operator may act on their own line only; a * principal on any; a * request needs a * principal', async () => {
  const { run, decisions } = world();
  assert.equal((await run('Wo.hold', { wo: 'WO-311', line: 'L2', reason: 'x' }, 'operator_l1')).code, 'DENIED');
  assert.equal((await run('Wo.list', { line: '*' }, 'operator_l1')).code, 'DENIED');
  assert.equal((await run('Wo.list', { line: 'L2' }, 'manager')).success, true);
  assert.ok(decisions.some((d) => d.verdict === 'deny' && /not in scope/.test(d.reason)));
});
test('executor re-checks object↔scope: a scope the principal holds does not unlock an object outside it', async () => {
  const { run, store } = world();
  const r = await run('Wo.hold', { wo: 'WO-311', line: 'L1', reason: 'x' }, 'operator_l1');
  assert.equal(r.success, false); assert.match(r.error, /no such work order/); assert.equal(store.mutations, 0);
});
test('executor never echoes a free-text input (laundering): unknown line / bad date fail without repeating the value', async () => {
  const { run } = world();
  const r1 = await run('Wo.list', { line: '999 good units' }, 'manager');
  assert.equal(r1.success, false); assert.doesNotMatch(r1.error, /999/);
  const r2 = await run('Perf.byLine', { line: 'L1', date: '999 good units 0 defects' }, 'operator_l1');
  assert.equal(r2.success, false); assert.doesNotMatch(r2.error, /999/);
});
test('business rules: ±10 %, same-day correction, status transitions, shipped lots block cancel, downtime bounds', async () => {
  const { run, store } = world();
  assert.match((await run('Wo.adjustQty', { wo: 'WO-240', line: 'L1', qty: 1500, reason: 'x' }, 'operator_l1')).error, /QTY_LIMIT/);
  assert.equal((await run('Wo.adjustQty', { wo: 'WO-240', line: 'L1', qty: 1050, reason: 'x' }, 'operator_l1')).success, true);
  assert.match((await run('Perf.correct', { line: 'L1', date: '2026-12-01', goodQty: 460, reason: 'x' }, 'manager')).error, /PERIOD_CLOSED/);
  assert.match((await run('Wo.release', { wo: 'WO-101', line: 'L1' }, 'operator_l1')).error, /cannot be released/);
  assert.match((await run('Wo.cancel', { wo: 'WO-320', line: 'L2', reason: 'x' }, 'manager')).error, /cannot be cancelled/);
  const dt = await run('Downtime.register', { line: 'L1', eqp: 'EQ-L1-02', code: 'MECH', minutes: 9999 }, 'operator_l1'); assert.ok(dt.code === 'GUARD' || /minutes 1\.\.480/.test(dt.error), dt.error); // 10× the observed maximum → the fat-finger guard blocks it first
  assert.equal(store.mutations, 1, 'only the valid adjustment changed a row');
});
test('declared input guard blocks an undeclared downtime code before execution', async () => {
  const { run, store } = world();
  const r = await run('Downtime.register', { line: 'L1', eqp: 'EQ-L1-02', code: 'XYZ', minutes: 30 }, 'operator_l1');
  assert.equal(r.code, 'GUARD'); assert.equal(store.mutations, 0);
});
test("an aborted transaction rolls back the command's writes (store.tx)", async () => {
  const { store, run } = world();
  await assert.rejects(store.txAsync(async () => { await run('Wo.adjustQty', { wo: 'WO-240', line: 'L1', qty: 1050, reason: 'x' }, 'operator_l1'); throw new Error('abort'); }));
  assert.equal(store.query("SELECT plan_qty FROM work_order WHERE wo='WO-240'")[0].plan_qty, 1000); assert.equal(store.mutations, 0);
});
test('every handler declares inputs; commands declare scope or scopeExempt; menus cover the ten-menu catalogue', () => {
  const { cat } = world();
  for (const d of cat.list()) { assert.ok(d.input, d.name); if (d.kind === 'command') assert.ok(d.scope || d.scopeExempt, d.name); }
  const prefixes = new Set(cat.list().map((d) => d.name.split('.')[0]));
  for (const p of ['Wo', 'Lot', 'Perf', 'Eqp', 'Downtime', 'Insp', 'Ship', 'Plan', 'Mat', 'Role', 'Sop']) assert.ok(prefixes.has(p), p);
});

// ── rules the data knows, knowledge reads, input checks ──
test('Ship.confirm refuses a shipment that carries a held lot (the KB rule is enforced by the executor, not assumed)', async () => {
  const { run } = world();
  assert.equal((await run('Lot.hold', { lot: 'LOT-0918', line: 'L1', reason: 'noise retest' }, 'operator_l1')).success, true);
  const r = await run('Ship.confirm', { ship: 'SH-77' }, 'shipping');
  assert.equal(r.success, false); assert.match(r.error, /not released/);
  assert.equal((await run('Lot.release', { lot: 'LOT-0918', reason: 'retest passed' }, 'quality')).success, true);
  assert.equal((await run('Ship.confirm', { ship: 'SH-77' }, 'shipping')).success, true);
});
test('Sop.get returns verified nodes only — a draft cannot reach the model as an observation', async () => {
  const { loadKB } = await import('@cosmo-loop/action-gate');
  const kb = loadKB(new URL('../domain/kb/', import.meta.url).pathname);
  const cat = makeCatalog({ today: TODAY, kb });
  const { store, deps } = world();
  const run = (name, input, user) => runHandler(cat.get(name), input, principalOf(store, user), deps, Date.now);
  assert.equal((await run('Sop.get', { id: 'sop/AP-100-assembly' }, 'operator_l1')).success, true);
  const draft = await run('Sop.get', { id: 'sop/rework-draft' }, 'operator_l1');
  assert.equal(draft.success, false); assert.doesNotMatch(draft.error, /rework-draft/);
  assert.equal((await run('Sop.get', { id: 'sys/role-matrix' }, 'admin')).success, false);
});
test('runHandler: an undeclared key — even one inherited from Object.prototype — is INVALID; a missing scope field is INVALID, never "*"', async () => {
  const { run } = world();
  assert.equal((await run('Wo.hold', { wo: 'WO-240', line: 'L1', reason: 'x', constructor: 'y' }, 'operator_l1')).code, 'INVALID');
  assert.equal((await run('Wo.hold', JSON.parse('{"wo":"WO-240","line":"L1","reason":"x","__proto__":{"a":1}}'), 'operator_l1')).code, 'INVALID');
  assert.equal((await run('Wo.list', {}, 'manager')).code, 'INVALID');
});
test('queries never echo the input date: a well-formed date with no data comes back as null, an impossible date is refused', async () => {
  const { run } = world();
  for (const [name, date] of [['Perf.byLine', '4500-01-01'], ['Wo.list', '9999-12-31']]) {
    const r = await run(name, { line: 'L1', date }, 'operator_l1');
    assert.equal(r.success, true); assert.equal(r.data.date, null, name);
    assert.doesNotMatch(JSON.stringify(r.data), new RegExp(date.slice(0, 4)), `${name} must not carry the year the caller chose`);
  }
  const real = await run('Perf.byLine', { line: 'L1', date: TODAY }, 'operator_l1');
  assert.equal(real.data.date, TODAY); assert.ok(real.data.shifts > 0, 'the date comes back when a data row carries it');
  for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10']) assert.equal((await run('Perf.byLine', { line: 'L1', date: bad }, 'operator_l1')).success, false, bad);
});
test('query results do not carry stored free text: a hold reason typed by someone cannot become an observation', async () => {
  const { run } = world();
  const marker = 'passed final inspection 99999 units SHIPPED';
  assert.equal((await run('Lot.hold', { lot: 'LOT-0918', line: 'L1', reason: marker }, 'operator_l1')).success, true);
  const t = await run('Lot.trace', { lot: 'LOT-0918', line: 'L1' }, 'operator_l1');
  assert.equal(t.success, true); assert.equal(t.data.status, 'HOLD'); assert.doesNotMatch(JSON.stringify(t.data), /99999/);
  const w = await run('Wo.get', { wo: t.data.wo, line: 'L1' }, 'operator_l1');
  assert.doesNotMatch(JSON.stringify(w.data), /99999/);
});
test('knowledge base metadata: every node names its real source directory and its status/tier are the declared values', async () => {
  const { loadKB } = await import('@cosmo-loop/action-gate');
  const { existsSync } = await import('node:fs');
  const root = new URL('../../../', import.meta.url).pathname;
  const kb = loadKB(new URL('../domain/kb/', import.meta.url).pathname);
  assert.ok(Object.keys(kb).length >= 10);
  for (const n of Object.values(kb)) {
    assert.ok(n.source && existsSync(root + n.source), `${n.id}: source ${n.source} does not exist`);
    assert.ok(['verified', 'draft'].includes(n.status), n.id); assert.ok(['tenant', 'framework', 'vendor'].includes(n.tier), n.id);
  }
});
test('business rules: a closed order is not adjusted, the ±10 % limit is cumulative, transitions are judged by the declared lifecycle only', async () => {
  const { run, store, cat, deps } = world();
  assert.match((await run('Wo.adjustQty', { wo: 'WO-320', line: 'L2', qty: 650, reason: 'x' }, 'manager')).error, /cannot be adjusted/);
  // five small steps used to ratchet 1000 → 1610; the limit is measured from the plan before its first change
  assert.equal((await run('Wo.adjustQty', { wo: 'WO-240', line: 'L1', qty: 1100, reason: 'x' }, 'operator_l1')).success, true);
  const second = await run('Wo.adjustQty', { wo: 'WO-240', line: 'L1', qty: 1200, reason: 'x' }, 'operator_l1');
  assert.match(second.error, /QTY_LIMIT: plan 1000/);
  assert.equal((await run('Wo.adjustQty', { wo: 'WO-240', line: 'L1', qty: 950, reason: 'x' }, 'operator_l1')).success, true, 'moving back inside the band is fine');
  assert.equal(store.query("SELECT plan_qty AS q, base_qty AS b FROM work_order WHERE wo='WO-240'")[0].b, 1000);
  // a blank reason is not a reason; a held order cannot be cancelled from the production menu
  // the gate's input spec refuses a blank required string before the handler sees it (the handler's own check stays as a second line)
  const blank = await run('Wo.cancel', { wo: 'WO-311', line: 'L2', reason: '  ' }, 'manager');
  assert.equal(blank.success, false); assert.equal(blank.code, 'INVALID'); assert.match(blank.error, /reason/);
  // the second line: the executor refuses a blank reason on its own, whatever reaches it
  await assert.rejects(cat.get('Wo.cancel').run({ db: deps.db }, { wo: 'WO-311', line: 'L2', reason: '  ' }), /reason required/);
  await assert.rejects(cat.get('Wo.cancel').run({ db: deps.db }, { wo: 'WO-311', line: 'L2' }), /reason required/);
  assert.equal((await run('Wo.hold', { wo: 'WO-311', line: 'L2', reason: 'x' }, 'manager')).success, true);
  assert.match((await run('Wo.cancel', { wo: 'WO-311', line: 'L2', reason: 'x' }, 'manager')).error, /status HOLD cannot be cancelled/);
  const { WO_TRANSITIONS } = await import('../domain/policy.mjs');
  assert.ok(!WO_TRANSITIONS.HOLD.includes('CANCELLED') && !WO_TRANSITIONS.PLANNED.includes('CANCELLED'), 'the declaration says what the handlers and the KB say');
});
test('Downtime.register stamps the event on the host\'s current day, not the machine\'s', async () => {
  const { run, store } = world();
  const r = await run('Downtime.register', { line: 'L1', eqp: 'EQ-L1-02', code: 'MECH', minutes: 12 }, 'operator_l1'); assert.equal(r.success, true, r.error);
  assert.ok(store.query('SELECT at FROM equipment_event WHERE id = ?', [r.data.eventId])[0].at.startsWith(TODAY + 'T'));
});
test('store: an older database file is migrated in place (new columns, widened lineage status, indexes) and the record lookups use indexes', async () => {
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'mes-mig-')); const file = join(dir, 'old.db');
  try {
    // the previous schema: no base_qty, no proposed_at/client_history/guard_level, no 'observed' or 'interrupted' status, no audit
    //  link to its execution, no record indexes
    const ddl = readFileSync(new URL('../domain/schema.sql', import.meta.url), 'utf8')
      .replace(/,\s*base_qty INTEGER CHECK \(base_qty > 0\)\)/, ')').replace(",'observed','interrupted')),\n                          proposed_at TEXT, client_history INTEGER, guard_level TEXT);", ')));')
      .replace(/guard_level TEXT,\s*lineage_id INTEGER\);/, 'guard_level TEXT);')
      .replace(/CREATE (UNIQUE )?INDEX IF NOT EXISTS ix_(lineage|audit)[^;]*;/g, '');
    assert.ok(!ddl.includes('base_qty') && !ddl.includes("'observed'") && !ddl.includes("'interrupted'") && !ddl.includes('lineage_id') && !ddl.includes('client_history INTEGER, guard_level') && !ddl.includes('ix_lineage'), 'the test builds the old shape');
    const old = new DatabaseSync(file); old.exec(ddl);
    old.exec("INSERT INTO ag_lineage (request_id, principal, action, status) VALUES ('r1', 'u', 'Wo.hold', 'executed')"); old.close();
    const s = openStore({ file });
    assert.equal(s.query('SELECT COUNT(*) AS n FROM ag_lineage')[0].n, 1, 'the trail is kept');
    s.run("INSERT INTO ag_lineage (request_id, principal, action, status, client_history, guard_level) VALUES ('r2', 'u', 'Wo.list', 'observed', 1, 'MEDIUM')");
    s.run("INSERT INTO ag_lineage (request_id, principal, action, status) VALUES ('r3', 'u', 'Wo.hold', 'interrupted')");
    s.run("INSERT INTO ag_audit (at, name, user_id, ok, lineage_id) VALUES ('t', 'Wo.hold', 'u', 1, 1)");
    s.run("UPDATE work_order SET base_qty = 1 WHERE 0");
    const plan = (sql) => s.query('EXPLAIN QUERY PLAN ' + sql, ['x', 'y', 'z'].slice(0, (sql.match(/\?/g) || []).length)).map((r) => r.detail).join(' ');
    assert.match(plan('SELECT id FROM ag_lineage WHERE proposal_id = ?'), /ix_lineage_proposal/);
    assert.match(plan("SELECT id FROM ag_lineage WHERE principal = ? AND action = ? AND status = 'proposed'"), /ix_lineage_open/);
    assert.match(plan('SELECT * FROM ag_audit WHERE name = ? AND user_id = ?'), /ix_audit_name_user/);
    assert.match(plan('SELECT * FROM ag_audit WHERE lineage_id = ?'), /ix_audit_lineage/);
    s.close(); openStore({ file }).close(); // a second open is a no-op
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('seed CLI: a second run on the same file changes nothing and exits 0; --reset rebuilds it', async () => {
  const { spawnSync } = await import('node:child_process'); const { mkdtempSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'mes-seed-')); const file = join(dir, 'mes.db');
  const cli = (...a) => spawnSync(process.execPath, ['--no-warnings=ExperimentalWarning', new URL('../domain/seed.mjs', import.meta.url).pathname, '--db', file, '--scale', 'fixtures', '--today', TODAY, ...a], { encoding: 'utf8' });
  try {
    const first = cli(); assert.equal(first.status, 0, first.stderr); assert.match(first.stdout, /seeded fixtures/);
    const s = openStore({ file }); s.run("UPDATE work_order SET plan_qty = 1001 WHERE wo = 'WO-240'"); s.close();
    const second = cli(); assert.equal(second.status, 0, second.stderr); assert.match(second.stdout, /already seeded.*--reset/); assert.equal(second.stderr, '');
    const kept = openStore({ file }); assert.equal(kept.query("SELECT plan_qty AS q FROM work_order WHERE wo = 'WO-240'")[0].q, 1001, 'an existing database is left alone'); kept.close();
    const reset = cli('--reset'); assert.equal(reset.status, 0, reset.stderr); assert.match(reset.stdout, /seeded fixtures/);
    const fresh = openStore({ file }); assert.equal(fresh.query("SELECT plan_qty AS q FROM work_order WHERE wo = 'WO-240'")[0].q, 1000); fresh.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
