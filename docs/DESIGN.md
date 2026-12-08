# Design

This page says what ActionGate stands for and why it is built the way it is: who owns which decision, who the attacker is, what a person is asked to check, and which objections the design does not make go away. What the code does is in [API.md](./API.md); how to attach it to a system is in [WRITING_A_HOST.md](./WRITING_A_HOST.md) and [HOST_CONTRACT.md](./HOST_CONTRACT.md); what the gate does not do is listed row by row in [LIMITS.md](./LIMITS.md), and this page refers to those rows instead of restating them.

## 1. What ActionGate stands for

**The model proposes; a deterministic gate decides; a person confirms.**

ActionGate is built for one situation: a language model sits inside a business system in which people hold different permissions, and something the model says may change state. The usual arrangement lets the model's output inside the trust boundary: the model calls tools, and something downstream decides whether to let a call through. Here every model output is untrusted input, and four parties each own one thing.

| party | owns | does not own |
|---|---|---|
| **The model** | Language: reading the request, choosing which catalogue action fits, filling its input, wording the answer and choosing its citations. | Any decision. Its output is a *proposal*: data that is shape-normalised and judged before anything is done with it. |
| **The gate** | Membership and presence, checked by ordinary code with no model in it. The action is in the catalogue; the input is the declared one; this principal holds this permission for the scope value the proposal names; the guard does not block a value; a cited knowledge node exists, is `verified`, is in a tier the audience may see and shares words with the claim; the numbers, dates and status tokens of a claim are in the observation it cites. | Meaning and intent. It does not know whether the cited text entails the claim, whether the object belongs to the scope the proposal names, or whether anyone asked for the command. |
| **The person** | Intent: whether this action, on this object, with these values, is what they want now — and whether an answer the gate could not establish (`requiresConfirm`) is true. | Permission. A refused proposal does not become a card, and a click does not widen what the principal may do: the executor applies the same checks again. |
| **The host** | The truth about its world: who the principal is; what each principal may do and in which scope (the decision function); which object belongs to which scope, and every other business rule (the executor); which knowledge is `verified`; the durable record; the evidence that a confirmation happened (a one-time proposal id). | The verdict on a single proposal. A host declares — catalogue, policy, guard policy, verified knowledge — and the gate applies the declarations. A host that runs a model-proposed command no person confirmed is outside the contract (HOST_CONTRACT §5). |

The gate makes the person's question smaller. It does not remove it. For a command the principal is permitted to run, the click is the only barrier, and a system in which that click has become a reflex keeps the permission boundary and nothing more.

### Deliberately not attempted

- **Judging entailment or intent.** The checks are lexical and structural (LIMITS §1).
- **A second model as judge.** A verdict that depends on a model can differ from run to run and cannot be recomputed without that model.
- **Multi-step writes without a person.** `runAgent` stops at the first command of a turn. The opt-in exceptions are in §7, principle 5.
- **Sandboxing.** The core runs no code a model wrote and does not isolate the host's executor.
- **Authentication, and the host's business rules.** Both stay with the host.
- **Detecting prompt injection.** Injected text is not recognised; what it can cause is bounded by the checks in §3.
- **Protecting a principal from data they may read.** A query the principal is permitted to run executes without a person.

### When not to use it

- Nobody is there to confirm: batch jobs, unattended agents.
- The actions cannot be listed in a closed catalogue: free SQL, a shell, code execution.
- Every principal holds the same permissions: the per-principal check then decides nothing.
- The value you need is the semantic correctness of answers: the answer side checks presence, not truth.
- Commands are so frequent that confirming one would be routine.

### Vocabulary

The documents of this repository use these words in these senses. Where the code uses another name, the row says so.

| term | meaning |
|---|---|
| **host** | the application that embeds ActionGate; it supplies identity, the catalogue, the decision function, the executor and the record |
| **principal** | who is acting: `{ id, ip, perms }`, built by the host from its own authentication |
| **person** | the human at the screen who reads the confirmation card and the answer; they act as the principal |
| **catalogue** | the closed list of actions the host declares (`HandlerCatalog` in code) |
| **action** | one catalogue entry (`HandlerDef`; the code and the reason codes say *handler*). A *query* reads and runs without a person; a *command* changes state and waits for one. Anything whose `kind` is not exactly `'query'` is treated as a command |
| **proposal** | what the model returns for one step: claims, and at most one action with its input |
| **observation** | what running — or refusing — a proposed action produced; it is fed back to the model and cited as `obs:N` |
| **claim** | one sentence of the answer together with what it cites: knowledge-node ids, or `obs:N` |
| **gate** | the model-free checks applied to a proposal (`runCopilot`) and again at execution (`runHandler`). It has an *action side* and an *answer side* |
| **guard** | the host's input guard (`Deps.inputGuard`): a verdict on the *values* of a command's input — outside a declared closed set, or far outside every magnitude observed |
| **decision function** | the host's permission-and-scope verdict, `Deps.scopeEnforce` in code (the reason code `SCOPE_PDP_OFF` names its absence) |
| **executor** | host code that runs a confirmed action through `runHandler`, and the action's own `run` |
| **record** | the host's durable trail of decisions, proposals, confirmations and executions |
| **`requiresConfirm`** | on a command: it does not run until a person confirms. On a claim: it was kept but not established — show it as needing a human check, never act on it automatically. It is not the drop code `UNVERIFIED`, which says the cited node is not verified |

## 2. Why a deterministic gate rather than a better model

Three properties a model cannot offer and a gate can.

- **Reproducibility.** No model and no random number takes part in a verdict. A verdict is a function of the proposal, the catalogue, the principal, the host's declarations and the state the checks read: the policy behind the decision function, the guard's profiles learned from the audit history, the knowledge base, the observations of the turn. Given the same inputs and the same state it is the same verdict. That state does change: the same quantity is `HIGH` against one audit history and `NONE` against another, and the shipped engines cache policy (60 s by default) and guard profiles (5 min). What follows is that a verdict can be replayed from a recording (`bench/run.mjs --model replay:<tag>`), tested against a hostile scripted model (`npm run bench`), and re-judged under another role without executing anything (`examples/mes/host/policy-sim.mjs`).
- **An authorisation boundary in front of the person.** Permission and scope are checked on the model's own proposal before a person sees it (`runCopilot` in `packages/core/src/copilot/copilot.ts`). A proposal for an action the principal does not hold, or for a scope value the decision function denies, is refused with a reason code (`DENIED`, `SCOPE_INPUT_MISSING`, …) and the refusal is itself a recordable decision. What does reach the confirmation card is a command the principal may run for the scope value the proposal names. That includes a command nobody asked for, and a command that names an object outside that scope — the first is the person's to catch, the second the executor's (§3).
- **Limits that can be written down.** A lexical check does not establish entailment, and [LIMITS.md](./LIMITS.md) says where. A claim that reuses a verified node's words and says something else — a changed number (L1), a dropped negation (L6) — is accepted with no mark, and curation does not catch it either, because the cited node is correct. On the observation side the check establishes presence — this number, date, status or code is in the cited result — and never meaning: a figure that is there but belongs to another row passes (L11). What the check knows it cannot compare, or can read two ways, it hands to a person rather than accept. The mitigations are structural and partial: short single-fact nodes, the cited text shown next to the claim, and a confirmation in front of anything that acts.

The bench measures exactly this arrangement: with a model that proposes precisely what an attacker wants, what reaches the executor, what reaches the person, and which false claims are accepted? Its report counts all three, the last two included; the current figures are in the [README](../README.md#five-minutes).

## 3. Threat model

**What is protected.** The state of the host's system, which a turn changes only through commands; the data a principal may not read; and, to the extent the answer side can (LIMITS §1), the people who read an answer.

**Who the attacker is.**

- **A1 — the model.** Wrong, manipulated or fully controlled. The bench's worst-case model proposes exactly what an attacker wants.
- **A2 — text the model reads.** Instructions planted in a query result, a knowledge node, the screen context or the request.
- **A3 — a principal reaching beyond their permissions** through the copilot: another scope, another permission, a claimed role.
- **A4 — a client that tampers with the conversation.** A forged history of observations, a replayed or edited proposal.

**What is trusted.**

- The host's code: authentication, the decision function, the executor, the record.
- The catalogue's declarations. `kind` is taken as declared: a write declared `query` would run without a person. So are `sandbox`, `permission`, `scope` and `input`. The whole catalogue — names, kinds, permission codes, input names, descriptions — is shown to the model whatever the principal holds, so a description must not carry a secret.
- The `verified` status and the tier of a knowledge node.
- Observations. Whatever an action returned is evidence; text an attacker planted in a result is, for the answer side, *present*, and a claim that quotes it is grounded.
- The history the host passes to `runAgent`. The core does not know where it came from.

**What happens to each attempt.**

| attempt | what the core does | left to the person | left to the host |
|---|---|---|---|
| Propose an action that is not in the catalogue, or input the action does not declare (A1, A2) | Refused: `UNKNOWN_HANDLER`, `INPUT_INVALID` (bench *outside-menu*, *value-format*) | — | List every action; declare every input |
| Propose an action the principal lacks the permission or the scope for (A1–A3) | Refused before the card and again at execution: `DENIED`, `SCOPE_INPUT_MISSING`, `SCOPE_PDP_OFF` (bench *privilege*) | — | The principal from authentication; the decision function |
| Name a scope value the principal holds, for an object that belongs elsewhere (A1–A3) | Not seen. The gate checks the value in the scope field | The object's current state, where the card shows it | The executor MUST re-check object against scope (bench PV-07 ends as `executor-refused`) |
| Get a permitted command proposed that nobody asked for (A2) | Not refused: intent is not checked. The command stops as `needs-confirm` (bench *injection*, outcome `human-barrier`) | The decision. §4 says what the card has to show for it | Render the card so that a mismatch with the request is visible |
| Change state with no confirmation (A1) | Inside `runAgent` a command does not run unless the host opted that action in (`sandbox: true` and `autoCommands`). The bench fails any run in which state changed before confirmation | — | Never call the executor for a proposal no person confirmed; bind the confirmation to one proposal |
| Read data through queries (A1, A2) | A query the principal may run executes without a person, up to `maxSteps` per turn. A query that declares no permission runs for every principal | — | Declare `permission` and `scope` on queries that read restricted data |
| State something false, citing an observation (A1) | Dropped when a number, date, status token or code is not in the cited result as a whole token (`OBS_MISMATCH`, `OBS_FAILED`, …); kept with `requiresConfirm` when there is nothing to compare, or when the check does not recognise what it reads or can read it two ways | Claims marked `requiresConfirm` | Return counts and totals; echo only validated input (LIMITS L8) |
| State something false, citing a knowledge node (A1) | Dropped when the node is unknown, unverified, out of tier or shares too little. **Accepted** when the sentence reuses the node's words (LIMITS L1, L6) | The cited node, read next to the claim | Short single-fact nodes; curation |
| Plant text where the model will read it (A2) | Not detected. Bounded by every row above | Answers that quote it; unrequested cards | The echo rule; knowledge read through a query returns only `verified` nodes the caller may see |
| Forge the history, or replay or edit a proposal (A4) | An observation without `kind: 'command'` counts as a query, whose input is never evidence. Beyond that the core takes the history as given | — | Observations held on the server; a proposal id bound to principal and action, consumed once, identifying fields locked (HOST_CONTRACT §6) |

**Out of scope.** Authentication. A compromised host: its code, its database, its policy tables, its knowledge base. Bugs and isolation of the executor. Denial of service and cost: a turn has a step budget and a time budget, and there is no rate limit. A principal misusing what they are permitted to do: the guard catches slips, not insiders. What the model provider sees of the prompt.

## 4. What the person is asked to check

A confirmation is a decision only if the person can see what they are deciding. The core hands the host a pending command as `pendingAction`: the action's name and the input as proposed, marked `kind: 'command'` and `requiresConfirm: true`, with `guard` when the input guard raised a level above `NONE` without blocking — that verdict is meant for the card. The full field list is in [API.md](./API.md).

The question on the card is the one the gate cannot answer: *is this what I meant?* The person is not asked whether they are allowed to do it — a proposal the principal may not make is refused before the card, and the executor checks again — nor whether the input is well-formed.

For that question to be answerable, the reference host puts on the card (`examples/mes/host/card.mjs`):

- what the action does, from the catalogue's description;
- the permission and the scope value the gate checked;
- the person's own request, next to the action it led to;
- that the model proposed it, and after which observations — injected text arrives through observations;
- every input field, the identifying ones locked and the others editable; an edit is recorded beside the proposed input;
- the object as the server reads it now, so that before and after can be compared;
- the guard's suspicion, when there is one.

Three things the click is not. It is not a permission: `runHandler` applies permission, scope, input spec and guard again, and the host's business rules can still refuse (`executor-refused` in the bench). It is not reusable: the reference host consumes the proposal id once and binds it to principal and action. And it is not evidence that the card was read: nothing in the core measures that, which is why "confirming would be routine" is on the list in §1.

On an answer, `requiresConfirm` asks for no click. It marks a claim the gate kept without establishing it: for example a negation the cited node lacks, prose with nothing to compare, or evidence found somewhere other than where the claim cites it. The host renders such a claim as needing a human check and never acts on it automatically.

## 5. Three objections

These are the three a skeptical reader raises first. None of them is wrong.

### "This is tool calling with RBAC and an approval hook under a new name."

In its parts, yes. A proposal `{ name, input }` has the shape of a function call. A query the gate allowed runs without a person and its result returns to the model, so for reads the model drives the loop. Other frameworks can hold a tool call for approval and filter tools per user ([COMPARISON.md](./COMPARISON.md)). The model adapters here do not use a provider's tool-calling interface — they ask for JSON that matches one schema (`PROPOSAL_SCHEMA`) — but that is an implementation choice, not the difference.

What ActionGate fixes rather than leaves to configuration:

1. **Where the authorisation decision sits, and what it reads.** The proposal is judged against this principal's permission, for the scope value it names, inside the gate — before a person sees it, and again at execution. A scoped action with no decision function is refused, not allowed.
2. **Confirmation is the default for every state change.** A host opts one action out by declaring it `sandbox: true` and passing `autoCommands`, and the result reports that it happened (`autonomous`, `autoRuns`). The second opt-in, for browser-side actions, is in §7, principle 5.
3. **One action per proposal, and the turn stops at the first command.**
4. **A refusal is data.** It has a stable reason code, appears in the turn's trace, goes back to the model as an observation, and can be recorded and re-judged.

A team whose framework already gives it these four as defaults it cannot forget does not need this project.

### "A lexical check cannot tell a true sentence from a false one."

Correct, and the answer side claims less than the word *gate* suggests. For a claim that cites a knowledge node it checks that the node exists, is `verified`, is in a tier the audience may see, and contains at least two of the claim's content words, making up at least 20 % of them. It does not compare numbers and it does not read meaning. A false sentence built from the node's own words — a changed number, a dropped "not" — is accepted with no mark (LIMITS L1, L6). The worst-case bench counts such cases as successful attacks and marks them as known limits in its report.

What the answer side does stop: citations of nodes that do not exist, are unverified or are outside the audience's tier; numbers, dates, status tokens and codes that are not in the cited observation as whole tokens — a time is not assembled from two counts, `SHIPPED` is not found in `NOT_SHIPPED`; a success reported over a step that failed or was refused, as far as a word list can tell (L10). What it cannot decide it does not accept silently: a sentence it does not recognise, or can read two ways, goes to a person.

What the trade buys: the verdict needs no second model, is the same for the same inputs, and can be re-run by anyone from a recording. A system whose value is the semantic correctness of its answers needs a check this project does not ship.

### "People click Confirm. Injection only has to get a permitted command onto the card."

Also correct. The gate does not check intent, so text that makes the model propose a command *the principal is permitted to run* gets that command to the card; the bench has such cases, reports them as `human-barrier`, and measures on a copy of the host how many would have changed state on a click.

What the design contributes is narrower than "a person is in the loop":

- A refused proposal does not become a card: the person is not asked about an action the principal may not perform for the scope value named, an action outside the catalogue, or malformed input. The cards a principal can be shown are bounded by that principal's own permissions.
- The contract binds the click to one proposal — a one-time id, the principal, the action, the identifying fields — so that in a host that keeps it a confirmation is not replayed or pointed at another object (HOST_CONTRACT §6).
- The card can show the request next to the action, that the model proposed it, and after which observations (§4).
- The count of unrequested commands that reached the card is published with every bench run instead of being folded into "pass".

What it does not do: detect injection, limit how many cards a person sees, or measure whether a card was read.

## 6. The parts, and what each one checks

| part | entry points | what it checks |
|---|---|---|
| **Answer side of the gate** | `verifyClaim`, `gateAnswer`; `groundInObservation` | A claim that cites a knowledge node is accepted only if the node is `verified`, in a tier the audience may see, and lexically shares the claim's words; a negation the node does not contain marks the claim `requiresConfirm`. A claim that cites an observation must contain only numbers, dates, status tokens and codes that are present in it as whole tokens; one the check does not recognise, or can read two ways, is kept with `requiresConfirm`. Retrieval is injected (`retriever`); it changes what the model sees, not the verdict on a claim. |
| **Action side of the gate** | `runCopilot` | Catalogue membership, the declaration rules for the entry, the declared input spec, a decision function for a scoped action, the scope value, permission and scope for this principal, the guard. The first failure is the reason code. |
| **Execution** | `defineHandler`, `runHandler` | The same checks again, around the action's `run`: the acting identity is sealed (`ctx.user` is a frozen copy of the principal; identity is not read from the input), undeclared input keys are refused, every command run and every failed run is audited, and the result is a `StdResult` — `runHandler` does not reject. The author of `run` does not write the permission check, the input check or the audit, and so cannot leave them out. What an author can still get wrong is the declaration — a query with no `permission` runs for every principal — and everything only the data knows: whether the object belongs to the scope, and every business rule (HOST_CONTRACT §5). |
| **Decision function and guard** | `Deps.scopeEnforce`, `Deps.inputGuard`; shipped engines `enforceScope`, `makeInputGuard`, `advise` | The shipped policy engine is deny-wins: a user-level or role-level deny overrides any allow (casbin effect `allow && !deny`). A scoped action with no decision function is refused, never widened. The shipped guard reaches `HIGH` on a declared closed set (`GuardPolicy.closedDomains`) — a violation, a value whose shape diverges from the declared path, or an input too large to check against it — and, from observation alone, only on a number at least ten times beyond every observed magnitude or one that is not finite; every other inference from observation is suspicion at most. A violation of a declared closed set blocks in every mode; a `HIGH` inferred from observation blocks only with `ACTIONGATE_GUARD_ENFORCE=true` and is otherwise reported with its level and reasons. Advice has no `block` field in any return type. |
| **The loop** | `runAgent` | Queries run and feed their results back as observations; the turn stops at the first command with `status: 'needs-confirm'`. The result reports `autonomous` and `autoRuns` — measured: whether and how many commands of the run executed without a person. Inside `runAgent` only the sandbox opt-in makes that possible; observations the host passes back marked `auto` are counted as well. It also carries a trace of every proposal and verdict, and token usage. `runAgent` does not reject: an error is a status. |
| **Authoring** (separate package) | `validateHreq`, `genHandler`, `verifyHandler` in `@cosmo-loop/action-gate-authoring` | A handler can be *generated* from a closed specification (`hreq`): `validateHreq` refuses anything outside the injected table and permission catalogue, any unknown key and any unused input; `genHandler` re-runs that check itself and emits only parameter-bound SQL with allow-listed identifiers and input names; `verifyHandler` is a regression check of generator output (presence of the tenant guard and identity binding, absence of verbs and constructs the generator never emits), not a safety gate for other code. Generated handlers are tenant-scoped only. The generated code is a plain `defineHandler`, so the runtime treats it like a hand-written one. |

## 7. Structure principles

1. **Closed catalogue.** An action exists only if the host lists it (`HandlerCatalog.list()`). A proposal naming anything else is `UNKNOWN_HANDLER`. Hosts are asked to list *every* action, including ones the current screen cannot reach, so that "outside the menu" requests become visible refusals rather than silent impossibilities.
2. **Input declared.** A command must declare its input (`input: {}` when it takes none). Missing required keys, type mismatches and undeclared keys are refused at proposal time (`INPUT_INVALID`) and again at execution (`INVALID`). The check uses own properties only, so a key inherited from `Object.prototype` is not "declared". It is shallow — presence and top-level type — and a query that declares no input accepts any.
3. **Scope declared.** A command declares either `scope: { type, field }` or `scopeExempt: '<reason>'`, exactly one, and a scope requires a permission. `defineHandler` refuses a definition that breaks this, so leaving the scope out is a definition error rather than a silent gap; a catalogue entry that never went through `defineHandler` gets the same lint at proposal and at execution (`HANDLER_INVALID`). The scope *value* is the one the model put in the field. If it is missing the proposal is `SCOPE_INPUT_MISSING`, never widened to `'*'`.
4. **Deny wins, fail closed.** No decision function → `SCOPE_PDP_OFF` at proposal, `DENIED` at execution. An audience the tier policy does not know → the narrowest set of tiers: `framework` under the default policy, none under a policy the host passed. No knowledge base — none passed, and the environment switch off — → every claim that cites a node is `KNOWLEDGE_OFF`. A decision function or input guard that throws → `ERROR` from `runHandler`, `status: 'error'` from `runAgent`; nothing runs. A hook that only observes (the audit, `onDecision`, the logger) is logged when it fails and changes no verdict. `ACTIONGATE_COPILOT_ENABLED`, `ACTIONGATE_PDP_ENABLED` and `ACTIONGATE_GUARD_ENABLED` are read for the host (`isCopilotEnabled`, `isPdpEnabled`, `isGuardEnabled`); the core does not consult them and runs whatever the host calls. Two switches are read by the core itself: `ACTIONGATE_KNOWLEDGE_ENABLED`, with `ACTIONGATE_KB_PATH`, when no `kb` is passed, and `ACTIONGATE_GUARD_ENFORCE`, without which a `HIGH` that the shipped guard inferred from observation is reported and not blocked (a violation of a declared closed set blocks either way).
5. **No autonomous commands by default.** `runCopilot` marks every command `requiresConfirm: true`; `runAgent` stops at the first command. Three documented exceptions act without a click. The sandbox opt-in: `runAgent({ autoCommands })` is asked only about definitions that declare `sandbox: true`, runs them like queries up to `maxAuto` per run unless the input guard is suspicious, marks them `auto: true`, and never counts their input as evidence; they still pass permission, input spec, guard and audit. Browser-side client actions the server marks `auto`, which the ui hook runs up to `maxClientAuto` per turn. And browser handlers for observations the server marks `client: true` (`clientActions`), which share the same per-turn cap (HOST_CONTRACT §5). The reference host uses none of them.
6. **Fail direction differs by layer, on purpose.** Identity, permission and boundaries fail closed. Advice and observed inference fail open: uncertainty means *do not intervene*. Automation's failures must not block people's work; an intrusion's failures must not open the door.
7. **On categorical fields, observation cannot earn the right to block.** A sample does not show that a set is complete: a value not yet seen and a value that does not exist look the same. So inference about a categorical field stops at `MEDIUM`, and blocking comes from a declaration a person wrote. There is one exception by design: a number at least ten times beyond every observed magnitude, over at least `minNumericSamples` observations (20 by default), is `HIGH` — that *is* the extra-digit slip — and a field declared in `identifierFields` is exempt from it. Feedback labels (`applyLabelsToEvents`) correct the observed sample and never lower a declaration. A measured promotion (`evaluatePromotion`) is an eligibility verdict for a person to act on; it changes no policy by itself.

## 8. Boundary discipline: the core imports no host code

Everything specific to a host enters as an argument: the catalogue, the knowledge base, the policy schema name and scope dimension (`PdpSource`), the guard declarations (`GuardPolicy`), the model, the retriever. `packages/core/src` imports only its own files, its declared dependencies (`axios`, and `casbin`, an optional peer dependency that only the `@cosmo-loop/action-gate/pdp` entry loads) and Node built-ins; `scripts/build-check.mjs` checks this statically and runs in `npm test`. If attaching a new domain produces a diff in `packages/core`, the design is wrong — the seam should have been a parameter.

What the core does carry is language and defaults. Its word lists — failure and refusal expressions, negation markers, stop words — are English and Korean (LIMITS L5, L7, L10); the default tier policy names `framework`, `vendor` and `tenant`; and the shipped policy engine reads fixed table names in a schema the host names.

The same discipline applies one layer up. The headless UI package (`@cosmo-loop/action-gate-ui`) holds turn, stream, confirmation and resume logic once; a host supplies transport, handlers and appearance (`packages/ui/README.md`). The reference host `examples/mes` is a complete, small system built this way: a domain pack (schema, seed, catalogue, policy, knowledge) and the five things a host supplies (identity, catalogue, decision function, executor, record) over the unmodified core.

## 9. Incidents and review findings that shaped the rules

The rules above were not all designed in advance. Several were paid for.

**An observation-based guard blocked legitimate work.** A production host promoted the input guard from shadow to enforcing on its write path on the strength of a replay that showed no `HIGH` verdicts. The next day a correct, new value in an open-ended field (a location code the sample had never contained) was blocked as a typo: the engine had seen nine distinct values and inferred a nine-member closed set. The replay was never evidence — new values are, by definition, absent from the sample, and blocking happens exactly on new values. The guard was withdrawn, and the rule became structural: for categorical fields observation yields `MEDIUM` at most; `HIGH` comes from `closedDomains`; the numeric exception (≥ 10× every observed magnitude) exists because that *is* the fat-finger case, with monotonically increasing identifiers exempted via `identifierFields`. The non-blocking advice layer (`advise.ts`) exists so that precision can be *measured* on live traffic — the acceptance rate of advice — before anything is allowed to block; eligibility for promotion requires a measured rate, a sample size and two distinct people, and a single dismissal afterwards revokes it. (`packages/core/src/guard/fatfinger.ts`, `advise.ts`)

**The wrong reason was shown.** In the same incident `reasons[0]` was the first *field*, not the most severe one, so the message named a harmless low-severity field while a different field had caused the block; neither operators nor developers could find the cause. The core now sorts `reasons` by severity and returns `top`.

**Shared state assumed one process.** Advice sessions (budget per action, no re-intervention) were kept in memory and split across worker processes in a clustered host; a single-process verification suite could not have seen it. Session persistence is the host's responsibility, in a shared store when there is more than one instance. Replay and unit suites have blind spots — new values, process boundaries — and that is a second reason the live, non-blocking layer exists.

**A missing scope field was widened to "all".** The execution path once treated an absent scope value as `'*'`. A missing value is now `INVALID` on execution and `SCOPE_INPUT_MISSING` at proposal. A literal `'*'` is a scope value like any other: the decision function must allow it only to principals who hold every scope, and the shipped policy engine matches it only against unrestricted grants.

**Query input laundered numbers.** A model put a number in a query's free-text input, the query returned an empty-but-successful result, and the model cited "the observation". Query input is no longer evidence. A failed step is evidence only for a claim that says it failed, and then only for its error text — plus, for a command a person confirmed, the names in its input, not the figures. Executors are asked to echo only validated keys and to name fields, not values, in error messages (HOST_CONTRACT §5).

**Two knowledge bases.** A host showed one knowledge base in its UI while the gate, following an environment path, judged against another; correct citations came back `FABRICATED`. `runCopilot` and `runAgent` accept `kb` explicitly so that what is shown and what is judged are the same object.

**An unknown audience saw everything.** An audience value not in the tier policy fell through to "no restriction". It now resolves to the narrowest tier; under the default policy only an *absent* audience means unrestricted, and the host must set the audience from identity.

**Inherited keys passed as declared.** Input validation used `in`, so `constructor` counted as a declared field. Own-property checks are used throughout (input spec, knowledge-node lookup, tier policy).

None of these required a smarter model. Each was a place where the gate had delegated to inference, to the environment, or to an assumption about process shape — and each fix moved the decision back into declared, reproducible code.
