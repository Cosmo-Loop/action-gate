/** Client for apps/server /api/kb + session map builder. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BASE = process.env.ACTIONGATE_API || 'http://127.0.0.1:8790';
// server token — env ACTIONGATE_API_TOKEN, else apps/server/.env in the same repo (../../server/.env whether run from dist/ or src/)
const readToken = (): string => {
  if (process.env.ACTIONGATE_API_TOKEN) return process.env.ACTIONGATE_API_TOKEN;
  const p = fileURLToPath(new URL('../../server/.env', import.meta.url));
  if (!existsSync(p)) return '';
  const m = readFileSync(p, 'utf8').split('\n').map((l) => l.match(/^\s*ACTIONGATE_API_TOKEN\s*=\s*(.*?)\s*$/)).find(Boolean);
  return m ? m[1] : '';
};
const TOKEN = readToken();
const HEADERS: Record<string, string> = TOKEN ? { authorization: `Bearer ${TOKEN}` } : {};

/**
 * Partitions this MCP server may read (env ACTIONGATE_MCP_DOMAINS, comma list). The server API is read with an operator
 * token that sees every partition; pinning keeps an agent that should only know one project out of the others.
 * Empty = every partition.
 */
export const PINNED = (process.env.ACTIONGATE_MCP_DOMAINS || '').split(',').map((s) => s.trim()).filter(Boolean);

/** An error worth showing to the MCP client as is: it names the server and, for auth failures, the setting to fix. */
export class KbApiError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

export interface NodeSummary { id: string; type: string; title: string; grade: string; tier: string; stale: boolean; links: number; source: string; domain?: string; updatedAt: string }
export interface QueryHit { id: string; title: string; score: number; grade: string; tier: string; type: string; domain: string; snippet: string }

const get = async <T,>(path: string, params?: Record<string, string>): Promise<T> => {
  const url = `${BASE}${path}${params ? `?${new URLSearchParams(params)}` : ''}`;
  let r: Response;
  try { r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: HEADERS }); }
  catch (e: any) { throw new KbApiError(`cannot reach the ActionGate server at ${BASE} (${e?.cause?.code ?? e?.name ?? 'network error'}) — start it with \`npm run studio:server\` or set ACTIONGATE_API`); }
  if (r.status === 404) return null as T;
  if (r.status === 401 || r.status === 403) {
    throw new KbApiError(`the ActionGate server at ${BASE} rejected the request (${r.status}): the token is missing or does not match — set ACTIONGATE_API_TOKEN to the server's token`, r.status);
  }
  if (!r.ok) throw new KbApiError(`the ActionGate server at ${BASE} answered ${r.status} ${r.statusText} for ${path}`, r.status);
  return r.json() as Promise<T>;
};

/** Resolve the domain parameter against the pinned partitions: default to the pin, refuse anything outside it. */
export function scopeDomains(domain?: string): string | undefined {
  const asked = (domain || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!PINNED.length) return asked.length ? asked.join(',') : undefined;
  if (!asked.length) return PINNED.join(',');
  const outside = asked.filter((d) => !PINNED.includes(d));
  if (outside.length) throw new KbApiError(`partition(s) not readable through this MCP server: ${outside.join(', ')} (ACTIONGATE_MCP_DOMAINS=${PINNED.join(',')})`);
  return asked.join(',');
}
/** URL path of a node id, each segment percent-encoded. null for an id with an empty, '.' or '..' segment: the URL parser would
 *  resolve it to another route (`x/../../stats`), so it cannot name a node. */
export function nodePath(id: string): string | null {
  const segs = String(id).split('/');
  if (!id || segs.some((x) => x === '' || x === '.' || x === '..')) return null;
  return segs.map(encodeURIComponent).join('/');
}
const dq = (domain?: string): Record<string, string> => { const d = scopeDomains(domain); return d ? { domain: d } : {}; };
const readable = (domain?: string) => !PINNED.length || (!!domain && PINNED.includes(domain));

export const api = {
  stats: (domain?: string) => get<{ total: number; byGrade: Record<string, number>; byTier: Record<string, number>; byType: Record<string, number>; byDomain?: Record<string, number>; stale: number; links: number }>('/api/kb/stats', dq(domain)),
  nodes: (params: Record<string, string>, domain?: string) => get<NodeSummary[]>('/api/kb/nodes', { ...params, ...dq(domain) }),
  query: (params: Record<string, string>, domain?: string) => get<{ q: string; tokens: string[]; total: number; hits: QueryHit[] }>('/api/kb/query', { ...params, ...dq(domain) }),
  /** One node with its backlinks; a node (or backlink) outside the pinned partitions is treated as absent, and so is an answer that
   *  is not a node (no string id). */
  node: async (id: string) => {
    const path = nodePath(id);
    if (!path) return null;
    const n = await get<any>(`/api/kb/nodes/${path}`);
    if (!n || typeof n.id !== 'string' || !readable(n.domain)) return null;
    if (PINNED.length) n.backlinks = (n.backlinks || []).filter((b: any) => readable(b.domain));
    return n;
  },
};

// ── grades ────────────────────────────────────────────────────────────────
export const GRADES = ['VERIFIED', 'DICTIONARY', 'INFERRED', 'DRAFT'] as const;
/** Reviewed by a person, or extracted deterministically. DRAFT and INFERRED (possibly model-written, unreviewed) only on request. */
export const DEFAULT_GRADES = ['VERIFIED', 'DICTIONARY'];
export function parseGrades(grade?: string): string[] | 'all' {
  if (!grade || !grade.trim()) return DEFAULT_GRADES;
  if (grade.trim().toLowerCase() === 'all') return 'all';
  const asked = grade.split(',').map((g) => g.trim().toUpperCase()).filter(Boolean);
  const bad = asked.filter((g) => !(GRADES as readonly string[]).includes(g));
  if (bad.length) throw new KbApiError(`unknown grade: ${bad.join(', ')} (use ${GRADES.join('|')} or all)`);
  return [...new Set(asked)];
}
/** The full grade word — a single letter would make DICTIONARY and DRAFT look the same. */
export const gradeLabel = (g: string) => (g === 'DRAFT' || g === 'INFERRED' ? `${g} (unreviewed)` : g);

/** Ranked search restricted to a grade set. The server filters one grade per request, so several grades are merged by score.
 *  When nothing matches and a grade, tier or type filter was applied, `unfiltered` is the number of hits the same query has in the
 *  same partitions without those filters, so the caller can tell 'no such content' from 'filtered out'. */
export async function search(q: string, o: { domain?: string; grade?: string; tier?: string; type?: string; limit?: number }) {
  const grades = parseGrades(o.grade);
  const k = String(o.limit ?? 20);
  const base: Record<string, string> = { q, k, ...(o.tier ? { tier: o.tier } : {}), ...(o.type ? { type: o.type } : {}) };
  const parts = grades === 'all' ? [await api.query(base, o.domain)] : await Promise.all(grades.map((g) => api.query({ ...base, grade: g }, o.domain)));
  const hits = parts.flatMap((p) => p.hits).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, o.limit ?? 20);
  const filtered = grades !== 'all' || !!o.tier || !!o.type;
  const unfiltered = !hits.length && filtered ? (await api.query({ q, k: '1' }, o.domain)).total : undefined;
  return { tokens: parts[0]?.tokens ?? [], total: parts.reduce((s, p) => s + p.total, 0), hits, grades, unfiltered };
}

/** The filters of a search as the client passed them, for messages (grades always, tier and type when set). */
export function filterText(grades: string[] | 'all', o: { tier?: string; type?: string }): string {
  return [grades === 'all' ? 'all grades' : `grade ${grades.join('+')}`, o.tier ? `tier=${o.tier}` : '', o.type ? `type=${o.type}` : ''].filter(Boolean).join(', ');
}

// ── node body paging ──────────────────────────────────────────────────────
export const GET_MAX_CHARS = 20_000;
/** Cut a body to a window so one large node (a source excerpt) cannot exceed an MCP client's tool-result limit. */
export function bodyWindow(body: string, offset = 0, max = GET_MAX_CHARS): string {
  const start = Math.min(Math.max(0, offset), body.length);
  const end = Math.min(body.length, start + max);
  const head = start > 0 ? `… [${start} chars before this point]\n` : '';
  const tail = end < body.length ? `\n… [truncated: ${body.length - end} more chars — call kb_get with offset=${end}]` : '';
  return `${head}${body.slice(start, end)}${tail}`;
}

/** Most documents the session map lists one by one; the rest are counted. */
export const MAP_MAX = 400;

/** Compact map: VERIFIED documents by tier/type, with counts of what is not listed. Shared by SessionStart injection and kb_map. */
export async function buildMap(tier?: string, domain?: string): Promise<string> {
  const stats = await api.stats(domain);
  const nVerified = stats.byGrade.VERIFIED || 0;
  // ask for every verified node (the stats count bounds it) — a fixed page could be filled by sections and hide documents
  const verified = nVerified ? await api.nodes({ grade: 'VERIFIED', limit: String(nVerified), ...(tier ? { tier } : {}) }, domain) : [];
  const docs = verified.filter((n) => n.type !== 'section').sort((a, b) => a.id.localeCompare(b.id));
  const sections = verified.length - docs.length;
  const listed = docs.slice(0, MAP_MAX);
  const byTierType = new Map<string, NodeSummary[]>();
  for (const n of listed) { const k = `${n.tier}/${n.type}`; (byTierType.get(k) || byTierType.set(k, []).get(k)!).push(n); }
  const lines: string[] = [];
  lines.push(`# ActionGate KB map — ${stats.total} nodes · ${stats.links} links · verified ${nVerified}`);
  if (stats.byDomain) lines.push(`partitions: ${Object.entries(stats.byDomain).map(([k, v]) => `${k} ${v}`).join(' · ')} (narrow with the domain parameter)`);
  lines.push(`tiers: ${Object.entries(stats.byTier).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  lines.push(`types: ${Object.entries(stats.byType).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  lines.push('', 'Usage: kb_search(q) → kb_get(id). The KB holds whatever sources the server ingested; only VERIFIED nodes were reviewed by a person. Search before reading code directly.');
  lines.push('', `## VERIFIED (human-verified) — listing ${listed.length} of ${docs.length} documents${tier ? ` in tier ${tier}` : ''}`);
  for (const [k, arr] of [...byTierType.entries()].sort()) {
    lines.push(`### ${k} (${arr.length})`);
    for (const n of arr) lines.push(`- ${n.id} — ${n.title}`);
  }
  if (docs.length > listed.length) lines.push(`… and ${docs.length - listed.length} more not listed (narrow with the tier or domain parameter, or use kb_search)`);
  if (sections) lines.push(`(${sections} sections not listed — each belongs to a listed document; kb_search finds them)`);
  return lines.join('\n');
}
