// The guard's learning loop over the audit history — loadProfiles / learnFromHistory / makeInputGuard without a database.
//  Target: packages/core/src/guard/guard.ts + fatfinger.ts (imported from src — smoke pattern).
//  Properties this suite protects:
//    ① the baseline keeps learning after the guard is switched on: a flagged execution is admitted field by field,
//       so an always-new field (an order number) does not freeze every other field's profile
//    ② an isolated numeric outlier that was executed (shadow mode) never joins the baseline, and a non-number never
//       flips a numeric field; steady growth through executed values is followed
//    ③ people's labels reach the learner through GuardSource.labels
//    ④ the cost of a load is bounded (the most recent maxRows rows of each action, a cap on tracked distinct values), one
//       action's activity cannot push another out of the window, and an expired cache answers while one background load
//       refreshes it
//    ⑤ labels never change what kind a field is and never switch a numeric check off: one person can only reduce advice
import { makeInputGuard, loadProfiles } from '../../packages/core/src/guard/guard';
import { learnFromHistory, guard, GuardEvent, MAX_TRACKED_VALUES, learnCategorical } from '../../packages/core/src/guard/fatfinger';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

type Row = { event: string; input: any; level?: string };
// The mock answers like the loader's SQL: newest first, at most $1 rows — of each action when the query partitions by event,
//  of all rows otherwise (rows are kept oldest first; a row with ok false is never returned when the query filters on ok).
const mkPg = (rows: Row[], st = { calls: 0, delayMs: 0, sql: '', params: [] as any[] }) => {
  const pg = async (sql: string, params: any[] = []): Promise<any[]> => {
    st.calls++; st.sql = sql; st.params = params;
    if (st.delayMs) await new Promise((r) => setTimeout(r, st.delayMs));
    // a loader that filters flagged rows out in SQL gets them filtered here too
    let visible = /guardLevel','NONE'\) = 'NONE'/.test(sql) ? rows.filter((r) => (r.level ?? 'NONE') === 'NONE') : rows;
    if (/detail->>'ok' = 'true'/.test(sql)) visible = visible.filter((r) => (r as any).ok !== false);
    const newest = visible.slice().reverse();
    const limit = params[0] ?? rows.length;
    const seen = new Map<string, number>();
    const picked = /PARTITION BY event/.test(sql)
      ? newest.filter((r) => { const n = (seen.get(r.event) || 0) + 1; seen.set(r.event, n); return n <= limit; })
      : newest.slice(0, limit);
    return picked.map((r) => ({ ...r, level: r.level ?? 'NONE' }));
  };
  return { pg, st };
};
const own = (p: any, k: string, f: string) => p?.[k]?.[f];

(async () => {
  console.log('== guard learning loop — field-level admission · labels · bounded loads ==\n');
  process.env.ACTIONGATE_GUARD_ENFORCE = 'true';

  console.log('[1] ★a fresh deployment keeps learning');
  // Three executions before the first profile existed (NONE), then 117 executions flagged because orderNo is always new.
  const fresh: Row[] = [[2, 'NONE'], [3, 'NONE'], [1, 'NONE']].map(([q, l], i) => ({ event: 'Order.create', input: { orderNo: `SO-${i}`, qty: q }, level: l as string }));
  for (let i = 3; i < 120; i++) fresh.push({ event: 'Order.create', input: { orderNo: `SO-${i}`, qty: 1 + ((i * 7) % 60) }, level: i % 3 ? 'MEDIUM' : 'LOW' });
  const p1 = await loadProfiles(mkPg(fresh).pg);
  const q1 = own(p1, 'Order.create', 'qty');
  chk('★qty is learned from the flagged executions too (n=120, max 60) — not frozen at the first three', q1?.n === 120 && q1?.max === 60, JSON.stringify(q1));
  chk('★orderNo values of flagged executions are learned', own(p1, 'Order.create', 'orderNo')?.n === 120);
  chk('★a legitimate 45 is NONE afterwards (was 15× the frozen maximum of 3)', guard(p1, 'Order.create', { orderNo: 'SO-999', qty: 45 }).reasons.every((r) => r.field !== 'qty'));

  console.log('\n[2] growth on top of a long history');
  const hist: GuardEvent[] = Array.from({ length: 2000 }, (_, i) => ({ key: 'Stock.adjust', fields: { qty: 1 + (i % 100) } }));
  const growth: GuardEvent[] = Array.from({ length: 2000 }, (_, i) => ({ key: 'Stock.adjust', fields: { qty: 150 + ((i * 37) % 1051) } }));
  const p2 = learnFromHistory(hist, growth);
  chk('★steady growth 150..1200 (each step < 2× of the range so far) is followed', own(p2, 'Stock.adjust', 'qty')?.max === 1200, `max=${own(p2, 'Stock.adjust', 'qty')?.max}`);

  console.log('\n[3] ★an isolated outlier never joins the baseline');
  const slip: GuardEvent[] = [{ key: 'Stock.adjust', fields: { qty: 9000, note: 'shadow mode let it through' } }];
  const p3 = learnFromHistory(hist, slip);
  chk('qty 9000 (90× the range, executed in shadow mode) is not learned', own(p3, 'Stock.adjust', 'qty')?.max === 100);
  chk('… so the next 9000 is still HIGH', guard(p3, 'Stock.adjust', { qty: 9000 }).level === 'HIGH');
  chk('the other field of that event is learned (exclusion is per field)', own(p3, 'Stock.adjust', 'note')?.n === 1);
  const ramp = [190, 360, 700, 1300].map((q) => ({ key: 'Stock.adjust', fields: { qty: q } }));
  const p3b = learnFromHistory(hist, ramp);
  chk('a chain of executed values each < 2× beyond the range widens it (a deliberate ramp is not a slip)', own(p3b, 'Stock.adjust', 'qty')?.max === 1300);
  const gap = learnFromHistory(hist, [{ key: 'Stock.adjust', fields: { qty: 150 } }, { key: 'Stock.adjust', fields: { qty: 5000 } }]);
  chk('a value beyond a gap stays out even when a nearer one is admitted', own(gap, 'Stock.adjust', 'qty')?.max === 150);
  const text = learnFromHistory(hist, Array.from({ length: 500 }, () => ({ key: 'Stock.adjust', fields: { qty: '12 pcs' } })));
  chk('★500 flagged non-numbers do not flip the numeric field to categorical', own(text, 'Stock.adjust', 'qty')?.kind === 'numeric');
  const neg = learnFromHistory(hist, [{ key: 'Stock.adjust', fields: { qty: -40 } }]);
  chk('a sign change on an all-positive field (MEDIUM) is not learned', own(neg, 'Stock.adjust', 'qty')?.min === 1);
  const nobase = learnFromHistory([], [...Array.from({ length: 40 }, (_, i) => ({ key: 'K', fields: { qty: 1 + (i % 20) } })), { key: 'K', fields: { qty: 50000 } }]);
  chk('a field with no trusted history is seeded from its smaller half — the outlier stays out', own(nobase, 'K', 'qty')?.max === 20);
  const cat = learnFromHistory([{ key: 'K', fields: { line: 'L1' } }], [{ key: 'K', fields: { line: 'L2' } }]);
  chk('a new categorical value that was executed is learned', own(cat, 'K', 'line')?.values?.has('L2') === true);
  const nested = learnFromHistory(hist.map((e) => ({ key: e.key, fields: { items: [{ qty: e.fields.qty }] } })), [{ key: 'Stock.adjust', fields: { items: [{ qty: 120 }, { qty: 99999 }] } }]);
  chk('nested values are admitted per path element (items[].qty: 120 in, 99999 out)', own(nested, 'Stock.adjust', 'items[].qty')?.max === 120);

  console.log('\n[4] ★labels reach the learner');
  const lrows: Row[] = Array.from({ length: 60 }, (_, i) => ({ event: 'Stock.issue', input: { bin: ['A-1', 'A-2', 'A-3'][i % 3], qty: 1 + (i % 9) } }));
  lrows.push({ event: 'Stock.issue', input: { bin: 'A-l', qty: 2 }, level: 'MEDIUM' });     // a typo that was executed
  const noLabels = await loadProfiles(mkPg(lrows).pg);
  chk('without labels the executed typo is learned (it was executed)', own(noLabels, 'Stock.issue', 'bin')?.values?.has('A-l') === true);
  const withLabels = await loadProfiles(mkPg(lrows).pg, { labels: async () => [
    { key: 'Stock.issue', field: 'bin', value: 'A-l', outcome: 'accepted', user: 'u1' },
    { key: 'Stock.issue', field: 'bin', value: 'B-7', outcome: 'dismissed', user: 'u2' },
  ] });
  chk('★an accepted label ("that was a typo") removes it', own(withLabels, 'Stock.issue', 'bin')?.values?.has('A-l') === false);
  chk('★a dismissed label ("normal value") adds it', own(withLabels, 'Stock.issue', 'bin')?.values?.has('B-7') === true);

  console.log('\n[5] ★bounded loads');
  const many: Row[] = Array.from({ length: 1000 }, (_, i) => ({ event: 'K', input: { qty: i < 900 ? 5 : 7 } }));
  const M = mkPg(many);
  const pm = await loadProfiles(M.pg, { maxRows: 100 });
  chk('only the most recent maxRows rows of the action are read (newest first)', own(pm, 'K', 'qty')?.n === 100 && own(pm, 'K', 'qty')?.min === 7 && /PARTITION BY event ORDER BY ctid DESC\) AS recent/.test(M.st.sql) && /WHERE recent <= \$1/.test(M.st.sql) && M.st.params[0] === 100, M.st.sql.replace(/\s+/g, ' '));
  await loadProfiles(M.pg);
  chk('default maxRows is 5000 per action', M.st.params[0] === 5000);
  for (const bad of [0, -1, 2.5, NaN]) { await loadProfiles(M.pg, { maxRows: bad }); if (M.st.params[0] !== 5000) break; }
  chk('a maxRows that is not a positive integer (0, -1, 2.5, NaN) falls back to the default', M.st.params[0] === 5000);
  chk('★only successful executions are learned (the query filters ok = true)', /detail->>'ok' = 'true'/.test(M.st.sql));
  const flood: Row[] = [
    ...Array.from({ length: 200 }, (_, k) => ({ event: 'Price.change', input: { sku: `S${k}`, price: 100 + k } })),
    ...Array.from({ length: 5000 }, () => ({ event: 'Note.add', input: { text: 'x' } })),
  ];
  const pf = await loadProfiles(mkPg(flood).pg, { maxRows: 1000 });
  chk('★a flood of one action does not push another action\'s history out of the window', own(pf, 'Price.change', 'price')?.n === 200 && own(pf, 'Note.add', 'text')?.n === 1000, `price n=${own(pf, 'Price.change', 'price')?.n}`);
  const gFlood = makeInputGuard(mkPg(flood).pg, undefined, { maxRows: 1000 });
  chk('★… so a 10× price after the flood is still HIGH', (await gFlood('Price.change', { sku: 'S1', price: 1_000_000 })).level === 'HIGH');
  const failed = await loadProfiles(mkPg([...Array.from({ length: 30 }, (_, i) => ({ event: 'K', input: { qty: 1 + (i % 10) } })), { event: 'K', input: { qty: 7000 }, ok: false } as any]).pg);
  chk('a failed execution is not learned', own(failed, 'K', 'qty')?.max === 10);
  const shadowHigh = await loadProfiles(mkPg([...Array.from({ length: 100 }, (_, i) => ({ event: 'K', input: { qty: 1 + (i % 10) } })), { event: 'K', input: { qty: 9000 }, level: 'HIGH' }]).pg);
  chk('★an execution the guard scored HIGH (shadow mode) is admitted by the flagged rule, so its outlier stays out', own(shadowHigh, 'K', 'qty')?.max === 10);
  const twice = await loadProfiles(mkPg([{ event: 'K', input: { bin: 'A' }, level: 'MEDIUM' }]).pg, { labels: () => [{ key: 'K', field: 'bin', value: 'B', outcome: 'dismissed', user: 'u1' }] });
  chk('a dismissal is counted once (on the trusted side only)', own(twice, 'K', 'bin')?.n === 2);
  chk(`exactly ${MAX_TRACKED_VALUES} distinct values are still kept`, learnCategorical(Array.from({ length: MAX_TRACKED_VALUES }, (_, i) => [`v${i}`, 1] as [string, number])).values?.size === MAX_TRACKED_VALUES);
  await loadProfiles(M.pg, { orderBy: 'id' });
  chk('orderBy names the recency column', /ORDER BY id DESC/.test(M.st.sql));
  let badOrder = false; try { await loadProfiles(M.pg, { orderBy: 'id; DROP TABLE x' }); } catch { badOrder = true; }
  let badOrder2 = false; try { await loadProfiles(M.pg, { orderBy: 'id;delete' }); } catch { badOrder2 = true; }
  chk('the order column is whitelisted as an identifier (with and without a blank)', badOrder && badOrder2);
  let byName = ''; try { await loadProfiles(M.pg, 'other.audit' as any); } catch (e: any) { byName = String(e?.message); }
  chk('a bare table name is refused (where to read is a GuardSource object, so it is never mistaken for another option)', /GuardSource/.test(byName) && M.st.sql.includes('ORDER BY id DESC'), byName);
  const wide = learnFromHistory(Array.from({ length: MAX_TRACKED_VALUES + 10 }, (_, i) => ({ key: 'K', fields: { memo: `m${i}` } })), []);
  chk(`★more than ${MAX_TRACKED_VALUES} distinct values → the value set is not kept`, own(wide, 'K', 'memo')?.values === null);
  chk('… and a new value there is LOW (open text), never MEDIUM noise', guard(wide, 'K', { memo: 'zzz' }).level === 'LOW');

  console.log('\n[6] ★stale-while-revalidate');
  // The guard reads the clock itself, and the case needs profiles that are past the TTL but inside the ten-TTL limit at the
  // moment of a call. A fixed TTL makes that a race with the machine (a loaded runner oversleeps the window), so the TTL is
  // set from the time that has really passed: the profiles are then two TTLs old — expired, and far from the limit — however
  // long it took to get here. The calls that follow are started in the same tick, and each makes its decision before it yields.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const expireProfilesLoadedAt = (loadedAt: number) => { process.env.ACTIONGATE_GUARD_TTL_MS = String(Math.max(1, Math.floor((Date.now() - loadedAt) / 2))); };
  const S = mkPg(Array.from({ length: 50 }, (_, i) => ({ event: 'K', input: { qty: 1 + (i % 10) } })));
  const gS = makeInputGuard(S.pg);
  await gS('K', { qty: 3 });
  const loadedS = Date.now();
  await sleep(30);
  S.st.delayMs = 200;
  expireProfilesLoadedAt(loadedS);
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 10 }, () => gS('K', { qty: 3 })));
  const waited = Date.now() - t0;
  chk('★after the TTL, calls answer from the current profiles without waiting for the reload', waited < 100, `${waited} ms`);
  chk('★… and exactly one background reload runs', S.st.calls === 2, `loads=${S.st.calls}`);
  await sleep(250);
  delete process.env.ACTIONGATE_GUARD_TTL_MS;
  let n = 0;
  const reported: unknown[] = [];
  const gF = makeInputGuard(async () => { n++; if (n > 1) throw new Error('db down'); return [{ event: 'K', input: { qty: 1 }, level: 'NONE' }]; }, undefined, { onError: (e) => reported.push(e) });
  await gF('K', { qty: 1 });
  const loadedF = Date.now();
  await sleep(30);
  expireProfilesLoadedAt(loadedF);
  const r1 = await gF('K', { qty: 1 });
  await sleep(5);   // the background reload has failed by now
  expireProfilesLoadedAt(loadedF);
  const after = await Promise.all(Array.from({ length: 5 }, () => gF('K', { qty: 1 })));
  chk('a failed background reload keeps the current profiles and backs off (no reload per request)', r1.level === 'NONE' && after.every((r) => r.level === 'NONE') && n === 2, `loads=${n}`);
  chk('… and the failure is reported once, to GuardSource.onError', reported.length === 1 && /db down/.test(String((reported[0] as Error)?.message)), `reports=${reported.length}`);
  delete process.env.ACTIONGATE_GUARD_TTL_MS;

  console.log('\n[7] ★labels never change a field\'s kind and never switch a numeric check off');
  process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
  const qtyHist: Row[] = Array.from({ length: 100 }, (_, k) => ({ event: 'Wo.adjustQty', input: { wo: `WO-${k}`, qty: 300 + k * 10 } }));
  const POL = { identifierFields: ['Wo.adjustQty.wo'] };
  const words = (n: number, user?: string) => Array.from({ length: n }, (_, i) => ({ key: 'Wo.adjustQty', field: 'qty', value: `n/a-${i}`, outcome: 'dismissed' as const, ...(user ? { user } : {}) }));
  for (const [what, labels] of [['one named person', words(50, 'mallory')], ['anonymous labels', words(50)], ['two named people', [...words(50, 'mallory'), ...words(50, 'trudy')]]] as const) {
    const p = await loadProfiles(mkPg(qtyHist).pg, { labels: () => labels as any });
    const v = await makeInputGuard(mkPg(qtyHist).pg, POL, { labels: () => labels as any })('Wo.adjustQty', { wo: 'WO-X', qty: 5_000_000 });
    chk(`★50 dismissed non-numbers on a numeric field by ${what}: the field stays numeric and 10× still blocks`, own(p, 'Wo.adjustQty', 'qty')?.kind === 'numeric' && v.level === 'HIGH' && v.block === true, `kind=${own(p, 'Wo.adjustQty', 'qty')?.kind} level=${v.level}`);
  }
  const mixedField: Row[] = [...Array.from({ length: 92 }, (_, i) => ({ event: 'K', input: { code: 10 + i } })), ...Array.from({ length: 8 }, (_, i) => ({ event: 'K', input: { code: `X${i}` } }))];
  const twoPeopleRemove = [...Array.from({ length: 25 }, (_, i) => ({ key: 'K', field: 'code', value: String(10 + i), outcome: 'accepted' as const, user: 'u1' })), ...Array.from({ length: 25 }, (_, i) => ({ key: 'K', field: 'code', value: String(10 + i), outcome: 'accepted' as const, user: 'u2' }))];
  const kept = await loadProfiles(mkPg(mixedField).pg, { labels: () => twoPeopleRemove });
  chk('★even a quorum cannot flip a numeric field to categorical by removing numbers (the field keeps its unlabelled profile)', own(kept, 'K', 'code')?.kind === 'numeric' && own(kept, 'K', 'code')?.n === 92, JSON.stringify(own(kept, 'K', 'code')));
  const allGone = await loadProfiles(mkPg(Array.from({ length: 30 }, () => ({ event: 'K', input: { qty: 5 } }))).pg, { labels: () => [{ key: 'K', field: 'qty', value: '5', outcome: 'accepted', user: 'u1' }, { key: 'K', field: 'qty', value: '5', outcome: 'accepted', user: 'u2' }] });
  chk('labels cannot remove a numeric field\'s profile altogether', own(allGone, 'K', 'qty')?.kind === 'numeric');
  const flaggedOnly: Row[] = Array.from({ length: 40 }, (_, i) => ({ event: 'K', input: { qty: 1 + (i % 20) }, level: 'LOW' }));
  const fo = await loadProfiles(mkPg(flaggedOnly).pg, { labels: () => words(20, 'mallory').map((l) => ({ ...l, key: 'K' })) });
  chk('a field known only from flagged history is numeric for the labels too (non-numbers stay out)', own(fo, 'K', 'qty')?.kind === 'numeric', JSON.stringify(own(fo, 'K', 'qty')));
  const twoNumeric = await loadProfiles(mkPg(qtyHist).pg, { labels: () => [{ key: 'Wo.adjustQty', field: 'qty', value: '5000000', outcome: 'dismissed', user: 'a' }, { key: 'Wo.adjustQty', field: 'qty', value: '5000000', outcome: 'dismissed', user: 'b' }] });
  chk('two named people can still move a numeric anchor (the quorum rule is kept)', own(twoNumeric, 'Wo.adjustQty', 'qty')?.max === 5_000_000);

  delete process.env.ACTIONGATE_GUARD_ENFORCE;
  console.log(`\n${pass}/${tot} PASS`);
  process.exit(pass === tot ? 0 : 1);
})().catch((e) => { console.error('ERR', e); process.exit(1); });
