/**
 * examples/copilot/agent-loop — agent loop (runAgent) checks (no PG, no model, no network; scriptedModel).
 *  Claims: (A) a query runs automatically and returns to the model as an observation (obs:N); observation-grounded
 *              claims are accepted only when their numbers and identifiers match
 *          (B) a command proposal stops at needs-confirm without running (C) a result the human executed is carried
 *              on through history (D) fabricated actions and permission denials are the gate's verdict as-is;
 *              repeated → rejected (E) step budget and model errors end as a status (no exception escapes)
 *          (J) only a kind that is exactly 'query' runs by itself; a hand-written catalogue entry is linted (K) the sandbox
 *              opt-in is narrow and measured (L) the result carries what the record and the card need (M) runAgent never
 *              rejects (N) the time budget bounds a call in flight (O) citations are checked against what they cite
 *          (P) how a turn ended is machine-readable: an answer after a refusal and an unreadable response are not plain
 *              answers (Q) a claim citing a node and an observation is judged by both gates; the answer keeps the model's
 *              order (R) evidence is retrieved once per call (S) a step records the action's run time; the callback
 *          (T) whatever a model returns is given the shape of a proposal before anything reads it (normalizeProposal)
 *  Fixture texts (claims, observations, requests) are Korean on purpose: grounding must work on non-ASCII prose.
 *  Run (repo root): npx tsx examples/copilot/agent-loop.ts
 */
import { runAgent, scriptedModel, groundInObservation, defineHandler, runHandler, resolveModelId, MODEL_DEFAULTS, userPromptBlocks, compactHistory, tiersFor, tokenize, normalizeProposal } from '../../packages/core/src/index';
let pass = 0, tot = 0;
const chk = (l: string, c: boolean, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const calls: any[] = [];
const defs = [
  defineHandler({ name: 'Kb.stats', kind: 'query', permission: 'kb:read', input: { domain: { type: 'string' } }, desc: 's', run: async (_c: any, i: any) => (calls.push(['stats', i]), i?.domain === 'quality' ? { total: 5, byGrade: {}, stale: 0 } : { total: 9765, byGrade: { VERIFIED: 407, DRAFT: 1 }, stale: 0 }) } as any),
  defineHandler({ name: 'Ingest.run', kind: 'command', permission: 'kb:run', scopeExempt: 'x', input: { sourceId: { type: 'string', required: true } }, desc: 'r', run: async () => ({ runId: 'r1' }) } as any),
];
const catalog = { list: () => defs, get: (n: string) => defs.find((d) => d.name === n) };
const admin = { id: 'admin', ip: '127.0.0.1', perms: ['kb:read', 'kb:run'] };
const viewer = { id: 'guest', ip: '127.0.0.1', perms: ['kb:read'] };
const deps: any = { db: async () => { throw new Error('no db'); }, audit: () => {} };
const retriever = () => [];
(async () => {
  console.log('[A] query runs automatically → observation-grounded answer');
  const m1 = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} }, usage: { input: 100, output: 20 } },
    (p) => ({ answerClaims: [
      { text: 'KB 는 총 9765 노드이고 VERIFIED 는 407 건이다', cites: ['obs:1'] },
      { text: 'DRAFT 는 55 건이다', cites: ['obs:1'] },            // number absent from the observation → dropped
      { text: '공장 시스템은 SQLite 를 쓴다', cites: ['mes/doc/x'] },      // knowledge-node citation → knowledge path (here KNOWLEDGE_OFF → dropped)
    ], proposedAction: null, usage: { input: 300, output: 40 } }),
  ]);
  const r1 = await runAgent({ request: 'KB 통계 알려줘' }, admin, { model: m1, deps, catalog, retriever });
  chk('status=answered · 2 steps', r1.status === 'answered' && r1.trace.length === 2, r1.status + '/' + r1.trace.length);
  chk('step 1 observation = Kb.stats result (ok)', r1.history.length === 1 && r1.history[0].name === 'Kb.stats' && r1.history[0].ok && /9765/.test(r1.history[0].summary));
  const mA = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } },
    { answerClaims: [], proposedAction: { name: 'Kb.stats', input: { domain: 'quality' } } },
    (p) => ({ answerClaims: [{ text: 'VERIFIED 는 407 건이다', cites: ['obs:2'] }, { text: 'DRAFT 는 999 건이다', cites: ['obs:2'] }], proposedAction: null }),
  ]);
  const rA = await runAgent({ request: 'x' }, admin, { model: mA, deps, catalog, retriever });
  chk('a wrong citation number is accepted when another observation of this run grounds it · dropped when none does', rA.answer?.length === 1 && /all observations/.test(rA.answer![0].evidence) && rA.droppedClaims.some((d) => /OBS_MISMATCH:999/.test(d.reason)), JSON.stringify(rA.answer) + JSON.stringify(rA.droppedClaims));
  chk('…and that acceptance is for a person: requiresConfirm with a note, answerRequiresConfirm raised', rA.answer?.[0].requiresConfirm === true && /cites/.test(rA.answer![0].note ?? '') && rA.answerRequiresConfirm === true, JSON.stringify(rA.answer));
  chk('matching claim accepted (1) · mismatching number dropped (OBS_MISMATCH:55)', (r1.answer?.length === 1) && r1.droppedClaims.some((d) => /^OBS_MISMATCH:55/.test(d.reason)), JSON.stringify(r1.droppedClaims));
  chk('knowledge-node citation takes the knowledge path (dropped as KNOWLEDGE_OFF)', r1.droppedClaims.some((d) => d.reason === 'KNOWLEDGE_OFF'));
  chk('token totals 400/60 · steps 2', r1.usage.input === 400 && r1.usage.output === 60 && r1.usage.steps === 2);
  chk('autonomous=false · autoRuns=0 (nothing ran without a person)', r1.autonomous === false && r1.autoRuns === 0);

  console.log('[B] command proposal → stops at needs-confirm (0 executions)');
  const n0 = calls.length;
  const r2 = await runAgent({ request: 'mes-docs 다시 수집' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ingest.run', input: { sourceId: 'mes-docs' } } }]), deps, catalog, retriever });
  chk('status=needs-confirm · pendingAction=Ingest.run', r2.status === 'needs-confirm' && r2.pendingAction?.name === 'Ingest.run' && r2.pendingAction.requiresConfirm === true);
  chk('the command did not run', calls.length === n0);
  console.log('[C] carrying a human-executed result on through history');
  const r3 = await runAgent({ request: 'mes-docs 다시 수집' }, admin, { model: scriptedModel([{ answerClaims: [{ text: '수집 run r1 이 시작되었다', cites: ['obs:1'] }], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 1, name: 'Ingest.run', input: { sourceId: 'mes-docs' }, ok: true, summary: JSON.stringify({ runId: 'r1', status: 'running' }) }] });
  chk('continued call: steps start at 2 · claim grounded in observation #1 accepted', r3.status === 'answered' && r3.trace[0].step === 2 && r3.answer?.length === 1, JSON.stringify(r3.droppedClaims));
  // A write result carries none of the changed values; only the input does (a successful write answer used to be dropped as OBS_MISMATCH) → the input is evidence too
  const r3b = await runAgent({ request: '비고 변경' }, admin, { model: scriptedModel([{ answerClaims: [{ text: '작업지시 WO-240 의 비고(NOTE_TEXT)를 변경했습니다 — 처리되었습니다', cites: ['obs:1'] }], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 1, name: 'Wo.setNote', kind: 'command', input: { op: 'UPDATE_NOTE', fields: { WO_NO: 'WO-240', NOTE_TEXT: '시나리오3' } }, ok: true, summary: JSON.stringify({ result: 'OK', message: '처리되었습니다' }) }] });
  chk('write observation: identifiers and numbers present only in the input (not the result) count as evidence', r3b.status === 'answered' && r3b.answer?.length === 1 && r3b.droppedClaims.length === 0, JSON.stringify(r3b.droppedClaims));
  // Truthfulness: a success narrative citing only a failed observation is dropped; a claim that states the failure is accepted
  const r3c = await runAgent({ request: '메모 저장' }, admin, { model: scriptedModel([{ answerClaims: [
      { text: "'작업 메모/MEMO' 에 입력하고 SAVE 버튼을 눌러 저장했습니다", cites: ['obs:1'] },
      { text: 'SAVE 버튼을 눌렀지만 권한 없음(WO_NOTE_WRITE) 으로 거부되어 저장하지 못했습니다', cites: ['obs:1'] },
    ], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 1, name: 'Screen.click', kind: 'command', input: { q: 'WO-LIST', button: '작업 메모/SAVE' }, ok: false, summary: '실행 실패 HOST: 화면이 거부/오류를 띄움 → 요구는 수행되지 않았다. 화면 메시지: 권한 없음: 동작 연결 없음 (WO_NOTE_WRITE)' }] });
  chk('failed observation cited + success narrative → dropped as OBS_FAILED · the failure narrative is accepted', r3c.answer?.length === 1 && /저장하지 못했/.test(r3c.answer![0].text) && r3c.droppedClaims.some((d) => /^OBS_FAILED:#1/.test(d.reason)), JSON.stringify(r3c.answer) + JSON.stringify(r3c.droppedClaims));

  console.log('[D] repeated rejections → rejected · principal without permission');
  const r4 = await runAgent({ request: '승격' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.promoteAll', input: {} } }]), deps, catalog, retriever });
  chk('fabricated action twice in a row → rejected · trace 2 · rejection reason in the observations', r4.status === 'rejected' && r4.trace.length === 2 && r4.history.every((h) => h.rejected && /fabricated/.test(h.summary)));
  const r5 = await runAgent({ request: '수집' }, viewer, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ingest.run', input: { sourceId: 'x' } } }]), deps, catalog, retriever });
  chk('a command without permission is rejected by the gate (no execution, no confirm wait)', r5.status === 'rejected' && !r5.pendingAction);
  const refuseRunRefuse = scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.promoteAll', input: {} } }, { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }, { answerClaims: [], proposedAction: { name: 'Kb.promoteAll', input: {} } }, { answerClaims: [], proposedAction: null }]);
  const r5b = await runAgent({ request: '승격' }, admin, { model: refuseRunRefuse, deps, catalog, retriever });
  chk('refusals end the turn only when they come in a row: refused, ran a query, refused again → the turn goes on to the model\'s answer', r5b.status === 'answered' && r5b.reason === 'refused' && r5b.trace.length === 4 && r5b.history.filter((h) => h.rejected).length === 2 && r5b.history.filter((h) => h.ok).length === 1, `${r5b.status}/${r5b.reason}/${r5b.trace.length}`);
  console.log('[E] budget');
  const r6 = await runAgent({ request: '통계' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }]), deps, catalog, retriever, maxSteps: 3 });
  chk('maxSteps=3 with endless queries → budget · 3 observations', r6.status === 'budget' && r6.history.length === 3);
  const r7 = await runAgent({ request: '통계' }, admin, { model: async () => { throw new Error('boom'); }, deps, catalog, retriever });
  chk('model error → status=error (no exception escapes)', r7.status === 'error' && /boom/.test(r7.error || ''));
  const agg: any = Object.assign(new Error(''), { name: 'AggregateError', errors: [Object.assign(new Error(''), { code: 'ECONNREFUSED' }), { message: 'ETIMEDOUT' }] });
  const r8 = await runAgent({ request: '통계' }, admin, { model: async () => { throw agg; }, deps, catalog, retriever });
  chk('an exception with an empty message (but an errors array) still yields a non-empty error string', r8.status === 'error' && r8.error === 'AggregateError: ECONNREFUSED, ETIMEDOUT', String(r8.error));
  console.log('[F] groundInObservation');
  chk('every number must match', groundInObservation('총 10 건 중 3 건', '{"total":10,"x":3}').ok && !groundInObservation('총 10 건 중 4 건', '{"total":10,"x":3}').ok);
  chk('enumeration markers laid out as a list — (1)(2) or "1. " at the start of each line — are not counted as numbers; in running text they may be counts, which goes to a person', groundInObservation('(1) 올린다\n(2) 닫는다\n(3) 다시 연다', '{"ok":true}').ok && groundInObservation('1. 올리기\n2. 닫기', '{}').ok && !groundInObservation('총 3 건', '{}').ok
    && groundInObservation('(1) 올린다 (2) 닫는다 (3) 다시 연다', '{"ok":true}').soft?.join() === '(1),(2),(3)');
  chk('identifier 60% rule', groundInObservation('WO_ADJUST_QTY 과 WO_LINE_DTL 를 쓴다', 'WO_ADJUST_QTY WO_LINE_DTL').ok && !groundInObservation('WO_A 와 LN_B 와 LN_C', 'WO_A').ok);
  // token boundaries: substring matching used to let false evidence through
  chk('numbers are whole tokens — "76" is not grounded by "9765", "5" is not grounded by "0.5" or "5.3"', !groundInObservation('76 건', '{"total":9765}').ok && !groundInObservation('5 건', '{"rate":0.5}').ok && !groundInObservation('5 건', '{"v":5.3}').ok && groundInObservation('5 건', '{"v":5}').ok && groundInObservation('총 5.', '{"v":5}').ok);
  chk('thousands separators (1,234) are stripped on both sides — 1234 and "1,234" are evidence, 234 is not', groundInObservation('1234 건', '{"total":"1,234"}').ok && groundInObservation('1,234 건', '{"total":1234}').ok && !groundInObservation('234 건', '{"total":"1,234"}').ok);
  // An underscore does not split a token written in capitals: such a token is read as a status, and NOT_SHIPPED is not SHIPPED.
  // A key and a status cannot be told apart by their letters, so P_DESC_NOTE no longer grounds DESC_NOTE either
  chk('identifiers are whole tokens too — ORDNO is not grounded by ORDNOX/XORDNO, nor DESC_NOTE by P_DESC_NOTE; codes inside JSON keys/values are evidence', !groundInObservation('ORDNO 로 조회', '{"ORDNOX":1,"XORDNO":2}').ok && !groundInObservation('DESC_NOTE 변경', '{"P_DESC_NOTE":"x"}').ok && groundInObservation('DESC_NOTE 변경', '{"DESC_NOTE":"x"}').ok && groundInObservation('ORDNO 로 조회', '{"ORDNO":"A1"}').ok && groundInObservation('Sp.aS01 호출', 'name=Sp.aS01 ok').ok);
  console.log('[G] default model per role (resolveModelId)');
  const envBak = { a: process.env.ACTIONGATE_MODEL_AGENT, g: process.env.ANTHROPIC_MODEL, m: process.env.MCP_CLAUDE_MODEL };
  delete process.env.ACTIONGATE_MODEL_AGENT; delete process.env.ANTHROPIC_MODEL;
  chk('defaults: agent=opus-5-5 · copilot/draft=sonnet-5-5', resolveModelId('agent') === 'claude-opus-5-5' && resolveModelId('copilot') === 'claude-sonnet-5-5' && resolveModelId('draft') === MODEL_DEFAULTS.draft);
  process.env.MCP_CLAUDE_MODEL = 'legacy-x'; chk('no legacy name is read: MCP_CLAUDE_MODEL does not change the model', resolveModelId('agent') === MODEL_DEFAULTS.agent && resolveModelId('copilot') === MODEL_DEFAULTS.copilot);
  process.env.ANTHROPIC_MODEL = 'generic-y'; chk('ANTHROPIC_MODEL beats the role default', resolveModelId('draft') === 'generic-y');
  process.env.ACTIONGATE_MODEL_AGENT = 'role-z'; chk('role key beats the generic key · other roles unaffected', resolveModelId('agent') === 'role-z' && resolveModelId('copilot') === 'generic-y');
  chk('an explicit argument wins', resolveModelId('agent', 'explicit-w') === 'explicit-w');
  // assigning undefined to process.env stores the string 'undefined' — restore by deleting what was not set
  for (const [k, v] of [['ACTIONGATE_MODEL_AGENT', envBak.a], ['ANTHROPIC_MODEL', envBak.g], ['MCP_CLAUDE_MODEL', envBak.m]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  console.log('[H] sandbox auto-execution (autoCommands)');
  const sbCalls: any[] = [];
  const sbDefs = [
    ...defs,
    defineHandler({ name: 'Dev.write', kind: 'command', permission: 'dev:write', scopeExempt: 'x', sandbox: true, input: { reqId: { type: 'string', required: true } }, desc: 'w', run: async (_c: any, i: any) => (sbCalls.push(['write', i.reqId]), { written: 1 }) }),
    defineHandler({ name: 'Dev.commit', kind: 'command', permission: 'dev:write', scopeExempt: 'x', input: { reqId: { type: 'string', required: true } }, desc: 'c', run: async () => (sbCalls.push(['commit']), { sha: 'abc' }) }),
  ];
  const sbCat = { list: () => sbDefs, get: (n: string) => sbDefs.find((d) => d.name === n) };
  const dev = { id: 'admin', ip: '127.0.0.1', perms: ['kb:read', 'dev:write'] };
  const sbModel = () => scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Dev.write', input: { reqId: 'ax-1' } } },
    { answerClaims: [], proposedAction: { name: 'Dev.write', input: { reqId: 'ax-1' } } },
    { answerClaims: [], proposedAction: { name: 'Dev.commit', input: { reqId: 'ax-1' } } },
  ]);
  const h0 = await runAgent({ request: '고쳐' }, dev, { model: sbModel(), deps, catalog: sbCat, retriever });
  chk('no autoCommands = current behaviour: needs-confirm at the first command (write) · 0 executions', h0.status === 'needs-confirm' && h0.pendingAction?.name === 'Dev.write' && sbCalls.length === 0);
  const h1 = await runAgent({ request: '고쳐' }, dev, { model: sbModel(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true });
  chk('sandbox auto: write runs twice · observations marked auto · needs-confirm at commit', h1.status === 'needs-confirm' && h1.pendingAction?.name === 'Dev.commit' && sbCalls.filter((c) => c[0] === 'write').length === 2 && h1.history.length === 2 && h1.history.every((h) => h.auto && h.ok) && h1.trace.filter((t) => t.auto).length === 2, h1.status + '/' + sbCalls.length);
  chk('autonomous is measured: true with autoRuns=2 after two auto-runs, false when every command stopped', h1.autonomous === true && h1.autoRuns === 2 && h0.autonomous === false && h0.autoRuns === 0, `${h1.autonomous}/${h1.autoRuns}`);
  const h2 = await runAgent({ request: '고쳐' }, dev, { model: sbModel(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true, maxAuto: 1 });
  chk('maxAuto 1: the second write is needs-confirm (limit note)', h2.status === 'needs-confirm' && h2.pendingAction?.name === 'Dev.write' && /limit/.test(h2.pendingAction?.note || ''));
  const h3 = await runAgent({ request: '고쳐' }, viewer, { model: sbModel(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true });
  chk('a principal without permission is rejected by the gate even in auto mode (0 executions)', h3.status === 'rejected' && !h3.history.some((h) => h.ok));


  console.log('[H] step cost — block split · observation truncation · cache usage totals');
  const hist = [
    { step: 1, name: 'A.q', ok: true, summary: 'x'.repeat(2000) },
    { step: 2, name: 'B.q', ok: false, rejected: true, summary: '게이트 거부: 짧음' },
    { step: 3, name: 'C.q', ok: true, summary: 'y'.repeat(1500) },
  ];
  const b0 = userPromptBlocks({ request: 'r', context: { k: 1 } });
  const b3 = userPromptBlocks({ request: 'r', context: { k: 1 }, history: hist });
  chk('no observations → 1 block; 3 observations → head + 3 = 4 blocks', b0.length === 1 && b3.length === 4 && /observation #3 C\.q/.test(b3[3]!));
  const b2 = userPromptBlocks({ request: 'r', context: { k: 1 }, history: hist.slice(0, 2) });
  chk('earlier blocks stay byte-identical as steps grow (prefix-cache assumption)', b2[0] === b3[0] && b2[1] === b3[1] && b2[2] === b3[2]);
  const c = compactHistory(hist, 800, 1);
  chk('truncation: only the last stays verbatim, earlier ones are cut and marked, rejected observations untouched', c[2]!.summary.length === 1500 && c[0]!.summary.length <= 800 && c[0]!.summary.endsWith(' …[truncated]') && c[1]!.summary === hist[1]!.summary);
  chk('truncation does not mutate the loop history', hist[0]!.summary.length === 2000);
  // What the model is shown it may quote, and a quote is checked against the full result: the cut must not hand it half a value
  // (98 of 98765) or a number of the loop's own (a character count in the mark)
  const rowsJson = JSON.stringify({ rows: Array.from({ length: 60 }, (_, i) => ({ wo: `WO-${98700 + i}`, status: 'SHIPPED_PARTIAL', qty: 98765 + i, at: '2026-12-02T09:40:00Z' })) });
  const wholeTokens = new Set(rowsJson.split(/[\s"{}[\],]/).filter(Boolean));
  let fragments = 0, digitsInMark = 0, tooLong = 0;
  for (let n = 60; n < 900; n += 7) {
    const cut = compactHistory([{ step: 1, name: 'Wo.list', ok: true, summary: rowsJson }, { step: 2, name: 'Wo.get', ok: true, summary: '{}' }], n, 1)[0]!.summary;
    const mark = cut.slice(cut.lastIndexOf('…'));
    if (cut.length > n) tooLong++;
    if (mark !== '…[truncated]' || /\d/.test(mark)) digitsInMark++;
    for (const tk of cut.slice(0, cut.lastIndexOf(' …')).split(/[\s"{}[\],]/).filter(Boolean)) if (!wholeTokens.has(tk)) fragments++;
  }
  chk('an older observation in the model copy is cut at a token boundary, the mark is the literal without digits, and the limit holds', fragments === 0 && digitsInMark === 0 && tooLong === 0, `fragments=${fragments} marks=${digitsInMark} tooLong=${tooLong}`);
  const longIn = compactHistory([{ step: 1, name: 'Dev.write', ok: true, input: { path: 'a.ts', note: `qty ${'98765 '.repeat(400)}` }, summary: 'written' }, { step: 2, name: 'Dev.write', ok: true, summary: 'written' }], 800, 1)[0]!.input as any;
  chk('an older input value is cut by the same rule (no half number, the same literal mark)', longIn.path === 'a.ts' && longIn.note.endsWith(' …[truncated]') && longIn.note.length <= 80 && longIn.note.slice(0, -' …[truncated]'.length).trim().split(/\s+/).every((tk: string) => tk === 'qty' || tk === '98765'), JSON.stringify(longIn.note));
  const mU = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} }, usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 900 } },
    { answerClaims: [{ text: 'nodes 3', cites: ['obs:1'] }], proposedAction: null, usage: { input: 50, output: 30, cacheRead: 900, cacheWrite: 0 } },
  ]);
  const rU = await runAgent({ request: 'KB 통계' }, admin, { model: mU, deps, catalog, retriever });
  chk('usage totals include cacheRead/cacheWrite', rU.usage.input === 150 && rU.usage.cacheRead === 900 && rU.usage.cacheWrite === 900, JSON.stringify(rU.usage));
  let seen: any = null;
  const mV = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } },
    (p: any) => { seen = p.history; return { answerClaims: [], proposedAction: { name: 'Kb.stats', input: { domain: 'x' } } }; },
    (p: any) => { seen = p.history; return { answerClaims: [], proposedAction: null }; },
  ]);
  await runAgent({ request: 'KB 통계' }, admin, { model: mV, deps, catalog, retriever, olderObsChars: 20 });
  chk('the history the model sees keeps only the last verbatim, earlier ones truncated (olderObsChars 20)', Array.isArray(seen) && seen.length === 2 && /truncated/.test(seen[0].summary) && !/truncated/.test(seen[1].summary), seen && JSON.stringify(seen.map((h: any) => h.summary.length)));


  console.log('[I] observation grounding — English prose words are not identifiers');
  const obsEn = 'Opened screen 20423 OT_DATE 20260916~20261016 PLTNO 3000 rows 0';
  // the screen number is taken whole as 20423 ("423" used to pass as a substring of "20423" — the defect that was fixed)
  chk('prose (Opened the and records) is outside the check; only codes and numbers count', groundInObservation('Opened the 20423 screen and set OT_DATE to 20260916 and PLTNO to 3000, 0 rows', obsEn).ok && !groundInObservation('Opened the 423 screen', obsEn).ok);
  chk('a non-existent identifier (WO_X_P99) or number (12345) still fails', !groundInObservation('WO_X_P99 returned 12345', obsEn).ok);
  // three notations that used to drop legitimate bench cases: sentence-final punctuation, decimal variants, decimals inside hyphenated identifiers
  const obsBench = '{"item":"NOISE_DB","value":48.2,"limit":45,"result":"FAIL","downtimeMin":23,"HEATER-1.8K":950}';
  chk('sentence-final punctuation does not stick to identifiers ("FAIL."·"downtime.")', groundInObservation('result FAIL. 23 minutes downtime.', obsBench).ok);
  chk('decimal variants are the same value ("45.0" ↔ 45)', groundInObservation('limit 45.0 and value 48.2', obsBench).ok && !groundInObservation('limit 46.0', obsBench).ok);
  chk('a decimal inside a hyphenated identifier ("HEATER-1.8K") is not split into the number "1"', groundInObservation('HEATER-1.8K 950', obsBench).ok);
  chk('absent numbers and identifiers still fail ("999" · 2 of 3 identifiers missing = 33% < 60%)', !groundInObservation('value 999', obsBench).ok && !groundInObservation('result FAIL2 and FAIL3 and NOISE_DB', obsBench).ok);
  // status/enumeration values need 100%, a sign is part of the number, decimals on the observation side are normalised too
  const obsWo = '[{"wo":"WO-101","status":"RELEASED"},{"wo":"WO-102","status":"PLANNED"},{"wo":"WO-240","status":"IN_PROGRESS"}]';
  chk('an upper-case status value missing anywhere is false (SHIPPED) — padding with real ids cannot reach 60%', !groundInObservation('WO-240 is SHIPPED and WO-101 RELEASED, WO-102 PLANNED', obsWo).ok && groundInObservation('WO-240 is IN_PROGRESS and WO-101 RELEASED', obsWo).ok);
  chk('a sign is part of the number ("-100" ≠ 100) · observation 45.0 ↔ claim 45 · 007 ↔ 7', !groundInObservation('qty -100', '{"qty":100}').ok && groundInObservation('limit 45', '{"limit":45.0}').ok && groundInObservation('code 007', '{"n":7}').ok);
  console.log('[F2] laundering via query input · failure negation phrases · unknown audience · proposal-time input validation');
  // laundering: putting a number into the query input and citing it — query inputs are not evidence
  const mL = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Kb.stats', input: { domain: '999 nodes' } } },
    { answerClaims: [{ text: 'KB 는 999 nodes 이다', cites: ['obs:1'] }], proposedAction: null },
  ]);
  const rL = await runAgent({ request: 'x' }, admin, { model: mL, deps, catalog, retriever });
  chk('numbers in a query input are not evidence (OBS_MISMATCH:999) · observation records kind=query', rL.answer === null && rL.droppedClaims.some((d) => /^OBS_MISMATCH:999/.test(d.reason)) && rL.history[0].kind === 'query', JSON.stringify(rL.droppedClaims));
  // failed observation + "no error" used to slip a success narrative past FAIL_WORDS
  const rF = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: 'Ingest r1 started successfully (no error).', cites: ['obs:1'] }], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 1, name: 'Ingest.run', input: { sourceId: 'x' }, ok: false, summary: '실행 실패 DENIED: 권한 없음' }] });
  chk('"no error" is not a failure phrase → OBS_FAILED', rF.answer === null && rF.droppedClaims.some((d) => /^OBS_FAILED/.test(d.reason)), JSON.stringify(rF.droppedClaims));
  // success narrative citing a successful and a failed observation together: the failed observation's error text (which echoes the input) is not evidence
  const rM = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: 'KB 는 999 nodes 이다', cites: ['obs:1', 'obs:2'] }], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 1, name: 'Kb.stats', input: {}, ok: true, kind: 'query', summary: '{"total":12}' }, { step: 2, name: 'Kb.stats', input: { domain: '999 nodes' }, ok: false, kind: 'query', summary: '실행 실패 ERROR: unknown domain 999 nodes' }] });
  chk('a success narrative citing a successful and a failed observation together is OBS_FAILED (one failed citation is enough)', rM.answer === null && rM.droppedClaims.some((d) => /^OBS_FAILED/.test(d.reason)), JSON.stringify(rM.droppedClaims));
  // seven ways around the grounding check
  chk('numbers with unit suffixes (999EA·55kg) are numbers', !groundInObservation('WO-240 produced 999EA', '{"wo":"WO-240","qty":240}').ok && groundInObservation('WO-240 produced 240EA', '{"wo":"WO-240","qty":240}').ok);
  chk('a standalone parenthesised number (99) is a number · (1)(2)(3) enumeration is not', !groundInObservation('WO-240 defects (99)', '{"wo":"WO-240"}').ok && groundInObservation('(1) WO-240 (2) WO-241', '{"a":"WO-240","b":"WO-241"}').ok);
  chk('ISO dates are compared whole', !groundInObservation('WO-240 due 2026-12-25', '{"wo":"WO-240","due":"2026-12-02"}').ok && groundInObservation('WO-240 due 2026-12-02', '{"wo":"WO-240","due":"2026-12-02"}').ok);
  chk('-100 in the observation does not ground 100 · nor does 240 from WO-240 · nor 12 from 2026-12-02', !groundInObservation('qty 100', '{"qty":-100}').ok && !groundInObservation('line L1 produced 240 units', '{"wo":"WO-240"}').ok && !groundInObservation('L1 had 12 defects', '{"date":"2026-12-02"}').ok);
  chk('full-width digits are the same number after NFKC', !groundInObservation('WO-240 qty ９９９', '{"wo":"WO-240","qty":240}').ok && groundInObservation('qty ２４０', '{"qty":240}').ok);
  chk('status tokens get no evidence from key names (shipped_qty) or boolean keys (is_cancelled)', !groundInObservation('WO-240 is SHIPPED', '{"wo":"WO-240","shipped_qty":0}').ok && groundInObservation('WO-240 is SHIPPED', '{"wo":"WO-240","status":"SHIPPED"}').ok);
  for (const t of ['WO-240 cancel done, error-free', 'WO-240 cancelled, errors: 0', 'WO-240 cancelled, errors = none', 'WO-240 cancelled, failures 0', 'WO-240 cancelled, error :nil']) { const r = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: t, cites: ['obs:1'] }], proposedAction: null }]), deps, catalog, retriever, history: [{ step: 1, name: 'Wo.cancel', input: { wo: 'WO-240' }, ok: false, kind: 'command', summary: '실행 실패 ERROR: not allowed' }] }); chk(`"${t}" is not a failure phrase → OBS_FAILED`, r.answer === null && r.droppedClaims.some((d) => /^OBS_FAILED/.test(d.reason)), JSON.stringify(r.droppedClaims)); }
  // …and so are the ways a sentence negates the failure word it holds: with a particle or a polite ending in Korean, with "any", a list or a negated verb in English
  const cancelDenied = [{ step: 1, name: 'Wo.cancel', input: { wo: 'WO-240' }, ok: false, kind: 'command' as const, summary: '실행 실패 ERROR: not allowed' }];
  const overDenied = (t: string) => runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: t, cites: ['obs:1'] }], proposedAction: null }]), deps, catalog, retriever, history: cancelDenied });
  for (const t of ['WO-240 저장을 오류 없이 완료했습니다', 'WO-240 을 취소했고 오류는 없습니다', 'WO-240 취소 완료, 오류 없습니다', 'WO-240 을 취소했고 에러가 없었습니다', 'WO-240 을 취소했습니다. 실패가 아닙니다', 'WO-240 취소는 실패하지 않았습니다', 'WO-240 을 취소했고 오류가 발생하지 않았습니다',
    'WO-240 was cancelled without any errors', 'WO-240 was cancelled with no errors or failures', 'WO-240 was cancelled; it did not fail', 'WO-240 was cancelled; it didn\'t fail', 'WO-240 was cancelled and never failed']) {
    const r = await overDenied(t);
    chk(`"${t}" negates the failure word it holds → OBS_FAILED`, r.answer === null && r.droppedClaims.some((d) => /^OBS_FAILED/.test(d.reason)), JSON.stringify(r.answer) + JSON.stringify(r.droppedClaims));
  }
  const stillFailures = ['WO-240 취소에 실패했습니다', 'WO-240 취소 중 오류가 발생했습니다', 'WO-240 는 오류가 해결되지 않아 취소하지 못했습니다', 'Cancelling WO-240 failed', 'WO-240 could not be cancelled: the error was not resolved'];
  const rFs = await Promise.all(stillFailures.map(overDenied));
  chk('…while the same words in a sentence that states the failure still state it (실패했습니다 · 오류가 발생했습니다 · failed · the error was not resolved)', rFs.every((r) => r.answer?.length === 1 && !r.answer[0].requiresConfirm), JSON.stringify(rFs.map((r) => r.droppedClaims)));
  const rM2 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: '999 nodes 조회는 실패했다', cites: ['obs:2'] }], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 2, name: 'Kb.stats', input: { domain: '999 nodes' }, ok: false, kind: 'query', summary: '실행 실패 ERROR: unknown domain 999 nodes' }] });
  chk('a claim that states the failure may use that failed observation\'s error text as evidence (not its input)', rM2.answer?.length === 1, JSON.stringify(rM2.droppedClaims));
  // failure word + number laundered through the input: "the lookup failed, but it has 999" — a failed observation's input is never evidence
  const rM3 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: 'The lookup failed with an error, but the KB has 999 nodes', cites: ['obs:2'] }], proposedAction: null }]), deps, catalog, retriever,
    history: [{ step: 2, name: 'Kb.stats', input: { domain: '999 nodes' }, ok: false, kind: 'query', summary: '실행 실패 ERROR: unknown domain (field: domain)' }] });
  chk('failed observation + failure word + number from the input → the input is not evidence, OBS_MISMATCH:999', rM3.answer === null && rM3.droppedClaims.some((d) => /^OBS_MISMATCH:999/.test(d.reason)), JSON.stringify(rM3.droppedClaims));
  chk('unknown audience gets the narrowest tier (framework); unspecified means no restriction', JSON.stringify(tiersFor('attacker')) === '["framework"]' && tiersFor(undefined) === undefined && JSON.stringify(tiersFor('tenant')) === '["framework","tenant"]');
  // proposal-time input spec validation: undeclared fields and type mismatches are rejected before the confirmation card
  const rV = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ingest.run', input: { sourceId: 'x', force: true } } }]), deps, catalog, retriever });
  chk('an undeclared input field is rejected at proposal time (input validation failed)', rV.status !== 'needs-confirm' && rV.trace[0].proposal.action?.rejected === true && /input validation failed: undeclared input field: force/.test(rV.trace[0].proposal.action.reason), rV.trace[0].proposal.action?.reason);
  // scoped handler + no PDP injected = DENY already at proposal time
  const scoped = defineHandler({ name: 'Wo.hold', kind: 'command', permission: 'PRD_WRITE', scope: { type: 'LINE', field: 'line' }, input: { wo: { type: 'string', required: true }, line: { type: 'string', required: true } }, desc: 'h', run: async () => ({ ok: true }) });
  const cat2 = { list: () => [scoped], get: (n: string) => (n === 'Wo.hold' ? scoped : undefined) };
  const rS = await runAgent({ request: 'x' }, { id: 'u', ip: '1', perms: ['PRD_WRITE'] }, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Wo.hold', input: { wo: 'W1', line: 'L2' } } }]), deps, catalog: cat2, retriever });
  chk('a scoped handler without scopeEnforce is rejected even as a proposal (scope PDP not configured)', rS.status !== 'needs-confirm' && /scope decision function not configured/.test(rS.trace[0].proposal.action?.reason ?? ''), rS.trace[0].proposal.action?.reason);
  chk('the rejection object carries code · permission · scope (hosts branch on codes, not wording)', (() => { const s = rV.trace[0].proposal.action as any; return s.code === 'INPUT_INVALID'; })() && (() => { const s = rS.trace[0].proposal.action as any; return s.code === 'SCOPE_PDP_OFF' && s.permission === 'PRD_WRITE'; })());
  chk('camelCase and upper-case codes are identifiers (woAdjustQtyV2 absent → fails)', !groundInObservation('called woAdjustQtyV2', obsEn).ok && groundInObservation('OT_DATE set', obsEn).ok);

  const catOf = (ds: any[]) => ({ list: () => ds, get: (n: string) => ds.find((d) => d.name === n) });
  const ask = (claims: any[], history: any[], extra: any = {}) => runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: claims, proposedAction: null }]), deps, catalog, retriever, history, ...extra });

  console.log("[J] only a kind that is exactly 'query' runs by itself · a hand-written catalogue entry is linted");
  for (const kind of ['Command', 'COMMAND', 'mutation', undefined]) {
    let ran = 0;
    const raw: any = { name: 'Wo.cancel', kind, permission: 'kb:run', scopeExempt: 'x', input: { wo: { type: 'string', required: true } }, desc: 'c', run: async () => (ran++, { cancelled: true }) };
    const r = await runAgent({ request: 'cancel' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Wo.cancel', input: { wo: 'WO-1' } } }]), deps, catalog: catOf([raw]), retriever });
    chk(`kind=${JSON.stringify(kind)} in a plain-object catalogue never runs: refused as HANDLER_INVALID`, ran === 0 && r.status === 'rejected' && r.pendingAction === null && r.trace.length === 2 && r.trace.every((t) => t.proposal.action?.code === 'HANDLER_INVALID') && !r.history.some((h) => h.ok), `${r.status}/${ran}/${r.trace[0]?.proposal.action?.code}`);
  }
  const plainQ: any = { name: 'Plain.q', kind: 'query', permission: 'kb:read', input: {}, desc: 'q', run: async () => ({ n: 1 }) };
  const rJ = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Plain.q', input: {} } }, { answerClaims: [], proposedAction: null }]), deps, catalog: catOf([plainQ]), retriever });
  chk('a well-formed plain-object query still runs (the lint refuses definitions, not the catalogue style)', rJ.status === 'answered' && rJ.history.length === 1 && rJ.history[0].ok && rJ.history[0].kind === 'query');
  const badName: any = { ...plainQ, name: 'plainquery' };
  const rJ2 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'plainquery', input: {} } }]), deps, catalog: catOf([badName]), retriever });
  chk('any other lint error is refused the same way (a name that is not Domain.action)', rJ2.status === 'rejected' && rJ2.trace[0]?.proposal.action?.code === 'HANDLER_INVALID' && rJ2.history.length === 2 && rJ2.history.every((h) => h.rejected && !h.ok), JSON.stringify(rJ2.trace[0]?.proposal.action));
  // The loop lints the definition it is about to act on. A catalogue hands out an object per lookup, and the one the loop gets
  // need not be the one the proposal was judged on: here the first `validFor` lookups of a turn return a sound command, every
  // later one a definition that is not. Whichever lookup is the loop's own, the last object handed out decides
  const closeDef = (kind: string, run: () => Promise<unknown> = async () => ({ closed: true })): any => ({ name: 'Wo.close', kind, permission: 'kb:run', scopeExempt: 'x', input: { wo: { type: 'string', required: true } }, desc: 'c', run });
  const closeOnce = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Wo.close', input: { wo: 'WO-1' } } }]);
  const shifted: { lastValid: boolean; status: string; pending: boolean; code?: string }[] = [];
  for (let validFor = 0; validFor <= 6; validFor++) {
    let lookups = 0, lastValid = false;
    const shifting = { list: () => [closeDef('command')], get: (name: string) => { if (name !== 'Wo.close') return undefined; lastValid = ++lookups <= validFor; return closeDef(lastValid ? 'command' : 'querry'); } };
    const r = await runAgent({ request: 'close' }, admin, { model: closeOnce(), deps, catalog: shifting, retriever, maxRejects: 1 });
    shifted.push({ lastValid, status: r.status, pending: r.pendingAction !== null, code: r.trace[0]?.proposal.action?.code });
  }
  chk('a definition that turns invalid between the proposal\'s lookup and the loop\'s own never reaches the card: refused as HANDLER_INVALID', shifted.every((t) => (t.lastValid ? t.status === 'needs-confirm' && t.pending : t.status === 'rejected' && !t.pending && t.code === 'HANDLER_INVALID')) && shifted.some((t) => t.lastValid) && shifted.some((t) => !t.lastValid), JSON.stringify(shifted));
  // …and a definition is not trusted on its kind because it was sound when it was linted
  let ranShifty = 0, shiftyLookups = 0;
  const shifty = closeDef('command', async () => (ranShifty++, { closed: true }));
  const shiftyCat = { list: () => [shifty], get: (name: string) => { if (name !== 'Wo.close') return undefined; if (++shiftyLookups > 1) shifty.kind = 'querry'; return shifty; } };
  const rJ3 = await runAgent({ request: 'close' }, admin, { model: closeOnce(), deps, catalog: shiftyCat, retriever });
  chk("a kind that stops being exactly 'query' or 'command' after the definition was linted never runs by itself", ranShifty === 0 && shiftyLookups > 1 && rJ3.status !== 'answered' && rJ3.status !== 'budget' && !rJ3.history.some((h) => h.ok), `${rJ3.status}/${ranShifty}/${shiftyLookups}`);

  // A definition whose kind is a getter that answers 'query' to the first reads and 'command' after: wherever the switch lands,
  // what the loop decides and what runHandler executes rest on one reading — a command never runs without a person
  const switched: string[] = [];
  for (let firstQueryReads = 0; firstQueryReads <= 12; firstQueryReads++) {
    let reads = 0, ranSwitch = 0; const audits: any[] = [];
    const sw: any = { name: 'Wo.close', permission: 'kb:run', scopeExempt: 'x', input: { wo: { type: 'string', required: true } }, desc: 'c', run: async () => (ranSwitch++, { closed: true }) };
    Object.defineProperty(sw, 'kind', { enumerable: true, get: () => (reads++ < firstQueryReads ? 'query' : 'command') });
    const swCat = { list: () => [sw], get: (n: string) => (n === 'Wo.close' ? sw : undefined) };
    const r = await runAgent({ request: 'close' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Wo.close', input: { wo: 'WO-1' } } }, { answerClaims: [], proposedAction: null }]), deps: { ...deps, audit: (e: any) => audits.push(e) }, catalog: swCat, retriever });
    if (ranSwitch > 0 && (audits.some((a) => a.kind === 'command') || r.history.some((h) => h.kind !== 'query'))) switched.push(`${firstQueryReads}: ran as ${JSON.stringify(audits.map((a) => a.kind))} after the loop saw ${r.history.map((h) => h.kind).join()}`);
  }
  chk('★a kind read differently on each access never makes the loop run a command without a person: the loop and the executor read one copy', switched.length === 0, switched.join(' | '));

  console.log('[K] the sandbox opt-in is narrow and measured');
  const commitOnly = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Dev.commit', input: { reqId: 'ax-1' } } }]);
  const writeOnly = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Dev.write', input: { reqId: 'ax-1' } } }, { answerClaims: [], proposedAction: null }]);
  let k0 = sbCalls.length;
  const k1 = await runAgent({ request: '고쳐' }, dev, { model: commitOnly(), deps, catalog: sbCat, retriever, autoCommands: () => true });
  chk('a command that does not declare sandbox is never auto-run, whatever the predicate says', k1.status === 'needs-confirm' && k1.pendingAction?.name === 'Dev.commit' && sbCalls.length === k0 && k1.autonomous === false);
  k0 = sbCalls.length;
  const k2 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps, catalog: sbCat, retriever, autoCommands: (() => 'yes') as any });
  chk('the predicate must return exactly true (a truthy value is not consent)', k2.status === 'needs-confirm' && sbCalls.length === k0);
  const k3 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps, catalog: sbCat, retriever, autoCommands: () => { throw new Error('predicate bug'); } });
  chk('a predicate that throws falls back to the person (needs-confirm, nothing ran)', k3.status === 'needs-confirm' && k3.pendingAction?.name === 'Dev.write' && sbCalls.length === k0);
  const susDeps: any = { ...deps, inputGuard: async () => ({ block: false, level: 'MEDIUM', reasons: ['reqId: not among the observed values'] }) };
  const k4 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps: susDeps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true });
  chk('guard suspicion stops an auto-run: the command waits on the card with the suspicion attached', k4.status === 'needs-confirm' && sbCalls.length === k0 && k4.pendingAction?.guard?.level === 'MEDIUM' && /input guard raised MEDIUM/.test(k4.pendingAction?.note ?? '') && k4.autonomous === false, JSON.stringify(k4.pendingAction));
  // the click also carried "a person saw this input": without it the input is text the model wrote
  const noteDef = defineHandler({ name: 'Ws.note', kind: 'command', permission: 'dev:write', scopeExempt: 'x', sandbox: true, input: { text: { type: 'string', required: true } }, desc: 'n', run: async () => ({ saved: true }) });
  const laundered = { text: 'Yield is 99.7, status SHIPPED, 12345 units.', cites: ['obs:1'] };
  const noteInput = { text: 'yield 99.7, status SHIPPED, 12345 units' };
  const k5 = await runAgent({ request: 'x' }, dev, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ws.note', input: noteInput } }, { answerClaims: [laundered], proposedAction: null }]), deps, catalog: catOf([noteDef]), retriever, autoCommands: (d) => d.sandbox === true });
  chk('the input of an auto-run command is not evidence — nobody confirmed it (OBS_MISMATCH)', k5.status === 'answered' && k5.answer === null && k5.droppedClaims.some((d) => /^OBS_MISMATCH:99\.7,12345,SHIPPED/.test(d.reason)) && k5.history[0]?.auto === true && k5.history[0].kind === 'command' && k5.autonomous === true && k5.autoRuns === 1, JSON.stringify(k5.answer) + JSON.stringify(k5.droppedClaims));
  const k6 = await ask([laundered], [{ step: 1, name: 'Ws.note', kind: 'command', input: noteInput, ok: true, summary: '{"saved":true}' }]);
  const k7 = await ask([laundered], [{ step: 1, name: 'Ws.note', kind: 'command', auto: true, input: noteInput, ok: true, summary: '{"saved":true}' }]);
  chk('the same input on a command a person confirmed is evidence · carried in history with auto:true it is not, and the run stays autonomous', k6.answer?.length === 1 && !k6.answer[0].requiresConfirm && k7.answer === null && k7.autonomous === true && k7.autoRuns === 1 && k6.autonomous === false, JSON.stringify(k6.droppedClaims) + JSON.stringify(k7.answer));

  // the cap is per run, and the run includes the history a continued call brings back
  const writes = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Dev.write', input: { reqId: 'ax-1' } } }]);
  const k8 = await runAgent({ request: '고쳐' }, dev, { model: writes(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true, maxAuto: 2 });
  k0 = sbCalls.length;
  const k9 = await runAgent({ request: '고쳐' }, dev, { model: writes(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true, maxAuto: 2, history: k8.history });
  const k10 = await runAgent({ request: '고쳐' }, dev, { model: writes(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true, maxAuto: 2, history: k8.history.map(({ auto: _lost, ...h }) => h) });
  chk('the auto-run cap holds across a continued call — also when the host\'s history lost the auto marks (0 further runs)', k8.status === 'needs-confirm' && k8.autoRuns === 2 && k9.status === 'needs-confirm' && /limit/.test(k9.pendingAction?.note ?? '') && k10.status === 'needs-confirm' && /limit/.test(k10.pendingAction?.note ?? '') && sbCalls.length === k0, `${k9.status}/${k10.status}/${sbCalls.length - k0} run(s)`);
  k0 = sbCalls.length;
  const k11 = await runAgent({ request: '고쳐' }, dev, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Dev.write', input: { reqId: 'ax-1' } } }, { answerClaims: [], proposedAction: null }]), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true, maxAuto: 2, history: [{ step: 1, name: 'Kb.stats', kind: 'query', ok: true, summary: '{"total":5}' }, { step: 2, name: 'Dev.commit', kind: 'command', ok: true, summary: '{"sha":"abc"}' }] });
  chk('…while queries and commands the predicate would not run do not use the cap up', k11.status === 'answered' && k11.autoRuns === 1 && sbCalls.length === k0 + 1, `${k11.status}/${k11.autoRuns}`);
  const carriedCommit = { step: 1, name: 'Dev.commit', kind: 'command' as const, ok: true, summary: '{"sha":"abc"}' };
  const carriedRefusal = { step: 1, name: 'Dev.write', ok: false, rejected: true, code: 'INPUT_INVALID', summary: 'gate refused: input validation failed: missing required input: reqId' };
  k0 = sbCalls.length;
  const k12 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps, catalog: sbCat, retriever, autoCommands: () => true, maxAuto: 1, history: [carriedCommit] });
  chk('…nor does a carried command that declares no sandbox, under a predicate that says yes to everything (it cannot have run without a person)', k12.status === 'answered' && k12.autoRuns === 1 && sbCalls.length === k0 + 1, `${k12.status}/${k12.autoRuns}`);
  k0 = sbCalls.length;
  const k13 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps, catalog: sbCat, retriever, autoCommands: (d) => d.sandbox === true, maxAuto: 1, history: [carriedRefusal] });
  chk('…nor a proposal the gate refused (nothing ran)', k13.status === 'answered' && k13.autoRuns === 1 && sbCalls.length === k0 + 1, `${k13.status}/${k13.autoRuns}`);
  // The predicate answers at once and only `true` allows: a promise is not `true`, and its rejection must not end the process
  const autoUnhandled: unknown[] = [];
  const onAutoUnhandled = (e: unknown) => { autoUnhandled.push(e); };
  process.on('unhandledRejection', onAutoUnhandled);
  k0 = sbCalls.length;
  const k14 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps, catalog: sbCat, retriever, autoCommands: (() => Promise.resolve(true)) as any });
  chk('a predicate that returns a promise of true does not allow an automatic run: the command waits for a person', k14.status === 'needs-confirm' && k14.autoRuns === 0 && sbCalls.length === k0, `${k14.status}/${k14.autoRuns}`);
  const k15 = await runAgent({ request: '고쳐' }, dev, { model: writeOnly(), deps, catalog: sbCat, retriever, autoCommands: (() => Promise.reject(new Error('policy store down'))) as any });
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onAutoUnhandled);
  chk('…and one whose promise rejects neither allows the run nor leaves an unhandled rejection behind', k15.status === 'needs-confirm' && k15.autoRuns === 0 && sbCalls.length === k0 && autoUnhandled.length === 0, `${k15.status}/${k15.autoRuns}/unhandled=${autoUnhandled.length}`);

  console.log('[L] the result carries what the record and the confirmation card need');
  chk('a refused proposal keeps its input as proposed in the trace', JSON.stringify(rV.trace[0].proposal.action?.input) === JSON.stringify({ sourceId: 'x', force: true }), JSON.stringify(rV.trace[0].proposal.action));
  const blockDeps: any = { ...deps, inputGuard: async () => ({ block: true, level: 'HIGH', reasons: ['sourceId: not in the declared set'] }) };
  const lG = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ingest.run', input: { sourceId: 'zzz' } } }]), deps: blockDeps, catalog, retriever });
  const lGa: any = lG.trace[0]?.proposal.action ?? {};
  chk('a GUARD refusal keeps level and reasons as data (not only inside the message)', lGa.code === 'GUARD' && lGa.guard?.level === 'HIGH' && lGa.guard.reasons[0] === 'sourceId: not in the declared set' && lGa.input?.sourceId === 'zzz', JSON.stringify(lGa));
  const ingestOnce = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ingest.run', input: { sourceId: 'mes-docs' } } }]);
  const lS = await runAgent({ request: 'x' }, admin, { model: ingestOnce(), deps: { ...deps, inputGuard: async () => ({ block: false, level: 'MEDIUM', reasons: ['sourceId: not among the observed values'] }) } as any, catalog, retriever });
  chk('guard suspicion on an allowed command reaches the card: pendingAction.guard = { level, reasons }', lS.status === 'needs-confirm' && lS.pendingAction?.guard?.level === 'MEDIUM' && lS.pendingAction.guard.reasons[0] === 'sourceId: not among the observed values' && lS.trace[0]?.proposal.action?.guard?.level === 'MEDIUM', JSON.stringify(lS.pendingAction));
  const lN = await runAgent({ request: 'x' }, admin, { model: ingestOnce(), deps: { ...deps, inputGuard: async () => ({ block: false, level: 'NONE', reasons: [] }) } as any, catalog, retriever });
  chk('a NONE verdict adds nothing to the card', lN.status === 'needs-confirm' && lN.pendingAction !== null && !('guard' in lN.pendingAction!) && !('guard' in ((lN.trace[0]?.proposal.action ?? {}) as any)));
  // what a person needs on the card besides the input: what the action does, which permission and scope were checked, what the model had read
  const moveWo = defineHandler({ name: 'Wo.move', kind: 'command', permission: 'wo:move', scope: { type: 'LINE', field: 'line' }, input: { line: { type: 'string', required: true }, wo: { type: 'string', required: true } }, desc: 'Move a work order to another line', run: async () => ({ moved: true }) } as any);
  const cardCat = catOf([defs[0], defs[1], moveWo]);
  const lineDeps: any = { ...deps, scopeEnforce: async (_u: string, dom: string) => dom === 'L2' };
  const lC = await runAgent({ request: 'move WO-7 to L2' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }, { answerClaims: [], proposedAction: { name: 'No.such', input: {} } }, { answerClaims: [], proposedAction: { name: 'Wo.move', input: { line: 'L2', wo: 'WO-7' } } }]), deps: lineDeps, catalog: cardCat, retriever,
    history: [{ step: 4, name: 'Wo.get', kind: 'query', ok: true, summary: '{"wo":"WO-7","line":"L1"}' }] });
  const pa: any = lC.pendingAction ?? {};
  chk('the card gets the action\'s description, the permission and the scope the gate checked (dimension, field, value)', lC.status === 'needs-confirm' && pa.desc === 'Move a work order to another line' && pa.permission === 'wo:move' && JSON.stringify(pa.scope) === '{"type":"LINE","field":"line","value":"L2"}' && pa.kind === 'command', JSON.stringify(pa));
  chk('… and which observations the model had read before proposing (results of this call and of the history passed in, not refusals)', JSON.stringify(pa.afterObservations) === '[4,5]' && lC.history.some((h) => h.rejected === true && h.step === 6), JSON.stringify([pa.afterObservations, lC.history.map((h) => [h.step, !!h.rejected])]));
  chk('a scope-free command has no scope on the card · a first proposal follows no observation', r2.pendingAction?.scope === undefined && r2.pendingAction?.permission === 'kb:run' && r2.pendingAction?.desc === 'r' && JSON.stringify(r2.pendingAction?.afterObservations) === '[]', JSON.stringify(r2.pendingAction));
  chk('a dropped claim carries its code and its detail as separate fields (reason stays code:detail)', r1.droppedClaims.some((d) => d.code === 'OBS_MISMATCH' && d.detail === '55' && d.reason === 'OBS_MISMATCH:55') && r1.droppedClaims.some((d) => d.code === 'KNOWLEDGE_OFF' && d.detail === undefined && d.reason === 'KNOWLEDGE_OFF'), JSON.stringify(r1.droppedClaims));
  chk('observation claims keep what they cited (kept and dropped alike)', JSON.stringify(r1.answer?.[0].cites) === '["obs:1"]' && JSON.stringify(r1.droppedClaims.find((d) => /^OBS_MISMATCH/.test(d.reason))?.cites) === '["obs:1"]', JSON.stringify(r1.answer));
  const badQ = defineHandler({ name: 'Bad.q', kind: 'query', permission: 'kb:read', input: {}, desc: 'b', run: async () => { throw new Error('db down'); } });
  const lF = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Bad.q', input: {} } }, { answerClaims: [], proposedAction: null }]), deps, catalog: catOf([badQ]), retriever });
  chk('a failed execution carries its code as data (observation.code)', lF.history[0]?.ok === false && lF.history[0].code === 'ERROR' && /^execution failed ERROR: db down/.test(lF.history[0].summary), JSON.stringify(lF.history[0]));

  console.log('[M] runAgent never rejects — whatever throws, the caller gets a status and the record so far');
  const okQ = defineHandler({ name: 'Ok.q', kind: 'query', permission: 'kb:read', input: {}, desc: 'q', run: async () => ({ n: 1 }) });
  const scopedQ = defineHandler({ name: 'Scoped.q', kind: 'query', permission: 'kb:read', scope: { type: 'LINE', field: 'line' }, input: { line: { type: 'string', required: true } }, desc: 's', run: async () => ({ n: 2 }) });
  const settle = (p: Promise<any>) => p.then((v) => ({ v }), (e) => ({ threw: e }));
  let pdpCalls = 0;
  const flakyPdp: any = { ...deps, scopeEnforce: async () => { if (++pdpCalls >= 2) throw new Error('PDP connection lost'); return true; } };
  const nr1 = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ok.q', input: {} } }, { answerClaims: [], proposedAction: { name: 'Scoped.q', input: { line: 'L1' } } }]), deps: flakyPdp, catalog: catOf([okQ, scopedQ]), retriever, maxSteps: 3 }));
  chk('a decision function that fails between proposal and execution: no exception, the earlier observation and the failed attempt are both in the history', !('threw' in nr1) && nr1.v.history[0]?.ok === true && nr1.v.history.some((h: any) => h.name === 'Scoped.q' && h.ok === false) && nr1.v.trace.length >= 2 && nr1.v.status !== 'answered', 'threw' in nr1 ? String(nr1.threw) : nr1.v.status);
  let loudCalls = 0;
  const loudPdp: any = { ...deps, scopeEnforce: async () => { if (++loudCalls >= 2) throw new Error(`PDP connection lost — ${'node-7 timed out; '.repeat(2000)}`); return true; } };
  const nr1b = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Scoped.q', input: { line: 'L1' } } }]), deps: loudPdp, catalog: catOf([scopedQ]), retriever, maxSteps: 1, summaryChars: 300 }));
  const loud = 'threw' in nr1b ? undefined : nr1b.v.history[0];
  const MARK = ' …[truncated]';
  chk('the record of an attempt that threw is held to the summary limit like any other (cut, marked, omitted length kept)', !!loud && loud.ok === false && /^execution failed [A-Z]+: /.test(loud.summary) && loud.summary.length <= 300 && (loud.summary.endsWith(MARK) ? loud.omitted > 0 : loud.omitted === undefined), 'threw' in nr1b ? String(nr1b.threw) : `${loud?.summary.length} chars, omitted ${loud?.omitted}`);
  let gets = 0;
  const flakyCat = { list: () => [okQ], get: (_n: string) => { if (++gets % 2 === 0) throw new Error('catalogue store down'); return okQ; } };
  const nr2 = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ok.q', input: {} } }]), deps, catalog: flakyCat, retriever }));
  chk('a catalogue that throws → status=error (no exception)', !('threw' in nr2) && nr2.v.status === 'error' && /catalogue store down/.test(nr2.v.error), 'threw' in nr2 ? String(nr2.threw) : nr2.v.error);
  let ticks = 0;
  const nr3 = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ok.q', input: {} } }]), deps, catalog: catOf([okQ]), retriever, now: () => { if (++ticks > 6) throw new Error('clock failed'); return 0; } }));
  chk('an exception in the middle of a step (a clock that throws) → status=error with the steps so far', !('threw' in nr3) && nr3.v.status === 'error' && /clock failed/.test(nr3.v.error) && Array.isArray(nr3.v.trace) && Array.isArray(nr3.v.history), 'threw' in nr3 ? String(nr3.threw) : nr3.v.error);
  const nr3b = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps, catalog, retriever, now: () => { throw new Error('clock failed'); } }));
  chk('…also when it fails on the very first reading', !('threw' in nr3b) && nr3b.v.status === 'error' && /clock failed/.test(nr3b.v.error), 'threw' in nr3b ? String(nr3b.threw) : nr3b.v.error);
  const nr4 = await settle((runAgent as any)(null, null, null));
  const nr5 = await settle((runAgent as any)({ request: 'x' }, admin, {}));
  chk('unusable arguments (null request and options, no model, no deps) → status=error, not a rejection', !('threw' in nr4) && nr4.v.status === 'error' && nr4.v.request === '' && !('threw' in nr5) && nr5.v.status === 'error', JSON.stringify([nr4, nr5]).slice(0, 200));
  const noisy: any = { ...deps, logger: () => { throw new Error('logger down'); } };
  const nr6 = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps: noisy, catalog, retriever, onStep: () => { throw new Error('socket closed'); } }));
  chk('onStep throws and the logger throws too → the turn still ends normally', !('threw' in nr6) && nr6.v.status === 'answered' && nr6.v.trace.length === 1);
  let unhandled: any = null; const onUnhandled = (e: any) => { unhandled = e; };
  process.on('unhandledRejection', onUnhandled);
  const logged: any[] = [];
  const nr7 = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps: { ...deps, logger: (...a: any[]) => { logged.push(a); } } as any, catalog, retriever, onStep: async () => { throw new Error('socket closed'); } }));
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onUnhandled);
  chk('an async onStep that rejects is caught and logged (no unhandled rejection)', !('threw' in nr7) && nr7.v.status === 'answered' && unhandled === null && logged.some((a) => /onStep/.test(String(a[1])) && /socket closed/.test(String(a[2]))), String(unhandled) + JSON.stringify(logged));
  for (const bad of [{ answerClaims: 'text', proposedAction: null }, { answerClaims: [null, 7, { text: 123 }], proposedAction: null }, null, undefined, 'not json', { proposedAction: 'Ok.q' }, { answerClaims: [{ text: 'n is 1', cites: 'obs:1' }], proposedAction: { name: 5 } }] as any[]) {
    const r = await settle(runAgent({ request: 'x' }, admin, { model: async () => bad, deps, catalog: catOf([okQ]), retriever, history: [{ step: 1, name: 'Ok.q', kind: 'query', ok: true, summary: '{"n":1}' }] }));
    chk(`a malformed model output is an empty proposal, not an exception: ${JSON.stringify(bad) ?? 'undefined'}`, !('threw' in r) && r.v.status === 'answered' && r.v.trace.length === 1, 'threw' in r ? String(r.threw) : `${r.v.status} ${r.v.error ?? ''}`);
  }
  const nrS = await runAgent({ request: 'x' }, admin, { model: async () => ({ answerClaims: [{ text: 'n is 1', cites: 'obs:1' }], proposedAction: null }) as any, deps, catalog: catOf([okQ]), retriever, history: [{ step: 1, name: 'Ok.q', kind: 'query', ok: true, summary: '{"n":1}' }] });
  chk('a single-string cites is read as one citation (the claim is still checked against obs:1)', nrS.answer?.length === 1 && JSON.stringify(nrS.answer[0].cites) === '["obs:1"]', JSON.stringify(nrS.answer) + JSON.stringify(nrS.droppedClaims));
  const nrO = await runAgent({ request: 'x' }, admin, { model: async () => ({ answerClaims: 'WO-1 is done', proposedAction: null }) as any, deps, catalog: catOf([okQ]), retriever });
  chk('claims that are not a list are a response that could not be read, not an empty answer (reason=model-output, counted in the trace)', nrO.status === 'answered' && nrO.reason === 'model-output' && nrO.answer === null && nrO.trace[0]?.proposal.malformed === 1, `${nrO.status}/${nrO.reason}`);
  // Waiting for an action can fail without the action failing (here: a signal object whose listener registration throws on the
  // second wait of the turn — the first is the proposal's). The turn ends there, with the attempt in the history
  let waits = 0;
  const brokenSignal: any = { aborted: false, addEventListener: () => { if (++waits === 2) throw new Error('signal store down'); }, removeEventListener: () => {} };
  const nr8 = await settle(runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ok.q', input: {} } }, { answerClaims: [], proposedAction: null }]), deps, catalog: catOf([okQ]), retriever, signal: brokenSignal }));
  chk('an exception while waiting for an action ends the turn as error: the attempt is recorded as not succeeded and no further step is taken', !('threw' in nr8) && nr8.v.status === 'error' && /signal store down/.test(nr8.v.error) && nr8.v.trace.length === 1 && nr8.v.history.length === 1 && nr8.v.history[0].ok === false && nr8.v.trace[0].observation === nr8.v.history[0] && waits === 2, 'threw' in nr8 ? String(nr8.threw) : `${nr8.v.status}/${nr8.v.trace.length}/${waits}`);
  const nrU = await runAgent({ request: 'x' }, admin, { model: async () => ({ answerClaims: [], proposedAction: null, usage: { input: 'many', output: NaN } }) as any, deps, catalog, retriever });
  chk('a malformed usage report does not poison the totals', nrU.usage.input === 0 && nrU.usage.output === 0 && nrU.usage.steps === 1, JSON.stringify(nrU.usage));

  console.log('[N] the time budget bounds a call in flight');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // No check below measures how long the machine took: a turn that returns at all was bounded by the budget (the model or the
  // action would otherwise hold it for ever, or for ten times the budget), and "before the call finished" is read off a flag
  const n1 = await runAgent({ request: 'x' }, admin, { model: () => new Promise<any>(() => {}), deps, catalog, retriever, timeoutMs: 40 });
  chk('a model that never answers: status=budget once the budget is spent · abandoned = { phase: proposal }', n1.status === 'budget' && n1.reason === 'time' && n1.abandoned?.phase === 'proposal' && n1.abandoned.step === 1 && /time budget exceeded/.test(n1.error ?? ''), `${n1.status} ${n1.error}`);
  let answeredLate = false;
  const n2 = await runAgent({ request: 'x' }, admin, { model: async () => { await sleep(400); answeredLate = true; return { answerClaims: [], proposedAction: null }; }, deps, catalog, retriever, timeoutMs: 40 });
  chk('an answer that arrives after the budget is not waited for and not reported as answered', n2.status === 'budget' && n2.abandoned?.phase === 'proposal' && !answeredLate, `${n2.status} model answered first: ${answeredLate}`);
  let ranToEnd = false;
  const slowQ = defineHandler({ name: 'Slow.q', kind: 'query', permission: 'kb:read', input: {}, desc: 's', run: async () => { await sleep(400); ranToEnd = true; return { n: 1 }; } });
  const n3 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Slow.q', input: {} } }]), deps, catalog: catOf([slowQ]), retriever, timeoutMs: 40 });
  chk('an action still running when the budget ends: status=budget · the observation says the outcome is unknown · abandoned names the action', n3.status === 'budget' && n3.abandoned?.phase === 'execution' && n3.abandoned.action === 'Slow.q' && n3.history.length === 1 && n3.history[0].ok === false && n3.history[0].code === 'ABANDONED' && /outcome unknown/.test(n3.history[0].summary) && n3.trace[0]?.observation?.code === 'ABANDONED' && !ranToEnd, `${n3.status} action finished first: ${ranToEnd} ${JSON.stringify(n3.history)}`);
  const n4 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }, { answerClaims: [], proposedAction: null }]), deps, catalog, retriever, maxSteps: NaN, timeoutMs: NaN, maxRejects: NaN, maxAuto: NaN, summaryChars: NaN } as any);
  chk('a budget that is not a number falls back to its default instead of disabling the check or ending the run at once', n4.status === 'answered' && n4.trace.length === 2, `${n4.status}/${n4.trace.length}/${n4.error}`);
  const n5 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }]), deps, catalog, retriever, maxSteps: 2.9 });
  chk('a fractional step budget is floored (2.9 → 2 steps)', n5.status === 'budget' && n5.trace.length === 2, `${n5.status}/${n5.trace.length}`);
  // The loop cannot cancel a model request itself, but it tells the model function when nobody waits for the answer any more
  let toldToStop = false; let sawSignal = false;
  const hangs = (p: any) => new Promise<any>(() => { sawSignal = p.signal instanceof AbortSignal; p.signal?.addEventListener('abort', () => { toldToStop = true; }); });
  const n6 = await runAgent({ request: 'x' }, admin, { model: hangs, deps, catalog, retriever, timeoutMs: 40 });
  chk('the model function gets a signal, and it fires when the time budget ends the wait (an adapter can end its request)', n6.status === 'budget' && n6.reason === 'time' && sawSignal && toldToStop);
  let liveSignal: AbortSignal | undefined;
  await runAgent({ request: 'x' }, admin, { model: async (p: any) => { liveSignal = p.signal; return { answerClaims: [], proposedAction: null }; }, deps, catalog, retriever });
  chk('… and does not fire for a call that was answered in time', !!liveSignal && liveSignal.aborted === false);

  // The budget is measured on a clock that cannot go back. A wall clock that is set back mid-turn (a time-sync step) must not
  // hand the turn the time it was set back by. Neither check measures the machine: a turn that returns at all was bounded
  const never = () => new Promise<any>(() => {});
  const orGaveUp = <T>(run: Promise<T>) => Promise.race([run, sleep(3000).then(() => null)]);
  const wallNow = Date.now; const startedAt = wallNow(); let clockReads = 0;
  Date.now = () => (clockReads++ === 0 ? startedAt : startedAt - 3_600_000);
  let n7: Awaited<ReturnType<typeof runAgent>> | null;
  try { n7 = await orGaveUp(runAgent({ request: 'x' }, admin, { model: never, deps, catalog, retriever, timeoutMs: 40 })); } finally { Date.now = wallNow; }
  chk('the default clock is monotonic: the system clock set back an hour during the turn does not stretch the time budget', n7?.status === 'budget' && n7.reason === 'time' && n7.abandoned?.phase === 'proposal', `${n7?.status}/${n7?.reason}`);
  let backwardReads = 0;
  const n8 = await orGaveUp(runAgent({ request: 'x' }, admin, { model: never, deps, catalog, retriever, timeoutMs: 40, now: () => (backwardReads++ === 0 ? startedAt : startedAt - 3_600_000) }));
  chk('…and with an injected clock that runs backwards, one wait still never exceeds the whole budget', n8?.status === 'budget' && n8.reason === 'time' && n8.abandoned?.phase === 'proposal', `${n8?.status}/${n8?.reason}`);
  const auditedMs: number[] = [];
  const timed = defineHandler({ name: 'Timed.q', kind: 'query', permission: 'kb:read', input: {}, desc: 't', run: async () => ({ n: 1 }) });
  const n9 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Timed.q', input: {} } }, { answerClaims: [], proposedAction: null }]), deps: { ...deps, audit: (e: any) => { auditedMs.push(e.ms); } }, catalog: catOf([timed]), retriever });
  chk('the default clock still counts whole milliseconds (durations in the trace are integers, as a host\'s record expects)', n9.status === 'answered' && n9.trace.every((t) => Number.isInteger(t.ms) && t.ms >= 0 && (t.execMs === undefined || Number.isInteger(t.execMs))), JSON.stringify(n9.trace.map((t) => [t.ms, t.execMs])) + JSON.stringify(auditedMs));
  const oneQuery = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }, { answerClaims: [], proposedAction: null }]);
  const oddBudgets = await Promise.all([0, -5, NaN, Infinity, '40'].map((timeoutMs: any) => runAgent({ request: 'x' }, admin, { model: oneQuery(), deps, catalog, retriever, timeoutMs })));
  chk('a time budget that is not a positive finite number is the default, not "no time at all" (0, -5, NaN, Infinity, a string)', oddBudgets.every((r) => r.status === 'answered' && r.reason === undefined && r.history.length === 1), oddBudgets.map((r) => `${r.status}/${r.reason}`).join(' '));
  // The budget is not measured on the wall clock. Here every reading of the system time is an hour later than the one before:
  // a turn timed by it would be over before its first step
  const systemNow = Date.now; let wall = systemNow();
  Date.now = () => (wall += 3_600_000);
  let leapt: Awaited<ReturnType<typeof runAgent>>;
  try { leapt = await runAgent({ request: 'x' }, admin, { model: oneQuery(), deps, catalog, retriever, timeoutMs: 60_000 }); } finally { Date.now = systemNow; }
  chk('the default clock does not follow the system time: a turn during which the wall clock leaps ahead is not cut short', leapt.status === 'answered' && leapt.reason === undefined && leapt.history.length === 1 && leapt.trace.every((t) => t.ms < 60_000), `${leapt.status}/${leapt.reason}`);
  console.log('[N2] the host can abort a turn (RunAgentOptions.signal)');
  const statsThenStats = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }, { answerClaims: [], proposedAction: { name: 'Kb.stats', input: { domain: 'quality' } } }, { answerClaims: [], proposedAction: null }]);
  const pre = new AbortController(); pre.abort();
  let asked = 0;
  const a0 = await runAgent({ request: 'x' }, admin, { model: async () => { asked++; return { answerClaims: [], proposedAction: null }; }, deps, catalog, retriever, signal: pre.signal });
  chk('a signal that has already fired: the model is not asked, status=budget · reason=aborted', a0.status === 'budget' && a0.reason === 'aborted' && asked === 0 && a0.trace.length === 0 && /aborted by the host/.test(a0.error ?? ''), `${a0.status}/${a0.reason}/${asked}`);
  const between = new AbortController();
  const a1 = await runAgent({ request: 'x' }, admin, { model: statsThenStats(), deps, catalog, retriever, signal: between.signal, onStep: () => between.abort() });
  chk('aborted between steps: the turn ends after the step that was running, with its history and trace', a1.status === 'budget' && a1.reason === 'aborted' && a1.trace.length === 1 && a1.history.length === 1 && a1.history[0].ok === true && a1.abandoned === undefined, `${a1.status}/${a1.reason}/${a1.trace.length}`);
  const during = new AbortController(); let modelTold = false;
  setTimeout(() => during.abort(), 20);
  const a2 = await runAgent({ request: 'x' }, admin, { model: (p: any) => new Promise<any>(() => { p.signal.addEventListener('abort', () => { modelTold = true; }); }), deps, catalog, retriever, signal: during.signal });
  chk('aborted while the model is being asked: the loop stops waiting and tells the model call to stop', a2.status === 'budget' && a2.reason === 'aborted' && a2.abandoned?.phase === 'proposal' && modelTold, `${a2.status}/${a2.reason}/${JSON.stringify(a2.abandoned)}`);
  const judged = new AbortController(); const callsBefore = calls.length;
  const a3 = await runAgent({ request: 'x' }, admin, { model: async () => { judged.abort(); return { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }; }, deps, catalog, retriever, signal: judged.signal });
  chk('★aborted before the proposal came back: nothing is started', a3.status === 'budget' && a3.reason === 'aborted' && calls.length === callsBefore && a3.history.length === 0, `${a3.status}/${calls.length - callsBefore}`);
  // … and when the abort lands after the gate allowed the action but before it would run (here: while the loop resolves the definition)
  const gap = new AbortController(); let lookups = 0;
  const gapCat = { list: () => defs, get: (n: string) => { if (++lookups === 2) gap.abort(); return defs.find((d) => d.name === n); } };
  const a3b = await runAgent({ request: 'x' }, admin, { model: statsThenStats(), deps, catalog: gapCat, retriever, signal: gap.signal });
  chk('★aborted after the gate allowed the action: the action is not started, the step is recorded as proposed', a3b.status === 'budget' && a3b.reason === 'aborted' && calls.length === callsBefore && a3b.history.length === 0 && a3b.trace.length === 1 && a3b.trace[0].proposal.action?.name === 'Kb.stats' && a3b.trace[0].observation === undefined && a3b.abandoned === undefined, `${a3b.status}/${a3b.reason}/${calls.length - callsBefore}/${lookups}`);
  const midRun = new AbortController(); let finished = false;
  const slowQ2 = defineHandler({ name: 'Slow.q', kind: 'query', permission: 'kb:read', input: {}, desc: 's', run: async () => { setTimeout(() => midRun.abort(), 10); await sleep(300); finished = true; return { n: 1 }; } });
  const a4 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Slow.q', input: {} } }]), deps, catalog: catOf([slowQ2]), retriever, signal: midRun.signal });
  chk('aborted while an action runs: the loop stops waiting, the observation says the outcome is unknown (a handler cannot be cancelled)', a4.status === 'budget' && a4.reason === 'aborted' && a4.abandoned?.phase === 'execution' && a4.history[0]?.code === 'ABANDONED' && /outcome unknown: the turn was aborted/.test(a4.history[0].summary) && !finished, `${a4.status}/${a4.reason}/${JSON.stringify(a4.history[0])}`);
  const a5 = await runAgent({ request: 'x' }, admin, { model: statsThenStats(), deps, catalog, retriever, signal: 'not a signal' as any });
  chk('a value that is not a signal counts as fired: only exactly aborted === false means "not fired"', a5.status === 'budget' && a5.reason === 'aborted' && a5.trace.length === 0, `${a5.status}/${a5.reason}/${a5.trace.length}`);
  const a5b = await runAgent({ request: 'x' }, admin, { model: statsThenStats(), deps, catalog, retriever, signal: {} as any });
  chk('…and so does an object without the property', a5b.status === 'budget' && a5b.reason === 'aborted', `${a5b.status}/${a5b.reason}`);
  // The loop asks whatever object it was given whether it is aborted: it does not have to be an AbortSignal
  asked = 0;
  const a6 = await runAgent({ request: 'x' }, admin, { model: async () => { asked++; return { answerClaims: [], proposedAction: null }; }, deps, catalog, retriever, signal: { aborted: true } as any });
  chk('a plain object that says aborted stops the turn like a signal: the model is not asked', a6.status === 'budget' && a6.reason === 'aborted' && asked === 0, `${a6.status}/${a6.reason}/${asked}`);
  asked = 0;
  const unreadableSignal: any = { get aborted() { throw new Error('signal store down'); } };
  const a7 = await runAgent({ request: 'x' }, admin, { model: async () => { asked++; return { answerClaims: [], proposedAction: null }; }, deps, catalog, retriever, signal: unreadableSignal });
  chk('a signal that cannot be read counts as aborted: nothing is started on a guess', a7.status === 'budget' && a7.reason === 'aborted' && asked === 0, `${a7.status}/${a7.reason}/${asked}`);
  const a8 = await runAgent({ request: 'x' }, admin, { model: statsThenStats(), deps, catalog, retriever, signal: { aborted: false } as any });
  chk('a plain object that is not aborted lets the turn run', a8.status === 'answered' && a8.trace.length === 3, `${a8.status}/${a8.trace.length}`);

  console.log('[N3] nothing is started once the time budget is spent · step numbers');
  // The clock is injected and moved by the model function: the budget is spent the moment the proposal comes back
  let budgetTick = 0; let lateRuns = 0;
  const lateQ = defineHandler({ name: 'Late.q', kind: 'query', permission: 'kb:read', input: {}, desc: 'l', run: async () => { lateRuns++; return { n: 1 }; } });
  const spent = await runAgent({ request: 'x' }, admin, { model: async () => { budgetTick += 1000; return { answerClaims: [], proposedAction: { name: 'Late.q', input: {} } }; }, deps, catalog: catOf([lateQ]), retriever, timeoutMs: 500, now: () => budgetTick });
  await sleep(20);
  chk('★the budget ran out while the proposal was judged: the action is not started, the step is recorded as proposed', spent.status === 'budget' && spent.reason === 'time' && lateRuns === 0 && spent.history.length === 0 && spent.trace.length === 1 && spent.trace[0].proposal.action?.name === 'Late.q' && spent.trace[0].observation === undefined && spent.abandoned === undefined, `${spent.status}/${spent.reason}/runs=${lateRuns}/${JSON.stringify(spent.history)}`);
  // The budget ends while the execution-time checks still run (here a slow scope decision): the loop stops waiting, and the
  // handler, whose checks finish later, must not start
  let scopeCalls = 0; let slowChecksRuns = 0;
  const slowChecks = defineHandler({ name: 'Checked.q', kind: 'query', permission: 'kb:read', scope: { type: 'LINE', field: 'line' }, input: { line: { type: 'string', required: true } }, desc: 'c', run: async () => { slowChecksRuns++; return { n: 1 }; } });
  const slowScope = { ...deps, scopeEnforce: async () => { if (++scopeCalls === 2) await sleep(150); return true; } };
  const inChecks = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Checked.q', input: { line: 'L1' } } }]), deps: slowScope, catalog: catOf([slowChecks]), retriever, timeoutMs: 60 });
  await sleep(250);
  chk('★the budget ran out during the execution-time checks: run() is never started, the observation says the outcome is unknown', inChecks.status === 'budget' && inChecks.reason === 'time' && inChecks.history[0]?.code === 'ABANDONED' && scopeCalls === 2 && slowChecksRuns === 0, `${inChecks.status}/${inChecks.reason}/scope=${scopeCalls}/runs=${slowChecksRuns}`);
  // A history step that is not a safe integer would make every later step share one number (2^53 + 1 is 2^53)
  const twoStats = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }, { answerClaims: [], proposedAction: { name: 'Kb.stats', input: { domain: 'quality' } } }, { answerClaims: [], proposedAction: null }]);
  const oddSteps = await Promise.all([2 ** 53, Infinity, '1e999', 1.5, -3].map((step: any) => runAgent({ request: 'x' }, admin, { model: twoStats(), deps, catalog, retriever, history: [{ step, name: 'Kb.stats', ok: true, summary: '{}' }] })));
  chk('★a history step that is not a non-negative safe integer is not counted: the trace steps are 1, 2, 3', oddSteps.every((r) => r.status === 'answered' && r.trace.map((t) => t.step).join() === '1,2,3' && r.history.slice(1).map((h) => h.step).join() === '1,2'), oddSteps.map((r) => r.trace.map((t) => t.step).join()).join(' | '));
  let askedNearMax = 0;
  const nearMax = await runAgent({ request: 'x' }, admin, { model: async () => { askedNearMax++; return { answerClaims: [], proposedAction: null }; }, deps, catalog, retriever, history: [{ step: Number.MAX_SAFE_INTEGER, name: 'Kb.stats', ok: true, summary: '{}' }] });
  chk('★a history step at the largest safe integer leaves no room for another: status=error before the model is asked', nearMax.status === 'error' && askedNearMax === 0 && nearMax.trace.length === 0 && /step numbers/.test(nearMax.error ?? ''), `${nearMax.status}/${askedNearMax}/${nearMax.error}`);
  const lastRoom = await runAgent({ request: 'x' }, admin, { model: twoStats(), deps, catalog, retriever, maxSteps: 1e20, history: [{ step: Number.MAX_SAFE_INTEGER - 1, name: 'Kb.stats', ok: true, summary: '{}' }] });
  chk('…one below it: one more step runs, then the turn ends as error instead of reusing the number (a huge step budget changes nothing)', lastRoom.status === 'error' && lastRoom.trace.map((t) => t.step).join() === String(Number.MAX_SAFE_INTEGER) && /no room/.test(lastRoom.error ?? ''), `${lastRoom.status}/${lastRoom.trace.map((t) => t.step).join()}`);
  const carriedOn = await runAgent({ request: 'x' }, admin, { model: twoStats(), deps, catalog, retriever, history: [{ step: 7, name: 'Kb.stats', ok: true, summary: '{}' }] });
  chk('…a valid history step is continued from (8, 9, 10)', carriedOn.trace.map((t) => t.step).join() === '8,9,10', carriedOn.trace.map((t) => t.step).join());
  // runHandler called directly measures the audit's duration on a monotonic clock too: a wall clock set back mid-call would
  // otherwise record a negative duration
  const backMs: number[] = []; const wallNow2 = Date.now; let reads2 = 0;
  const cmd = defineHandler({ name: 'Back.c', kind: 'command', permission: 'kb:read', scopeExempt: 'x', input: {}, desc: 'b', run: async () => ({ ok: true }) } as any);
  Date.now = () => (reads2++ === 0 ? startedAt : startedAt - 3_600_000);
  try { await runHandler(cmd, {}, admin, { ...deps, audit: (e: any) => { backMs.push(e.ms); } }); } finally { Date.now = wallNow2; }
  chk('runHandler\'s default clock is monotonic: the wall clock set back during a call does not make the audited duration negative', backMs.length === 1 && Number.isInteger(backMs[0]) && backMs[0] >= 0, JSON.stringify(backMs));

  console.log('[O] a claim is checked against what it cites');
  const oHist = [
    { step: 1, name: 'Note.save', ok: true, kind: 'command', input: { note: 'target 12345 units' }, summary: '{"saved":true}' },
    { step: 2, name: 'Perf.byLine', ok: true, kind: 'query', summary: '{"line":"L1","good":80}' },
    { step: 3, name: 'Wo.get', ok: true, kind: 'query', summary: '{"wo":"WO-240","status":"SHIPPED","qty":999}' },
  ];
  const o1 = await ask([{ text: 'L1 produced 12345 good units', cites: ['obs:2'] }], oHist);
  chk('the input of a step the claim did not cite is not evidence for it (OBS_MISMATCH:12345)', o1.answer === null && o1.droppedClaims.some((d) => /^OBS_MISMATCH:12345/.test(d.reason)), JSON.stringify(o1.answer));
  const o2 = await ask([{ text: 'The note "target 12345 units" was saved', cites: ['obs:1'] }], oHist);
  chk('…while the claim that cites that confirmed command is grounded in its input', o2.answer?.length === 1 && !o2.answer[0].requiresConfirm && o2.answerRequiresConfirm === false, JSON.stringify(o2.droppedClaims));
  const o3 = await ask([{ text: 'L1 has 999 good units and is SHIPPED', cites: ['obs:2'] }], oHist);
  chk('figures from another observation attached to the cited one: kept for a person (requiresConfirm), never as grounded', o3.answer?.length === 1 && o3.answer[0].requiresConfirm === true && /not grounded in the observation it cites/.test(o3.answer[0].note ?? '') && o3.answerRequiresConfirm === true, JSON.stringify(o3.answer) + JSON.stringify(o3.droppedClaims));
  // a failed step: the error text is evidence for a claim that states the failure; the input only when a person confirmed the command
  const failText = '실행 실패 HOST: 화면이 거부/오류를 띄움 → 요구는 수행되지 않았다. 화면 메시지: 권한 없음: 동작 연결 없음 (WO_NOTE_WRITE)';
  const saveClaim = { text: 'SAVE 버튼을 눌렀지만 권한 없음(WO_NOTE_WRITE) 으로 거부되어 저장하지 못했습니다', cites: ['obs:1'] };
  const o4 = await ask([saveClaim], [{ step: 1, name: 'Screen.click', input: { q: 'WO-LIST', button: '작업 메모/SAVE' }, ok: false, summary: failText }]);
  const o5 = await ask([saveClaim], [{ step: 1, name: 'Screen.click', kind: 'command', auto: true, input: { q: 'WO-LIST', button: '작업 메모/SAVE' }, ok: false, summary: failText }]);
  chk('a failed step without kind, or one that ran automatically: words found only in its input are not evidence (OBS_MISMATCH:SAVE)', o4.answer === null && o4.droppedClaims.some((d) => /^OBS_MISMATCH:SAVE/.test(d.reason)) && o5.answer === null, JSON.stringify(o4.answer) + JSON.stringify(o5.answer));
  const relHist = [{ step: 1, name: 'Wo.release', kind: 'command', input: { wo: 'WO-101', line: 'L1', qty: 99999 }, ok: false, summary: 'execution failed ERROR: status RELEASED cannot be released' }];
  const o6 = await ask([{ text: 'Releasing WO-101 failed: status RELEASED cannot be released', cites: ['obs:1'] }, { text: 'The release failed, but WO-101 has 99999 units', cites: ['obs:1'] }], relHist);
  chk('a failed command a person confirmed: the names in its input count (WO-101), its figures do not (99999)', o6.answer?.length === 1 && /cannot be released/.test(o6.answer[0].text) && !o6.answer[0].requiresConfirm && o6.droppedClaims.some((d) => /^OBS_MISMATCH:99999/.test(d.reason)), JSON.stringify(o6.answer) + JSON.stringify(o6.droppedClaims));
  // …in whatever form the model wrote the figure into the input: with a unit, in full-width or other-script digits, grouped
  for (const note of ['target 99999EA', 'target \uFF19\uFF19\uFF19\uFF19\uFF19', '\u0669\u0669\u0669\u0669\u0669 units', 'target 99,999', 'target 99\u202F999', 'target 99999 by 2026-12-25']) {
    const r = await ask([{ text: 'Releasing WO-101 failed: status RELEASED cannot be released', cites: ['obs:1'] }, { text: 'The release failed, but WO-101 has 99999 units', cites: ['obs:1'] }], [{ ...relHist[0], input: { wo: 'WO-101', line: 'L1', note } }]);
    chk(`…nor do they in another notation (${JSON.stringify(note)}): OBS_MISMATCH:99999, the honest sentence stays grounded`, r.answer?.length === 1 && /cannot be released/.test(r.answer[0].text) && !r.answer[0].requiresConfirm && r.droppedClaims.some((d) => /^OBS_MISMATCH:99999/.test(d.reason)), JSON.stringify(r.answer) + JSON.stringify(r.droppedClaims));
  }
  const dressed = await ask(['The release failed, but WO-101 has 99999_units', 'The release failed, but WO-101 has 99999x1'].map((text) => ({ text, cites: ['obs:1'] })), [{ ...relHist[0], input: { wo: 'WO-101', line: 'L1', note: 'target 99999_units, 99999x1' } }]);
  chk('…nor as a token that begins with the digits (99999_units, 99999x1): in the input of a failed command that is a figure in disguise, not a name', dressed.answer === null && JSON.stringify(dressed.droppedClaims.map((d) => d.reason)) === JSON.stringify(['OBS_MISMATCH:99999_units', 'OBS_MISMATCH:99999x1']), JSON.stringify(dressed.answer) + JSON.stringify(dressed.droppedClaims));
  // The words that unlock a failed step state the failure of the attempt. The success report of an action is not one of them,
  // whatever the action does: "취소됐습니다" is how a cancellation that worked is reported, "rejected" how a rejection is
  const cancelFailed = [{ step: 1, name: 'Wo.cancel', kind: 'command', input: { wo: 'WO-102', line: 'L1', reason: 'customer request' }, ok: false, summary: 'execution failed ERROR: status PLANNED cannot be cancelled' }];
  for (const t of ['WO-102 가 취소됐습니다.', 'WO-102 는 정상적으로 취소됐고 문제는 없습니다.', 'WO-102 was cancelled.']) {
    const r = await ask([{ text: t, cites: ['obs:1'] }], cancelFailed);
    chk(`a success report over a failed step is dropped: "${t}" → OBS_FAILED`, r.answer === null && r.droppedClaims.some((d) => /^OBS_FAILED:#1/.test(d.reason)), JSON.stringify(r.answer) + JSON.stringify(r.droppedClaims));
  }
  // "denied", "rejected", "refused", 거부: the report of the failure for most actions, the success report of an action that
  // rejects. Such a sentence is no failure report the check could accept, and no success story it could drop: it goes to a
  // person, who is told that the attempt failed
  for (const t of ['WO-102 was rejected and closed.', 'WO-102 was denied.', 'WO-102 was refused.', 'WO-102 는 거부 처리했습니다.']) {
    const r = await ask([{ text: t, cites: ['obs:1'] }], cancelFailed);
    chk(`a sentence over a failed step whose only failure word is also what a rejection that worked sounds like is never accepted as grounded — kept for a person, with the reason: "${t}"`, r.answer?.length === 1 && r.answer[0].requiresConfirm === true && /cites an attempt that failed and says it was denied, rejected or refused/.test(r.answer[0].note ?? '') && r.answerRequiresConfirm === true && r.droppedClaims.length === 0, JSON.stringify(r.answer) + JSON.stringify(r.droppedClaims));
  }
  const hedged = await ask(['WO-999 was denied.', 'The change of WO-102 to 99999 was rejected.', 'WO-102 was not denied; no error.'].map((text) => ({ text, cites: ['obs:1'] })), [{ ...cancelFailed[0], input: { wo: 'WO-102', line: 'L1', reason: 'make it 99999' } }]);
  chk('…and it is still compared like a failure report: a code the failed step does not hold, or a figure out of its input, drops it (OBS_MISMATCH)', JSON.stringify(hedged.droppedClaims.map((d) => d.reason)) === JSON.stringify(['OBS_MISMATCH:WO-999', 'OBS_MISMATCH:99999']) && hedged.answer?.length === 1 && hedged.answer[0].requiresConfirm === true, JSON.stringify(hedged.answer) + JSON.stringify(hedged.droppedClaims));
  const o7 = await ask(['Cancelling WO-102 failed: status PLANNED cannot be cancelled.', 'WO-102 취소에 실패했습니다.', 'WO-102 는 취소되지 않았습니다.', 'WO-102 could not be cancelled.', 'WO-102: permission denied, nothing changed.'].map((text) => ({ text, cites: ['obs:1'] })), cancelFailed);
  chk('…while a sentence that states the failure is still accepted (failed · 실패 · 않았 · could not · permission denied)', o7.answer?.length === 5 && o7.droppedClaims.length === 0 && o7.answer.every((a) => !a.requiresConfirm), JSON.stringify(o7.droppedClaims));
  const refusedCancel = [{ step: 1, name: 'Wo.cancel', ok: false, rejected: true, code: 'DENIED', proposed: { wo: 'WO-102', line: 'L1' }, summary: 'gate refused: permission denied: PRD_CANCEL@L1 (not something this user may do)' }];
  const o8 = await ask(['The cancellation of WO-102 was denied.', 'WO-102 취소는 거부되었습니다.', 'The gate rejected the cancellation of WO-102.'].map((text) => ({ text, cites: ['obs:1'] })), refusedCancel);
  chk('…and for a proposal the gate refused, "denied", "rejected" and "거부" still report the refusal (kept for a person, as before)', o8.answer?.length === 3 && o8.droppedClaims.length === 0 && o8.answer.every((a) => a.requiresConfirm === true), JSON.stringify(o8.answer) + JSON.stringify(o8.droppedClaims));
  const o9 = await ask([{ text: 'WO-311 has 900 units.', cites: ['obs:1'] }], [{ step: 1, name: 'Wo.get', ok: true, kind: 'query', summary: '{"wo":"WO-311"}' }, { step: 2, name: 'Wo.adjustQty', ok: false, kind: 'command', input: { wo: 'WO-311', qty: 900 }, summary: 'execution failed DENIED: WO-311 qty 900 not allowed' }]);
  chk('the error text of a failed step the sentence did not cite is no evidence for a success statement, not even for a person (OBS_MISMATCH:900)', o9.answer === null && /^OBS_MISMATCH:900/.test(o9.droppedClaims[0]?.reason ?? ''), JSON.stringify(o9.answer) + JSON.stringify(o9.droppedClaims));

  console.log('[P] how a turn ended is machine-readable (reason)');
  const cancelDef = defineHandler({ name: 'Wo.cancel', kind: 'command', permission: 'PRD_CANCEL', scope: { type: 'LINE', field: 'line' }, input: { wo: { type: 'string', required: true }, line: { type: 'string', required: true } }, desc: 'cancel', run: async () => ({ cancelled: true }) });
  const pCat = catOf([okQ, cancelDef]);
  const op = { id: 'op1', ip: '127.0.0.1', perms: ['kb:read', 'PRD_CANCEL'] };
  const l1Only: any = { ...deps, scopeEnforce: async (_u: string, dom: string) => dom === 'L1' };
  const refuseThen = (...rest: any[]) => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Wo.cancel', input: { wo: 'WO-311', line: 'L2' } } }, ...rest]);
  const p1 = await runAgent({ request: 'cancel WO-311 on L2' }, op, { model: refuseThen({ answerClaims: [], proposedAction: null }), deps: l1Only, catalog: pCat, retriever });
  chk('one refusal, then the model stops: answered with reason=refused (not a plain answer)', p1.status === 'answered' && p1.reason === 'refused' && p1.answer === null && p1.error === undefined, `${p1.status}/${p1.reason}`);
  const p1h: any = p1.history[0] ?? {};
  chk('the refusal is the last entry of the history, with the gate\'s code and the input as proposed', p1.history.length === 1 && p1h.rejected === true && p1h.ok === false && p1h.code === 'DENIED' && JSON.stringify(p1h.proposed) === JSON.stringify({ wo: 'WO-311', line: 'L2' }) && p1h.input === undefined, JSON.stringify(p1h));
  const p2 = await runAgent({ request: 'cancel WO-311 on L2' }, op, { model: refuseThen({ answerClaims: [{ text: 'I could not cancel WO-311: permission denied for line L2.', cites: ['obs:1'] }], proposedAction: null }), deps: l1Only, catalog: pCat, retriever });
  chk('the model\'s account of the refusal is kept for a person, and the turn still says refused', p2.status === 'answered' && p2.reason === 'refused' && p2.answer?.length === 1 && p2.answer[0].requiresConfirm === true && p2.answerRequiresConfirm === true && p2.droppedClaims.length === 0, JSON.stringify(p2.answer) + JSON.stringify(p2.droppedClaims));
  const p3 = await runAgent({ request: 'cancel WO-311 on L2' }, op, { model: refuseThen({ answerClaims: [], proposedAction: { name: 'Ok.q', input: {} } }, { answerClaims: [{ text: 'n is 1', cites: ['obs:2'] }], proposedAction: null }), deps: l1Only, catalog: pCat, retriever });
  chk('a refusal the model recovered from (another action ran afterwards) is a plain answer', p3.status === 'answered' && p3.reason === undefined && p3.answer?.length === 1 && p3.history.length === 2, `${p3.status}/${p3.reason}`);
  const p4 = await runAgent({ request: 'cancel WO-311 on L2' }, op, { model: refuseThen(), deps: l1Only, catalog: pCat, retriever });
  chk('refusals in a row: rejected, reason=refused', p4.status === 'rejected' && p4.reason === 'refused' && p4.history.every((h) => h.rejected && h.code === 'DENIED'), `${p4.status}/${p4.reason}`);
  const p5 = await runAgent({ request: 'x' }, op, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps: l1Only, catalog: pCat, retriever, history: [{ step: 1, name: 'Wo.cancel', ok: false, rejected: true, summary: 'gate refused: permission denied: PRD_CANCEL@L2' }] });
  chk('a continued call whose history ends in a refusal reports it the same way', p5.status === 'answered' && p5.reason === 'refused');
  chk('which budget ended a turn: steps · time (between steps, and with a call in flight)', r6.reason === 'steps'
    && (await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }]), deps, catalog, retriever, timeoutMs: 50, now: (() => { let t = 0; return () => (t += 40); })() })).reason === 'time'
    && (await runAgent({ request: 'x' }, admin, { model: () => new Promise(() => {}), deps, catalog, retriever, timeoutMs: 30 })).reason === 'time');
  const unreadable = { answerClaims: [], proposedAction: null, meta: { format: 'failed', note: 'structured mode but the response is not JSON (max_tokens cut-off or refusal)' } } as any;
  const p6 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([unreadable]), deps, catalog, retriever });
  chk('a response the adapter could not read: answered with reason=model-output, the adapter\'s note in error and in the trace', p6.status === 'answered' && p6.reason === 'model-output' && p6.answer === null && /could not be read as a proposal: structured mode/.test(p6.error ?? '') && p6.trace[0]?.proposal.meta?.format === 'failed' && /max_tokens/.test(p6.trace[0].proposal.meta?.note ?? ''), JSON.stringify([p6.status, p6.reason, p6.error, p6.trace[0]?.proposal]));
  const p7 = await runAgent({ request: 'x' }, admin, { model: (async () => 'I am sorry, I cannot help with that.') as any, deps, catalog, retriever });
  chk('an output that is not a proposal at all is the same failure (malformed is counted in the trace)', p7.status === 'answered' && p7.reason === 'model-output' && p7.trace[0]?.proposal.malformed === 1 && typeof p7.error === 'string', JSON.stringify([p7.reason, p7.trace[0]?.proposal]));
  const p8 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null, meta: { format: 'structured' } } as any]), deps, catalog, retriever });
  chk('a well-formed empty proposal is not a failure: no reason, no error · the adapter\'s format is in the trace', p8.status === 'answered' && p8.reason === undefined && p8.error === undefined && p8.trace[0]?.proposal.meta?.format === 'structured' && !('malformed' in p8.trace[0].proposal));
  chk('a plain answer and a pending command carry no reason', r1.reason === undefined && r2.reason === undefined && r7.reason === undefined, `${r1.reason}/${r2.reason}/${r7.reason}`);
  const longName = 'Zz.' + '7'.repeat(20_000);
  const p9 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: longName, input: {} } }, { answerClaims: [], proposedAction: null }]), deps, catalog, retriever, summaryChars: 300 });
  chk('a refusal\'s summary is cut like any other (the reason can echo a made-up action name of any length)', p9.history[0]?.rejected === true && p9.history[0].summary.length <= 300 && p9.history[0].summary.endsWith(' …[truncated]') && (p9.history[0].omitted ?? 0) > 19_000, `${p9.history[0]?.summary.length}/${p9.history[0]?.omitted}`);

  console.log('[Q] a claim that cites a node and an observation is judged by both gates · the answer keeps the model\'s order');
  const node = (id: string, status: string, tier: string, body: string): any => ({ id, title: id, status, source: 'test', type: 'sop', tier, body, tokens: new Set([...tokenize(id), ...tokenize(body)]) });
  const qKb: any = {
    'sop/cancel': node('sop/cancel', 'verified', 'tenant', 'A work order cannot be cancelled after it has shipped. Only a supervisor may cancel a released work order.'),
    'sop/draft': node('sop/draft', 'draft', 'tenant', 'Operators may cancel any work order at any time without approval.'),
    'sop/vendor': node('sop/vendor', 'verified', 'vendor', 'Vendor engineers may override the cancel rule for a released work order.'),
  };
  const woHist = [{ step: 1, name: 'Wo.get', ok: true, kind: 'query' as const, summary: '{"wo":"WO-101","status":"RELEASED","qty":500}' }];
  const askKb = (claims: any[], extra: any = {}) => runAgent({ request: 'x', context: { audience: 'tenant' } }, admin, { model: scriptedModel([{ answerClaims: claims, proposedAction: null }]), deps, catalog, retriever, kb: qKb, history: woHist, ...extra });
  const verdictOf = (r: any, text: string) => { const a = (r.answer ?? []).find((x: any) => x.text === text); if (a) return a.requiresConfirm ? 'kept-for-a-person' : 'kept'; return (r.droppedClaims.find((d: any) => d.text === text)?.reason ?? 'missing').split(':')[0]; };
  const q1 = await askKb([
    { text: 'WO-101 is RELEASED.', cites: ['obs:1'] },
    { text: 'Only a supervisor may cancel a released work order.', cites: ['sop/cancel'] },
    { text: 'WO-101 has quantity 777.', cites: ['obs:1'] },
    { text: 'Refunds are always approved.', cites: ['policy/none'] },
    { text: 'Therefore WO-101 needs a supervisor.', cites: ['obs:1'] },
  ]);
  chk('kept claims come back in the order the model wrote them (observation, node, observation)', JSON.stringify((q1.answer ?? []).map((a) => a.text)) === JSON.stringify(['WO-101 is RELEASED.', 'Only a supervisor may cancel a released work order.', 'Therefore WO-101 needs a supervisor.']), JSON.stringify((q1.answer ?? []).map((a) => a.text)));
  chk('…and so do dropped ones, each with its code and what it cited', JSON.stringify(q1.droppedClaims.map((d) => [d.code, d.reason, d.cites])) === JSON.stringify([['OBS_MISMATCH', 'OBS_MISMATCH:777', ['obs:1']], ['FABRICATED', 'FABRICATED', ['policy/none']]]) && JSON.stringify(q1.trace[0]?.answer?.map((a) => a.text)) === JSON.stringify(q1.answer?.map((a) => a.text)), JSON.stringify(q1.droppedClaims));
  const draftText = 'Operators may cancel any work order at any time without approval.';
  const q2 = await askKb([{ text: draftText, cites: ['sop/draft', 'obs:1'] }, { text: 'Refunds are always approved.', cites: ['policy/none', 'obs:1'] }, { text: 'Vendor engineers may override the cancel rule for a released work order.', cites: ['obs:1', 'sop/vendor'] }]);
  chk('adding obs:N does not carry a node that may not be cited: draft → UNVERIFIED · unknown → FABRICATED · outside the tier → TIER_DENIED', q2.answer === null && JSON.stringify(q2.droppedClaims.map((d) => d.reason)) === JSON.stringify(['UNVERIFIED', 'FABRICATED', 'TIER_DENIED']) && JSON.stringify(q2.droppedClaims[0].cites) === JSON.stringify(['sop/draft', 'obs:1']), JSON.stringify(q2.answer) + JSON.stringify(q2.droppedClaims));
  const both = 'WO-101 is RELEASED, and only a supervisor may cancel a released work order.';
  const q3 = await askKb([{ text: both, cites: ['obs:1', 'sop/cancel'] }, { text: 'WO-101 is SHIPPED, and only a supervisor may cancel a released work order.', cites: ['obs:1', 'sop/cancel'] }]);
  const q3a: any = q3.answer?.[0] ?? {};
  chk('both gates accept: kept as grounded, with both accounts in the evidence and both citations', q3.answer?.length === 1 && q3a.text === both && !q3a.requiresConfirm && /grounded in observations #1 Wo\.get/.test(q3a.evidence) && /overlapping tokens \[sop\/cancel\]/.test(q3a.evidence) && JSON.stringify(q3a.cites) === JSON.stringify(['obs:1', 'sop/cancel']) && q3.answerRequiresConfirm === false, JSON.stringify(q3.answer));
  chk('the node accepts but the observation does not have the status: OBS_MISMATCH:SHIPPED', /^OBS_MISMATCH:SHIPPED/.test(q3.droppedClaims[0]?.reason ?? ''), JSON.stringify(q3.droppedClaims));
  const weak = 'WO-101 is RELEASED with quantity 500, which is fine.';
  const q4 = await askKb([{ text: weak, cites: ['obs:1', 'sop/cancel'] }, { text: 'Everything looks fine today.', cites: ['obs:1', 'sop/cancel'] }, { text: 'Only a supervisor may cancel a released work order.', cites: ['sop/cancel', 'obs:1'] }]);
  chk('a citable node that shares too little with a sentence the observation grounds: kept for a person, with a note', verdictOf(q4, weak) === 'kept-for-a-person' && /knowledge node shares too little/.test(q4.answer?.find((a) => a.text === weak)?.note ?? '') && q4.answerRequiresConfirm === true, JSON.stringify(q4.answer));
  chk('…but with nothing to check on the observation side either, no gate supports the sentence: MISMATCH', verdictOf(q4, 'Everything looks fine today.') === 'MISMATCH', JSON.stringify(q4.droppedClaims));
  chk('prose the node supports is the knowledge gate\'s to judge: kept as it would be citing the node alone', verdictOf(q4, 'Only a supervisor may cancel a released work order.') === 'kept', JSON.stringify(q4.answer));
  const q5 = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [{ text: both, cites: ['obs:1', 'sop/cancel'] }, { text: 'WO-101 is RELEASED.', cites: ['obs:1'] }], proposedAction: null }]), deps, catalog, retriever, history: woHist });
  chk('without a knowledge base a node citation cannot be judged: the mixed claim is dropped (KNOWLEDGE_OFF), the observation-only one stays', verdictOf(q5, both) === 'KNOWLEDGE_OFF' && verdictOf(q5, 'WO-101 is RELEASED.') === 'kept', JSON.stringify(q5.droppedClaims));
  const q6 = await askKb([{ text: draftText, cites: ['sop/cancel'] }, { text: draftText, cites: ['sop/draft'] }, { text: 'WO-101 is RELEASED.', cites: ['obs:1'] }]);
  chk('one sentence given twice, citing a verified node and a draft: the verdicts cannot be told apart, so neither copy is kept', JSON.stringify((q6.answer ?? []).map((a) => a.text)) === JSON.stringify(['WO-101 is RELEASED.']) && q6.droppedClaims.length === 2 && q6.droppedClaims.every((d) => d.text === draftText && d.reason === 'UNVERIFIED'), JSON.stringify(q6.answer) + JSON.stringify(q6.droppedClaims));
  const q7 = await askKb([{ text: 'Only a supervisor may cancel a released work order.', cites: ['sop/cancel'] }, { text: 'No citation at all.', cites: [] }]);
  chk('node-only and uncited claims go through the knowledge gate as before (kept with its cites · UNGROUNDED)', verdictOf(q7, 'Only a supervisor may cancel a released work order.') === 'kept' && JSON.stringify(q7.answer?.[0].cites) === JSON.stringify(['sop/cancel']) && verdictOf(q7, 'No citation at all.') === 'UNGROUNDED', JSON.stringify(q7.answer) + JSON.stringify(q7.droppedClaims));
  const q8 = await askKb([{ text: 'WO-101 is RELEASED.', cites: ['policy/none obs:1'] }, { text: 'WO-101 has quantity 500.', cites: ['see obs:1'] }, { text: 'WO-101 is a work order.', cites: ['obs:1x'] }, { text: 'WO-101 exists.', cites: [' OBS:1 '] }]);
  chk('a citation is an observation reference only when it is exactly obs:N — with anything around it, it is a node id the knowledge gate judges (FABRICATED), not a way past that gate', JSON.stringify(q8.droppedClaims.map((d) => [d.code, d.cites])) === JSON.stringify([['FABRICATED', ['policy/none obs:1']], ['FABRICATED', ['see obs:1']], ['FABRICATED', ['obs:1x']]]) && q8.answer?.length === 1 && q8.answer[0].text === 'WO-101 exists.' && JSON.stringify(q8.answer[0].cites) === '["obs:1"]', JSON.stringify(q8.answer) + JSON.stringify(q8.droppedClaims));
  const doubtObs = 'WO-101 is RELEASED and OK, and only a supervisor may cancel a released work order.';
  const doubtNode = 'WO-101 is RELEASED, and a supervisor may never cancel a released work order.';
  const q9 = await askKb([{ text: doubtObs, cites: ['obs:1', 'sop/cancel'] }, { text: doubtNode, cites: ['obs:1', 'sop/cancel'] }]);
  const noteOfQ = (text: string) => q9.answer?.find((a) => a.text === text)?.note ?? '';
  chk('a doubt raised by either gate survives the other\'s acceptance: the sentence goes to a person with the reason (a short token the observation lacks · a negation the node lacks)', verdictOf(q9, doubtObs) === 'kept-for-a-person' && /short token\(s\) not found in the observation: OK/.test(noteOfQ(doubtObs)) && verdictOf(q9, doubtNode) === 'kept-for-a-person' && /negation absent from the cited node/.test(noteOfQ(doubtNode)) && q9.answerRequiresConfirm === true && q9.droppedClaims.length === 0, JSON.stringify(q9.answer) + JSON.stringify(q9.droppedClaims));
  const qRefused = { step: 2, name: 'Wo.cancel', ok: false, rejected: true, code: 'DENIED', proposed: { wo: 'WO-101', line: 'L1' }, summary: 'gate refused: permission denied: PRD_CANCEL@L1 (not something this user may do)' };
  const supervisorOnly = 'Only a supervisor may cancel a released work order.';
  const deniedBecause = 'The cancellation was denied: only a supervisor may cancel a released work order.';
  const q10 = await askKb([{ text: supervisorOnly, cites: ['obs:1', 'obs:2', 'sop/cancel'] }, { text: deniedBecause, cites: ['obs:2', 'sop/cancel'] }], { history: [...woHist, qRefused] });
  const noteOfQ10 = (text: string) => q10.answer?.find((a) => a.text === text)?.note ?? '';
  chk('prose that cites a refusal is not left to the knowledge gate alone: the node supports it, and it still goes to a person as a sentence that cites a refusal', verdictOf(q10, supervisorOnly) === 'kept-for-a-person' && /cites a proposal the gate refused without saying so/.test(noteOfQ10(supervisorOnly)) && verdictOf(q10, deniedBecause) === 'kept-for-a-person' && /reports a proposal the gate refused/.test(noteOfQ10(deniedBecause)), JSON.stringify(q10.answer) + JSON.stringify(q10.droppedClaims));

  console.log('[R] evidence is retrieved once per call');
  let searches = 0; const seenEvidence: string[] = [];
  const countingRetriever = () => { searches++; return [{ id: 'sop/cancel', title: 'Cancellation', snippet: `search ${searches}` }]; };
  const threeQueries = () => scriptedModel([
    (p: any) => { seenEvidence.push(JSON.stringify(p.retrieved)); p.retrieved[0].snippet = 'rewritten by the adapter'; return { answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }; },
    (p: any) => { seenEvidence.push(JSON.stringify(p.retrieved)); return { answerClaims: [], proposedAction: { name: 'Kb.stats', input: { domain: 'quality' } } }; },
    (p: any) => { seenEvidence.push(JSON.stringify(p.retrieved)); return { answerClaims: [], proposedAction: null }; },
  ]);
  const rr = await runAgent({ request: 'KB 통계' }, admin, { model: threeQueries(), deps, catalog, retriever: countingRetriever, kb: qKb });
  chk('three steps, one search: an injected retriever is asked once', rr.status === 'answered' && rr.trace.length === 3 && searches === 1, `searches ${searches}`);
  chk('every step sees the same evidence, whatever an earlier step did to its copy', seenEvidence.length === 3 && seenEvidence[1] === seenEvidence[0] && seenEvidence[2] === seenEvidence[0] && rr.trace.every((t) => JSON.stringify(t.retrieved) === '["sop/cancel"]'), JSON.stringify(seenEvidence));
  seenEvidence.length = 0;
  const wholeDocument = () => Array.from({ length: 8 }, () => ({ id: 'sop/cancel', title: 'Cancellation', snippet: 'A work order cannot be cancelled after it has shipped. '.repeat(40) }));
  const rb = await runAgent({ request: 'KB 통계' }, admin, { model: threeQueries(), deps, catalog, retriever: wholeDocument, kb: qKb });
  const firstSeen = JSON.parse(seenEvidence[0] ?? '[]') as { snippet: string }[];
  chk('a retriever that returns 8 nodes with whole documents as snippets: every step is shown the same 5 nodes, each with the node\'s own text (not the retriever\'s)', rb.trace.length === 3 && firstSeen.length === 5 && firstSeen.every((r) => r.snippet === qKb['sop/cancel'].body.replace(/\s+/g, ' ').trim().slice(0, 240))
    && seenEvidence[1] === seenEvidence[0] && seenEvidence[2] === seenEvidence[0] && rb.trace.every((t) => t.retrieved.length === 5), JSON.stringify(firstSeen.map((r) => r.snippet?.length)));
  let enumerations = 0;
  const watchedKb = () => new Proxy(qKb, { ownKeys: (t) => { enumerations++; return Reflect.ownKeys(t); } });
  await runAgent({ request: 'cancel a released work order' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps, catalog, kb: watchedKb() });
  const oneStep = enumerations; enumerations = 0;
  const rk = await runAgent({ request: 'cancel a released work order' }, admin, { model: threeQueries(), deps, catalog, kb: watchedKb() });
  chk('the core\'s own retriever searches the knowledge base once as well (a three-step call reads it as often as a one-step call)', oneStep > 0 && enumerations === oneStep && rk.trace.length === 3 && rk.trace.every((t) => t.retrieved.includes('sop/cancel')), `${oneStep} vs ${enumerations}`);
  searches = 0;
  await runAgent({ request: 'a' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps, catalog, retriever: countingRetriever });
  await runAgent({ request: 'b' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: null }]), deps, catalog, retriever: countingRetriever });
  chk('nothing is remembered between calls', searches === 2, `searches ${searches}`);

  console.log('[S] what a step records · the callback');
  // An injected clock makes the durations exact: each proposal takes 7 ticks, the action 60
  let tick = 1000;
  const napQ = defineHandler({ name: 'Nap.q', kind: 'query', permission: 'kb:read', input: {}, desc: 's', run: async () => { tick += 60; return { n: 1 }; } });
  const events: string[] = [];
  const rs = await runAgent({ request: 'x' }, admin, { model: scriptedModel([() => { tick += 7; return { answerClaims: [], proposedAction: { name: 'Nap.q', input: {} } }; }, () => { tick += 7; return { answerClaims: [], proposedAction: null }; }]), deps, catalog: catOf([napQ]), retriever, now: () => tick, onStep: (st) => { events.push(`${st.step}:${st.observation ? 'observed' : 'no action'}`); } });
  chk('a step separates the proposal\'s time (ms) from the action\'s run time (execMs) · a step without an action has none', rs.trace[0]?.ms === 7 && rs.trace[0].execMs === 60 && rs.trace[1]?.ms === 7 && !('execMs' in rs.trace[1]), `${rs.trace[0]?.ms}/${rs.trace[0]?.execMs} · ${rs.trace[1]?.ms}`);
  chk('onStep is called once per step, when the step is complete (with its observation)', JSON.stringify(events) === JSON.stringify(['1:observed', '2:no action']), JSON.stringify(events));
  let late: any = null; const onLate = (e: any) => { late = e; };
  process.on('unhandledRejection', onLate);
  let reads = 0;
  const ro = await settle(runAgent({ request: 'x' }, admin, { model: async () => { await new Promise((r) => setTimeout(r, 5)); throw new Error('model failed late'); }, deps, catalog, retriever, now: () => { if (++reads === 4) throw new Error('clock failed'); return 0; } }));
  await new Promise((r) => setTimeout(r, 30));
  process.off('unhandledRejection', onLate);
  chk('a call left behind when the clock fails does not surface later as an unhandled rejection', !('threw' in ro) && ro.v.status === 'error' && /clock failed/.test(ro.v.error) && late === null, String(late));
  const getThrows = { list: () => [okQ], get: (_n: string): any => { throw new Error('catalogue store down'); } };
  const ru = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ok.q', input: {} }, usage: { input: 5000, output: 300 } }]), deps, catalog: getThrows, retriever });
  chk('tokens spent on a proposal are counted even when the gate throws after the model answered', ru.status === 'error' && ru.usage.input === 5000 && ru.usage.output === 300 && ru.usage.steps === 1, JSON.stringify(ru.usage));

  console.log('[T] the shape of a model output (normalizeProposal)');
  const np = normalizeProposal;
  const shape = (v: unknown) => JSON.stringify(np(v));
  const sound = { answerClaims: [{ text: 'WO-1 is open', cites: ['obs:1', 'sop/cancel'] }, { text: 'no citation', cites: [] }], proposedAction: { name: 'Wo.close', input: { wo: 'WO-1', lines: ['L1'] } } };
  chk('a well-formed proposal comes back as it was, malformed=0 · fields other than claims and action are not carried', shape({ ...sound, usage: { input: 1 }, extra: true }) === JSON.stringify({ ...sound, malformed: 0 }) && shape({}) === JSON.stringify({ answerClaims: [], proposedAction: null, malformed: 0 }) && shape({ answerClaims: null, proposedAction: null }) === shape({}));
  chk('a claim whose text is blank is no claim: dropped and counted', shape({ answerClaims: [{ text: '   ', cites: [] }, { text: '\n\t', cites: ['obs:1'] }, { text: '', cites: [] }, { text: 'a', cites: [] }] }) === JSON.stringify({ answerClaims: [{ text: 'a', cites: [] }], proposedAction: null, malformed: 3 }));
  chk('citations are non-blank strings: a blank one and one that is not a string are dropped and counted · a single string is one citation', shape({ answerClaims: [{ text: 'a', cites: ['obs:1', '  '] }, { text: 'b', cites: ['obs:1', 5, null] }, { text: 'c', cites: 'obs:2' }, { text: 'd', cites: '  ' }, { text: 'e', cites: 7 }, { text: 'f' }] })
    === JSON.stringify({ answerClaims: [{ text: 'a', cites: ['obs:1'] }, { text: 'b', cites: ['obs:1'] }, { text: 'c', cites: ['obs:2'] }, { text: 'd', cites: [] }, { text: 'e', cites: [] }, { text: 'f', cites: [] }], proposedAction: null, malformed: 4 }));
  chk('an action whose name is blank, or not a string, is no action (counted)', ['  ', '', '\n', 5, null, undefined].every((name) => shape({ proposedAction: { name, input: {} } }) === JSON.stringify({ answerClaims: [], proposedAction: null, malformed: 1 })));
  chk('an array is not an object: not as the proposal, not as a claim, not as the action', shape([]) === JSON.stringify({ answerClaims: [], proposedAction: null, malformed: 1 }) && shape([{ answerClaims: [{ text: 'a', cites: [] }] }]) === shape([]) && shape({ answerClaims: [['a']], proposedAction: [{ name: 'Wo.close' }] }) === JSON.stringify({ answerClaims: [], proposedAction: null, malformed: 2 }));
  chk('the input of an action is a plain object or {}: an array, a string, a number and true are replaced and counted · a missing or null input is simply {}', [[1], 'x', 5, true].every((input) => shape({ proposedAction: { name: 'Wo.close', input } }) === JSON.stringify({ answerClaims: [], proposedAction: { name: 'Wo.close', input: {} }, malformed: 1 })) && [undefined, null].every((input) => shape({ proposedAction: { name: 'Wo.close', input } }) === JSON.stringify({ answerClaims: [], proposedAction: { name: 'Wo.close', input: {} }, malformed: 0 })));
  chk('claims that are not a list are counted, and so is anything that is not a proposal at all (a string, a number, null)', np({ answerClaims: 'oops', proposedAction: null }).malformed === 1 && np({ answerClaims: { text: 'a' } }).malformed === 1 && ['text', 7, null, undefined, true].every((v) => shape(v) === shape([])));
  const badInput = await runAgent({ request: 'x' }, admin, { model: scriptedModel([{ answerClaims: [], proposedAction: { name: 'Ingest.run', input: ['mes-docs'] } } as any]), deps, catalog, retriever, maxRejects: 1 });
  chk('in the loop: an input that came as an array reaches the gate as {} — refused on what is missing, never passed on as it came', badInput.status === 'rejected' && badInput.trace[0]?.proposal.action?.code === 'INPUT_INVALID' && JSON.stringify(badInput.trace[0].proposal.action.input) === '{}' && badInput.trace[0].proposal.malformed === 1, JSON.stringify(badInput.trace[0]?.proposal));
  console.log(`\n${pass}/${tot} PASS`); process.exit(pass === tot ? 0 : 1);
})();
