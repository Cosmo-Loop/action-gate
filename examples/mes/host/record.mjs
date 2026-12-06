// examples/mes/host/record — the "record" contract: every decision, every proposal, every execution, in the same database.
//  ag_decision  one row per allow/deny (gate or executor). `action` is the handler, `perm` the permission a permission verdict
//               checked and `scope` the line it was checked on ('*' for a plant-wide action); rows without `perm` are not permission
//               verdicts (input guard, proposal checks, executor rules). Ids are assigned here, so a row that is still buffered can be
//               linked to (see startBuffer).
//  ag_lineage   one row per proposal: proposed → confirmed → executed | failed, or rejected / expired; `observed` for a query the
//               gate allowed and the agent ran by itself; `interrupted` for a confirmed execution whose process stopped before it
//               committed (found at the next start: it did not run). A proposal past its confirmation window reads as `expired`
//               whether or not anyone tried to use it. The proposal id is the one-time value the confirmation card hands back to
//               /api/execute: issued only for an allowed server-side proposal, consumed once, bound to the principal and the action,
//               valid for a limited time, and the locked fields of the input (everything but the declared editable ones) must be
//               unchanged — editable fields (reason, quantity) may be edited and the edit is recorded. `client_history` marks rows
//               of a turn that was grounded (in part) on observations a client supplied. `guard_level` is the input guard's level when
//               it raised anything above NONE on the proposal (what the person saw on the card, or why it was refused).
//  ag_audit     the core's runHandler audit (deps.audit); `lineage_id` links the rows written during an execution to its lineage row
//  Writes can be buffered (startBuffer/flush) so that a failed execution's own records survive the business transaction's rollback.
import { randomUUID } from 'node:crypto';
import { summarizeObservation } from '@cosmo-loop/action-gate';

/** A result text shortened for the record, by the core's own cut: a person reading the trail must not see "1" where the result
 *  said "1 000 000", any more than the model may ground on it. A string is kept as it is up to the limit. */
const RECORD_SUMMARY_CHARS = 2000;
const recordSummary = (text) => summarizeObservation(String(text ?? ''), RECORD_SUMMARY_CHARS).summary;
/** The same bound for everything the record keeps of a refused request, and for every text a listing returns. A refusal costs the
 *  client nothing, so whatever it carried (an input up to the body limit, a long name) must not grow the trail by that much per
 *  request, nor make a listing of a thousand rows return a thousand such texts. The cut is the core's, so what is kept never shows
 *  part of a figure; a cut text ends with the core's mark. */
const RECORD_TEXT_CHARS = 2000;
const bounded = (text) => (typeof text === 'string' && text.length > RECORD_TEXT_CHARS ? summarizeObservation(text, RECORD_TEXT_CHARS).summary : text);
const boundedJson = (v) => (v === undefined ? null : bounded(JSON.stringify(v)));
/** A row of a listing with every text field bounded: a listing is an overview, the detail of a lineage row carries it whole */
const boundedRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, bounded(v)]));

const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

/** @param {{ clock?: () => number, proposalTtlMs?: number }} opts  proposalTtlMs: how long a proposal may wait for its confirmation (default 15 min) */
export function makeRecorder(store, opts = {}) {
  const clock = opts.clock ?? Date.now;
  const proposalTtlMs = opts.proposalTtlMs ?? 15 * 60_000;
  const now = () => new Date(clock()).toISOString();
  let buffer = null; // array of thunks while an execution runs inside a transaction
  const write = (fn) => { if (buffer) { buffer.push(fn); return null; } return fn(); };
  // decision ids come from here, not from the database: a decision made while another execution holds the transaction is buffered,
  //  and the proposal or rejection that points at it must still get its id (node:sqlite is synchronous, one process owns the file)
  let lastDecision = Math.max(store.query('SELECT COALESCE(MAX(id), 0) AS n FROM ag_decision')[0].n, store.query("SELECT COALESCE(MAX(seq), 0) AS n FROM sqlite_sequence WHERE name = 'ag_decision'")[0]?.n ?? 0);
  /** what a row's status is now: an unconsumed proposal past its window is expired, exactly as consume() would judge it */
  const current = (l) => (l.status === 'proposed' && !(clock() - Date.parse(l.proposed_at ?? '') <= proposalTtlMs) ? { ...l, status: 'expired' } : l);
  const rec = {
    /** At start-up (one process per database file): an execution confirmed but never finished was cut off by the process stopping.
     *  Its business transaction did not commit — a successful run marks its row executed inside that transaction (markCommitted) —
     *  so it did not run. The row says so, and a retry of its proposal is told to ask again instead of "already executed". */
    recoverInterrupted() {
      return store.run("UPDATE ag_lineage SET status='interrupted', exec_at=?, exec_ok=0, exec_summary=? WHERE status='confirmed' AND exec_at IS NULL",
        [now(), 'INTERRUPTED: the process stopped before this execution committed; it did not run']).changes;
    },
    startBuffer() { buffer = []; },
    // every buffered write runs even if one throws (the rest of the trail must not be lost); the first error is rethrown afterwards
    flush() { const b = buffer ?? []; buffer = null; let first; for (const fn of b) { try { fn(); } catch (e) { first ??= e; } } if (first) throw first; },
    decision(d) {
      const id = ++lastDecision; const at = now();
      // a decision row records the verdict and what it was about; the input of record is on the lineage row (and, for a command
      //  that ran, on its audit row), so the copy kept here is bounded whatever the verdict — and so are the name and the reason,
      //  which can carry the client's text
      write(() => store.run('INSERT INTO ag_decision (id, at, principal, action, input_json, verdict, reason, scope, perm, source) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [id, at, d.principal, bounded(d.action), boundedJson(d.input), d.verdict, bounded(d.reason ?? null), d.scope ?? null, d.perm ?? null, d.source ?? 'gate']));
      return id;
    },
    /** the decision hook only knows the permission; once the step is known its rows are labelled with the handler name */
    relabel(ids, action) { if (ids.length && action) write(() => store.run(`UPDATE ag_decision SET action = ? WHERE id IN (${ids.map(() => '?').join(',')})`, [action, ...ids])); },
    /** lineageId: the execution the row belongs to (set by the executor); a row written during a turn has none */
    //  A command that ran keeps its input as submitted; a refused or failed call keeps it bounded, like every refusal in the record
    audit(e, lineageId) {
      const at = now();
      const input = e.input === undefined ? null : e.ok ? JSON.stringify(e.input) : boundedJson(e.input);
      write(() => store.run('INSERT INTO ag_audit (at, name, user_id, ip, ok, ms, error, input_json, guard_level, lineage_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [at, bounded(e.name), e.user, e.ip ?? null, e.ok ? 1 : 0, e.ms ?? null, bounded(e.error ?? null), input, e.guardLevel ?? null, lineageId ?? null]));
    },
    /** a proposal the gate allowed → one-time id. Older unconsumed proposals of the same principal+action expire (one open card per action). */
    //  The id is generated here, not by the database, so the row can be buffered like every other record: a turn that finishes while an
    //  execution's transaction is open would otherwise insert into that transaction and vanish with its rollback.
    propose({ requestId, principal, request, decisionId, action, input, clientHistory, guardLevel }) {
      const id = randomUUID();
      const inp = JSON.stringify(input ?? {}); const at = now();
      write(() => { store.run("UPDATE ag_lineage SET status='expired' WHERE principal=? AND action=? AND status='proposed'", [principal, action]);
        store.run('INSERT INTO ag_lineage (request_id, principal, request, decision_id, proposal_id, action, input_json, proposed_json, status, proposed_at, client_history, guard_level) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
          [requestId, principal, request ?? null, decisionId ?? null, id, action, inp, inp, 'proposed', at, clientHistory ? 1 : 0, guardLevel ?? null]); });
      return id;
    },
    /** a query the gate allowed and the agent ran without a card — what was asked, what ran, on which decision, and what came back */
    observed({ requestId, principal, request, decisionId, action, input, ok, summary, clientHistory, guardLevel }) {
      const at = now();
      write(() => store.run('INSERT INTO ag_lineage (request_id, principal, request, decision_id, action, input_json, status, exec_at, exec_ok, exec_summary, client_history, guard_level) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [requestId, principal, request ?? null, decisionId ?? null, action, JSON.stringify(input ?? {}), 'observed', at, ok ? 1 : 0, recordSummary(summary), clientHistory ? 1 : 0, guardLevel ?? null]));
    },
    /** a proposal the gate refused — recorded so the trail shows what the model tried. decisionId reuses the gate's own deny row when there is one.
     *  Every text the client wrote on this row (the request, the input, the reason) is bounded: the row is a refusal */
    rejected({ requestId, principal, request, action, input, reason, decisionId, perm, scope, clientHistory, guardLevel }) {
      const d = decisionId ?? rec.decision({ principal, action: action ?? '?', input, verdict: 'deny', reason, perm: perm ?? null, scope: scope ?? (perm ? '*' : null), source: 'gate' });
      write(() => store.run('INSERT INTO ag_lineage (request_id, principal, request, decision_id, action, input_json, status, exec_summary, client_history, guard_level) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [requestId, principal, bounded(request ?? null), d, action ?? null, boundedJson(input ?? {}), 'rejected', bounded(reason ?? null), clientHistory ? 1 : 0, guardLevel ?? null]));
      return d;
    },
    /** consume the one-time value. lockedKeys = input fields that must equal the proposal's (scope field, object ids) */
    consume({ proposalId, principal, action, input, lockedKeys = [] }) {
      const row = store.query('SELECT id, request_id, principal, action, input_json, status, proposed_at FROM ag_lineage WHERE proposal_id = ?', [proposalId])[0];
      if (!row) return { ok: false, reason: 'unknown' };
      if (row.status === 'expired') return { ok: false, reason: 'expired' };
      // used: say what became of it (executed, failed, or confirmed = still running or its outcome was never written)
      if (row.status !== 'proposed') return { ok: false, reason: 'used', outcome: row.status, lineageId: row.id };
      // interrupted is caught by the line above: a proposal is consumed once, also when its execution never finished
      if (row.principal !== principal) return { ok: false, reason: 'principal' };
      // a card left open too long is stale: the data and the person's context have moved on. A row without an issue time is expired too.
      const issued = Date.parse(row.proposed_at ?? '');
      if (!(clock() - issued <= proposalTtlMs)) {
        store.run("UPDATE ag_lineage SET status='expired' WHERE id=?", [row.id]);
        return { ok: false, reason: 'expired' };
      }
      if (row.action !== action) return { ok: false, reason: 'action' };
      const proposed = JSON.parse(row.input_json || '{}');
      const given = input ?? {};
      const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
      // a locked field may be neither changed, nor added, nor removed. Values are compared as canonical JSON: a text comparison would
      //  find [{lot:'LOT-1'}] equal to [{lot:'LOT-9'}] ("[object Object]"), ['WO-101'] equal to 'WO-101', and 1 equal to '1'
      const changedId = lockedKeys.filter((k) => has(proposed, k) !== has(given, k) || (has(proposed, k) && canon(proposed[k]) !== canon(given[k])));
      if (changedId.length) return { ok: false, reason: 'identifier', fields: changedId };
      const edited = canon(input ?? {}) !== canon(proposed); // key order is not an edit
      // input_json becomes the confirmed input; proposed_json keeps what the model proposed, so the trail shows both
      store.run("UPDATE ag_lineage SET status='confirmed', confirm_at=?, confirm_by=?, input_json=?, edited=? WHERE id=?", [now(), principal, JSON.stringify(input ?? {}), edited ? 1 : 0, row.id]);
      return { ok: true, lineageId: row.id, requestId: row.request_id, edited };
    },
    /** Inside the execution's business transaction, after the handler succeeded: the row is executed in the same commit as the
     *  command's writes, so a process that stops at any point leaves either both or neither (see recoverInterrupted). Never buffered.
     *  Only a row still confirmed is marked: a row another process has already called interrupted told a person it did not run, so
     *  the command is rolled back rather than run after all (the throw undoes the business transaction). */
    markCommitted(lineageId) {
      const c = store.run("UPDATE ag_lineage SET status='executed', exec_at=?, exec_ok=1 WHERE id=? AND status='confirmed'", [now(), lineageId]).changes;
      if (c !== 1) throw new Error(`record #${lineageId} is no longer awaiting its execution; nothing was carried out`);
    },
    /** decisionId: the execution's own gate decision, linked when the row has none yet (a direct execution) */
    executed(lineageId, res, decisionId) {
      const summary = recordSummary(res.success ? JSON.stringify(res.data ?? null) : `${res.code}: ${res.error}`);
      // a row called interrupted keeps that word: its execution did not commit (markCommitted refused it)
      store.run("UPDATE ag_lineage SET status=?, exec_at=?, exec_ok=?, exec_summary=?, decision_id=COALESCE(decision_id, ?) WHERE id=? AND status <> 'interrupted'",
        [res.success ? 'executed' : 'failed', now(), res.success ? 1 : 0, summary, decisionId ?? null, lineageId]);
      // a refused or failed execution is a refusal like any other: the input it carried is kept bounded (the input was written
      //  whole before the run, when its outcome was not known; a proposal's input is never compared again once consumed)
      //  — and so is every other text the client wrote on the row, the turn's request included
      if (!res.success) {
        const cols = ['request', 'input_json', 'proposed_json'];
        const row = store.query(`SELECT ${cols.join(', ')} FROM ag_lineage WHERE id = ?`, [lineageId])[0];
        if (row && cols.some((c) => bounded(row[c]) !== row[c])) {
          store.run(`UPDATE ag_lineage SET ${cols.map((c) => `${c}=?`).join(', ')} WHERE id=?`, [...cols.map((c) => bounded(row[c])), lineageId]);
        }
      }
    },
    /** a direct execution (screen button) without a proposal: its own lineage row, so people and the model leave the same trail */
    direct({ requestId, principal, action, input }) {
      const r = store.run("INSERT INTO ag_lineage (request_id, principal, request, action, input_json, status, confirm_at, confirm_by) VALUES (?,?,?,?,?,?,?,?)",
        [requestId, principal, '(screen)', action, JSON.stringify(input ?? {}), 'confirmed', now(), principal]);
      return r.lastId;
    },
    list({ limit = 50, principal } = {}) {
      return store.query('SELECT l.*, d.verdict AS decision_verdict, d.reason AS decision_reason, d.scope AS decision_scope, d.perm AS decision_perm'
        + ` FROM ag_lineage l LEFT JOIN ag_decision d ON d.id = l.decision_id ${principal ? 'WHERE l.principal = ?' : ''} ORDER BY l.id DESC LIMIT ?`,
      principal ? [principal, limit] : [limit]).map((l) => boundedRow(current(l)));
    },
    /** a lineage row with its decision and the audit rows of its own execution — none for a row that never executed */
    get(id) {
      const raw = store.query('SELECT * FROM ag_lineage WHERE id = ?', [id])[0]; if (!raw) return null;
      const l = current(raw);
      const decision = l.decision_id ? store.query('SELECT * FROM ag_decision WHERE id = ?', [l.decision_id])[0] : null;
      const audit = store.query('SELECT * FROM ag_audit WHERE lineage_id = ? ORDER BY id', [l.id]);
      return { ...l, decision, audit };
    },
    decisions({ limit = 100 } = {}) { return store.query('SELECT * FROM ag_decision ORDER BY id DESC LIMIT ?', [limit]).map(boundedRow); },
  };
  return rec;
}
