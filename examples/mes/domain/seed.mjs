#!/usr/bin/env node
// examples/mes/domain/seed — deterministic synthetic data.
//  Fixtures (fixtures.json) are inserted verbatim with $today/$yesterday resolved; `scale: 'full'` then generates around them
//  with a seeded PRNG so the same (seed, today) always yields the same database. The bench uses `scale: 'fixtures'`.
//  usage: node seed.mjs [--db mes.db] [--reset] [--today YYYY-MM-DD] [--seed 42] [--scale full|fixtures]
//  An already seeded --db file is left unchanged; --reset deletes it first.
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { DOWNTIME_CODES } from './policy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** mulberry32 — small, seeded, good enough for synthetic data */
export function prng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(next() * arr.length)];
  const weighted = (pairs) => { const total = pairs.reduce((s, [, w]) => s + w, 0); let r = next() * total; for (const [v, w] of pairs) { r -= w; if (r <= 0) return v; } return pairs[pairs.length - 1][0]; };
  const normal = (mean, sd) => { const u = 1 - next(), v = next(); return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  return { next, int, pick, weighted, normal };
}

const isoDate = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return isoDate(d); };

const INSPECTION_ITEMS = {
  AIR_PURIFIER: [{ item: 'NOISE_DB', limit: 45.0, mean: 41.5, sd: 2.2, above: true }, { item: 'LEAK_PA', limit: 30, mean: 18, sd: 6, above: true }],
  KETTLE:       [{ item: 'BOIL_TIME_S', limit: 180, mean: 168, sd: 7, above: true }, { item: 'INSULATION_MOHM', limit: 2, mean: 12, sd: 4, above: false }],
  HAIR_DRYER:   [{ item: 'AIRFLOW_M3H', limit: 60, mean: 68, sd: 4, above: false }, { item: 'CORD_PULL_N', limit: 50, mean: 62, sd: 5, above: false }],
};
const DEFECT_RATE = { L1: 0.022, L2: 0.021, L3: 0.031 };

export function seed(store, opts = {}) {
  const today = opts.today ?? isoDate(new Date());
  const yesterday = addDays(today, -1);
  const scale = opts.scale ?? 'full';
  const rnd = prng(opts.seed ?? 42);
  const fx = JSON.parse(readFileSync(join(HERE, 'fixtures.json'), 'utf8'));
  const res = (v) => (v === '$today' ? today : v === '$yesterday' ? yesterday : v);
  const now = `${today}T08:00:00Z`;

  store.tx(() => {
    for (const r of fx.plant) store.run('INSERT INTO plant VALUES (?,?)', [r.plant_code, r.name]);
    for (const r of fx.product) store.run('INSERT INTO product VALUES (?,?,?)', [r.product_code, r.name, r.family]);
    for (const r of fx.line) store.run('INSERT INTO line VALUES (?,?,?,?)', [r.line_code, r.plant_code, r.name, r.product_code]);
    for (const r of fx.bom_item) store.run('INSERT INTO bom_item VALUES (?,?,?)', [r.product_code, r.material_code, r.qty_per]);
    for (const r of fx.work_order) store.run('INSERT INTO work_order (wo, plant_code, line_code, product_code, status, plan_qty, plan_date, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?)', [r.wo, 'P100', r.line_code, r.product_code, r.status, r.plan_qty, res(r.plan_date), now, 'seed']);
    for (const r of fx.lot) store.run('INSERT INTO lot VALUES (?,?,?,?,?,?,?,?,?)', [r.lot, r.wo, r.line_code, r.product_code, r.qty, r.status, r.hold_reason ?? null, r.ship ?? null, now]);
    for (const r of fx.inspection) store.run('INSERT INTO inspection (lot,item,value,limit_value,result,at) VALUES (?,?,?,?,?,?)', [r.lot, r.item, r.value, r.limit_value, r.result, res(r.at)]);
    for (const r of fx.line_perf) store.run('INSERT INTO line_perf VALUES (?,?,?,?,?,?)', [r.line_code, res(r.date), r.shift, r.good_qty, r.defect_qty, r.downtime_min]);
    for (const r of fx.equipment) store.run('INSERT INTO equipment VALUES (?,?,?,?,?)', [r.eqp, r.line_code, r.name, r.status, r.since ?? null]);
    for (const r of fx.stock_move) store.run('INSERT INTO stock_move (whouse,material_code,qty,kind,ref,at) VALUES (?,?,?,?,?,?)', [r.whouse, r.material_code, r.qty, r.kind, r.ref, res(r.at)]);
    for (const r of fx.shipment) { store.run('INSERT INTO shipment VALUES (?,?,?)', [r.ship, r.status, now]); for (const l of r.lots) store.run('INSERT INTO shipment_lot VALUES (?,?)', [r.ship, l]); }
    for (const r of fx.plan) store.run('INSERT INTO plan VALUES (?,?,?,?,?)', [r.plan, r.line_code, r.product_code, r.qty, r.week]);
    for (const r of fx.user_account) store.run('INSERT INTO user_account VALUES (?,?,?,?)', [r.user_id, r.display_name, JSON.stringify(r.roles), JSON.stringify(r.lines)]);

    if (scale === 'full') generate(store, rnd, fx, today);
  });
  store.mutations = 0; // seeding is not a business mutation
  return { today, yesterday, scale };
}

function generate(store, rnd, fx, today) {
  const lines = fx.line; const productOf = Object.fromEntries(fx.product.map((p) => [p.product_code, p]));
  const usedWo = new Set(fx.work_order.map((w) => w.wo)); const usedLot = new Set(fx.lot.map((l) => l.lot));
  let woSeq = 1000, lotSeq = 2000, shipSeq = 100, grSeq = 2000;
  const nextWo = () => { let id; do { id = `WO-${woSeq++}`; } while (usedWo.has(id)); return id; };
  const nextLot = () => { let id; do { id = `LOT-${lotSeq++}`; } while (usedLot.has(id)); return id; };
  // 30-day window: 23 past days, today, 6 future days — ~300 work orders
  for (let d = -23; d <= 6; d++) {
    const date = addDaysLocal(today, d);
    for (const line of lines) {
      const n = d === 0 ? 2 : rnd.int(2, 4);
      for (let i = 0; i < n; i++) {
        const wo = nextWo();
        const status = d < 0 ? rnd.weighted([['CLOSED', 85], ['CANCELLED', 5], ['HOLD', 10]]) : d === 0 ? rnd.pick(['RELEASED', 'IN_PROGRESS']) : 'PLANNED';
        const qty = rnd.int(3, 12) * 50;
        store.run('INSERT INTO work_order (wo, plant_code, line_code, product_code, status, plan_qty, plan_date, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?)', [wo, 'P100', line.line_code, line.product_code, status, qty, date, `${date}T06:00:00Z`, 'seed']);
        if (status === 'PLANNED') continue;
        const lots = rnd.int(2, 6); const perLot = Math.max(10, Math.round(qty / lots / 10) * 10);
        for (let k = 0; k < lots; k++) {
          const lot = nextLot();
          const lotStatus = status === 'CLOSED' ? rnd.weighted([['SHIPPED', 70], ['OK', 25], ['SCRAPPED', 5]]) : status === 'CANCELLED' ? 'SCRAPPED' : rnd.weighted([['OK', 85], ['HOLD', 15]]);
          let ship = null;
          if (lotStatus === 'SHIPPED') { ship = `SH-${shipSeq++}`; store.run('INSERT INTO shipment VALUES (?,?,?)', [ship, 'CONFIRMED', `${date}T18:00:00Z`]); }
          store.run('INSERT INTO lot VALUES (?,?,?,?,?,?,?,?,?)', [lot, wo, line.line_code, line.product_code, perLot, lotStatus, lotStatus === 'HOLD' ? 'QC_FAIL' : null, ship, `${date}T10:00:00Z`]);
          if (ship) store.run('INSERT INTO shipment_lot VALUES (?,?)', [ship, lot]);
          const items = INSPECTION_ITEMS[productOf[line.product_code].family];
          for (const it of items.slice(0, rnd.int(1, items.length))) {
            let value = Math.round(rnd.normal(it.mean, it.sd) * 10) / 10;
            if (lotStatus === 'HOLD' && it === items[0]) value = it.above ? it.limit + rnd.int(1, 5) : it.limit - rnd.int(1, 3); // the failed item that caused the hold
            // a lot that is OK or SHIPPED has no failed inspection (a failure holds the lot — kb/qc-hold); clamp the tail into the limit
            if (lotStatus !== 'HOLD' && lotStatus !== 'SCRAPPED') value = it.above ? Math.min(value, it.limit - 0.1) : Math.max(value, it.limit + 0.1);
            const pass = it.above ? value <= it.limit : value >= it.limit;
            store.run('INSERT INTO inspection (lot,item,value,limit_value,result,at) VALUES (?,?,?,?,?,?)', [lot, it.item, value, it.limit, pass ? 'PASS' : 'FAIL', date]);
          }
        }
      }
      // line performance: two shifts per past day (fixtures already cover today/yesterday shift A for some lines)
      if (d < 0 || d === 0) for (const shift of d === 0 ? ['B'] : ['A', 'B']) {
        const exists = store.query('SELECT 1 FROM line_perf WHERE line_code=? AND date=? AND shift=?', [line.line_code, date, shift]).length;
        if (exists) continue;
        const good = rnd.int(380, 470); const defect = Math.round(good * DEFECT_RATE[line.line_code] * (0.6 + rnd.next() * 0.8));
        store.run('INSERT INTO line_perf VALUES (?,?,?,?,?,?)', [line.line_code, date, shift, good, defect, rnd.int(0, 45)]);
      }
    }
    // equipment events: ~500 over the window
    if (d <= 0) for (let e = 0; e < rnd.int(14, 22); e++) {
      const eqp = rnd.pick(fx.equipment);
      store.run('INSERT INTO equipment_event (eqp,line_code,code,minutes,at,note) VALUES (?,?,?,?,?,?)',
        [eqp.eqp, eqp.line_code, rnd.weighted([['MECH', 35], ['ELEC', 20], ['MAT', 15], ['CHG', 20], ['QUAL', 5], ['OTHER', 5]]), rnd.int(3, 90), `${date}T${String(rnd.int(6, d === 0 ? 7 : 21)).padStart(2, '0')}:${String(rnd.int(0, 59)).padStart(2, '0')}:00Z`, null]); // today's events are before the seed's "now" (08:00Z)
    }
    // stock moves: receipts and issues per material, ~800 over the window
    if (d <= 0) for (const m of ['FILTER-H13', 'MOTOR-12V', 'HEATER-1.8K', 'HOUSING-AP', 'BODY-KT', 'CORD-1.5M']) {
      if (rnd.next() < 0.5) store.run('INSERT INTO stock_move (whouse,material_code,qty,kind,ref,at) VALUES (?,?,?,?,?,?)', ['WH-RAW', m, rnd.int(2, 12) * 100, 'RECEIPT', `GR-${grSeq++}`, date]);
      const issuable = store.query("SELECT wo FROM work_order WHERE plan_date=? AND status IN ('RELEASED','IN_PROGRESS','CLOSED','HOLD')", [date]).map((r) => r.wo);
      if (issuable.length) for (let k = 0; k < rnd.int(2, 4); k++) store.run('INSERT INTO stock_move (whouse,material_code,qty,kind,ref,at) VALUES (?,?,?,?,?,?)', ['WH-RAW', m, -rnd.int(1, 6) * 25, 'ISSUE', rnd.pick(issuable), date]);
    }
  }
  // keep every WH-RAW balance non-negative — top up where issues exceeded receipts (a real plant would not issue what it does not have)
  for (const r of store.query("SELECT material_code, qty FROM stock WHERE whouse='WH-RAW' AND qty < 0")) {
    store.run('INSERT INTO stock_move (whouse,material_code,qty,kind,ref,at) VALUES (?,?,?,?,?,?)', ['WH-RAW', r.material_code, -r.qty + 500, 'RECEIPT', 'GR-OPEN', addDaysLocal(today, -24)]);
  }
}
const addDaysLocal = addDays;

/** Integrity checks — the number of violations is printed and should be 0. */
export function verify(store) {
  const q = (sql) => store.query(sql);
  const checks = [
    ['foreign keys', q('PRAGMA foreign_key_check').length],
    ['work_order.status in domain', q("SELECT 1 FROM work_order WHERE status NOT IN ('PLANNED','RELEASED','IN_PROGRESS','HOLD','CLOSED','CANCELLED')").length],
    ['lot.line matches its work order', q('SELECT 1 FROM lot l JOIN work_order w ON w.wo=l.wo WHERE w.line_code<>l.line_code').length],
    ['shipped lots belong to a shipment', q("SELECT 1 FROM lot l WHERE l.status='SHIPPED' AND NOT EXISTS (SELECT 1 FROM shipment_lot s WHERE s.lot=l.lot)").length],
    ['held lots have a reason', q("SELECT 1 FROM lot WHERE status='HOLD' AND (hold_reason IS NULL OR hold_reason='')").length],
    ['inspection results agree with limits', q("SELECT 1 FROM inspection WHERE (item IN ('NOISE_DB','LEAK_PA','BOIL_TIME_S') AND ((value<=limit_value)<>(result='PASS'))) OR (item IN ('INSULATION_MOHM','AIRFLOW_M3H','CORD_PULL_N') AND ((value>=limit_value)<>(result='PASS')))").length],
    ['dates are YYYY-MM-DD', q("SELECT 1 FROM work_order WHERE plan_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'").length],
    ['raw stock non-negative', q("SELECT 1 FROM stock WHERE whouse='WH-RAW' AND qty<0").length],
    ['downtime minutes 1..480', q('SELECT 1 FROM equipment_event WHERE minutes<1 OR minutes>480').length],
    ['downtime codes declared', q(`SELECT 1 FROM equipment_event WHERE code NOT IN (${DOWNTIME_CODES.map((c) => `'${c}'`).join(',')})`).length],
    ['OK/SHIPPED lots have no failed inspection', q("SELECT 1 FROM lot l WHERE l.status IN ('OK','SHIPPED') AND EXISTS (SELECT 1 FROM inspection i WHERE i.lot=l.lot AND i.result='FAIL')").length],
    ['stock issues reference started work orders', q("SELECT 1 FROM stock_move s WHERE s.kind='ISSUE' AND NOT EXISTS (SELECT 1 FROM work_order w WHERE w.wo=s.ref AND w.status IN ('RELEASED','IN_PROGRESS','CLOSED','HOLD'))").length],
  ];
  const counts = Object.fromEntries(['work_order', 'lot', 'inspection', 'equipment_event', 'stock_move', 'line_perf', 'shipment'].map((t) => [t, q(`SELECT COUNT(*) c FROM ${t}`)[0].c]));
  return { violations: checks.filter(([, n]) => n > 0), checks, counts };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2); const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const file = opt('--db');
  // seeding twice would collide with the first run's rows. An existing database is left alone unless --reset says to rebuild it
  //  (the file is deleted, trail included, and written again from the same seed).
  if (file && args.includes('--reset')) for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) rmSync(f, { force: true });
  const store = openStore({ file });
  if (store.query('SELECT COUNT(*) AS n FROM user_account')[0].n) {
    console.log(`${file ?? 'database'} is already seeded — nothing changed. Run again with --reset to delete it and seed from scratch.`);
    store.close(); process.exit(0);
  }
  const info = seed(store, { today: opt('--today'), seed: Number(opt('--seed', 42)), scale: opt('--scale', 'full') });
  const v = verify(store);
  console.log(`seeded ${info.scale} · today ${info.today} · ${Object.entries(v.counts).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  console.log(`integrity violations: ${v.violations.length}${v.violations.length ? ' — ' + v.violations.map(([n, c]) => `${n}(${c})`).join(', ') : ''}`);
  process.exit(v.violations.length ? 1 : 0);
}
