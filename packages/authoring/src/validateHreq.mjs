// @cosmo-loop/action-gate-authoring — input gate (stage 0, deterministic). Blocks hallucinated / off-catalog hreq specs.
//  NL → hreq is an open judgement (no oracle), so the resulting hreq is verified deterministically here (the input side of "gates decide").
//  ★ Domain-agnostic: the grammar (grammar.mjs) is core; the catalog (wl/perms) **must be injected by the domain**.
//  ★ Closed specification: every key, at the top level and in pg, must be one the operation uses; anything else is an
//    error rather than silently ignored, so the generated handler never does less (or more) than the spec appears to say.
import { NAME_RE, OPS, INPUT_TYPES, PERMISSION_RE, isSqlIdent, isInputKey, hasOwn } from './grammar.mjs';

const TOP_KEYS = ['name', 'kind', 'permission', 'desc', 'input', 'pg'];
const FIELD_KEYS = ['type', 'required'];
// pg keys per operation, and the kind each operation implies (reads are queries, writes are commands)
const PG_KEYS = {
  listScoped: ['op', 'table', 'columns', 'orderBy', 'filters'],
  getScoped: ['op', 'table', 'columns', 'key'],
  insertScoped: ['op', 'table', 'values'],
  updateScoped: ['op', 'table', 'set', 'key'],
  deleteScoped: ['op', 'table', 'key', 'mode'],
};
const OP_KIND = { listScoped: 'query', getScoped: 'query', insertScoped: 'command', updateScoped: 'command', deleteScoped: 'command' };
const DESC_MAX = 500;
// The tenant column is structural: the generator stamps and guards it itself, a spec may never write it.
const TENANT_COL = 'tenant_id';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v) ?? String(v));
const unknownKeys = (o, allowed) => Object.keys(o).filter((k) => !allowed.includes(k));

// Shape of one catalogue entry. The catalogue is the host's, but its names are emitted into SQL, so they pass the
// same identifier allow-list as everything else that reaches generated code.
export function tableErrors(name, t) {
  const e = [];
  const where = `catalogue entry ${show(name)}`;
  if (!isSqlIdent(name)) e.push(`${where}: table name must be a lower-case unquoted SQL identifier`);
  if (!isObj(t)) { e.push(`${where} must be an object`); return e; }
  if (!isSqlIdent(t.pk)) e.push(`${where}: pk must be a lower-case unquoted SQL identifier: ${show(t.pk)}`);
  if (!Array.isArray(t.list) || t.list.length === 0) e.push(`${where}: list must be a non-empty array`);
  for (const k of ['list', 'insert', 'update']) {
    if (t[k] === undefined) continue;
    if (!Array.isArray(t[k])) { e.push(`${where}: ${k} must be an array`); continue; }
    for (const c of t[k]) if (!isSqlIdent(c)) e.push(`${where}: ${k} column must be a lower-case unquoted SQL identifier: ${show(c)}`);
  }
  if (t.softDeleteCol !== undefined && !isSqlIdent(t.softDeleteCol)) e.push(`${where}: softDeleteCol must be a lower-case unquoted SQL identifier: ${show(t.softDeleteCol)}`);
  if (t.hardDelete !== undefined && typeof t.hardDelete !== 'boolean') e.push(`${where}: hardDelete must be a boolean`);
  return e;
}

// The whole check, shared by validateHreq (perms required) and genHandler (perms checked when given).
export function hreqErrors(h, wl, perms) {
  const e = [];
  if (!isObj(h)) return ['hreq must be an object'];
  for (const k of unknownKeys(h, TOP_KEYS)) e.push(`unknown hreq key: ${k}`);

  if (typeof h.name !== 'string' || !NAME_RE.test(h.name)) e.push('name must have the form Domain.action');
  if (h.kind !== 'query' && h.kind !== 'command') e.push("kind must be 'query'|'command'");
  // every generated handler, query or command, is gated by a permission: a query reads tenant data too
  if (h.permission === undefined) e.push('a permission is required (queries and commands alike)');
  else if (typeof h.permission !== 'string' || !PERMISSION_RE.test(h.permission)) e.push(`permission has an invalid form: ${show(h.permission)}`);
  // the permission must exist in the perm catalog (a mere presence check would let weak / misassigned perms through)
  else if (perms && !hasOwn(perms, h.permission)) e.push(`permission not in the catalogue: ${h.permission} (allowed ${Object.keys(perms).join(',')})`);
  if (h.desc !== undefined && (typeof h.desc !== 'string' || h.desc.length > DESC_MAX)) e.push(`desc must be a string of at most ${DESC_MAX} characters`);

  const inputs = [];
  if (h.input !== undefined) {
    if (!isObj(h.input)) e.push('input must be an object');
    else for (const [k, f] of Object.entries(h.input)) {
      if (!isInputKey(k)) { e.push(`input key must be a plain identifier (letters, digits, _): ${show(k)}`); continue; }
      inputs.push(k);
      if (!isObj(f)) { e.push(`input.${k} must be an object`); continue; }
      for (const u of unknownKeys(f, FIELD_KEYS)) e.push(`input.${k}: unknown key ${u}`);
      if (!INPUT_TYPES.includes(f.type)) e.push(`input.${k}.type is invalid (${INPUT_TYPES.join('|')})`);
      if (f.required !== undefined && typeof f.required !== 'boolean') e.push(`input.${k}.required must be a boolean`);
    }
  }
  const used = new Set();
  const ref = (what, k) => {
    if (typeof k !== 'string' || !inputs.includes(k)) { e.push(`${what} references an undeclared input (fabricated): ${show(k)}`); return; }
    used.add(k);
  };
  // The key selects the one row an operation touches. An optional key would bind NULL when omitted and quietly match
  //  nothing (not found / updated:false), so it must be a required input.
  const keyRef = (what, k) => {
    ref(what, k);
    if (typeof k === 'string' && inputs.includes(k) && isObj(h.input[k]) && h.input[k].required !== true) e.push(`${what} input ${k} must be required: true`);
  };

  const pg = h.pg;
  if (!isObj(pg)) { e.push('pg block is required'); return e; }
  if (typeof pg.op !== 'string' || !OPS.includes(pg.op)) { e.push(`pg.op must be one of ${OPS.join('|')}`); return e; }
  for (const k of unknownKeys(pg, PG_KEYS[pg.op])) e.push(`${pg.op}: unknown pg key ${k}`);
  // an operation fixes its kind: a read is a query, a write is a command (an unconfirmed write is never generated)
  if (h.kind !== OP_KIND[pg.op]) e.push(`${pg.op} requires kind=${OP_KIND[pg.op]}`);

  if (typeof pg.table !== 'string' || !hasOwn(wl, pg.table)) { e.push(`pg.table not in the catalogue: ${show(pg.table)} (allowed ${Object.keys(wl).join(',')})`); return e; }
  const t = wl[pg.table];
  const te = tableErrors(pg.table, t);
  if (te.length) return [...e, ...te];
  const inList = (c) => typeof c === 'string' && t.list.includes(c);
  const colArray = (what) => {
    if (!Array.isArray(pg.columns) || pg.columns.length === 0) { e.push(`${what}.columns must be a non-empty array`); return; }
    for (const c of pg.columns) if (!inList(c)) e.push(`column not in the catalogue: ${pg.table}.${show(c)}`);
    if (new Set(pg.columns).size !== pg.columns.length) e.push(`${what}.columns lists a column twice`);
  };
  const colMap = (what, map, allowed) => {
    if (!isObj(map) || Object.keys(map).length === 0) { e.push(`${pg.op}.${what} is required`); return; }
    for (const [col, inp] of Object.entries(map)) {
      if (col === TENANT_COL) e.push(`${what} may not write ${TENANT_COL} (the tenant is derived from the caller)`);
      else if (!Array.isArray(allowed) || !allowed.includes(col)) e.push(`${what} column not in the catalogue: ${pg.table}.${col}`);
      ref(what, inp);
    }
  };

  // write ops require a write-grade permission (a mutation must never be gated by a read-only perm)
  if (OP_KIND[pg.op] === 'command' && perms && typeof h.permission === 'string' && hasOwn(perms, h.permission)
    && !(isObj(perms[h.permission]) && perms[h.permission].write === true)) {
    e.push(`${pg.op} (write) has a read-only permission: ${h.permission} — a write-grade perm is required`);
  }

  if (pg.op === 'listScoped') {
    colArray('listScoped');
    if (pg.orderBy !== undefined && !inList(pg.orderBy)) e.push(`orderBy not in the catalogue: ${show(pg.orderBy)}`);
    if (pg.filters !== undefined) {
      if (!Array.isArray(pg.filters) || pg.filters.length === 0) e.push('listScoped.filters must be a non-empty array of { col, input }');
      else for (const f of pg.filters) {
        if (!isObj(f)) { e.push('each filter must be an object { col, input }'); continue; }
        for (const u of unknownKeys(f, ['col', 'input'])) e.push(`filter: unknown key ${u}`);
        if (!inList(f.col)) e.push(`filter.col not in the catalogue: ${show(f.col)}`);
        ref('filter.input', f.input);
      }
    }
  }

  if (pg.op === 'getScoped') { // detail — single-row lookup by pk
    colArray('getScoped');
    keyRef('getScoped.key', pg.key);
  }

  if (pg.op === 'insertScoped') {
    if (!Array.isArray(t.insert) || t.insert.length === 0) e.push(`${pg.table} does not allow insert (read-only)`);
    colMap('values', pg.values, t.insert);
  }

  if (pg.op === 'updateScoped') {
    if (!Array.isArray(t.update) || t.update.length === 0) e.push(`${pg.table} does not allow update (no updatable columns declared)`);
    colMap('set', pg.set, t.update);
    keyRef('updateScoped.key', pg.key);
  }

  if (pg.op === 'deleteScoped') {
    const mode = pg.mode === undefined ? 'soft' : pg.mode;
    if (mode !== 'soft' && mode !== 'hard') e.push(`deleteScoped.mode must be soft|hard: ${show(mode)}`);
    // ★ fail-safe, deny wins: soft requires a declared softDeleteCol · hard requires an explicit hardDelete:true (default is soft)
    if (mode === 'soft' && !t.softDeleteCol) e.push(`${pg.table} does not allow soft delete (no softDeleteCol declared)`);
    if (mode === 'hard' && t.hardDelete !== true) e.push(`${pg.table} does not allow hard delete (hardDelete:true must be declared)`);
    keyRef('deleteScoped.key', pg.key);
  }

  // a declared input nothing reads would let a handler look as if it narrowed by that input while it does not
  for (const k of inputs) if (!used.has(k)) e.push(`input ${k} is declared but not used by the operation`);
  return e;
}

export function validateHreq(h, cat) {
  const { wl, perms } = cat ?? {};
  if (!isObj(wl) || !isObj(perms)) throw new Error('validateHreq: cat.wl and cat.perms (catalogue) must be injected');
  return hreqErrors(h, wl, perms);
}
