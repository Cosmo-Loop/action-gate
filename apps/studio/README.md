# ActionGate Studio (`@cosmo-loop/action-gate-studio`)

The operator UI for the ActionGate server: a Vite + React single-page application for running ingest, inspecting the knowledge graph, reviewing and promoting nodes, querying the knowledge base, talking to the gated agent, and following development requests. It consumes `@cosmo-loop/action-gate-ui` for the headless agent-turn logic and renders every screen with its own components.

This application is part of the repository and is **not published to npm** (`"private": true` in its `package.json`).

## Screens

| Route | Screen | What it does |
|---|---|---|
| `#/pipeline` | Pipeline | Sources, run and batch control, live ingest events over SSE. |
| `#/graph` | Graph | Force-directed view of nodes and links across the active partitions. |
| `#/nodes` | Nodes and promotion | Browse nodes by grade, tier and type; review drafts; promote to `VERIFIED`. This is the only place promotion happens. |
| `#/query` | Query | Lexical search with the same retriever the citation gate uses. |
| `#/agent` | Agent | Streamed agent turns, provider and model selection, confirmation cards for proposed commands, audit trail. |
| `#/dev` | Development requests | State of `Dev.*` requests opened through the agent (work tree, gates, PR). |

Routing is hash-based. Visited screens stay mounted so their live subscriptions survive navigation. The partition toggles in the left rail scope every screen's queries.

## Running from the repository root

The UI needs a running server. Start it as described in [Running from the repository root](../server/README.md#running-from-the-repository-root) in the server README: it builds the core and creates `apps/server/.env` and `apps/server/actiongate.sources.json`, without which the server cannot start. Then, in a second terminal:

```bash
npm run studio:ui      # Vite dev server on port 8791; proxies /api to the server on 127.0.0.1:8790
```

`npm run build --workspace @cosmo-loop/action-gate-studio` type-checks and produces a static bundle; `npm run preview --workspace @cosmo-loop/action-gate-studio` serves it on the same port.

## Configuration

The UI itself reads no environment variables. The Vite dev server proxies `/api` to `http://127.0.0.1:8790` and, if `ACTIONGATE_API_TOKEN` is set in the process environment or present in `apps/server/.env`, adds the `Authorization: Bearer` header to proxied requests (including the SSE streams). The token is therefore never delivered to the browser. If the server runs without a token, no header is sent.

Because the proxy holds the token, the Studio port is as powerful as the token itself. The proxy therefore serves only the Studio page: `proxy-guard.ts` rejects with 403, before anything is forwarded, a request whose `Origin` is not the Studio's own, a request whose `Sec-Fetch-Site` is not `same-origin` (or `none`), and a state-changing request (POST, DELETE, …) that proves neither. Scripts and other tools call the server directly with the token. Keep the dev and preview servers on loopback: do not start them with `--host`.

The server's `ACTIONGATE_CORS_ORIGINS` default already includes the dev origin on port 8791; a different port or host must be added there.

## Tests

```bash
node apps/studio/test/static.test.mjs
npx tsx --tsconfig apps/studio/tsconfig.json --test apps/studio/test/ui-logic.test.mjs
npx tsx --test apps/studio/test/proxy-guard.test.mjs     # starts Vite on port 9892 and a stub server on 9893
```

- `static.test.mjs`: checks on the shipped sources: English document and sources, one product name, no third-party requests at runtime, run instructions that work from a fresh clone, no dead assets, no partition names of a particular deployment, a theme token for every colour class, confirmations in front of promotion and destructive actions, licence notices for copied icons.
- `ui-logic.test.mjs`: error messages (a 401 reads as an authentication problem, validation issues are shown), a notice for every failed action, deep-link decoding, the per-screen error boundary, per-claim `requiresConfirm` rendering, partition colours, confirmation texts, the fingerprint each promotion request carries, node-id paths, the guard verdict on the confirmation card and dialog, turn notes, per-gate rows of a dev request, cancelled runs and reject classes.
- `proxy-guard.test.mjs`: the real dev server from `vite.config.ts` against a recording stub; cross-site and origin-less writes never reach the server, the Studio page's own requests get the token.

## Behaviour worth knowing

- **Failures are visible.** A failed action stays on screen as a notice until dismissed. A 401 (the proxy's token does not match the server's) shows a red banner and a red status line; the liveness answer the server gives without a token never turns the status green.
- **Promotion is bound to what was shown.** Promoting a node to VERIFIED shows its id, title, grade and source and asks for confirmation; the request carries the fingerprint of that same node (taken when the button is clicked), and the server refuses it with 409 `content-changed` when the node changed in between. [Withdraw verification] on the Nodes screen asks for a reason and returns the node to the grade it had before promotion; a node written VERIFIED by hand has no earlier grade and cannot be withdrawn there. Inheriting verification lists every candidate (id, type, title, an excerpt, fingerprint) and is given node by node: a candidate's tick stays disabled until the operator opens it and its whole text is shown, and while the text opened is not the one listed; there is no control that ticks several candidates at once. The list stops refreshing while it is open, and only the opened and ticked candidates are sent, each with its id and the fingerprint of the text shown. The server promotes only those ids: a ticked node that changed since (`content-changed`), or is no longer a candidate (`not-a-candidate`), is skipped and reported; a candidate nobody ticked stays as it is.
- **The confirmation card shows the guard.** When the gate allowed a command's input but its guard found it unusual (`pendingAction.guard`), the card on the Agent and Dev screens and the confirmation dialog show the level and the reasons before the Execute button. A turn also says when the gate refused the last action, when commands ran without confirmation (only `Dev.write`, inside the request's work tree), and when it continued from the history the browser sent back.
- **Ingest outcomes are told apart.** A run that stopped before every unit was processed is shown as `cancelled`, not as done or failed. A rejected draft whose id belongs to another origin (`verified-foreign:`, `id-collision:`) is marked as a conflict a person must resolve; `store-error:` is marked as an operational error.
- **Unchecked claims are marked.** In an agent answer, a claim the gate let through but could not check (`requiresConfirm`) is marked on that claim, with the gate's note.
- **A bad screen stays contained.** A screen that fails to render shows an error in its place; the other screens keep running.

## Dependencies

The workspace alias in `vite.config.ts` resolves `@cosmo-loop/action-gate-ui` to the package source, so the UI package does not need to be built for development. Runtime libraries: React 19, TanStack Query, d3-force, Tailwind CSS 4. The UI uses the operating system's fonts and requests nothing from third-party hosts.
