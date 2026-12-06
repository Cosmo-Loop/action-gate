# examples/copilot — core suites: proposal, agent loop, grounding, model adapters

Regression suites for `packages/core/src/copilot` and the execution runtime. Each file imports the core from its source and
needs no database, no model and no network (`scriptedModel`, or a stub HTTP server on 127.0.0.1).

| file | suite | checks |
|---|---|---|
| `proposal-path.ts` | `proposal-path` | runCopilot proposals and runHandler execution: declarations fail closed, the scope decision, hooks that throw, the audit contract, input validation, malformed model output |
| `agent-loop.ts` | `agent-loop` | runAgent: a query runs by itself and comes back as an observation, a command stops for confirmation, refusals, budgets, citations, how a turn ended, and the shape normalizeProposal gives a model output |
| `grounding.ts` | `grounding` | what counts as evidence in an observation: truncation, short tokens, letter case, dates and numbers, refused proposals |
| `openai-model.ts` | `openai-model` | the OpenAI-compatible adapter: request shape and response parsing against a stub `/chat/completions` |
| `anthropic-model.ts` | `anthropic-model` | the Anthropic adapter: structured output, the fallback without a schema, refusals |

Some fixture sentences are Korean on purpose: grounding must work on non-ASCII prose.

```
npx tsx examples/copilot/agent-loop.ts     # one suite
npm test -- core                           # every core suite
```
