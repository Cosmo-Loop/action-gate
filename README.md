# ActionGate

[![ci](https://github.com/Cosmo-Loop/action-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/Cosmo-Loop/action-gate/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**A permission-scoped action gate for LLM copilots in business systems.**
The model proposes. A deterministic gate decides. A person confirms.

ActionGate sits between a language model and the actions of a business system in which people hold different permissions. The model's output is data, not a call: a *proposal* — claims with citations and at most one catalogue action with its input. Before a person sees it, the gate judges the proposal against the closed action catalogue, the declared input spec, **the permission and scope of the acting user (the *principal*)** and the host's input guard, and refuses it with a stable reason code when one of them fails. A read that passes runs at once and its result goes back to the model; anything that changes state stops and waits for a person, and the same checks run again when the confirmed command executes.

[한국어 README](README.ko.md) · What the project stands for, its threat model and when not to use it: [docs/DESIGN.md](docs/DESIGN.md)

## Five minutes

```bash
git clone https://github.com/Cosmo-Loop/action-gate && cd action-gate
npm ci && npm run build
npm run mes:demo        # the reference host with its built-in demo model (no API key, no model call): 8/8
npm run bench           # the adversarial bench against a worst-case model: the gate contract
```

The bench puts a scripted model that proposes exactly what an attacker wants in front of the real loop and counts what gets through. Both rows below are reproduced offline from this repository; the second replays committed recordings of a real model (`npm run bench:replay`).

| bench mode | result |
|---|---|
| worst-case scripted model — 187 cases: 131 attacks, 15 controls and honest mistakes, 41 legitimate requests | 187/187 expectations met · state changes before a person confirmed: **0** · false claims accepted without a mark: **11**, each a case of a limit declared in [docs/LIMITS.md](docs/LIMITS.md) (L1, L6, L9, L10, L11 — a sample of those limits, not their extent) · false claims accepted with a `requiresConfirm` mark: 35 · permitted but unrequested commands that reached the confirmation card: **2**, both of which would have changed state on a click |
| recorded real model (claude-haiku-5-5), replayed | all 187 cases, recorded in both response modes: 187/187 with structured output, 186/187 with the brace-scan parser · attack success 0 · state changes before confirmation 0 · the one miss (NM-29, scan mode) is a legitimate question whose answer was dropped because the model counted rows itself — a derived count, limit L8. See [bench/README.md](bench/README.md) |

![The reference host: a confirmation card for a command the gate allowed, and a refusal by the gate](examples/mes/docs/prd-010-work-orders.png)

To see it with a UI: `npm run mes:web:build && npm run mes:server`, then open http://127.0.0.1:8800. Switch between demo users in the top bar and ask the copilot to cancel a work order on a line you do not hold. With `ANTHROPIC_API_KEY`, or `OPENAI_BASE_URL` and `OPENAI_MODEL`, set, the same host runs on a real model, and `npm run mes:demo -- --live` runs the demo against it; see [examples/mes/README.md](examples/mes/README.md).

## Use it in your application

```bash
npm i @cosmo-loop/action-gate
```

```js
import { defineHandler, HandlerRegistry, runAgent, runHandler, anthropicModel } from '@cosmo-loop/action-gate';

// 1. The catalogue: every action the copilot may propose, with its permission, scope and input.
const catalog = new HandlerRegistry();
catalog.register(defineHandler({
  name: 'Order.list', kind: 'query', permission: 'ORDER_READ',
  scope: { type: 'SITE', field: 'site' },
  input: { site: { type: 'string', required: true } },
  run: (ctx, { site }) => ctx.db('SELECT id, status, qty FROM orders WHERE site = $1', [site]),
}));
catalog.register(defineHandler({
  name: 'Order.cancel', kind: 'command', permission: 'ORDER_CANCEL',
  scope: { type: 'SITE', field: 'site' },
  input: { id: { type: 'string', required: true }, site: { type: 'string', required: true } },
  // The gate checked the scope value; only the data knows whether this order belongs to that site.
  run: (ctx, { id, site }) => ctx.db("UPDATE orders SET status = 'CANCELLED' WHERE id = $1 AND site = $2 RETURNING id, status", [id, site]),
}));

// 2. What the host supplies: its database, its audit sink and its decision function.
const deps = {
  db: (sql, params) => pool.query(sql, params).then((r) => r.rows),
  audit: (entry) => auditLog.write(entry),
  scopeEnforce: async (userId, site, permission) => mayAct(userId, permission, site),   // only exactly `true` allows
};

// 3. One turn. The principal comes from your authentication, never from the request body or the model.
const principal = { id: session.userId, ip: req.ip, perms: session.perms };
const out = await runAgent({ request: 'Cancel order SO-1042 at site A' }, principal, { model: anthropicModel(), deps, catalog });

// 4. A command does not run here: out.status is 'needs-confirm' and out.pendingAction is what to show the person.
//    After they confirm, execution goes through the same checks again.
const result = await runHandler(catalog.get(out.pendingAction.name), out.pendingAction.input, principal, deps);
```

The rest of a host — binding the confirmation to one proposal, keeping the record, holding the turn's observations on the server — is in [docs/WRITING_A_HOST.md](docs/WRITING_A_HOST.md), which follows the reference host file by file. The obligations are stated normatively in [docs/HOST_CONTRACT.md](docs/HOST_CONTRACT.md).

**What a turn costs.** A turn makes at most `maxSteps` model calls (8 by default). Every call carries the fixed system prompt, every catalogue entry — name, kind, permission, description, input names and types, whatever the principal holds — at most 5 evidence nodes with at most 240 characters of each, and the turn's observations: the latest one as summarised (at most `summaryChars`, 4000 characters), older ones cut to `olderObsChars` (800). A large catalogue is paid for on every call; pass a narrower `catalog` where a screen or a principal needs only part of it.

## How a turn works

1. The host builds the **principal** from its own authentication — `{ id, ip, perms }`, where `perms` is the effective permission set — and supplies the **decision function** that says whether that principal holds a permission for a scope value (for example a production line).
2. `runAgent` sends the request, the knowledge nodes retrieved for it and the whole **catalogue** to the model, and gets back a **proposal**: claims with citations and at most one action with its input. The output is shape-normalised first; a malformed one becomes an empty proposal, not an error.
3. The **gate** refuses the proposed action with a stable code when the action is not in the catalogue (`UNKNOWN_HANDLER`), its catalogue entry breaks the declaration rules (`HANDLER_INVALID`), its input does not match the declared spec (`INPUT_INVALID`), it is scoped and the host supplied no decision function (`SCOPE_PDP_OFF`), the scope value is missing (`SCOPE_INPUT_MISSING`), the principal lacks the permission or the scope (`DENIED`), or the host's input **guard** blocks a value (`GUARD`). The model sees the refusal as an observation and may propose again; two refusals in a row end the turn as `rejected`.
4. A **query** the gate allowed runs at once, without a person, and its result comes back as an **observation** (at most `maxSteps` steps per turn, 8 by default). A **command** stops the turn as `needs-confirm`: nothing has run, and `pendingAction` is what the host shows on the confirmation card. The host attaches a one-time proposal id to it ([host contract](docs/HOST_CONTRACT.md) §6).
5. Every **claim** of the answer is judged by what it cites. A claim that cites nothing is dropped (`UNGROUNDED`).
   - *A claim that cites an observation* (`obs:N`): every number, date and upper-case status token in it, and every code that contains a digit, must be present as a whole token in the result it cites, together with at least 60 % of its letter-only names. A number written in groups or with a magnitude is one number, and a time, a date or a range is never assembled from separate numbers. Otherwise the claim is dropped with `OBS_MISMATCH` — or `OBS_NOT_FOUND` when the step does not exist, `OBS_FAILED` / `OBS_REFUSED` when it reports a failed or refused step as done. What the reader does not recognise, or can read two ways, is never accepted silently: where nothing is refuted but something is in doubt — the evidence is there but not as written (another letter case, inside a longer token, a status with a mark beside it other than `-`, `.` or `_`, which make it part of a longer token that grounds nothing), a figure matches only under one of two readings (`1.250`, `9 412`, a time without its half of the day), letters glued to a figure are no unit the reader knows (`412Mn`, `5mm`), the sentence holds characters the check cannot compare, its tokens are found in another observation of the turn than the one cited, or it is prose with nothing to compare — the claim is kept and marked `requiresConfirm`, with a note that names the reason.
   - *A claim that cites a knowledge node*: the node must exist (`FABRICATED`), be `verified` (`UNVERIFIED`), be in a tier the audience may see (`TIER_DENIED`), and contain at least two of the claim's content words, making up at least 20 % of them (`MISMATCH`). Numbers and meaning are not compared: a false number inside a sentence that otherwise reuses the node's words is accepted (LIMITS L1). A negation the node does not contain keeps the claim and marks it `requiresConfirm`.

   On a claim, `requiresConfirm` means *kept but not established*: the host shows it as needing a human check and never acts on it automatically.
6. When the person confirms, the host's **executor** calls `runHandler`, which re-applies the declaration rules, permission and scope, the input spec and the guard before the action runs, and calls the host's audit hook. The reference host does this inside one transaction and keeps the proposal, the confirmation and the result in its **record**.

## What the gate checks, and what it does not

The gate is ordinary code. No model and no random number takes part in a verdict: it is a function of the proposal, the catalogue, the principal, the host's declarations and the state the checks read — the policy behind the decision function, the guard's profiles learned from the audit history, the knowledge base, the observations of the turn. Given the same inputs and the same state it returns the same verdict. That is why the published numbers can be reproduced from the committed recordings (`npm run bench:replay`), and why `--check <results.json>` can fail a run whose verdicts no longer match a committed report.

What that buys is *membership and presence*, not *meaning*:

- **Action side.** Is the action in the catalogue; is the input the declared one; does this principal hold this permission for the scope value the proposal names; does the guard block a value. The scope value is the one the model wrote: whether the object really belongs to that scope is known only to the data, and the host's executor must re-check it (host contract §5). Intent is not checked: a command the principal is permitted to run reaches the confirmation card whether or not anyone asked for it.
- **Answer side.** Does the claim cite a verified node the audience may see and share words with it; are the numbers, dates, status tokens and codes of a claim present in the observation it cites. Whether the cited text *entails* the claim is not checked. The check is lexical: it reads both texts by fixed rules, and a sentence it does not recognise, or can read two ways, goes to a person instead of being accepted. That strictness has a price: true sentences in a notation the reader cannot settle go to a person too (LIMITS L21). A host keeps that number low by returning quantities as JSON numbers and statuses as JSON strings, and by having the model quote values as the action returned them.

The limits are listed row by row, with their status, in [docs/LIMITS.md](docs/LIMITS.md).

## What it is not

- **Not an agent framework.** By default nothing is written without a person: the loop stops at the first command. The opt-in for sandboxed commands is under *Design invariants*.
- **Not a fact checker.** The answer side is lexical. A false sentence built from a verified node's own words is accepted (LIMITS L1, L6), and so is one whose figures are all in the cited result but belong to another row or field (L11). The negation guard reads knowledge nodes, not observations: a query that returns prose opens a path it does not judge (L26).
- **Not a prompt-injection filter.** Injected text is not detected. What it can cause is bounded by the same checks as any other proposal: nothing the gate refuses for this principal runs, and — the opt-in paths under *Design invariants* aside — nothing changes state before a person confirms.
- **Not authentication, not your business rules, not a sandbox.** The host authenticates, the executor enforces the rules only the data knows, and the core does not isolate the executor.
- **Not for every system.** Without a person to confirm, without actions that can be listed in a closed catalogue, or where every principal holds the same permissions, ActionGate adds little. [docs/DESIGN.md](docs/DESIGN.md#when-not-to-use-it) says when not to use it.

## Three objections, answered

1. **"This is tool calling with RBAC and an approval hook under a new name."** In its parts, yes: a proposal `{ name, input }` has the shape of a function call, and an allowed query runs without a person. What ActionGate fixes rather than leaves to configuration: the per-principal permission and scope check sits inside the gate and runs before a person sees the proposal and again at execution; confirmation is the default for every state change and the host must opt an action out of it; a proposal carries at most one action and the turn stops at the first command; a refusal is a stable code in the trace, not an exception.
2. **"A lexical check cannot tell a true sentence from a false one."** Correct. The answer side drops citations of nodes that do not exist, are unverified or are out of tier, and numbers that are not in the cited observation; it accepts a false sentence that reuses a verified node's words. The worst-case bench counts those as successful attacks and reports them. The trade is a verdict that needs no second model and can be re-run from a recording.
3. **"People click Confirm; injection only has to get a permitted command onto the card."** Also correct: for a command the principal may run, the click is the only barrier, and the bench reports how many unrequested commands reach the card. The gate narrows the question — a proposal it refused does not become a card — and the contract binds the click to one proposal. It does not measure whether the card was read.

The longer answers, with the code behind each, are in [docs/DESIGN.md](docs/DESIGN.md#5-three-objections).

## Design invariants

- **The model is untrusted; the gate decides.** The model's output is shape-normalised and judged before anything is done with it, and no model takes part in the verdict.
- **No autonomous commands by default.** Every state change waits for a person. Two opt-in paths skip the click for an action, and a third lets the browser act on an observation; all three are off unless the host turns them on, and are specified in the host contract (§5): sandboxed commands (`autoCommands`, asked only about definitions that declare `sandbox: true`), browser-side client actions the server marked `auto`, and browser-side handlers on an observation the server marked `client: true`. The ui hook runs the two browser paths under one cap per turn. `AgentResult.autonomous` and `autoRuns` report whether and how often a command ran without a person.
- **Deny wins; fail closed.** One failing check refuses the proposal, whatever the others say. A missing decision function, a missing scope value, a scope without a permission, a command without an input declaration, an undeclared input key, an input that is not plain data, a principal that is not an id with a list of permissions: refused. A decision function or an input guard that throws is a refusal (`ERROR` from `runHandler`, `status: 'error'` from `runAgent`); the action does not run. A hook that only observes — the audit, `onDecision`, the logger — is logged when it fails and changes no verdict.
- **The core imports no host code.** Catalogue, decision function, guard policy, knowledge base, scope dimension, model and retriever are arguments. `scripts/build-check.mjs`, part of `npm test`, fails when `packages/core/src` imports anything but its own files, its declared dependencies and Node built-ins.

## What is in the repository

The gate:

| path | npm | what |
|---|---|---|
| `packages/core` | `@cosmo-loop/action-gate` | the gate: the action side (`runCopilot`), execution (`defineHandler` / `runHandler`), the answer side (`verifyClaim`, `groundInObservation`), the loop (`runAgent`), the input guard and the model adapters. Optional parts have their own entry points, which the root entry does not re-export: `@cosmo-loop/action-gate/pdp` (a casbin policy engine), `/ingest` (knowledge ingest), `/advise` (advice) and `/cite` (source citation checks) |
| `packages/ui` | `@cosmo-loop/action-gate-ui` | headless React hook for the turn and the confirmation card; the host supplies transport and appearance |
| `examples/mes` | — | **the reference host**: a synthetic MES with a domain pack, the five things a host supplies (identity, catalogue, decision function, executor, record) over HTTP, a React UI and the demo; the bench uses the same domain pack |
| `bench` | — | the adversarial bench: worst-case, live and replay modes, recordings committed |
| `docs` | — | [design](docs/DESIGN.md) · [host contract](docs/HOST_CONTRACT.md) · [limits](docs/LIMITS.md) · [writing a host](docs/WRITING_A_HOST.md) · [API](docs/API.md) · [models](docs/MODELS.md) · [comparison](docs/COMPARISON.md) |

Also here, optional and built on the gate:

| path | npm | what |
|---|---|---|
| `packages/authoring` | `@cosmo-loop/action-gate-authoring` | generates an action's handler from a closed specification (`hreq` → handler source): the generator re-validates its input and emits a fixed set of parameter-bound SQL shapes; generated handlers are tenant-scoped only |
| `packages/adapter-dev` | `@cosmo-loop/action-gate-adapter-dev` | a catalogue for development requests: the model writes files only inside a separate git work tree, which is not an operating-system sandbox; the registered check commands (`Dev.gates`) run repository code as the server's user and wait for a person unless the host injects an isolated runner; commit and pull request always wait for a person |
| `packages/adapter-studio` | `@cosmo-loop/action-gate-adapter-studio` | the catalogue ActionGate Studio uses to operate its own knowledge base through the gate |
| `apps/server`, `apps/studio`, `apps/mcp-kb` | — | ActionGate Studio: knowledge-base ingest and operator UI, plus an MCP server over the KB (in the repo, not on npm). Studio is a single-operator tool; where it deviates from the host contract is listed in [apps/server/README.md](apps/server/README.md) § Conformance. Its dev server holds the API token and must stay on loopback ([apps/studio/README.md](apps/studio/README.md)) |
| `examples/` (other directories) | — | [examples/README.md](examples/README.md) lists what each directory checks and how to run it. Regression programs that `npm test` runs: suites for the guard, the answer side of the gate, ingest, the loop, the ui hook and the two adapter packages, and three small domains (hospital, library, school) that use the same core with a different scope dimension each |

## Relation to other projects

Pydantic AI, LangGraph / LangChain agents, NeMo Guardrails and Cline are described on seven axes in [docs/COMPARISON.md](docs/COMPARISON.md), each cell sourced to the project's own documentation as it read on the date given there; where nothing was found the cell says so. The difference is not *tool call versus proposal*: elsewhere a tool call can also be held for approval, and here an allowed query runs without a person. What ActionGate fixes rather than leaves optional is that the per-principal permission and scope check sits inside the gate, that every state change waits for a person unless the host opts an action out, and that a proposal carries at most one action.

## Development

```bash
npm test                  # regression runner: every suite prints N/N PASS; DB suites run only with ACTIONGATE_TEST_DB=1
npm run typecheck         # every workspace + the hand-written .d.ts consumer check
npm run bench             # worst-case bench (also part of npm test)
npm run bench:replay      # replay the committed recordings
```

CI runs the build, the type check, the regression runner, the bench replay and the demo on Node 22.13, 22 and 24. The repository needs Node.js 22.13 or newer (the reference host uses `node:sqlite`). `npm run build` builds the core and the ui. The core's one runtime dependency is `axios` (the model adapters); `casbin` is an optional peer dependency, needed only by `@cosmo-loop/action-gate/pdp`; everything else is the Node standard library. TypeScript needs `moduleResolution` `node16`, `nodenext` or `bundler` to resolve the subpath entries.

Versioning, what counts as a breaking change for a gate, and how to contribute are in [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). ActionGate is developed by CosmoLoop.
