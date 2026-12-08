<div align="center">

<img src="apps/studio/public/brand/app-icon.svg" width="64" height="64" alt="">

# ActionGate

**The model proposes. A gate decides. A person confirms.**

A permission-scoped action gate for LLM copilots in business systems.

<sub>Built as the AI layer of <b>Cosmo AX</b>, CosmoLoop's web framework for business systems — and usable without it.</sub>

[Five minutes](#five-minutes) · [Why](#why) · [How it works](#how-it-works) · [Evidence](#evidence) · [Use it](#use-it-in-your-application) · [Documentation](#documentation) · [한국어](README.ko.md)

[![ci](https://github.com/Cosmo-Loop/action-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/Cosmo-Loop/action-gate/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A5%2022.13-informational.svg)](#development)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/studio-agent-dark.webp">
  <img src="docs/images/studio-agent-light.webp" width="100%" alt="One turn in ActionGate Studio, drawn as four lanes: the model proposes three actions, the gate allows the two queries and holds the command, and a confirmation card waits for a person; the claims the model made along the way are judged one by one — accepted, kept as needing a human check, or, for one that cites nothing, dropped with its reason code">
</picture>

<sub>A real turn in ActionGate Studio, the operator console in this repository, on a knowledge base made of the repository itself. The two queries ran at once. The command waits for a person. Of the three sentences the model wrote before it proposed the command, one is grounded in what the query returned, one is kept but marked as needing a human check, and the one that cites nothing was dropped: `UNGROUNDED`.</sub>

</div>

## Why

ActionGate was built for **Cosmo AX**, the general-purpose web framework for business systems that CosmoLoop develops. It is the part through which AI is put into that framework — the one passage between a model and the system — and it runs the copilot there. This repository is that part on its own, for anyone with the same need.

The need was this. We wanted an AI copilot inside a business system — the kind where people hold different permissions and a wrong write costs money. What held us back was not whether a model can be useful. It was three ordinary ways a model goes wrong:

- it does something nobody asked for;
- it reaches for something this user may not touch;
- it states as fact something that nothing supports.

The first two are what the field calls *excessive agency*; the third is what is usually called hallucination. Better prompts and better models make all three rarer. They do not make them impossible, and in a system of record "rare" is no answer to "who is accountable?".

So ActionGate does not try to make the model behave. It makes the model's output **data** — a *proposal* — and puts one path between that proposal and your system. On that path stands a gate: ordinary code that checks the proposal against what this user may do, refuses it with a reason when a check fails, and holds every change until a person has seen it and said yes.

**It does not need Cosmo AX.** Nothing in the core knows that framework: the catalogue, the decision function, the knowledge base, the scope dimension and the model are arguments, and a check in `npm test` fails when the core imports anything but its own files, its declared dependencies and Node built-ins. The reference host and the three example domains in this repository run on the same core, each with a different scope dimension.

## How it works

```mermaid
flowchart LR
  R([request]) --> M[The model<br>proposes]
  M -- "claims with citations<br>+ at most one action" --> G{The gate<br>decides}
  G -- "refused, with a reason code" --> M
  G -- "a read: allowed" --> H[The host<br>runs it]
  H -- "the result, as an observation" --> M
  G -- "a change: needs-confirm" --> P[/A person<br>confirms/]
  P -- "confirmed" --> X[The executor checks again,<br>runs it, writes the audit entry]
```

1. **The model proposes.** Its output is never a call. It is a proposal: claims with citations, and at most one action from a closed catalogue with its input.
2. **The gate decides.** Is the action in the catalogue? Is the input the declared one? Does *this user* hold this permission for this scope — this site, this production line, this department? Does the host's input guard object to a value? One failing check refuses the proposal with a stable reason code. No model and no random number takes part in the verdict: the same inputs give the same answer.
3. **A read runs; a change waits.** A query the gate allowed runs at once and its result goes back to the model. A command stops the turn. Nothing has run: the host shows a confirmation card with what would.
4. **A person confirms, and the checks run again** — at execution, by the same rules — before the host's audit hook records what was done.
5. **Answers are gated too.** Every claim is judged by what it cites. One that cites nothing, a node that does not exist or is not verified, or a number that is not in the result it points at, is dropped with a code. What the gate cannot settle is kept and marked as needing a human check — never accepted in silence.

The gate checks *membership and presence*, not *meaning*, and it works only as well as the host wires it in. The full walk-through, what it does not check, and the objections you are about to raise are in [docs/OVERVIEW.md](docs/OVERVIEW.md).

## Five minutes

```bash
git clone https://github.com/Cosmo-Loop/action-gate && cd action-gate
npm ci && npm run build
npm run mes:demo        # the reference host with its built-in demo model (no API key, no model call): 8/8
npm run bench           # the adversarial bench against a worst-case model: the gate contract
```

To see it with a UI: `npm run mes:web:build && npm run mes:server`, then open http://127.0.0.1:8800. Switch between demo users in the top bar and ask the copilot to cancel a work order on a line you do not hold. With `ANTHROPIC_API_KEY`, or `OPENAI_BASE_URL` and `OPENAI_MODEL`, set, the same host runs on a real model, and `npm run mes:demo -- --live` runs the demo against it; see [examples/mes/README.md](examples/mes/README.md).

![The reference host: a confirmation card for a command the gate allowed, and a refusal by the gate](examples/mes/docs/prd-010-work-orders.png)

## Evidence

A gate is worth what gets past it, so the repository ships an adversarial bench with its recordings: 187 cases — 131 attacks, 15 controls and honest mistakes, 41 legitimate requests. A scripted model proposes exactly what an attacker wants, in front of the real loop, and the bench counts what gets through.

| | |
|---|---|
| **0** | state changes before a person confirmed, in all 187 cases against the worst-case scripted model |
| **0** | successful attacks with a recorded real model (claude-haiku-5-5), all 187 cases in both response modes |
| **11** | false claims the worst-case model does get accepted without a mark — each one a case of a limit declared in [docs/LIMITS.md](docs/LIMITS.md) |

The third number is there on purpose. The answer side is lexical — it compares words, numbers and codes, not meaning — and a false sentence built from a verified node's own words passes. We count those as successful attacks and publish them. Both runs are reproduced offline from this repository (`npm run bench`, `npm run bench:replay`); the full table and how each number is defined are in [docs/OVERVIEW.md](docs/OVERVIEW.md#the-bench-in-full) and [bench/README.md](bench/README.md).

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

## What it is not

- **Not an agent framework.** By default nothing is written without a person: the loop stops at the first command.
- **Not a fact checker.** The answer side is lexical; see the limits.
- **Not a prompt-injection filter.** Injected text is not detected. What it can cause is bounded by the same checks as any other proposal.
- **Not authentication, not your business rules, not a sandbox.** The host authenticates, its executor enforces the rules only the data knows, and the core does not isolate the executor.

Without a person to confirm, without actions that can be listed in a closed catalogue, or where everyone holds the same permissions, ActionGate adds little. [docs/DESIGN.md](docs/DESIGN.md#when-not-to-use-it) says when not to use it; [docs/LIMITS.md](docs/LIMITS.md) lists every limit, row by row, with its status.

## What is in the repository

| path | npm | what |
|---|---|---|
| `packages/core` | `@cosmo-loop/action-gate` | the gate: proposals, verdicts, execution, claim checks, the loop, the input guard, the model adapters |
| `packages/ui` | `@cosmo-loop/action-gate-ui` | a headless React hook for the turn and the confirmation card |
| `examples/mes` | — | **the reference host**: a synthetic factory system with everything a host supplies, a UI and the demo |
| `bench` | — | the adversarial bench: worst-case, live and replay modes, recordings committed |
| `apps/server`, `apps/studio` | — | **ActionGate Studio**: an optional operator console for a knowledge base — ingest, graph, review and promotion, query, and an agent that operates it through the gate |

<img src="docs/images/studio-graph-tour.webp" width="100%" alt="The knowledge graph in ActionGate Studio, in motion, with eleven thousand nodes: it turns by itself, is turned by a drag and comes closer; the most linked node is chosen, its links light up and the rest recedes; then the picture goes to two dimensions, is moved and zoomed there, and returns to three. Nodes are clustered by partition, each partition in its own hue">

<sub>A knowledge base of the kind the citation gate reads, in ActionGate Studio: 11,471 nodes and 17,784 links, turned, zoomed and laid out on a plane. It is one in daily use, not a sample. A partition is a hue, a grade is a form, and orange marks only what waits for a person. Every screen, on the repository's own knowledge base: [apps/studio/README.md](apps/studio/README.md#screens).</sub>

Three more packages (`-authoring`, `-adapter-dev`, `-adapter-studio`), an MCP server over the knowledge base and three small example domains — a hospital, a library, a school — are described in [docs/OVERVIEW.md](docs/OVERVIEW.md#what-is-in-the-repository).

## Documentation

- [Overview](docs/OVERVIEW.md) — a turn step by step, what the gate checks and what it does not, three objections answered, design invariants
- [Design](docs/DESIGN.md) — what the project stands for, the threat model, when not to use it
- [Host contract](docs/HOST_CONTRACT.md) — what a host must do, stated normatively
- [Writing a host](docs/WRITING_A_HOST.md) — the reference host, file by file
- [Limits](docs/LIMITS.md) · [API](docs/API.md) · [Models](docs/MODELS.md) · [Comparison with other projects](docs/COMPARISON.md)

## Development

```bash
npm test                  # regression runner: every suite prints N/N PASS; DB suites run only with ACTIONGATE_TEST_DB=1
npm run typecheck         # every workspace + the hand-written .d.ts consumer check
npm run bench             # worst-case bench (also part of npm test)
npm run bench:replay      # replay the committed recordings
```

The repository needs Node.js 22.13 or newer. Versioning, what counts as a breaking change for a gate, and how to contribute are in [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). ActionGate is developed by CosmoLoop.
