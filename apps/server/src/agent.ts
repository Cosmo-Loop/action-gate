/**
 * Studio agent (operations copilot) — ActionGate core runAgent (multi-step loop) + adapter-studio catalog. ActionGate operating ActionGate (dogfooding).
 *  · Model providers (providers.ts): actiongate.providers.json or env (ANTHROPIC_API_KEY → anthropic, OPENAI_BASE_URL → OpenAI-compatible). Model ref '<provider>::<model>'. No providers → disabled (404).
 *  · Model selection: chosen per request. Allowed set = the list the provider returned (/v1/models, 10-minute cache) — ids outside the list are rejected (closed set).
 *    Default = actiongate.providers.json defaults.agent > first anthropic provider with ACTIONGATE_MODEL_AGENT > ANTHROPIC_MODEL > the core's agent default.
 *  · Loop: queries run automatically and return to the model as observations; commands stop at needs-confirm. After a person runs it via /execute,
 *    putting the result into history and calling /ask again continues the loop. Dev.write (confined to the request's work tree) is the only command
 *    that may run without a click, and only when the dev catalogue is loaded; Dev.gates joins it only when the host injects an isolated gate runner. Step budget defaults to 8 (maxSteps ≤ 12 per request; ≤ 40 when the dev catalogue is loaded).
 *  · Evidence retrieval: the server's queryKb (active partitions, same view as the query console). The citation gate is the core's — kbRoot as a whole via ACTIONGATE_KB_PATH (only verified nodes are citable).
 *  · Execution: runHandler (identity, permission, input validation, audit) → ports are in-process server functions (no HTTP). Commands always go through /execute after user confirmation.
 *  · Promotion is not in the catalog (human only).
 */
import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { config, REPO_ROOT } from './config.js';
import { resolvePrincipal } from './principal.js';
import { loadSourceDefs } from './registry.js';
import { domainOf, listDomains, nodesOf, parseDomains, findNode } from './domains.js';
import { queryKb } from './kbquery.js';
import { activeRunOf, cancelBatch, getBatch, listJobs, startBatch, startJob } from './jobs.js';
import { getJournal } from './db.js';
import { PgJournal } from './pg-journal.js';
import { orphanSummary, purgeStale } from './purge.js';
import { sourceFind, sourceList, sourceRead, sourceSearch } from './sourceread.js';
import { dbSelect, dbTemplates } from './dbread.js';
import { allModels, defaultModelRef, keyOf, modelRef, parseModelRef, providerDefs, providerStatuses } from './providers.js';

const require = createRequire(import.meta.url);
// the core is consumed from dist (CJS) — same path as the server's other modules
const core = require('@cosmo-loop/action-gate') as typeof import('@cosmo-loop/action-gate');

type Def = ReturnType<typeof core.defineHandler>;
let catalog: Def[] | null = null;
const AUDIT = join(process.env.ACTIONGATE_AGENT_LOG_DIR || REPO_ROOT, '.kb-agent-audit.jsonl');
const audit: Record<string, unknown>[] = [];

function pushAudit(e: Record<string, unknown>) {
  const rec = { at: new Date().toISOString(), ...e };
  audit.push(rec); if (audit.length > 500) audit.splice(0, audit.length - 500);
  try { mkdirSync(dirname(AUDIT), { recursive: true }); appendFileSync(AUDIT, JSON.stringify(rec) + '\n'); } catch { /* a failed audit write must not block the feature */ }
}

export function agentEnabled(): boolean { return providerDefs().providers.length > 0; }

// ── model providers (providers.ts): config file or env. Model ref '<provider>::<model>' ──
export async function agentProviders(force = false) { return providerStatuses(force); }
export function defaultModelId(): string { return defaultModelRef('agent'); }

/** All selectable models (per provider, 10-minute cache). Unreachable providers keep only their default model (closed set preserved) */
export async function agentModels(force = false) {
  const all = await allModels(force);
  const failed = all.providers.filter((p) => !p.ok);
  return { default: all.default, items: all.items,
    // default model per role (providers.json defaults > env > core default) — shown on the Studio provider row
    defaults: { agent: defaultModelRef('agent'), copilot: defaultModelRef('copilot'), draft: defaultModelRef('draft') },
    providers: all.providers.map((p) => ({ id: p.id, kind: p.kind, label: p.label, ok: p.ok, latencyMs: p.latencyMs, models: p.models.length, loaded: p.loaded?.length, loadedModels: p.loaded, error: p.error })),
    ...(failed.length ? { error: failed.map((p) => `${p.label}: ${p.error}`).join(' · ') } : {}) };
}

/** Test call: reachability (/models) alone does not tell whether the model can produce a JSON proposal — one round trip with a minimal prompt. No catalog, no retrieval, audit kind 'model-test' */
export async function agentModelTest(ref: string) {
  ensure();
  const t0 = Date.now();
  try {
    const m = await modelFor(ref);
    const out = await m.fn({ request: 'This is a test call. Do not propose any tool; answer with the single sentence "test response OK" in answerClaims.', retrieved: [], handlers: [], history: [] });
    const ms = Date.now() - t0;
    const claims = (out.answerClaims || []).length; const action = out.proposedAction?.name ?? null;
    const sample = (out.answerClaims || [])[0]?.text?.slice(0, 120) ?? '';
    pushAudit({ kind: 'model-test', model: m.name, ok: true, ms, claims, action, usage: out.usage });
    return { model: m.name, ok: true, ms, claims, action, sample, usage: out.usage ?? null };
  } catch (e: any) {
    const ms = Date.now() - t0; const error = String(e?.message ?? e).slice(0, 300);
    pushAudit({ kind: 'model-test', model: ref, ok: false, ms, error });
    return { model: ref, ok: false, ms, error };
  }
}

/** Requested model ref → CopilotModel after checking the allowed set. Outside the list → error (no way to invent model names) */
async function modelFor(ref?: string): Promise<{ name: string; fn: import('@cosmo-loop/action-gate').CopilotModel }> {
  const want = ref || defaultModelRef('agent');
  const r = parseModelRef(want);
  if (!r) throw new Error(`unknown model ref: ${want}`);
  const id = modelRef(r.provider, r.model);
  const list = await allModels();
  if (!list.items.some((m) => m.id === id)) throw new Error(`model not allowed: ${id} (not in the list of ${list.items.length})`);
  // output cap: Dev.write puts whole files into the proposal, so 8192 truncates two or three ~200-line files → the core swallows truncated JSON as an empty proposal and ends 'answered'. Agent role 32k, local (OpenAI-compatible) 16k
  if (r.provider.kind === 'openai') return { name: id, fn: core.openaiModel({ baseUrl: r.provider.baseUrl, model: r.model, apiKey: keyOf(r.provider), maxTokens: 16384, timeoutMs: 300000 }) };
  return { name: id, fn: core.anthropicModel({ role: 'agent', model: r.model, apiKey: keyOf(r.provider), maxTokens: 32768, timeoutMs: 300000 }) };
}

function ensure() {
  if (catalog) return;
  // core knowledge-gate environment — the whole kbRoot (all partitions). Only verified nodes are citable, so a wide scope still limits facts to what people promoted
  if (!process.env.ACTIONGATE_KB_PATH) process.env.ACTIONGATE_KB_PATH = config.kbRoot;
  if (!process.env.ACTIONGATE_KNOWLEDGE_ENABLED) process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'true';
  const adapter = require('@cosmo-loop/action-gate-adapter-studio') as { buildCatalog(ports: unknown): Def[]; toStudioPrincipal(op: unknown, ip?: string): { id: string; ip: string; perms: string[] }; catalogView(defs: Def[]): { list(): Def[]; get(n: string): Def | undefined } };
  // model-supplied partition names are narrowed to partitions that exist — an unknown name must not open (and create) a store
  const pick = (domains?: string[]) => { const all = listDomains(); return domains && domains.length ? domains.filter((d) => all.includes(d)) : all; };
  const stats = async (domains?: string[]) => {
    const all = await nodesOf(pick(domains));
    const by = (k: (n: (typeof all)[number]) => string) => all.reduce<Record<string, number>>((m, n) => { const v = k(n); m[v] = (m[v] || 0) + 1; return m; }, {});
    return { total: all.length, byGrade: by((n) => n.grade), byDomain: by((n) => n.domain), stale: all.filter((n) => n.stale).length, reverify: all.filter((n) => !!(n.meta as any)?.reverify && n.grade !== 'VERIFIED').length, links: all.reduce((s, n) => s + (n.links?.length || 0), 0) };
  };
  const ports = {
    stats,
    query: (q: string, k: number, domains?: string[], f?: { grade?: string }) => queryKb(domains && domains.length ? parseDomains(domains.join(',')) : listDomains(), q, Math.min(50, Math.max(1, k)), f),
    node: async (id: string) => { const hit = await findNode(id); if (!hit) return { error: `node-not-found:${id}` }; const { node, domain } = hit; return { id: node.id, domain, title: node.title, grade: node.grade, tier: node.tier, type: node.type, stale: node.stale, body: node.body.slice(0, 6000), links: node.links, provenance: node.provenance }; },
    orphans: async (domains?: string[]) => orphanSummary(await nodesOf(pick(domains))),
    sources: async () => loadSourceDefs().map((d) => ({ id: d.id, domain: domainOf(d), tier: d.tier, ns: d.ns, note: d.note, activeRun: activeRunOf(d.id) })),
    runs: async () => { const j = await getJournal(); const persisted = j instanceof PgJournal ? await j.listRuns(30) : []; const live = listJobs(); const map = new Map(persisted.map((r) => [r.runId, r])); for (const r of live) map.set(r.runId, r); return [...map.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 30).map((r) => ({ runId: r.runId, sourceId: r.sourceId, status: r.status, startedAt: r.startedAt, counts: r.counts })); },
    batch: async () => getBatch(),
    run: async (sourceId: string, force: boolean) => { const r = await startJob(sourceId, force); return { runId: r.runId, sourceId: r.sourceId, status: r.status, startedAt: r.startedAt }; },
    runAll: async (domain?: string, force?: boolean) => { const b = startBatch({ domain, force }); return { batchId: b.batchId, queued: b.queued, skipped: b.skipped }; },
    cancelBatch: async () => cancelBatch() ?? { error: 'no running batch' },
    drafts: async (domains?: string[]) => { const all = await nodesOf(pick(domains)); const d = all.filter((n) => n.grade === 'DRAFT' || n.grade === 'INFERRED'); return { total: d.length, items: d.slice(0, 50).map((n) => ({ id: n.id, title: n.title, grade: n.grade, domain: n.domain, updatedAt: n.updatedAt })) }; },
    draftProc: async (proc: string) => {
      const name = String(proc).toUpperCase().replace(/[^A-Z0-9_]/g, '');
      const key = `PROCEDURE/${name}.sql`;
      // the source that drafts procedure rules is host configuration, not code: ACTIONGATE_RULES_SOURCE names an id from actiongate.sources.json
      const rulesSource = process.env.ACTIONGATE_RULES_SOURCE;
      if (!rulesSource) return { error: 'rules source not configured (set ACTIONGATE_RULES_SOURCE to a source id)' };
      const r = await startJob(rulesSource, true, { only: [key] });
      // wait for completion (one model call — typically tens of seconds)
      const { getJob } = await import('./jobs.js');
      for (let i = 0; i < 180; i++) { await new Promise((res) => setTimeout(res, 1000)); const j = getJob(r.runId); if (j?.done) { const ev = j.events.find((e) => e.type === 'node'); const rej = j.events.find((e) => e.type === 'reject'); return { runId: r.runId, status: j.run.status, counts: j.run.counts, nodeId: ev && 'id' in ev ? ev.id : null, rejected: rej && 'reasons' in rej ? rej.reasons : null }; } }
      return { runId: r.runId, status: 'timeout' };
    },
    // VERIFIED nodes are kept (purge.ts) — the agent's cleanup cannot erase a person's verification either
    purgeStale: async (domains?: string[], orphans?: boolean) => ({ byDomain: await purgeStale(pick(domains), !!orphans) }),
    // read extensions: source text and read-only DB templates — safeguards live in each module (reject outside root, caps, SELECT only)
    sourceList: async (sourceId: string, pattern?: string, limit?: number) => sourceList(sourceId, pattern, limit),
    sourceFind: async (sourceId: string, name: string, limit?: number) => sourceFind(sourceId, name, limit),
    sourceSearch: async (sourceId: string, q: string, o?: { regex?: boolean; limit?: number; pattern?: string }) => sourceSearch(sourceId, q, o),
    sourceRead: async (sourceId: string, key: string, offset?: number, limit?: number) => sourceRead(sourceId, key, offset, limit),
    dbTemplates: async () => dbTemplates(),
    dbSelect: async (template: string, params: Record<string, unknown>, db?: string) => dbSelect(template, params, db),
  };
  catalog = adapter.buildCatalog(ports).map((d) => core.defineHandler(d as never));
  // dev-request path: merge the Dev.* catalog only when the repo registration file exists. Dev.write is sandboxed (confined to the work tree, may
  // run without a click); Dev.gates runs repository code as the server's user, so it is sandboxed only with an injected runGate — none is
  // injected here, so it stops for confirmation like open, commit, PR and close
  if (existsSync(config.reposFile)) {
    const dev = require('@cosmo-loop/action-gate-adapter-dev') as { buildCatalog(ports: unknown): Def[] };
    const { createWorkspace } = require('@cosmo-loop/action-gate-adapter-dev/workspace') as { createWorkspace(cfg: { reposFile: string }): unknown };
    catalog.push(...dev.buildCatalog(createWorkspace({ reposFile: config.reposFile })).map((d) => core.defineHandler(d as never)));
  }
}
export function devEnabled(): boolean { return existsSync(config.reposFile); }

function deps(): import('@cosmo-loop/action-gate').Deps {
  return {
    db: async () => { throw new Error('the Studio agent does not allow direct DB queries (ports only)'); },
    audit: (e) => pushAudit({ kind: 'handler', ...e }),
    logger: (level, msg, data) => { if (level === 'warn' || level === 'error') console.warn(`[agent] ${msg}`, data ?? ''); },
  };
}

function principal(): import('@cosmo-loop/action-gate').Principal {
  const adapter = require('@cosmo-loop/action-gate-adapter-studio') as { toStudioPrincipal(op: unknown, ip?: string): import('@cosmo-loop/action-gate').Principal };
  const op = resolvePrincipal();
  const base = adapter.toStudioPrincipal(op);
  if (!devEnabled()) return base;
  const dev = require('@cosmo-loop/action-gate-adapter-dev') as { devPerms(op: unknown): string[] };
  return { ...base, perms: [...new Set([...base.perms, ...dev.devPerms(op)])] };
}

export function agentCatalog() {
  ensure();
  return { model: defaultModelId(), items: catalog!.map((d) => ({ name: d.name, kind: d.kind, permission: d.permission, desc: d.desc, inputs: d.input ? Object.keys(d.input) : [] })) };
}

export interface AskBody { request: string; context?: Record<string, unknown>; model?: string; history?: import('@cosmo-loop/action-gate').AgentObservation[]; maxSteps?: number }

/** Step-streaming variant: emits each step via send and the full result at the end. Audit and gates are identical to agentAsk */
export async function agentAskStream(body: AskBody, send: (e: { type: 'step'; step: unknown } | { type: 'done'; result: unknown } | { type: 'error'; error: string }) => void, signal?: AbortSignal) {
  try {
    const out = await agentAsk({ ...body, signal, onStep: (st) => send({ type: 'step', step: st }) });
    send({ type: 'done', result: out });
  } catch (e: any) { send({ type: 'error', error: String(e?.message ?? e) }); }
}

/** The turn was abandoned by its caller (the stream closed): raised from the model and retriever wrappers so runAgent ends with status 'error' */
export async function agentAsk(body: AskBody & { onStep?: (s: import('@cosmo-loop/action-gate').AgentStep) => void; signal?: AbortSignal }) {
  ensure();
  const adapter = require('@cosmo-loop/action-gate-adapter-studio') as { catalogView(defs: Def[]): import('@cosmo-loop/action-gate').HandlerCatalog };
  const hp = principal();
  const m = await modelFor(body.model);
  const retriever: import('@cosmo-loop/action-gate').CopilotRetriever = (q, k) => queryKb(listDomains(), q, k).hits.map((h) => ({ id: h.id, title: h.title }));
  // trace why the loop ended: the core swallows model/retriever exceptions and leaves only status:'error', so the stack is written to a file here
  const errLog = (where: string, e: unknown) => { try { const body = (e as { response?: { status?: number; data?: unknown } })?.response; const extra = body ? ` http=${body.status} body=${JSON.stringify(body.data ?? null).slice(0, 600)}` : ''; appendFileSync(join(dirname(AUDIT), '.kb-agent-errors.log'), `${new Date().toISOString()} ${where} ${(e as Error)?.name ?? ''} ${JSON.stringify(String((e as Error)?.message ?? e))}${extra}\n${String((e as Error)?.stack ?? '').slice(0, 1500)}\n`); } catch { /* noop */ } };
  // network-type errors (AggregateError, ECONN*, ETIMEDOUT, fetch failed) are retried once after 2s. Model response errors (4xx, JSON) are not retried
  const isNet = (e: any) => { const n = String(e?.name ?? ''); const m2 = String(e?.message ?? ''); const c = String(e?.code ?? ''); return n === 'AggregateError' || /^E(CONN|TIMEDOUT|AI_AGAIN|PIPE)/.test(c) || /ECONN|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network/i.test(m2); };
  // An abandoned turn (the client closed the stream) is stopped by the core through this signal: no model call or action starts
  // after it fired, a model call in flight is told to stop, and the turn ends as status 'budget' with reason 'aborted'.
  const signal = body.signal;
  const modelFn: typeof m.fn = async (p) => {
    try { return await m.fn(p); }
    catch (e) {
      errLog('model', e);
      if (!isNet(e) || signal?.aborted) throw e;
      await new Promise((r) => setTimeout(r, 2000));
      if (signal?.aborted) throw e; // the turn was abandoned during the wait: no retry
      try { const out = await m.fn(p); pushAudit({ kind: 'model-retry', model: m.name, ok: true, first: String((e as Error)?.name ?? e) }); return out; }
      catch (e2) { errLog('model-retry', e2); pushAudit({ kind: 'model-retry', model: m.name, ok: false, first: String((e as Error)?.name ?? e), second: String((e2 as Error)?.name ?? e2) }); throw e2; }
    }
  };
  const retrieverFn: typeof retriever = (...a: Parameters<typeof retriever>) => { try { return retriever(...a); } catch (e) { errLog("retriever", e); throw e; } };
  const out = await core.runAgent({ request: body.request, context: body.context }, hp, {
    model: modelFn, deps: deps(), catalog: adapter.catalogView(catalog!), retriever: retrieverFn,
    history: body.history, maxSteps: Math.min(devEnabled() ? 40 : 12, Math.max(1, body.maxSteps ?? 8)), timeoutMs: devEnabled() ? 600_000 : 240_000,
    // sandbox auto-run: only commands the adapter marks sandbox (Dev.write; Dev.gates only with an injected runGate) run without a human click. Other commands still stop
    autoCommands: devEnabled() ? (d) => d.sandbox === true && !signal?.aborted : undefined,
    onStep: body.onStep, signal,
  });
  markClientHistory(out, body.history);
  if (out.status === 'error') errLog('loop', { name: 'AgentError', message: out.error ?? '(empty message)', stack: '' });
  if (out.pendingAction) out.pendingAction.note = 'Proposal — it runs only after a person confirms it on the card. The result is then sent back as an observation and the turn continues from it';
  const clientHistory = !!body.history?.length;
  pushAudit({ kind: 'ask', request: body.request.slice(0, 300), model: m.name, status: out.status, reason: out.reason, error: out.error ? String(out.error).slice(0, 300) : undefined, steps: out.trace.length, usage: out.usage, answer: !!out.answer, dropped: out.droppedClaims.length,
    actions: out.trace.map((t) => t.proposal.action?.name).filter(Boolean), pending: out.pendingAction?.name ?? null, clientHistory, aborted: signal?.aborted || undefined,
    ...(out.error ? { error: String(out.error).slice(0, 300) } : {}) }); // record why the loop ended (e.g. model call failure) in the audit
  return { ...out, model: m.name, clientHistory };
}

/**
 * Studio keeps no server-side record of a turn's observations: a continuation sends its history back from the browser.
 * HOST_CONTRACT §6 says a host must not trust that copy, so every answer a continuation produces is marked
 * requiresConfirm (a person checks it) — the claims may rest on observations the server never made.
 */
export function markClientHistory<T extends { answer: { requiresConfirm?: boolean; note?: string }[] | null; answerRequiresConfirm?: boolean }>(out: T, history: unknown[] | undefined): T {
  if (!history?.length || !out.answer?.length) return out;
  out.answer = out.answer.map((c) => ({ ...c, requiresConfirm: true, note: `${c.note ? c.note + ' · ' : ''}grounded on client-supplied history (no server record)` }));
  out.answerRequiresConfirm = true;
  return out;
}

export async function agentExecute(body: { name: string; input?: Record<string, unknown> }) {
  ensure();
  const def = catalog!.find((d) => d.name === body.name);
  if (!def) return { success: false, code: 'NOT_FOUND', error: `action not in catalog: ${body.name}` };
  return core.runHandler(def, body.input ?? {}, principal(), deps(), () => Date.now());
}

export function agentAudit(n = 50) { return audit.slice(-n).reverse(); }

/** Guidance when the operator has no .env */
export function agentInfo() { return { enabled: agentEnabled(), providers: providerDefs().providers.map((p) => p.id), model: defaultModelId(), auditFile: existsSync(AUDIT) ? AUDIT : null, kbPath: process.env.ACTIONGATE_KB_PATH || config.kbRoot, lines: existsSync(AUDIT) ? readFileSync(AUDIT, 'utf8').split('\n').filter(Boolean).length : 0 }; }
