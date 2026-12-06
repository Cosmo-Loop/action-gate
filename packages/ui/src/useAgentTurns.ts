// @action-gate ui — agent conversation state (headless hook). request → streamed steps → result; a command waits for confirmation → execute → resume (observation into history).
//   The host supplies only the Transport (server routes, auth), confirm (confirmation UX), clientActions (browser side effects) and mergeResume (extra merging).
//   This is the single home of the conversation logic shared by Studio and host copilots (policy: packages/ui/README.md).
//   The logic itself lives in TurnsController (controller.ts, no React); this hook only subscribes to it and cancels its work on unmount.
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { AgentResult, AgentTransport } from './types';
import { TurnsController, type UseAgentTurnsOptions } from './controller';

export type { UseAgentTurnsOptions } from './controller';

export function useAgentTurns<R extends AgentResult = AgentResult>(transport: AgentTransport<R>, opts: UseAgentTurnsOptions<R> = {}) {
  // the latest transport and options are read at the moment they are used, not captured when an operation started
  const transportRef = useRef(transport); transportRef.current = transport;
  const optsRef = useRef(opts); optsRef.current = opts;
  const ref = useRef<TurnsController<R> | null>(null);
  if (!ref.current) ref.current = new TurnsController<R>(() => transportRef.current, () => optsRef.current);
  const c = ref.current;
  // unmount cancels in-flight streams, auto-runs and resumes (attach re-arms after React StrictMode's test unmount)
  useEffect(() => { c.attach(); return () => c.dispose(); }, [c]);
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot);
  return useMemo(() => ({
    turns: snap.turns, busy: snap.busy,
    ask: c.ask, execute: c.execute, resume: c.resume, stop: c.stop, patch: c.patch, setActionText: c.setActionText, setMeta: c.setMeta, clear: c.clear,
  }), [snap, c]);
}
