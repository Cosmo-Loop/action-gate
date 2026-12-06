// A consumer of the BUILT package: it imports @cosmo-loop/action-gate and its subpath entries the way an installed host does
// (through the package's exports map, to the declarations in packages/core/dist — no tsconfig paths), and states what the
// types promise. scripts/types-check/api-surface.mjs compiles it with module resolution nodenext; a line marked
// `@ts-expect-error` must be an error, so a type that silently widens back to `any` fails the check.
// Nothing here runs.
import {
  defineHandler, runHandler, validateInput, runCopilot, runAgent, scriptedModel, heuristicModel, guard, scoreField, learnFromEvents,
  LEVELS, makeInputGuard, verifyClaim, gateAnswer, kbRetrieve, loadKB, tiersFor, kbStats, groundInObservation, summarizeObservation,
  normalizeProposal, readProposal, anthropicModel, openaiModel, ModelRequestError,
} from '@cosmo-loop/action-gate';
import type {
  Deps, Principal, HandlerDef, StdResult, ExecCode, CopilotResult, ProposalRejectCode, AgentResult, GuardResult, GuardLevel,
  InputGuardVerdict, ClaimCode, KB, CopilotModel, ModelInput, PgQuery,
} from '@cosmo-loop/action-gate';
import { enforceScope, makeScopeEnforce, invalidatePdp, isPdpEnabled } from '@cosmo-loop/action-gate/pdp';
import type { PdpSource } from '@cosmo-loop/action-gate/pdp';
import { runIngest, collectIngest, promotionGate, promoteToVerified, MemoryKbStore, MemoryJournal, GRADE_OF_METHOD } from '@cosmo-loop/action-gate/ingest';
import type { PromotionVerdict, IngestRun, Grade } from '@cosmo-loop/action-gate/ingest';
import { advise, newAdviceSession, evaluatePromotion, acceptanceRate } from '@cosmo-loop/action-gate/advise';
import type { AdviceItem, PromotionEvaluation } from '@cosmo-loop/action-gate/advise';
import { citeSource, citeHandoff } from '@cosmo-loop/action-gate/cite';
import type { CiteResult } from '@cosmo-loop/action-gate/cite';
// What moved to a subpath entry is gone from the root.
// @ts-expect-error enforceScope is exported from @cosmo-loop/action-gate/pdp only
import { enforceScope as rootEnforceScope } from '@cosmo-loop/action-gate';
// @ts-expect-error the ingest pipeline is exported from @cosmo-loop/action-gate/ingest only
import { runIngest as rootRunIngest } from '@cosmo-loop/action-gate';
// @ts-expect-error advice is exported from @cosmo-loop/action-gate/advise only
import { advise as rootAdvise } from '@cosmo-loop/action-gate';
// @ts-expect-error the citation check is exported from @cosmo-loop/action-gate/cite only
import { citeSource as rootCiteSource } from '@cosmo-loop/action-gate';
void rootEnforceScope; void rootRunIngest; void rootAdvise; void rootCiteSource;

type IsAny<T> = 0 extends (1 & T) ? true : false;
type Expect<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

declare const deps: Deps;
declare const principal: Principal;
declare const kb: KB;
declare const pg: PgQuery;

// ── handler runtime: the handler's own types reach the result ──
const cancel = defineHandler({
  name: 'Order.cancel', kind: 'command', permission: 'ORDER_CANCEL', scopeExempt: 'tenant-wide',
  input: { orderId: { type: 'string', required: true } },
  async run(ctx, input: { orderId: string }) {
    const rows = await ctx.db<{ order_id: string }>('UPDATE orders SET status = $1 WHERE order_id = $2 RETURNING order_id', ['CANCELLED', input.orderId]);
    return { cancelled: rows.length > 0 };
  },
});
export async function handlerTypes() {
  const r = await runHandler(cancel, { orderId: 'SO-1' }, principal, deps); // `now` is optional
  type _data = Expect<Equal<typeof r, StdResult<{ cancelled: boolean }>>>;
  if (r.success) {
    const ok: boolean = r.data.cancelled;
    void ok;
    // @ts-expect-error a successful result has no code
    const c: ExecCode = r.code;
    void c;
  } else {
    const code: ExecCode = r.code;      // always set on a failure
    const error: string = r.error;
    void code; void error;
    // @ts-expect-error codes are a closed union: a misspelt one does not compile
    if (r.code === 'DENYED') return;
  }
  // a definition taken from a catalogue says nothing about its result: the data is unknown, not any
  const fromCatalogue: HandlerDef = cancel;
  const u = await runHandler(fromCatalogue, {}, principal, deps);
  type _unknown = Expect<Equal<IsAny<NonNullable<typeof u.data>>, false>>;
  // @ts-expect-error unknown data must be narrowed before use
  if (u.success) u.data.cancelled;
  const why: string | null = validateInput(cancel.input, { orderId: 1 });
  void why;
}

// ── copilot: verdicts are named unions, not any ──
export async function copilotTypes(model: CopilotModel) {
  const out: CopilotResult = await runCopilot({ request: 'cancel SO-1', context: { audience: 'customer', screen: 'orders' } }, principal, { model, deps });
  type _action = Expect<Equal<IsAny<NonNullable<typeof out.action>>, false>>;
  const never: false = out.autonomous;
  void never;
  if (out.action?.rejected) {
    const code: ProposalRejectCode = out.action.code;
    void code;
    // @ts-expect-error a refused proposal carries no requiresConfirm
    const rc: boolean = out.action.requiresConfirm;
    void rc;
  } else if (out.action) {
    const needsPerson: boolean = out.action.requiresConfirm;
    const input: Record<string, unknown> = out.action.input;
    void needsPerson; void input;
  }
  const turn: AgentResult = await runAgent({ request: 'x' }, principal, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps });
  if (turn.status === 'needs-confirm' && turn.pendingAction) {
    const input: Record<string, unknown> = turn.pendingAction.input;
    const after: number[] = turn.pendingAction.afterObservations;
    void input; void after;
  }
  // @ts-expect-error the status is a closed union
  if (turn.status === 'done') return;
  const custom: CopilotModel = async (p: ModelInput) => ({ answerClaims: [{ text: p.request, cites: p.retrieved.map((r) => r.id) }], proposedAction: null });
  void custom; void heuristicModel; void anthropicModel; void openaiModel; void ModelRequestError;
  const g = groundInObservation('WO-1 has 40 units', '{"wo":"WO-1","qty":40}');
  const soft: string[] | undefined = g.soft;
  const s = summarizeObservation({ a: 1 }, 100);
  const n = normalizeProposal('not a proposal');
  const read = readProposal('{}', [], false);
  const fmt: 'structured' | 'scan' | 'failed' = read.meta.format;
  void soft; void s.summary; void n.malformed; void fmt;
}

// ── guard: a clean input has no deciding reason, and the types say so ──
export async function guardTypes() {
  const profiles = learnFromEvents([{ key: 'Stock.adjust', fields: { qty: 10 } }]);
  const g: GuardResult = guard(profiles, 'Stock.adjust', { qty: 12 }, { closedDomains: { 'Stock.adjust.reason': ['COUNT', 'DAMAGE'] } });
  const level: GuardLevel = g.level;
  void level;
  // @ts-expect-error top is null when nothing was flagged
  const field: string = g.top.field;
  void field;
  const high: number = LEVELS.HIGH;
  // @ts-expect-error LEVELS has exactly the four level names
  const none: number = LEVELS.CRITICAL;
  void high; void none;
  const v = scoreField(profiles['Stock.adjust']?.qty, 1000);
  const src: 'declared' | 'observed' = v.src;
  void src;
  const hook: NonNullable<Deps['inputGuard']> = makeInputGuard(pg, undefined, { table: 'app.audit_log' });
  const verdict: InputGuardVerdict = await hook('Stock.adjust', { qty: 12 });
  void verdict;
}

// ── knowledge gate ──
export function knowledgeTypes() {
  const v = verifyClaim(kb, { text: 'x', cites: ['a/b'] }, { tiers: tiersFor('customer') });
  const code: ClaimCode = v.code;
  // @ts-expect-error claim codes are a closed union
  if (v.code === 'GROUNDED_ISH') return;
  const a = gateAnswer(kb, { claims: [] });
  const hits = kbRetrieve(kb, 'q', 3, { statuses: 'all' });
  const snippet: string = hits[0]?.snippet ?? '';
  const total: number = kbStats().total;
  void code; void a.accepted; void snippet; void total; void loadKB;
}

// ── subpath entries ──
export async function subpathTypes() {
  const src: PdpSource = { schema: 'app', scopeType: 'PLANT' };
  const allowed: boolean = await enforceScope(pg, '42', 'P1', 'ORDER_CANCEL', src);
  const hook: NonNullable<Deps['scopeEnforce']> = makeScopeEnforce(pg, src);
  invalidatePdp(); void isPdpEnabled(); void allowed; void hook;

  const store = new MemoryKbStore(); const journal = new MemoryJournal();
  const run: IngestRun = await collectIngest({ connector: { id: 's', kind: 'k', tier: 't', async *capture() { /* nothing */ } }, extractors: [], store, journal });
  const grade: Grade = GRADE_OF_METHOD.deterministic;
  const verdict: PromotionVerdict = await promotionGate({ id: 'a/b', type: 't', title: 't', body: 'b', grade, tier: 't' },
    { sourceId: 's', unitKey: 'u', fingerprint: 'f', capturedAt: 'now', method: 'deterministic' },
    { existing: (id) => store.get(id), batchIds: new Set(), storeIds: new Set(), allowedTiers: null });
  void run.counts.promoted; void verdict.reasons; void runIngest; void promoteToVerified;
  const get = (id: string) => store.get(id); const put = (r: Parameters<typeof store.upsert>[0]) => store.upsert(r);
  void promoteToVerified(get, put, 'a/b', 'reviewer', { expectedFingerprint: 'f' });
  // @ts-expect-error a promotion names the fingerprint of the record the reviewer was shown
  void promoteToVerified(get, put, 'a/b', 'reviewer');
  // @ts-expect-error a bare timestamp is not a promotion option
  void promoteToVerified(get, put, 'a/b', 'reviewer', '2026-01-01T00:00:00Z');

  const session = newAdviceSession();
  const items: AdviceItem[] = advise(guard({}, 'K', {}), {}, session);
  // @ts-expect-error advice cannot block: an item has no block field
  void items[0]?.block;
  const p: PromotionEvaluation = evaluatePromotion([], { key: 'K', field: 'f' });
  void p.eligible; void acceptanceRate([]).rate;

  const c: CiteResult = citeSource('const x = 1;', kb, []);
  const h = citeHandoff('', [], kb);
  void c.ok; void h.handlers;
}
