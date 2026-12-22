// Food in the picture. All pieces share one vertex buffer and one texture of transforms, so that a hundred bits of carrot
// cost the shadow maps a single draw call; the colour pass draws once per kind of food.
import { setUniforms, texture, bind } from './gl.js';
import * as F from './food-shaders.js';
import { DEPTH_FS } from './shaders.js';
import { STYLES } from '../food/kinds.js';
import { hexToLinear } from '../math.js';
import { PastaView } from './pasta.js';

const STRIDE = 20, ROWS = 5, WIDE = 320;      // bytes per vertex; rows and width of the transform texture
const { min, max, hypot } = Math;

export class FoodView {
  constructor(r) {
    const gl = (this.gl = r.gl); this.r = r; this.kinds = new Map(); this.slots = new Map(); this.n = 0; this.cap = 0; this.free = []; this.dirty = false; this.box = null; this.pasta = new PastaView(r);
    this.vao = gl.createVertexArray(); this.vbo = gl.createBuffer(); this.ibo = gl.createBuffer(); this.xf = new Float32Array(WIDE * ROWS * 4);
    this.tXf = texture(gl, { w: WIDE, h: ROWS, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, min: gl.NEAREST, mag: gl.NEAREST });
  }
  get on() { return this.slots.size > 0 || this.pasta.on; }
  setQuality(D) { this.D = D; this.p = null; this.pasta.setQuality(D); }
  programs() {
    if (this.p) return; const r = this.r;
    this.p = r.prog('food', F.FOOD_VS, F.FOOD_FS, this.D); this.pd = r.prog('food depth', F.FOOD_DEPTH_VS, DEPTH_FS);
  }

  set(m) {
    this.pasta.set(m?.pasta); if (!m) return this.clear(); if (m.restart) this.clear(); const gl = this.gl; this.programs(); this.n = m.n;
    for (const k of m.kinds || []) this.kind(k);
    for (const i of m.gone || []) this.drop(i);
    for (const q of m.fresh || []) { this.drop(q.i); this.add(q); }
    this.xf.set(m.xf.subarray(0, min(m.xf.length, this.xf.length))); bind(gl, 0, gl.TEXTURE_2D, this.tXf);
    // one row of the texture holds 64 pieces
    for (let y = 0; y < ROWS && y * 64 < max(1, m.n); y++) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, WIDE, 1, gl.RGBA, gl.FLOAT, this.xf, y * WIDE * 4);
    if (this.dirty) this.index(); this.bounds();
  }
  clear() { const gl = this.gl; for (const k of this.kinds.values()) gl.deleteTexture(k.tex); this.kinds.clear(); this.slots.clear(); this.free = this.cap ? [[0, this.cap]] : []; this.n = 0; this.ranges = []; this.count = 0; this.box = null; }

  kind({ k, id, style, col, p, gloss, fuzz, bumpy, R, axis, bend, L, field }) {
    const gl = this.gl, old = this.kinds.get(k); if (old) gl.deleteTexture(old.tex);
    const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R16F, field.n[0], field.n[1], field.n[2], 0, gl.RED, gl.FLOAT, field.data.subarray(0, field.n[0] * field.n[1] * field.n[2]));
    for (const [a, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, a, v);
    const c = new Float32Array(24); col.forEach((h, i) => c.set(hexToLinear(h), i * 3)); const P = new Float32Array(8); P.set(p.slice(0, 8));
    this.kinds.set(k, { id, tex, u: { uStyle: STYLES.indexOf(style), uCol: c, uP: P, uGloss: gloss, uFuzz: fuzz, uBumps: bumpy, uR: R, uAxisX: axis, uBend: bend, uLen: L, uFo: field.o, uFn: field.n, uFh: field.h } });
  }

  // Cut faces are flat: their corners get a normal of their own. Skin and leaves keep the smooth one.
  add(q) {
    const parts = [q, q.deco].filter(Boolean); let nv = 0, nt = 0; const plan = parts.map((m) => {
      const n = m.pos.length / 3, use = new Int32Array(n).fill(-1), extra = new Map(), src = [], tags = [], nrm = [], idx = new Uint32Array(m.tri.length);
      for (let t = 0; t < m.tri.length; t += 3) {
        const g = m.tag[t / 3];
        if (g < 0) { for (let k = 0; k < 3; k++) { const v = m.tri[t + k]; if (use[v] < 0) { use[v] = src.length; src.push(v); tags.push(g); nrm.push(m.nrm[v * 3], m.nrm[v * 3 + 1], m.nrm[v * 3 + 2]); } idx[t + k] = use[v]; } continue; }
        const P = m.pos, a = m.tri[t] * 3, b = m.tri[t + 1] * 3, c = m.tri[t + 2] * 3, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]; let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx; const l = hypot(x, y, z);
        let e = extra.get(g); if (!e) extra.set(g, (e = { map: new Map(), n: null, big: 0 })); if (l > e.big) { e.big = l; e.n = [x / l, y / l, z / l]; }
        for (let k = 0; k < 3; k++) { const v = m.tri[t + k]; let w = e.map.get(v); if (w === undefined) { w = src.length; e.map.set(v, w); src.push(v); tags.push(g); nrm.push(0, 0, 0); } idx[t + k] = w; }
      }
      for (const e of extra.values()) if (e.n) for (const w of e.map.values()) { nrm[w * 3] = e.n[0]; nrm[w * 3 + 1] = e.n[1]; nrm[w * 3 + 2] = e.n[2]; }
      const base = nv; nv += src.length; nt += idx.length; return { m, src, tags, nrm, idx, base };
    });
    const buf = new ArrayBuffer(nv * STRIDE), f = new Float32Array(buf), b8 = new Int8Array(buf), i16 = new Int16Array(buf), idx = new Uint32Array(nt); let o = 0, w = 0; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const { m, src, tags, nrm, idx: ix, base } of plan) {
      for (let k = 0; k < src.length; k++, o++) {
        const v = src[k] * 3; for (let a = 0; a < 3; a++) { const x = m.pos[v + a]; f[o * 5 + a] = x; if (x < lo[a]) lo[a] = x; if (x > hi[a]) hi[a] = x; b8[o * STRIDE + 12 + a] = Math.round(nrm[k * 3 + a] * 127); }
        i16[o * 10 + 8] = tags[k]; i16[o * 10 + 9] = q.i;
      }
      for (const t of ix) idx[w++] = t + base;
    }
    const off = this.alloc(nv), gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo); gl.bufferSubData(gl.ARRAY_BUFFER, off * STRIDE, new Uint8Array(buf));
    this.slots.set(q.i, { kind: q.kind, id: q.id, food: q.food, off, nv, idx, buf, mid: lo.map((v, a) => (v + hi[a]) / 2), rad: hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, pos: q.pos, tri: q.tri }); this.dirty = true;
  }
  drop(i) { const s = this.slots.get(i); if (!s) return; this.free.push([s.off, s.nv]); this.slots.delete(i); this.dirty = true; }
  alloc(n) {
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < this.free.length; k++) { const [o, m] = this.free[k]; if (m >= n) { if (m === n) this.free.splice(k, 1); else this.free[k] = [o + n, m - n]; return o; } }
      if (!pass) { this.free.sort((a, b) => a[0] - b[0]); const out = []; for (const f of this.free) { const l = out[out.length - 1]; if (l && l[0] + l[1] === f[0]) l[1] += f[1]; else out.push(f); } this.free = out; }
    }
    // no hole is large enough: move everything into a bigger buffer
    const gl = this.gl; let used = 0; for (const s of this.slots.values()) used += s.nv; this.cap = Math.ceil(max(60000, (used + n) * 1.6)); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo); gl.bufferData(gl.ARRAY_BUFFER, this.cap * STRIDE, gl.DYNAMIC_DRAW); let o = 0;
    for (const s of this.slots.values()) { s.off = o; gl.bufferSubData(gl.ARRAY_BUFFER, o * STRIDE, new Uint8Array(s.buf)); o += s.nv; } this.free = [[o + n, this.cap - o - n]]; this.dirty = true;
    gl.bindVertexArray(this.vao); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.BYTE, true, STRIDE, 12); gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 2, gl.SHORT, STRIDE, 16); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo); gl.bindVertexArray(null);
    return o;
  }
  index() {
    const by = new Map(); let n = 0; for (const s of this.slots.values()) { n += s.idx.length; let l = by.get(s.kind); if (!l) by.set(s.kind, (l = [])); l.push(s); }
    const all = new Uint32Array(n); let o = 0; this.ranges = []; for (const [k, l] of by) { const from = o; for (const s of l) for (let i = 0; i < s.idx.length; i++) all[o++] = s.idx[i] + s.off; this.ranges.push([k, from, o - from]); }
    const gl = this.gl; gl.bindVertexArray(null); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, all, gl.DYNAMIC_DRAW); this.count = n; this.dirty = false;
  }

  // Where a point of the rest shape is now.
  place(i, [x, y, z]) { const m = this.xf, o = i * 20; return [0, 4, 8].map((r) => m[o + r] * x + m[o + r + 1] * y + m[o + r + 2] * z + m[o + r + 3]); }
  bounds() {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (const [i, s] of this.slots) { s.at = this.place(i, s.mid); if (hypot(s.at[0], s.at[2]) > 1.2) continue; for (let a = 0; a < 3; a++) { lo[a] = min(lo[a], s.at[a] - s.rad); hi[a] = max(hi[a], s.at[a] + s.rad); } }
    const q = this.pasta.box; if (q) for (let a = 0; a < 3; a++) { lo[a] = min(lo[a], q[a]); hi[a] = max(hi[a], q[a + 3]); }
    this.box = lo[0] < 1e8 ? [...lo, ...hi] : null;
  }
  // Nearest hit of a ray with a piece: { piece, t, p }.
  pick(o, d) {
    let best = null; for (const [i, s] of this.slots) {
      const c = s.at.map((v, a) => v - o[a]), b = c[0] * d[0] + c[1] * d[1] + c[2] * d[2]; if (b < 0 || c[0] ** 2 + c[1] ** 2 + c[2] ** 2 - b * b > s.rad * s.rad * 1.2) continue;
      const P = s.pos, T = s.tri, W = new Float32Array(P.length); for (let v = 0; v < P.length; v += 3) { const w = this.place(i, [P[v], P[v + 1], P[v + 2]]); W[v] = w[0] - o[0]; W[v + 1] = w[1] - o[1]; W[v + 2] = w[2] - o[2]; }
      for (let t = 0; t < T.length; t += 3) {
        const A = T[t] * 3, B = T[t + 1] * 3, C = T[t + 2] * 3, ax = W[A], ay = W[A + 1], az = W[A + 2], ex = W[B] - ax, ey = W[B + 1] - ay, ez = W[B + 2] - az, fx = W[C] - ax, fy = W[C + 1] - ay, fz = W[C + 2] - az, px = d[1] * fz - d[2] * fy, py = d[2] * fx - d[0] * fz, pz = d[0] * fy - d[1] * fx, det = ex * px + ey * py + ez * pz; if (Math.abs(det) < 1e-14) continue;
        const u = -(ax * px + ay * py + az * pz) / det; if (u < 0 || u > 1) continue; const qx = ez * ay - ey * az, qy = ex * az - ez * ax, qz = ey * ax - ex * ay, v = -(d[0] * qx + d[1] * qy + d[2] * qz) / det; if (v < 0 || u + v > 1) continue;
        const k = -(fx * qx + fy * qy + fz * qz) / det; if (k > 0 && (!best || k < best.t)) best = { piece: i, t: k };
      }
    }
    if (best) best.p = o.map((v, a) => v + d[a] * best.t); return best;
  }

  depth(vp) {
    this.pasta.depth(vp); if (!this.count) return; const gl = this.gl; this.programs(); this.pd.finish(); gl.useProgram(this.pd.p); setUniforms(gl, this.pd, { uViewProj: vp, uXf: 0, uOpacity: 1 });
    bind(gl, 0, gl.TEXTURE_2D, this.tXf); gl.bindVertexArray(this.vao); gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
  }
  draw(vp, eye, common, mirror, push = 0) {
    this.pasta.draw(vp, eye, common, mirror); if (!this.count) return; const gl = this.gl; this.programs(); this.p.finish(); gl.useProgram(this.p.p); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
    setUniforms(gl, this.p, { ...common, uViewProj: vp, uEye: eye, uClip: mirror ? 0 : -100, uPush: push, uXf: 0, uSkin: 1 }); bind(gl, 0, gl.TEXTURE_2D, this.tXf); gl.bindVertexArray(this.vao);
    for (const [k, from, n] of this.ranges) { const q = this.kinds.get(k); if (!q) continue; gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, q.tex); gl.bindSampler(1, null); setUniforms(gl, this.p, q.u); gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, from * 4); }
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, null); gl.bindVertexArray(null);
  }
}
