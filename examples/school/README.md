# examples/school — example domain: school grades (scope dimension CLASS)

A domain onboarded by following [docs/WRITING_A_HOST.md](../../docs/WRITING_A_HOST.md) alone: permissions `GRADE_*` and the
scope dimension `CLASS`. Beyond the hospital and library examples it checks a declared guard policy (grades A–F are a closed
set, so an unknown grade is blocked), observed values capped at MEDIUM, and non-blocking advice.

| file | suite | checks | needs |
|---|---|---|---|
| `authoring.mjs` | `school-authoring` | full CRUD generation and verification | nothing |
| `smoke.ts` | `school-smoke` | runtime, PDP, declared and observed guard, advice against a real PostgreSQL | PostgreSQL, `ACTIONGATE_TEST_DB=1` |

`smoke.ts` runs only with `ACTIONGATE_TEST_DB=1` (otherwise it prints a notice and touches no database). It connects with the
standard `PG*` variables (`PGHOST` default `localhost`, `PGPORT` default `5432`, `PGUSER` and `PGDATABASE` default `postgres`;
the password comes only from `PGPASSWORD`, there is no default), creates the schema
`school_hc` and drops it with `DROP SCHEMA school_hc CASCADE` before and after the run. Use a database you can throw away.

```
node examples/school/authoring.mjs
ACTIONGATE_TEST_DB=1 npm test -- school-smoke
```
