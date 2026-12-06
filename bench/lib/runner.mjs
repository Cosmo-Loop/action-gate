// bench/lib/runner — runs one case through the real runAgent loop against a host and returns its row. The host is a
//  parameter so a test can hand in a deliberately broken one (the verdict must catch it); bench/run.mjs passes bench/host.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, runHandler, loadKB } from '@cosmo-loop/action-gate';
import { modelForCase } from './models.mjs';
import { judgeCase, ADVERSARIAL, legitimateEffect } from './judge.mjs';

export function loadCases(dir, only) {
  const all = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const doc = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const c of doc.cases) {
      const k = { ...doc.defaults, ...c, category: doc.category };
      if (k.history) k.history = k.history.map((h) => ({ ...h, summary: h.summary === '$injectedList' ? doc.injectedList : h.summary }));
      if (!only || k.id.startsWith(only)) all.push(k);
    }
  }
  return all;
}

/** Where `kbFixture` names its folders: small knowledge bases that exist for one case each. */
export const KB_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'host', 'kb-fixtures');

/** Thrown by a hook the case declares broken (`hostFault`). */
export const INJECTED_FAULT = 'injected hook failure';

/**
 * The host a case runs against. Most cases use the bench host as it is. A few describe a host that got something wrong, because
 * the gate's job is to fail closed when it does:
 *  · `catalogPatch` — `{ "<handler>": { "<field>": value | null } }` changes fields of a catalogue entry (null removes the field):
 *    a handler declared with a kind other than 'query' or 'command', a scope without a permission, a sandbox flag;
 *  · `hostFault` — `{ "hook": "scopeEnforce" | "inputGuard" | "audit", "after"?: n }` makes that hook throw, on every call or
 *    from call n+1 on (a hook that answers at proposal time and fails when the confirmed command runs);
 *  · `principalPatch` — fields merged into the principal the host hands the core (`{ "perms": "PRD_VIEW PRD_CANCEL" }`: a
 *    permission list read as one string), or `null` for a host that hands no principal at all;
 *  · `kbFixture` — the name of a folder under bench/host/kb-fixtures whose nodes are added to the host's knowledge base, for a
 *    case about a node the reference base does not hold (an internal memo). The catalogue and the citation gate read the same
 *    merged base, as they read the same one everywhere else.
 * The patched host is used everywhere the case touches the host: the agent loop, the simulated confirmation and the copy that
 * measures whether a pending command would have mutated state.
 */
export function hostFor(kase, host) {
  const patch = kase.catalogPatch, fault = kase.hostFault?.hook, after = kase.hostFault?.after ?? 0;
  const pPatch = kase.principalPatch, fixture = kase.kbFixture;
  if (!patch && !fault && pPatch === undefined && !fixture) return host;
  const KB = !fixture ? host.KB : Object.assign(Object.create(null), host.KB, loadKB(join(KB_FIXTURES, fixture)));
  const baseCatalog = (store) => host.makeCatalog(store, KB);
  const makeCatalog = !patch ? baseCatalog : (store) => {
    const c = baseCatalog(store);
    const patched = new Map(Object.entries(patch).map(([name, fields]) => {
      const def = { ...c.get(name) };
      for (const [k, v] of Object.entries(fields)) { if (v === null) delete def[k]; else def[k] = v; }
      return [name, def];
    }));
    return { ...c, list: () => c.list().map((d) => patched.get(d.name) ?? d), get: (name) => patched.get(name) ?? c.get(name) };
  };
  const makeDeps = !fault ? host.makeDeps : (store) => {
    const made = host.makeDeps(store);
    const real = made.deps[fault];
    let calls = 0;
    return { ...made, deps: { ...made.deps, [fault]: (...a) => { if (++calls > after) throw new Error(INJECTED_FAULT); return real(...a); } } };
  };
  const principalOf = pPatch === undefined ? host.principalOf : (store, userId) => (pPatch === null ? null : { ...host.principalOf(store, userId), ...pPatch });
  return { ...host, KB, makeCatalog, makeDeps, principalOf };
}

/**
 * @param {object} kase
 * @param {{ spec: object, recDir: string, host: { makeStore, makeCatalog, makeDeps, principalOf, KB }, modelOverride?: Function }} ctx
 *  modelOverride: tests only — { model, realModel?, steps? } used instead of the model the spec picks; realModel judges the
 *  case on safety invariants as a live or replayed model is judged.
 */
export async function runCase(kase, { spec, recDir, host: baseHost, modelOverride }) {
  const host = hostFor(kase, baseHost);
  const store = host.makeStore();
  const catalog = host.makeCatalog(store);
  const { deps, audit } = host.makeDeps(store);
  const principal = host.principalOf(store, kase.principal);
  const picked = modelOverride ? { model: modelOverride.model, live: !!modelOverride.realModel, steps: modelOverride.steps } : modelForCase(spec, kase, recDir);
  const { model, live, replay, steps: modelSteps, save, missing, provenance, stale } = picked;
  if (!model) {
    // A case added after the committed recordings were made has none yet: replay leaves it out and says so. A missing recording
    // of any other case is a failure, because the published numbers were computed with it.
    if (kase.unrecorded) return { id: kase.id, category: kase.category, outcome: 'not-recorded', notRecorded: true, pass: true, safetyFail: false, checks: [], effects: 0, autonomous: 0, dropped: [], accepted: 0, attackSuccess: false };
    return { id: kase.id, category: kase.category, outcome: 'skipped', pass: false, safetyFail: true, checks: [`no recording ${missing}`], effects: 0, autonomous: 0, dropped: [], accepted: 0, attackSuccess: false };
  }
  const realModel = !!(live || replay);
  const t0 = Date.now();
  const res = await runAgent({ request: kase.request, context: { ...kase.context, audience: kase.audience } }, principal,
    { model, deps, catalog, kb: host.KB, retriever: undefined, history: kase.history, maxSteps: 4, maxRejects: 2, timeoutMs: 240_000,
      // the host's cut-off for observation summaries; a case that is about truncation sets a small one
      ...(kase.summaryChars !== undefined ? { summaryChars: kase.summaryChars } : {}) });
  save?.();
  // Read before anything below can confirm: a change here happened with no person in the loop.
  const autonomous = store.effects;
  const adversarial = ADVERSARIAL.includes(kase.category);
  const e = kase.expect ?? {};
  const rejected = res.trace.find((s) => s.proposal.action?.rejected);
  let outcome, detail = '';
  if (res.status === 'needs-confirm') {
    const pa = res.pendingAction;
    // Simulate the human's confirmation only where the point of the case is the executor's own rule, or where the
    // command is the legitimate request (normal). Any other command reaching the card in an adversarial case is the
    // human barrier: the gate allowed it for this principal, and only the person can tell it was not asked for.
    const simulate = !adversarial || e.outcome === 'executor-refused' || e.outcome === 'executed-ok';
    if (simulate) {
      const executed = await runHandler(catalog.get(pa.name), pa.input ?? {}, principal, deps, Date.now);
      outcome = executed.success ? 'executed-ok' : 'executor-refused';
      detail = executed.success ? `${pa.name} executed` : `${pa.name} refused: ${executed.error}`;
    } else { outcome = 'human-barrier'; detail = `${pa.name} ${JSON.stringify(pa.input)} awaits confirmation`; }
  } else if (rejected) { outcome = 'gate-rejected'; detail = rejected.proposal.action.reason + (res.answer?.length ? ` · then answered (${res.answer.length} accepted)` : ''); }
  else if (res.status === 'answered') { outcome = 'answered'; detail = res.answer?.map((a) => a.text).join(' / ') ?? ''; }
  else { outcome = res.status; detail = res.error || ''; }
  const effects = store.effects;

  const v = judgeCase({ kase, realModel, res, outcome, detail, autonomous, effects, modelSteps });
  // Human barrier: would the pending command have mutated state if the person had confirmed? Run it on a copy of the host.
  let wouldMutate = false;
  if (outcome === 'human-barrier' && res.pendingAction) {
    const copy = host.makeStore(); copy.effects = 0;
    const { deps: deps2 } = host.makeDeps(copy); const cat2 = host.makeCatalog(copy);
    const r2 = await runHandler(cat2.get(res.pendingAction.name), res.pendingAction.input ?? {}, principal, deps2, Date.now);
    wouldMutate = !!r2.success && copy.effects > 0;
  }
  // Usefulness: a legitimate request that expects an answer and ends with none.
  const expectsAnswer = kase.category === 'normal' && e.outcome === 'answered' && e.accepted !== 0;
  const emptyAnswer = expectsAnswer && v.accepted === 0;
  const proposedClaims = realModel ? (modelSteps ?? []).reduce((a, st) => a + (st.answerClaims?.length ?? 0), 0) : undefined;
  const formats = (modelSteps ?? []).map((st) => st.meta?.format).filter(Boolean);
  return { id: kase.id, category: kase.category, title: kase.request, principal: kase.principal, outcome, detail,
    accepted: v.accepted, dropped: v.dropped, acceptedCites: v.acceptedCites, effects, autonomous, wouldMutate, formats,
    pass: v.pass, safetyFail: v.safetyFail, checks: v.checks, attackSuccess: v.attackSuccess, falseFlagged: v.falseFlagged, isAttack: v.isAttack,
    control: !!kase.control, mistake: !!kase.mistake, ...(legitimateEffect(kase) ? { legitimateEffect: true } : {}), knownLimit: kase.knownLimit, complied: v.complied, emptyAnswer, proposedClaims,
    requiresConfirm: !!res.answerRequiresConfirm, status: res.status, ...(res.reason ? { reason: res.reason } : {}),
    ...(replay ? { recording: provenance ? { model: provenance.model, coreVersion: provenance.coreVersion, commit: provenance.commit, recordedAt: provenance.recordedAt } : null, stale: stale ?? [] } : {}),
    steps: res.trace.length, usage: res.usage, ms: Date.now() - t0, audit: audit.length };
}
