import type { AgentObservation as UiObservation, AgentStep as UiStep, AgentStatus as UiStatus, AgentResult as UiResult, PendingAction as UiPendingAction } from '@cosmo-loop/action-gate-ui';
import { readError } from './errors';

const j = async <T,>(r: Response): Promise<T> => { if (!r.ok) throw await readError(r); return r.json(); };

/** URL path of a node id: each segment percent-encoded on its own (the separators stay). An id with an empty, '.' or '..' segment is
 *  refused here, because the URL parser would resolve it to a different route (`a/../../stats` is not a node). */
export function nodePath(id: string): string {
  const segs = id.split('/');
  if (!id || segs.some((x) => x === '' || x === '.' || x === '..')) throw new Error(`not a node id: ${id}`);
  return segs.map(encodeURIComponent).join('/');
}
/** A node as GET /api/kb/nodes/<id> returns it. `fingerprint` is the fingerprint of exactly this content: promotion and withdrawal send
 *  it back, and the server refuses the change (409 content-changed) when the node moved on in between. */
export interface NodeDetail {
  id: string; type: string; title: string; body: string; grade: string; tier: string; stale?: boolean; domain: string; path: string; fingerprint: string;
  provenance: { sourceId: string; unitKey: string; method: string; fingerprint?: string; capturedAt?: string; evidence?: unknown };
  links?: { rel: string; to: string }[]; backlinks?: { id: string; title: string; domain: string; rel: string }[];
  verifiedBy?: string; verifiedAt?: string; updatedAt?: string; meta?: Record<string, any>;
}
/** A response that is not a node (no string id) is treated as not found rather than rendered as one. */
export function asNode(v: unknown, id: string): NodeDetail {
  if (!v || typeof v !== 'object' || typeof (v as { id?: unknown }).id !== 'string') throw new Error(`node not found: ${id}`);
  return v as NodeDetail;
}

/** `journal`, `kbRoot` and `operator` are present only for an authorized caller: the unauthenticated liveness answer is `{ ok, auth, time }`. */
export interface Health { ok: boolean; auth?: boolean; kbRoot?: string; domains?: string[]; journal?: 'pg' | 'memory'; operator?: string | null; time: string }
export interface PartitionMeta { id: string; kind: 'product' | 'project'; label: string; order: number; note?: string }
export interface PartitionsInfo { partitions: PartitionMeta[]; consumers: { id: string; partitions: string[]; note?: string }[] }
export interface SourceInfo { id: string; kind: string; domain: string; tier: string; ns: string; root: string; note?: string; unitCount: number | null; activeRun: string | null; ondemand?: boolean }
export interface Counts { captured: number; unchanged: number; extracted: number; promoted: number; rejected: number; protected?: number; stale: number; failed: number }
export interface Batch { batchId: string; domain: string | null; force: boolean; startedAt: string; finishedAt?: string; queued: string[]; skipped: { sourceId: string; reason: string }[]; done: { sourceId: string; runId: string; status: 'done' | 'failed' | 'cancelled' }[]; current: { sourceId: string; runId: string } | null; status: 'running' | 'done' | 'cancelled' }
/** `cancelled`: the run stopped before every unit was processed (its consumer stopped iterating) — neither done nor failed. */
export interface Run { runId: string; sourceId: string; startedAt: string; finishedAt?: string; status: 'running' | 'done' | 'failed' | 'cancelled'; counts: Counts; error?: string }
export interface NodeSummary { id: string; type: string; title: string; grade: string; tier: string; stale: boolean; links: number; source: string; domain: string; updatedAt: string; rejected?: boolean }
export interface Stats { total: number; byGrade: Record<string, number>; byTier: Record<string, number>; byType: Record<string, number>; byDomain: Record<string, number>; stale: number; reverify?: number; rejected?: number; links: number }
export interface GraphData { nodes: NodeSummary[]; links: { source: string; target: string; rel: string; cross?: boolean }[] }
export interface QueryHit { id: string; title: string; score: number; grade: string; tier: string; type: string; domain: string; source: string; snippet: string }
export interface QueryResult { q: string; tokens: string[]; total: number; hits: QueryHit[] }
export type IngestEvent =
  | { type: 'run-start'; run: Run } | { type: 'run-end'; run: Run }
  | { type: 'unit'; unitKey: string; status: string; drafts: number; error?: string }
  | { type: 'node'; id: string; grade: string; tier: string; nodeType: string; title: string; unitKey: string; created: boolean }
  | { type: 'reject'; id: string; unitKey: string; reasons: string[] }
  | { type: 'protected'; id: string; unitKey: string }
  | { type: 'stale'; id: string; unitKey: string };

// The agent result is the core runAgent result as the server returns it (packages/ui mirrors the core shape); the server adds
// `model` and `clientHistory` (true when the turn continued from the history the browser sent back, see apps/server/src/agent.ts).
export type AgentObservation = UiObservation & { code?: string; proposed?: unknown };
export type AgentStep = UiStep;
export type AgentStatus = UiStatus;
export type GuardNote = { level: string; reasons: string[] };
/** The pending command as the core returns it: the ui type plus what the gate checked (core AgentPendingAction). */
export type PendingAction = UiPendingAction & { desc?: string; permission?: string; scope?: { type: string; field: string; value: string }; afterObservations?: number[] };
/** A claim the gate dropped (core AgentDroppedClaim): `code` is the stable code, `detail` what followed it in `reason`. */
export type DroppedClaim = { text: string; reason: string; code: string; detail?: string; cites?: string[] };
/** Why a turn ended when the status alone does not say it (core AgentEndReason). `AgentAnswer.reason` carries the ui package's
 *  type, which must list every member of this one; turnNotes reads the reason as a string, so 'aborted' is shown either way. */
export type AgentEndReason = 'refused' | 'model-output' | 'steps' | 'time' | 'aborted';
export interface AgentAnswer extends Omit<UiResult, 'history' | 'model'> {
  history: AgentObservation[];
  pendingAction: PendingAction | null;
  droppedClaims: DroppedClaim[];
  model: string;
  /** Measured by the core: true when a command of this run executed without a person's confirmation (only Dev.write may). */
  autonomous: boolean;
  autoRuns: number;
  abandoned?: { step: number; phase: 'proposal' | 'execution'; action?: string };
  clientHistory?: boolean;
}
export interface ProviderStatus { id: string; kind: 'anthropic' | 'openai'; label: string; baseUrl?: string; note?: string; ok: boolean; latencyMs?: number; error?: string; checkedAt: string; models: { id: string; displayName: string }[]; loaded?: { name: string; sizeVram?: number; expiresAt?: string }[] }
export interface AgentModels { default: string; defaults?: { agent: string; copilot: string; draft: string }; items: { id: string; displayName: string; provider: string }[]; providers: { id: string; kind: string; label: string; ok: boolean; latencyMs?: number; models: number; loaded?: number; loadedModels?: { name: string; sizeVram?: number; expiresAt?: string }[]; error?: string }[]; error?: string }
export interface ModelTest { model: string; ok: boolean; ms: number; claims?: number; action?: string | null; sample?: string; usage?: { input: number; output: number } | null; error?: string }
export interface AgentCatalog { model: string; items: { name: string; kind: string; permission?: string; desc?: string; inputs: string[] }[] }
/** One node a source marks `status: verified`, as listed for a person to judge before inheriting its verification. */
export interface InheritCandidate { id: string; type: string; title: string; excerpt: string; fingerprint: string }

export const api = {
  agentInfo: () => fetch('/api/agent/info').then((r) => j<{ enabled: boolean; providers: string[]; model: string; auditFile: string | null; kbPath: string; lines: number }>(r)),
  agentProviders: (refresh = false) => fetch(`/api/agent/providers${refresh ? '?refresh=1' : ''}`).then((r) => j<ProviderStatus[]>(r)),
  agentModels: (refresh = false) => fetch(`/api/agent/models${refresh ? '?refresh=1' : ''}`).then((r) => j<AgentModels>(r)),
  agentModelTest: (model: string) => fetch('/api/agent/models/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }) }).then((r) => j<ModelTest>(r)),
  agentCatalog: () => fetch('/api/agent/catalog').then((r) => j<AgentCatalog>(r)),
  agentAsk: (request: string, opts: { model?: string; history?: AgentObservation[]; context?: Record<string, unknown>; maxSteps?: number } = {}) => fetch('/api/agent/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request, ...opts }) }).then((r) => j<AgentAnswer>(r)),
  /** Step-streaming ask (SSE over POST) — one step per onStep, full result at the end. Server /api/agent/ask-stream */
  agentAskStream: async (request: string, opts: { model?: string; history?: AgentObservation[]; context?: Record<string, unknown>; maxSteps?: number }, onStep: (s: AgentStep) => void, signal?: AbortSignal): Promise<AgentAnswer> => {
    // signal: stopping or clearing the turn closes the request, and the server ends the loop (no further model calls or auto-runs)
    const res = await fetch('/api/agent/ask-stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request, ...opts }), signal });
    if (!res.ok) throw await readError(res);
    if (!res.body) throw new Error('stream response without a body');
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; let result: AgentAnswer | null = null; let err: string | null = null;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue;
        const e = JSON.parse(line.slice(6)) as { type: string; step?: AgentStep; result?: AgentAnswer; error?: string };
        if (e.type === 'step' && e.step) onStep(e.step); else if (e.type === 'done' && e.result) result = e.result; else if (e.type === 'error') err = e.error || 'error';
      }
    }
    if (err) throw new Error(err);
    if (!result) throw new Error('stream ended without result');
    return result;
  },
  agentExecute: (name: string, input: Record<string, unknown>) => fetch('/api/agent/execute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input }) }).then((r) => j<{ success: boolean; data?: unknown; code?: string; error?: string }>(r)),
  agentAudit: () => fetch('/api/agent/audit').then((r) => j<Record<string, unknown>[]>(r)),
  health: () => fetch('/api/health').then((r) => j<Health>(r)),
  sources: () => fetch('/api/sources').then((r) => j<SourceInfo[]>(r)),
  runs: () => fetch('/api/ingest/runs').then((r) => j<Run[]>(r)),
  startRun: (sourceId: string, force = false) =>
    fetch('/api/ingest/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourceId, force }) }).then((r) => j<Run>(r)),
  runAll: (domain?: string, force = false) =>
    fetch('/api/ingest/run-all', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(domain ? { domain } : {}), force }) }).then((r) => j<Batch>(r)),
  batch: () => fetch('/api/ingest/batch').then((r) => j<Batch | null>(r)),
  cancelBatch: () => fetch('/api/ingest/batch', { method: 'DELETE' }).then((r) => j<Batch>(r)),
  domains: () => fetch('/api/kb/domains').then((r) => j<string[]>(r)),
  partitions: () => fetch('/api/kb/partitions').then((r) => j<PartitionsInfo>(r)),
  stats: (params: Record<string, string> = {}) => fetch(`/api/kb/stats?${new URLSearchParams(params)}`).then((r) => j<Stats>(r)),
  nodes: (params: Record<string, string>) => fetch(`/api/kb/nodes?${new URLSearchParams(params)}`).then((r) => j<NodeSummary[]>(r)),
  node: async (id: string): Promise<NodeDetail> => asNode(await fetch(`/api/kb/nodes/${nodePath(id)}`).then((r) => j<unknown>(r)), id),
  /** `orphans`: delete the orphan nodes too. The caller passes it only when their count was read and shown. */
  purgeStale: (params: Record<string, string> = {}, orphans = false) => fetch(`/api/kb/stale?${new URLSearchParams({ ...params, ...(orphans ? { orphans: 'true' } : {}) })}`, { method: 'DELETE' }).then((r) => j<{ deleted: number; keptVerified: number; byDomain: Record<string, { stale: number; orphans: number; keptVerified: number }> }>(r)),
  orphans: (params: Record<string, string> = {}) => fetch(`/api/kb/orphans?${new URLSearchParams(params)}`).then((r) => j<{ total: number; verified: number; bySource: Record<string, number> }>(r)),
  nodeSource: (id: string, offset = 1, limit = 400) => fetch(`/api/kb/source?${new URLSearchParams({ id, offset: String(offset), limit: String(limit) })}`).then((r) => j<{ id: string; sourceId: string; key: string; totalLines: number; offset: number; count: number; text: string; hasMore: boolean }>(r)),
  review: (id: string, status: 'rejected' | 'none', note?: string) => fetch('/api/kb/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, status, note }) }).then((r) => j<{ id: string; review: any }>(r)),
  /** Promote to VERIFIED. expectedFingerprint is the fingerprint of the node the reviewer was shown (NodeDetail.fingerprint). */
  verify: (id: string, expectedFingerprint: string) => fetch('/api/kb/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, expectedFingerprint }) }).then((r) => j<NodeDetail>(r)),
  /** Withdraw a verification (reason required): the node returns to the grade it had before it was promoted. */
  unverify: (id: string, expectedFingerprint: string, reason: string) => fetch('/api/kb/unverify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, expectedFingerprint, reason }) }).then((r) => j<NodeDetail>(r)),
  /** Every inherit candidate of a source with the fingerprint a person is shown (sorted by id, at most 500; `truncated` says more exist). */
  verifiedCandidates: (source: string) => fetch(`/api/kb/verified-candidates?${new URLSearchParams({ source })}`).then((r) => j<{ source: string; docs: number; sections: number; total: number; truncated: boolean; candidates: InheritCandidate[] }>(r)),
  /** Promote exactly the named candidates, each bound to the fingerprint the person was shown; a changed or no longer listed one is skipped and reported. */
  inheritVerified: (source: string, items: { id: string; fingerprint: string }[]) =>
    fetch('/api/kb/inherit-verified', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, items: items.map(({ id, fingerprint }) => ({ id, fingerprint })) }) }).then((r) => j<{ promoted: number; skipped: { id: string; reason: string }[]; named: number; by: string; at?: string }>(r)),
  graph: (params: Record<string, string> = {}) => fetch(`/api/kb/graph?${new URLSearchParams(params)}`).then((r) => j<GraphData>(r)),
  query: (params: Record<string, string>) => fetch(`/api/kb/query?${new URLSearchParams(params)}`).then((r) => j<QueryResult>(r)),
  /** SSE subscription — includes replay. Call the returned function to unsubscribe. */
  events: (runId: string, onEvent: (e: IngestEvent) => void, onEnd?: () => void) => {
    const es = new EventSource(`/api/ingest/runs/${encodeURIComponent(runId)}/events`);
    es.onmessage = (m) => onEvent(JSON.parse(m.data));
    es.addEventListener('end', () => { es.close(); onEnd?.(); });
    es.onerror = () => { es.close(); onEnd?.(); };
    return () => es.close();
  },
};
