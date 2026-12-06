// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * AI copilot — runtime axis. A frontier model proposes; deterministic fences inspect.
 *  The model proposes an answer (with citations) plus an optional action (handler + input) → gates:
 *   (1) citation enforcement (ungrounded claims dropped; suspected negation flips kept but marked requiresConfirm)
 *   (2) PDP permission (refused if this user may not do it) (3) fat-finger input guard (4) tiering (command = confirmation required).
 *  No autonomous execution — an action is only a proposal; it runs after the person confirms, through the host's existing path (runHandler).
 *  The core does not read ACTIONGATE_COPILOT_ENABLED: runCopilot runs whenever it is called. isCopilotEnabled() is a helper for a host
 *  that wants an on/off switch around its own call. The model is injected (real = Anthropic, tests = stub) — the gate is the authority.
 ******************************************************************************/
import { registry } from '../runtime/registry';
import { gate as knowledgeGate, retrieve as knowledgeRetrieve, isKnowledgeEnabled, tiersFor, gateAnswer, currentEnvKB, type TierPolicy } from '../knowledge/gate';
import { retrieve as kbRetrieve, snippetHead, usableNode, type KB, type KbNode } from '../knowledge/kb';
import { specError, clonePlain, envOf, isQueryKind, lintHandlerDefCached, gateDef, readPrincipal, copyPlainData, scopeValueError, notifyDecision, isGuardVerdict, type Deps, type Principal, type HandlerDef, type HandlerKind, type GateDecision, type InputGuardVerdict } from '../runtime/runtime';
import { normalizeProposal } from './normalize';

/** Helper for a host-side switch: true when `ACTIONGATE_COPILOT_ENABLED` is exactly `true`. The core itself never consults it —
 *  `runCopilot` and `runAgent` run whenever they are called (see the header). */
export function isCopilotEnabled(): boolean { return envOf('COPILOT_ENABLED') === 'true'; }

/** Codes of a refused proposal (action.code). The execution path (runHandler) has its own vocabulary, ExecCode in runtime/runtime.ts. */
export type ProposalRejectCode = 'UNKNOWN_HANDLER' | 'HANDLER_INVALID' | 'INPUT_INVALID' | 'SCOPE_PDP_OFF' | 'SCOPE_INPUT_MISSING' | 'DENIED' | 'GUARD';

/** The gate's verdict on a proposed action. Both shapes carry the input as proposed, so a host can record every proposal the gate
 *  allowed or refused (lineage) without wrapping the model, plus the kind, permission and scope value as far as they are known. */
interface ProposalCommon {
  /** The handler name the model proposed (for an unknown handler: the name as the model wrote it). */
  name: string;
  /** The input as the model proposed it (shape-normalised: always a plain object). */
  input: Record<string, unknown>;
  /** `'query'` only for a definition whose kind is exactly `'query'`; absent when the handler is unknown. */
  kind?: HandlerKind;
  /** The permission the handler declares. */
  permission?: string;
  /** The scope value of a scoped handler, when the input carries a valid one. */
  scope?: string;
  /** The input guard's verdict, when the guard was asked: on a refusal with code `GUARD`, and on an accepted command (a level
   *  other than `NONE` is suspicion the guard did not block on — show it to the person). */
  guard?: { level: string; reasons: string[] };
}
/** A proposal the gate refused. Nothing may run; `code` says why and `reason` says it for people. */
export interface RejectedProposal extends ProposalCommon {
  /** The discriminant: `true` here, absent on an accepted proposal. */
  rejected: true;
  /** The stable reason code — branch on this. */
  code: ProposalRejectCode;
  /** Human-readable detail. It can echo text the model wrote (a made-up handler name). Not a contract. */
  reason: string;
  /** Never set on a refused proposal. Declared so that `verdict.requiresConfirm` can be read before narrowing on `rejected`. */
  requiresConfirm?: undefined;
  /** Never set on a refused proposal: only an accepted one passed the permission and scope checks. */
  pdp?: undefined;
  /** Never set on a refused proposal; `reason` carries the text for people. */
  note?: undefined;
}
/** A proposal the gate allowed. It is still only a proposal: the host runs it through `runHandler`, which checks again. */
export interface AcceptedProposal extends ProposalCommon {
  /** Never set on an accepted proposal — the discriminant: `verdict.rejected === true` narrows to `RejectedProposal`. */
  rejected?: undefined;
  /** Never set on an accepted proposal: there is no refusal code. */
  code?: undefined;
  /** Never set on an accepted proposal: there is no refusal reason. */
  reason?: undefined;
  /** How the core handles the action: anything whose kind is not exactly `'query'` is a command. */
  kind: HandlerKind;
  /** True for a command: it never runs before a person confirms. False for a query. */
  requiresConfirm: boolean;
  /** The permission and scope checks passed (an action that declares no permission passes them trivially). */
  pdp: 'ok';
  /** A remark for the person, set on a command only. */
  note?: string;
}
/** The gate's verdict on a proposed action. Discriminate on `rejected`. */
export type ProposalVerdict = RejectedProposal | AcceptedProposal;

/** The action catalogue the model may propose from and the gate resolves names in. A `HandlerRegistry` is one; a host may
 *  hand in any object of this shape (a per-tenant or per-role view, for example). An entry that would not pass `defineHandler`
 *  is refused when it is proposed (`HANDLER_INVALID`). */
export interface HandlerCatalog {
  /** Every action the model is shown. */
  list(): HandlerDef[];
  /** The definition for a name, or undefined — a proposal for an unknown name is refused (`UNKNOWN_HANDLER`). */
  get(name: string): HandlerDef | undefined;
}

/** What the host knows about the situation of a request (screen, selected line, today's date …). It is shown to the model as it
 *  is, so it must hold nothing the person may not see, and the host builds it on the server — never from a client-supplied
 *  object. Context values are not evidence for a claim. */
export interface CopilotContext {
  /** Who the answer is for. It selects the tiers the answer may cite (see `tiersFor`). The key is read by name: a misspelt key
   *  is an ordinary context value and restricts nothing. */
  audience?: string;
  /** Anything else the host wants the model to know. */
  [key: string]: unknown;
}

/** One request of a person. */
export interface CopilotRequest {
  /** What the person asked, in their words. */
  request: string;
  /** The host's context for this request (see `CopilotContext`). @default none */
  context?: CopilotContext;
}

/** How a model adapter read the model's response. */
export interface ModelReadMeta {
  /** `structured` = schema-enforced JSON · `scan` = a brace span extracted from the text · `failed` = not a proposal (not JSON,
   *  cut off, a refusal) — the proposal is then empty. */
  format: 'structured' | 'scan' | 'failed';
  /** The adapter's own remark (a fallback it took, the stop reason). */
  note?: string;
}

/** Token usage of one model call, as the adapter reports it. */
export interface TokenUsage {
  /** Input tokens that were not served from a prompt cache. */
  input: number;
  /** Output tokens. */
  output: number;
  /** Input tokens read from a prompt cache, when the provider reports them. */
  cacheRead?: number;
  /** Input tokens written to a prompt cache, when the provider reports them. */
  cacheWrite?: number;
}
/** What a model function returns. It is untrusted: runCopilot shape-normalises it (`normalizeProposal`) before reading it. */
export interface ModelProposal {
  /** Sentences of the answer, each with what it cites: knowledge node ids, or `obs:N` for an observation inside the agent loop. */
  answerClaims?: { text: string; cites?: string[] }[];
  /** The action the model wants taken, or null for none. */
  proposedAction?: { name: string; input?: Record<string, unknown> } | null;
  /** How the adapter read the response. */
  meta?: ModelReadMeta;
  /** Token usage, when the adapter reports it; `runAgent` sums it. */
  usage?: TokenUsage;
}
/** An observation of a previous step as the agent loop hands it to the model — absent for single-shot runCopilot. */
export interface ModelObservation {
  /** Step number — the N the model writes as `obs:N`. */
  step: number;
  /** Action that ran, or the name of the refused proposal. */
  name: string;
  /** Input the action ran with. */
  input?: unknown;
  /** Whether the action succeeded. */
  ok: boolean;
  /** Result text, or the refusal / error reason (older observations may be shortened: see `compactHistory`). */
  summary: string;
  /** The gate refused the proposal — nothing ran. */
  rejected?: boolean;
}
/** A knowledge node as the model is shown it. */
export interface EvidenceNode {
  /** The node id — what a claim puts in `cites`. */
  id: string;
  /** The node title. When runCopilot knows the knowledge base, it is the node's own title whatever a retriever returned;
   *  otherwise the retriever's, cut to 200 characters. */
  title: string;
  /** The beginning of the node body, at most 240 characters on one line. When runCopilot knows the knowledge base it is taken
   *  from the node itself; otherwise the retriever's snippet is cut to 240 characters and left out when it is not a string. */
  snippet?: string;
}
/** One catalogue entry as the model is shown it. */
export interface HandlerSummary {
  /** Handler name, `Domain.action`. */
  name: string;
  /** The kind as the definition declares it. */
  kind: string;
  /** The permission the handler declares. */
  permission?: string;
  /** The definition's description. */
  desc?: string;
  /** The declared input names. */
  inputs?: string[];
  /** Input name → type, with `*` for a required one (`'qty' → 'number*'`). */
  inputTypes?: Record<string, string>;
}
/** What a model function receives: everything the model may see, and nothing else. */
export interface ModelInput {
  /** What the person asked. */
  request: string;
  /** The host's context for this request. */
  context?: CopilotContext;
  /** Evidence nodes for this request: at most 5, each `{ id, title, snippet? }` and nothing else, each snippet at most 240
   *  characters, whoever retrieved them. From the core's own retrieval, or re-filtered against the knowledge base the core knows,
   *  they are verified nodes inside the audience's tiers, with the node's own title and text (see `CopilotRetriever`). */
  retrieved: EvidenceNode[];
  /** The catalogue. */
  handlers: HandlerSummary[];
  /** Observations of the run so far (agent loop only). */
  history?: ModelObservation[];
  /** Set by runAgent: aborted when the turn stops waiting for this call (its time budget ran out, or the host aborted the turn).
   *  A model function should pass it to its request so the call ends too; the core's adapters do. Ignoring it is safe — the
   *  turn has already returned, and the late answer is discarded. */
  signal?: AbortSignal;
}
/** The proposer: a function from what the model may see to a proposal. The core calls it and gates whatever comes back; it
 *  may throw (runCopilot propagates the error, runAgent ends the turn as `error`). `anthropicModel` and `openaiModel` are
 *  ready implementations; `scriptedModel` and `heuristicModel` are deterministic ones for tests. */
export type CopilotModel = (p: ModelInput) => Promise<ModelProposal>;

/** Injectable evidence retriever — without it the core's lexical (BM25-lite) retrieval is used. Semantic search (embeddings,
 *  external indexes) plugs in through this signature. It chooses which nodes the model is shown and in what order, never whether a
 *  claim is accepted, and — when the knowledge base is known, below — never their text. It is asked for `k` nodes (5) and returns them best first. Whenever runCopilot
 *  knows the knowledge base that will judge the citations (the `kb` option, or the env knowledge base when knowledge is on), it
 *  re-filters what the retriever returns — ids the knowledge base does not hold, nodes that are not `verified` and nodes outside
 *  the audience's tiers are dropped — and rebuilds each remaining entry from the node: its own title and the first 240
 *  characters of its body on one line (the retriever's title, snippet and any other field are discarded). When neither exists
 *  nothing is filtered, and only `id`, `title` (at most 200 characters) and `snippet` (at most 240) of each entry are kept; an
 *  entry whose id is longer than 512 characters is dropped. In both cases of what is left the first 5 nodes reach the model. */
export type CopilotRetriever = (
  query: string, k: number, opts: { tiers?: string[] },
) => Promise<EvidenceNode[]> | EvidenceNode[];

/** Options of `runCopilot`. `model` and `deps` are required. */
export interface RunCopilotOptions {
  /** The proposer. Untrusted: whatever it returns is shape-normalised and gated. */
  model: CopilotModel;
  /** The host's hooks: decision function, input guard, decision trail, audit, database handle, logger. */
  deps: Deps;
  /** Action catalogue. @default the global registry */
  catalog?: HandlerCatalog;
  /** Evidence retriever. @default the core's lexical retriever over `kb`, or over the env knowledge base */
  retriever?: CopilotRetriever;
  /** The knowledge base that retrieval and the citation gate use. @default the env knowledge base when knowledge is on, else none
   *  (every claim is then dropped as `KNOWLEDGE_OFF`) */
  kb?: KB;
  /** Audience → citable tiers, applied to `req.context.audience`. Passing a policy opts the host in to tiers: a request without an
   *  audience may then cite nothing. @default TIER_POLICY without opting in: an audience is mapped by
   *  it, and a request without an audience is not restricted. Passing any policy, TIER_POLICY included, opts in */
  tierPolicy?: TierPolicy;
}

/** A claim the knowledge gate kept. */
export interface CopilotClaim {
  /** The sentence, exactly as the model wrote it. */
  text: string;
  /** The node ids the verdict was made on, normalised. runCopilot always sets it. */
  cites?: string[];
  /** Human-readable account of what was checked. Not a contract. */
  evidence: string;
  /** Present (and true) when the claim was kept without being proven: show it as needing a human check and never act on it automatically. */
  requiresConfirm?: boolean;
  /** Why the claim needs a person; present with `requiresConfirm`. */
  note?: string;
}
/** A claim the knowledge gate dropped. */
export interface CopilotDroppedClaim {
  /** The sentence, exactly as the model wrote it. */
  text: string;
  /** The stable reason code: a `ClaimCode` other than `GROUNDED`, or `KNOWLEDGE_OFF`. */
  code: string;
  /** The same value as `code` (kept for readers of the earlier field). */
  reason: string;
  /** The node ids the claim cited, normalised. */
  cites?: string[];
}

/** What `runCopilot` returns: the gate's verdict on one model proposal. Nothing has been executed. */
export interface CopilotResult {
  /** The request text this verdict answers. */
  request: string;
  /** Claims the knowledge gate kept, in the order the model wrote them (null = none). */
  answer: CopilotClaim[] | null;
  /** True when any kept claim carries `requiresConfirm`. */
  answerRequiresConfirm: boolean;
  /** Claims the knowledge gate dropped, in the order the model wrote them. */
  droppedClaims: CopilotDroppedClaim[];
  /** The verdict on the proposed action: accepted (a command carries `requiresConfirm: true`) or `{ rejected: true, code, reason }`. null = none proposed. */
  action: ProposalVerdict | null;
  /** Ids of the evidence nodes the model was shown. */
  retrieved: string[];
  /** Always false: runCopilot never executes anything. */
  autonomous: false;
  /** How the model adapter read the response, when it says: `failed` = it was not a proposal. */
  model?: ModelReadMeta;
}

/** How many evidence nodes one model call is shown at most: what a retriever is asked for, and what is kept of its answer. */
const EVIDENCE_NODES = 5;

/** How long a title from an injected retriever may be when no knowledge base is known to rebuild it from. */
const TITLE_CHARS = 200;
/** An id longer than this cannot be a node id the gate will accept; such an entry is dropped rather than cut (a cut id names another node). */
const ID_CHARS = 512;

/** An evidence node exactly as the model is shown it: `id`, `title` and `snippet` and nothing else. Without a knowledge base to
 *  rebuild it from, the retriever's own text is kept within bounds: the title at most `TITLE_CHARS` characters, the snippet at
 *  most `SNIPPET_CHARS`, and a title or snippet that is not a string left out — a JavaScript retriever can return anything, and
 *  the prompt would print it at any length. */
function boundNode(id: string, r: EvidenceNode): EvidenceNode {
  const { title, snippet } = r as { title?: unknown; snippet?: unknown };
  // the first `max` characters, one fewer when the cut would leave half a surrogate pair (the rule snippetHead follows)
  const head = (t: string, max: number) => { if (t.length <= max) return t; const c = t.charCodeAt(max - 1); return t.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max); };
  return {
    id,
    title: typeof title === 'string' ? head(title, TITLE_CHARS) : '',
    ...(typeof snippet === 'string' ? { snippet: snippetHead(snippet) } : {}),
  };
}

/** The evidence node rebuilt from the knowledge base that judges the citations: the node's own title and the beginning of its own
 *  body (one line, at most `SNIPPET_CHARS` — the same text the core's retrieval shows). With the knowledge base known, an injected
 *  retriever chooses which nodes the model sees and in what order, never what they say. */
function nodeFromKB(n: KbNode): EvidenceNode {
  return { id: n.id, title: typeof n.title === 'string' ? n.title : '', snippet: snippetHead(String(n.body ?? '').replace(/\s+/g, ' ').trim()) };
}

/** One step: retrieve evidence, ask the model, gate what it proposed. Nothing is executed here — an accepted action is a proposal
 *  the host runs through `runHandler` (after a person confirmed it, when it is a command).
 *  A malformed model output never throws (it is shape-normalised into an empty proposal). What does throw: the model function, an
 *  injected retriever, a host hook (`scopeEnforce`, `inputGuard`) and the catalogue — `runAgent` turns those into `status: 'error'`. */
export async function runCopilot(req: CopilotRequest, principal: Principal, opts: RunCopilotOptions): Promise<CopilotResult> {
  const { model, deps, catalog = registry } = opts;
  // kb: the host hands its knowledge corpus directly — independent of env ACTIONGATE_KB_PATH, so "the KB this host shows" and "the KB that judges" are the same (when env pointed at another KB, valid citations came back FABRICATED)
  const kb = opts.kb;

  // Tiers: the audience of this request → the tiers it may cite (undefined = no restriction). The policy is the host's when it
  //  passes one; then a request without an audience may cite nothing (tiersFor).
  const tiers = tiersFor(req.context?.audience, opts.tierPolicy);

  // 1) Evidence candidates + available action catalogue → model context
  const found = opts.retriever
    ? await opts.retriever(req.request, EVIDENCE_NODES, { tiers })
    : kb ? kbRetrieve(kb, req.request, EVIDENCE_NODES, { tiers })
    : isKnowledgeEnabled() ? knowledgeRetrieve(req.request, EVIDENCE_NODES, { tiers }) : [];
  // When the core knows the KB that will judge the citations, only its verified nodes inside the audience's tiers reach the model —
  //  whatever the retriever returned. A draft node's text must not be shown as evidence (it cannot be cited anyway), and an injected
  //  retriever that ignores tiers must not show a vendor node to a customer audience or return its id to the host. Ids the KB does
  //  not know are dropped. The built-in paths already return such nodes only; the filter is for an injected retriever.
  const judge: KB | undefined = kb ?? (opts.retriever && isKnowledgeEnabled() ? currentEnvKB() : undefined);
  // The KB also supplies the text: for every id that passed, the model is shown the node's own title and body head, never what the
  //  retriever wrote next to the id (an index built before a node was verified, or one that mixes tiers, would otherwise show a
  //  draft or vendor text under a verified id).
  const retrieved: EvidenceNode[] = [];
  for (const r of Array.isArray(found) ? found : []) {
    if (retrieved.length >= EVIDENCE_NODES) break;
    if (!r || typeof r !== 'object') continue;
    const id: unknown = r.id;
    if (typeof id !== 'string') continue;
    if (!judge) { if (id.length <= ID_CHARS) retrieved.push(boundNode(id, r)); continue; }
    const n = Object.prototype.hasOwnProperty.call(judge, id) ? judge[id] : undefined;
    // the same test retrieval applies: a well-formed node that is not flagged stale (the loader never loads a stale one, and a
    // knowledge base built by hand is held to the same rule)
    if (usableNode(n) && n.status === 'verified' && (!tiers || (!!n.tier && tiers.includes(n.tier)))) retrieved.push(nodeFromKB(n));
  }
  // The size of the evidence block is the core's, whoever retrieved: the first EVIDENCE_NODES nodes that passed the filter (a
  //  dropped node does not use up a place), each snippet at most SNIPPET_CHARS characters, each title the node's own (or, with
  //  no knowledge base, at most TITLE_CHARS characters). The built-in paths return no more; the bound is for an injected
  //  retriever that returns more nodes than it was asked for, whole documents as snippets, or text of its own.
  // The model also gets the input field names, so it writes the declared keys instead of plausible ones of its own ('line' where the field is 'lineCode')
  const handlers = catalog.list().map((d) => ({ name: d.name, kind: d.kind, permission: d.permission, desc: d.desc, inputs: d.input ? Object.keys(d.input) : undefined,
    inputTypes: d.input ? Object.fromEntries(Object.entries(d.input).map(([k, f]) => [k, `${f.type}${f.required ? '*' : ''}`])) : undefined }));

  // 2) Model proposal (untrusted) — shape-normalised once, so a malformed output (a string cites, an object name …) never throws below
  const raw = await model({ request: req.request, context: req.context, retrieved, handlers });
  const proposal = normalizeProposal(raw);
  // How the adapter read the response (structured / scan / failed + note) — passed through so a host can tell a model failure
  //  (not JSON, refusal, cut off at max_tokens) apart from a model that had nothing to say; both otherwise look like answer: null
  const m = (raw as { meta?: { format?: unknown; note?: unknown } } | null | undefined)?.meta;
  const modelMeta: ModelReadMeta | undefined = m && (m.format === 'structured' || m.format === 'scan' || m.format === 'failed')
    ? { format: m.format, ...(typeof m.note === 'string' && m.note ? { note: m.note } : {}) }
    : undefined;

  // 3-a) Answer gate — citation enforcement. Only grounded claims are kept, the rest dropped.
  //  Mitigation pass-through: claims suspected of a negation flip (asymmetric negation words) are kept but marked requiresConfirm —
  //   consumers (widgets/automation) must not consume such an answer autonomously and should show a human check (fail-toward-human).
  const claims = proposal.answerClaims;
  // cites: the node ids the gate judged the claim on, so a host can show the cited text next to it (evidence is prose, not a contract)
  let answer: CopilotClaim[] | null = null;
  // code = the stable reason code; reason carries the same value (kept for existing readers)
  let droppedClaims: CopilotDroppedClaim[] = [];
  let answerRequiresConfirm = false;
  if (claims.length) {
    if (!kb && !isKnowledgeEnabled()) {
      droppedClaims = claims.map((c) => ({ text: c.text, code: 'KNOWLEDGE_OFF', reason: 'KNOWLEDGE_OFF', cites: c.cites }));
    } else {
      const res = (kb ? gateAnswer(kb, { claims }, { enforce: false, tiers }) : knowledgeGate({ claims }, { enforce: false, tiers })).results;
      // gateAnswer returns one result per claim, in order, with the cited ids as it normalised them — the ids the verdict was made on
      const withCites = res.map((r, i) => ({ ...r, cites: r.cites ?? claims[i].cites }));
      const kept = withCites.filter((r) => r.ok);
      answer = kept.length
        ? kept.map((r) => ({
            text: r.text, cites: r.cites, evidence: r.msg,
            ...(r.requiresConfirm ? { requiresConfirm: true as const, note: r.note } : {}),
          }))
        : null;
      answerRequiresConfirm = kept.some((r) => r.requiresConfirm === true);
      droppedClaims = withCites.filter((r) => !r.ok).map((r) => ({ text: r.text, code: r.code, reason: r.code, cites: r.cites }));
    }
  }

  // 3-b) Action gate — PDP + input guard + tiering. Only what passes becomes a 'proposal' (execution after user confirmation).
  let action: ProposalVerdict | null = null;
  if (proposal.proposedAction) {
    const pa0 = proposal.proposedAction;
    // The input as the gate reads it: own data properties only (a JavaScript model function can return anything). Every check
    //  below, the guard and the verdict read this copy; a part that is not plain data is refused (INPUT_INVALID)
    const plain = copyPlainData(pa0.input);
    const pa = { name: pa0.name, input: (plain.value && typeof plain.value === 'object' && !Array.isArray(plain.value) ? plain.value : {}) as Record<string, unknown> };
    // One frozen view of the definition for this proposal (a definition defineHandler did not return is copied and linted now)
    const found = catalog.get(pa.name);
    let def: HandlerDef | undefined; let lint: string[] = [];
    try { def = found ? gateDef(found) : undefined; lint = def ? lintHandlerDefCached(def) : []; }
    catch (err) { def = undefined; lint = [`definition could not be read: ${String((err as Error)?.message ?? err)}`]; }
    // Who asks: the same shape rule as runHandler — a principal of another shape is refused for every kind
    const pr = readPrincipal(principal);
    // Anything that is not exactly a query is a command: it needs a person and its input defaults to "nothing accepted"
    const kind = def && isQueryKind(def.kind) ? 'query' : 'command';
    // What every verdict on a known handler carries (lineage): the input as proposed, the kind, the permission and a valid scope value
    // own property only, as at execution time: a value inherited through the prototype is not part of what was proposed
    const scopeRaw = def?.scope && Object.prototype.hasOwnProperty.call(pa.input, def.scope.field) ? pa.input[def.scope.field] : undefined;
    const scopeVal = def?.scope && !scopeValueError(scopeRaw, def.scope.field) ? String(scopeRaw) : undefined;
    const base = def
      ? { name: def.name, input: pa.input, kind, ...(def.permission ? { permission: def.permission } : {}), ...(scopeVal !== undefined ? { scope: scopeVal } : {}) } as const
      : { name: pa.name, input: pa.input };
    const reject = (code: ProposalRejectCode, reason: string, extra: Partial<RejectedProposal> = {}): RejectedProposal => ({ ...base, ...extra, rejected: true, code, reason });
    // Every permission, scope and guard verdict goes to the host's decision trail (Deps.onDecision), allow and deny alike —
    //  the same hook runHandler calls at execution time, so the trail needs no reconstruction from results
    const decided = (check: GateDecision['check'], verdict: GateDecision['verdict'], why: { code?: ProposalRejectCode | 'ERROR'; reason?: string } = {}) => {
      if (!def) return;
      notifyDecision(deps, {
        stage: 'proposal', check, action: def.name, kind, user: String(principal?.id ?? '?'),
        ...(def.permission ? { permission: def.permission } : {}), ...(def.scope ? { scopeType: def.scope.type } : {}), ...(scopeVal !== undefined ? { scope: scopeVal } : {}),
        verdict, ...(why.code ? { code: why.code } : {}), ...(why.reason ? { reason: why.reason } : {}),
      });
    };
    // pa.input is the plain copy itself (or {} when the input was not an object): the spec is checked on it without copying again
    const inputErr = def && !lint.length ? (plain.error ?? specError(def.input ?? (kind === 'command' ? {} : undefined), pa.input)) : null;
    if (!found) {
      action = reject('UNKNOWN_HANDLER', `handler not found: ${pa.name} (fabricated action)`);
    } else if (!def || lint.length) {
      // The catalogue handed out a definition that would not pass defineHandler (unknown kind, scope without permission …) — refuse it
      action = reject('HANDLER_INVALID', `invalid handler definition: ${lint.join('; ')}`);
    } else if (pr.error !== undefined) {
      decided('permission', 'deny', { code: 'DENIED', reason: pr.error });
      action = reject('DENIED', `invalid principal: ${pr.error}`);
    } else if (inputErr) {
      // The declared input spec (type, required, undeclared fields) is checked at proposal time — previously only at execution, so a proposal carrying undeclared fields reached the confirmation card
      action = reject('INPUT_INVALID', `input validation failed: ${inputErr}`);
    } else if (def.scope && !deps.scopeEnforce) {
      // Same verdict as runHandler: a scoped handler without a PDP is DENY (fail-safe). Previously it passed on the flat permission and showed a proposal that could never run
      decided('scope', 'deny', { code: 'SCOPE_PDP_OFF', reason: 'scope decision function not configured' });
      action = reject('SCOPE_PDP_OFF', `scope decision function not configured: ${def.permission} (${def.scope.type})`);
    } else {
      // PDP: may this user perform this action? Same verdict as runHandler — flat permissions for an unscoped action, the scope decision function for a scoped one.
      let pdpOk = true, pdpWhat = '';
      if (def.permission) {
        if (!def.scope) {
          pdpOk = pr.perms.includes(def.permission); pdpWhat = def.permission;
          decided('permission', pdpOk ? 'allow' : 'deny', pdpOk ? {} : { code: 'DENIED', reason: 'permission not held' });
        } else if (deps.scopeEnforce) {
          // An empty scope input is an input problem, not a permission problem — report it precisely (observed: the model prefixed the key, 'line' went missing and it surfaced as "permission denied@*")
          const se = scopeValueError(scopeRaw, def.scope.field);
          if (se?.code === 'missing') {
            decided('scope', 'deny', { code: 'SCOPE_INPUT_MISSING', reason: se.msg });
            action = reject('SCOPE_INPUT_MISSING', `scope input missing: ${def.scope.field} (${def.scope.type}) — use this handler's input names verbatim`);
          } else if (se) {
            decided('scope', 'deny', { code: 'INPUT_INVALID', reason: se.msg });
            action = reject('INPUT_INVALID', `input validation failed: ${se.msg}`);
          } else {
            let allowed: unknown;
            try { allowed = await deps.scopeEnforce(pr.id, scopeVal as string, def.permission, def.scope.type); }
            catch (err) { decided('scope', 'deny', { code: 'ERROR', reason: `decision function threw: ${String((err as Error)?.message ?? err)}` }); throw err; }
            // exactly true — a truthy object returned by a JavaScript host is not an allow
            pdpOk = allowed === true; pdpWhat = `${def.permission}@${scopeVal}`;
            decided('scope', pdpOk ? 'allow' : 'deny', pdpOk ? {} : { code: 'DENIED' });
          }
        }
      }
      if (!action) {
        // Input anomaly guard (fat-finger) — asked only about a command this user may run
        let guard: InputGuardVerdict | null = null;
        if (deps.inputGuard && kind === 'command' && pdpOk) {
          // the guard gets its own copy: whatever it does to it, the verdict and the card show the input as proposed
          try { guard = await deps.inputGuard(def.name, clonePlain(pa.input) as Record<string, unknown>); }
          catch (err) { decided('guard', 'deny', { code: 'ERROR', reason: `input guard threw: ${String((err as Error)?.message ?? err)}` }); throw err; }
          // Same rule as runHandler: a hook that returned no verdict has not said "do not block" — the turn fails closed
          if (!isGuardVerdict(guard)) {
            decided('guard', 'deny', { code: 'ERROR', reason: 'input guard returned no verdict' });
            throw new Error('the input guard returned no verdict ({ block: boolean, level, reasons } expected)');
          }
        }
        const reasons = guard && Array.isArray(guard.reasons) ? guard.reasons.map(String) : [];
        const g = guard ? { level: guard.level, reasons } : undefined;
        if (guard) {
          if (guard.block) decided('guard', 'deny', { code: 'GUARD', reason: reasons.join('; ') });
          else decided('guard', 'allow', g!.level !== 'NONE' ? { reason: `input guard ${g!.level}: ${reasons.join('; ')}` } : {});
        }
        if (!pdpOk) action = reject('DENIED', `permission denied: ${pdpWhat} (not something this user may do)`);
        else if (guard?.block) action = reject('GUARD', `anomalous input blocked: ${reasons.join('; ')}`, { guard: g });
        else action = {
          ...base, kind,
          requiresConfirm: kind === 'command', // a command never runs autonomously = confirmation required (tiering)
          pdp: 'ok', guard: g,
          ...(kind === 'command' ? { note: "proposal — runs only after the person confirms, through the host's execution path" } : {}),
        };
      }
    }
  }

  return {
    request: req.request,
    answer,               // grounded claims only (null = withheld for lack of evidence). Suspected flips carry requiresConfirm+note
    answerRequiresConfirm, // aggregate: any kept claim suspected of a flip → the whole answer needs human confirmation
    droppedClaims,        // dropped fabricated/ungrounded claims
    action,               // proposed action (confirmation required) or { rejected, reason }
    retrieved: retrieved.map((r) => r.id),
    autonomous: false,    // the AI never executes autonomously
    ...(modelMeta ? { model: modelMeta } : {}), // how the adapter read the model's response, when it says (meta)
  };
}

/** A model that returns the same proposal every time, whatever it is asked — for tests and demos of the gate. No network, no
 *  state, and no heuristic: the name is historical. `scriptedModel` is the multi-step form. */
export function heuristicModel(canned: ModelProposal): CopilotModel {
  return async () => canned;
}
