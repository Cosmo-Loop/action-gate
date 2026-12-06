# @cosmo-loop/action-gate

The ActionGate core. A language model proposes; a deterministic gate decides what is kept; a command runs only after a person confirmed it. (The one opt-out, for commands a host declares sandboxed, is described under [Boundaries](#boundaries).)

The package provides the gate and the loop around it: a handler runtime that checks identity, permission, input and guard around every action and records it; a copilot loop that turns a model's output into gated proposals; a knowledge gate that keeps a claim only when it cites verified knowledge; and an input guard. Everything specific to a domain — the action catalogue, the knowledge corpus, the decision function, the scope dimension, the model — is passed in by the host.

- What a host must do around these functions: [docs/HOST_CONTRACT.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md)
- Every export with its contract: [docs/API.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/API.md)
- What the gate does not do: [docs/LIMITS.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/LIMITS.md)

## Install

```bash
npm install @cosmo-loop/action-gate
```

Requires Node.js 22.13 or newer (the lowest version CI runs). The package is CommonJS and ships its own type declarations; named `import` from an ES module works. It has one dependency, `axios`, which only the model adapters use. `casbin` is an optional peer dependency: install it only when you use `@cosmo-loop/action-gate/pdp`.

## Entry points

| import from | what it is |
|---|---|
| `@cosmo-loop/action-gate` | The gate on the request path: handler runtime, copilot loop, knowledge gate, input guard. |
| `@cosmo-loop/action-gate/pdp` | An optional scope decision function over role tables in PostgreSQL. Needs `casbin`. |
| `@cosmo-loop/action-gate/ingest` | Knowledge capture: connector → extractor → promotion gate → store. |
| `@cosmo-loop/action-gate/advise` | Non-blocking advice on top of the input guard, its labels and their measurement. |
| `@cosmo-loop/action-gate/cite` | Citation check for generated source text. |

Modules behind the entry points cannot be imported by path. TypeScript resolves the subpath entries through the package `exports` map, which requires `moduleResolution` `node16`, `nodenext` or `bundler`.

## Exports

The lists below are complete: a name that is not listed is not exported. The contract of each name — arguments, defaults, codes, what throws — is in [docs/API.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/API.md), and `node scripts/types-check/api-surface.mjs` keeps both documents equal to the built declarations.

### `@cosmo-loop/action-gate`

**Handler runtime** — declare an action, and run it with identity, permission, declared input, guard and audit around it. `runHandler` is the only way an action executes; it never rejects.

Values: `defineHandler` · `runHandler` · `validateInput` · `lintHandlerDef` · `lintScopeDecl` · `verifyScopeCompleteness` · `HandlerRegistry` · `registry`

Types: `Principal` · `Ctx` · `HandlerKind` · `InputField` · `InputSpec` · `HandlerDef` · `StdResult` · `ExecCode` · `Deps` · `AuditEntry` · `InputGuardVerdict` · `GateDecision`

**Copilot** — `runCopilot` gates one model proposal and executes nothing. `runAgent` chains proposals into a turn: an action whose kind is exactly `query` runs and returns as an observation; anything else stops as `needs-confirm` with a `pendingAction` for a person. A claim that cites an observation is checked against that observation's result with `groundInObservation`.

Values: `runCopilot` · `runAgent` · `groundInObservation` · `summarizeObservation` · `normalizeProposal` · `scriptedModel` · `heuristicModel` · `isCopilotEnabled`

Types: `HandlerCatalog` · `CopilotContext` · `CopilotRequest` · `CopilotModel` · `ModelInput` · `ModelProposal` · `ModelObservation` · `ModelReadMeta` · `TokenUsage` · `EvidenceNode` · `HandlerSummary` · `CopilotRetriever` · `RunCopilotOptions` · `CopilotResult` · `CopilotClaim` · `CopilotDroppedClaim` · `ProposalVerdict` · `AcceptedProposal` · `RejectedProposal` · `ProposalRejectCode` · `RunAgentOptions` · `AgentResult` · `AgentStatus` · `AgentEndReason` · `AgentObservation` · `AgentPendingAction` · `AgentStep` · `AgentStepAction` · `AgentClaim` · `AgentDroppedClaim` · `AgentGuardNote` · `ObservationGrounding` · `NormalizedProposal` · `NormalizedClaim` · `NormalizedAction`

**Model adapters, prompt and structured output** — optional. A model is any function of the `CopilotModel` shape; the two adapters, and the pieces they are built from, are provided for convenience.

Values: `anthropicModel` · `openaiModel` · `listAnthropicModels` · `resolveModelId` · `MODEL_DEFAULTS` · `ModelRequestError` · `systemPrompt` · `systemPromptParts` · `userPrompt` · `userPromptBlocks` · `observationLine` · `compactHistory` · `PROPOSAL_SCHEMA` · `readProposal` · `proposalFromStructured` · `parseProposal`

Types: `AnthropicModelOptions` · `OpenAIModelOptions` · `AnthropicModelInfo` · `ModelRole`

**Knowledge gate** — a claim is kept only when it cites nodes that exist, are `verified`, lie in a tier the audience may cite, and share text with the claim. `gate`, `retrieve` and `kbStats` work on the knowledge base named by the environment; the other functions take one as an argument.

Values: `loadKB` · `loadKBAsync` · `kbWarnings` · `verifyClaim` · `gateAnswer` · `gate` · `kbRetrieve` · `retrieve` · `kbStats` · `invalidateKB` · `isKnowledgeEnabled` · `TIER_POLICY` · `tiersFor` · `tokenize` · `isContentToken`

Types: `Claim` · `Answer` · `ClaimCode` · `ClaimVerdict` · `AnswerClaimVerdict` · `AnswerVerdict` · `TierPolicy` · `KB` · `KbNode` · `KbWarning` · `LoadKBOptions` · `KbStats` · `RetrieveOptions` · `RetrievedNode`

**Input guard** — scores an input against what the host declared and what was observed. A value outside a declared closed set is `HIGH`, and the guard built by `makeInputGuard` blocks it. A deviation from observation is suspicion; only a numeric value at least ten times beyond everything observed reaches `HIGH`, and that one blocks only when `ACTIONGATE_GUARD_ENFORCE=true`.

Values: `guard` · `scoreField` · `LEVELS` · `learnFromEvents` · `learnFromHistory` · `flattenEvents` · `makeInputGuard` · `loadProfiles` · `invalidateGuard` · `isGuardEnabled` · `isGuardEnforced`

Types: `GuardLevel` · `GuardEvent` · `Profiles` · `FieldProfile` · `NumericProfile` · `CategoricalProfile` · `GuardPolicy` · `FieldDecl` · `VerdictSource` · `FieldVerdict` · `GuardReason` · `GuardResult` · `GuardSource` · `InputGuardResult` · `PgQuery`

### `@cosmo-loop/action-gate/pdp`

A ready `Deps.scopeEnforce`: role-based permissions with deny winning, restricted per scope type, read from five tables in PostgreSQL (their columns are listed in docs/API.md). `makeScopeEnforce` returns the hook; the scope type each handler declares selects the scope type of the policy.

Values: `enforceScope` · `makeScopeEnforce` · `invalidatePdp` · `isPdpEnabled`

Types: `PdpSource` · `PgQuery`

### `@cosmo-loop/action-gate/ingest`

Runs a source through extractors and a deterministic promotion gate into a store of knowledge nodes. The grade of a node follows from how it was produced; only `promoteToVerified`, a step a person takes, produces `VERIFIED`.

Values: `runIngest` · `collectIngest` · `promotionGate` · `promoteToVerified` · `nodeFingerprint` · `nodeId` · `slug` · `NODE_ID_RE` · `LINK_REL_RE` · `fingerprintOf` · `GRADE_OF_METHOD` · `MemoryKbStore` · `MemoryJournal` · `MarkdownKbStore` · `serializeNode` · `parseNodeFile` · `parseFrontMatter`

Types: `Grade` · `Method` · `Provenance` · `SourceUnit` · `SourceConnector` · `Extractor` · `LinkDraft` · `NodeDraft` · `KbNodeRecord` · `KbStore` · `Journal` · `UnitStatus` · `UnitRecord` · `IngestRun` · `IngestCounts` · `IngestEvent` · `IngestOptions` · `PromotionVerdict` · `PromotionContext` · `PromoteOptions` · `FrontMatter`

### `@cosmo-loop/action-gate/advise`

Turns guard verdicts into questions for a person, collects the answers as labels and measures them. Nothing in this entry can block an action.

Values: `advise` · `newAdviceSession` · `adviceKey` · `recordOutcome` · `acceptanceRate` · `evaluatePromotion` · `applyLabelsToEvents`

Types: `AdviceItem` · `AdvicePolicy` · `AdviceSession` · `AdviceOutcome` · `AdviceLabel` · `AcceptanceRate` · `PromotionEvaluation`

### `@cosmo-loop/action-gate/cite`

Checks generated source text against rules the host supplies: every rule that matches must name a verified knowledge node. The package ships no rules.

Values: `citeSource` · `citeShell` · `citeHandler` · `citeHandoff`

Types: `CiteRule` · `CiteResult` · `CiteHandoffResult`

## Usage

A host declares its actions with `defineHandler`, supplies `Deps`, and lets `runAgent` drive a turn. The model is injected; `scriptedModel` stands in for one here.

```ts
import { defineHandler, runAgent, runHandler, scriptedModel } from '@cosmo-loop/action-gate';
import type { AgentPendingAction, Deps, HandlerCatalog, Principal } from '@cosmo-loop/action-gate';

// Supplied by the host application:
declare const pool: { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };
declare const auditLog: { write(entry: unknown): void };
/** Shows the confirmation card. Resolves to the input the person confirmed, or to null when they declined. */
declare function confirmWithPerson(action: AgentPendingAction): Promise<Record<string, unknown> | null>;

const orderCancel = defineHandler({
  name: 'Order.cancel',
  kind: 'command',
  permission: 'ORDER_CANCEL',
  scopeExempt: 'orders are not partitioned: the permission alone decides',
  input: { orderId: { type: 'string', required: true } },
  desc: 'Cancel an open order',
  async run(ctx, input: { orderId: string }) {
    const rows = await ctx.db(
      'UPDATE orders SET status = $1, cancelled_by = $2 WHERE order_id = $3 AND status = $4 RETURNING order_id',
      ['CANCELLED', ctx.user.id, input.orderId, 'OPEN'],
    );
    return { cancelled: rows.length > 0 };
  },
});

const catalog: HandlerCatalog = {
  list: () => [orderCancel],
  get: (name) => (name === orderCancel.name ? orderCancel : undefined),
};

const deps: Deps = {
  db: (sql, params) => pool.query(sql, params).then((r) => r.rows),   // the host's database
  audit: (entry) => auditLog.write(entry),                           // the host's durable record
};

export async function cancelOrderTurn(principal: Principal) {
  const model = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Order.cancel', input: { orderId: 'SO-1001' } } },
  ]);

  const turn = await runAgent({ request: 'Cancel order SO-1001' }, principal, { model, deps, catalog });
  // turn.status === 'needs-confirm': the gate allowed the proposal, and nothing has run.
  if (turn.status !== 'needs-confirm' || !turn.pendingAction) return turn;

  // A person decides. Only what they confirmed is executed, and runHandler checks it again.
  const confirmed = await confirmWithPerson(turn.pendingAction);
  if (!confirmed) return turn;
  return runHandler(orderCancel, confirmed, principal, deps);
  // { success: true, data: { cancelled } } or { success: false, code, error }
}
```

A proposal that names an action outside the catalogue, does not match the declared input, lacks the permission or is blocked by the input guard is refused with a code (`UNKNOWN_HANDLER`, `HANDLER_INVALID`, `INPUT_INVALID`, `SCOPE_INPUT_MISSING`, `SCOPE_PDP_OFF`, `DENIED`, `GUARD`). It is fed back to the model as a refused observation and never becomes a `pendingAction`. Branch on the code, not on the message.

Between the proposal and the execution a host has obligations this example leaves out: where the pending action is kept, how a confirmation is tied to it, and how the executed command returns to the turn as an observation. They are specified in [docs/HOST_CONTRACT.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md).

## Environment variables

Every environment variable the package reads is listed here; there are no alias names. Explicit arguments always take precedence over the environment. `ACTIONGATE_PDP_ENABLED`, `ACTIONGATE_GUARD_ENABLED` and `ACTIONGATE_COPILOT_ENABLED` are only returned by a helper for the host to read: the package does not gate any function on them.

| Variable | Read by | When unset |
|---|---|---|
| `ACTIONGATE_KNOWLEDGE_ENABLED` | `isKnowledgeEnabled()`; `gate` / `retrieve` / `kbStats`; `runCopilot` / `runAgent` without an explicit `kb` | knowledge is off (the value `true` and `ACTIONGATE_KB_PATH` are both required) |
| `ACTIONGATE_KB_PATH` | the same functions: root directory of the env knowledge base | knowledge is off |
| `ACTIONGATE_KB_TTL_MS` | reload interval of the env knowledge base | `600000` |
| `ACTIONGATE_PDP_ENABLED` | `isPdpEnabled()` | the helper returns `false` |
| `ACTIONGATE_PDP_SCHEMA` | `enforceScope` when `PdpSource.schema` is absent | `actiongate` |
| `ACTIONGATE_SCOPE_TYPE` | `enforceScope` when `PdpSource.scopeType` is absent | `SCOPE` |
| `ACTIONGATE_PDP_TTL_MS` | policy cache of `enforceScope` | `60000` |
| `ACTIONGATE_GUARD_ENABLED` | `isGuardEnabled()` | the helper returns `false` |
| `ACTIONGATE_GUARD_ENFORCE` | `isGuardEnforced()`; `makeInputGuard` on every call | a `HIGH` verdict that comes from observation is reported, not blocked |
| `ACTIONGATE_GUARD_TTL_MS` | profile cache of `makeInputGuard` | `300000` |
| `ACTIONGATE_GUARD_MAX_ROWS` | `loadProfiles`: most recent audit rows read per action | `5000` |
| `ACTIONGATE_AUDIT_TABLE` | `loadProfiles` when no table is given | `actiongate.audit_log` |
| `ACTIONGATE_AUDIT_EVENT_PREFIX` | `loadProfiles`: prefix stripped from the audit event name | no prefix |
| `ACTIONGATE_AUDIT_ORDER_COLUMN` | `loadProfiles`: recency column | `ctid` |
| `ACTIONGATE_COPILOT_ENABLED` | `isCopilotEnabled()` | the helper returns `false` |
| `ACTIONGATE_MODEL_AGENT` | `resolveModelId('agent')` | `ANTHROPIC_MODEL`, then `MODEL_DEFAULTS.agent` |
| `ACTIONGATE_MODEL_COPILOT` | `resolveModelId('copilot')` | `ANTHROPIC_MODEL`, then `MODEL_DEFAULTS.copilot` |
| `ACTIONGATE_MODEL_DRAFT` | `resolveModelId('draft')` | `ANTHROPIC_MODEL`, then `MODEL_DEFAULTS.draft` |
| `ANTHROPIC_MODEL` | `resolveModelId` after the role variable | role default from `MODEL_DEFAULTS` |
| `ANTHROPIC_API_KEY` | `anthropicModel`, `listAnthropicModels` when no `apiKey` option is given | those two throw |
| `ACTIONGATE_TLS_INSECURE` | `anthropicModel`, `listAnthropicModels` | TLS verification on (only `1` disables it) |
| `OPENAI_BASE_URL` | `openaiModel` when no `baseUrl` option is given | the adapter throws |
| `OPENAI_MODEL` | `openaiModel` when no `model` option is given | the adapter throws |
| `OPENAI_API_KEY` | `openaiModel` when no `apiKey` option is given | no `authorization` header is sent |

## Boundaries

- **No business vocabulary.** The package names no screen, permission code, scope value or business table; hosts pass them in through `HandlerDef`, `Deps`, `PdpSource`, `GuardPolicy`, `CiteRule` and the knowledge corpus. Two exceptions are stated: the default tier policy (`customer` / `vendor` / `tenant` → `framework` / `vendor` / `tenant`) ships as a frozen default — pass your own policy to `tiersFor`, `runCopilot` or `runAgent`; and the optional helpers `enforceScope` and `loadProfiles` read tables of a fixed shape, which docs/API.md lists. The repository's `build-check` script checks that the package imports only its own modules, its declared dependencies and Node.js built-ins.
- **No autonomous commands by default.** `runCopilot` marks every command `requiresConfirm`; `runAgent` stops at `needs-confirm` for anything whose kind is not exactly `query`. The opt-out is `RunAgentOptions.autoCommands`: it is asked only about handlers that declare `sandbox: true`, never runs a command the input guard is suspicious about, and the result says so (`autonomous`, `autoRuns`).
- **No identity.** `Principal` is built by the host from its own authentication. The core never reads identity from the model or from an input.
- **No model of its own.** `CopilotModel` is a function the host supplies. The Anthropic and OpenAI-compatible adapters are conveniences, not requirements.
- **Lexical, not semantic.** Citation and observation checks compare tokens. They establish that a claim shares the text of a verified node or of a real observation, not that the node entails the claim. What follows from that is listed in [docs/LIMITS.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/LIMITS.md).
- **Retrieval is replaceable.** Injecting a `CopilotRetriever` changes which nodes the model is shown and in what order, never whether a claim is accepted. When the core knows the knowledge base (the `kb` option, or the env knowledge base while knowledge is on), it never changes what they say either: each node's title and snippet are rebuilt from the loaded node. Otherwise the title and snippet are the retriever's, cut to 200 and 240 characters. Whichever retriever found them, the model is shown at most 5 nodes and at most 240 characters of each node's snippet.
- **Fail closed.** A scoped action with no `scopeEnforce` is refused; a missing scope value is refused, never widened to "all"; a decision function or input guard that throws inside `runHandler` is a refusal with code `ERROR`; an audience the default tier policy does not know gets the narrowest tier.
