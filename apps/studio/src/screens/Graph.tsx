/**
 * Graph — canvas + d3-force.
 *  · Color = partition (product partitions vs. project partitions), grade = brightness/border (VERIFIED has a glowing core, DICTIONARY is dimmed)
 *  · Clustering = per-partition anchors pull nodes together so islands appear, with a label at each island's center
 *  · LOD labels = only hubs and VERIFIED titles from afar, everything up close
 *  · Focus = search Enter / deep link #/graph/<id> / node click → camera move + highlight neighbors only (Esc clears). Double-click → node detail
 *  · Position cache = once the layout cools, positions are saved to localStorage → next open settles instantly ("Re-layout" resets)
 *  · Demo toggles = VERIFIED only · labels always · clustering on/off. SSE node events of a running job make the graph "grow" (amber halo)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import { api } from '../lib/api';
import { domainQ, useDomains } from '../lib/domains';
import { Btn, Empty, GRADE_LABEL, Input, Panel, Select, partitionColor } from '../components/ui';
import { go, useRoute } from '../lib/route';

// Canvas text cannot read CSS variables per draw call cheaply; keep these in step with --font-sans / --font-mono in index.css
const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

interface GNode extends SimulationNodeDatum { id: string; title: string; grade: string; tier: string; type: string; domain: string; stale: boolean; deg: number; born?: number }
interface GLink extends SimulationLinkDatum<GNode> { rel: string; cross?: boolean }

const HALO_MS = 4000;
const STALE = '#7a6f63';
const ANCHOR_R = 440;            // cluster anchor radius (world coordinates)
const POS_KEY = (k: string) => `studio.graph.pos.${k}`;

/** hex → rgba */
const rgba = (hex: string, a: number) => { const h = hex.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; };

export function Graph() {
  const route = useRoute();
  const [tier, setTier] = useState('');
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [labelsAlways, setLabelsAlways] = useState(false);
  const [cluster, setCluster] = useState(true);
  const [focus, setFocus] = useState<string | null>(null);
  const dom = useDomains();
  const sources = useQuery({ queryKey: ['sources'], queryFn: api.sources });
  const graph = useQuery({ queryKey: ['graph', dom.param, tier, source], queryFn: () => api.graph({ ...domainQ(dom.param), ...(tier ? { tier } : {}), ...(source ? { source } : {}) }) });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const simRef = useRef<Simulation<GNode, GLink> | null>(null);
  const nodesRef = useRef<GNode[]>([]);
  const linksRef = useRef<GLink[]>([]);
  const neighborsRef = useRef<Map<string, Set<string>>>(new Map());
  const view = useRef({ x: 0, y: 0, k: 1 });
  const flyRef = useRef(0);
  const hover = useRef<GNode | null>(null);
  const drag = useRef<{ node: GNode | null; sx: number; sy: number; moved: boolean; panning: boolean; vx: number; vy: number } | null>(null);
  const raf = useRef(0);
  const [hoverInfo, setHoverInfo] = useState<{ n: GNode; x: number; y: number } | null>(null);
  const qRef = useRef(''); qRef.current = q.trim().toLowerCase();
  const focusRef = useRef<string | null>(null); focusRef.current = focus;
  const optsRef = useRef({ onlyVerified, labelsAlways, cluster }); optsRef.current = { onlyVerified, labelsAlways, cluster };
  const posKey = POS_KEY(`${dom.param || 'all'}|${tier}|${source}`);

  // partition anchors (placed on a circle in sidebar order) — cluster centers
  const anchors = useMemo(() => {
    const ds = dom.all; // the server's partition list; before it arrives there is nothing to anchor
    const m: Record<string, { x: number; y: number }> = {};
    ds.forEach((d, i) => { const a = -Math.PI / 2 + (i / ds.length) * Math.PI * 2; m[d] = { x: Math.cos(a) * ANCHOR_R, y: Math.sin(a) * ANCHOR_R }; });
    return m;
  }, [dom.all]);
  const anchorsRef = useRef(anchors); anchorsRef.current = anchors;

  // ── drawing ────────────────────────────────────────────────────────
  const draw = useCallback(() => {
    const cv = canvasRef.current; if (!cv) return;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    const dpr = devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { x, y, k } = view.current;
    ctx.save(); ctx.translate(w / 2 + x, h / 2 + y); ctx.scale(k, k);
    const now = performance.now();
    const query = qRef.current;
    const hv = hover.current;
    const fid = focusRef.current;
    const neigh = fid ? neighborsRef.current.get(fid) : null;
    const { onlyVerified: ov, labelsAlways: la, cluster: cl } = optsRef.current;
    const visible = (n: GNode) => !ov || n.grade === 'VERIFIED' || n.id === fid;
    const inFocus = (n: GNode) => !fid || n.id === fid || !!neigh?.has(n.id);

    // cluster labels (island center = mean position of that partition's nodes)
    if (cl) {
      const acc: Record<string, { x: number; y: number; n: number }> = {};
      for (const n of nodesRef.current) { if (n.x == null || !visible(n)) continue; const a = (acc[n.domain] ??= { x: 0, y: 0, n: 0 }); a.x += n.x; a.y += n.y!; a.n++; }
      for (const [d, a] of Object.entries(acc)) {
        if (a.n < 3) continue;
        const cx = a.x / a.n, cy = a.y / a.n;
        ctx.font = `600 ${Math.max(22, 44 / k)}px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = rgba(partitionColor(d), fid ? 0.08 : 0.16); ctx.fillText(d, cx, cy);
        ctx.font = `${Math.max(10, 14 / k)}px ${MONO}`; ctx.fillStyle = rgba(partitionColor(d), fid ? 0.08 : 0.28);
        ctx.fillText(`${a.n} nodes`, cx, cy + Math.max(16, 30 / k));
      }
      ctx.textBaseline = 'alphabetic';
    }

    // links — part-of very faint, refs a bit more, cross-partition dashed. Focus/hover neighbors are bright
    for (const l of linksRef.current) {
      const s = l.source as GNode, t = l.target as GNode;
      if (s.x == null || t.x == null || !visible(s) || !visible(t)) continue;
      const lit = (hv && (s === hv || t === hv)) || (fid && (s.id === fid || t.id === fid));
      const dim = fid && !lit;
      ctx.setLineDash(l.cross ? [4 / k, 3 / k] : []);
      ctx.lineWidth = (lit ? 1.4 : 0.7) / k;
      ctx.strokeStyle = lit ? rgba(partitionColor(s.domain), 0.9) : dim ? 'rgba(139,143,154,.04)' : l.cross ? 'rgba(94,168,255,.28)' : l.rel === 'part-of' ? 'rgba(139,143,154,.10)' : 'rgba(139,143,154,.22)';
      ctx.beginPath(); ctx.moveTo(s.x, s.y!); ctx.lineTo(t.x, t.y!); ctx.stroke();
    }
    ctx.setLineDash([]);

    // nodes
    const labels: { n: GNode; r: number; strong: boolean }[] = [];
    for (const n of nodesRef.current) {
      if (n.x == null || !visible(n)) continue;
      const verified = n.grade === 'VERIFIED';
      const r = 2.4 + Math.min(8, Math.sqrt(n.deg) * 0.9) + (verified ? 1.6 : 0);
      const pc = n.stale ? STALE : partitionColor(n.domain);
      const match = !!query && (n.id.toLowerCase().includes(query) || n.title.toLowerCase().includes(query));
      const dimmed = (query && !match) || !inFocus(n);
      const alpha = dimmed ? 0.07 : 1;
      if (n.born) {
        const age = now - n.born;
        if (age < HALO_MS) { const a = 1 - age / HALO_MS; ctx.beginPath(); ctx.arc(n.x, n.y!, r + 6 + (1 - a) * 12, 0, Math.PI * 2); ctx.strokeStyle = `rgba(240,180,41,${a * .9})`; ctx.lineWidth = 1.5 / k; ctx.stroke(); }
        else n.born = undefined;
      }
      ctx.globalAlpha = alpha;
      if (verified && !dimmed) { // glowing core
        const g = ctx.createRadialGradient(n.x, n.y!, r * 0.5, n.x, n.y!, r * 3.2);
        g.addColorStop(0, rgba(pc, 0.55)); g.addColorStop(1, rgba(pc, 0));
        ctx.beginPath(); ctx.arc(n.x, n.y!, r * 3.2, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
      }
      ctx.beginPath(); ctx.arc(n.x, n.y!, r, 0, Math.PI * 2);
      if (verified) { ctx.fillStyle = pc; ctx.fill(); ctx.lineWidth = 1.2 / k; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.stroke(); }
      else if (n.grade === 'DICTIONARY') { ctx.fillStyle = rgba(pc, 0.42); ctx.fill(); ctx.lineWidth = 0.8 / k; ctx.strokeStyle = rgba(pc, 0.7); ctx.stroke(); }
      else { ctx.fillStyle = 'rgba(21,22,26,1)'; ctx.fill(); ctx.lineWidth = 1.4 / k; ctx.strokeStyle = n.grade === 'DRAFT' ? '#c46686' : '#e8875a'; ctx.stroke(); }
      if (n === hv || match || n.id === fid) { ctx.beginPath(); ctx.arc(n.x, n.y!, r + 4 / k + 2, 0, Math.PI * 2); ctx.strokeStyle = n.id === fid ? 'rgba(255,255,255,.95)' : 'rgba(240,180,41,.85)'; ctx.lineWidth = 1.2 / k; ctx.stroke(); }
      ctx.globalAlpha = 1;
      // LOD label candidates
      const strong = n === hv || match || n.id === fid || (!!fid && !!neigh?.has(n.id));
      if (strong || la || k > 2.2 || (verified && k > 1.1) || n.deg >= 14) if (!dimmed) labels.push({ n, r, strong });
    }
    for (const { n, r, strong } of labels) {
      const text = strong || k > 2.2 ? (n.title.length > 42 ? n.title.slice(0, 40) + '…' : n.title) : (n.id.split('/').pop() || n.id);
      ctx.font = `${(strong ? 11 : 10) / k}px ${SANS}`; ctx.textAlign = 'center';
      ctx.fillStyle = strong ? '#f2f3f5' : rgba('#c9ccd3', Math.min(1, 0.35 + (k - 1) * 0.5));
      ctx.fillText(text, n.x!, n.y! + r + 11 / k);
    }
    ctx.restore();
  }, []);

  const schedule = useCallback(() => { cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(draw); }, [draw]);

  // ── position cache ──────────────────────────────────────────────────────
  const savePositions = useCallback(() => {
    try {
      const pos: Record<string, [number, number]> = {};
      for (const n of nodesRef.current) if (n.x != null && n.y != null) pos[n.id] = [Math.round(n.x), Math.round(n.y)];
      localStorage.setItem(posKey, JSON.stringify(pos));
    } catch { /* ignore environments without storage */ }
  }, [posKey]);
  const loadPositions = useCallback((): Record<string, [number, number]> => {
    try { return JSON.parse(localStorage.getItem(posKey) || '{}'); } catch { return {}; }
  }, [posKey]);

  // ── simulation (rebuilt when data changes; existing and cached positions are kept) ──
  const buildSim = useCallback((reheat: boolean) => {
    const nodes = nodesRef.current, links = linksRef.current;
    simRef.current?.stop();
    const a = anchorsRef.current;
    const sim = forceSimulation<GNode>(nodes)
      .force('link', forceLink<GNode, GLink>(links).id((d) => d.id).distance((l) => ((l as GLink).rel === 'part-of' ? 22 : 40)).strength(0.5))
      .force('charge', forceManyBody().strength(-45).distanceMax(260))
      .force('center', forceCenter(0, 0).strength(0.02))
      .force('collide', forceCollide<GNode>().radius((d) => 4 + Math.sqrt(d.deg)))
      .force('x', optsRef.current.cluster ? forceX<GNode>((d) => a[d.domain]?.x ?? 0).strength(0.07) : null)
      .force('y', optsRef.current.cluster ? forceY<GNode>((d) => a[d.domain]?.y ?? 0).strength(0.07) : null)
      .alphaDecay(0.028)
      .alpha(reheat ? 1 : 0.12)
      .on('tick', schedule)
      .on('end', savePositions);
    simRef.current = sim;
  }, [schedule, savePositions]);

  useEffect(() => {
    if (!graph.data) return;
    const prev = new Map(nodesRef.current.map((n) => [n.id, n]));
    const cached = loadPositions();
    const deg = new Map<string, number>();
    for (const l of graph.data.links) { deg.set(l.source, (deg.get(l.source) || 0) + 1); deg.set(l.target, (deg.get(l.target) || 0) + 1); }
    let fresh = 0;
    const nodes: GNode[] = graph.data.nodes.map((n) => {
      const base = prev.get(n.id) || (cached[n.id] ? { id: n.id, x: cached[n.id][0], y: cached[n.id][1] } : (fresh++, { id: n.id }));
      return Object.assign(base, { title: n.title, grade: n.grade, tier: n.tier, type: n.type, domain: n.domain, stale: n.stale, deg: deg.get(n.id) || 0 }) as GNode;
    });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links: GLink[] = graph.data.links.filter((l) => byId.has(l.source) && byId.has(l.target)).map((l) => ({ source: byId.get(l.source)!, target: byId.get(l.target)!, rel: l.rel, cross: l.cross }));
    const neigh = new Map<string, Set<string>>();
    for (const l of links) { const s = (l.source as GNode).id, t = (l.target as GNode).id; (neigh.get(s) ?? neigh.set(s, new Set()).get(s)!).add(t); (neigh.get(t) ?? neigh.set(t, new Set()).get(t)!).add(s); }
    nodesRef.current = nodes; linksRef.current = links; neighborsRef.current = neigh;
    // if the cache mostly matches, warm up gently; if many nodes are new, start from scratch
    buildSim(fresh > nodes.length * 0.3);
    return () => { simRef.current?.stop(); };
  }, [graph.data, buildSim, loadPositions]);

  useEffect(() => { buildSim(false); }, [cluster, buildSim]); // cluster toggle → swap forces only

  // ── focus: camera move (600ms) + neighbor highlight ──
  const flyTo = useCallback((n: GNode, k = 2.4) => {
    cancelAnimationFrame(flyRef.current);
    const from = { ...view.current }; const to = { x: -(n.x ?? 0) * k, y: -(n.y ?? 0) * k, k };
    const t0 = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / 600); const e = 1 - Math.pow(1 - t, 3);
      view.current = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e };
      schedule();
      if (t < 1) flyRef.current = requestAnimationFrame(step);
    };
    flyRef.current = requestAnimationFrame(step);
  }, [schedule]);
  const focusNode = useCallback((id: string | null) => {
    setFocus(id);
    if (!id) { schedule(); return; }
    const n = nodesRef.current.find((x) => x.id === id);
    if (n) flyTo(n);
  }, [flyTo, schedule]);

  // deep link #/graph/<id> → focus once data arrives
  useEffect(() => { if (route.screen === 'graph' && route.rest && graph.data) focusNode(route.rest); }, [route.rest, graph.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // search Enter → first matching node
  const onSearchKey = (ev: React.KeyboardEvent) => {
    if (ev.key === 'Escape') { setQ(''); focusNode(null); return; }
    if (ev.key !== 'Enter') return;
    const query = qRef.current; if (!query) return;
    const hit = nodesRef.current.find((n) => n.id.toLowerCase().includes(query)) || nodesRef.current.find((n) => n.title.toLowerCase().includes(query));
    if (hit) focusNode(hit.id);
  };
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') focusNode(null); }; addEventListener('keydown', h); return () => removeEventListener('keydown', h); }, [focusNode]);

  // ── live graph: attach node events of running jobs ──
  const activeRun = sources.data?.find((s) => s.activeRun)?.activeRun ?? null;
  const activeDomain = sources.data?.find((s) => s.activeRun)?.domain ?? '';
  useEffect(() => {
    if (!activeRun) return;
    const stop = api.events(activeRun, (e) => {
      if (e.type !== 'node') return;
      if (tier && e.tier !== tier) return;
      const existing = nodesRef.current.find((n) => n.id === e.id);
      if (existing) { existing.grade = e.grade; existing.born = performance.now(); schedule(); return; }
      const a = anchorsRef.current[activeDomain] ?? { x: 0, y: 0 };
      const n: GNode = { id: e.id, title: e.title, grade: e.grade, tier: e.tier, type: e.nodeType, domain: activeDomain, stale: false, deg: 0, born: performance.now(), x: a.x + (Math.random() - .5) * 60, y: a.y + (Math.random() - .5) * 60 };
      nodesRef.current.push(n);
      simRef.current?.nodes(nodesRef.current).alpha(0.3).restart();
    }, () => { graph.refetch(); });
    return stop;
  }, [activeRun, activeDomain, tier]); // eslint-disable-line react-hooks/exhaustive-deps

  // halo animation frame (while any node has `born`)
  useEffect(() => {
    let id = 0;
    const loop = () => { if (nodesRef.current.some((n) => n.born)) draw(); id = requestAnimationFrame(loop); };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [draw]);

  useEffect(() => { const ro = new ResizeObserver(schedule); if (wrapRef.current) ro.observe(wrapRef.current); return () => ro.disconnect(); }, [schedule]);
  useEffect(() => { schedule(); }, [q, onlyVerified, labelsAlways, focus, schedule]);

  // ── input ────────────────────────────────────────────────────────────
  const toWorld = (ev: { clientX: number; clientY: number }) => {
    const cv = canvasRef.current!; const b = cv.getBoundingClientRect();
    const { x, y, k } = view.current;
    return { wx: (ev.clientX - b.left - b.width / 2 - x) / k, wy: (ev.clientY - b.top - b.height / 2 - y) / k, cx: ev.clientX - b.left, cy: ev.clientY - b.top };
  };
  const pick = (wx: number, wy: number) => {
    let best: GNode | null = null, bd = (10 / view.current.k) ** 2;
    const ov = optsRef.current.onlyVerified;
    for (const n of nodesRef.current) { if (n.x == null || (ov && n.grade !== 'VERIFIED')) continue; const d = (n.x - wx) ** 2 + (n.y! - wy) ** 2; if (d < bd) { bd = d; best = n; } }
    return best;
  };
  const onMove = (ev: React.MouseEvent) => {
    const { wx, wy, cx, cy } = toWorld(ev);
    const d = drag.current;
    if (d) {
      d.moved = true;
      if (d.node) { d.node.fx = wx; d.node.fy = wy; simRef.current?.alpha(0.15).restart(); }
      else if (d.panning) { view.current.x = d.vx + (ev.clientX - d.sx); view.current.y = d.vy + (ev.clientY - d.sy); schedule(); }
      return;
    }
    const n = pick(wx, wy);
    if (n !== hover.current) { hover.current = n; setHoverInfo(n ? { n, x: cx, y: cy } : null); schedule(); }
    else if (n) setHoverInfo({ n, x: cx, y: cy });
  };
  const onDown = (ev: React.MouseEvent) => {
    const { wx, wy } = toWorld(ev);
    const n = pick(wx, wy);
    drag.current = { node: n, sx: ev.clientX, sy: ev.clientY, moved: false, panning: !n, vx: view.current.x, vy: view.current.y };
  };
  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (d.node) { d.node.fx = null; d.node.fy = null; }
    if (!d.moved && d.node) focusNode(d.node.id === focusRef.current ? null : d.node.id);
    else if (!d.moved && !d.node && focusRef.current) focusNode(null);
  };
  const onDbl = (ev: React.MouseEvent) => { const { wx, wy } = toWorld(ev); const n = pick(wx, wy); if (n) go('nodes', n.id); };
  const onWheel = (ev: React.WheelEvent) => {
    cancelAnimationFrame(flyRef.current);
    const { cx, cy } = toWorld(ev);
    const cv = canvasRef.current!; const w = cv.clientWidth, h = cv.clientHeight;
    const v = view.current; const k2 = Math.max(0.15, Math.min(8, v.k * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)));
    const px = cx - w / 2, py = cy - h / 2;
    v.x = px - (px - v.x) * (k2 / v.k); v.y = py - (py - v.y) * (k2 / v.k); v.k = k2; schedule();
  };
  const fit = () => {
    const ns = nodesRef.current.filter((n) => n.x != null && (!onlyVerified || n.grade === 'VERIFIED'));
    const cv = canvasRef.current; if (!cv || !ns.length) return;
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const n of ns) { minx = Math.min(minx, n.x!); maxx = Math.max(maxx, n.x!); miny = Math.min(miny, n.y!); maxy = Math.max(maxy, n.y!); }
    const k = Math.max(0.15, Math.min(3, 0.9 * Math.min(cv.clientWidth / (maxx - minx + 80), cv.clientHeight / (maxy - miny + 80))));
    view.current = { x: -((minx + maxx) / 2) * k, y: -((miny + maxy) / 2) * k, k }; schedule();
  };
  const relayout = () => { try { localStorage.removeItem(posKey); } catch { /* noop */ } for (const n of nodesRef.current) { n.x = undefined; n.y = undefined; n.vx = 0; n.vy = 0; } view.current = { x: 0, y: 0, k: 1 }; focusNode(null); buildSim(true); };

  const tiers = useMemo(() => [...new Set(graph.data?.nodes.map((n) => n.tier) ?? [])].sort(), [graph.data]);
  const counts = useMemo(() => {
    const g: Record<string, number> = {}; const d: Record<string, number> = {};
    for (const n of graph.data?.nodes ?? []) { g[n.grade] = (g[n.grade] || 0) + 1; d[n.domain] = (d[n.domain] || 0) + 1; }
    return { g, d };
  }, [graph.data]);
  const focusNodeInfo = focus ? nodesRef.current.find((n) => n.id === focus) : null;

  return (
    <>
      <div className="flex items-center gap-3 shrink-0 flex-wrap">
        <h1 className="text-[15px] font-semibold tracking-tight">Graph</h1>
        <span className="mono text-[11px] text-muted">{graph.data?.nodes.length ?? 0} nodes · {graph.data?.links.length ?? 0} links</span>
        {activeRun && <span className="inline-flex items-center gap-1.5 text-[11px] text-amber"><span className="live-dot" />growing</span>}
        <span className="ml-auto flex items-center gap-2 flex-wrap">
          <Input value={q} onChange={setQ} onKeyDown={onSearchKey} placeholder="Search id / title — Enter focuses, Esc clears" className="w-64" />
          <Select value={tier} onChange={setTier} options={[{ value: '', label: 'All tiers' }, ...tiers.map((t) => ({ value: t, label: t }))]} />
          <Select value={source} onChange={setSource} options={[{ value: '', label: 'All sources' }, ...(sources.data ?? []).map((s) => ({ value: s.id, label: s.id }))]} />
          <Btn size="sm" tone={onlyVerified ? 'verify' : 'default'} onClick={() => setOnlyVerified((v) => !v)} title="Only nodes verified by a person">VERIFIED only</Btn>
          <Btn size="sm" tone={labelsAlways ? 'primary' : 'default'} onClick={() => setLabelsAlways((v) => !v)} title="Show titles regardless of zoom">Labels</Btn>
          <Btn size="sm" tone={cluster ? 'primary' : 'default'} onClick={() => setCluster((v) => !v)} title="Cluster by partition">Cluster</Btn>
          <Btn size="sm" onClick={fit}>Fit</Btn>
          <Btn size="sm" onClick={relayout} title="Clear the position cache and lay out from scratch">Re-layout</Btn>
        </span>
      </div>
      <Panel pad={false} className="flex-1" title="Knowledge graph"
        right={<span className="flex items-center gap-3 mono text-[10px] text-muted">
          {Object.entries(counts.d).sort().map(([d, n]) => <span key={d} className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: partitionColor(d) }} />{d} {n}</span>)}
          <span className="text-dim">|</span>
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-ink" style={{ boxShadow: '0 0 6px 1px rgba(255,255,255,.6)' }} />{GRADE_LABEL.VERIFIED} {counts.g.VERIFIED || 0}</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-muted/50" />{GRADE_LABEL.DICTIONARY} {counts.g.DICTIONARY || 0}</span>
          {(counts.g.INFERRED || counts.g.DRAFT) ? <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full border border-orange" />{GRADE_LABEL.INFERRED}/{GRADE_LABEL.DRAFT} {(counts.g.INFERRED || 0) + (counts.g.DRAFT || 0)}</span> : null}
          <span className="text-dim">Wheel zoom · drag pan · click focus · double-click detail</span>
        </span>}>
        <div ref={wrapRef} className="relative h-full w-full">
          <canvas ref={canvasRef} className="h-full w-full block cursor-grab active:cursor-grabbing" onMouseMove={onMove} onMouseDown={onDown} onMouseUp={onUp} onDoubleClick={onDbl} onMouseLeave={() => { onUp(); hover.current = null; setHoverInfo(null); schedule(); }} onWheel={onWheel} />
          {graph.data && graph.data.nodes.length === 0 && <div className="absolute inset-0"><Empty>No nodes — run a source from the Pipeline</Empty></div>}
          {focusNodeInfo && (
            <div className="absolute left-3 top-3 rounded-md border border-line bg-bg2/95 px-3 py-2 text-[11px] max-w-[380px] rise">
              <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: partitionColor(focusNodeInfo.domain) }} /><span className="mono text-ink truncate">{focusNodeInfo.id}</span></div>
              <div className="text-muted mt-0.5">{focusNodeInfo.title}</div>
              <div className="mt-1 flex items-center gap-2 mono text-[10px] text-dim">{focusNodeInfo.grade} · {focusNodeInfo.domain} · {focusNodeInfo.tier} · neighbors {neighborsRef.current.get(focusNodeInfo.id)?.size ?? 0}
                <Btn size="sm" tone="ghost" onClick={() => go('nodes', focusNodeInfo.id)}>Detail ↗</Btn><Btn size="sm" tone="ghost" onClick={() => focusNode(null)}>Clear (Esc)</Btn></div>
            </div>
          )}
          {hoverInfo && (
            <div className="absolute pointer-events-none rounded-md border border-line bg-bg2/95 px-2.5 py-2 text-[11px] max-w-[320px] rise" style={{ left: hoverInfo.x + 12, top: hoverInfo.y + 12 }}>
              <div className="mono text-ink truncate">{hoverInfo.n.id}</div>
              <div className="text-muted truncate">{hoverInfo.n.title}</div>
              <div className="mt-1 flex items-center gap-2 mono text-[10px]"><span style={{ color: partitionColor(hoverInfo.n.domain) }}>{hoverInfo.n.domain}</span><span className="text-dim">{hoverInfo.n.grade} · {hoverInfo.n.tier} · {hoverInfo.n.type} · deg {hoverInfo.n.deg}</span>{hoverInfo.n.stale && <span className="text-stale">stale</span>}</div>
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
