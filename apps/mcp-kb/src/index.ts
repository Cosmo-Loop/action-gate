#!/usr/bin/env node
/**
 * actiongate-kb — stdio MCP server. Lets an MCP-capable agent read the ActionGate KB through the server's read surface.
 *  · Does not open the store/DB directly; proxies apps/server's /api/kb (single read-surface principle).
 *  · Tools: kb_search / kb_get / kb_stats / kb_backlinks / kb_map
 *  · env ACTIONGATE_API (default http://127.0.0.1:8790), ACTIONGATE_API_TOKEN, ACTIONGATE_MCP_DOMAINS (partition pin)
 *  · What it returns is reference material for the client model, outside any citation gate: unreviewed grades are
 *    opt-in and always labelled as such.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { api, bodyWindow, buildMap, filterText, gradeLabel, GET_MAX_CHARS, KbApiError, search } from './kb-client.js';

const server = new McpServer({ name: 'actiongate-kb', version: '0.1.0' });

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
const text = (s: string): ToolResult => ({ content: [{ type: 'text' as const, text: s }] });
/** Report failures as a tool error with a readable cause (a 401 names the token setting), never as an empty result. */
const guarded = <A,>(fn: (a: A) => Promise<ToolResult>) => async (a: A): Promise<ToolResult> => {
  try { return await fn(a); }
  catch (e: any) { return { ...text(e instanceof KbApiError ? e.message : `error: ${e?.message ?? e}`), isError: true }; }
};

server.registerTool('kb_search', {
  description: 'Ranked lexical search (BM25-lite) over the ActionGate knowledge base; natural language or identifiers. Results are reference material, not gate-approved facts. '
    + 'By default only VERIFIED (reviewed by a person) and DICTIONARY (extracted deterministically) nodes are returned; INFERRED and DRAFT nodes are unreviewed and possibly model-written, returned only when asked for with grade. '
    + 'domain: partition name(s) as a comma list (kb_stats lists them; omitted = all readable). grade: comma list of VERIFIED|DICTIONARY|INFERRED|DRAFT, or all. tier, type: names as kb_stats reports them.',
  inputSchema: { q: z.string().describe('search query (natural language or identifier)'), domain: z.string().optional(), grade: z.string().optional(), tier: z.string().optional(), type: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
}, guarded(async ({ q, domain, grade, tier, type, limit }) => {
  const r = await search(q, { domain, grade, tier, type, limit });
  const scope = filterText(r.grades, { tier, type });
  if (!r.hits.length) {
    // say whether the filters caused the empty result, so the client does not conclude the KB has nothing on the subject
    const why = r.unfiltered ? ` — the filters caused this: ${r.unfiltered} hit${r.unfiltered === 1 ? '' : 's'} without the grade/tier/type filters (pass grade=all and drop tier/type to see them; INFERRED and DRAFT are unreviewed)`
      : ' — retry with other wording or the identifier as written (camelCase intact)';
    return text(`No results with ${scope}: "${q}" (tokens: ${r.tokens.join(' ') || 'none'})${why}`);
  }
  return text([`tokens: ${r.tokens.join(' ')} · ${r.total} hits with ${scope}`, ...r.hits.map((h) => `${h.score}\t${gradeLabel(h.grade)} ${h.id}\n   ${h.title}  [${h.domain}/${h.tier}/${h.type}]${h.snippet ? `\n   ${h.snippet}` : ''}`)].join('\n'));
}));

server.registerTool('kb_get', {
  description: `Fetch one KB node (id from kb_search): grade, provenance, body, links and backlinks. The body is cut at max_chars (default ${GET_MAX_CHARS}); continue with offset.`,
  inputSchema: { id: z.string(), offset: z.number().int().min(0).optional(), max_chars: z.number().int().min(1000).max(100_000).optional() },
}, guarded(async ({ id, offset, max_chars }) => {
  const n = await api.node(id);
  if (!n) return text(`not found: ${id}`);
  const head = [`# ${n.title}`, `id: ${n.id} · grade: ${gradeLabel(n.grade)} · tier: ${n.tier} · type: ${n.type}${n.stale ? ' · STALE' : ''}`,
    `source: ${n.provenance?.sourceId}:${n.provenance?.unitKey} · method: ${n.provenance?.method}${n.verifiedBy ? ` · verified by ${n.verifiedBy}` : ''}`, `file: ${n.path}`, ''].join('\n');
  const all = (n.links || []).map((l: any) => `→ ${l.rel}: ${l.to}`).concat((n.backlinks || []).map((b: any) => `← ${b.rel}: ${b.id}`));
  const links = all.slice(0, 200).join('\n') + (all.length > 200 ? `\n… and ${all.length - 200} more (kb_backlinks lists backlinks)` : '');
  return text(`${head}${bodyWindow(String(n.body ?? ''), offset, max_chars)}\n\n## Links\n${links || '(none)'}`);
}));

server.registerTool('kb_backlinks', {
  description: 'Nodes that link to this node (for example documents that reference it).',
  inputSchema: { id: z.string() },
}, guarded(async ({ id }) => {
  const n = await api.node(id);
  if (!n) return text(`not found: ${id}`);
  return text((n.backlinks || []).map((b: any) => `${b.rel}: ${b.id} — ${b.title}`).join('\n') || '(no backlinks)');
}));

server.registerTool('kb_stats', { description: 'KB size and distribution by partition (domain), grade, tier and type. Can be limited to partitions.', inputSchema: { domain: z.string().optional() } },
  guarded(async ({ domain }) => text(JSON.stringify(await api.stats(domain), null, 1))));

server.registerTool('kb_map', {
  description: 'KB map — compact index for session start: VERIFIED documents by tier/type, with counts of what is not listed. Can be limited to a tier or partition(s); kb_stats lists the tier and partition names.',
  inputSchema: { tier: z.string().optional(), domain: z.string().optional() },
}, guarded(async ({ tier, domain }) => text(await buildMap(tier, domain))));

const transport = new StdioServerTransport();
await server.connect(transport);
