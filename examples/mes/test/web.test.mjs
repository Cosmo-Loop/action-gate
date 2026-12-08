// examples/mes/test/web — the reference UI's own rules, without a browser: how the transport sorts an execution's answer (decided,
//  refused, or unknown) and what the copilot panel draws for each step. The TypeScript modules are loaded through tsx.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'tsx/esm/api';
import { createHost } from '../host/server.mjs';
import { pickModel } from '../host/agent.mjs';

register();
const { postExecute, transport, api, openedRecord, OUTCOME_UNKNOWN } = await import('../host/web/src/lib/api.ts');
const { viewSteps, stepState, waitingFor, executions, fieldRows, execErrKind, shown } = await import('../host/web/src/copilot/view.ts');
const { TRUNCATION_MARKER } = await import('@cosmo-loop/action-gate-ui');

let h, base; const realFetch = globalThis.fetch;
before(async () => {
  h = createHost({ today: '2026-12-02', scale: 'fixtures', model: pickModel({ MES_MODEL: 'demo' }) });
  base = 'http://127.0.0.1:' + (await h.listen(0));
});
after(async () => { globalThis.fetch = realFetch; await h.close(); });
// a test that patches fetch and fails half-way must not leave the patch to the tests after it
afterEach(() => { globalThis.fetch = realFetch; });
/** the browser's fetch, pointed at the test server; `lose` performs the request and then drops the answer */
const browserFetch = ({ lose = false } = {}) => async (url, init) => { const r = await realFetch(base + url, init); if (lose) { await r.text(); throw new TypeError('fetch failed'); } return r; };
const reply = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('transport: only the server decides a failure — a lost answer, a proxy error or a foreign body is an unknown outcome', async () => {
  const unknown = { code: OUTCOME_UNKNOWN };
  await assert.rejects(postExecute({ name: 'Wo.release', input: {} }, async () => { throw new TypeError('fetch failed'); }), unknown);
  await assert.rejects(postExecute({ name: 'Wo.release', input: {} }, reply(502, '<html>Bad Gateway</html>')), unknown);
  await assert.rejects(postExecute({ name: 'Wo.release', input: {} }, reply(504, { error: 'timeout' })), unknown);
  await assert.rejects(postExecute({ name: 'Wo.release', input: {} }, reply(200, 'not json')), unknown);
  await assert.rejects(postExecute({ name: 'Wo.release', input: {} }, reply(200, { rows: [] })), unknown, 'a 200 without a result is not a result');
  assert.deepEqual(await postExecute({ name: 'Wo.release', input: {} }, reply(200, { success: false, code: 'RULE', error: 'x' })), { success: false, code: 'RULE', error: 'x' });
  await assert.rejects(postExecute({ name: 'Wo.release', input: {} }, reply(403, { error: 'cross-origin request refused' })), { status: 403 });
  // the screen buttons never throw, and say "unknown" rather than "failed"
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  const out = await api.execute('Wo.release', { wo: 'WO-102', line: 'L1' });
  assert.equal(out.success, false); assert.equal(out.unknown, true); assert.equal(out.code, OUTCOME_UNKNOWN);
  globalThis.fetch = realFetch;
});

test('transport: an execution whose answer was lost is thrown as unknown (the card stays); confirming again is told it already ran', async () => {
  globalThis.fetch = browserFetch();
  const turn = await (await realFetch(base + '/api/agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request: 'Release WO-102 on L1' }) })).json();
  const pa = turn.pendingAction; assert.equal(pa.name, 'Wo.release');
  globalThis.fetch = browserFetch({ lose: true });
  await assert.rejects(transport.execute(pa.name, pa.input, pa), (e) => e.code === OUTCOME_UNKNOWN && e.message.startsWith(OUTCOME_UNKNOWN));
  assert.equal(h.store.query('SELECT status FROM ag_lineage WHERE proposal_id = ?', [pa.proposalId])[0].status, 'executed', 'it did run');
  globalThis.fetch = browserFetch();
  let again; await assert.rejects(transport.execute(pa.name, pa.input, pa), (e) => { again = e; return e.code === 'PROPOSAL_INVALID'; });
  // the second answer says the first one ran, and how it ended; the card shows it as a notice, not as a failure
  assert.match(again.message, /already executed: it succeeded \(record #\d+\)/);
  assert.equal(execErrKind(again.message), 'alreadyRan');
  assert.equal(execErrKind(`${OUTCOME_UNKNOWN}: no answer`), 'unknown');
  // a proposal whose execution was cut off by a restart, or is still running, did not "already run": the card does not say it did
  for (const outcome of ['interrupted', 'confirmed']) {
    const row = h.store.query('SELECT id FROM ag_lineage WHERE proposal_id = ?', [pa.proposalId])[0];
    h.store.run('UPDATE ag_lineage SET status = ? WHERE id = ?', [outcome, row.id]);
    let e; await assert.rejects(transport.execute(pa.name, pa.input, pa), (x) => { e = x; return x.code === 'PROPOSAL_INVALID'; });
    assert.notEqual(execErrKind(e.message), 'alreadyRan', `${outcome}: ${e.message}`);
  }
  h.store.run("UPDATE ag_lineage SET status = 'executed' WHERE proposal_id = ?", [pa.proposalId]);
  assert.equal(execErrKind('identifying fields of a proposal cannot be edited on confirmation'), 'error');
  // a refusal the server decided before running anything stays a failed execution the model may read
  const refused = await transport.execute('Wo.hold', { wo: 'WO-311', line: 'L2', reason: 'x' });
  assert.equal(refused.success, false); assert.equal(refused.code, 'DENIED');
  globalThis.fetch = realFetch;
});

test('records: an opened row shows the record as stored — a long input the listing cuts can be read whole on the screen', async () => {
  globalThis.fetch = browserFetch();
  const reason = 'r'.repeat(2500);
  const done = await api.execute('Wo.hold', { wo: 'WO-240', line: 'L1', reason });
  assert.equal(done.success, true);
  const listed = (await api.records(100)).find((r) => r.id === done.lineageId);
  assert.ok(listed.input_json.endsWith(TRUNCATION_MARKER), 'the listing is an overview: the long input is cut and marked');
  const opened = await openedRecord(listed);
  assert.equal(JSON.parse(opened.input_json).reason, reason, 'the opened row carries the input as submitted');
  assert.equal(opened.decision_verdict, listed.decision_verdict, 'the decision columns stay the listing\'s');
});

const step = (n, action, observation) => ({ step: n, proposal: { claims: 0, action }, answer: null, dropped: [], observation, retrieved: [], ms: 0 });
const cmd = (name) => ({ name, kind: 'command' });
const obs = (n, name, ok, summary = '{}') => ({ step: n, name, kind: 'command', ok, summary });

test('panel: a confirmed step says executed or failed, never "waiting"; only the open card waits', () => {
  const out = { trace: [step(1, cmd('Wo.adjustQty'))], pendingAction: { name: 'Wo.adjustQty', kind: 'command', requiresConfirm: true }, history: [] };
  // card open
  assert.equal(stepState(out.trace[0], waitingFor({ out, running: false })), 'waiting');
  // confirmed: the hook holds the observation until the continuation finishes
  const t = { out, live: [], execObs: obs(1, 'Wo.adjustQty', true, '{"after":1050}'), running: false };
  const s = viewSteps(t); assert.equal(stepState(s[0], waitingFor(t)), 'executed');
  assert.equal(stepState(viewSteps({ ...t, execObs: obs(1, 'Wo.adjustQty', false, 'execution failed RULE: x') })[0], null), 'failed');
  // a proposed command the turn moved past is "not run", not "waiting"
  assert.equal(stepState(step(2, cmd('Wo.cancel')), null), 'not-run');
  assert.equal(stepState(step(3, { name: 'Wo.hold', kind: 'command', rejected: true }), 'Wo.hold'), 'refused');
});

test('panel: every execution of a turn is shown with its own outcome; steps streaming in during a continuation are drawn', () => {
  const trace = [step(1, cmd('Wo.hold'), obs(1, 'Wo.hold', true, '{"status":"HOLD"}')), step(2, { name: 'Wo.list', kind: 'query' }, { step: 2, name: 'Wo.list', kind: 'query', ok: true, summary: '{}' }), step(3, cmd('Wo.cancel'), obs(3, 'Wo.cancel', false, 'execution failed RULE: shipped'))];
  const runs = executions(trace);
  assert.deepEqual(runs.map((o) => [o.name, o.ok]), [['Wo.hold', true], ['Wo.cancel', false]], 'the second command failed and is shown as such');
  const live = [step(2, { name: 'Wo.list', kind: 'query' })];
  const t = { out: { trace: [step(1, cmd('Wo.hold'))], pendingAction: { name: 'Wo.hold' } }, live, execObs: obs(1, 'Wo.hold', true), running: true };
  const shown = viewSteps(t);
  assert.equal(shown.length, 2, 'the earlier step and the one streaming in'); assert.equal(stepState(shown[0], waitingFor(t)), 'executed');
});

test('card: an editable value gets the rows it needs to be read whole, up to a cap past which the card scrolls', () => {
  assert.equal(fieldRows('1050'), 1);
  assert.equal(fieldRows('x'.repeat(100), 36), 3, 'a long reason is not cut to one line');
  assert.equal(fieldRows('a\nb\nc'), 3);
  assert.equal(fieldRows('x'.repeat(5000)), 8);
});

test('transport: askStream hands the hook\'s abort signal to fetch, so stop, clear and unmount end the server request', async () => {
  let seen;
  globalThis.fetch = async (url, init) => { seen = init?.signal; return realFetch(base + url, init); };
  const ac = new AbortController(); ac.abort();
  await assert.rejects(transport.askStream({ request: "Show today's work orders on L1" }, () => {}, ac.signal), { name: 'AbortError' });
  assert.equal(seen, ac.signal);
  globalThis.fetch = realFetch;
});

test('panel: a badge is decided by the observation — any kind other than query is a command, and every such execution is listed', () => {
  const other = { step: 1, name: 'Ui.open', kind: 'navigate', ok: true, summary: '{}' };
  assert.equal(stepState(step(1, { name: 'Ui.open', kind: 'navigate' }, other), null), 'executed');
  assert.equal(stepState(step(1, { name: 'Wo.list', kind: 'query' }, { step: 1, name: 'Wo.list', kind: 'query', ok: false, summary: 'x' }), null), 'query');
  assert.deepEqual(executions([step(1, null, other)]).map((o) => o.name), ['Ui.open']);
});

// The panel itself, rendered to markup (no browser). tsx compiles JSX with the classic transform, which needs React in scope.
const React = (await import('react')).default; globalThis.React = React;
const { renderToStaticMarkup } = await import('react-dom/server');
const { TurnView } = await import('../host/web/src/copilot/CopilotPanel.tsx');
const html = (t) => renderToStaticMarkup(React.createElement(TurnView, { t: { id: 1, at: '', request: 'r', live: [], running: false, continuing: false, executing: false, actionText: '{"wo":"WO-240","line":"L1","qty":1050}', executions: [], clientEffects: [], meta: {}, ...t }, onText() {}, onExec() {}, onResume() {} }));
const result = (over) => ({ request: 'r', status: 'answered', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, history: [], trace: [], usage: { input: 0, output: 0, steps: 0 }, ...over });
const confirmButton = (markup) => markup.match(/<button[^>]*>Confirm and run<\/button>/)?.[0] ?? '';

test('card: the confirm control is disabled while the execution is in flight, and shows the gate\'s guard suspicion', () => {
  const pa = { name: 'Wo.adjustQty', input: { wo: 'WO-240', line: 'L1', qty: 1050 }, kind: 'command', requiresConfirm: true, guard: { level: 'MEDIUM', reasons: ['qty: 3.9× the observed maximum — possible fat-finger'] } };
  const out = result({ status: 'needs-confirm', pendingAction: pa, trace: [step(1, cmd('Wo.adjustQty'))] });
  assert.doesNotMatch(confirmButton(html({ out })), / disabled=""/);
  assert.match(confirmButton(html({ out, executing: true })), / disabled=""/, 'a second click while the first execution runs is refused on screen too');
  assert.match(html({ out }), /Input guard: MEDIUM.*possible fat-finger/);
  assert.doesNotMatch(html({ out: result({ status: 'needs-confirm', pendingAction: { ...pa, guard: undefined } }) }), /Input guard/);
});

test('panel: an answered turn that the gate refused, or whose model output was unreadable, says the request was not carried out', () => {
  const refusal = { step: 1, name: 'Wo.cancel', ok: false, rejected: true, code: 'DENIED', summary: 'gate refused: PRD_CANCEL@L2' };
  const refused = html({ out: result({ reason: 'refused', history: [refusal], trace: [step(1, { name: 'Wo.cancel', kind: 'command', rejected: true, reason: 'PRD_CANCEL@L2' }, refusal)], answer: [{ text: 'I could not cancel it.', evidence: 'x', requiresConfirm: true }] }) });
  assert.match(refused, /role="alert"[^>]*><b>Not carried out[^<]*<\/b><div[^>]*>DENIED: gate refused: PRD_CANCEL@L2/);
  const unreadable = html({ out: result({ reason: 'model-output', error: 'the response was cut off at the token limit' }) });
  assert.match(unreadable, /could not be read — ask again.*cut off at the token limit/);
  assert.doesNotMatch(unreadable, />answered</, 'not presented as a plain answered turn');
  assert.doesNotMatch(html({ out: result({ answer: [{ text: 'ok', evidence: 'x' }] }) }), /Not carried out|could not be read/);
});

test('panel: a long observation, notice or execution summary is cut at a token boundary with the marker, never inside a figure', () => {
  const short = 'scrap 98765 on L1';
  assert.equal(shown(short, 300), short, 'a text within the limit is drawn as it is');
  for (const max of [300, 600]) {
    for (const figure of ['1 000 000', '98765', '1,234,567']) {
      for (let pad = max - 40; pad < max + 5; pad++) {
        const text = 'line '.repeat(pad).slice(0, pad) + 'x ' + figure + ' pieces scrapped';
        const out = shown(text, max);
        if (text.length <= max) { assert.equal(out, text); continue; }
        assert.ok(out.length <= max, `${figure} @${pad}: ${out.length} > ${max}`);
        assert.ok(out.endsWith(TRUNCATION_MARKER), `${figure} @${pad}: a cut text ends in the marker`);
        const kept = out.slice(0, -TRUNCATION_MARKER.length).trimEnd();
        assert.ok(!/\d$/.test(kept) || kept.endsWith(figure), `${figure} @${pad}: part of the figure was drawn: …${JSON.stringify(kept.slice(-12))}`);
      }
    }
  }
});
