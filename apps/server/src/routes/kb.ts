import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tokenize } from '@cosmo-loop/action-gate';
import { NODE_ID_RE, nodeFingerprint, promoteToVerified, type KbNodeRecord } from '@cosmo-loop/action-gate/ingest';
import { loadConsumers, loadPartitionMeta, loadSourceDefs } from '../registry.js';
import { domainOf, findNode, listDomains, nodesOf, parseDomains, storeOf, type DomainNode } from '../domains.js';
import { invalidateKbCache, queryKb } from '../kbquery.js';
import { resolvePrincipal } from '../principal.js';
import { sourceRead } from '../sourceread.js';
import { orphanSummary, purgeStale } from '../purge.js';
import { promoteEach } from '../inherit.js';

/**
 * KB read surface — all domain (partition) aware.
 *  · ?domain=a,b (comma list) — omitted = all. The UI passes the union of active toggles.
 *  · Node summaries carry domain so graph/list views can draw partitions distinctly.
 *  · get/verify rely on global id uniqueness (ns prefix) and search every partition.
 */
export function registerKbRoutes(app: FastifyInstance) {
  /** Review rejection mark — meta.review = { status:'rejected', by, at, note }. The node leaves the queue; incremental runs leave it alone (same fingerprint),
   *  and when the source changes and is re-extracted, the new draft overwrites meta entirely, so the rejection disappears too (new content = new review). Force runs behave the same. */
  const reviewOf = (n: DomainNode) => (n.meta as any)?.review as { status?: string; by?: string; at?: string; note?: string } | undefined;
  const isRejected = (n: DomainNode) => reviewOf(n)?.status === 'rejected';
  // token-set cache for search (id@updatedAt) — avoids re-tokenizing bodies per request. Cleared entirely when over the cap
  const hayCache = new Map<string, Set<string>>();
  const hayOf = (n: DomainNode) => { const k = `${n.id}@${n.updatedAt}`; let h = hayCache.get(k); if (!h) { if (hayCache.size > 20000) hayCache.clear(); h = new Set(tokenize(`${n.id} ${n.title} ${n.body}`)); hayCache.set(k, h); } return h; };
  const summary = (n: DomainNode) => ({ id: n.id, type: n.type, title: n.title, grade: n.grade, tier: n.tier, stale: n.stale,
    links: (n.links || []).length, source: n.provenance.sourceId, domain: n.domain, updatedAt: n.updatedAt, rejected: isRejected(n) || undefined });

  const domainsQ = z.object({ domain: z.string().optional() });
  // node ids from a request are checked against the store's own id rule before any lookup, so a malformed id is a 400, not a search
  const nodeIdZ = z.string().regex(NODE_ID_RE, 'not a node id');
  // what a reviewer was shown, as nodeFingerprint() computed it (sha-256 hex)
  const fingerprintZ = z.string().regex(/^[0-9a-f]{64}$/, 'expectedFingerprint must be the fingerprint of the node as shown (GET /api/kb/nodes/<id>)');
  // inherit-verified names each node it promotes with the fingerprint the person was shown (GET /api/kb/verified-candidates)
  const INHERIT_MAX = 500;
  const inheritItemsZ = z.array(z.object({ id: nodeIdZ, fingerprint: fingerprintZ }).strict(), { error: 'the candidates to promote, each { id, fingerprint } as listed by GET /api/kb/verified-candidates?source=<id>' })
    .min(1, 'name at least one candidate').max(INHERIT_MAX, `at most ${INHERIT_MAX} per request`)
    .refine((xs) => new Set(xs.map((x) => x.id)).size === xs.length, 'an id is named twice');
  // promotion refusals are about the node's current state (409) or its absence (404); anything else is a bad request
  const promotionStatus = (msg: string) => /^node-not-found:/.test(msg) ? 404 : /^(content-changed|already-verified|stale-node-cannot-verify|not-verified|no-prior-grade):/.test(msg) ? 409 : 400;

  app.get('/api/kb/domains', async () => listDomains());

  /** Partition list + metadata (kind, label, order) + consumer bundles — based on existing partitions (directories); those without metadata are project. */
  app.get('/api/kb/partitions', async () => {
    const meta = loadPartitionMeta();
    const partitions = listDomains().map((id) => meta[id] || { id, kind: 'project' as const, label: id, order: 99 })
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    return { partitions, consumers: loadConsumers() };
  });

  app.get('/api/kb/stats', async (req) => {
    const { domain } = domainsQ.parse(req.query ?? {});
    const all = await nodesOf(parseDomains(domain));
    const by = (k: (n: DomainNode) => string) => all.reduce<Record<string, number>>((m, n) => { const v = k(n); m[v] = (m[v] || 0) + 1; return m; }, {});
    return { total: all.length, byGrade: by((n) => n.grade), byTier: by((n) => n.tier), byType: by((n) => n.type), byDomain: by((n) => n.domain),
      stale: all.filter((n) => n.stale).length,
      reverify: all.filter((n) => !!(n.meta as any)?.reverify && n.grade !== 'VERIFIED').length,
      rejected: all.filter((n) => isRejected(n) && n.grade !== 'VERIFIED').length,
      links: all.reduce((s, n) => s + (n.links?.length || 0), 0) };
  });

  app.get('/api/kb/nodes', async (req) => {
    const qs = z.object({ domain: z.string().optional(), grade: z.string().optional(), tier: z.string().optional(), type: z.string().optional(),
      q: z.string().optional(), stale: z.string().optional(), reverify: z.string().optional(), review: z.string().optional(),
      // no upper cap on purpose: a client may ask for every node of a grade (MCP kb_map asks for the VERIFIED count)
      limit: z.coerce.number().int().min(1).default(200) }).parse(req.query ?? {});
    let all = await nodesOf(parseDomains(qs.domain));
    if (qs.grade) all = all.filter((n) => n.grade === qs.grade);
    if (qs.tier) all = all.filter((n) => n.tier === qs.tier);
    if (qs.type) all = all.filter((n) => n.type === qs.type);
    if (qs.stale === 'true') all = all.filter((n) => n.stale);
    if (qs.reverify === 'true') all = all.filter((n) => !!(n.meta as any)?.reverify && n.grade !== 'VERIFIED'); // nodes whose source changed after verification
    if (qs.review === 'rejected') all = all.filter((n) => isRejected(n));
    else if (qs.review === 'open') all = all.filter((n) => !isRejected(n)); // review queue: rejected excluded
    if (qs.q) { const toks = tokenize(qs.q); all = all.filter((n) => { const hay = hayOf(n); return toks.every((t) => hay.has(t)); }); }
    return all.sort((a, b) => a.id.localeCompare(b.id)).slice(0, qs.limit).map(summary);
  });

  /** Ranked search (BM25-lite idf, same as the citation-gate retrieve) — query console and MCP kb_search. Over the union of active partitions. */
  app.get('/api/kb/query', async (req) => {
    const qs = z.object({ q: z.string().default(''), domain: z.string().optional(), k: z.coerce.number().int().min(1).max(200).default(20),
      grade: z.string().optional(), tier: z.string().optional(), type: z.string().optional() }).parse(req.query ?? {});
    return queryKb(parseDomains(qs.domain), qs.q, qs.k, { grade: qs.grade, tier: qs.tier, type: qs.type });
  });

  app.get('/api/kb/nodes/*', async (req, reply) => {
    const id = (req.params as any)['*'] as string;
    const hit = await findNode(id);
    if (!hit) { reply.code(404); return { error: 'not found' }; }
    // backlinks come from all partitions — cross-domain references are visible too
    const all = await nodesOf(listDomains());
    const backlinks = all.filter((m) => (m.links || []).some((l) => l.to === id)).map((m) => ({ id: m.id, title: m.title, domain: m.domain, rel: m.links!.find((l) => l.to === id)!.rel }));
    // fingerprint: what the reviewer is shown now — POST /api/kb/verify and /api/kb/unverify send it back, and the change is refused when the node moved on
    return { ...hit.node, domain: hit.domain, backlinks, path: storeOf(hit.domain).relPath(id), fingerprint: nodeFingerprint(hit.node) };
  });

  /** A node's source text (source unit) — reviewers read the procedure/document original next to the draft. fs sources only; root containment and line-range limits are the same as sourceRead */
  app.get('/api/kb/source', async (req, reply) => {
    const qs = z.object({ id: nodeIdZ, offset: z.coerce.number().default(1), limit: z.coerce.number().default(400) }).parse(req.query ?? {});
    const hit = await findNode(qs.id);
    if (!hit) { reply.code(404); return { error: `node-not-found:${qs.id}` }; }
    const { sourceId, unitKey } = hit.node.provenance;
    try { return { id: qs.id, ...sourceRead(sourceId, unitKey, qs.offset, qs.limit) }; }
    catch (e: any) { reply.code(400); return { error: String(e?.message ?? e), sourceId, unitKey }; }
  });

  /** Reject/unreject — DRAFT and INFERRED only. DICTIONARY (deterministic) and VERIFIED (human verified) are not subject to review (unverifying is a separate matter). */
  app.post('/api/kb/review', async (req, reply) => {
    const b = z.object({ id: nodeIdZ, status: z.enum(['rejected', 'none']), note: z.string().max(500).optional() }).parse(req.body ?? {});
    try {
      const p = resolvePrincipal();
      const hit = await findNode(b.id);
      if (!hit) { reply.code(404); return { error: `node-not-found:${b.id}` }; }
      if (hit.node.grade !== 'DRAFT' && hit.node.grade !== 'INFERRED') { reply.code(400); return { error: `review-only-draft-or-inferred:${b.id}:${hit.node.grade}` }; } // DICTIONARY and VERIFIED are not subject to review
      const store = storeOf(hit.domain);
      const meta = { ...(hit.node.meta || {}) } as Record<string, unknown>;
      if (b.status === 'rejected') meta.review = { status: 'rejected', by: p.id, at: new Date().toISOString(), note: (b.note || '').trim() || undefined };
      else delete meta.review;
      const next = { ...hit.node, meta, updatedAt: new Date().toISOString() };
      await store.upsert(next);
      invalidateKbCache();
      return { id: b.id, review: meta.review ?? null };
    } catch (e: any) { reply.code(400); return { error: String(e?.message ?? e) }; }
  });

  /** Promote a node to VERIFIED — a person's act. The body carries the fingerprint of the node as the reviewer was shown it; the core refuses
   *  the promotion (`content-changed:<id>`, 409) when the node changed in between, so a re-extraction is never verified under their name. */
  app.post('/api/kb/verify', async (req, reply) => {
    const { id, expectedFingerprint } = z.object({ id: nodeIdZ, expectedFingerprint: fingerprintZ }).parse(req.body ?? {});
    try {
      const p = resolvePrincipal();
      const hit = await findNode(id);
      if (!hit) { reply.code(404); return { error: `node-not-found:${id}` }; }
      const store = storeOf(hit.domain);
      const rec = await promoteToVerified((i) => store.get(i), (r) => store.upsert(r), id, p.id, { expectedFingerprint });
      invalidateKbCache();
      return { ...rec, fingerprint: nodeFingerprint(rec) };
    } catch (e: any) { const error = String(e?.message ?? e); reply.code(promotionStatus(error)); return { error }; }
  });

  /** Withdraw a verification — also a person's act, with a reason. The node returns to the grade, method and evidence it had before it
   *  was promoted (meta.verifiedFrom, written by promoteToVerified); the withdrawal is kept in meta.unverified. A VERIFIED node with no
   *  recorded prior grade (written VERIFIED by hand) is refused (`no-prior-grade`): there is nothing honest to return it to. */
  app.post('/api/kb/unverify', async (req, reply) => {
    const b = z.object({ id: nodeIdZ, expectedFingerprint: fingerprintZ, reason: z.string().trim().min(3).max(500) }).parse(req.body ?? {});
    try {
      const p = resolvePrincipal();
      const hit = await findNode(b.id);
      if (!hit) { reply.code(404); return { error: `node-not-found:${b.id}` }; }
      const rec = hit.node;
      if (rec.grade !== 'VERIFIED') throw new Error(`not-verified:${b.id}`);
      if (nodeFingerprint(rec) !== b.expectedFingerprint) throw new Error(`content-changed:${b.id}`);
      const meta = { ...(rec.meta || {}) } as Record<string, unknown>;
      const from = meta.verifiedFrom as { grade?: string; method?: string; evidence?: string } | undefined;
      if (!from || !['DICTIONARY', 'INFERRED', 'DRAFT'].includes(String(from.grade)) || typeof from.method !== 'string') throw new Error(`no-prior-grade:${b.id}`);
      const at = new Date().toISOString();
      const history = Array.isArray(meta.unverified) ? (meta.unverified as unknown[]) : [];
      meta.unverified = [...history, { by: p.id, at, reason: b.reason, verifiedBy: rec.verifiedBy, verifiedAt: rec.verifiedAt }];
      delete meta.verifiedFrom;
      const { verifiedBy: _vb, verifiedAt: _va, ...rest } = rec;
      const next: KbNodeRecord = { ...rest, grade: from.grade as KbNodeRecord['grade'], meta, updatedAt: at,
        provenance: { ...rec.provenance, method: from.method as KbNodeRecord['provenance']['method'], evidence: from.evidence } };
      await storeOf(hit.domain).upsert(next);
      invalidateKbCache();
      return { ...next, fingerprint: nodeFingerprint(next) };
    } catch (e: any) { const error = String(e?.message ?? e); reply.code(promotionStatus(error)); return { error }; }
  });

  /** Bulk-delete stale nodes (and orphans with orphans=true) — human button only. If the source returns, the next run re-extracts them.
   *  VERIFIED nodes are kept and reported as keptVerified (purge.ts). */
  app.delete('/api/kb/stale', async (req) => {
    const { domain, orphans } = z.object({ domain: z.string().optional(), orphans: z.string().optional() }).parse(req.query ?? {});
    const p = resolvePrincipal();
    const byDomain = await purgeStale(parseDomains(domain), orphans === 'true');
    const deleted = Object.values(byDomain).reduce((a, b) => a + b.stale + b.orphans, 0);
    const keptVerified = Object.values(byDomain).reduce((a, b) => a + b.keptVerified, 0);
    return { deleted, keptVerified, byDomain, by: p.id, at: new Date().toISOString() };
  });
  /** Orphan node count (preview) — nodes whose source is not defined; `verified` of them are kept by the cleanup. */
  app.get('/api/kb/orphans', async (req) => {
    const { domain } = domainsQ.parse(req.query ?? {});
    return orphanSummary(await nodesOf(parseDomains(domain)));
  });

  /**
   * Inherit verification from sources a person already marked (vault `status: verified`) — runs only when a person clicks the button,
   *  and promotes only the nodes the request names with the fingerprint shown: the mark is written in the source by whoever can
   *  write the source, so it proposes candidates and never verifies a node by itself.
   *  Candidates = doc nodes of the source with meta.fmStatus === 'verified' that are not yet VERIFIED (stale excluded).
   *  Section nodes follow their document's verification (part-of). Store = the domain partition the source belongs to.
   */
  // an unknown source has no partition: answer 404 rather than open (and create) a store for it
  const storeOfSource = (source: string) => {
    const def = loadSourceDefs().find((d) => d.id === source);
    return def ? storeOf(domainOf(def)) : null;
  };
  const inheritCandidates = async (source: string) => {
    const store = storeOfSource(source);
    if (!store) return null;
    const all = await store.all();
    const docs = all.filter((n) => n.provenance.sourceId === source && !n.stale && n.grade !== 'VERIFIED' && (n.meta as any)?.fmStatus === 'verified');
    const docIds = new Set(docs.map((d) => d.id));
    const sections = all.filter((n) => n.provenance.sourceId === source && !n.stale && n.grade !== 'VERIFIED' && n.type === 'section' && (n.links || []).some((l) => l.rel === 'part-of' && docIds.has(l.to)));
    return { store, docs, sections };
  };
  /** The first line of the node's own text: extractor metadata lines (`- key: value`) and headings are passed over */
  const excerpt = (body: string) => {
    const lines = String(body || '').split('\n').map((l) => l.trim()).filter(Boolean);
    return (lines.find((l) => !/^- [\w .-]{1,40}:\s/.test(l) && !/^#{1,6}\s/.test(l)) ?? lines[0] ?? '').slice(0, 200);
  };
  /** Every candidate with what a person needs to judge it (id, type, title, an excerpt of its text, fingerprint), sorted by id. The source's
   *  `status: verified` makes a node a candidate only; it is promoted when a person names it (POST inherit-verified). */
  app.get('/api/kb/verified-candidates', async (req, reply) => {
    const { source } = z.object({ source: z.string().min(1) }).parse(req.query ?? {});
    const c = await inheritCandidates(source);
    if (!c) { reply.code(404); return { error: `source-not-found:${source}` }; }
    const { docs, sections } = c;
    const candidates = [...docs, ...sections].sort((a, b) => a.id.localeCompare(b.id))
      .map((n) => ({ id: n.id, type: n.type, title: n.title, excerpt: excerpt(n.body), fingerprint: nodeFingerprint(n) }));
    return { source, docs: docs.length, sections: sections.length, total: candidates.length, candidates: candidates.slice(0, INHERIT_MAX), truncated: candidates.length > INHERIT_MAX };
  });
  /** `items` names each node to promote with the fingerprint the person was shown. Only those nodes are promoted — a candidate the
   *  request does not name stays as it is, whatever its source declares. A named node is promoted only when it is still a candidate
   *  of this source and still has that fingerprint; otherwise it is skipped and reported (not-a-candidate, content-changed,
   *  already-verified, stale), and the others go on. An unexpected failure answers 400 with the number already promoted and the
   *  ones skipped, so a partial promotion is never silent. */
  app.post('/api/kb/inherit-verified', async (req, reply) => {
    const { source, items } = z.object({ source: z.string().min(1), items: inheritItemsZ }).parse(req.body ?? {});
    try {
      const p = resolvePrincipal();
      const c = await inheritCandidates(source);
      if (!c) { reply.code(404); return { error: `source-not-found:${source}` }; }
      const { store, docs, sections } = c;
      const current = new Set([...docs, ...sections].map((n) => n.id));
      const at = new Date().toISOString();
      const named = new Map(items.map((x) => [x.id, x.fingerprint]));
      const outside = items.filter((x) => !current.has(x.id)).map((x) => ({ id: x.id, reason: `not-a-candidate:${x.id}` }));
      const r = await promoteEach(items.filter((x) => current.has(x.id)).map((x) => x.id), (id) => promoteToVerified((i) => store.get(i), (x) => store.upsert(x), id, `${p.id} (inherit:${source})`, { expectedFingerprint: named.get(id)!, at }));
      invalidateKbCache();
      const skipped = [...outside, ...r.skipped];
      if (r.error) { reply.code(400); return { error: r.error, source, promoted: r.promoted, skipped }; }
      return { source, promoted: r.promoted, skipped, named: items.length, by: p.id, at };
    } catch (e: any) { invalidateKbCache(); reply.code(400); return { error: String(e?.message ?? e), source, promoted: 0, skipped: [] }; }
  });

  /** Graph (for visualization) — union of active domains. A link is drawn when its target is in the union, even across domains. */
  app.get('/api/kb/graph', async (req) => {
    const qs = z.object({ domain: z.string().optional(), tier: z.string().optional(), source: z.string().optional() }).parse(req.query ?? {});
    let all = await nodesOf(parseDomains(qs.domain));
    if (qs.tier) all = all.filter((n) => n.tier === qs.tier);
    if (qs.source) all = all.filter((n) => n.provenance.sourceId === qs.source);
    const byId = new Map(all.map((n) => [n.id, n]));
    const links = all.flatMap((n) => (n.links || []).filter((l) => byId.has(l.to))
      .map((l) => ({ source: n.id, target: l.to, rel: l.rel, cross: byId.get(l.to)!.domain !== n.domain })));
    return { nodes: all.map(summary), links };
  });
}
