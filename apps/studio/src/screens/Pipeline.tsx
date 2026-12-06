/**
 * Pipeline (control room) — sources → run → live events → counters → history.
 *  - Jobs run in the server's job manager; this screen watches them via SSE replay + live. Leaving the screen does not interrupt them.
 *  - On enter/refresh, a running job is watched automatically.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Batch, type Counts, type IngestEvent, type InheritCandidate, type NodeDetail, type Run } from '../lib/api';
import { inheritItems, tickState, type TickState } from '../lib/inherit';
import { useDomains } from '../lib/domains';
import { Btn, Empty, fmtDT, fmtTime, Grade, IcEye, IcPlay, IcRotate, IcStop, Panel, Stat } from '../components/ui';
import { go } from '../lib/route';
import { confirmThen, forceMessage, inheritMessage, stopBatchMessage } from '../lib/confirm';
import { REJECT_LABEL, rejectClass, runTone, type RunStatus } from '../lib/ingest';

const EMPTY: Counts = { captured: 0, unchanged: 0, extracted: 0, promoted: 0, rejected: 0, protected: 0, stale: 0, failed: 0 };
type Filter = 'all' | 'node' | 'reject' | 'protected' | 'stale' | 'unit';

export function Pipeline() {
  const qc = useQueryClient();
  const dom = useDomains();
  const sources = useQuery({ queryKey: ['sources'], queryFn: api.sources, refetchInterval: 5000 });
  const runs = useQuery({ queryKey: ['runs'], queryFn: api.runs, refetchInterval: 5000 });
  const [watch, setWatch] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts>(EMPTY);
  const [log, setLog] = useState<IngestEvent[]>([]);
  const [status, setStatus] = useState<'idle' | 'live' | Exclude<RunStatus, 'running'>>('idle');
  const [filter, setFilter] = useState<Filter>('all');
  const stop = useRef<() => void>(() => {});
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const start = useMutation({
    meta: { label: 'Run source' },
    mutationFn: ({ id, force }: { id: string; force: boolean }) => api.startRun(id, force),
    onSuccess: (run) => { setWatch(run.runId); qc.invalidateQueries({ queryKey: ['runs'] }); qc.invalidateQueries({ queryKey: ['sources'] }); },
  });

  // batch run — the server walks the sources as a sequential queue. While running, poll status every 2s and auto-watch the current run.
  const batch = useQuery({ queryKey: ['batch'], queryFn: api.batch, refetchInterval: (q) => (q.state.data?.status === 'running' ? 2000 : 10000) });
  const b: Batch | null | undefined = batch.data;
  const batchLive = b?.status === 'running';
  const [batchForce, setBatchForce] = useState(false);
  const runAll = useMutation({
    meta: { label: 'Run batch' },
    mutationFn: (domain?: string) => api.runAll(domain, batchForce),
    onSuccess: () => { ['batch', 'runs', 'sources'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const cancelAll = useMutation({ meta: { label: 'Stop batch' }, mutationFn: api.cancelBatch, onSuccess: () => qc.invalidateQueries({ queryKey: ['batch'] }) });
  useEffect(() => { if (b?.current && b.current.runId !== watch) setWatch(b.current.runId); }, [b?.current?.runId]); // eslint-disable-line react-hooks/exhaustive-deps

  // on enter (or refresh), auto-watch a running job — the log is restored from the SSE ring-buffer replay
  useEffect(() => {
    if (watch) return;
    const active = sources.data?.find((s) => s.activeRun)?.activeRun;
    if (active) setWatch(active);
  }, [sources.data, watch]);

  useEffect(() => {
    stop.current();
    if (!watch) return;
    setLog([]); setCounts(EMPTY); setStatus('live');
    stop.current = api.events(watch, (e) => {
      setLog((l) => (l.length > 600 ? [...l.slice(-500), e] : [...l, e]));
      if (e.type === 'run-start') setCounts(e.run.counts);
      else if (e.type === 'run-end') { setCounts(e.run.counts); setStatus(e.run.status === 'failed' || e.run.status === 'cancelled' ? e.run.status : 'done'); }
      else setCounts((c) => ({ ...c,
        captured: e.type === 'unit' ? c.captured + 1 : c.captured,
        unchanged: e.type === 'unit' && e.status === 'unchanged' ? c.unchanged + 1 : c.unchanged,
        failed: e.type === 'unit' && e.status === 'failed' ? c.failed + 1 : c.failed,
        extracted: e.type === 'unit' ? c.extracted + (e.drafts || 0) : c.extracted,
        promoted: e.type === 'node' ? c.promoted + 1 : c.promoted,
        rejected: e.type === 'reject' ? c.rejected + 1 : c.rejected,
        protected: e.type === 'protected' ? (c.protected ?? 0) + 1 : c.protected,
        stale: e.type === 'stale' ? c.stale + 1 : c.stale }));
    }, () => { setStatus((s) => (s === 'live' ? 'done' : s)); ['runs', 'stats', 'sources', 'graph', 'nodes'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); });
    return () => stop.current();
  }, [watch]);

  // auto-scroll the log (stops when the user scrolls up)
  useEffect(() => { const el = logRef.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [log]);
  const onScroll = useCallback(() => { const el = logRef.current; if (!el) return; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }, []);

  const shown = useMemo(() => (filter === 'all' ? log : log.filter((e) => e.type === filter)), [log, filter]);
  const watchRun: Run | undefined = runs.data?.find((r) => r.runId === watch);
  const lastRunOf = (id: string) => runs.data?.find((r) => r.sourceId === id);

  return (
    <>
      <div className="flex items-center gap-3 shrink-0 flex-wrap">
        <h1 className="text-[15px] font-semibold tracking-tight">Knowledge pipeline</h1>
        <span className="text-[11px] text-muted">capture → extract → gate → promote · the method determines the grade · VERIFIED is human-only</span>
        <span className="ml-auto flex items-center gap-1.5">
          {batchLive
            ? <>
                <span className="live-dot shrink-0" />
                <span className="text-[11px] text-amber mono whitespace-nowrap">batch {b!.domain ?? 'all'} · {b!.done.length}/{b!.done.length + b!.queued.length + (b!.current ? 1 : 0)}{b!.current ? ` · ${b!.current.sourceId}` : ''}</span>
                <Btn size="sm" tone="danger" onClick={() => confirmThen(stopBatchMessage(b!.queued.length), () => cancelAll.mutate())} disabled={cancelAll.isPending} title="Clears only the remaining queue; the current run finishes (asks first)"><IcStop />Stop</Btn>
              </>
            : <>
                {b && b.status !== 'running' && <span className="text-[11px] text-muted mono whitespace-nowrap" title={b.skipped.map((x) => `${x.sourceId}: ${x.reason}`).join('\n')}>last batch {b.domain ?? 'all'} · {b.status} · ✓{b.done.filter((d) => d.status === 'done').length} ✕{b.done.filter((d) => d.status === 'failed').length}{b.done.some((d) => d.status === 'cancelled') ? ` ⊘${b.done.filter((d) => d.status === 'cancelled').length}` : ''}{b.skipped.length ? ` ·skip ${b.skipped.length}` : ''}</span>}
                <label className="flex items-center gap-1 text-[11px] text-muted cursor-pointer select-none" title="Re-extract units even when unchanged">
                  <input type="checkbox" checked={batchForce} onChange={(e) => setBatchForce(e.target.checked)} /> force
                </label>
                {dom.all.map((d) => (
                  <Btn key={d} size="sm" onClick={() => (batchForce ? confirmThen(forceMessage(`the ${d} partition`), () => runAll.mutate(d)) : runAll.mutate(d))} disabled={runAll.isPending} title={`Run only the ${d} partition's sources, sequentially`}><IcPlay />{d}</Btn>
                ))}
                <Btn size="sm" tone="primary" onClick={() => (batchForce ? confirmThen(forceMessage('every source'), () => runAll.mutate(undefined)) : runAll.mutate(undefined))} disabled={runAll.isPending} title="Run all sources sequentially in definition order"><IcPlay />Run all</Btn>
              </>}
        </span>
      </div>

      {/* Sources — only those of the active partitions (shell toggles) */}
      <div className="grid gap-3 shrink-0" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        {sources.data?.filter((s) => dom.all.length === 0 || dom.active.includes(s.domain)).map((s) => {
          const last = lastRunOf(s.id);
          const live = !!s.activeRun;
          return (
            <div key={s.id} className={`rounded-lg border bg-bg1 p-3 space-y-2 ${live ? 'border-amber/60' : 'border-line'}`}>
              <div className="flex items-center gap-2 min-w-0">
                {live && <span className="live-dot shrink-0" />}
                <span className="font-medium mono whitespace-nowrap">{s.id}</span>
                <span className="shrink-0 text-[10px] mono text-muted border border-line rounded-sm px-1 leading-4">{s.domain}</span>
                {s.ondemand && <span className="shrink-0 text-[10px] mono text-amber border border-amber/50 rounded-sm px-1 leading-4" title="On demand only (costly) — excluded from Run all">on-demand</span>}
                <span className="text-[11px] text-muted mono truncate min-w-0">{s.tier} · ns={s.ns}</span>
                <span className="ml-auto text-[11px] text-muted mono shrink-0 whitespace-nowrap">{s.unitCount ?? '?'} units</span>
              </div>
              <div className="text-[11px] text-dim truncate" title={s.root}>{s.note || s.root}</div>
              <Inherit source={s.id} />
              <div className="flex items-center gap-2 text-[11px] text-muted min-w-0">
                {last
                  ? <span className="flex items-center gap-1 whitespace-nowrap min-w-0"><span className="truncate min-w-0">last <span className="mono text-ink">{fmtDT(last.startedAt)}</span> · <span className={runTone(last.status)}>{last.status}</span></span> · <span className="mono shrink-0" title={`promoted ${last.counts.promoted} · unchanged ${last.counts.unchanged} · rejected ${last.counts.rejected}${last.counts.protected ? ` · protected ${last.counts.protected}` : ''}`}>+{last.counts.promoted} ={last.counts.unchanged} ✕{last.counts.rejected}</span></span>
                  : <span className="text-dim whitespace-nowrap">no runs yet</span>}
                <span className="ml-auto flex gap-1.5 shrink-0">
                  {live
                    ? <Btn size="sm" tone="primary" onClick={() => setWatch(s.activeRun)} title="Watch progress"><IcEye />Watch</Btn>
                    : <>
                        <Btn size="sm" tone="primary" disabled={start.isPending} onClick={() => start.mutate({ id: s.id, force: false })} title="Run"><IcPlay /></Btn>
                        <Btn size="sm" disabled={start.isPending} onClick={() => confirmThen(forceMessage(s.id), () => start.mutate({ id: s.id, force: true }))} title="Force reprocess — re-extract even if the fingerprint is unchanged"><IcRotate /></Btn>
                      </>}
                </span>
              </div>
            </div>
          );
        })}
        {sources.data?.length === 0 && <div className="text-dim text-[12px]">No sources registered — apps/server/actiongate.sources.json</div>}
      </div>

      {/* Counters */}
      <div className="grid grid-cols-4 xl:grid-cols-8 gap-2 shrink-0">
        <Stat label="captured" value={counts.captured} live={status === 'live'} />
        <Stat label="unchanged" value={counts.unchanged} />
        <Stat label="extracted" value={counts.extracted} />
        <Stat label="promoted" value={counts.promoted} tone={counts.promoted ? 'var(--color-green)' : undefined} />
        <Stat label="rejected" value={counts.rejected} tone={counts.rejected ? 'var(--color-red)' : undefined} />
        <Stat label="protected (VERIFIED)" value={counts.protected ?? 0} />
        <Stat label="stale" value={counts.stale} tone={counts.stale ? 'var(--color-stale)' : undefined} />
        <Stat label="failed" value={counts.failed} tone={counts.failed ? 'var(--color-red)' : undefined} />
      </div>

      {/* Live + history */}
      <div className="grid grid-cols-[3fr_2fr] gap-3 flex-1 min-h-0">
        <Panel pad={false}
          title={<span className="flex items-center gap-2">{status === 'live' && <span className="live-dot" />}Live events{watch && <span className="mono text-[11px] text-muted">{watch}{watchRun && <> · {watchRun.sourceId}</>}</span>}</span>}
          right={<>
            {(['all', 'node', 'reject', 'protected', 'stale', 'unit'] as Filter[]).map((f) => (
              <button key={f} onClick={() => setFilter(f)} className={`mono text-[10px] px-1.5 h-5 rounded-sm border ${filter === f ? 'border-amber/60 text-amber' : 'border-transparent text-dim hover:text-ink'}`}>{f}</button>
            ))}
            <span className={`mono text-[10px] ${status === 'idle' ? 'text-dim' : runTone(status === 'live' ? 'running' : status)}`}>{status}</span>
          </>}>
          <div ref={logRef} onScroll={onScroll} className="h-full overflow-auto p-2 mono text-[11px] leading-[18px]">
            {shown.length === 0 && <Empty>{watch ? 'Waiting for events…' : 'Run a source or click [view] in the history'}</Empty>}
            {shown.map((e, i) => <Line key={i} e={e} />)}
          </div>
        </Panel>
        <Panel pad={false} title="Run history" right={<span className="mono text-[10px] text-dim">{runs.data?.length ?? 0}</span>}>
          <div className="h-full overflow-auto text-[11px]">
            <table className="w-full mono">
              <thead className="sticky top-0 bg-bg1 text-dim text-[10px]"><tr><th className="text-left px-3 py-1.5 font-normal">status</th><th className="text-left font-normal">source</th><th className="text-left font-normal">started</th><th className="text-right font-normal">+</th><th className="text-right font-normal">=</th><th className="text-right font-normal">✕</th><th className="text-right font-normal">~</th><th /></tr></thead>
              <tbody>
                {runs.data?.map((r) => (
                  <tr key={r.runId} className={`border-t border-line/60 ${r.runId === watch ? 'bg-bg2' : 'hover:bg-bg2/60'}`}>
                    <td className={`px-3 py-1.5 ${runTone(r.status)}`}>{r.status}</td>
                    <td className="truncate max-w-[110px]">{r.sourceId}</td>
                    <td className="text-muted">{fmtDT(r.startedAt)}</td>
                    <td className="text-right text-green">{r.counts.promoted}</td>
                    <td className="text-right text-muted">{r.counts.unchanged}</td>
                    <td className="text-right text-red">{r.counts.rejected}</td>
                    <td className="text-right text-stale">{r.counts.stale}</td>
                    <td className="text-right pr-2"><button onClick={() => setWatch(r.runId)} className="text-dim hover:text-amber">view</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {runs.data?.length === 0 && <Empty>No runs yet</Empty>}
          </div>
        </Panel>
      </div>
    </>
  );
}

/** Inherit verification for nodes whose source carries a `status: verified` mark — only on click, and node by node: a candidate is
 *  ticked only after its whole body was opened and shown here, and only while that body is the one listed (lib/inherit). There is
 *  no control that ticks several candidates at once. What is sent is the fingerprint of the body shown: should the node move on
 *  after that, the server's `content-changed` refuses it instead of a newer body being promoted unseen. The list does not refresh
 *  while it is open. Renders nothing when there are no candidates. */
function Inherit({ source }: { source: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<Map<string, InheritCandidate>>(new Map());
  const [opened, setOpened] = useState<Map<string, NodeDetail>>(new Map());
  const [shown, setShown] = useState<string | null>(null);
  const cand = useQuery({ queryKey: ['verified-candidates', source], queryFn: () => api.verifiedCandidates(source), refetchInterval: open ? false : 15000 });
  const reset = () => { setTicked(new Map()); setOpened(new Map()); setShown(null); };
  const run = useMutation({ meta: { label: 'Inherit verification' }, mutationFn: (items: { id: string; fingerprint: string }[]) => api.inheritVerified(source, items),
    onSettled: () => { reset(); ['verified-candidates', 'stats', 'nodes', 'graph'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); } });
  const show = useMutation({ meta: { label: 'Open candidate' }, mutationFn: (id: string) => api.node(id),
    onSuccess: (n) => { setOpened((o) => new Map(o).set(n.id, n)); setShown(n.id); } });
  if (!cand.data || cand.data.total === 0) return null;
  const list = cand.data.candidates;
  const items = inheritItems(ticked.values(), opened);
  const toggle = (c: InheritCandidate) => setTicked((t) => { const n = new Map(t); if (n.has(c.id)) n.delete(c.id); else n.set(c.id, c); return n; });
  return (
    <div className="text-[11px] text-muted rounded-md border border-green/40 bg-green/5 px-2 py-1">
      <div className="flex items-center gap-2">
        <span>Nodes whose source carries a <span className="mono">status: verified</span> mark <span className="mono text-green">{cand.data.docs}</span> (sections {cand.data.sections})</span>
        <span className="ml-auto"><Btn size="sm" tone="ghost" onClick={() => { setOpen(!open); reset(); }}>{open ? 'Close list' : 'Review candidates'}</Btn></span>
        {run.data && <span className="text-green mono" title={run.data.skipped.map((x) => `${x.id}: ${x.reason}`).join('\n')}>+{run.data.promoted}{run.data.skipped.length ? <span className="text-amber"> · skipped {run.data.skipped.length}</span> : null}</span>}
      </div>
      {open && (
        <div className="mt-1">
          <div className="text-dim">Open each candidate to read its whole text; a candidate can be ticked only after it was opened.</div>
          <div className="max-h-64 overflow-auto border-t border-line/60">
            {list.map((c) => (
              <CandidateRow key={c.id} c={c} state={tickState(c, opened)} ticked={ticked.has(c.id)} body={shown === c.id ? opened.get(c.id)?.body : undefined}
                onOpen={() => (shown === c.id ? setShown(null) : show.mutate(c.id))} onToggle={() => toggle(c)} />
            ))}
            {cand.data.truncated && <div className="text-amber">Showing the first {list.length} of {cand.data.total}; promote these, then review the rest.</div>}
          </div>
          <div className="flex items-center gap-2 mt-1">
            <span className="ml-auto"><Btn size="sm" tone="verify" disabled={run.isPending || items.length === 0} onClick={() => { if (confirm(inheritMessage(source, items.map((c) => c.id), list.length))) run.mutate(items); }}>Inherit verification ({items.length})</Btn></span>
          </div>
        </div>
      )}
    </div>
  );
}

/** One candidate: its tick is disabled until its body was opened (and while the body opened is not the one listed). */
export function CandidateRow({ c, state, ticked, body, onOpen, onToggle }: { c: InheritCandidate; state: TickState; ticked: boolean; body?: string; onOpen: () => void; onToggle: () => void }) {
  const hint = state === 'unopened' ? 'Open the candidate to read its whole text before ticking it' : state === 'changed' ? 'The text changed after the list was loaded: close and reopen the list' : undefined;
  return (
    <div data-candidate={c.id} className="py-0.5">
      <div className="flex items-start gap-2">
        <input type="checkbox" aria-label={`tick ${c.id}`} title={hint} disabled={state !== 'ready'} checked={ticked && state === 'ready'} onChange={onToggle} />
        <span className="min-w-0 flex-1"><span className="mono text-ink">{c.id}</span> <span className="text-dim">{c.type}</span> — {c.title}{c.excerpt ? <span className="block text-dim truncate">{c.excerpt}</span> : null}
          {state === 'changed' ? <span className="block text-amber">changed after the list was loaded — close and reopen the list</span> : null}</span>
        <Btn size="sm" tone="ghost" onClick={onOpen}>{body !== undefined ? 'Hide' : 'Open'}</Btn>
      </div>
      {body !== undefined && <pre className="ml-6 mt-0.5 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line/60 bg-bg2 p-1 text-ink">{body}</pre>}
    </div>
  );
}

export function Line({ e }: { e: IngestEvent }) {
  switch (e.type) {
    case 'run-start': return <div className="text-amber rise">▶ run {e.run.runId} · {e.run.sourceId} · {fmtTime(e.run.startedAt)}</div>;
    case 'run-end': return <div className={`rise ${runTone(e.run.status)}`}>■ {e.run.status}{e.run.status === 'cancelled' ? ' (stopped before every unit was processed)' : ''} · promoted {e.run.counts.promoted} · rejected {e.run.counts.rejected} · protected {e.run.counts.protected ?? 0} · unchanged {e.run.counts.unchanged} · stale {e.run.counts.stale}</div>;
    case 'unit': return <div className={`rise ${e.status === 'failed' ? 'text-red' : e.status === 'unchanged' ? 'text-dim' : 'text-muted'}`}>{e.status === 'unchanged' ? '=' : e.status === 'failed' ? '!' : '·'} {e.unitKey}{e.drafts ? <span className="text-dim"> → {e.drafts}</span> : null}{e.error ? <span> — {e.error}</span> : null}</div>;
    case 'node': return <div className="rise flex items-center gap-1.5"><span className="text-green">{e.created ? '+' : '↻'}</span><button onClick={() => go('nodes', e.id)} className="hover:underline text-ink">{e.id}</button><Grade g={e.grade} small /></div>;
    case 'reject': { const k = rejectClass(e.reasons); return <div data-reject={k} className={`rise ${k === 'conflict' ? 'text-amber' : 'text-red'}`}>{k === 'conflict' ? '⚠' : '✕'} {e.id} — {e.reasons.join(', ')}{k !== 'refused' ? <span className="text-dim"> · {REJECT_LABEL[k]}</span> : null}</div>; }
    case 'protected': return <div className="text-muted">= {e.id} — VERIFIED protected (same content, existing node kept)</div>;
    case 'stale': return <div className="text-stale rise">~ {e.id} (source gone)</div>;
  }
}
