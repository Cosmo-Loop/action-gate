// Shared helpers for the apps/server tests: a counter, raw HTTP (keeps the request target byte-for-byte) and a server launcher.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// A developer's own apps/server/.env and actiongate.*.json must not change a test result: every test reads its local
// configuration from an empty directory unless it names one. Set at import, before a test loads any server module.
export const EMPTY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'ag-server-config-'));
if (!process.env.ACTIONGATE_CONFIG_DIR) process.env.ACTIONGATE_CONFIG_DIR = EMPTY_CONFIG_DIR;

export function counter() {
  let pass = 0, tot = 0;
  const chk = (label: string, cond: boolean, extra = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? '   -> ' + extra : ''}`); };
  const fail = (label: string) => chk(label, false);
  const end = () => { console.log(`\n${pass}/${tot} ${pass === tot ? 'PASS' : 'FAIL'}`); process.exit(pass === tot ? 0 : 1); };
  return { chk, fail, end };
}

export interface Res { status: number; body: string; json: any }
export function http(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((ok, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => (b += c)); res.on('end', () => { let j: any = null; try { j = JSON.parse(b); } catch { /* not json */ } ok({ status: res.statusCode ?? 0, body: b, json: j }); });
    });
    req.on('error', fail); if (body) req.write(body); req.end();
  });
}

/** Start apps/server on a free port with the given environment (no database, no model key unless given) */
export async function startServer(env: Record<string, string>): Promise<{ port: number; child: ChildProcess; log: () => string }> {
  const e: NodeJS.ProcessEnv = { ...process.env, PORT: '0', NODE_ENV: 'development', ACTIONGATE_OPERATOR: 'operator', ACTIONGATE_DB_URL: '' };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'ANTHROPIC_MODEL', 'ACTIONGATE_MODEL_AGENT', 'ACTIONGATE_KB_PATH', 'GITEA_TOKEN', 'ACTIONGATE_API_TOKEN']) delete e[k];
  Object.assign(e, env);
  const child = spawn(process.execPath, ['--import', 'tsx', join(APP, 'src/index.ts')], { cwd: APP, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const port = await new Promise<number>((ok, fail) => {
    const t = setTimeout(() => fail(new Error(`server did not start:\n${log}`)), 30000);
    const on = (c: Buffer) => { log += c.toString(); const m = log.match(/listening at http:\/\/127\.0\.0\.1:(\d+)/); if (m) { clearTimeout(t); ok(Number(m[1])); } };
    child.stdout!.on('data', on); child.stderr!.on('data', on);
    child.on('exit', (code) => { clearTimeout(t); fail(new Error(`server exited ${code}:\n${log}`)); });
  });
  return { port, child, log: () => log };
}
export const stopServer = (c: ChildProcess) => new Promise<void>((ok) => { c.removeAllListeners('exit'); if (c.exitCode !== null) return ok(); c.on('exit', () => ok()); c.kill('SIGTERM'); });
