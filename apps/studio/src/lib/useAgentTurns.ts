/**
 * Studio's agent conversation hook — adds only Studio transport, the time of a person's confirmation and cache invalidation on top of @cosmo-loop/action-gate-ui (headless).
 *  Turn/stream/confirm/resume logic lives in the package only (see packages/ui/README.md). Screens keep the same Turn shape.
 *  The confirmation card is the confirmation: one explicit click on it runs the command, and nothing asks a second time
 *  (no native dialog anywhere in the Studio). What the gate's guard says about the input is on the card, above the button.
 */
import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAgentTurns as useAgentTurnsCore, type Turn as CoreTurn, type AgentTransport, type UseAgentTurnsOptions } from '@cosmo-loop/action-gate-ui';
import { api, type AgentAnswer } from './api';

export type Turn = CoreTurn<AgentAnswer>;

// The server keeps no turn record and issues no proposal ids (apps/server/README.md), so requestId and the pending action's proposalId
// are not forwarded; the abort signal is, so a stopped turn ends the server's loop too.
export const transport: AgentTransport<AgentAnswer> = {
  askStream: (body, onStep, signal) => api.agentAskStream(body.request, { model: body.model, history: body.history, context: body.context, maxSteps: body.maxSteps }, onStep, signal),
  execute: (name, input) => api.agentExecute(name, input),
};

export interface StudioTurnOptions { maxSteps?: number; invalidate?: string[]; /** Called after a confirmed execution finishes (observation included) — lets the screen pick up follow-up state (Dev.open → select request) */ onExecuted?: (obs: { name: string; ok: boolean; summary: string }) => void }

/** The options the Studio hands to the headless hook. There is no `confirm`: the hook then asks nothing before it executes,
 *  because the card the person clicked is the confirmation (the hook's own words: "Omitted = never asks (the host renders
 *  the confirmation card)"). */
export function turnOptions(model: string, opts: StudioTurnOptions, inval: (keys: string[]) => void): UseAgentTurnsOptions<AgentAnswer> {
  // No clientActions: every Studio command runs on the server. The hook would run a client action only for an observation the
  //  server marks `client: true` (and on its own only when `client.auto` is exactly true), so a server route that starts using
  //  client actions must set those marks itself.
  return {
    model: model || undefined,
    maxSteps: opts.maxSteps,
    onResult: () => inval(['agent-audit', ...(opts.invalidate || [])]),
    onExecuted: (_t: unknown, obs: { name: string; ok: boolean; summary: string }) => { inval(['sources', 'runs', 'batch', 'stats', 'graph', 'nodes', 'agent-audit', ...(opts.invalidate || [])]); opts.onExecuted?.(obs); },
  };
}

// ── when a person confirmed: kept on the turn (its host-only `meta`), by the place of the execution in the turn ──
const CONFIRMED_AT = 'confirmedAt';
type Stamped = { meta: Record<string, unknown>; executions: readonly unknown[] };
const stampsOf = (t: Pick<Stamped, 'meta'>): Record<number, string> => (t.meta?.[CONFIRMED_AT] as Record<number, string> | undefined) ?? {};

/** The turn, with the time this browser sends its next confirmation. The key is how many executions the turn already has,
 *  so a confirmation that never became an execution (the request failed) is written over by the next one. */
export function stampConfirmation<T extends Stamped>(t: T, at: string): T {
  return { ...t, meta: { ...t.meta, [CONFIRMED_AT]: { ...stampsOf(t), [t.executions.length]: at } } };
}
/** When this browser sent the confirmation that became the turn's execution number `index` (0 for the first). */
export function confirmedAt(t: Pick<Stamped, 'meta'>, index: number): string | undefined {
  return index >= 0 ? stampsOf(t)[index] : undefined;
}

export function useAgentTurns(model: string, opts: StudioTurnOptions = {}) {
  const qc = useQueryClient();
  const inval = (keys: string[]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const hookOpts = useMemo(() => turnOptions(model, opts, inval), [model, opts.maxSteps, (opts.invalidate || []).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const h = useAgentTurnsCore<AgentAnswer>(transport, hookOpts);
  // The person's click on the card: note when it was sent (the seal shows who and when), then execute. The hook is given the
  // turn as the card showed it, so it still refuses a card whose pending action is no longer the current one.
  const execute = useCallback((t: Turn) => {
    h.patch(t.id, (x) => (x.executing || x.execObs || !x.out?.pendingAction ? x : stampConfirmation(x, new Date().toISOString())));
    return h.execute(t);
  }, [h.patch, h.execute]);
  return { turns: h.turns, busy: h.busy, ask: h.ask, execute, resume: h.resume, patch: h.patch, setActionText: h.setActionText };
}
