/**
 * Pipeline (control room) — capture → extract → gate → promote.
 *  - The sources are the rows of one table and the stages its columns; the gate column is the screen's one black block.
 *    A row carries the counters of the source's last run, stage by stage, and the buttons that start a run.
 *  - Jobs run in the server's job manager; this screen watches them through the run's event stream (replay, then live).
 *    Leaving the screen does not interrupt them, and on enter a running job, or else the last run, is shown. While the
 *    screen is not the one on show it asks the server for nothing: the polling stops, and starts again on return.
 *  - What waits for a person is framed in orange on the row it belongs to, by the definition every screen shares
 *    (lib/review.ts): nodes pending review and nodes to verify again, each node counted once. The decision is on Nodes.
 *  - Nodes whose source marks them `status: verified` do not wait: they may be promoted, and the row says so in a neutral
 *    notice. A person reads each one here before ticking it.
 *  - A forced run, stopping a batch and inheriting verification are asked in the page, in two steps: the first button opens
 *    the statement of what will happen (components/pipeline/AskStep.tsx), the second sends it. There is no native dialog.
 *  - Everything drawn comes from the server: /api/sources, /api/ingest/runs, the event stream of a run, /api/ingest/batch,
 *    /api/kb/stats, /api/kb/verified-candidates and /api/kb/nodes. The rules that turn it into rows and lines are
 *    lib/pipeline.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Batch, type InheritCandidate, type NodeDetail, type Run, type SourceInfo } from '../lib/api';
import { inheritItems, tickState, type TickState } from '../lib/inherit';
import { domainQ, useDomains } from '../lib/domains';
import { errorText } from '../lib/errors';
import { Button, Checkbox, Empty, fmtDT, fmtTime, IcPlay, IcStop, Icon, Input, Loading, Notice, ScreenHeader, StatusDot, Tag } from '../components';
import { usePartitionHues } from '../lib/partitions';
import { useRoute } from '../lib/route';
import {
  batchOutcome, batchPlace, batchProgress, DENSE_FROM, forceAsk, inheritAsk, isForced, lastRunBy, latestOnly, rememberForced, rowRun, SOURCE_FILTERS, sourceHas, sourceMatches, stopAsk, streamStatus, wantDense,
  type EventFilter, type SourceFilter,
} from '../lib/pipeline';
import { WAIT_LABEL, waitWords, type WaitKind } from '../lib/review';
import { useRunStream } from '../lib/useRunStream';
import { useTableRoom } from '../lib/useTableRoom';
import { useWaiting, useWaitingBySource, type SourceWaits } from '../lib/useWaiting';
import { AskStep } from '../components/pipeline/AskStep';
import { EventPanel } from '../components/pipeline/EventLog';
import { RunHistory } from '../components/pipeline/RunHistory';
import { SourceBlank, SourceHeads, SourceRow } from '../components/pipeline/SourceRows';
import { MidEllipsis } from '../components/MidEllipsis';
import { ScreenLink } from '../components/ScreenLink';

export { Line } from '../components/pipeline/EventLog';

const STALE_AFTER_RUN = ['runs', 'batch', 'stats', 'sources', 'graph', 'nodes', 'verified-candidates'];
/** The step a person opened and has not yet confirmed: one at a time for the whole screen. */
type Asked = { kind: 'force'; id: string } | { kind: 'force-batch'; domain?: string } | { kind: 'stop' } | null;

export function Pipeline() {
  const qc = useQueryClient();
  const dom = useDomains();
  const hues = usePartitionHues();
  const visible = useRoute().screen === 'pipeline';
  const [watch, setWatch] = useState<string | null>(null);
  /** a person chose the run on screen (a row, the history, a start button): nothing replaces it behind their back */
  const chosen = useRef(false);
  const [filter, setFilter] = useState<EventFilter>('all');
  const [only, setOnly] = useState<SourceFilter>('all');
  const [text, setText] = useState('');
  const [batchForce, setBatchForce] = useState(false);
  const [asked, setAsked] = useState<Asked>(null);
  /** the run this page started last, as the server answered the request (and when): the row is running from that moment */
  const [begun, setBegun] = useState<Run | null>(null);
  const begunAt = useRef(0);

  const room = useTableRoom();
  // a list that is disabled (the candidates of a source while a person reads them) is marked out of date and not read again
  const refresh = useCallback(() => { STALE_AFTER_RUN.forEach((k) => qc.invalidateQueries({ queryKey: [k] })); }, [qc]);
  const stream = useRunStream(watch, refresh);
  const status = streamStatus(stream);
  // nothing is asked while another screen is on show; on return everything is read again at once
  const seen = useRef(visible);
  useEffect(() => { if (visible && !seen.current) refresh(); seen.current = visible; }, [visible, refresh]);
  const every = (ms: number) => (visible ? ms : false as const);

  const sources = useQuery({ queryKey: ['sources'], queryFn: api.sources, refetchInterval: (q) => every(q.state.data?.some((s) => s.activeRun) ? 2000 : 5000) });
  const anyLive = !!sources.data?.some((s) => s.activeRun);
  const runs = useQuery({ queryKey: ['runs'], queryFn: api.runs, refetchInterval: every(anyLive ? 1500 : 5000) });
  // batch run — the server walks the sources as a sequential queue. While running, poll status every 2s and auto-watch the current run.
  const batch = useQuery({ queryKey: ['batch'], queryFn: api.batch, refetchInterval: (q) => every(q.state.data?.status === 'running' ? 2000 : 10000) });
  const b: Batch | null | undefined = batch.data;
  const batchLive = b?.status === 'running';
  // what waits for a person, counted as the rail counts it, and which source each waiting node belongs to
  const stats = useQuery({ queryKey: ['stats', dom.param], queryFn: () => api.stats(domainQ(dom.param)) });
  const waiting = useWaiting(dom.param, stats.data, visible);
  const { by: bySource, ready: waitsKnown } = useWaitingBySource(dom.param, stats.data, waiting, visible);

  const pick = (runId: string, f?: EventFilter) => { chosen.current = true; setWatch(runId); if (f) setFilter(f); };
  const start = useMutation({
    meta: { label: 'Run source' },
    mutationFn: ({ id, force }: { id: string; force: boolean }) => api.startRun(id, force),
    onSuccess: (run, v) => { if (v.force) rememberForced(run.runId); begunAt.current = Date.now(); setBegun(run); setFilter('all'); pick(run.runId); qc.invalidateQueries({ queryKey: ['runs'] }); qc.invalidateQueries({ queryKey: ['sources'] }); },
  });
  const runAll = useMutation({
    meta: { label: 'Run batch' },
    mutationFn: ({ domain, force }: { domain?: string; force: boolean }) => api.runAll(domain, force),
    onSuccess: () => { chosen.current = false; setFilter('all'); ['batch', 'runs', 'sources'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const cancelAll = useMutation({ meta: { label: 'Stop batch' }, mutationFn: api.cancelBatch, onSuccess: () => qc.invalidateQueries({ queryKey: ['batch'] }) });

  // ── the steps a person confirms: opened by a first button, sent by the step's own Confirm button, closed by Cancel ──
  const opener = useRef<HTMLElement | null>(null);
  const open = (a: NonNullable<Asked>) => { const el = document.activeElement; opener.current = el instanceof HTMLElement && el !== document.body ? el : null; setAsked(a); };
  /** the focus goes back to the button that opened the step, or to the screen when that button is gone or switched off */
  const close = () => {
    setAsked(null);
    requestAnimationFrame(() => { const el = opener.current; if (el && el.isConnected && !(el as HTMLButtonElement).disabled) el.focus(); else document.getElementById('main')?.focus(); });
  };
  const askedKey = asked ? `${asked.kind}:${'id' in asked ? asked.id : 'domain' in asked ? asked.domain ?? '' : ''}` : '';
  const askedWas = useRef(askedKey);
  useEffect(() => {
    if (askedKey && askedKey !== askedWas.current) document.querySelector<HTMLElement>('.screen:not([hidden]) [data-ask]')?.focus();
    askedWas.current = askedKey;
  }, [askedKey]);
  // a step that no longer applies closes by itself: the batch ended, or began, under it
  useEffect(() => { if ((asked?.kind === 'stop' && !batchLive) || (asked?.kind === 'force-batch' && batchLive)) setAsked(null); }, [asked, batchLive]);
  const runBatch = (domain?: string) => (batchForce ? open({ kind: 'force-batch', domain }) : runAll.mutate({ domain, force: false }));
  const confirmForce = (id: string) => { if (!start.isPending) start.mutate({ id, force: true }); close(); };
  const confirmForceBatch = (domain?: string) => { if (!runAll.isPending) runAll.mutate({ domain, force: true }); close(); };
  const confirmStop = () => { if (!cancelAll.isPending) cancelAll.mutate(); close(); };

  // the batch's current run is followed as the batch moves on
  useEffect(() => { if (b?.current && b.current.runId !== watch) setWatch(b.current.runId); }, [b?.current?.runId]); // eslint-disable-line react-hooks/exhaustive-deps
  // on enter (or refresh) a running job is watched; with none running, the newest run. While nobody has chosen a run, the
  // log keeps following: a run that starts, or one that is newer than the one shown (a batch this page never saw running)
  useEffect(() => {
    if (chosen.current || status === 'live' || status === 'connecting') return;
    const active = sources.data?.map((s) => s.activeRun).find((r) => r && r !== 'starting');
    if (active) { if (active !== watch) setWatch(active); return; }
    const newest = runs.data?.[0];
    const shown = stream.run?.startedAt ?? runs.data?.find((r) => r.runId === watch)?.startedAt;
    if (newest && newest.runId !== watch && (!shown || newest.startedAt > shown)) setWatch(newest.runId);
  }, [sources.data, runs.data, watch, status]); // eslint-disable-line react-hooks/exhaustive-deps

  // the server's answer to a start stops being news once the server itself says the source is no longer running that run
  useEffect(() => {
    if (begun && sources.dataUpdatedAt > begunAt.current + 500 && !sources.data?.some((s) => s.id === begun.sourceId && s.activeRun === begun.runId)) setBegun(null);
  }, [sources.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // the end of a run this page watched is known here before the next poll of the list brings it
  const ended = useRef(new Map<string, Run>());
  if (stream.ended) ended.current.set(stream.ended.runId, stream.ended);
  const last = useMemo(() => lastRunBy(runs.data, ended.current.values()), [runs.data, stream.ended]);
  const all: SourceInfo[] = sources.data ?? [];
  // a source is in scope unless its partition is listed in the rail and switched off there
  const scoped = all.filter((s) => !dom.all.includes(s.domain) || dom.isOn(s.domain));
  const dense = wantDense(scoped.length, room);
  const many = scoped.length > DENSE_FROM; // enough sources to need finding one
  const rows = scoped.map((s) => ({ s, ...rowRun(s, last.get(s.id), stream, begun) }));
  const shown = rows.filter((r) => sourceMatches(only, r) && sourceHas(r.s, text));
  const tally = (f: SourceFilter) => rows.filter((r) => sourceMatches(f, r)).length;
  // the partitions that have a source to run, in the order of the rail; a partition the server has not listed yet comes last
  const parts = [...new Set(all.map((s) => s.domain))].sort((x, y) => (dom.all.indexOf(x) + 1 || 999) - (dom.all.indexOf(y) + 1 || 999));
  const forcedRun = (runId: string) => isForced(runId, b);
  const rootOf = useCallback((id: string) => sources.data?.find((s) => s.id === id)?.root, [sources.data]);
  // what waits on a node whose source is no row here (a source that was retired): the rows alone would count short
  const onRows = scoped.reduce((n, s) => { const w = bySource.get(s.id); return n + (w ? w.pending.length + w.reverify.length : 0); }, 0);
  const elsewhere = waitsKnown ? Math.max(0, waiting.total - onRows) : 0;

  // said once, for assistive technology, when the watched run ends
  const [said, setSaid] = useState('');
  const before = useRef(status);
  useEffect(() => {
    const c = stream.counts;
    if (before.current !== status && stream.ended && stream.run) setSaid(`Run ${stream.run.runId} of ${stream.run.sourceId} is ${status}: written ${c.promoted}, rejected ${c.rejected}, protected ${c.protected ?? 0}.`);
    before.current = status;
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  const down = sources.isError ? errorText(sources.error) : null;
  const progress = b ? batchProgress(b) : null;
  const dots = batchForce ? '…' : '';

  return (
    <>
      <ScreenHeader title="Pipeline" tools={batchLive
        ? <>
            <span className="pl-batch"><StatusDot state="live" label="a batch is running" />batch <b>{b!.domain ?? 'all'}</b>{b!.force ? ' · forced' : ''} · <b>{progress!.done} / {progress!.total}</b>{b!.current ? <> · {b!.current.sourceId}</> : null}{b!.skipped.length ? <> · skipped {b!.skipped.length}</> : null}</span>
            <Button size="sm" variant="danger" onClick={() => open({ kind: 'stop' })} disabled={cancelAll.isPending || asked?.kind === 'stop'} title="Opens the statement of what stopping does: only the remaining queue is cleared, the current run finishes. Nothing is sent yet"><IcStop size={11} />Stop…</Button>
          </>
        : <>
            {b && <span className="pl-batch" title={[`batch ${b.batchId} · started ${fmtDT(b.startedAt)}${b.finishedAt ? ` · finished ${fmtTime(b.finishedAt)}` : ''}`, ...b.skipped.map((x) => `skipped ${x.sourceId}: ${x.reason}`)].join('\n')}>last batch <b>{b.domain ?? 'all'}</b>{b.force ? ' · forced' : ''} · {b.status === 'cancelled' ? 'stopped · ' : ''}{batchOutcome(b).map((x) => `${x.label} ${x.n}`).join(' · ')}</span>}
            <Checkbox checked={batchForce} onChange={(v) => { setBatchForce(v); if (!v && asked?.kind === 'force-batch') setAsked(null); }} title="Re-extract units even when unchanged: with this ticked, a run button opens the statement of what a forced run does before anything is sent">force</Checkbox>
            {parts.map((d) => (
              <Button key={d} size="sm" onClick={() => runBatch(d)} disabled={runAll.isPending || !!down} title={`Run only the ${d} partition's sources, one after the other`}><IcPlay size={11} />{d}{dots}</Button>
            ))}
            <Button size="sm" variant="primary" onClick={() => runBatch(undefined)} disabled={runAll.isPending || !!down || all.length === 0} title="Run every source, one after the other, in the order they are defined (also those of a partition switched off in the rail)"><IcPlay size={11} />Run all{dots}</Button>
          </>}>
        Sources cross one gate. The method decides the grade; ingest never writes VERIFIED.
      </ScreenHeader>

      {asked?.kind === 'force-batch' && <AskStep ask={forceAsk(asked.domain ? `the ${asked.domain} partition` : 'every source', asked.domain ?? 'all')} busy={runAll.isPending} onConfirm={() => confirmForceBatch(asked.domain)} onCancel={close} />}
      {asked?.kind === 'stop' && b && <AskStep ask={stopAsk(b.queued.length)} busy={cancelAll.isPending} onConfirm={confirmStop} onCancel={close} />}

      {down && sources.data && <Notice label="Server not answering">{down}. The rows show what it last sent, at {fmtTime(new Date(sources.dataUpdatedAt).toISOString())}.</Notice>}

      {!sources.data ? (
        <SourceBlank>
          {down ? (
            <>
              <h2 className="pl-blank-t is-failed"><StatusDot state="err" />The server did not answer</h2>
              <p className="pl-why">{down}</p>
              <p>Everything on this screen is read from the ActionGate server, through the Studio's <span className="code">/api</span> proxy. Start the server and the sources appear here by themselves:</p>
              <pre className="well">npm run studio:server</pre>
            </>
          ) : <Loading>Asking the server for its sources</Loading>}
        </SourceBlank>
      ) : all.length === 0 ? (
        <SourceBlank>
          <h2 className="pl-blank-t">No sources configured</h2>
          <p>A source is a directory the server reads into a partition of the knowledge base. Every draft it yields crosses the gate before it is written.</p>
          <ol className="pl-steps">
            <li>Copy the example, whose two roots exist in the repository:<pre className="well">cp apps/server/actiongate.sources.example.json apps/server/actiongate.sources.json</pre></li>
            <li>Point each <span className="code">root</span> at a directory to read, and give each source its <span className="code">domain</span> (the partition), <span className="code">tier</span> and <span className="code">ns</span>.</li>
            <li>Nothing to restart: the server reads the file again on every request, and the rows appear here.</li>
          </ol>
          <p className="pl-dim">The file can live elsewhere: <span className="code">ACTIONGATE_SOURCES</span> names it. Every field of a source is described in <span className="code">apps/server/README.md</span>, under Configuration.</p>
        </SourceBlank>
      ) : (
        <section className="pl-srcs" aria-label="Sources" data-dense={dense || undefined} data-waits={waiting.total} data-pending={waiting.pending} data-reverify={waiting.reverify}>
          <div className="pl-top">
            {(many || all.length > scoped.length) && (
              <div className="pl-tools">
                {many && (
                  <>
                    <Input type="search" value={text} onChange={setText} placeholder="Search id, partition, tier" title="Every word typed must be in the source's id, partition, namespace or tier" aria-label="Search sources by id, partition, namespace or tier" />
                    <span className="pl-chips" role="group" aria-label="Show the sources that are">
                      {SOURCE_FILTERS.filter((f) => f === 'all' || f === only || tally(f) > 0).map((f) => (
                        <button key={f} type="button" className="chip" aria-pressed={only === f} onClick={() => setOnly(f)}>{f}{f !== 'all' ? <span className="pl-chip-n"> {tally(f)}</span> : null}</button>
                      ))}
                    </span>
                  </>
                )}
                {all.length > scoped.length && <span className="pl-off" title="Switch the partition on in the rail to see its sources">{all.length - scoped.length} more in partitions switched off</span>}
              </div>
            )}
            <SourceHeads><span className="count">{shown.length === scoped.length ? scoped.length : `${shown.length} of ${scoped.length}`}</span></SourceHeads>
          </div>
          {shown.map(({ s, run, live }) => (
            <SourceRow key={s.id} s={s} hue={hues.hue(s.domain)} run={run} live={live} dense={dense}
              watched={!!run && run.runId === watch} forced={!!run && forcedRun(run.runId)} place={batchPlace(b, s.id, last.get(s.id))}
              reasons={run && run.runId === stream.runId && stream.complete ? stream.reasons : undefined}
              busy={start.isPending} starting={start.isPending && start.variables?.id === s.id}
              onRun={() => start.mutate({ id: s.id, force: false })}
              onForce={() => open({ kind: 'force', id: s.id })}
              onWatch={() => { setFilter('all'); pick(s.activeRun && s.activeRun !== 'starting' ? s.activeRun : run?.runId ?? ''); }}
              onShow={run ? (f) => pick(run.runId, f) : undefined}>
              <RowNotes source={s.id} dense={dense} waits={bySource.get(s.id)} visible={visible}
                ask={asked?.kind === 'force' && asked.id === s.id ? <AskStep ask={forceAsk(s.id, s.id)} busy={start.isPending} onConfirm={() => confirmForce(s.id)} onCancel={close} /> : null} />
            </SourceRow>
          ))}
          {elsewhere > 0 && <p className="pl-wait pl-wait-rest" role="note"><StatusDot state="wait" /><span><b>{elsewhere} more {elsewhere === 1 ? 'waits' : 'wait'} for a person</b> on nodes whose source is not a row here (a source that was retired). The Nodes screen lists them.</span><ScreenLink to="nodes" review /></p>}
          {shown.length === 0 && (
            <div className="pl-nomatch">
              {scoped.length === 0
                ? <Empty title="No sources in the partitions switched on">Switch a partition on in the rail to see its sources. Run all still runs every source.</Empty>
                : <Empty title="No source matches" action={<Button size="sm" onClick={() => { setText(''); setOnly('all'); }}>Show all {scoped.length}</Button>}>Nothing among the {scoped.length} sources matches what is typed and chosen above.</Empty>}
            </div>
          )}
        </section>
      )}

      <div className="pl-bottom">
        <EventPanel stream={stream} status={status} filter={filter} onFilter={setFilter} forced={!!watch && forcedRun(watch)} root={stream.run ? rootOf(stream.run.sourceId) : undefined} />
        <RunHistory runs={runs.data} loading={runs.isLoading} error={runs.isError ? errorText(runs.error) : null} selected={watch} onSelect={(id) => pick(id)} forced={forcedRun} rootOf={rootOf} />
      </div>
      <p className="sr" role="status" aria-live="polite">{said}</p>
    </>
  );
}

/** The notice of what waits for a person on one source: how many, of which kind, and the way to the decision. */
export function WaitsNote({ waits }: { waits: SourceWaits; dense?: boolean }) {
  const w = { pending: waits.pending.length, reverify: waits.reverify.length }; const n = w.pending + w.reverify;
  // the way leads to the first node that waits: one to verify again first (it was a fact until its source changed)
  const first = waits.reverify[0] ?? waits.pending[0];
  const ids = [...waits.reverify, ...waits.pending];
  return (
    <div className="pl-wait" role="note" data-waits={n} data-pending={w.pending} data-reverify={w.reverify} title={ids.slice(0, 12).join('\n') + (n > 12 ? `\n… and ${n - 12} more` : '')}>
      <StatusDot state="wait" />
      <p><b>{n.toLocaleString('en-US')} {n === 1 ? 'node waits' : 'nodes wait'} for a person</b>: {waitWords(w)}</p>
      <ScreenLink to="nodes" id={first} review />
    </div>
  );
}

/**
 * What a row says beside its figures: the step a person opened on it (a forced run), what waits for a person on its nodes,
 * and the nodes that may be promoted because their source carries a `status: verified` mark.
 *
 * Those are not waiting: the mark is a declaration anyone who can write the source can make, so the notice is neutral and
 * says "may be promoted — a person reads it first". Inheriting is given node by node: a candidate is ticked only after its
 * whole text was opened and shown here, and only while that text is the one listed (lib/inherit); there is no control that
 * ticks several at once. What is sent is the fingerprint of the text shown: should the node move on after that, the server's
 * `content-changed` refuses it. While the candidates are open the list is not read again (the query is disabled: no polling,
 * and a run that ends marks it out of date without fetching it), so nothing moves under the reader. A candidate that already
 * waits for a person (verify again, pending review) is counted there and not a second time here.
 * On the row, the notices and the decision stand behind the gate (`pl-waits`); the candidates are read under the source
 * (`pl-read`). Renders nothing when there is nothing to say.
 */
function RowNotes({ source, dense, waits, visible, ask }: { source: string; dense: boolean; waits?: SourceWaits; visible: boolean; ask?: ReactNode }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [ticked, setTicked] = useState<Map<string, InheritCandidate>>(new Map());
  const [opened, setOpened] = useState<Map<string, NodeDetail>>(new Map());
  const [shown, setShown] = useState<string | null>(null);
  const cand = useQuery({ queryKey: ['verified-candidates', source], queryFn: () => api.verifiedCandidates(source), enabled: !open, refetchInterval: visible ? 15000 : false });
  const reset = () => { setTicked(new Map()); setOpened(new Map()); setShown(null); setAsking(false); order.current.drop(); };
  const run = useMutation({ meta: { label: 'Inherit verification' }, mutationFn: (items: { id: string; fingerprint: string }[]) => api.inheritVerified(source, items),
    onSettled: () => { reset(); setOpen(false); ['verified-candidates', 'stats', 'nodes', 'graph'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); } });
  // two candidates opened in quick succession: the text of the one asked for last is the one shown, whichever answers first
  const order = useRef(latestOnly());
  const show = useMutation({ meta: { label: 'Open candidate' }, mutationFn: ({ id }: { id: string; ticket: number }) => api.node(id),
    onSuccess: (n, v) => { setOpened((o) => new Map(o).set(n.id, n)); if (order.current.current(v.ticket)) setShown(n.id); } });
  const box = useRef<HTMLDivElement>(null);
  const stepWas = useRef({ open, asking });
  useEffect(() => {
    const same = stepWas.current.open === open && stepWas.current.asking === asking;
    stepWas.current = { open, asking };
    if (!same) (box.current?.querySelector<HTMLElement>('[data-ask]') ?? box.current?.querySelector<HTMLElement>('.pl-may'))?.focus();
  }, [open, asking]);

  const waitN = waits ? waits.pending.length + waits.reverify.length : 0;
  const waitKind = useMemo(() => { const m = new Map<string, WaitKind>(); for (const id of waits?.pending ?? []) m.set(id, 'pending'); for (const id of waits?.reverify ?? []) m.set(id, 'reverify'); return m; }, [waits]);
  const list = cand.data?.candidates ?? [];
  // a candidate that already waits for a person is counted in the notice above, and not again here
  const twice = list.filter((c) => waitKind.has(c.id));
  const sectionsTwice = twice.filter((c) => c.type === 'section').length;
  const docs = Math.max(0, (cand.data?.docs ?? 0) - (twice.length - sectionsTwice)); const sections = Math.max(0, (cand.data?.sections ?? 0) - sectionsTwice);
  const has = !!cand.data && cand.data.total > 0;
  if (!ask && !waitN && !has && !run.data) return null;
  const items = inheritItems(ticked.values(), opened);
  const toggle = (c: InheritCandidate) => { setAsking(false); setTicked((t) => { const n = new Map(t); if (n.has(c.id)) n.delete(c.id); else n.set(c.id, c); return n; }); };
  const one = docs === 1; const may = docs + sections;
  const step = inheritAsk(source, items.map((c) => c.id), list.length);
  const done = run.data
    ? <span className="pl-done" title={run.data.skipped.map((x) => `${x.id}: ${x.reason}`).join('\n')}>
        <span className="seal seal-sm" title="The server's operator and the server's time"><Icon name="check" size={11} />Verified<span className="mono">{run.data.by}</span>{run.data.at ? <span className="mono">{fmtDT(run.data.at)}</span> : null}</span>
        {run.data.promoted} promoted{run.data.skipped.length ? <span className="pl-skipped"> · skipped {run.data.skipped.length}: {run.data.skipped.map((x) => x.reason.split(':')[0]).join(', ')}</span> : null}
      </span>
    : null;
  return (
    <>
      <div className="pl-waits" ref={box}>
        {ask}
        {waits && waitN > 0 ? <WaitsNote waits={waits} dense={dense} /> : null}
        {has ? (
          <div className={open ? 'pl-may is-open' : 'pl-may'} role="note" tabIndex={-1} data-may={may}>
            {may > 0
              ? (dense
                ? <p><b>{docs} {one ? 'node' : 'nodes'}</b> marked <span className="mono">status: verified</span> may be promoted</p>
                : <p><b>{docs} {one ? 'node' : 'nodes'}</b> whose source carries a <span className="mono">status: verified</span> mark may be promoted — a person reads {one ? 'it' : 'them'} first{sections ? <span className="pl-dim"> · {sections} {sections === 1 ? 'section' : 'sections'} with {one ? 'it' : 'them'}</span> : null}.{twice.length ? <span className="pl-dim"> {twice.length} more {twice.length === 1 ? 'is' : 'are'} counted above: {twice.length === 1 ? 'it waits' : 'they wait'} for a person.</span> : null}</p>)
              : <p>The {twice.length === 1 ? 'node' : `${twice.length} nodes`} above {twice.length === 1 ? 'carries' : 'carry'} a <span className="mono">status: verified</span> mark at {twice.length === 1 ? 'its' : 'their'} source, and may be promoted here too — a person reads {twice.length === 1 ? 'it' : 'them'} first.</p>}
            <Button size="sm" aria-expanded={open} onClick={() => { setOpen(!open); reset(); }} title={open ? 'Closes the candidates; nothing was sent' : 'Opens the candidates under the source, to read each one. Nothing is sent yet'}>{open ? 'Cancel' : docs + sections === 1 || (may === 0 && twice.length === 1) ? 'Read it' : 'Read them'}</Button>
            {open && !asking && (
              <div className="pl-decide">
                <p>Open each candidate to read its whole text; a candidate can be ticked only after it was opened.</p>
                <Button size="sm" variant="review" disabled={run.isPending || items.length === 0} onClick={() => setAsking(true)} title="Opens the statement of what will be promoted. Nothing is sent yet">Promote the ticked ({items.length})…</Button>
              </div>
            )}
            {open && asking && items.length > 0 && (
              <AskStep ask={step} busy={run.isPending} onConfirm={() => { if (!run.isPending) run.mutate(items); }} onCancel={() => setAsking(false)}>
                <ul className="pl-ask-ids">{step.ids.map((id) => <li key={id}><MidEllipsis text={id} /></li>)}{step.more ? <li className="pl-dim">… and {step.more} more ticked in the list</li> : null}</ul>
              </AskStep>
            )}
          </div>
        ) : null}
        {done ? <div className="pl-may is-done" role="status">{done}</div> : null}
      </div>
      {open && has && (
        <div className="pl-read" aria-label={`Candidates of ${source}`}>
          {list.map((c) => (
            <CandidateRow key={c.id} c={c} state={tickState(c, opened)} ticked={ticked.has(c.id)} body={shown === c.id ? opened.get(c.id)?.body : undefined} waits={waitKind.get(c.id)}
              onOpen={() => { if (shown === c.id) { order.current.drop(); setShown(null); } else show.mutate({ id: c.id, ticket: order.current.ask() }); }} onToggle={() => toggle(c)} />
          ))}
          {cand.data!.truncated && <div className="pl-read-more">Showing the first {list.length} of {cand.data!.total}; promote these, then read the rest.</div>}
        </div>
      )}
    </>
  );
}

/** One candidate: its tick is disabled until its body was opened (and while the body opened is not the one listed). */
export function CandidateRow({ c, state, ticked, body, waits, onOpen, onToggle }: {
  c: InheritCandidate; state: TickState; ticked: boolean; body?: string; /** it already waits for a person, as this */ waits?: WaitKind; onOpen: () => void; onToggle: () => void;
}) {
  const hint = state === 'unopened' ? 'Open the candidate to read its whole text before ticking it' : state === 'changed' ? 'The text changed after the list was loaded: cancel and read the candidates again' : undefined;
  return (
    <div data-candidate={c.id} className="pl-cand">
      <div className="pl-cand-h">
        <input type="checkbox" className="chk-box" aria-label={`tick ${c.id}`} title={hint} disabled={state !== 'ready'} checked={ticked && state === 'ready'} onChange={onToggle} />
        <span className="pl-cand-t"><MidEllipsis className="mono pl-cand-id" text={c.id} /> <span className="pl-dim">{c.type}</span> — {c.title}{waits ? <> <Tag tone="person" title="This node waits for a person: it is counted in the notice above">{WAIT_LABEL[waits]}</Tag></> : null}{c.excerpt ? <span className="pl-cand-x">{c.excerpt}</span> : null}
          {state === 'changed' ? <span className="pl-cand-chg">changed after the list was loaded — cancel and read the candidates again</span> : null}</span>
        <Button size="sm" variant="ghost" aria-expanded={body !== undefined} onClick={onOpen}>{body !== undefined ? 'Hide' : 'Open'}</Button>
      </div>
      {body !== undefined && <pre className="well pl-cand-body" tabIndex={0}>{body}</pre>}
    </div>
  );
}
