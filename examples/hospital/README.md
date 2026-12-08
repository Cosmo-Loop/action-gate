# examples/hospital — example domain: a hospital (scope dimension DEPT)

A domain that uses the core by injection only: a schema, permissions (`RX_*`, `CHART_*`) and the scope dimension `DEPT`.

| file | suite | checks | needs |
|---|---|---|---|
| `authoring.mjs` | `hospital-authoring` | `@cosmo-loop/action-gate-authoring` generates full CRUD handlers from a closed catalogue | nothing |
| `authoring-live.mjs` | `hospital-live` | the generated handlers pass the runtime lint and run through runHandler on the built core (a stand-in `ctx.db`) | `npm run build` |
| `smoke.ts` | `hospital-smoke` | runtime, permissions and scope, copilot and claim gate against a real PostgreSQL | PostgreSQL, `ACTIONGATE_TEST_DB=1` |

`smoke.ts` runs only with `ACTIONGATE_TEST_DB=1` (otherwise it prints a notice and touches no database). It connects with the
standard `PG*` variables (`PGHOST` default `localhost`, `PGPORT` default `5432`, `PGUSER` and `PGDATABASE` default `postgres`;
the password comes only from `PGPASSWORD`, there is no default), creates the schema
`hospital_hc` and drops it with `DROP SCHEMA hospital_hc CASCADE` before and after the run. Use a database you can throw away.

```
node examples/hospital/authoring.mjs
ACTIONGATE_TEST_DB=1 npm test -- hospital-smoke
```
