/**
 * The Graph screen's layout: where every node stands, in three dimensions or in two. Plain arithmetic over typed arrays, so
 * it runs in a worker (graph-worker.ts), on the page where a worker cannot start, and in test/ui-logic.test.mjs.
 *  · A node with a single link is a leaf of the node it hangs on and is not simulated: it is set on a sphere around that
 *    node (three dimensions) or on a sunflower disc (two). More than half of a knowledge base is such leaves — a document's
 *    sections, a module's symbols — so the simulation runs on what is left, the nodes that hold the structure.
 *  · Those repel each other at any distance and are held by their links, partition by partition (a link between two
 *    partitions pulls nothing). The pull towards the middle grows with what a node repels with: without that, every separate
 *    piece of one size would settle at one distance, in rings.
 *  · Repulsion between every pair is exact up to a few thousand simulated nodes; beyond that it is a Barnes–Hut tree, so the
 *    cost of a tick grows with n·log n, not with n². It is the costly part and changes slowly, so it is computed every
 *    other tick and kept in between.
 *  · Whole partitions are then set beside each other: the largest in the middle, the others around it, as close as the
 *    radius that holds nine tenths of each allows.
 *  · Nothing is random: the same graph gives the same picture. A layout that existed (the graph grew by a few nodes) is
 *    taken as the start, and settles from there instead of from scratch.
 */

export type Dim = 2 | 3;

export interface LayoutInput {
  n: number;
  /** number of partitions */
  P: number;
  part: Uint16Array; deg: Uint32Array;
  /** mark radius of each node, in world units */
  r: Float32Array;
  ls: Uint32Array; lt: Uint32Array;
  /** an earlier layout to start from: xyz per node for each dimension, and 1 for every node that has a place in it */
  start?: { 2?: Float32Array; 3?: Float32Array; has: Uint8Array };
  ticks?: number;
}
export interface LayoutFrame {
  dim: Dim;
  /** xyz per node (z is 0 in two dimensions) */
  pos: Float32Array;
  /** xyz of each partition's middle, and the radius that holds nine tenths of it */
  centres: Float32Array; radii: Float32Array;
  done: boolean; tick: number; ticks: number;
}

const GOLD = Math.PI * (3 - Math.sqrt(5));
/** From this many simulated nodes in one partition on, repulsion goes through the tree. */
export const TREE_FROM = 1800;
const THETA2 = 0.72;
const TICKS = 220, WARM_TICKS = 70;
/** Repulsion and pull to the middle, by dimension: in a plane the same nodes need more room to stay apart. */
const K3 = 3.2, K2 = 15, GRAV = 0.02, DECAY = 0.6;

export interface Family {
  /** the node a leaf hangs on; -1 for a node that is simulated */
  parent: Int32Array;
  /** leaves in compressed rows: node i's are kid[kidStart[i] .. kidStart[i + 1]) */
  kidStart: Uint32Array; kid: Uint32Array;
}
/**
 * Which nodes are leaves. A node with one link, to a node of its own partition, is a leaf of that node — unless that node
 * has a single link too (a pair): then the one with the smaller index holds the other.
 */
export function familyOf(n: number, part: ArrayLike<number>, deg: ArrayLike<number>, ls: ArrayLike<number>, lt: ArrayLike<number>): Family {
  const only = new Int32Array(n).fill(-1);
  for (let e = 0; e < ls.length; e++) { const a = ls[e], b = lt[e]; if (deg[a] === 1) only[a] = b; if (deg[b] === 1) only[b] = a; }
  const parent = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) { const j = only[i]; if (deg[i] !== 1 || j < 0 || part[j] !== part[i]) continue; if (deg[j] > 1 || i > j) parent[i] = j; }
  const kidStart = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) if (parent[i] >= 0) kidStart[parent[i] + 1]++;
  for (let i = 0; i < n; i++) kidStart[i + 1] += kidStart[i];
  const kid = new Uint32Array(kidStart[n]), fill = kidStart.slice(0, n);
  for (let i = 0; i < n; i++) if (parent[i] >= 0) kid[fill[parent[i]]++] = i;
  return { parent, kidStart, kid };
}

/** How far from its node a ring of k leaves stands: on a sphere the room grows with the square root of their number. */
export const shellRadius = (r: number, k: number, dim: Dim): number => (k ? (dim === 3 ? r + 5 + 3.2 * Math.sqrt(k) : r + 5 + 4.6 * Math.sqrt(k + 0.7)) : r);

/** Leaf c of k around a node at (px, py, pz); `i` is the node's index, which turns each node's leaves differently. */
export function leafAt(out: Float32Array, o: number, i: number, c: number, k: number, r: number, px: number, py: number, pz: number, dim: Dim): void {
  const turn = ((i * 0.7548776662) % 1) * Math.PI * 2;
  if (dim === 2) { const R = r + 5 + 4.6 * Math.sqrt(c + 0.7), ph = c * GOLD + turn; out[o] = px + Math.cos(ph) * R; out[o + 1] = py + Math.sin(ph) * R; out[o + 2] = 0; return; }
  const tilt = (((i * 0.5698402909) % 1) - 0.5) * Math.PI; const ct = Math.cos(tilt), sn = Math.sin(tilt), cu = Math.cos(turn), su = Math.sin(turn);
  const R = shellRadius(r, k, 3); const y = k === 1 ? 0.3 : 1 - (2 * (c + 0.5)) / k, rr = Math.sqrt(Math.max(0, 1 - y * y)), ph = c * GOLD + turn;
  const x1 = rr * Math.cos(ph), z1 = rr * Math.sin(ph); const y2 = y * ct - z1 * sn, z2 = y * sn + z1 * ct;
  out[o] = px + (x1 * cu + z2 * su) * R; out[o + 1] = py + y2 * R; out[o + 2] = pz + (-x1 * su + z2 * cu) * R;
}

/** One partition's simulated nodes. */
interface Body {
  N: number; E: number; ids: number[];
  la: Uint32Array; lb: Uint32Array; len: Float64Array; str: Float64Array; bias: Float64Array;
  /** room a node keeps around it, what it repels with, how hard it is drawn to the middle */
  s: Float64Array; q: Float64Array; pull: Float64Array;
  X: Float64Array; Y: Float64Array; Z: Float64Array; VX: Float64Array; VY: Float64Array; VZ: Float64Array;
  /** repulsion and overlap as last computed */
  RX: Float64Array; RY: Float64Array; RZ: Float64Array; OX: Float64Array; OY: Float64Array; OZ: Float64Array;
  tree: Tree | null;
}

/** A Barnes–Hut tree over one partition's simulated nodes: an octree (in a plane every node has z = 0 and it acts as a quadtree). */
class Tree {
  private cap: number; private used = 0;
  private child: Int32Array; private body: Int32Array; private count: Uint32Array; private leaf: Uint8Array;
  private M: Float64Array; private SX: Float64Array; private SY: Float64Array; private SZ: Float64Array; private SM: Float64Array;
  private CX: Float64Array; private CY: Float64Array; private CZ: Float64Array; private H: Float64Array;
  private stack: Int32Array;
  constructor(n: number) {
    this.cap = Math.max(64, n * 3); const c = this.cap;
    this.child = new Int32Array(c * 8); this.body = new Int32Array(c); this.count = new Uint32Array(c); this.leaf = new Uint8Array(c);
    this.M = new Float64Array(c); this.SX = new Float64Array(c); this.SY = new Float64Array(c); this.SZ = new Float64Array(c); this.SM = new Float64Array(c);
    this.CX = new Float64Array(c); this.CY = new Float64Array(c); this.CZ = new Float64Array(c); this.H = new Float64Array(c);
    this.stack = new Int32Array(4096);
  }
  private grow(): void {
    const c = this.cap * 2; const copy = <T extends Int32Array | Uint32Array | Uint8Array | Float64Array>(a: T, len: number): T => { const b = new (a.constructor as new (n: number) => T)(len); b.set(a); return b; };
    this.child = copy(this.child, c * 8); this.body = copy(this.body, c); this.count = copy(this.count, c); this.leaf = copy(this.leaf, c);
    this.M = copy(this.M, c); this.SX = copy(this.SX, c); this.SY = copy(this.SY, c); this.SZ = copy(this.SZ, c); this.SM = copy(this.SM, c);
    this.CX = copy(this.CX, c); this.CY = copy(this.CY, c); this.CZ = copy(this.CZ, c); this.H = copy(this.H, c); this.cap = c;
  }
  private cell(cx: number, cy: number, cz: number, h: number): number {
    if (this.used >= this.cap) this.grow();
    const c = this.used++; this.child.fill(-1, c * 8, c * 8 + 8); this.body[c] = -1; this.count[c] = 0; this.leaf[c] = 1;
    this.M[c] = this.SX[c] = this.SY[c] = this.SZ[c] = this.SM[c] = 0; this.CX[c] = cx; this.CY[c] = cy; this.CZ[c] = cz; this.H[c] = h;
    return c;
  }
  build(N: number, X: Float64Array, Y: Float64Array, Z: Float64Array, q: Float64Array, s: Float64Array): void {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < N; i++) { if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i]; if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i]; if (Z[i] < z0) z0 = Z[i]; if (Z[i] > z1) z1 = Z[i]; }
    this.used = 0; const h = Math.max(x1 - x0, y1 - y0, z1 - z0) / 2 + 1; this.cell((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, h);
    for (let b = 0; b < N; b++) {
      const xb = X[b], yb = Y[b], zb = Z[b], qb = q[b], sb = s[b]; let c = 0;
      for (let depth = 0; ; depth++) {
        this.M[c] += qb; this.SX[c] += qb * xb; this.SY[c] += qb * yb; this.SZ[c] += qb * zb; if (sb > this.SM[c]) this.SM[c] = sb; this.count[c]++;
        if (this.leaf[c]) {
          if (this.count[c] === 1) { this.body[c] = b; break; }
          if (depth >= 26) break;                    // nodes that share a place stay one body
          const e = this.body[c]; this.body[c] = -1; this.leaf[c] = 0;
          const oe = (X[e] >= this.CX[c] ? 1 : 0) | (Y[e] >= this.CY[c] ? 2 : 0) | (Z[e] >= this.CZ[c] ? 4 : 0); const hh = this.H[c] / 2;
          const ce = this.cell(this.CX[c] + (oe & 1 ? hh : -hh), this.CY[c] + (oe & 2 ? hh : -hh), this.CZ[c] + (oe & 4 ? hh : -hh), hh);
          this.child[c * 8 + oe] = ce; this.M[ce] = q[e]; this.SX[ce] = q[e] * X[e]; this.SY[ce] = q[e] * Y[e]; this.SZ[ce] = q[e] * Z[e]; this.SM[ce] = s[e]; this.count[ce] = 1; this.body[ce] = e;
        }
        const o = (xb >= this.CX[c] ? 1 : 0) | (yb >= this.CY[c] ? 2 : 0) | (zb >= this.CZ[c] ? 4 : 0); let ch = this.child[c * 8 + o];
        if (ch < 0) { const hh = this.H[c] / 2; ch = this.cell(this.CX[c] + (o & 1 ? hh : -hh), this.CY[c] + (o & 2 ? hh : -hh), this.CZ[c] + (o & 4 ? hh : -hh), hh);
          this.child[c * 8 + o] = ch; this.M[ch] = qb; this.SX[ch] = qb * xb; this.SY[ch] = qb * yb; this.SZ[ch] = qb * zb; this.SM[ch] = sb; this.count[ch] = 1; this.body[ch] = b; break; }
        c = ch;
      }
    }
  }
  /** Repulsion (into R) and overlap (into O) on every node. A far cell acts as one body in its centre of charge; a cell is
   *  opened when it is near for its size, or near enough to hold a node that could touch this one. */
  forces(S: Body, K: number, dim: Dim): void {
    const { N, X, Y, Z, q, s, RX, RY, RZ, OX, OY, OZ } = S; let stack = this.stack;
    for (let i = 0; i < N; i++) {
      const xi = X[i], yi = Y[i], zi = Z[i], qi = q[i] * K, si = s[i]; let fx = 0, fy = 0, fz = 0, ox = 0, oy = 0, oz = 0; let top = 0; stack[top++] = 0;
      while (top) {
        const c = stack[--top]; const m = this.M[c];
        if (this.leaf[c]) {
          const j = this.body[c];
          if (this.count[c] === 1) {
            if (j === i) continue;
            let dx = X[j] - xi, dy = Y[j] - yi, dz = Z[j] - zi; let d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < 1e-4) { const a = i < j ? i : j, b = i < j ? j : i; dx = 0.11 * (((a * 7 + b) % 9) - 4) || 0.07; dy = 0.11 * (((a + b * 5) % 9) - 4) || 0.05; dz = dim === 3 ? 0.11 * (((a * 3 + b * 2) % 9) - 4) || 0.03 : 0; if (j < i) { dx = -dx; dy = -dy; dz = -dz; } d2 = dx * dx + dy * dy + dz * dz; }
            const f = (qi * q[j]) / d2; fx -= dx * f; fy -= dy * f; fz -= dz * f;
            const min = si + s[j]; if (d2 < min * min) { const d = Math.sqrt(d2), g = ((min - d) / d) * 0.3; ox -= dx * g; oy -= dy * g; oz -= dz * g; }
            continue;
          }
          // several nodes in one place: one body, without this node when it is among them
          const h = this.H[c]; const inside = Math.abs(xi - this.CX[c]) <= h && Math.abs(yi - this.CY[c]) <= h && Math.abs(zi - this.CZ[c]) <= h;
          const mm = inside ? m - q[i] : m; if (mm <= 1e-9) continue;
          let dx = (inside ? (this.SX[c] - q[i] * xi) : this.SX[c]) / mm - xi, dy = (inside ? (this.SY[c] - q[i] * yi) : this.SY[c]) / mm - yi, dz = (inside ? (this.SZ[c] - q[i] * zi) : this.SZ[c]) / mm - zi;
          // the others stand where this node stands: each node of the place is sent its own way
          let d2 = dx * dx + dy * dy + dz * dz; if (d2 < 1e-4) { dx = (i % 2 ? 0.09 : -0.09) * (1 + (i % 5)); dy = ((i >> 1) % 2 ? 0.07 : -0.07) * (1 + (i % 3)); dz = dim === 3 ? ((i >> 2) % 2 ? 0.05 : -0.05) * (1 + (i % 4)) : 0; d2 = dx * dx + dy * dy + dz * dz; }
          const f = (qi * mm) / d2; fx -= dx * f; fy -= dy * f; fz -= dz * f;
          continue;
        }
        const dx = this.SX[c] / m - xi, dy = this.SY[c] / m - yi, dz = this.SZ[c] / m - zi; const d2 = dx * dx + dy * dy + dz * dz; const size = this.H[c] * 2; const touch = si + this.SM[c] + size;
        if (size * size < THETA2 * d2 && d2 > touch * touch) { const f = (qi * m) / d2; fx -= dx * f; fy -= dy * f; fz -= dz * f; continue; }
        if (top + 8 > stack.length) { const bigger = new Int32Array(stack.length * 2); bigger.set(stack); this.stack = stack = bigger; }
        const b = c * 8; for (let o = 0; o < 8; o++) { const ch = this.child[b + o]; if (ch >= 0) stack[top++] = ch; }
      }
      RX[i] = fx; RY[i] = fy; RZ[i] = fz; OX[i] = ox; OY[i] = oy; OZ[i] = oz;
    }
  }
}

/** Repulsion and overlap between every pair, exactly. */
function pairForces(S: Body, K: number, dim: Dim): void {
  const { N, X, Y, Z, q, s, RX, RY, RZ, OX, OY, OZ } = S;
  RX.fill(0); RY.fill(0); RZ.fill(0); OX.fill(0); OY.fill(0); OZ.fill(0);
  for (let a = 0; a < N; a++) {
    const ax = X[a], ay = Y[a], az = Z[a], qa = q[a] * K, sa = s[a]; let fx = 0, fy = 0, fz = 0, ox = 0, oy = 0, oz = 0;
    for (let b = a + 1; b < N; b++) {
      let dx = X[b] - ax, dy = Y[b] - ay, dz = Z[b] - az; let d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < 1e-4) { dx = 0.11 * (((a * 7 + b) % 9) - 4) || 0.07; dy = 0.11 * (((a + b * 5) % 9) - 4) || 0.05; dz = dim === 3 ? 0.11 * (((a * 3 + b * 2) % 9) - 4) || 0.03 : 0; d2 = dx * dx + dy * dy + dz * dz; }
      const f = (qa * q[b]) / d2; const px = dx * f, py = dy * f, pz = dz * f; fx -= px; fy -= py; fz -= pz; RX[b] += px; RY[b] += py; RZ[b] += pz;
      const min = sa + s[b];
      if (d2 < min * min) { const d = Math.sqrt(d2), g = ((min - d) / d) * 0.3; const hx = dx * g, hy = dy * g, hz = dz * g; ox -= hx; oy -= hy; oz -= hz; OX[b] += hx; OY[b] += hy; OZ[b] += hz; }
    }
    RX[a] += fx; RY[a] += fy; RZ[a] += fz; OX[a] += ox; OY[a] += oy; OZ[a] += oz;
  }
}
/** For the tests: the forces on one partition's nodes, exactly and through the tree. */
export function repulsionOf(X: Float64Array, Y: Float64Array, Z: Float64Array, q: Float64Array, s: Float64Array, dim: Dim, tree: boolean): { RX: Float64Array; RY: Float64Array; RZ: Float64Array; OX: Float64Array; OY: Float64Array; OZ: Float64Array } {
  const N = X.length; const z = () => new Float64Array(N);
  const S = { N, X, Y, Z, q, s, RX: z(), RY: z(), RZ: z(), OX: z(), OY: z(), OZ: z() } as unknown as Body;
  if (tree) { const t = new Tree(N); t.build(N, X, Y, Z, q, s); t.forces(S, 1, dim); } else pairForces(S, 1, dim);
  return S;
}

export interface Layout {
  ticks: number;
  /** One tick. Returns false once the run has cooled. */
  tick(): boolean;
  frame(done: boolean): LayoutFrame;
}

/** A layout run for one dimension. */
export function createLayout(inp: LayoutInput, dim: Dim): Layout {
  const { n, P, part, deg, r, ls, lt } = inp; const m = ls.length;
  const fam = familyOf(n, part, deg, ls, lt); const { parent, kidStart, kid } = fam;
  const K = dim === 3 ? K3 : K2;
  const local = new Int32Array(n).fill(-1); const groups: { ids: number[]; la: number[]; lb: number[] }[] = [];
  for (let p = 0; p < P; p++) groups.push({ ids: [], la: [], lb: [] });
  for (let i = 0; i < n; i++) if (parent[i] < 0 && part[i] < P) { local[i] = groups[part[i]].ids.length; groups[part[i]].ids.push(i); }
  for (let e = 0; e < m; e++) { const a = ls[e], b = lt[e]; if (a !== b && local[a] >= 0 && local[b] >= 0 && part[a] === part[b]) { groups[part[a]].la.push(local[a]); groups[part[a]].lb.push(local[b]); } }

  const from = inp.start?.[dim], has = inp.start?.has;
  let known = 0, sims = 0; for (let i = 0; i < n; i++) if (local[i] >= 0) { sims++; if (from && has && has[i]) known++; }
  const warm = !!from && sims > 0 && known >= sims * 0.7;
  const ticks = inp.ticks ?? (warm ? WARM_TICKS : TICKS); const alpha0 = warm ? 0.22 : 1;

  const dv = [0, 0, 0];
  /** a direction for the j-th step, the same every time */
  const dirOf = (j: number): void => {
    if (dim === 3) { const y = 1 - 2 * ((j * 0.6180339887 + 0.31) % 1), rr = Math.sqrt(Math.max(0, 1 - y * y)), ph = j * GOLD; dv[0] = rr * Math.cos(ph); dv[1] = y; dv[2] = rr * Math.sin(ph); }
    else { const ph = j * GOLD; dv[0] = Math.cos(ph); dv[1] = Math.sin(ph); dv[2] = 0; }
  };

  const bodies: Body[] = groups.map((gr) => {
    const N = gr.ids.length, E = gr.la.length; const f64 = () => new Float64Array(N);
    const s = f64(), q = f64(), pull = f64(); const cd = new Uint32Array(N);
    for (let j = 0; j < N; j++) { const i = gr.ids[j]; s[j] = shellRadius(r[i], kidStart[i + 1] - kidStart[i], dim) + 3; q[j] = 1 + s[j] / 14; }
    for (let e = 0; e < E; e++) { cd[gr.la[e]]++; cd[gr.lb[e]]++; }
    // a piece that no link holds is drawn in harder, so that it stands around the linked body instead of far from it
    for (let j = 0; j < N; j++) pull[j] = q[j] * (cd[j] ? 1 : dim === 3 ? 1.35 : 3.2);
    const len = new Float64Array(E), str = new Float64Array(E), bias = new Float64Array(E);
    for (let e = 0; e < E; e++) { const a = gr.la[e], b = gr.lb[e];
      len[e] = s[a] + s[b] + 8 + 2.2 * Math.sqrt(Math.max(cd[a], cd[b])); str[e] = Math.min(0.9, 0.9 / Math.min(cd[a], cd[b])); bias[e] = cd[a] / (cd[a] + cd[b]); }
    const X = f64(), Y = f64(), Z = f64();
    const ast = new Uint32Array(N + 1); for (let e = 0; e < E; e++) { ast[gr.la[e] + 1]++; ast[gr.lb[e] + 1]++; } for (let j = 0; j < N; j++) ast[j + 1] += ast[j];
    const aa = new Uint32Array(E * 2), af = ast.slice(0, N); for (let e = 0; e < E; e++) { aa[af[gr.la[e]]++] = gr.lb[e]; aa[af[gr.lb[e]]++] = gr.la[e]; }
    const byWeight = Array.from({ length: N }, (_, j) => j).sort((a, b) => cd[b] - cd[a] || s[b] - s[a] || a - b);
    const seen = new Uint8Array(N);
    if (warm && from && has) {
      // the places that exist, around their own middle; a new node starts beside a linked one that has a place
      let cx = 0, cy = 0, cz = 0, c = 0; for (let j = 0; j < N; j++) { const i = gr.ids[j]; if (has[i]) { cx += from[i * 3]; cy += from[i * 3 + 1]; cz += from[i * 3 + 2]; c++; } }
      if (c) { cx /= c; cy /= c; cz /= c; }
      const queue: number[] = [];
      for (let j = 0; j < N; j++) { const i = gr.ids[j]; if (has[i]) { X[j] = from[i * 3] - cx; Y[j] = from[i * 3 + 1] - cy; Z[j] = dim === 3 ? from[i * 3 + 2] - cz : 0; seen[j] = 1; queue.push(j); } }
      let step = 0;
      for (let h = 0; h < queue.length; h++) { const a = queue[h]; for (let x = ast[a]; x < ast[a + 1]; x++) { const b = aa[x]; if (seen[b]) continue; seen[b] = 1; queue.push(b); dirOf(++step); const L = s[a] + s[b] + 10; X[b] = X[a] + dv[0] * L; Y[b] = Y[a] + dv[1] * L; Z[b] = Z[a] + dv[2] * L; } }
      let far = 0; for (let j = 0; j < N; j++) if (seen[j]) far = Math.max(far, Math.hypot(X[j], Y[j], Z[j]));
      for (let j = 0; j < N; j++) if (!seen[j]) { dirOf(++step + 7); X[j] = dv[0] * far * 0.9; Y[j] = dv[1] * far * 0.9; Z[j] = dv[2] * far * 0.9; seen[j] = 1; }
    } else {
      let qq = 0; for (let j = 0; j < N; j++) qq += q[j]; const R0 = 0.8 * Math.sqrt((K * Math.max(1, qq)) / GRAV);
      // how many connected pieces there are: the first (the most linked) starts in the middle, the others evenly around it
      let pieces = 0; { const mark = new Uint8Array(N); for (const root of byWeight) { if (mark[root]) continue; pieces++; mark[root] = 1; const st = [root]; while (st.length) { const a = st.pop()!; for (let x = ast[a]; x < ast[a + 1]; x++) { const b = aa[x]; if (!mark[b]) { mark[b] = 1; st.push(b); } } } } }
      let roots = 0, step = 0;
      for (const root of byWeight) {
        if (seen[root]) continue; seen[root] = 1; const queue = [root];
        if (roots) { const c = roots - 0.5, C = Math.max(1, pieces - 1);
          if (dim === 3) { const y = 1 - (2 * c) / C, rr = Math.sqrt(Math.max(0, 1 - y * y)), ph = roots * GOLD, rad = R0 * Math.cbrt(0.1 + 0.9 * ((roots * 0.7548776662) % 1)); X[root] = rr * Math.cos(ph) * rad; Y[root] = y * rad; Z[root] = rr * Math.sin(ph) * rad; }
          else { const rad = R0 * Math.sqrt(0.06 + 0.94 * (c / C)), ph = roots * GOLD; X[root] = Math.cos(ph) * rad; Y[root] = Math.sin(ph) * rad; } }
        roots++;
        // walked breadth-first, so that what is linked starts side by side
        for (let h = 0; h < queue.length; h++) { const a = queue[h]; for (let x = ast[a]; x < ast[a + 1]; x++) { const b = aa[x]; if (seen[b]) continue; seen[b] = 1; queue.push(b); dirOf(++step); const L = s[a] + s[b] + 10; X[b] = X[a] + dv[0] * L; Y[b] = Y[a] + dv[1] * L; Z[b] = Z[a] + dv[2] * L; } }
      }
    }
    return { N, E, ids: gr.ids, la: Uint32Array.from(gr.la), lb: Uint32Array.from(gr.lb), len, str, bias, s, q, pull, X, Y, Z, VX: f64(), VY: f64(), VZ: f64(), RX: f64(), RY: f64(), RZ: f64(), OX: f64(), OY: f64(), OZ: f64(), tree: N >= TREE_FROM ? new Tree(N) : null };
  });

  const step = (S: Body, alpha: number, fresh: boolean): void => {
    const { N, E, la, lb, len, str, bias, pull, X, Y, Z, VX, VY, VZ, RX, RY, RZ, OX, OY, OZ } = S;
    if (fresh) { if (S.tree) { S.tree.build(N, X, Y, Z, S.q, S.s); S.tree.forces(S, K, dim); } else pairForces(S, K, dim); }
    for (let a = 0; a < N; a++) { VX[a] += RX[a] * alpha + OX[a]; VY[a] += RY[a] * alpha + OY[a]; VZ[a] += RZ[a] * alpha + OZ[a]; }
    for (let e = 0; e < E; e++) {
      const a = la[e], b = lb[e]; const dx = X[b] - X[a], dy = Y[b] - Y[a], dz = Z[b] - Z[a]; const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-3;
      const f = ((d - len[e]) / d) * str[e] * alpha; const t = bias[e];
      VX[b] -= dx * f * t; VY[b] -= dy * f * t; VZ[b] -= dz * f * t; VX[a] += dx * f * (1 - t); VY[a] += dy * f * (1 - t); VZ[a] += dz * f * (1 - t);
    }
    const g = GRAV * alpha, keep = 1 - DECAY;
    for (let a = 0; a < N; a++) {
      const ga = g * pull[a]; let vx = (VX[a] - X[a] * ga) * keep, vy = (VY[a] - Y[a] * ga) * keep, vz = dim === 3 ? (VZ[a] - Z[a] * ga) * keep : 0;
      const v2 = vx * vx + vy * vy + vz * vz; if (v2 > 6400) { const c = 80 / Math.sqrt(v2); vx *= c; vy *= c; vz *= c; }
      VX[a] = vx; VY[a] = vy; VZ[a] = vz; X[a] += vx; Y[a] += vy; Z[a] += vz;
    }
  };

  /** where the whole partitions stand */
  const place = (): { centres: Float32Array; radii: Float32Array; own: number[][] } => {
    const centres = new Float32Array(P * 3), radii = new Float32Array(P), own: number[][] = [];
    bodies.forEach((S, p) => {
      let cx = 0, cy = 0, cz = 0; for (let a = 0; a < S.N; a++) { cx += S.X[a]; cy += S.Y[a]; cz += S.Z[a]; }
      if (S.N) { cx /= S.N; cy /= S.N; cz /= S.N; }
      const ds = new Float64Array(S.N); for (let a = 0; a < S.N; a++) ds[a] = Math.hypot(S.X[a] - cx, S.Y[a] - cy, S.Z[a] - cz) + S.s[a];
      ds.sort(); own.push([cx, cy, cz]); radii[p] = Math.max(S.N ? ds[Math.min(S.N - 1, Math.floor(S.N * 0.9))] : 0, 12);
    });
    const byR = Array.from({ length: P }, (_, p) => p).sort((a, b) => radii[b] - radii[a] || a - b); const placed: { x: number; y: number; r: number }[] = [];
    const gap = dim === 3 ? 0.16 : 0.1;
    byR.forEach((p, rank) => {
      let best = [0, 0], cost = Infinity;
      for (const o of placed) for (let k = 0; k < 72; k++) {
        const ang = (k / 72) * Math.PI * 2, dist = (o.r + radii[p]) * (1 + gap) + 30; const x = o.x + Math.cos(ang) * dist, y = o.y + Math.sin(ang) * dist;
        if (placed.some((u) => Math.hypot(u.x - x, u.y - y) < (u.r + radii[p]) * (1 + gap) + 29)) continue;
        // a picture wider than tall, as the canvas is
        const c = (x / 1.55) ** 2 + y ** 2; if (c < cost) { cost = c; best = [x, y]; }
      }
      placed.push({ x: best[0], y: best[1], r: radii[p] });
      centres[p * 3] = best[0]; centres[p * 3 + 1] = best[1]; centres[p * 3 + 2] = dim === 3 && rank ? (rank % 2 ? 0.42 : -0.34) * radii[p] : 0;
    });
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let p = 0; p < P; p++) { x0 = Math.min(x0, centres[p * 3] - radii[p]); x1 = Math.max(x1, centres[p * 3] + radii[p]); y0 = Math.min(y0, centres[p * 3 + 1] - radii[p]); y1 = Math.max(y1, centres[p * 3 + 1] + radii[p]); }
    const ox = P ? (x0 + x1) / 2 : 0, oy = P ? (y0 + y1) / 2 : 0;
    for (let p = 0; p < P; p++) { centres[p * 3] -= ox; centres[p * 3 + 1] -= oy; }
    return { centres, radii, own };
  };

  let t = 0;
  return {
    ticks,
    tick(): boolean {
      if (t >= ticks) return false;
      const alpha = alpha0 * Math.pow(0.002 / alpha0, t / ticks), fresh = t < 16 || t % 2 === 0;
      for (const S of bodies) step(S, alpha, fresh);
      return ++t < ticks;
    },
    frame(done: boolean): LayoutFrame {
      const { centres, radii, own } = place(); const pos = new Float32Array(n * 3);
      bodies.forEach((S, p) => { const cx = centres[p * 3] - own[p][0], cy = centres[p * 3 + 1] - own[p][1], cz = centres[p * 3 + 2] - own[p][2];
        for (let a = 0; a < S.N; a++) { const i = S.ids[a]; pos[i * 3] = S.X[a] + cx; pos[i * 3 + 1] = S.Y[a] + cy; pos[i * 3 + 2] = dim === 3 ? S.Z[a] + cz : 0; } });
      for (let i = 0; i < n; i++) { const k = kidStart[i + 1] - kidStart[i]; if (!k) continue;
        for (let c = 0; c < k; c++) leafAt(pos, kid[kidStart[i] + c] * 3, i, c, k, r[i], pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], dim); }
      return { dim, pos, centres, radii, done, tick: t, ticks };
    },
  };
}

/**
 * Run the layouts of `dims` one after the other without holding the thread: in slices, handing a frame to `emit` as each
 * goes. Without `animate` (reduced motion) only the final frame of each is emitted. `alive` turns false when a newer run
 * has replaced this one. `budget` is how long a slice may take, in milliseconds.
 */
export function driveLayout(inp: LayoutInput, dims: readonly Dim[], animate: boolean, emit: (f: LayoutFrame) => void, alive: () => boolean, budget = 30): void {
  let di = 0;
  const next = (): void => {
    if (di >= dims.length || !alive()) return;
    const run = createLayout(inp, dims[di++]); let last = 0;
    if (animate) emit(run.frame(false));
    const slice = (): void => {
      if (!alive()) return;
      const s0 = performance.now(); let more = true;
      while (more && performance.now() - s0 < budget) more = run.tick();
      if (!more) { emit(run.frame(true)); setTimeout(next, 0); return; }
      if (animate && performance.now() - last > 60) { emit(run.frame(false)); last = performance.now(); }
      setTimeout(slice, 0);
    };
    slice();
  };
  next();
}
