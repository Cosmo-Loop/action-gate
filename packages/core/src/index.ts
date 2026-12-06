/******************************************************************************
 * @cosmo-loop/action-gate — the gate a host embeds: the model proposes, a deterministic gate decides, a person confirms.
 *  Every domain coupling is injected (catalogue, knowledge corpus, decision function, scope dimension, model); the package
 *  holds no domain knowledge and no state of its own beyond caches.
 *
 *  This entry is what a host needs on the request path:
 *   handler runtime — defineHandler / runHandler: identity, permission, declared input, guard and audit around every action
 *   copilot         — runCopilot / runAgent: proposal → gate → (queries run, commands wait for a person) → observation
 *   knowledge gate  — verifyClaim / gateAnswer: a claim is kept only when it cites verified knowledge it lexically shares
 *   input guard     — guard / makeInputGuard: declared closed sets block, observed outliers raise suspicion
 *
 *  Optional subsystems have their own entries and are not re-exported here:
 *   @cosmo-loop/action-gate/pdp     a ready scope decision function over role tables (needs the optional peer `casbin`)
 *   @cosmo-loop/action-gate/ingest  knowledge capture: connector → extractor → promotion gate → store
 *   @cosmo-loop/action-gate/advise  non-blocking advice on top of the guard, its labels and their measurement
 *   @cosmo-loop/action-gate/cite    citation check for generated source
 *
 *  Every name exported from an entry is a contract (docs/API.md lists them all; scripts/types-check/api-surface.mjs keeps the two equal).
 ******************************************************************************/

// ── handler runtime ──
export {
  runHandler, defineHandler, validateInput, lintHandlerDef, lintScopeDecl, verifyScopeCompleteness, HandlerRegistry,
} from './runtime/runtime';
export type {
  Principal, Ctx, HandlerKind, InputField, InputSpec, HandlerDef, StdResult, ExecCode, Deps, AuditEntry, InputGuardVerdict, GateDecision,
} from './runtime/runtime';
export { registry } from './runtime/registry';

// ── copilot: one gated proposal (runCopilot) and the multi-step loop over it (runAgent) ──
export { isCopilotEnabled, runCopilot, heuristicModel } from './copilot/copilot';
export type {
  HandlerCatalog, CopilotContext, CopilotRequest, CopilotModel, ModelInput, ModelProposal, ModelObservation, ModelReadMeta, TokenUsage,
  EvidenceNode, HandlerSummary, CopilotRetriever, RunCopilotOptions, CopilotResult, CopilotClaim, CopilotDroppedClaim,
  ProposalVerdict, AcceptedProposal, RejectedProposal, ProposalRejectCode,
} from './copilot/copilot';
export { runAgent, scriptedModel, summarizeObservation } from './copilot/agent';
export { groundInObservation } from './copilot/grounding';
export type { ObservationGrounding } from './copilot/grounding';
export type {
  AgentObservation, AgentStep, AgentStepAction, AgentStatus, AgentEndReason, AgentResult, AgentPendingAction, AgentClaim, AgentDroppedClaim,
  AgentGuardNote, RunAgentOptions,
} from './copilot/agent';
export { normalizeProposal } from './copilot/normalize';
export type { NormalizedProposal, NormalizedClaim, NormalizedAction } from './copilot/normalize';
// model adapters — optional: a host may inject any function of the CopilotModel shape instead
export { anthropicModel, listAnthropicModels, resolveModelId, MODEL_DEFAULTS, ModelRequestError } from './copilot/model';
export type { AnthropicModelOptions, AnthropicModelInfo, ModelRole } from './copilot/model';
export { openaiModel } from './copilot/model-openai';
export type { OpenAIModelOptions } from './copilot/model-openai';
// prompt pieces and structured-output helpers — what the adapters are built from, for a host that writes its own
export {
  systemPrompt, systemPromptParts, userPrompt, userPromptBlocks, observationLine, compactHistory,
  PROPOSAL_SCHEMA, parseProposal, readProposal, proposalFromStructured,
} from './copilot/prompt';

// ── knowledge gate ──
export {
  TIER_POLICY, tiersFor, isKnowledgeEnabled, invalidateKB, verifyClaim, gateAnswer, gate, retrieve, kbStats,
} from './knowledge/gate';
export type { Claim, Answer, TierPolicy, ClaimCode, ClaimVerdict, AnswerClaimVerdict, AnswerVerdict, KbStats } from './knowledge/gate';
// kbRetrieve = retrieval over a knowledge base the host holds (retrieve is the same over the env knowledge base)
export { tokenize, isContentToken, loadKB, loadKBAsync, kbWarnings, retrieve as kbRetrieve } from './knowledge/kb';
export type { KbNode, KB, KbWarning, LoadKBOptions, RetrieveOptions, RetrievedNode } from './knowledge/kb';

// ── input guard ──
export { LEVELS, guard, scoreField, learnFromEvents, learnFromHistory, flattenEvents } from './guard/fatfinger';
export type {
  GuardLevel, GuardEvent, Profiles, FieldProfile, NumericProfile, CategoricalProfile, GuardPolicy, FieldDecl, VerdictSource, FieldVerdict,
  GuardReason, GuardResult,
} from './guard/fatfinger';
export { makeInputGuard, loadProfiles, invalidateGuard, isGuardEnabled, isGuardEnforced } from './guard/guard';
export type { GuardSource, InputGuardResult } from './guard/guard';
export type { PgQuery } from './pg';
