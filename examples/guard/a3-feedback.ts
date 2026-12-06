// Labels → learning feedback checks — dismissed absorbed · accepted excluded · abandoned ignored · declarations untouchable.
//  Target: applyLabelsToEvents in packages/core/src/guard/advise.ts (imported from src — smoke pattern)
//  Background: the real value of the advice layer is as a label collector. This suite measures the closed loop in
//  which those labels actually correct the guard's learning. Principle: feedback touches the observed series only —
//  declared (HIGH) verdicts are never lowered by labels.
import { guard, learnFromEvents, GuardPolicy, GuardEvent, LEVELS } from '../../packages/core/src/index';
import { applyLabelsToEvents, AdviceLabel } from '../../packages/core/src/advise/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const L = (key: string, field: string, value: string, outcome: AdviceLabel['outcome']): AdviceLabel => ({ key, field, value, outcome });

// an open set: 9 observed values of an ADDR field whose real domain is larger — a new address 'A1-Z99-9' draws MEDIUM advice
const SEEN = ['A1-O42-1', 'A1-O41-2', 'A1-N17-1', 'A1-N17-2', 'A1-O25-1', 'A1-O25-2', 'A1-P11-1', 'A1-P11-2', 'A1-Q03-1'];
const EVENTS: GuardEvent[] = Array.from({ length: 900 }, (_, i) => ({
  key: 'Stock.issue', fields: { ADDR: SEEN[i % 9], QTY: 100 + (i % 40) },
}));

console.log('== labels → learning feedback — absorb · exclude · ignore · declarations untouchable ==\n');

console.log('[1] dismissed absorbed — "this value is normal" evidence makes the advice vanish for every user at the next learning');
{
  const before = guard(learnFromEvents(EVENTS), 'Stock.issue', { ADDR: 'A1-Z99-9' });
  chk('before feedback: new address → MEDIUM (observation deviation)', before.levelNum === LEVELS.MEDIUM);
  const P2 = learnFromEvents(applyLabelsToEvents(EVENTS, [L('Stock.issue', 'ADDR', 'A1-Z99-9', 'dismissed')]));
  const after = guard(P2, 'Stock.issue', { ADDR: 'A1-Z99-9' });
  chk('after feedback: same value → NONE (absorbed into the domain = advice gone)', after.levelNum === LEVELS.NONE, after.top?.msg ?? '');
  chk('another new value is still MEDIUM (absorption is per value — never beyond the evidence)',
    guard(P2, 'Stock.issue', { ADDR: 'A1-Y88-8' }).levelNum === LEVELS.MEDIUM);
}

console.log('\n[2] accepted excluded — removes the pollution where a typo stays in the sample posing as a normal value');
{
  const polluted = [...EVENTS, { key: 'Stock.issue', fields: { ADDR: 'A1-OO42-1' } }]; // a typo that executed and landed in the audit
  chk('polluted learning: the typo is in the sample, so NONE (masked)', guard(learnFromEvents(polluted), 'Stock.issue', { ADDR: 'A1-OO42-1' }).levelNum === LEVELS.NONE);
  const cleaned = learnFromEvents(applyLabelsToEvents(polluted, [L('Stock.issue', 'ADDR', 'A1-OO42-1', 'accepted')]));
  chk('after accepted feedback: typo → MEDIUM restored (pollution removed)', guard(cleaned, 'Stock.issue', { ADDR: 'A1-OO42-1' }).levelNum === LEVELS.MEDIUM);
  chk('other fields of the same event are preserved (removal is per field)', (cleaned['Stock.issue'] as any).QTY?.n === 900);
}

console.log('\n[3] abandoned ignored — no effect on feedback');
{
  const P2 = learnFromEvents(applyLabelsToEvents(EVENTS, [L('Stock.issue', 'ADDR', 'A1-Z99-9', 'abandoned')]));
  chk('abandoned alone does not absorb → stays MEDIUM', guard(P2, 'Stock.issue', { ADDR: 'A1-Z99-9' }).levelNum === LEVELS.MEDIUM);
}

console.log('\n[4] conflicting labels = the chronologically last wins (reuses the labels-in-order contract)');
{
  const acc = L('Stock.issue', 'ADDR', 'A1-Z99-9', 'accepted'), dis = L('Stock.issue', 'ADDR', 'A1-Z99-9', 'dismissed');
  const p1 = learnFromEvents(applyLabelsToEvents(EVENTS, [acc, dis]));
  chk('accepted → dismissed (last) = absorbed', guard(p1, 'Stock.issue', { ADDR: 'A1-Z99-9' }).levelNum === LEVELS.NONE);
  const p2 = learnFromEvents(applyLabelsToEvents(EVENTS, [dis, acc]));
  chk('dismissed → accepted (last) = not absorbed', guard(p2, 'Stock.issue', { ADDR: 'A1-Z99-9' }).levelNum === LEVELS.MEDIUM);
}

console.log('\n[5] ★declarations untouchable — even dismissed evidence does not lower a closedDomains HIGH (declarations are the human\'s)');
{
  const POLICY: GuardPolicy = { closedDomains: { 'Stock.issue.FLAG': ['Y', 'N'] } };
  const evs = [...EVENTS.map((e) => ({ key: e.key, fields: { ...e.fields, FLAG: 'Y' } }))];
  const P2 = learnFromEvents(applyLabelsToEvents(evs, [L('Stock.issue', 'FLAG', 'X', 'dismissed')]));
  const g = guard(P2, 'Stock.issue', { FLAG: 'X' }, POLICY);
  chk('declared violation X → still HIGH after label feedback (no automatic rewrite of declarations)', g.levelNum === LEVELS.HIGH && g.top?.src === 'declared', g.top?.msg ?? '');
}

console.log('\n[6] numeric field feedback — a dismissed large value extends the observed anchor, once two people say so');
{
  chk('before feedback: QTY 9999 → HIGH-level signal (71× the observed max of 139)', guard(learnFromEvents(EVENTS), 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  const one = learnFromEvents(applyLabelsToEvents(EVENTS, [{ ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'a' }]));
  chk('★ONE person\'s dismissal does not move the numeric anchor (no single-click unblock for everyone)', guard(one, 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  const same = learnFromEvents(applyLabelsToEvents(EVENTS, [{ ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'a' }, { ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'a' }]));
  chk('the same person twice is still one person', guard(same, 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  const namedAnon = learnFromEvents(applyLabelsToEvents(EVENTS, [{ ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'a' }, L('Stock.issue', 'QTY', '9999', 'dismissed')]));
  chk('★one named person + one anonymous dismissal → the anchor does not move (anonymous is not a second person)', guard(namedAnon, 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  const allAnon = learnFromEvents(applyLabelsToEvents(EVENTS, [L('Stock.issue', 'QTY', '9999', 'dismissed'), L('Stock.issue', 'QTY', '9999', 'dismissed')], { numericQuorum: 1 }));
  chk('anonymous-only labels never reach a numeric quorum, even a quorum of 1 (fail closed)', guard(allAnon, 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  const accOne = learnFromEvents(applyLabelsToEvents(EVENTS, [{ ...L('Stock.issue', 'QTY', '139', 'accepted'), user: 'a' }]));
  chk('★ONE person\'s "typo" on a legitimate numeric value does not remove it from the sample', (accOne['Stock.issue'] as any).QTY.max === 139);
  const P2 = learnFromEvents(applyLabelsToEvents(EVENTS, [{ ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'a' }, { ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'b' }]));
  const after = guard(P2, 'Stock.issue', { QTY: 9999 });
  chk('after feedback: 9999 is demoted to within the observed range (not HIGH)', after.levelNum < LEVELS.MEDIUM, `level=${after.level}`);
  chk('detection preserved: a bigger typo (99999) is still a signal', guard(P2, 'Stock.issue', { QTY: 99999 }).levelNum >= LEVELS.MEDIUM);
}

console.log('\n[6b] ★labels never change a field\'s kind — one person\'s labels can only reduce advice');
{
  const H: GuardEvent[] = Array.from({ length: 100 }, (_, k) => ({ key: 'Wo.adjustQty', fields: { qty: 300 + k * 10 } }));
  const nonNumbers = (n: number, user?: string): AdviceLabel[] => Array.from({ length: n }, (_, i) => ({ ...L('Wo.adjustQty', 'qty', `n/a-${i}`, 'dismissed'), ...(user ? { user } : {}) }));
  for (const [what, labels] of [['one named person', nonNumbers(50, 'mallory')], ['anonymous labels', nonNumbers(50)], ['grouped numbers no reader parses ("1,000,000")', Array.from({ length: 50 }, (_, i) => ({ ...L('Wo.adjustQty', 'qty', `1,000,${String(i).padStart(3, '0')}`, 'dismissed'), user: 'mallory' }))]] as const) {
    const p = learnFromEvents(applyLabelsToEvents(H, labels as AdviceLabel[]));
    chk(`★50 dismissed non-numbers on a numeric field (${what}) → the field stays numeric, 5,000,000 stays HIGH`,
      (p['Wo.adjustQty'] as any).qty.kind === 'numeric' && guard(p, 'Wo.adjustQty', { qty: 5_000_000 }).levelNum === LEVELS.HIGH, (p['Wo.adjustQty'] as any).qty.kind);
  }
  const quorumText = learnFromEvents(applyLabelsToEvents(H, [...nonNumbers(50, 'a'), ...nonNumbers(50, 'b')]));
  chk('★… even with two people behind each label: a non-number never joins a numeric field', (quorumText['Wo.adjustQty'] as any).qty.kind === 'numeric' && (quorumText['Wo.adjustQty'] as any).qty.n === 100);
  const hidden = applyLabelsToEvents([...H, { key: 'Wo.adjustQty', fields: { qty: 'n/a' } }], [{ ...L('Wo.adjustQty', 'qty', 'n/a', 'accepted'), user: 'a' }]);
  chk('★a label on a numeric field needs the quorum whatever its value looks like (one person\'s "typo" on a text value is not applied)', hidden.some((e) => e.fields.qty === 'n/a'));
  const few = applyLabelsToEvents(H, [...nonNumbers(3, 'a'), ...nonNumbers(3, 'b')]);
  chk('★a dismissed non-number is never added to a numeric field, even below the count that would flip it', few.length === 100 && few.every((e) => typeof e.fields.qty === 'number'), `events=${few.length}`);
  const mixed: GuardEvent[] = [...Array.from({ length: 92 }, (_, i) => ({ key: 'K', fields: { code: 10 + i } })), ...Array.from({ length: 8 }, (_, i) => ({ key: 'K', fields: { code: `X${i}` } }))];
  const removeNums = ['u1', 'u2'].flatMap((user) => Array.from({ length: 25 }, (_, i) => ({ ...L('K', 'code', String(10 + i), 'accepted'), user })));
  chk('★even a quorum cannot flip a numeric field to categorical by removing numbers', (learnFromEvents(applyLabelsToEvents(mixed, removeNums)).K as any).code.kind === 'numeric');
  const cat: GuardEvent[] = [...Array.from({ length: 85 }, (_, i) => ({ key: 'K', fields: { code: 10 + (i % 7) } })), ...Array.from({ length: 15 }, (_, i) => ({ key: 'K', fields: { code: `X${i % 3}` } }))];
  const toNumeric = (learnFromEvents(applyLabelsToEvents(cat, ['X0', 'X1', 'X2'].flatMap((v) => ['u1', 'u2'].map((user) => ({ ...L('K', 'code', v, 'accepted'), user }))))).K as any).code;
  chk('… nor a categorical field to numeric', toNumeric.kind === 'categorical', toNumeric.kind);
  const gone = learnFromEvents(applyLabelsToEvents(Array.from({ length: 30 }, () => ({ key: 'K', fields: { qty: 5 } })), ['u1', 'u2'].map((user) => ({ ...L('K', 'qty', '5', 'accepted'), user }))));
  chk('labels cannot remove a numeric field\'s profile', (gone.K as any)?.qty?.kind === 'numeric');
  const flip = learnFromEvents(applyLabelsToEvents(EVENTS, [{ ...L('Stock.issue', 'QTY', '9999', 'accepted'), user: 'u1' }, { ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: 'u2' }]));
  chk('★an opposite label starts a new count: one acceptance then one dismissal by another person is one person behind the dismissal', guard(flip, 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  // A quorum that is not a positive integer is refused: NaN, a string or an object compared against a count is always false,
  //  which would apply a numeric label with no person behind it
  const quorumRefused = (q: unknown) => { try { applyLabelsToEvents(EVENTS, [L('Stock.issue', 'QTY', '9999', 'dismissed')], { numericQuorum: q as any }); return false; } catch (e) { return e instanceof TypeError && /numericQuorum/.test((e as Error).message); } };
  chk('★numericQuorum 0, -5, NaN, 2.5, Infinity, "2", "two", {} and null → TypeError, never "no quorum"', [0, -5, NaN, 2.5, Infinity, '2', 'two', {}, null].every(quorumRefused));
  const one = learnFromEvents(applyLabelsToEvents(EVENTS, [L('Stock.issue', 'QTY', '9999', 'dismissed')], { numericQuorum: 1 }));
  chk('a numericQuorum of 1: one anonymous dismissal still does not move the anchor (anonymous is nobody)', guard(one, 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  // People are counted by name: one person's spellings are one person, and a blank or non-string name is nobody
  const by = (...users: unknown[]) => learnFromEvents(applyLabelsToEvents(EVENTS, users.map((user) => ({ ...L('Stock.issue', 'QTY', '9999', 'dismissed'), user: user as any }))));
  for (const [label, users] of [['"mallory" and "mallory " (trailing blank)', ['mallory', 'mallory ']], ['"mallory" and "Mallory"', ['mallory', 'Mallory']],
    ['"mallory" and full-width "ｍａｌｌｏｒｙ"', ['mallory', 'ｍａｌｌｏｒｙ']], ['"mallory" and " " (blank)', ['mallory', ' ']], ['"mallory" and 0', ['mallory', 0]],
    ['"mallory" and false', ['mallory', false]], ['"mallory" and an object', ['mallory', { id: 'x' }]],
    ['"mallory" and "mallory" + zero-width space', ['mallory', 'mallory\u200B']], ['"mallory" and "mal" + soft hyphen + "lory"', ['mallory', 'mal\u00ADlory']]] as [string, unknown[]][]) {
    chk(`★a dismissal by ${label} is one person: the 10× anchor does not move (HIGH stays)`, guard(by(...users), 'Stock.issue', { QTY: 9999 }).levelNum === LEVELS.HIGH);
  }
  chk('two different people still move it', guard(by('mallory', 'trent'), 'Stock.issue', { QTY: 9999 }).levelNum < LEVELS.HIGH);
}

console.log('\n[7] pure function — the original events are untouched (copy-on-write)');
{
  const evs: GuardEvent[] = [{ key: 'K', fields: { A: 'bad', B: 'keep' } }];
  const out = applyLabelsToEvents(evs, [L('K', 'A', 'bad', 'accepted')]);
  chk('original fields intact', evs[0].fields.A === 'bad' && evs[0].fields.B === 'keep');
  chk('field removed only in the result · other fields kept', !('A' in out[0].fields) && out[0].fields.B === 'keep');
  chk('zero labels = identity (same reference)', applyLabelsToEvents(evs, [])[0] === evs[0]);
}

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
