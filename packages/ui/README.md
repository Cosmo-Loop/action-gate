# @cosmo-loop/action-gate-ui

The **headless** layer of an ActionGate conversation UI for React: one hook that owns turn state, step streaming, the confirmation wait for commands, execution, resume, and the client-action protocol — and nothing visual. A host supplies the transport (its server paths and authentication), optional handlers for actions that run in the browser, and the appearance of every card.

```
npm i @cosmo-loop/action-gate-ui react
```

Peer dependency: `react >= 18`. The reference host [`examples/mes/host/web`](https://github.com/Cosmo-Loop/action-gate/tree/main/examples/mes/host/web) is the worked example: [`src/lib/api.ts`](https://github.com/Cosmo-Loop/action-gate/blob/main/examples/mes/host/web/src/lib/api.ts) is the transport, [`src/copilot/CopilotPanel.tsx`](https://github.com/Cosmo-Loop/action-gate/blob/main/examples/mes/host/web/src/copilot/CopilotPanel.tsx) the panel.

## Why a separate package

The turn, stream, confirm and resume logic is the same for every host, and each copy of it is one more place where a command could run without its card. The rule is the one the core applies to domains — the logic lives in one place, hosts inject what differs:

| layer | lives in | host-independent |
|---|---|---|
| loop and gate | `@cosmo-loop/action-gate` (`runAgent`, catalogue contract) | yes |
| conversation state | this package (turns, streaming, confirmation, execute, resume, client actions, pure merge functions) | yes |
| appearance and side effects | the host: turn cards, step rows, confirmation card, transport, client-action handlers, screen context | no |

Rules that follow: hosts implement `AgentTransport` and nothing else of the protocol; browser side effects run only for observations the *server* has already interpreted and recorded; the package stays headless; a host that needs something the package cannot do changes the package rather than working around it.

## Exports

From `packages/ui/src/index.ts`:

- `useAgentTurns(transport, options)` — the hook (`useAgentTurns.ts`).
- Types (`types.ts`): `AgentResult`, `AgentStep`, `AgentObservation`, `AgentClaim`, `AgentDroppedClaim`, `AgentGuardNote`, `AgentStatus`, `AgentEndReason`, `PendingAction`, `ExecResult`, `AgentTransport`, `Turn`, `TurnExecution`, `ClientActionHandler`, `ClientPendingHandler`, `ClientEffect`, `UseAgentTurnsOptions`.
- Pure functions (`turns.ts`, no React): `mergeTrace`, `execObservation`, `summarizeObservation`, `TRUNCATION_MARKER`, `parseObservationData`, `seedActionInput`, `mergeResumeDefault`, `turnOutcome` and its type `TurnOutcome`.

The hook is a thin subscription over a state machine without React (`controller.ts`); every decision in it reads the turn as it is *now*, never the snapshot a caller holds.

`AgentResult` has the same shape as the core's `runAgent` result (the package does not depend on the core, so the types are restated here) plus optional host fields (`model`, `requestId`). One difference is deliberate: `PendingAction.afterObservations` is optional here, because the hook also serves servers that do not send it, while the core always sends it (empty when the proposal followed no observation); the hook is generic in `R extends AgentResult`, so a host can carry extra fields through untouched. `PendingAction.card` is the one place for host-defined data a server attaches for the confirmation card; the hook never reads it.

## The transport contract

```ts
interface AgentTransport<R extends AgentResult = AgentResult> {
  askStream(
    body: { request: string; context?: Record<string, unknown>; history?: AgentObservation[]; maxSteps?: number; model?: string; requestId?: string },
    onStep: (s: AgentStep) => void,
    signal?: AbortSignal,
  ): Promise<R>;
  execute(name: string, input: Record<string, unknown>, pa?: PendingAction): Promise<ExecResult>;
}
```

- **`askStream`** sends one turn and calls `onStep` for each streamed step; it resolves with the final result. Transport details (SSE, fetch, WebSocket, cookies, CSRF, bearer tokens) are the host's. On a resume the hook sets `requestId` to the previous result's `requestId` so the server can replay *its* record of the observations instead of trusting the client's copy; the hook still sends `history` for servers that have no such record. `signal` is aborted when the turn is stopped, cleared or the hook unmounts: pass it to `fetch` so the server request ends too. After an abort the hook ignores whatever the call returns.
- **`execute`** runs a confirmed command. The third argument is the turn's `pendingAction`, so the host can forward whatever the server attached to it — in particular `pa.proposalId`, the one-time value a server issues for an allowed command. The package has no logic about the id; it only carries it. The reference transport posts `{ name, input, proposalId: pa?.proposalId }` and rethrows a `409 PROPOSAL_INVALID` so the card stays open with the error instead of being recorded as a failed execution.
- `execute()` returns `success:false` only for a failure the server decided. When it cannot know whether the command ran (no answer, a 5xx from a proxy, a body that is not the server's result) it throws; the hook keeps the card and shows the error, and confirming again is answered "already executed" by the one-time proposal id if it ran.

## Hook options and return

```ts
useAgentTurns<R>(transport, {
  model?, maxSteps?,                 // forwarded in askStream body
  confirm?,                          // (pa, input) => boolean | Promise<boolean>; omit when the host draws its own card
  normalizeInput?,                   // normalise the proposed input before it is shown for editing
  mergeResume?,                      // (prev, next, execObs) => R — merge extra host fields on resume; default merges the trace only
  clientActions?,                    // name → handler run once per successful observation of that action the server marked `client: true`
  clientPending?,                    // name → handler that executes a client-side pending action in the browser
  maxClientAuto?,                    // default 20: runs without a click per turn (client auto-runs and client actions together)
  autoResume?,                       // default true: after an execution, resume automatically
  onResult?, onExecuted?, onError?,
})
→ { turns, busy, ask, execute, resume, stop, patch, setActionText, setMeta, clear }
```

- `ask(request, context?)` starts a turn (newest first in `turns`) and streams steps into `turn.live`; when the stream completes `turn.out` holds the result and `turn.live` is cleared.
- A result with `status: 'needs-confirm'` has `pendingAction`; the hook seeds `turn.actionText` with the proposed input as editable JSON (`seedActionInput`, then `normalizeInput`).
- `execute(turn | id)` parses `actionText` (anything but a JSON object — an empty or blank text included — → `execErr: 'INVALID_JSON'`, cleared by the next `setActionText`), asks `confirm` if provided, calls `transport.execute(name, input, pendingAction)` with exactly the parsed input, records the result as `turn.exec`, as an observation `turn.execObs` (`execObservation`) and in `turn.executions`, and — unless `autoResume: false` — calls `resume`. From the first moment until the result is recorded `turn.executing` is `true`; render the confirm control disabled while `t.running || t.executing`. The hook itself ignores a second call while one is in flight, a call on a turn that already executed, and a call with an old snapshot whose `pendingAction` is no longer the turn's, so a double click never executes twice even against a server without one-time proposal ids. A transport that returns something other than an object is recorded as a failed execution.
- `resume(turn | id)` re-sends the request with `history = [...out.history, execObs]` and the previous `requestId`; the observations go back exactly as the server sent them (`kind`, `auto`, `code`, `rejected`, `proposed`, `omitted` included). The new result is merged with `mergeResume` (default `mergeResumeDefault`, which appends via `mergeTrace` so the trace shows earlier steps, the human-executed command as an observation, then the new steps, and adds up the token `usage` of both calls).
- `busy` is a counter-backed flag: nested stream → auto-execute → resume keeps it `true` until the last one finishes.
- `stop(turn | id)` aborts the turn's stream and cancels any auto-run or resume that would follow (`turn.error = 'stopped'`). An execution already sent is still recorded, but the turn does not continue.
- `clear()` drops every turn and cancels everything in flight; unmounting the component does the same. Nothing started before either performs a browser side effect or a model call afterwards.
- `patch`, `setActionText`, `setMeta` (host-only state kept on the turn).
- Observation summaries the hook builds (`execObservation`) follow the core's rule (`summarizeObservation`, copied here because this package does not depend on the core; `examples/ui/turns.ts` compares the copy with the core's source text and runs both on shared vectors, so a change to the core's rule fails the ui suite until the copy follows it): a string as it is, anything else as its JSON; at most 4000 characters, cut at a token boundary (whitespace or JSON punctuation) and never inside a figure — a figure keeps its digit groups (`1,234,567`, `1 000 000`), the magnitude word or letter after it (`412 thousand`, `412 K`), its East Asian parts (`3억 5천만`) and the parts of a date or time written out (`2026년 12월 2일`, `2 Dec 2026`), because what a cut left of it would read as a different value — ending with the literal ` …[truncated]`; the number of characters left out goes to `omitted`, never into the text.

## Client-pending actions and client actions

Some actions are performed by the browser rather than the server (open a screen, change language). The server still interprets and authorises them; the browser only performs the side effect.

- **Client-pending action**: `pendingAction.client = { auto }` plus a `clientPending[name]` handler. The handler receives the input and returns an `ExecResult`, which becomes the observation that resumes the turn. A client-pending action never reaches `transport.execute`.
  - `auto: false`: the confirm control runs the handler with exactly the input the person confirmed (the edited `actionText`). Without a handler, `execErr` becomes `NO_CLIENT_HANDLER` and nothing runs.
  - `auto: true` (exactly the boolean; `"false"`, `1` or `{}` are not, and leave the card for a person): the hook runs it without confirmation, with the proposed input (after `normalizeInput`), as soon as the stream ends, and resumes. This is the second no-click path next to the core's sandboxed `autoCommands` (see [`docs/HOST_CONTRACT.md`](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md) §5): the server sets the mark, and only for browser-local, reversible actions (opening a screen), never for anything that changes server state. The observation is marked `auto: true`, so the core does not treat its input as confirmed evidence. Auto-runs are capped per turn (`maxClientAuto`, default 20, shared with client actions), and a chain also stops when the same action with the same input comes back right after its auto-run; in both cases the turn stops with the card for a person and the reason is noted in `clientEffects`. Without a handler the turn gets a diagnostic entry in `clientEffects` and nothing runs.
- **Client action**: a successful observation that the server marked `client: true` and whose `name` matches a `clientActions[name]` handler triggers that handler exactly once per turn and step (`parseObservationData(summary)` is passed as data); an observation without the mark runs nothing, whatever its name. This is the third path without a click: the observation is a query the gate allowed and the loop ran by itself, so the handler is held to the same conditions as an auto-run — browser-local, reversible, never `transport.execute`, no server state. Each run counts against `maxClientAuto` together with the auto-runs; past the cap nothing runs and the reason is noted. The outcome is appended to `turn.clientEffects`.

## Rendering obligations

The package does not draw anything; three things the host **must** draw a particular way:

1. A `pendingAction` is a command the gate allowed for this user. Render it as a confirmation card with the input editable (`actionText` / `setActionText`) and an explicit confirm control that calls `execute`, disabled while `t.running || t.executing`. When `pendingAction.guard` is present (the gate's guard found the input suspicious but allowed it), show its `level` and `reasons` on the card. Never call `execute` without a person's action; the hook alone runs client-pending actions marked `auto` and client actions on marked observations, within `maxClientAuto`.
2. Answers carry `requiresConfirm` (per claim and as `answerRequiresConfirm` on the result) when the gate accepted them but could not fully check them — a negation the cited node lacks, prose with nothing to verify, client-supplied history. Render these visibly distinct (the reference panel shows a *needs a human* badge next to the evidence) and never act on them automatically.
3. An `answered` result that carries `reason` is not a completed request: render `refused` with the last history entry's summary (and `code`), and `model-output` as a failed turn the person can retry.

## `turnOutcome`

`turnOutcome(turn)` gives a machine verdict for a badge, independent of what the model's answer text says:

| outcome | when |
|---|---|
| `running` | the turn is streaming or continuing |
| `pending` | `needs-confirm` and nothing executed yet |
| `running` | also while an execution is in flight (`executing`) |
| `failed` | a transport error or a stop; the loop ended `rejected` / `error` / `budget`; it ended `answered` with `reason: 'refused'` (the reason is the refusal's code and summary) or `reason: 'model-output'` (the reason is `error`); the last execution of the turn (`turn.executions`, which survives the resume) failed; or the last *command* observation failed |
| `partial` | the last command's result has a top-level field `outcome: 'partial'` |
| `done` | otherwise — a failed *query* does not fail the turn, it is given as the reason |

A command is any observation whose `kind` is not exactly `'query'` (an observation without `kind` counts as a command). When the model proposes a new card after a failed command, the verdict is `pending` with the failure as the reason.

Two host conventions are built in. `partial`: a command result whose top-level `outcome` is `'partial'` (data rows that merely contain such a field do not count). `rtnResult`: a successful execution whose `data.rtnResult` exists and is not `'OK'` is a failure, with `data.rtnMessage` as the reason; a result without `rtnResult` is judged on `success` alone.

## Minimal usage

Consistent with [`examples/mes/host/web/src/lib/api.ts`](https://github.com/Cosmo-Loop/action-gate/blob/main/examples/mes/host/web/src/lib/api.ts) and [`CopilotPanel.tsx`](https://github.com/Cosmo-Loop/action-gate/blob/main/examples/mes/host/web/src/copilot/CopilotPanel.tsx):

```tsx
import { useState } from 'react';
import { useAgentTurns, mergeTrace, type AgentTransport, type AgentResult, type AgentStep } from '@cosmo-loop/action-gate-ui';

const transport: AgentTransport = {
  askStream: async (body, onStep, signal) => {
    const res = await fetch('/api/agent-stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    // read the SSE stream; for each `data: {"type":"step","step":…}` call onStep(step); return the `{"type":"done","result":…}` payload
    return readSse<AgentResult, AgentStep>(res, onStep);
  },
  execute: async (name, input, pa) => {
    // a network error rejects here: the outcome is unknown, so it must throw, never become success:false
    const res = await fetch('/api/execute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input, proposalId: pa?.proposalId }) });
    const body = await res.json().catch(() => null);
    if (res.status >= 500 || !body || (res.ok && typeof body.success !== 'boolean')) throw new Error('outcome unknown — check the record before confirming again');
    if (res.status === 409) throw new Error(body.error); // the proposal was used or expired: nothing ran, the card stays
    return res.ok ? body : { success: false, code: body.code ?? 'HTTP', error: body.error }; // what the server decided
  },
};

export function CopilotPanel({ context }: { context: Record<string, unknown> }) {
  const { turns, busy, ask, execute, resume, setActionText } = useAgentTurns(transport, { maxSteps: 6 });
  const [text, setText] = useState('');
  return (
    <aside>
      {turns.map((t) => {
        // the earlier trace with the execution attached, then the steps streaming in during a continuation
        const steps = t.out ? [...mergeTrace(t.out.trace, t.execObs, []), ...t.live] : t.live; const pa = t.out?.pendingAction;
        return (
          <section key={t.id}>
            <h3>{t.request}</h3>
            {steps.map((s) => <div key={s.step}>#{s.step} {s.proposal.action?.name} {s.proposal.action?.rejected ? `refused: ${s.proposal.action.reason}`
              : s.observation ? (s.observation.kind === 'query' ? 'query ran' : s.observation.ok ? 'executed' : 'failed') : ''}</div>)}
            {t.out?.answer?.map((a, i) => <p key={i}>{a.text} <small>{a.evidence}</small>{a.requiresConfirm && <mark>needs a human</mark>}</p>)}
            {t.out?.reason === 'refused' && <p role="alert">Not carried out: {t.out.history.at(-1)?.code} {t.out.history.at(-1)?.summary}</p>}
            {t.out?.reason === 'model-output' && <p role="alert">The model's answer could not be read — ask again.</p>}
            {pa && !t.execObs && (
              <form onSubmit={(e) => { e.preventDefault(); void execute(t); }}>
                <strong>{pa.name}</strong>
                <textarea value={t.actionText} onChange={(e) => setActionText(t.id, e.target.value)} />
                {pa.guard && <small>guard {pa.guard.level}: {pa.guard.reasons.join('; ')}</small>}
                <button disabled={t.running || t.executing}>Confirm</button>
                {t.execErr && <div>{t.execErr}</div>}
              </form>
            )}
            {t.execObs && !t.running && <button onClick={() => resume(t)}>Resume</button>}
          </section>
        );
      })}
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) { ask(text.trim(), context); setText(''); } }}>
        <input value={text} onChange={(e) => setText(e.target.value)} />
        <button disabled={busy || !text.trim()}>Send</button>
      </form>
    </aside>
  );
}
```

`readSse` is the host's: split the body on blank lines, parse each `data:` line, call `onStep` for `step` events, return the `done` result, throw on `error`. The reference implementation is twenty lines in [`examples/mes/host/web/src/lib/api.ts`](https://github.com/Cosmo-Loop/action-gate/blob/main/examples/mes/host/web/src/lib/api.ts).

## Building and consuming

The package compiles with `tsc -p tsconfig.json` to `dist/` (`npm run build --workspace @cosmo-loop/action-gate-ui`). Inside this repository the reference web app aliases the package to `packages/ui/src/index.ts` in its Vite config, so it needs no build during development; `npm run mes:web:build` builds the package and then the app.
