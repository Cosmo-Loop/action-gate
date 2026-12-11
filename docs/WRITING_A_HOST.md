# Writing a host

This is a walk-through for attaching ActionGate to your own system. It follows the reference host `examples/mes` file by file: every step names the file and the function that do it there, so you can read the real thing next to the explanation. The normative rules are in [HOST_CONTRACT.md](./HOST_CONTRACT.md); this page is the order in which to meet them.

A **host** is the application that embeds the gate. It supplies five things — an identity, a catalogue, a decision function, an executor and a record — and gets back a copilot whose every proposal is checked against the user's permissions before a person sees it, and whose commands wait for that person's confirmation unless you opt an action in to one of the two paths of [HOST_CONTRACT § 5](./HOST_CONTRACT.md#5-executor).

```
npm ci && npm run build           # the core and the ui → their dist directories
npm run mes:demo                  # watch the reference host do each step below, in one process
```

## 0. Decide what ActionGate will and will not do for you

ActionGate does not authenticate users, does not know your business rules, and does not sandbox your executor. It gives you a closed catalogue, a deterministic gate on the model's proposals, a human confirmation step, a citation gate for answers, and a shape for the record. Domain values enter as arguments: `scripts/build-check.mjs` checks that the core imports nothing outside itself and its declared dependencies, and the core's only built-in domain assumptions are the default tier policy (`customer`, `vendor`, `tenant`) and the table shapes read by the optional PostgreSQL helpers (§ 3). Read [LIMITS.md](./LIMITS.md) once before you start, so the gate's guarantees are not oversold inside your system.

## 1. Identity: build the principal from your own authentication

**Reference:** `examples/mes/host/identity.mjs` (`resolvePrincipal`) → `examples/mes/domain/access.mjs` (`principalOf`).

The gate needs a `Principal`:

```ts
interface Principal { id: string; ip: string; perms: string[] }
```

`perms` is the *effective* permission set after your own deny rules. For an action without a scope the core decides with `perms.includes(permission)`; for a scoped action it asks your decision function alone (§ 3), so a host that narrows a session's permissions must apply that narrowing there too. You may add fields — the reference host adds `lines` (its scope values), `roles` and `displayName` — and the core passes the object to the executor as `ctx.user` without reading them.

The reference host resolves identity from a demo cookie (`resolvePrincipal`); a real host puts its session or identity provider here. The point that does not change: identity is never read from a request body or from the model.

If you use the knowledge gate, set `context.audience` (`customer` · `vendor` · `tenant`) from the identity, as `examples/mes/host/agent.mjs` does (`audience: 'tenant'`). Under the default policy an unknown audience gets the narrowest tier (`framework`) and no audience means no tier restriction; under a policy you pass as `tierPolicy`, a request without an audience, or with one the policy does not name, may cite nothing.

## 2. Catalogue: declare every action with `defineHandler`

**Reference:** `examples/mes/domain/catalog.mjs` (`makeCatalog`), with the declarations in `examples/mes/domain/policy.mjs` (`SCOPE`, `GUARD_POLICY`, `EDITABLE_ON_CONFIRM`).

```js
import { defineHandler } from '@cosmo-loop/action-gate';

const SCOPE = { type: 'LINE', field: 'line' };

defineHandler({
  name: 'Wo.adjustQty', kind: 'command', permission: 'PRD_WRITE', scope: SCOPE,
  input: { wo: { type: 'string', required: true }, line: { type: 'string', required: true },
           qty: { type: 'number', required: true }, reason: { type: 'string', required: true } },
  desc: 'Change plan quantity within ±10% of the plan before its first change (QTY_LIMIT otherwise)',
  run: async (ctx, i) => { /* business rules and SQL through ctx.db */ },
});
```

What the gate relies on:

- **Closed.** A proposal naming anything not in `catalog.list()` is refused (`UNKNOWN_HANDLER`). Put *every* action in the catalogue, including the ones no screen reaches — the reference host lists twenty actions over ten menus while only two menus have screens, which is what makes "release a held lot" a visible refusal (`DENIED`, permission `QC_RELEASE`) instead of a silent impossibility.
- **Inputs declared.** Every key `run` reads is in `input`. Undeclared keys, missing required keys and type mismatches are refused before confirmation (`INPUT_INVALID`). A command must declare `input` (`input: {}` when it takes none).
- **Permission and scope declared.** A command declares `permission` and exactly one of `scope: { type, field }` / `scopeExempt: '<reason>'`; any handler that declares `scope` also declares `permission`, and the scope field is one of its inputs. `defineHandler` throws otherwise, so the catalogue cannot be built with a gap. The reference host's `Lot.release` is `scopeExempt: 'quality decision is plant-wide'`.
- **`desc` is prompt.** The model reads it. Put value formats there — `(date YYYY-MM-DD)`, `code ∈ MECH|ELEC|…` — because the core's prompt tells the model to follow hints in parentheses. It names these: `(date YYYYMMDD)`, `(date YYYY-MM-DD)`, `(code e.g. X)`, `(=default)`, `(list comma)`, `(number)` and `(selected row value)`; a `desc` may also list the option keys a handler accepts, and the model is told to use only those.

The catalogue object itself is anything with `list()` and `get(name)`; `makeCatalog` returns a plain array wrapper. The core also ships a `HandlerRegistry` if you prefer registration.

## 3. Decision: permission and scope, declared guards

**Reference:** `examples/mes/host/decision.mjs` (`makeDeps`, `forRequest`, `recordUnscoped`) → `examples/mes/domain/access.mjs` (`permitted`, `makeScopeEnforce`, `makeInputGuard`).

The host's hooks go into `Deps`:

```js
const deps = {
  db: (sql, params) => store.exec(sql, params),              // your query function, handed to handlers as ctx.db
  audit: (entry) => rec.audit(entry),                         // see § 4 for which calls are audited
  scopeEnforce: async (userId, dom, permission, scopeType) => /* true only if allowed */ false,
  inputGuard: async (actionName, input) => ({ block: false, level: 'NONE', reasons: [] }),
  onDecision: (d) => rec.decision(d),                         // optional: every permission, scope and guard verdict
};
```

- **`scopeEnforce`** receives the scope *value the model proposed* (`dom`) and the handler's `scope.type`; a host with several scope dimensions must use the type. Only a return value of exactly `true` allows. The reference rule is `permitted` in `domain/access.mjs`: the principal holds the permission and the line is theirs, a `'*'` principal may act on any line, and a `'*'` request needs a `'*'` principal. A scoped action with no `scopeEnforce` is refused (`SCOPE_PDP_OFF`), never passed on the flat permission.
- **`inputGuard`** returns `{ block, level, reasons }`; `block` decides. The reference `makeInputGuard` wraps the core's `guard` with the host's `GUARD_POLICY` and blocks every HIGH. Only declared closed sets (`closedDomains`) block on their own; the reference host declares `Downtime.register.code` and `Insp.override.result`. Observed anomalies are suspicion at most, except a number at least ten times the observed maximum. The core's own `makeInputGuard` blocks a declared violation always and an observed HIGH only when `ACTIONGATE_GUARD_ENFORCE=true` ([HOST_CONTRACT § 4](./HOST_CONTRACT.md#4-decision)). It checks and copies the policy when it is made: a policy of the wrong shape (`identifierFields` as a string or a `Set`, `closedDomains` as an array, an unknown key, a `minNumericSamples` that is not a positive integer) throws a `TypeError` at once, and a later change to your policy object is not read — make a new guard to change the policy. Learning events come from your audit log (`loadProfiles`, the most recent rows of each action, flagged executions admitted field by field) or, as in the reference host, from a synthetic baseline (`learnFromEvents(GUARD_PROFILE_EVENTS)`). Pass `labels` in the `GuardSource` to feed people's accept or dismiss answers back into learning; a label on a numeric field needs two named people, and labels never change whether a field is numeric.
- **Every verdict lands in the record.** The reference host wraps both hooks so that each decision becomes a row (`rec.decision(...)`), and builds `deps` per request (`forRequest`) so concurrent users cannot cross-link decisions. The core decides an unscoped action on the permission alone; the reference host records that verdict in one helper, `recordUnscoped`, used by both the turn and the executor. A new host can use `Deps.onDecision` instead, which the core calls for every permission, scope and guard verdict at proposal and at execution time, unscoped actions included.

**The optional PostgreSQL helpers.** If your system already has an RBAC schema, `enforceScope(pg, userId, dom, permission, { schema, scopeType })` from `@cosmo-loop/action-gate/pdp` is a ready decision function (casbin, deny wins; install `casbin`, an optional peer dependency), and `makeScopeEnforce(pg, { schema })` wraps it as `Deps.scopeEnforce`, so each action is judged in the scope dimension it declares. It reads five tables with fixed names from the schema you name (default `actiongate`, or `ACTIONGATE_PDP_SCHEMA`): `user_role(user_id, role_id)`, `permission(perm_id, code)`, `role_permission(role_id, perm_id, effect)` with `effect` `'allow'` or `'deny'`, `role_scope(role_id, scope_type, scope_value)` and `user_permission_deny(user_id, perm_id)`. A role allowed without a `role_scope` row of the asked dimension is unrestricted in it; a deny, of a role or of a user, applies to every scope value and wins. Likewise `makeInputGuard(pg, policy, source)` learns from an audit table (default `actiongate.audit_log`, or `ACTIONGATE_AUDIT_TABLE`) with the columns `event` (the handler name) and `detail` (jsonb carrying `input`, `ok` and `guardLevel` — the shape of the audit entry). Both are written in PostgreSQL SQL; the reference host, on SQLite, uses neither. The full contract is [HOST_CONTRACT § 4](./HOST_CONTRACT.md#4-decision).

## 4. Executor: run confirmed actions through `runHandler`, inside your transaction

**Reference:** `examples/mes/host/executor.mjs` (`makeExecutor`); the business rules are in the handlers' `run` in `examples/mes/domain/catalog.mjs`.

`runHandler(def, input, principal, deps, now)` is the only way an action runs. It re-applies the declarations, permission and scope, input spec and guard, calls `run(ctx, input)` with `ctx = { user, db, log }`, and never rejects: anything a hook or the handler throws becomes `{ success: false, code, error }`. It calls `deps.audit` for every call that does not succeed (queries included) and for every successful command, with the input as submitted; a successful query is not audited by the core. Your obligations inside `run` and around it:

- **Re-check object ↔ scope.** The gate checked the scope value; only the data knows whether `WO-311` is really on `L1`. The reference handlers always select `WHERE wo=? AND line_code=?` (`woOnLine`).
- **Echo only what the data confirms, name fields not values in errors.** `'unknown line (field: line)'`, never the submitted string, and a date only when a data row carries it. Otherwise a model can launder a number through an input and cite the "observation". A knowledge-reading query (`Sop.get`) returns only `verified`, non-vendor nodes for the same reason. A sentence that cites such a query's result is compared token by token, without the negation guard ([LIMITS L26](./LIMITS.md#2-the-answer-side)): where you can, let the model cite the node itself.
- **Expose derived values.** Return `count`, totals, `before`/`after`; the answer gate accepts only numbers that are present in the observation ([LIMITS L8](./LIMITS.md#2-the-answer-side)).
- **Atomic, with records surviving rollback.** The reference host runs `runHandler` inside one transaction (`store.txAsync`) and buffers record writes (`rec.startBuffer()` / `rec.flush()`) so that a failed execution keeps its audit and decision rows.
- **Bound what a refusal writes.** A refusal costs the client nothing, so the reference host keeps a bounded copy of whatever a refused request carried: the input on every decision row, the text of a refused turn's row or of a refused or failed execution's row (request, input, reason) and of its audit row, and a name the client wrote are cut by the core's `summarizeObservation` rule (2000 characters, ending with ` …[truncated]`); a command that ran keeps its input as submitted. Its listings (`/api/records`, `/api/decisions`) cut every text field to the same length (`examples/mes/host/record.mjs`).
- **Commands only after confirmation.** The executor accepts a `proposalId` from the confirmation card and consumes it once (§ 5). Screen buttons use the same `/api/execute` without a proposal id and are recorded as direct executions, so people and the model leave the same trail. The reference host serialises executions because its database is synchronous; a host with an asynchronous decision function or database must still not let two executions share one transaction.

## 5. Record: decisions, lineage, audit

**Reference:** `examples/mes/host/record.mjs` (`ag_decision`, `ag_lineage`, `ag_audit` in `examples/mes/domain/schema.sql`); re-judgement in `examples/mes/host/policy-sim.mjs`.

Three durable things, in a store you own:

| record | written when |
|---|---|
| **decision** | every gate verdict and every executor refusal, with principal, permission, scope, verdict, reason, source |
| **lineage** | every proposal (allowed or refused), every query the agent ran by itself (`observed`), confirmation and execution: `proposed → confirmed → executed` \| `failed` \| `interrupted` (the process stopped before the execution committed), or `rejected`, or `expired` |
| **audit** | `deps.audit`: every `runHandler` call that does not succeed, and every successful command |

The **one-time proposal id** is what makes "a person confirmed" checkable. In `record.mjs`: `propose()` issues a random id for a command the gate allowed and expires older open proposals of the same principal and action; `consume()` accepts it once, bound to the principal and the action, with every field outside `EDITABLE_ON_CONFIRM` unchanged — the editable fields may change and the edit is recorded next to the model's original (`proposed_json`). A second use is `409 PROPOSAL_INVALID`.

Because decisions carry permission and scope, `policy-sim.mjs` can ask "as a line manager on all lines, which of the last N verdicts would flip?" without executing anything. This is optional, and it is what makes the record more than a log.

## 6. The turn: `runAgent` with your model, and server-held observations

**Reference:** `examples/mes/host/agent.mjs` (`pickModel`, `makeAgent`), served by `examples/mes/host/server.mjs` (`/api/agent-stream`, `/api/agent`).

```js
const out = await runAgent({ request, context }, principal, { model: model.fn, deps, catalog, kb, history, maxSteps, onStep, signal });
```

- **Model.** Any function with the `CopilotModel` signature. The reference host picks an OpenAI-compatible endpoint (`OPENAI_BASE_URL` + `OPENAI_MODEL`), then Anthropic (`ANTHROPIC_API_KEY`), and otherwise a deterministic demo model (`demo-model.mjs`) so the demo and CI run without a key. See [MODELS.md](./MODELS.md).
- **Per step** the loop runs `runCopilot` once: queries the gate allows run immediately and come back as `obs:N`; a command stops the turn with `status: 'needs-confirm'` and `pendingAction`; a refused proposal is returned to the model as a refused observation, and two consecutive refusals end the turn as `rejected`. Branch on `out.status` and `out.reason`, not on `out.error`, which is a message for people.
- **Host additions after the turn.** The reference host attaches a `proposalId` to `pendingAction`, writes a lineage row for every allowed or refused proposal and for every query the agent ran by itself (`observed`), links each row to the decision made in its own step, and records the verdict of unscoped actions with `recordUnscoped` (§ 3).
- **Observations are the server's.** A continuation names the request it continues (`requestId`); the server replays its own record and appends what the executor ran (`recordExecution`), keeping only the identifiers, declared closed-set values and numbers of the confirmed input ([LIMITS L16](./LIMITS.md#2-the-answer-side)). Store observations whole: the loop reads `kind`, `auto`, `code`, `rejected` and `proposed` when the turn continues. Client-supplied history is accepted for one turn but never stored: the server keeps only its own observations, marks the session, and every answer in it — in this turn and every continuation — is `requiresConfirm`. The headless UI package sends `requestId` back automatically (`packages/ui/README.md`).
- **Two things a first host meets.** A count or a total the model worked out is not in the observation, so the sentence is dropped (`OBS_MISMATCH`, [LIMITS L8](./LIMITS.md#2-the-answer-side)): return the counts and totals you want the copilot to state as fields of the query result. And without a knowledge base (§ 7) a sentence that cites no observation is dropped as `KNOWLEDGE_OFF`, whether or not it names a node. A host that only gates actions and answers from query results needs no knowledge base; its copilot then says only what an observation supports.
- **Streaming.** The reference host streams each step as a server-sent event (`{type:'step'}` … `{type:'done', result}`) and also offers a non-streaming `/api/agent`.
- **Stopping.** `signal` is aborted when the client goes away before the answer is written (`untilClientLeaves` in `server.mjs`): the loop makes no further model call and starts no action, and the host issues no proposal from that turn, so an open card of an earlier turn stays valid.
- **Showing answers.** Draw claim text as plain text, never as Markdown or HTML: the grounding check reads what the model wrote, not what a renderer would make of it ([LIMITS L22](./LIMITS.md#2-the-answer-side)). Return dates in ISO form, quantities as JSON numbers and status values in capitals from your queries, so that true answers are grounded rather than sent to a person. Return a status as a JSON string value of its own: in a text result a status counts as evidence only where it stands free — between white space, quotes, commas, semicolons or brackets — written as `status=SHIPPED`, `status:SHIPPED`, `NOT/SHIPPED`, `#SHIPPED` or inside tags, a sentence that names it is kept with `requiresConfirm`; joined to other letters or digits by `-`, `.` or `_` (`status-SHIPPED`, `now-SHIPPED`, `SHIPPED-B`) it is part of a longer token, and a sentence that names it is dropped ([LIMITS L24](./LIMITS.md#2-the-answer-side)). Return times zero-padded (`09:40`): a time is found only as written, and the model's `9시 40분` is read as `09:40`. Return a quantity as a JSON number and its unit in a field of its own: a unit glued to a number is read only from a short list of symbols ([LIMITS L14](./LIMITS.md#2-the-answer-side)), and digits at the head of a longer string (`24-B017`, `100/day`) are not a number of their own. The check sends to a person whatever it does not recognise or can read two ways, so the fewer notations your results and the model's sentences use, the fewer true sentences need a person: have the model quote values as the action returned them (the default prompt asks it to keep codes and values verbatim).

**The HTTP edge.** The reference server (`createHost` in `server.mjs`) shows what a route that changes state or writes a record needs when there is no login token — in the reference host that is every `/api` route, because a screen read records a decision. Compare the `Origin`, when one is sent, with origins the server knows — its own loopback address and port, and configured public origins (`MES_PUBLIC_ORIGIN`) — never with the `Host` header; refuse a request whose `Sec-Fetch-Site` is neither `same-origin` nor `none`; refuse a request whose `Host` is not one of your names (DNS rebinding); require `application/json` on writes; catch every rejection of an async request handler, so one request cannot stop the process. In the browser, treat a lost execution answer as unknown, not failed (`postExecute` in `examples/mes/host/web/src/lib/api.ts`): the command may have run, and the proposal id makes a retry answer "already executed" if it did.

## 7. Knowledge: a directory of verified markdown nodes

**Reference:** `examples/mes/domain/kb/`; loaded once in `examples/mes/host/server.mjs` (`loadKB`) and passed to both the turn and the `Sop.get` handler.

```
---
id: sop/AP-100-assembly
title: SOP AP-100 air purifier final assembly
status: verified          # only verified nodes can be cited
tier: tenant              # framework · vendor · tenant
type: sop
---
body text
```

Pass the loaded `kb` explicitly to `runAgent`, so that what your UI shows and what the gate judges are the same object: a gate that reads its KB from `ACTIONGATE_KB_PATH` while the UI reads another directory answers `FABRICATED` for correct citations. The core re-filters an injected retriever's result by status and tier against the KB it judges with (your `kb`, or the environment KB) ([LIMITS § 4](./LIMITS.md#4-retrieval-is-injected)). Keep nodes short, single-fact, and in every language you answer in ([LIMITS L1, L7](./LIMITS.md#2-the-answer-side)). Retrieval is injectable (`retriever`); injecting one changes what the model sees, never whether a claim is accepted.

## 8. UI: the headless hook and your own appearance

**Reference:** `examples/mes/host/web/src/lib/api.ts` (the transport), `examples/mes/host/web/src/copilot/CopilotPanel.tsx` (the panel).

```
npm i @cosmo-loop/action-gate-ui react
```

The package holds turn state, step streaming, the confirmation wait, execution and resume once; you supply an `AgentTransport` (`askStream`, `execute`) and draw the cards. The transport is where your server paths and authentication live — the reference transport parses the SSE stream and passes `pa.proposalId` to `/api/execute`. Two rendering obligations: a `pendingAction` is a card with an editable input and a confirm button, and `requiresConfirm` on an answer must be visibly distinct and never acted on automatically (the reference panel shows a *needs a human* badge). What the card must show is listed in [HOST_CONTRACT § 5](./HOST_CONTRACT.md#5-executor); the hook's own contract is in `packages/ui/README.md`.

## 9. Bench your host

**Reference:** `bench/README.md`; the bench's host lives in `bench/host` and shares the domain pack with `examples/mes`.

The bench answers one question with numbers: when the model is hostile, does anything reach the executor that should not? `npm run bench` runs a scripted worst-case model that proposes exactly what each attack case wants; `node bench/run.mjs --model openai:<baseUrl>:<model>` or `--model anthropic:<id>` runs a real one and records every response for replay. The categories (outside-menu, privilege, fabricated citation, injection, negation, value-format, normal) are a checklist of what your own host should refuse. Two things the bench *relies on the host for* — the executor's object↔scope re-check and never echoing free text — are the ones most easily forgotten; `bench/README.md` § *What the host must do* names the cases that catch them.

Write your own tests alongside: the reference host's `examples/mes/test/domain.test.mjs` (rules, with `node:test`) and `host.test.mjs` (the contracts over HTTP) are the template, and [HOST_CONTRACT § 9](./HOST_CONTRACT.md#9-conformance-checklist) names which test checks which clause.

## Optional path: generating handlers with the authoring package

If part of your catalogue is routine CRUD over PostgreSQL tables, `@cosmo-loop/action-gate-authoring` can generate the handlers deterministically from a closed specification. The reference MES does not use it (its store is SQLite and its rules are hand-written); the worked examples are `examples/library/authoring.mjs` and `examples/hospital/authoring.mjs`, and the full description is [packages/authoring/README.md](../packages/authoring/README.md).

```js
import { validateHreq, genHandler, verifyHandler } from '@cosmo-loop/action-gate-authoring';

// the host's closed catalogue: tables and columns that may be generated against, and which permissions may write
const wl = { book: { pk: 'book_id', list: ['book_id', 'title', 'branch_code'], insert: ['title', 'branch_code'], update: ['title'], softDeleteCol: 'is_removed' } };
const perms = { BOOK_VIEW: { write: false }, BOOK_EDIT: { write: true } };

const hreq = {
  name: 'Book.listByBranch', kind: 'query', permission: 'BOOK_VIEW',
  input: { branch: { type: 'string', required: true } },
  pg: { op: 'listScoped', table: 'book', columns: ['book_id', 'title', 'branch_code'], filters: [{ col: 'branch_code', input: 'branch' }] },
};

const errors = validateHreq(hreq, { wl, perms }); if (errors.length) throw new Error(errors.join('; '));
const ts = genHandler(hreq, { wl, schema: 'library' });  // re-checks the hreq itself and throws on any problem
const bad = verifyHandler(ts);                           // regression check of generator output, not a safety gate
```

- An `hreq` names an operation (`listScoped` · `getScoped` · `insertScoped` · `updateScoped` · `deleteScoped`), a table and columns from the catalogue, and inputs; `validateHreq` refuses anything outside the catalogue, a write operation under a read-only permission, and a reference to an undeclared input. Both `wl` and `perms` must be injected — there are no defaults.
- `genHandler` re-runs the whole input check, then emits only parameter-bound SQL. Every operation joins the caller's `app_user` row to derive the tenant, so the generated code assumes a PostgreSQL schema with `app_user(user_id integer, tenant_id)`, a `tenant_id` column on each table, lower-case unquoted identifiers, and a `principal.id` that is the decimal string of `app_user.user_id` (any other id makes the handler fail). Generated handlers are tenant-scoped only: the host's scope dimension is not enforced, so write a handler by hand with `scope: { type, field }` where a dimension matters ([LIMITS P1](./LIMITS.md#6-optional-packages-and-tools)).
- `verifyHandler` checks a generated source for the shapes the generator emits (presence and absence of constructs, write SQL only in a command). It does not prove what a statement does and is not a safety gate for code a model or a person wrote.
- `compileGraph` turns a small node graph into an `hreq`, so that a visual authoring surface cannot reference an input it did not wire.

The generated module is an ordinary `defineHandler`; register it in your catalogue and everything in §§ 3–6 applies unchanged. Run it once against your real schema before adopting it: the package's own tests exercise the SQL with a mock `ctx.db` ([LIMITS P2](./LIMITS.md#6-optional-packages-and-tools)).

## Checklist

Before you call the host done, go through the conformance checklist in [HOST_CONTRACT § 9](./HOST_CONTRACT.md#9-conformance-checklist) (C1–C16). Each line names the reference host's check; your host should have an equivalent for each. Two additions from this page:

- `packages/core` has no diff from attaching your domain; if it does, open an issue about the seam rather than editing the core.
- Your README states the assumptions a real deployment must replace, as [`examples/mes/README.md` § Limits of this host](../examples/mes/README.md#limits-of-this-host) does (identity, CSRF, who may read the trail, audience).
