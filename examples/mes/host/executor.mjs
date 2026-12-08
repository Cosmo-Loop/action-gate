// examples/mes/host/executor — the "executor" contract: a confirmed action runs through the core's runHandler (permission, input
//  spec, guard, audit again) inside one SQLite transaction; the result is written to the lineage row. Two entrances share it:
//  the copilot's confirmation card (with proposalId) and the screen buttons (without — recorded as a direct execution).
//  Records written during the execution are buffered and flushed after the transaction, so a failed run keeps its audit and
//  decision rows. Executions are serialised (one at a time): node:sqlite is synchronous, but a host with an async decision
//  function or database must not let two executions share one BEGIN/COMMIT.
import { runHandler } from '@cosmo-loop/action-gate';
import { EDITABLE_ON_CONFIRM } from '../domain/policy.mjs';

export class ExecError extends Error { constructor(code, message, status = 400, detail = {}) { super(message); this.code = code; this.status = status; this.detail = detail; } }
/** The answer to a proposal that was already consumed, by what became of it. Only an execution that finished is "already executed"
 *  (the card shows that as a notice, not a failure); one still running, or one cut off by the process stopping, is not. */
const USED_MSG = {
  executed: 'this proposal was already executed: it succeeded',
  failed: 'this proposal was already executed: it failed',
  confirmed: 'this proposal is being executed right now; its outcome is not recorded yet',
  interrupted: 'this proposal was not carried out: the process stopped before its execution committed, so nothing ran — ask again',
};
const PROPOSAL_MSG = {
  unknown: 'unknown proposal id',
  expired: 'this proposal expired (it waited longer than the confirmation window, or a newer proposal for the same action was issued) — ask again',
  principal: 'proposal belongs to another user',
  action: 'proposal was for a different action',
  identifier: 'identifying fields of a proposal cannot be edited on confirmation — ask for a new proposal',
};
/** fields of a proposal a person may not change on confirmation: every declared input of the action except the ones the domain
 *  declares editable (policy EDITABLE_ON_CONFIRM) — the scope, the object ids, the closed sets, and any field added later */
export const lockedKeys = (def) => Object.keys(def?.input ?? {}).filter((k) => !(EDITABLE_ON_CONFIRM[def.name] ?? []).includes(k));

export function makeExecutor({ store, catalog, depsFactory, rec, onExecuted }) {
  let chain = Promise.resolve();
  return function execute(principal, name, input, { proposalId, requestId } = {}) {
    const run = async () => {
      const def = typeof name === 'string' ? catalog.get(name) : undefined;
      if (!def) {
        // a refusal before the catalogue is still a refusal: recorded, so a probe with a live proposal id under a name the catalogue
        //  does not hold leaves the same trail as one under a known name (the name is the client's text, so it is cut)
        rec.decision({ principal: principal.id, action: typeof name === 'string' ? name.slice(0, 128) : `(${typeof name})`, input, verdict: 'deny', reason: `UNKNOWN_ACTION${proposalId ? ' (with a proposal id)' : ''}`, source: 'executor' });
        throw new ExecError('UNKNOWN_ACTION', 'unknown action (field: name)', 404);
      }
      let lineageId; let edited = false; let lineageRequestId = requestId ?? `direct-${Date.now().toString(36)}`;
      if (proposalId) {
        const c = rec.consume({ proposalId, principal: principal.id, action: name, input, lockedKeys: lockedKeys(def) });
        if (!c.ok) {
          rec.decision({ principal: principal.id, action: name, input, verdict: 'deny', reason: `proposal ${c.reason}${c.fields ? ` (${c.fields.join(',')})` : ''}`, source: 'executor' });
          // a used proposal: say how its execution ended, so a person retrying after a lost answer learns whether it ran
          if (c.reason === 'used') {
            throw new ExecError('PROPOSAL_INVALID', `${USED_MSG[c.outcome] ?? `this proposal was already used (${c.outcome})`} (record #${c.lineageId})`, 409, { outcome: c.outcome, lineageId: c.lineageId });
          }
          throw new ExecError('PROPOSAL_INVALID', PROPOSAL_MSG[c.reason], 409);
        }
        lineageId = c.lineageId; edited = c.edited; lineageRequestId = c.requestId;
      } else {
        lineageId = rec.direct({ requestId: lineageRequestId, principal: principal.id, action: name, input });
      }
      const { deps, made } = depsFactory(principal.id); made.label = name; made.input = input; made.lineageId = lineageId;
      rec.startBuffer();
      let res;
      try {
        res = await store.txAsync(async () => {
          const r = await runHandler(def, input ?? {}, principal, deps, Date.now);
          if (!r.success) throw Object.assign(new Error(r.error), { result: r });
          rec.markCommitted(lineageId); // in the same commit as the command's writes
          return r;
        });
      } catch (e) { res = e.result ?? { success: false, code: 'ERROR', error: String(e?.message ?? e) }; }
      finally { rec.flush(); }
      // the gate's own verdict for this execution: the scope hook's row, or the core's plant-wide permission verdict (onDecision)
      const gate = made.log.find((d) => d.verdict === 'deny') ?? made.log[0];
      let decisionId = gate?.id ?? null;
      if (!res.success && !(gate?.verdict === 'deny') && !(res.code === 'DENIED' && decisionId)) {
        // not a permission verdict (input spec, guard, a rule only the data knows): recorded without `perm`, so it is never re-judged as one
        decisionId = rec.decision({ principal: principal.id, action: name, input, verdict: 'deny', reason: `${res.code}: ${res.error}`, source: res.code === 'DENIED' || res.code === 'GUARD' || res.code === 'INVALID' ? 'gate' : 'executor' });
      }
      rec.executed(lineageId, res, decisionId);
      onExecuted?.({ requestId: lineageRequestId, principal, name, input, res, lineageId });
      return { ...res, lineageId, edited };
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };
}
