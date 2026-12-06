// Input guard canonical checks — open-set false positives never block + detection preserved.
//  Target: packages/core/src/guard/fatfinger.ts (imported from src — smoke pattern)
//  Background: this engine was once switched to enforce on a host's write path and blocked a production site the
//        next day. The old rule `prof.distinct <= 10 ? HIGH : MEDIUM` judged a legitimate new warehouse address a typo.
//  Properties this suite protects:
//    ① observation alone never yields HIGH (a block)       ← a legitimate new value can never be blocked
//    ② a declaration (closedDomains) does block            ← detection preserved (the feature is not dead)
//    ③ quantity fat-finger detection works as before       ← no regression on the original purpose
import { guard, learnFromEvents, GuardPolicy, GuardEvent } from '../../packages/core/src/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

// an open set: 986 ADDR observations show only 9 distinct values of a field whose real domain is larger.
const ADDR_SEEN = ['A1-O42-1', 'A1-O41-2', 'A1-N17-1', 'A1-N17-2', 'A1-O25-1', 'A1-O25-2', 'A1-P11-1', 'A1-P11-2', 'A1-Q03-1'];
const giEvents: GuardEvent[] = [];
for (let i = 0; i < 986; i++) {
  giEvents.push({
    key: 'Stock.issue',
    fields: { ADDR: ADDR_SEEN[i % ADDR_SEEN.length], ORDNO: 20260800000000 + i, QTY: 100 + (i % 40) },
  });
}
const P = learnFromEvents(giEvents);
const blocked = (g: any) => g.level === 'HIGH'; // same condition an enforcing input guard blocks on

console.log('== input guard — open-set false positives never block + detection preserved ==\n');

console.log('[1] a legitimate new warehouse address (10th value of an open set). The old rule blocked it as HIGH');
const inc = guard(P, 'Stock.issue', { ADDR: 'A1-O42-2', ORDNO: 20260805001021, QTY: 120 });
chk('an unseen categorical value is not HIGH → not blocked', !blocked(inc), `level=${inc.level}`);
chk('the suspicion itself is kept (MEDIUM, for shadow logging)', inc.level === 'MEDIUM', inc.top?.msg || '');

console.log('\n[2] ★a bigger sample gives the same conclusion — the point the earlier safety net (n>=200 && n/distinct>=20) failed to catch');
chk('986 events / 9 values = 110 sailed past the suppression net; now it does not block', inc.reasons.every((r: any) => r.level !== 'HIGH'));
const huge = learnFromEvents(Array.from({ length: 5000 }, (_, i) => ({ key: 'K', fields: { A: ADDR_SEEN[i % 9] } })));
chk('even at 5000 events / 9 values an unseen value is still MEDIUM (observation cannot prove completeness)',
  guard(huge, 'K', { A: '신규값' }).level === 'MEDIUM');

console.log('\n[3] ★detection preserved — a truly closed set blocks once it is "declared" (membership check, not inference)');
const policy: GuardPolicy = { closedDomains: { 'Stock.issue.FLAG': ['Y', 'N'] }, identifierFields: ['Stock.issue.ORDNO'] };
chk('violation of the declared allowed values → HIGH (block)', blocked(guard(P, 'Stock.issue', { FLAG: 'X' }, policy)));
chk('a declared allowed value passes → NONE', guard(P, 'Stock.issue', { FLAG: 'Y' }, policy).level === 'NONE');
chk('★a declaration judges without observations (HIGH even on an empty profile with zero history)',
  blocked(guard({}, 'Stock.issue', { FLAG: 'X' }, policy)));

console.log('\n[4] ★original purpose intact — quantity fat-fingers are still caught');
const qty = learnFromEvents(Array.from({ length: 30 }, () => ({ key: 'Rx.prescribe', fields: { qty: 2 } })));
chk('usual qty≈2 → qty=9999 stays HIGH', blocked(guard(qty, 'Rx.prescribe', { qty: 9999 })));
chk('normal qty=3 is not blocked', !blocked(guard(qty, 'Rx.prescribe', { qty: 3 })));

console.log('\n[5] monotonically increasing identifiers — removes the daily "exceeds observed max" permanent alarm');
chk('a declared (identifierFields) ORDNO is NONE even for a future value',
  guard(P, 'Stock.issue', { ORDNO: 20260899999999 }, policy).level === 'NONE');
chk('undeclared, a next order number just above the observed range is not HIGH (ratio < 2)',
  guard(P, 'Stock.issue', { ORDNO: 20260899999999 }).level !== 'HIGH');

console.log('\n[6] ★consumer traceability — core-side fix for "the screen did not point at the culprit"');
const mixed = guard(P, 'Stock.issue', { ORDNO: 20260899999999, QTY: 99999, FLAG: 'X' }, policy);
chk('reasons[0] = the deciding reason (highest severity) — not field order', mixed.reasons[0].level === mixed.level);
chk('top provides the deciding reason directly', mixed.top !== null && mixed.top.level === mixed.level, `top=${mixed.top?.field}`);

console.log('\n[7] ★property — without an injected policy, HIGH is structurally impossible on a categorical field');
const probes = ['', ' ', '신규', 'O25', 'A1-Z99-9', 'null', '9999999'];
chk('0 HIGH across arbitrary unseen values',
  probes.every((v) => guard(P, 'Stock.issue', { ADDR: v }).level !== 'HIGH'));

console.log('\n[8] all-unique free text demotion — core feedback from live advice noise');
{
  // free-text shape: 900 name values all distinct + a categorical kind (3 values) side by side
  const free = learnFromEvents(Array.from({ length: 900 }, (_, i) => ({
    key: 'Perm.create', fields: { name: `권한 ${i}`, kind: ['action', 'menu', 'button'][i % 3] },
  })));
  const g = guard(free, 'Perm.create', { name: '완전히 새 이름', kind: 'ghost' });
  const by = Object.fromEntries(g.reasons.map((r) => [r.field, r.level]));
  chk('unseen value of an all-unique free-text field (name) → demoted to LOW (advice noise removed)', by['name'] === 'LOW', JSON.stringify(by));
  chk('unseen value of a low-cardinality categorical field (kind) → stays MEDIUM (detection preserved)', by['kind'] === 'MEDIUM');
  const small = learnFromEvents(Array.from({ length: 10 }, (_, i) => ({ key: 'K', fields: { f: `v${i}` } })));
  chk('small sample (n<20), all unique → no demotion, MEDIUM (conservative)', guard(small, 'K', { f: 'new' }).level === 'MEDIUM');
  const codes = learnFromEvents(Array.from({ length: 40 }, (_, i) => ({ key: 'K', fields: { code: `c${i % 30}` } })));
  chk('a code field with 30 values over 40 observations (75 % distinct) is not "nearly all unique": a new code stays MEDIUM', guard(codes, 'K', { code: 'new' }).level === 'MEDIUM');
  chk('identifier declaration applies to categorical fields too — unseen string code → NONE',
    guard(free, 'Perm.create', { name: 'X' }, { identifierFields: ['Perm.create.name'] }).reasons.length === 0);
}

{
  console.log('\n[surface] what the guard hands out');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const rootEntry = require('../../packages/core/src/index');
  chk('LEVELS is frozen: no code in the process can redefine what HIGH means', Object.isFrozen(rootEntry.LEVELS) && rootEntry.LEVELS.HIGH === 3 && rootEntry.LEVELS.NONE === 0);
  chk('a clean input has no deciding reason: top is null and reasons is empty', (() => { const g = guard(learnFromEvents([{ key: 'K', fields: { qty: 5 } }]), 'K', { qty: 5 }); return g.top === null && g.reasons.length === 0 && g.level === 'NONE'; })());
  chk('the root exports the verdict functions and the two learning rules; the histogram helpers behind them are not part of the surface',
    ['guard', 'scoreField', 'learnFromEvents', 'learnFromHistory', 'flattenEvents', 'makeInputGuard', 'loadProfiles', 'invalidateGuard'].every((n) => typeof rootEntry[n] === 'function')
    && !('learnNumeric' in rootEntry) && !('learnCategorical' in rootEntry) && !('toNumber' in rootEntry));
  const prof = learnFromEvents(Array.from({ length: 30 }, (_, i) => ({ key: 'K', fields: { qty: 10 + i } })));
  chk('scoreField scores one value against one profile (the rule behind guard): 10× beyond everything seen is HIGH from observation', (() => { const v = rootEntry.scoreField(prof.K.qty, 5000); return v.level === rootEntry.LEVELS.HIGH && v.src === 'observed'; })());
}

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
