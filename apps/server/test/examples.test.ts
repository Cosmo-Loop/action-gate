// The committed example config files work as copied: paths exist in this repository, no live database URL, gate suites exist.
// Also the database smokes under examples/ (hospital, library, school): they drop and recreate a schema, so they must not connect
// without ACTIONGATE_TEST_DB=1 and take their credentials only from the PG* variables.
// Run: npx tsx apps/server/test/examples.test.ts
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..'); const REPO = resolve(APP, '..', '..');
let pass = 0, tot = 0;
const chk = (label: string, cond: boolean, extra = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? '   -> ' + extra : ''}`); };
const at = (p: string) => p.replace('/path/to/action-gate', REPO);

const sources = JSON.parse(readFileSync(resolve(APP, 'actiongate.sources.example.json'), 'utf8'));
for (const s of sources.sources) {
  chk(`source ${s.id}: root exists in the repository`, existsSync(at(s.root)), s.root);
  chk(`source ${s.id}: tier is framework, vendor or tenant`, ['framework', 'vendor', 'tenant'].includes(s.tier), s.tier);
  chk(`source ${s.id}: names its partition`, typeof s.domain === 'string' && !!s.domain);
}
const env = readFileSync(resolve(APP, '.env.example'), 'utf8');
chk('.env.example sets no database URL (unset = in-memory journal)', !/^\s*ACTIONGATE_DB_URL\s*=\s*\S/m.test(env));
chk('.env.example names no retired variable', !/STUDIO_AGENT_MODEL|CLAUDE_API_KEY|MCP_CLAUDE_MODEL|\bENT_|HARNESS_/.test(env));
// a note that lists documents names documents that exist
for (const s of sources.sources) for (const m of String(s.note ?? '').matchAll(/\b([A-Z][A-Z_]{3,})\b/g)) chk(`source ${s.id}: note names docs/${m[1]}.md, which exists`, existsSync(resolve(REPO, 'docs', `${m[1]}.md`)));
const suites = new Set([...readFileSync(resolve(REPO, 'scripts/test-all.mjs'), 'utf8').matchAll(/name:\s*'([^']+)'/g)].map((m) => m[1]));
const repos = JSON.parse(readFileSync(resolve(APP, 'actiongate.repos.example.json'), 'utf8'));
for (const r of repos.repos) for (const g of r.gates) {
  const m = String(g.cmd).match(/test-all\.mjs\s+(.*)$/); if (!m) continue;
  const missing = m[1].split(/\s+/).filter((n) => n && !suites.has(n));
  chk(`repo ${r.id} gate ${g.id}: every named suite exists`, missing.length === 0, missing.join(', '));
}
// the registration loads as the dev adapter reads it, and the files the gates execute are not writable by the agent
const require = createRequire(import.meta.url);
const ws = require('@cosmo-loop/action-gate-adapter-dev/workspace') as { createWorkspace(cfg: { repos: unknown[] }): { repos(): Promise<{ id: string; allow: string[]; deny: string[]; protected: string[] }[]> }; pathAllowed(rel: string, allow: string[], deny: string[], protect: string[]): { ok: boolean } };
let loaded: Awaited<ReturnType<ReturnType<typeof ws.createWorkspace>['repos']>> = [];
try { loaded = await ws.createWorkspace({ repos: repos.repos }).repos(); chk('repos example loads in the dev adapter', loaded.length === repos.repos.length); }
catch (e) { chk('repos example loads in the dev adapter', false, (e as Error).message); }
for (const r of repos.repos) {
  chk(`repo ${r.id}: no unsupported pr keys`, Object.keys(r.pr ?? {}).every((k) => ['kind', 'base', 'owner', 'repo', 'tokenEnv'].includes(k)), Object.keys(r.pr ?? {}).join(','));
  const l = loaded.find((x) => x.id === r.id); if (!l) continue;
  const gateFiles = r.gates.flatMap((g: { cmd: string }) => [...String(g.cmd).matchAll(/(?:^|\s)((?:scripts|test|src)\/[\w./-]+\.(?:mjs|js|ts|sh))/g)].map((m) => m[1]));
  for (const f of [...gateFiles, 'tsconfig.json', 'package.json']) chk(`repo ${r.id}: the agent cannot write ${f}`, !ws.pathAllowed(f, l.allow, l.deny, l.protected).ok);
}
// The smokes run against a stand-in pg module (fixtures/pg-stub.cjs) that prints the connection asked for and refuses it, so no
// database is reached here whatever the script would do. The environment is cleared of the opt-in and of every PG* variable.
const PG_STUB = resolve(APP, 'test', 'fixtures', 'pg-stub.cjs');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ACTIONGATE_TEST_DB' && !k.startsWith('PG')));
const runSmoke = (file: string, env: Record<string, string>) => spawnSync(process.execPath, ['--no-warnings', '--import', 'tsx', '--require', PG_STUB, file], { cwd: REPO, env: { ...cleanEnv, ...env }, encoding: 'utf8', timeout: 60_000 });
const clientsOf = (out: string) => [...out.matchAll(/^PG_STUB_CLIENT (.*)$/gm)].map((m) => JSON.parse(m[1]) as Record<string, unknown> | null);
for (const d of ['hospital', 'library', 'school']) {
  const file = `examples/${d}/smoke.ts`;
  const off = runSmoke(file, {});
  chk(`${file}: without ACTIONGATE_TEST_DB=1 it creates no database client and exits 0`, off.status === 0 && clientsOf(off.stdout).length === 0, `exit ${off.status} ${(off.stdout + off.stderr).trim().split('\n').slice(-1)[0] ?? ''}`);
  chk(`${file}: … and says how to opt in`, /ACTIONGATE_TEST_DB=1/.test(off.stdout + off.stderr));
  const on = runSmoke(file, { ACTIONGATE_TEST_DB: '1' });
  const [cfg] = clientsOf(on.stdout);
  chk(`${file}: with the opt-in and no PGPASSWORD it supplies no password of its own`, !!cfg && !('password' in cfg), JSON.stringify(cfg ?? null));
  chk(`${file}: … and fails when the connection is refused`, on.status !== 0);
  const src = readFileSync(resolve(REPO, file), 'utf8');
  chk(`${file}: scopeEnforce is makeScopeEnforce, which passes on the scope type each handler declares`, /scopeEnforce\s*=\s*makeScopeEnforce\(/.test(src) && !/=>\s*enforceScope\(pg,\s*uid,\s*dom,\s*act/.test(src));
}
console.log(`\n${pass}/${tot} ${pass === tot ? 'PASS' : 'FAIL'}`);
process.exit(pass === tot ? 0 : 1);
