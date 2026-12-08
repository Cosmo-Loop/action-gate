// Db.select: a template runs only on the databases it names, read-only, with own-property lookups.
// A fake `oracledb` driver records what it was asked. Run: npx tsx apps/server/test/dbread.test.ts
import './helpers.js';   // first: reads local configuration from an empty directory, not from the developer's own files
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, tot = 0;
const chk = (label: string, cond: boolean, extra = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? '   -> ' + extra : ''}`); };

const dir = mkdtempSync(join(tmpdir(), 'ag-db-'));
const mod = join(dir, 'drv'); mkdirSync(join(mod, 'node_modules', 'oracledb'), { recursive: true });
writeFileSync(join(mod, 'package.json'), '{"name":"drv","private":true}');
writeFileSync(join(mod, 'node_modules', 'oracledb', 'index.js'), `
const log = (globalThis.__oraLog ??= []);
module.exports = { OUT_FORMAT_OBJECT: 4002, initOracleClient() {},
  async getConnection(o) { log.push(['connect', o.user]); return {
    async execute(sql) { log.push(['execute', sql]); return { rows: [{ X: 1 }] }; },
    async rollback() { log.push(['rollback']); }, async close() { log.push(['close']); } }; } };`);
writeFileSync(join(dir, 'conn.json'), JSON.stringify({ dev: { user: 'DEV', password: 'p', connectString: 'd' }, prod: { user: 'PROD', password: 'p', connectString: 'p' } }));
const dbDef = (key: string) => ({ driver: 'oracledb', moduleDir: mod, configFile: join(dir, 'conn.json'), configKey: key });
const base = { defaultDb: 'dev', databases: { dev: dbDef('dev'), prod: dbDef('prod') } };
const write = (templates: Record<string, unknown>) => writeFileSync(join(dir, 'db.json'), JSON.stringify({ ...base, templates }));
process.env.ACTIONGATE_DB_FILE = join(dir, 'db.json');
const { dbSelect, dbTemplates } = await import('../src/dbread.js');
const log = () => ((globalThis as { __oraLog?: unknown[][] }).__oraLog ??= []);
const err = async (f: () => Promise<unknown>) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };

try {
  write({
    'pinned.dev': { sql: 'SELECT 1 X FROM DUAL', desc: 'd', db: 'dev' },
    'default.only': { sql: 'SELECT 2 X FROM DUAL', desc: 'd' },
    'both': { sql: 'SELECT 3 X FROM DUAL', desc: 'd', dbs: ['dev', 'prod'] },
  });
  const e1 = await err(() => dbSelect('pinned.dev', {}, 'prod'));
  chk('a template bound to dev cannot be run on prod by the caller', /db-not-allowed:prod/.test(e1), e1);
  chk('… and no connection to prod was opened', !log().some((l) => l[0] === 'connect' && l[1] === 'PROD'));
  const e2 = await err(() => dbSelect('default.only', {}, 'prod'));
  chk('a template without db runs only on defaultDb', /db-not-allowed:prod/.test(e2), e2);
  const ok = await dbSelect('both', {}, 'prod');
  chk('a template that lists dbs may run on each of them', ok.db === 'prod');
  const r = await dbSelect('pinned.dev', {});
  chk('omitting db uses the template database', r.db === 'dev' && r.count === 1);
  const seq = log().map((l) => l[0] === 'execute' ? `execute:${String(l[1]).slice(0, 40)}` : String(l[0])).slice(-5).join(' ');
  chk('the query runs inside SET TRANSACTION READ ONLY, then rolls back', /execute:SET TRANSACTION READ ONLY execute:SELECT .* rollback close/.test(seq), seq);
  chk('Db.templates lists the allowed databases', (dbTemplates() as { templates: { name: string; dbs: string[] }[] }).templates.find((t) => t.name === 'both')?.dbs.join(',') === 'dev,prod');
  for (const n of ['__proto__', 'constructor', 'toString']) {
    const e = await err(() => dbSelect(n, {}));
    chk(`template '${n}' is not found (own properties only)`, /template-not-found/.test(e), e);
  }
  const ec = await err(() => dbSelect('pinned.dev', {}, 'constructor'));
  chk("db 'constructor' is refused", /db-not-allowed/.test(ec), ec);
  const ep = await err(() => dbSelect('pinned.dev', { constructor: 1 } as Record<string, unknown>));
  chk("param 'constructor' is undeclared", /param-not-declared/.test(ep), ep);

  for (const [n, sql] of [['lock', 'SELECT * FROM T WHERE ID = :id FOR UPDATE'], ['lock2', 'select * from t for  update nowait'], ['share', 'SELECT * FROM T LOCK IN SHARE MODE'], ['write', 'DELETE FROM T'], ['multi', 'SELECT 1 FROM DUAL; DELETE FROM T']]) {
    write({ [n]: { sql, desc: 'd' } });
    await new Promise((res) => setTimeout(res, 5));
    // the load cache is keyed by file and time; a new file name forces a reload
    process.env.ACTIONGATE_DB_FILE = join(dir, `db-${n}.json`); writeFileSync(process.env.ACTIONGATE_DB_FILE, JSON.stringify({ ...base, templates: { [n]: { sql, desc: 'd' } } }));
    const e = await err(() => dbSelect(n, { id: 1 }));
    chk(`'${sql}' is refused at load`, /template-(locks-rows|not-readonly|multi-statement)/.test(e), e);
  }
  process.env.ACTIONGATE_DB_FILE = join(dir, 'db-unknown.json'); writeFileSync(process.env.ACTIONGATE_DB_FILE, JSON.stringify({ ...base, templates: { t: { sql: 'SELECT 1 FROM DUAL', desc: 'd', db: 'nope' } } }));
  chk('a template naming an unknown database is refused at load', /template-db-unknown/.test(await err(() => dbSelect('t', {}))));
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`\n${pass}/${tot} ${pass === tot ? 'PASS' : 'FAIL'}`);
process.exit(pass === tot ? 0 : 1);
