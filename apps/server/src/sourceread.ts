/**
 * Source text read port (Studio agent read extension) — the agent reads the actual file behind a knowledge node.
 *  · Scope: inside the root of an fs source registered in actiongate.sources.json, only the keys ingestion would capture
 *    (FsConnector.contains: include/exclude on every path component, no symbolic links, regular files only).
 *  · Safety: paths outside the root (.., absolute, symlink escape) are rejected · read cap 400 lines · search cap 200 hits · files over 2MB are skipped.
 *  · Search runs a model-written pattern without a click: it is capped at 500 characters, 64MB scanned and a 2s time budget
 *    that interrupts a backtracking pattern mid-line (vm timeout), so one query cannot stall the server.
 *  · No writes. Callers have already passed runHandler (permission, input validation, audit).
 */
import { closeSync, constants, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import { Script, createContext } from 'node:vm';
import { buildConnector, loadSourceDefs } from './registry.js';
import type { FsConnector } from './connectors/fs.js';

const MAX_READ_LINES = 400;
const MAX_SEARCH_HITS = 200;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function connectorOf(sourceId: string): FsConnector {
  const def = loadSourceDefs().find((d) => d.id === sourceId);
  if (!def) throw new Error(`source-not-found:${sourceId}`);
  if (def.kind !== 'fs') throw new Error(`source-not-fs:${sourceId}`);
  return buildConnector(def) as unknown as FsConnector;
}

/** Resolve a key to the file it names, only when the key is in the source's ingestion view (FsConnector.contains: include/exclude
 *  on every component, no symbolic link anywhere on the path, a regular file). The real path must still lie inside the real root. */
function safePath(c: FsConnector, key: string): string {
  const rel = String(key || '').replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error(`bad-key:${key}`);
  if (!c.contains(rel)) throw new Error(`key-not-in-source:${key}`);
  const rootReal = realpathSync(c.root);
  const abs = resolve(c.root, rel);
  const absReal = realpathSync(abs);
  if (absReal !== rootReal && !absReal.startsWith(rootReal + sep)) throw new Error(`key-escapes-root:${key}`);
  return absReal;
}

/** Read without following a link in the last component: an entry swapped for a link after the check is refused, not followed */
function readNoFollow(abs: string): string {
  const fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try { return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
}

export function sourceList(sourceId: string, pattern?: string, limit = 100) {
  const c = connectorOf(sourceId);
  const all = c.keys();
  const pat = pattern ? String(pattern).toLowerCase() : '';
  const hits = pat ? all.filter((k) => k.toLowerCase().includes(pat)) : all;
  const n = Math.min(Math.max(1, limit), 500);
  return { sourceId, total: hits.length, keys: hits.slice(0, n), truncated: hits.length > n };
}

export function sourceFind(sourceId: string, name: string, limit = 20) {
  const c = connectorOf(sourceId);
  const needle = String(name || '').toLowerCase();
  if (!needle) return { sourceId, total: 0, keys: [] };
  const hits = c.keys().filter((k) => basename(k).toLowerCase().includes(needle));
  // exact match (without extension) first
  hits.sort((a, b) => Number(basename(b).toLowerCase().replace(/\.[^.]+$/, '') === needle) - Number(basename(a).toLowerCase().replace(/\.[^.]+$/, '') === needle) || a.localeCompare(b));
  const n = Math.min(Math.max(1, limit), 100);
  return { sourceId, total: hits.length, keys: hits.slice(0, n) };
}

export function sourceRead(sourceId: string, key: string, offset = 1, limit = 200) {
  const c = connectorOf(sourceId);
  const abs = safePath(c, key);
  const st = statSync(abs);
  if (st.size > MAX_FILE_BYTES) throw new Error(`file-too-large:${key}:${st.size}`);
  const lines = readNoFollow(abs).split('\n');
  const from = Math.max(1, Math.floor(offset));
  const n = Math.min(Math.max(1, Math.floor(limit)), MAX_READ_LINES);
  const slice = lines.slice(from - 1, from - 1 + n);
  return { sourceId, key, totalLines: lines.length, offset: from, count: slice.length, text: slice.map((l, i) => `${from + i}: ${l}`).join('\n'), hasMore: from - 1 + n < lines.length };
}

/** A search (Source.search runs without a click, with a model-written pattern) may hold the event loop for at most this long */
const SEARCH_BUDGET_MS = Number(process.env.ACTIONGATE_SEARCH_BUDGET_MS) || 2000;
const MAX_QUERY_CHARS = 500;
const MAX_SEARCH_BYTES = 64 * 1024 * 1024;
// the per-file line loop runs in a vm context so its timeout can interrupt a catastrophically backtracking pattern
const SCAN = new Script('hits.length = 0; for (let i = 0; i < lines.length; i++) { if (re.test(lines[i])) { hits.push(i); if (hits.length >= want) break; } }');

export function sourceSearch(sourceId: string, q: string, opts: { regex?: boolean; limit?: number; pattern?: string } = {}) {
  const c = connectorOf(sourceId);
  const query = String(q || '');
  if (!query) return { sourceId, total: 0, hits: [] };
  if (query.length > MAX_QUERY_CHARS) throw new Error(`query-too-long:${query.length}>${MAX_QUERY_CHARS}`);
  let re: RegExp;
  try { re = opts.regex ? new RegExp(query, 'i') : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); } catch (e) { throw new Error(`bad-regex:${String((e as Error).message)}`); }
  const pat = opts.pattern ? String(opts.pattern).toLowerCase() : '';
  const n = Math.min(Math.max(1, opts.limit ?? 50), MAX_SEARCH_HITS);
  const hits: { key: string; line: number; text: string }[] = [];
  const ctx = createContext({ re, lines: [] as string[], hits: [] as number[], want: 0 });
  const deadline = Date.now() + SEARCH_BUDGET_MS;
  let scanned = 0, skipped = 0, bytes = 0;
  const stop = (stopped: string) => ({ sourceId, total: hits.length, hits, scanned, skipped, truncated: true, stopped });
  for (const key of c.keys()) {
    if (pat && !key.toLowerCase().includes(pat)) continue;
    const left = deadline - Date.now();
    if (left <= 0) return stop('time-limit');
    let abs: string;
    try { abs = safePath(c, key); } catch { skipped++; continue; }
    const size = statSync(abs).size;
    if (size > MAX_FILE_BYTES) { skipped++; continue; }
    if (bytes + size > MAX_SEARCH_BYTES) return stop('byte-limit');
    bytes += size; scanned++;
    let text: string; try { text = readNoFollow(abs); } catch { skipped++; continue; }
    const lines = text.split('\n');
    ctx.lines = lines; ctx.want = n - hits.length;
    try { SCAN.runInContext(ctx, { timeout: Math.max(1, left) }); }
    catch (e) {
      if ((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return stop('time-limit');
      throw e;
    }
    for (const i of ctx.hits as number[]) hits.push({ key, line: i + 1, text: lines[i].slice(0, 300) });
    if (hits.length >= n) return { sourceId, total: hits.length, hits, scanned, skipped, truncated: true };
  }
  return { sourceId, total: hits.length, hits, scanned, skipped, truncated: false };
}
