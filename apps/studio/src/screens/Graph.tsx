/**
 * Graph — the knowledge base as a picture: every node of the partitions in scope, clustered by partition. It is there to
 * show how much is known and in what state, not to be read node by node (the Nodes screen lists the same nodes as text).
 *  · Two views of one graph: three dimensions, turned around a point, and two, a plane that is moved over. A person picks
 *    one, and whether the three-dimensional view turns by itself; both choices are remembered (localStorage).
 *  · A partition is a hue: its nodes and its links carry it, and its name and node count stand above its cluster. A grade
 *    is a form: VERIFIED a disc with a ring (in ink), DICTIONARY a dot, INFERRED a ring with a pip, DRAFT a dashed ring.
 *    Orange is what waits for a person, by the definition every screen shares (lib/review.ts): a node pending review keeps
 *    its form, in orange; a node to verify again keeps its mark inside an orange ring.
 *  · Everything drawn comes from the server: nodes and links from GET /api/kb/graph, the partition order from
 *    /api/kb/partitions, the verify-again marks from /api/kb/nodes?reverify=true, the selected node from /api/kb/nodes/<id>.
 *  · Search (Enter goes to the first match, Esc clears), tier, source and the legend's grade switches are one filter: what it
 *    leaves out fades, the layout stays. Few nodes are named: the chosen one and its neighbours, what a search found, what
 *    waits to be verified again, verified nodes and the most linked ones (lib/graph.ts labelOrder).
 *  · The canvas is one tab stop: arrows move between nodes, Enter selects, Esc clears, + and - zoom, 0 fits. The side panel
 *    reads the selected node with the reader of the Nodes screen; each linked node there selects that node. The panel is
 *    as wide as a person drags the divider before it (components/Splitter.tsx), and that width is remembered.
 *    Deep link: #/graph/<id>.
 *  · A running ingest job's node events mark what it writes (a ring that fades), and the graph is read again as it grows.
 * The canvas, the point of view and the layout run live in lib/graph-view.ts; the model and its rules in lib/graph.ts; where
 * the nodes stand in lib/graph-layout.ts; the drawing (WebGL 2) in lib/graph-gl.ts.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { domainQ, useDomains } from '../lib/domains';
import { usePartitionHues } from '../lib/partitions';
import { useTheme } from '../lib/theme';
import { useRoute, type Route } from '../lib/route';
import { F_AGAIN, F_STALE, F_WAIT, buildModel, filterActive, matchMask, type GraphModel } from '../lib/graph';
import { WAITS, WAIT_LABEL, stillOffered, type WaitKind } from '../lib/review';
import { markedQuery } from '../lib/useWaiting';
import { GraphView, type LayoutState } from '../lib/graph-view';
import { readSplit, saveSplit, type SplitRange } from '../lib/split';
import { Button, Empty, GRADE_LABEL, GradeGlyph, IcRotate, Icon, Input, Loading, ScreenHeader, Select, Splitter, StatusDot } from '../components';
import { GraphDetail } from '../components/graph/GraphDetail';
import { GraphLegend, WaitGlyph } from '../components/graph/GraphLegend';

const HELP = 'Arrow keys move between nodes, Enter selects, Escape clears the selection, plus and minus zoom, 0 fits the graph, Shift with an arrow moves the view. The Nodes screen lists the same nodes as text.';
/** The panel beside the picture: as wide as a person drags it, and that width is kept across visits. */
const SIDE: SplitRange = { min: 280, max: 720, base: 340 };
const SIDE_KEY = 'studio.graph.side';
/** The view a person chose, and whether the three-dimensional one turns: kept across visits. */
const VIEW_KEY = 'studio.graph.view';
const readView = (): { dim: 2 | 3; turn: boolean } => { try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null') as { dim?: unknown; turn?: unknown } | null; return { dim: v?.dim === 2 ? 2 : 3, turn: v?.turn !== false }; } catch { return { dim: 3, turn: true }; } };
/** How node i waits for a person, in the words every screen uses; '' when it does not. */
const waitOf = (g: GraphModel, i: number): WaitKind | null => ((g.flags[i] & F_WAIT) ? ((g.flags[i] & F_AGAIN) ? 'reverify' : 'pending') : null);
const describe = (g: GraphModel, i: number): string => {
  const n = g.nodes[i]; const wait = waitOf(g, i);
  return `${n.id}, ${n.title}, ${GRADE_LABEL[n.grade] ?? n.grade}, ${g.deg[i]} ${g.deg[i] === 1 ? 'link' : 'links'}${wait ? `, ${WAITS}: ${WAIT_LABEL[wait]}` : ''}`;
};

export function Graph() {
  const route = useRoute();
  const dom = useDomains();
  const hues = usePartitionHues();
  const { resolved: theme } = useTheme();
  const [q, setQ] = useState('');
  const [tier, setTier] = useState('');
  const [source, setSource] = useState('');
  const [gradesOff, setGradesOff] = useState<ReadonlySet<string>>(() => new Set());
  const [labels, setLabels] = useState(true);
  const [look, setLook] = useState(readView);
  const [side, setSide] = useState(() => readSplit(SIDE_KEY, SIDE));
  const [sel, setSel] = useState<string | null>(null);
  const [layout, setLayout] = useState<LayoutState>('empty');
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const [said, setSaid] = useState('');

  // the partition order decides where each cluster goes: the model waits for it, so that the same data gives the same picture
  const partitions = useQuery({ queryKey: ['partitions'], queryFn: api.partitions, staleTime: 60000 });
  const graph = useQuery({ queryKey: ['graph', dom.param], queryFn: () => api.graph(domainQ(dom.param)) });
  const waiting = useQuery(markedQuery(dom.param));
  const visible = route.screen === 'graph';
  const sources = useQuery({ queryKey: ['sources'], queryFn: api.sources });

  const waitIds = useMemo(() => new Set((waiting.data ?? []).map((n) => n.id)), [waiting.data]);
  const model = useMemo(() => (graph.data && partitions.isFetched ? buildModel(graph.data, hues.all, waitIds) : null), [graph.data, partitions.isFetched, hues, waitIds]);
  const modelRef = useRef(model); modelRef.current = model;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<GraphView | null>(null);
  const reveal = useRef(false);
  const born = useRef(new Map<string, number>());

  useEffect(() => {
    const v = new GraphView(canvasRef.current!, overRef.current!, {
      select: (i) => { reveal.current = false; const g = modelRef.current; setSel(i >= 0 && g ? g.nodes[i]?.id ?? null : null); },
      hover: (i, x, y) => setHover(i >= 0 ? { i, x, y } : null),
      cursor: (i) => { const g = modelRef.current; if (g && i >= 0 && i < g.n) setSaid(describe(g, i)); },
      layout: setLayout,
    });
    v.setMode(look.dim); v.setTurn(look.turn);
    viewRef.current = v;
    return () => { v.destroy(); viewRef.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    viewRef.current?.setMode(look.dim); viewRef.current?.setTurn(look.turn);
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(look)); } catch { /* the choice lasts for this visit */ }
  }, [look]);

  // ── the model, then what depends on it: selection, filter ──
  useEffect(() => {
    const v = viewRef.current; if (!v) return;
    v.setModel(model, dom.param, model ? model.parts.map((p) => hues.token(p)) : []);
    setHover(null);
    // nodes a running job wrote while this graph was on its way
    const now = performance.now();
    for (const [id, at] of born.current) { if (now - at > 4000) born.current.delete(id); else { const i = model?.index.get(id); if (i !== undefined) v.markBorn(i); } }
  }, [model]); // eslint-disable-line react-hooks/exhaustive-deps

  const selIndex = model && sel ? model.index.get(sel) ?? -1 : -1;
  useEffect(() => { if (model && sel && !model.index.has(sel)) setSel(null); }, [model, sel]);
  useEffect(() => { viewRef.current?.setSelection(selIndex, reveal.current); reveal.current = false; }, [model, selIndex]);
  useEffect(() => { const g = modelRef.current; if (g && selIndex >= 0) setSaid(`Selected ${describe(g, selIndex)}`); }, [selIndex]);
  const select = useCallback((id: string | null, show = true) => { reveal.current = show; setSel(id); }, []);

  const filter = useMemo(() => ({ q, tier, source, gradesOff }), [q, tier, source, gradesOff]);
  const mask = useMemo(() => (model ? matchMask(model, filter) : null), [model, filter]);
  useEffect(() => { viewRef.current?.setMask(mask?.on ?? null, !!q.trim()); }, [mask]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { viewRef.current?.setLabels(labels); }, [labels]);
  useEffect(() => { viewRef.current?.setTheme(); }, [theme]);

  // the hint, the zoom control and the legend lie over the canvas (the legend leaves it on a narrow screen): the fitted
  // view leaves them room, and captions and labels keep clear of them
  useLayoutEffect(() => {
    const measure = () => {
      const stage = stageRef.current, v = viewRef.current; if (!stage || !v) return;
      const base = stage.getBoundingClientRect(); const leg = legendRef.current;
      const over = !!leg && getComputedStyle(leg).position === 'absolute';
      const rects = [stage.querySelector('.g-hint'), stage.querySelector('.g-zoom'), over ? leg : null].filter((e): e is Element => !!e)
        .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => ({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }));
      v.setCovers(rects);
      v.setInsets({ top: 52, right: stage.clientWidth < 520 ? 16 : 52, bottom: (over ? leg.offsetHeight + 12 : 0) + 20, left: stage.clientWidth < 520 ? 16 : 20 });
    };
    measure();
    const ro = new ResizeObserver(measure); if (legendRef.current) ro.observe(legendRef.current); if (stageRef.current) ro.observe(stageRef.current);
    return () => ro.disconnect();
  }, [model?.n ? 1 : 0]);

  // ── deep link #/graph/<id>: once the layout has settled, select that node and bring it into view ──
  const handled = useRef<Route | null>(null);
  useEffect(() => {
    if (route.screen !== 'graph' || !route.rest || !model || layout !== 'settled' || handled.current === route) return;
    handled.current = route;
    if (model.index.has(route.rest)) select(route.rest);
  }, [route, model, layout, select]);

  // ── a running ingest job: mark the nodes it writes, and read the graph again as it grows ──
  const activeRun = sources.data?.find((s) => s.activeRun)?.activeRun ?? null;
  useEffect(() => {
    // only while this screen is the one on show: a hidden graph does not follow a run (when the run ends the Pipeline
    // screen marks the graph as out of date, and it is read again)
    if (!activeRun || !visible) return;
    let timer = 0;
    const stop = api.events(activeRun, (e) => {
      if (e.type !== 'node') return;
      born.current.set(e.id, performance.now());
      const g = modelRef.current; const i = g?.index.get(e.id);
      if (i !== undefined) viewRef.current?.markBorn(i);
      // a new node has no place yet: the graph is asked again, not more often than every few seconds (a large one only at the end)
      else if (!timer && (g?.n ?? 0) < 3000) timer = window.setTimeout(() => { timer = 0; void graph.refetch(); }, 2500);
    }, () => { void graph.refetch(); void waiting.refetch(); });
    return () => { stop(); clearTimeout(timer); };
  }, [activeRun, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { if (q) e.preventDefault(); setQ(''); return; }
    if (e.key === 'Enter' && model && mask && q.trim() && mask.first >= 0) select(model.nodes[mask.first].id);
  };
  const toggleGrade = useCallback((g: string) => setGradesOff((off) => { const next = new Set(off); if (next.has(g)) next.delete(g); else next.add(g); return next; }), []);
  const fitPartition = useCallback((i: number) => viewRef.current?.fit(i), []);
  const nextWait = useCallback((kind: WaitKind) => {
    const g = modelRef.current; if (!g) return;
    const all: number[] = []; for (let i = 0; i < g.n; i++) if (waitOf(g, i) === kind) all.push(i);
    if (!all.length) return;
    setSel((cur) => { const at = cur ? all.indexOf(g.index.get(cur) ?? -1) : -1; reveal.current = true; return g.nodes[all[(at + 1) % all.length]].id; });
  }, []);
  const clear = useCallback(() => select(null, false), [select]);
  const pick = useCallback((id: string) => select(id), [select]);

  const tiers = useMemo(() => [...new Set(model?.nodes.map((n) => n.tier) ?? [])].sort(), [model]);
  const sourceIds = useMemo(() => [...new Set(model?.nodes.map((n) => n.source) ?? [])].sort(), [model]);
  // a tier or a source the graph in view no longer has (its partition was switched off) is not kept as a filter: the
  // select would show "all" while everything stayed faded
  useEffect(() => {
    if (!model) return;
    setTier((t) => stillOffered(t, tiers)); setSource((x) => stillOffered(x, sourceIds));
  }, [model, tiers, sourceIds]);
  const filtered = filterActive(filter);
  const tip = hover && model && hover.i < model.n ? model.nodes[hover.i] : null;
  const stageW = stageRef.current?.clientWidth ?? 0, stageH = stageRef.current?.clientHeight ?? 0;
  const failed = graph.isError && !graph.data;
  // busy until the graph is read and, when it has nodes, until their layout has settled
  const busy = !failed && layout !== 'unsupported' && (!model || (model.n > 0 && layout !== 'settled'));

  return (
    <>
      <ScreenHeader title="Graph" tools={<>
        <Input type="search" size="md" value={q} onChange={setQ} onKeyDown={onSearchKey} aria-label="Search nodes by id or title" placeholder="Search id, title" enterKeyHint="search" title="Enter goes to the first match, Esc clears" className="g-search" />
        <Select size="md" value={tier} onChange={setTier} aria-label="Tier" className="g-sel" options={[{ value: '', label: 'All tiers' }, ...tiers.map((t) => ({ value: t, label: t }))]} />
        <Select size="md" value={source} onChange={setSource} aria-label="Source" className="g-sel" options={[{ value: '', label: 'All sources' }, ...sourceIds.map((s) => ({ value: s, label: s }))]} />
        <span className="g-seg" role="group" aria-label="View">
          <Button pressed={look.dim === 3} onClick={() => setLook((v) => ({ ...v, dim: 3 }))} title="Three dimensions: drag turns the graph">3D</Button>
          <Button pressed={look.dim === 2} onClick={() => setLook((v) => ({ ...v, dim: 2 }))} title="Two dimensions: drag moves over the graph">2D</Button>
        </span>
        {look.dim === 3 && <Button pressed={look.turn} onClick={() => setLook((v) => ({ ...v, turn: !v.turn }))} title="The graph turns slowly by itself; it stops while a node is chosen">Turn</Button>}
        <Button pressed={labels} onClick={() => setLabels((v) => !v)} title="Names beside the few nodes that carry one">Labels</Button>
        <Button onClick={() => viewRef.current?.relayout()} disabled={!model?.n} aria-label="Re-layout" title="Forget the positions and lay out from scratch"><IcRotate size={12} /><span className="g-wide">Re-layout</span></Button>
      </>}>
        The knowledge base as a picture: a partition is a hue, a grade is a form, and orange is what waits for a person.
        {activeRun && <span className="g-live"><StatusDot state="live" label="an ingest run is writing nodes" />growing</span>}
      </ScreenHeader>
      <div className="g-wrap" style={{ '--g-side': `${side}px` } as CSSProperties}>
        <section className="g-panel" aria-label="Knowledge graph" aria-busy={busy}>
          <div className="g-stage" ref={stageRef}>
            <canvas ref={canvasRef} className="g-canvas" tabIndex={0} role="application" aria-roledescription="graph"
              aria-label={model ? `Knowledge graph: ${model.n} nodes, ${model.m} links, ${model.parts.length} ${model.parts.length === 1 ? 'partition' : 'partitions'}${model.waits ? `, ${model.waits} ${model.waits === 1 ? 'waits' : 'wait'} for a person` : ''}` : 'Knowledge graph'} aria-describedby="g-help" />
            <canvas ref={overRef} className="g-over" aria-hidden="true" />
            <span id="g-help" className="sr">{HELP}</span>
            <span className="sr" role="status" aria-live="polite">{said}</span>
            {/* the line over the canvas: how to move in it, or, while a filter is on, what the filter kept */}
            {model && model.n > 0 && layout !== 'unsupported' && (filtered && mask ? (
              <span className="g-hint is-filter" role="status">
                <b>{mask.count.toLocaleString('en-US')}</b> of {model.n.toLocaleString('en-US')} nodes {q.trim() ? (mask.count === 1 ? 'matches' : 'match') : 'shown'}
                {q.trim() ? <span className="g-keys"> · Enter goes to the first · Esc clears</span> : null}
              </span>
            ) : (
              <span className="g-hint" aria-hidden="true">
                <span className="g-fine">wheel zoom · {look.dim === 3 ? 'drag turn · shift-drag move' : 'drag move'} · click a node<span className="g-keys"> · arrow keys move between nodes</span></span>
                <span className="g-coarse">pinch zoom · {look.dim === 3 ? 'drag turn' : 'drag move'} · tap a node</span>
              </span>
            ))}
            <div className="g-zoom" role="group" aria-label="Zoom" hidden={!model?.n || layout === 'unsupported'}>
              <button type="button" onClick={() => viewRef.current?.zoomBy(1.25)} aria-label="Zoom in" title="Zoom in (+)"><Icon name="plus" size={14} /></button>
              <button type="button" onClick={() => viewRef.current?.zoomBy(0.8)} aria-label="Zoom out" title="Zoom out (-)"><Icon name="minus" size={14} /></button>
              <button type="button" onClick={() => viewRef.current?.fit()} aria-label="Fit the graph into view" title="Fit (0)"><Icon name="out" size={14} /></button>
            </div>
            {layout === 'unsupported' && <div className="g-state"><Empty title="This browser cannot draw the graph">The picture needs WebGL 2, which is not available here. The Nodes screen lists the same nodes as text, and the lists beside this panel still open them.</Empty></div>}
            {failed && <div className="g-state"><Empty title="The graph could not be read">{String((graph.error as Error)?.message ?? graph.error)}</Empty></div>}
            {!failed && !model && <div className="g-state"><Loading>Reading the graph</Loading></div>}
            {model && model.n === 0 && <div className="g-state"><Empty title="No nodes">{dom.all.length > 0 && dom.active.length === 0 ? 'Every partition is switched off. Turn one on in the rail.' : 'Run a source from the Pipeline to fill the knowledge base.'}</Empty></div>}
            {model && model.n > 0 && layout === 'waiting' && <div className="g-state"><Loading>Laying out {model.n.toLocaleString('en-US')} nodes</Loading></div>}
            {tip && hover && (
              <div className="g-tip" aria-hidden="true" style={{ left: Math.min(hover.x + 14, Math.max(8, stageW - 312)), ...(hover.y > stageH - 130 ? { bottom: stageH - hover.y + 12 } : { top: hover.y + 18 }) }}>
                <div className="id">{tip.id}</div>
                <div className="t">{tip.title}</div>
                <div className="m">
                  <span aria-hidden="true">{waitOf(model!, hover.i) ? <WaitGlyph kind={waitOf(model!, hover.i)!} size={12} /> : <GradeGlyph grade={tip.grade} />}</span> {GRADE_LABEL[tip.grade] ?? tip.grade} · {tip.type} · {tip.tier} · {model!.deg[hover.i]} {model!.deg[hover.i] === 1 ? 'link' : 'links'}
                  {waitOf(model!, hover.i) ? <span className="w"> · {WAITS}: {WAIT_LABEL[waitOf(model!, hover.i)!]}</span> : null}
                  {(model!.flags[hover.i] & F_STALE) ? ' · stale' : null}
                </div>
              </div>
            )}
          </div>
          {model && model.n > 0 && (
            <div className="g-leg" ref={legendRef} role="group" aria-label="Legend">
              <GraphLegend g={model} hue={hues.hue} gradesOff={gradesOff} onGrade={toggleGrade} onPartition={fitPartition} onNextWait={nextWait} />
            </div>
          )}
        </section>
        <Splitter className="g-split" value={side} range={SIDE} onChange={setSide} onCommit={(px) => saveSplit(SIDE_KEY, px)} label="Width of the node panel" />
        <GraphDetail g={model} sel={selIndex} hue={hues.hue} onSelect={pick} onClear={clear} />
      </div>
    </>
  );
}
