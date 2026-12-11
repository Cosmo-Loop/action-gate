# examples

One directory here is an example you run to see the gate work; the others are the regression suites of the core and of the
packages, kept next to small example domains.
`npm test` runs all of them (see [scripts/test-all.mjs](../scripts/test-all.mjs)); `npm test -- --list` prints every suite
with its file.

| directory | what it is | what it checks | needs |
|---|---|---|---|
| [mes](mes/README.md) | **the reference host**: a synthetic manufacturing system with a web UI and a copilot panel | the five things a host supplies (identity, catalogue, decision function, executor, record) end to end; `npm run mes:demo` is the five-minute demo | `npm run build` |
| [quickstart](quickstart/quickstart.mjs) | the README's "Use it in your application" code as one file that runs as it stands: a scripted model, an array for a table | a read runs and its answer is checked; a change waits and is judged again at execution; a refusal; what is left to the host | `npm run build` |
| [copilot](copilot/README.md) | core suites | proposal path (runCopilot, runHandler), agent loop (runAgent), observation grounding, the two model adapters against local stubs | nothing |
| [guard](guard/README.md) | core suites | input guard profiles and scoring, open-set values, the permission and scope engine (PDP), advice and labels | nothing |
| [knowledge](knowledge/README.md) | core suites + fixture knowledge bases | the knowledge loader, retrieval, the claim gate (negation, Hangul tokens), the retriever seam, citations | nothing |
| [ingest](ingest/README.md) | core suite | the capture/absorb pipeline that writes knowledge nodes, STALE marking, VERIFIED protection | nothing |
| [ui](ui/README.md) | `@cosmo-loop/action-gate-ui` suites | the headless turn layer and the controller behind `useAgentTurns`, without React | nothing |
| [hospital](hospital/README.md) | example domain (scope dimension DEPT) | handlers generated from declarations, run on the built core; a PostgreSQL smoke | `npm run build` for the run on the core; PostgreSQL for the smoke |
| [library](library/README.md) | example domain (scope dimension BRANCH) | the same generator and runtime on a second domain; the node-graph compiler | PostgreSQL for the smoke |
| [school](school/README.md) | example domain (scope dimension CLASS) | a domain written by following docs/WRITING_A_HOST.md alone; declared guard policy | PostgreSQL for the smoke |
| [studio](studio/README.md) | Studio adapter suites | the Studio operations catalogue (`adapter-studio`) and the development-request path (`adapter-dev`) | `npm run build`, git |

The reference host answers `/api` only for itself: a request, GET included, whose `Sec-Fetch-Site` is neither `same-origin` nor
`none`, or whose `Origin` is neither the host nor a configured public origin, is refused before anything is recorded; a
request with neither header (a command-line client) is served. [mes/README.md](mes/README.md#limits-of-this-host) says what
that does and does not stop.

The tests of the core live here rather than in `packages/core`: each suite imports the core from its source
(`packages/core/src`) or from the built package (`dist`), and prints one line per check. The tests of the
Studio applications are in `apps/server/test`, `apps/studio/test` and `apps/mcp-kb/test`; the tests of the repository
scripts are in `scripts/`.

The suites under `examples/copilot`, `examples/knowledge`, `examples/guard` and `examples/ingest` run with
`npx tsx <file>`; `examples/guard/pdp-policy.ts` needs `casbin`, which the repository installs as a development dependency
of the core. `node scripts/types-check/api-surface.mjs` (needs `npm run build`) checks that docs/API.md,
packages/core/README.md, the built declarations and the built modules agree, compiles
`scripts/types-check/consumer-dist.ts` and the README usage example against the built package, and inspects the tarball.

## Running

```
npm ci && npm run build                # once: several suites import the built core and ui
npm test                               # every suite; a suite that cannot run here is reported as SKIP with the reason
npm test -- grounding                  # suites whose name, domain or kind contains 'grounding'
npx tsx examples/copilot/grounding.ts  # one TypeScript suite directly (a .mjs suite: node <file>)
```

A suite passes when it exits 0 and its last count line `N/N PASS` (or its node:test summary) shows every check passed.
No suite calls a model or a remote service: model adapters and providers are checked against stub servers on 127.0.0.1,
and the agent suites use `scriptedModel`.

The three PostgreSQL smokes (`hospital-smoke`, `library-smoke`, `school-smoke`) create a scratch schema
(`hospital_hc`, `library_hc`, `school_hc`), drop it with `DROP SCHEMA … CASCADE` before and after the run, and connect to
`localhost:5432` as `postgres` with `PGPASSWORD` (default `1`). They run only with `ACTIONGATE_TEST_DB=1`, so point them at a
database you can throw away:

```
ACTIONGATE_TEST_DB=1 PGPASSWORD=… npm test -- smoke
```

## Adding a test

Put the file next to what it checks, make it print `N/N PASS` as its last count line and exit 1 on any failure (or write it
with `node:test`), and register it in the `SUITES` table of `scripts/test-all.mjs`. A full `npm test` fails while a test file
under `examples/<dir>/`, or any `*.test.*` file, is neither registered nor listed in `NOT_SUITES` with the reason it does
not run (every full run prints that list).
