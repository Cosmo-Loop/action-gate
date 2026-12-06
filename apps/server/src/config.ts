import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = resolve(here, '..');          // apps/server
export const REPO_ROOT = resolve(APP_ROOT, '..', '..'); // action-gate
/** Where the server looks for its local files: `.env` and the `actiongate.*.json` files. Default: this app's directory.
 *  Read from the process environment only — it decides where `.env` is, so `.env` cannot set it. Tests point it at an empty
 *  directory so that a developer's own configuration never changes a test result. */
export const CONFIG_DIR = process.env.ACTIONGATE_CONFIG_DIR ? resolve(process.env.ACTIONGATE_CONFIG_DIR) : APP_ROOT;

// load .env (no dependency): already-set env vars are not overridden
(() => {
  const p = resolve(CONFIG_DIR, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
})();

export const config = {
  port: Number(process.env.PORT || 8790),
  isProd: process.env.NODE_ENV === 'production',
  operator: process.env.ACTIONGATE_OPERATOR || '',
  kbRoot: process.env.ACTIONGATE_KB_ROOT || resolve(REPO_ROOT, '.kb-local'),
  dbUrl: process.env.ACTIONGATE_DB_URL || '',
  reposFile: resolve(CONFIG_DIR, 'actiongate.repos.json'), // repo registration for the dev-request path — without it the Dev.* catalog is disabled
  dbSchema: process.env.ACTIONGATE_DB_SCHEMA || 'actiongate',
  sourcesFile: process.env.ACTIONGATE_SOURCES || resolve(CONFIG_DIR, 'actiongate.sources.json'),
  // /api/* requires a Bearer token. Empty: development warns and runs without auth, production refuses to start
  apiToken: (process.env.ACTIONGATE_API_TOKEN || '').trim(),
  // browser cross-origin allow list (exact Origin header match). Studio dev uses the /api proxy (same origin), so it can usually stay empty
  // live event buffer per ingest run (replayed to SSE subscribers that reconnect); older events are dropped
  sseRing: Math.max(1, Math.floor(Number(process.env.ACTIONGATE_SSE_RING)) || 5000),
  corsOrigins: (process.env.ACTIONGATE_CORS_ORIGINS || 'http://localhost:8791,http://127.0.0.1:8791').split(',').map((s) => s.trim()).filter(Boolean),
};
