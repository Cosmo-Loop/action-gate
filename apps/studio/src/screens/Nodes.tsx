/**
 * Nodes — browse the knowledge base, read one node, and decide about it. This is the only place a node becomes VERIFIED.
 *  · The black band is the rule of the screen: the method that produced a node decides its grade, ingest never writes
 *    VERIFIED, and only a person crosses the last step. Its four cells are the grade filter.
 *  · The list is windowed (components/VirtualList.tsx) and asks the server for one step of rows at a time, so it stays usable
 *    with tens of thousands of nodes. What waits for a person (pending review, verify again: lib/review.ts) is ringed in
 *    orange, here as in the rail, the graph and the pipeline.
 *  · The detail is the node as a reader (components/NodeReader.tsx) with the decision card under it
 *    (components/DecisionCard.tsx): what a promotion, a rejection or a withdrawal does is stated before it is sent.
 * Deep link: #/nodes/<id>
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type NodeSummary, type Stats } from '../lib/api';
import { domainQ, useDomains } from '../lib/domains';
import { errorText } from '../lib/errors';
import { usePartitionHues } from '../lib/partitions';
import { go, hashFor, useRoute } from '../lib/route';
import { useNarrow } from '../lib/useNarrow';
import { NO_FILTER, PAGE, QUEUE_HELP, QUEUE_LABEL, WAITS, WAIT_LABEL, activeFilters, emptyReason, knownTotal, mergePages, nodeRequests, promoteRequest, purgePlan, queueCount, rowWaits, stillOffered, withdrawRequest,
  type NodeFilter, type Queue, type WaitKind } from '../lib/review';
import { useWaiting } from '../lib/useWaiting';
import { Button, Empty, GRADE_HOW, GradeGlyph, Icon, Input, Loading, Need, Panel, PartitionChip, ScreenHeader, Select, Skeleton, Tag } from '../components';
import { DecisionCard } from '../components/DecisionCard';
import { MidEllipsis } from '../components/MidEllipsis';
import { NodeReader, ReaderLinks } from '../components/NodeReader';
import { VirtualList } from '../components/VirtualList';

const QUEUES: Queue[] = ['all', 'pending', 'reverify', 'rejected', 'stale'];
const METHOD_GRADES = ['DICTIONARY', 'INFERRED', 'DRAFT'] as const;
/** The method that produces each grade (the core's GRADE_OF_METHOD, read the other way; `human` is the promotion, not an ingest path). */
const METHOD_OF: Record<string, string> = { DICTIONARY: 'deterministic', INFERRED: 'observed', DRAFT: 'llm', VERIFIED: 'human' };
const ROW = 48;
const ROW_NARROW = 70;
const fmtN = (n: number) => n.toLocaleString('en-US');

/** The gate of this screen, drawn once: the method decides the grade; VERIFIED is behind a person. The cells filter the list. */
export function GradeGate({ stats, grade, onGrade }: { stats?: Pick<Stats, 'byGrade'>; grade: string; onGrade: (g: string) => void }) {
  const cell = (g: string) => {
    const n = stats?.byGrade ? stats.byGrade[g] ?? 0 : null;
    return (
      <button key={g} type="button" className={g === 'VERIFIED' ? 'gcell is-verified' : 'gcell'} aria-pressed={grade === g} onClick={() => onGrade(grade === g ? '' : g)}
        title={`${g}: ${GRADE_HOW[g]}. ${grade === g ? 'Showing this grade only: click to show every grade' : 'Click to show this grade only'}`}>
        <span className={n === 0 ? 'gcell-n mono is-zero' : 'gcell-n mono'}>{n === null ? '–' : fmtN(n)}</span>
        <span className="gcell-g"><GradeGlyph grade={g} title={g} />{g}</span>
        <span className="gcell-how"><span className="sr">method </span>{METHOD_OF[g]}</span>
      </button>
    );
  };
  return (
    <section className="gband" aria-label="Grades. The method decides the grade; only a person makes a node VERIFIED">
      <div className="gband-h">
        <h2 className="gband-t"><span>The method <b>decides</b></span><span>the grade</span></h2>
        <p className="gband-c">ingest never writes VERIFIED</p>
      </div>
      <div className="gband-cells" role="group" aria-label="Filter by grade">
        {METHOD_GRADES.map(cell)}
        <span className="gband-person"><span>only a person</span><i aria-hidden="true" /></span>
        {cell('VERIFIED')}
      </div>
    </section>
  );
}

/** One row of the list: grade mark (ringed when it waits for a person), id, title, type and tier, source, partition. */
export function NodeRow({ n, hue, waits }: { n: NodeSummary; hue: string; /** how it waits for a person, if it does */ waits: WaitKind | null }) {
  const how = waits ? `${WAITS}: ${WAIT_LABEL[waits]}` : '';
  return (
    <>
      <span className={waits ? 'nrow-g is-wait' : 'nrow-g'} title={waits ? `${how[0].toUpperCase()}${how.slice(1)}` : undefined}><GradeGlyph grade={n.grade} />{waits && <span className="sr"> {how}</span>}</span>
      <span className="nrow-main">
        <MidEllipsis className="nrow-id mono" text={n.id} />
        <MidEllipsis className="nrow-t" kind="title" text={n.title} />
      </span>
      <span className="nrow-meta">
        <span>{n.type} · {n.tier || 'no tier'}</span>
        <span className="nrow-src"><span className="sw" style={{ background: hue }} />{n.domain}<span className="mono" title={`Source ${n.source} · ${n.links} link${n.links === 1 ? '' : 's'}`}> · {n.source}</span></span>
      </span>
      {(n.rejected || n.stale) && (
        <span className="nrow-end">
          {n.rejected && <Tag dashed title="A person rejected this draft">rejected</Tag>}
          {n.stale && <Tag dashed title="The source of this node is gone">stale</Tag>}
        </span>
      )}
    </>
  );
}

/**
 * The stale clean-up, in two steps. The first button opens the statement of what will be deleted (lib/review.ts purgePlan);
 * the second sends exactly that: with the orphans only when their count was read and is shown. It draws one state and holds
 * none, so the two steps are tested by clicking them.
 */
export function PurgeBar({ stale, orphans, counting, kept, scope, open, busy, onOpen, onCancel, onConfirm, barRef }: {
  stale: number; /** the answer of /api/kb/orphans; null while it is not known */ orphans: { total: number; verified: number; bySource: Record<string, number> } | null;
  /** the orphan count is on its way */ counting: boolean; /** VERIFIED nodes the last clean-up left in place */ kept: number | null; scope: string;
  open: boolean; busy: boolean; onOpen: () => void; onCancel: () => void; /** `orphans`: the request asks for the orphans too */ onConfirm: (orphans: boolean) => void;
  barRef?: React.Ref<HTMLDivElement>;
}) {
  const orphanN = orphans?.total ?? 0;
  const plan = purgePlan(stale, orphans, scope);
  return (
    <div className="nl-purge" data-open={open || undefined} ref={barRef} tabIndex={-1}>
      {!open ? (
        <>
          <span className="nl-purge-t">
            {fmtN(stale)} stale{orphans ? (orphanN ? ` · ${fmtN(orphanN)} orphan${orphanN === 1 ? '' : 's'} (no source definition)` : '') : counting ? ' · counting the orphans' : ' · the orphan count could not be read'}
            {kept ? ` · the last clean-up kept ${fmtN(kept)} VERIFIED` : ''}
          </span>
          {!plan.empty && <Button size="sm" variant="danger" disabled={counting} onClick={onOpen} title={orphanN ? `Orphans by source: ${Object.entries(orphans!.bySource).map(([k, v]) => `${k} ${v}`).join(', ')}` : 'Opens the statement of what will be deleted. Nothing is sent yet'}>Delete stale…</Button>}
        </>
      ) : (
        <>
          <p className="nl-purge-t">{plan.text}</p>
          <div className="nl-purge-a">
            <Button size="sm" variant="danger" loading={busy} disabled={plan.empty} onClick={() => onConfirm(plan.orphans)}>{plan.label}</Button>
            <Button size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
          </div>
        </>
      )}
    </div>
  );
}

export function Nodes() {
  const qc = useQueryClient();
  const route = useRoute();
  const dom = useDomains();
  const hues = usePartitionHues();
  const narrow = useNarrow();
  const visible = route.screen === 'nodes';
  const [f, setF] = useState<NodeFilter>(NO_FILTER);
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<string | null>(null); // the chosen row
  const [openId, setOpenId] = useState<string | null>(null); // the node the detail shows: the chosen row, a moment later when the keyboard moves it
  const keyTimer = useRef(0);
  const [promoted, setPromoted] = useState<string | null>(null); // the node promoted a moment ago: its seal rises once
  const [purging, setPurging] = useState(false);
  const [kept, setKept] = useState<number | null>(null); // VERIFIED nodes the last cleanup left in place
  const patch = (p: Partial<NodeFilter>) => { setF((x) => ({ ...x, ...p })); setLimit(PAGE); setPurging(false); };
  // the search text reaches the server 300 ms after the last keystroke
  useEffect(() => { const t = setTimeout(() => setF((x) => (x.q === text.trim() ? x : { ...x, q: text.trim() })), 300); return () => clearTimeout(t); }, [text]);
  // another set of partitions is another list, and another clean-up: a step opened on the old one is closed
  useEffect(() => { setLimit(PAGE); setPurging(false); }, [f.q, dom.param]);
  // deep link (#/nodes/<id>) → select
  useEffect(() => { if (route.screen === 'nodes' && route.rest && route.rest !== sel) { setSel(route.rest); setOpenId(route.rest); } }, [route]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(keyTimer.current), []);

  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const stats = useQuery({ queryKey: ['stats', dom.param], queryFn: () => api.stats(domainQ(dom.param)) });
  const waiting = useWaiting(dom.param, stats.data, visible);
  const requests = useMemo(() => nodeRequests(f, domainQ(dom.param), limit), [f, dom.param, limit]);
  const list = useQuery({
    queryKey: ['nodes', 'list', requests],
    queryFn: async () => mergePages(await Promise.all(requests.map((p) => api.nodes(p))), limit),
    placeholderData: keepPreviousData,
  });
  // the two queues of what waits hold exactly what waits: a stale draft, or a draft that is to be verified again, is
  // answered by the server's grade filter too and is left out here, as it is left out of the counts
  const rows = useMemo(() => {
    const all = list.data?.rows ?? [];
    return f.queue === 'pending' || f.queue === 'reverify' ? all.filter((n) => rowWaits(n, f.queue, waiting.again) === f.queue) : all;
  }, [list.data, f.queue, waiting.again]);
  const total = knownTotal(f, stats.data, waiting);
  // the open node is read again every 15 s while this screen is the one on show: an ingest run or another operator may
  // change it, and the decision card then says so
  const node = useQuery({ queryKey: ['node', openId], queryFn: () => api.node(openId!), enabled: !!openId, retry: false, refetchInterval: visible ? 15000 : false });

  // a decision is over when what it changed has been read again: until then its request counts as in flight, so the button
  // that sent it cannot send the same copy of the node a second time
  const refresh = (keys: string[]) => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const verify = useMutation({
    meta: { label: 'Promote to VERIFIED' },
    // the fingerprint of the node as shown — the server refuses the promotion (409 content-changed) if it changed since
    mutationFn: ({ id, expectedFingerprint }: { id: string; expectedFingerprint: string }) => api.verify(id, expectedFingerprint),
    onSuccess: (n) => { setPromoted(n.id); setTimeout(() => setPromoted((x) => (x === n.id ? null : x)), 2000); },
    onSettled: () => refresh(['node', 'nodes', 'stats', 'graph']),
  });
  const unverify = useMutation({
    meta: { label: 'Withdraw verification' },
    mutationFn: ({ id, expectedFingerprint, reason }: { id: string; expectedFingerprint: string; reason: string }) => api.unverify(id, expectedFingerprint, reason),
    onSettled: () => refresh(['node', 'nodes', 'stats', 'graph']),
  });
  const review = useMutation({
    meta: { label: 'Review' },
    mutationFn: ({ id, status, note }: { id: string; status: 'rejected' | 'none'; note?: string }) => api.review(id, status, note),
    onSettled: () => refresh(['node', 'nodes', 'stats', 'graph']),
  });
  const purge = useMutation({
    meta: { label: 'Delete stale' },
    mutationFn: (orphans: boolean) => api.purgeStale(domainQ(dom.param), orphans),
    onSuccess: (r) => { setKept(r.keptVerified); setPurging(false); setSel(null); setOpenId(null); },
    onSettled: () => refresh(['node', 'nodes', 'stats', 'graph', 'orphans']),
  });
  const orphans = useQuery({ queryKey: ['orphans', dom.param], queryFn: () => api.orphans(domainQ(dom.param)), enabled: f.queue === 'stale' });
  const busy = verify.isPending || unverify.isPending || review.isPending;
  // one request at a time: a second click that arrives while the first is in flight sends nothing
  const sendPromote = (snap: Parameters<typeof promoteRequest>[0]) => { const req = promoteRequest(snap); if (req && !busy) verify.mutate(req); };
  const sendWithdraw = (snap: Parameters<typeof promoteRequest>[0], reason: string) => { const req = withdrawRequest(snap, reason); if (req && !busy) unverify.mutate(req); };
  const sendReview = (id: string, status: 'rejected' | 'none', note?: string) => { if (!busy) review.mutate({ id, status, note }); };

  const tiers = useMemo(() => (stats.data ? Object.keys(stats.data.byTier ?? {}).sort() : undefined), [stats.data]);
  const types = useMemo(() => (stats.data ? Object.keys(stats.data.byType ?? {}).sort() : undefined), [stats.data]);
  // a type or a tier the partitions in scope no longer have is not kept as a filter
  useEffect(() => {
    const type = stillOffered(f.type, types), tier = stillOffered(f.tier, tiers);
    if (type !== f.type || tier !== f.tier) patch({ type, tier });
  }, [types, tiers, f.type, f.tier]); // eslint-disable-line react-hooks/exhaustive-deps
  const detail = useRef<HTMLDivElement>(null);
  // A click opens the node at once and is a step of the browser's history. The arrow keys move the choice at once too, but the
  // detail follows 140 ms after the last key (holding a key down does not ask the server for every row passed) and the address
  // is replaced, not pushed. On a narrow screen the detail is under the list: a click brings it into view.
  const select = (id: string, via: 'pointer' | 'key' = 'pointer') => {
    setSel(id);
    clearTimeout(keyTimer.current);
    if (via === 'key') { history.replaceState(null, '', hashFor('nodes', id)); keyTimer.current = window.setTimeout(() => setOpenId(id), 140); return; }
    setOpenId(id); go('nodes', id);
    if (narrow) requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'start' }));
  };
  const filters = activeFilters(f);
  const clear = (key: keyof NodeFilter) => { if (key === 'q') setText(''); patch({ [key]: NO_FILTER[key] } as Partial<NodeFilter>); };
  const clearAll = () => { setText(''); patch(NO_FILTER); };
  const stale = stats.data?.stale ?? 0;
  const why = emptyReason(f);
  const scope = dom.active.length === dom.all.length ? `every partition (${dom.all.join(', ')})` : dom.active.join(', ') || 'no partition';
  // the clean-up bar keeps the focus when its step opens, closes or has run
  const bar = useRef<HTMLDivElement>(null);
  const barWas = useRef({ purging, kept });
  useEffect(() => {
    const same = barWas.current.purging === purging && barWas.current.kept === kept;
    barWas.current = { purging, kept };
    if (!same) bar.current?.focus();
  }, [purging, kept]);
  const firstWait: WaitKind | null = waiting.pending > 0 ? 'pending' : waiting.reverify > 0 ? 'reverify' : null;

  return (
    <div className="scrn nodes">
      <ScreenHeader title="Nodes" wide>Browse what the knowledge base holds, read a node, and decide about it. This is the only place a node becomes VERIFIED, and only a person does it.</ScreenHeader>
      <GradeGate stats={stats.data} grade={f.grade} onGrade={(g) => patch({ grade: g })} />
      {stats.isError && <p className="scrn-err" role="alert">The counts could not be loaded: {errorText(stats.error)}</p>}

      <div className="nx">
        {/* ── the list ── */}
        <Panel pad={false} label="Node list" className="nx-list">
          <div className="nl">
            <div className="nl-queues" role="group" aria-label="Queue">
              {QUEUES.map((q) => {
                const n = queueCount(q, stats.data, waiting);
                const person = (q === 'pending' || q === 'reverify') && (n ?? 0) > 0;
                return (
                  <button key={q} type="button" className={person ? 'qt is-wait' : 'qt'} aria-pressed={f.queue === q} onClick={() => patch({ queue: q })} title={QUEUE_HELP[q]}>
                    {QUEUE_LABEL[q]}{person ? <Need n={n!} label={`${WAITS}: ${WAIT_LABEL[q as WaitKind]}`} /> : <span className="n mono">{n === undefined ? '–' : fmtN(n)}</span>}
                  </button>
                );
              })}
            </div>
            <div className="nl-tools">
              <Input type="search" value={text} onChange={setText} aria-label="Search nodes" placeholder="Search id, title, text" title="Whole words of id, title and text; every word must match" className="nl-search" />
              <Select value={f.type} onChange={(v) => patch({ type: v })} aria-label="Type" options={[{ value: '', label: 'All types' }, ...(types ?? []).map((t) => ({ value: t, label: `${t} · ${stats.data?.byType[t] ?? 0}` }))]} />
              <Select value={f.tier} onChange={(v) => patch({ tier: v })} aria-label="Tier" options={[{ value: '', label: 'All tiers' }, ...(tiers ?? []).map((t) => ({ value: t, label: `${t} · ${stats.data?.byTier[t] ?? 0}` }))]} />
            </div>
            <div className="nl-active" aria-label="Active filters">
              <span className="lbl">in</span>
              {dom.active.length ? dom.active.map((d) => <PartitionChip key={d} id={d} hue={hues.hue(d)} size="sm" title={`Partition ${d}: switched on in the rail`} />) : <span className="nl-none">no partition is on: switch one on in the rail</span>}
              {dom.active.length > 0 && dom.active.length < dom.all.length && <span className="count">{dom.all.length - dom.active.length} off</span>}
              {filters.map((x) => (
                <button key={x.key} type="button" className="fchip" onClick={() => clear(x.key)} title={`Remove the ${x.label} filter`}>
                  <span className="k">{x.label}</span>{x.value}<Icon name="cross" size={10} /><span className="sr"> remove</span>
                </button>
              ))}
              {filters.length > 1 && <button type="button" className="lnk" onClick={clearAll}>clear all</button>}
            </div>

            {f.queue === 'stale' && (stale > 0 || (orphans.data?.total ?? 0) > 0 || kept !== null) && (
              <PurgeBar stale={stale} orphans={orphans.isSuccess ? orphans.data : null} counting={orphans.isPending} kept={kept} scope={scope} open={purging} busy={purge.isPending} barRef={bar}
                onOpen={() => setPurging(true)} onCancel={() => setPurging(false)} onConfirm={(withOrphans) => { if (!purge.isPending) purge.mutate(withOrphans); }} />
            )}

            <div className="nl-body">
              {list.isError && (!list.data || list.isPlaceholderData) ? (
                <Empty title="The node list could not be loaded" action={<Button onClick={() => list.refetch()}>Try again</Button>}>{errorText(list.error)}</Empty>
              ) : !list.data ? <Skeleton lines={[62, 48, 70, 44, 58, 66, 40]} />
                : rows.length === 0 ? <Empty title={why.title} action={filters.length ? <Button onClick={clearAll}>Clear the filters</Button> : undefined}>{why.text}</Empty>
                : (
                  <VirtualList items={rows} rowHeight={narrow ? ROW_NARROW : ROW} keyOf={(n) => n.id} selected={sel} onSelect={(n, via) => select(n.id, via)} label="Nodes" busy={list.isFetching}
                    rowClass={() => 'nrow'} render={(n) => <NodeRow n={n} hue={hues.hue(n.domain)} waits={rowWaits(n, f.queue, waiting.again)} />} />
                )}
            </div>

            <div className="nl-foot" role="status">
              {list.isError && list.data && !list.isPlaceholderData && <span className="nl-off" role="alert">refresh failed: {errorText(list.error)}</span>}
              {list.data && !(list.isError && list.isPlaceholderData) && (
                <span className="mono">
                  {list.data.more ? (total !== null ? `${fmtN(rows.length)} of ${fmtN(total)}` : `first ${fmtN(rows.length)}, more match`) : `${fmtN(rows.length)} node${rows.length === 1 ? '' : 's'}`} · by id
                </span>
              )}
              {list.isFetching && <span className="nl-load"><span className="dots3" aria-hidden="true"><i /><i /><i /></span>loading</span>}
              {list.data?.more && !(list.isError && list.isPlaceholderData) && (
                <span className="nl-more">
                  {total === null && <span className="count" title="The server cuts the list at the number asked for and does not say how many match a search or a combined filter">total not reported</span>}
                  <Button size="sm" disabled={list.isFetching} onClick={() => setLimit((n) => n + PAGE)}>Next {PAGE}</Button>
                  {total !== null && total > rows.length && <Button size="sm" variant="ghost" disabled={list.isFetching} onClick={() => setLimit(total)}>All {fmtN(total)}</Button>}
                </span>
              )}
            </div>
          </div>
        </Panel>

        {/* ── the detail ── */}
        <div className="nx-detail" ref={detail}>
        <Panel pad={false} title={node.data ? <MidEllipsis className="mono nd-id" text={node.data.id} /> : 'Node'}
          right={node.data && <ReaderLinks node={node.data} graph />}>
          {!openId ? (
            <Empty title="No node is open" action={firstWait ? <Button variant="review" onClick={() => patch({ queue: firstWait })} title={`${fmtN(waiting.total)} ${waiting.total === 1 ? 'node waits' : 'nodes wait'} for a person`}>Show {fmtN(waiting[firstWait])} {WAIT_LABEL[firstWait]}</Button> : undefined}>
              Pick a node in the list to read its text, its source and its links, and to decide about it. Nothing here is promoted, rejected or deleted without a second, explicit step.
            </Empty>
          ) : !node.data || node.data.id !== openId ? (node.isError ? (
            <Empty title="This node could not be opened" action={<Button onClick={() => node.refetch()}>Try again</Button>}><span className="mono">{openId}</span>: {errorText(node.error)}</Empty>
          ) : <Loading>Loading {openId}</Loading>) : (
              <div className="nd">
                {node.isError && <p className="nd-stale" role="alert">This is the node as last read. Reading it again failed: {errorText(node.error)}</p>}
                <div className="nd-read" key={node.data.id}>
                  <NodeReader node={node.data} hue={hues.hue(node.data.domain)} hueOf={hues.hue} onOpen={(id) => select(id)} />
                </div>
                <div className="nd-decide">
                  {/* each handler is the card's second step (its Confirm button); the card's first buttons only open a step */}
                  <DecisionCard key={node.data.id} node={node.data} operator={health.data?.operator} busy={busy} enter={promoted === node.data.id && node.data.grade === 'VERIFIED'}
                    onPromote={sendPromote} onWithdraw={sendWithdraw}
                    onReject={(note) => sendReview(node.data.id, 'rejected', note)}
                    onUnreject={() => sendReview(node.data.id, 'none')} />
                </div>
              </div>
            )}
        </Panel>
        </div>
      </div>
    </div>
  );
}
