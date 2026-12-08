// Input guard provider and scoring edges — makeInputGuard / loadProfiles / guard without a database.
//  Target: packages/core/src/guard/guard.ts + fatfinger.ts (imported from src — smoke pattern).
//  Properties this suite protects:
//    ① profiles belong to the guard instance (one per database handle); TTL is read at call time; one load is shared;
//       invalidateGuard() during a load never leaves the old profiles behind
//    ② reasons shown to the caller and the model describe only the caller's own value — never other users' statistics —
//       and an echoed value is clipped; the numbers go to `detail` for operators
//    ③ the numeric 10× block needs a real sample and scale, is symmetric, and cannot be switched off by in-range writes
//    ④ absent values are not values; nested inputs are walked; declarations compare as strings
//    ⑤ a declared closed-set violation blocks in every mode; ACTIONGATE_GUARD_ENFORCE governs only the observed 10× block
import { makeInputGuard, invalidateGuard, loadProfiles } from '../../packages/core/src/guard/guard';
import { learnFromEvents, guard, GuardEvent } from '../../packages/core/src/guard/fatfinger';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

type Row = { event: string; input: any };
const mkPg = (rows: Row[], st = { calls: 0, delayMs: 0 }) => {
  const pg = async (sql: string): Promise<any[]> => {
    st.calls++;
    if (st.delayMs) await new Promise((r) => setTimeout(r, st.delayMs));
    if (!/FROM\s+[a-z_.]+\s+WHERE detail \? 'input'/.test(sql)) throw new Error('unexpected sql: ' + sql);
    (st as any).sql = sql;
    return rows.map((r) => ({ ...r }));
  };
  return { pg, st };
};
const qtyRows = (n: number, max: number, event = 'Order.adjust') => Array.from({ length: n }, (_, i) => ({ event, input: { qty: 1 + (i % max) } }));

(async () => {
  console.log('== input guard provider — per handle · caller-safe reasons · numeric edges · absent and nested values ==\n');
  process.env.ACTIONGATE_GUARD_ENFORCE = 'true';

  console.log('[1] profiles per guard instance (per database handle)');
  const A = mkPg(qtyRows(100, 10));                       // tenant A: qty 1..10
  const B = mkPg(qtyRows(2000, 1000));                    // tenant B: qty 1..1000
  const gA = makeInputGuard(A.pg), gB = makeInputGuard(B.pg);
  chk('tenant A: 500 is HIGH (50× its maximum) and blocks under enforce', (await gA('Order.adjust', { qty: 500 })).block === true);
  const b500 = await gB('Order.adjust', { qty: 500 });
  chk('★tenant B: 500 is within its own history → NONE (not judged by A\'s profiles)', b500.level === 'NONE', JSON.stringify(b500));
  chk('★each handle is read for its own profiles', A.st.calls === 1 && B.st.calls === 1, `A=${A.st.calls} B=${B.st.calls}`);

  console.log('\n[2] TTL, shared loads, invalidation');
  process.env.ACTIONGATE_GUARD_TTL_MS = 'abc';
  const C = mkPg(qtyRows(50, 10));
  const gC = makeInputGuard(C.pg);
  for (let i = 0; i < 5; i++) await gC('Order.adjust', { qty: 3 });
  chk('invalid TTL falls back to the default (5 calls = 1 load)', C.st.calls === 1, `loads=${C.st.calls}`);
  process.env.ACTIONGATE_GUARD_TTL_MS = '1';
  await new Promise((r) => setTimeout(r, 5));
  await gC('Order.adjust', { qty: 3 });
  chk('★TTL is read at call time (set after import → reload)', C.st.calls === 2, `loads=${C.st.calls}`);
  delete process.env.ACTIONGATE_GUARD_TTL_MS;
  const D = mkPg(qtyRows(50, 10), { calls: 0, delayMs: 10 });
  const gD = makeInputGuard(D.pg);
  await Promise.all(Array.from({ length: 20 }, () => gD('Order.adjust', { qty: 3 })));
  chk('★20 concurrent first calls share one load', D.st.calls === 1, `loads=${D.st.calls}`);
  const rowsE = qtyRows(50, 10);
  const E = mkPg(rowsE, { calls: 0, delayMs: 30 });
  const gE = makeInputGuard(E.pg);
  const inflight = gE('Order.adjust', { qty: 500 });
  await new Promise((r) => setTimeout(r, 5));
  rowsE.push(...Array.from({ length: 50 }, () => ({ event: 'Order.adjust', input: { qty: 500 } })));
  invalidateGuard();
  const r1 = await inflight;
  chk('★invalidateGuard() during a load → the call reloads and sees the new history', r1.level === 'NONE' && E.st.calls === 2, `level=${r1.level} loads=${E.st.calls}`);
  E.st.delayMs = 0;
  const failing = { n: 0 };
  const gF = makeInputGuard(async () => { failing.n++; if (failing.n === 1) throw new Error('db down'); return qtyRows(30, 10); });
  let threw = false; try { await gF('Order.adjust', { qty: 1 }); } catch { threw = true; }
  chk('a failed load is not cached', threw && (await gF('Order.adjust', { qty: 3 })).level === 'NONE');

  console.log('\n[3] loadProfiles — table and event prefix');
  const P = mkPg([{ event: 'app.Order.adjust', input: { qty: 2 } }, { event: 'Order.adjust', input: { qty: 3 } }]);
  const prof = await loadProfiles(P.pg, { eventPrefix: 'app.' });
  chk('a configured event prefix is stripped; unprefixed events kept', (prof as any)['Order.adjust']?.qty?.n === 2);
  const noPrefix = await loadProfiles(P.pg);
  chk('no prefix configured → event names are taken as written', (noPrefix as any)['app.Order.adjust']?.qty?.n === 1);
  let bad = false; try { await loadProfiles(P.pg, { table: 'audit; DROP TABLE x' }); } catch (e: any) { bad = /identifier invalid/.test(String(e?.message)); }
  chk('the table name is whitelisted as an identifier', bad);

  console.log('\n[4] ★reasons tell the caller about their own value only');
  const others: GuardEvent[] = [
    ...Array.from({ length: 60 }, (_, i) => ({ key: 'Sale.book', fields: { amount: 100 + i * 13, customer: i % 2 ? 'ACME-HOLDINGS' : 'GLOBEX' } })),
  ];
  const profs = learnFromEvents(others);
  const g = guard(profs, 'Sale.book', { amount: 99999, customer: 'MY-NEW-CUSTOMER' });
  const text = g.reasons.map((r) => r.msg).join(' | ');
  chk('the verdict is unchanged (amount HIGH, customer MEDIUM)', g.level === 'HIGH' && g.reasons.find((r) => r.field === 'customer')?.level === 'MEDIUM', text);
  chk('★no other user\'s value (most frequent customer) in the reasons', !/ACME|GLOBEX/.test(text));
  chk('★no observed maximum, percentile or ratio in the reasons', !/867|p99|maximum \(|\d+\.\d×/.test(text), text);
  chk('operators still get the statistics in detail', g.reasons.some((r) => /max=867/.test(r.detail || '')));
  const big = 'Z'.repeat(2_000_000);
  const gg = await makeInputGuard(mkPg([]).pg, { closedDomains: { 'K.f': ['A'] } })('K', { f: big });
  chk('★an echoed 2 MB value is clipped in the reason', gg.block === true && gg.reasons[0].length < 200, `length=${gg.reasons[0].length}`);

  console.log('\n[5] numeric 10× rule edges');
  const L = (vals: any[], f = 'qty') => learnFromEvents(vals.map((v) => ({ key: 'K', fields: { [f]: v } })));
  chk('★one observation (qty 2) → 25 is suspicion, not a block (sample floor)', guard(L([2]), 'K', { qty: 25 }).level === 'MEDIUM');
  chk('the floor is a policy knob: minNumericSamples 1 → HIGH', guard(L([2]), 'K', { qty: 25 }, { minNumericSamples: 1 }).level === 'HIGH');
  const zeros = guard(L(Array(30).fill(0), 'discount'), 'K', { discount: 1 });
  chk('★all-zero history → 1 is MEDIUM and no "Infinity×" anywhere', zeros.level === 'MEDIUM' && !/Infinity/.test(JSON.stringify(zeros)), zeros.reasons[0]?.msg ?? '');
  const signed = L(Array.from({ length: 101 }, (_, i) => i - 50), 'adj');
  chk('★1000× on the negative side → HIGH (symmetric)', guard(signed, 'K', { adj: -50000 }).level === 'HIGH');
  chk('negative max: 500 against {-5..-1} → HIGH (magnitude, not a negative ratio)', guard(L(Array.from({ length: 30 }, (_, i) => -1 - (i % 5)), 'adj'), 'K', { adj: 500 }).level === 'HIGH');
  chk('★1e999 (Infinity) → HIGH', guard(L(Array.from({ length: 30 }, (_, i) => i + 1)), 'K', { qty: '1e999' }).level === 'HIGH');
  chk('identifier declaration wins over number parsing ("abc" on an identifier → NONE)',
    guard(L(Array.from({ length: 30 }, (_, i) => i + 1), 'no'), 'K', { no: 'abc' }, { identifierFields: ['K.no'] }).level === 'NONE');
  const codes = L(Array.from({ length: 60 }, (_, i) => [10, 20, 30][i % 3]), 'whouse');
  chk('a numeric code field declared as identifier → a new code is NONE', guard(codes, 'K', { whouse: 500 }, { identifierFields: ['K.whouse'] }).level === 'NONE');

  console.log('\n[6] ★in-range writes cannot switch the 10× rule off');
  const base = Array.from({ length: 900 }, (_, i) => 1 + (i % 100));
  const blanks = [...base, ...Array.from({ length: 110 }, (_, i) => `${1 + (i % 50)} `)];
  const flipped = L(blanks);
  chk('values with a trailing blank are numbers to the learner too (profile stays numeric)', (flipped as any).K.qty.kind === 'numeric');
  chk('… so 99999 is still HIGH', guard(flipped, 'K', { qty: '99999' }).level === 'HIGH');
  const unique = L(Array.from({ length: 2800 }, (_, i) => 10_000_000 + i * 10_000));
  chk('★all-unique large amounts: 100× is HIGH (no automatic "serial number" demotion)', guard(unique, 'K', { qty: 3_900_000_000 }).level === 'HIGH');
  chk('… and a real serial declared as identifier stays NONE', guard(unique, 'K', { qty: 3_900_000_000 }, { identifierFields: ['K.qty'] }).level === 'NONE');
  // A policy of another shape is refused, never read loosely: a lone string searched with String.includes would exempt every
  // field whose path is a substring of it ('K.qty' inside 'K.qtyMax'), and a 100× amount would pass unscored
  const refused = (policy: any) => { try { guard(unique, 'K', { qty: 3_900_000_000 }, policy); return false; } catch (e) { return e instanceof TypeError && /guard policy/.test((e as Error).message); } };
  chk('★identifierFields given as one string, a Set, an object or a list holding a non-string → TypeError, never a substring exemption',
    refused({ identifierFields: 'K.qtyMax' }) && refused({ identifierFields: 'K.qty' }) && refused({ identifierFields: new Set(['K.qty']) })
    && refused({ identifierFields: { 'K.qty': true } }) && refused({ identifierFields: [['K.qty']] }) && refused({ identifierFields: null }));

  console.log('\n[7] ★absent, structured and nested values');
  const P7 = { closedDomains: { 'K.grade': ['A', 'B', 'C'], 'K.n': [1, 2] as any } };
  for (const v of [null, '', undefined]) chk(`closed optional field = ${JSON.stringify(v)} → NONE (absence is the input spec's concern)`, guard({}, 'K', { grade: v }, P7).level === 'NONE');
  chk('closed field given an array ["A"] → HIGH (not a single value)', guard({}, 'K', { grade: ['A'] }, P7).level === 'HIGH');
  chk('closed set declared with numbers [1,2]: value 1 → NONE (compared as strings)', guard({}, 'K', { n: 1 }, P7).level === 'NONE');
  const refusedCD = (cd: any) => { try { guard({}, 'K', { grade: 'A' }, { closedDomains: cd }); return false; } catch (e) { return e instanceof TypeError && /closedDomains/.test((e as Error).message); } };
  chk('★a closed set of another shape (a Set, one string, null, an object, a list of names, a string as the whole map) → TypeError, never a declaration that silently vanishes',
    refusedCD({ 'K.grade': new Set(['B']) }) && refusedCD({ 'K.grade': 'PASS|FAIL' }) && refusedCD({ 'K.grade': null }) && refusedCD({ 'K.grade': { A: true } })
    && refusedCD(['K.grade']) && refusedCD('K.grade') && refusedCD({ 'K.grade': [{ v: 'A' }] }));
  chk('closed set declared as an empty list: every value violates it', guard({}, 'K', { grade: 'A' }, { closedDomains: { 'K.grade': [] } }).level === 'HIGH');
  const withNulls = L(Array.from({ length: 50 }, (_, i) => (i % 5 === 0 ? null : 1 + (i % 9))));
  chk('20% null history stays numeric → 1,000,000,000 is HIGH', (withNulls as any).K.qty.kind === 'numeric' && guard(withNulls, 'K', { qty: 1_000_000_000 }).level === 'HIGH');
  const lines = learnFromEvents(Array.from({ length: 40 }, (_, i) => ({ key: 'K', fields: { items: [{ qty: 1 + (i % 5) }, { qty: 2 }] } })));
  const gl = guard(lines, 'K', { items: [{ qty: 3 }, { qty: 9_999_999 }] });
  chk('★nested line items are learned and scored (items[].qty)', gl.level === 'HIGH' && gl.reasons[0].field === 'items[].qty' && gl.reasons[0].value === '9999999', JSON.stringify(gl.reasons[0]));
  console.log('\n[8] ★what the bounded walk skips is never silently passed');
  const items = (n: number, at: number, bad: any) => Array.from({ length: n }, (_, i) => (i === at ? bad : { qty: 1 + (i % 5), st: 'A' }));
  const P8 = { closedDomains: { 'O.c.items[].st': ['A', 'B'] } };
  const g240 = guard({}, 'O', { c: { items: items(250, 240, { qty: 99999, st: 'Z' }) } }, P8);
  chk('★a declared violation at element 240 of 250 → HIGH (declared), not NONE', g240.level === 'HIGH' && g240.reasons[0].src === 'declared' && g240.reasons[0].field === 'c.items', JSON.stringify(g240.reasons[0]));
  chk('the same violation at element 0 is caught as itself', guard({}, 'O', { c: { items: items(250, 0, { qty: 1, st: 'Z' }) } }, P8).reasons.some((r) => r.field === 'c.items[].st' && r.level === 'HIGH'));
  const g201 = guard({}, 'O', { c: { items: items(201, 200, { qty: 1, st: 'A' }) } });
  chk('undeclared, 201 elements → MEDIUM "too large to check fully" (suspicion, not a block)', g201.level === 'MEDIUM' && /too large to check fully/.test(g201.reasons[0].msg || ''), JSON.stringify(g201.reasons));
  chk('exactly 200 elements → checked in full, no reason', guard({}, 'O', { c: { items: items(200, -1, null) } }, P8).level === 'NONE');
  const deep = { a: { b: { c: { d: { e: { f: 1e9 } } } } } };
  const gd = guard(L(Array.from({ length: 30 }, (_, i) => i + 1)), 'K', deep);
  chk('★a value nested deeper than the walk (depth 5) → not NONE', gd.level !== 'NONE', JSON.stringify(gd.reasons));
  chk('… and HIGH when a closed set is declared beneath the cut', guard({}, 'K', deep, { closedDomains: { 'K.a.b.c.d.e.f': [1] } }).level === 'HIGH');
  chk('an empty container at the depth limit is nothing to check', guard({}, 'K', { a: { b: { c: { d: { e: {} } } } } }).level === 'NONE');
  const keys = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`k${i}`, 1]));
  chk('an object with more than 200 keys → MEDIUM', guard({}, 'K', { m: keys }).level === 'MEDIUM');
  chk('one reason per path however many oversized elements', guard({}, 'O', { c: { items: Array.from({ length: 300 }, () => ({ x: Array(300).fill(1) })) } }).reasons.length === 2);

  console.log('\n[9] configuration mistakes do not switch blocking off, reasons stay about the caller');
  const hist30 = L(Array.from({ length: 30 }, (_, i) => i + 1));
  const refusedMin = (m: any) => { try { guard(hist30, 'K', { qty: 5000 }, { minNumericSamples: m }); return false; } catch (e) { return e instanceof TypeError && /minNumericSamples/.test((e as Error).message); } };
  chk('★minNumericSamples that is not a positive integer (NaN, -1, 0, 2.5, Infinity, "20", null) → TypeError', [NaN, -1, 0, 2.5, Infinity, '20', null].every(refusedMin));
  chk('a misspelt policy key (identifierField) → TypeError naming it; a policy that is not a plain object → TypeError',
    (() => { try { guard(hist30, 'K', { qty: 5 }, { identifierField: ['K.qty'] } as any); return false; } catch (e) { return /unknown key 'identifierField'/.test((e as Error).message); } })()
    && (() => { try { guard(hist30, 'K', { qty: 5 }, ['K.qty'] as any); return false; } catch (e) { return e instanceof TypeError; } })());
  chk('makeInputGuard refuses a malformed policy when it is built, before any load', (() => { try { makeInputGuard(mkPg([]).pg, { identifierFields: 'K.qty' } as any); return false; } catch (e) { return e instanceof TypeError; } })());
  const pos = guard(L(Array.from({ length: 30 }, (_, i) => i + 5)), 'K', { qty: -3 });
  chk('★a value below a positive-only field: the reason names the caller\'s value, not the field\'s sign', pos.level === 'MEDIUM' && !/positive/.test(pos.reasons[0].msg || '') && /positive/.test(pos.reasons[0].detail || ''), JSON.stringify(pos.reasons[0]));
  const z = guard(L(Array(30).fill(0), 'd'), 'K', { d: 7 });
  chk('an all-zero field: the reason does not reveal the observed value', !/\b0\b/.test(z.reasons[0].msg || '') && /only 0 observed/.test(z.reasons[0].detail || ''), JSON.stringify(z.reasons[0]));

  console.log('\n[10] loader edges');
  const arr = await loadProfiles(mkPg([...qtyRows(5, 3), { event: 'Order.adjust', input: [1, 2, 3] }]).pg);
  chk('★an audit row whose input is an array is skipped (no fields "0","1","2")', !('0' in ((arr as any)['Order.adjust'] || {})) && (arr as any)['Order.adjust'].qty.n === 5);
  const ordered = mkPg([]);
  await loadProfiles(ordered.pg);
  chk('the history is read in a fixed order (per action, newest first), so the same rows always teach the same profiles',
    /\)\s*per_action\s+WHERE recent <= \$1\s+ORDER BY event, recent\s*$/.test((ordered.st as any).sql || ''));
  process.env.ACTIONGATE_GUARD_TTL_MS = '20';
  let fails = false; const errs: unknown[] = [];
  const gW = makeInputGuard(async () => { if (fails) throw new Error('db down'); return qtyRows(30, 10); }, undefined, { onError: (e) => errs.push(e) });
  await gW('Order.adjust', { qty: 3 });
  fails = true;
  await new Promise((r) => setTimeout(r, 30));
  const stale = await gW('Order.adjust', { qty: 3 });
  await new Promise((r) => setTimeout(r, 5));
  chk('an expired cache still answers while the refresh runs', stale.level === 'NONE');
  chk('★a failed background refresh is reported (onError), not swallowed', errs.length === 1 && /db down/.test(String(errs[0])), `errors=${errs.length}`);
  await new Promise((r) => setTimeout(r, 200));            // older than 10 TTLs
  let staleThrew = false; try { await gW('Order.adjust', { qty: 3 }); } catch { staleThrew = true; }
  chk('★profiles older than 10 TTLs are not used: the caller waits for a load and gets its error', staleThrew);
  delete process.env.ACTIONGATE_GUARD_TTL_MS;

  let threwObj = false; try { guard(L([1, 2, 3]), 'K', { qty: Object.create(null) }); } catch { threwObj = true; }
  chk('a prototype-less object value does not throw', !threwObj);

  console.log('\n[11] what blocks without ACTIONGATE_GUARD_ENFORCE: declarations do, observation does not');
  delete process.env.ACTIONGATE_GUARD_ENFORCE;
  const policy = { closedDomains: { 'Order.adjust.reason': ['DAMAGED', 'RECOUNT'], 'Order.adjust.lines[].uom': ['EA', 'BOX'] } };
  const gP = makeInputGuard(mkPg(qtyRows(100, 10)).pg, policy);
  const dec = await gP('Order.adjust', { qty: 3, reason: 'BECAUSE' });
  chk('★a declared closed-set violation blocks in shadow mode too (the host wrote the set down)', dec.block === true && dec.level === 'HIGH' && /declared values/.test(dec.top || ''), JSON.stringify(dec));
  const nested = await gP('Order.adjust', { qty: 3, reason: 'RECOUNT', lines: [{ uom: 'EA' }, { uom: 'PALLET' }] });
  chk('★… also inside a nested value', nested.block === true, JSON.stringify(nested));
  const padded = await gP('Order.adjust', { qty: 3, reason: 'RECOUNT', lines: Array.from({ length: 300 }, () => ({ uom: 'EA' })) });
  chk('★… and when the input is too large to check a declared part fully (fail closed)', padded.block === true && padded.level === 'HIGH', JSON.stringify(padded.top));
  const obs = await gP('Order.adjust', { qty: 500, reason: 'RECOUNT' });
  chk('★an observed HIGH (50× the maximum) is reported, not blocked, in shadow mode', obs.block === false && obs.level === 'HIGH', JSON.stringify(obs));
  process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
  chk('… and blocks under enforce', (await gP('Order.adjust', { qty: 500, reason: 'RECOUNT' })).block === true);
  delete process.env.ACTIONGATE_GUARD_ENFORCE;
  chk('a value inside the declaration and the observed range blocks in neither mode', (await gP('Order.adjust', { qty: 3, reason: 'DAMAGED', lines: [{ uom: 'BOX' }] })).block === false);

  console.log('\n[12] ★the guard reads the value the handler reads');
  {
    const shapePolicy = { closedDomains: { 'Order.create.items[].code': ['A', 'B'] } };
    const at = (items: unknown) => guard({}, 'Order.create', { items }, shapePolicy);
    const deep = at([[{ code: 'ZZZ' }]]);
    chk('★one more list level above a declared closed path → HIGH (declared), not a silent pass', deep.level === 'HIGH' && deep.top?.src === 'declared' && deep.top?.field === 'items[]', JSON.stringify(deep.top));
    const keyed = at({ 0: { code: 'ZZZ' } });
    chk('★an object keyed "0" where the declaration has a list → HIGH (declared)', keyed.level === 'HIGH' && keyed.top?.src === 'declared' && keyed.top?.field === 'items', JSON.stringify(keyed.top));
    chk('★a scalar where the declaration has a list → HIGH (declared)', at('ZZZ').level === 'HIGH' && at('ZZZ').top?.src === 'declared');
    chk('a list element that is a scalar where the declaration has objects → HIGH', at(['ZZZ']).level === 'HIGH');
    chk('the declared shape with allowed values, an empty list, a line without the field and an absent value stay NONE',
      at([{ code: 'A' }, { code: 'B' }]).level === 'NONE' && at([]).level === 'NONE' && at([{ qty: 1 }]).level === 'NONE' && at(null).level === 'NONE' && guard({}, 'Order.create', {}, shapePolicy).level === 'NONE');
    chk('a nested object path (a.b.c) is held to its shape the same way', guard({}, 'K', { a: [{ b: { c: 'Z' } }] }, { closedDomains: { 'K.a.b.c': ['A'] } }).level === 'HIGH'
      && guard({}, 'K', { a: { b: { c: 'A' } } }, { closedDomains: { 'K.a.b.c': ['A'] } }).level === 'NONE');
    delete process.env.ACTIONGATE_GUARD_ENFORCE;
    const viaHook = makeInputGuard(mkPg([]).pg, shapePolicy);
    const hooked = await Promise.all([[[{ code: 'ZZZ' }]], { 0: { code: 'ZZZ' } }, 'ZZZ'].map((items) => viaHook('Order.create', { items })));
    chk('★… and makeInputGuard blocks all three in shadow mode (a declaration was violated)', hooked.every((r) => r.block === true), JSON.stringify(hooked.map((r) => r.top)));

    const lineHist = learnFromEvents(Array.from({ length: 40 }, (_, i) => ({ key: 'Stock.adjust', fields: { items: [{ code: 'A', qty: 10 + i }] } })));
    const SP = { closedDomains: { 'Stock.adjust.items[].code': ['A', 'B'] } };
    const proto = guard(lineHist, 'Stock.adjust', { items: [JSON.parse('{"__proto__":{"code":"Z"},"qty":12}')] }, SP);
    chk('★an own "__proto__" key on an object a closed set is declared on → HIGH (declared): a copy of it would read code Z', proto.level === 'HIGH' && proto.top?.src === 'declared' && proto.top?.field === 'items[].__proto__', JSON.stringify(proto.top));
    const protoFree = guard(lineHist, 'Stock.adjust', { items: [JSON.parse('{"__proto__":{"qty":10000000},"qty":12}')] });
    chk('★… where nothing is declared on it, the key is MEDIUM and the fields under it are judged as the copy reads them (qty 10000000 → HIGH)',
      protoFree.level === 'HIGH' && protoFree.top?.field === 'items[].qty' && protoFree.reasons.some((r) => r.field === 'items[].__proto__' && r.level === 'MEDIUM'), JSON.stringify(protoFree.reasons));
    chk('… and a usual value under it leaves only the key\'s MEDIUM (never NONE)', guard(lineHist, 'Stock.adjust', { items: [JSON.parse('{"__proto__":{"qty":12},"qty":12}')] }).level === 'MEDIUM');
    chk('… also at the top level of the input', guard({}, 'K', JSON.parse('{"__proto__":{"grade":"Z"}}'), { closedDomains: { 'K.grade': ['A'] } }).level === 'HIGH');
    const wrapped = guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: [10000000] }] });
    chk('★a one-element list in a numeric field is judged as its element ([10000000] → HIGH, as Number() reads it)', wrapped.level === 'HIGH' && /list holding one value/.test(wrapped.top?.msg || ''), JSON.stringify(wrapped.top));
    chk('[[10000000]] too', guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: [[10000000]] }] }).level === 'HIGH');
    chk('a list of several values or an object where single values were seen → MEDIUM, never NONE',
      guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: [12, 13] }] }).level === 'MEDIUM' && guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: { v: 12 } }] }).level === 'MEDIUM');
    chk('a one-element list of a usual value is still MEDIUM (another shape than the history)', guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: [12] }] }).level === 'MEDIUM');
    for (const v of ['0x989680', '0b100110001001011010000000', '0o46113200', 'Infinity']) {
      const r = guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: v }] });
      chk(`★${v} in a numeric field is judged at the magnitude Number() reads → HIGH`, r.level === 'HIGH', JSON.stringify(r.top));
    }
    chk('a hex string of a usual magnitude stays MEDIUM (not a decimal number)', guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: '0x0c' }] }).level === 'MEDIUM');
    chk('plain text in a numeric field stays MEDIUM', guard(lineHist, 'Stock.adjust', { items: [{ code: 'A', qty: 'twelve' }] }).level === 'MEDIUM');
    chk('learning is unchanged: a decimal string is a number to the learner, a hex string is not', (learnFromEvents([{ key: 'K', fields: { q: '0x10' } }]) as any).K.q.kind === 'categorical');
  }

  console.log('\n[13] ★a load that never settles cannot stall the guard');
  {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // The TTL is set from the time that has really passed (read at call time), so the profiles are exactly as old as each
    //  step needs — expired but usable, then past ten TTLs — however slow the machine is.
    const ageInTtls = (loadedAt: number, ttls: number) => { process.env.ACTIONGATE_GUARD_TTL_MS = String(Math.max(1, Math.floor((Date.now() - loadedAt) / ttls))); };
    // A bound on the test itself, so a guard that never answers fails the check instead of stalling the suite.
    const within = <T,>(p: Promise<T>, ms = 30000) => Promise.race([p, sleep(ms).then(() => 'stalled' as const)]);
    let calls = 0;
    const hang = new Set([2, 3]);
    const open: { reject: (e: unknown) => void }[] = [];
    const reported: unknown[] = [];
    const pgH = async (): Promise<any[]> => {
      calls++;
      if (hang.has(calls)) return new Promise((_, reject) => { open.push({ reject }); });
      return qtyRows(40, 10);
    };
    const gH = makeInputGuard(pgH, { closedDomains: { 'Order.adjust.reason': ['DAMAGED'] } }, { loadTimeoutMs: 80, onError: (e) => reported.push(e) });
    chk('first load answers', (await gH('Order.adjust', { qty: 3 })).level === 'NONE' && calls === 1);
    const loadedH = Date.now();
    await sleep(30);
    ageInTtls(loadedH, 2);
    chk('after the TTL the old profiles answer while a refresh starts (it never settles)', (await gH('Order.adjust', { qty: 3 })).level === 'NONE' && calls === 2);
    await sleep(120);                                                     // the refresh has timed out by now
    ageInTtls(loadedH, 20);                                               // profiles now older than ten TTLs (TTL < 1 s: back-off 1 s)
    const both = await within(Promise.all([gH('Order.adjust', { qty: 3 }), gH('Order.adjust', { qty: 3, reason: 'BECAUSE' })]));
    chk('★a caller whose history does not load gets an answer, not a stall', both !== 'stalled');
    const [clean, bad] = both === 'stalled' ? [null, null] : both;
    chk('★… judged on declarations alone: LOW with a reason that says so, not blocked', clean?.level === 'LOW' && clean.block === false && /only declarations were checked/.test(clean.top || ''), JSON.stringify(clean));
    chk('★… and a declared violation still blocks', bad?.block === true && bad.level === 'HIGH' && /declared values/.test(bad.top || ''), JSON.stringify(bad));
    chk('★right after a timeout no other query is opened on the hanging database (back-off)', calls === 2, `loads=${calls}`);
    await sleep(1100);                                                    // past the back-off
    const retried = await within(gH('Order.adjust', { qty: 3 }));
    chk('★after the back-off the next call retries (and that load hangs too: declarations only again)', calls === 3 && retried !== 'stalled' && retried.level === 'LOW', `loads=${calls}`);
    chk('the timeouts are reported to onError', reported.length >= 2 && reported.every((e) => /did not settle/.test(String((e as Error)?.message))), `reports=${reported.length}`);
    await sleep(1100);
    const capped = await within(gH('Order.adjust', { qty: 3 }));
    chk('★with two timed-out loads still open, no third query is started even after the back-off', calls === 3 && capped !== 'stalled' && capped.level === 'LOW', `loads=${calls}`);
    for (const o of open) o.reject(new Error('connection reset'));     // the hanging queries end (the pool gave up on them)
    await sleep(10);
    const after = await gH('Order.adjust', { qty: 500 });
    chk('★once they ended, the next call retries the load and judges on fresh history again (no restart needed)', calls === 4 && after.level === 'HIGH', `loads=${calls} level=${after.level}`);

    // A database that keeps hanging, under steady traffic: the open queries stay bounded instead of growing one per timeout.
    process.env.ACTIONGATE_GUARD_TTL_MS = '50';
    let opened = 0, n = 0;
    const gD = makeInputGuard(async (): Promise<any[]> => { n++; if (n === 1) return qtyRows(30, 10); opened++; return new Promise(() => {}); }, undefined, { loadTimeoutMs: 100, onError: () => {} });
    const tD = Date.now();
    while (Date.now() - tD < 2500) { await gD('Order.adjust', { qty: 3 }); await sleep(50); }
    chk('★a database that hangs under steady traffic holds at most two open queries of the guard', opened <= 2, `open queries=${opened}`);

    delete process.env.ACTIONGATE_GUARD_TTL_MS;
    // setTimeout holds a 32-bit delay: a larger bound must mean "wait long", never "time out at once".
    const big = makeInputGuard(async () => { await sleep(20); return qtyRows(30, 10); }, undefined, { loadTimeoutMs: 3e9, onError: (e) => reported.push(e) });
    const nReported = reported.length;
    process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
    const bigR = await big('Order.adjust', { qty: 3000 });
    delete process.env.ACTIONGATE_GUARD_ENFORCE;
    chk('★a load bound above the longest timer delay does not time a 20 ms load out (the 10× check still runs)', bigR.level === 'HIGH' && bigR.block === true && reported.length === nReported, JSON.stringify(bigR));
    delete process.env.ACTIONGATE_GUARD_TTL_MS;
    let lateCalls = 0;
    const gL = makeInputGuard(async () => { lateCalls++; await sleep(lateCalls === 1 ? 120 : 0); return qtyRows(40, 10); }, undefined, { loadTimeoutMs: 40, onError: () => {} });
    const slow = await gL('Order.adjust', { qty: 500 });
    await sleep(150);
    const late = await gL('Order.adjust', { qty: 500 });
    chk('a load that times out but arrives later is still used (a slow database is not starved)', slow.level === 'LOW' && late.level === 'HIGH' && lateCalls === 1, `slow=${slow.level} late=${late.level} loads=${lateCalls}`);
  }

  console.log('\n[14] the edges of the rules');
  {
    const L = (vals: any[], f = 'qty') => learnFromEvents(vals.map((v) => ({ key: 'K', fields: { [f]: v } })));
    const h30 = L(Array.from({ length: 30 }, (_, i) => i + 1));
    const C3 = { closedDomains: { 'K.grade': ['A', 'B', 'C'] } };
    chk('★closed sets compare whole values: "AB" and "XA" are not in [A, B, C]', guard({}, 'K', { grade: 'AB' }, C3).level === 'HIGH' && guard({}, 'K', { grade: 'XA' }, C3).level === 'HIGH');
    chk('★closed sets compare case-sensitively: "a" is not in [A, B, C]', guard({}, 'K', { grade: 'a' }, C3).level === 'HIGH');
    const under = { closedDomains: { 'A.x.items[].code': ['A'] } };
    chk('★an identifier declared on a list does not switch off the closed set declared inside it',
      ['A.x.items', 'A.x.items[]'].every((id) => guard({}, 'A.x', { items: [{ code: 'ZZZ' }] }, { ...under, identifierFields: [id] }).level === 'HIGH'
        && guard({}, 'A.x', { items: 'ZZZ' }, { ...under, identifierFields: [id] }).level === 'HIGH'
        && guard({}, 'A.x', { items: [{ code: 'A' }] }, { ...under, identifierFields: [id] }).level === 'NONE'));
    chk('… while an identifier on a path with nothing declared inside it is still not scored', guard(L(Array.from({ length: 30 }, (_, i) => ({ v: i + 1 })), 'ref'), 'K', { ref: { v: 9999 } }, { identifierFields: ['K.ref'] }).level === 'NONE');
    chk('★a closed set wins over an identifier declaration of the same field', guard({}, 'K', { grade: 'Z' }, { ...C3, identifierFields: ['K.grade'] }).level === 'HIGH');
    chk('a closed set declared without the action prefix applies to no action', guard({}, 'K', { grade: 'Z' }, { closedDomains: { grade: ['A'] } }).level === 'NONE');
    chk('★an identifier declaration of another action does not switch this one\'s 10× check off', guard(h30, 'K', { qty: 5000 }, { identifierFields: ['Other.qty'] }).level === 'HIGH');
    chk('★minNumericSamples Infinity is refused (TypeError), never a floor that switches HIGH off', (() => { try { guard(h30, 'K', { qty: 5000 }, { minNumericSamples: Infinity }); return false; } catch (e) { return e instanceof TypeError; } })());
    chk('★exactly 10× the largest magnitude is HIGH (30 → 300)', guard(h30, 'K', { qty: 300 }).level === 'HIGH');
    chk('★between 2× and 10× is MEDIUM (30 → 100)', guard(h30, 'K', { qty: 100 }).level === 'MEDIUM');
    chk('less than 2× beyond is LOW (30 → 45)', guard(h30, 'K', { qty: 45 }).level === 'LOW');
    chk('a non-number in a numeric field is MEDIUM ("abc", "x12", NaN)', ['abc', 'x12', NaN].every((v) => guard(h30, 'K', { qty: v }).level === 'MEDIUM'));
    chk('an all-negative field: -40 against -1..-30 is LOW (magnitude 1.3×)', guard(L(Array.from({ length: 30 }, (_, i) => -1 - i), 'adj'), 'K', { adj: -40 }).level === 'LOW');
    chk('0 in a field that held only positive values is MEDIUM', guard(L(Array.from({ length: 30 }, (_, i) => i + 5)), 'K', { qty: 0 }).level === 'MEDIUM');
    chk('a field with 80 % numbers is categorical; exactly 90 % is numeric',
      (L([...Array(80).fill(5), ...Array(20).fill('X')]) as any).K.qty.kind === 'categorical' && (L([...Array(90).fill(5), ...Array(10).fill('X')]) as any).K.qty.kind === 'numeric');
    const p39 = learnFromEvents(Array.from({ length: 60 }, (_, i) => ({ key: 'S', fields: { customer: i % 2 ? 'A' : 'B', amount: 100 + i } })));
    const g39 = guard(p39, 'S', { customer: 'NEW', amount: 999999 });
    chk('★reasons are sorted by severity even when the milder field comes first', g39.top?.field === 'amount' && g39.reasons[0].level === 'HIGH', JSON.stringify(g39.reasons.map((r) => r.field)));
    chk('the learner walks no deeper than the guard (depth 5 is not learned)', !('a.b.c.d.e.f' in ((learnFromEvents([{ key: 'K', fields: { a: { b: { c: { d: { e: { f: 1 } } } } } } }]) as any).K || {})));
    chk('a function value is nothing to judge', guard(h30, 'K', { qty: (() => 1) as any }).level === 'NONE');
    chk('an action named constructor has no profile in a plain object', guard({} as any, 'constructor', { name: 'x' }).level === 'NONE');
    let lower = false; try { await loadProfiles(mkPg([]).pg, { table: 'audit; drop table x' }); } catch (e: any) { lower = /identifier invalid/.test(String(e?.message)); }
    chk('★a lower-case injection in the table name is refused too', lower);
    process.env.ACTIONGATE_GUARD_ENFORCE = '1';
    chk('enforce mode needs exactly "true": "1" does not block an observed HIGH', (await makeInputGuard(mkPg(qtyRows(50, 10)).pg)('Order.adjust', { qty: 500 })).block === false);
    delete process.env.ACTIONGATE_GUARD_ENFORCE;
    process.env.ACTIONGATE_GUARD_TTL_MS = '-5';
    const T = mkPg(qtyRows(30, 10));
    const gT = makeInputGuard(T.pg);
    for (let i = 0; i < 5; i++) await gT('Order.adjust', { qty: 3 });
    delete process.env.ACTIONGATE_GUARD_TTL_MS;
    chk('a negative TTL falls back to the default (5 calls = 1 load)', T.st.calls === 1, `loads=${T.st.calls}`);
    const rowsI = qtyRows(50, 10);
    const I = mkPg(rowsI);
    const gI = makeInputGuard(I.pg);
    await gI('Order.adjust', { qty: 3 });
    rowsI.push(...Array.from({ length: 50 }, () => ({ event: 'Order.adjust', input: { qty: 500 } })));
    invalidateGuard();
    const rI = await gI('Order.adjust', { qty: 500 });
    chk('★invalidateGuard() after a finished load → the next call reloads and sees the corrected history', rI.level === 'NONE' && I.st.calls === 2, `level=${rI.level} loads=${I.st.calls}`);
  }

  console.log('\n[15] ★forms a handler reads as the number, inputs that share objects, a reporter that rejects');
  {
    const hist = learnFromEvents(Array.from({ length: 60 }, (_, i) => ({ key: 'Stock.adjust', fields: { items: [{ code: 'A', qty: 10 + i }] } })));
    const at = (qty: unknown) => guard(hist, 'Stock.adjust', { items: [{ code: 'A', qty }] });
    // A one-element list is read as its element at any depth of such lists (String() and Number() of [[[[[x]]]]] read x)
    for (const depth of [5, 8, 30]) {
      let v: unknown = 10000000; for (let i = 0; i < depth; i++) v = [v];
      chk(`★a value wrapped in ${depth} one-element lists → HIGH`, at(v).level === 'HIGH', JSON.stringify(at(v).top));
    }
    // parseFloat and parseInt read the number a string begins with
    for (const v of ['10000000abc', '1e7kg', '10000000 EA', '  10000000;', '+10000000.5x']) chk(`★"${v}" in a numeric field → HIGH (the number parseFloat reads)`, at(v).level === 'HIGH', JSON.stringify(at(v).top));
    for (const v of ['12abc', '15 EA', 'abc10000000']) chk(`"${v}" (a usual leading number, or none) stays MEDIUM`, at(v).level === 'MEDIUM', JSON.stringify(at(v).top));
    process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
    const rowsE = Array.from({ length: 60 }, (_, i) => ({ event: 'Stock.adjust', input: { items: [{ code: 'A', qty: 10 + i }] } }));
    const gE = makeInputGuard(mkPg(rowsE).pg);
    const blocked = await Promise.all([[[[[[10000000]]]]], '10000000abc', '1e7kg'].map((qty) => gE('Stock.adjust', { items: [{ code: 'A', qty }] })));
    const viaProto = await gE('Stock.adjust', { items: [JSON.parse('{"code":"A","__proto__":{"qty":10000000}}')] });
    chk('★under enforce mode all of them block, and so does a 10× amount under an own "__proto__" key', blocked.every((r) => r.block) && viaProto.block === true, JSON.stringify([...blocked, viaProto].map((r) => r.top)));
    delete process.env.ACTIONGATE_GUARD_ENFORCE;

    // Shared objects: five objects that each refer fifty times to the next make 50^4 paths. Each object counts how often its
    //  keys are listed; the walk stops after a bounded number of values and says so instead of walking every path
    let listings = 0;
    const counted = (o: object) => new Proxy(o, { ownKeys: (t) => { if (++listings > 400_000) throw new Error('walked per path'); return Reflect.ownKeys(t); } });
    const fan = (n: number, depth: number) => { let node: any = counted({ qty: 1 }); for (let d = 0; d < depth; d++) { const o: any = {}; for (let i = 0; i < n; i++) o[`k${i}`] = node; node = counted(o); } return node; };
    let thrown: unknown = null, dag: any = null;
    try { dag = guard({}, 'K', { m: fan(50, 4) }); } catch (e) { thrown = e; }
    chk('★an input whose objects are shared by 6,250,000 paths is not walked per path: bounded listings, MEDIUM "too large to check fully"',
      thrown === null && dag?.level === 'MEDIUM' && dag.reasons.some((r: any) => /reached again by more than 100000 paths/.test(r.msg || '')) && listings <= 200_000, JSON.stringify([String(thrown), listings, dag?.top]));
    listings = 0;
    let dagC: any = null; thrown = null;
    try { dagC = guard({}, 'K', { m: fan(50, 4), grade: 'A' }, { closedDomains: { 'K.grade': ['A'] } }); } catch (e) { thrown = e; }
    chk('… and HIGH (declared) when a closed set is declared for the action: what was not walked could hold a violation', thrown === null && dagC?.level === 'HIGH' && dagC?.top?.src === 'declared', JSON.stringify([String(thrown), dagC?.top]));
    const wide = { items: Array.from({ length: 200 }, (_, i) => ({ code: 'A', qty: 10 + (i % 50), note: 'n', lot: `L${i}` })) };
    chk('a large tree input below the bound is judged in full (200 lines × 4 fields → NONE)', guard(hist, 'Stock.adjust', wide).level === 'NONE');

    // A reporter that rejects (an async alert sender) is called when a load times out: the process survives and the caller is answered
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => { unhandled.push(e); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const gR = makeInputGuard(async () => new Promise<any[]>(() => {}), undefined, { loadTimeoutMs: 30, onError: async () => { throw new Error('alerting down'); } });
      const r = await gR('Order.adjust', { qty: 3 });
      const gR2 = makeInputGuard(async () => new Promise<any[]>(() => {}), undefined, { loadTimeoutMs: 30, onError: () => { throw new Error('sync alerting down'); } });
      const r2 = await gR2('Order.adjust', { qty: 3 });
      await new Promise((res) => setTimeout(res, 50));
      chk('★an onError that rejects or throws on a timed-out load: the caller gets its declarations-only verdict and no rejection goes unhandled',
        r.level === 'LOW' && r2.level === 'LOW' && unhandled.length === 0, JSON.stringify([r.top, unhandled.map(String)]));
    } finally { process.off('unhandledRejection', onUnhandled); }
  }

  console.log('\n[16] ★the walk bound is on paths that share objects, not on the size of a tree; lists a handler reads as a number; one read of a policy');
  {
    // A tree of distinct values (what JSON gives) is judged in full however many values it holds: only an object reached
    //  again by another path counts toward the bound
    const body = `{"mode":"ADD","grid":[${Array(200).fill(`[${Array(200).fill('[0,0]').join(',')}]`).join(',')}]}`;
    const tree = guard({}, 'Batch.post', JSON.parse(body), { closedDomains: { 'Batch.post.mode': ['ADD'] } });
    chk(`★a ${Math.round(body.length / 1024)} KB JSON tree (120,000 values, nothing shared) with a closed set declared → NONE, not "too large"`, tree.level === 'NONE', JSON.stringify(tree.top));
    const treeBad = guard({}, 'Batch.post', { ...JSON.parse(body), mode: 'DROP' }, { closedDomains: { 'Batch.post.mode': ['ADD'] } });
    chk('… and the declared field of that tree is still judged (mode DROP → HIGH declared)', treeBad.level === 'HIGH' && treeBad.top?.field === 'mode', JSON.stringify(treeBad.top));

    // parseFloat and parseInt read a list through String(): [10000000, 1] is "10000000,1", which they read as 10,000,000
    const hist = learnFromEvents(Array.from({ length: 60 }, (_, i) => ({ key: 'Stock.adjust', fields: { items: [{ code: 'A', qty: 10 + i }] } })));
    const at = (qty: unknown) => guard(hist, 'Stock.adjust', { items: [{ code: 'A', qty }] });
    for (const [label, v] of [['[10000000, 1]', [10000000, 1]], ['["10000000", "x"]', ['10000000', 'x']], ['[[10000000, 1]]', [[10000000, 1]]],
      ['[["1e7kg"], 2, 3]', [['1e7kg'], 2, 3]], ['["0x989680", 1]', ['0x989680', 1]]] as [string, unknown][]) {
      chk(`★qty ${label} → HIGH (the number parseFloat or parseInt reads from it)`, at(v).level === 'HIGH', JSON.stringify(at(v).top));
    }
    for (const [label, v] of [['[12, 13]', [12, 13]], ['[null, 10000000]', [null, 10000000]], ['[]', []], ['{"a":10000000}', { a: 10000000 }]] as [string, unknown][]) {
      chk(`qty ${label} (nothing a conversion reads as 10×) stays MEDIUM`, at(v).level === 'MEDIUM', JSON.stringify(at(v).top));
    }
    // parseInt without a radix reads a hexadecimal prefix that neither Number() (the whole string) nor parseFloat reads
    chk('★"0x989680zz" in a numeric field → HIGH (parseInt reads 10,000,000)', at('0x989680zz').level === 'HIGH', JSON.stringify(at('0x989680zz').top));
    process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
    const rowsE = Array.from({ length: 60 }, (_, i) => ({ event: 'Stock.adjust', input: { items: [{ code: 'A', qty: 10 + i }] } }));
    const gE = makeInputGuard(mkPg(rowsE).pg);
    const lists = await Promise.all([[10000000, 1], ['10000000', 'x'], [[10000000, 1]]].map((qty) => gE('Stock.adjust', { items: [{ code: 'A', qty }] })));
    chk('★under enforce mode those lists block', lists.every((r) => r.block === true), JSON.stringify(lists.map((r) => r.top)));
    delete process.env.ACTIONGATE_GUARD_ENFORCE;

    // The policy is read once, when it is checked: a getter that answers the check one way and the walk another is not obeyed twice
    const qtyHist = learnFromEvents(qtyRows(60, 50).map((r) => ({ key: r.event, fields: r.input })));
    let reads = 0;
    const tricky = Object.defineProperty({}, 'identifierFields', { enumerable: true, get() { reads++; return reads <= 1 ? [] : 'Order.adjust.qty'; } });
    let r: any = null, thrown: unknown = null;
    try { r = guard(qtyHist, 'Order.adjust', { qty: 3000 }, tricky as any); } catch (e) { thrown = e; }
    chk('★a policy getter is read once: the 10× amount is judged by what was checked (HIGH), not switched off by a second read', thrown === null && r?.level === 'HIGH' && reads === 1, JSON.stringify([String(thrown), reads, r?.top]));
    let readsG = 0;
    const trickyG = Object.defineProperty({}, 'identifierFields', { enumerable: true, get() { readsG++; return readsG <= 1 ? [] : 'Order.adjust.qty'; } });
    process.env.ACTIONGATE_GUARD_ENFORCE = 'true';
    const gT = makeInputGuard(mkPg(qtyRows(60, 50)).pg, trickyG as any);
    const rT = await gT('Order.adjust', { qty: 3000 });
    delete process.env.ACTIONGATE_GUARD_ENFORCE;
    chk('… and makeInputGuard keeps the copy it checked (the 10× amount blocks under enforce mode)', rT.block === true && readsG === 1, JSON.stringify([readsG, rT.top]));
  }

  console.log(`\n${pass}/${tot} PASS`);
  process.exit(pass === tot ? 0 : 1);
})().catch((e) => { console.error('ERR', e); process.exit(1); });
