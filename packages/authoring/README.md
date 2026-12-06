# @cosmo-loop/action-gate-authoring

A deterministic generator for ActionGate handlers. A model (or a person, or a visual graph) produces a small handler request — an *hreq* — naming an action, an operation and the columns it touches. This package validates the hreq against a closed catalogue the host injects (input gate), emits a TypeScript handler that calls `defineHandler` from `@cosmo-loop/action-gate` (generation), and re-checks the emitted source against the shapes the generator emits (output check). Values reach SQL only as bound parameters; schema, table and column names only from the catalogue, after an identifier allow-list; input names only as `input["key"]` after an identifier allow-list; and the acting identity only through the sealed `ctx.user`. `genHandler` re-runs the whole input check itself, so skipping `validateHreq` cannot produce a handler the input gate would refuse. The package holds no table, column or permission of its own.

The runtime contract the generated handlers run under is described in [docs/HOST_CONTRACT.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md) §5; the core export surface is in [docs/API.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/API.md).

## Install

```bash
npm i @cosmo-loop/action-gate-authoring @cosmo-loop/action-gate
```

Requires Node.js 22.13 or newer. The package is ESM only, with a hand-written, self-contained `index.d.ts`; a CommonJS project imports it with `import()` or compiles with TypeScript `module: "nodenext"`. Generated handlers import `defineHandler` from `@cosmo-loop/action-gate` (or the module named in `runtimeImport`), so that package must be resolvable where the generated files are compiled and run.

## Exports

| Export | Description |
|---|---|
| `validateHreq(hreq, { wl, perms })` | Input gate over a closed spec. Returns a list of problems (empty means valid); never throws on a malformed hreq. Refuses unknown keys (top level, `pg`, input fields, filters), a malformed `filters`, a declared input no filter, key, value or set uses, and any hreq without a permission — queries included. The permission must be an own key of `perms`; reads must be `kind: 'query'` and writes `kind: 'command'` with a permission whose entry has `write: true`. Every table, column and key must be in the catalogue, every input key a plain identifier, and the input named by `key` must be `required: true`. Throws only if `wl` or `perms` is missing. |
| `genHandler(hreq, { wl, schema, runtimeImport?, perms? })` | Generation. Re-runs the same check (including `perms` when given) and throws on any problem, then returns the TypeScript source of one handler. Also throws if `wl` or `schema` is missing, `schema` is not a lower-case SQL identifier, or `runtimeImport` is not a plain module specifier. |
| `verifyHandler(src)` | Regression check of generator output, not a safety gate. Returns a list of violations (empty means pass). It looks at code and SQL apart (string literals, descriptions and comments are not scanned as code) and checks presence and absence only: the structure genHandler emits, no import other than `defineHandler`, no `require`/`import()`/`process`/`eval`/`new` other than `new Error`, `ctx` used only as one `ctx.db(...)` call and `ctx.user.id`, no `/` in code (the scan does not model regular expression literals, so it refuses them), that call written as one template literal plus a parameter array, no statement the generator never emits (DDL, `TRUNCATE`, `COPY`, `MERGE`, `GRANT`/`REVOKE`, …), no SQL comments, separators, quoted identifiers or escapes, write SQL only in a `kind: 'command'` handler, and the identity binding on every statement and the tenant guard on every `UPDATE`/`DELETE`. It does not prove what a statement does. |
| `compileGraph({ nodes, edges })` | Compile a visual node graph (`input`, `table`, `columns`, `filter`, `sort`, `output`) into an hreq. Returns `{ hreq, errors }`; filters and values are derived from wiring, so an undeclared input reference cannot be expressed. Input fields follow the input-key rule and `as` the SQL identifier rule; an unwired `sort` node is an error. Supports `listScoped` and `insertScoped`. |
| `NAME_RE` | `Domain.action` name pattern. |
| `OPS` | `['listScoped', 'insertScoped', 'updateScoped', 'deleteScoped', 'getScoped']` (frozen). |
| `INPUT_TYPES` | `['string', 'number', 'boolean', 'array', 'object']` (frozen). |
| `NODE_TYPES` | The six graph node types accepted by `compileGraph` (frozen). |
| Types | `Hreq`, `HreqPg` (one variant per op), `HreqFilter`, `HreqInputField`, `CatalogTable`, `Whitelist`, `PermCatalog`, `ValidateCatalog`, `GenerateCatalog`, `AuthoringCatalog`, `GraphNode`, `GraphEdge`, `Op`, `InputType`. The types import nothing from the core; take `HandlerDef` from `@cosmo-loop/action-gate`. |

## Operations

*Scoped* in an operation name means joined to the caller's tenant. It is not the core's `scope` (a host scope dimension such as a department or a line); see Boundaries.

| `op` | kind | Emitted SQL | hreq `pg` fields |
|---|---|---|---|
| `listScoped` | query | `SELECT … JOIN <schema>.app_user me ON me.tenant_id = t.tenant_id AND me.user_id = $1`, `AND` filters, `ORDER BY` | `table`, `columns`, `orderBy?`, `filters?: [{ col, input }]` |
| `getScoped` | query | single row by primary key with the same tenant join | `table`, `columns`, `key` |
| `insertScoped` | command | `INSERT … SELECT me.tenant_id, … FROM <schema>.app_user me WHERE me.user_id = $1 ON CONFLICT DO NOTHING RETURNING <pk>` | `table`, `values: { column: inputName }` |
| `updateScoped` | command | `UPDATE … FROM <schema>.app_user me WHERE me.user_id = $1 AND t.tenant_id = me.tenant_id AND t.<pk> = $n RETURNING <pk>` | `table`, `set: { column: inputName }`, `key` |
| `deleteScoped` | command | soft (default): `UPDATE … SET <softDeleteCol> = true` with the same guard; hard: `DELETE … USING <schema>.app_user me` with the same guard | `table`, `key`, `mode?: 'soft' \| 'hard'` |

Deletion is fail-safe: `mode` omitted means soft; soft requires `softDeleteCol` in the table's catalogue entry; hard requires `hardDelete: true` there. When a table has a `softDeleteCol`, the generated list, detail, update and soft delete add `t.<softDeleteCol> IS NOT TRUE`, so a soft-deleted row is neither read nor changed again (there is no "include deleted" form).

A filter whose input is `required: true` emits `t.<col> = $n`. A filter whose input is optional emits `(t.<col> = $n OR $n IS NULL)` and binds `input["key"] ?? null`: an absent input means no filter, not zero rows.

Generated commands carry a `scopeExempt` reason (`tenant-scoped only`), and every generated handler declares `input` (an empty object when there is none), so the core refuses any input field the spec did not name.

## Usage

The catalogue is the host's. `wl` lists, per table, the primary key, the listable columns, the insertable and updatable columns, and the delete policy; `perms` marks which permission codes may write.

```js
import { validateHreq, genHandler, verifyHandler } from '@cosmo-loop/action-gate-authoring';

const wl = {
  book: {
    pk: 'book_id',
    list: ['book_id', 'title', 'branch_code'],
    insert: ['title', 'branch_code'],
    update: ['title', 'branch_code'],
    softDeleteCol: 'is_deleted',
  },
};
const perms = { BOOK_VIEW: { write: false }, BOOK_EDIT: { write: true } };

const hreq = {
  name: 'Book.listByBranch',
  kind: 'query',
  permission: 'BOOK_VIEW',
  input: { branch: { type: 'string', required: true } },
  pg: {
    op: 'listScoped',
    table: 'book',
    columns: ['book_id', 'title', 'branch_code'],
    orderBy: 'title',
    filters: [{ col: 'branch_code', input: 'branch' }],
  },
};

const problems = validateHreq(hreq, { wl, perms });
if (problems.length) throw new Error(problems.join('; '));

const src = genHandler(hreq, { wl, schema: 'library', runtimeImport: '@cosmo-loop/action-gate' });

const violations = verifyHandler(src);
if (violations.length) throw new Error(violations.join('; '));

// src is a complete .ts module: `export default defineHandler({ name: 'Book.listByBranch', … })`
```

A graph can replace the hand-written hreq:

```js
import { compileGraph } from '@cosmo-loop/action-gate-authoring';

const { hreq, errors } = compileGraph({
  nodes: [
    { id: 'i1', type: 'input', field: 'branch', dataType: 'string', required: true },
    { id: 't', type: 'table', table: 'book' },
    { id: 'c', type: 'columns', cols: ['book_id', 'title'] },
    { id: 'f', type: 'filter', col: 'branch_code' },
    { id: 'o', type: 'output', kind: 'query', name: 'Book.listByBranch', permission: 'BOOK_VIEW' },
  ],
  edges: [
    { from: 'i1', to: 'f' }, { from: 't', to: 'o' }, { from: 'c', to: 'o' }, { from: 'f', to: 'o' },
  ],
});
// errors is empty; hreq is ready for validateHreq.
```

A command graph has no `columns`, `filter` or `sort` node. Each input is wired straight to the output, and the edge's `as` names
the column it fills; the graph compiles to `insertScoped` (an edge without `as` is an error):

```js
const { hreq: add } = compileGraph({
  nodes: [
    { id: 'i1', type: 'input', field: 'title', dataType: 'string', required: true },
    { id: 'i2', type: 'input', field: 'branch', dataType: 'string', required: true },
    { id: 't', type: 'table', table: 'book' },
    { id: 'o', type: 'output', kind: 'command', name: 'Book.add', permission: 'BOOK_EDIT' },
  ],
  edges: [
    { from: 'i1', to: 'o', as: 'title' }, { from: 'i2', to: 'o', as: 'branch_code' }, { from: 't', to: 'o' },
  ],
});
// add.pg is { op: 'insertScoped', table: 'book', values: { title: 'title', branch_code: 'branch' } }
```

Worked examples that run the three stages end to end live in `examples/hospital/authoring.mjs` and `examples/library/authoring.mjs`; `examples/hospital/authoring-live.mjs` registers the generated handlers in the core runtime and executes them.

## Boundaries

- **The catalogue is injected, never defaulted.** `validateHreq` throws without `wl` or `perms`; `genHandler` throws without `wl` or `schema` (and checks `perms` only when given).
- **`verifyHandler` is a presence check, not a safety gate.** It finds a generator regression or a hand edit of a "do not edit" file; it does not parse SQL or prove what a statement does (a guard turned into `OR`, or a dropped key predicate, still passes). The safety of generated handlers rests on `genHandler` being their author: it re-validates its whole input and emits only the shapes in the table above. Do not use `verifyHandler` to vet handler sources written by a model or by hand.
- **Tenant-scoped, not scope-dimension aware.** Generated handlers isolate tenants through the `app_user` join and nothing else. The host's scope dimension (department, branch, class, line, …) is not enforced: any holder of the permission reads and writes every scope value inside the tenant, and the core's `scopeEnforce` is never asked. Write such handlers by hand with `scope: { type, field }` when a dimension matters.
- **No natural-language step.** Turning a request into an hreq is the host's (or a model's) job; this package starts at the hreq.
- **No execution.** The generated handler runs under `runHandler` in `@cosmo-loop/action-gate`, which supplies permission checks, scope enforcement, input validation, the guard hook and auditing. This package only produces the source.
- **Fixed SQL shape.** Tenant isolation is always derived from `ctx.user.id` through an `app_user` join in the injected schema; a client cannot pass a tenant identifier. The generated SQL assumes:
  - a table `<schema>.app_user` with an integer `user_id` and a `tenant_id`, and a `tenant_id` column on every catalogue table (a spec may not write `tenant_id`);
  - `principal.id` is the decimal string of `app_user.user_id` — a generated handler fails with an error for any other id (`'manager'`, `''`, `'0x1F'`, `'7.0'`) instead of coercing it;
  - schema, table and column names are lower-case unquoted PostgreSQL identifiers (`[a-z_][a-z0-9_]*`, at most 63 characters, no reserved words); camelCase or reserved-word names are refused rather than quoted;
  - input keys are plain identifiers (`[A-Za-z_][A-Za-z0-9_]*`, at most 64 characters, not an `Object.prototype` name);
  - the input named by `key` (`getScoped`, `updateScoped`, `deleteScoped`) must be `required: true`: an omitted key would bind `NULL` and match no row.
