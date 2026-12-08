// examples/library (node graph) — drives compileGraph with an injected library catalog.
//  ★Domain independence: with zero compiler edits, a library graph (BRANCH domain) → hreq → passes the injected gates.
//   (verified first on another host domain — here the second domain proves the swap)
//  Run: node examples/library/nodegraph.mjs   (no DB, no build — pure compile and verification)
import { compileGraph, validateHreq, genHandler, verifyHandler } from '../../packages/authoring/src/index.mjs';

// ── domain swap: the library's closed catalog (same as authoring.mjs) — never enters the compiler (wiring only) ──
const wl = {
  book: { pk: 'book_id', list: ['book_id', 'title', 'branch_code'], insert: ['title', 'branch_code'], update: ['title', 'branch_code'], softDeleteCol: 'is_removed' },
  loan: { pk: 'loan_id', list: ['loan_id', 'book_id', 'member_id', 'branch_code'], insert: ['book_id', 'member_id', 'branch_code'], update: ['member_id'], hardDelete: true },
};
const perms = { BOOK_VIEW: { write: false }, BOOK_EDIT: { write: true }, LOAN_MANAGE: { write: true }, LOAN_CANCEL: { write: true } };
const cat = { wl, perms, schema: 'library', runtimeImport: '@cosmo-loop/action-gate' };

let pass = 0, tot = 0;
const chk = (l, c, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

console.log('== examples/library (node graph) — compileGraph with the library injected (wiring = declaration) ==\n');

// [1] query graph: books per branch (the filter value comes only from a wired input)
const browse = {
  nodes: [
    { id: 'in_br', type: 'input', field: 'branch', dataType: 'string' },
    { id: 'tbl', type: 'table', table: 'book' },
    { id: 'cols', type: 'columns', cols: ['book_id', 'title', 'branch_code'] },
    { id: 'flt', type: 'filter', col: 'branch_code' },
    { id: 'srt', type: 'sort', col: 'title' },
    { id: 'out', type: 'output', kind: 'query', name: 'Book.browse', permission: 'BOOK_VIEW', desc: 'books per branch (node graph)' },
  ],
  edges: [
    { from: 'in_br', to: 'flt' }, { from: 'tbl', to: 'out' }, { from: 'cols', to: 'out' },
    { from: 'flt', to: 'out' }, { from: 'srt', to: 'out' },
  ],
};
{
  const { hreq, errors } = compileGraph(browse);
  chk('[1] query graph compiles', errors.length === 0, hreq?.name);
  const ve = validateHreq(hreq, cat);
  chk('[1] validateHreq (library catalog) passes', ve.length === 0, ve.join('; '));
  const src = genHandler(hreq, cat);
  chk('[1] genHandler (schema=library) + verifyHandler pass', verifyHandler(src).length === 0 && src.includes('library.book'), 'FROM library.book');
  chk('[1] ★structural property: filter.input ⊆ declared input', hreq.pg.filters.every((f) => Object.keys(hreq.input).includes(f.input)));
}

// [2] command graph: register a loan (input→output `as`=column wiring is the values map)
const lend = {
  nodes: [
    { id: 'in_book', type: 'input', field: 'bookId', dataType: 'number', required: true },
    { id: 'in_mem', type: 'input', field: 'memberId', dataType: 'number', required: true },
    { id: 'in_br', type: 'input', field: 'branch', dataType: 'string', required: true },
    { id: 'tbl', type: 'table', table: 'loan' },
    { id: 'out', type: 'output', kind: 'command', name: 'Loan.register', permission: 'LOAN_MANAGE', desc: 'register a loan (node graph)' },
  ],
  edges: [
    { from: 'tbl', to: 'out' }, { from: 'in_book', to: 'out', as: 'book_id' },
    { from: 'in_mem', to: 'out', as: 'member_id' }, { from: 'in_br', to: 'out', as: 'branch_code' },
  ],
};
{
  const { hreq, errors } = compileGraph(lend);
  chk('[2] command graph compiles', errors.length === 0, hreq?.name);
  const ve = validateHreq(hreq, cat);
  chk('[2] validateHreq passes (incl. write-grade perm check)', ve.length === 0, ve.join('; '));
  const src = genHandler(hreq, cat);
  chk('[2] genHandler + verifyHandler pass', verifyHandler(src).length === 0 && src.includes('library.loan'), 'INSERT library.loan');
}

// [3] negative — the compiler detects wiring violations (domain-independent structural checks).
//     (regexes match the compiler's own messages)
{
  const g1 = JSON.parse(JSON.stringify(browse)); g1.nodes[0].type = 'superNode';
  chk('[3] fabricated node type blocked', compileGraph(g1).errors.length > 0);
  const g2 = JSON.parse(JSON.stringify(browse)); g2.edges = g2.edges.filter((e) => e.to !== 'flt');
  chk('[3] filter without an inbound edge (no value source) blocked', compileGraph(g2).errors.some((x) => /exactly one incoming edge, from an input node/.test(x)));
  const g3 = JSON.parse(JSON.stringify(lend)); g3.edges = g3.edges.filter((e) => e.from !== 'in_br');
  chk('[3] orphan input (dead port) blocked', compileGraph(g3).errors.some((x) => /orphan input/.test(x)));
  const g4 = JSON.parse(JSON.stringify(browse)); g4.edges = g4.edges.filter((e) => e.from !== 'srt');
  const r4 = compileGraph(g4);
  chk('[3] unwired sort node blocked (a stray on the canvas is not an ordering)', r4.hreq === null && r4.errors.some((x) => /sort node not wired: srt/.test(x)), r4.errors.join('; '));
  for (const field of ['b]); void ([0', 'branch-code', 'toString', '__proto__']) {
    const g = JSON.parse(JSON.stringify(browse)); g.nodes[0].field = field;
    chk(`[3] input field ${JSON.stringify(field)} blocked by the identifier rule`, compileGraph(g).errors.some((x) => /input field must be a plain identifier/.test(x)));
  }
  for (const as of ['member_id, tenant_id', 'Member', 'order']) {
    const g = JSON.parse(JSON.stringify(lend)); g.edges.find((e) => e.from === 'in_mem').as = as;
    chk(`[3] as ${JSON.stringify(as)} blocked by the identifier rule`, compileGraph(g).errors.some((x) => /as must be a lower-case unquoted SQL identifier/.test(x)));
  }
  const g5 = JSON.parse(JSON.stringify(browse)); g5.nodes.find((n) => n.id === 'flt').id = 'constructor'; g5.edges.forEach((e) => { if (e.to === 'flt') e.to = 'constructor'; if (e.from === 'flt') e.from = 'constructor'; });
  chk('[3] node id "constructor" is an ordinary id (no false duplicate)', compileGraph(g5).errors.length === 0, compileGraph(g5).errors.join('; '));
  const g6 = JSON.parse(JSON.stringify(lend)); g6.edges.find((e) => e.from === 'in_mem').as = 'constructor';
  chk('[3] as "constructor" is not reported as wired twice', !compileGraph(g6).errors.some((x) => /wired twice/.test(x)), compileGraph(g6).errors.join('; '));
}

// [4] layer separation — a table outside the catalog compiles, then validateHreq (injected catalog) blocks it
{
  const g = JSON.parse(JSON.stringify(browse));
  g.nodes.find((n) => n.type === 'table').table = 'secret_vault';
  const { hreq, errors } = compileGraph(g);
  chk('[4] layer separation: catalog violations belong to validateHreq', errors.length === 0 && validateHreq(hreq, cat).some((x) => /not in the catalogue/.test(x)));
}

console.log(`\n${pass}/${tot} PASS${pass === tot ? ' — compiler untouched, library domain injected only' : ' ❌'}`);
process.exit(pass === tot ? 0 : 1);
