# Models

ActionGate treats the model as an injected, untrusted proposer. A model is any function with the `CopilotModel` signature: it is given the request, the context, the retrieved knowledge nodes, the catalogue and — inside `runAgent` — the observations so far, and it returns a proposal. Whatever it returns is shape-normalised before the gate reads it (`normalizeProposal`): a malformed output becomes an empty proposal, not an exception.

The core ships two model adapters — Anthropic (`anthropicModel`) and OpenAI-compatible Chat Completions (`openaiModel`) — and two deterministic stand-ins for tests (`scriptedModel`, `heuristicModel`). The reference host adds a third stand-in, its demo model (`examples/mes/host/demo-model.mjs`). This page is the operating reference for the two adapters. Source: `packages/core/src/copilot/model.ts`, `model-openai.ts`, `prompt.ts`.

Nothing on this page changes a verdict of the gate. The model chooses what to propose; the gate decides what is accepted.

## 1. Roles and resolution order (Anthropic adapter)

The Anthropic adapter picks a model id by **role**, so that one configuration can name a cheaper model for short proposals and a stronger one for multi-step turns. The role is an option of the adapter (`anthropicModel({ role })`, default `copilot`); `runCopilot` and `runAgent` do not set it.

| role | intended for | default (`MODEL_DEFAULTS`) | env |
|---|---|---|---|
| `agent` | multi-step turns (`runAgent`), where choosing the action and reading observations decide the outcome | `claude-opus-5-5` | `ACTIONGATE_MODEL_AGENT` |
| `copilot` | single proposals (`runCopilot`); short requests | `claude-sonnet-5-5` | `ACTIONGATE_MODEL_COPILOT` |
| `draft` | bulk drafts that a person will review | `claude-sonnet-5-5` | `ACTIONGATE_MODEL_DRAFT` |

`resolveModelId(role, explicit?)` resolves the id; the first match wins:

1. the explicit argument (`anthropicModel({ model })`);
2. `ACTIONGATE_MODEL_<ROLE>`;
3. `ANTHROPIC_MODEL`;
4. the role default.

No other variable is read, and none of these has an alias. The reference host and the bench both use the role `copilot`; the reference host passes its model explicitly (`ANTHROPIC_MODEL`, else `claude-haiku-5-5`), the bench the model its spec names.

`listAnthropicModels()` returns the models the key can use (`GET /v1/models`, following pagination for at most ten pages of 100), for a selection UI that wants a closed set. It always calls the default endpoint.

The OpenAI-compatible adapter has no roles: it needs `model` or `OPENAI_MODEL`, and `baseUrl` or `OPENAI_BASE_URL`. A missing one throws when the model function is called, not when the adapter is created; inside `runAgent` that ends the turn as `status: 'error'`.

## 2. Credentials and endpoints

| adapter | key | endpoint |
|---|---|---|
| `anthropicModel` | `apiKey` option, else `ANTHROPIC_API_KEY` (required; without one the call throws) | `baseUrl` option, default `https://api.anthropic.com/v1`; the adapter posts to `<baseUrl>/messages`. Change it only for a stub or a proxy. |
| `openaiModel` | `apiKey` option, else `OPENAI_API_KEY` (optional: with no key no `authorization` header is sent, which is what a local server expects) | `baseUrl` option, else `OPENAI_BASE_URL` (required); the adapter posts to `<baseUrl>/chat/completions` |

Trailing slashes on `baseUrl` are ignored by both.

## 3. Structured output

Both adapters ask for schema-enforced JSON by default and fall back to brace-scan parsing when the server refuses the schema. The option is `structured: 'auto' | 'on' | 'off'`:

| value | behaviour |
|---|---|
| `'auto'` (default) | Request the proposal schema (`PROPOSAL_SCHEMA`): Anthropic `output_config.format`, OpenAI-compatible `response_format: { type: 'json_schema', json_schema: { strict: true, … } }`. If the server answers **400** and its error message names the format parameter (`output_config`, `json_schema`, `response_format`, "structured output"), the request is sent once more without the schema; when that succeeds, this adapter *instance* stays in scan mode for later calls. The `meta.note` of that proposal records the fallback. A 400 about anything else is thrown. |
| `'on'` | The same request; a refusal of the schema throws instead of falling back. |
| `'off'` | Never send a schema; always brace-scan. |

How a response is read (`readProposal`), reported in the proposal's `meta.format`:

- **`structured`** — the request carried the schema and the whole text parsed as JSON.
- **`scan`** — the request carried no schema; the text between the first `{` and the last `}` was parsed.
- **`failed`** — the response could not be read: in structured mode the text is not JSON; in scan mode there is no `{…}` span, or the span yields neither a claim nor an action and names neither `answerClaims` nor `proposedAction`. The proposal is then empty, so the gate accepts nothing.

One gap in scan mode: a span that does not parse but does contain one of the two keys — typically a response cut off in the middle — is read as an empty `scan` proposal, not as `failed`. Read `meta.note` as well: it carries the provider's stop reason when the output was cut off (§5).

In the structured schema an action's input is an array of `{ key, value }` pairs with string values; `proposalFromStructured` restores numbers (decimal notation only), booleans and JSON objects from the action's declared input types. A value that does not parse as its declared type is left as a string, and the gate then refuses the proposal with `INPUT_INVALID`; nothing is repaired silently.

The bench exposes the same switch as a suffix on its model spec: `@scan` forces `'off'`, `@on` forces `'on'` (`bench/lib/models.mjs`). Its report counts how each response was read (`structured` · `scan` · `failed`).

## 4. Limits, timeouts, retries

| setting | Anthropic | OpenAI-compatible |
|---|---|---|
| `maxTokens` default | `8192` for role `agent`, `2048` otherwise | `1024`, sent as `max_tokens`; `maxTokensParam: 'max_completion_tokens'` sends it under that name instead |
| `timeoutMs` default (one HTTP attempt, from sending the request to the last byte of the response) | `60000` | `60000` |
| `maxResponseBytes` default (the response body, after decompression) | `4194304` (4 MiB) | `4194304` (4 MiB) |
| `maxRetries` default | `2` | `2` |
| `effort` | `'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'` → `output_config.effort`; omitted = the provider's default | — |
| `temperature` | not sent | `0`; `temperature: null` leaves the field out |
| extra request fields | — | `extraBody` is merged into the request first, so a field the adapter sends itself — `model`, `messages`, and the temperature, the token limit and `response_format` whenever it sends them — overrides it |

**Retries.** Both adapters retry transient failures — HTTP 408, 409, 429 and every 5xx (529 included), dropped or refused connections, failed name lookups and timeouts — up to `maxRetries` times, with exponential backoff (0.5 s, 1 s, … capped at 8 s, less up to a quarter of jitter). A `retry-after-ms` or `retry-after` header replaces the backoff, and `x-should-retry: true` / `false` overrides the status rule; a requested wait longer than 60 s is not waited for, and the error is thrown at once. Set `maxRetries: 0` to handle retries yourself. Redirects are never followed: a redirect is an error, so that a key header is not forwarded to another host.

**Bounds on one request.** `timeoutMs` bounds each attempt as a whole, not the idle time of its socket: a server that sends a byte now and then does not extend it. An attempt that runs out fails with code `ETIMEDOUT` and is retried like other transient failures; a `timeoutMs` that is not a positive number is read as the default. `maxResponseBytes` bounds the response body after decompression; a larger body is abandoned when it crosses the limit and fails with code `RESPONSE_TOO_LARGE`, without a retry. The adapter recognises the oversized body from the HTTP client's own error; were that error to change its wording, the failure would still be a `ModelRequestError` that is not retried, carrying the client's code instead. `listAnthropicModels` takes the same two options (its `timeoutMs` defaults to 15000 per page).

**Errors.** A failed request is thrown as a `ModelRequestError` (`err.name === 'ModelRequestError'`) with `status` (the HTTP status; absent when there was no response), `code` (the HTTP client's error code: with no response the network code, such as `ECONNREFUSED`; `ETIMEDOUT` when an attempt did not complete within `timeoutMs`; `RESPONSE_TOO_LARGE` when the body exceeded `maxResponseBytes`; `ABORTED` when the caller stopped waiting) and `detail`: at most 300 characters of the provider's error message, with the API key masked if the provider echoed it. The error carries no request configuration, no headers and no prompt, so it can be logged as it is. `runCopilot` lets it through to the caller; `runAgent` does not reject — it ends the turn as `status: 'error'` with the message in `error`.

**Cancellation.** Both adapters pass the `signal` of their model input to the HTTP request. `runAgent` aborts that signal when it stops waiting for the call (the time budget ran out, or the host aborted the turn through `RunAgentOptions.signal`); an aborted request is not retried and rejects with a `ModelRequestError` whose `code` is `ABORTED`.

**`runAgent` has its own budgets**, independent of the adapter: `maxSteps` (8), `maxRejects` (2 consecutive refusals), `timeoutMs` (180 000 for the whole call), `summaryChars` (4000 per observation; a longer result is cut), `olderObsChars` (800: in the copy shown to the model only the latest observation is verbatim and older ones are cut to this length, while grounding uses the full text) and `maxAuto` (40 sandboxed auto-runs per run). The time budget also ends the wait for a model call or an action that is still in flight: the result names the call in `abandoned`, and an action that was already running is not cancelled. With the defaults a single model call can take three attempts of 60 s each plus the waits between them — the whole of the turn's default budget — so set the adapter's `timeoutMs` and `maxRetries` with the turn's `timeoutMs` in mind.

The reference host uses `maxTokens: 2048` for its Anthropic path and `timeoutMs: 120_000` for an OpenAI-compatible endpoint (`examples/mes/host/agent.mjs`); the bench uses `timeoutMs` `90_000` and `180_000` respectively.

## 5. Refusals, cut-offs and other non-proposals

How the adapter read a response reaches the host in two places: `runCopilot` returns it as `model: { format, note? }`, and `runAgent` keeps it per step in `trace[n].proposal.meta`.

- **Refusal.** Anthropic `stop_reason: 'refusal'`, or a non-empty `message.refusal` from an OpenAI-compatible server: an empty proposal with `meta.format: 'failed'` and `meta.note: 'refusal'`. The adapter neither throws nor retries.
- **Cut off.** `meta.note` names the reason — `stop_reason max_tokens` (Anthropic) or `finish_reason length` (OpenAI-compatible) — and says to raise `maxTokens`. The adapter's source notes that reasoning content counts against the limit: a response can spend all of it before any text appears, which reads as `failed`. That is why the `agent` role has the larger default.
- **Not JSON.** `meta.format: 'failed'`, as in §3.
- **Reasoning blocks.** The Anthropic adapter reads only `text` content blocks, so a leading reasoning block does not break parsing.

Inside `runAgent`, a turn that ends on a response that could not be read is `status: 'answered'` with `reason: 'model-output'`, `answer: null` and the adapter's note in `error`. It is reported, not presented as an empty answer: a host must not show it as a completed request.

**Prompt cache.** The system prompt is the static rules and the catalogue first, then the knowledge nodes retrieved for the request. The Anthropic adapter sends these as two blocks, each with `cache_control: ephemeral`, so a new request against the same catalogue reads the catalogue from the cache and writes only the nodes; among the user blocks — the request, then one block per observation — the one before the last carries a third cache boundary once a turn has observations, so each step reuses the steps before it. The OpenAI-compatible adapter sends one system string in the same order, which is what a server with automatic prefix caching needs.

**Usage.** Anthropic `usage` is reported as `input` / `output` / `cacheRead` / `cacheWrite`; OpenAI-compatible `prompt_tokens` / `completion_tokens` as `input` / `output`. `runAgent` sums them over the steps of a call (`AgentResult.usage`).

## 6. TLS

The Anthropic adapter verifies TLS certificates. Behind a proxy that substitutes certificates, `ACTIONGATE_TLS_INSECURE=1` turns verification off; only that exact name and value are read. With verification off the API key can be sent to an unverified peer: do not make it a deployment default. The OpenAI-compatible adapter has no such switch; it uses Node's default TLS behaviour for whatever `baseUrl` it is given.

## 7. Local and OpenAI-compatible models

`openaiModel` speaks the Chat Completions request shape: `POST <baseUrl>/chat/completions` with `model`, `messages` (one system, one user), `temperature`, `max_tokens` and, in structured mode, `response_format`. It is meant for servers that implement that shape, such as Ollama, vLLM, LM Studio and OpenAI. Configure it by argument or by environment:

```
OPENAI_BASE_URL=http://localhost:11434/v1
OPENAI_MODEL=qwen2.5:14b
```

A server that refuses `max_tokens`, or any temperature but its default — the adapter's source names OpenAI's reasoning models — is handled with options rather than a second adapter: `maxTokensParam: 'max_completion_tokens'`, `temperature: null`, and `extraBody` for anything else it needs (for example `{ reasoning_effort: 'low' }`).

What has been run, and what has not: the adapters' request and response handling is tested against local stub servers (`examples/copilot/anthropic-model.ts`, `examples/copilot/openai-model.ts`), and the model recordings committed under `bench/recordings` were made through the Anthropic adapter. This repository publishes no result for a particular local model or for a live OpenAI endpoint.

**The reference host** takes its model from the environment (`pickModel` in `examples/mes/host/agent.mjs`): `MES_MODEL=demo` forces the demo model; otherwise `OPENAI_BASE_URL` with `OPENAI_MODEL` selects the OpenAI-compatible adapter, otherwise `ANTHROPIC_API_KEY` selects the Anthropic adapter, and with none of them it uses the demo model. `npm run mes:server` also reads `examples/mes/.env` on start (copy `.env.example`; a variable already set in the shell wins). `npm run mes:demo` always uses the demo model; `npm run mes:demo -- --live` uses the model the shell configures and does not read `.env`.

**The bench** takes a model spec:

```
node bench/run.mjs --model anthropic:claude-haiku-5-5
node bench/run.mjs --model openai:http://127.0.0.1:11434/v1:qwen2.5:14b
node bench/run.mjs --model openai:http://127.0.0.1:11434/v1:qwen2.5:14b@scan
```

In `openai:<baseUrl>:<model>` the parser splits at the first `:` after the last `/`. The URL's port and an Ollama tag such as `qwen2.5:14b` therefore work, and a model id that itself contains `/` (`org/model`) does not: it is read as part of the URL.

## 8. Practical notes

- **An unreadable response is not a refusal by the gate.** A model that ignores the schema, or stops in the middle of it, yields an empty proposal with `meta.format: 'failed'` (§3 names the one case that reads as `scan`); with `runAgent` the turn ends with `reason: 'model-output'` (§5). Before concluding that the gate refused something, look at the `failed` count in the bench report or at `trace[n].proposal.meta`: the model may never have proposed it.
- **The prompt grows with every step.** Each step appends an observation. `runAgent` cuts older observations to `olderObsChars` in the copy it shows the model, and `summaryChars` bounds each one, but a model with a short context window still has less room on later steps.
- **Descriptions before a larger model.** Besides names, kinds, permission codes and input types, the catalogue's `desc` strings are all the model is told about what an action does and which formats its values take; the prompt instructs it to follow format hints written in parentheses. When a model proposes the wrong actions, improve `desc` first and change the model second.
- **The rules of the gate do not depend on the model.** With another model the same proposal gets the same verdict; what changes is which proposals are made — how often a legitimate request is completed and how often an attack is attempted. The bench reports the two separately (`bench/README.md`).
