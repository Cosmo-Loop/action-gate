// examples/mes/domain/store — the only thing that touches the database.
//  One interface for a file-backed database and an in-memory one (both node:sqlite). Handlers get `query`/`run`
//  through the core's `ctx.db`; the host wraps a confirmed execution in `tx`. `mutations` counts rows changed in
//  business tables so a test or the bench can state "nothing happened" without interpreting the trace.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECORD_TABLES = /^\s*(insert|update|delete)\s+(into\s+|from\s+)?(ag_decision|ag_lineage|ag_audit)\b/i;
const WRITE = /^\s*(insert|update|delete)\b/i;

/** @param {{ file?: string, schema?: boolean }} opts  file omitted → in-memory. schema=false skips DDL (existing file). */
export function openStore(opts = {}) {
  const db = new DatabaseSync(opts.file ?? ':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  if (opts.schema !== false) {
    const ddl = readFileSync(join(HERE, 'schema.sql'), 'utf8');
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_order'").get();
    if (!has) db.exec(ddl); else migrate(db, ddl);
  }
  // statements are prepared once per SQL text: the handlers and the recorder repeat a small fixed set of statements
  const prepared = new Map();
  const stmt = (sql) => { let s = prepared.get(sql); if (!s) { s = db.prepare(sql); if (prepared.size < 500) prepared.set(sql, s); } return s; };
  const store = {
    db,
    mutations: 0,
    /** SELECT → rows (camelCase handled by aliases in SQL) */
    query(sql, params = []) { return stmt(sql).all(...params).map((r) => ({ ...r })); }, // plain objects (node:sqlite returns null-prototype rows)
    /** INSERT/UPDATE/DELETE → { changes, lastId }. Business-table changes add to `mutations`; ag_* records do not. */
    run(sql, params = []) {
      const r = stmt(sql).run(...params);
      if (WRITE.test(sql) && !RECORD_TABLES.test(sql)) store.mutations += Number(r.changes) || 0;
      return { changes: Number(r.changes) || 0, lastId: Number(r.lastInsertRowid) || 0 };
    },
    /** one SQL for both reads and writes — this is what `deps.db` / `ctx.db` get */
    async exec(sql, params = []) { return /^\s*(select|with|pragma)\b/i.test(sql) ? store.query(sql, params) : [store.run(sql, params)]; },
    /** transaction: throws roll back everything inside, mutations counter included */
    tx(fn) {
      const before = store.mutations;
      db.exec('BEGIN');
      try { const out = fn(); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); store.mutations = before; throw e; }
    },
    async txAsync(fn) {
      const before = store.mutations;
      db.exec('BEGIN');
      try { const out = await fn(); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); store.mutations = before; throw e; }
    },
    close() { db.close(); },
  };
  return store;
}

/** Bring a database file written by an earlier version of schema.sql up to the current shape, in place and idempotently:
 *  new nullable columns, the widened ag_lineage status set (observed, interrupted), and the indexes. Business rows and the trail are kept. */
function migrate(db, ddl) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  db.exec('BEGIN');
  try {
    if (!cols('work_order').includes('base_qty')) db.exec('ALTER TABLE work_order ADD COLUMN base_qty INTEGER CHECK (base_qty > 0)');
    const lineage = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ag_lineage'").get()?.sql ?? '';
    if (!lineage.includes("'interrupted'")) {
      // a CHECK constraint cannot be altered in SQLite: rebuild the table from the current DDL and copy the rows over
      const create = ddl.match(/CREATE TABLE ag_lineage\b[\s\S]*?\);/)[0];
      const old = cols('ag_lineage');
      db.exec('ALTER TABLE ag_lineage RENAME TO ag_lineage_old'); db.exec(create);
      db.exec(`INSERT INTO ag_lineage (${old.join(',')}) SELECT ${old.join(',')} FROM ag_lineage_old`); db.exec('DROP TABLE ag_lineage_old');
    }
    for (const c of ['proposed_at TEXT', 'client_history INTEGER', 'guard_level TEXT']) if (!cols('ag_lineage').includes(c.split(' ')[0])) db.exec(`ALTER TABLE ag_lineage ADD COLUMN ${c}`);
    if (!cols('ag_audit').includes('lineage_id')) db.exec('ALTER TABLE ag_audit ADD COLUMN lineage_id INTEGER');
    for (const ix of ddl.match(/CREATE (UNIQUE )?INDEX IF NOT EXISTS[^;]*;/g) ?? []) db.exec(ix);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
