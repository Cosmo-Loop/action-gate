// Hangul-aware overlap threshold for the claim gate.
//  Target: the token filter in verifyClaim (packages/core/src/knowledge/gate.ts), imported from src (smoke pattern).
//  Background: the old rule (len ≥ 3 for every script) dropped every two-character Korean content word
//        ('재고','조정','권한','공장'), so a pure-Korean claim was rejected as MISMATCH with zero overlap, or the
//        verdict depended on English tokens alone. New rule: Hangul ≥ 2, pure ASCII still ≥ 3.
//  Fixtures are Korean on purpose — that is the behaviour under test.
import { verifyClaim, tokenize, KB, KbNode } from '../../packages/core/src/index';

function node(id: string, body: string): KbNode {
  return {
    id, title: id, status: 'verified', source: 'test', type: 'tech', tier: 'framework', body,
    tokens: new Set([...tokenize(id), ...tokenize(body)]),
  };
}

const kb: KB = {
  'scope-rule': node('scope-rule', '재고 조정 권한은 PLANT 스코프로 제한되며 사용자는 배정된 공장에서만 재고를 조정할 수 있다'),
};

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const H = (text: string) => verifyClaim(kb, { text, cites: ['scope-rule'] }) as any;

console.log('== Hangul-aware overlap threshold ==\n');

console.log('[1] ★pure-Korean claim of two-character content words — the old rule had 0 judged tokens and rejected it as MISMATCH');
const pure = H('재고 조정 권한 공장 제한');
chk('two-character Hangul tokens count as overlap → GROUNDED', pure.ok === true && pure.code === 'GROUNDED', pure.msg);

console.log('\n[2] no regression — a mixed claim (with long English tokens) is GROUNDED as before');
const mixed = H('재고 조정 권한은 PLANT 스코프로 제한된다');
chk('still GROUNDED', mixed.ok === true && mixed.code === 'GROUNDED');

console.log('\n[3] boundary kept — padding with many unrelated Korean words is rejected by the ratio gate');
const pad = H('재고 조정 무관 어휘 나열 검증 문장 예시 목록 계획 항목 내용 자료');
chk('the Hangul denominator is in effect → MISMATCH', pad.ok === false && pad.code === 'MISMATCH', pad.msg);

console.log('\n[4] two-character pure-ASCII noise is still excluded (≥ 3 kept)');
const ascii = H('sp db ok');
chk('0 judged tokens → MISMATCH (zero overlap)', ascii.ok === false && ascii.code === 'MISMATCH', ascii.msg);

console.log('\n[5] coexists with the negation guard — a pure-Korean inverted claim now reaches the gate and is escalated to requiresConfirm');
const inv = H('재고 조정 권한 공장 제한 없음');
chk('GROUNDED + suspectInversion (negation introduced)', inv.ok === true && inv.suspectInversion === true && inv.requiresConfirm === true, inv.note);

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
