// @cosmo-loop/action-gate-authoring — visual node authoring compiler. Graph (nodes + edges) → hreq, deterministically.
//  ★ Domain-agnostic: the compiler validates wiring (structure) only — catalog checks (table/columns/permission) stay
//   in validateHreq alone (single gate of record, layered separation). Zero domain knowledge.
//  ★ Key property: filter/values values come only from wired input nodes, and the hreq.input declaration itself is
//   derived from the wiring → an 'undeclared input reference (hallucination)' is structurally impossible on the graph surface.
//  Supported ops = listScoped · insertScoped (the two the graph surface needs first — update/delete/get nodes are a later extension).
//  Keep this algorithm identical to any host-side consumer of compile-graph.
//
//  Six node types / edge legality (this table is also the acyclicity proof: output has no outgoing edges, filter's only incoming edge is from input):
//   input   { id, type:'input', field, dataType, required? }  → filter | output (as=column, command only)
//   table   { id, type:'table', table }                        → output
//   columns { id, type:'columns', cols:[...] }                 → output (query only)
//   filter  { id, type:'filter', col }                         → output (query only, exactly 1 incoming edge, from input)
//   sort    { id, type:'sort', col }                           → output (query only, ≤1, must be wired)
//   output  { id, type:'output', kind, name, permission, desc? } (exactly 1 per graph)

import { isInputKey, isSqlIdent } from './grammar.mjs';

export const NODE_TYPES = Object.freeze(['input', 'table', 'columns', 'filter', 'sort', 'output']);

export function compileGraph(g) {
  const e = [];
  const nodes = Array.isArray(g?.nodes) ? g.nodes : [];
  const edges = Array.isArray(g?.edges) ? g.edges : [];
  if (!nodes.length) e.push('nodes array is required');

  // Maps, not plain objects: an id, field or column named like an Object.prototype member must not collide with it.
  const byId = new Map();
  for (const n of nodes) {
    if (!n?.id || typeof n.id !== 'string') { e.push('node id is required'); continue; }
    if (byId.has(n.id)) e.push(`duplicate node id: ${n.id}`);
    if (!NODE_TYPES.includes(n.type)) e.push(`invalid node type (fabricated): ${n.id}=${n.type}`);
    byId.set(n.id, n);
  }
  for (const ed of edges) {
    if (!byId.has(ed?.from)) e.push(`edge from a nonexistent node: ${ed?.from}`);
    if (!byId.has(ed?.to)) e.push(`edge to a nonexistent node: ${ed?.to}`);
  }
  if (e.length) return { hreq: null, errors: e };

  const of = (t) => nodes.filter((n) => n.type === t);
  const into = (id) => edges.filter((ed) => ed.to === id);
  const outof = (id) => edges.filter((ed) => ed.from === id);

  const outs = of('output');
  if (outs.length !== 1) return { hreq: null, errors: [`exactly one output node is required (found ${outs.length})`] };
  const out = outs[0];
  const kind = out.kind;
  if (kind !== 'query' && kind !== 'command') e.push("output.kind must be 'query'|'command'");

  const tables = of('table');
  if (tables.length !== 1) e.push(`exactly one table node is required (found ${tables.length})`);
  const table = tables[0];
  if (table && !outof(table.id).some((ed) => ed.to === out.id)) e.push(`table node not wired: ${table.id} → output edge is required`);

  // edge legality — any wiring outside the table is rejected (blocks orphans, reverse flow and type confusion)
  for (const ed of edges) {
    const f = byId.get(ed.from), t = byId.get(ed.to);
    const legal =
      (f.type === 'input' && t.type === 'filter') ||
      (f.type === 'input' && t.type === 'output' && kind === 'command') ||
      (['table', 'columns', 'filter', 'sort'].includes(f.type) && t.type === 'output');
    if (!legal) e.push(`illegal edge: ${f.type}(${ed.from}) → ${t.type}(${ed.to})`);
  }

  // input declaration = derived from the input nodes (duplicate field rejected)
  const inputs = of('input');
  const decl = new Map();
  for (const n of inputs) {
    if (!n.field || typeof n.field !== 'string') { e.push(`input node requires field: ${n.id}`); continue; }
    // same identifier rule as validateHreq: the field becomes an input key of the generated handler
    if (!isInputKey(n.field)) { e.push(`input field must be a plain identifier (letters, digits, _): ${n.id}(${n.field})`); continue; }
    if (decl.has(n.field)) e.push(`duplicate input field: ${n.field}`);
    decl.set(n.field, { type: n.dataType, ...(n.required !== undefined ? { required: n.required } : {}) });
  }

  let pg = null;
  if (kind === 'query') {
    if (of('columns').filter((n) => outof(n.id).some((ed) => ed.to === out.id)).length !== 1
      || of('columns').length !== 1) e.push(`a query requires exactly one columns node wired to output`);
    const colsNode = of('columns')[0];
    const filters = [];
    for (const fn of of('filter')) {
      if (!outof(fn.id).some((ed) => ed.to === out.id)) { e.push(`filter node not wired: ${fn.id} → output`); continue; }
      const src = into(fn.id);
      if (src.length !== 1 || byId.get(src[0].from).type !== 'input') { e.push(`filter(${fn.id}) must have exactly one incoming edge, from an input node`); continue; }
      filters.push({ col: fn.col, input: byId.get(src[0].from).field }); // ★ derived from the wiring → no undeclared reference possible
    }
    const sorts = of('sort');
    if (sorts.length > 1) e.push('at most one sort node');
    // an unwired sort node is a stray on the canvas, not an ordering (same rule as filter and columns)
    for (const sn of sorts) if (!outof(sn.id).some((ed) => ed.to === out.id)) e.push(`sort node not wired: ${sn.id} → output`);
    // orphan input: an input wired to no filter is a dead port (miswiring) — rejected
    for (const n of inputs) if (!outof(n.id).length) e.push(`orphan input node (not wired): ${n.id}(${n.field})`);
    if (!e.length) pg = {
      op: 'listScoped', table: table.table, columns: colsNode.cols,
      ...(sorts[0] ? { orderBy: sorts[0].col } : {}),
      ...(filters.length ? { filters } : {}),
    };
  } else if (kind === 'command') {
    for (const t of ['columns', 'filter', 'sort']) if (of(t).length) e.push(`query-only node in a command graph: ${t}`);
    const values = new Map();
    for (const ed of edges.filter((x) => byId.get(x.from).type === 'input' && x.to === out.id)) {
      if (!ed.as || typeof ed.as !== 'string') { e.push(`input→output edge requires as (column): ${ed.from}`); continue; }
      // same identifier rule as the catalogue: `as` names a SQL column
      if (!isSqlIdent(ed.as)) { e.push(`as must be a lower-case unquoted SQL identifier: ${ed.from} → ${ed.as}`); continue; }
      if (values.has(ed.as)) e.push(`values column wired twice: ${ed.as}`);
      values.set(ed.as, byId.get(ed.from).field); // ★ derived from the wiring
    }
    if (!values.size) e.push('a command requires at least one input→output (as) mapping');
    for (const n of inputs) if (!outof(n.id).length) e.push(`orphan input node (not wired): ${n.id}(${n.field})`);
    if (!e.length) pg = { op: 'insertScoped', table: table.table, values: Object.fromEntries(values) };
  }

  if (e.length) return { hreq: null, errors: e };
  return {
    hreq: {
      name: out.name, kind, ...(out.permission ? { permission: out.permission } : {}),
      ...(out.desc ? { desc: out.desc } : {}),
      ...(decl.size ? { input: Object.fromEntries(decl) } : {}), pg,
    },
    errors: [],
  };
}
