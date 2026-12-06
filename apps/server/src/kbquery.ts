/**
 * Query (search) surface — the same BM25-lite (idf) retrieve as the citation gate, over the union of partitions.
 *  · /api/kb/nodes?q= is all-tokens-match (exact lookup). This is ranked search (query console, MCP kb_search).
 *  · The KB is the cached union of per-partition loadKB (the core loader as-is — same view as consumers),
 *    invalidated when an ingest run finishes (jobs.ts). Grade/tier/type filters are applied after the search.
 */
import { join } from 'node:path';
import { kbRetrieve, loadKB, tokenize, type KB } from '@cosmo-loop/action-gate';
import { config } from './config.js';

let version = 0;
import { invalidateNodesCache } from './domains.js';
const cache = new Map<string, { version: number; kb: KB; dom: Map<string, string> }>();

export function invalidateKbCache() { version++; cache.clear(); invalidateNodesCache(); }

function kbFor(domains: string[]) {
  const key = [...domains].sort().join(',');
  const hit = cache.get(key);
  if (hit && hit.version === version) return hit;
  const kb: KB = {}; const dom = new Map<string, string>();
  for (const d of domains) {
    let part: KB = {};
    try { part = loadKB(join(config.kbRoot, d)); } catch { /* partition directory missing */ }
    for (const [id, n] of Object.entries(part)) { kb[id] = n; dom.set(id, d); }
  }
  const entry = { version, kb, dom };
  cache.set(key, entry);
  return entry;
}

export interface QueryHit { id: string; title: string; score: number; grade: string; tier: string; type: string; domain: string; source: string; snippet: string }
export interface QueryFilter { grade?: string; tier?: string; type?: string }

/** Excerpt the first body line containing a query token (else the first lines). Strips markdown decoration and frontmatter remnants. */
function snippetOf(body: string, tokens: string[], max = 220): string {
  const lines = body.split('\n').map((l) => l.replace(/^[\s#>*\-`|]+/, '').trim()).filter((l) => l && !/^(path|lines|exports|type|words|sections|doc):/.test(l));
  const hit = lines.find((l) => { const lt = l.toLowerCase(); return tokens.some((t) => lt.includes(t)); }) || lines[0] || '';
  return hit.length > max ? `${hit.slice(0, max)}…` : hit;
}

export function queryKb(domains: string[], q: string, k: number, f: QueryFilter = {}): { q: string; tokens: string[]; total: number; hits: QueryHit[] } {
  const tokens = tokenize(q);
  if (!tokens.length || !domains.length) return { q, tokens, total: 0, hits: [] };
  const { kb, dom } = kbFor(domains);
  // Studio lists every grade (drafts included) — the grade filter below narrows it; the citation gate still cites verified only
  const scored = kbRetrieve(kb, q, Number.MAX_SAFE_INTEGER, { statuses: 'all' });
  const rows = scored.map((s) => { const n = kb[s.id]; return { n, s }; }).filter(({ n }) =>
    (!f.grade || n.status.toUpperCase() === f.grade.toUpperCase()) && (!f.tier || n.tier === f.tier) && (!f.type || n.type === f.type));
  return {
    q, tokens, total: rows.length,
    hits: rows.slice(0, k).map(({ n, s }) => ({ id: n.id, title: n.title, score: Math.round(s.score * 100) / 100, grade: n.status.toUpperCase(), tier: n.tier, type: n.type,
      domain: dom.get(n.id) || '', source: n.source, snippet: snippetOf(n.body, tokens) })),
  };
}
