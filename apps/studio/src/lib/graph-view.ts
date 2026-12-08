/**
 * GraphView — the Graph screen's canvas as one object: the point of view, the pointer and the keyboard, the layout run, the
 * names over the picture and the frame loop. The screen (screens/Graph.tsx) hands it the model and the state that React
 * owns (filter, selection, names on or off, the view) and hears back what the person did.
 *  · Two views of the same graph: in three dimensions, turned around a point; in two, a plane that is only moved over.
 *    Both are drawn by one renderer (lib/graph-gl.ts); changing the view moves every node from one place to the other.
 *  · The layout runs in a worker (graph-worker.ts), the view on show first; positions arrive as it goes and the picture
 *    follows them. Where a worker cannot start, the same loop runs on the page in slices.
 *  · Motion belongs to events — a layout settling, the view changing, the camera going to a node chosen elsewhere, the ring
 *    of a node an ingest run just wrote — and to one thing the person switches: the slow turn of the three-dimensional
 *    view, which stops while a node is chosen, a pointer is down or the keyboard is in the picture. Under
 *    prefers-reduced-motion nothing turns and every final state is shown at once.
 *  · Pointer: wheel comes closer about the pointer; drag turns (three dimensions) or moves (two; with Shift, or the other
 *    mouse buttons, it moves in three as well); a click selects (on empty ground it clears); double-click goes to a node;
 *    two fingers pinch and move. Keyboard, with the canvas focused: arrows move between nodes, Enter selects, Escape
 *    clears, + and - zoom, 0 fits, Shift+arrows move the view.
 *  · Once both layouts have settled they are kept in localStorage (one entry), so the next visit does not lay out again.
 */
import { tokenValue } from './theme';
import { F_AGAIN, F_WAIT, L_MATCH, L_NEAR, L_TOP, L_WAIT, chooseLabels, labelOrder, linksOn, litLinks, markStyle, nextInDirection, nodeStates, packFloats, paint, rgbOf, unpackFloats,
  type GraphModel, type LabelBox, type RGB, type ShownLabel } from './graph';
import { KNEE, KNEE_SLOPE, MIN_MARK, MIN_STRONG, fitDistance, lens, panBy, pickAt, projectAll, projectPoint, unitsPerPx, zoomAbout, type Cam, type Lens } from './graph-camera';
import { GraphGL } from './graph-gl';
import type { Dim, LayoutFrame, LayoutInput } from './graph-layout';

export type LayoutState = 'empty' | 'waiting' | 'settling' | 'settled' | 'unsupported';
export interface ViewEvents {
  /** a node was chosen on the canvas; -1 clears the selection */
  select(i: number): void;
  /** the node under the pointer and where (canvas pixels); -1 when there is none */
  hover(i: number, x: number, y: number): void;
  /** the node the keyboard moved to */
  cursor(i: number): void;
  layout(state: LayoutState): void;
}
export interface Rect { x: number; y: number; w: number; h: number }
export interface Insets { top: number; right: number; bottom: number; left: number }

const CACHE_KEY = 'studio.graph.layout';
/** How long the ring of a node an ingest run just wrote stays, in milliseconds. */
export const HALO_MS = 1800;
/** One turn of the three-dimensional view takes a minute and a half. */
const TURN_PER_MS = (2 * Math.PI) / 90000;
const reduced = (): boolean => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

interface Colors { text: string; text2: string; canvas: string; personText: string; parts: string[]; mono: string;
  bg: RGB; ink: RGB; wire: RGB; person: RGB }

export class GraphView {
  private gl: GraphGL | null = null;
  private octx: CanvasRenderingContext2D | null;
  private g: GraphModel | null = null;
  private dim: Dim = 3; private turn = true;
  private frames: { 2: LayoutFrame | null; 3: LayoutFrame | null } = { 2: null, 3: null };
  private cur: Float32Array = new Float32Array(0); private tgt: Float32Array = new Float32Array(0); private moving = false;
  private centres: Float32Array = new Float32Array(0); private radii: Float32Array = new Float32Array(0);
  private cam: Cam = { yaw: 0.5, pitch: 0.22, dist: 1000, tx: 0, ty: 0, tz: 0 }; private goal: Cam = { ...this.cam };
  private L: Lens | null = null; private sceneR = 500; private fog = 1; private fogGoal = 1;
  private SX: Float32Array = new Float32Array(0); private SY: Float32Array = new Float32Array(0); private SW: Float32Array = new Float32Array(0); private SR: Float32Array = new Float32Array(0);
  private strong: Uint8Array = new Uint8Array(0); private states: Float32Array = new Float32Array(0);
  private w = 0; private h = 0; private dpr = 1;
  private insets: Insets = { top: 44, right: 24, bottom: 24, left: 24 };
  private covers: Rect[] = [];
  private on: Uint8Array | null = null; private searching = false;
  private sel = -1; private hover = -1; private cursor = -1; private keyboard = false;
  private labelsOn = true; private order: { ids: Uint32Array; cls: Uint8Array } | null = null; private shownLabels = new Map<number, { a: number; l: ShownLabel }>();
  private colors: Colors | null = null; private hueTokens: string[] = []; private widths = new Map<string, number>();
  private raf = 0; private last = 0;
  private worker: Worker | null = null; private workerBroken = false; private run = 0; private pending: { input: LayoutInput; dims: Dim[]; animate: boolean } | null = null;
  private state: LayoutState = 'empty'; private shown = false;
  private userMoved = false; private scopeKey = '';
  private born = new Map<number, number>();
  private pointers = new Map<number, { x: number; y: number }>(); private pointer: [number, number] | null = null; private pickDirty = false;
  private drag: { x: number; y: number; moved: boolean; pan: boolean } | null = null;
  private pinch: { d: number; mx: number; my: number; dist: number } | null = null;
  private ro: ResizeObserver; private dead = false;
  private off: (() => void)[] = [];

  constructor(private canvas: HTMLCanvasElement, private over: HTMLCanvasElement, private events: ViewEvents) {
    this.octx = over.getContext('2d');
    try { this.gl = new GraphGL(canvas, { knee: KNEE, slope: KNEE_SLOPE, minMark: MIN_MARK, minStrong: MIN_STRONG }, () => { this.repaint(); if (this.g?.n) this.gl?.setPositions(this.cur); this.invalidate(); }); }
    catch { this.gl = null; }
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      canvas.addEventListener(type, fn as EventListener, opts); this.off.push(() => canvas.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', (e) => this.pointerDown(e)); on('pointermove', (e) => this.pointerMove(e));
    on('pointerup', (e) => this.pointerUp(e, true)); on('pointercancel', (e) => this.pointerUp(e, false));
    on('pointerleave', () => { this.pointer = null; if (!this.pointers.size) this.setHover(-1, 0, 0); });
    on('wheel', (e) => this.wheel(e), { passive: false });
    on('dblclick', (e) => this.doubleClick(e));
    on('contextmenu', (e) => e.preventDefault());
    on('keydown', (e) => this.key(e));
    on('focus', () => { let kb = false; try { kb = canvas.matches(':focus-visible'); } catch { /* an old engine: no keyboard ring until a key is pressed */ } this.keyboard = kb; if (kb) this.startCursor(); this.restate(); });
    on('blur', () => { this.keyboard = false; this.restate(); });
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas);
    // names are drawn with whatever font is ready: draw again once the bundled faces have loaded
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts) { const again = () => { this.widths.clear(); this.invalidate(); }; fonts.ready.then(again).catch(() => {}); fonts.addEventListener?.('loadingdone', again); this.off.push(() => fonts.removeEventListener?.('loadingdone', again)); }
    this.resize();
    if (!this.gl) this.setState('unsupported');
  }

  destroy(): void {
    this.dead = true; this.run++;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect(); for (const f of this.off) f();
    this.worker?.terminate(); this.worker = null; this.gl?.dispose();
  }

  // ── what the screen sets ────────────────────────────────────────────────────────────────────────────────────────────────
  /** A new model. The same nodes and links (only a grade or a mark changed) keep their places; otherwise the nodes that
   *  existed are the start of the new layout, which settles from there. `scopeKey` names the partition scope it belongs to. */
  setModel(g: GraphModel | null, scopeKey: string, hueTokens: string[]): void {
    if (!this.gl) return;
    const prev = this.g; this.hueTokens = hueTokens; this.colors = null; this.widths.clear(); this.shownLabels.clear();
    if (!g || !g.n) {
      this.g = g; this.run++; this.worker?.postMessage({ type: 'stop' }); this.sel = this.hover = this.cursor = -1; this.on = null; this.order = null; this.shown = false;
      this.setState('empty'); this.invalidate(); return;
    }
    if (prev && prev.n === g.n && prev.signature === g.signature && this.scopeKey === scopeKey && this.cur.length === g.n * 3) {
      this.g = g; this.build(); this.restate(); return;
    }
    // what exists: this session's layouts, node by node
    let start: LayoutInput['start'];
    if (prev && prev.n && this.scopeKey === scopeKey && this.shown && this.frames[2] && this.frames[3]) {
      const has = new Uint8Array(g.n), p2 = new Float32Array(g.n * 3), p3 = new Float32Array(g.n * 3); const f2 = this.frames[2].pos, f3 = this.frames[3].pos;
      for (let i = 0; i < g.n; i++) { const j = prev.index.get(g.nodes[i].id); if (j === undefined) continue; has[i] = 1; for (let c = 0; c < 3; c++) { p2[i * 3 + c] = f2[j * 3 + c]; p3[i * 3 + c] = f3[j * 3 + c]; } }
      start = { 2: p2, 3: p3, has };
    }
    const keep = start ? this.cur : null, old = prev;
    this.g = g; this.scopeKey = scopeKey; this.sel = this.hover = this.cursor = -1; this.on = null; this.born.clear();
    this.cur = new Float32Array(g.n * 3); this.tgt = new Float32Array(g.n * 3);
    this.SX = new Float32Array(g.n); this.SY = new Float32Array(g.n); this.SW = new Float32Array(g.n).fill(-1); this.SR = new Float32Array(g.n); this.states = new Float32Array(g.n);
    this.build();
    const cached = start ? null : this.loadCache(scopeKey, g);
    if (cached) { this.frames = cached; this.run++; this.show(cached[this.dim]!, true); this.setState('settled'); this.restate(); return; }
    this.frames = { 2: null, 3: null };
    // a node that had a place keeps it on screen until the new layout moves it
    if (keep && old && start) for (let i = 0; i < g.n; i++) { const j = old.index.get(g.nodes[i].id); if (j !== undefined) for (let c = 0; c < 3; c++) this.cur[i * 3 + c] = this.tgt[i * 3 + c] = keep[j * 3 + c]; }
    this.shown = !!start; this.layout(start);
    this.restate();
  }

  /** Forget every position and lay out from scratch. */
  relayout(): void {
    try { localStorage.removeItem(CACHE_KEY); } catch { /* nothing was kept */ }
    if (!this.g?.n || !this.gl) return;
    this.userMoved = false; this.frames = { 2: null, 3: null }; this.layout(undefined);
  }

  setMask(on: Uint8Array | null, searching: boolean): void { this.on = on; this.searching = searching; if (this.hover >= 0 && on && !on[this.hover]) this.setHover(-1, 0, 0); if (this.g && this.gl) this.gl.setLinksOn(linksOn(this.g, on)); this.restate(); }
  setLabels(on: boolean): void { this.labelsOn = on; this.invalidate(); }
  setTheme(): void { this.colors = null; this.repaint(); this.invalidate(); }
  setCovers(rects: Rect[]): void { this.covers = rects; this.invalidate(); }
  setInsets(i: Insets): void { const same = i.top === this.insets.top && i.right === this.insets.right && i.bottom === this.insets.bottom && i.left === this.insets.left; this.insets = i; if (!same && !this.userMoved && this.g?.n && this.shown) this.fitGoal(-1, !this.L); this.invalidate(); }
  /** Select a node (-1 = none). With `reveal`, the camera goes to it when it is out of sight or too small to tell. */
  setSelection(i: number, reveal = false): void {
    const g = this.g; this.sel = g && i >= 0 && i < g.n ? i : -1;
    if (this.sel >= 0 && this.keyboard) this.cursor = this.sel;
    this.restate();
    if (reveal && this.sel >= 0) this.reveal(this.sel, true);
  }
  /** A node an ingest run just wrote: it carries a ring that fades. */
  markBorn(i: number): void { if (reduced() || i < 0) return; this.born.set(i, performance.now()); this.invalidate(); }
  /** Three dimensions or two. Every node moves from its place in one to its place in the other. */
  setMode(dim: Dim): void {
    if (dim === this.dim) return; this.dim = dim; this.fogGoal = dim === 3 ? 1 : 0; this.shownLabels.clear();
    if (dim === 2) { this.goal.yaw = Math.round(this.cam.yaw / (2 * Math.PI)) * 2 * Math.PI; this.goal.pitch = 0; } else if (Math.abs(this.goal.pitch) < 0.05) this.goal.pitch = 0.22;
    // nothing is on show yet (the view a person chose earlier, set before the first picture): there is nothing to move from
    if (!this.shown || reduced()) { this.cam.yaw = this.goal.yaw; this.cam.pitch = this.goal.pitch; this.fog = this.fogGoal; }
    const f = this.frames[dim];
    if (f && this.g?.n) { this.tgt.set(f.pos); this.moving = true; if (f.done) this.setState('settled'); else this.setState('settling'); } else if (this.g?.n) this.setState(this.shown ? 'settling' : 'waiting');
    this.userMoved = false; if (f) this.fitGoal(-1, false);
    this.invalidate();
  }
  /** Whether the three-dimensional view turns by itself. */
  setTurn(on: boolean): void { this.turn = on; this.invalidate(); }

  zoomBy(f: number): void { if (!this.L) return; this.userMoved = true; this.goal.dist = this.clampDist(this.goal.dist / f); this.invalidate(); }
  /** Fit the whole graph, or one partition, into the canvas. */
  fit(part = -1): void { if (!this.g?.n) return; this.userMoved = part >= 0; this.fitGoal(part, false); this.invalidate(); }
  layoutState(): LayoutState { return this.state; }

  // ── what the marks look like ────────────────────────────────────────────────────────────────────────────────────────────
  /** The graph's own buffers: sizes, forms, links. */
  private build(): void {
    const g = this.g!, gl = this.gl!; const { style, strong } = markStyle(g); this.strong = strong;
    const ends = new Float32Array(g.m * 2); for (let e = 0; e < g.m; e++) { ends[e * 2] = g.ls[e]; ends[e * 2 + 1] = g.lt[e]; }
    gl.setGraph(g.n, g.m, g.r, style, ends); gl.setLinksOn(linksOn(g, this.on)); gl.setPositions(this.cur);
    this.repaint();
  }
  private repaint(): void {
    const g = this.g; if (!g?.n || !this.gl) return; const c = this.colors ??= this.resolveColors();
    const parts = c.parts.map((x) => rgbOf(x) ?? c.wire);
    const { nodes, links } = paint(g, { canvas: c.bg, wire: c.wire, verified: c.ink, person: c.person, parts });
    this.gl.setColors(nodes, links); this.gl.setStates(this.states);
  }
  private resolveColors(): Colors {
    const v = (name: string) => tokenValue(name) || 'currentColor'; const rgb = (name: string, or: RGB): RGB => rgbOf(v(name)) ?? or;
    return { text: v('--text'), text2: v('--text-2'), canvas: v('--canvas'), personText: v('--person-text'), parts: this.hueTokens.map(v), mono: tokenValue('--font-mono') || 'monospace',
      bg: rgb('--canvas', [1, 1, 1]), ink: rgb('--g-verified', [0, 0, 0]), wire: rgb('--wire', [0.5, 0.5, 0.5]), person: rgb('--person-line', [1, 0.4, 0]) };
  }
  /** States, the links of the node that is held, and the nodes that may be named: after anything that changes them. */
  private restate(): void {
    const g = this.g; if (!g?.n || !this.gl) { this.invalidate(); return; }
    nodeStates(g, { sel: this.sel, hover: this.hover, cursor: this.keyboard ? this.cursor : -1, on: this.on }, this.states); this.gl.setStates(this.states);
    const lit = litLinks(g, this.sel >= 0 ? this.sel : this.hover, this.on); this.gl.setLit(lit, lit.length / 2);
    this.order = labelOrder(g, { sel: this.sel, cursor: this.keyboard ? this.cursor : -1, on: this.on, searching: this.searching });
    this.invalidate();
  }

  // ── layout ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  private layout(start: LayoutInput['start']): void {
    const g = this.g!; const animate = !reduced();
    const input: LayoutInput = { n: g.n, P: g.parts.length, part: g.part, deg: g.deg, r: g.r, ls: g.ls, lt: g.lt, start };
    this.setState(animate || this.shown ? 'settling' : 'waiting');
    this.start(input, [this.dim, this.dim === 3 ? 2 : 3], animate);
    this.invalidate();
  }
  private start(input: LayoutInput, dims: Dim[], animate: boolean): void {
    const run = ++this.run; this.pending = { input, dims, animate };
    const w = this.workerBroken ? null : this.ensureWorker();
    if (w) { w.postMessage({ type: 'start', run, input, dims, animate }); return; }
    void import('./graph-layout').then(({ driveLayout }) => { if (this.run === run && !this.dead) driveLayout(input, dims, animate, (f) => this.onLayout(run, f), () => this.run === run && !this.dead, 12); });
  }
  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    try {
      const w = new Worker(new URL('./graph-worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<{ run: number; frame: LayoutFrame }>) => this.onLayout(e.data.run, e.data.frame);
      // a worker that cannot load: the same run, on the page
      w.onerror = () => { this.workerBroken = true; this.worker?.terminate(); this.worker = null; const p = this.pending; if (p && !this.dead && !(this.frames[2]?.done && this.frames[3]?.done)) this.start(p.input, p.dims, p.animate); };
      return this.worker = w;
    } catch { this.workerBroken = true; return null; }
  }
  /** A frame of a layout run: of the view on show it moves the picture, of the other it is kept for when the view changes. */
  private onLayout(run: number, f: LayoutFrame): void {
    if (run !== this.run || this.dead || !this.g || f.pos.length !== this.g.n * 3) return;
    this.frames[f.dim] = f;
    if (f.dim === this.dim) { this.show(f, !this.shown); if (f.done) this.setState('settled'); else if (this.state === 'waiting') this.setState('settling'); }
    if (this.frames[2]?.done && this.frames[3]?.done) { this.pending = null; this.saveCache(); }
  }
  /** Take a frame as where the nodes are going; `jump` puts them there at once (the first frame, a remembered layout). */
  private show(f: LayoutFrame, jump: boolean): void {
    this.tgt.set(f.pos);
    if (jump || reduced()) { this.cur.set(f.pos); this.centres = Float32Array.from(f.centres); this.radii = Float32Array.from(f.radii); this.gl?.setPositions(this.cur); }
    if (this.centres.length !== f.centres.length) { this.centres = Float32Array.from(f.centres); this.radii = Float32Array.from(f.radii); }
    const first = !this.shown; this.shown = true; this.moving = true;
    if (!this.userMoved) this.fitGoal(-1, first);
    this.invalidate();
  }
  private setState(s: LayoutState): void { if (s !== this.state) { this.state = s; this.events.layout(s); } }

  private loadCache(key: string, g: GraphModel): { 2: LayoutFrame; 3: LayoutFrame } | null {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') as { key?: string; sig?: string; p2?: string; p3?: string; c2?: number[]; c3?: number[]; r2?: number[]; r3?: number[] } | null;
      if (!c || c.key !== key || c.sig !== g.signature) return null;
      const P = g.parts.length; const out: Partial<Record<Dim, LayoutFrame>> = {};
      for (const dim of [2, 3] as const) {
        const pos = unpackFloats(dim === 2 ? c.p2 : c.p3, g.n * 3), ce = dim === 2 ? c.c2 : c.c3, ra = dim === 2 ? c.r2 : c.r3;
        if (!pos || !Array.isArray(ce) || !Array.isArray(ra) || ce.length !== P * 3 || ra.length !== P || ![...ce, ...ra].every(Number.isFinite)) return null;
        out[dim] = { dim, pos, centres: Float32Array.from(ce), radii: Float32Array.from(ra), done: true, tick: 0, ticks: 0 };
      }
      return out as { 2: LayoutFrame; 3: LayoutFrame };
    } catch { return null; }
  }
  private saveCache(): void {
    const g = this.g, a = this.frames[2], b = this.frames[3]; if (!g || !a || !b) return;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ key: this.scopeKey, sig: g.signature, p2: packFloats(a.pos), p3: packFloats(b.pos), c2: Array.from(a.centres), r2: Array.from(a.radii), c3: Array.from(b.centres), r3: Array.from(b.radii) })); }
    catch { /* remembering a layout is a convenience: without storage it is computed again */ }
  }

  // ── camera ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** The part of the canvas nothing covers. */
  private room(): { w: number; h: number; shift: { x: number; y: number } } {
    const s = this.insets; return { w: Math.max(40, this.w - s.left - s.right), h: Math.max(40, this.h - s.top - s.bottom), shift: { x: (s.left - s.right) / 2, y: (s.top - s.bottom) / 2 } };
  }
  private clampDist(d: number): number { return Math.max(this.sceneR * 0.02, Math.min(this.sceneR * 7, d)); }
  /** Where the camera goes to hold the graph (or one partition) as the nodes are going to stand. `jump` goes there at once. */
  private fitGoal(part: number, jump: boolean): void {
    const g = this.g; if (!g?.n || !this.w) return; const p = this.tgt;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < g.n; i++) { if (part >= 0 && g.part[i] !== part) continue; const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    if (!Number.isFinite(x0)) return;
    const hx = (x1 - x0) / 2 + 30, hy = (y1 - y0) / 2 + 40, hz = (z1 - z0) / 2; const r = this.room();
    if (part < 0) this.sceneR = Math.max(60, Math.hypot(hx, hy, hz));
    this.goal.tx = (x0 + x1) / 2; this.goal.ty = (y0 + y1) / 2; this.goal.tz = (z0 + z1) / 2; this.goal.dist = fitDistance(hx, hy, hz, r.w, r.h, this.dim);
    if (jump || reduced()) { this.cam.dist = this.goal.dist; this.cam.tx = this.goal.tx; this.cam.ty = this.goal.ty; this.cam.tz = this.goal.tz; }
  }
  /** Bring a node into the part of the canvas that nothing covers; go closer when it is too far to tell. */
  private reveal(i: number, closer: boolean): void {
    if (!this.g || !this.w) return; const p = this.tgt; const s = this.insets;
    // (a layout that was remembered is on show before its first frame is drawn: the lens is made here then)
    const L = this.L ?? lens(this.goal, this.w, this.h, this.sceneR, this.room().shift);
    const [px, py, depth] = projectPoint(L, p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    const inside = depth > 0 && px > s.left + 30 && px < this.w - s.right - 30 && py > s.top + 30 && py < this.h - s.bottom - 30;
    const small = depth > 0 ? (this.g.r[i] * L.focal) / depth < 2.4 : true;
    if (inside && !(closer && small)) return;
    this.userMoved = true; this.goal.tx = p[i * 3]; this.goal.ty = p[i * 3 + 1]; this.goal.tz = p[i * 3 + 2];
    if (closer && small) this.goal.dist = this.clampDist(Math.min(this.goal.dist, (this.g.r[i] * L.focal) / 5));
    if (reduced()) Object.assign(this.cam, this.goal);
    this.invalidate();
  }

  // ── pointer ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
  private at(e: { clientX: number; clientY: number }): [number, number] { const b = this.canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
  private project(): void { const g = this.g; if (!g?.n || !this.L) return; projectAll(this.L, this.cur, g.r, this.strong, g.n, this.SX, this.SY, this.SW, this.SR); }
  /** The node at a point of the canvas. */
  private pick(px: number, py: number): number { const g = this.g; if (!g?.n || !this.shown || !this.L) return -1; return pickAt(px, py, g.n, this.SX, this.SY, this.SW, this.SR, this.on); }
  private setHover(i: number, px: number, py: number): void {
    const changed = i !== this.hover; this.hover = i;
    this.canvas.style.cursor = i >= 0 ? 'pointer' : this.drag?.moved ? 'grabbing' : '';
    if (changed) this.restate();
    if (changed || i >= 0) this.events.hover(i, px, py);
  }
  private pointerDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button > 2) return;
    const [px, py] = this.at(e); this.pointers.set(e.pointerId, { x: px, y: py }); this.keyboard = false;
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
    if (this.pointers.size === 1) this.drag = { x: px, y: py, moved: false, pan: this.dim === 2 || e.shiftKey || (e.pointerType === 'mouse' && e.button !== 0) };
    else if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, dist: this.goal.dist }; this.drag = null; }
    this.restate();
  }
  private pointerMove(e: PointerEvent): void {
    const [px, py] = this.at(e); const p = this.pointers.get(e.pointerId);
    if (!p) { if (e.pointerType === 'mouse') { this.pointer = [px, py]; this.pickDirty = true; this.invalidate(); } return; }
    p.x = px; p.y = py; const L = this.L; if (!L) return;
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y) || 1; const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zoomAbout(this.goal, L, this.clampDist((this.goal.dist * this.pinch.d) / d), mx, my); panBy(this.goal, L, mx - this.pinch.mx, my - this.pinch.my);
      this.pinch.d = d; this.pinch.mx = mx; this.pinch.my = my; Object.assign(this.cam, this.goal); this.userMoved = true; this.invalidate(); return;
    }
    const d = this.drag; if (!d) return;
    if (!d.moved && Math.hypot(px - d.x, py - d.y) > 4) { d.moved = true; this.setHover(-1, 0, 0); this.canvas.style.cursor = 'grabbing'; }
    if (!d.moved) return;
    const dx = px - d.x, dy = py - d.y; d.x = px; d.y = py; this.userMoved = true;
    if (d.pan) { panBy(this.goal, L, dx, dy); this.cam.tx = this.goal.tx; this.cam.ty = this.goal.ty; this.cam.tz = this.goal.tz; }
    else { this.goal.yaw -= dx * 0.0052; this.goal.pitch = Math.max(-1.45, Math.min(1.45, this.goal.pitch + dy * 0.0052)); this.cam.yaw = this.goal.yaw; this.cam.pitch = this.goal.pitch; }
    this.invalidate();
  }
  private pointerUp(e: PointerEvent, click: boolean): void {
    if (!this.pointers.has(e.pointerId)) return;
    const [px, py] = this.at(e); const d = this.drag; const single = this.pointers.size === 1;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (!this.pointers.size) { this.drag = null; this.canvas.style.cursor = ''; this.invalidate(); }
    if (click && single && d && !d.moved && (e.pointerType !== 'mouse' || e.button === 0)) { this.project(); this.events.select(this.pick(px, py)); }
  }
  private wheel(e: WheelEvent): void {
    if (!this.g?.n || !this.L) return;
    e.preventDefault(); const [px, py] = this.at(e); const unit = e.deltaMode === 1 ? 16 : 1;
    const f = Math.max(0.5, Math.min(2, Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0016))));
    zoomAbout(this.goal, this.L, this.clampDist(this.goal.dist / f), px, py); this.userMoved = true;
    if (reduced()) Object.assign(this.cam, this.goal);
    this.invalidate();
  }
  private doubleClick(e: MouseEvent): void {
    if (!this.g?.n) return; const [px, py] = this.at(e); this.project(); const i = this.pick(px, py);
    if (i >= 0) { this.events.select(i); this.reveal(i, true); this.goal.tx = this.tgt[i * 3]; this.goal.ty = this.tgt[i * 3 + 1]; this.goal.tz = this.tgt[i * 3 + 2]; this.userMoved = true; this.invalidate(); } else this.fit();
  }

  // ── keyboard ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** 1 for every node the keyboard can go to: in front of the camera and kept by the filter. */
  private reachable(): Uint8Array { const n = this.g!.n; const ok = new Uint8Array(n); for (let i = 0; i < n; i++) ok[i] = this.SW[i] > 0 && (!this.on || this.on[i]) ? 1 : 0; return ok; }
  private startCursor(): void {
    const g = this.g; if (!g?.n || this.cursor >= 0 || !this.L) return;
    if (this.sel >= 0) this.cursor = this.sel;
    else { this.project(); const r = this.room(); this.cursor = pickAt(r.shift.x + this.w / 2, r.shift.y + this.h / 2, g.n, this.SX, this.SY, this.SW, this.SR, this.on, Infinity); }
    if (this.cursor >= 0) this.events.cursor(this.cursor);
  }
  private key(e: KeyboardEvent): void {
    const g = this.g; if (!g?.n || !this.L || e.altKey || e.ctrlKey || e.metaKey) return;
    const dir = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] } as Record<string, [number, number]>)[e.key];
    if (dir) {
      e.preventDefault(); this.keyboard = true;
      if (e.shiftKey) { this.userMoved = true; panBy(this.goal, this.L, -dir[0] * 80, -dir[1] * 80); if (reduced()) Object.assign(this.cam, this.goal); this.invalidate(); return; }
      this.project();
      if (this.cursor < 0 || (this.on && !this.on[this.cursor])) { this.cursor = -1; this.startCursor(); }
      else { const next = nextInDirection(this.SX, this.SY, g.n, this.cursor, dir, this.reachable()); if (next >= 0) { this.cursor = next; this.events.cursor(next); } }
      if (this.cursor >= 0) this.reveal(this.cursor, false);
      this.restate(); return;
    }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.keyboard = true; if (this.cursor < 0) this.startCursor(); if (this.cursor >= 0) this.events.select(this.cursor); this.restate(); return; }
    if (e.key === 'Escape') { if (this.sel >= 0) { e.preventDefault(); this.events.select(-1); } return; }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); this.zoomBy(1.25); } else if (e.key === '-' || e.key === '_') { e.preventDefault(); this.zoomBy(0.8); } else if (e.key === '0') { e.preventDefault(); this.fit(); }
  }

  // ── frames ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  private invalidate(): void { if (!this.raf && !this.dead) this.raf = requestAnimationFrame((t) => { this.raf = 0; this.frame(t); }); }
  private resize(): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight; const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (!w || !h) return; // hidden (another screen is in front): keep what was drawn, and draw nothing until it is back
    if (w === this.w && h === this.h && dpr === this.dpr) { this.invalidate(); return; }
    const first = !this.w; this.w = w; this.h = h; this.dpr = dpr;
    for (const c of [this.canvas, this.over]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    if (this.g?.n && this.shown && (first || !this.userMoved)) this.fitGoal(-1, true);
    this.last = 0; this.invalidate();
  }
  /** Does the three-dimensional view turn by itself right now? */
  private turning(): boolean { return this.dim === 3 && this.turn && this.shown && !this.pointers.size && this.sel < 0 && !this.keyboard && !reduced(); }
  private frame(t: number): void {
    if (this.dead || !this.w || !this.gl) return;
    if (!this.canvas.clientWidth) { this.last = 0; return; }
    const dt = this.last ? Math.min(80, t - this.last) : 16; this.last = t; let busy = false;
    const c = this.colors ??= this.resolveColors(); const g = this.g;
    if (!g?.n || !this.shown) { this.gl.clear(c.bg); this.octx?.clearRect(0, 0, this.over.width, this.over.height); this.last = 0; return; }
    const calm = reduced();
    if (this.moving) {
      const f = this.frames[this.dim]; const a = calm ? 1 : 1 - Math.exp(-dt / (f?.done ? 260 : 130)); let max = 0; const cur = this.cur, tgt = this.tgt;
      for (let i = 0; i < cur.length; i++) { const d = tgt[i] - cur[i]; cur[i] += d * a; const ad = d < 0 ? -d : d; if (ad > max) max = ad; }
      if (f && f.centres.length === this.centres.length) { for (let i = 0; i < this.centres.length; i++) this.centres[i] += (f.centres[i] - this.centres[i]) * a; for (let i = 0; i < this.radii.length; i++) this.radii[i] += (f.radii[i] - this.radii[i]) * a; }
      if (max < 0.03 && (!f || f.done)) { cur.set(tgt); this.moving = false; }
      this.gl.setPositions(cur); busy = true;
    }
    if (this.turning()) { const d = dt * TURN_PER_MS; this.goal.yaw += d; this.cam.yaw += d; busy = true; }
    { const a = calm ? 1 : 1 - Math.exp(-dt / 170); const cam = this.cam, goal = this.goal;
      for (const k of ['yaw', 'pitch', 'dist', 'tx', 'ty', 'tz'] as const) { const d = goal[k] - cam[k]; if (Math.abs(d) > (k === 'yaw' || k === 'pitch' ? 1e-5 : Math.max(1e-4, cam.dist * 1e-5))) { cam[k] += d * a; busy = true; } else cam[k] = goal[k]; }
      const fd = this.fogGoal - this.fog; if (Math.abs(fd) > 0.002) { this.fog += fd * a; busy = true; } else this.fog = this.fogGoal; }
    const room = this.room(); const L = this.L = lens(this.cam, this.w, this.h, this.sceneR, room.shift, this.L ?? undefined);
    this.project();
    if (this.pointer && !this.drag && (this.pickDirty || busy)) { this.pickDirty = false; this.setHover(this.pick(this.pointer[0], this.pointer[1]), this.pointer[0], this.pointer[1]); }
    const range = Math.min(this.sceneR, Math.max(this.cam.dist * 0.9, this.sceneR * 0.3));
    const fog: [number, number, number] = [this.cam.dist - range * 0.55, this.cam.dist + range * 1.25, this.fog * 0.8];
    const closer = Math.max(1, Math.min(1.9, 0.7 + 0.42 * (this.sceneR / this.cam.dist)));
    const strongLinks = g.m <= 600 ? 2.4 : g.m <= 4000 ? 1.5 : 1;        // few links: each is the full wire
    this.gl.draw({ pv: L.pv, near: L.near, w: this.w, h: this.h, dpr: this.dpr, focal: L.focal, fog, bg: c.bg, ink: c.ink, person: c.person, wire: c.wire,
      linkAlpha: Math.min(0.9, 0.28 * closer * strongLinks), linkLen: 46 * closer * strongLinks, focus: this.sel >= 0 });
    if (this.overlay(c, L, fog[1] - (fog[1] - fog[0]) * 0.38, dt)) busy = true;
    if (busy) this.invalidate(); else this.last = 0;
  }

  /** The names, the partitions' captions and the rings of new nodes, over the picture. Returns true while something fades. */
  private overlay(c: Colors, L: Lens, maxDepth: number, dt: number): boolean {
    const ctx = this.octx, g = this.g!; if (!ctx) return false; let busy = false;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, this.w, this.h); ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    const taken: LabelBox[] = this.covers.map((o) => ({ x: o.x - 2, y: o.y - 2, w: o.w + 4, h: o.h + 4 }));
    // captions: the partition's square, its name, how many nodes — above its cluster, wherever the camera stands
    for (let p = 0; p < g.parts.length && this.centres.length === g.parts.length * 3; p++) {
      const R = this.radii[p] * 1.06; const [sx, sy, depth] = projectPoint(L, this.centres[p * 3] + L.up[0] * R, this.centres[p * 3 + 1] + L.up[1] * R, this.centres[p * 3 + 2] + L.up[2] * R);
      if (depth < 0 || sx < 30 || sx > this.w - 30 || sy < 16 || sy > this.h - 10) continue;
      const name = g.parts[p], count = `${g.partCount[p].toLocaleString('en-US')} ${g.partCount[p] === 1 ? 'node' : 'nodes'}`;
      ctx.font = `600 12px ${c.mono}`; const nw = ctx.measureText(name).width; ctx.font = `400 12px ${c.mono}`; const cw = ctx.measureText(count).width;
      const tw = 15 + nw + 8 + cw, x0 = Math.round(Math.max(8, Math.min(this.w - tw - 8, sx - tw / 2))), y0 = Math.round(Math.max(18, sy - 10));
      if (taken.some((b) => x0 < b.x + b.w && x0 + tw > b.x && y0 - 12 < b.y + b.h && y0 + 4 > b.y)) continue;
      taken.push({ x: x0 - 4, y: y0 - 13, w: tw + 8, h: 19 });
      ctx.fillStyle = c.parts[p] ?? c.text2; ctx.fillRect(x0, y0 - 9, 9, 9);
      ctx.lineWidth = 4; ctx.strokeStyle = c.canvas; ctx.font = `600 12px ${c.mono}`; ctx.strokeText(name, x0 + 15, y0); ctx.fillStyle = c.text; ctx.fillText(name, x0 + 15, y0);
      ctx.font = `400 12px ${c.mono}`; ctx.strokeText(count, x0 + 15 + nw + 8, y0); ctx.fillStyle = c.text2; ctx.fillText(count, x0 + 15 + nw + 8, y0);
    }
    // a node an ingest run wrote a moment ago: a neutral ring that fades (machine activity never borrows the orange)
    if (this.born.size) {
      ctx.strokeStyle = c.text; ctx.lineWidth = 1.5;
      for (const [i, at] of this.born) { const age = performance.now() - at; if (age >= HALO_MS || i >= g.n) { this.born.delete(i); continue; } if (this.SW[i] < 0) continue;
        const a = 1 - age / HALO_MS; ctx.globalAlpha = a * 0.8; ctx.beginPath(); ctx.arc(this.SX[i], this.SY[i], this.SR[i] + 6 + (1 - a) * 12, 0, Math.PI * 2); ctx.stroke(); }
      ctx.globalAlpha = 1; busy = busy || this.born.size > 0;
    }
    // names: the few nodes that carry one, each fading in and out as the picture turns
    const font = (cls: number) => `${cls === L_TOP ? '600 12px' : '400 11px'} ${c.mono}`;
    const width = (i: number, cls: number): number => { const key = `${cls === L_TOP ? 1 : 0}\n${g.label[i]}`; let w = this.widths.get(key); if (w === undefined) { ctx.font = font(cls); w = ctx.measureText(g.label[i]).width; this.widths.set(key, w); } return w; };
    const want = this.labelsOn && this.order ? chooseLabels({ ids: this.order.ids, cls: this.order.cls, SX: this.SX, SY: this.SY, SW: this.SW, SR: this.SR, w: this.w, h: this.h, width, taken,
      cap: 44, focused: this.sel >= 0, maxDepth: this.dim === 3 ? maxDepth : Infinity }) : [];
    const seen = new Set<number>(); const step = reduced() ? 1 : dt / 140;
    for (const l of want) { seen.add(l.i); const e = this.shownLabels.get(l.i); if (e) { e.l = l; if (e.a < 1) { e.a = Math.min(1, e.a + step); busy = true; } } else { this.shownLabels.set(l.i, { a: l.cls >= L_NEAR ? 1 : Math.min(1, step), l }); busy = true; } }
    for (const [i, e] of this.shownLabels) {
      if (!seen.has(i)) { e.a -= step * 1.6; if (e.a <= 0 || this.SW[i] < 0) { this.shownLabels.delete(i); continue; } busy = true; const gap = this.SR[i] + 5; e.l = { ...e.l, x: this.SX[i] + gap, y: this.SY[i] - 6.5 }; }
      const l = e.l; ctx.globalAlpha = e.a; ctx.font = font(l.cls); ctx.lineWidth = 3.5; ctx.strokeStyle = c.canvas;
      const x = Math.round(l.x), y = Math.round(l.y + 10); ctx.strokeText(g.label[i], x, y);
      ctx.fillStyle = l.cls === L_TOP ? c.text : l.cls === L_WAIT || ((g.flags[i] & F_WAIT) && (g.flags[i] & F_AGAIN)) ? c.personText : l.cls === L_MATCH ? c.text : c.text2; ctx.fillText(g.label[i], x, y);
    }
    ctx.globalAlpha = 1;
    return busy;
  }
}
