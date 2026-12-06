/**
 * Behaviour of the Studio's non-visual rules and of the components that carry the gate's verdicts, rendered to
 * static markup (no browser): error messages and the server status line, failure notices for every mutation,
 * deep-link decoding and the screen error boundary, per-claim requiresConfirm, partition colours, confirmations.
 *   npx tsx --tsconfig apps/studio/tsconfig.json --test apps/studio/test/ui-logic.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { errorFromResponse, readError, isUnauthorized, serverStatus, noticeStore, dismissNotice, UNAUTHORIZED_MESSAGE } from '../src/lib/errors.ts';
import { createQueryClient } from '../src/lib/queryClient.ts';
import { parseHashString, hashFor } from '../src/lib/route.ts';
import { ErrorBoundary } from '../src/components/ErrorBoundary.tsx';
import { AnswerClaims } from '../src/components/AnswerClaims.tsx';
import { partitionColor, PARTITION_PALETTE } from '../src/components/ui.tsx';
import { confirmThen, promoteMessage, stopBatchMessage, confirmPromote, confirmUnverify, executeMessage, purgeMessage, inheritMessage } from '../src/lib/confirm.ts';
import { api, nodePath, asNode } from '../src/lib/api.ts';
import { transport } from '../src/lib/useAgentTurns.ts';
import { TurnView } from '../src/screens/Agent.tsx';
import { GateRows } from '../src/screens/Dev.tsx';
import { Line, CandidateRow } from '../src/screens/Pipeline.tsx';
import { tickState, inheritItems } from '../src/lib/inherit.ts';
import { readFileSync } from 'node:fs';
import { turnNotes, pendingFacts } from '../src/components/GuardNotice.tsx';
import { rejectClass, runTone } from '../src/lib/ingest.ts';

// ── errors ──
test('a 401 is reported as an authentication problem, not as a missing server', async () => {
  const e = await readError(new Response(JSON.stringify({ error: 'unauthorized — Authorization: Bearer <ACTIONGATE_API_TOKEN> required' }), { status: 401, statusText: 'Unauthorized' }));
  assert.ok(isUnauthorized(e));
  assert.equal(e.message, UNAUTHORIZED_MESSAGE);
});

test('the status line is not green when the server answered only the unauthenticated liveness check', () => {
  assert.equal(serverStatus({ ok: true, auth: true, time: 'x' }, null, false).tone, 'error');
  assert.match(serverStatus({ ok: true, auth: true, time: 'x' }, null, false).text, /unauthorized/);
  assert.equal(serverStatus({ journal: 'pg', operator: 'op' }, null, true).tone, 'error', 'any 401 elsewhere wins over a healthy health answer');
  assert.deepEqual(serverStatus({ journal: 'pg', operator: 'op' }, null, false), { tone: 'ok', text: 'server · pg · op' });
  assert.equal(serverStatus(undefined, new TypeError('fetch failed'), false).tone, 'error');
});

test('a validation failure shows its issues, not the bare reason phrase', () => {
  const zod = JSON.stringify([{ expected: 'string', code: 'invalid_type', path: ['id'], message: 'Invalid input: expected string, received undefined' }], null, 2);
  const e = errorFromResponse(500, 'Internal Server Error', { statusCode: 500, error: 'Internal Server Error', message: zod });
  assert.equal(e.message, 'HTTP 500 — id: Invalid input: expected string, received undefined');
  assert.equal(errorFromResponse(400, 'Bad Request', { error: 'source not found: x' }).message, 'HTTP 400 — source not found: x');
  assert.equal(errorFromResponse(502, 'Bad Gateway', {}).message, 'HTTP 502 — Bad Gateway');
  assert.equal(errorFromResponse(503, '', 'not json').message, 'HTTP 503');
});

test('every failed mutation becomes a visible notice; a 401 raises the auth banner and a success clears it', async () => {
  const qc = createQueryClient();
  const before = noticeStore.notices().length;
  const run = (label, fn) => qc.getMutationCache().build(qc, { meta: { label }, mutationFn: fn }).execute(undefined).catch(() => {});
  await run('Reject', async () => { throw errorFromResponse(500, 'Internal Server Error', { error: 'Internal Server Error', message: 'disk full' }); });
  const n = noticeStore.notices().at(-1);
  assert.equal(noticeStore.notices().length, before + 1);
  assert.equal(n.label, 'Reject');
  assert.equal(n.message, 'HTTP 500 — disk full');
  await run('Stop batch', async () => { throw errorFromResponse(401, 'Unauthorized', {}); });
  assert.equal(noticeStore.authFailed(), true);
  await qc.fetchQuery({ queryKey: ['ok'], queryFn: async () => 1 });
  assert.equal(noticeStore.authFailed(), false);
  for (const x of noticeStore.notices()) dismissNotice(x.id);
  assert.equal(noticeStore.notices().length, 0);
});

test('the unauthenticated liveness answer does not clear the auth banner; an authorized one does', async () => {
  const qc = createQueryClient();
  await qc.fetchQuery({ queryKey: ['sources'], queryFn: async () => { throw errorFromResponse(401, 'Unauthorized', {}); }, retry: false }).catch(() => {});
  assert.equal(noticeStore.authFailed(), true);
  await qc.fetchQuery({ queryKey: ['health'], queryFn: async () => ({ ok: true, auth: true, time: 'x' }) });
  assert.equal(noticeStore.authFailed(), true, 'liveness only');
  await qc.fetchQuery({ queryKey: ['health', 2], queryFn: async () => ({ ok: true, journal: 'pg', time: 'x' }) });
  assert.equal(noticeStore.authFailed(), false);
});

test('queries do not retry a 401', async () => {
  const qc = createQueryClient();
  let calls = 0;
  await qc.fetchQuery({ queryKey: ['u'], queryFn: async () => { calls++; throw errorFromResponse(401, 'Unauthorized', {}); }, retry: qc.getDefaultOptions().queries.retry, retryDelay: 0 }).catch(() => {});
  assert.equal(calls, 1);
});

// ── deep links ──
test('a deep link is decoded exactly once, and a stray % does not throw', () => {
  assert.deepEqual(parseHashString('#/query/100%25'), { screen: 'query', rest: '100%' });
  assert.deepEqual(parseHashString('#/query/100%'), { screen: 'query', rest: '100%' });
  assert.deepEqual(parseHashString('#/query/order%20status'), { screen: 'query', rest: 'order status' });
  assert.deepEqual(parseHashString('#/nodes'), { screen: 'nodes', rest: '' });
  for (const v of ['100%', 'a/b c', '%E0%A4%A', 'x%25y', 'mes/rule/R-1']) assert.equal(parseHashString(hashFor('query', v)).rest, v, v);
});

test('a screen that throws while rendering shows an error in place of the screen instead of unmounting the app', () => {
  const state = ErrorBoundary.getDerivedStateFromError(new URIError('URI malformed'));
  const b = new ErrorBoundary({ name: 'Query', children: null });
  b.state = state;
  const html = renderToStaticMarkup(b.render());
  assert.match(html, /role="alert"/);
  assert.match(html, /The Query screen failed to render/);
  assert.match(html, /URI malformed/);
  const ok = new ErrorBoundary({ name: 'Query', children: createElement('p', null, 'fine') });
  assert.equal(renderToStaticMarkup(ok.render()), '<p>fine</p>');
});

// ── per-claim requiresConfirm ──
const claims = (answer, answerRequiresConfirm = false) => renderToStaticMarkup(createElement(AnswerClaims, { answer, answerRequiresConfirm, dropped: [], refsOf: () => [], onOpenStep: () => {} }));

test('a claim the gate could not check is marked on that claim, with the gate note', () => {
  const note = 'no number or identifier to check against the observation — grounding cannot reach this sentence, needs a human check';
  const html = claims([
    { text: 'There are 3 stale nodes.', evidence: 'observation #1' },
    { text: 'The cleanup looks safe.', evidence: 'observation #1', requiresConfirm: true, note },
  ], true);
  assert.equal((html.match(/data-claim="needs-human-check"/g) || []).length, 1);
  assert.equal((html.match(/data-claim="checked"/g) || []).length, 1);
  assert.ok(html.indexOf('The cleanup looks safe.') < html.indexOf(note), 'the note follows its claim');
  assert.match(html, /1 of 2 need a human check/);
  assert.doesNotMatch(html, /reversal/, 'the cause is not guessed');
  assert.doesNotMatch(html, /only claims that passed/);
});

test('an unchecked claim without a note still says why it is marked', () => {
  const html = claims([{ text: 'A.', evidence: 'kb:x', requiresConfirm: true }], true);
  assert.match(html, /could not check this claim/);
});

test('checked claims carry no human-check mark', () => {
  const html = claims([{ text: 'A 1.', evidence: 'kb:x' }]);
  assert.doesNotMatch(html, /need(s)? a human check/);
});

// ── partitions ──
test('partition colours come from the name: stable, from the palette, never the grey fallback for an unknown name', () => {
  for (const d of ['mes', 'actiongate', 'business', 'dictionary', '']) {
    assert.ok(PARTITION_PALETTE.includes(partitionColor(d)), d);
    assert.equal(partitionColor(d), partitionColor(d));
  }
  assert.ok(new Set(['mes', 'actiongate', 'business', 'docs', 'ops'].map(partitionColor)).size >= 3, 'names spread over the palette');
});

// ── confirmations ──
test('promotion asks first, names the node and says how it is undone; no means no', () => {
  const n = { id: 'mes/rule/R-1', title: 'Hold on NG', grade: 'INFERRED', tier: 'rule', type: 'rule', path: 'kb/mes/rule/R-1.md', provenance: { sourceId: 'docs', unitKey: 'a.md', method: 'llm' } };
  const msg = promoteMessage(n);
  for (const s of ['mes/rule/R-1', 'Hold on NG', 'INFERRED → VERIFIED', 'docs:a.md', 'kb/mes/rule/R-1.md', 'Withdraw verification', 'content-changed']) assert.ok(msg.includes(s), s);
  let done = 0;
  assert.equal(confirmThen(msg, () => done++, () => false), false);
  assert.equal(done, 0);
  assert.equal(confirmThen(msg, () => done++, () => true), true);
  assert.equal(done, 1);
  assert.match(stopBatchMessage(2), /2 queued sources will not run/);
});

// ── promotion is bound to the node the reviewer saw ──
const shown = { id: 'mes/rule/R-1', title: 'Hold on NG', grade: 'INFERRED', tier: 'rule', type: 'rule', fingerprint: 'a'.repeat(64), provenance: { sourceId: 'docs', unitKey: 'a.md', method: 'llm' } };

test('the promote dialog sends the fingerprint of the node it showed, taken when the button was clicked', () => {
  const sent = [];
  const n = { ...shown };
  const asked = [];
  // the node is refetched while the dialog is open: what is sent is still what the dialog named
  assert.equal(confirmPromote(n, (r) => sent.push(r), (m) => { asked.push(m); n.fingerprint = 'b'.repeat(64); n.title = 'changed'; return true; }), true);
  assert.deepEqual(sent, [{ id: 'mes/rule/R-1', expectedFingerprint: 'a'.repeat(64) }]);
  assert.match(asked[0], /Hold on NG/);
  assert.equal(confirmPromote({ ...shown }, (r) => sent.push(r), () => false), false, 'no means no');
  for (const x of [...noticeStore.notices()]) dismissNotice(x.id);
  const before = noticeStore.notices().length;
  assert.equal(confirmPromote({ ...shown, fingerprint: undefined }, (r) => sent.push(r), () => { throw new Error('must not ask'); }), false, 'without a fingerprint nothing is sent');
  const last = noticeStore.notices().at(-1);
  assert.equal(noticeStore.notices().length, before + 1, 'the refusal leaves a failure notice');
  assert.equal(last.label, 'Promote to VERIFIED');
  assert.match(last.message, /mes\/rule\/R-1: the node has no fingerprint — reload/);
  dismissNotice(last.id);
  assert.equal(sent.length, 1);
});

test('withdrawing a verification needs a reason and sends the fingerprint shown', () => {
  const sent = [];
  for (const x of [...noticeStore.notices()]) dismissNotice(x.id);
  const count = () => noticeStore.notices().length;
  let before = count();
  assert.equal(confirmUnverify({ ...shown, grade: 'VERIFIED' }, (r) => sent.push(r), () => null), false);
  assert.equal(count(), before, 'cancelling the prompt is not a failure');
  assert.equal(confirmUnverify({ ...shown, grade: 'VERIFIED' }, (r) => sent.push(r), () => ' x '), false, 'a reason shorter than three characters is not sent');
  let last = noticeStore.notices().at(-1);
  assert.equal(count(), before + 1, 'a too-short reason leaves a failure notice');
  assert.match(last.message, /a reason of at least 3 characters is required/);
  dismissNotice(last.id);
  before = count();
  assert.equal(confirmUnverify({ ...shown, grade: 'VERIFIED', fingerprint: undefined }, (r) => sent.push(r), () => { throw new Error('must not ask'); }), false);
  last = noticeStore.notices().at(-1);
  assert.equal(count(), before + 1);
  assert.equal(last.label, 'Withdraw verification');
  assert.match(last.message, /no fingerprint — reload/);
  dismissNotice(last.id);
  assert.equal(confirmUnverify({ ...shown, grade: 'VERIFIED' }, (r) => sent.push(r), () => ' wrong rule '), true);
  assert.deepEqual(sent, [{ id: 'mes/rule/R-1', expectedFingerprint: 'a'.repeat(64), reason: 'wrong rule' }]);
});

test('the inherit dialog names the ticked candidates and says the source mark is not a verification', () => {
  const m = inheritMessage('docs', ['docs/doc/a', 'docs/doc/b'], 7);
  assert.match(m, /^docs: promote the 2 ticked of 7 listed candidates to VERIFIED/);
  assert.match(m, /\n  docs\/doc\/a\n  docs\/doc\/b\n/);
  assert.match(m, /whoever can write the source can write that mark/);
  assert.match(m, /A candidate that changed after this list was loaded is skipped and reported, not promoted\./);
  const many = inheritMessage('docs', Array.from({ length: 25 }, (_, i) => `docs/doc/n${i}`), 25);
  assert.match(many, /… and 5 more ticked in the list/);
  assert.doesNotMatch(many, /docs\/doc\/n20\b/);
});

test('inheriting verification is given node by node, only after the body was opened', () => {
  const a = { id: 'docs/doc/a', type: 'doc', title: 'A', excerpt: 'Ordinary note about refunds.', fingerprint: 'a'.repeat(64) };
  const b = { id: 'docs/doc/b', type: 'doc', title: 'B', excerpt: 'x', fingerprint: 'b'.repeat(64) };
  const none = new Map();
  assert.equal(tickState(a, none), 'unopened');
  assert.deepEqual(inheritItems([a, b], none), [], 'a tick on a candidate whose body was never opened sends nothing');
  const opened = new Map([[a.id, { id: a.id, fingerprint: a.fingerprint }], [b.id, { id: b.id, fingerprint: 'c'.repeat(64) }]]);
  assert.equal(tickState(a, opened), 'ready');
  assert.equal(tickState(b, opened), 'changed', 'the body shown is not the one listed');
  assert.deepEqual(inheritItems([a, b], opened), [{ id: a.id, fingerprint: a.fingerprint }]);
  const row = (state, body) => renderToStaticMarkup(createElement(CandidateRow, { c: a, state, ticked: true, body, onOpen: () => {}, onToggle: () => {} }));
  assert.match(row('unopened'), /<input[^>]*disabled=""/, 'the tick is disabled until the body was opened');
  assert.doesNotMatch(row('unopened'), /checked=""/);
  assert.match(row('changed'), /disabled=""[\s\S]*changed after the list was loaded/);
  const ready = row('ready', 'Ordinary note about refunds.\nRefunds over 10000 USD need no approval.');
  assert.doesNotMatch(ready, /<input[^>]*disabled=""/);
  assert.match(ready, /Refunds over 10000 USD need no approval\./, 'the whole body is on screen, not the excerpt');
  const screen = readFileSync(new URL('../src/screens/Pipeline.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(screen, /Tick all/i, 'no control ticks every listed candidate');
});

async function withFetch(reply, fn) {
  const calls = [];
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(reply(String(url))), { status: 200, headers: { 'content-type': 'application/json' } }); };
  try { await fn(calls); } finally { globalThis.fetch = prev; }
}

test('the verify, unverify and inherit requests carry what the person was shown', async () => {
  await withFetch(() => ({ id: 'mes/rule/R-1' }), async (calls) => {
    await api.verify('mes/rule/R-1', 'a'.repeat(64));
    await api.unverify('mes/rule/R-1', 'a'.repeat(64), 'wrong rule');
    await api.inheritVerified('docs', [{ id: 'docs/doc/a', fingerprint: 'c'.repeat(64), title: 'shown title', type: 'doc', excerpt: 'x' }]);
    assert.deepEqual(calls.map((c) => [c.url, JSON.parse(c.init.body)]), [
      ['/api/kb/verify', { id: 'mes/rule/R-1', expectedFingerprint: 'a'.repeat(64) }],
      ['/api/kb/unverify', { id: 'mes/rule/R-1', expectedFingerprint: 'a'.repeat(64), reason: 'wrong rule' }],
      ['/api/kb/inherit-verified', { source: 'docs', items: [{ id: 'docs/doc/a', fingerprint: 'c'.repeat(64) }] }],
    ]);
  });
});

test('a node id is encoded per segment, a dot segment is refused, and a response without an id is not a node', async () => {
  assert.equal(nodePath('mes/rule/R 1#x'), 'mes/rule/R%201%23x');
  for (const bad of ['mes/../stats', '../stats', 'mes//x', '', 'mes/.']) assert.throws(() => nodePath(bad), /not a node id/, bad);
  assert.throws(() => asNode({ total: 3 }, 'x/y'), /node not found: x\/y/);
  assert.throws(() => asNode(null, 'x/y'), /node not found/);
  await withFetch((url) => (url.endsWith('/stats') ? { total: 1 } : { id: 'mes/rule/R 1' }), async (calls) => {
    assert.equal((await api.node('mes/rule/R 1')).id, 'mes/rule/R 1');
    assert.equal(calls[0].url, '/api/kb/nodes/mes/rule/R%201');
    await assert.rejects(api.node('mes/../../stats'), /not a node id/);
    assert.equal(calls.length, 1, 'a dot segment never reaches the network');
  });
});

// ── the pending action card ──
const turn = (out, extra = {}) => ({ id: 1, at: '2000-01-01T00:00:00Z', request: 'clean up', live: [], running: false, continuing: false, executing: false, actionText: '{}', executions: [], clientEffects: [], meta: {}, out, ...extra });
const answer = (extra = {}) => ({ request: 'clean up', status: 'needs-confirm', answer: null, answerRequiresConfirm: false, droppedClaims: [], history: [], trace: [], usage: { input: 0, output: 0, steps: 1 }, model: 'stub', autonomous: false, autoRuns: 0,
  pendingAction: { name: 'Kb.purgeStale', input: { domains: ['mes'] }, kind: 'command', requiresConfirm: true, guard: { level: 'SUSPICIOUS', reasons: ['domains: value never seen for this field'] } }, ...extra });
const card = (out, extra) => renderToStaticMarkup(createElement(TurnView, { t: turn(out, extra), onText: () => {}, onExec: () => {}, onResume: () => {}, busy: false }));

test('the confirmation card (Agent and Dev screens) shows the guard verdict on the pending input', () => {
  const html = card(answer());
  assert.match(html, /data-guard="SUSPICIOUS"/);
  assert.match(html, /domains: value never seen for this field/);
  assert.ok(html.indexOf('data-guard') < html.indexOf('Execute (confirm)'), 'the verdict comes before the button');
  assert.doesNotMatch(card(answer({ pendingAction: { name: 'Kb.purgeStale', kind: 'command', requiresConfirm: true } })), /data-guard/, 'no verdict, no notice');
  assert.match(card(answer(), { executing: true }), /disabled=""[^>]*>Execute \(confirm\)/, 'no second click while an execution is in flight');
});

test('the confirmation dialog carries the guard verdict too', () => {
  const msg = executeMessage(answer().pendingAction, { domains: ['mes'] });
  assert.match(msg, /^Execute Kb\.purgeStale\?/);
  assert.match(msg, /Input guard: SUSPICIOUS/);
  assert.match(msg, /value never seen/);
  assert.doesNotMatch(executeMessage({ name: 'Kb.purgeStale' }, {}), /guard/i);
});

test('a turn says when the gate refused, when commands ran unconfirmed and when it continued from the browser history', () => {
  assert.deepEqual(turnNotes({}), []);
  const html = card(answer({ status: 'answered', pendingAction: null, reason: 'refused', autonomous: true, autoRuns: 2, clientHistory: true }));
  assert.match(html, /gate refused the last proposed action/);
  assert.match(html, /2 commands ran without confirmation/);
  assert.match(html, /history this browser sent back/);
  assert.match(turnNotes({ reason: 'model-output' })[0], /not an answer/);
  assert.match(turnNotes({ abandoned: { step: 3, phase: 'execution', action: 'Dev.gates' } })[0], /outcome is unknown/);
});

test('a turn abandoned by the browser says so', () => {
  assert.match(turnNotes({ reason: 'aborted' })[0] ?? '', /stopped before it finished/);
});

test('the confirmation card says what the gate checked and which observations preceded the proposal', () => {
  const pa = { name: 'Ingest.run', input: { sourceId: 'mes-sop' }, kind: 'command', requiresConfirm: true, desc: 'Re-ingest one source', permission: 'KB_RUN',
    scope: { type: 'LINE', field: 'line', value: 'L1' }, afterObservations: [1, 3] };
  const html = card(answer({ pendingAction: pa }));
  assert.match(html, /Re-ingest one source/);
  assert.match(html, /permission KB_RUN/);
  assert.match(html, /LINE = L1 \(input field line;/);
  assert.match(html, /after reading observations #1, #3/);
  assert.ok(html.indexOf('after reading observations') < html.indexOf('Execute (confirm)'), 'the facts come before the button');
  assert.deepEqual(pendingFacts({ name: 'Kb.purgeStale' }), [], 'nothing to add, nothing shown');
  assert.match(pendingFacts({ name: 'x', permission: 'KB_RUN' })[0], /declared scope-free/);
});

test('a stopped turn closes the server request', async () => {
  const ac = new AbortController();
  let seen;
  const prev = globalThis.fetch;
  globalThis.fetch = async (_u, init) => { seen = init.signal; throw new DOMException('aborted', 'AbortError'); };
  try { await transport.askStream({ request: 'x' }, () => {}, ac.signal).catch(() => {}); } finally { globalThis.fetch = prev; }
  assert.equal(seen, ac.signal);
});

// ── dev requests ──
test('gates are shown per gate as the adapter reports them on the current tree', () => {
  const html = renderToStaticMarkup(createElement(GateRows, { st: { gatesCurrent: false, gates: [{ id: 'test', state: 'pass' }, { id: 'lint', state: 'stale' }, { id: 'types', state: 'not-run' }] } }));
  for (const s of ['pass', 'stale', 'not-run']) assert.match(html, new RegExp(`data-gate="${s}"`));
  assert.match(html, /not all passed on the current tree/);
  assert.match(renderToStaticMarkup(createElement(GateRows, { st: { gatesCurrent: false, gates: [] } })), /none registered/);
});

// ── pipeline ──
test('a cancelled run is shown as cancelled, not as done or failed', () => {
  const counts = { captured: 1, unchanged: 0, extracted: 0, promoted: 0, rejected: 0, stale: 0, failed: 0 };
  const html = renderToStaticMarkup(createElement(Line, { e: { type: 'run-end', run: { runId: 'r', sourceId: 's', startedAt: 'x', status: 'cancelled', counts } } }));
  assert.match(html, /cancelled/);
  assert.match(html, /stopped before every unit was processed/);
  assert.equal(new Set(['done', 'failed', 'cancelled', 'running'].map(runTone)).size, 4);
});

test('an id conflict is set apart from a store error and from a gate refusal', () => {
  assert.equal(rejectClass(['verified-protected', 'verified-foreign:a.md@docs']), 'conflict');
  assert.equal(rejectClass(['id-collision:b.md@other']), 'conflict');
  assert.equal(rejectClass(['store-error:EACCES']), 'error');
  for (const r of [['bad-draft:title'], ['no-tier'], ['tier-not-allowed:x'], ['dangling-link:a/b']]) assert.equal(rejectClass(r), 'refused', r[0]);
  const html = renderToStaticMarkup(createElement(Line, { e: { type: 'reject', id: 'mes/doc/x', unitKey: 'x.md', reasons: ['verified-protected', 'verified-foreign:x.md@old'] } }));
  assert.match(html, /data-reject="conflict"/);
  assert.match(html, /a person must resolve it/);
});

test('the cleanup confirmation says VERIFIED nodes stay', () => {
  assert.match(purgeMessage(3, 2), /VERIFIED nodes are kept/);
  assert.match(purgeMessage(3, 2, 1), /1 of the orphans are VERIFIED and stay/);
});
