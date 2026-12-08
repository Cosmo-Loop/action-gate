// Advice engine checks — non-blocking invariant + session suppression + label aggregation + promotion gate.
//  Target: packages/core/src/guard/advise.ts (imported from src — smoke pattern)
//  Background: the advice layer sits between a shadow-only guard and an enforcing one; it was skipped once and the
//  enforcing step blocked a production site on false positives. Four fixed decisions: one intervention per action
//  per session · abandoned labels are not counted · promotion needs 90% over 30 labels · persistence belongs to the adapter.
import { guard, learnFromEvents, GuardPolicy } from '../../packages/core/src/index';
import { advise, newAdviceSession, adviceKey, recordOutcome, acceptanceRate, evaluatePromotion, AdviceLabel } from '../../packages/core/src/advise/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

// an open set: 9 observed values of an ADDR field whose real domain is larger, plus a quantity QTY
const SEEN = ['A1-O42-1', 'A1-O41-2', 'A1-N17-1', 'A1-N17-2', 'A1-O25-1', 'A1-O25-2', 'A1-P11-1', 'A1-P11-2', 'A1-Q03-1'];
const P = learnFromEvents(Array.from({ length: 900 }, (_, i) => ({
  key: 'Stock.issue', fields: { ADDR: SEEN[i % 9], QTY: 100 + (i % 40) },
})));
const POLICY: GuardPolicy = { closedDomains: { 'Stock.issue.FLAG': ['Y', 'N'] } };
const G = (fields: any, policy?: GuardPolicy) => guard(P, 'Stock.issue', fields, policy);

console.log('== advice engine — non-blocking · session suppression · labels · promotion gate ==\n');

console.log('[1] ★non-blocking invariant — no advice result anywhere carries a block (enforced by the shape)');
{
  const s = newAdviceSession();
  const items = advise(G({ ADDR: 'A1-Z99-9' }), { ADDR: 'A1-Z99-9' }, s);
  chk('1 advice item (observation deviation, MEDIUM)', items.length === 1, `n=${items.length}`);
  chk('no block property on the item', items.length > 0 && !('block' in (items[0] as any)));
}

console.log('\n[2] confidence = structural mapping of the verdict source (src), not string parsing');
{
  const s = newAdviceSession();
  const items = advise(G({ ADDR: 'A1-Z99-9', FLAG: 'X' }, POLICY), { ADDR: 'A1-Z99-9', FLAG: 'X' }, s);
  const byField = Object.fromEntries(items.map((i) => [i.field, i.confidence]));
  chk("observation deviation ADDR → 'observed' (low confidence)", byField['ADDR'] === 'observed');
  chk("declaration violation FLAG → 'declared' (high confidence)", byField['FLAG'] === 'declared');
}

console.log('\n[3] non-intrusive — LOW/NONE signals produce no advice');
{
  const s = newAdviceSession();
  chk('normal values → 0 items', advise(G({ ADDR: 'A1-O42-1', QTY: 120 }), { ADDR: 'A1-O42-1', QTY: 120 }, s).length === 0);
  chk('LOW (rare but within the observed range) → 0 items', advise(G({ QTY: 139 }), { QTY: 139 }, s).length === 0);
}

console.log('\n[4] intervention budget — one per action per session');
{
  const s = newAdviceSession();
  advise(G({ ADDR: 'A1-Z11-1' }), { ADDR: 'A1-Z11-1' }, s);
  const second = advise(G({ ADDR: 'A1-Z22-2' }), { ADDR: 'A1-Z22-2' }, s);
  chk('second intervention on the same action → suppressed (budget spent)', second.length === 0);
  const s2 = newAdviceSession();
  advise(G({ ADDR: 'A1-Z11-1' }), { ADDR: 'A1-Z11-1' }, s2, { budgetPerAction: 2 });
  chk('with an injected budget of 2 the second is allowed (policy injection works)',
    advise(G({ ADDR: 'A1-Z22-2' }), { ADDR: 'A1-Z22-2' }, s2, { budgetPerAction: 2 }).length === 1);
}

console.log('\n[5] no re-intervention on the same (field, value) — even with budget left, the same value is not asked again');
{
  const s = newAdviceSession();
  advise(G({ ADDR: 'A1-Z33-3' }), { ADDR: 'A1-Z33-3' }, s, { budgetPerAction: 9 });
  chk('same value resubmitted → 0 items', advise(G({ ADDR: 'A1-Z33-3' }), { ADDR: 'A1-Z33-3' }, s, { budgetPerAction: 9 }).length === 0);
  chk('a different value is advised (suppression is per value)', advise(G({ ADDR: 'A1-Z44-4' }), { ADDR: 'A1-Z44-4' }, s, { budgetPerAction: 9 }).length === 1);
}

console.log('\n[6] persistent dismiss — dismissals the adapter loaded and injected stay silent in a new session');
{
  const k = adviceKey('Stock.issue', 'ADDR', 'A1-Z55-5');
  const s = newAdviceSession([k]);
  chk('stored dismissed value → 0 items', advise(G({ ADDR: 'A1-Z55-5' }), { ADDR: 'A1-Z55-5' }, s).length === 0);
  const s2 = newAdviceSession();
  recordOutcome(s2, { key: 'Stock.issue', field: 'ADDR', value: 'A1-Z66-6', outcome: 'dismissed' });
  chk('recordOutcome(dismissed) takes effect immediately', advise(G({ ADDR: 'A1-Z66-6' }), { ADDR: 'A1-Z66-6' }, s2).length === 0);
}
{
  // a value or field that contains the former separator character must not alias another (action, field, value)
  chk('★adviceKey is injective (NUL inside a part does not collide)', adviceKey('A', 'b', 'c\u0000d') !== adviceKey('A', 'b\u0000c', 'd'));
  const s3 = newAdviceSession([adviceKey('Stock.issue', 'ADDR\u0000A1', 'Z77-7')]);
  chk('a dismissal of another (field, value) pair does not silence this one', advise(G({ ADDR: 'A1\u0000Z77-7' }), { ADDR: 'A1\u0000Z77-7' }, s3).length === 1);
}

console.log('\n[7] acceptance rate — abandoned is excluded from the denominator');
{
  const L = (o: any): AdviceLabel => ({ key: 'K', field: 'F', value: 'v', outcome: o });
  const r = acceptanceRate([L('accepted'), L('accepted'), L('dismissed'), L('abandoned')]);
  chk('n=3 (abandoned excluded) · rate=2/3', r.n === 3 && Math.abs(r.rate - 2 / 3) < 1e-9 && r.abandoned === 1);
}

console.log('\n[8] promotion gate — 90% and 30 labels from at least two people, fixed up front (no after-the-fact rationalisation)');
{
  // labels carry who answered: the gate counts distinct people, so the fixture spreads them over three users
  const mk = (a: number, d: number, ab = 0): AdviceLabel[] => [
    ...Array.from({ length: a }, (_, i) => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const, user: `u${i % 3}` })),
    ...Array.from({ length: d }, (_, i) => ({ key: 'K', field: 'F', value: 'v', outcome: 'dismissed' as const, user: `u${i % 3}` })),
    ...Array.from({ length: ab }, (_, i) => ({ key: 'K', field: 'F', value: 'v', outcome: 'abandoned' as const, user: `u${i % 3}` })),
  ];
  chk('28/30 (93%) → eligible', evaluatePromotion(mk(28, 2)).eligible === true);
  chk('26/30 (87%) → not eligible (precision threshold)', evaluatePromotion(mk(26, 4)).eligible === false);
  chk('9/9 (100%, n<30) → not eligible (sample threshold)', evaluatePromotion(mk(9, 0)).eligible === false);
  chk('mixing in 40 abandoned still uses the effective sample (n<30 → not eligible)', evaluatePromotion(mk(9, 0, 40)).eligible === false);
  const solo = Array.from({ length: 40 }, () => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const, user: 'u1' }));
  chk('★40/40 accepted by ONE person → not eligible (one actor cannot promote alone)', evaluatePromotion(solo).eligible === false && evaluatePromotion(solo).users === 1);
  const anon = Array.from({ length: 40 }, () => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const }));
  chk('★40/40 anonymous labels count as one person → not eligible', evaluatePromotion(anon).eligible === false);
  const namedPlusAnon = [...Array.from({ length: 29 }, () => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const, user: 'alice' })),
    { key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const }];
  const npa = evaluatePromotion(namedPlusAnon);
  chk('★one named person + one anonymous label → still one person, not eligible (anonymous is not a second actor)', npa.eligible === false && npa.users === 1 && npa.n === 30, JSON.stringify(npa));
  const emptyUser = Array.from({ length: 30 }, (_, i) => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const, user: i ? 'alice' : '' }));
  chk("an empty user '' is anonymous too", evaluatePromotion(emptyUser).users === 1);
  const spellings = Array.from({ length: 40 }, (_, i) => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const, user: ['alice', 'Alice', ' alice ', 'ａｌｉｃｅ', '   ', 7 as any][i % 6] }));
  const sp = evaluatePromotion(spellings);
  chk('★one person under several spellings (case, blanks, full-width) plus blank and non-string names is one person → not eligible', sp.eligible === false && sp.users === 1, JSON.stringify(sp));
  chk('minDistinctUsers cannot be lowered below two', evaluatePromotion(solo, { minDistinctUsers: 1 }).eligible === false);
  const mixed = [...mk(30, 0), ...Array.from({ length: 30 }, (_, i) => ({ key: 'K', field: 'G', value: 'v', outcome: 'accepted' as const, user: `u${i % 3}` }))];
  let threw = false; try { evaluatePromotion(mixed); } catch { threw = true; }
  chk('★labels of two fields in one call without a filter → rejected loudly', threw);
  chk('the same labels filtered to one field → evaluated for that field only', evaluatePromotion(mixed, { key: 'K', field: 'G' }).eligible === true);
}

console.log('\n[9] ★one dismiss after promotion = automatic demotion — keeping a block in the face of false-positive evidence was the mistake');
{
  const labels: AdviceLabel[] = [
    ...Array.from({ length: 30 }, (_, i) => ({ key: 'K', field: 'F', value: 'v', outcome: 'accepted' as const, user: `u${i % 3}` })),
    { key: 'K', field: 'F', value: 'v2', outcome: 'dismissed' as const, user: 'u9' },
  ];
  const r = evaluatePromotion(labels);
  chk('promotion reached at 30/100%, then a dismiss → eligible=false', r.eligible === false && r.demotedAt === 30, JSON.stringify(r));
  chk('demoted even though the ratio (30/31=96.8%) is still above 90% (does not wait for a recomputed ratio)', r.eligible === false);
}

console.log('\n[10] ★the budget never silences a declared violation or a HIGH signal');
{
  const s = newAdviceSession();
  const first = advise(G({ ADDR: 'A1-Z77-7' }), { ADDR: 'A1-Z77-7' }, s);
  chk('a harmless observed MEDIUM spends the budget', first.length === 1 && first[0].confidence === 'observed');
  const f2 = { FLAG: 'X', QTY: 99999, ADDR: 'A1-Z88-8' };
  const second = advise(G(f2, POLICY), f2, s);
  const by = Object.fromEntries(second.map((i) => [i.field, i.level + '/' + i.confidence]));
  chk('declared violation still advised after the budget is spent', by['FLAG'] === 'HIGH/declared', JSON.stringify(by));
  chk('observed HIGH (10× quantity) still advised after the budget is spent', by['QTY'] === 'HIGH/observed');
  chk('another observed MEDIUM is still suppressed by the budget', !('ADDR' in by));
  chk('the same declared (field, value) is not asked twice', advise(G({ FLAG: 'X' }, POLICY), { FLAG: 'X' }, s).length === 0);
  const sp = newAdviceSession();
  const med = (value: string) => ({ key: '__proto__', reasons: [{ field: 'f', levelNum: 2, level: 'MEDIUM', msg: 'm', src: 'observed' as const, value }] });
  advise(med('1'), {}, sp);
  chk('an action named __proto__ spends its budget like any other', advise(med('2'), {}, sp).length === 0);
}

console.log('\n[11] the edges of the rules');
{
  const lab = (o: AdviceLabel['outcome'], u: string, v = 'v'): AdviceLabel => ({ key: 'K', field: 'f', value: v, outcome: o, user: u });
  const dismissThenOne = evaluatePromotion([lab('dismissed', 'B'), ...Array.from({ length: 40 }, () => lab('accepted', 'A'))]);
  chk('★the people behind a promotion are those who accepted: one dismissal by B does not make A\'s 40 acceptances two people', dismissThenOne.eligible === false && dismissThenOne.users === 1, JSON.stringify(dismissThenOne));
  const exact = [...Array.from({ length: 3 }, () => lab('dismissed', 'C')), ...Array.from({ length: 27 }, (_, i) => lab('accepted', i % 2 ? 'A' : 'B'))];
  chk('exactly 90 % (27/30) is eligible', evaluatePromotion(exact).eligible === true);
  chk('★adviceKey cannot be made to collide with a separator inside a part', adviceKey('A', 'b', 'c|d') !== adviceKey('A', 'b|c', 'd') && adviceKey('A', 'b', 'c') === JSON.stringify(['A', 'b', 'c']));
  const s = newAdviceSession();
  recordOutcome(s, lab('accepted', 'A', 'X'));
  const med = (field: string, value: string, src: 'observed' | 'declared') => ({ key: 'K', reasons: [{ field, levelNum: 2, level: 'MEDIUM', msg: 'm', src, value }] });
  chk('an acceptance ("it was a typo") does not silence the value', advise(med('f', 'X', 'observed'), {}, s).length === 1);
  const pn = learnFromEvents(Array.from({ length: 30 }, (_, i) => ({ key: 'K', fields: { items: [{ bin: 'B' + (i % 3) }] } })));
  const gn = guard(pn, 'K', { items: [{ bin: 'ZZ' }] });
  chk('★a stored dismissal of a nested value (items[].bin) silences it: the advice carries the judged value, not the top-level field', advise(gn, { items: [{ bin: 'ZZ' }] }, newAdviceSession([adviceKey('K', 'items[].bin', 'ZZ')])).length === 0);
  const sb = newAdviceSession();
  advise(med('a', '1', 'observed'), {}, sb);
  chk('a declared reason is advised after the budget is spent, at any level', advise(med('f', 'X', 'declared'), {}, sb).length === 1);
}

{
  console.log('\n[entry] advice is an entry of its own');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const adviseEntry = require('../../packages/core/src/advise/index'); const rootEntry = require('../../packages/core/src/index');
  const names = Object.keys(adviseEntry).sort().join(',');
  chk('the advise entry exports the advice functions and nothing else', names === 'acceptanceRate,adviceKey,advise,applyLabelsToEvents,evaluatePromotion,newAdviceSession,recordOutcome', names);
  chk('the package root exports none of them — and the guard they sit on stays there', Object.keys(adviseEntry).every((n) => !(n in rootEntry)) && typeof rootEntry.guard === 'function' && typeof rootEntry.makeInputGuard === 'function');
}

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
