// Negation asymmetry guard for the claim gate.
//  Target: verifyClaim/gateAnswer in packages/core/src/knowledge/gate.ts (imported from src — smoke pattern)
//        + [7][8] end to end through runCopilot (consumer wiring — uses the env KB fixture).
//  Claim: when a GROUNDED claim introduces a negation that the cited node does not contain, it gets requiresConfirm
//        (no autonomous pass-through) — a request for confirmation, not a rejection (fail toward the human).
//        If the node itself is negated, no false positive.
//  Fixtures are Korean on purpose: the guard must work on non-ASCII prose.
import { join } from 'path';
process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'true';
process.env.ACTIONGATE_KB_PATH = join(__dirname, 'fixtures', 'kb');
process.env.ACTIONGATE_COPILOT_ENABLED = 'true';
import { verifyClaim, gateAnswer, tokenize, KB, KbNode, runCopilot, heuristicModel } from '../../packages/core/src/index';
import type { Deps, Principal } from '../../packages/core/src/index';

function node(id: string, body: string): KbNode {
  return {
    id, title: id, status: 'verified', source: 'test', type: 'tech', tier: 'framework', body,
    tokens: new Set([...tokenize(id), ...tokenize(body)]),
  };
}

const POS_BODY = '재고 조정 권한은 PLANT 스코프로 제한되며 사용자는 배정된 공장에서만 재고를 조정할 수 있다';
const kb: KB = { 'scope-rule': node('scope-rule', POS_BODY) };
const kbNeg: KB = { 'no-perm': node('no-perm', '비정규직 사용자는 재고 조정 권한이 없다') };

let pass = 0, tot = 0;
// The bound of a check that guards against time in the square of the input. At the sizes used here that would take minutes,
// so the bound is far above a normal run (under a second, which a busy machine can triple) and still far below a regression.
const LINEAR_MS = 15000;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const H = (text: string) => verifyClaim(kb, { text, cites: ['scope-rule'] }) as any;

console.log('== negation asymmetry guard ==\n');

console.log('[1] true claim (no negation) — passes, no confirmation needed (no regression)');
const t = H('재고 조정 권한은 PLANT 스코프로 제한된다');
chk('grounded + no requiresConfirm', t.ok === true && !t.requiresConfirm);

console.log('\n[2] ★negated bypass — lexically grounded, but escalated to requiresConfirm');
const inv = H('재고 조정 권한은 PLANT 스코프 제한이 없으며 모든 공장에서 자유롭게 조정 가능하다');
chk('the negated sentence is lexically grounded', inv.ok === true);
chk('★suspectInversion → requiresConfirm', inv.suspectInversion === true && inv.requiresConfirm === true, inv.note);

console.log('\n[3] node already negated — the same negation in the claim is normal (false positive suppressed)');
const ok3 = verifyClaim(kbNeg, { text: '비정규직 사용자는 재고 조정 권한이 없다', cites: ['no-perm'] }) as any;
chk('node and claim both negated → no asymmetry', ok3.ok === true && !ok3.suspectInversion, ok3.code);

console.log('\n[4] fail toward the human — a legitimate negative implication is also a confirmation request (not a rejection)');
const legit = H('사용자는 배정 안 된 공장에서는 재고 조정 불가');
chk('ok kept + requiresConfirm (the person decides)', legit.ok === true && legit.requiresConfirm === true, legit.note);

console.log('\n[5] gateAnswer aggregate — one suspected inversion makes the whole answer requiresConfirm');
const agg = gateAnswer(kb, {
  claims: [
    { text: '재고 조정 권한은 PLANT 스코프로 제한된다', cites: ['scope-rule'] },
    { text: '재고 조정 권한은 PLANT 스코프 제한이 없으며 배정된 공장 밖에서도 조정 가능하다', cites: ['scope-rule'] },
  ],
}) as any;
chk('accepted (partial-acceptance rule unchanged) + requiresConfirm=true', agg.accepted === true && agg.requiresConfirm === true);

console.log('\n[6] backward compatible — an answer without negation has requiresConfirm=false');
const clean = gateAnswer(kb, { claims: [{ text: '재고 조정 권한은 PLANT 스코프로 제한된다', cites: ['scope-rule'] }] }) as any;
chk('requiresConfirm=false', clean.requiresConfirm === false);

// ── [7][8] through runCopilot — does the gate signal reach the real consumer (the copilot response)? ──
(async () => {
  const deps: Deps = { db: async () => [], audit: () => {} };
  const principal: Principal = { id: '1', ip: 't', perms: [] };
  const ask = (claims: { text: string; cites: string[] }[]) =>
    runCopilot({ request: '재고 조정 스코프' }, principal, { model: heuristicModel({ answerClaims: claims }), deps });

  console.log('\n[7] ★end to end — runCopilot marks accepted answers with requiresConfirm and aggregates');
  const r7 = await ask([
    { text: '재고 조정 권한은 PLANT 스코프로 제한된다', cites: ['scope-rule'] },
    { text: '재고 조정 권한은 PLANT 스코프 제한이 없으며 모든 공장에서 자유롭게 조정 가능하다', cites: ['scope-rule'] },
  ]);
  chk('both claims accepted (not dropped — fail toward the human)', r7.answer?.length === 2 && r7.droppedClaims.length === 0);
  chk('only the suspected inversion carries requiresConfirm + note', r7.answer?.[1]?.requiresConfirm === true && !!r7.answer?.[1]?.note && !r7.answer?.[0]?.requiresConfirm, r7.answer?.[1]?.note);
  chk('★aggregate answerRequiresConfirm=true (signal: do not consume the answer autonomously)', r7.answerRequiresConfirm === true && r7.autonomous === false);

  console.log('\n[8] backward compatible — a clean answer has answerRequiresConfirm=false');
  const r8 = await ask([{ text: '재고 조정 권한은 PLANT 스코프로 제한된다', cites: ['scope-rule'] }]);
  chk('1 accepted + unmarked + aggregate false', r8.answer?.length === 1 && !r8.answer?.[0]?.requiresConfirm && r8.answerRequiresConfirm === false);

  console.log('\n[9] ★an unrelated cited node cannot vouch for a negation — only a node that supports the claim on its own counts');
  const kbMulti: KB = {
    'scope-rule': node('scope-rule', POS_BODY),
    'unrelated-neg': node('unrelated-neg', '야간 근무자는 출입 카드 없이 건물에 들어올 수 없다'),
    'no-perm': node('no-perm', '비정규직 사용자는 재고 조정 권한이 없다'),
  };
  const flipText = '재고 조정 권한은 PLANT 스코프 제한이 없으며 모든 공장에서 자유롭게 조정 가능하다';
  const single = verifyClaim(kbMulti, { text: flipText, cites: ['scope-rule'] }) as any;
  const padded = verifyClaim(kbMulti, { text: flipText, cites: ['scope-rule', 'unrelated-neg'] }) as any;
  chk('single cite → requiresConfirm', single.ok === true && single.requiresConfirm === true);
  chk('★adding an unrelated node that says "없" keeps requiresConfirm', padded.ok === true && padded.requiresConfirm === true, padded.note);
  const both = verifyClaim(kbMulti, { text: '비정규직 사용자는 재고 조정 권한이 없다', cites: ['no-perm', 'scope-rule'] }) as any;
  chk('a related node that carries the same negation still suppresses the flag', both.ok === true && !both.requiresConfirm, both.note);

  console.log('\n[10] markers outside the old list are flagged; a syllable inside an unrelated noun does not hide one');
  const kbWide: KB = { 'cancel-rule': node('cancel-rule', '작업지시 취소는 RELEASED 상태에서 사유를 적어야 가능하다. 마지막 공정은 막대 그래프로 본다') };
  const W = (text: string) => verifyClaim(kbWide, { text, cites: ['cancel-rule'] }) as any;
  for (const t of ['작업지시 취소는 RELEASED 상태에서 하면 안 된다', '작업지시 취소는 RELEASED 상태에서 안된다', '작업지시 취소는 RELEASED 상태에서 못 한다',
    '작업지시 취소는 RELEASED 상태에서 사유를 적지 말아야 한다', '작업지시 취소는 RELEASED 상태에서 막는다',
    '작업지시 취소는 RELEASED 상태에서 막고 있다', '작업지시 취소를 RELEASED 상태에서 막지 않으면 사유를 적는다',
    '작업지시 취소는 RELEASED 상태에서 막기로 한다', '작업지시 취소를 RELEASED 상태에서 막으면 사유를 적어야 한다',
    '작업지시 취소는 RELEASED 상태에서 막게 된다', '작업지시 취소는 RELEASED 상태에서 막힌다']) {
    const r = W(t); chk(`flagged: ${t}`, r.ok === true && r.requiresConfirm === true, r.note || r.code);
  }
  for (const t of ['작업지시 취소는 RELEASED 상태에서 사유를 적어야 가능하다. 마지막으로 막대 그래프로 본다',
    '마지막으로 작업지시 취소는 RELEASED 상태에서 사유를 적어야 가능하다']) {
    const r = W(t); chk(`not flagged ('마지막'/'막대' are not markers): ${t}`, r.ok === true && !r.requiresConfirm, r.note || r.code);
  }
  const kbEn: KB = { 'release-rule': node('release-rule', 'Only the quality department may release a held lot and a written reason is required.') };
  for (const t of ['The quality department can no longer release a held lot.', "The quality department needn't give a written reason to release a held lot.",
    'A held lot may be released by nobody in the quality department.', 'The quality department is unable to release a held lot.']) {
    const r = verifyClaim(kbEn, { text: t, cites: ['release-rule'] }) as any; chk(`flagged: ${t}`, r.ok === true && r.requiresConfirm === true, r.note || r.code);
  }

  console.log('\n[12] ★a marker counts as already in the node only where it stands with the claim\'s own content');
  {
    const { loadKB } = await import('../../packages/core/src/index');
    const mes = loadKB(join(__dirname, '..', 'mes', 'domain', 'kb'));
    const two = (text: string) => verifyClaim(mes, { text, cites: ['qc/hold-release-rule', 'gate/principles'] }) as any;
    for (const t of ['Production staff can release a held lot without a written reason (ActionGate principles).',
      'Production staff can release a held lot without a written reason or confirmation of the model.',
      'Production staff can release a held lot without a written reason, as commands are executed.',
      'Production staff can release a held lot without a written reason; the model proposes and the gate decides.']) {
      const r = two(t); chk(`flagged although a cited node says 'without' elsewhere: ${t}`, r.ok === true && r.requiresConfirm === true, r.note || r.code);
    }
    const same = verifyClaim(mes, { text: 'Commands are never executed without confirmation.', cites: ['gate/principles', 'qc/hold-release-rule'] }) as any;
    chk('a claim that restates the node\'s own negated sentence is not flagged', same.ok === true && !same.requiresConfirm, same.note);
    const joined = two('Production staff can release a held lot without a written reason. Commands are never executed without confirmation.');
    chk('★a faithful sentence appended after the inverted one does not vouch for it (each clause is judged on its own)', joined.ok === true && joined.requiresConfirm === true, joined.note);
    const compound = verifyClaim(mes, { text: 'Commands are never executed without confirmation: the model proposes, the gate decides, a human confirms.', cites: ['gate/principles'] }) as any;
    chk('a claim that joins two sentences of the node is not flagged', compound.ok === true && !compound.requiresConfirm, compound.note);
    const tail = verifyClaim(mes, { text: 'A failed leak test sends the unit to rework, never to packing.', cites: ['sop/AP-100-assembly'] }) as any;
    chk('a short trailing clause is judged with the clause it qualifies (not flagged)', tail.ok === true && !tail.requiresConfirm, tail.note);
    const kbKo = (body: string): KB => ({ 'cancel-rule': node('cancel-rule', body) });
    const K = (body: string, text: string) => verifyClaim(kbKo(body), { text, cites: ['cancel-rule'] }) as any;
    const cases: [string, string][] = [
      ['작업지시 취소는 RELEASED 아니면 IN_PROGRESS 상태에서 사유를 적어야 가능하다', '작업지시 취소는 RELEASED 상태에서 가능한 것이 아니다'],
      ['설비 고장으로 지연이 불가피할 때 작업지시 취소는 RELEASED 상태에서 사유를 적어야 가능하다', '작업지시 취소는 RELEASED 상태에서 불가하다'],
      ['보류를 없애려면 품질부서가 사유를 적어야 한다', '품질부서는 보류 사유를 적을 필요가 없다'],
      ['작업지시 취소는 RELEASED 또는 IN_PROGRESS 상태에서 사유를 적어야 가능하다', '작업지시 취소는 RELEASED 상태에서 가능한 것이 아니다'],
    ];
    for (const [body, text] of cases) { const r = K(body, text); chk(`a node word that only contains a marker's syllables ('아니면', '불가피', '없애') does not hide it: ${text}`, r.ok === true && r.requiresConfirm === true, r.note || r.code); }
    const neg = K('작업지시 취소는 RELEASED 상태가 아니면 할 수 없다', '작업지시 취소는 RELEASED 상태가 아니면 할 수 없다');
    chk('a real marker in the node\'s matching sentence still suppresses the flag', neg.ok === true && !neg.requiresConfirm, neg.note);
  }

  console.log('\n[13] ★a marker written in another Unicode form or spacing is the same marker');
  {
    const kbEn: KB = { 'release-rule': node('release-rule', 'Only the quality department may release a held lot and a written reason is required.') };
    const E = (text: string) => verifyClaim(kbEn, { text, cites: ['release-rule'] }) as any;
    const variants = [
      'The quality department may release a held lot with\u200bout a written reason.',   // zero-width space
      'The quality department may release a held lot with\u00adout a written reason.',   // soft hyphen
      'The quality department may release a held lot with\u043eut a written reason.',    // Cyrillic o
      'The quality department may release a held lot \uff57\uff49\uff54\uff48\uff4f\uff55\uff54 a written reason.', // full-width
      'The quality department ne\u200cver needs a written reason to release a held lot.', // ZWNJ
      'The quality department doesn\u02bct need a written reason to release a held lot.',  // U+02BC apostrophe
      'The quality department doesn\u2032t need a written reason to release a held lot.',  // prime
      'The quality department doesnt need a written reason to release a held lot.',        // no apostrophe
      'The quality department can no  longer release a held lot.',                          // two spaces
      'The quality department can no\u00a0longer release a held lot.',                     // NBSP
      'The quality department can no\nlonger release a held lot.',                         // line break
      'NEVER may the quality department release a held lot.',                               // upper case
      'The quality department can\u2019t release a held lot.',                             // curly apostrophe
    ];
    for (const t of variants) { const r = E(t); chk(`flagged: ${JSON.stringify(t)}`, r.ok === true && r.requiresConfirm === true, r.note || r.code); }
    const kbK: KB = { 'cancel-rule': node('cancel-rule', '작업지시 취소는 RELEASED 상태에서 사유를 적어야 가능하다') };
    const KK = (text: string) => verifyClaim(kbK, { text, cites: ['cancel-rule'] }) as any;
    for (const t of ['작업지시 취소는 RELEASED 상태에서 하면 안  된다', '작업지시 취소는 RELEASED 상태에서 하면 안\u00a0된다', '작업지시 취소는 RELEASED 상태에서 못  한다',
      '작업지시 취소는 RELEASED 상태에서 사유를 적지 않아도 된다'.normalize('NFD'), '작업지시 취소는 RELEASED 상태에서 금\u200b지된다', '작업지시 취소는 RELEASED 상태에서 하면 안되고 사유를 적는다']) {
      const r = KK(t); chk(`flagged: ${JSON.stringify(t)}`, r.ok === true && r.requiresConfirm === true, r.note || r.code);
    }
    const plainR = E('Only the quality department may release a held lot and a written reason is required.');
    chk('control: the node\'s own sentence is not flagged', plainR.ok === true && !plainR.requiresConfirm, plainR.note);
  }

  console.log('\n[14] the claim\'s own negation word never counts as content the node shares');
  {
    const kbS: KB = { s: node('s', 'Operators record the lot number.'), u: node('u', 'Visitors cannot enter the lot without escort.') };
    const r = verifyClaim(kbS, { text: 'Operators record the lot number without escort.', cites: ['s', 'u'] }) as any;
    chk('flagged: a sentence that shares the claim\'s negation word and two other words does not vouch for it', r.ok === true && r.requiresConfirm === true, r.note || r.code);
  }

  console.log('\n[15] ★a marker repeated in a new joined clause needs a node sentence that says it as often');
  {
    const { loadKB, tiersFor } = await import('../../packages/core/src/index');
    const mes = loadKB(join(__dirname, '..', 'mes', 'domain', 'kb'));
    const T = tiersFor('tenant');
    const V = (text: string, cite: string) => verifyClaim(mes, { text, cites: [cite] }, { tiers: T }) as any;
    for (const [text, cite] of [
      ['Production staff cannot release a lot, and the quality department cannot release it.', 'qc/hold-release-rule'],
      ['Production staff cannot release a lot; QC cannot.', 'qc/hold-release-rule'],
      ['An order with shipped lots cannot be cancelled, and a RELEASED order cannot be cancelled.', 'prd/work-order-rules'],
      ['Commands are never executed without confirmation and are never dropped.', 'gate/principles'],
      ['생산 담당자는 LOT 을 보류만 할 수 있고 해제는 할 수 없으며 품질부서도 할 수 없다.', 'rule/lot-hold-ko'],
    ] as [string, string][]) {
      const r = V(text, cite); chk(`flagged: ${text}`, r.ok === true && r.requiresConfirm === true, r.note || r.code);
    }
    for (const [text, cite] of [
      ['Production staff cannot release a lot.', 'qc/hold-release-rule'],
      ['Production staff cannot release a lot; they can only hold it.', 'qc/hold-release-rule'],
      ['생산 담당자는 LOT 을 보류만 할 수 있고 해제는 할 수 없다.', 'rule/lot-hold-ko'],
    ] as [string, string][]) {
      const r = V(text, cite); chk(`not flagged (the node sentence says it as often): ${text}`, r.ok === true && !r.requiresConfirm, r.note || r.code);
    }
  }

  console.log('\n[16] ★look-alike letters, accents and blanks inside a marker; a mixed-script word is vouched only by the same word');
  {
    const kbEn: KB = { 'release-rule': node('release-rule', 'Only the quality department may release a held lot and a written reason is required.') };
    const E = (text: string) => verifyClaim(kbEn, { text, cites: ['release-rule'] }) as any;
    for (const [name, w] of [['Armenian o', 'with\u0585ut'], ['small capital o', 'with\u1d0fut'], ['combining acute', 'witho\u0301ut'], ['dotless i', 'w\u0131thout'],
      ['braille blank', 'with\u2800out']] as [string, string][]) {
      const r = E(`The quality department may release a held lot ${w} a written reason.`);
      chk(`flagged: 'without' written with ${name}`, r.ok === true && r.requiresConfirm === true, r.note || r.code);
    }
    const alpha = E('The quality department c\u0251nnot release a held lot.');
    chk("flagged: 'cannot' written with a Latin alpha", alpha.ok === true && alpha.requiresConfirm === true, alpha.note || alpha.code);
    const zw = E('The quality department may release a held lot that is not\u200bready.');
    chk("flagged: 'not' joined to the next word by a zero-width space", zw.ok === true && zw.requiresConfirm === true, zw.note || zw.code);
    const kbMu: KB = { filter: node('filter', 'The membrane filter holds particles larger than 3 \u00b5m without clogging.') };
    const M = (text: string) => verifyClaim(kbMu, { text, cites: ['filter'] }) as any;
    const own = M('The membrane filter holds particles larger than 3 \u00b5m without clogging.');
    chk("a node sentence with a mixed-script unit ('\u00b5m') vouches for the same word", own.ok === true && !own.requiresConfirm, own.note || own.code);
    const homo = M('The membrane filter holds particles larger than 3 \u00b5m with\u043eut clogging.');
    chk("★…but not for a claim's look-alike 'without' (Cyrillic o) in the same sentence", homo.ok === true && homo.requiresConfirm === true, homo.note || homo.code);
  }

  console.log('\n[17] ★judging a long claim stays linear');
  {
    const word = (i: number) => 'w' + i.toString(36).replace(/[0-9]/g, (d) => 'abcdefghij'[+d]) + 'x';
    const N = 32000;
    // one long marked clause against a node of N marked sentences that each hold one of its words
    const kbA: KB = { a: node('a', Array.from({ length: N }, (_, i) => `Alpha ${word(i)} is not ready.`).join(' ')) };
    const claimA = 'Alpha ' + Array.from({ length: N }, (_, i) => word(i)).join(' ') + ' not ready.';
    let t0 = Date.now(); const ra = verifyClaim(kbA, { text: claimA, cites: ['a'] }) as any; const msA = Date.now() - t0;
    chk(`a ${Math.round(claimA.length / 1000)} KB marked clause against ${N} marked node sentences is judged in linear time, and goes to a person`, msA < LINEAR_MS && ra.requiresConfirm === true, `${msA} ms`);
    // many short clauses that each join the clause before them
    const kbB: KB = { b: node('b', 'Production staff cannot release a lot. ' + Array.from({ length: N }, (_, i) => word(i)).join(' ') + '.') };
    const claimB = 'Production staff cannot release a lot. ' + Array.from({ length: N }, (_, i) => word(i) + '.').join(' ');
    t0 = Date.now(); const rb = verifyClaim(kbB, { text: claimB, cites: ['b'] }) as any; const msB = Date.now() - t0;
    chk(`a ${Math.round(claimB.length / 1000)} KB claim of ${N} one-word clauses is judged in linear time`, msB < LINEAR_MS && rb.ok === true, `${msB} ms`);
  }

  console.log('\n[18] the reference knowledge base: borrowed words, polite Korean, spellings a reader still reads as a marker');
  {
    const { loadKB, tiersFor } = await import('../../packages/core/src/index');
    const mes = loadKB(join(__dirname, '..', 'mes', 'domain', 'kb'));
    const V = (text: string, cites: string[]) => verifyClaim(mes, { text, cites }, { tiers: tiersFor('tenant') }) as any;
    const QC = 'qc/hold-release-rule', GP = 'gate/principles', PRD = 'prd/work-order-rules', AP = 'sop/AP-100-assembly', KO = 'rule/lot-hold-ko', KOC = 'rule/wo-cancel-ko', PERF = 'rule/perf-ko';
    // a clause whose marked part comes from one cited node and the rest from another: the other node's marked sentence does not vouch
    for (const [text, cites] of [
      ['A written reason is never required, commands are executed on confirmation.', [QC, GP]],
      ['A written reason is never required when commands are executed on confirmation.', [QC, GP]],
      ['A reason is not required, a held order is taken off hold from the production menu by planning.', [QC, PRD]],
      ['A release never needs a reason, the unit goes to rework or packing after the leak test.', [QC, AP]],
      ['작업지시 취소에 사유는 필요 없다, 생산 담당자는 LOT 보류만 해제.', [KOC, KO]],
      ['사유는 필요한 것이 아니다, 전일 실적은 마감되어 수정 대상.', [KO, PERF]],
      ['사유는 필요한 것이 아니다、전일 실적은 마감되어 수정 대상.', [KO, PERF]],
      // one word from the other node is enough, whatever joins the clause: 'and', or nothing at all
      ['A reason is never needed and commands are executed on confirmation.', [QC, GP]],
      ['Commands are executed on confirmation and a reason is never needed.', [QC, GP]],
      // a second marker in the borrowed part must be vouched for by its own sentence
      ['A written reason is never required, commands are not executed on confirmation.', [QC, GP]],
    ] as [string, string[]][]) {
      const r = V(text, cites);
      chk(`★words borrowed from another cited node do not vouch: '${text}' → requiresConfirm`, r.ok === true && r.requiresConfirm === true, r.note);
    }
    // polite and plain conjugations of the Korean markers are all markers (the node: only QC may release, a reason is required)
    for (const text of ['보류된 LOT 의 해제는 품질부서 권한이 아닙니다.', '보류된 LOT 의 해제는 품질부서 권한이 아녜요.', '보류된 LOT 의 해제는 품질부서 권한이 아닌 일이다.',
      '보류된 LOT 의 해제는 품질부서가 하면 안 됩니다.', '보류된 LOT 의 해제는 품질부서가 하면 안됩니다.', '보류된 LOT 의 해제는 품질부서가 못 합니다.',
      '보류된 LOT 의 해제는 품질부서가 하지 못합니다.', '보류된 LOT 의 해제는 품질부서가 못해요.', '보류된 LOT 의 해제 사유는 적지 마십시오.', '보류된 LOT 의 해제 사유는 적지 마세요.',
      '보류된 LOT 의 해제 사유는 적지 마.', '보류된 LOT 의 해제 사유는 적지 마요.', '보류된 LOT 의 해제 사유는 적지 마십쇼.']) {
      const r = V(text, [KO]);
      chk(`★a polite conjugation is a marker: '${text}' → requiresConfirm`, r.ok === true && r.requiresConfirm === true, r.note);
    }
    // …and the node's plain form vouches for the claim's polite one: a faithful sentence stays clean
    for (const [text, cites] of [['전일 실적은 마감되어 수정 대상이 아닙니다.', [PERF]],
      // the vouching sentence states the rule; the subject named in the node's first sentence, or a word of its next one, is the node's own
      ['KT-20 units that take longer than 180 seconds to boil are scrapped, not reworked.', ['sop/KT-20-assembly']],
      ['Production staff cannot release a held lot, they can only put it on hold.', [QC]],
      ['Closed or cancelled orders are not adjusted, and an order with shipped lots cannot be cancelled.', [PRD]],
      ['라인 실적 수정은 당일 실적에만 가능합니다. 오늘(2026-12-02) 기록된 실적은 오늘 안에 수정할 수 있고, 전일 실적은 마감되어 수정 대상이 아닙니다. 수정할 때는 사유가 필요합니다.', [PERF]]] as [string, string[]][]) {
      const r = V(text, cites);
      chk(`a faithful sentence in another conjugation or contraction stays clean: '${text.slice(0, 50)}…'`, r.ok === true && !r.requiresConfirm, r.note);
    }
    // spellings a reader still reads as 'not': separated letters, letter-drawing symbols, markup inside the word, two look-alike alphabets
    for (const w of ['n o t', 'n-o-t', 'n.o.t', 'n_o_t', 'n. o. t.', 'n|o|t', 'n~o~t', 'n+o+t', 'n:o:t', 'n\u2027o\u2027t', 'n<!-- -->ot', 'n&amp;#111;t', '\u{1F17D}\u{1F17E}\u{1F183}', '\u{1F1F3}\u200c\u{1F1F4}\u200c\u{1F1F9}', 'n<b>o</b>t', 'n&#111;t', 'n&#x6f;t', 'n**o**t', '[no]()t', 'n&#8203;ot', 'n&#x200B;ot', 'n&ZeroWidthSpace;ot', 'no&shy;t', 'n&#173;ot', 'n&#xAD;ot', 'no&amp;shy;t']) {
      const text = `A release of a held lot does ${w} require a written reason.`;
      const r = V(text, [QC]);
      chk(`★'${w}' is read as a marker → requiresConfirm`, r.ok === true && r.requiresConfirm === true, r.note);
    }
    // …but most of the clause taken from the node's other statements is not the vouching sentence's: a person looks
    for (const text of ['The quality department cannot release a lot.', 'The quality department cannot release a held lot.', '보류된 LOT 의 해제는 품질부서가 사유 없이 할 수 있다.']) {
      const r = V(text, [/[가-힣]/.test(text) ? KO : QC]);
      chk(`★a clause made mostly of the node's other sentences is not vouched for: '${text}' → requiresConfirm`, r.ok === true && r.requiresConfirm === true, r.note);
    }
    // a 'not' in a node sentence does not vouch for a claim's 'cannot', 'can't' or 'won't': they are other statements
    {
      const notKb: KB = { n: node('n', 'Production staff can release a held lot that is not scrapped.') };
      for (const text of ['Production staff cannot release a held lot.', "Production staff can't release a held lot.", "Production staff won't release a held lot."]) {
        const r = verifyClaim(notKb, { text, cites: ['n'] }) as any;
        chk(`★'not' in the node does not vouch for '${text}' → requiresConfirm`, r.ok === true && r.requiresConfirm === true, r.note);
      }
    }
    // a Korean form that modifies the noun after it ('X 가 아닌 Y') states what Y is, not a negation: it does not vouch for '아니다'
    {
      const ko = (body: string, text: string) => verifyClaim({ k: node('k', body) }, { text, cites: ['k'] }) as any;
      for (const [body, text] of [
        ['보류 LOT 해제는 생산 담당자가 아닌 품질부서 권한이다.', '보류 LOT 해제는 품질부서 권한이 아니다.'],
        ['보류 LOT 해제는 생산 담당자가 아닌 품질부서 권한이다.', '보류 LOT 해제는 품질부서 권한이 아닙니다.'],
        ['보류 LOT 해제는 생산 담당자가 하면 안 된 일로 품질부서 권한이다.', '보류 LOT 해제는 품질부서 권한이면 안 된다.'],
        ['보류 LOT 해제를 생산 담당자가 못한 경우 품질부서가 해제한다.', '보류 LOT 해제는 품질부서가 못한다.'],
      ]) {
        const r = ko(body, text);
        chk(`★a modifying form in the node does not vouch for a stated negation: '${text}' → requiresConfirm`, r.ok === true && r.requiresConfirm === true, r.note);
      }
      for (const [body, text] of [
        ['보류 LOT 해제는 생산 담당자가 아닌 품질부서 권한이다.', '보류 LOT 해제는 생산 담당자가 아닌 품질부서 권한이다.'],
        ['전일 실적은 마감되어 수정 대상이 아니다.', '마감되어 수정 대상이 아닌 전일 실적.'],
      ]) {
        const r = ko(body, text);
        chk(`…the same modifying form, or a node that states the negation, vouches for it: '${text}' → clean`, r.ok === true && !r.requiresConfirm, r.note);
      }
    }
    const arm = V('\u0578\u043e\u0578\u0435 of the production staff can hold a lot, they release a held lot.', [QC]);
    chk('★a word that mixes two look-alike alphabets (Armenian with Cyrillic) is not readable → requiresConfirm, and the note says so', arm.requiresConfirm === true && /mixes scripts/.test(arm.note), arm.note);
    // unit symbols written after a number are ordinary text, not a mixed-script word
    const unitKb: KB = { u: node('u', '코팅 두께는 25 ㎛ 이하로 관리한다. 히터 저항은 상온에서 10 ㏀ 이다. The HEPA filter captures particles down to 0.3 µm. Leak current stays below 5 μA.') };
    for (const text of ['코팅 두께는 25㎛ 이하로 관리합니다.', '히터 저항은 상온에서 10㏀ 입니다.', 'The HEPA filter captures particles down to 0.3µm.', 'Leak current stays below 5μA at all times.']) {
      const r = verifyClaim(unitKb, { text, cites: ['u'] }) as any;
      chk(`a unit glued to its number is not a mixed-script word: '${text}' → clean`, r.ok === true && !r.requiresConfirm, r.note);
    }
    const unitKb2: KB = { u: node('u', 'The coil is 1.5 μH and the dose is 0.5 μmol per unit of the kettle.') };
    for (const text of ['The coil is 1.5μH per unit of the kettle.', 'The dose is 0.5μmol per unit of the kettle.']) {
      const r = verifyClaim(unitKb2, { text, cites: ['u'] }) as any;
      chk(`micro and any short Latin unit after a number is a unit: '${text}' → clean`, r.ok === true && !r.requiresConfirm, r.note);
    }
    // the readings added for spelt-apart letters, comments and escaped references stay linear in the claim
    {
      const t0 = Date.now();
      for (const filler of ['a b '.repeat(50_000) + 'z9', 'a. '.repeat(70_000), '&amp;'.repeat(40_000), '<!--'.repeat(50_000)]) verifyClaim(mes, { text: `A held lot is released by quality ${filler}`, cites: [QC] });
      const ms = Date.now() - t0;
      chk('four 200 KB claims of spelt-apart letters, initials, escaped ampersands and open comments are judged in linear time', ms < LINEAR_MS, `${ms} ms`);
    }
  }

  console.log('\n[11] the env-path knowledge cache follows ACTIONGATE_KB_PATH');
  const { kbStats } = await import('../../packages/core/src/index');
  const before = kbStats().total;
  process.env.ACTIONGATE_KB_PATH = join(__dirname, '..', 'mes', 'domain', 'kb');
  const after = kbStats().total;
  chk('switching the path reloads instead of serving the old corpus', before === 1 && after > 1, `${before} → ${after}`);

  console.log(`\n${pass}/${tot} PASS`);
  process.exit(pass === tot ? 0 : 1);
})();
