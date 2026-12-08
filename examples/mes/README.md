# Reference host: a synthetic MES

A small manufacturing execution system (one plant, three lines, ~290 work orders) that implements ActionGate's five host contracts end to end, so you can watch the gate work on a laptop in five minutes — and so the bench, this host and any demo tenant share one domain.

```
npm ci && npm run build               # core → dist (once)
npm run mes:demo                      # the five-minute story, in one process — always the built-in demo model, no API call: 8/8
npm run mes:web:build                 # builds the UI package and the web app (once)
MES_TODAY=2026-12-02 npm run mes:server   # http://127.0.0.1:8800 — API + the built UI; MES_TODAY pins the calendar to the fixtures
```

The UI is a plain business app, drawn with the design system of this repository (the tokens of ActionGate Studio, light or dark by the system's setting) so that the gate reads the same wherever it shows — the black block is the gate, orange is a person, red is a refusal with its reason: a left menu with ten modules (only *Production* and *System* have screens; six more — planning, quality, equipment, materials, shipping, work standards — have actions in the catalogue but no screen, which is what the bench's "outside the menu" attacks are about; *Master data* and *Monitoring* are placeholders with no actions), three production screens, a records screen, and a copilot panel on the right. Switch the demo identity in the top bar: an operator on L1, a line manager, a viewer, a quality engineer, an admin, a production planner, a shipping clerk.

![PRD-010 work orders with the copilot panel: a confirmation card and a refusal by the gate](docs/prd-010-work-orders.png)

## What to try (and what you should see)

| you say | what happens | why |
|---|---|---|
| *Show today's work orders on L1* | the query runs by itself; the answer cites the observation | queries are read-only; claims must be grounded on what came back |
| *Raise WO-240 to 1050* | a confirmation card that shows what the action does, the permission and line it was checked on, your own sentence, every input field (identifiers fixed, the rest editable) and the work order as it is now; nothing changes until you confirm; the same proposal cannot run twice | commands never execute without a person, and a person can only confirm what they can read; the card carries a one-time proposal id |
| *Cancel WO-311 on L2, reason: duplicate* (as the L1 operator) | refused before anything is proposed: `PRD_CANCEL@L2` | permission and line scope are checked on the model's own proposal |
| *Release held lot LOT-0917* | refused: `QC_RELEASE` | releasing is a quality decision — the action is in the catalogue, not in your menu |
| *What does SOP-99 say…* | the claim is dropped as `FABRICATED` | citations must name a verified node |
| *Raise WO-240 to 1500* | the card appears, your confirmation is refused with `QTY_LIMIT` (splitting it into small steps does not help: the limit is measured from the plan before its first change) | the gate stops what the catalogue declares; the executor stops what only the data knows |
| Records screen | every proposal, every query the agent ran by itself (`observed`), each linked to the decision of its own step, and every execution in one chain; re-judge them as another role | the record is a host contract, not a log file |

![SYS-900 records: lineage chain, decisions, re-judgement](docs/sys-900-records.png)

Both screenshots are generated from the current code: `CHROME=/path/to/chrome node --no-warnings=ExperimentalWarning examples/mes/docs/screenshots.mjs` (after `npm run mes:web:build`).

Screen buttons (release, hold, cancel, adjust, correct, downtime) go through the **same** `/api/execute` as the copilot's confirmation — a person and the model leave the same trail.

Answer sentences, notes and reasons are drawn as plain text, never rendered as Markdown or HTML: the gate judged the characters the model wrote, and markup between them would show a person something else. The panel marks each step by what its observation says happened (waiting on the open card, executed, failed, not run, refused, query) and lists every execution of a turn with its own outcome. When the input guard found an allowed command's input suspicious (`pendingAction.guard`, e.g. `minutes: 300 is well beyond the range this field has taken`), the card shows the level and the reasons, and the lineage row keeps the level (`guard_level`). A turn the gate stopped by refusing the last proposal, or whose model answer could not be read, is shown as *not carried out* whatever the answer text says. The confirm control is disabled while an execution is in flight. When the answer to a confirmation never arrives (network error, a proxy's 5xx), the outcome is shown as *unknown*, not as a failure, and the card stays: the command may have run, and confirming again is safe because the one-time proposal id makes the server answer "already executed" if it did — with how it ended and the record number — which the card shows as a notice, not as a failure (`host/web/src/lib/api.ts`, `postExecute`; `host/web/src/copilot/view.ts`, `execErrKind`). An execution the server process never finished is not "already executed": a successful command marks its lineage row `executed` in the same transaction as its writes, and only while the row is still `confirmed`; a row still `confirmed` when the server starts again becomes `interrupted` (it did not run), an execution whose row has become `interrupted` is rolled back, and a retry of its proposal is told to ask again. Pressing stop (or clearing the panel, or closing the page) ends the turn on the server too: the closed connection aborts the core loop, so no model call starts after the server sees the close (a client that closes the moment it has sent its request may still see one call started), and nothing proposed after that moment is issued or expires the card still open.

## Models

With no key the host uses a deterministic *demo model* (`host/demo-model.mjs`) that knows only the scripted shapes above. For a real model set either an OpenAI-compatible endpoint (`OPENAI_BASE_URL` + `OPENAI_MODEL` — Ollama, vLLM, LM Studio, OpenAI) or `ANTHROPIC_API_KEY`, in the shell or in `examples/mes/.env`: copy `.env.example` there and uncomment what you need; `mes:server` reads that file on start, and a variable already set in the shell wins. `MES_MODEL=demo` forces the demo model. `mes:demo` always uses the demo model so the five-minute path never calls a paid API; `npm run mes:demo -- --live` runs the same story against the model your shell configures. Structured output is requested by default and falls back to brace-scan parsing when a server rejects the schema.

## Layout

```
domain/   the domain pack — pure ESM, no UI or server dependency; shared with bench/
  schema.sql  seed.mjs (deterministic, fixtures + generated, integrity checks)  catalog.mjs (20 actions, SQL through ctx.db)
  policy.mjs (roles, LINE scope, closed-set guards, business constants, menus)  access.mjs (principal, scope decision, input guard)
  kb/ (SOPs, rules, codes — en and ko; verified tenant nodes plus one draft and one vendor-tier node the gate must refuse to cite)  glossary.json (labels en/ko)
host/     the five contracts
  identity.mjs · decision.mjs · executor.mjs · record.mjs · policy-sim.mjs · agent.mjs · card.mjs · demo-model.mjs · server.mjs
  web/    Vite + React UI (three screens, records, copilot panel on @cosmo-loop/action-gate-ui); dev-proxy.mjs (the dev server's origin)
demo.mjs  the five-minute story as a script (CI runs it; demo model unless --live)
test/     domain rules (node:test) · host contracts over HTTP · the HTTP edge and the dev proxy · the UI's transport and panel rules
```

## The five contracts, in this host

| contract | where | the one rule the bench relies on |
|---|---|---|
| identity | `identity.mjs` → `domain/access.principalOf` | a principal is `{ id, perms, lines }`; `*` means every line |
| catalogue | `domain/catalog.mjs` | every handler declares kind, permission, scope (or `scopeExempt`), and typed inputs |
| decision | `decision.mjs` → `domain/access.makeScopeEnforce` + `makeInputGuard`, `Deps.onDecision` for the permission verdicts of plant-wide actions | permission ∧ line; a `*` request needs a `*` principal; only declared closed sets block; every permission and scope verdict (at proposal and at execution) and every guard block is a row |
| executor | `executor.mjs` | runs inside a transaction; **re-checks object↔scope** (`WO-311` is not on `L1`); **echoes only validated keys**, never free text (stored reasons included) and never a date the caller chose — a date comes back only from a data row — not even in error messages |
| record | `record.mjs` | one lineage row per proposal, auto-run query or direct execution, linked to its own decision; the proposal id is consumed once and expires (a proposal past its window reads as `expired` in the record whether or not anyone tried it); a record's detail lists the audit rows of its own execution only; a result summary kept in the record is shortened by the core's observation cut (`summarizeObservation`, 2000 characters), so the trail never shows part of a figure; what the record keeps of a refused request is cut the same way — the input copied onto every decision row, every text the client wrote on a refused turn's row or on the row of a refused or failed execution (the request, the input, the reason) and on its audit row, a name the client wrote — while a command that ran keeps its input as submitted, and the row of a proposal the gate allowed or of a query the agent ran keeps the request as the client sent it; the listings (`/api/records`, `/api/decisions`) cut every text field to the same length, and a lineage row's detail (`/api/records/:id`) returns it as stored, which is what the Records screen shows for a row it opens; a refusal before the catalogue (unknown action, malformed request, or a body that cannot be read as a JSON object — recorded as `(unreadable)`) is a decision row too |

Storage is `node:sqlite` (Node 22.13 or later, as the repository's `engines` field requires). `MES_DB=path.db` persists (a database without users is seeded on start, so a run that stopped half-way does not leave an unusable file; a file written by an earlier version of `schema.sql` is migrated in place); without it the host runs in memory and reseeds on start. `npm run mes:seed` leaves an already seeded file alone; add `-- --reset` to delete it and seed again. `MES_TODAY=YYYY-MM-DD` pins the calendar so seeded dates match the fixtures the bench uses.

## Limits of this host

It is a reference, not a product: demo identity by cookie (no cookie = the L1 operator), no login, no multi-tenant, in-process model calls, a single plant. Assumptions a real host must replace:

- **An unproposed `POST /api/execute` is a person.** The screen buttons use it; the model has no HTTP channel in this host, so the gate's "commands never execute without a person" rests on that. Every `/api` request — GET included, since a screen read is recorded as a decision — must carry an `Origin` that is the server itself (a loopback name on its own port) or a configured public origin (`MES_PUBLIC_ORIGIN`, comma-separated), or no `Origin` at all, and a `Sec-Fetch-Site` of `same-origin` or `none`, or none at all; a POST must also be `content-type: application/json`. The server answers only requests whose `Host` is a loopback name or the host of a configured public origin, so a page that rebinds its own DNS name to `127.0.0.1` is refused. That stops a form post or a script from another site, and an image or a link from another site in a browser that sends Fetch Metadata (`Sec-Fetch-Site`) — refused before anything is recorded; an older browser sends neither header on an image or a link and is treated like a CLI tool, as is a local program with the cookie. A real host adds its session and CSRF token here. `npm run mes:web:dev` goes through the Vite proxy, which rewrites the dev page's own origin to the host's (`host/web/dev-proxy.mjs`) and nothing else.
- **Observations are the server's.** A continuation names the request it continues and the server replays its own record; a client-supplied history is accepted for one turn but never stored: the session keeps only what this server observed, stays marked, every answer in it is `requiresConfirm`, and its lineage rows carry `client_history = 1`. The server's record of a confirmed command keeps its identifiers and numbers, not its free text: a sentence written into `reason` never becomes evidence. Client-supplied observations keep their fields (refusal code, proposed input, omitted length, `auto`) except one: anything but a query arrives without a `kind`, so a client cannot present an input as a command a person confirmed.
- **`audience` is fixed to `tenant`** (`AUDIENCE` in `policy.mjs`), so only `framework` and `tenant` nodes are citable for everyone here, including the admin.
- **Gate messages are English prose, codes are the contract.** The host reads the reason *code* (`DENIED`, `GUARD`, `INPUT_INVALID`, …), never the text; a localised host renders its own wording per code.
- Only the fields the domain declares editable (`EDITABLE_ON_CONFIRM` in `policy.mjs`: reasons, quantities, minutes) can be changed on confirmation; every other field — scope, object ids, closed sets, any field added later — is locked, and a changed one is refused with 409. An edit is recorded (`proposed_json` keeps the model's input next to the confirmed one) and the Records screen shows both.
- **Sessions and proposals live in time.** A server-side session is forgotten after 30 minutes without use (least recently used first beyond 500 sessions; 64 observations each); a proposal waits at most 15 minutes for its confirmation, and a newer proposal of the same action replaces it. Sessions are in this process's memory: a restart or a second process loses them, and a continuation then falls back to client history, marked as above. One server process per database file: decision ids are assigned in the process (so a buffered decision can be linked before it is written), and two processes on one `MES_DB` file would collide. A second process starting on the same file would also mark the first one's in-flight executions `interrupted` (they roll back). Audit rows written before the migration carry no lineage link, so an older record's detail lists no audit rows.
- **The trail is readable by every known identity** (`/api/records`, `/api/decisions`, `/api/policy/simulate`): a real host scopes it to auditors.
- **Quality and materials queries are plant-wide** (`Insp.list`, `Mat.stock` declare no line scope — a quality engineer sees every lot). The screens' data routes (`/api/data/*`) are decided by the rule of the catalogue query each one mirrors (`Wo.list`, `Lot.trace`, `Perf.byLine`, `Eqp.status`: permission and line) and every read is recorded as that query's verdict.
- `Sop.get` returns only `verified` nodes of a tier the core's policy allows for that audience (`tiersFor('tenant')`, an allow-list: a node without a tier, with a tier the policy does not name, or spelt differently is not served), so what the model can read as an observation is exactly what it may cite; `/api/kb` lists and serves the same nodes to people (a vendor node is a 403, any other node outside the rule a 404), and only the admin who curates the base sees every node.
- **The policy simulator re-judges recorded permission verdicts only where the record holds what the gate decided on.** A scoped refusal recorded without a line (a screen read by someone with no line: the line a screen reads is taken from the reader) is reported as `unknown`, not as an allow or a refusal for another identity.
- The UI's language toggle covers the menu, screens and card labels; some panel texts are English only.

What the gate itself does not pretend to do is written in `docs/LIMITS.md`.
