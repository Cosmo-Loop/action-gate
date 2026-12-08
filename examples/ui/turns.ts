/**
 * examples/ui/turns — @cosmo-loop/action-gate-ui pure layer checks (no React, no network).
 *  Trace merge (resume) · execution observation and its truncation · observation data parsing · confirmation input seeding · outcome · guards.
 *  Run (repo root): npx tsx examples/ui/turns.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { summarizeObservation as coreSummarize, cutAtTokenBoundary as coreCut } from '../../packages/core/src/copilot/summarize';
import { mergeTrace, execObservation, parseObservationData, seedActionInput, mergeResumeDefault, turnOutcome, summarizeObservation, truncateSummary, TRUNCATION_MARKER, ownHandler, parseActionText, canExecute, canResume, clientAutoDecision } from '../../packages/ui/src/turns';
let pass = 0, tot = 0;
const chk = (l: string, c: boolean, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const step = (n: number, name: string | null, obs?: any): any => ({ step: n, proposal: { claims: 0, action: name ? { name, kind: name.startsWith('W') ? 'command' : 'query' } : null }, answer: null, dropped: [], observation: obs, retrieved: [], ms: 1 });
(async () => {
  console.log('[A] mergeTrace — attaches the execution observation to the proposal step, or inserts an execution step');
  const execObs = { step: 3, name: 'W.save', input: { a: 1 }, ok: true, summary: '{"rtnResult":"OK"}' };
  const prev = [step(1, 'Q.list', { step: 1, name: 'Q.list', ok: true, summary: '[]' }), step(2, 'W.save')];
  const m1 = mergeTrace(prev, execObs, [step(4, null)]);
  chk('when the last previous step proposed the same command (no observation yet), the observation is attached there', m1.length === 3 && m1[1].observation === execObs && m1[2].step === 4);
  const m2 = mergeTrace([step(1, 'Q.list', { step: 1, name: 'Q.list', ok: true, summary: '[]' })], execObs, [step(4, null)]);
  chk('otherwise one execution step (kind command) is inserted', m2.length === 3 && m2[1].proposal.action?.name === 'W.save' && m2[1].proposal.action?.kind === 'command' && m2[1].observation === execObs);
  chk('without execObs it is a plain concatenation', mergeTrace(prev, undefined, [step(3, null)]).length === 3);

  console.log('[B] execObservation — next number after history; success = data JSON, failure = message');
  const h = [{ step: 1, name: 'Q', ok: true, summary: 'x' }, { step: 5, name: 'Q', ok: true, summary: 'y' }];
  const o1 = execObservation(h, 'W.save', { a: 1 }, { success: true, data: { rtnResult: 'OK', rows: [] } });
  const o2 = execObservation(h, 'W.save', {}, { success: false, code: 'DENIED', error: '권한 없음' });
  chk('exec observation is marked kind=command (its input stays evidence after a resume)', o1.kind === 'command' && o2.kind === 'command');
  chk('number = max+1, success summary is JSON', o1.step === 6 && o1.ok && o1.summary === '{"rtnResult":"OK","rows":[]}');
  chk('failure summary = "execution failed <code>: <message>" (message passed through verbatim)', !o2.ok && o2.summary === 'execution failed DENIED: 권한 없음');
  const big = execObservation([], 'Q', {}, { success: true, data: 'z'.repeat(5000) }, 100);
  // a string result is summarised as it is, without JSON quotes (the server loop's rule), so its 5000 characters are what is cut
  chk('summary cap: at most max chars, ends with the marker, omitted length in its own field', big.summary.length <= 100 && big.summary.endsWith(TRUNCATION_MARKER) && big.omitted === 5000 - (big.summary.length - TRUNCATION_MARKER.length));
  chk('the marker carries no digits', !/\d/.test(TRUNCATION_MARKER));
  {
    // every number token left in a cut summary must be a whole token of the original (no fragment that could ground a bare number)
    const data = { rows: Array.from({ length: 200 }, (_, i) => ({ lot: `L${100000 + i}`, qty: 123456.75 + i, at: '2026-12-02T08:15:00Z' })) };
    const full = JSON.stringify(data);
    const tokens = (x: string) => x.split(/[\s"{}[\],]/).filter(Boolean);
    const whole = new Set(tokens(full));
    let fragments = 0, checked = 0;
    for (let max = 40; max < 900; max += 7) {
      const r = summarizeObservation(data, max);
      const kept = r.summary.slice(0, -TRUNCATION_MARKER.length);
      checked++;
      if (r.summary.length > max || !r.summary.endsWith(TRUNCATION_MARKER) || r.omitted !== full.length - kept.length || !full.startsWith(kept)) fragments++;
      for (const tk of tokens(kept)) if (!whole.has(tk)) fragments++;
    }
    chk(`cuts at ${checked} sizes never leave a token fragment`, fragments === 0, `fragments=${fragments}`);
    chk('a short value is not cut and has no omitted field', JSON.stringify(summarizeObservation({ a: 1 }, 100)) === '{"summary":"{\\"a\\":1}"}');
    const fail = execObservation([], 'W', {}, { success: false, code: 'X', error: 'e'.repeat(500) }, 60);
    chk('a long failure message is cut by the same rule', fail.summary.length <= 60 && fail.summary.endsWith(TRUNCATION_MARKER) && typeof fail.omitted === 'number');
    chk('truncateSummary passes short text through', truncateSummary('abc', 3).summary === 'abc');
  }

  console.log('[B2] the cut is the core\'s: both implementations give the same text on shared vectors');
  {
    // the vectors: a thousands-separated number at every cut position inside it, a surrogate pair, strings, values JSON writes
    //  differently, and limits the core corrects. Any difference means one side could ground a sentence the other drops.
    const vectors: [unknown, number][] = [];
    const json = JSON.stringify({ pad: 'x'.repeat(100), total: '1,234,567', grandTotal: '12,345.50', tail: 'y'.repeat(40) });
    for (let max = 90; max < json.length + 2; max++) vectors.push([json, max]);
    const text = 'scrap total 1,234,567 pieces, then 9,999 more and 1,23 odd on line L1 at 2026-12-02 ' + '\u{1F600}'.repeat(6) + ' end';
    for (let max = 1; max < text.length + 2; max++) vectors.push([text, max]);
    // a limit that is not a whole number is floored by both, also when the cut is called directly
    for (const max of [15.5, 20.5, 33.9, 60.25]) vectors.push([text, max], [json, max + 80]);
    for (const v of [{ a: 1, n: 9007199254740993n }, 'plain text', undefined, null, 0, [1, 2, 3], { s: 'with "quotes" and 1,000' }]) for (const max of [4000, 8, 20, 0, -3, NaN, 2.7]) vectors.push([v, max]);
    const cyclic: any = { a: 1 }; cyclic.self = cyclic; vectors.push([cyclic, 4000]);
    // figures that white space or a mark does not end: digit groups (any space, the narrow no-break one included), characters
    //  nothing is drawn for, magnitude words and letters, East Asian magnitudes, dates and times written out in parts.
    //  Each is swept at every limit, so every cut position inside the figure is compared
    const FIGURES = ['"1,234,567"', '"1 000 000"', '"1\u202F000\u202F000"', '"9\uFEFF99"', '"9\f99"', '"412 thousand"', '"412  thousand"', '"412 K"', '"412 bn"',
      '"412 만 개"', '"3억 5천만"', '"1만 2만 3만"', '"2026년 12월 2일"', '"2026. 12. 2."', '"2026年 12月 2日"', '"10시 30분"', '"2 Dec 2026"', '"1\t000"'];
    for (const f of FIGURES) { const t = `total ${f} end`; for (let max = 1; max < t.length + TRUNCATION_MARKER.length + 2; max++) vectors.push([t, max]); }
    // a text exactly at the limit, a limit that is not a number, and one figure repeated past the default limit
    vectors.push(['x'.repeat(4000), 4000], ['abc def ghi', NaN], ['abc def ghi', 0.5], ['abc def ghi', Infinity]);
    for (const f of ['1만 ', '3억 5천만 ', '2026年12月2日 ', '412 K ']) vectors.push([f.repeat(Math.ceil(4100 / f.length)), 4000]);
    let diff = 0; let first = '';
    for (const [v, max] of vectors) {
      const a = summarizeObservation(v, max), b = coreSummarize(v, max);
      if (JSON.stringify(a) !== JSON.stringify(b)) { diff++; first ||= `${JSON.stringify(String(v)).slice(0, 40)} @${max}: ui ${JSON.stringify(a.summary.slice(-30))} core ${JSON.stringify(b.summary.slice(-30))}`; }
      if (typeof v === 'string' && max >= 1) {
        const c = truncateSummary(v, max), d = coreCut(v, max);
        if (c.summary !== d.text || c.omitted !== d.omitted) { diff++; first ||= `cut ${max}: ui ${JSON.stringify(c.summary.slice(-30))} core ${JSON.stringify(d.text.slice(-30))}`; }
      }
    }
    chk(`${vectors.length} vectors: same summary and omitted length`, diff === 0, first);
    const at = json.indexOf('1,234,567');
    for (const k of [1, 2, 5, 6]) {
      const r = truncateSummary(json, at + k + TRUNCATION_MARKER.length);
      chk(`a cut ${k} characters into "1,234,567" leaves no part of it`, !/1,?(234,?)?$/.test(r.summary.slice(0, -TRUNCATION_MARKER.length)), r.summary.slice(-30));
    }
    // what a cut must never leave at the end of the kept text: the value, the cut positions, the fragments that would read as another figure
    const MUST_NOT_REMAIN: [string, RegExp][] = [
      ['"1,234,567"', /1,?(234,?)?$/], ['"1 000 000"', /1( 000)?$/], ['"1\u202F000\u202F000"', /1(\u202F000)?$/], ['"9\uFEFF99"', /"9\uFEFF?$/], ['"9\f99"', /"9\f?$/],
      ['"412 thousand"', /412 ?$/], ['"412  thousand"', /412 *$/], ['"412 K"', /412 ?$/], ['"412 만 개"', /412 ?$/], ['"3억 5천만"', /3억 ?$/],
      ['"2026년 12월 2일"', /2026년?( 12월?)? ?$/], ['"2026. 12. 2."', /2026\.?( 12\.?)? ?$/], ['"10시 30분"', /10시? ?$/], ['"2 Dec 2026"', /2 ?$/],
    ];
    for (const [f, bad] of MUST_NOT_REMAIN) {
      const t = `total ${f} ${'z'.repeat(40)}`, at = t.indexOf(f) + 1;
      let left = '';
      for (let k = 1; k < f.length - 1 && !left; k++) { const r = truncateSummary(t, at + k + TRUNCATION_MARKER.length); const kept = r.summary.slice(0, -TRUNCATION_MARKER.length); if (bad.test(kept)) left = `${k}: ${JSON.stringify(kept)}`; }
      chk(`no cut inside ${JSON.stringify(f)} leaves a part of it`, !left, left);
    }
    chk('separate figures stay separate: "1만 2만" may be cut between them', truncateSummary(`total 1만 2만 ${'z'.repeat(40)}`, 8 + TRUNCATION_MARKER.length).summary === 'total 1만' + TRUNCATION_MARKER && truncateSummary(`total 1만 2만 ${'z'.repeat(40)}`, 10 + TRUNCATION_MARKER.length).summary === 'total 1만 ' + TRUNCATION_MARKER);
    chk('a text exactly at the limit is returned as it is', JSON.stringify(truncateSummary('abc def', 7)) === '{"summary":"abc def"}');
    chk('a cut right after a group comma does not leave "1,"', truncateSummary(`total 1,234,567 ${'z'.repeat(40)}`, 8 + TRUNCATION_MARKER.length).summary === 'total ' + TRUNCATION_MARKER);
    chk('a limit that is not a number leaves the marker alone and counts the whole text as omitted', JSON.stringify(truncateSummary('abc def ghi', NaN)) === JSON.stringify({ summary: TRUNCATION_MARKER, omitted: 11 }));
    const exec = execObservation([], 'Report.close', {}, { success: true, data: { rows: 'r'.repeat(3970), grandTotal: '1,234,567' } });
    chk('an execution observation ends without a fragment of the number', !/1,234 …/.test(exec.summary) && exec.summary === coreSummarize({ rows: 'r'.repeat(3970), grandTotal: '1,234,567' }).summary, exec.summary.slice(-30));
  }

  console.log('[B3] the copy is the core\'s rule, not a likeness of it: the token-boundary rule reads the same in both files');
  {
    // Shared vectors only catch the figures someone thought of. The core's rule grows with the grounding check (a new magnitude,
    //  a new way of writing a date), and a copy that falls behind cuts inside a figure the core keeps whole — a fragment that can
    //  ground a sentence. So the rule itself is compared: every declaration from BOUNDARY through the end of retreat(), with
    //  comments, type annotations and non-null marks removed. A change to the core's rule fails here until the copy follows it.
    const rule = (file: string) => {
      const src = readFileSync(join(__dirname, '..', '..', file), 'utf8');
      const from = src.indexOf('const BOUNDARY'), fn = src.indexOf('function retreat('), to = src.indexOf('\n}\n', fn);
      if (from < 0 || fn < from || to < 0) return '';
      return src.slice(from, to + 2)
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"])\/\/[^\n]*/g, '$1')
        .replace(/:\s*Record<string, number>/g, '').replace(/\((\w+): [^,()]+?(, (\w+): [^,()]+?)?\)(: number)?/g, (_m, a, _r, b) => `(${a}${b ? ', ' + b : ''})`)
        .replace(/(?<=[\w\])])!(?=[.,;)\]\s])/g, '').replace(/\s+/g, ' ').trim();
    };
    const ui = rule('packages/ui/src/turns.ts'), core = rule('packages/core/src/copilot/summarize.ts');
    let at = 0; while (at < ui.length && ui[at] === core[at]) at++;
    chk('the rule was found in both files', ui.length > 500 && core.length > 500, `${ui.length} / ${core.length} characters`);
    chk('the ui copy of the rule is the core\'s, character for character', ui === core, ui === core ? '' : `first difference: ui ${JSON.stringify(ui.slice(at, at + 60))} · core ${JSON.stringify(core.slice(at, at + 60))}`);
    // the cut loop around the rule (the room left for the mark, where the retreat stops, what is returned) is compared the same way:
    //  the body of truncateSummary with the body of cutAtTokenBoundary, the two names that differ (the mark, the result's field) aside
    const loop = (file: string, fn: string) => {
      const src = readFileSync(join(__dirname, '..', '..', file), 'utf8');
      const head = src.indexOf(`export function ${fn}(`), to = src.indexOf('\n}\n', head);
      if (head < 0 || to < 0) return '';
      return src.slice(src.indexOf('{\n', head) + 2, to)
        .replace(/(^|[^:\\'"])\/\/[^\n]*/g, '$1').replace(/\bTRUNCATED\b/g, 'TRUNCATION_MARKER').replace(/\{ text: /g, '{ summary: ')
        .replace(/\s+/g, ' ').trim();
    };
    const uiLoop = loop('packages/ui/src/turns.ts', 'truncateSummary'), coreLoop = loop('packages/core/src/copilot/summarize.ts', 'cutAtTokenBoundary');
    chk('the cut loop around the rule is the core\'s too', uiLoop.length > 200 && uiLoop === coreLoop, uiLoop === coreLoop ? `${uiLoop.length} characters` : `ui ${JSON.stringify(uiLoop)} · core ${JSON.stringify(coreLoop)}`);
  }

  console.log('[C] parseObservationData · seedActionInput');
  chk('JSON → object, otherwise the string', (parseObservationData('{"screen":"PRD-010"}') as any).screen === 'PRD-010' && parseObservationData('plain') === 'plain');
  chk('seed: object copied · JSON string accepted · normaliser applied · garbage → empty', (seedActionInput({ line: 'L1' }) as any).line === 'L1' && (seedActionInput('{"a":1}') as any).a === 1 && (seedActionInput({ line: 'L1' }, (o) => ({ line_code: o.line })) as any).line_code === 'L1' && Object.keys(seedActionInput('bad')).length === 0);

  console.log('[D] mergeResumeDefault — only the trace is merged, everything else comes from the new result');
  const prevR: any = { request: 'r', status: 'needs-confirm', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, history: [], trace: prev, usage: { input: 1, output: 1, steps: 1 } };
  const nextR: any = { ...prevR, status: 'answered', trace: [step(4, null)], usage: { input: 2, output: 2, steps: 1 } };
  const r = mergeResumeDefault(prevR, nextR, execObs);
  chk('status from the new result, trace merged', r.status === 'answered' && r.trace.length === 3);
  chk('usage is the sum of both calls (the turn used both)', r.usage.input === 3 && r.usage.output === 3 && r.usage.steps === 2 && r.usage.cacheRead === undefined, JSON.stringify(r.usage));
  const rc = mergeResumeDefault({ ...prevR, usage: { input: 1, output: 1, steps: 1, cacheRead: 5 } }, { ...nextR, usage: { input: 1, output: 1, steps: 1, cacheWrite: 2 } }, execObs);
  chk('cache counters are summed when either call reports them', rc.usage.cacheRead === 5 && rc.usage.cacheWrite === 2, JSON.stringify(rc.usage));

  console.log('[turnOutcome] outcome classification');
  {
    const base = { request: 'x', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, trace: [], usage: { input: 0, output: 0, steps: 0 }, autonomous: false } as any;
    const okObs = { step: 1, name: 'Screen.click', ok: true, summary: '{"outcome":"done"}' };
    const badObs = { step: 1, name: 'Screen.click', ok: false, summary: '실행 실패 HOST: 거부' };
    const partObs = { step: 1, name: 'Screen.setInputs', ok: true, summary: '{"outcome":"partial","partial":["x"]}' };
    chk('running', turnOutcome({ running: true }).outcome === 'running');
    chk('pending (needs-confirm, before exec)', turnOutcome({ running: false, out: { ...base, status: 'needs-confirm', history: [] } }).outcome === 'pending');
    chk('failed (last observation failed)', turnOutcome({ running: false, out: { ...base, status: 'answered', history: [badObs] } }).outcome === 'failed');
    chk('failed (exec rtnResult DENIED)', turnOutcome({ running: false, out: { ...base, status: 'needs-confirm', history: [] }, exec: { success: true, data: { rtnResult: 'DENIED', rtnMessage: '권한 없음' } } }).outcome === 'failed');
    chk('partial', turnOutcome({ running: false, out: { ...base, status: 'answered', history: [partObs] } }).outcome === 'partial');
    chk('done', turnOutcome({ running: false, out: { ...base, status: 'answered', history: [okObs] } }).outcome === 'done');
  }
  console.log('[turnOutcome] commands decide, queries do not; executions survive the resume; partial only at the top level');
  {
    const base = { request: 'x', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, trace: [], usage: { input: 0, output: 0, steps: 0 } } as any;
    const cmdFail = { step: 1, name: 'Wo.cancel', kind: 'command' as const, ok: false, summary: 'execution failed RULE: released' };
    const cmdOk = { step: 1, name: 'Wo.cancel', kind: 'command' as const, ok: true, summary: '{"ok":1}' };
    const qOk = { step: 2, name: 'Wo.get', kind: 'query' as const, ok: true, summary: '{"wo":"W1"}' };
    const qFail = { step: 2, name: 'Wo.get', kind: 'query' as const, ok: false, summary: 'execution failed INVALID: field date' };
    const A = turnOutcome({ running: false, out: { ...base, status: 'answered', history: [cmdFail, qOk] } });
    chk('A: a failed confirmed command followed by a successful query → failed', A.outcome === 'failed' && /released/.test(A.reason ?? ''), JSON.stringify(A));
    const B = turnOutcome({ running: false, out: { ...base, status: 'answered', history: [cmdOk, qFail] } });
    chk('B: a successful command followed by a failed query → done, the query failure as reason', B.outcome === 'done' && /query failed/.test(B.reason ?? ''), JSON.stringify(B));
    const C = turnOutcome({ running: false, out: { ...base, status: 'answered', history: [{ ...qOk, summary: '{"rows":[{"lot":"L1","outcome":"partial"}]}' }] } });
    chk('C: query rows that contain outcome partial do not make the turn partial', C.outcome === 'done', JSON.stringify(C));
    const ex = { name: 'Wo.cancel', input: {}, result: { success: false, code: 'RULE', error: 'refused' }, obs: cmdFail };
    chk('after the resume (exec cleared) the recorded execution still decides', turnOutcome({ running: false, out: { ...base, status: 'answered', history: [qOk] }, executions: [ex] }).outcome === 'failed');
    const exOk = { ...ex, result: { success: true, data: { outcome: 'partial' } }, obs: cmdOk };
    chk('a later successful execution overrides an earlier failed one; its partial outcome counts', turnOutcome({ running: false, out: { ...base, status: 'answered', history: [] }, executions: [ex, exOk] }).outcome === 'partial');
    const P = turnOutcome({ running: false, out: { ...base, status: 'needs-confirm', history: [] }, executions: [ex] });
    chk('a new card after a failed command is pending, with the failure as reason', P.outcome === 'pending' && /previous command failed/.test(P.reason ?? ''));
    chk('an observation without kind counts as a command (fail closed)', turnOutcome({ running: false, out: { ...base, status: 'answered', history: [{ step: 1, name: 'X', ok: false, summary: 'no' }] } }).outcome === 'failed');
    chk('executing → running', turnOutcome({ running: false, executing: true, out: { ...base, status: 'needs-confirm', history: [] } }).outcome === 'running');
  }
  console.log('[turnOutcome] an answered turn that carries a reason is not a completed request');
  {
    const base = { request: 'x', answer: null, answerRequiresConfirm: false, droppedClaims: [], pendingAction: null, trace: [], usage: { input: 0, output: 0, steps: 0 } } as any;
    const refusal = { step: 1, name: 'Wo.cancel', ok: false, rejected: true, code: 'DENIED', summary: 'gate refused: missing permission PRD_CANCEL@L2' };
    const R = turnOutcome({ running: false, out: { ...base, status: 'answered', reason: 'refused', answer: [{ text: 'I could not cancel it.', evidence: 'x', requiresConfirm: true }], history: [refusal] } });
    chk('refused: failed, with the refusal code and summary as the reason', R.outcome === 'failed' && /DENIED/.test(R.reason ?? '') && /PRD_CANCEL@L2/.test(R.reason ?? ''), JSON.stringify(R));
    const M = turnOutcome({ running: false, out: { ...base, status: 'answered', reason: 'model-output', error: 'the model response was not a proposal', history: [] } });
    chk('model-output: failed, with the error as the reason', M.outcome === 'failed' && /not a proposal/.test(M.reason ?? ''), JSON.stringify(M));
    const S = turnOutcome({ running: false, out: { ...base, status: 'budget', reason: 'steps', error: 'step budget', history: [] } });
    chk('a budget reason stays failed as before', S.outcome === 'failed');
  }

  console.log('[guards] own-property handlers · action text · execute/resume preconditions · client auto budget');
  {
    const fn = () => 1;
    chk('ownHandler: own function only', ownHandler({ a: fn }, 'a') === fn && ownHandler({}, 'constructor') === undefined && ownHandler({}, 'toString') === undefined && ownHandler({ a: 1 as any }, 'a') === undefined && ownHandler(undefined, 'a') === undefined);
    chk('parseActionText: object only, empty and blank refused', parseActionText('{"a":1}').ok && !parseActionText('').ok && !parseActionText('  ').ok && !parseActionText('null').ok && !parseActionText('[]').ok && !parseActionText('{').ok);
    const pa = { name: 'W', kind: 'command', requiresConfirm: true as const, proposalId: 'p1' };
    const t: any = { id: 1, running: false, continuing: false, executing: false, out: { pendingAction: pa, history: [] } };
    chk('canExecute: current pending action', canExecute(t, 1) === pa && canExecute(t, t) === pa);
    chk('canExecute: refused while executing / running / after an execution', !canExecute({ ...t, executing: true }) && !canExecute({ ...t, running: true }) && !canExecute({ ...t, execObs: {} }));
    chk('canExecute: stale snapshot (different pending action) refused, same proposalId accepted', !canExecute(t, { ...t, out: { pendingAction: { ...pa, proposalId: 'p0' } } }) && canExecute(t, { ...t, out: { pendingAction: { ...pa } } }) === pa);
    chk('canResume: only with a recorded execution and nothing in flight', canResume({ ...t, execObs: {} }) && !canResume(t) && !canResume({ ...t, execObs: {}, running: true }) && !canResume({ ...t, execObs: {}, executing: true }));
    const d1 = clientAutoDecision(undefined, 'Ui.open', { p: 1 }, 2);
    const d2 = d1.run ? clientAutoDecision(d1.next, 'Ui.open', { p: 2 }, 2) : d1;
    const d3 = d2.run ? clientAutoDecision(d2.next, 'Ui.open', { p: 3 }, 2) : d2;
    chk('clientAutoDecision: runs up to the cap, then stops', d1.run && d2.run && !d3.run);
    chk('clientAutoDecision: the same action and input twice in a row stop', d1.run && !clientAutoDecision(d1.next, 'Ui.open', { p: 1 }, 20).run);
    chk('clientAutoDecision: cap 0 never runs', !clientAutoDecision(undefined, 'Ui.open', {}, 0).run);
  }
  console.log(`\n${pass}/${tot} PASS`); process.exit(pass === tot ? 0 : 1);
})();
