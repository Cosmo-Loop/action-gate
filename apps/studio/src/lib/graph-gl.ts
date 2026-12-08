/**
 * The Graph screen's picture, drawn with WebGL 2: links and marks, for both of its views. The view (lib/graph-view.ts)
 * decides what is where and in which state; this file only draws it.
 *  · Positions live in a float texture, so a layout that moves costs one upload a frame, and both the marks and the links
 *    read their places from it. The camera is one matrix.
 *  · A link is a quad one pixel wide in screen space, fainter the longer it is; a link between two partitions is dashed.
 *  · A mark is a quad whose fragment shader draws the grade's form from a distance function: VERIFIED a disc with a ring,
 *    DICTIONARY a dot, INFERRED a ring with a pip, DRAFT a dashed ring. Depth is shown by size and by fading into the
 *    ground — no glow, no gradient. A node to verify again carries the person's orange in a ring around its mark.
 *  · Order: links under every mark; marks, the near ones over the far ones (depth test); then the links and the marks of
 *    the chosen node over everything.
 * The buffers are kept on the page as well, so that a lost context is built again without asking the view.
 */

export type RGB = readonly [number, number, number];

/** The states of a node (S_PLAIN … S_GHOST), the flags of a mark (M_AGAIN, M_STRONG) and the mark of a link between two
 *  partitions are the model's: lib/graph.ts. The shaders below read them as numbers. */

export interface Frame {
  pv: Float32Array; near: number;
  /** canvas size in CSS pixels, the pixel ratio, the focal length in CSS pixels */
  w: number; h: number; dpr: number; focal: number;
  /** where the fading into the ground begins and ends (depth), and how far it goes (0..1) */
  fog: readonly [number, number, number];
  bg: RGB; ink: RGB; person: RGB; wire: RGB;
  /** opacity of a link at its strongest, and the length (world units) up to which a link keeps it */
  linkAlpha: number; linkLen: number;
  /** a node is chosen: every link that is not its own recedes */
  focus: boolean;
}

const NODE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in float aRad;
layout(location=2) in vec2 aStyle;     // form (0 verified, 1 dictionary, 2 inferred, 3 draft, 4 other) · flags (1 verify again, 2 keeps the larger dot)
layout(location=3) in vec4 aColor;
layout(location=4) in float aState;    // 0 plain · 1 dimmed · 2 neighbour of the chosen node · 3 chosen or under the pointer · 4 the keyboard is on it · 5 left out by a filter
uniform highp sampler2D uPos; uniform int uTW; uniform mat4 uPV; uniform vec2 uView; uniform float uF; uniform float uDpr; uniform vec3 uFog; uniform float uOnly;
out vec2 vQ; out float vR; flat out vec2 vStyle; flat out vec3 vColor; flat out float vState; flat out float vFog;
void main() {
  int id = gl_InstanceID;
  vec3 p = texelFetch(uPos, ivec2(id % uTW, id / uTW), 0).xyz;
  vec4 c = uPV * vec4(p, 1.0);
  bool held = aState > 1.5 && aState < 4.5;
  if (c.w < 1e-3 || (uOnly > 0.5 && !held)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float px = aRad * uF / c.w;
  float knee = __KNEE__ * uDpr; px = px < knee ? px : knee + (px - knee) * __SLOPE__;
  bool strong = mod(aStyle.y, 4.0) >= 2.0, again = mod(aStyle.y, 2.0) >= 1.0, ghost = aState > 4.5;
  px = max(px, (strong && !ghost ? __MIN_STRONG__ : __MIN_MARK__) * uDpr);
  if (ghost) px = min(px, 1.6 * uDpr);
  float ext = px + (again && !ghost ? 6.5 * uDpr : 2.6 * uDpr) + (held ? 9.0 * uDpr : 0.0);
  vQ = aCorner * ext; vR = px; vStyle = aStyle; vColor = aColor.rgb; vState = aState;
  vFog = clamp((c.w - uFog.x) / max(uFog.y - uFog.x, 1e-3), 0.0, 1.0) * uFog.z;
  vec2 ndc = c.xy / c.w + aCorner * ext * 2.0 / uView;
  gl_Position = vec4(ndc * c.w, c.z, c.w);
}`;
const NODE_FS = `#version 300 es
precision highp float;
in vec2 vQ; in float vR; flat in vec2 vStyle; flat in vec3 vColor; flat in float vState; flat in float vFog;
uniform vec3 uInk; uniform vec3 uBg; uniform vec3 uPerson; uniform float uDpr; uniform float uDim;
out vec4 o;
float ring(float d, float r, float w) { return clamp(w * 0.5 + 0.5 - abs(d - r), 0.0, 1.0); }
float dashes(vec2 q, float n) { float a = atan(q.y, q.x) / 6.2831853 + 0.5; return 1.0 - smoothstep(0.20, 0.28, abs(fract(a * n) - 0.5)); }
void main() {
  float d = length(vQ), R = vR; int form = int(vStyle.x + 0.5);
  bool again = mod(vStyle.y, 2.0) >= 1.0, ghost = vState > 4.5;
  float big = ghost ? 0.0 : smoothstep(2.3 * uDpr, 3.3 * uDpr, R);       // from here on a mark shows its whole form
  float disc = clamp(R + 0.5 - d, 0.0, 1.0), cov = disc;
  if (form == 0) cov = mix(disc, max(clamp(R * 0.66 + 0.5 - d, 0.0, 1.0), ring(d, R - 0.5 * uDpr, max(uDpr, R * 0.13))), big);
  else if (form == 2) cov = mix(disc, max(ring(d, R - 0.7 * uDpr, 1.4 * uDpr), clamp(R * 0.34 + 0.5 - d, 0.0, 1.0)), big);
  else if (form == 3) cov = mix(disc, ring(d, R - 0.7 * uDpr, 1.4 * uDpr) * dashes(vQ, max(6.0, floor(R / uDpr * 1.25))), big);
  else if (form == 4) cov = mix(disc, ring(d, R - 0.5 * uDpr, uDpr), big);
  float fade = ghost ? 0.86 : clamp(vFog + (vState > 0.5 && vState < 1.5 ? uDim : 0.0), 0.0, 0.93);
  vec3 col = mix(vColor, uBg, fade);
  vec3 rgb = col * cov; float a = cov;
  // a hairline of the ground around a solid mark of some size: two marks that overlap stay two
  if (form <= 1 && !ghost) { float rim = clamp(R + 0.9 * uDpr + 0.5 - d, 0.0, 1.0) * smoothstep(3.5 * uDpr, 6.0 * uDpr, R); rgb += uBg * rim * (1.0 - a); a += rim * (1.0 - a); }
  if (again && !ghost) { float e = ring(d, max(R + 3.2 * uDpr, 4.2 * uDpr), 1.5 * uDpr) * (1.0 - fade * 0.7); rgb = rgb * (1.0 - e) + uPerson * e; a += e * (1.0 - a); }
  if (vState > 1.5 && vState < 3.5) { float e = ring(d, R + 2.6 * uDpr, (vState > 2.5 ? 1.9 : 1.0) * uDpr); rgb = rgb * (1.0 - e) + uInk * e; a += e * (1.0 - a); }
  if (vState > 3.5 && vState < 4.5) { float e = ring(d, R + 6.0 * uDpr, 1.8 * uDpr) * dashes(vQ, 10.0); rgb = rgb * (1.0 - e) + uInk * e; a += e * (1.0 - a); }
  if (a < 0.02) discard;
  o = vec4(rgb, a);
}`;
const LINK_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;    // x along 0..1, y across -1..1
layout(location=1) in vec2 aEnds;      // the two nodes
layout(location=2) in vec4 aColor;     // rgb · 1 for a link between two partitions
layout(location=3) in float aOn;       // 0 when a filter left one of its ends out
uniform highp sampler2D uPos; uniform int uTW; uniform mat4 uPV; uniform vec2 uView; uniform float uDpr; uniform float uNear; uniform float uWidth; uniform vec3 uFog; uniform float uLen;
out float vAcross; out float vAlong; flat out vec4 vColor; out float vFog; flat out float vFade; flat out float vHw; flat out float vOn;
void main() {
  int ia = int(aEnds.x + 0.5), ib = int(aEnds.y + 0.5);
  vec3 pa = texelFetch(uPos, ivec2(ia % uTW, ia / uTW), 0).xyz, pb = texelFetch(uPos, ivec2(ib % uTW, ib / uTW), 0).xyz;
  vec4 ca = uPV * vec4(pa, 1.0), cb = uPV * vec4(pb, 1.0);
  if (ca.w < uNear && cb.w < uNear) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (ca.w < uNear) ca = mix(ca, cb, (uNear - ca.w) / (cb.w - ca.w)); else if (cb.w < uNear) cb = mix(cb, ca, (uNear - cb.w) / (ca.w - cb.w));
  vec2 sa = ca.xy / ca.w * uView * 0.5, sb = cb.xy / cb.w * uView * 0.5;
  vec2 dir = sb - sa; float len = length(dir); dir = len > 1e-4 ? dir / len : vec2(1.0, 0.0); vec2 nrm = vec2(-dir.y, dir.x);
  float hw = uWidth * 0.5 * uDpr;
  vec2 s = mix(sa, sb, aCorner.x) + nrm * aCorner.y * (hw + 1.0);
  gl_Position = vec4(s / (uView * 0.5), mix(ca.z / ca.w, cb.z / cb.w, aCorner.x), 1.0);
  vAcross = aCorner.y * (hw + 1.0); vAlong = aCorner.x * len; vColor = aColor; vHw = hw;
  vFog = clamp((mix(ca.w, cb.w, aCorner.x) - uFog.x) / max(uFog.y - uFog.x, 1e-3), 0.0, 1.0) * uFog.z;
  vFade = clamp(uLen / max(distance(pa, pb), 1e-3), 0.0, 1.0); vOn = mix(0.12, 1.0, aOn);
}`;
const LINK_FS = `#version 300 es
precision highp float;
in float vAcross; in float vAlong; flat in vec4 vColor; in float vFog; flat in float vFade; flat in float vHw; flat in float vOn;
uniform vec3 uInk; uniform vec3 uWire; uniform float uAlpha; uniform float uLit; uniform float uDpr;
out vec4 o;
void main() {
  float cov = clamp(vHw + 0.5 - abs(vAcross), 0.0, 1.0); vec3 col; float a;
  if (uLit > 0.5) { col = uInk; a = 0.5; }
  else if (vColor.a > 0.5) { col = uWire; a = min(0.3, uAlpha * 0.8) * step(0.5, fract(vAlong / (9.0 * uDpr))) * (1.0 - vFog * 0.6) * vOn; }
  else { col = vColor.rgb; a = uAlpha * mix(0.14, 1.0, vFade) * (1.0 - vFog) * vOn; }
  a *= cov; if (a < 0.004) discard; o = vec4(col * a, a);
}`;
const fill = (src: string, v: Record<string, string>): string => src.replace(/__([A-Z_]+?)__/g, (_, k: string) => v[k]);

interface Program { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }

/** Width of the position texture: node i's place is the texel (i mod width, i div width). With the smallest texture a
 *  WebGL 2 browser must offer (2048 a side) that is two million nodes. */
const TW = 1024;

export class GraphGL {
  private gl: WebGL2RenderingContext;
  private np!: Program; private lp!: Program;
  private posTex: WebGLTexture | null = null; private posData: Float32Array = new Float32Array(0); private th = 0;
  private vaoN: WebGLVertexArrayObject | null = null; private vaoL: WebGLVertexArrayObject | null = null; private vaoLit: WebGLVertexArrayObject | null = null;
  private bState: WebGLBuffer | null = null; private bColor: WebGLBuffer | null = null; private bLColor: WebGLBuffer | null = null; private bOn: WebGLBuffer | null = null; private bLit: WebGLBuffer | null = null;
  private n = 0; private m = 0; private litCount = 0; private litCap = 0; private held = 0;
  // what was handed over, kept so that a lost context can be built again
  private kept: { rad: Float32Array; style: Float32Array; ends: Float32Array } | null = null;
  private colors: Uint8Array = new Uint8Array(0); private lcolors: Uint8Array = new Uint8Array(0); private states: Float32Array = new Float32Array(0); private lon: Float32Array = new Float32Array(0); private lit: Float32Array = new Float32Array(0);
  private off: (() => void)[] = [];
  /** what this object made on the GPU for the graph on show: freed before the next graph's is made */
  private made: { buffers: WebGLBuffer[]; vaos: WebGLVertexArrayObject[] } = { buffers: [], vaos: [] };
  /** false while the browser has taken the context away */
  ready = true;

  /** Throws when the browser has no WebGL 2. `onRestore` is called when a lost context is back and has been built again. */
  constructor(private canvas: HTMLCanvasElement, private limits: { knee: number; slope: number; minMark: number; minStrong: number }, onRestore: () => void) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL 2 is not available');
    this.gl = gl; this.init();
    const lost = (e: Event) => { e.preventDefault(); this.ready = false; };
    const back = () => { this.made = { buffers: [], vaos: [] }; this.init(); this.rebuild(); this.ready = true; onRestore(); };
    canvas.addEventListener('webglcontextlost', lost); canvas.addEventListener('webglcontextrestored', back);
    this.off.push(() => { canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('webglcontextrestored', back); });
  }

  private init(): void {
    const gl = this.gl; const L = this.limits;
    const v = { KNEE: L.knee.toFixed(3), SLOPE: L.slope.toFixed(3), MIN_STRONG: L.minStrong.toFixed(3), MIN_MARK: L.minMark.toFixed(3) };
    this.np = this.program(fill(NODE_VS, v), NODE_FS); this.lp = this.program(LINK_VS, LINK_FS);
    this.posTex = null; this.vaoN = this.vaoL = this.vaoLit = null; this.bState = this.bColor = this.bLColor = this.bOn = this.bLit = null; this.litCap = 0;
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthFunc(gl.LEQUAL);
  }
  private program(vs: string, fs: string): Program {
    const gl = this.gl; const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`graph shader: ${gl.getShaderInfoLog(s)}`); return s; };
    const p = gl.createProgram()!; gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`graph program: ${gl.getProgramInfoLog(p)}`);
    const u: Program['u'] = {}; const k = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < k; i++) { const info = gl.getActiveUniform(p, i); if (info) u[info.name] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }
  private buffer(data: ArrayBufferView, usage: number): WebGLBuffer { const gl = this.gl; const b = gl.createBuffer()!; this.made.buffers.push(b); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage); return b; }
  private vao(): WebGLVertexArrayObject { const v = this.gl.createVertexArray()!; this.made.vaos.push(v); this.gl.bindVertexArray(v); return v; }
  private free(): void { const gl = this.gl; for (const b of this.made.buffers) gl.deleteBuffer(b); for (const v of this.made.vaos) gl.deleteVertexArray(v); if (this.posTex) gl.deleteTexture(this.posTex); this.made = { buffers: [], vaos: [] }; this.posTex = null; }
  private attr(loc: number, b: WebGLBuffer, size: number, div: number, type: number = this.gl.FLOAT, norm = false): void {
    const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, 0, 0); gl.vertexAttribDivisor(loc, div);
  }

  /** A new graph: what never changes while it is on show. `style` holds form and flags per node, `ends` the two nodes of each link. */
  setGraph(n: number, m: number, rad: Float32Array, style: Float32Array, ends: Float32Array): void {
    this.n = n; this.m = m; this.kept = { rad, style, ends };
    this.colors = new Uint8Array(n * 4); this.lcolors = new Uint8Array(m * 4); this.states = new Float32Array(n); this.lon = new Float32Array(m).fill(1);
    this.th = Math.max(1, Math.ceil(n / TW)); this.posData = new Float32Array(TW * this.th * 4); this.litCount = 0;
    this.rebuild();
  }
  private rebuild(): void {
    const gl = this.gl; const k = this.kept; if (!k) return;
    this.free(); this.posTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TW, this.th, 0, gl.RGBA, gl.FLOAT, this.posData);
    const quadN = this.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW), quadL = this.buffer(new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vaoN = this.vao();
    this.attr(0, quadN, 2, 0); this.attr(1, this.buffer(k.rad, gl.STATIC_DRAW), 1, 1); this.attr(2, this.buffer(k.style, gl.STATIC_DRAW), 2, 1);
    this.bColor = this.buffer(this.colors, gl.DYNAMIC_DRAW); this.attr(3, this.bColor, 4, 1, gl.UNSIGNED_BYTE, true);
    this.bState = this.buffer(this.states, gl.DYNAMIC_DRAW); this.attr(4, this.bState, 1, 1);
    this.vaoL = this.vao();
    this.attr(0, quadL, 2, 0); this.attr(1, this.buffer(k.ends, gl.STATIC_DRAW), 2, 1);
    this.bLColor = this.buffer(this.lcolors, gl.DYNAMIC_DRAW); this.attr(2, this.bLColor, 4, 1, gl.UNSIGNED_BYTE, true);
    this.bOn = this.buffer(this.lon, gl.DYNAMIC_DRAW); this.attr(3, this.bOn, 1, 1);
    this.litCap = Math.max(64, this.lit.length / 2); const litData = new Float32Array(this.litCap * 2); litData.set(this.lit.subarray(0, Math.min(this.lit.length, litData.length)));
    this.bLit = this.buffer(litData, gl.DYNAMIC_DRAW);
    this.vaoLit = this.vao();
    this.attr(0, quadL, 2, 0); this.attr(1, this.bLit, 2, 1); gl.disableVertexAttribArray(2); gl.vertexAttrib4f(2, 0, 0, 0, 0); gl.disableVertexAttribArray(3); gl.vertexAttrib1f(3, 1);
    gl.bindVertexArray(null);
  }
  private sub(b: WebGLBuffer | null, data: ArrayBufferView): void { if (!b || !this.ready) return; const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); }

  /** rgba per node and per link (the last byte of a link's colour: 255 for a link between two partitions). */
  setColors(nodes: Uint8Array, links: Uint8Array): void { this.colors = nodes; this.lcolors = links; this.sub(this.bColor, nodes); this.sub(this.bLColor, links); }
  /** One state per node (S_PLAIN …). */
  setStates(states: Float32Array): void { this.states = states; let held = 0; for (let i = 0; i < states.length; i++) if (states[i] > 1.5 && states[i] < 4.5) held++; this.held = held; this.sub(this.bState, states); }
  /** 1 per link that is shown in full, 0 for one a filter left an end of out. */
  setLinksOn(on: Float32Array): void { this.lon = on; this.sub(this.bOn, on); }
  /** The links drawn over everything: pairs of nodes. */
  setLit(ends: Float32Array, count: number): void {
    this.lit = ends.slice(0, count * 2); this.litCount = count; if (!this.ready || !this.bLit) return; const gl = this.gl;
    if (count > this.litCap) { this.litCap = count * 2; gl.bindBuffer(gl.ARRAY_BUFFER, this.bLit); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(this.litCap * 2), gl.DYNAMIC_DRAW); }
    this.sub(this.bLit, this.lit);
  }
  /** xyz per node. */
  setPositions(pos: Float32Array): void {
    const n = this.n, d = this.posData; for (let i = 0; i < n; i++) { d[i * 4] = pos[i * 3]; d[i * 4 + 1] = pos[i * 3 + 1]; d[i * 4 + 2] = pos[i * 3 + 2]; }
    if (!this.ready || !this.posTex) return; const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.posTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TW, this.th, gl.RGBA, gl.FLOAT, d);
  }

  /** The ground alone. */
  clear(bg: RGB): void { if (!this.ready) return; const gl = this.gl; gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.depthMask(true); gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }

  draw(f: Frame): void {
    if (!this.ready) return; const gl = this.gl; this.clear(f.bg);
    if (!this.n || !this.posTex) return;
    const vw = this.canvas.width, vh = this.canvas.height;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    const links = (vao: WebGLVertexArrayObject | null, count: number, lit: boolean, width: number, alpha: number): void => {
      if (!count || !vao) return; const u = this.lp.u; gl.useProgram(this.lp.p); gl.bindVertexArray(vao);
      gl.uniform1i(u.uPos, 0); gl.uniform1i(u.uTW, TW); gl.uniformMatrix4fv(u.uPV, false, f.pv); gl.uniform2f(u.uView, vw, vh); gl.uniform1f(u.uDpr, f.dpr); gl.uniform1f(u.uNear, f.near * 1.01);
      gl.uniform1f(u.uWidth, width); gl.uniform3f(u.uFog, f.fog[0], f.fog[1], f.fog[2]); gl.uniform1f(u.uLen, f.linkLen); gl.uniform3f(u.uInk, f.ink[0], f.ink[1], f.ink[2]); gl.uniform3f(u.uWire, f.wire[0], f.wire[1], f.wire[2]);
      gl.uniform1f(u.uAlpha, alpha); gl.uniform1f(u.uLit, lit ? 1 : 0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    };
    const nodes = (only: boolean): void => {
      const u = this.np.u; gl.useProgram(this.np.p); gl.bindVertexArray(this.vaoN);
      gl.uniform1i(u.uPos, 0); gl.uniform1i(u.uTW, TW); gl.uniformMatrix4fv(u.uPV, false, f.pv); gl.uniform2f(u.uView, vw, vh); gl.uniform1f(u.uF, f.focal * f.dpr); gl.uniform1f(u.uDpr, f.dpr);
      gl.uniform3f(u.uFog, f.fog[0], f.fog[1], only ? f.fog[2] * 0.35 : f.fog[2]); gl.uniform1f(u.uOnly, only ? 1 : 0);
      gl.uniform3f(u.uInk, f.ink[0], f.ink[1], f.ink[2]); gl.uniform3f(u.uBg, f.bg[0], f.bg[1], f.bg[2]); gl.uniform3f(u.uPerson, f.person[0], f.person[1], f.person[2]); gl.uniform1f(u.uDim, 0.7);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    };
    gl.disable(gl.DEPTH_TEST); links(this.vaoL, this.m, false, 1, f.linkAlpha * (f.focus ? 0.36 : 1));
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); nodes(false);
    gl.disable(gl.DEPTH_TEST);
    if (this.litCount) links(this.vaoLit, this.litCount, true, 1.1, 1);
    if (this.held) nodes(true);
    gl.bindVertexArray(null);
  }

  /** The canvas keeps its context (the same canvas may be handed to another view): only this object lets go. */
  dispose(): void { for (const f of this.off) f(); this.off = []; if (this.ready) this.free(); this.kept = null; this.ready = false; }
}
