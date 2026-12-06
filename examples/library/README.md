# examples/library — example domain: a library (scope dimension BRANCH)

The same generator and runtime as the hospital example with only the data changed: permissions `BOOK_*`, `LOAN_*` and the
scope dimension `BRANCH`. The generated handlers are scoped by tenant only; the BRANCH dimension is enforced by the runtime
(`smoke.ts`), not by generated code.

| file | suite | checks | needs |
|---|---|---|---|
| `authoring.mjs` | `library-authoring` | full CRUD generation and verification on a second domain | nothing |
| `nodegraph.mjs` | `library-nodegraph` | `compileGraph`: a node graph compiles to a declaration that passes the injected gates | nothing |
| `smoke.ts` | `library-smoke` | runtime, permissions and BRANCH scope against a real PostgreSQL | PostgreSQL, `ACTIONGATE_TEST_DB=1` |

`smoke.ts` runs only with `ACTIONGATE_TEST_DB=1` (otherwise it prints a notice and touches no database). It connects with the
standard `PG*` variables (`PGHOST` default `localhost`, `PGPORT` default `5432`, `PGUSER` and `PGDATABASE` default `postgres`;
the password comes only from `PGPASSWORD`, there is no default), creates the schema
`library_hc` and drops it with `DROP SCHEMA library_hc CASCADE` before and after the run. Use a database you can throw away.

```
node examples/library/nodegraph.mjs
ACTIONGATE_TEST_DB=1 npm test -- library-smoke
```
