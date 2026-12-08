# @cosmo-loop/action-gate-server

The Studio backend. A Fastify service that hosts `@cosmo-loop/action-gate` for operating a knowledge base: it runs ingest jobs over registered sources into partitioned markdown knowledge stores, serves the knowledge base for search and review, exposes an agent endpoint whose catalogue comes from `@cosmo-loop/action-gate-adapter-studio` (and, when a repository file is present, `@cosmo-loop/action-gate-adapter-dev`), reports model-provider status, and streams job and agent progress to the Studio UI.

This application is part of the repository and is **not published to npm** (`"private": true` in its `package.json`). It is run from a checkout.

## What it serves

| Area | Routes | Notes |
|---|---|---|
| Health and identity | `GET /api/health`, `GET /api/me` | `/api/health` is the only route open without the token; without a valid token it returns only `ok`, `auth` and `time`. |
| Sources and ingest | `GET /api/sources`, `POST /api/ingest/runs`, `POST /api/ingest/run-all`, `GET /api/ingest/runs`, `GET /api/ingest/runs/:runId/events` (SSE), `GET /api/ingest/batch`, `DELETE /api/ingest/batch` | One job per source at a time (a second start for the same source answers 409, also when both arrive together; an undefined source answers 404); `run-all` queues sources sequentially as a batch. Event ids on the SSE stream are the run's absolute event numbers, so `Last-Event-ID` resumes without skipping; the server keeps the last `ACTIONGATE_SSE_RING` events of a run (default 5000). |
| Knowledge base | `GET /api/kb/domains`, `GET /api/kb/partitions`, `GET /api/kb/stats`, `GET /api/kb/nodes`, `GET /api/kb/nodes/*`, `GET /api/kb/query`, `GET /api/kb/source`, `GET /api/kb/graph`, `GET /api/kb/orphans`, `GET /api/kb/verified-candidates` | Read surface shared by the Studio UI and the MCP server. |
| Review and promotion | `POST /api/kb/review`, `POST /api/kb/verify`, `POST /api/kb/unverify`, `POST /api/kb/inherit-verified`, `DELETE /api/kb/stale` | Promotion to `VERIFIED` happens only here, by the operator; the agent catalogue has no promotion action. `GET /api/kb/nodes/*` returns the node's `fingerprint`; `verify` takes `{ id, expectedFingerprint }` and answers 409 `content-changed:<id>` when the node is no longer the one shown, 409 `already-verified:<id>` when it is already verified. `unverify` takes `{ id, expectedFingerprint, reason }` and returns the node to the grade, method and evidence it had before promotion (kept in `meta.verifiedFrom`), recording the withdrawal in `meta.unverified`; a node written `VERIFIED` by hand has no prior grade and is refused (409 `no-prior-grade:<id>`). `GET /api/kb/verified-candidates?source=<id>` lists every inherit candidate `{ id, type, title, excerpt, fingerprint }`, sorted by id (at most 500, with `truncated` when more exist); `POST /api/kb/inherit-verified` takes `{ source, items: [{ id, fingerprint }] }` (1–500 items, no id twice) and promotes only those, each bound to its fingerprint. A named node that is no longer a candidate (`not-a-candidate:<id>`), changed since (`content-changed:<id>`), is already verified or stale is reported under `skipped` and the others go on; a candidate the request does not name stays as it is. A request with only the former `digest` is a 400. An unexpected failure answers 400 with `promoted` and `skipped` so a partial promotion is visible. `DELETE /api/kb/stale` (and the agent's `Kb.purgeStale`) never deletes a `VERIFIED` node, stale or orphan: re-extraction would bring back a draft, not the verification. Kept nodes are reported as `keptVerified`; `GET /api/kb/orphans` reports how many orphans are `VERIFIED`. |
| Agent | `GET /api/agent/info`, `GET /api/agent/catalog`, `GET /api/agent/models`, `GET /api/agent/providers`, `POST /api/agent/models/test`, `POST /api/agent/ask`, `POST /api/agent/ask-stream` (SSE), `POST /api/agent/execute`, `GET /api/agent/audit` | Returns 404 on every route except `info` when no model provider is configured. Queries run inside the turn; `ask-stream` stops the turn when the client closes the connection (no further model calls or auto-run commands). Commands return `needs-confirm` and run only through `execute` — except `Dev.write` when `actiongate.repos.json` exists (see *Conformance*). |

Request validation failures return 400 with `error` as one line (`<field>: <message>; …`) and the structured `issues`. Node ids in requests must match the store's id rule (`NODE_ID_RE`). The server listens on `127.0.0.1` only. Cross-origin browser requests are accepted from the exact origins in `ACTIONGATE_CORS_ORIGINS`; requests without an `Origin` header (same origin, CLI) pass.

## Running from the repository root

```bash
npm install
npm run build          # compiles packages/core to dist; the server consumes the core as CommonJS
cp apps/server/.env.example apps/server/.env
cp apps/server/actiongate.sources.example.json apps/server/actiongate.sources.json
# edit both files, then:
npm run studio:server  # tsx watch; default port 8790
```

Related root scripts:

| Script | Purpose |
|---|---|
| `npm run studio:server` | Start the server in watch mode. |
| `npm run studio:ui` | Start the operator UI, which proxies `/api` to this server. |
| `npm test -- ingest` | Run the ingest regression suite (`examples/ingest/verify.ts`) through the shared test runner. |
| `npm run studio:kb-consumer` | Materialise consumer directories from the `consumers` section of `actiongate.sources.json` as symbolic links to partition directories under the KB root. |

## Configuration

### Environment (`apps/server/.env`, see `.env.example`)

The server loads `.env` from its configuration directory (`apps/server` unless `ACTIONGATE_CONFIG_DIR` names another) at start, without overriding variables already set in the process.

| Variable | Role |
|---|---|
| `PORT` | Listen port; default `8790`. |
| `NODE_ENV` | `production` turns on fail-closed behaviour: the server refuses to start without `ACTIONGATE_API_TOKEN`, and refuses to start while the identity seam is the environment-based operator (see *Identity*). |
| `ACTIONGATE_OPERATOR` | Single-operator identity for development; the operator holds `KB_ADMIN`. |
| `ACTIONGATE_API_TOKEN` | Bearer token required on every request except `/api/health` and CORS preflights. The decision is made on the matched route, so percent-encoded or otherwise re-spelled paths need the token too; unknown paths answer 401 without it. Compared in constant time. Empty in development means no authentication, with a warning, and then only requests whose `Host` header is loopback (`localhost`, `127.x.x.x`, `[::1]`) are served, which stops DNS-rebinding pages. Tokens are accepted in the `Authorization` header only, never in the query string. Without a token, state-changing requests also need `Content-Type: application/json` (415 otherwise) and no foreign `Origin` (403), see C14 under *Conformance*. |
| `ACTIONGATE_CORS_ORIGINS` | Comma-separated exact origins; default is the Studio dev origin on port 8791. |
| `ACTIONGATE_SSE_RING` | Events of one ingest run kept for SSE replay (default `5000`); a client that reconnects after older events were dropped gets the ones still kept. |
| `ACTIONGATE_KB_ROOT` | Root of the markdown knowledge stores, one subdirectory per partition; default `<repo>/.kb-local`. |
| `ACTIONGATE_RULES_SOURCE` | source id (from `actiongate.sources.json`) used by `Knowledge.draftProc`; unset → the action reports `not configured` |
| `ACTIONGATE_DB_URL` / `ACTIONGATE_DB_SCHEMA` | PostgreSQL journal for runs and the node index; commented out in `.env.example`. When unset or unreachable the server falls back to an in-memory journal (run history is lost on restart; node files are kept). |
| `ACTIONGATE_CONFIG_DIR` | Directory that holds the server's local files: `.env` and the `actiongate.*.json` files. Default `apps/server`. Read from the process environment only (it decides where `.env` is). The tests point it at an empty directory, so a developer's own configuration never changes a test result. |
| `ACTIONGATE_DB_FILE` | Path of the database template file; default `apps/server/actiongate.db.json`. |
| `ACTIONGATE_SEARCH_BUDGET_MS` | Time budget of one `Source.search` (default `2000`); the search stops with `stopped: "time-limit"` and the hits found so far. |
| `ACTIONGATE_AGENT_LOG_DIR` | Directory of the agent audit and error logs (`.kb-agent-audit.jsonl`, `.kb-agent-errors.log`); default the repository root. |
| `ACTIONGATE_SOURCES` | Path to the source definition file; default `apps/server/actiongate.sources.json`. |
| `ANTHROPIC_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_API_KEY` | Model providers when no `actiongate.providers.json` exists: the first creates an Anthropic provider, the second an OpenAI-compatible one. |
| `ACTIONGATE_MODEL_AGENT`, `ACTIONGATE_MODEL_DRAFT` | Default model per role for the Anthropic provider (then `ANTHROPIC_MODEL`, then the built-in default). `defaults` in `actiongate.providers.json` takes precedence. |
| `GITEA_TOKEN` (or the name given in a repository's `pr.tokenEnv`) | Pull-request token for the dev adapter. |

### Files (all git-ignored; each has a committed `*.example.json`)

| File | Purpose |
|---|---|
| `actiongate.sources.json` | Without it the server starts with no sources and logs one warning. Knowledge sources (`kind`, `domain`, `tier`, `ns`, `root`, include/exclude patterns, `extractors`, `configText`), partition metadata, and consumer bundles. A source without `domain` lands in the partition `default`. The example's roots (`docs`, `examples/mes/domain/kb`) exist in this repository. |
| `actiongate.providers.json` | Model providers with `apiKeyEnv` names and per-role defaults; model references are `<providerId>::<modelId>`. Optional; the environment variables above are the fallback. |
| `actiongate.repos.json` | Repositories the dev adapter may open requests against. Optional; without it the `Dev.*` catalogue is not loaded. |
| `actiongate.db.json` | Read-only database template queries for `Db.templates` / `Db.select`. Optional; Oracle (`oracledb`) only. A template runs only on the databases it names (`db`, or `dbs`; neither = `defaultDb`), SQL must be a single `SELECT`/`WITH` without row locks, and each query runs in a read-only transaction that is rolled back. `Db.select` is a query, so it runs without a click and its rows go to the model provider: name a production database in a template only if those rows may leave. |

## Identity

Development mode uses a single operator named by `ACTIONGATE_OPERATOR`. In production `resolvePrincipal()` throws by design and the server refuses to start while it does: a login module must replace it (`src/principal.ts`) before the server starts. See [../../docs/HOST_CONTRACT.md](../../docs/HOST_CONTRACT.md) §2.

## Ingest: connectors and extractors

The only connector is `fs` (a directory tree). It does not follow symbolic links (a link could point outside the root); links and unreadable entries are skipped and logged, and only a missing root fails the source. `Source.read` and `GET /api/kb/source` serve exactly the keys ingestion captures: a key is read only when every path component passes the source's `exclude`, no component is a symbolic link, and the file is a regular file that passes `include`; the last component is opened without following a link.

Extractors run per source. Without an `extractors` list a source gets the four generic ones. The other four are written for one legacy stack — an Oracle database with a VB.NET WinForms client being migrated to TypeScript screens — and run only when a source lists them. Treat them as examples of a host-specific extractor, not as general support for those languages.

| id | runs by default | reads | notes |
|---|---|---|---|
| `markdown` | yes | `.md` documents | front matter, `##` sections, wiki links and relative `.md` links |
| `ts-module` | yes | `.ts`/`.tsx` files | one module node: exports, relative imports, the first block comment |
| `ts-contract` | yes | `.ts`/`.tsx` files | one node per exported symbol: component props, function and hook signatures, type members (syntax only) |
| `config-file` | yes | configuration and deployment files (JSON, YAML, `.env`, nginx, Dockerfile, …) | keys and structure only, see below |
| `plsql` | no | Oracle PL/SQL DDL (`CREATE OR REPLACE PROCEDURE/FUNCTION/PACKAGE`) | header banner, parameters, `P_CASE` branches, `V_ERRTYPE` error codes, table and routine references — the conventions of one code base |
| `plsql-rules-llm` | no | the same files | drafts business rules with a model: **sends source text to the model provider** |
| `vb-form` | no | VB.NET WinForms form files (`.vb`) | handlers, `MsgBox`/`MessageBox.Show` messages, table and procedure references |
| `screen-map` | no | `.tsx` screens whose leading comment block follows a fixed template with Korean field labels (screen name, description, legacy form, procedures) | links a screen to its legacy form and procedures |

**Config files.** `config-file` stores a file's keys and structure with every value replaced by `[redacted]`, because node bodies reach the Studio UI, the MCP server, the agent and the model provider. A source may opt in to the text itself with `"configText": "raw"`; the text then still passes the secret redaction (`key = value` forms whose key names a password, secret, token, API or access key, credential; JSON keys; URL user-info; `Bearer`/`Basic` values; private-key blocks; `curl -u` credentials; `sk-`/`ghp_`/`glpat-`/`xox…-`/`AKIA`/`AIza`/Stripe/npm token prefixes). Redaction is a pattern list, not a guarantee — do not point a raw source at files that hold real credentials. The TypeScript extractors copy declarations, JSDoc and file headers into node bodies and redact each part: declarations, signatures, types and the file header by the code rule, JSDoc and member comments by the prose rule below, and a default value whose name marks a secret is left out. In the symbol excerpts the syntax tree decides: every string and template literal in the initialiser of a secret-named declaration, property, class field, enum member, parameter, destructuring default or assignment is replaced, however it is written (escaped quotes, a template literal or a concatenation over several lines, a `Map` literal), and a computed key (`['api' + 'Key']: '…'`, `obj[k] = '…'`) counts as a secret name because the extractor cannot read it. The text rule used for file headers, PL/SQL and VB follows the statement the same way: from `name =`, `name :=` or `name:` to its `;`, `,` or closing bracket, or to a line break that does not continue it with an operator. Every redaction pattern runs in time linear in its input; the JWT shape reads each run of token characters once. Every extractor's drafts (title, body, meta strings) pass the prose redaction once more on their way to the store, so an extractor added to the registry later cannot skip it. The code rule errs toward removing: the type of a secret-named parameter (`apiKey: string`) and the literal of a `…Key` name (`storageKey = 'theme'`) are redacted too. A `VERIFIED` node keeps its stored text while its source is unchanged, so a redaction rule added later reaches it only when the source changes (which clears the verification); a secret found in such a node is removed at the source. In shape mode the body of a YAML block scalar (`key: |`) is dropped whole, and `word args…` lines keep their first word only in nginx `*.conf` files and Dockerfiles, where it is a directive name. Markdown bodies use a narrower redaction: a name is secret when a secret word (password, passphrase, secret, token, credential, API, access, private or auth key) ends one of its words anywhere in the name — `DB_PASSWORD`, `PGPASSWORD`, `GITHUBTOKEN`, `jwtsecret`, `accessToken`, `passwordFile` — but not where the name goes on in the same case (`maxTokens`, `tokenizer`, `secretary`, `passwords`); `pass` counts only as a later segment (`DB_PASS`, `dbPass`, never `passes` or `bypass`) and `pw`/`pwd` only as a whole segment or a camelCase tail. Inline code stays intact.

## Conformance with docs/HOST_CONTRACT.md

Studio is a single-operator tool behind a bearer token: whoever holds the token is the person who confirms. It is the repository's second host and deviates from the contract in these places; the reference host (`examples/mes`) is the one that implements every line.

| # | contract | Studio |
|---|---|---|
| C1 | principal from the host's auth; audience from identity | One operator from `ACTIONGATE_OPERATOR` (development only; production refuses to start without a login module). `context` comes from the request body and the operator sees every tier. |
| C9 | commands only after confirmation, with a one-time proposal id | `POST /api/agent/execute` takes `{ name, input }` without a proposal id: the token holder is the confirming person, and a direct call is indistinguishable from a click. Permission, input spec, guard and audit still apply through `runHandler`. |
| C9 / §5 | `autoCommands` opt-in | When `actiongate.repos.json` exists, commands the dev adapter marks `sandbox` run without a click. That is `Dev.write` only: its effect stays inside a separate git work tree the dev adapter creates for the request (an isolated work tree, not an operating-system sandbox), and only a later confirmed command (`Dev.commit`, `Dev.pr`) publishes anything. `Dev.gates` runs the repository's configured gate commands against code the model wrote, with the server's user rights; the adapter marks it `sandbox` only when the host injects an isolated `runGate`, and this server injects none, so `Dev.gates` stops for confirmation. |
| C10 | durable decision and lineage records | Only the audit trail (`.kb-agent-audit.jsonl` and `GET /api/agent/audit`); no decision or lineage rows. |
| C11 | continuations use server-held observations | Studio keeps no turn record: a continuation sends its history from the browser. Every answer produced in a turn that received history is marked `requiresConfirm` with the note *grounded on client-supplied history*. |
| C13 | verified/tier respected on every path | The citation gate cites verified nodes only, but the KB read routes and `Kb.query`/`Kb.node` list every grade on purpose — Studio is where drafts are reviewed. The core's citation gate finds the knowledge base through `ACTIONGATE_KB_PATH`, which the server sets to `ACTIONGATE_KB_ROOT` when it is unset (the whole root, every partition) instead of passing a KB object. |
| C14 | POST writes need JSON + same origin, or a session token | Covered by the bearer token. Without a token (development only): the loopback `Host` check stops DNS rebinding, and every `POST`/`PUT`/`PATCH`/`DELETE` is refused with 403 when it carries an `Origin` outside `ACTIONGATE_CORS_ORIGINS` (including `null`), and every `POST`/`PUT`/`PATCH` with 415 unless its `Content-Type` is `application/json` — so a page on another site cannot send a preflight-free cross-site write. Clients with nothing to send post `{}`. |
