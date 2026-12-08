/**
 * The Graph screen's camera, as arithmetic: one point of view for both of its views. In three dimensions it turns around a
 * point; in two it looks straight at the plane the nodes lie in and only moves over it. Nothing here touches a canvas, so
 * test/ui-logic.test.mjs runs it.
 *  · lens          the matrix that takes a place in the world to the canvas, for a camera and a canvas size
 *  · projectAll    every node on the canvas: where, how deep, and how large its mark is drawn
 *  · fitDistance   how far back the camera stands to hold a box
 *  · zoomAbout     closer or farther, keeping what is under the pointer under the pointer
 * The principal point may be moved off the middle of the canvas (`shift`), so that the picture is centred in the part that
 * the legend and the controls leave free.
 */

/** The camera looks at (tx, ty, tz) from `dist` away; `yaw` turns it around the vertical axis, `pitch` lifts it. */
export interface Cam { yaw: number; pitch: number; dist: number; tx: number; ty: number; tz: number }
export const FOV = (36 * Math.PI) / 180;
export const TAN = Math.tan(FOV / 2);
/** Where the principal point is, from the middle of the canvas, in CSS pixels (x to the right, y down). */
export interface Shift { x: number; y: number }

export interface Lens {
  /** projection · view, column-major, with the shift folded in */
  pv: Float32Array;
  eye: [number, number, number]; right: [number, number, number]; up: [number, number, number];
  near: number; far: number;
  /** focal length in CSS pixels: a length L at depth d is drawn L · focal / d pixels long */
  focal: number;
  w: number; h: number; shift: Shift;
}

export function lens(cam: Cam, w: number, h: number, sceneR: number, shift: Shift = { x: 0, y: 0 }, out?: Lens): Lens {
  const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw), sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch);
  const L: Lens = out ?? { pv: new Float32Array(16), eye: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], near: 1, far: 2, focal: 1, w, h, shift };
  const ex = cam.tx + cam.dist * sy * cp, ey = cam.ty + cam.dist * sp, ez = cam.tz + cam.dist * cy * cp;
  const fx = -sy * cp, fy = -sp, fz = -cy * cp;                       // forward
  const rx = cy, ry = 0, rz = -sy;                                    // right
  const ux = -sy * sp, uy = cp, uz = -cy * sp;                        // up
  L.eye[0] = ex; L.eye[1] = ey; L.eye[2] = ez; L.right[0] = rx; L.right[1] = ry; L.right[2] = rz; L.up[0] = ux; L.up[1] = uy; L.up[2] = uz;
  const near = L.near = Math.max(0.5, cam.dist * 0.02), far = L.far = cam.dist + sceneR * 4 + 100;
  const A = w / Math.max(1, h), f = 1 / TAN, a = f / A, c = (far + near) / (near - far), d = (2 * far * near) / (near - far);
  const tx = -(rx * ex + ry * ey + rz * ez), ty = -(ux * ex + uy * ey + uz * ez), tz = fx * ex + fy * ey + fz * ez;
  // the view matrix's rows are right, up and −forward; the shift adds a multiple of the depth to x and y
  const ox = (shift.x * 2) / Math.max(1, w), oy = -(shift.y * 2) / Math.max(1, h);
  const V = [rx, ux, -fx, 0, ry, uy, -fy, 0, rz, uz, -fz, 0, tx, ty, tz, 1];
  for (let col = 0; col < 4; col++) {
    const x = V[col * 4], y = V[col * 4 + 1], z = V[col * 4 + 2], wv = V[col * 4 + 3]; const cw = -z;
    L.pv[col * 4] = a * x + ox * cw; L.pv[col * 4 + 1] = f * y + oy * cw; L.pv[col * 4 + 2] = c * z + d * wv; L.pv[col * 4 + 3] = cw;
  }
  L.focal = h / 2 / TAN; L.w = w; L.h = h; L.shift = shift;
  return L;
}

/** World units one CSS pixel covers at the depth of the point the camera looks at. */
export const unitsPerPx = (cam: Cam, h: number): number => (cam.dist * TAN) / (Math.max(1, h) / 2);

/** The largest a mark is drawn before it grows more slowly, in CSS pixels, and how slowly. The shader does the same. */
export const KNEE = 11, KNEE_SLOPE = 0.3;
/** The smallest a mark is drawn: a verified node or one that waits stays the larger dot at any distance. */
export const MIN_MARK = 0.8, MIN_STRONG = 1.35;
/** The radius a mark of world radius r is drawn with at depth `depth`, in CSS pixels. */
export function markRadius(r: number, depth: number, focal: number, strong: boolean): number {
  let px = (r * focal) / depth; if (px > KNEE) px = KNEE + (px - KNEE) * KNEE_SLOPE;
  const min = strong ? MIN_STRONG : MIN_MARK; return px < min ? min : px;
}

/**
 * Every node on the canvas: SX, SY in CSS pixels, SW the depth (-1 for a node behind the camera), SR the radius its mark is
 * drawn with. `strong` holds 1 for the nodes that keep the larger dot.
 */
export function projectAll(L: Lens, pos: ArrayLike<number>, r: ArrayLike<number>, strong: ArrayLike<number>, n: number, SX: Float32Array, SY: Float32Array, SW: Float32Array, SR: Float32Array): void {
  const m = L.pv, hw = L.w / 2, hh = L.h / 2, near = L.near, F = L.focal;
  const m0 = m[0], m1 = m[1], m3 = m[3], m4 = m[4], m5 = m[5], m7 = m[7], m8 = m[8], m9 = m[9], m11 = m[11], m12 = m[12], m13 = m[13], m15 = m[15];
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]; const w = m3 * x + m7 * y + m11 * z + m15;
    if (!(w >= near)) { SW[i] = -1; continue; }
    SX[i] = hw + ((m0 * x + m4 * y + m8 * z + m12) / w) * hw; SY[i] = hh - ((m1 * x + m5 * y + m9 * z + m13) / w) * hh; SW[i] = w;
    SR[i] = markRadius(r[i], w, F, strong[i] === 1);
  }
}
/** One place in the world on the canvas: [x, y, depth]; depth is negative behind the camera. */
export function projectPoint(L: Lens, x: number, y: number, z: number): [number, number, number] {
  const m = L.pv; const w = m[3] * x + m[7] * y + m[11] * z + m[15]; if (!(w >= L.near)) return [0, 0, -1];
  return [L.w / 2 + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * (L.w / 2), L.h / 2 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * (L.h / 2), w];
}

/**
 * How far back the camera stands so that a box of half-extents (hx, hy, hz) around the point it looks at fits a canvas of
 * w by h pixels. In three dimensions the box turns: its depth counts towards both of its sides.
 */
export function fitDistance(hx: number, hy: number, hz: number, w: number, h: number, dim: 2 | 3): number {
  const A = Math.max(1, w) / Math.max(1, h);
  if (dim === 2) return Math.max(hy / TAN, hx / (TAN * A)) * 1.1;
  return Math.max(Math.hypot(hy, hz * 0.5) / TAN, Math.hypot(hx, hz * 0.5) / (TAN * A)) * 1.1 + hz * 0.5;
}

/** Move the point the camera looks at by (dx, dy) canvas pixels: the picture follows the pointer. */
export function panBy(cam: Cam, L: Lens, dx: number, dy: number): void {
  const u = unitsPerPx(cam, L.h);
  cam.tx += (-L.right[0] * dx + L.up[0] * dy) * u; cam.ty += (-L.right[1] * dx + L.up[1] * dy) * u; cam.tz += (-L.right[2] * dx + L.up[2] * dy) * u;
}
/**
 * Stand at `dist` instead, keeping what was under the canvas point (px, py) — at the depth of the point the camera looks
 * at — under it.
 */
export function zoomAbout(cam: Cam, L: Lens, dist: number, px: number, py: number): void {
  const old = cam.dist; if (!(old > 0) || !(dist > 0)) return;
  const u = (old * TAN) / (L.h / 2), dx = px - (L.w / 2 + L.shift.x), dy = py - (L.h / 2 + L.shift.y), k = 1 - dist / old;
  cam.tx += (L.right[0] * dx - L.up[0] * dy) * u * k; cam.ty += (L.right[1] * dx - L.up[1] * dy) * u * k; cam.tz += (L.right[2] * dx - L.up[2] * dy) * u * k;
  cam.dist = dist;
}

/**
 * The node at a canvas point: of the marks the point is in (and a few pixels around), the one in front; else the nearest
 * within `reach` pixels; -1 when there is none. `on` leaves nodes out.
 */
export function pickAt(px: number, py: number, n: number, SX: Float32Array, SY: Float32Array, SW: Float32Array, SR: Float32Array, on?: Uint8Array | null, reach = 9): number {
  let hit = -1, depth = Infinity, near = -1, nd = reach * reach;
  for (let i = 0; i < n; i++) {
    if (SW[i] < 0 || (on && !on[i])) continue;
    const dx = SX[i] - px, dy = SY[i] - py, d2 = dx * dx + dy * dy, r = SR[i] + 3;
    if (d2 <= r * r) { if (SW[i] < depth) { depth = SW[i]; hit = i; } } else if (d2 < nd) { nd = d2; near = i; }
  }
  return hit >= 0 ? hit : near;
}
