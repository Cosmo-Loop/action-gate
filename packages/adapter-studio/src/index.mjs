// @cosmo-loop/action-gate-adapter-studio — Studio operations adapter (declaration layer). ActionGate assists its own operation (dogfooding).
//  Principle: the model proposes; the gates and the human decide. The catalog is closed and every write (command) requires confirmation (core tiering).
//  **Promotion to VERIFIED is not in the catalog** — promotion happens only through the human-operated button in the Studio UI.
//  ports (injected by the server): stats(domains?) · query(q,k,domains?) · node(id) · orphans(domains?) · sources() · runs() · batch() ·
//                    run(sourceId, force) · runAll(domain?, force) · cancelBatch() · drafts(domains?) · draftProc(proc) · purgeStale(domains?, orphans)
//                    (StudioPorts in index.d.ts; the names follow the Studio server and are not a stable API for other hosts)
//                    + read extensions: sourceList/sourceFind/sourceSearch/sourceRead (source text) · dbTemplates/dbSelect (read-only template queries)
//  The safeguards of the read extensions live in the server ports (paths outside the source root rejected, row/byte caps, SELECT templates only). The adapter only declares.
//  This file has no DB or network access — pure functions plus port calls.

export const PERM = Object.freeze({ READ: 'kb:read', RUN: 'kb:run', PURGE: 'kb:purge' });
export const EXEMPT = 'Studio has a single operator — the partition is named by the `domain` input (no scope axis)';

const q = (name, desc, input, run, extra = {}) => ({ name, kind: 'query', permission: PERM.READ, input, desc, run, ...extra });
const c = (name, desc, input, run, permission) => ({ name, kind: 'command', permission, scopeExempt: EXEMPT, input, desc, run });

/** Ports → HandlerDef[] (passed straight to the core defineHandler). Build the operator principal with toStudioPrincipal */
export function buildCatalog(ports) {
  const p = ports;
  const doms = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : undefined);
  return [
    q('Kb.stats', 'KB statistics (total nodes, grades, partitions, stale, revalidation, links). input: domain (comma-separated list, omit = all)', { domain: { type: 'string' } },
      async (_ctx, i) => p.stats(doms(i.domain))),
    q('Kb.query', 'Lexical KB search (BM25-lite). input: q (required) · k (default 10) · domain · grade (VERIFIED to see VERIFIED nodes only)', { q: { type: 'string', required: true }, k: { type: 'number' }, domain: { type: 'string' }, grade: { type: 'string' } },
      async (_ctx, i) => p.query(i.q, i.k ?? 10, doms(i.domain), i.grade ? { grade: i.grade } : {})),
    q('Kb.node', 'One node: body, links, backlinks. input: id', { id: { type: 'string', required: true } }, async (_ctx, i) => p.node(i.id)),
    q('Kb.orphans', 'Count of orphan nodes (no originating source / namespace mismatch) and how many of them are VERIFIED. input: domain', { domain: { type: 'string' } }, async (_ctx, i) => p.orphans(doms(i.domain))),
    q('Ingest.sources', 'Source list (partition, unit count, run in progress)', {}, async () => p.sources()),
    q('Ingest.runs', 'Recent run history (status, counts)', {}, async () => p.runs()),
    q('Ingest.batch', 'Status of the current or most recent batch run', {}, async () => p.batch()),
    c('Ingest.run', 'Run (ingest) one source. input: sourceId (required) · force (re-extract unchanged units too)', { sourceId: { type: 'string', required: true }, force: { type: 'boolean' } },
      async (_ctx, i) => p.run(i.sourceId, !!i.force), PERM.RUN),
    c('Ingest.runAll', 'Run all sources (or one partition) sequentially. input: domain · force', { domain: { type: 'string' }, force: { type: 'boolean' } },
      async (_ctx, i) => p.runAll(i.domain || undefined, !!i.force), PERM.RUN),
    c('Ingest.cancelBatch', 'Clear the remaining queue of the batch run in progress (the current run completes)', {}, async () => p.cancelBatch(), PERM.RUN),
    q('Knowledge.drafts', 'Nodes awaiting review (DRAFT, INFERRED) — a human reads and promotes them in the node/promotion screen. input: domain', { domain: { type: 'string' } }, async (_ctx, i) => p.drafts(doms(i.domain))),
    c('Knowledge.draftProc', 'Draft the business rules (DRAFT) of one stored procedure with the model and store them in the KB (incurs cost; not a promotion). input: proc (a procedure name as it appears in the rules source)', { proc: { type: 'string', required: true } },
      async (_ctx, i) => p.draftProc(i.proc), PERM.RUN),
    c('Kb.purgeStale', 'Delete stale and orphan nodes except VERIFIED ones, which are kept and counted (if the original returns, the next run re-extracts it). input: domain', { domain: { type: 'string' } },
      async (_ctx, i) => p.purgeStale(doms(i.domain), true), PERM.PURGE),
    // ── read extensions: source text (the real files behind the knowledge nodes) and read-only DB templates — the agent's eyes for diagnosis ──
    q('Source.list', 'File keys of a source (the files to ingest). input: sourceId (required, an id from Ingest.sources) · pattern (key substring) · limit (default 100)',
      { sourceId: { type: 'string', required: true }, pattern: { type: 'string' }, limit: { type: 'number' } },
      async (_ctx, i) => p.sourceList(i.sourceId, i.pattern, i.limit ?? 100)),
    q('Source.find', 'Find files in a source by file name (basename), e.g. a module, document or procedure name. For requests that need raw text or code-line evidence, skip the Kb search and go straight to this → Source.read. input: sourceId (required, an id from Ingest.sources) · name (required) · limit',
      { sourceId: { type: 'string', required: true }, name: { type: 'string', required: true }, limit: { type: 'number' } },
      async (_ctx, i) => p.sourceFind(i.sourceId, i.name, i.limit ?? 20)),
    q('Source.search', 'Full-text search inside a source (grep). input: sourceId (required) · q (required) · regex (true if q is a regular expression; at most 500 characters, the search stops at its time budget) · limit (matching lines, default 50) · pattern (restrict by file key)',
      { sourceId: { type: 'string', required: true }, q: { type: 'string', required: true }, regex: { type: 'boolean' }, limit: { type: 'number' }, pattern: { type: 'string' } },
      async (_ctx, i) => p.sourceSearch(i.sourceId, i.q, { regex: !!i.regex, limit: i.limit ?? 50, pattern: i.pattern })),
    q('Source.read', 'Read the raw text of a source file (line range). input: sourceId (required) · key (required, a key from Source.list/find) · offset (first line, 1-based) · limit (line count, default 200, max 400)',
      { sourceId: { type: 'string', required: true }, key: { type: 'string', required: true }, offset: { type: 'number' }, limit: { type: 'number' } },
      async (_ctx, i) => p.sourceRead(i.sourceId, i.key, i.offset ?? 1, i.limit ?? 200)),
    q('Db.templates', 'Read-only DB query templates (name, description, parameters, target DB). There is no arbitrary SQL — templates only', {}, async () => p.dbTemplates()),
    q('Db.select', 'Run a read-only template query. input: template (required, a name from Db.templates) · params (template parameter object) · db (one of the databases the template names in Db.templates; omit = its first)',
      { template: { type: 'string', required: true }, params: { type: 'object' }, db: { type: 'string' } },
      async (_ctx, i) => p.dbSelect(i.template, i.params || {}, i.db)),
  ];
}

/** Studio operator → ActionGate Principal. perms: everything for an admin operator (KB_ADMIN), otherwise read only */
export function toStudioPrincipal(operator, ip = '127.0.0.1') {
  const admin = (operator?.perms || []).includes('KB_ADMIN');
  return { id: String(operator?.id ?? 'operator'), ip, perms: admin ? [PERM.READ, PERM.RUN, PERM.PURGE] : [PERM.READ] };
}

/** Catalog → copilot HandlerCatalog view */
export function catalogView(defs) {
  return { list: () => defs, get: (n) => defs.find((d) => d.name === n) };
}
