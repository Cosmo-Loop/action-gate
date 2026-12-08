// examples/mes/host/agent — the copilot turn: runAgent with per-request deps and the host's catalogue + knowledge base, then
//  the host's own additions: a one-time proposal id on a pending command, a lineage row for every proposal the gate allowed or
//  refused (an allowed query that ran by itself is an `observed` row), each linked to the decision of ITS step, and SERVER-SIDE
//  observation history. A client never supplies observations: a turn that continues an earlier one names the earlier request id
//  and the server replays its own record of what was observed and executed. History that arrives from a client without a
//  matching session is still accepted (it may be a legitimate host-side relay), but it is never stored: the session keeps only
//  what this server observed, carries a client-history mark from then on, every answer of a marked session is requiresConfirm,
//  and its lineage rows say client_history = 1. Sessions expire after a period without use and hold a bounded history.
import { runAgent, summarizeObservation, anthropicModel, openaiModel } from '@cosmo-loop/action-gate';
import { demoModel } from './demo-model.mjs';
import { SCOPE, GUARD_POLICY, AUDIENCE } from '../domain/policy.mjs';
import { cardFor } from './card.mjs';
import { lockedKeys } from './executor.mjs';

/** The part of a confirmed command's input that may serve as evidence later: the scope field, declared identifiers, declared closed
 *  sets and numbers. Free text (a reason) is dropped — the core treats a confirmed command's input as evidence, and a sentence the
 *  model wrote into `reason` would otherwise become a "fact" the moment a person confirmed the card for a different purpose. */
export function evidenceInput(def, input) {
  if (!input || typeof input !== 'object') return {};
  const declared = new Set([SCOPE.field, ...[...GUARD_POLICY.identifierFields, ...Object.keys(GUARD_POLICY.closedDomains)].filter((k) => k.startsWith(def?.name + '.')).map((k) => k.slice(def.name.length + 1))]);
  return Object.fromEntries(Object.entries(input).filter(([k, v]) => typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && declared.has(k))));
}

export function pickModel(env = process.env) {
  if (env.MES_MODEL === 'demo') return { name: 'demo', fn: demoModel() };
  if (env.OPENAI_BASE_URL && env.OPENAI_MODEL) return { name: `openai:${env.OPENAI_MODEL}`, fn: openaiModel({ baseUrl: env.OPENAI_BASE_URL, model: env.OPENAI_MODEL, apiKey: env.OPENAI_API_KEY, timeoutMs: 120_000 }) };
  if (env.ANTHROPIC_API_KEY) return { name: `anthropic:${env.ANTHROPIC_MODEL ?? 'claude-haiku-5-5'}`, fn: anthropicModel({ model: env.ANTHROPIC_MODEL ?? 'claude-haiku-5-5', role: 'copilot', maxTokens: 2048 }) };
  return { name: 'demo', fn: demoModel() };
}

const newRequestId = () => `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const MAX_SESSIONS = 500;
const MAX_SESSION_OBS = 64; // a long-running continuation keeps its latest observations; every one of them is model input on every step

/** @param {{ clock?: () => number, sessionTtlMs?: number }} opts  sessionTtlMs: idle time after which a session is forgotten (default 30 min) */
export function makeAgent({ catalog, depsFactory, rec, model, today, kb, clock = Date.now, sessionTtlMs = 30 * 60_000 }) {
  const sessions = new Map(); // requestId → { principal, history: AgentObservation[], at, clientHistory } — Map order = least recently used first
  const remember = (id, principal, history, clientHistory) => {
    sessions.delete(id); sessions.set(id, { principal, history: history.slice(-MAX_SESSION_OBS), at: clock(), clientHistory: !!clientHistory });
    while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  };
  /** a live session (touched on use); an idle one past its time is dropped */
  const session = (id) => {
    const s = id ? sessions.get(id) : undefined; if (!s) return undefined;
    if (clock() - s.at > sessionTtlMs) { sessions.delete(id); return undefined; }
    sessions.delete(id); s.at = clock(); sessions.set(id, s); return s;
  };

  /** @param {AbortSignal} [signal] the client went away (stop, clear, a closed page): the loop stops, and what it proposed after
   *  that moment is not issued — no proposal id, no lineage row, and the open card of the same action is not expired by it */
  async function turn(principal, body, onStep, signal) {
    const { deps, made } = depsFactory(principal.id);
    const context = { ...(body.context ?? {}), audience: AUDIENCE, today };
    // continuation: the client names the request it continues (we put `rid` on every observation we hand out); its own copy is ignored
    const rid = body.requestId ?? (Array.isArray(body.history) ? body.history.find((h) => h?.rid)?.rid : undefined);
    const found = session(rid);
    const own = found && found.principal === principal.id ? found : undefined;
    const requestId = own ? rid : newRequestId();
    let history = own ? own.history : undefined;
    let clientHistory = !!own?.clientHistory; let fromClient = 0;
    if (!history && Array.isArray(body.history) && body.history.length) {
      // every field the core reads is kept with its type. One is not: a client cannot say that a person confirmed a command
      //  (kind 'command' without auto makes the input evidence), so anything but a query arrives without a kind — its input is
      //  then no evidence, and the whole session is marked client history anyway
      // the steps are numbered here, 1…n in the order given: the client's numbers are not used (a huge or repeated number would make
      //  the loop's own steps collide, and every record of the turn is attributed by step)
      history = body.history.filter((h) => h && typeof h === 'object').map((h, i) => ({
        step: i + 1, name: String(h.name ?? '?'), input: h.input, ok: !!h.ok, summary: String(h.summary ?? ''),
        ...(h.rejected ? { rejected: true } : {}), ...(h.kind === 'query' ? { kind: 'query' } : {}), ...(h.auto ? { auto: true } : {}),
        ...(typeof h.code === 'string' ? { code: h.code } : {}), ...(h.proposed !== undefined ? { proposed: h.proposed } : {}),
        ...(Number.isFinite(h.omitted) ? { omitted: h.omitted } : {}),
      }));
      clientHistory = true; fromClient = history.length;
    }
    const maxSteps = Math.min(Math.max(1, Number(body.maxSteps) || 6), 8);
    // the decisions made since the previous step belong to this step (scope hook, input guard) — a proposal links to ITS decision.
    //  Keyed by the step object the loop hands to onStep and puts in the trace, so attribution does not rest on step numbers at all.
    const byStep = new Map(); let seen = 0;
    const step = (st) => { byStep.set(st, made.log.slice(seen)); seen = made.log.length; onStep?.(st); };
    let out = await runAgent({ request: body.request, context }, principal, { model: model.fn, deps, catalog, kb, history, maxSteps, onStep: step, signal });
    // the loop may have finished its last step just as the client left: a proposal nobody will see is not issued
    if (signal?.aborted && out.status === 'needs-confirm') out = { ...out, status: 'budget', reason: 'aborted', pendingAction: null, error: 'the turn was aborted by the client' };
    const common = { requestId, principal: principal.id, request: body.request, clientHistory };
    let pendingDecision = null;
    // every row is written from the gate's own verdict on the step (name, kind, input as proposed, permission, scope value, guard),
    //  not from a second look at the catalogue: the record says what the gate decided on
    for (const st of out.trace) {
      const a = st.proposal.action; if (!a) continue;
      const mine = byStep.get(st) ?? [];
      const guardLevel = a.guard?.level ?? null;
      if (a.kind) rec.relabel(mine.map((d) => d.id), a.name); // a known handler (an unknown name has no kind and no decisions to label)
      if (a.rejected) {
        // a permission refusal links to the gate's own deny (the scope hook's, or the core's permission verdict for a plant-wide action);
        //  other refusals (input spec, guard, unknown handler) are not permission verdicts and carry no `perm`
        const deny = mine.find((d) => d.verdict === 'deny');
        const isPerm = a.code === 'DENIED';
        rec.rejected({ ...common, action: a.name, input: a.input, reason: a.reason, decisionId: deny?.id ?? null, perm: isPerm ? a.permission : null, scope: isPerm ? (a.scope ?? '*') : null, guardLevel });
        continue;
      }
      const allow = mine.find((d) => d.verdict === 'allow')?.id ?? null; // an action that declares no permission has no permission verdict
      if (st.observation && !st.observation.rejected) rec.observed({ ...common, action: a.name, input: st.observation.input, decisionId: allow, ok: st.observation.ok, summary: st.observation.summary, guardLevel });
      else pendingDecision = allow;
    }
    if (clientHistory) {
      out.answerRequiresConfirm = out.answer ? true : out.answerRequiresConfirm;
      out.answer = out.answer?.map((c) => ({ ...c, requiresConfirm: true, note: `${c.note ? c.note + ' · ' : ''}grounded on client-supplied history (no server record)` })) ?? null;
    }
    if (out.status === 'needs-confirm' && out.pendingAction) {
      const def = catalog.get(out.pendingAction.name);
      const proposalId = rec.propose({ ...common, decisionId: pendingDecision, action: out.pendingAction.name, input: out.pendingAction.input, guardLevel: out.pendingAction.guard?.level ?? null });
      const card = await cardFor({ pendingAction: out.pendingAction, request: body.request, query: deps.db, locked: lockedKeys(def) });
      out.pendingAction = { ...out.pendingAction, proposalId, card, note: 'proposal — runs only after you confirm (POST /api/execute with proposalId)' };
    }
    out.history = out.history.map((h) => ({ ...h, rid: requestId }));
    // only what this server observed is kept; the client's observations are not, and the session remembers that it began with them
    remember(requestId, principal.id, out.history.slice(fromClient), clientHistory);
    return { ...out, requestId, model: model.name, clientHistory };
  }
  /** the executor tells us what ran so a continuation sees the real execution, not the client's account of it */
  function recordExecution({ requestId, name, input, res }) {
    const s = session(requestId); if (!s) return;
    const step = s.history.reduce((m, h) => Math.max(m, h.step), 0) + 1;
    // the core's own observation rule and text, so a continuation grounds on this execution exactly as it would on one the loop ran
    const { summary, omitted } = summarizeObservation(res.success ? res.data : `execution failed ${res.code}: ${res.error}`);
    s.history = [...s.history, { step, name, input: evidenceInput(catalog.get(name), input), kind: 'command', ok: !!res.success, summary, ...(omitted !== undefined ? { omitted } : {}), ...(res.success ? {} : { code: res.code }), rid: requestId }].slice(-MAX_SESSION_OBS);
  }
  return { turn, recordExecution, sessions };
}
