/**
 * Behaviour of the Studio's non-visual rules and of the components that carry the gate's verdicts, rendered to
 * static markup (no browser): error messages and the server status line, failure notices for every mutation,
 * deep-link decoding and the screen error boundary, per-claim requiresConfirm, partition hues, confirmations, the theme
 * rule, every state of an agent turn, and the design tokens measured (contrast in both themes, distances between hues).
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
import { hueOf, partitionSlot, partitionToken, PARTITION_HUES } from '../src/lib/partitions.ts';
import { themeFromSearch, initialTheme, applyTheme, THEME_KEY } from '../src/lib/theme.ts';
import { viewObservation, inputValue } from '../src/lib/observation.ts';
import { ACTION_CODES, CLAIM_CODES } from '../src/lib/codes.ts';
import { LanesExplained, turnStatus } from '../src/components/TurnView.tsx';
import { ConfirmCard } from '../src/components/ConfirmCard.tsx';
import { VerdictBadge } from '../src/components/Verdict.tsx';
import { GradeGlyph, GRADES } from '../src/components/Grade.tsx';
import { Button } from '../src/components/Button.tsx';
import { api, nodePath, asNode } from '../src/lib/api.ts';
import { transport, turnOptions } from '../src/lib/useAgentTurns.ts';
import { TurnView } from '../src/screens/Agent.tsx';
import { GateRows } from '../src/screens/Dev.tsx';
import { Line, CandidateRow } from '../src/screens/Pipeline.tsx';
import { tickState, inheritItems } from '../src/lib/inherit.ts';
import { readFileSync } from 'node:fs';
import { turnNotes, pendingFacts, pendingRows } from '../src/components/GuardNotice.tsx';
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
test('a partition takes the hue of its place in the server order, never of its name', () => {
  const all = ['actiongate', 'mes', 'docs', 'ops', 'a', 'b', 'c'];
  assert.equal(PARTITION_HUES, 6);
  assert.deepEqual(all.map((d) => hueOf(all, d)), ['var(--p-1)', 'var(--p-2)', 'var(--p-3)', 'var(--p-4)', 'var(--p-5)', 'var(--p-6)', 'var(--p-1)'], 'a seventh partition starts again at the first hue');
  assert.equal(hueOf(['mes', 'actiongate'], 'mes'), 'var(--p-1)', 'the same name in another place takes another hue');
  assert.equal(hueOf(all, 'gone'), 'var(--text-3)', 'a partition the server did not list is drawn neutral');
  assert.equal(partitionSlot(-1), 0);
  assert.equal(partitionToken(7), '--p-2');
});

// ── design tokens, measured ──
const TOKENS = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const block = (css, open) => { const i = css.indexOf(open); assert.ok(i >= 0, open); return css.slice(i + open.length, css.indexOf('}', i)); };
const vars = (text) => Object.fromEntries([...text.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9A-Fa-f]{6})\b/g)].map((m) => [m[1], m[2].toUpperCase()]));
const LIGHT = vars(block(TOKENS, ':root{'));
const DARK_EXPLICIT = vars(block(TOKENS, ':root[data-theme="dark"]{'));
const DARK_SYSTEM = vars(block(TOKENS, ':root:not([data-theme="light"]){'));
const DARK = { ...LIGHT, ...DARK_EXPLICIT };
const lin = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const lum = (hex) => { const [r, g, b] = lin(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('the dark tokens are the same for a dark system and for an explicit dark choice, and light wins over a dark system', () => {
  assert.deepEqual(DARK_SYSTEM, DARK_EXPLICIT);
  assert.match(TOKENS, /@media \(prefers-color-scheme: dark\)\{\s*:root:not\(\[data-theme="light"\]\)\{/);
  assert.ok(Object.keys(DARK_EXPLICIT).length >= 40);
});

// Every pair a component really draws: [foreground, ground, minimum]. 4.5 for text, 3 for large type, frames, marks and control borders.
const PAIRS = [
  // text
  ['--text', '--bg', 4.5], ['--text', '--surface', 4.5], ['--text', '--raised', 4.5], ['--text', '--sunk', 4.5], ['--text', '--field', 4.5], ['--text', '--canvas', 4.5],
  ['--text', '--person-wash', 4.5], ['--text', '--refuse-wash', 4.5],
  ['--text-2', '--bg', 4.5], ['--text-2', '--surface', 4.5], ['--text-2', '--raised', 4.5], ['--text-2', '--person-wash', 4.5],
  ['--text-3', '--bg', 4.5], ['--text-3', '--surface', 4.5], ['--text-3', '--raised', 4.5], ['--text-3', '--field', 4.5],
  // the ink block: primary button, current screen, pressed toggle
  ['--on-ink', '--ink', 4.5], ['--on-ink', '--ink-hover', 4.5], ['--on-ink', '--ink-active', 4.5],
  // the gate
  ['--on-gate', '--gate', 4.5], ['--on-gate-2', '--gate', 4.5], ['--on-gate-3', '--gate', 4.5], ['--on-gate-head', '--gate-head', 4.5],
  ['--gate-person', '--gate', 4.5], ['--gate-refuse', '--gate', 4.5], ['--on-refuse', '--refuse', 4.5],
  // a person: orange is a fill that carries dark text; frames and small text take the darker steps
  ['--on-person', '--person', 4.5], ['--on-person', '--person-hover', 4.5],
  ['--person-text', '--surface', 4.5], ['--person-text', '--bg', 4.5], ['--person-text', '--person-wash', 4.5], ['--person-text', '--raised', 4.5],
  ['--person-line', '--surface', 3], ['--person-line', '--bg', 3], ['--person-line', '--person-wash', 3], ['--person-line', '--canvas', 3],
  // a refusal or a failure
  ['--refuse-text', '--surface', 4.5], ['--refuse-text', '--bg', 4.5], ['--refuse-text', '--refuse-wash', 4.5], ['--refuse-text', '--raised', 4.5],
  ['--refuse-line', '--surface', 3], ['--refuse-line', '--bg', 3], ['--refuse-line', '--refuse-wash', 3],
  // control borders, wires, focus ring
  ['--ctl', '--surface', 3], ['--ctl', '--bg', 3], ['--ctl', '--field', 3], ['--ctl', '--raised', 3],
  ['--wire', '--surface', 3], ['--wire', '--canvas', 3],
  // grade marks and partition squares
  ['--g-verified', '--surface', 3], ['--g-dictionary', '--surface', 3], ['--g-inferred', '--surface', 3], ['--g-draft', '--surface', 3],
  ['--g-verified', '--canvas', 3], ['--g-dictionary', '--canvas', 3], ['--g-inferred', '--canvas', 3], ['--g-draft', '--canvas', 3],
  ...[1, 2, 3, 4, 5, 6].flatMap((i) => ['--canvas', '--surface', '--raised', '--bg'].map((g) => [`--p-${i}`, g, 3])),
];
test('contrast, measured from the tokens in both themes: 4.5:1 for text, 3:1 for frames, marks and control borders', () => {
  const low = [];
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    for (const [fg, bg, min] of PAIRS) {
      assert.ok(t[fg] && t[bg], `${fg} or ${bg} is not a colour token`);
      const r = contrast(t[fg], t[bg]);
      if (r < min) low.push(`${name}: ${fg} on ${bg} = ${r.toFixed(2)} (needs ${min})`);
    }
  }
  assert.deepEqual(low, []);
  // raw orange is never text on a light surface: it stays under 3:1 there, which is why --person-line and --person-text exist
  assert.ok(contrast(LIGHT['--person'], LIGHT['--surface']) < 3);
});

// OKLab distance (x100), in normal vision and under simulated protanopia and deuteranopia (Machado et al. 2009, severity 1)
const oklab = ([r, g, b]) => { const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b); return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; };
const CVD = { protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]], deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]] };
const seen = (hex, kind) => (kind ? CVD[kind].map((row) => Math.max(0, Math.min(1, row[0] * lin(hex)[0] + row[1] * lin(hex)[1] + row[2] * lin(hex)[2]))) : lin(hex));
const dE = (a, b, kind) => { const x = oklab(seen(a, kind)), y = oklab(seen(b, kind)); return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
test('the two added partition hues stay apart from every other hue and from the person and refusal colours, in both themes', () => {
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    const hues = [1, 2, 3, 4, 5, 6].map((i) => t[`--p-${i}`]);
    for (const i of [4, 5]) {
      for (let j = 0; j < 6; j++) {
        if (j === i) continue;
        assert.ok(dE(hues[i], hues[j]) >= 15, `${name}: --p-${i + 1} and --p-${j + 1} are ${dE(hues[i], hues[j]).toFixed(1)} apart`);
        assert.ok(Math.min(dE(hues[i], hues[j], 'protan'), dE(hues[i], hues[j], 'deutan')) >= 6, `${name}: --p-${i + 1} and --p-${j + 1} under colour-vision deficiency`);
      }
      for (const r of ['--person', '--person-line', '--person-text', '--refuse', '--refuse-line', '--refuse-text']) assert.ok(dE(hues[i], t[r]) >= 20, `${name}: --p-${i + 1} is ${dE(hues[i], t[r]).toFixed(1)} from ${r}`);
    }
    // the first four are the concept's own: none of the six is closer to another than the closest pair it accepted (13.7)
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) assert.ok(dE(hues[i], hues[j]) >= 13.5, `${name}: --p-${i + 1} and --p-${j + 1}`);
  }
});

// ── theme ──
test('the theme: the address pins it, else the stored choice, else the system; only light and dark are values', () => {
  assert.equal(THEME_KEY, 'studio.theme');
  assert.equal(themeFromSearch('?theme=dark'), 'dark');
  assert.equal(themeFromSearch('?a=1&theme=light'), 'light');
  assert.equal(themeFromSearch('?theme=auto'), null);
  assert.equal(themeFromSearch('?theme=javascript:alert(1)'), null);
  assert.equal(themeFromSearch(''), null);
  assert.equal(initialTheme('?theme=light', 'dark'), 'light', 'the address wins over the stored choice');
  assert.equal(initialTheme('', 'dark'), 'dark');
  assert.equal(initialTheme('', null), 'auto');
  assert.equal(initialTheme('', 'solarized'), 'auto', 'a stored value that is not a theme is ignored');
  const root = { attrs: {}, setAttribute(n, v) { this.attrs[n] = v; }, removeAttribute(n) { delete this.attrs[n]; } };
  applyTheme('dark', root); assert.deepEqual(root.attrs, { 'data-theme': 'dark' });
  applyTheme('auto', root); assert.deepEqual(root.attrs, {}, 'Auto removes the attribute: the tokens follow the system');
});

// ── confirmations ──
// ── promotion is bound to the node the reviewer saw ──
const shown = { id: 'mes/rule/R-1', title: 'Hold on NG', grade: 'INFERRED', tier: 'rule', type: 'rule', fingerprint: 'a'.repeat(64), provenance: { sourceId: 'docs', unitKey: 'a.md', method: 'llm' } };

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
  assert.ok(html.indexOf('data-guard') > 0 && html.indexOf('data-guard') < html.indexOf('>Confirm and run<'), 'the verdict comes before the button');
  assert.doesNotMatch(card(answer({ pendingAction: { name: 'Kb.purgeStale', kind: 'command', requiresConfirm: true } })), /data-guard/, 'no verdict, no notice');
  assert.match(card(answer(), { executing: true }), /disabled=""[^>]*>Confirm and run/, 'no second click while an execution is in flight');
});

test('the card is the only place a command is confirmed: the hook is given nothing to ask with', () => {
  // the headless hook asks before executing only when its host passes `confirm`; the Studio passes none, so the guard's
  // verdict is read where the decision is taken, on the card, above its button (the test before this one)
  assert.equal(turnOptions('m', {}, () => {}).confirm, undefined);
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
  assert.ok(html.indexOf('after reading observations') < html.indexOf('>Confirm and run<'), 'the facts come before the button');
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

// ── an agent turn, state by state ──
const st = (n, action, extra = {}) => ({ step: n, proposal: { claims: 0, action }, answer: null, dropped: [], retrieved: [], ms: 5, ...extra });
const obsOk = (n, name, kind = 'query', extra = {}) => ({ step: n, name, kind, ok: true, summary: JSON.stringify({ total: 13, stale: 0 }), ...extra });
const done = (status, trace, extra = {}) => answer({ status, pendingAction: null, trace, history: trace.filter((x) => x.observation).map((x) => x.observation), ...extra });
const view = (out, extra = {}, props = {}) => renderToStaticMarkup(createElement(TurnView, { t: turn(out, extra), onText: () => {}, onExec: () => {}, onResume: () => {}, busy: false, ...props }));
const query = (n) => st(n, { name: 'Kb.stats', kind: 'query', input: { domain: 'mes' }, permission: 'kb:read' }, { observation: obsOk(n, 'Kb.stats') });

test('a query passes the person: allowed on the gate with the permission that was checked, its result in the host lane', () => {
  const html = view(done('answered', [query(1)]));
  assert.match(html, /data-person="none"/, 'the person lane is not lit: no command reached a person');
  assert.match(html, /data-v="allow"/);
  assert.match(html, /Allowed/);
  assert.match(html, /kb:read/);
  assert.match(html, /No person needed/);
  assert.match(html, /obs:1/);
  assert.match(html, /2 fields/);
  assert.doesNotMatch(html, /class="row step enter"/, 'a finished turn opens settled: no entrance is replayed');
  assert.doesNotMatch(html, /catalogue|checked again/i, 'nothing is drawn for checks the trace does not report');
});

test('a refusal is red on the gate, never without its reason code, and nothing is drawn behind it', () => {
  const refused = (n, code) => st(n, { name: 'Kb.purgeStale', kind: 'command', input: { domain: 'mes' }, rejected: true, ...(code ? { code } : {}), permission: 'kb:purge', reason: 'permission denied: kb:purge (not something this user may do)' },
    { observation: { step: n, name: 'Kb.purgeStale', ok: false, rejected: true, ...(code ? { code } : {}), summary: 'gate refused: permission denied: kb:purge (not something this user may do)' } });
  const html = view(done('rejected', [refused(1, 'DENIED'), refused(2, 'DENIED')], { reason: 'refused', error: 'gate refused 2 times in a row' }));
  assert.equal((html.match(/data-v="refuse"/g) || []).length, 2);
  assert.equal((html.match(/class="vd vd-refuse"/g) || []).length, 2);
  assert.equal((html.match(/class="vd-code">DENIED</g) || []).length, 2, 'each refusal carries its code');
  assert.match(html, /gate refused: permission denied: kb:purge/);
  assert.match(html, /No card · nothing ran/);
  assert.match(html, /Rejected/);
  assert.match(html, /gate refused 2 times in a row/);
  assert.match(html, /data-person="none"/);
  assert.doesNotMatch(html, /class="cc/, 'no card for a refused command');
  assert.match(view(done('answered', [refused(1)], { reason: 'refused' })), /NO CODE GIVEN/, 'a refusal that arrives without a code says so instead of showing a bare red badge');
  assert.match(renderToStaticMarkup(createElement(VerdictBadge, { verdict: 'refused' })), /NO CODE GIVEN/);
  for (const c of ['UNKNOWN_HANDLER', 'HANDLER_INVALID', 'INPUT_INVALID', 'SCOPE_PDP_OFF', 'SCOPE_INPUT_MISSING', 'DENIED', 'GUARD']) assert.ok(ACTION_CODES[c], c);
});

test('a command stops at the card and lights the person lane; executing, executed, failed and dismissed are told apart', () => {
  const cmd = st(2, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'mes-sop' }, permission: 'kb:run' });
  const pa = { name: 'Ingest.run', input: { sourceId: 'mes-sop' }, kind: 'command', requiresConfirm: true, desc: 'Run (ingest) one source', permission: 'kb:run', afterObservations: [1] };
  const pending = done('needs-confirm', [query(1), cmd], { pendingAction: pa });
  const text = JSON.stringify(pa.input);
  const waiting = view(pending, { actionText: text }, { onDismiss: () => {}, operator: 'op' });
  assert.match(waiting, /data-person="lit"/);
  assert.match(waiting, /data-state="pending"/);
  assert.match(waiting, /Needs confirm/);
  assert.match(waiting, /class="st st-wait"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Needs confirm</, 'the pill carries the verdict\'s own name');
  assert.match(waiting, /Nothing has run yet/);
  assert.match(waiting, /<dt>sourceId<\/dt><dd[^>]*>&quot;mes-sop&quot;/, 'the card shows the input that will be sent');
  assert.match(waiting, /<dt>Proposed<\/dt><dd>by the model, after reading observations #1/, 'the card says the model proposed it, and after reading what');
  assert.match(waiting, /<dt>Asked<\/dt><dd>“clean up”/, 'the card carries the person\'s own request');
  assert.match(waiting, />Dismiss</);
  assert.doesNotMatch(view(pending, { actionText: text }), />Dismiss</, 'no Dismiss where the host gave no handler for it');
  assert.match(view(pending, { actionText: 'not json' }), /not a JSON object[\s\S]*disabled=""[^>]*>Confirm and run/, 'an input that is not a JSON object cannot be confirmed');
  assert.match(view(pending, { actionText: text, executing: true }), /data-state="running"[\s\S]*Executing/);
  assert.match(view(pending, { actionText: text, execErr: 'INVALID_JSON' }), /nothing was sent/);
  const dismissed = view(pending, { actionText: text, meta: { dismissed: true } }, { onDismiss: () => {} });
  assert.match(dismissed, /data-state="dismissed"/);
  assert.match(dismissed, /disabled=""[^>]*>Confirm and run/);
  assert.match(dismissed, /Nothing ran/);
  // the execution is recorded on the turn before the resumed result merges it into the trace
  const ran = { step: 2, name: 'Ingest.run', input: { sourceId: 'mes-sop' }, kind: 'command', ok: true, summary: JSON.stringify({ runId: 'run-3', status: 'running' }) };
  const executed = view(pending, { actionText: text, execObs: ran, exec: { success: true } }, { operator: 'op' });
  assert.match(executed, /data-state="confirmed"/);
  assert.match(executed, /class="seal"[\s\S]*Confirmed[\s\S]*op/);
  assert.match(executed, /Executed[\s\S]*obs:2/);
  assert.doesNotMatch(executed, />Confirm and run</, 'a card that ran offers no second execution');
  // after the merge: the pending action is gone, the step carries the observation
  const merged = view(done('answered', [query(1), { ...cmd, observation: ran }, st(3, null)]), {}, { operator: 'op' });
  assert.match(merged, /data-state="confirmed"/);
  assert.match(merged, /permission kb:run/);
  assert.doesNotMatch(merged, /scope-free/, 'what the step did not record is not claimed');
  const failed = view(done('answered', [{ ...cmd, observation: { ...ran, ok: false, code: 'DENIED', summary: 'execution failed DENIED: permission denied' } }, st(3, null)]));
  assert.match(failed, /data-state="failed"/);
  assert.match(failed, /Execution failed/);
  assert.match(failed, /DENIED/);
});

test('the claims of an answer: accepted, kept for a human check, dropped with its code; the server mark on a continued turn is shown', () => {
  const kept = { text: 'The mes partition holds 13 nodes.', evidence: 'observation #1', cites: ['obs:1'] };
  const unsure = { text: 'A clean-up would be safe.', evidence: 'observation #1', cites: ['obs:1'], requiresConfirm: true, note: 'no number or identifier to check against the observation' };
  const gone = { text: 'They carry 1800 links.', reason: 'OBS_MISMATCH:1800', code: 'OBS_MISMATCH', detail: '1800', cites: ['obs:1'] };
  const final = st(2, null, { proposal: { claims: 3, action: null }, answer: [kept, unsure], dropped: [gone] });
  const html = view(done('answered', [query(1), final], { answer: [kept, unsure], answerRequiresConfirm: true, droppedClaims: [gone] }));
  assert.equal((html.match(/data-claim="checked"/g) || []).length, 1);
  assert.equal((html.match(/data-claim="needs-human-check"/g) || []).length, 1);
  assert.equal((html.match(/data-claim="dropped"/g) || []).length, 1);
  assert.match(html, /Accepted/);
  assert.match(html, /Kept · unchecked/);
  assert.match(html, /class="vd vd-drop"[\s\S]*OBS_MISMATCH/);
  assert.match(html, /OBS_MISMATCH:1800/);
  assert.match(html, /not shown as an answer/);
  assert.match(html, /Final answer · 3 claims/);
  assert.match(html, /1 accepted · 1 dropped · <span class="p">1 of 2 need a human check/);
  for (const c of ['UNGROUNDED', 'OBS_MISMATCH', 'OBS_NOT_FOUND', 'OBS_FAILED', 'OBS_REFUSED', 'FABRICATED', 'UNVERIFIED', 'TIER_DENIED', 'MISMATCH']) assert.ok(CLAIM_CODES[c], c);
  // a turn that continued from browser-held history: the server marks the result's claims, not the trace's copy
  const marked = [{ ...kept, requiresConfirm: true, note: 'grounded on client-supplied history (no server record)' }];
  const cont = view(done('answered', [query(1), st(2, null, { proposal: { claims: 1, action: null }, answer: [kept] })], { answer: marked, answerRequiresConfirm: true, clientHistory: true }));
  assert.match(cont, /data-claim="needs-human-check"/);
  assert.match(cont, /grounded on client-supplied history/);
  assert.doesNotMatch(cont, /data-claim="checked"/);
  // claims a step made on its way are folded once the turn moved on; the last step's are always open
  const early = st(1, { name: 'Kb.stats', kind: 'query', input: {}, permission: 'kb:read' }, { observation: obsOk(1, 'Kb.stats'), answer: [{ text: 'Looking it up first.', evidence: '' }] });
  const folded = view(done('answered', [early, final], { answer: [kept, unsure], answerRequiresConfirm: true, droppedClaims: [gone] }));
  assert.match(folded, /Said along the way · 1 claim/);
  assert.doesNotMatch(folded, /Looking it up first\./);
  assert.match(folded, /aria-expanded="false"[^>]*>show</);
});

test('a turn that is streaming, failed, out of budget or unreadable says so', () => {
  const streaming = view(undefined, { running: true, live: [query(1)] });
  assert.match(streaming, /class="row step enter"/, 'a streamed step rises into place');
  assert.match(streaming, /step 2 · the model is proposing/);
  assert.match(streaming, /Running/);
  const errored = view(undefined, { error: 'HTTP 500 — the model provider did not answer' });
  assert.match(errored, /class="st st-err"[^>]*>Error/);
  assert.match(errored, /role="alert"[\s\S]*Turn failed[\s\S]*HTTP 500/);
  const budget = view(done('budget', [query(1)], { reason: 'steps', error: 'step budget exceeded (1)' }));
  assert.match(budget, /Budget exceeded/);
  assert.match(budget, /data-turn-end[^>]*>step budget exceeded \(1\)/);
  assert.doesNotMatch(budget, /stopped by the step budget/, 'the reason is written once, in the server\'s own words');
  const unreadable = view(done('answered', [st(1, null, { proposal: { claims: 0, action: null, meta: { format: 'failed', note: 'cut off at the token limit' } } })], { reason: 'model-output' }));
  assert.match(unreadable, /could not be read as a proposal: cut off at the token limit/);
  assert.match(unreadable, /Nothing to judge/);
  assert.match(unreadable, /No answer · unreadable response/);
  const auto = st(1, { name: 'Dev.write', kind: 'command', input: { path: 'a.md' }, permission: 'dev:write' }, { auto: true, observation: obsOk(1, 'Dev.write', 'command', { auto: true }) });
  const ranAuto = view(done('answered', [auto], { autonomous: true, autoRuns: 1 }));
  assert.match(ranAuto, /Ran without a person/);
  assert.match(ranAuto, /sandboxed · no person asked/);
  assert.match(ranAuto, /data-person="none"/);
  assert.doesNotMatch(ranAuto, /class="cc/);
  assert.equal(turnStatus(turn(done('needs-confirm', [], { pendingAction: { name: 'X', kind: 'command', requiresConfirm: true } })), false).tone, 'wait');
  assert.equal(turnStatus(turn(done('answered', [], { reason: 'refused' })), false).tone, 'refuse');
});

test('nothing asked yet: the lanes explain themselves, and no person is lit', () => {
  const html = renderToStaticMarkup(createElement(LanesExplained, { actions: 19 }));
  assert.match(html, /data-person="none"/);
  for (const s of ['The model <b>proposes</b>', 'The gate <b>decides</b>', 'A person <b>confirms</b>', 'then the host runs it', '19 actions', 'Code, not a model']) assert.ok(html.includes(s), s);
});

// ── shared components ──
test('the confirmation card: one state at a time, the seal only once a person decided', () => {
  const card = (props) => renderToStaticMarkup(createElement(ConfirmCard, { name: 'Kb.purgeStale', inputText: '{"domain":"mes"}', ...props }));
  assert.match(card({ state: 'pending', onConfirm: () => {} }), /Waits for a person/);
  assert.doesNotMatch(card({ state: 'pending' }), /class="seal"/);
  assert.match(card({ state: 'confirmed', who: 'op' }), /class="seal"/);
  assert.match(card({ state: 'failed', error: 'execution failed DENIED: no' }), /role="alert">execution failed DENIED: no/);
  assert.match(card({ state: 'pending', scopeField: 'domain' }), /class="scope"/);
  assert.match(card({ state: 'pending', busy: true }), /disabled=""[^>]*>Confirm and run/, 'no confirmation while another operation is in flight');
});

test('grades are told apart by form, and every mark has a name', () => {
  const marks = GRADES.map((g) => renderToStaticMarkup(createElement(GradeGlyph, { grade: g })));
  assert.equal(new Set(marks.map((m) => m.replace(/var\(--g-[a-z]+\)/g, 'C').replace(/aria-label="[^"]*"|<title>[^<]*<\/title>/g, ''))).size, 4, 'four forms, whatever the colour');
  for (const [i, g] of GRADES.entries()) assert.match(marks[i], new RegExp(`role="img" aria-label="${g}`));
});

test('a button says what it is: pressed, loading and disabled are states, not looks', () => {
  const b = (props, label = 'Run') => renderToStaticMarkup(createElement(Button, props, label));
  assert.match(b({ variant: 'primary' }), /^<button type="button" class="btn btn-primary">Run<\/button>$/);
  assert.match(b({ pressed: true }), /aria-pressed="true"/);
  assert.match(b({ loading: true }), /disabled=""[^>]*aria-busy="true"[^>]*class="btn btn-secondary is-loading"><span class="spin"/);
  assert.match(b({ variant: 'decide', size: 'sm' }), /class="btn btn-decide btn-sm"/);
});

test('an observation is laid out from what the server wrote, and never more', () => {
  const o = viewObservation(JSON.stringify({ total: 13, byGrade: { DICTIONARY: 13 }, stale: 0, a: [1, 2], b: 1, c: 2 }));
  assert.equal(o.shape, 'object');
  assert.equal(o.size, '6 fields');
  assert.deepEqual(o.rows.slice(0, 2), [['total', '13'], ['byGrade.DICTIONARY', '13']]);
  assert.equal(o.rows.length + o.more, 6);
  const rows = viewObservation(JSON.stringify([{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }, { id: 'd', n: 4 }]));
  assert.deepEqual([rows.shape, rows.size, rows.head, rows.more], ['array', '4 rows', ['id', 'n'], 1]);
  assert.equal(viewObservation('{"total":13, …[truncated]').shape, 'text', 'a result the server cut is shown as text, not parsed by guessing');
  assert.equal(viewObservation('gate refused: no').text, 'gate refused: no');
  assert.equal(inputValue('x'.repeat(300)).text.length, 120);
  assert.deepEqual(pendingRows({ permission: 'KB_RUN' }).map((r) => r.label), ['Checked']);
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The Nodes, Query and Dev screens: the rules behind them (lib/review.ts, lib/cite.ts, lib/devflow.ts), the windowed
// list, and the components that carry a person's decision, rendered to static markup.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
const { NO_FILTER, PAGE, nodeRequests, mergePages, knownTotal, pendingCount, queueCount, activeFilters, rowWaits, emptyReason, standingOf, waitsForPerson, actionsOf, snapshotOf, snapshotOutdated, historyOf, EFFECTS, reasonOk, promoteRequest } = await import('../src/lib/review.ts');
const { citeVerdict, citeCount, markTokens, tiersOrNone, citeGloss } = await import('../src/lib/cite.ts');
const { devSteps, gateVerdict, waitingStep, stepOfAction, listProgress, requestStatus, STEP_ORDER, STEP_RULE } = await import('../src/lib/devflow.ts');
const { windowOf } = await import('../src/components/VirtualList.tsx');
const { DecisionCard } = await import('../src/components/DecisionCard.tsx');
const { GradeGate, NodeRow } = await import('../src/screens/Nodes.tsx');
const { CiteBadge, HitRow } = await import('../src/screens/Query.tsx');
const { RequestSteps, StepsExplained } = await import('../src/screens/Dev.tsx');

// ── nodes: the list ──
const sum = (id, grade = 'DICTIONARY', extra = {}) => ({ id, type: 'doc', title: id, grade, tier: 'tenant', stale: false, links: 0, source: 's', domain: 'mes', updatedAt: 'x', ...extra });
const STATS = { total: 11000, byGrade: { DICTIONARY: 9800, VERIFIED: 640, INFERRED: 310, DRAFT: 250 }, byTier: { framework: 4200, tenant: 6800 }, byType: { rule: 900, doc: 10100 }, byDomain: { a: 11000 }, stale: 37, reverify: 6, rejected: 18, links: 1 };

test('a filter becomes the requests the server can answer: one grade per request, one row more than shown', () => {
  assert.deepEqual(nodeRequests(NO_FILTER, {}, PAGE), [{ limit: String(PAGE + 1) }]);
  assert.deepEqual(nodeRequests({ ...NO_FILTER, grade: 'DRAFT', type: 'rule', tier: 'tenant', q: '  hold  ' }, { domain: 'mes' }, 500), [{ domain: 'mes', limit: '501', q: 'hold', type: 'rule', tier: 'tenant', grade: 'DRAFT' }]);
  // the review queue is INFERRED and DRAFT nobody rejected: two requests, because the route filters one grade
  assert.deepEqual(nodeRequests({ ...NO_FILTER, queue: 'pending' }, {}, 500).map((r) => [r.grade, r.review]), [['INFERRED', 'open'], ['DRAFT', 'open']]);
  assert.deepEqual(nodeRequests({ ...NO_FILTER, queue: 'pending', grade: 'DRAFT' }, {}, 500).map((r) => r.grade), ['DRAFT']);
  assert.deepEqual(nodeRequests({ ...NO_FILTER, queue: 'pending', grade: 'DICTIONARY' }, {}, 500), [], 'a grade that is never reviewed asks nothing');
  assert.equal(nodeRequests({ ...NO_FILTER, queue: 'reverify' }, {}, 500)[0].reverify, 'true');
  assert.equal(nodeRequests({ ...NO_FILTER, queue: 'rejected' }, {}, 500)[0].review, 'rejected');
  assert.equal(nodeRequests({ ...NO_FILTER, queue: 'stale', grade: 'DRAFT' }, {}, 500)[0].stale, 'true');
});

test('merged answers stop where the first cut answer stops, so no row is silently missing', () => {
  const ids = (xs) => xs.map((n) => n.id);
  assert.deepEqual(mergePages([[sum('a'), sum('b'), sum('c')]], 2), { rows: [sum('a'), sum('b')], more: true }, 'one answer: the extra row only says more exist');
  assert.equal(mergePages([[sum('a'), sum('b')]], 2).more, false);
  // INFERRED was cut after 'c' (it had a fourth row); DRAFT is complete. Rows after 'c' are not shown: an INFERRED row may be missing there
  const inferred = [sum('a', 'INFERRED'), sum('b', 'INFERRED'), sum('c', 'INFERRED'), sum('x', 'INFERRED')];
  const draft = [sum('a1', 'DRAFT'), sum('d', 'DRAFT'), sum('z', 'DRAFT')];
  const m = mergePages([inferred, draft], 3);
  assert.deepEqual(ids(m.rows), ['a', 'a1', 'b', 'c']);
  assert.equal(m.more, true);
  const whole = mergePages([[sum('b', 'INFERRED')], [sum('a', 'DRAFT'), sum('c', 'DRAFT')]], 3);
  assert.deepEqual([ids(whole.rows), whole.more], [['a', 'b', 'c'], false]);
});

test('a total is shown only where the server counts it', () => {
  assert.equal(knownTotal(NO_FILTER, STATS), 11000);
  assert.equal(knownTotal({ ...NO_FILTER, grade: 'DRAFT' }, STATS), 250);
  assert.equal(knownTotal({ ...NO_FILTER, type: 'rule' }, STATS), 900);
  assert.equal(knownTotal({ ...NO_FILTER, tier: 'framework' }, STATS), 4200);
  assert.equal(knownTotal({ ...NO_FILTER, queue: 'pending' }, STATS), 310 + 250 - 18);
  assert.equal(knownTotal({ ...NO_FILTER, queue: 'stale' }, STATS), 37);
  assert.equal(knownTotal({ ...NO_FILTER, grade: 'DRAFT', type: 'rule' }, STATS), null, 'two filters at once are counted by no endpoint');
  assert.equal(knownTotal({ ...NO_FILTER, q: 'hold' }, STATS), null, 'neither is a search');
  assert.equal(knownTotal({ ...NO_FILTER, queue: 'rejected' }, STATS), null);
  assert.equal(knownTotal(NO_FILTER, undefined), null);
  assert.equal(pendingCount(STATS), 542);
  assert.equal(pendingCount({ byGrade: { DRAFT: 1 }, rejected: 3 }), 0, 'never negative');
  assert.deepEqual(['all', 'pending', 'reverify', 'rejected', 'stale'].map((q) => queueCount(q, STATS)), [11000, 542, 6, 18, 37]);
  assert.equal(queueCount('all', undefined), undefined, 'no count before the server answered');
});

test('the active filters are named, a row that waits for a person is told from the summary, and an empty list says why', () => {
  assert.deepEqual(activeFilters(NO_FILTER), []);
  assert.deepEqual(activeFilters({ queue: 'pending', grade: 'DRAFT', type: '', tier: 'tenant', q: ' hold ' }).map((x) => `${x.label}:${x.value}`), ['queue:Pending review', 'grade:DRAFT', 'tier:tenant', 'search:hold']);
  assert.equal(rowWaits(sum('a', 'DRAFT'), 'all'), 'pending');
  assert.equal(rowWaits(sum('a', 'INFERRED', { rejected: true }), 'all'), null, 'a rejected draft waits for nobody');
  assert.equal(rowWaits(sum('a', 'DICTIONARY'), 'all'), null);
  assert.equal(rowWaits(sum('a', 'DICTIONARY'), 'reverify'), 'reverify', 'every row of the verify-again queue waits');
  assert.equal(rowWaits(sum('a', 'DICTIONARY'), 'all', new Set(['a'])), 'reverify', 'and so does that node in any other list, once the mark is known');
  assert.match(emptyReason({ ...NO_FILTER, queue: 'pending' }).title, /Nothing is pending review/);
  assert.match(emptyReason({ ...NO_FILTER, queue: 'pending', grade: 'VERIFIED' }).text, /INFERRED and DRAFT nodes only/);
  assert.match(emptyReason({ ...NO_FILTER, q: 'zzz' }).title, /No node matches/);
  assert.match(emptyReason(NO_FILTER).text, /Pipeline/);
});

test('the list draws only the rows in view, whatever its length', () => {
  assert.deepEqual(windowOf(0, 480, 48, 11000, 6), { first: 0, last: 15 });
  assert.deepEqual(windowOf(48 * 5000, 480, 48, 11000, 6), { first: 4994, last: 5015 });
  assert.deepEqual(windowOf(48 * 10990, 480, 48, 11000, 6), { first: 10984, last: 10999 }, 'never past the last row');
  assert.deepEqual(windowOf(0, 480, 48, 0, 6), { first: 0, last: -1 }, 'an empty list draws nothing');
  const w = windowOf(123456, 700, 48, 11000, 6);
  assert.ok(w.last - w.first + 1 <= Math.ceil(700 / 48) + 1 + 12, 'the number of rows drawn depends on the height of the view only');
});

// ── nodes: one node, and the decision ──
const detail = (extra = {}) => ({ id: 'mes/rule/R-1', type: 'rule', title: 'Hold on NG', body: 'A lot is put on HOLD.', grade: 'DRAFT', tier: 'tenant', stale: false, domain: 'mes', path: 'mes/rule/R-1.md', fingerprint: 'a'.repeat(64),
  provenance: { sourceId: 'docs', unitKey: 'a.md', method: 'llm', fingerprint: 'f'.repeat(64), capturedAt: '2026-01-02T03:00:00Z', evidence: 'model x' }, links: [], backlinks: [], updatedAt: '2026-01-02T03:00:01Z', meta: {}, ...extra });
const verified = (extra = {}) => detail({ grade: 'VERIFIED', verifiedBy: 'kim', verifiedAt: '2026-01-03T04:00:00Z', updatedAt: '2026-01-03T04:00:00Z', meta: { verifiedFrom: { grade: 'DRAFT', method: 'llm' } }, provenance: { sourceId: 'docs', unitKey: 'a.md', method: 'human', capturedAt: '2026-01-02T03:00:00Z', evidence: 'verified by kim (was DRAFT)' }, ...extra });

test('where a node stands for a person is read from the node, and so is what a person may do with it', () => {
  assert.deepEqual(standingOf(detail()), { kind: 'pending' });
  assert.equal(waitsForPerson(standingOf(detail())), true);
  assert.deepEqual(actionsOf(detail()), { promote: true, reject: true, unreject: false, withdraw: false });
  const dict = detail({ grade: 'DICTIONARY' });
  assert.deepEqual(standingOf(dict), { kind: 'open' });
  assert.equal(waitsForPerson(standingOf(dict)), false, 'a parsed node waits for nobody');
  assert.deepEqual(actionsOf(dict), { promote: true, reject: false, unreject: false, withdraw: false }, 'the server reviews INFERRED and DRAFT only: no Reject on a DICTIONARY node');
  const again = detail({ grade: 'DICTIONARY', meta: { reverify: { previousVerifiedBy: 'kim', previousVerifiedAt: '2026-01-03T04:00:00Z' } } });
  assert.deepEqual(standingOf(again), { kind: 'reverify', previousBy: 'kim', previousAt: '2026-01-03T04:00:00Z' });
  assert.equal(waitsForPerson(standingOf(again)), true);
  const rejected = detail({ meta: { review: { status: 'rejected', by: 'lee', at: '2026-01-04T00:00:00Z', note: 'a guess' } } });
  assert.deepEqual(standingOf(rejected), { kind: 'rejected', by: 'lee', at: '2026-01-04T00:00:00Z', note: 'a guess' });
  assert.deepEqual(actionsOf(rejected), { promote: true, reject: false, unreject: true, withdraw: false });
  assert.deepEqual(standingOf(detail({ stale: true })), { kind: 'stale' });
  assert.deepEqual(actionsOf(detail({ stale: true })), { promote: false, reject: false, unreject: false, withdraw: false }, 'a stale node cannot be promoted');
  assert.deepEqual(standingOf(verified()), { kind: 'verified', by: 'kim', at: '2026-01-03T04:00:00Z', was: 'DRAFT', method: 'llm', canWithdraw: true });
  assert.equal(actionsOf(verified({ meta: {} })).withdraw, false, 'written VERIFIED by hand: nothing to return it to');
  assert.equal(reasonOk(' x '), false);
  assert.equal(reasonOk('wrong rule'), true);
});

test('a decision is bound to the node as shown when it was opened', () => {
  const n = detail();
  const snap = snapshotOf(n);
  assert.deepEqual(snap, { id: 'mes/rule/R-1', title: 'Hold on NG', grade: 'DRAFT', tier: 'tenant', type: 'rule', path: 'mes/rule/R-1.md', fingerprint: 'a'.repeat(64), provenance: { sourceId: 'docs', unitKey: 'a.md', method: 'llm' } });
  n.title = 'changed under the dialog'; n.fingerprint = 'b'.repeat(64);
  assert.equal(snap.title, 'Hold on NG', 'the copy does not follow the node');
  assert.equal(snapshotOutdated(snap, n), true);
  assert.equal(snapshotOutdated(snap, detail()), false);
  // what is sent is the copy: its id and the fingerprint of what was shown, and nothing when there is no fingerprint to bind to
  assert.deepEqual(promoteRequest(snap), { id: 'mes/rule/R-1', expectedFingerprint: 'a'.repeat(64) });
  assert.equal(promoteRequest({ ...snap, fingerprint: '' }), null);
});

const dcard = (node, props = {}) => renderToStaticMarkup(createElement(DecisionCard, { node, operator: 'op', onPromote: () => {}, onReject: () => {}, onUnreject: () => {}, onWithdraw: () => {}, ...props }));

test('the decision card: an orange frame only while the node waits for a person, and nothing is sent from its first step', () => {
  const waiting = dcard(detail());
  assert.match(waiting, /data-state="pending"[^>]*data-standing="pending"/);
  assert.match(waiting, /Waits for a person/);
  assert.match(waiting, /class="btn btn-review"[^>]*>Promote to VERIFIED…</, 'the way to the decision is the orange frame, not the fill');
  assert.match(waiting, /class="btn btn-danger"[^>]*>Reject…</);
  assert.doesNotMatch(waiting, /btn-decide/, 'no button of the first step decides');
  assert.doesNotMatch(waiting, /class="seal"/);
  const open = dcard(detail({ grade: 'DICTIONARY' }));
  assert.match(open, /data-state="idle"[^>]*data-standing="open"/, 'a node nobody has to act on is not framed');
  assert.match(open, /A person may promote it/);
  assert.match(open, /class="btn btn-secondary"[^>]*>Promote to VERIFIED…</);
  assert.doesNotMatch(open, />Reject…</);
  const again = dcard(detail({ grade: 'DICTIONARY', meta: { reverify: { previousVerifiedBy: 'kim', previousVerifiedAt: '2026-01-03T04:00:00Z' } } }));
  assert.match(again, /data-state="pending"[\s\S]*Waits for a person · verify again[\s\S]*Its source changed[\s\S]*kim/);
  assert.match(waiting, /Waits for a person · pending review/);
  assert.match(dcard(detail({ stale: true })), /data-standing="stale"[\s\S]*cannot be promoted/);
  assert.doesNotMatch(dcard(detail({ stale: true })), /<button/, 'nothing to decide about a stale node');
  const rej = dcard(detail({ meta: { review: { status: 'rejected', by: 'lee', at: '2026-01-04T00:00:00Z', note: 'a guess' } } }));
  assert.match(rej, /Rejected by a person[\s\S]*a guess[\s\S]*lee[\s\S]*>Unreject</);
});

test('the decision card states what a promotion does, about which text and under whose name, before the button that sends it', () => {
  const html = dcard(detail(), { initialMode: 'promote' });
  assert.match(html, /data-state="pending"[^>]*data-standing="pending"[^>]*data-step="promote"/);
  for (const s of ['mes/rule/R-1', 'Hold on NG', 'DRAFT → VERIFIED', 'docs:a.md', 'aaaaaaaaaaaa…', '>op<', 'content-changed', 'VERIFIED nodes only', 'Verify again', 'Withdraw verification']) assert.ok(html.includes(s), s);
  for (const line of EFFECTS.promote) assert.ok(html.includes(line.replace(/'/g, '&#x27;')), line);
  assert.ok(html.indexOf(EFFECTS.promote[0]) < html.indexOf('btn-decide'), 'the consequences come before the button');
  assert.match(html, /class="btn btn-decide"[^>]*>Confirm · Promote to VERIFIED</, 'the decision itself is the orange fill');
  assert.match(html, />Cancel</);
  assert.match(dcard(detail({ fingerprint: '' }), { initialMode: 'promote' }), /disabled=""[^>]*class="btn btn-decide"|class="btn btn-decide"[^>]*disabled=""/, 'without a fingerprint nothing can be sent');
  assert.match(dcard(detail(), { initialMode: 'promote', busy: true }), /aria-busy="true"[^>]*class="btn btn-decide is-loading"/);
  const reject = dcard(detail(), { initialMode: 'reject' });
  assert.match(reject, /<textarea[\s\S]*leaves the review queue[\s\S]*>Confirm · Reject this draft</);
});

test('a promoted node carries who and when on an orange seal; a withdrawal needs a reason', () => {
  const html = dcard(verified());
  assert.match(html, /data-state="confirmed"[^>]*data-standing="verified"/);
  assert.match(html, /class="seal"[\s\S]*Verified[\s\S]*kim[\s\S]*01-03/);
  assert.match(html, /Before the promotion it was[\s\S]*DRAFT/);
  assert.match(html, />Withdraw verification…</);
  assert.doesNotMatch(html, />Promote to VERIFIED/);
  const hand = dcard(verified({ meta: {} }));
  assert.match(hand, /written VERIFIED by hand/);
  assert.doesNotMatch(hand, />Withdraw verification…</);
  const w = dcard(verified(), { initialMode: 'withdraw' });
  assert.match(w, /Reason[\s\S]*required/);
  assert.match(w, /disabled=""[^>]*class="btn btn-danger"[^>]*>Confirm · Withdraw verification<|class="btn btn-danger"[^>]*disabled=""[^>]*>Confirm · Withdraw verification</, 'no reason, no withdrawal');
  assert.ok(w.includes(EFFECTS.withdraw[0]));
});

test('a node\'s history is what the node records, oldest first', () => {
  assert.deepEqual(historyOf(detail()).map((e) => e.kind), ['captured', 'written']);
  const h = historyOf(verified({ meta: { verifiedFrom: { grade: 'DRAFT', method: 'llm' }, unverified: [{ by: 'lee', at: '2026-01-02T09:00:00Z', reason: 'wrong unit', verifiedBy: 'kim', verifiedAt: '2026-01-02T05:00:00Z' }] } }));
  assert.deepEqual(h.map((e) => [e.kind, e.who ?? null]), [['captured', null], ['promoted', 'kim'], ['withdrawn', 'lee'], ['promoted', 'kim']]);
  assert.match(h[0].text, /captured from docs:a\.md · llm/, 'the method the node had before a person promoted it');
  assert.match(h[2].text, /wrong unit/);
  assert.match(h[3].text, /was DRAFT/);
  const again = historyOf(detail({ grade: 'DICTIONARY', meta: { reverify: { previousVerifiedBy: 'kim', previousVerifiedAt: '2026-01-01T00:00:00Z' } } }));
  assert.deepEqual(again.map((e) => e.kind), ['promoted', 'demoted', 'written']);
  assert.match(again[1].text, /its source changed/);
  assert.equal(historyOf(detail({ meta: { review: { status: 'rejected', by: 'lee', at: '2026-01-05T00:00:00Z', note: 'a guess' } } })).at(-1).text, 'rejected: a guess');
});

test('the band of grades: the three grades a method gives, then VERIFIED behind the person; every cell is a filter', () => {
  const html = renderToStaticMarkup(createElement(GradeGate, { stats: { byGrade: { DICTIONARY: 9800, DRAFT: 250 } }, grade: 'DRAFT', onGrade: () => {} }));
  const at = (s) => { const i = html.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at('>DICTIONARY<') < at('>INFERRED<') && at('>INFERRED<') < at('>DRAFT<') && at('>DRAFT<') < at('>only a person<') && at('>only a person<') < at('>VERIFIED<'));
  assert.match(html, /The method <b>decides<\/b>/);
  assert.match(html, /ingest never writes VERIFIED/);
  assert.equal((html.match(/<button/g) || []).length, 4);
  assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1);
  assert.match(html, />9,800</);
  assert.match(html, /is-zero">0</, 'a grade without nodes still shows its cell');
  for (const m of ['deterministic', 'observed', 'llm', 'human']) assert.ok(html.includes(`method </span>${m}`), m);
  assert.match(renderToStaticMarkup(createElement(GradeGate, { grade: '', onGrade: () => {} })), />–</, 'no number before the server answered');
});

test('a row of the list: the grade as a form, and a ring with words when it waits for a person', () => {
  const row = (n, waits) => renderToStaticMarkup(createElement(NodeRow, { n, hue: 'var(--p-1)', waits }));
  const waiting = row(sum('mes/rule/R-1', 'DRAFT'), 'pending');
  assert.match(waiting, /class="nrow-g is-wait"/);
  assert.match(waiting, /class="sr"> waits for a person: pending review</, 'the ring is not the only carrier, and the words say which of the two');
  assert.match(row(sum('mes/rule/R-1', 'DICTIONARY'), 'reverify'), /class="sr"> waits for a person: verify again</);
  assert.match(waiting, /aria-label="DRAFT/);
  const plain = row(sum('mes/rule/R-2', 'DICTIONARY', { rejected: true, stale: true }), null);
  assert.doesNotMatch(plain, /is-wait/);
  assert.match(plain, />rejected<[\s\S]*>stale</);
  for (const s of ['mes/rule/R-2', 'doc · tenant', 'var(--p-1)', '>mes<']) assert.ok(plain.includes(s), s);
});

// ── query ──
test('a hit is citable only when it is VERIFIED and inside the tiers named; the codes are the gate\'s own', () => {
  assert.equal(citeVerdict({ grade: 'VERIFIED', tier: 'tenant' }), null);
  for (const g of ['DICTIONARY', 'INFERRED', 'DRAFT', '']) assert.equal(citeVerdict({ grade: g, tier: 'tenant' }), 'UNVERIFIED', g);
  assert.equal(citeVerdict({ grade: 'VERIFIED', tier: 'tenant' }, ['framework']), 'TIER_DENIED');
  assert.equal(citeVerdict({ grade: 'VERIFIED', tier: '' }, ['framework']), 'TIER_DENIED', 'no tier is outside every named tier');
  assert.equal(citeVerdict({ grade: 'VERIFIED', tier: 'framework' }, ['framework', 'tenant']), null);
  assert.equal(citeVerdict({ grade: 'DRAFT', tier: 'vendor' }, ['framework']), 'UNVERIFIED', 'the grade is judged first, as the gate does');
  assert.equal(citeVerdict({ grade: 'VERIFIED', tier: 'tenant' }, []), null, 'no tier named: no tier is denied');
  assert.equal(tiersOrNone([]), null);
  assert.deepEqual(tiersOrNone(['framework']), ['framework']);
  assert.deepEqual(citeCount([{ grade: 'VERIFIED', tier: 'tenant' }, { grade: 'VERIFIED', tier: 'framework' }, { grade: 'DRAFT', tier: 'tenant' }], ['framework']), { hits: 3, citable: 1, FABRICATED: 0, UNVERIFIED: 1, TIER_DENIED: 1 });
  assert.equal(citeGloss('UNVERIFIED'), CLAIM_CODES.UNVERIFIED);
  assert.equal(citeGloss('TIER_DENIED'), CLAIM_CODES.TIER_DENIED);
});

test('the words of an excerpt that begin with a query token are marked, and nothing else', () => {
  const marked = (text, tokens) => markTokens(text, tokens).filter((s) => s.hit).map((s) => s.text);
  assert.deepEqual(marked('A work order moves PLANNED. Cancelling is allowed; orders close.', ['work', 'order', 'cancel']), ['work', 'order', 'Cancelling', 'orders']);
  assert.deepEqual(marked('WO-311 on L2: the word would not work', ['wo-311', 'wo', '311']), ['WO-311'], 'a short token marks itself only, a code is one word');
  assert.deepEqual(marked('lot and lots, allotted', ['lot']), ['lot', 'lots']);
  assert.deepEqual(marked('work-order rules', ['order']), ['order'], 'the parts of a hyphenated word are judged one by one');
  assert.deepEqual(markTokens('nothing here', []), [{ text: 'nothing here', hit: false }]);
  assert.deepEqual(markTokens('', ['a']), []);
  const text = 'Plan quantity may be adjusted — by 10 percent.';
  assert.equal(markTokens(text, ['plan', 'percent']).map((s) => s.text).join(''), text, 'the text is kept whole');
});

test('a hit shows rank and score as returned, and its verdict on the gate with the code as text', () => {
  const h = { id: 'sop/doc/prd-rules', title: 'Work order rules', score: 7.19, grade: 'DICTIONARY', tier: 'tenant', type: 'rule', domain: 'mes', source: 'mes-sop:prd-rules.md', snippet: 'A work order moves PLANNED.' };
  const html = renderToStaticMarkup(createElement(HitRow, { h, rank: 2, max: 8.03, hue: 'var(--p-2)', tokens: ['work', 'order'], code: 'UNVERIFIED' }));
  for (const s of ['>2<', '>7.19<', 'sop/doc/prd-rules', 'Work order rules', 'rule · tenant', '>mes-sop<', '<mark>work</mark>', '<mark>order</mark>', 'aria-label="DICTIONARY']) assert.ok(html.includes(s), s);
  assert.match(html, /class="vd vd-drop"[\s\S]*Not citable[\s\S]*class="vd-code quiet"[^>]*>UNVERIFIED</);
  assert.doesNotMatch(html, /vd-refuse/, 'nothing was refused: the red badge is for a refusal that happened');
  const ok = renderToStaticMarkup(createElement(CiteBadge, { code: null }));
  assert.match(ok, /^<span class="vd">[\s\S]*Citable<\/span>$/);
  assert.match(renderToStaticMarkup(createElement(CiteBadge, { code: 'TIER_DENIED' })), /TIER_DENIED[\s\S]*tier this audience may not see/);
});

// ── dev requests ──
const dev = (extra = {}) => ({ reqId: 'ax-docs-20260101-0001', repoId: 'docs', status: 'open', branch: 'ax/ax-docs-20260101-0001', base: 'origin/main', baseSha: 'abcdef0123456789', createdAt: '2026-01-01T00:00:00Z', writes: 0, gateRuns: 0, commitsAhead: 0, fingerprint: 'f1',
  changed: [], gates: [{ id: 'build', state: 'not-run' }, { id: 'test', state: 'not-run' }], gatesCurrent: false, lastCommit: null, pr: null, ...extra });
const states = (st) => Object.fromEntries(devSteps(st).map((s) => [s.id, s.state]));
const passed = [{ id: 'build', state: 'pass' }, { id: 'test', state: 'pass' }];
const wrote = { writes: 3, changed: [{ status: 'M', path: 'docs/a.md' }] };

test('a request is its six steps, and a step is done only when Dev.status says so', () => {
  assert.deepEqual(STEP_ORDER, ['open', 'write', 'gates', 'commit', 'pr', 'merge']);
  assert.deepEqual(states(dev()), { open: 'done', write: 'next', gates: 'todo', commit: 'todo', pr: 'todo', merge: 'todo' }, 'just opened: the agent writes next');
  assert.deepEqual(states(dev(wrote)), { open: 'done', write: 'done', gates: 'next', commit: 'todo', pr: 'todo', merge: 'todo' });
  assert.deepEqual(states(dev({ ...wrote, gates: passed, gatesCurrent: true })), { open: 'done', write: 'done', gates: 'done', commit: 'next', pr: 'todo', merge: 'todo' });
  const committed = { ...wrote, gates: passed, gatesCurrent: true, status: 'committed', commitsAhead: 1, lastCommit: { sha: 'abc', at: '2026-01-01T01:00:00Z' } };
  assert.deepEqual(states(dev(committed)), { open: 'done', write: 'done', gates: 'done', commit: 'done', pr: 'next', merge: 'todo' });
  const pr = { kind: 'gitea', url: 'https://git.example.com/o/r/pulls/1', number: 1, state: 'open', merged: false, mergedAt: null, checkedAt: null };
  assert.deepEqual(states(dev({ ...committed, status: 'pr-opened', pr })), { open: 'done', write: 'done', gates: 'done', commit: 'done', pr: 'done', merge: 'next' });
  assert.deepEqual(states(dev({ ...committed, status: 'merged', pr: { ...pr, merged: true } })), { open: 'done', write: 'done', gates: 'done', commit: 'done', pr: 'done', merge: 'done' });
  assert.deepEqual(states(dev({ ...committed, status: 'pr-closed', pr: { ...pr, state: 'closed' } })).merge, 'fail');
  // written again after the commit: the gates ran on an earlier tree, so they are next again and no pull request can follow
  assert.deepEqual(states(dev({ ...committed, gates: [{ id: 'build', state: 'stale' }, { id: 'test', state: 'stale' }], gatesCurrent: false })), { open: 'done', write: 'done', gates: 'next', commit: 'done', pr: 'todo', merge: 'todo' });
  // a request that is over shows what never happened as off, not as waiting
  assert.deepEqual(states(dev({ ...wrote, status: 'closed' })), { open: 'done', write: 'done', gates: 'off', commit: 'off', pr: 'off', merge: 'off' });
});

test('the gates say why a commit would be refused, with the adapter\'s own code', () => {
  assert.deepEqual(gateVerdict(dev({ gates: [], gatesCurrent: false })), { ok: false, code: 'no-gates', ids: [], text: 'none registered — nothing can be committed' });
  assert.deepEqual([gateVerdict(dev({ gates: [{ id: 'a', state: 'pass' }, { id: 'b', state: 'fail' }, { id: 'c', state: 'stale' }] })).code, gateVerdict(dev({ gates: [{ id: 'a', state: 'pass' }, { id: 'b', state: 'fail' }] })).ids], ['gates-failed', ['b']], 'a failure is named first, as the adapter does');
  assert.equal(gateVerdict(dev({ gates: [{ id: 'a', state: 'stale' }, { id: 'b', state: 'not-run' }] })).code, 'gates-stale');
  assert.equal(gateVerdict(dev()).code, 'gates-not-run');
  assert.deepEqual(gateVerdict(dev({ gates: passed, gatesCurrent: true })), { ok: true, ids: [], text: 'all passed on the current tree' });
  const failed = devSteps(dev({ ...wrote, gates: [{ id: 'build', state: 'pass' }, { id: 'test', state: 'fail' }] }));
  assert.deepEqual(failed.find((s) => s.id === 'gates'), { id: 'gates', action: 'Dev.gates', state: 'fail', person: true, code: 'gates-failed' });
  assert.equal(failed.find((s) => s.id === 'commit').code, 'gates-failed');
  assert.equal(devSteps(dev({ gates: [] })).find((s) => s.id === 'gates').state, 'fail', 'no gate registered: nothing can ever be committed');
});

test('who each step waits for is the adapter\'s declaration: only the write runs without a person', () => {
  assert.deepEqual(STEP_ORDER.filter((id) => !STEP_RULE[id].person), ['write']);
  assert.equal(waitingStep(devSteps(dev())).id, 'write');
  assert.equal(waitingStep(devSteps(dev())).person, false);
  assert.deepEqual([waitingStep(devSteps(dev(wrote))).id, waitingStep(devSteps(dev(wrote))).person], ['gates', true]);
  assert.equal(waitingStep(devSteps(dev({ ...wrote, status: 'closed' }))), null);
  assert.equal(stepOfAction('Dev.commit'), 'commit');
  assert.equal(stepOfAction('Dev.close'), null);
  assert.equal(STEP_RULE.merge.action, null, 'nothing in the catalogue merges');
  assert.deepEqual(listProgress({ status: 'open', pr: null }).map((p) => p.done), [true, false, false, false]);
  assert.deepEqual(listProgress({ status: 'pr-opened', pr: { url: 'x' } }).map((p) => p.done), [true, true, true, false]);
  assert.deepEqual(listProgress({ status: 'merged', pr: { url: 'x', merged: true } }).map((p) => p.done), [true, true, true, true]);
  assert.equal(requestStatus('pr-closed').tone, 'refuse');
  assert.equal(requestStatus('something-new').label, 'something-new', 'a status the Studio does not know is shown as it is');
});

test('the steps of a request are drawn from Dev.status: the step that waits for a person is marked, a failure carries its code', () => {
  const steps = (st, props = {}) => renderToStaticMarkup(createElement(RequestSteps, { st, ...props }));
  const waiting = steps(dev(wrote));
  assert.match(waiting, /data-step="gates" data-state="next" data-wait="true"/);
  assert.match(waiting, /data-step="gates"[\s\S]*waits for a person[\s\S]*data-gate="not-run"/);
  assert.equal((waiting.match(/data-wait="true"/g) || []).length, 1, 'one step waits at a time');
  assert.match(waiting, /data-step="write" data-state="done"[\s\S]*no person asked/);
  assert.match(waiting, /Dev\.commit and Dev\.pr are refused: <span class="mono">gates-not-run: build, test</);
  assert.match(waiting, /ax\/ax-docs-20260101-0001[\s\S]*origin\/main[\s\S]*abcdef012345/);
  assert.doesNotMatch(steps(dev()), /data-wait/, 'a request the agent has not written to waits for the agent, not for a person');
  const failed = steps(dev({ ...wrote, gates: [{ id: 'build', state: 'pass' }, { id: 'test', state: 'fail' }] }));
  assert.match(failed, /data-step="gates" data-state="fail"[\s\S]*data-gate="fail"[\s\S]*gates-failed: test/);
  const pend = steps(dev({ ...wrote, gates: passed, gatesCurrent: true }), { pending: 'Dev.commit', onTalk: () => {} });
  assert.match(pend, /data-step="commit" data-state="next" data-wait="true"[\s\S]*A proposal of <span class="mono">Dev\.commit<\/span> waits for your confirmation[\s\S]*class="btn btn-review btn-sm"[^>]*>Open the conversation</);
  const pr = { kind: 'gitea', url: 'https://git.example.com/o/r/pulls/7', number: 7, state: 'open', merged: false, mergedAt: null, checkedAt: '2026-01-01T02:00:00Z', checkError: 'http-401' };
  const open = steps(dev({ ...wrote, gates: passed, gatesCurrent: true, status: 'pr-opened', commitsAhead: 1, lastCommit: { sha: 'abc123', at: '2026-01-01T01:00:00Z' }, pr }));
  assert.match(open, /href="https:\/\/git\.example\.com\/o\/r\/pulls\/7"[\s\S]*#7[\s\S]*role="alert"[\s\S]*http-401/);
  assert.match(open, /data-step="merge" data-state="next" data-wait="true"[\s\S]*a person does it at the remote/);
  const stub = steps(dev({ ...wrote, gates: passed, gatesCurrent: true, status: 'pr-opened', commitsAhead: 1, pr: { ...pr, kind: 'stub', url: 'stub://docs/pulls/x', number: null, checkedAt: null, checkError: undefined } }));
  assert.doesNotMatch(stub, /href="stub:/, 'a pull request recorded locally is not a link');
  assert.match(steps(dev({ ...wrote, status: 'pr-closed', commitsAhead: 1, gates: passed, gatesCurrent: true, pr: { ...pr, state: 'closed', checkError: undefined } })), /data-step="merge" data-state="fail"[\s\S]*pr-closed/);
  const explained = renderToStaticMarkup(createElement(StepsExplained, { gates: ['build', 'test'] }));
  for (const id of STEP_ORDER) assert.ok(explained.includes(`data-step="${id}"`), id);
  assert.match(explained, /2 registered for this repository[\s\S]*>build<[\s\S]*>test</);
  assert.doesNotMatch(explained, /data-wait|data-gate=/, 'the explanation shows no result and no one waiting');
});

test('the pairs the three screens draw beyond the shared components hold their contrast in both themes', () => {
  // [foreground, ground, minimum]: the ring of a waiting row on a hovered or chosen row; ink on the pressed cell of the band
  // (the gate's colours the other way round); the score bar on its track; the marks of the steps
  const pairs = [['--person-line', '--raised', 3], ['--gate', '--on-gate', 4.5], ['--text', '--sunk', 3], ['--ctl', '--surface', 3], ['--on-refuse', '--refuse', 4.5], ['--on-gate-3', '--gate', 3], ['--gate-refuse', '--gate', 4.5], ['--text-3', '--raised', 4.5], ['--refuse-text', '--refuse-wash', 4.5]];
  const low = [];
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) for (const [fg, bg, min] of pairs) { const r = contrast(t[fg], t[bg]); if (r < min) low.push(`${name}: ${fg} on ${bg} = ${r.toFixed(2)} (needs ${min})`); }
  assert.deepEqual(low, []);
  // a caption on the gate's title block is its text at 72 % opacity: still above 4.5:1 on both title blocks
  const mix = (fg, bg, a) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * a + parseInt(bg.slice(i, i + 2), 16) * (1 - a)).toString(16).padStart(2, '0')).join('');
  for (const t of [LIGHT, DARK]) assert.ok(contrast(mix(t['--on-gate-head'], t['--gate-head'], 0.72), t['--gate-head']) >= 4.5);
  // the stylesheet of the three screens names no colour of its own
  const sheet = readFileSync(new URL('../src/styles/screens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(sheet, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  assert.doesNotMatch(sheet, /box-shadow:[^;]*\d+px \d+px \d+px [^i]/, 'no cast shadow: only rings and frames');
  assert.doesNotMatch(sheet, /(?<!repeating-)linear-gradient|radial-gradient/, 'no gradient');
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// ── the Graph screen: the model, the layout, the level of detail, labels, keyboard, filters, and what the canvas draws ──
// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
import { buildModel, neighboursOf, relationText, shortLabel, middleEllipsis, nextInDirection, matchMask, filterActive, markStyle, paint, toneOf, rgbOf, nodeStates, linksOn, litLinks,
  labelOrder, chooseLabels, packFloats, unpackFloats, nodeRadius, G_VERIFIED, G_DICTIONARY, G_INFERRED, G_DRAFT, F_WAIT, L_TOP, L_WAIT, L_NEAR, L_VERIFIED, L_HUB,
  S_PLAIN, S_DIM, S_NEAR, S_FOCUS, S_CURSOR, S_GHOST, M_AGAIN, M_STRONG, LINK_CROSS } from '../src/lib/graph.ts';
import { createLayout, familyOf, shellRadius, repulsionOf, TREE_FROM } from '../src/lib/graph-layout.ts';
import { lens, projectAll, projectPoint, unitsPerPx, fitDistance, panBy, zoomAbout, pickAt, markRadius, KNEE, MIN_MARK, MIN_STRONG } from '../src/lib/graph-camera.ts';

const gnode = (id, domain, extra = {}) => ({ id, type: 'doc', title: id, grade: 'DICTIONARY', tier: 'tenant', stale: false, links: 0, source: `${domain}-docs`, domain, updatedAt: '2000-01-01T00:00:00Z', ...extra });
/** A small knowledge base as GET /api/kb/graph returns one: two partitions, a document with sections, a verified rule, a draft, a loose node. */
const SMALL = {
  nodes: [
    gnode('mes/doc/sop', 'mes', { title: 'SOP HD-7' }), gnode('mes/section/sop.md-s1-prepare', 'mes', { type: 'section', title: 'SOP HD-7 › 1. Prepare' }),
    gnode('mes/section/sop.md-s2-assemble', 'mes', { type: 'section', title: 'SOP HD-7 › 2. Assemble' }), gnode('mes/section/sop.md-s3-test', 'mes', { type: 'section', title: 'SOP HD-7 › 3. Test' }),
    gnode('mes/rule/hold', 'mes', { type: 'rule', title: 'Lot hold rule', grade: 'VERIFIED', tier: 'rule' }), gnode('mes/rule/draft', 'mes', { title: 'Rework (draft)', grade: 'DRAFT', source: 'mes-llm' }),
    gnode('mes/doc/loose', 'mes', { title: 'Line map', grade: 'INFERRED' }),
    gnode('ag/doc/design', 'actiongate', { title: 'Design', tier: 'framework' }), gnode('ag/doc/limits', 'actiongate', { title: 'Limits', tier: 'framework' }),
  ],
  links: [
    { source: 'mes/section/sop.md-s1-prepare', target: 'mes/doc/sop', rel: 'part-of' }, { source: 'mes/section/sop.md-s2-assemble', target: 'mes/doc/sop', rel: 'part-of' },
    { source: 'mes/section/sop.md-s3-test', target: 'mes/doc/sop', rel: 'part-of' }, { source: 'mes/doc/sop', target: 'mes/rule/hold', rel: 'refs' }, { source: 'mes/rule/hold', target: 'mes/doc/sop', rel: 'refs' },
    { source: 'mes/rule/draft', target: 'mes/rule/hold', rel: 'refs' }, { source: 'ag/doc/design', target: 'ag/doc/limits', rel: 'refs' }, { source: 'mes/rule/hold', target: 'ag/doc/limits', rel: 'refs', cross: true },
    { source: 'mes/doc/sop', target: 'mes/doc/sop', rel: 'refs' }, { source: 'mes/doc/sop', target: 'gone/doc/x', rel: 'refs' },
  ],
};
/** A generated graph of n nodes: hubs with leaves and references between hubs, in `parts` partitions. The same for the same arguments. */
function generated(n, parts = 3, seed = 7) {
  let a = seed; const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  const nodes = [], links = [], hubs = [];
  for (let i = 0; i < n; i++) {
    const p = `p${Math.min(parts - 1, Math.floor(rnd() * rnd() * parts * 1.6))}`; const hub = rnd() < 0.12 || !hubs.some((h) => h.p === p);
    const r = rnd(); const grade = r < 0.05 ? 'VERIFIED' : r < 0.1 ? 'DRAFT' : r < 0.14 ? 'INFERRED' : 'DICTIONARY';
    nodes.push(gnode(`${p}/${hub ? 'doc' : 'section'}/n${i}`, p, { grade, title: `Node ${i}` }));
    if (hub) hubs.push({ id: nodes[i].id, p }); else if (rnd() < 0.93) { const own = hubs.filter((h) => h.p === p); links.push({ source: nodes[i].id, target: own[Math.floor(rnd() * own.length)].id, rel: 'part-of' }); }
  }
  for (let i = 0; i < n * 0.55; i++) { const s = hubs[Math.floor(rnd() * hubs.length)], t = hubs[Math.floor(rnd() * Math.min(hubs.length, 12 + rnd() * hubs.length))]; if (s.id !== t.id) links.push({ source: s.id, target: t.id, rel: 'refs' }); }
  return { nodes, links };
}
/** The layout of a model in `dim` dimensions, run to its end. */
const laidOut = (g, dim, extra = {}) => { const run = createLayout({ n: g.n, P: g.parts.length, part: g.part, deg: g.deg, r: g.r, ls: g.ls, lt: g.lt, ...extra }, dim); while (run.tick()) { /* until it has cooled */ } return { ...run.frame(true), ticks: run.ticks }; };

test('graph: the model is what the server sent — links both ways, partitions in the server order, a waiting node marked', () => {
  const g = buildModel(SMALL, ['actiongate', 'mes'], new Set(['mes/doc/loose']));
  assert.deepEqual([g.n, g.m], [9, 8], 'a link to itself and a link to a node that is not there are not drawn');
  assert.deepEqual(g.parts, ['actiongate', 'mes'], 'the server order, not the alphabet or the order of the nodes');
  assert.deepEqual(g.partCount, [2, 7]);
  const at = (id) => g.index.get(id);
  assert.equal(g.deg[at('mes/doc/sop')], 5, 'three sections and a reference each way');
  assert.equal(g.deg[at('mes/doc/loose')], 0);
  assert.equal(g.lcross.reduce((s, v) => s + v, 0), 1, 'a link is dashed when its ends lie in two partitions');
  assert.deepEqual(g.gradeCount.slice(0, 4), [1, 6, 1, 1]);
  // two nodes wait for a person, each as one thing: the marked one is to be verified again, the draft is pending review
  assert.deepEqual([g.waits, g.again, g.pending], [2, 1, 1]); assert.ok(g.flags[at('mes/doc/loose')] & F_WAIT); assert.ok(g.flags[at('mes/rule/draft')] & F_WAIT);
  const nb = neighboursOf(g, at('mes/rule/hold'));
  assert.deepEqual(nb.map((x) => [g.nodes[x.i].id, relationText(x)]), [['ag/doc/limits', '→ refs'], ['mes/doc/sop', '↔ refs'], ['mes/rule/draft', '← refs']], 'each linked node once, with the direction of its relation');
  assert.deepEqual(buildModel(SMALL, ['mes']).parts, ['mes', 'actiongate'], 'a partition the server did not list comes after the listed ones');
  assert.notEqual(buildModel({ nodes: SMALL.nodes, links: SMALL.links.slice(1) }, []).signature, buildModel(SMALL, []).signature, 'another set of links is another layout');
  assert.equal(buildModel(SMALL, ['mes']).signature, buildModel(SMALL, ['actiongate', 'mes'], new Set(['mes/doc/loose'])).signature, 'a mark or an order alone is not');
});

test('graph: a label is the short name of a node, and a long id keeps its tail', () => {
  // every label is written as ids are, from the id: a numbered heading is not a label, and no label is capitalised by its title
  assert.equal(shortLabel('agdoc/section/design.md-s3-3-threat-model', 'Design › 3. Threat model'), 'threat-model', 'a section shows the slug of its heading, without the number the heading begins with');
  assert.equal(shortLabel('agdoc/section/api.md-s12-2-1-identity', 'API › 2.1 Identity'), 'identity', 'a number of two parts is two parts of the slug');
  assert.equal(shortLabel('agdoc/section/notes.md-s4-2-phase-commit', 'Notes › 2 phase commit'), 'phase-commit');
  assert.equal(shortLabel('agdoc/section/notes.md-s4-2024-plan', 'Notes › Plan for 2024'), '2024-plan', 'a number is dropped only when the heading begins with one');
  assert.equal(shortLabel('agdoc/doc/design', 'Design'), 'design', 'a document is named by its id, whatever the case of its title');
  assert.equal(shortLabel('core/module/ingest.gate', 'ingest/gate.ts'), 'ingest.gate');
  assert.equal(shortLabel('sop/doc/prd-rules', 'Work order rules'), 'prd-rules', 'the last part of the id');
  assert.equal(shortLabel('a/b/' + 'y'.repeat(60), 'x').length, 30);
  assert.equal(middleEllipsis('agdoc/section/host_contract.md-s3-2-identity', 26), 'agdoc/sec…md-s3-2-identity', 'the head is cut short, the tail kept');
  assert.equal(middleEllipsis('short', 26), 'short');
});

test('graph: a node with one link is a leaf of the node it hangs on, and is set around it instead of being simulated', () => {
  const g = buildModel(SMALL, ['actiongate', 'mes']); const at = (id) => g.index.get(id);
  const fam = familyOf(g.n, g.part, g.deg, g.ls, g.lt);
  for (const sec of ['mes/section/sop.md-s1-prepare', 'mes/section/sop.md-s2-assemble', 'mes/section/sop.md-s3-test']) assert.equal(fam.parent[at(sec)], at('mes/doc/sop'), sec);
  assert.equal(fam.parent[at('mes/rule/draft')], at('mes/rule/hold'), 'one link, to a node that holds more');
  assert.equal(fam.parent[at('mes/doc/sop')], -1); assert.equal(fam.parent[at('mes/doc/loose')], -1, 'no link at all: simulated');
  assert.deepEqual([fam.parent[at('ag/doc/design')], fam.parent[at('ag/doc/limits')]], [at('ag/doc/limits'), -1], 'the node that holds more links is the one hung on');
  // two nodes with one link each, to each other: the one with the smaller index holds the other
  const pair = buildModel({ nodes: [gnode('a/doc/1', 'a'), gnode('a/doc/2', 'a')], links: [{ source: 'a/doc/2', target: 'a/doc/1', rel: 'refs' }] }, ['a']);
  assert.deepEqual(Array.from(familyOf(pair.n, pair.part, pair.deg, pair.ls, pair.lt).parent), [-1, 0]);
  assert.equal(fam.kidStart[at('mes/doc/sop') + 1] - fam.kidStart[at('mes/doc/sop')], 3);
  // a single link into another partition does not make a leaf: a partition is laid out by itself
  const x = buildModel({ nodes: [gnode('a/doc/1', 'a'), gnode('b/doc/1', 'b'), gnode('b/doc/2', 'b')], links: [{ source: 'a/doc/1', target: 'b/doc/1', rel: 'refs' }, { source: 'b/doc/1', target: 'b/doc/2', rel: 'refs' }] }, ['a', 'b']);
  assert.deepEqual(Array.from(familyOf(x.n, x.part, x.deg, x.ls, x.lt).parent), [-1, -1, 1]);
  // in three dimensions the leaves stand on a sphere around their node, in two on a disc; the room grows with their number
  for (const dim of [3, 2]) {
    const f = laidOut(g, dim); const d = (a, b) => Math.hypot(f.pos[a * 3] - f.pos[b * 3], f.pos[a * 3 + 1] - f.pos[b * 3 + 1], f.pos[a * 3 + 2] - f.pos[b * 3 + 2]);
    const sop = at('mes/doc/sop'); const far = [1, 2, 3].map((i) => d(i, sop));
    if (dim === 3) for (const v of far) assert.ok(Math.abs(v - shellRadius(g.r[sop], 3, 3)) < 0.01, `on the sphere: ${v}`);
    else { assert.ok(far[0] < far[1] && far[1] < far[2] && far[2] <= shellRadius(g.r[sop], 3, 2) + 0.01, 'a sunflower: each next leaf a little farther'); for (let i = 0; i < g.n; i++) assert.equal(f.pos[i * 3 + 2], 0, 'a plane'); }
    assert.ok(d(1, 2) > 4 && d(2, 3) > 4 && d(1, 3) > 4, 'leaves do not share a place');
  }
  assert.ok(shellRadius(3, 100, 3) > shellRadius(3, 10, 3) && shellRadius(3, 0, 3) === 3 && shellRadius(3, 0, 2) === 3);
});

test('graph: the layout is the same for the same graph, keeps partitions apart, and settles from a layout that existed', () => {
  const g = buildModel(generated(900, 3), ['p0', 'p1', 'p2']);
  for (const dim of [3, 2]) {
    const a = laidOut(g, dim), b = laidOut(g, dim);
    assert.deepEqual(Array.from(a.pos), Array.from(b.pos), `${dim}D: nothing is random`);
    assert.ok(a.pos.every(Number.isFinite) && a.centres.every(Number.isFinite) && a.radii.every((r) => r > 0));
    assert.equal(a.ticks, 220);
    // two partitions do not lie on each other: their middles are farther apart than the radii that hold nine tenths of each
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      const d = Math.hypot(a.centres[p * 3] - a.centres[q * 3], a.centres[p * 3 + 1] - a.centres[q * 3 + 1]);
      assert.ok(d >= a.radii[p] + a.radii[q], `${dim}D: partitions ${p} and ${q} overlap (${d.toFixed(0)} < ${(a.radii[p] + a.radii[q]).toFixed(0)})`);
    }
    // nine tenths of a partition's simulated nodes lie within its radius, and no two simulated nodes share a place
    const fam = familyOf(g.n, g.part, g.deg, g.ls, g.lt); let inside = 0, all = 0, close = 0;
    for (let i = 0; i < g.n; i++) if (fam.parent[i] < 0) { all++; const p = g.part[i]; if (Math.hypot(a.pos[i * 3] - a.centres[p * 3], a.pos[i * 3 + 1] - a.centres[p * 3 + 1], a.pos[i * 3 + 2] - a.centres[p * 3 + 2]) <= a.radii[p] + 1) inside++; }
    assert.ok(inside >= all * 0.88, `${dim}D: ${inside} of ${all} inside the radius`);
    const cores = []; for (let i = 0; i < g.n; i++) if (fam.parent[i] < 0) cores.push(i);
    for (let x = 0; x < cores.length; x++) for (let y = x + 1; y < cores.length; y++) { const i = cores[x], j = cores[y]; if (g.part[i] === g.part[j] && Math.hypot(a.pos[i * 3] - a.pos[j * 3], a.pos[i * 3 + 1] - a.pos[j * 3 + 1], a.pos[i * 3 + 2] - a.pos[j * 3 + 2]) < 2) close++; }
    assert.equal(close, 0, `${dim}D: simulated nodes on top of each other`);
    // the largest partition is in the middle of the picture, and the picture is centred
    const big = [0, 1, 2].sort((x, y) => a.radii[y] - a.radii[x])[0]; const span = Math.max(...[0, 1, 2].map((p) => Math.abs(a.centres[p * 3]) + a.radii[p]));
    assert.ok(Math.abs(a.centres[big * 3]) < span * 0.5);
  }
  // the graph grew by a few nodes: the layout that existed is the start, the run is short, and what was there stays near
  const first = laidOut(g, 3); const more = generated(900, 3); more.nodes.push(gnode('p0/doc/new1', 'p0'), gnode('p0/doc/new2', 'p0')); more.links.push({ source: 'p0/doc/new1', target: more.nodes[0].id, rel: 'refs' }, { source: 'p0/doc/new2', target: 'p0/doc/new1', rel: 'refs' });
  const g2 = buildModel(more, ['p0', 'p1', 'p2']); const start = new Float32Array(g2.n * 3), has = new Uint8Array(g2.n);
  for (let i = 0; i < g2.n; i++) { const j = g.index.get(g2.nodes[i].id); if (j !== undefined) { has[i] = 1; for (let c = 0; c < 3; c++) start[i * 3 + c] = first.pos[j * 3 + c]; } }
  const warm = laidOut(g2, 3, { start: { 3: start, has } }), cold = laidOut(g2, 3);
  assert.equal(warm.ticks, 70); assert.ok(warm.pos.every(Number.isFinite));
  const moved = (f) => { let s = 0, k = 0; for (let i = 0; i < g2.n; i++) if (has[i]) { const j = g.index.get(g2.nodes[i].id); const p = g2.part[i]; s += Math.hypot((f.pos[i * 3] - f.centres[p * 3]) - (first.pos[j * 3] - first.centres[p * 3]), (f.pos[i * 3 + 1] - f.centres[p * 3 + 1]) - (first.pos[j * 3 + 1] - first.centres[p * 3 + 1]), (f.pos[i * 3 + 2] - f.centres[p * 3 + 2]) - (first.pos[j * 3 + 2] - first.centres[p * 3 + 2])); k++; } return s / k; };
  assert.ok(moved(warm) < Math.max(...first.radii) * 0.12, `a node moved ${moved(warm).toFixed(1)} on average, in a cluster of radius ${Math.max(...first.radii).toFixed(0)}`);
  assert.ok(moved(warm) < moved(cold) * 0.5 || moved(cold) < 1, 'nearer than a layout from scratch');
});

test('graph: beyond a few thousand simulated nodes repulsion goes through a tree, and says what every pair says', () => {
  assert.ok(TREE_FROM >= 1000 && TREE_FROM <= 4000);
  let a = 11; const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  for (const dim of [3, 2]) {
    const N = 700; const X = new Float64Array(N), Y = new Float64Array(N), Z = new Float64Array(N), q = new Float64Array(N), s = new Float64Array(N);
    // clustered, as a graph is: a few dense places and a thin field around them
    for (let i = 0; i < N; i++) { const c = i % 5, spread = i % 3 ? 60 : 500; X[i] = c * 400 + (rnd() - 0.5) * spread; Y[i] = (c % 2) * 300 + (rnd() - 0.5) * spread; Z[i] = dim === 3 ? (rnd() - 0.5) * spread : 0; q[i] = 1 + rnd() * 3; s[i] = 4 + rnd() * 30; }
    const exact = repulsionOf(X, Y, Z, q, s, dim, false), tree = repulsionOf(X, Y, Z, q, s, dim, true);
    let err = 0, mag = 0, worst = 0;
    for (let i = 0; i < N; i++) { const e = Math.hypot(tree.RX[i] - exact.RX[i], tree.RY[i] - exact.RY[i], tree.RZ[i] - exact.RZ[i]), m = Math.hypot(exact.RX[i], exact.RY[i], exact.RZ[i]); err += e; mag += m; worst = Math.max(worst, e / (m + 0.05)); }
    assert.ok(err / mag < 0.03, `${dim}D: the tree is off by ${(100 * err / mag).toFixed(2)}% of the repulsion`);
    assert.ok(worst < 0.5, `${dim}D: one node is off by ${(100 * worst).toFixed(0)}%`);
    // two marks that would touch are pushed apart by exactly what the pair says: a near cell is never taken as one body
    for (let i = 0; i < N; i++) assert.ok(Math.hypot(tree.OX[i] - exact.OX[i], tree.OY[i] - exact.OY[i], tree.OZ[i] - exact.OZ[i]) < 1e-6 * (1 + Math.hypot(exact.OX[i], exact.OY[i], exact.OZ[i])), `${dim}D: overlap of node ${i}`);
    if (dim === 2) for (let i = 0; i < N; i++) assert.equal(tree.RZ[i], 0, 'a plane stays a plane');
    // nodes that share a place are pushed apart, not left on each other and not thrown to infinity: both ways of counting
    X[10] = X[11] = X[12]; Y[10] = Y[11] = Y[12]; Z[10] = Z[11] = Z[12];
    for (const way of [false, true]) { const f = repulsionOf(X, Y, Z, q, s, dim, way);
      for (const i of [10, 11, 12]) assert.ok(Number.isFinite(f.RX[i]) && Number.isFinite(f.RY[i]) && Number.isFinite(f.RZ[i]) && Math.hypot(f.RX[i], f.RY[i], f.RZ[i]) > 0, `${dim}D ${way ? 'tree' : 'pairs'}: node ${i}`);
      assert.ok(Math.hypot(f.RX[10] - f.RX[11], f.RY[10] - f.RY[11], f.RZ[10] - f.RZ[11]) > 1e-3, `${dim}D ${way ? 'tree' : 'pairs'}: two nodes in one place are sent different ways`); }
  }
  // a graph of eleven thousand nodes: more than half are leaves and cost nothing to place
  const g = buildModel(generated(11000, 4), ['p0', 'p1', 'p2', 'p3']); const fam = familyOf(g.n, g.part, g.deg, g.ls, g.lt);
  let leaves = 0; for (let i = 0; i < g.n; i++) if (fam.parent[i] >= 0) leaves++;
  assert.ok(leaves > g.n * 0.5, `${leaves} leaves of ${g.n}`);
  const run = createLayout({ n: g.n, P: 4, part: g.part, deg: g.deg, r: g.r, ls: g.ls, lt: g.lt }, 3); for (let i = 0; i < 6; i++) run.tick();
  assert.ok(run.frame(false).pos.every(Number.isFinite));
});

test('graph: one camera for both views — what is looked at is in the middle, zoom keeps what is under the pointer, a box fits', () => {
  const cam = { yaw: 0.7, pitch: 0.3, dist: 900, tx: 40, ty: -20, tz: 10 }; const W = 1200, H = 800;
  const L = lens(cam, W, H, 500); const near = (a, b, eps = 0.5) => Math.abs(a - b) <= eps;
  let [x, y, d] = projectPoint(L, 40, -20, 10);
  assert.ok(near(x, W / 2) && near(y, H / 2) && near(d, 900, 0.01), 'the point the camera looks at is in the middle of the canvas, at its distance');
  // right is to the right, up is up, and a length at that depth is drawn as unitsPerPx says
  const u = unitsPerPx(cam, H);
  [x, y] = projectPoint(L, 40 + L.right[0] * 100, -20 + L.right[1] * 100, 10 + L.right[2] * 100); assert.ok(near(x, W / 2 + 100 / u) && near(y, H / 2));
  [x, y] = projectPoint(L, 40 + L.up[0] * 100, -20 + L.up[1] * 100, 10 + L.up[2] * 100); assert.ok(near(x, W / 2) && near(y, H / 2 - 100 / u));
  assert.equal(projectPoint(L, L.eye[0] + (L.eye[0] - 40), L.eye[1] + (L.eye[1] + 20), L.eye[2] + (L.eye[2] - 10))[2], -1, 'behind the camera');
  // the picture is centred in what the legend and the controls leave free
  const S = lens(cam, W, H, 500, { x: -30, y: 45 }); [x, y] = projectPoint(S, 40, -20, 10); assert.ok(near(x, W / 2 - 30) && near(y, H / 2 + 45));
  // every node at once: the same places, and the size of each mark
  const pos = Float32Array.from([40, -20, 10, 40 + L.right[0] * 50, -20, 10 + L.right[2] * 50]); const SX = new Float32Array(2), SY = new Float32Array(2), SW = new Float32Array(2), SR = new Float32Array(2);
  projectAll(L, pos, [2, 2], [0, 1], 2, SX, SY, SW, SR);
  assert.ok(near(SX[0], W / 2) && near(SY[0], H / 2) && near(SW[0], 900, 0.01) && near(SR[0], markRadius(2, 900, L.focal, false), 1e-4));
  // a mark never gets smaller than its floor, a verified or waiting one keeps the larger dot, and a large one grows slowly
  assert.equal(markRadius(1, 1e6, L.focal, false), MIN_MARK); assert.equal(markRadius(1, 1e6, L.focal, true), MIN_STRONG);
  assert.ok(markRadius(18, 100, L.focal, false) < (18 * L.focal) / 100 * 0.5 && markRadius(18, 100, L.focal, false) > KNEE);

  // closer about the pointer: the place under it (at the depth looked at) stays under it
  const px = 900, py = 250; const wx = [0, 1, 2].map((c) => [cam.tx, cam.ty, cam.tz][c] + (L.right[c] * (px - W / 2) - L.up[c] * (py - H / 2)) * u);
  const z = { ...cam }; zoomAbout(z, L, 450, px, py); const Lz = lens(z, W, H, 500); [x, y] = projectPoint(Lz, wx[0], wx[1], wx[2]);
  assert.equal(z.dist, 450); assert.ok(near(x, px, 2) && near(y, py, 2), `the place moved to ${x.toFixed(1)}, ${y.toFixed(1)}`);
  // moving: the picture follows the pointer
  const m = { ...cam }; panBy(m, L, 60, -25); [x, y] = projectPoint(lens(m, W, H, 500), 40, -20, 10); assert.ok(near(x, W / 2 + 60, 1) && near(y, H / 2 - 25, 1));

  // a box fits: in two dimensions exactly, in three from wherever the camera stands
  const hx = 700, hy = 300, hz = 400;
  const flat = { yaw: 0, pitch: 0, dist: fitDistance(hx, hy, 0, W, H, 2), tx: 0, ty: 0, tz: 0 }; const Lf = lens(flat, W, H, 800);
  for (const [cx, cy] of [[-hx, -hy], [hx, hy], [hx, -hy]]) { [x, y, d] = projectPoint(Lf, cx, cy, 0); assert.ok(d > 0 && x >= 0 && x <= W && y >= 0 && y <= H, 'a corner of the plane'); }
  assert.ok(projectPoint(Lf, hx, 0, 0)[0] > W * 0.85 || projectPoint(Lf, 0, hy, 0)[1] < H * 0.15, 'and it is not held smaller than it has to be');
  for (const yaw of [0, 0.8, 1.6, 2.4, 3.9]) {
    const c3 = { yaw, pitch: 0.22, dist: fitDistance(hx, hy, hz, W, H, 3), tx: 0, ty: 0, tz: 0 }; const L3 = lens(c3, W, H, 900);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { [x, y, d] = projectPoint(L3, sx * hx * 0.8, sy * hy * 0.8, sz * hz * 0.8); assert.ok(d > 0 && x >= 0 && x <= W && y >= 0 && y <= H, `yaw ${yaw}: a corner is off the canvas (${x.toFixed(0)}, ${y.toFixed(0)})`); }
  }
});

test('graph: the node at a point is the one in front; few nodes are named, the important ones first, and no two names overlap', () => {
  // three marks: 0 and 1 overlap on the canvas (1 is nearer), 2 is elsewhere, 3 is behind the camera
  const SX = Float32Array.from([100, 104, 300, 100]), SY = Float32Array.from([100, 100, 100, 100]), SW = Float32Array.from([900, 500, 700, -1]), SR = Float32Array.from([8, 8, 3, 8]);
  assert.equal(pickAt(101, 100, 4, SX, SY, SW, SR), 1, 'the nearer of two marks under the pointer');
  assert.equal(pickAt(101, 100, 4, SX, SY, SW, SR, Uint8Array.from([1, 0, 1, 1])), 0, 'a node the filter left out is not picked');
  assert.equal(pickAt(308, 100, 4, SX, SY, SW, SR), 2, 'a small mark is picked from a few pixels away'); assert.equal(pickAt(500, 400, 4, SX, SY, SW, SR), -1);
  assert.equal(pickAt(100, 100, 4, Float32Array.from([0, 0, 0, 100]), SY, Float32Array.from([-1, -1, -1, -1]), SR), -1, 'nothing in front of the camera');

  const g = buildModel(generated(600, 2), ['p0', 'p1']); const none = { sel: -1, cursor: -1, on: null, searching: false };
  const order = labelOrder(g, none); const cls = new Map(Array.from(order.ids, (i, k) => [i, order.cls[k]]));
  assert.ok(order.ids.length > 0 && order.ids.length < g.n * 0.5, 'most nodes are never named');
  for (let k = 1; k < order.ids.length; k++) assert.ok(order.cls[k - 1] > order.cls[k] || (order.cls[k - 1] === order.cls[k] && g.deg[order.ids[k - 1]] >= g.deg[order.ids[k]]), 'by class, then by links');
  for (const [i, c] of cls) assert.ok(c === L_WAIT || c === L_VERIFIED || c === L_HUB, `node ${i} has class ${c}`);
  for (let i = 0; i < g.n; i++) if (g.grade[i] === G_VERIFIED && !(g.flags[i] & F_WAIT)) assert.ok(cls.has(i) || order.ids.length === 900);
  // a node is chosen: it comes first, then what waits, then its neighbours
  const hub = Array.from({ length: g.n }, (_, i) => i).sort((a, b) => g.deg[b] - g.deg[a])[0]; const chosen = labelOrder(g, { ...none, sel: hub });
  assert.deepEqual([chosen.ids[0], chosen.cls[0]], [hub, L_TOP]); assert.ok(Array.from(chosen.cls).includes(L_NEAR));
  // a filter: what it left out is not named; a search names what it found
  const on = new Uint8Array(g.n); for (let i = 0; i < g.n; i += 3) on[i] = 1; const found = labelOrder(g, { ...none, on, searching: true });
  assert.ok(Array.from(found.ids).every((i) => on[i] === 1) && found.ids.length > 0);

  // on the canvas: a row of marks 60 px apart, the names 80 px wide — every second name at most, and never two on each other
  const n = g.n; const X = new Float32Array(n), Y = new Float32Array(n), Wd = new Float32Array(n).fill(600), R = new Float32Array(n).fill(6);
  for (let i = 0; i < n; i++) { X[i] = 40 + (i % 25) * 60; Y[i] = 40 + Math.floor(i / 25) * 30; }
  const pick = { ids: order.ids, cls: order.cls, SX: X, SY: Y, SW: Wd, SR: R, w: 1600, h: 900, width: () => 80, taken: [{ x: 0, y: 0, w: 300, h: 60 }], cap: 44, focused: false, maxDepth: Infinity };
  const shown = chooseLabels(pick); assert.ok(shown.length > 5 && shown.length <= 44);
  for (let a = 0; a < shown.length; a++) { const A = shown[a]; assert.ok(A.x >= 8 && A.x + A.w <= 1600 - 8 && A.y >= 8 && A.y + 13 <= 900 - 8, 'inside the canvas');
    assert.ok(!(A.x < 300 && A.y < 60), 'not on what lies over the canvas');
    for (let b = a + 1; b < shown.length; b++) { const B = shown[b]; assert.ok(A.x + A.w <= B.x || B.x + B.w <= A.x || A.y + 13 <= B.y || B.y + 13 <= A.y, `the names of ${A.i} and ${B.i} overlap`); } }
  // a hub too small to carry a name, a node behind the camera, a node that has faded into the ground: none is named
  assert.equal(chooseLabels({ ...pick, SR: new Float32Array(n).fill(2) }).filter((l) => l.cls === L_HUB || l.cls === L_VERIFIED).length, 0);
  assert.equal(chooseLabels({ ...pick, SW: new Float32Array(n).fill(-1) }).length, 0);
  assert.equal(chooseLabels({ ...pick, maxDepth: 500 }).filter((l) => l.cls === L_HUB || l.cls === L_VERIFIED).length, 0);
  // with a node chosen the hubs step back: the chosen node (named whatever it lies on) and its neighbours are what is read
  const focus = chooseLabels({ ...pick, ids: chosen.ids, cls: chosen.cls, focused: true });
  assert.equal(focus[0].i, hub); assert.ok(focus.every((l) => l.cls >= L_NEAR));
});

test('graph: the arrow keys go to the nearest node that way, and skip what a filter left out', () => {
  //      1
  //  3   0   2 ──── 5
  //      4
  const x = [0, 0, 40, -40, 0, 200], y = [0, -40, 0, 0, 40, 5];
  assert.equal(nextInDirection(x, y, 6, 0, [1, 0]), 2); assert.equal(nextInDirection(x, y, 6, 0, [-1, 0]), 3);
  assert.equal(nextInDirection(x, y, 6, 0, [0, -1]), 1); assert.equal(nextInDirection(x, y, 6, 0, [0, 1]), 4);
  assert.equal(nextInDirection(x, y, 6, 2, [1, 0]), 5); assert.equal(nextInDirection(x, y, 6, 5, [1, 0]), -1, 'nothing further that way');
  assert.equal(nextInDirection(x, y, 6, 0, [1, 0], Uint8Array.from([1, 1, 0, 1, 1, 1])), 5, 'a node the filter left out is passed over');
});

test('graph: search, tier, source and the grade switches are one filter', () => {
  const g = buildModel(SMALL, ['actiongate', 'mes']); const none = { q: '', tier: '', source: '', gradesOff: new Set() };
  assert.equal(filterActive(none), false); assert.deepEqual(matchMask(g, none), { on: null, count: 9, first: 0 });
  const ids = (f) => { const m = matchMask(g, { ...none, ...f }); return g.nodes.filter((_, i) => m.on[i]).map((n) => n.id); };
  assert.deepEqual(ids({ q: 'HD-7 › 2' }), ['mes/section/sop.md-s2-assemble'], 'the title is searched');
  assert.deepEqual(ids({ q: '  RULE/ ' }), ['mes/rule/hold', 'mes/rule/draft'], 'the id is searched, any case, spaces around it ignored');
  assert.deepEqual(ids({ tier: 'framework' }), ['ag/doc/design', 'ag/doc/limits']);
  assert.deepEqual(ids({ source: 'mes-llm' }), ['mes/rule/draft']);
  assert.deepEqual(ids({ gradesOff: new Set(['DICTIONARY', 'DRAFT']) }), ['mes/rule/hold', 'mes/doc/loose']);
  assert.deepEqual(ids({ q: 'rule', gradesOff: new Set(['VERIFIED']) }), ['mes/rule/draft'], 'the parts of the filter combine');
  // Enter goes to a node whose id matches before one that only has the word in its title
  const m = matchMask(g, { ...none, q: 'hold' });
  assert.equal(g.nodes[m.first].id, 'mes/rule/hold'); assert.equal(m.count, 1);
  const t = matchMask(g, { ...none, q: 'limits' }); assert.equal(g.nodes[t.first].id, 'ag/doc/limits');
  assert.deepEqual([matchMask(g, { ...none, q: 'no such node' }).count, matchMask(g, { ...none, q: 'no such node' }).first], [0, -1]);
});

const RGBS = { canvas: [0.1, 0.1, 0.1], wire: [0.4, 0.4, 0.4], verified: [1, 1, 1], person: [1, 0.4, 0], parts: [[0.6, 0.5, 1], [0.2, 0.8, 0.7]] };
test('graph: a partition is a hue, a grade is a form, and orange is what waits for a person and nothing else', () => {
  const g = buildModel(SMALL, ['actiongate', 'mes'], new Set(['mes/doc/loose'])); const at = (id) => g.index.get(id);
  const { style, strong } = markStyle(g); const form = (id) => style[at(id) * 2], flags = (id) => style[at(id) * 2 + 1];
  // four forms, by grade
  assert.deepEqual([form('mes/rule/hold'), form('mes/doc/sop'), form('mes/doc/loose'), form('mes/rule/draft')], [G_VERIFIED, G_DICTIONARY, G_INFERRED, G_DRAFT]);
  // a node to verify again carries the ring; a verified node and a waiting one keep the larger dot at any distance
  assert.deepEqual([flags('mes/doc/loose'), flags('mes/rule/draft'), flags('mes/rule/hold'), flags('mes/doc/sop')], [M_AGAIN | M_STRONG, M_STRONG, M_STRONG, 0]);
  assert.deepEqual(Array.from(strong), g.nodes.map((n) => (['mes/rule/hold', 'mes/rule/draft', 'mes/doc/loose'].includes(n.id) ? 1 : 0)));
  const { nodes, links } = paint(g, RGBS); const rgb = (id) => Array.from(nodes.subarray(at(id) * 4, at(id) * 4 + 3)); const byte = (v) => Math.round(v * 255);
  const toned = (hue, deg) => hue.map((c, k) => byte(RGBS.canvas[k] + (c - RGBS.canvas[k]) * toneOf(deg)));
  // a node carries its partition's hue, fuller the more links it holds
  assert.deepEqual(rgb('mes/doc/sop'), toned(RGBS.parts[1], 5)); assert.deepEqual(rgb('ag/doc/design'), toned(RGBS.parts[0], 1));
  assert.ok(toneOf(0) < toneOf(4) && toneOf(4) < toneOf(16) && toneOf(400) === 1);
  // two things are not a partition's hue: a verified node is ink, a node pending review is the person's orange
  assert.deepEqual(rgb('mes/rule/hold'), RGBS.verified.map(byte)); assert.deepEqual(rgb('mes/rule/draft'), RGBS.person.map(byte));
  // a node to verify again keeps its own colour: its orange is the ring the shader draws around it
  assert.deepEqual(rgb('mes/doc/loose'), toned(RGBS.parts[1], 0));
  const orange = g.nodes.filter((n) => rgb(n.id).join() === RGBS.person.map(byte).join()).map((n) => n.id); assert.deepEqual(orange, ['mes/rule/draft'], 'nothing else is orange');
  // a stale node is half as strong
  const st = buildModel({ nodes: [gnode('a/doc/s', 'a', { stale: true }), gnode('a/doc/t', 'a')], links: [] }, ['a']); const sp = paint(st, RGBS).nodes;
  assert.ok(Math.abs((sp[0] - byte(RGBS.canvas[0])) * 2 - (sp[4] - byte(RGBS.canvas[0]))) <= 2);
  // links: most of the partition's hue; the one between two partitions takes none and is marked (it is drawn dashed)
  const cross = Array.from(g.lcross).indexOf(1); assert.deepEqual(Array.from(links.subarray(cross * 4, cross * 4 + 4)), [...RGBS.wire.map(byte), LINK_CROSS]);
  const inner = Array.from(g.lcross).indexOf(0); assert.equal(links[inner * 4 + 3], 0); assert.notDeepEqual(Array.from(links.subarray(inner * 4, inner * 4 + 3)), RGBS.wire.map(byte));
  // a partition the server did not list has no hue: the wire's tone
  assert.deepEqual(Array.from(paint(buildModel({ nodes: [gnode('x/doc/1', 'x')], links: [] }, []), { ...RGBS, parts: [] }).nodes.subarray(0, 3)), toned(RGBS.wire, 0));
  // colours come from the tokens as text
  assert.deepEqual(rgbOf('#FF6600'), [1, 0.4, 0]); assert.deepEqual(rgbOf('#fff'), [1, 1, 1]); assert.deepEqual(rgbOf(' rgb(255, 102 0) '), [1, 0.4, 0]); assert.deepEqual(rgbOf('#19191980'), [25 / 255, 25 / 255, 25 / 255]);
  assert.equal(rgbOf('currentColor'), null); assert.equal(rgbOf(''), null);
  // a mark grows with the root of its links; a verified node is never small
  assert.ok(nodeRadius(400, G_DICTIONARY) > nodeRadius(1, G_DICTIONARY) * 4 && nodeRadius(100000, G_DICTIONARY) <= 18 && nodeRadius(0, G_VERIFIED) >= 3 && nodeRadius(0, G_VERIFIED) > nodeRadius(0, G_DICTIONARY));
});

test('graph: a chosen node and its neighbours stand out, the rest recedes; what a filter left out is a ghost', () => {
  const g = buildModel(SMALL, ['actiongate', 'mes']); const at = (id) => g.index.get(id); const none = { sel: -1, hover: -1, cursor: -1, on: null };
  assert.ok(nodeStates(g, none).every((s) => s === S_PLAIN));
  const sel = nodeStates(g, { ...none, sel: at('mes/rule/hold') });
  assert.equal(sel[at('mes/rule/hold')], S_FOCUS);
  for (const id of ['mes/doc/sop', 'mes/rule/draft', 'ag/doc/limits']) assert.equal(sel[at(id)], S_NEAR, id);
  for (const id of ['mes/doc/loose', 'ag/doc/design', 'mes/section/sop.md-s1-prepare']) assert.equal(sel[at(id)], S_DIM, id);
  // the node under the pointer is ringed (a thin ring while another is chosen); the one the keyboard is on has its own ring
  assert.equal(nodeStates(g, { ...none, hover: at('mes/doc/loose') })[at('mes/doc/loose')], S_FOCUS);
  assert.equal(nodeStates(g, { ...none, sel: at('mes/rule/hold'), hover: at('mes/doc/loose') })[at('mes/doc/loose')], S_NEAR);
  assert.equal(nodeStates(g, { ...none, cursor: at('mes/doc/loose') })[at('mes/doc/loose')], S_CURSOR);
  assert.equal(nodeStates(g, { ...none, sel: at('mes/rule/hold'), cursor: at('mes/rule/hold') })[at('mes/rule/hold')], S_FOCUS, 'the chosen node stays the chosen node');
  // a filter wins over everything: what it left out is a ghost, and so are the links to it
  const on = Uint8Array.from(g.nodes.map((n) => (n.domain === 'mes' ? 1 : 0))); const f = nodeStates(g, { ...none, sel: at('mes/rule/hold'), on });
  assert.equal(f[at('ag/doc/limits')], S_GHOST); assert.equal(f[at('mes/doc/sop')], S_NEAR);
  const lo = linksOn(g, on); assert.equal(lo.reduce((s, v) => s + v, 0), g.m - 2, 'the link inside the other partition and the one across are faint'); assert.ok(linksOn(g, null).every((v) => v === 1));
  // the links drawn over everything: the chosen node's, each neighbour once, without what the filter left out
  assert.deepEqual(Array.from(litLinks(g, at('mes/rule/hold'), null)).filter((_, k) => k % 2).sort(), [at('mes/doc/sop'), at('mes/rule/draft'), at('ag/doc/limits')].sort());
  assert.equal(litLinks(g, at('mes/rule/hold'), on).length, 4); assert.equal(litLinks(g, -1, null).length, 0); assert.equal(litLinks(g, at('ag/doc/limits'), on).length, 0);
  // the same array can be written into again
  const buf = new Float32Array(g.n); assert.equal(nodeStates(g, none, buf), buf);
});

test('graph: every mark keeps 3:1 against the ground and every name 4.5:1, in both themes; a remembered layout survives storage', () => {
  const low = []; const toHex = (c) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    const ground = rgbOf(t['--canvas']);
    // the marks: every partition's hue as a leaf carries it (the least it is drawn with), ink, the person's orange
    for (let i = 1; i <= 6; i++) { const hue = rgbOf(t[`--p-${i}`]); const leaf = toHex(hue.map((c, k) => ground[k] + (c - ground[k]) * toneOf(0))); const r = contrast(leaf, t['--canvas']); if (r < 3) low.push(`${name}: a leaf in --p-${i} = ${r.toFixed(2)} (needs 3)`); }
    for (const fg of ['--g-verified', '--person-line', '--text']) { const r = contrast(t[fg], t['--canvas']); if (r < 3) low.push(`${name}: ${fg} = ${r.toFixed(2)} (needs 3)`); }
    // the names and the captions
    for (const fg of ['--text', '--text-2', '--person-text', '--text-3']) { const r = contrast(t[fg], t['--canvas']); if (r < 4.5) low.push(`${name}: ${fg} on --canvas = ${r.toFixed(2)} (needs 4.5)`); }
    for (const [fg, bg, min] of [['--text-2', '--surface', 4.5], ['--person-text', '--surface', 4.5], ['--g-dictionary', '--surface', 3]]) { const r = contrast(t[fg], t[bg]); if (r < min) low.push(`${name}: ${fg} on ${bg} = ${r.toFixed(2)} (needs ${min})`); }
  }
  assert.deepEqual(low, []);
  // positions as text and back, exactly; anything else is no layout
  const a = Float32Array.from([0, 1.5, -2.25, 1e-3, 123456.75, -0]); const text = packFloats(a);
  assert.deepEqual(Array.from(unpackFloats(text, 6)), Array.from(a)); assert.equal(typeof text, 'string');
  const big = new Float32Array(40000).map((_, i) => Math.sin(i) * 1000); assert.deepEqual(Array.from(unpackFloats(packFloats(big), 40000)), Array.from(big));
  assert.equal(unpackFloats(text, 5), null, 'another number of nodes'); assert.equal(unpackFloats('not base64 !', 3), null); assert.equal(unpackFloats(undefined, 6), null);
  assert.equal(unpackFloats(packFloats(Float32Array.from([1, NaN, 3])), 3), null, 'a number that is not finite');
});

import { clampSplit, splitKey, readSplit, saveSplit, SPLIT_STEP } from '../src/lib/split.ts';
import { Splitter, SPLIT_SHARE } from '../src/components/Splitter.tsx';
test('a panel is as wide as a person drags its divider: within its range, never more than its share, and the divider has a keyboard', () => {
  const R = { min: 280, max: 720, base: 340 };
  assert.equal(clampSplit(100, R), 280); assert.equal(clampSplit(5000, R), 720); assert.equal(clampSplit(411.6, R), 412); assert.equal(clampSplit(NaN, R), 340);
  // the other side needs its share: a narrow layout gives less than the range allows, but never less than the least
  assert.equal(clampSplit(700, R, 500), 500); assert.equal(clampSplit(700, R, 120), 280);
  // a window splitter: Left moves the divider left (the panel after it grows), Right the other way; Shift goes farther
  assert.equal(splitKey('ArrowLeft', false, 340, R), 340 + SPLIT_STEP); assert.equal(splitKey('ArrowRight', false, 340, R), 340 - SPLIT_STEP);
  assert.equal(splitKey('ArrowLeft', true, 340, R), 340 + SPLIT_STEP * 4); assert.equal(splitKey('ArrowRight', true, 300, R), 280, 'not past the least');
  assert.equal(splitKey('ArrowLeft', false, 716, R), 720); assert.equal(splitKey('ArrowLeft', false, 490, R, 500), 500, 'not past what the layout can give');
  assert.deepEqual([splitKey('Home', false, 500, R), splitKey('End', false, 500, R), splitKey('End', false, 500, R, 600), splitKey('Enter', false, 500, R)], [280, 720, 600, 340]);
  assert.equal(splitKey('a', false, 500, R), null); assert.equal(splitKey('Tab', false, 500, R), null);
  // the width a person left is kept; without storage, or with something else stored, it is the base width
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'); const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); } } });
  try {
    assert.equal(readSplit('k', R), 340); saveSplit('k', 512.4); assert.equal(store.get('k'), '512'); assert.equal(readSplit('k', R), 512);
    store.set('k', '9999'); assert.equal(readSplit('k', R), 720); store.set('k', 'wide'); assert.equal(readSplit('k', R), 340); store.set('k', '-5'); assert.equal(readSplit('k', R), 340);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
    assert.equal(readSplit('k', R), 340); assert.doesNotThrow(() => saveSplit('k', 400));
  } finally { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage; }
  // the divider: a separator with a value, one tab stop, named for what it sets
  const html = renderToStaticMarkup(createElement(Splitter, { value: 412, range: R, onChange: () => {}, label: 'Width of the node panel', className: 'g-split' }));
  assert.match(html, /^<div class="split g-split" role="separator" aria-orientation="vertical" aria-label="Width of the node panel" aria-valuemin="280" aria-valuemax="720" aria-valuenow="412" aria-valuetext="412 pixels" tabindex="0"/);
  assert.ok(SPLIT_SHARE > 0.4 && SPLIT_SHARE < 0.75);
  // the Graph screen: the divider stands between the picture and the node panel, the width goes to the layout as one variable, and it is kept
  const screen = readFileSync(new URL('../src/screens/Graph.tsx', import.meta.url), 'utf8'), css = readFileSync(new URL('../src/styles/graph.css', import.meta.url), 'utf8');
  assert.match(screen, /<\/section>\s*<Splitter className="g-split"[^>]*onCommit=\{\(px\) => saveSplit\(SIDE_KEY, px\)\}[^>]*\/>\s*<GraphDetail/);
  assert.match(screen, /className="g-wrap" style=\{\{ '--g-side': `\$\{side\}px` \}/); assert.match(css, /\.g-wrap \{[^}]*min\(var\(--g-side, 340px\), 60%\)/);
  // where the panel lies under the picture there is nothing to drag
  assert.match(css, /@media \(max-width: 1099px\) \{[\s\S]*?\.g-split \{ display: none; \}/);
});

test('graph: the screen reads its colours from the tokens, keeps storage optional, stops under reduced motion and gives the keyboard a way in', () => {
  const source = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
  const view = source('lib/graph-view.ts'), gl = source('lib/graph-gl.ts'), model = source('lib/graph.ts'), screen = source('screens/Graph.tsx');
  // every colour of the picture is resolved from a token; the partitions from their slots
  for (const token of ['--canvas', '--g-verified', '--wire', '--person-line', '--person-text', '--text', '--text-2', '--font-mono']) assert.ok(view.includes(`'${token}'`), token);
  assert.ok(view.includes('parts: this.hueTokens.map(v)'));
  assert.doesNotMatch(gl, /#[0-9a-fA-F]{6}\b|rgba?\(\s*\d/, 'no colour is written into the renderer');
  // the orange has two places and no other: the colour of a node pending review (the model), the ring of a node to verify again (the shader)
  assert.equal((model.match(/p\.person\b/g) || []).length, 1); assert.equal((gl.match(/uPerson \* e/g) || []).length, 1);
  // depth is size and fading into the ground: no glow, no gradient, no shadow
  assert.doesNotMatch(gl + view, /shadowBlur|createRadialGradient|createLinearGradient|bloom/i);
  // the remembered layout and the remembered view are conveniences: every storage access sits in a try
  for (const [name, text] of [['view', view], ['screen', screen]]) { const stores = text.split('\n').filter((l) => /localStorage\.\w+\(/.test(l)); assert.ok(stores.length >= 2, name); for (const l of stores) assert.match(l, /try\s*\{[^}]*localStorage\.|^\s*(const c = JSON\.parse\(localStorage)/, l.trim().slice(0, 90)); }
  assert.match(view, /private loadCache[\s\S]{0,120}try \{/);
  // nothing turns and nothing eases under reduced motion; the turn stops while a node is chosen, a pointer is down or the keyboard is in the picture
  assert.ok(view.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
  assert.match(view, /private turning\(\): boolean \{ return this\.dim === 3 && this\.turn && this\.shown && !this\.pointers\.size && this\.sel < 0 && !this\.keyboard && !reduced\(\); \}/);
  // a browser without WebGL 2 is told so, in words; a lost context is built again
  assert.ok(view.includes("this.setState('unsupported')") && screen.includes("layout === 'unsupported'") && /cannot draw the graph/.test(screen));
  assert.ok(gl.includes("'webglcontextlost'") && gl.includes("'webglcontextrestored'"));
  // the canvas is a tab stop with a description and a live line; the names over it take no pointer and are hidden from assistive technology
  assert.match(screen, /<canvas[^>]*className="g-canvas"[^>]*tabIndex=\{0\}[^>]*aria-describedby="g-help"/); assert.match(screen, /role="status" aria-live="polite">\{said\}/);
  assert.match(screen, /<canvas ref=\{overRef\} className="g-over" aria-hidden="true" \/>/); assert.match(source('styles/graph.css'), /\.g-over \{[^}]*pointer-events: none/);
  for (const key of ['ArrowRight', "'Enter'", "'Escape'", "'+'", "'0'"]) assert.ok(view.includes(key), `no ${key} key`);
  // a partition is written as its id over the picture too
  assert.doesNotMatch(view, /toUpperCase\(\)/);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The Pipeline screen (screens/Pipeline.tsx, components/pipeline/*, lib/pipeline.ts): what a row, a line of the event
// log and the run history draw, from what the server sends and nothing else.
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
import {
  stagesOf, farOf, farText, applyEvents, idleStream, streamStatus, filterLog, lastRunBy, rowRun, isForced, rememberForced, batchPlace, batchProgress,
  batchOutcome, sourceMatches, sourceHas, wantDense, DENSE_FROM, fmtTook, leadReason, reasonCode, ZERO,
} from '../src/lib/pipeline.ts';
import { SourceRow, SourceHeads } from '../src/components/pipeline/SourceRows.tsx';
import { EventPanel } from '../src/components/pipeline/EventLog.tsx';
import { RunHistory } from '../src/components/pipeline/RunHistory.tsx';
import { roveTo } from '../src/components/pipeline/rove.ts';

const cnt = (o = {}) => ({ ...ZERO, ...o });
const aRun = (o = {}) => ({ runId: 'run-7', sourceId: 'mes-sop', startedAt: '2026-01-05T10:00:00.000Z', finishedAt: '2026-01-05T10:00:00.420Z', status: 'done', counts: cnt(), ...o });
const unit = (unitKey, status = 'processed', drafts = 1, extra = {}) => ({ type: 'unit', unitKey, status, drafts, ...extra });
const node = (id, created = true) => ({ type: 'node', id, grade: 'DICTIONARY', tier: 'tenant', nodeType: 'doc', title: id, unitKey: 'a.md', created });
const reject = (id, reasons) => ({ type: 'reject', id, unitKey: 'a.md', reasons });

test('a row shows the counters the run carries, stage by stage; the gate sums its three outcomes', () => {
  const [capture, extract, gate, promote] = stagesOf(cnt({ captured: 13, extracted: 13, promoted: 2, protected: 11 }));
  assert.deepEqual([capture.n, capture.unit, capture.on], [13, 'units', true]);
  assert.deepEqual([extract.n, extract.unit, extract.notes], [13, 'drafts', []]);
  assert.equal(gate.n, 13, 'promoted + protected + rejected');
  assert.deepEqual(gate.notes.map((n) => [n.n, n.label, n.tone]), [[0, 'rejected', undefined], [11, 'protected', 'kept']], 'rejected is written also at zero, and never red at zero');
  assert.deepEqual([promote.n, promote.unit, promote.on], [2, 'written', true]);
  // nothing changed: the units were captured and skipped; the gate and the store were never reached and say nothing
  const same = stagesOf(cnt({ captured: 7, unchanged: 7 }));
  assert.deepEqual(same.map((s) => s.on), [true, true, false, false]);
  assert.deepEqual(same[1].notes.map((n) => `${n.n} ${n.label}`), ['7 unchanged']);
  assert.deepEqual(same[2].notes, [], 'a gate that was not reached does not claim "0 rejected"');
  // refusals and failures are the only red, and each leads to the lines that carry its reason
  const bad = stagesOf(cnt({ captured: 5, extracted: 6, failed: 1, promoted: 3, rejected: 3, stale: 2 }));
  assert.deepEqual(bad[1].notes.find((n) => n.label === 'failed'), { n: 1, label: 'failed', tone: 'refuse', show: 'unit' });
  assert.deepEqual(bad[2].notes[0], { n: 3, label: 'rejected', tone: 'refuse', show: 'reject' });
  assert.deepEqual(bad[3].notes, [{ n: 2, label: 'stale', show: 'stale' }]);
  assert.equal(stagesOf(cnt({ captured: 1, extracted: 1, promoted: 1 }))[0].unit, 'unit');
  // a run recorded before the server counted protected nodes has no such counter: it is read as zero, not as NaN
  const old = { captured: 2, unchanged: 0, extracted: 2, promoted: 2, rejected: 0, stale: 0, failed: 0 };
  assert.equal(stagesOf(old)[2].n, 2);
});

test('the four squares say how far an event got; a refusal, a conflict and a store error stop at different squares', () => {
  assert.deepEqual(farOf(unit('a.md')), ['on', 'on', '', '']);
  assert.deepEqual(farOf(unit('a.md', 'unchanged', 0)), ['on', '', '', '']);
  assert.deepEqual(farOf(unit('a.md', 'failed', 0, { error: 'x' })), ['on', 'no', '', ''], 'the unit was captured; its extraction failed');
  assert.deepEqual(farOf(node('a/b')), ['on', 'on', 'on', 'on']);
  assert.deepEqual(farOf({ type: 'protected', id: 'a/b', unitKey: 'a.md' }), ['on', 'on', 'on', ''], 'kept by the gate: nothing was written');
  assert.deepEqual(farOf(reject('a/b', ['dangling-link:a/c'])), ['on', 'on', 'no', '']);
  assert.deepEqual(farOf(reject('a/b', ['verified-protected', 'verified-foreign:x.md@old'])), ['on', 'on', 'hu', ''], 'a person must resolve it');
  assert.deepEqual(farOf(reject('a/b', ['store-error:EACCES'])), ['on', 'on', 'on', 'no']);
  assert.deepEqual(farOf({ type: 'stale', id: 'a/b', unitKey: 'a.md' }), ['', '', '', '']);
  assert.equal(farOf({ type: 'run-start', run: aRun() }), null);
  assert.equal(farText(['on', 'on', 'hu', '']), 'capture reached, extract reached, gate waits for a person, promote not reached');
});

test('the counters of a watched run are counted from its events: a replayed run-start is not a baseline', () => {
  // the server serialises the run inside run-start when it sends it, so a replay carries the counters the run has now
  const final = cnt({ captured: 2, extracted: 2, promoted: 1, rejected: 1 });
  const replay = [{ type: 'run-start', run: aRun({ counts: final }) }, unit('a.md'), unit('b.md'), node('s/a'), reject('s/b', ['id-collision:b.md@other'])];
  let s = applyEvents(idleStream('run-7'), replay, 100);
  assert.equal(s.complete, true);
  assert.deepEqual(s.counts, final, 'two units are two units, not four');
  assert.equal(s.run.status, 'running', 'the status inside run-start is not the run\'s outcome');
  assert.equal(streamStatus(s), 'live');
  assert.deepEqual([s.created, s.rewritten, s.seen.unit, s.seen.reject], [1, 0, 2, 1]);
  // the run's own record closes the count
  s = applyEvents(s, [{ type: 'run-end', run: aRun({ counts: cnt({ ...final, stale: 3 }) }) }], 200);
  assert.equal(s.counts.stale, 3);
  assert.equal(streamStatus(s), 'done');
  // a stream that begins after the server dropped the run's first events cannot count the run
  const late = applyEvents(idleStream('run-7'), [unit('z.md'), node('s/z')], 0);
  assert.equal(late.complete, false);
  // a stream that closed without the run's end is lost, never done
  assert.equal(streamStatus({ ...late, phase: 'ended' }), 'lost');
  assert.equal(streamStatus(idleStream(null)), 'idle');
  assert.equal(streamStatus(idleStream('run-7')), 'connecting');
  assert.equal(streamStatus(applyEvents(idleStream('r'), [{ type: 'run-start', run: aRun() }, { type: 'run-end', run: aRun({ status: 'failed', error: 'ENOENT' }) }])), 'failed');
});

test('a rejected draft is counted once, under the reason that decides what it is', () => {
  assert.deepEqual(leadReason(['verified-protected', 'verified-foreign:a.md@docs']), { code: 'verified-foreign', kind: 'conflict' });
  assert.deepEqual(leadReason(['bad-tier-format', 'dangling-link:a/b']), { code: 'bad-tier-format', kind: 'refused' });
  assert.deepEqual(leadReason(['store-error:EACCES: permission denied']), { code: 'store-error', kind: 'error' });
  assert.equal(reasonCode('tier-not-allowed:vendor'), 'tier-not-allowed');
  const s = applyEvents(idleStream('r'), [{ type: 'run-start', run: aRun() }, reject('a/1', ['dangling-link:x/y']), reject('a/2', ['dangling-link:x/z', 'no-title']), reject('a/3', ['verified-protected', 'id-collision:c.md@other'])]);
  assert.deepEqual(s.reasons, [{ code: 'dangling-link', n: 2, kind: 'refused' }, { code: 'id-collision', n: 1, kind: 'conflict' }]);
  assert.equal(s.reasons.reduce((n, r) => n + r.n, 0), s.counts.rejected, 'the codes add up to the rejections');
});

test('the log keeps its newest lines and says how many it let go; a filter keeps the run\'s first and last line', () => {
  const many = [{ type: 'run-start', run: aRun() }, ...Array.from({ length: 30 }, (_, i) => unit(`u${i}.md`)), node('s/a'), { type: 'run-end', run: aRun({ counts: cnt({ captured: 30, extracted: 30, promoted: 1 }) }) }];
  const s = applyEvents(idleStream('r'), many, 0, 10);
  assert.equal(s.log.length, 10);
  assert.equal(s.dropped, 23);
  assert.equal(s.total, 33);
  assert.equal(s.counts.captured, 30, 'the counters include the lines that are no longer kept');
  assert.deepEqual(s.log.map((x) => x.n), [23, 24, 25, 26, 27, 28, 29, 30, 31, 32], 'a line keeps its number, so nothing is drawn again');
  const all = applyEvents(idleStream('r'), many, 0);
  assert.deepEqual(filterLog(all.log, 'node').map((x) => x.e.type), ['run-start', 'node', 'run-end']);
  assert.equal(filterLog(all.log, 'all').length, 33);
});

test('a row draws the run it knows best: the stream for its own run, the server\'s answer to a start, else the list', () => {
  const src = { id: 'mes-sop', activeRun: null };
  const listed = aRun({ runId: 'run-3', startedAt: '2026-01-05T09:00:00.000Z', counts: cnt({ captured: 13, unchanged: 13 }) });
  const none = idleStream(null);
  assert.deepEqual(rowRun(src, listed, none), { run: listed, live: false });
  assert.deepEqual(rowRun(src, undefined, none), { live: false }, 'no run listed: nothing is drawn for it');
  // the page started a run and the server answered: the row is running before any event arrives
  const begun = aRun({ runId: 'run-9', status: 'running', finishedAt: undefined, counts: cnt({ captured: 1 }) });
  const started = rowRun(src, listed, idleStream('run-9'), begun);
  assert.equal(started.live, true);
  assert.equal(started.run.runId, 'run-9');
  // its events arrive: the counters are the stream's
  let s = applyEvents(idleStream('run-9'), [{ type: 'run-start', run: begun }, unit('a.md'), unit('b.md'), node('s/a')], 0);
  assert.deepEqual([rowRun(src, listed, s, begun).live, rowRun(src, listed, s, begun).run.counts.captured], [true, 2]);
  // it ends: the row shows the final record at once, whatever the list still says
  s = applyEvents(s, [{ type: 'run-end', run: aRun({ runId: 'run-9', counts: cnt({ captured: 2, extracted: 2, promoted: 1 }) }) }], 0);
  assert.deepEqual([rowRun(src, listed, s, begun).live, rowRun(src, listed, s, begun).run.status], [false, 'done']);
  // the stream of the started run could not be read (nothing ever arrived, or it broke off): the row falls back to what the server lists
  assert.equal(rowRun(src, listed, { ...idleStream('run-9'), phase: 'gone' }, begun).run.runId, 'run-3');
  assert.equal(rowRun(src, listed, { ...applyEvents(idleStream('run-9'), [{ type: 'run-start', run: begun }, unit('a.md')], 0), phase: 'lost' }, begun).run.runId, 'run-3');
  // the list already says how the started run ended
  assert.deepEqual(rowRun(src, aRun({ runId: 'run-9', status: 'failed', error: 'x' }), idleStream(null), begun).live, false);
  // of the record inside run-start only its identity is kept: a replay carries the end time and the outcome of the finished run
  const replayed = applyEvents(idleStream('run-9'), [{ type: 'run-start', run: aRun({ runId: 'run-9', status: 'failed', error: 'late', finishedAt: '2026-01-05T10:00:09.000Z' }) }], 0).run;
  assert.deepEqual([replayed.status, replayed.finishedAt, replayed.error], ['running', undefined, undefined]);
  // another run of this source is active that the list does not carry yet: running, with no figures borrowed from the old run
  assert.deepEqual(rowRun({ id: 'mes-sop', activeRun: 'run-12' }, listed, none), { live: true });
  assert.deepEqual(rowRun({ id: 'mes-sop', activeRun: 'starting' }, undefined, none), { live: true });
  // a stream of another source changes nothing here
  assert.deepEqual(rowRun({ id: 'product-docs', activeRun: null }, undefined, s, begun), { live: false });
  // the list is merged with the ends the page has seen itself
  const merged = lastRunBy([listed, aRun({ runId: 'run-1', startedAt: '2026-01-05T08:00:00.000Z' })], [aRun({ runId: 'run-9', startedAt: '2026-01-05T10:00:00.000Z' })]);
  assert.equal(merged.get('mes-sop').runId, 'run-9');
  assert.equal(lastRunBy(undefined).size, 0);
});

test('a run is called forced only when that is known: from the batch, or from this page\'s own request', () => {
  const batch = { batchId: 'b1', domain: null, force: true, startedAt: '2026-01-05T10:00:00.000Z', queued: ['c', 'd'], skipped: [{ sourceId: 'e', reason: 'ondemand (on demand only — cost)' }], done: [{ sourceId: 'a', runId: 'run-1', status: 'done' }], current: { sourceId: 'b', runId: 'run-2' }, status: 'running' };
  assert.equal(isForced('run-1', batch), true);
  assert.equal(isForced('run-2', batch), true);
  assert.equal(isForced('run-5', batch), false, 'a run outside the batch is not known to be forced');
  assert.equal(isForced('run-1', { ...batch, force: false }), false);
  assert.equal(isForced('run-77', null), false);
  rememberForced('run-77');
  assert.equal(isForced('run-77', null), true);
  // where a source stands in the batch
  assert.deepEqual(batchPlace(batch, 'b'), { state: 'current' });
  assert.deepEqual(batchPlace(batch, 'c'), { state: 'queued', place: 1, of: 2 });
  assert.deepEqual(batchPlace(batch, 'd'), { state: 'queued', place: 2, of: 2 });
  assert.deepEqual(batchPlace(batch, 'e'), { state: 'skipped', reason: 'ondemand (on demand only — cost)' });
  assert.equal(batchPlace(batch, 'a'), null);
  assert.equal(batchPlace(null, 'a'), null);
  const over = { ...batch, status: 'cancelled', queued: [], current: null };
  assert.equal(batchPlace(over, 'c'), null, 'a batch that is over queues nothing');
  assert.equal(batchPlace(over, 'e', aRun({ sourceId: 'e', startedAt: '2026-01-05T11:00:00.000Z' })), null, 'the source ran since: the old skip is history');
  assert.deepEqual(batchProgress(batch), { done: 1, total: 4 });
  assert.deepEqual(batchOutcome({ ...over, done: [{ sourceId: 'a', runId: 'r1', status: 'done' }, { sourceId: 'b', runId: 'r2', status: 'failed' }] }), [{ label: 'done', n: 1 }, { label: 'failed', n: 1 }, { label: 'skipped', n: 1 }]);
});

test('finding sources among many, and when the rows are drawn compact', () => {
  const s = { id: 'plant-north-procedures', domain: 'plant-north', ns: 'pnproc', tier: 'tenant', activeRun: null };
  assert.equal(sourceHas(s, ''), true);
  assert.equal(sourceHas(s, 'north proc'), true, 'every word typed must be found');
  assert.equal(sourceHas(s, 'north quality'), false);
  assert.equal(sourceHas(s, 'TENANT'), true);
  assert.equal(sourceMatches('running', { live: true }), true, 'a row that draws a running run is running, whatever the polled source says');
  assert.equal(sourceMatches('running', { live: false, run: aRun() }), false);
  assert.equal(sourceMatches('rejected', { live: false, run: aRun({ counts: cnt({ rejected: 2 }) }) }), true);
  assert.equal(sourceMatches('rejected', { live: false }), false);
  assert.equal(sourceMatches('failed', { live: false, run: aRun({ status: 'failed' }) }), true);
  assert.equal(sourceMatches('failed', { live: false, run: aRun({ counts: cnt({ failed: 1 }) }) }), true, 'a run that finished with failed units counts as failed here');
  assert.equal(sourceMatches('failed', { live: false, run: aRun() }), false);
  assert.equal(wantDense(DENSE_FROM, null), false);
  assert.equal(wantDense(DENSE_FROM + 1, null), true);
  assert.equal(wantDense(4, 370), true, 'four roomy rows do not fit above the event log on a short window');
  assert.equal(wantDense(4, 560), false);
  assert.equal(wantDense(1, 60), false, 'one source is never squeezed');
});

test('how long a run took, from its two timestamps', () => {
  assert.equal(fmtTook('2026-01-05T10:00:00.000Z', '2026-01-05T10:00:00.032Z'), '32 ms');
  assert.equal(fmtTook('2026-01-05T10:00:00.000Z', '2026-01-05T10:00:01.400Z'), '1.4 s');
  assert.equal(fmtTook('2026-01-05T10:00:00.000Z', '2026-01-05T10:00:42.000Z'), '42 s');
  assert.equal(fmtTook('2026-01-05T10:00:00.000Z', '2026-01-05T10:02:05.900Z'), '2 m 05 s');
  assert.equal(fmtTook('2026-01-05T10:00:00.000Z', undefined), '', 'a run that has not finished took no time yet');
  assert.equal(fmtTook('x', 'y'), '');
});

const line = (e, props = {}) => renderToStaticMarkup(createElement(Line, { e, ...props }));
test('an event line: a refusal is red with its reasons, a protected node says it was kept, a failed run carries its error', () => {
  const refused = line(reject('sop/doc/x', ['dangling-link:sop/doc/y', 'no-title']));
  assert.match(refused, /data-reject="refused"/);
  assert.match(refused, /class="pl-ev is-reject"/);
  assert.match(refused, /dangling-link:sop\/doc\/y, no-title/, 'every reason the gate gave is on the line');
  assert.match(refused, /refused by the promotion gate/);
  assert.match(refused, /<i class="is-on"><\/i><i class="is-on"><\/i><i class="is-no"><\/i><i><\/i>/);
  const error = line(reject('sop/doc/x', ['store-error:EACCES']));
  assert.match(error, /data-reject="error"[\s\S]*store error — the node was not written/);
  const conflict = line(reject('sop/doc/x', ['verified-protected', 'verified-foreign:x.md@old']));
  assert.match(conflict, /class="pl-ev is-conflict"/);
  assert.match(conflict, /<i class="is-hu"><\/i>/);
  const kept = line({ type: 'protected', id: 'sop/doc/gate-principles', unitKey: 'g.md' });
  assert.match(kept, /class="pl-ev-w">protected<[\s\S]*the existing VERIFIED node was kept, nothing was written/);
  assert.match(kept, /aria-label="VERIFIED/);
  const failedUnit = line(unit('prd.md', 'failed', 0, { error: 'markdown: front matter is not closed' }));
  assert.match(failedUnit, /class="pl-ev is-unit is-fail"[\s\S]*extraction failed: markdown: front matter is not closed/);
  assert.match(line(unit('a.md', 'unchanged', 0)), /class="pl-ev-w">unchanged</);
  assert.match(line(unit('a.md', 'processed', 3)), /class="pl-ev-w">3 drafts</);
  assert.match(line(node('sop/doc/a', false)), /class="pl-ev-w">rewritten<[\s\S]*DICTIONARY/);
  assert.match(line(node('sop/doc/a', true)), /class="pl-ev-w">created<[\s\S]*DICTIONARY[\s\S]*<button[^>]*>[\s\S]*sop\/doc\/a[\s\S]*<\/button>/);
  assert.match(line({ type: 'stale', id: 'sop/doc/gone', unitKey: 'gone.md' }), /class="pl-ev is-stale"[\s\S]*its source is gone/);
  const failedRun = line({ type: 'run-end', run: aRun({ status: 'failed', error: 'ENOENT: no such file or directory', counts: cnt({ captured: 3, failed: 1 }) }) });
  assert.match(failedRun, /data-status="failed"/);
  assert.match(failedRun, /<b>failed<\/b> — ENOENT: no such file or directory/, 'the failure is never shown without what the server said');
  assert.match(failedRun, /failed 1 · 420 ms/);
  assert.match(line({ type: 'run-start', run: aRun() }, { forced: true }), /run run-7 · mes-sop · forced/);
  assert.doesNotMatch(line({ type: 'run-start', run: aRun() }), /forced/);
  assert.match(line(node('sop/doc/a'), { enter: true }), /class="pl-ev is-node is-enter"/);
});

const src = (o = {}) => ({ id: 'mes-sop', kind: 'fs', domain: 'mes', tier: 'tenant', ns: 'sop', root: '/srv/kb/mes-sop', note: 'Work standards.', unitCount: 13, activeRun: null, ondemand: false, ...o });
const row = (props = {}) => renderToStaticMarkup(createElement(SourceRow, { s: src(), hue: 'var(--p-2)', live: false, watched: false, forced: false, place: null, dense: false, busy: false, starting: false, onRun: () => {}, onForce: () => {}, onWatch: () => {}, ...props }));
test('a source row: no figure without a run, the gate cell is the gate, a failure keeps its reason, a live row cannot be started twice', () => {
  const none = row();
  assert.match(none, /no run listed/);
  assert.equal((none.match(/class="pl-n is-none"/g) || []).length, 4, 'four stages, no figure');
  assert.doesNotMatch(none, /class="pl-n">/);
  assert.match(none, /13 units/);
  assert.match(none, /Work standards\./);
  const done = row({ run: aRun({ counts: cnt({ captured: 13, extracted: 13, promoted: 10, protected: 3 }) }), forced: true, onShow: () => {} });
  assert.match(done, /class="pl-sg pl-gate is-on is-go" data-s="gate"/);
  assert.match(done, /<span class="sr">gate: <\/span><span class="pl-n">13<\/span>/);
  assert.match(done, /<span class="pl-u">0 rejected<\/span>/, 'zero rejections is not red and not a button');
  assert.match(done, /<button[^>]*class="pl-u pl-u-btn"[^>]*>[\s\S]*?3 protected<\/button>/);
  assert.match(done, /done<\/span> · forced/);
  assert.equal((done.match(/data-s="/g) || []).length, 4);
  const rejected = row({ run: aRun({ counts: cnt({ captured: 2, extracted: 3, promoted: 1, rejected: 2 }) }), onShow: () => {}, reasons: [{ code: 'id-collision', n: 2, kind: 'conflict' }] });
  assert.match(rejected, /class="pl-u pl-no pl-u-btn"[^>]*>2 rejected<\/button>/, 'the red count leads to the lines that say why');
  assert.match(rejected, /class="pl-u pl-why-code is-conflict"[^>]*>id-collision × 2</);
  const failed = row({ run: aRun({ status: 'failed', error: 'ENOENT: no such file or directory, scandir \'/srv/kb/mes-sop\'', counts: cnt({ captured: 0 }) }) });
  assert.match(failed, /class="pl-status is-failed"[^>]*>failed<\/span>/);
  assert.match(failed, /class="pl-why"[^>]*><b>The root &quot;\/srv\/kb\/mes-sop&quot; does not exist \(ENOENT\)\.<\/b> <span class="pl-fix">Point the root of mes-sop in actiongate\.sources\.json at a directory that exists/, 'what failed and what to fix, in the page');
  assert.doesNotMatch(failed, /class="pl-why"[^>]*title=/, 'not left to a title attribute');
  const live = row({ run: aRun({ status: 'running', finishedAt: undefined, counts: cnt({ captured: 7, extracted: 7 }) }), live: true, watched: true });
  assert.match(live, /running · <b class="mono">7 \/ 13<\/b> units/);
  assert.equal((live.match(/<button[^>]*disabled=""/g) || []).length, 2, 'Run and Force are off while the source runs');
  assert.match(live, /class="pl-dot is-tick"/);
  assert.match(row({ run: aRun({ status: 'running' }), live: true, watched: false }), />Watch<\/button>/);
  assert.match(row({ place: { state: 'queued', place: 3, of: 5 } }), /queued · 2 ahead/);
  assert.match(row({ place: { state: 'skipped', reason: 'ondemand (on demand only — cost)' } }), /skipped by the batch — ondemand/);
  assert.match(row({ s: src({ unitCount: null }) }), /units unknown/);
  assert.match(row({ s: src({ ondemand: true }) }), /on-demand/);
  // compact rows: the buttons keep their names, the partition keeps its square and its name
  const dense = row({ dense: true, run: aRun({ counts: cnt({ captured: 13, unchanged: 13 }) }) });
  assert.match(dense, /aria-label="Run mes-sop"/);
  assert.match(dense, /aria-label="Force re-extraction of mes-sop…"/);
  assert.match(dense, /class="pl-part"[^>]*><span class="sw" style="background:var\(--p-2\)"><\/span>mes<\/span>/);
  assert.match(renderToStaticMarkup(createElement(SourceHeads, null, createElement('span', { className: 'count' }, '3 of 40'))), /Source<\/span><span class="count">3 of 40<\/span>[\s\S]*class="pl-gate-t">The gate <b>judges<\/b></);
});

test('the event panel and the run history say what they have: no run, no events any more, a failed run with its reason', () => {
  const panel = (stream, status, filter = 'all') => renderToStaticMarkup(createElement(EventPanel, { stream: { ...stream, openedAt: 0, reconnect: () => {} }, status, filter, onFilter: () => {}, forced: false }));
  assert.match(panel(idleStream(null), 'idle'), /No run to watch/);
  assert.match(panel(idleStream('run-7'), 'connecting'), /Waiting for events/);
  const gone = panel({ ...idleStream('run-7'), phase: 'gone', message: 'HTTP 404 — run not found (no live events after a restart)' }, 'gone');
  assert.match(gone, /The server holds no events for this run/);
  assert.match(gone, /run not found \(no live events after a restart\)/, 'in the server\'s own words');
  let s = applyEvents(idleStream('run-7'), [{ type: 'run-start', run: aRun() }, unit('a.md'), node('sop/doc/a')], 0);
  const live = panel(s, 'live');
  assert.match(live, /run-7 · mes-sop/);
  assert.match(live, /class="st st-run"[\s\S]*live/);
  assert.match(live, /node<span class="pl-chip-n"> 1<\/span>/);
  assert.match(panel(s, 'live', 'reject'), /No reject event in this run so far\./);
  const lost = panel({ ...s, phase: 'lost', message: 'the server did not answer — Failed to fetch' }, 'lost');
  assert.match(lost, /role="alert"[\s\S]*the stream closed before the run reported its end — the server did not answer/);
  assert.match(panel(applyEvents(idleStream('r'), [unit('late.md')], 0), 'live'), /no longer holds the beginning of this run/);
  s = applyEvents(s, [node('sop/doc/b', false), { type: 'run-end', run: aRun({ counts: cnt({ captured: 1, extracted: 2, promoted: 2 }) }) }], 0);
  assert.match(panel(s, 'done'), /of the 2 written: 1 created · 1 rewritten/, 'counted from the node events of a stream that holds the whole run');
  assert.match(panel(s, 'done'), /title="capture reached, extract reached, gate reached, promote reached"/);
  const history = (runs, extra = {}) => renderToStaticMarkup(createElement(RunHistory, { runs, loading: false, selected: 'run-7', onSelect: () => {}, forced: () => false, ...extra }));
  const h = history([aRun({ counts: cnt({ promoted: 2, rejected: 1 }) }), aRun({ runId: 'run-6', status: 'failed', error: 'EACCES: permission denied' }), aRun({ runId: 'run-5', status: 'cancelled' })], { forced: (id) => id === 'run-7' });
  assert.match(h, /<tr class="is-sel"/);
  assert.match(h, /aria-current="true"[^>]*aria-label="Show the events of run run-7 of mes-sop"/);
  assert.match(h, /class="pl-st is-failed"[\s\S]*?failed<\/span>[\s\S]*?class="pl-why"[^>]*>EACCES: permission denied/);
  assert.match(h, /cancelled: the run stopped before every unit was processed/);
  assert.match(h, /mes-sop<\/button><span class="pl-tagline"> forced<\/span>/);
  assert.match(h, /<td class="num pl-no">1<\/td>/);
  assert.match(history([]), /No runs listed/);
  assert.match(history(undefined, { loading: true }), /Loading the runs/);
});

test('a long list of buttons is one tab stop: the arrow keys move inside it', () => {
  assert.equal(roveTo('ArrowDown', -1, 5), 0, 'from the list itself, down goes to the first');
  assert.equal(roveTo('ArrowDown', 4, 5), 4, 'and stops at the last');
  assert.equal(roveTo('ArrowUp', -1, 5), 4, 'up from the list goes to the newest line, at the bottom');
  assert.equal(roveTo('ArrowUp', 0, 5), 0);
  assert.deepEqual([roveTo('Home', 3, 5), roveTo('End', 1, 5)], [0, 4]);
  assert.equal(roveTo('Tab', 2, 5), null, 'Tab is left alone: it leaves the list');
  assert.equal(roveTo('ArrowDown', -1, 0), null, 'nothing to move to: the keys scroll as usual');
  // the node ids of the event log are not tab stops of their own
  assert.match(renderToStaticMarkup(createElement(Line, { e: node('sop/doc/a') })), /<button type="button" tabindex="-1" class="pl-ev-id"/);
  // the run history is entered at the chosen run, or at the newest when the chosen one is not listed
  const hist = (selected) => renderToStaticMarkup(createElement(RunHistory, { runs: [aRun({ runId: 'run-9' }), aRun({ runId: 'run-8' })], loading: false, selected, onSelect: () => {}, forced: () => false }));
  assert.deepEqual([...hist('run-8').matchAll(/class="pl-pick" tabindex="(-?\d)"/g)].map((m) => m[1]), ['-1', '0']);
  assert.deepEqual([...hist('run-1').matchAll(/class="pl-pick" tabindex="(-?\d)"/g)].map((m) => m[1]), ['0', '-1']);
  assert.match(renderToStaticMarkup(createElement(RunHistory, { runs: undefined, loading: false, error: 'HTTP 500 — journal unavailable', selected: null, onSelect: () => {}, forced: () => false })), /The runs could not be read[\s\S]*journal unavailable/);
});

test('the pairs of tokens the Pipeline screen adds to the ones measured above hold their contrast in both themes', () => {
  // notes on the orange wash of a waiting notice, a quiet result line on a raised ground, the gate's hollow dot and its line
  const MORE = [['--text-3', '--person-wash', 4.5], ['--text-2', '--raised', 4.5], ['--on-gate-3', '--gate', 3], ['--on-gate-2', '--gate', 4.5], ['--refuse-line', '--surface', 3], ['--person-line', '--surface', 3], ['--text-2', '--surface', 4.5]];
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) for (const [fg, bg, min] of MORE) assert.ok(contrast(t[fg], t[bg]) >= min, `${name}: ${fg} on ${bg} = ${contrast(t[fg], t[bg]).toFixed(2)} (needs ${min})`);
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The turn surfaces and the shared layer, after the review of the redesign: what a turn says as it moves on (lib/turn.ts,
// components/TurnView.tsx), the card as the one confirmation (components/ConfirmCard.tsx, lib/useAgentTurns.ts), what a
// result is and who cut it (lib/observation.ts), and the pieces every screen shares (lib/text.ts, MidEllipsis, ScreenLink,
// Seal, ModelSelect, useCardFocus). The conversation is driven through the real headless controller with a scripted
// transport, so the turns drawn here are the ones the hook would hold.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
import { TurnsController } from '../../../packages/ui/src/controller.ts';
import { stampConfirmation, confirmedAt } from '../src/lib/useAgentTurns.ts';
import { asUnchecked, restsOnBrowserHistory, executionOf, CLIENT_HISTORY_NOTE } from '../src/lib/turn.ts';
import { rawView, sameInput } from '../src/lib/observation.ts';
import { middleEllipsis as midCut, splitMiddle, splitTitle, lastPart, plural } from '../src/lib/text.ts';
import { MidEllipsis } from '../src/components/MidEllipsis.tsx';
import { ScreenLink, screenLinkLabel } from '../src/components/ScreenLink.tsx';
import { Seal } from '../src/components/Seal.tsx';
import { ModelSelect, modelGroups } from '../src/components/ModelSelect.tsx';
import { mayTakeFocus } from '../src/components/useCardFocus.ts';

const aTick = () => new Promise((r) => setTimeout(r, 5));
/** A conversation on the real controller: `script` is consumed in order, one entry per call of the transport. */
function conversation(script) {
  const calls = [];
  const transportStub = {
    askStream: async (body, onStep) => { const sc = script.shift(); assert.equal(sc?.kind, 'ask', 'the script expected an ask here'); calls.push({ ask: body }); for (const s of sc.steps ?? []) onStep(s); return sc.result; },
    execute: async (name, input) => { const sc = script.shift(); assert.equal(sc?.kind, 'exec', 'the script expected an execution here'); calls.push({ exec: { name, input } }); return sc.result; },
  };
  const c = new TurnsController(() => transportStub, () => turnOptions('stub::m', {}, () => {}));
  return { c, calls };
}
const usage1 = { input: 1, output: 1, steps: 1 };
const result = (extra) => ({ request: 'q', status: 'answered', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, history: [], trace: [], usage: usage1, autonomous: false, autoRuns: 0, model: 'stub::m', ...extra });
const pend = (sourceId, after = []) => ({ name: 'Ingest.run', input: { sourceId }, kind: 'command', requiresConfirm: true, permission: 'kb:run', desc: 'Run one source', afterObservations: after });
const drawTurn = (t, props = {}) => renderToStaticMarkup(createElement(TurnView, { t, onText: () => {}, onExec: () => {}, onResume: () => {}, busy: false, operator: 'op', ...props }));
const NOTE = 'grounded on client-supplied history (no server record)';

// The reviewer's scenario: confirm a command → the continued call returns "a claim + the next command" → confirm that one too.
// The server marks the answer of each continued call (`out.answer`), never the copy in the trace, and the next result
// replaces `out.answer`.
async function twoConfirmations() {
  const obs1 = { step: 1, name: 'Kb.stats', input: {}, kind: 'query', ok: true, summary: '{"total":79,"stale":0}' };
  const early = { text: 'The knowledge base holds 79 nodes.', evidence: 'observation #1', cites: ['obs:1'] };
  const s1 = { ...st(1, { name: 'Kb.stats', kind: 'query', input: {}, permission: 'kb:read' }, { observation: obs1 }), answer: [early] };
  const s2 = st(2, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'mes-sop' }, permission: 'kb:run' });
  const claim = { text: 'The mes-sop run was started as run-9.', evidence: 'observation #2', cites: ['obs:2'] };
  const s3 = { ...st(3, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'product-docs' }, permission: 'kb:run' }), answer: [claim] };
  const fin = { text: 'Both sources were started.', evidence: 'observation #3', cites: ['obs:3'] };
  const s4 = { ...st(4, null), proposal: { claims: 1, action: null }, answer: [fin] };
  const marked = (c) => ({ ...c, requiresConfirm: true, note: NOTE });
  const { c, calls } = conversation([
    { kind: 'ask', steps: [s1, s2], result: result({ status: 'needs-confirm', pendingAction: pend('mes-sop', [1]), history: [obs1], trace: [s1, s2] }) },
    { kind: 'exec', result: { success: true, data: { runId: 'run-9', status: 'running' } } },
    { kind: 'ask', steps: [s3], result: result({ status: 'needs-confirm', answer: [marked(claim)], answerRequiresConfirm: true, pendingAction: pend('product-docs', [1, 2]), trace: [s3], clientHistory: true }) },
    { kind: 'exec', result: { success: true, data: { runId: 'run-10', status: 'running' } } },
    { kind: 'ask', steps: [s4], result: result({ answer: [marked(fin)], answerRequiresConfirm: true, trace: [s4], clientHistory: true }) },
  ]);
  const id = c.ask('run both sources'); await aTick();
  const stages = { first: c.turnOf(id) };
  await c.execute(id); await aTick(); stages.second = c.turnOf(id);
  await c.execute(id); await aTick(); stages.end = c.turnOf(id);
  return { stages, calls, s3 };
}

test('a claim the server marked on a continued turn stays unchecked when the turn moves on', async () => {
  const { stages, s3 } = await twoConfirmations();
  // the second card: step 3 is the last step, its claims are the server-marked answer of that call
  assert.equal(stages.second.out.status, 'needs-confirm');
  const second = drawTurn(stages.second);
  assert.match(second, /The mes-sop run was started as run-9\./);
  assert.equal((second.match(/data-claim="needs-human-check"/g) || []).length, 1);
  // the end: step 3 is no longer the last, and the trace's copy of its claim carries no mark from the server…
  assert.equal(stages.end.out.status, 'answered');
  const step3 = stages.end.out.trace.find((s) => s.step === 3);
  assert.equal(step3.answer[0].requiresConfirm, undefined, 'the trace copy is unmarked: this is what the screen is given');
  // …so the screen keeps the mark: the header of step 3 counts no accepted claim, and the claim is drawn kept · unchecked
  const end = drawTurn(stages.end);
  assert.match(end, /#3<\/span><span class="lbl">Said along the way · 1 claim[\s\S]*?Not the final answer · 0 accepted · 0 dropped · <span class="p">1 of 1 need a human check/);
  assert.doesNotMatch(end, /#3<\/span><span class="lbl">Said along the way[\s\S]{0,400}?· 1 accepted/);
  const trace = stages.end.out.trace; const at = trace.findIndex((s) => s.step === 3);
  assert.equal(restsOnBrowserHistory(stages.end, trace, at), true);
  assert.deepEqual(asUnchecked(step3.answer).map((c) => [c.requiresConfirm, c.note]), [[true, NOTE]]);
  // a claim of the first call, which the server ran itself from its own observations, is not touched
  assert.equal(restsOnBrowserHistory(stages.end, trace, 0), false);
  assert.match(end, /#1<\/span><span class="lbl">Said along the way · 1 claim[\s\S]*?Not the final answer · 1 accepted · 0 dropped/);
  // while a continuation is still streaming its step, before the server's marked result arrives
  const streaming = { ...stages.first, executions: [{ name: 'Ingest.run', input: {}, result: { success: true }, obs: { step: 2, name: 'Ingest.run', kind: 'command', ok: true, summary: '{}' } }], running: true, continuing: true, live: [s3] };
  const live = drawTurn(streaming);
  assert.match(live, /data-claim="needs-human-check"[\s\S]*?run-9[\s\S]*?grounded on client-supplied history/);
  assert.doesNotMatch(live, /data-claim="checked"><p class="cl-t">The mes-sop run was started/);
  // the pill of the finished turn: nothing was accepted, and it says what to do
  const pill = turnStatus(stages.end, false);
  assert.deepEqual([pill.label, pill.icon, pill.tone], ['Nothing accepted', undefined, 'wait']);
  assert.match(end, /data-turn-next[^>]*>The gate accepted no claim: 1 is kept unchecked\./);
  // a mark is not added twice, and when the execution cannot be placed in the trace the doubt goes to a person
  assert.equal(asUnchecked(asUnchecked(step3.answer))[0].note, NOTE);
  assert.equal(restsOnBrowserHistory({ executions: [], out: { clientHistory: true } }, trace, 0), true);
  assert.equal(restsOnBrowserHistory({ executions: [], out: { clientHistory: false } }, trace, 0), false);
});

test('the note the screen keeps is the server\'s own sentence, and the server\'s note on a pending action names no button', () => {
  const server = readFileSync(new URL('../../server/src/agent.ts', import.meta.url), 'utf8');
  assert.equal(CLIENT_HISTORY_NOTE, NOTE);
  assert.ok(server.includes(CLIENT_HISTORY_NOTE), 'apps/server/src/agent.ts no longer writes this note: update lib/turn.ts');
  assert.match(server, /pendingAction\.note = 'Proposal — it runs only after a person confirms it on the card\./);
  assert.doesNotMatch(server, /clicks \[|\(confirm\)\]/, 'the note names a button of the Studio');
});

test('one click on the card runs the command, once, with the input the card shows; nothing asks a second time', async () => {
  const asked = [];
  const prevConfirm = globalThis.confirm;
  globalThis.confirm = (m) => { asked.push(m); return false; };
  try {
    const s1 = st(1, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'mes-sop' }, permission: 'kb:run' });
    const { c, calls } = conversation([
      { kind: 'ask', steps: [s1], result: result({ status: 'needs-confirm', pendingAction: { ...pend('mes-sop'), guard: { level: 'SUSPICIOUS', reasons: ['sourceId: value never seen for this field'] } }, trace: [s1] }) },
      { kind: 'exec', result: { success: true, data: { runId: 'run-1' } } },
      { kind: 'ask', steps: [], result: result({ trace: [st(2, null)], clientHistory: true }) },
    ]);
    const id = c.ask('run it'); await aTick();
    assert.match(drawTurn(c.turnOf(id)), /data-guard="SUSPICIOUS"[\s\S]*>Confirm and run</, 'the guard\'s verdict is on the card, above the button');
    c.setActionText(id, '{"sourceId":"mes-sop","force":true}');
    const both = Promise.all([c.execute(id), c.execute(id)]); // a double click
    await both; await aTick();
    assert.deepEqual(calls.filter((x) => x.exec).map((x) => x.exec), [{ name: 'Ingest.run', input: { sourceId: 'mes-sop', force: true } }], 'one execution, with the text of the card');
    assert.deepEqual(asked, [], 'no dialog was asked');
    await c.execute(id); await aTick();
    assert.equal(calls.filter((x) => x.exec).length, 1, 'a card that ran cannot run again');
  } finally { globalThis.confirm = prevConfirm; }
});

test('the seal says who confirmed and when this browser sent it; a confirmation that never ran leaves no time behind', () => {
  const cmd = st(1, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'mes-sop' }, permission: 'kb:run' });
  const ran = { step: 1, name: 'Ingest.run', input: { sourceId: 'mes-sop' }, kind: 'command', ok: true, summary: '{"runId":"run-3"}' };
  const pending = turn(done('needs-confirm', [cmd], { pendingAction: pend('mes-sop') }), { actionText: '{"sourceId":"mes-sop"}' });
  const first = stampConfirmation(pending, '2026-12-07T05:43:07.000Z');
  assert.equal(confirmedAt(first, 0), '2026-12-07T05:43:07.000Z');
  // the request failed and the person confirmed again: the later time is the one of the execution that happened
  const again = stampConfirmation(first, '2026-12-07T05:44:00.000Z');
  assert.equal(confirmedAt(again, 0), '2026-12-07T05:44:00.000Z');
  assert.equal(confirmedAt(again, 1), undefined);
  const executed = { ...again, execObs: ran, exec: { success: true }, executions: [{ name: 'Ingest.run', input: ran.input, result: { success: true, data: { runId: 'run-3' } }, obs: ran }] };
  const html = drawTurn(executed);
  assert.match(html, /class="seal">(?:<svg[\s\S]*?<\/svg>)?Confirmed<span class="seal-sep" aria-hidden="true">·<\/span><span class="mono">op<\/span><span class="seal-sep" aria-hidden="true">·<\/span><time class="mono" dateTime="2026-12-07T05:44:00\.000Z" title="when this browser sent it">\d\d:\d\d:00<\/time>/);
  // while the execution is in flight the card is running and has no seal yet; the caption already says a person confirmed
  const flying = drawTurn({ ...again, executing: true });
  assert.match(flying, /data-state="running"/);
  assert.match(flying, /data-gate-caption="true">allowed · a person confirmed</);
  // the seal component: a word alone, with who, with who and when
  const seal = (p) => renderToStaticMarkup(createElement(Seal, p)).replace(/<svg[\s\S]*?<\/svg>/, '').replace(/<[^>]+>/g, '');
  assert.equal(seal({ word: 'Verified' }), 'Verified');
  assert.equal(seal({ word: 'Verified', who: 'op' }), 'Verified·op');
  assert.match(seal({ word: 'Verified', who: 'op', at: '2026-12-07T05:43:07.000Z', format: 'datetime' }), /^Verified·op·12-0\d \d\d:\d\d$/);
});

test('the gate cell\'s caption follows what the person did, and a card whose input a person changed says so', () => {
  const cmd = st(2, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'mes-sop' }, permission: 'kb:run' });
  const pending = done('needs-confirm', [query(1), cmd], { pendingAction: pend('mes-sop', [1]) });
  const same = '{\n "sourceId": "mes-sop"\n}';
  const cap = (html) => /data-gate-caption="true">([^<]*)</.exec(html)?.[1];
  assert.equal(cap(view(pending, { actionText: same }, { operator: 'op' })), 'allowed · waits for a person');
  assert.equal(cap(view(pending, { actionText: same, meta: { dismissed: true } }, { operator: 'op', onDismiss: () => {} })), 'allowed · dismissed');
  const ranAs = (input) => ({ step: 2, name: 'Ingest.run', input, kind: 'command', ok: true, summary: '{"runId":"run-3"}' });
  assert.equal(cap(view(pending, { actionText: same, execObs: ranAs({ sourceId: 'mes-sop' }), exec: { success: true } }, { operator: 'op' })), 'allowed · a person confirmed');
  assert.equal(cap(view(done('answered', [{ ...cmd, observation: { ...ranAs({ sourceId: 'mes-sop' }), ok: false, code: 'DENIED', summary: 'execution failed DENIED: no' } }, st(3, null)]), {}, { operator: 'op' })), 'allowed · a person confirmed');
  // the gate's verdict keeps its name on the badge in every one of these states
  assert.match(view(pending, { actionText: same, meta: { dismissed: true } }, { onDismiss: () => {} }), /class="vd vd-confirm"[\s\S]*?Needs confirm/);
  // the input as proposed: nothing is said
  const untouched = view(pending, { actionText: same }, { operator: 'op' });
  assert.match(untouched, /<dt>Proposed<\/dt><dd>by the model, after reading observations #1[^<]*<\/dd>/);
  assert.doesNotMatch(untouched, /edited/);
  assert.match(untouched, /What will run <em>· input, editable<\/em>/);
  // the same data in another key order or spacing is not an edit
  assert.equal(sameInput({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }), true);
  assert.equal(sameInput({ a: 1 }, { a: '1' }), false);
  assert.equal(sameInput({ a: 1 }, { a: 1, b: undefined }), false);
  // a changed value, before and after it ran
  const changed = view(pending, { actionText: '{"sourceId":"product-docs"}' }, { operator: 'op' });
  assert.match(changed, /<dt>Proposed<\/dt><dd>by the model, after reading observations #1[^<]* · input edited by op<\/dd>/);
  assert.match(changed, /What will run <em>· input, edited on this card<\/em>/);
  const ranChanged = view(done('answered', [query(1), { ...cmd, observation: ranAs({ sourceId: 'product-docs' }) }, st(3, null)]), {}, { operator: 'op' });
  assert.match(ranChanged, /<dt>Proposed<\/dt><dd>by the model · input edited by op<\/dd>/);
  assert.match(ranChanged, /What ran <em>· input, as edited on this card<\/em>/);
  assert.match(view(pending, { actionText: 'not json' }), /input edited by a person/, 'a text that is not JSON is not the proposal either');
});

test('the card shows a long input value whole: what is shown is what is sent', () => {
  const long = `${'x'.repeat(380)} TAIL-THAT-MATTERS: --force ${'y'.repeat(300)}`;
  const html = renderToStaticMarkup(createElement(ConfirmCard, { state: 'pending', name: 'Ingest.run', inputText: JSON.stringify({ sourceId: 'mes-sop', note: long }), onConfirm: () => {} }));
  assert.ok(html.includes(`&quot;${long}&quot;`), 'every character of the value is in the card');
  assert.match(html, /<dd class="long scroll" tabindex="0">/, 'in a region that scrolls and can be reached with the keyboard');
  assert.doesNotMatch(html, /<dd[^>]*title=/, 'nothing of it is left to a hover title');
  assert.match(html, /<dt>sourceId<\/dt><dd>&quot;mes-sop&quot;<\/dd>/, 'a short value is drawn as before');
});

test('the whole result of a confirmed command is what its link opens; a result the server cut is not called whole', () => {
  const failing = 'FAIL test/the-one-that-matters.test.ts > expected 3 to be 4';
  const data = { reqId: 'r-1', ok: false, gates: [{ id: 'test', ok: false, tail: `${'line\n'.repeat(1200)}${failing}` }] };
  const cutByBrowser = { step: 1, name: 'Dev.gates', input: { reqId: 'r-1' }, kind: 'command', ok: true, summary: `${JSON.stringify(data).slice(0, 3900)} …[truncated]`, omitted: 2345 };
  const own = rawView(cutByBrowser, { success: true, data });
  assert.equal(own.text, JSON.stringify(data, null, 2));
  assert.ok(own.text.includes(failing) && own.whole);
  assert.match(own.cut, /the model was given a summary of it that this browser cut short \(2,345 characters left out\)/);
  assert.equal(viewObservation(own.lane).shape, 'object', 'the lane reads its rows from the whole result, not from the cut text');
  assert.equal(rawView({ summary: '"done"', ok: true }, { success: true, data: 'two\nlines' }).text, 'two\nlines', 'a text result is shown as it is');
  assert.match(rawView({ summary: 'execution failed DENIED: no', ok: false }, { success: false, code: 'DENIED', error: 'no' }).text, /"code": "DENIED"[\s\S]*"error": "no"/);
  // a step the server ran and cut: this screen never had the rest
  const cutByServer = { step: 2, name: 'Kb.query', kind: 'query', ok: true, summary: '{"q":"x","hits":[ …[truncated]', omitted: 366 };
  const theirs = rawView(cutByServer);
  assert.equal(theirs.whole, false);
  assert.match(theirs.cut, /^366 characters cut by the server before the model and this screen saw them$/);
  assert.deepEqual([rawView({ summary: '{"a":1}' }).whole, rawView({ summary: '{"a":1}' }).cut], [true, '']);
  // as drawn: the confirmed command offers "the whole result"; the cut query offers "the result" and says how much is missing
  const cmd = st(1, { name: 'Dev.gates', kind: 'command', input: { reqId: 'r-1' }, permission: 'dev:gates' });
  const q = st(2, { name: 'Kb.query', kind: 'query', input: { q: 'x' }, permission: 'kb:read' }, { observation: cutByServer });
  const t = turn(done('answered', [{ ...cmd, observation: cutByBrowser }, q, st(3, null)]), { executions: [{ name: 'Dev.gates', input: { reqId: 'r-1' }, result: { success: true, data }, obs: cutByBrowser }] });
  assert.deepEqual([executionOf(t, cutByBrowser).index, executionOf(t, cutByServer).index, executionOf(t, undefined).index], [0, -1, -1]);
  const html = drawTurn(t);
  const lanes = html.split('class="row step"').slice(1);
  assert.match(lanes[0], /class="o compact"[\s\S]*?3 fields[\s\S]*?reqId r-1 · ok false · gates 1 item[\s\S]*?>the whole result<\/button>/);
  assert.doesNotMatch(lanes[0], /characters cut/);
  assert.match(lanes[1], /cut short[\s\S]*?class="l2 clamp one"[\s\S]*?>the result<\/button><span title="366 characters cut by the server[^"]*">366 characters cut<\/span>/);
  assert.doesNotMatch(lanes[1], /the whole result/);
});

test('an object is counted in the fields it is listed as: the rows shown and "+N more" add up to the figure', () => {
  const o = viewObservation(JSON.stringify({ total: 79, byGrade: { DICTIONARY: 9, VERIFIED: 4 }, byDomain: { mes: 13 }, stale: 0, reverify: 0, links: 72 }));
  assert.equal(o.size, '7 fields');
  assert.equal(o.rows.length + o.more, 7);
  assert.deepEqual(o.rows.map((r) => r[0]), ['total', 'byGrade.DICTIONARY', 'byGrade.VERIFIED', 'byDomain.mes']);
});

test('the pill says Answered only when a claim was accepted; otherwise what happened, with what to do next', () => {
  const ok = { text: 'It holds 13 nodes.', evidence: 'observation #1', cites: ['obs:1'] };
  const unsure = { ...ok, requiresConfirm: true, note: 'prose' };
  const gone = { text: 'x', reason: 'OBS_MISMATCH', code: 'OBS_MISMATCH' };
  const answered = (extra) => turn(done('answered', [query(1), st(2, null)], extra));
  const pill = (t) => { const s = turnStatus(t, false); return [s.label, s.icon, !!s.next]; };
  assert.deepEqual(pill(answered({ answer: [ok, unsure], droppedClaims: [gone] })), ['Answered', 'check', false]);
  assert.deepEqual(pill(answered({})), ['No answer', undefined, true]);
  assert.deepEqual(pill(answered({ answer: [unsure], answerRequiresConfirm: true })), ['Nothing accepted', undefined, true]);
  assert.deepEqual(pill(answered({ droppedClaims: [gone, gone] })), ['Nothing accepted', undefined, true]);
  assert.match(turnStatus(answered({ droppedClaims: [gone, gone] }), false).next, /dropped all 2 claims, each with its code/);
  // a command a person confirmed failed: the headless layer's verdict, whatever the model then says
  const cmd = st(1, { name: 'Ingest.run', kind: 'command', input: { sourceId: 'mes-sop' }, permission: 'kb:run' });
  const failedObs = { step: 1, name: 'Ingest.run', input: { sourceId: 'mes-sop' }, kind: 'command', ok: false, code: 'DENIED', summary: 'execution failed DENIED: no permission' };
  const failed = turn(done('answered', [{ ...cmd, observation: failedObs }, st(2, null)], { answer: [ok], clientHistory: true }),
    { executions: [{ name: 'Ingest.run', input: { sourceId: 'mes-sop' }, result: { success: false, code: 'DENIED', error: 'no permission' }, obs: failedObs }] });
  assert.deepEqual(pill(failed), ['Failed', 'cross', true]);
  assert.match(turnStatus(failed, false).next, /A command failed, so the request was not carried out: no permission\./);
  const html = drawTurn(failed);
  assert.match(html, /class="st st-no"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Failed</);
  assert.doesNotMatch(html, /class="st[^"]*"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Answered/);
  // the other endings keep their words; a waiting turn carries the verdict's own name
  assert.equal(turnStatus(turn(done('needs-confirm', [cmd], { pendingAction: pend('mes-sop') })), false).label, 'Needs confirm');
  assert.equal(turnStatus(turn(done('needs-confirm', [cmd], { pendingAction: pend('mes-sop') })), true).label, 'Dismissed');
  assert.equal(turnStatus(answered({ reason: 'refused' }), false).label, 'Last action refused');
  assert.equal(turnStatus(answered({ reason: 'refused', answer: [ok] }), false).label, 'Answered · last action refused');
  // a turn with no answer is drawn as one: no claim to judge, and the foot says what to do
  const none = drawTurn(answered({}));
  assert.match(none, /class="st st-dash"[^>]*>No answer</);
  assert.match(none, /<span class="lbl">No action, no claim<\/span>[\s\S]*?Nothing to judge[\s\S]*?<span class="lbl">No answer<\/span>/);
  assert.doesNotMatch(none, /Final answer · 0 claims|judged by what it cites/);
  assert.match(none, /data-turn-next[^>]*>The model proposed no action and made no claim/);
  // …and when a confirmed command ran before the silence, the line does not say there is nothing to show
  const ranObs = { step: 1, name: 'Ingest.run', input: { sourceId: 'mes-sop' }, kind: 'command', ok: true, summary: '{"runId":"run-3"}' };
  const silent = turn(done('answered', [{ ...cmd, observation: ranObs }, st(2, null)], { clientHistory: true }), { executions: [{ name: 'Ingest.run', input: ranObs.input, result: { success: true, data: { runId: 'run-3' } }, obs: ranObs }] });
  assert.equal(turnStatus(silent, false).label, 'No answer');
  assert.match(turnStatus(silent, false).next, /^The confirmed command ran, and its result is in its row\./);
});

test('the empty state says of the gate what the repository README says: fixed lexical rules, not proof', () => {
  const html = renderToStaticMarkup(createElement(LanesExplained, { actions: 19 }));
  for (const s of ['Fixed rules, not proof.', 'numbers and meaning are not compared', 'The gate is not a fact checker.', 'kept unchecked']) assert.ok(html.includes(s), s);
  assert.doesNotMatch(html, /kept only when|is found in what it cites|kept but could not check/, 'the sentence that overstated the gate');
  // the sentences it rests on are still in the README and in the overview behind it
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  const overview = readFileSync(new URL('../../../docs/OVERVIEW.md', import.meta.url), 'utf8');
  assert.match(readme, /\*\*Not a fact checker\.\*\*/);
  assert.match(overview, /Numbers and meaning are not compared/);
  assert.match(overview, /kept but not established/);
  // nothing a person reads calls an accepted claim "kept": on the idle screen and in a turn with all three kinds of claim,
  // the word only ever stands in "kept · unchecked"
  const ok = { text: 'It holds 13 nodes.', evidence: 'observation #1', cites: ['obs:1'] };
  const drawn = html + drawTurn(turn(done('answered', [query(1), st(2, null)], { answer: [ok, { ...ok, requiresConfirm: true }], answerRequiresConfirm: true, droppedClaims: [{ text: 'x', reason: 'OBS_MISMATCH', code: 'OBS_MISMATCH' }] })));
  const words = drawn.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const kept = [...words.matchAll(/\bkept\b.{0,14}/gi)].map((m) => m[0]);
  assert.ok(kept.length >= 3, 'the word is on the screen');
  for (const k of kept) assert.match(k, /^kept (· )?unchecked/i, `"${k}" — "kept" stands for kept · unchecked only`);
});

test('a long id is cut in the middle and a title keeps its last part: one rule, as a string and as a component', () => {
  assert.equal(midCut('agdoc/section/host_contract.md-s3-2-identity', 26), 'agdoc/sec…md-s3-2-identity');
  assert.equal(midCut('short', 26), 'short');
  assert.deepEqual(splitMiddle('agdoc/section/api.md-s2'), { head: 'agdoc/section', tail: '/api.md-s2' }, 'the tail starts at a separator when one is near');
  assert.deepEqual(splitMiddle('agdoc/section/limits.md-s2-2-the-answer-side'), { head: 'agdoc/section/limits.md-s2-2-the', tail: '-answer-side' });
  assert.deepEqual(splitMiddle('mes/rule/R-1'), { head: 'mes/rule/R-1', tail: '' }, 'an id that needs no cut is one piece');
  for (const id of ['agdoc/section/api.md-s2', 'x'.repeat(80), 'a/b']) { const p = splitMiddle(id); assert.equal(p.head + p.tail, id); }
  assert.deepEqual(splitTitle('API reference › Agent › runAgent'), { head: 'API reference › Agent', tail: ' › runAgent' });
  assert.deepEqual(splitTitle('Work order rules'), { head: 'Work order rules', tail: '' });
  assert.equal(lastPart('API reference › Agent › runAgent'), 'runAgent');
  assert.equal(lastPart('Work order rules'), 'Work order rules');
  assert.deepEqual([plural(1, 'claim'), plural(2, 'claim'), plural(1200, 'entry', 'entries')], ['1 claim', '2 claims', '1,200 entries']);
  const id = renderToStaticMarkup(createElement(MidEllipsis, { text: 'agdoc/section/api.md-s2', className: 'mono' }));
  assert.equal(id, '<span class="mid mono" title="agdoc/section/api.md-s2"><span class="mid-h">agdoc/section</span><span class="mid-t">/api.md-s2</span></span>');
  const title = renderToStaticMarkup(createElement(MidEllipsis, { text: 'API reference › Agent › runAgent', kind: 'title' }));
  assert.equal(title, '<span class="mid mid-title" title="API reference › Agent › runAgent"><span class="mid-h">API reference › Agent</span><span class="mid-t"> › runAgent</span></span>');
});

test('the way to another screen is one link with one wording', () => {
  assert.deepEqual([screenLinkLabel('nodes'), screenLinkLabel('graph'), screenLinkLabel('nodes', true), screenLinkLabel('graph', true)], ['Open in Nodes', 'Open in Graph', 'Review in Nodes', 'Open in Graph']);
  const link = (p) => renderToStaticMarkup(createElement(ScreenLink, p));
  assert.match(link({ to: 'nodes', id: 'mes/rule/R 1' }), /^<a class="btn btn-secondary btn-sm" href="#\/nodes\/mes%2Frule%2FR%201" title="Open in Nodes: mes\/rule\/R 1">Open in Nodes<svg/);
  assert.match(link({ to: 'nodes', id: 'a/b', review: true }), /class="btn btn-review btn-sm"[^>]*>Review in Nodes</, 'what waits for a person is framed in orange');
  assert.match(link({ to: 'graph', id: 'a/b', review: true }), /class="btn btn-secondary btn-sm"[^>]*>Open in Graph</);
  assert.match(link({ to: 'graph', id: 'a/b', quiet: true, size: 'md' }), /class="btn btn-ghost" href="#\/graph\/a%2Fb"/);
  assert.deepEqual(parseHashString('#/nodes/mes%2Frule%2FR%201'), { screen: 'nodes', rest: 'mes/rule/R 1' }, 'the link leads where go() would');
});

test('the model select is one component: grouped by provider, same names told apart, an unreachable provider said so', () => {
  const models = { default: 'a::m1', items: [{ id: 'a::m1', displayName: 'Model', provider: 'a' }, { id: 'a::m2', displayName: 'Model', provider: 'a' }, { id: 'a::m3', displayName: 'Other', provider: 'a' }, { id: 'b::m1', displayName: 'Model', provider: 'b' }],
    providers: [{ id: 'a', kind: 'anthropic', label: 'Alpha', ok: true, models: 3 }, { id: 'b', kind: 'openai', label: 'Beta', ok: false, models: 1 }, { id: 'c', kind: 'openai', label: 'Empty', ok: true, models: 0 }] };
  assert.deepEqual(modelGroups(models), [
    { id: 'a', label: 'Alpha', ok: true, items: [{ id: 'a::m1', label: 'Model · m1' }, { id: 'a::m2', label: 'Model · m2' }, { id: 'a::m3', label: 'Other' }] },
    { id: 'b', label: 'Beta (unreachable)', ok: false, items: [{ id: 'b::m1', label: 'Model' }] },
  ]);
  const html = renderToStaticMarkup(createElement(ModelSelect, { models, value: 'a::m3', onChange: () => {}, className: 'dcomp-model' }));
  assert.match(html, /^<select class="inp dcomp-model" aria-label="Model"/);
  assert.equal((html.match(/<optgroup /g) || []).length, 2);
  assert.match(renderToStaticMarkup(createElement(ModelSelect, { models: undefined, value: '', onChange: () => {} })), /no models listed/);
  // both screens that ask the agent draw it, and neither builds a list of its own
  for (const f of ['../src/screens/Agent.tsx', '../src/screens/Dev.tsx']) {
    const s = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.match(s, /<ModelSelect models=\{models\.data\}/, f);
    assert.doesNotMatch(s, /<optgroup|aria-label="Model"/, f);
  }
});

test('a card takes the focus when its state changes only from inside itself or from nowhere', () => {
  const inside = {}; const outside = {}; const body = {};
  const card = { contains: (n) => n === inside };
  assert.equal(mayTakeFocus(card, inside, body), true, 'the button that was pressed is inside the card');
  assert.equal(mayTakeFocus(card, body, body), true, 'the pressed button is gone and the browser dropped the focus');
  assert.equal(mayTakeFocus(card, null, body), true);
  assert.equal(mayTakeFocus(card, outside, body), false, 'a person who moved on keeps their place');
  assert.equal(mayTakeFocus(null, body, body), false);
});

test('in the dark theme a settled card and the gate keep an edge that can be seen: 3:1 against what is behind it', () => {
  const sheet = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8');
  const lanes = readFileSync(new URL('../src/styles/agent.css', import.meta.url), 'utf8');
  // the settled card is framed with the control border, the gate column and the phone's gate band with the gate's edge
  assert.match(sheet, /\n\.cc \{[^}]*border: 1px solid var\(--ctl\)/);
  assert.match(lanes, /\n\.c-gate \{[^}]*border-inline: 1px solid var\(--gate-edge\)/);
  assert.match(lanes, /@container turn \(max-width: 719px\) \{[\s\S]*?\n  \.c-gate \{[^}]*border-block: 1px solid var\(--gate-edge\)/);
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    assert.ok(contrast(t['--ctl'], t['--surface']) >= 3, `${name}: the card's frame on the surface`);
    assert.ok(contrast(t['--person-line'], t['--surface']) >= 3 && contrast(t['--refuse-line'], t['--surface']) >= 3, `${name}: the waiting and the failed frame`);
  }
  // in the dark theme the gate's ground is close to the surface's, so its edge has to carry it on both sides
  assert.ok(contrast(DARK['--gate'], DARK['--surface']) < 1.5, 'the dark gate is told from the surface by its edge, not by its ground');
  assert.ok(contrast(DARK['--gate-edge'], DARK['--surface']) >= 3, `--gate-edge on --surface = ${contrast(DARK['--gate-edge'], DARK['--surface']).toFixed(2)}`);
  assert.ok(contrast(DARK['--gate-edge'], DARK['--gate']) >= 3, `--gate-edge on --gate = ${contrast(DARK['--gate-edge'], DARK['--gate']).toFixed(2)}`);
  assert.ok(contrast(DARK['--gate-head'], DARK['--surface']) >= 3);
  // what this round put on new grounds: a destructive button's label and outline on its hover and pressed grounds (never
  // a red fill), and the step that closes a request on the ground of a person's decision
  const MORE = [['--refuse-text', '--raised', 4.5], ['--refuse-line', '--raised', 3], ['--refuse-text', '--sunk', 4.5], ['--refuse-line', '--sunk', 3],
    ['--text', '--person-wash', 4.5], ['--text-3', '--person-wash', 4.5], ['--refuse-text', '--person-wash', 4.5], ['--refuse-line', '--person-wash', 3], ['--ctl', '--person-wash', 3]];
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) for (const [fg, bg, min] of MORE) assert.ok(contrast(t[fg], t[bg]) >= min, `${name}: ${fg} on ${bg} = ${contrast(t[fg], t[bg]).toFixed(2)} (needs ${min})`);
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The knowledge screens after the review of 2026-12-07 (Nodes, Query, Graph, Pipeline, the shell).
//  · The two-step decisions are tested by really clicking them: the views that draw a step hold no state, so their
//    buttons are found in what they draw and their own onClick is called. A first button that sends, a Confirm that stays
//    enabled on a changed node, a Cancel that sends: each fails here.
//  · What waits for a person is one rule, counted once.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
import { Fragment, isValidElement } from 'react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { DecisionView, decisionReduce, decisionStart, stepOf } from '../src/components/DecisionCard.tsx';
import { PurgeBar } from '../src/screens/Nodes.tsx';
import { AskStep } from '../src/components/pipeline/AskStep.tsx';
import { WaitsNote } from '../src/screens/Pipeline.tsx';
import { StandingNote, NodeReader } from '../src/components/NodeReader.tsx';
import { GraphLegend } from '../src/components/graph/GraphLegend.tsx';
import { forceAsk, stopAsk, inheritAsk, latestOnly, cleanError, runFailure } from '../src/lib/pipeline.ts';
import { emptySearch } from '../src/lib/cite.ts';
import { waitNamed, WAIT_NAMED, F_AGAIN, LABEL_EDGE } from '../src/lib/graph.ts';
const { waitKindOf, waitingOf, waitWords, WAIT_LABEL, DECISION_WORDS, purgePlan, stillOffered, splitHeader, withdrawRequest } = await import('../src/lib/review.ts');

/** What a view draws, as host elements: function components are called (a view that holds state would throw here), fragments
 *  and arrays are opened. A host element is { tag, props, kids }; a text is a string. */
function drawn(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const c of node) drawn(c, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (!isValidElement(node)) return out;
  if (typeof node.type === 'function') return drawn(node.type(node.props), out);
  if (node.type === Fragment) return drawn(node.props.children, out);
  out.push({ tag: node.type, props: node.props, kids: drawn(node.props.children, []) });
  return out;
}
const textOf = (el) => (typeof el === 'string' ? el : el.kids.map(textOf).join(''));
const every = (els, tag, acc = []) => { for (const e of els) if (typeof e !== 'string') { if (e.tag === tag) acc.push(e); every(e.kids, tag, acc); } return acc; };
const buttons = (view) => every(drawn(view), 'button');
/** Click the button with this label. False when it is there but disabled (a disabled button takes no click); throws when it is not there. */
function click(view, label) {
  const b = buttons(view).find((x) => textOf(x).trim() === label);
  assert.ok(b, `no button "${label}" among: ${buttons(view).map((x) => textOf(x).trim()).join(' | ')}`);
  if (b.props.disabled) return false;
  b.props.onClick({ preventDefault() {}, stopPropagation() {} });
  return true;
}
const typeInto = (view, tag, value) => { const f = every(drawn(view), tag)[0]; assert.ok(f, `no <${tag}>`); f.props.onChange({ target: { value } }); };

/** A decision card driven as a person drives it: its state moves by its own reducer, and what it sends is written down. */
function decision(node, props = {}) {
  const h = { node, state: decisionStart('idle', node), sent: { promote: [], reject: [], unreject: 0, withdraw: [] }, props };
  h.view = () => createElement(DecisionView, { node: h.node, operator: 'op', state: h.state, dispatch: (a) => { h.state = decisionReduce(h.state, a); },
    onPromote: (snap) => h.sent.promote.push(snap), onReject: (note) => h.sent.reject.push(note), onUnreject: () => { h.sent.unreject++; }, onWithdraw: (snap, reason) => h.sent.withdraw.push([snap, reason]), ...h.props });
  h.click = (label) => click(h.view(), label);
  h.nothingSent = () => h.sent.promote.length + h.sent.reject.length + h.sent.unreject + h.sent.withdraw.length === 0;
  return h;
}

test('clicked: Promote to VERIFIED… only opens the decision; Confirm sends the copy that was shown, once the node is still that copy', () => {
  const h = decision(detail());
  assert.equal(h.click('Promote to VERIFIED…'), true);
  assert.ok(h.nothingSent(), 'the first button sends nothing');
  assert.equal(h.state.mode, 'promote');
  assert.equal(h.state.snap.fingerprint, 'a'.repeat(64), 'the copy is taken when the decision is opened');
  // the node on screen moves on while the decision is open: Confirm takes no click, and nothing is sent
  h.node = detail({ fingerprint: 'b'.repeat(64), body: 'changed' });
  assert.equal(h.click('Confirm · Promote to VERIFIED'), false, 'a changed node disables Confirm');
  assert.ok(h.nothingSent());
  assert.match(renderToStaticMarkup(h.view()), /The node changed after this decision was opened/);
  // Cancel closes the step and sends nothing; opened again on the node as it is now, Confirm sends that copy
  assert.equal(h.click('Cancel'), true);
  assert.equal(h.state.mode, 'idle'); assert.ok(h.nothingSent());
  h.click('Promote to VERIFIED…');
  assert.equal(h.click('Confirm · Promote to VERIFIED'), true);
  assert.deepEqual(h.sent.promote.map((s) => [s.id, s.fingerprint]), [['mes/rule/R-1', 'b'.repeat(64)]]);
  assert.equal(h.sent.reject.length + h.sent.withdraw.length + h.sent.unreject, 0);
  // while the request is in flight the button takes no second click
  h.props = { busy: true };
  assert.equal(h.click('Confirm · Promote to VERIFIED'), false, 'no second request while the first is in flight');
  assert.equal(h.sent.promote.length, 1);
  // without a fingerprint nothing can be bound to what was shown
  const bare = decision(detail({ fingerprint: '' })); bare.click('Promote to VERIFIED…');
  assert.equal(bare.click('Confirm · Promote to VERIFIED'), false); assert.ok(bare.nothingSent());
});

test('clicked: Reject… and Withdraw verification… only open their step; each sends from its Confirm button alone', () => {
  const r = decision(detail());
  assert.equal(r.click('Reject…'), true);
  assert.ok(r.nothingSent(), 'Reject… sends nothing');
  assert.equal(r.state.mode, 'reject');
  typeInto(r.view(), 'textarea', '  a guess  ');
  assert.equal(r.click('Confirm · Reject this draft'), true);
  assert.deepEqual(r.sent.reject, ['a guess']);
  assert.equal(r.sent.promote.length + r.sent.withdraw.length, 0);
  // withdrawing: a reason of three characters at least, typed on the card
  const w = decision(verified());
  assert.equal(w.click('Withdraw verification…'), true);
  assert.ok(w.nothingSent(), 'Withdraw verification… sends nothing');
  assert.equal(w.click('Confirm · Withdraw verification'), false, 'no reason, no click');
  typeInto(w.view(), 'input', 'ab');
  assert.equal(w.click('Confirm · Withdraw verification'), false, 'two characters are not a reason');
  typeInto(w.view(), 'input', ' wrong rule ');
  w.node = verified({ fingerprint: 'c'.repeat(64) });
  assert.equal(w.click('Confirm · Withdraw verification'), false, 'a changed node disables Confirm here too');
  w.node = verified();
  assert.equal(w.click('Confirm · Withdraw verification'), true);
  assert.deepEqual(w.sent.withdraw.map(([s, reason]) => [s.id, s.fingerprint, reason]), [['mes/rule/R-1', 'a'.repeat(64), ' wrong rule ']]);
  assert.deepEqual(withdrawRequest(w.sent.withdraw[0][0], w.sent.withdraw[0][1]), { id: 'mes/rule/R-1', expectedFingerprint: 'a'.repeat(64), reason: 'wrong rule' }, 'the request carries the reason trimmed');
  assert.equal(withdrawRequest(w.sent.withdraw[0][0], ' x '), null);
  // Unreject is one step: it brings the draft back to the queue and deletes nothing
  const u = decision(detail({ meta: { review: { status: 'rejected', by: 'lee', at: '2026-01-04T00:00:00Z' } } }));
  assert.equal(u.click('Unreject'), true); assert.equal(u.sent.unreject, 1);
  // a step that no longer applies (the node was promoted meanwhile) is the first one again
  assert.equal(stepOf('promote', { promote: false, reject: false, unreject: false, withdraw: true }), 'idle');
  assert.equal(stepOf('withdraw', { promote: false, reject: false, unreject: false, withdraw: true }), 'withdraw');
});

test('the decision card: every open step is framed alike, a card the person opened has no pulse of its own, and the focus has a place to go', () => {
  const html = (node, mode) => renderToStaticMarkup(createElement(DecisionView, { node, operator: 'op', state: decisionStart(mode, node), dispatch: () => {}, onPromote: () => {}, onReject: () => {}, onUnreject: () => {}, onWithdraw: () => {} }));
  for (const [node, mode] of [[detail(), 'promote'], [detail(), 'reject'], [verified(), 'withdraw'], [detail({ grade: 'DICTIONARY' }), 'promote']]) assert.match(html(node, mode), new RegExp(`data-state="pending"[^>]*data-step="${mode}"`), `${mode} is not framed as a decision of a person`);
  assert.match(html(verified(), 'idle'), /data-state="confirmed"/);
  assert.match(html(detail(), 'idle'), /<article tabindex="-1" class="cc dc"/, 'the card can take the focus when its step changes');
  const card = readFileSync(new URL('../src/components/DecisionCard.tsx', import.meta.url), 'utf8');
  assert.match(card, /if \(!same\) \(card\.current\?\.querySelector<HTMLElement>\('\.dc-field \.inp'\) \?\? card\.current\)\?\.focus\(\);/, 'after a change of step or standing the focus goes to the field, else to the card');
  assert.match(readFileSync(new URL('../src/screens/Nodes.tsx', import.meta.url), 'utf8'), /<DecisionCard key=\{node\.data\.id\} /, 'the card stays mounted when the grade changes, so it can take the focus after the decision');
});

test('clicked: Delete stale… only opens the statement; Confirm sends exactly what the statement said', () => {
  const bar = (props) => { const calls = { open: 0, cancel: 0, confirm: [] }; return { calls, view: createElement(PurgeBar, { stale: 3, orphans: { total: 2, verified: 1, bySource: { old: 2 } }, counting: false, kept: null, scope: 'mes', open: false, busy: false, onOpen: () => { calls.open++; }, onCancel: () => { calls.cancel++; }, onConfirm: (o) => calls.confirm.push(o), ...props }) }; };
  const idle = bar({});
  assert.equal(click(idle.view, 'Delete stale…'), true);
  assert.deepEqual([idle.calls.open, idle.calls.confirm], [1, []], 'the first button opens, and deletes nothing');
  assert.match(renderToStaticMarkup(idle.view), /3 stale · 2 orphans \(no source definition\)/);
  // open, with the orphan count read: the statement names both sets, and the request asks for both
  const both = bar({ open: true });
  assert.match(renderToStaticMarkup(both.view), /Delete 3 stale nodes and 2 orphan nodes \(no source definition\) in mes\. VERIFIED nodes are kept\. 1 of the orphans is VERIFIED and stays\./);
  assert.equal(click(both.view, 'Confirm · Delete 3 stale + 2 orphans'), true);
  assert.deepEqual(both.calls.confirm, [true]);
  assert.equal(click(both.view, 'Cancel'), true); assert.equal(both.calls.cancel, 1);
  // open, with the orphan count unknown: no "0 orphan nodes", and the request leaves the orphans alone
  const unknown = bar({ open: true, orphans: null });
  const said = renderToStaticMarkup(unknown.view);
  assert.match(said, /Delete 3 stale nodes in mes\./); assert.match(said, /The orphan count could not be read, so orphans are left alone/);
  assert.doesNotMatch(said, /0 orphan/);
  assert.equal(click(unknown.view, 'Confirm · Delete 3 stale nodes'), true);
  assert.deepEqual(unknown.calls.confirm, [false], 'what is not stated is not deleted');
  // while the orphans are being counted the statement cannot be opened; in flight the Confirm takes no second click
  assert.equal(click(bar({ counting: true, orphans: null }).view, 'Delete stale…'), false);
  const busy = bar({ open: true, busy: true });
  assert.equal(click(busy.view, 'Confirm · Delete 3 stale + 2 orphans'), false); assert.deepEqual(busy.calls.confirm, []);
  // the rule behind it
  assert.deepEqual([purgePlan(3, { total: 0, verified: 0 }, 'mes').orphans, purgePlan(3, null, 'mes').orphans, purgePlan(0, { total: 4, verified: 0 }, 'mes').orphans], [false, false, true]);
  assert.equal(purgePlan(0, null, 'mes').empty, true); assert.equal(purgePlan(1, null, 'every partition (a, b)').label, 'Confirm · Delete 1 stale node');
  // the request asks for the orphans only when told to
  const nodes = readFileSync(new URL('../src/screens/Nodes.tsx', import.meta.url), 'utf8');
  assert.match(nodes, /useEffect\(\(\) => \{ setLimit\(PAGE\); setPurging\(false\); \}, \[f\.q, dom\.param\]\);/, 'the step closes when the partitions in scope change');
  assert.match(nodes, /orphans=\{orphans\.isSuccess \? orphans\.data : null\} counting=\{orphans\.isPending\}/);
});

test('the clean-up request carries the orphans only when asked to', async () => {
  await withFetch(() => ({ deleted: 0, keptVerified: 0, byDomain: {} }), async (calls) => {
    await api.purgeStale({ domain: 'mes' }, false);
    await api.purgeStale({ domain: 'mes' }, true);
    await api.purgeStale({ domain: 'mes' });
    assert.deepEqual(calls.map((c) => [c.init.method, c.url]), [['DELETE', '/api/kb/stale?domain=mes'], ['DELETE', '/api/kb/stale?domain=mes&orphans=true'], ['DELETE', '/api/kb/stale?domain=mes']]);
  });
});

test('clicked: a step of the Pipeline (a forced run, stopping a batch, inheriting) states what happens, and only its Confirm sends', () => {
  const step = (ask, props = {}) => { const calls = { confirm: 0, cancel: 0 }; return { calls, view: createElement(AskStep, { ask, onConfirm: () => { calls.confirm++; }, onCancel: () => { calls.cancel++; }, ...props }) }; };
  const force = step(forceAsk('mes-sop', 'mes-sop'));
  const said = renderToStaticMarkup(force.view);
  assert.match(said, /Force re-extraction of mes-sop\./); assert.match(said, /unreviewed drafts are rewritten, and model-backed extractors are called \(and billed\) again\. VERIFIED nodes are not overwritten\./);
  assert.ok(said.indexOf('billed') < said.indexOf('Confirm · Force mes-sop'), 'the consequence comes before the button');
  assert.match(said, /class="btn btn-decide btn-sm"[^>]*>Confirm · Force mes-sop</, 'the person\'s confirmation is the orange fill');
  assert.equal(click(force.view, 'Cancel'), true); assert.deepEqual(force.calls, { confirm: 0, cancel: 1 }, 'Cancel closes the step and sends nothing');
  assert.equal(click(force.view, 'Confirm · Force mes-sop'), true); assert.deepEqual(force.calls, { confirm: 1, cancel: 1 });
  const stop = step(stopAsk(2));
  assert.match(renderToStaticMarkup(stop.view), /Stop the batch\.<\/b> The 2 queued sources will not run\. The run in progress finishes\.[\s\S]*class="btn btn-danger btn-sm"[^>]*>Confirm · Stop the batch</, 'a destructive step: a red outline, never a fill');
  assert.match(stopAsk(1).text, /The 1 queued source will not run/);
  const busy = step(forceAsk('every source', 'all'), { busy: true });
  assert.equal(click(busy.view, 'Confirm · Force all'), false, 'no second click while the request is in flight'); assert.equal(busy.calls.confirm, 0);
  // inheriting names what it will promote
  const many = inheritAsk('docs', Array.from({ length: 25 }, (_, i) => `docs/doc/n${i}`), 30);
  assert.equal(many.title, 'Promote the 25 ticked of 30 listed candidates of docs to VERIFIED');
  assert.match(many.text, /whoever can write the source can write that mark/); assert.match(many.text, /skipped and reported, not promoted/);
  assert.deepEqual([many.ids.length, many.more, many.confirm], [20, 5, 'Confirm · Promote 25 to VERIFIED']);
  assert.equal(inheritAsk('docs', ['docs/doc/a'], 1).title, 'Promote the 1 ticked of 1 listed candidate of docs to VERIFIED');
});

test('the candidate list is not read while a person reads it: neither polled, nor fetched when a run ends', async () => {
  // the mechanism the Pipeline uses (enabled: !open), on a real query client. A disabled query has no polling timer (the
  // library starts one only for an enabled query) and is passed over by an invalidation, which is what the end of a watched
  // run does to this list; it is marked out of date instead, and read once the person closes the list.
  const qc = new QueryClient(); let fetched = 0; const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const options = (open) => ({ queryKey: ['verified-candidates', 'mes-sop'], queryFn: async () => { fetched++; return { total: 12 + fetched }; }, enabled: !open, refetchInterval: 15000 });
  const obs = new QueryObserver(qc, options(false)); const off = obs.subscribe(() => {});
  try {
    await pause(20);
    assert.equal(fetched, 1, 'closed: the list is read');
    await qc.invalidateQueries({ queryKey: ['verified-candidates'] }); await pause(20);
    assert.equal(fetched, 2, 'closed: the end of a run reads it again');
    obs.setOptions(options(true)); await pause(10);
    await qc.invalidateQueries({ queryKey: ['verified-candidates'] }); // a run ends while the person reads
    await pause(40);
    assert.equal(fetched, 2, 'open: no request, whatever ends meanwhile');
    assert.deepEqual(obs.getCurrentResult().data, { total: 14 }, 'and what was listed stays as it was');
    obs.setOptions(options(false)); await pause(20);
    assert.equal(fetched, 3, 'closed again: read again, since it was marked out of date');
  } finally { off(); qc.clear(); }
});

test('two candidates opened in quick succession: the one asked for last is the one shown', () => {
  const order = latestOnly();
  const first = order.ask(), second = order.ask();
  assert.deepEqual([order.current(first), order.current(second)], [false, true], 'the slower answer of the first does not replace the second');
  order.drop();
  assert.equal(order.current(second), false, 'hidden, or the list closed: no answer on its way is shown');
  const pipe = readFileSync(new URL('../src/screens/Pipeline.tsx', import.meta.url), 'utf8');
  assert.match(pipe, /onSuccess: \(n, v\) => \{ setOpened\(\(o\) => new Map\(o\)\.set\(n\.id, n\)\); if \(order\.current\.current\(v\.ticket\)\) setShown\(n\.id\); \}/);
});

// ── what waits for a person ──
test('what waits for a person is one rule: pending review or verify again, never both, never a stale or a rejected node', () => {
  const n = (grade, extra = {}) => ({ grade, stale: false, rejected: false, ...extra });
  assert.equal(waitKindOf(n('DRAFT'), false), 'pending'); assert.equal(waitKindOf(n('INFERRED'), false), 'pending');
  assert.equal(waitKindOf(n('DICTIONARY'), false), null, 'a parsed node waits for nobody: it may be promoted');
  assert.equal(waitKindOf(n('DICTIONARY'), true), 'reverify'); assert.equal(waitKindOf(n('INFERRED'), true), 'reverify', 'a marked draft is verify again, not pending review as well');
  assert.equal(waitKindOf(n('VERIFIED'), true), null); assert.equal(waitKindOf(n('DRAFT', { stale: true }), false), null); assert.equal(waitKindOf(n('INFERRED', { rejected: true }), true), null);
  // the same answer as the decision card's, read from a whole node
  for (const [node, kind] of [[detail(), 'pending'], [detail({ grade: 'DICTIONARY' }), null], [detail({ grade: 'INFERRED', meta: { reverify: {} } }), 'reverify'], [detail({ stale: true }), null], [verified(), null],
    [detail({ meta: { reverify: {}, review: { status: 'rejected' } } }), null]]) {
    const st = standingOf(node);
    assert.equal(waitsForPerson(st) ? st.kind : null, kind);
    assert.equal(waitKindOf({ grade: node.grade, stale: node.stale, rejected: node.meta?.review?.status === 'rejected' }, !!node.meta?.reverify), kind, 'a list row and the card agree');
  }
  // the counts: the server counts by grade and by mark, and those overlap. With the two lists the overlap is taken out
  const stats = { byGrade: { DICTIONARY: 60, INFERRED: 4, DRAFT: 6, VERIFIED: 9 }, rejected: 2, reverify: 3 };
  assert.deepEqual(waitingOf(stats), { pending: 8, reverify: 3, total: 11 }, 'the server\'s own counts, while the lists are not known');
  const marked = [n('DICTIONARY'), n('INFERRED'), n('DRAFT', { rejected: true })]; // one of the three marked nodes was rejected since, one is a draft
  const stale = [n('DRAFT', { stale: true }), n('DICTIONARY', { stale: true }), n('INFERRED', { stale: true, rejected: true })];
  assert.deepEqual(waitingOf(stats, marked, stale), { pending: 6, reverify: 2, total: 8 }, '8 unrejected drafts, less the one that is to be verified again and the stale one; 2 of the 3 marked nodes wait');
  assert.deepEqual(waitingOf(stats, [], []), { pending: 8, reverify: 0, total: 8 });
  assert.deepEqual(waitingOf(undefined), { pending: 0, reverify: 0, total: 0 });
  // one vocabulary
  assert.deepEqual(WAIT_LABEL, { pending: 'pending review', reverify: 'verify again' });
  assert.equal(waitWords({ pending: 3, reverify: 1 }), '3 pending review · 1 verify again'); assert.equal(waitWords({ pending: 0, reverify: 1200 }), '1,200 verify again');
  assert.deepEqual(DECISION_WORDS, { pending: 'Waits for a person · pending review', reverify: 'Waits for a person · verify again' });
  // the queues ask for what waits: the verify-again queue leaves the rejected ones out, as the pending queue does
  assert.deepEqual([nodeRequests({ ...NO_FILTER, queue: 'reverify' }, {}, 500)[0].reverify, nodeRequests({ ...NO_FILTER, queue: 'reverify' }, {}, 500)[0].review], ['true', 'open']);
  assert.deepEqual(['pending', 'reverify'].map((q) => queueCount(q, STATS, { pending: 500, reverify: 4, total: 504 })), [500, 4], 'the queues show the counts every screen shows');
  assert.equal(knownTotal({ ...NO_FILTER, queue: 'pending' }, STATS, { pending: 500, reverify: 4, total: 504 }), 500);
});

test('the Pipeline says what waits on a source in the same two words, and what may be promoted is not waiting', () => {
  const note = renderToStaticMarkup(createElement(WaitsNote, { waits: { pending: ['sop/doc/a', 'sop/doc/b'], reverify: ['sop/doc/c'] }, dense: false }));
  assert.match(note, /class="pl-wait"[^>]*data-waits="3" data-pending="2" data-reverify="1"/);
  assert.match(note, /<b>3 nodes wait for a person<\/b>: 2 pending review · 1 verify again/);
  assert.match(note, /href="#\/nodes\/sop%2Fdoc%2Fc"[^>]*>Review in Nodes/, 'the way leads to a node that waits: one to verify again first');
  assert.match(renderToStaticMarkup(createElement(WaitsNote, { waits: { pending: [], reverify: ['sop/doc/c'] }, dense: true })), /<b>1 node waits for a person<\/b>: 1 verify again/);
  const pipe = readFileSync(new URL('../src/screens/Pipeline.tsx', import.meta.url), 'utf8');
  assert.match(pipe, /className=\{open \? 'pl-may is-open' : 'pl-may'\}/, 'a notice of its own, not the orange one');
  assert.match(pipe, /may be promoted — a person reads \{one \? 'it' : 'them'\} first/);
  assert.match(pipe, /const twice = list\.filter\(\(c\) => waitKind\.has\(c\.id\)\);/, 'a candidate that already waits is not counted a second time');
  const css = readFileSync(new URL('../src/styles/pipeline.css', import.meta.url), 'utf8');
  assert.match(css, /\.pl-may \{[^}]*border: 1px solid var\(--line\)[^}]*background: var\(--raised\)/, 'neutral: no orange frame');
});

test('the graph: both kinds of waiting are counted and named; a legend line for each kind; the rule is the screens\' own', () => {
  const data = { nodes: [gnode('a/doc/x', 'a'), gnode('a/doc/again', 'a'), gnode('a/doc/draft', 'a', { grade: 'DRAFT' }), gnode('a/doc/seen', 'a', { grade: 'INFERRED' }), gnode('a/doc/no', 'a', { grade: 'DRAFT', rejected: true }),
    gnode('a/doc/gone', 'a', { grade: 'DRAFT', stale: true }), gnode('a/doc/both', 'a', { grade: 'INFERRED' })], links: [] };
  const g = buildModel(data, ['a'], new Set(['a/doc/again', 'a/doc/both']));
  assert.deepEqual([g.waits, g.pending, g.again], [4, 2, 2], 'two pending review, two verify again; the rejected and the stale draft wait for nobody; the marked draft is counted once');
  const at = (id) => g.index.get(id);
  assert.ok((g.flags[at('a/doc/both')] & F_AGAIN) && !(g.flags[at('a/doc/draft')] & F_AGAIN));
  assert.ok(waitNamed(g, at('a/doc/draft')) && WAIT_NAMED >= 8, 'while few wait, every one of them is named');
  const legend = renderToStaticMarkup(createElement(GraphLegend, { g, hue: () => 'var(--p-1)', gradesOff: new Set(), onGrade: () => {}, onPartition: () => {}, onNextWait: () => {} }));
  assert.match(legend, /data-waits="4"[\s\S]*Waits for a person[\s\S]*data-wait="pending" data-n="2"[\s\S]*pending review <b>2<\/b>[\s\S]*data-wait="reverify" data-n="2"[\s\S]*verify again <b>2<\/b>/);
  assert.match(legend, />a <b>7<\/b>/, 'the partition is written as its id');
  assert.doesNotMatch(renderToStaticMarkup(createElement(GraphLegend, { g: buildModel({ nodes: [gnode('a/doc/x', 'a')], links: [] }, ['a']), hue: () => 'x', gradesOff: new Set(), onGrade: () => {}, onPartition: () => {}, onNextWait: () => {} })), /Waits for a person/, 'nothing waits: no line for it');
  // hundreds of drafts are told by their orange forms: they are not all named
  const many = buildModel({ nodes: Array.from({ length: WAIT_NAMED + 5 }, (_, i) => gnode(`a/doc/d${i}`, 'a', { grade: 'DRAFT' })), links: [] }, ['a']);
  assert.ok(!waitNamed(many, 0) && labelOrder(many, { sel: -1, cursor: -1, on: null, searching: false }).ids.length === 0);
  assert.ok(LABEL_EDGE >= 8);
});

// ── lists, filters, text ──
test('the pending queue is merged in the server\'s order: each answer keeps its own order, and no row before the cut is missing', () => {
  // the server sorts ids with localeCompare: '_' comes before a digit there, after it by code units
  const ids = ['wms/rule/sp_w_a_1', 'wms/rule/sp_w_a_2', 'wms/rule/sp_w_a1', 'wms/rule/sp_w_a2'];
  const server = (list, limit) => [...list].sort((a, b) => a.localeCompare(b)).slice(0, limit);
  assert.notDeepEqual([...ids].sort(), server(ids, 9), 'the two orders differ for these ids');
  const limit = 3;
  const drafts = server(ids, limit + 1).map((id) => sum(id, 'DRAFT'));                     // cut: a fifth row exists on the server
  const inferred = server(['wms/rule/sp_w_0', 'wms/rule/sp_w_b'], limit + 1).map((id) => sum(id, 'INFERRED'));
  const m = mergePages([inferred, drafts.concat(sum('wms/rule/sp_w_z', 'DRAFT'))], limit);
  const shown = m.rows.map((r) => r.id);
  assert.deepEqual(shown, ['wms/rule/sp_w_0', ...server(ids, limit)], 'the cut answer\'s rows, in the order the server gave them, with the other answer\'s rows that come before its last one');
  assert.equal(m.more, true);
  for (const id of server(ids, limit)) assert.ok(shown.includes(id), `${id} is missing before the cut`);
  // every answer is a prefix of itself in the merged list, whatever the ids
  const a = server(['x/a_1', 'x/a1', 'x/b'], 9).map((id) => sum(id, 'INFERRED')), b2 = server(['x/a_2', 'x/a2', 'x/c'], 9).map((id) => sum(id, 'DRAFT'));
  const whole = mergePages([a, b2], 5);
  assert.equal(whole.more, false); assert.equal(whole.rows.length, 6);
  for (const list of [a, b2]) assert.deepEqual(whole.rows.filter((r) => list.includes(r)), list, 'an answer\'s own order is kept');
  assert.deepEqual(whole.rows.map((r) => r.id), server(whole.rows.map((r) => r.id), 9), 'and the whole is in the server\'s order');
});

test('a filter whose option is gone is not kept; a node\'s text is read without the lines ingest wrote above it', () => {
  assert.equal(stillOffered('tenant', ['framework']), '', 'the partition that had this tier was switched off');
  assert.equal(stillOffered('tenant', ['framework', 'tenant']), 'tenant');
  assert.equal(stillOffered('tenant', undefined), 'tenant', 'before the options are known nothing is dropped');
  assert.equal(stillOffered('', []), '');
  const graph = readFileSync(new URL('../src/screens/Graph.tsx', import.meta.url), 'utf8');
  assert.match(graph, /setTier\(\(t\) => stillOffered\(t, tiers\)\); setSource\(\(x\) => stillOffered\(x, sourceIds\)\);/);
  assert.match(readFileSync(new URL('../src/screens/Nodes.tsx', import.meta.url), 'utf8'), /const type = stillOffered\(f\.type, types\), tier = stillOffered\(f\.tier, tiers\);/);
  // the header lines of a text
  const body = '- path: `prd-rules.md`\n- type: rule\n- words: 94\n- sections: 0\n\nA work order moves PLANNED.\n- not a header: a list item of the text';
  assert.deepEqual(splitHeader(body), { header: ['- path: `prd-rules.md`', '- type: rule', '- words: 94', '- sections: 0'], text: 'A work order moves PLANNED.\n- not a header: a list item of the text' });
  assert.deepEqual(splitHeader('A text.\n- path: x'), { header: [], text: 'A text.\n- path: x' });
  assert.deepEqual(splitHeader('- path: x\n- type: y'), { header: [], text: '- path: x\n- type: y' }, 'a text that is nothing but such lines is its own text');
  const reader = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(NodeReader, { node: detail({ body }), hue: 'var(--p-1)', onOpen: () => {} })));
  assert.match(reader, />source header<\/button>/); assert.match(reader, /aria-label="Node text">A work order moves PLANNED\./);
  assert.doesNotMatch(reader, /words: 94/, 'folded until asked for');
  assert.match(reader, />2 lines</);
});

test('a long id is cut in the middle and a title keeps its last part; the way to another screen has one wording', () => {
  const id = 'agdoc/section/limits.md-s3-3-the-action-is-allowed';
  const mid = renderToStaticMarkup(createElement(MidEllipsis, { text: id }));
  assert.match(mid, /^<span class="mid" title="agdoc\/section\/limits\.md-s3-3-the-action-is-allowed"><span class="mid-h">[^<]+<\/span><span class="mid-t">[^<]+<\/span><\/span>$/);
  assert.equal(mid.replace(/<[^>]+>/g, ''), id, 'the pieces are the whole text, so it is copied whole');
  const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8');
  assert.match(css, /\.mid-h \{[^}]*text-overflow: ellipsis/); assert.match(css, /\.mid-t \{ flex: none; \}/, 'the tail does not shrink');
  assert.doesNotMatch(readFileSync(new URL('../src/styles/screens.css', import.meta.url), 'utf8'), /^\.mid\b/m, 'one set of rules, in the shared stylesheet');
  // rows that used to cut at the end
  assert.match(renderToStaticMarkup(createElement(NodeRow, { n: sum(id), hue: 'x', waits: null })), /class="mid nrow-id mono"[\s\S]*class="mid mid-title nrow-t"/);
  assert.match(renderToStaticMarkup(createElement(HitRow, { h: { id, title: 'Limits › 3. The action is allowed', score: 1, grade: 'DICTIONARY', tier: 't', type: 'section', domain: 'a', source: 's:x', snippet: '' }, rank: 1, max: 1, hue: 'x', tokens: [], code: 'UNVERIFIED' })),
    /class="mid qhit-id mono"[\s\S]*class="mid mid-title qhit-t" title="Limits › 3\. The action is allowed"><span class="mid-h">Limits<\/span><span class="mid-t"> › 3\. The action is allowed</);
  assert.match(renderToStaticMarkup(createElement(Line, { e: node(id) })), /class="pl-ev-id"[^>]*><span class="mid"/);
  // the way to another screen
  const link = (props) => renderToStaticMarkup(createElement(ScreenLink, props));
  assert.match(link({ to: 'nodes', id: 'a/b' }), /^<a class="btn btn-secondary btn-sm" href="#\/nodes\/a%2Fb" title="Open in Nodes: a\/b">Open in Nodes/);
  assert.match(link({ to: 'nodes', id: 'a/b', review: true }), /class="btn btn-review btn-sm"[^>]*>Review in Nodes/);
  assert.match(link({ to: 'graph', id: 'a/b', quiet: true }), /class="btn btn-ghost btn-sm" href="#\/graph\/a%2Fb"[^>]*>Open in Graph/);
  const note = (n) => renderToStaticMarkup(createElement(StandingNote, { node: n }));
  assert.match(note(detail({ grade: 'DICTIONARY', meta: { reverify: { previousVerifiedBy: 'kim' } } })), /class="note note-person"[\s\S]*Waits for a person · verify again\.[\s\S]*kim verified it/);
  assert.match(note(detail({ grade: 'DICTIONARY' })), /^<div class="note"[\s\S]*Nobody has to act/);
});

test('a stale node is not citable, with the gate\'s own code; an empty search names its real cause first', () => {
  assert.equal(citeVerdict({ grade: 'VERIFIED', tier: 'tenant', stale: true }), 'FABRICATED', 'the gate drops a citation of a stale node as FABRICATED, whatever its grade');
  assert.equal(citeVerdict({ grade: 'DRAFT', tier: 'tenant', stale: true }), 'FABRICATED', 'staleness is judged first, as the gate does');
  assert.equal(citeGloss('FABRICATED'), CLAIM_CODES.FABRICATED); assert.match(citeGloss('FABRICATED'), /stale/);
  assert.deepEqual(citeCount([{ grade: 'VERIFIED', tier: 't', stale: true }, { grade: 'VERIFIED', tier: 't' }]), { hits: 2, citable: 1, FABRICATED: 1, UNVERIFIED: 0, TIER_DENIED: 0 });
  assert.match(renderToStaticMarkup(createElement(CiteBadge, { code: 'FABRICATED' })), /Not citable[\s\S]*FABRICATED/);
  const none = emptySearch({ active: 0, off: ['actiongate', 'mes'], tokens: 3, grade: '', otherGrades: 0 });
  assert.equal(none.title, 'Every partition is switched off'); assert.match(none.text, /none is \(actiongate, mes\)/);
  const some = emptySearch({ active: 1, off: ['mes'], tokens: 3, grade: '', otherGrades: 0 });
  assert.match(some.title, /of the partitions switched on/); assert.match(some.text, /^1 partition is switched off in the rail \(mes\): the search did not look there\. The search is lexical/, 'the cause that can be changed comes first');
  assert.equal(emptySearch({ active: 2, off: [], tokens: 0, grade: '', otherGrades: 0 }).title, 'Nothing was left of the query');
  assert.deepEqual([emptySearch({ active: 2, off: [], tokens: 2, grade: 'VERIFIED', otherGrades: 4 }).title, emptySearch({ active: 2, off: [], tokens: 2, grade: 'VERIFIED', otherGrades: 4 }).showAll], ['No VERIFIED node matches', true]);
  assert.equal(emptySearch({ active: 2, off: [], tokens: 2, grade: '', otherGrades: 0 }).title, 'No node shares a token with this query');
});

test('the event log puts the outcome first and calls what ingest wrote written; a failure names the root as configured', () => {
  // the outcome is the third thing on a line, after the squares and the glyph, in a column that does not shrink
  for (const [e, word] of [[node('sop/doc/a'), 'created'], [node('sop/doc/a', false), 'rewritten'], [{ type: 'protected', id: 'a/b', unitKey: 'x' }, 'protected'], [reject('a/b', ['no-title']), 'refused'],
    [reject('a/b', ['id-collision:x@y']), 'conflict'], [reject('a/b', ['store-error:EIO']), 'store error'], [unit('a.md', 'unchanged', 0), 'unchanged'], [unit('a.md', 'failed', 0), 'failed'], [{ type: 'stale', id: 'a/b', unitKey: 'x' }, 'stale']]) {
    assert.match(line(e), new RegExp(`^<div[^>]*><span class="pl-far"[\\s\\S]*?</span><span class="pl-ev-g"[\\s\\S]*?</span><span class="pl-ev-w">${word}</span>`), `${word} is not first on its line`);
  }
  const end = line({ type: 'run-end', run: aRun({ counts: cnt({ captured: 13, extracted: 13, promoted: 13 }) }) });
  assert.match(end, /class="pl-ev-y">written 13 · rejected 0 · protected 0 · unchanged 0 · stale 0 · 420 ms</);
  assert.doesNotMatch(end, /promoted/);
  const css = readFileSync(new URL('../src/styles/pipeline.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.pl-log \{[^}]*max-content/, 'the log is as wide as its panel: it never scrolls sideways');
  assert.match(css, /\.pl-ev \{ display: grid; grid-template-columns: 34px 14px 11ch minmax\(0, 1fr\);/, 'the id gives way, the outcome does not');
  assert.match(css, /\.pl-ev-y \{[^}]*white-space: normal; overflow-wrap: anywhere/, 'reasons wrap under the line');
  // the panel does not call a finished run live; the history counts what was written
  const panel = renderToStaticMarkup(createElement(EventPanel, { stream: { ...applyEvents(idleStream('run-7'), [{ type: 'run-start', run: aRun() }, { type: 'run-end', run: aRun() }], 0), openedAt: 0, reconnect: () => {} }, status: 'done', filter: 'all', onFilter: () => {}, forced: false }));
  assert.match(panel, /<h2>Run events<\/h2>/); assert.doesNotMatch(panel, /Live events/);
  const hist = renderToStaticMarkup(createElement(RunHistory, { runs: [aRun({ status: 'failed', error: "ENOENT: no such file or directory, scandir '/srv/studio/demo/src/missing'" })], loading: false, selected: null, onSelect: () => {}, forced: () => false, rootOf: () => 'src/missing' }));
  assert.match(hist, /\+ written · = unchanged/); assert.match(hist, /title="written"/);
  assert.match(hist, /class="pl-why">ENOENT: no such file or directory, scandir &#x27;src\/missing&#x27;</, 'the root as the configuration gives it');
  assert.doesNotMatch(hist, /\/srv\/studio/);
  // the rule
  assert.equal(cleanError("ENOENT: no such file or directory, scandir '/srv/studio/demo/src/missing/a.md'", './src/missing'), "ENOENT: no such file or directory, scandir './src/missing/a.md'");
  assert.equal(cleanError("EACCES: permission denied, open 'D:\\data\\kb\\docs\\a.md'", '../kb/docs'), "EACCES: permission denied, open '../kb/docs\\a.md'");
  assert.equal(cleanError('boom at /srv/kb/mes-sop', '/srv/kb/mes-sop'), 'boom at /srv/kb/mes-sop', 'an absolute root is what the configuration gives');
  assert.equal(cleanError('no path here', 'docs'), 'no path here'); assert.equal(cleanError('x', undefined), 'x');
  // a run of a source that is no longer defined: its root is not known, and the server's own path is not printed either
  assert.equal(cleanError("ENOENT: no such file or directory, scandir '/srv/studio/demo/archive/2025'", undefined), "ENOENT: no such file or directory, scandir '…/archive/2025'");
  assert.equal(cleanError("EIO: read error, open '/srv/studio/other/place/b.md' while reading '/srv/studio/demo/src/missing/a.md'", 'src/missing'), "EIO: read error, open '…/place/b.md' while reading 'src/missing/a.md'", 'the root as configured, any other path by its last two parts');
  assert.equal(cleanError('fetch failed: http://example.org/a/b/c', undefined), 'fetch failed: http://example.org/a/b/c', 'an address is not a path of the machine');
  const f = runFailure("ENOENT: no such file or directory, scandir '/srv/studio/demo/src/missing'", { id: 'mes-sop', root: 'src/missing' });
  assert.equal(f.what, 'The root "src/missing" does not exist (ENOENT).'); assert.match(f.fix, /Point the root of mes-sop in actiongate\.sources\.json at a directory that exists/);
  assert.match(runFailure('EACCES: permission denied', { id: 's', root: 'docs' }).fix, /read access/);
  assert.equal(runFailure('markdown: front matter is not closed', { id: 's', root: 'docs' }).what, 'markdown: front matter is not closed');
  const failedRow = row({ s: src({ root: 'src/missing' }), run: aRun({ status: 'failed', error: "ENOENT: no such file or directory, scandir '/srv/studio/demo/src/missing'" }) });
  assert.doesNotMatch(failedRow.replace(/title="[^"]*"/g, ''), /\/srv\/studio/, 'no path of the server\'s machine on the row');
  assert.match(failedRow, /The root &quot;src\/missing&quot; does not exist/);
});
