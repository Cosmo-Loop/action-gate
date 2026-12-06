/**
 * Read-only DB template query port (Studio agent read extension).
 *  · Config: apps/server/actiongate.db.json (git-ignored; example actiongate.db.example.json). No secrets here — only the path to the driver config file.
 *  · No arbitrary SQL — only SELECT/WITH statements from `templates`, bind parameters only, row cap (default 200). Write statements are rejected at load.
 *  · The driver is loaded via createRequire from the configured moduleDir (not a server dependency — product boundary: Oracle is the domain's equipment).
 *  · A template runs only on the databases it names (`db`, or the list `dbs`; neither = `defaultDb`). The caller (the model,
 *    through Db.select, which runs without a click) can choose among those, never another — binding a template to a database
 *    is the operator's decision. Name a production database in a template only when its rows may go to the model provider.
 *  · Read-only by construction: SELECT/WITH only, no row-locking clauses, and each query runs inside SET TRANSACTION READ ONLY
 *    followed by a rollback. Callers have already passed runHandler (permission, input validation, audit).
 *  · Only the Oracle driver (`oracledb`) is implemented.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { CONFIG_DIR } from './config.js';

interface DbDef { driver: 'oracledb'; moduleDir: string; configFile: string; configKey: string; libDir?: string; note?: string }
/** domain: the knowledge partition this template covers — e.g. a host framework partition, a business partition, or 'dictionary' (data dictionary, neutral) */
interface TemplateDef { sql: string; desc: string; params?: Record<string, { type: 'string' | 'number'; required?: boolean; desc?: string }>; db?: string; dbs?: string[]; maxRows?: number; domain?: string }
interface DbFile { databases: Record<string, DbDef>; templates: Record<string, TemplateDef>; defaultDb?: string }

const fileOf = () => process.env.ACTIONGATE_DB_FILE || resolve(CONFIG_DIR, 'actiongate.db.json');
let cache: { at: number; file: string; cfg: DbFile } | null = null;
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

export function dbEnabled(): boolean { return existsSync(fileOf()); }

/** The databases a template may run on */
function dbsOf(t: TemplateDef, cfg: DbFile): string[] {
  if (Array.isArray(t.dbs) && t.dbs.length) return t.dbs.map(String);
  if (t.db) return [t.db];
  return cfg.defaultDb ? [cfg.defaultDb] : [];
}

function load(): DbFile {
  const file = fileOf();
  if (!existsSync(file)) throw new Error('db-not-configured: apps/server/actiongate.db.json missing (see actiongate.db.example.json)');
  if (cache && cache.file === file && Date.now() - cache.at < 10_000) return cache.cfg;
  const cfg = JSON.parse(readFileSync(file, 'utf8')) as DbFile;
  for (const [name, t] of Object.entries(cfg.templates || {})) {
    const sql = String(t.sql || '');
    const head = sql.trim().replace(/^\s*\/\*[\s\S]*?\*\/\s*/g, '').toUpperCase();
    if (!/^(SELECT|WITH)\b/.test(head)) throw new Error(`template-not-readonly:${name}`);
    if (/;\s*\S/.test(sql)) throw new Error(`template-multi-statement:${name}`);
    // row locks are writes in effect (they block other sessions) — FOR UPDATE / FOR SHARE / LOCK IN SHARE MODE
    if (/\bFOR\s+(UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/i.test(sql)) throw new Error(`template-locks-rows:${name}`);
    for (const db of dbsOf(t, cfg)) if (!own(cfg.databases, db)) throw new Error(`template-db-unknown:${name}:${db}`);
  }
  cache = { at: Date.now(), file, cfg };
  return cfg;
}

export function dbTemplates() {
  if (!dbEnabled()) return { enabled: false, databases: [], templates: [] };
  const cfg = load();
  return {
    enabled: true, defaultDb: cfg.defaultDb,
    databases: Object.entries(cfg.databases).map(([name, d]) => ({ name, driver: d.driver, note: d.note })),
    templates: Object.entries(cfg.templates).map(([name, t]) => ({ name, desc: t.desc, domain: t.domain ?? 'dictionary', params: t.params || {}, db: dbsOf(t, cfg)[0], dbs: dbsOf(t, cfg), maxRows: t.maxRows ?? 200 })),
    note: 'domain: the knowledge partition the template belongs to (host framework tables, business tables, or dictionary = data dictionary, neutral)',
  };
}

export async function dbSelect(template: string, params: Record<string, unknown>, dbName?: string) {
  const cfg = load();
  const t = own(cfg.templates, template);
  if (!t) throw new Error(`template-not-found:${template}`);
  const allowed = dbsOf(t, cfg);
  const name = dbName || allowed[0];
  if (!name) throw new Error(`db-not-configured-for:${template}`);
  if (!allowed.includes(name)) throw new Error(`db-not-allowed:${name} (template ${template} runs on: ${allowed.join(', ')})`);
  const def = own(cfg.databases, name);
  if (!def) throw new Error(`db-not-found:${name}`);
  if (def.driver !== 'oracledb') throw new Error(`driver-unsupported:${def.driver}`);
  // binds: only parameters the template declares, type-checked. Undeclared keys are rejected (no way into the SQL — binds only)
  const binds: Record<string, unknown> = {};
  const spec = t.params || {};
  for (const k of Object.keys(params || {})) if (!own(spec, k)) throw new Error(`param-not-declared:${k}`);
  for (const [k, ps] of Object.entries(spec)) {
    const v = (params || {})[k];
    if (v === undefined || v === null || v === '') { if (ps.required) throw new Error(`param-required:${k}`); binds[k] = null; continue; }
    if (ps.type === 'number') { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`param-not-number:${k}`); binds[k] = n; }
    else binds[k] = String(v).slice(0, 500);
  }
  const req = createRequire(resolve(def.moduleDir, 'package.json'));
  const oracledb = req('oracledb');
  if (def.libDir) { try { oracledb.initOracleClient({ libDir: def.libDir }); } catch { /* already initialized */ } }
  const conn = JSON.parse(readFileSync(def.configFile, 'utf8'))[def.configKey];
  if (!conn) throw new Error(`db-config-key-missing:${def.configKey}`);
  const maxRows = Math.min(t.maxRows ?? 200, 1000);
  const c = await oracledb.getConnection({ user: conn.user, password: conn.password, connectString: conn.connectString || `${conn.host}:${conn.port}/${conn.service || conn.serviceName}` });
  try {
    const t0 = Date.now();
    // a read-only transaction makes the database refuse any write the template text could still cause (functions with side effects)
    await c.execute('SET TRANSACTION READ ONLY');
    const r = await c.execute(t.sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows, fetchInfo: {} });
    // LOBs are reduced to strings (no object dumps reach the model)
    const rows = (r.rows || []).map((row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v && typeof v === 'object' && !(v instanceof Date) ? '[LOB]' : v])));
    return { db: name, template, rows, count: rows.length, truncated: rows.length >= maxRows, ms: Date.now() - t0 };
  } finally { await c.rollback?.().catch(() => undefined); await c.close().catch(() => undefined); }
}
