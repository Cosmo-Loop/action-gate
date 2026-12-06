// Fetch helpers + the ActionGate UI transport for this host. Server paths and the demo cookie are the host's business; the
// headless hook (@cosmo-loop/action-gate-ui) only sees askStream/execute.
import type { AgentObservation, AgentResult, AgentStep, AgentTransport, ExecResult } from '@cosmo-loop/action-gate-ui';

const j = async <T,>(r: Response): Promise<T> => { const t = await r.text(); let b: any = null; try { b = JSON.parse(t); } catch { /* */ } if (!r.ok) throw Object.assign(new Error(b?.error || r.statusText), { status: r.status, code: b?.code }); return b as T; };
const post = <T,>(url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => j<T>(r));
const get = <T,>(url: string) => fetch(url).then((r) => j<T>(r));
const qs = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined) as [string, string][]).toString();
/** screen-side error text for a failed call (the API throws on non-2xx) */
export const errText = (e: unknown) => (e as { code?: string; message?: string })?.code ? `${(e as { code: string }).code}: ${(e as Error).message}` : String((e as Error)?.message ?? e);

export interface Me { id: string; displayName: string; roles: string[]; lines: string[]; perms: string[]; model: string; today: string; users: { id: string; name: string; roles: string[]; lines: string[] }[] }
export interface CatalogAction { name: string; menu: string; kind: 'query' | 'command'; permission: string; scope: string | null; inputs: { key: string; type: string; required: boolean }[]; desc?: string }
export interface Catalog { menus: { code: string; name: string; screens: number }[]; actions: CatalogAction[] }
export interface WorkOrder { wo: string; line: string; product: string; status: string; planQty: number; planDate: string }
export interface Lot { lot: string; wo: string; line: string; product: string; qty: number; status: string; holdReason: string | null; ship: string | null }
export interface Inspection { lot: string; item: string; value: number; limit: number; result: string; at: string }
export interface Perf { line: string; date: string; shift: string; goodQty: number; defectQty: number; downtimeMin: number }
export interface Equipment { eqp: string; line: string; name: string; status: string; since: string | null }
export interface LineageRow { id: number; request_id: string; principal: string; request: string | null; decision_id: number | null; proposal_id: string | null; action: string | null; input_json: string | null; proposed_json: string | null; edited: number | null; proposed_at: string | null; client_history: number | null; guard_level: string | null; confirm_at: string | null; confirm_by: string | null; exec_at: string | null; exec_ok: number | null; exec_summary: string | null; status: string; decision_verdict?: string; decision_reason?: string; decision_scope?: string; decision_perm?: string }
export interface Decision { id: number; at: string; principal: string; action: string; input_json: string | null; verdict: 'allow' | 'deny'; reason: string | null; scope: string | null; perm: string | null; source: 'gate' | 'executor' }
export interface Simulation { as: { roles: string[]; lines: string[]; perms: string[] }; total: number; changed: number; unknown: number; rows: (Decision & { simulated: 'allow' | 'deny' | 'unknown'; changed: boolean; note?: string })[] }
/** unknown: nobody can say whether the command ran (the answer was lost) — never shown as a failure */
export type ExecOut = ExecResult & { lineageId?: number; edited?: boolean; unknown?: boolean };

/** The code of an execution whose answer never arrived (network error, a proxy's 5xx, a body that is not the server's JSON). The
 *  command may have run. It is not a failure: retrying it blindly could apply a non-idempotent command twice. */
export const OUTCOME_UNKNOWN = 'OUTCOME_UNKNOWN';
const unknownOutcome = () => Object.assign(new Error(`${OUTCOME_UNKNOWN}: no answer from the server — the command may or may not have run; check Records before confirming again`), { code: OUTCOME_UNKNOWN });

/** POST /api/execute and sort the answer. A 200 with the server's result object is what the server decided (success or not); a 4xx
 *  with the server's error is a refusal before anything ran (thrown with its code); anything else is an unknown outcome (thrown). */
export async function postExecute(body: { name: string; input: Record<string, unknown>; proposalId?: string }, fetchImpl: typeof fetch = fetch): Promise<ExecOut> {
  let r: Response; let b: any = null;
  try { r = await fetchImpl('/api/execute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw unknownOutcome(); }
  try { b = JSON.parse(await r.text()); } catch { /* not the server's answer */ }
  if (r.status >= 500 || !b || typeof b !== 'object') throw unknownOutcome();
  if (r.ok) { if (typeof b.success !== 'boolean') throw unknownOutcome(); return b as ExecOut; }
  throw Object.assign(new Error(b.error || r.statusText), { status: r.status, code: b.code });
}

export const api = {
  me: () => get<Me>('/api/me'),
  switchUser: (user: string) => post<{ ok: boolean }>('/api/demo/switch-user', { user }),
  catalog: () => get<Catalog>('/api/catalog'),
  glossary: () => get<Record<string, Record<string, { en: string; ko: string }>>>('/api/glossary'),
  workOrders: (line: string, from: string, to: string) => get<{ rows: WorkOrder[] }>(`/api/data/work-orders?${qs({ line, from, to })}`).then((r) => r.rows),
  lots: (q: { wo?: string; lot?: string }) => get<{ rows: Lot[] }>(`/api/data/lots?${qs(q)}`).then((r) => r.rows),
  inspections: (lot: string) => get<{ rows: Inspection[] }>(`/api/data/inspections?${qs({ lot })}`).then((r) => r.rows),
  perf: (line: string, from: string, to: string) => get<{ rows: Perf[] }>(`/api/data/perf?${qs({ line, from, to })}`).then((r) => r.rows),
  equipment: (line: string) => get<{ rows: Equipment[] }>(`/api/data/equipment?${qs({ line })}`).then((r) => r.rows),
  records: (limit = 50) => get<{ rows: LineageRow[] }>(`/api/records?limit=${limit}`).then((r) => r.rows),
  record: (id: number) => get<LineageRow & { decision: Decision | null; audit: unknown[] }>(`/api/records/${id}`),
  decisions: (limit = 100) => get<{ rows: Decision[] }>(`/api/decisions?limit=${limit}`).then((r) => r.rows),
  simulate: (as: { roles: string[]; lines: string[] }) => post<Simulation>('/api/policy/simulate', { as }),
  kbNode: (id: string) => get<{ id: string; title: string; tier: string; body: string }>(`/api/kb/${encodeURIComponent(id)}`),
  /** screen buttons: same executor as the copilot's confirmation, recorded as a direct execution. Never throws — a refusal is a result */
  execute: (name: string, input: Record<string, unknown>) => postExecute({ name, input }).catch((e) => ({ success: false, code: e.code ?? 'HTTP', error: e.message, unknown: e.code === OUTCOME_UNKNOWN } as ExecOut)),
};
/** A record opened on the Records screen: the listing cuts every text to the record's bound (an overview), the detail returns the
 *  row as stored — so an opened row shows the detail's request and inputs, and a command's long input can be read whole.
 *  The decision columns stay the listing's (the detail carries the decision as an object). */
export const openedRecord = async (row: LineageRow, detail: (id: number) => Promise<LineageRow & { decision: unknown; audit: unknown[] }> = api.record): Promise<LineageRow> => {
  const { decision: _d, audit: _a, ...stored } = await detail(row.id);
  return { ...row, request: stored.request, input_json: stored.input_json, proposed_json: stored.proposed_json };
};

/** The server attaches a one-time proposal id to each pending command; the hook hands the pendingAction back on execute, so the id travels with its own turn. */
export const transport: AgentTransport = {
  // signal: the hook aborts it on stop, clear and unmount, so the server request (and the model calls behind it) ends too
  askStream: async (body, onStep, signal) => {
    const res = await fetch('/api/agent-stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; let result: AgentResult | null = null; let err: string | null = null;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue;
        let e: { type: string; step?: AgentStep; result?: AgentResult; error?: string };
        try { e = JSON.parse(line.slice(6)); } catch { err = 'malformed event'; continue; }
        if (e.type === 'step' && e.step) onStep(e.step); else if (e.type === 'done' && e.result) result = e.result; else if (e.type === 'error') err = e.error || 'error';
      }
    }
    if (err) throw new Error(err); if (!result) throw new Error('no result');
    return result;
  },
  execute: async (name, input, pa) => {
    try { return await postExecute({ name, input, proposalId: pa?.proposalId }); }
    // Thrown, the hook keeps the card open and shows the error instead of recording a failed execution:
    //  - PROPOSAL_INVALID (409): nothing was attempted (proposal used, expired or edited);
    //  - OUTCOME_UNKNOWN: the answer was lost and the command may have run — confirming again is safe, because the one-time
    //    proposal id makes the server answer "already executed" if it did.
    // Any other refusal (400, 401, 403, 404) was decided before anything ran and is a failed execution the model may read.
    catch (e: any) { if (e.code === 'PROPOSAL_INVALID' || e.code === OUTCOME_UNKNOWN) throw e; return { success: false, code: e.code ?? 'HTTP', error: e.message }; }
  },
};
export type { AgentObservation };
