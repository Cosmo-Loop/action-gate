// @cosmo-loop/action-gate-authoring grammar constants — domain-agnostic core. The catalog (WL/PERMS) is injected by the domain.
//  Every string that ends up in generated code passes one of the allow-lists below, in validateHreq and again in genHandler.
//  The arrays are frozen: they are shared by every caller in the process, so one push() must not widen the gate for everyone.
export const NAME_RE = /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/; // Domain.action
export const OPS = Object.freeze(['listScoped', 'insertScoped', 'updateScoped', 'deleteScoped', 'getScoped']); // getScoped = detail (single-row lookup)
export const INPUT_TYPES = Object.freeze(['string', 'number', 'boolean', 'array', 'object']);

// SQL identifiers (schema, table, column, primary key, soft-delete column) are emitted unquoted, so only lower-case
// plain identifiers are accepted: PostgreSQL folds unquoted names to lower case, and a camelCase name would silently
// address a different column. Reserved words would be syntax errors, and the statement verbs are excluded so that the
// output gate can treat any of them inside SQL as a verb, never as a name.
export const SQL_IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const SQL_RESERVED = new Set([
  'all', 'analyse', 'analyze', 'and', 'any', 'array', 'as', 'asc', 'asymmetric', 'authorization', 'binary', 'both', 'case',
  'cast', 'check', 'collate', 'collation', 'column', 'concurrently', 'constraint', 'create', 'cross', 'current_catalog',
  'current_date', 'current_role', 'current_schema', 'current_time', 'current_timestamp', 'current_user', 'default',
  'deferrable', 'desc', 'distinct', 'do', 'else', 'end', 'except', 'false', 'fetch', 'for', 'foreign', 'freeze', 'from',
  'full', 'grant', 'group', 'having', 'ilike', 'in', 'initially', 'inner', 'intersect', 'into', 'is', 'isnull', 'join',
  'lateral', 'leading', 'left', 'like', 'limit', 'localtime', 'localtimestamp', 'natural', 'not', 'notnull', 'null',
  'offset', 'on', 'only', 'or', 'order', 'outer', 'overlaps', 'placing', 'primary', 'references', 'returning', 'right',
  'select', 'session_user', 'similar', 'some', 'symmetric', 'system_user', 'table', 'tablesample', 'then', 'to',
  'trailing', 'true', 'union', 'unique', 'user', 'using', 'variadic', 'verbose', 'when', 'where', 'window', 'with',
  // statement verbs the output gate looks for
  'insert', 'update', 'delete', 'merge', 'drop', 'alter', 'truncate', 'copy', 'call', 'execute', 'revoke',
]);
export const isSqlIdent = (s) => typeof s === 'string' && SQL_IDENT_RE.test(s) && !SQL_RESERVED.has(s);

// Input keys become property names of the handler's input object. Generated code reads them with bracket access and
// a JSON-quoted key, but the key is still restricted to a plain identifier so that it means the same thing to the core's
// input validation, to a model reading the catalogue and to a person reading the source. Names that live on
// Object.prototype are refused: on a plain object they would read an inherited member instead of an input.
export const INPUT_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const isInputKey = (s) => typeof s === 'string' && INPUT_KEY_RE.test(s) && !(s in Object.prototype) && s !== 'prototype';

// Permission codes are emitted inside a quoted string; the allow-list keeps quotes, backslashes and line breaks out.
export const PERMISSION_RE = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
// The module the generated file imports defineHandler from (a package name or a relative path).
export const RUNTIME_IMPORT_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[A-Za-z0-9._][A-Za-z0-9._\/-]*$/;

export const hasOwn = (o, k) => o != null && typeof o === 'object' && typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
