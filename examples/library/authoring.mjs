// examples/library (authoring) — drives @cosmo-loop/action-gate-authoring with an injected library catalog (full CRUD).
//  ★Code-identical to the hospital example (examples/hospital/authoring.mjs); **only the data is the library's**
//   (schema library) = full-CRUD generation proven domain-independent on a second domain. The generated handlers are
//   tenant-scoped only: the library's BRANCH scope dimension is not enforced by generated code.
//   Zero edits to the generator (genHandler·validateHreq·verifyHandler).
//  Run: node examples/library/authoring.mjs   (no DB, no build — pure generation and verification)
import { genHandler, validateHreq, verifyHandler, OPS, INPUT_TYPES, NODE_TYPES } from '../../packages/authoring/src/index.mjs';

// ── domain swap: the library's closed catalog (same shape as the hospital's, library data) ──
const wl = {
  book: { pk: 'book_id', list: ['book_id', 'title', 'branch_code'], insert: ['title', 'branch_code'], update: ['title', 'branch_code'], softDeleteCol: 'is_removed' },
  loan: { pk: 'loan_id', list: ['loan_id', 'book_id', 'member_id', 'branch_code'], insert: ['book_id', 'member_id', 'branch_code'], update: ['member_id'], hardDelete: true },
};
const perms = { BOOK_VIEW: { write: false }, BOOK_EDIT: { write: true }, LOAN_MANAGE: { write: true }, LOAN_CANCEL: { write: true } };
const cat = { wl, schema: 'library', runtimeImport: '@cosmo-loop/action-gate' };

let pass = 0, tot = 0;
const chk = (l, c, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

console.log('== examples/library (authoring) — @cosmo-loop/action-gate-authoring with the library catalog injected (full CRUD) ==\n');

const bookList = {
  name: 'Book.listView', kind: 'query', permission: 'BOOK_VIEW',
  input: { branch: { type: 'string' } },
  pg: { op: 'listScoped', table: 'book', columns: ['book_id', 'title', 'branch_code'], orderBy: 'title', filters: [{ col: 'branch_code', input: 'branch' }] },
};
const bookDetail = { // getScoped = single-row detail
  name: 'Book.detail', kind: 'query', permission: 'BOOK_VIEW',
  input: { bookId: { type: 'number', required: true } },
  pg: { op: 'getScoped', table: 'book', key: 'bookId', columns: ['book_id', 'title', 'branch_code'] },
};
const loanCheckout = { // insertScoped
  name: 'Loan.checkout', kind: 'command', permission: 'LOAN_MANAGE',
  input: { bookId: { type: 'number', required: true }, memberId: { type: 'number', required: true }, branch: { type: 'string', required: true } },
  pg: { op: 'insertScoped', table: 'loan', values: { book_id: 'bookId', member_id: 'memberId', branch_code: 'branch' } },
};
const bookReshelve = { // updateScoped
  name: 'Book.reshelve', kind: 'command', permission: 'BOOK_EDIT',
  input: { bookId: { type: 'number', required: true }, branch: { type: 'string', required: true } },
  pg: { op: 'updateScoped', table: 'book', key: 'bookId', set: { branch_code: 'branch' } },
};
const bookRemove = { // deleteScoped soft (mode omitted → soft) — book.softDeleteCol=is_removed
  name: 'Book.remove', kind: 'command', permission: 'BOOK_EDIT',
  input: { bookId: { type: 'number', required: true } },
  pg: { op: 'deleteScoped', table: 'book', key: 'bookId' },
};
const loanCancel = { // deleteScoped hard (opt-in) — loan.hardDelete=true
  name: 'Loan.cancel', kind: 'command', permission: 'LOAN_CANCEL',
  input: { loanId: { type: 'number', required: true } },
  pg: { op: 'deleteScoped', table: 'loan', key: 'loanId', mode: 'hard' },
};

console.log('[0] input gate validateHreq (library catalog) — 5 ops');
chk('Book.listView (list) → passes', validateHreq(bookList, { wl, perms }).length === 0);
chk('Book.detail (get) → passes', validateHreq(bookDetail, { wl, perms }).length === 0, validateHreq(bookDetail, { wl, perms }).join('; '));
chk('Loan.checkout (insert) → passes', validateHreq(loanCheckout, { wl, perms }).length === 0, validateHreq(loanCheckout, { wl, perms }).join('; '));
chk('Book.reshelve (update) → passes', validateHreq(bookReshelve, { wl, perms }).length === 0, validateHreq(bookReshelve, { wl, perms }).join('; '));
chk('Book.remove (delete soft) → passes', validateHreq(bookRemove, { wl, perms }).length === 0, validateHreq(bookRemove, { wl, perms }).join('; '));
chk('Loan.cancel (delete hard) → passes', validateHreq(loanCancel, { wl, perms }).length === 0, validateHreq(loanCancel, { wl, perms }).join('; '));

console.log('\n[1] generation genHandler (library schema injected)');
const listSrc = genHandler(bookList, cat);
const detailSrc = genHandler(bookDetail, cat);
const insertSrc = genHandler(loanCheckout, cat);
const updateSrc = genHandler(bookReshelve, cat);
const softSrc = genHandler(bookRemove, cat);
const hardSrc = genHandler(loanCancel, cat);
chk('list → library.book SELECT', listSrc.includes('FROM library.book') && listSrc.includes('defineHandler'));
chk('get → single row WHERE t.book_id = $2', detailSrc.includes('WHERE t.book_id = $2') && detailSrc.includes('rows[0] ?? null'));
chk('insert → library.loan INSERT + @cosmo-loop/action-gate import', insertSrc.includes('INSERT INTO library.loan') && insertSrc.includes("from '@cosmo-loop/action-gate'"));
chk('update → library.book UPDATE + tenant guard', updateSrc.includes('UPDATE library.book t') && updateSrc.includes('t.tenant_id = me.tenant_id'));
chk('delete soft → is_removed = true UPDATE + tenant guard', softSrc.includes('SET is_removed = true') && softSrc.includes('t.tenant_id = me.tenant_id'));
chk('delete hard → DELETE FROM library.loan + tenant guard', hardSrc.includes('DELETE FROM library.loan t') && hardSrc.includes('t.tenant_id = me.tenant_id'));
chk('the 3 generated commands state scopeExempt per op', /scopeExempt: 'updateScoped=/.test(updateSrc) && /scopeExempt: 'deleteScoped=/.test(softSrc) && /scopeExempt: 'deleteScoped=/.test(hardSrc));

console.log('\n[2] output gate verifyHandler (re-checks the generated source) — 0 violations across 6');
for (const [n, s] of [['list', listSrc], ['get', detailSrc], ['insert', insertSrc], ['update', updateSrc], ['soft', softSrc], ['hard', hardSrc]]) {
  chk(`${n} → 0 violations`, verifyHandler(s).length === 0, verifyHandler(s).join('; '));
}

console.log('\n[negative] the gates are not vacuous — domain-independent blocking + fail-safe delete policy');
chk('table outside the catalog → validateHreq rejects', validateHreq({ name: 'X.y', kind: 'query', pg: { op: 'listScoped', table: 'secret', columns: ['x'] } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)));
chk('write op (update) with a read-only perm → rejected', validateHreq({ ...bookReshelve, permission: 'BOOK_VIEW' }, { wl, perms }).some((m) => /read-only permission/.test(m)));
chk('update column outside the catalog (book_id) → rejected', validateHreq({ ...bookReshelve, pg: { op: 'updateScoped', table: 'book', key: 'bookId', set: { book_id: 'branch' } } }, { wl, perms }).some((m) => /not in the catalogue/.test(m)));
chk('soft delete on a table without softDeleteCol (loan) → rejected', validateHreq({ name: 'Loan.softdel', kind: 'command', permission: 'LOAN_CANCEL', input: { loanId: { type: 'number' } }, pg: { op: 'deleteScoped', table: 'loan', key: 'loanId' } }, { wl, perms }).some((m) => /does not allow soft delete/.test(m)));
chk('hard delete on a table that did not opt in (book) → rejected', validateHreq({ ...bookRemove, pg: { op: 'deleteScoped', table: 'book', key: 'bookId', mode: 'hard' } }, { wl, perms }).some((m) => /does not allow hard delete/.test(m)));
chk('generated source with string interpolation injected → verifyHandler blocks', verifyHandler(listSrc.replace('ctx.db(`SELECT', 'ctx.db(`SELECT ${input.branch}')).length > 0);
chk('UPDATE tampered to drop the tenant guard → verifyHandler blocks', verifyHandler(updateSrc.replace('AND t.tenant_id = me.tenant_id', '')).some((m) => /tenant guard/.test(m)));
chk('no catalog injected → genHandler throws', (() => { try { genHandler(loanCheckout, { schema: 'x' }); return false; } catch { return true; } })());

console.log('\n[3] hardening — every string that reaches generated code is allow-listed, and genHandler re-checks on its own');
const throws = (fn, re) => { try { fn(); return false; } catch (err) { return re ? re.test(err.message) : true; } };
const errsOf = (h, c = { wl, perms }) => { try { return validateHreq(h, c); } catch (err) { return [`THREW ${err.message}`]; } };
const has = (h, re, c) => errsOf(h, c).some((m) => re.test(m));
const withInputKey = (k) => ({ ...bookList, input: { [k]: { type: 'string' } }, pg: { ...bookList.pg, filters: [{ col: 'branch_code', input: k }] } });
// input keys: code-shaped keys are refused by both gates, never copied into code
for (const k of ['b]); await ctx.db(`DELETE FROM library.loan`, []); void ([0', 'patient-id', 'a.b', '1st', '__proto__', 'toString', 'constructor', "x'y"]) {
  chk(`input key ${JSON.stringify(k).slice(0, 30)} → validateHreq rejects`, has(withInputKey(k), /input key must be a plain identifier/));
  chk(`input key ${JSON.stringify(k).slice(0, 30)} → genHandler throws`, throws(() => genHandler(withInputKey(k), cat)));
}
chk('generated code reads inputs as input["key"] (no input.<key> in code)', listSrc.includes('input["branch"]') && !/input\.branch/.test(listSrc) && insertSrc.includes('input["memberId"]'));
// genHandler without validateHreq: refuses what the input gate refuses, an unknown op never reaches a write branch
const bad = {
  'unknown op (typo)': { ...bookList, pg: { ...bookList.pg, op: 'listscoped' } },
  'hard delete without opt-in': { ...bookRemove, pg: { ...bookRemove.pg, mode: 'hard' } },
  'column not in the catalogue': { ...bookList, pg: { ...bookList.pg, columns: ['book_id', '(SELECT 1) AS x'] } },
  'table not in the catalogue': { ...bookList, pg: { ...bookList.pg, table: 'app_user', columns: ['password_hash'] } },
  'name with a quote': { ...bookList, name: "Book.list', run: null, x: '" },
  'query without permission': { ...bookList, permission: undefined },
  'write op declared as a query': { ...loanCancel, kind: 'query' },
};
for (const [label, h] of Object.entries(bad)) chk(`genHandler(${label}) throws`, throws(() => genHandler(h, cat), /invalid hreq/));
chk('genHandler also checks the permission catalogue when cat.perms is given', throws(() => genHandler({ ...bookReshelve, permission: 'BOOK_VIEW' }, { ...cat, perms }), /read-only permission/));
// closed spec: unknown keys, malformed filters, unused inputs, a permission for queries
chk('filters given as an object → rejected', has({ ...bookList, pg: { ...bookList.pg, filters: { col: 'branch_code', input: 'branch' } } }, /filters must be a non-empty array/));
chk('empty filters → rejected', has({ ...bookList, pg: { ...bookList.pg, filters: [] } }, /filters must be a non-empty array/));
chk('legacy single filter key → unknown pg key', has({ ...bookList, pg: { ...bookList.pg, filters: undefined, filter: { col: 'branch_code', input: 'branch' } } }, /unknown pg key filter/));
chk('filter with an extra key → rejected', has({ ...bookList, pg: { ...bookList.pg, filters: [{ col: 'branch_code', input: 'branch', op: '>' }] } }, /filter: unknown key op/));
chk('typo pg key (where) → rejected', has({ ...bookList, pg: { ...bookList.pg, where: 'x' } }, /unknown pg key where/));
chk('unknown pg keys (limit) → rejected', has({ ...bookList, pg: { ...bookList.pg, limit: 5 } }, /unknown pg key limit/));
chk('unknown top-level key (scope) → rejected', has({ ...bookList, scope: { type: 'BRANCH', field: 'branch' } }, /unknown hreq key: scope/));
chk('mode on a non-delete op → rejected', has({ ...bookList, pg: { ...bookList.pg, mode: 'hard' } }, /unknown pg key mode/));
chk('listScoped declared as a command → rejected', has({ ...bookList, kind: 'command', permission: 'BOOK_EDIT' }, /listScoped requires kind=query/));
chk('declared input nothing uses → rejected', has({ ...bookDetail, input: { ...bookDetail.input, branch: { type: 'string' } } }, /input branch is declared but not used/));
chk('query without permission → rejected', has({ ...bookList, permission: undefined }, /permission is required/));
chk('unknown key in an input field → rejected', has({ ...bookDetail, input: { bookId: { type: 'number', required: true, default: 1 } } }, /input\.bookId: unknown key default/));
chk('values writing tenant_id → rejected', has({ ...loanCheckout, pg: { ...loanCheckout.pg, values: { ...loanCheckout.pg.values, tenant_id: 'branch' } } }, /may not write tenant_id/));
// own-property lookups: prototype names are not catalogue members, and nothing throws
chk('table "constructor" → error list, no TypeError', has({ ...bookList, pg: { ...bookList.pg, table: 'constructor' } }, /pg\.table not in the catalogue/));
chk('table "__proto__" (insert) → error list, no TypeError', has({ ...loanCheckout, pg: { ...loanCheckout.pg, table: '__proto__' } }, /pg\.table not in the catalogue/));
chk('permission "toString" → not in the catalogue', has({ ...bookList, permission: 'toString' }, /permission not in the catalogue/));
chk('permission "constructor" → not in the catalogue', has({ ...bookList, permission: 'constructor' }, /permission not in the catalogue/));
chk('insert on a table declared without insert → error list, no TypeError', has({ ...loanCheckout, pg: { op: 'insertScoped', table: 'ro', values: { a: 'bookId' } }, input: { bookId: { type: 'number' } } }, /does not allow insert/, { wl: { ...wl, ro: { pk: 'id', list: ['id', 'a'] } }, perms }));
// catalogue identifiers and the import path are allow-listed too (lower-case unquoted SQL identifiers)
const shop = (entry) => ({ wl: { item: { pk: 'id', list: ['id'], ...entry } }, perms: { P: { write: false } } });
const itemList = { name: 'Item.list', kind: 'query', permission: 'P', pg: { op: 'listScoped', table: 'item', columns: ['id'] } };
chk('camelCase catalogue column → rejected', has(itemList, /lower-case unquoted SQL identifier: createdAt/, shop({ list: ['id', 'createdAt'] })));
chk('reserved-word catalogue column (order) → rejected', has(itemList, /lower-case unquoted SQL identifier: order/, shop({ list: ['id', 'order'] })));
chk('catalogue column carrying SQL → genHandler throws', throws(() => genHandler(itemList, { wl: { item: { pk: 'id', list: ['id', 'name, (SELECT 1) AS x'] } }, schema: 'shop' })));
chk('runtimeImport with a quote → genHandler throws', throws(() => genHandler(itemList, { wl: shop({}).wl, schema: 'shop', runtimeImport: "x'; import 'node:child_process" }), /runtimeImport/));
// optional filter: an absent input means no filter; soft-deleted rows are excluded from reads and updates
chk('optional filter → (col = $n OR $n IS NULL) with input ?? null', listSrc.includes('(t.branch_code = $2 OR $2 IS NULL)') && listSrc.includes('input["branch"] ?? null'));
const reqList = genHandler({ ...bookList, input: { branch: { type: 'string', required: true } } }, cat);
chk('required filter → plain equality', reqList.includes('t.branch_code = $2') && !reqList.includes('IS NULL'));
chk('soft-deleted rows excluded from list, detail, update and re-delete', [listSrc, detailSrc, updateSrc, softSrc].every((s) => s.includes('t.is_removed IS NOT TRUE')));
chk('no soft-delete column → no such predicate (loan)', !insertSrc.includes('IS NOT TRUE') && !hardSrc.includes('IS NOT TRUE'));
// principal id: checked, never silently coerced
chk('generated code refuses a non-canonical principal id', [listSrc, insertSrc, hardSrc].every((s) => s.includes('const uid = Number(ctx.user.id);') && s.includes('String(uid) !== String(ctx.user.id)')));
// grammar arrays are shared by every caller: frozen
chk('OPS, INPUT_TYPES and NODE_TYPES are frozen', Object.isFrozen(OPS) && Object.isFrozen(INPUT_TYPES) && Object.isFrozen(NODE_TYPES));

console.log('\n[4] output gate — code and SQL checked apart; write SQL implies a command; no host-specific names');
const descSrc = (desc) => genHandler({ ...bookList, desc }, cat);
for (const d of ['Approve a purchase request', 'Grant a discount on an order', 'Truncate the name to 20 chars', 'amount in ${currency}', 'drop-off point; see /* notes */']) {
  chk(`desc ${JSON.stringify(d)} → 0 violations`, verifyHandler(descSrc(d)).length === 0, verifyHandler(descSrc(d)).join('; '));
}
const reqCat = { wl: { request: { pk: 'request_id', list: ['request_id', 'title', 'actor'] } }, schema: 'film' };
const reqSrc = genHandler({ name: 'Request.list', kind: 'query', permission: 'P', input: { actor: { type: 'string' } }, pg: { op: 'listScoped', table: 'request', columns: ['request_id', 'title'], filters: [{ col: 'actor', input: 'actor' }] } }, reqCat);
chk('table named request and input key actor → 0 violations', verifyHandler(reqSrc).length === 0, verifyHandler(reqSrc).join('; '));
chk('DELETE in a handler flipped to kind query → blocked', verifyHandler(hardSrc.replace("kind: 'command'", "kind: 'query'")).some((m) => /requires kind: 'command'/.test(m)));
chk('data-modifying CTE in a query → blocked', verifyHandler(listSrc.replace('SELECT t.book_id', 'WITH x AS (DELETE FROM library.book RETURNING 1) SELECT t.book_id')).some((m) => /requires kind: 'command'/.test(m)));
chk('SQL built by concatenation → blocked', verifyHandler(listSrc.replace(/ctx\.db\(`[\s\S]*?`/, "ctx.db('SELECT * FROM library.book WHERE x = ' + input.branch")).some((m) => /template literal and a parameter array/.test(m)));
chk('a pg driver instead of ctx.db → blocked', verifyHandler(listSrc.replace('return rows;', "const { Client } = await import('pg'); new Client(); return rows;")).length >= 2);
chk('process[\'env\'] → blocked', verifyHandler(listSrc.replace('return rows;', "const e = process['env']; return rows;")).some((m) => /process/.test(m)));
chk('guard text only inside a JS comment → blocked', verifyHandler(updateSrc.replace('AND t.tenant_id = me.tenant_id', '').replace('async run', '/* t.tenant_id = me.tenant_id */ async run')).some((m) => /tenant guard/.test(m)));
chk('kind declared twice (query after command) → blocked', verifyHandler(hardSrc.replace("permission: 'LOAN_CANCEL',", "permission: 'LOAN_CANCEL',\n  kind: 'query',")).some((m) => /kind is declared more than once/.test(m)));
chk('SQL comment in a statement → blocked', verifyHandler(listSrc.replace('ORDER BY', '-- x\nORDER BY')).some((m) => /SQL comments/.test(m)));
chk('quoted identifier → blocked', verifyHandler(listSrc.replace('FROM library.book t', 'FROM "library"."book" t')).some((m) => /quoted identifiers/.test(m)));
chk('COPY ... TO PROGRAM → blocked', verifyHandler(listSrc.replace('SELECT t.book_id', 'COPY (SELECT 1) TO PROGRAM \'id\'; SELECT t.book_id')).length > 0);
// the pk reaches the returned object; it is emitted as a quoted key and a bracket read, never as code
for (const pk of ['name', 'kind', 'input', 'permission', 'process', 'request', 'console']) {
  const pkCat = { wl: { t1: { pk, list: [pk, 'a'], insert: ['a'], update: ['a'], softDeleteCol: 'gone' } }, schema: 'shop' };
  const ops = [
    { name: 'Item.add', kind: 'command', permission: 'E', input: { a: { type: 'string' } }, pg: { op: 'insertScoped', table: 't1', values: { a: 'a' } } },
    { name: 'Item.edit', kind: 'command', permission: 'E', input: { id: { type: 'string', required: true }, a: { type: 'string' } }, pg: { op: 'updateScoped', table: 't1', key: 'id', set: { a: 'a' } } },
    { name: 'Item.remove', kind: 'command', permission: 'E', input: { id: { type: 'string', required: true } }, pg: { op: 'deleteScoped', table: 't1', key: 'id' } },
  ].map((h) => verifyHandler(genHandler(h, pkCat)));
  chk(`pk ${JSON.stringify(pk)} → insert, update and delete output passes the gate`, ops.every((v) => v.length === 0), ops.flat().join('; '));
}
chk('pk is returned as a quoted key with a bracket read', insertSrc.includes('"loan_id": rows[0]?.["loan_id"] ?? null'));
// constructs the text scan cannot model are refused rather than interpreted
chk('regex literal hiding process between quotes → blocked', verifyHandler(listSrc.replace('return rows;', "const q = /'/; const e = process.env; const z = /'/; return rows;")).some((m) => /'\/' in code/.test(m)));
chk('ctx.db aliased (const d = ctx.db) → blocked', verifyHandler(listSrc.replace('return rows;', "const d = ctx.db; await d('DELETE FROM library.book', []); return rows;")).some((m) => /ctx may only be used/.test(m)));
chk("ctx['db'](...) → blocked", verifyHandler(listSrc.replace('return rows;', "await ctx['db']('DELETE FROM library.book', []); return rows;")).some((m) => /ctx may only be used/.test(m)));
chk('a second ctx.db call → blocked', verifyHandler(listSrc.replace('return rows;', 'await ctx.db(`SELECT 1 FROM library.app_user me WHERE me.user_id = $1`, [uid]); return rows;')).some((m) => /exactly one ctx\.db/.test(m)));
// the key selects one row: an optional key would bind NULL and silently match nothing
for (const [l, h] of [['detail', bookDetail], ['update', bookReshelve], ['delete', bookRemove]]) {
  const k = h.pg.key;
  chk(`${l} with an optional key input → rejected`, has({ ...h, input: { ...h.input, [k]: { type: h.input[k].type } } }, /key input .* must be required: true/));
  chk(`${l} with an optional key input → genHandler throws`, throws(() => genHandler({ ...h, input: { ...h.input, [k]: { type: h.input[k].type } } }, cat)));
}

console.log(`\n${pass}/${tot} PASS — same generator as the hospital example, only the library catalog injected (schema library) · full CRUD, domain-independent`);
process.exit(pass === tot ? 0 : 1);
