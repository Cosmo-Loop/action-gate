/**
 * Studio's agent conversation hook — adds only Studio transport, confirmation and cache invalidation on top of @cosmo-loop/action-gate-ui (headless).
 *  Turn/stream/confirm/resume logic lives in the package only (see packages/ui/README.md). Screens keep the same Turn shape.
 */
import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAgentTurns as useAgentTurnsCore, type Turn as CoreTurn, type AgentTransport } from '@cosmo-loop/action-gate-ui';
import { api, type AgentAnswer, type PendingAction } from './api';
import { executeMessage } from './confirm';

export type Turn = CoreTurn<AgentAnswer>;

// The server keeps no turn record and issues no proposal ids (apps/server/README.md), so requestId and the pending action's proposalId
// are not forwarded; the abort signal is, so a stopped turn ends the server's loop too.
export const transport: AgentTransport<AgentAnswer> = {
  askStream: (body, onStep, signal) => api.agentAskStream(body.request, { model: body.model, history: body.history, context: body.context, maxSteps: body.maxSteps }, onStep, signal),
  execute: (name, input) => api.agentExecute(name, input),
};

export function useAgentTurns(model: string, opts: { maxSteps?: number; invalidate?: string[]; /** Called after a confirmed execution finishes (observation included) — lets the screen pick up follow-up state (Dev.open → select request) */ onExecuted?: (obs: { name: string; ok: boolean; summary: string }) => void } = {}) {
  const qc = useQueryClient();
  const inval = (keys: string[]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  // No clientActions: every Studio command runs on the server. The hook would run a client action only for an observation the
  //  server marks `client: true` (and on its own only when `client.auto` is exactly true), so a server route that starts using
  //  client actions must set those marks itself.
  const hookOpts = useMemo(() => ({
    model: model || undefined,
    maxSteps: opts.maxSteps,
    // the dialog carries the gate's guard verdict on the input, as the card does
    confirm: (pa: PendingAction, input: Record<string, unknown>) => confirm(executeMessage(pa, input)),
    onResult: () => inval(['agent-audit', ...(opts.invalidate || [])]),
    onExecuted: (_t: unknown, obs: { name: string; ok: boolean; summary: string }) => { inval(['sources', 'runs', 'batch', 'stats', 'graph', 'nodes', 'agent-audit', ...(opts.invalidate || [])]); opts.onExecuted?.(obs); },
  }), [model, opts.maxSteps, (opts.invalidate || []).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const h = useAgentTurnsCore<AgentAnswer>(transport, hookOpts);
  return { turns: h.turns, busy: h.busy, ask: h.ask, execute: h.execute, resume: h.resume, patch: h.patch, setActionText: h.setActionText };
}
