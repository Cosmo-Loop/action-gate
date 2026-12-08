/**
 * The Graph screen's model and rules, without a browser: everything here is plain arithmetic over what GET /api/kb/graph
 * returned, so test/ui-logic.test.mjs can run it.
 *  · buildModel       the server's nodes and links as typed arrays: degree, neighbours, partition, grade, mark size
 *  · markStyle, paint the form and the colour of every mark and link
 *  · nodeStates       what stands out and what recedes when a node is chosen, hovered, or left out by a filter
 *  · labelOrder, chooseLabels   the few nodes that are named, and where
 *  · nextInDirection  the arrow keys: the nearest node that way on the canvas
 *  · matchMask        search, tier, source and grade filters
 * A partition is a hue; a grade is a form, never a hue: VERIFIED a disc with a ring, DICTIONARY a dot, INFERRED a ring with
 * a pip, DRAFT a dashed ring. Where the nodes stand is lib/graph-layout.ts; the point of view, lib/graph-camera.ts.
 */
import type { GraphData, NodeSummary } from './api';
import { waitKindOf } from './review';

export const GRADE_ORDER = ['VERIFIED', 'DICTIONARY', 'INFERRED', 'DRAFT'] as const;
export const G_VERIFIED = 0, G_DICTIONARY = 1, G_INFERRED = 2, G_DRAFT = 3, G_OTHER = 4;
export const gradeCode = (g: string): number => { const i = (GRADE_ORDER as readonly string[]).indexOf(g); return i < 0 ? G_OTHER : i; };

/** A node with this many links or more is a hub: it is labelled before its leaves and pushes other hubs away. */
export const HUB_DEGREE = 3;
/** F_WAIT: the node waits for a person (lib/review.ts waitKindOf); F_AGAIN: it waits as verify again, not as pending review. */
export const F_WAIT = 1, F_STALE = 2, F_HUB = 4, F_AGAIN = 8;

export interface GraphModel {
  n: number; m: number;
  nodes: NodeSummary[];
  index: Map<string, number>;
  /** partition ids in drawing order: the server's order first, then partitions it did not list */
  parts: string[];
  partCount: number[];
  part: Uint16Array;
  grade: Uint8Array;
  /** links drawn at the node, both directions */
  deg: Uint32Array;
  /** mark radius in world units */
  r: Float32Array;
  flags: Uint8Array;
  label: string[];
  /** lower-cased id and title: what the search box matches */
  hay: string[];
  ls: Uint32Array; lt: Uint32Array; lcross: Uint8Array; lrel: string[];
  /** neighbours in compressed rows: node i's are adjNode[adjStart[i] .. adjStart[i + 1]), each with its link and direction */
  adjStart: Uint32Array; adjNode: Uint32Array; adjLink: Uint32Array; adjOut: Uint8Array;
  gradeCount: number[];
  /** nodes that wait for a person: `pending` review and verify `again`, each node in one of the two */
  waits: number; pending: number; again: number; stale: number;
  /** from this many links on a node is among the most linked of this graph (about one in twelve, at least eight nodes): the hubs named first */
  labelDeg: number;
  /** changes when the set of nodes or links changes: a layout belongs to one signature */
  signature: string;
}

/**
 * The mark radius of a node, in world units: leaves are small, a node that holds links grows with the root of their number
 * (a node of a few hundred links is several times a leaf), a verified node is never small.
 */
export function nodeRadius(deg: number, grade: number): number {
  const r = Math.min(18, 1.7 + 0.62 * Math.sqrt(deg));
  return grade === G_VERIFIED ? Math.max(3, r * 1.2) : r;
}

/**
 * The short name a label shows, always from the id, so that every label is written the same way (lower case, as ids are):
 * the last part of the id; for a section (`<file>-s<n>-<slug of its heading>`) the slug of its heading alone, without the
 * number the heading begins with ("3. Threat model" is `threat-model`: a numbered title says nothing away from its document).
 * `title` is read only to tell whether the heading begins with a number.
 */
export function shortLabel(id: string, title = '', max = 30): string {
  const tail = id.slice(id.lastIndexOf('/') + 1); const h = tail.lastIndexOf('#');
  let s = h >= 0 && h < tail.length - 1 ? tail.slice(h + 1) : tail;
  const sec = /-s\d+-(.+)$/.exec(tail);
  if (sec) {
    const i = title.lastIndexOf(' › '); const heading = (i >= 0 ? title.slice(i + 3) : title).trim();
    const ord = /^(\d+(?:\.\d+)*)[.)]?\s+\S/.exec(heading);
    let slug = sec[1];
    if (ord) for (let k = ord[1].split('.').length; k > 0 && /^\d+-./.test(slug); k--) slug = slug.replace(/^\d+-/, '');
    s = slug || s;
  }
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** An id too long for its row keeps its head and its tail, where the telling parts are. */
export function middleEllipsis(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.max(4, Math.min(10, Math.floor((max - 1) * 0.38))); const tail = Math.max(4, max - 1 - head);
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`;
}

function hash(s: string, h: number): number { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

/**
 * The graph as the screen uses it. `order` is the server's partition order (GET /api/kb/partitions); `marked` the ids of the
 * nodes that carry the verify-again mark (GET /api/kb/nodes?reverify=true). What waits for a person is decided per node by
 * the one rule every screen uses (lib/review.ts waitKindOf): a draft or an observed node nobody has reviewed, or a marked one.
 * A link whose end is not among the nodes, and a link from a node to itself, is not drawn.
 */
export function buildModel(data: GraphData, order: readonly string[], marked: ReadonlySet<string> = new Set()): GraphModel {
  const nodes = data.nodes; const n = nodes.length;
  const index = new Map<string, number>(); for (let i = 0; i < n; i++) index.set(nodes[i].id, i);
  const seen = new Set(nodes.map((x) => x.domain));
  const parts = [...order.filter((p) => seen.has(p)), ...[...seen].filter((p) => !order.includes(p)).sort()];
  const partIdx = new Map(parts.map((p, i) => [p, i]));
  const part = new Uint16Array(n), grade = new Uint8Array(n), flags = new Uint8Array(n);
  const partCount = parts.map(() => 0); const gradeCount = [0, 0, 0, 0, 0];
  const label: string[] = new Array(n), hay: string[] = new Array(n);
  let waitN = 0, againN = 0, staleN = 0, sig = 2166136261;
  for (let i = 0; i < n; i++) {
    const x = nodes[i];
    const p = partIdx.get(x.domain)!; part[i] = p; partCount[p]++;
    const g = gradeCode(x.grade); grade[i] = g; gradeCount[g]++;
    const kind = waitKindOf(x, marked.has(x.id));
    if (kind) { flags[i] |= F_WAIT; waitN++; if (kind === 'reverify') { flags[i] |= F_AGAIN; againN++; } }
    if (x.stale) { flags[i] |= F_STALE; staleN++; }
    label[i] = shortLabel(x.id, x.title);
    hay[i] = `${x.id} ${x.title}`.toLowerCase();
    sig = hash(x.id, sig);
  }
  const src: number[] = [], dst: number[] = [], rel: string[] = [], cross: number[] = [];
  for (const l of data.links) {
    const a = index.get(l.source), b = index.get(l.target);
    if (a === undefined || b === undefined || a === b) continue;
    src.push(a); dst.push(b); rel.push(l.rel); cross.push(part[a] !== part[b] ? 1 : 0);
  }
  const m = src.length;
  const ls = Uint32Array.from(src), lt = Uint32Array.from(dst), lcross = Uint8Array.from(cross);
  const deg = new Uint32Array(n);
  for (let e = 0; e < m; e++) { deg[ls[e]]++; deg[lt[e]]++; sig = Math.imul(sig ^ (ls[e] * 31 + lt[e]), 16777619) >>> 0; }
  const adjStart = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) adjStart[i + 1] = adjStart[i] + deg[i];
  const fill = adjStart.slice(0, n);
  const adjNode = new Uint32Array(2 * m), adjLink = new Uint32Array(2 * m), adjOut = new Uint8Array(2 * m);
  for (let e = 0; e < m; e++) {
    const a = ls[e], b = lt[e];
    let k = fill[a]++; adjNode[k] = b; adjLink[k] = e; adjOut[k] = 1;
    k = fill[b]++; adjNode[k] = a; adjLink[k] = e; adjOut[k] = 0;
  }
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) { r[i] = nodeRadius(deg[i], grade[i]); if (deg[i] >= HUB_DEGREE) flags[i] |= F_HUB; }
  const ranked = Array.from(deg).sort((a, b) => b - a);
  const labelDeg = Math.max(HUB_DEGREE, ranked[Math.min(n, Math.max(8, Math.min(60, Math.round(n * 0.08)))) - 1] ?? HUB_DEGREE);
  return { n, m, nodes, index, parts, partCount, part, grade, deg, r, flags, label, hay, ls, lt, lcross, lrel: rel, adjStart, adjNode, adjLink, adjOut,
    gradeCount, waits: waitN, pending: waitN - againN, again: againN, stale: staleN, labelDeg, signature: `${n}:${m}:${sig.toString(36)}` };
}

export interface Neighbour { i: number; /** relations of links from the node to this neighbour */ out: string[]; /** relations of links from this neighbour to the node */ in: string[] }
/** The nodes linked to node i, each once, with the relations in both directions; ordered by grade, then id. */
export function neighboursOf(g: GraphModel, i: number): Neighbour[] {
  const by = new Map<number, Neighbour>();
  for (let k = g.adjStart[i]; k < g.adjStart[i + 1]; k++) {
    const j = g.adjNode[k]; let nb = by.get(j); if (!nb) by.set(j, nb = { i: j, out: [], in: [] });
    const rel = g.lrel[g.adjLink[k]]; const list = g.adjOut[k] ? nb.out : nb.in;
    if (!list.includes(rel)) list.push(rel);
  }
  return [...by.values()].sort((a, b) => g.grade[a.i] - g.grade[b.i] || (g.nodes[a.i].id < g.nodes[b.i].id ? -1 : 1));
}
/** How a relation reads from the selected node: `→ refs` out, `← part-of` in, `↔ refs` both ways. */
export function relationText(nb: Neighbour): string {
  const both = nb.out.filter((r) => nb.in.includes(r));
  const parts = [...both.map((r) => `↔ ${r}`), ...nb.out.filter((r) => !both.includes(r)).map((r) => `→ ${r}`), ...nb.in.filter((r) => !both.includes(r)).map((r) => `← ${r}`)];
  return parts.join(' · ');
}

// ── what a mark looks like ─────────────────────────────────────────────────────────────────────────────────────────────────
/** A node's state on the canvas, as the shaders read it (lib/graph-gl.ts). */
export const S_PLAIN = 0, S_DIM = 1, S_NEAR = 2, S_FOCUS = 3, S_CURSOR = 4, S_GHOST = 5;
/** Flags of a mark: a ring in the person's orange around it (verify again); it keeps the larger dot at any distance. */
export const M_AGAIN = 1, M_STRONG = 2;
/** The last byte of a link's colour when it joins two partitions: such a link is dashed, in the wire's colour. */
export const LINK_CROSS = 255;

export type RGB = readonly [number, number, number];
/** A CSS colour as three numbers from 0 to 1: `#rgb`, `#rrggbb`, `rgb(r, g, b)` / `rgb(r g b)`. null for anything else. */
export function rgbOf(css: string): [number, number, number] | null {
  const s = css.trim(); let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [parseInt(m[1][0] + m[1][0], 16) / 255, parseInt(m[1][1] + m[1][1], 16) / 255, parseInt(m[1][2] + m[1][2], 16) / 255];
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s);
  if (m) return [parseInt(m[1].slice(0, 2), 16) / 255, parseInt(m[1].slice(2, 4), 16) / 255, parseInt(m[1].slice(4, 6), 16) / 255];
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
  return m ? [Math.min(255, +m[1]) / 255, Math.min(255, +m[2]) / 255, Math.min(255, +m[3]) / 255] : null;
}

/** The form and the flags of every mark (two numbers per node), and 1 for every node that keeps the larger dot. */
export function markStyle(g: GraphModel): { style: Float32Array; strong: Uint8Array } {
  const style = new Float32Array(g.n * 2), strong = new Uint8Array(g.n);
  for (let i = 0; i < g.n; i++) {
    const keep = g.grade[i] === G_VERIFIED || (g.flags[i] & F_WAIT) !== 0; strong[i] = keep ? 1 : 0;
    style[i * 2] = g.grade[i]; style[i * 2 + 1] = ((g.flags[i] & F_AGAIN) ? M_AGAIN : 0) | (keep ? M_STRONG : 0);
  }
  return { style, strong };
}

export interface Palette { canvas: RGB; wire: RGB; verified: RGB; person: RGB; /** one hue per partition, in the model's order */ parts: readonly RGB[] }
/** How much of its hue a node carries: a leaf a little less, a node that holds many links all of it. Never so little that
 *  a mark falls under 3:1 against the ground (test/ui-logic.test.mjs measures it for every hue, in both themes). */
export const toneOf = (deg: number): number => Math.min(1, 0.88 + 0.03 * Math.sqrt(deg));
/**
 * The colour of every mark and every link (four bytes each). A partition is a hue: a node carries its partition's, fuller
 * the more links it holds. Two things are not a partition's hue: a VERIFIED node is ink, and a node pending review is the
 * person's orange (a node to verify again keeps its own colour inside an orange ring, drawn by the shader). A stale node
 * is half as strong. A link takes most of its partition's hue; one between two partitions takes none and is marked.
 */
export function paint(g: GraphModel, p: Palette): { nodes: Uint8Array; links: Uint8Array } {
  const nodes = new Uint8Array(g.n * 4), links = new Uint8Array(g.m * 4); const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let i = 0; i < g.n; i++) {
    const pending = (g.flags[i] & (F_WAIT | F_AGAIN)) === F_WAIT;
    const base = pending ? p.person : g.grade[i] === G_VERIFIED ? p.verified : p.parts[g.part[i]] ?? p.wire;
    const t = (pending || g.grade[i] === G_VERIFIED ? 1 : toneOf(g.deg[i])) * ((g.flags[i] & F_STALE) ? 0.5 : 1);
    for (let c = 0; c < 3; c++) nodes[i * 4 + c] = byte(p.canvas[c] + (base[c] - p.canvas[c]) * t);
    nodes[i * 4 + 3] = 255;
  }
  for (let e = 0; e < g.m; e++) {
    if (g.lcross[e]) { for (let c = 0; c < 3; c++) links[e * 4 + c] = byte(p.wire[c]); links[e * 4 + 3] = LINK_CROSS; continue; }
    const hue = p.parts[g.part[g.ls[e]]] ?? p.wire; for (let c = 0; c < 3; c++) links[e * 4 + c] = byte(p.wire[c] + (hue[c] - p.wire[c]) * 0.8);
  }
  return { nodes, links };
}

export interface CanvasState { sel: number; hover: number; /** the node the keyboard is on; -1 while the pointer is in use */ cursor: number; /** the filter */ on: Uint8Array | null }
/**
 * The state of every node. A node the filter left out is a ghost and nothing else. With a node chosen, that node and the
 * nodes linked to it stand out and the rest recedes; the node under the pointer and the one the keyboard is on are ringed.
 */
export function nodeStates(g: GraphModel, s: CanvasState, out: Float32Array = new Float32Array(g.n)): Float32Array {
  const sel = s.sel >= 0 && s.sel < g.n ? s.sel : -1; out.fill(sel >= 0 ? S_DIM : S_PLAIN);
  if (sel >= 0) { for (let q = g.adjStart[sel]; q < g.adjStart[sel + 1]; q++) out[g.adjNode[q]] = S_NEAR; out[sel] = S_FOCUS; }
  if (s.hover >= 0 && s.hover < g.n && s.hover !== sel) out[s.hover] = sel >= 0 ? S_NEAR : S_FOCUS;
  if (s.cursor >= 0 && s.cursor < g.n && s.cursor !== sel) out[s.cursor] = S_CURSOR;
  if (s.on) for (let i = 0; i < g.n; i++) if (!s.on[i]) out[i] = S_GHOST;
  return out;
}
/** 1 for every link both of whose ends the filter kept. */
export function linksOn(g: GraphModel, on: Uint8Array | null): Float32Array {
  const out = new Float32Array(g.m).fill(1); if (on) for (let e = 0; e < g.m; e++) if (!on[g.ls[e]] || !on[g.lt[e]]) out[e] = 0;
  return out;
}
/** The links of node i that are drawn over everything: (i, neighbour) for every neighbour the filter kept, each once. */
export function litLinks(g: GraphModel, i: number, on: Uint8Array | null): Float32Array {
  if (i < 0 || i >= g.n || (on && !on[i])) return new Float32Array(0);
  const seen = new Set<number>(); const out: number[] = [];
  for (let q = g.adjStart[i]; q < g.adjStart[i + 1]; q++) { const j = g.adjNode[q]; if (seen.has(j) || (on && !on[j])) continue; seen.add(j); out.push(i, j); }
  return Float32Array.from(out);
}

// ── labels ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Up to this many waiting nodes, every one of them is named. */
export const WAIT_NAMED = 40;
/** A waiting node that is named at any distance: one to verify again, or any waiting node while they are few. */
export const waitNamed = (g: GraphModel, i: number): boolean => (g.flags[i] & F_AGAIN) !== 0 || ((g.flags[i] & F_WAIT) !== 0 && g.waits <= WAIT_NAMED);
/** Label classes, most important last. */
export const L_HUB = 1, L_VERIFIED = 2, L_NEAR = 3, L_MATCH = 4, L_WAIT = 5, L_TOP = 6;
export interface LabelState { sel: number; cursor: number; /** the filter, and whether a search text is part of it */ on: Uint8Array | null; searching: boolean }
/**
 * The class of node i's label, or -1 when the node gets none. The picture is not there to be read node by node, so few
 * nodes are named: the chosen one and the one the keyboard is on; a node to verify again (and any waiting node while they
 * are few — hundreds of drafts are told by their orange forms); what a search found; the neighbours of the chosen node; a
 * verified node; and the most linked nodes of this graph.
 */
export function labelClass(g: GraphModel, i: number, s: LabelState, near: Uint8Array | null): number {
  if (s.on && !s.on[i]) return -1;
  if (i === s.sel || i === s.cursor) return L_TOP;
  if (waitNamed(g, i)) return L_WAIT;
  if (s.searching) return L_MATCH;
  if (near && near[i]) return L_NEAR;
  if (g.grade[i] === G_VERIFIED) return L_VERIFIED;
  return g.deg[i] >= g.labelDeg ? L_HUB : -1;
}
/** The nodes that may be named, most important first (class, then links, then order), and the class of each. */
export function labelOrder(g: GraphModel, s: LabelState, max = 900): { ids: Uint32Array; cls: Uint8Array } {
  let near: Uint8Array | null = null;
  if (s.sel >= 0 && s.sel < g.n) { near = new Uint8Array(g.n); for (let q = g.adjStart[s.sel]; q < g.adjStart[s.sel + 1]; q++) near[g.adjNode[q]] = 1; }
  const cand: number[] = []; const cls = new Int8Array(g.n);
  for (let i = 0; i < g.n; i++) { cls[i] = labelClass(g, i, s, near); if (cls[i] >= 0) cand.push(i); }
  cand.sort((a, b) => cls[b] - cls[a] || g.deg[b] - g.deg[a] || a - b); if (cand.length > max) cand.length = max;
  return { ids: Uint32Array.from(cand), cls: Uint8Array.from(cand.map((i) => cls[i])) };
}

export interface LabelBox { x: number; y: number; w: number; h: number }
export interface ShownLabel { i: number; cls: number; x: number; y: number; w: number }
export interface LabelPick {
  ids: Uint32Array; cls: Uint8Array;
  /** every node on the canvas: x, y, depth (negative: behind the camera), mark radius — lib/graph-camera.ts projectAll */
  SX: Float32Array; SY: Float32Array; SW: Float32Array; SR: Float32Array;
  /** the canvas, and the width of node i's label in pixels */
  w: number; h: number; width: (i: number, cls: number) => number;
  /** what is already there: the partitions' captions, the controls that lie over the canvas */
  taken: readonly LabelBox[];
  /** at most this many names; a node chosen elsewhere leaves the hubs and the verified nodes unnamed */
  cap: number; focused: boolean;
  /** in three dimensions: a hub or a verified node deeper than this is not named (it has faded into the ground) */
  maxDepth: number;
}
/** How far inside the canvas a label stays: a name that touches the edge reads as cut off. */
export const LABEL_EDGE = 8;
/**
 * The names drawn in this frame: from the most important on, each beside its mark, where it lies on no name that is
 * already there. A node behind the camera or off the canvas gets none; a hub or a verified node gets one only where its
 * mark is large enough to carry it. The chosen node is named whatever it lies on.
 */
export function chooseLabels(p: LabelPick): ShownLabel[] {
  const out: ShownLabel[] = []; const boxes: LabelBox[] = p.taken.slice(); const H = 13, E = LABEL_EDGE;
  const free = (x: number, y: number, w: number): boolean => { for (const b of boxes) if (x < b.x + b.w && x + w > b.x && y < b.y + b.h && y + H > b.y) return false; return true; };
  for (let k = 0; k < p.ids.length && out.length < p.cap; k++) {
    const i = p.ids[k], cls = p.cls[k];
    if (p.SW[i] < 0 || (cls < L_NEAR && (p.focused || p.SW[i] > p.maxDepth || p.SR[i] < (cls === L_HUB ? 4.2 : 3)))) continue;
    const w = p.width(i, cls), gap = p.SR[i] + (cls === L_TOP ? 8 : 5); const px = p.SX[i], py = p.SY[i];
    if (px < 0 || px > p.w || py < 0 || py > p.h) continue;
    // to the right of the mark, else to its left, else below, else above
    const opts: [number, number][] = [[px + gap, py - H / 2], [px - gap - w, py - H / 2], [px - w / 2, py + gap - 2], [px - w / 2, py - gap - H + 2]];
    let at: [number, number] | null = null;
    for (const [x, y] of opts) { if (x < E || x + w > p.w - E || y < E || y + H > p.h - E) continue; if (cls === L_TOP || free(x - 2, y - 1, w + 4)) { at = [x, y]; break; } }
    if (!at) continue;
    boxes.push({ x: at[0] - 2, y: at[1] - 1, w: w + 4, h: H + 2 }); out.push({ i, cls, x: at[0], y: at[1], w });
  }
  return out;
}

// ── a layout that is remembered ────────────────────────────────────────────────────────────────────────────────────────────
/** Numbers as text, for localStorage: the bytes of the 32-bit floats in base64. */
export function packFloats(a: Float32Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
/** The numbers again; null when the text is not `count` 32-bit floats, or holds a number that is not finite. */
export function unpackFloats(text: unknown, count: number): Float32Array | null {
  if (typeof text !== 'string') return null;
  try {
    const s = atob(text); if (s.length !== count * 4) return null;
    const bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    const out = new Float32Array(bytes.buffer); for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i])) return null;
    return out;
  } catch { return null; }
}

// ── keyboard ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The arrow keys: the nearest node in that direction (a node far off the axis counts as farther). -1 when there is none.
 *  `x` and `y` are where the nodes are on the canvas, so the keys follow what is seen from any point of view. */
export function nextInDirection(x: ArrayLike<number>, y: ArrayLike<number>, n: number, from: number, dir: readonly [number, number], on?: Uint8Array | null): number {
  let best = -1, bs = Infinity; const fx = x[from], fy = y[from];
  for (let i = 0; i < n; i++) {
    if (i === from || (on && !on[i])) continue;
    const dx = x[i] - fx, dy = y[i] - fy; const along = dx * dir[0] + dy * dir[1];
    if (along <= 0) continue;
    const across = Math.abs(dx * dir[1] - dy * dir[0]);
    if (across > along * 1.6) continue;
    const sc = along + across * 2.2;
    if (sc < bs) { bs = sc; best = i; }
  }
  return best;
}

// ── filters ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Filter { q: string; tier: string; source: string; /** grades that are switched off in the legend */ gradesOff: ReadonlySet<string> }
export const filterActive = (f: Filter): boolean => !!(f.q.trim() || f.tier || f.source || f.gradesOff.size);
/** 1 for every node the filter keeps. `on` is null when nothing is filtered. The search matches id and title, any case. */
export function matchMask(g: GraphModel, f: Filter): { on: Uint8Array | null; count: number; first: number } {
  if (!filterActive(f)) return { on: null, count: g.n, first: g.n ? 0 : -1 };
  const q = f.q.trim().toLowerCase(); const on = new Uint8Array(g.n); let count = 0, first = -1, firstId = -1;
  for (let i = 0; i < g.n; i++) {
    const x = g.nodes[i];
    if ((q && !g.hay[i].includes(q)) || (f.tier && x.tier !== f.tier) || (f.source && x.source !== f.source) || f.gradesOff.has(x.grade)) continue;
    on[i] = 1; count++;
    if (first < 0) first = i;
    if (q && firstId < 0 && x.id.toLowerCase().includes(q)) firstId = i;
  }
  // Enter goes to a node whose id matches before one that matches only by its title
  return { on, count, first: firstId >= 0 ? firstId : first };
}
