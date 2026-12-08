// examples/mes/host/decision — the "decision" contract: the domain's scope/permission function and declared input guard,
//  wrapped so that every verdict lands in ag_decision, plus the core's report of the permission verdicts it reaches alone.
//  `forRequest` builds deps for ONE turn or ONE execution and keeps the decisions made during it in order (`made.log`) — nothing
//  is shared between requests, so concurrent users cannot cross-link records, and the caller can attribute each decision to the
//  step that made it.
import { makeScopeEnforce, makeInputGuard } from '../domain/access.mjs';

export function makeDeps(store, rec) {
  const inputGuard = makeInputGuard();
  return {
    forRequest(principalId) {
      /** log: { id, verdict, perm?, scope? } in the order they were made. label / input / lineageId: the handler name, the input
       *  and the lineage row when the caller knows them up front (an execution) — the audit rows it writes are linked to that row */
      const made = { log: [], label: undefined, input: undefined, lineageId: undefined };
      const scopeEnforce = makeScopeEnforce(store, (d) => { const id = rec.decision({ ...d, perm: d.action, action: made.label ?? d.action, source: 'gate' }); made.log.push({ id, verdict: d.verdict, perm: d.action, scope: d.scope }); });
      const deps = {
        db: (sql, params) => store.exec(sql, params),
        audit: (e) => rec.audit(e, made.lineageId),
        scopeEnforce,
        inputGuard: async (key, input) => {
          const g = await inputGuard(key, input);
          if (g.block) made.log.push({ id: rec.decision({ principal: principalId, action: key, input, verdict: 'deny', reason: `input guard: ${g.top}`, source: 'gate' }), verdict: 'deny' });
          return g;
        },
        // The core decides an unscoped (plant-wide) action on the permission alone, with no hook of ours in the path; it reports that
        //  verdict here, at proposal and at execution time, so the trail and the policy simulator see every permission verdict.
        //  Scope verdicts are recorded by the decision function above (with its own reason) and guard blocks by the guard wrapper.
        onDecision: (d) => {
          if (d.check !== 'permission') return;
          const allow = d.verdict === 'allow';
          const id = rec.decision({ principal: principalId, action: made.label ?? d.action, input: made.input, verdict: d.verdict, reason: allow ? 'permission held' : `missing permission ${d.permission}`, perm: d.permission, scope: '*', source: 'gate' });
          made.log.push({ id, verdict: d.verdict, perm: d.permission, scope: '*' });
        },
        logger: () => {},
      };
      return { deps, made };
    },
  };
}
