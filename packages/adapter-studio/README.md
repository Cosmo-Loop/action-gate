# @cosmo-loop/action-gate-adapter-studio

The declaration layer that lets ActionGate operate its own knowledge base. It expresses the operations of the Studio server — knowledge-base statistics and search, ingest runs, reading the source files behind nodes, read-only database template queries, and stale-node purging — as a closed action catalogue for `runCopilot` / `runAgent` in `@cosmo-loop/action-gate`. The server injects the functions that do the work (*ports*); this package only declares names, kinds, permissions, input specs and descriptions, and calls the port. It performs no I/O of its own.

Promotion of a node to `VERIFIED` is deliberately absent from the catalogue: it is done by a person through the Studio screen, never by the agent.

**Stability.** The port names and arguments (`StudioPorts` in `index.d.ts`) follow the Studio server in this repository and change with it. It is a worked example of a declaration layer, not a stable interface for other hosts: copy it rather than depend on it if you build your own operations catalogue.

## Install

```bash
npm i @cosmo-loop/action-gate-adapter-studio @cosmo-loop/action-gate
```

`@cosmo-loop/action-gate` is a peer dependency (`^1.0.0`). Requires Node.js 22.13 or newer. Plain ESM with a hand-written `index.d.ts`.

## Exports

| Export | Description |
|---|---|
| `buildCatalog(ports)` | Returns the `HandlerDef[]` below, each `run` delegating to one port (`ports` is typed as `Partial<StudioPorts>`: an action whose port is missing fails when it runs). Pass the definitions through `defineHandler` from the core. |
| `toStudioPrincipal(operator, ip?)` | Builds a core `Principal` from an operator object: all three permissions when `operator.perms` includes `KB_ADMIN`, otherwise `kb:read` only. `ip` defaults to `127.0.0.1`. |
| `catalogView(defs)` | Wraps a `HandlerDef[]` as the `HandlerCatalog` interface (`list`, `get`) the copilot expects. |
| `PERM` | `{ READ: 'kb:read', RUN: 'kb:run', PURGE: 'kb:purge' }`. |
| `EXEMPT` | The `scopeExempt` reason attached to every command (a single operator; partitions are named by the `domain` input, not by a scope axis). |

## The catalogue

| Action | Kind | Permission | Port called |
|---|---|---|---|
| `Kb.stats` | query | `kb:read` | `stats(domains?)` |
| `Kb.query` | query | `kb:read` | `query(q, k, domains?, { grade? })` |
| `Kb.node` | query | `kb:read` | `node(id)` |
| `Kb.orphans` | query | `kb:read` | `orphans(domains?)` |
| `Ingest.sources` | query | `kb:read` | `sources()` |
| `Ingest.runs` | query | `kb:read` | `runs()` |
| `Ingest.batch` | query | `kb:read` | `batch()` |
| `Knowledge.drafts` | query | `kb:read` | `drafts(domains?)` |
| `Source.list` | query | `kb:read` | `sourceList(sourceId, pattern?, limit)` |
| `Source.find` | query | `kb:read` | `sourceFind(sourceId, name, limit)` |
| `Source.search` | query | `kb:read` | `sourceSearch(sourceId, q, { regex, limit, pattern })` |
| `Source.read` | query | `kb:read` | `sourceRead(sourceId, key, offset, limit)` |
| `Db.templates` | query | `kb:read` | `dbTemplates()` |
| `Db.select` | query | `kb:read` | `dbSelect(template, params, db?)` |
| `Ingest.run` | command | `kb:run` | `run(sourceId, force)` |
| `Ingest.runAll` | command | `kb:run` | `runAll(domain?, force)` |
| `Ingest.cancelBatch` | command | `kb:run` | `cancelBatch()` |
| `Knowledge.draftProc` | command | `kb:run` | `draftProc(proc)` — writes a model-authored `DRAFT` node; not a promotion |
| `Kb.purgeStale` | command | `kb:purge` | `purgeStale(domains?, true)` — the Studio server keeps `VERIFIED` nodes and reports them as `keptVerified` |

Queries run automatically inside an agent turn; commands stop the turn at `needs-confirm` and run only after a person confirms. A `domain` input given as a comma-separated string is split into a list before the port is called.

## Usage

```js
import { defineHandler, runAgent, anthropicModel } from '@cosmo-loop/action-gate';
import { buildCatalog, catalogView, toStudioPrincipal } from '@cosmo-loop/action-gate-adapter-studio';

// The host supplies one function per port. These are in-process calls, not HTTP.
const ports = {
  stats: async (domains) => kb.stats(domains),
  query: async (q, k, domains, opts) => kb.search(q, k, domains, opts),
  node: async (id) => kb.get(id),
  orphans: async (domains) => kb.orphans(domains),
  sources: async () => registry.sources(),
  runs: async () => jobs.recent(),
  batch: async () => jobs.batch(),
  run: async (sourceId, force) => jobs.start(sourceId, force),
  runAll: async (domain, force) => jobs.startAll(domain, force),
  cancelBatch: async () => jobs.cancel(),
  drafts: async (domains) => kb.drafts(domains),
  draftProc: async (proc) => drafter.draft(proc),
  purgeStale: async (domains, orphans) => kb.purge(domains, orphans),
  sourceList: async (sourceId, pattern, limit) => files.list(sourceId, pattern, limit),
  sourceFind: async (sourceId, name, limit) => files.find(sourceId, name, limit),
  sourceSearch: async (sourceId, q, opts) => files.grep(sourceId, q, opts),
  sourceRead: async (sourceId, key, offset, limit) => files.read(sourceId, key, offset, limit),
  dbTemplates: async () => dbread.templates(),
  dbSelect: async (template, params, db) => dbread.select(template, params, db),
};

const defs = buildCatalog(ports).map((d) => defineHandler(d));
const catalog = catalogView(defs);
const principal = toStudioPrincipal({ id: 'operator', perms: ['KB_ADMIN'] });

const deps = {
  db: async () => [],                // the Studio handlers do not use ctx.db
  audit: (entry) => auditLog.push(entry),
};

const turn = await runAgent(
  { request: 'How many stale nodes are in the product partition, and which sources produced them?' },
  principal,
  { model: anthropicModel({ role: 'agent' }), deps, catalog },
);
```

The server in `apps/server/src/agent.ts` wires this catalogue to its own port implementations and exposes it under `/api/agent/*`; the Studio UI's Agent screen is the front end.

## Boundaries

- **Declaration only.** No database, network or file-system access in this package. Every safeguard on the read extensions — rejecting paths outside the source root, line and byte caps, `SELECT`-only templates — is the responsibility of the port implementation.
- **Bounded queries.** Queries run inside a turn without a click, with arguments the model wrote. The Studio server caps `Source.search` (pattern length, bytes scanned, a time budget that interrupts a backtracking regular expression) and runs `Db.select` read-only; a host that supplies its own ports must bound them the same way.
- **No promotion.** There is no action that sets a node to `VERIFIED` or inherits verification. Reviewing and promoting are human actions in the Studio UI.
- **No free SQL.** `Db.select` names a template; the port decides what the template may do — in the Studio server, which databases it may run on (the caller's `db` can only pick among those) and that it runs read-only.
- **Closed catalogue.** Any action name not in the list is refused by the core as `UNKNOWN_HANDLER`.
- **Single operator.** `toStudioPrincipal` recognises one permission marker (`KB_ADMIN`). Multi-user identity is a host concern (see [docs/HOST_CONTRACT.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md) §2).
