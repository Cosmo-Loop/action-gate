/**
 * The event stream of one ingest run, as the Pipeline screen watches it: GET /api/ingest/runs/<id>/events (server-sent events;
 * the server replays what it still holds of the run, follows it while it is live, then says `end`).
 *  · Events are reduced in batches: a replay delivers a whole run at once, and one render per event would be wasted work.
 *    The reduction itself is lib/pipeline.ts `applyEvents`.
 *  · A stream that breaks is not read as the end of the run. While the browser is reconnecting the state says so (the server
 *    resumes after the last event received, so nothing arrives twice); when the connection is refused for good, the page
 *    asks once why, and the state becomes `gone` (nothing was ever received: the server no longer holds this run's events) or
 *    `lost` (the stream broke off), with the server's own words when it gave any.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { IngestEvent } from './api';
import { errorText, readError } from './errors';
import { applyEvents, idleStream, type StreamPhase, type StreamState } from './pipeline';

const FLUSH_MS = 40;

type Action =
  | { t: 'reset'; runId: string | null; now: number }
  | { t: 'events'; events: IngestEvent[]; now: number }
  | { t: 'phase'; phase: StreamPhase; message?: string };

/** `openedAt`: when this subscription started. Lines that arrive with the replay (right after it) are history, not news. */
export type WatchedStream = StreamState & { openedAt: number };

function reduce(s: WatchedStream, a: Action): WatchedStream {
  switch (a.t) {
    case 'reset': return { ...idleStream(a.runId), openedAt: a.now };
    case 'events': return { ...applyEvents(s, a.events, a.now), openedAt: s.openedAt };
    case 'phase': return s.phase === a.phase && s.message === a.message ? s : { ...s, phase: a.phase, message: a.message };
  }
}

const eventsUrl = (runId: string) => `/api/ingest/runs/${encodeURIComponent(runId)}/events`;

/** Why the stream cannot be opened, in the server's words: its error for a run it does not hold, or what the network said.
 *  Undefined when the server would in fact serve the stream. */
async function whyClosed(runId: string): Promise<string | undefined> {
  const ac = new AbortController();
  try {
    const r = await fetch(eventsUrl(runId), { signal: ac.signal, headers: { accept: 'text/event-stream' } });
    return r.ok ? undefined : (await readError(r)).message;
  } catch (e) {
    return `the server did not answer — ${errorText(e)}`;
  } finally {
    ac.abort();
  }
}

/**
 * Watch a run. `onClosed` is called once when the stream is over for any reason (the run ended, or the stream broke): the
 * lists the run changed are stale from then on. `reconnect` opens the stream again from the start.
 */
export function useRunStream(runId: string | null, onClosed?: () => void): WatchedStream & { reconnect: () => void } {
  const [state, dispatch] = useReducer(reduce, runId, (id) => ({ ...idleStream(id), openedAt: 0 }));
  const [attempt, setAttempt] = useState(0);
  const closed = useRef(onClosed);
  closed.current = onClosed;

  useEffect(() => {
    dispatch({ t: 'reset', runId, now: performance.now() });
    if (!runId) return;
    const es = new EventSource(eventsUrl(runId));
    let buf: IngestEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    let got = 0;
    let over = false;
    let unmounted = false;
    const flush = () => {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (buf.length) { const events = buf; buf = []; dispatch({ t: 'events', events, now: performance.now() }); }
    };
    es.onmessage = (m) => {
      try { buf.push(JSON.parse(m.data) as IngestEvent); } catch { return; /* not an event: nothing to draw */ }
      got++;
      if (timer === null) timer = setTimeout(flush, FLUSH_MS);
    };
    es.onopen = () => { if (got > 0) dispatch({ t: 'phase', phase: 'live' }); };
    es.addEventListener('end', () => {
      if (over) return;
      over = true; es.close(); flush();
      dispatch({ t: 'phase', phase: 'ended' });
      closed.current?.();
    });
    es.onerror = () => {
      if (over) return;
      flush();
      // the browser retries by itself unless the server refused the stream (a status other than 200 closes it for good)
      if (es.readyState !== EventSource.CLOSED) { dispatch({ t: 'phase', phase: 'connecting' }); return; }
      over = true;
      void whyClosed(runId).then((message) => {
        if (unmounted) return;
        dispatch({ t: 'phase', phase: got > 0 ? 'lost' : 'gone', message });
        closed.current?.();
      });
    };
    return () => { over = true; unmounted = true; es.close(); if (timer !== null) clearTimeout(timer); };
  }, [runId, attempt]);

  const reconnect = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reconnect };
}
