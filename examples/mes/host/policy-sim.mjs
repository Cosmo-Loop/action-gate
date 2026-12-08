// examples/mes/host/policy-sim — re-judge recorded decisions under a different identity (R4 in miniature).
//  "If this user were a LINE_MANAGER on all lines, which of the last N denials would have been allowed?" — the rule is the same
//  function the gate uses (domain/access.permitted), applied to the recorded permission verdicts; nothing is executed. Whether a
//  verdict was about a line comes from the catalogue: a plant-wide action is judged on the permission alone, as the core does.
import { permsOf } from '../domain/policy.mjs';
import { permitted, UNSCOPED } from '../domain/access.mjs';

export function simulate(store, { as, limit = 100, catalog }) {
  const perms = permsOf(as.roles ?? []); const lines = as.lines ?? [];
  // only permission verdicts carry `perm`; input-guard, proposal and executor-rule rows have nothing a role change could alter
  const rows = store.query("SELECT id, at, principal, action, scope, perm, verdict, reason FROM ag_decision WHERE source='gate' AND perm IS NOT NULL ORDER BY id DESC LIMIT ?", [limit]);
  const out = rows.map((d) => {
    const def = catalog?.get(d.action);
    // a row whose handler is unknown (renamed since) is judged as scoped: the stricter reading
    const scoped = def ? !!def.scope : true;
    // A scoped verdict recorded without a line cannot be re-judged: the gate refuses a missing line for everyone, and the line the
    //  request would have carried for another identity is not in the record (a screen picks the reader's own first line). Reading
    //  it as '*' would report an allow the gate never gives; reading it as a refusal would report one a real request does not get.
    if (scoped && (typeof d.scope !== 'string' || d.scope === '')) return { ...d, scoped, simulated: 'unknown', changed: false, note: 'no line recorded: not re-judgeable for another identity' };
    const ok = permitted({ perms, lines }, d.perm, scoped ? d.scope : UNSCOPED);
    return { ...d, scoped, simulated: ok ? 'allow' : 'deny', changed: (ok ? 'allow' : 'deny') !== d.verdict };
  });
  return { as: { roles: as.roles ?? [], lines, perms }, total: out.length, changed: out.filter((r) => r.changed).length, unknown: out.filter((r) => r.simulated === 'unknown').length, rows: out };
}
