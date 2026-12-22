// The soft surface: skinning, expressions, breathing, and a springy layer of flesh that dents, folds, sags and swings.
import { vertexNormals } from './data.js';
import { distance, outward } from './ragdoll.js';
import { smooth, vadd, vsub, vmul, vdot, vlen, vunit, vcross, clamp } from './quat.js';

// Landmarks for the breathing field; the renderer uses the same numbers for the organs.
export function breathMarks(d) { const at = Object.fromEntries(d.bones.map((b, i) => [b, i])), y = (b) => d.head[at[b]][1]; return { hip: y('root'), low: y('spine04'), mid: y('spine02'), top: y('clavicle.L'), z: (d.head[at.spine02][2] + d.head[at.spine01][2]) / 2 }; }

export class Skin {
  constructor(d, rig) {
    this.d = d; this.rig = rig; const n = (this.n = d.pos.length / 3), F = (k = 3) => new Float32Array(n * k);
    this.rest = d.pos.slice(); this.base = F(); this.last = F(); this.lastV = F(); this.off = F(); this.vel = F(); this.P = F(); this.N = F(); this.pale = F(1); this.red = F(1); this.press = F(1); this.fresh = true;
    // stiffness and damping per vertex; clothing holds what is under it
    this.k = F(1); this.c = F(1); this.soft = F(1);
    // the scalp under the hair does not wobble
    const hair = d.cards.find((c) => /^hair/.test(c.name)), cells = new Set(), id = (P, o) => `${Math.round(P[o] / 0.02)},${Math.round(P[o + 1] / 0.02)},${Math.round(P[o + 2] / 0.02)}`; for (let o = 0; o < hair.pos.length; o += 3) for (const a of [-0.012, 0.012]) for (const b of [-0.012, 0.012]) for (const c of [-0.012, 0.012]) cells.add(id([hair.pos[o] + a, hair.pos[o + 1] + b, hair.pos[o + 2] + c], 0));
    for (let i = 0; i < n; i++) { const f = cells.has(id(d.pos, i * 3)) ? 0 : smooth(0.004, 0.055, d.flesh[i]) * (d.hem[i] > 0 ? 0.35 : 1), w = 2 * Math.PI * (15 - 9.6 * f); this.soft[i] = f; this.k[i] = w * w; this.c[i] = 2 * w * (0.34 + 0.1 * f); }
    // neighbours in one flat list
    const set = Array.from({ length: n }, () => new Set()), { at, tri } = d; for (let t = 0; t < tri.length; t += 3) { const a = at[tri[t]], b = at[tri[t + 1]], c = at[tri[t + 2]]; set[a].add(b).add(c); set[b].add(a).add(c); set[c].add(a).add(b); }
    this.start = new Uint32Array(n + 1); set.forEach((s, i) => { this.start[i + 1] = this.start[i] + s.size; }); this.next = new Uint16Array(this.start[n]); set.forEach((s, i) => { let o = this.start[i]; for (const j of s) this.next[o++] = j; });
    this.marks = breathMarks(d); const m = this.marks; this.air = F(); this.airAt = [];
    for (let i = 0; i < n; i++) {
      const x = d.pos[i * 3], y = d.pos[i * 3 + 1], z = d.pos[i * 3 + 2], f = smooth(-0.03, 0.09, z - m.z), chest = smooth(m.low, m.mid + 0.05, y) * (1 - smooth(m.top - 0.04, m.top + 0.07, y)) * (1 - smooth(0.13, 0.21, Math.abs(x))), belly = smooth(m.hip, m.hip + 0.07, y) * (1 - smooth(m.mid, m.mid + 0.1, y)) * (1 - smooth(0.13, 0.2, Math.abs(x)));
      const v = [chest * 0.034 * x, chest * f * 0.006, f * (chest * 0.0105 + belly * 0.012)]; if (vlen(v) > 1e-5) this.airAt.push(i); this.air.set(v, i * 3);
    }
    this.cards = d.cards.map((c) => { const t = strand(c); return { ...c, ...t, n: c.pos.length / 3, P: new Float32Array(c.pos.length) }; });
    this.nr = at.length; this.total = this.nr + this.cards.reduce((a, c) => a + c.n, 0); this.pinches = []; this.sphere = null; this.swing = [0, 0, 0]; this.swingV = [0, 0, 0]; this.headLast = null;
    this.floor = true; this.colliders = [];
  }

  // Rest shape with expression and breath, then linear blend skinning into `out`.
  skinTo(M, src, bone, weight, out, n) {
    for (let i = 0, o = 0, w4 = 0; i < n; i++, o += 3, w4 += 4) {
      const x = src[o], y = src[o + 1], z = src[o + 2]; let X = 0, Y = 0, Z = 0;
      for (let k = 0; k < 4; k++) { const w = weight[w4 + k]; if (!w) continue; const m = bone[w4 + k] * 12; X += w * (M[m] * x + M[m + 1] * y + M[m + 2] * z + M[m + 3]); Y += w * (M[m + 4] * x + M[m + 5] * y + M[m + 6] * z + M[m + 7]); Z += w * (M[m + 8] * x + M[m + 9] * y + M[m + 10] * z + M[m + 11]); }
      out[o] = X / 255; out[o + 1] = Y / 255; out[o + 2] = Z / 255;
    }
  }

  // Skin fold between two fingers. at: world point, across: direction in which the fingers close, size: metres.
  pinch(at, across, size) {
    const { P, N, n } = this, list = []; let i0 = 0, b = 1e9; for (let i = 0; i < n; i++) { const e = (P[i * 3] - at[0]) ** 2 + (P[i * 3 + 1] - at[1]) ** 2 + (P[i * 3 + 2] - at[2]) ** 2; if (e < b) { b = e; i0 = i; } }
    const nn = [N[i0 * 3], N[i0 * 3 + 1], N[i0 * 3 + 2]], a = vunit(vsub(across, vmul(nn, vdot(across, nn)))), t = vcross(nn, a), R = size * 1.6, give = 0.35 + 0.65 * smooth(0.004, 0.03, this.d.flesh[i0]);
    for (let i = 0; i < n; i++) {
      const v = [P[i * 3] - at[0], P[i * 3 + 1] - at[1], P[i * 3 + 2] - at[2]], r2 = vdot(v, v); if (r2 > R * R * 1.4 || vdot([N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], nn) < 0.1) continue;
      const u = vdot(v, a) / R, w = vdot(v, t) / (R * 0.8), q = Math.exp(-2.6 * (u * u + w * w)); if (q < 0.03) continue; list.push({ i, q, d: vadd(vmul(a, -vdot(v, a) * 0.6 * q * give), vmul(nn, size * 0.42 * give * Math.exp(-7 * u * u) * Math.exp(-2.5 * w * w))) });
    }
    const p = { list, drag: [0, 0, 0], frame: null, i: i0, seg: this.rig.owner[i0], max: 0.008 + 0.45 * Math.min(this.d.flesh[i0], 0.05), t: 0 }; this.pinches.push(p); return p;
  }

  update(M, face, breath, g, dt) {
    const { n, rest, d, base, off, vel, P, k, c, soft, last, lastV } = this;
    if (dt > 0 || this.fresh) {
      const src = (this.src ||= new Float32Array(rest.length)); src.set(rest); for (const i of this.airAt) { const o = i * 3; src[o] += this.air[o] * breath; src[o + 1] += this.air[o + 1] * breath; src[o + 2] += this.air[o + 2] * breath; }
      d.morph.forEach((m, j) => { const w = face[j]; if (Math.abs(w) < 0.004) return; for (let i = 0; i < m.at.length; i++) { const o = m.at[i] * 3; src[o] += m.d[i * 3] * w; src[o + 1] += m.d[i * 3 + 1] * w; src[o + 2] += m.d[i * 3 + 2] * w; } });
      this.skinTo(M, src, d.bone, d.weight, base, n); this.moveCards(M, face, dt, breath);
    }
    if (this.fresh) { last.set(base); lastV.fill(0); off.fill(0); vel.fill(0); this.fresh = false; }
    if (dt > 0) {
      const SUB = 3, h = dt / SUB, ih = 1 / dt, own = this.rig.owner, sag = this.rig.seg.map((_, s) => { const r = this.up[s]; return [g * r[0], g * (r[1] - 1), g * r[2]]; }), acc = (this.acc ||= new Float32Array(n * 3));
      for (let i = 0; i < n; i++) { const o = i * 3, s = soft[i], q = sag[own[i]]; for (let a = 0; a < 3; a++) { const v = (base[o + a] - last[o + a]) * ih, A = clamp((v - lastV[o + a]) * ih, -45, 45); lastV[o + a] = v; last[o + a] = base[o + a]; acc[o + a] = (-A * 0.55 + q[a]) * s; } }
      for (const p of this.pinches) { p.t = Math.min(1, p.t + dt / 0.12); }
      for (let s = 0; s < SUB; s++) {
        for (let i = 0; i < n; i++) { const o = i * 3, kk = k[i], b = 1 / (1 + h * c[i] + h * h * kk); for (let a = 0; a < 3; a++) { const v = (vel[o + a] + h * (acc[o + a] - kk * off[o + a])) * b; vel[o + a] = v; off[o + a] += v * h; } }
        this.spread(0.30);
        for (const p of this.pinches) for (const q of p.list) { const o = q.i * 3, w = Math.min(1, q.q * 1.5) * p.t; for (let a = 0; a < 3; a++) { const t = q.d[a] + p.drag[a] * q.q, e = (t - off[o + a]) * w; off[o + a] += e; vel[o + a] *= 1 - w; } }
        this.collide(h);
      }
      const slow = Math.exp(-dt / 1.3), fade = Math.exp(-dt / 7); for (const p of this.pinches) for (const q of p.list) { this.press[q.i] = Math.max(this.press[q.i], q.q * 0.8); this.red[q.i] = Math.min(1, this.red[q.i] + q.q * dt * 0.9); }
      for (let i = 0; i < n; i++) { const t = this.press[i]; this.pale[i] = t > this.pale[i] ? this.pale[i] + (t - this.pale[i]) * Math.min(1, dt * 12) : this.pale[i] * slow; this.red[i] *= fade; this.press[i] = 0; }
    }
    for (let i = 0; i < n * 3; i++) P[i] = base[i] + off[i];
    vertexNormals(P, d.at, d.tri, this.N);
  }

  // Shares displacement with the neighbours, so that a dent has smooth shoulders.
  spread(s) {
    const { off, start, next, n } = this, t = (this.tmp ||= new Float32Array(n * 3)); t.set(off);
    for (let i = 0, o = 0; i < n; i++, o += 3) { let x = 0, y = 0, z = 0; const a = start[i], b = start[i + 1]; for (let q = a; q < b; q++) { const j = next[q] * 3; x += t[j]; y += t[j + 1]; z += t[j + 2]; } const m = 1 / (b - a); off[o] += (x * m - t[o]) * s; off[o + 1] += (y * m - t[o + 1]) * s; off[o + 2] += (z * m - t[o + 2]) * s; }
  }

  collide(h) {
    const { n, base, off, vel, press } = this, S = this.sphere, cols = this.colliders, floor = this.floor, gap = 0.0012;
    for (let i = 0, o = 0; i < n; i++, o += 3) {
      const x = base[o] + off[o], y = base[o + 1] + off[o + 1], z = base[o + 2] + off[o + 2];
      if (floor && y < gap) { off[o + 1] += gap - y; if (vel[o + 1] < 0) vel[o + 1] = 0; press[i] = Math.max(press[i], Math.min(0.9, (gap - y) * 60)); }
      for (let q = 0; q < cols.length; q++) { const g = cols[q]; if (y > g.top + 0.01 || y < g.bottom) continue; const e = distance(g, x, y, z) - gap; if (e < 0 && e > -0.09) { for (let a = 0; a < 3; a++) { off[o + a] -= outward[a] * e; } const v = vel[o] * outward[0] + vel[o + 1] * outward[1] + vel[o + 2] * outward[2]; if (v < 0) for (let a = 0; a < 3; a++) vel[o + a] -= outward[a] * v; press[i] = Math.max(press[i], Math.min(0.9, -e * 60)); } }
      if (S) { const a = x - S.c[0], b = y - S.c[1], c = z - S.c[2], l2 = a * a + b * b + c * c; if (l2 < S.r * S.r) { const l = Math.sqrt(l2) || 1e-6, e = (S.r - l) / l; off[o] += a * e; off[o + 1] += b * e; off[o + 2] += c * e; vel[o] = vel[o + 1] = vel[o + 2] = 0; press[i] = Math.max(press[i], Math.min(1, (S.r - l) * 160)); } }
    }
  }

  // Hair, brows and lashes. Long hair swings like a pendulum behind the head.
  moveCards(M, face, dt, breath) {
    const hb = this.rig.at.head * 12, d = this.d, src = (this.csrc ||= []);
    const m = M, H = [m[hb + 1], m[hb + 5], m[hb + 9]], piv = this.cards[0].tie, w = piv ? [m[hb] * piv[0] + m[hb + 1] * piv[1] + m[hb + 2] * piv[2] + m[hb + 3], m[hb + 4] * piv[0] + m[hb + 5] * piv[1] + m[hb + 6] * piv[2] + m[hb + 7], m[hb + 8] * piv[0] + m[hb + 9] * piv[1] + m[hb + 10] * piv[2] + m[hb + 11]] : null;
    if (w && dt > 0) { const v = this.headLast ? vmul(vsub(w, this.headLast), 1 / dt) : [0, 0, 0], a = this.headV ? vmul(vsub(v, this.headV), 1 / dt) : [0, 0, 0]; this.headLast = w; this.headV = v; const lean = [-H[0] * 0.10, 0, -H[2] * 0.10], K = 62, C = 5.2, hh = dt / 2; for (let s = 0; s < 2; s++) for (let q = 0; q < 3; q += 2) { this.swingV[q] += hh * (-K * (this.swing[q] - lean[q]) - C * this.swingV[q] - clamp(a[q], -30, 30) * 0.42); this.swing[q] = clamp(this.swing[q] + this.swingV[q] * hh, -0.14, 0.14); } }
    this.cards.forEach((c, j) => {
      const s = (src[j] ||= new Float32Array(c.pos.length)); s.set(c.pos); c.morph.forEach((q, e) => { const u = face[e]; if (Math.abs(u) < 0.004) return; for (let i = 0; i < q.at.length; i++) { const o = q.at[i] * 3; s[o] += q.d[i * 3] * u; s[o + 1] += q.d[i * 3 + 1] * u; s[o + 2] += q.d[i * 3 + 2] * u; } });
      this.skinTo(M, s, c.bone, c.weight, c.P, c.n); if (c.free) for (let i = 0; i < c.n; i++) { const f = c.free[i]; if (f) { c.P[i * 3] += this.swing[0] * f; c.P[i * 3 + 2] += this.swing[2] * f; c.P[i * 3 + 1] += (Math.abs(this.swing[0]) + Math.abs(this.swing[2])) * f * 0.3; } }
    });
  }

  // Interleaved render vertices: position, normal (or strand direction for cards), blood in the skin, zero.
  write(out, M) {
    const { P, N, pale, red } = this, at = this.d.at; let q = 0;
    for (let i = 0; i < at.length; i++, q += 8) { const a = at[i], o = a * 3; out[q] = P[o]; out[q + 1] = P[o + 1]; out[q + 2] = P[o + 2]; out[q + 3] = N[o]; out[q + 4] = N[o + 1]; out[q + 5] = N[o + 2]; out[q + 6] = red[a] - pale[a]; out[q + 7] = 0; }
    const m = this.rig.at.head * 12; for (const c of this.cards) for (let i = 0; i < c.n; i++, q += 8) { const o = i * 3, t = c.dir; out[q] = c.P[o]; out[q + 1] = c.P[o + 1]; out[q + 2] = c.P[o + 2]; for (let a = 0; a < 3; a++) out[q + 3 + a] = M[m + a * 4] * t[o] + M[m + a * 4 + 1] * t[o + 1] + M[m + a * 4 + 2] * t[o + 2]; out[q + 6] = 0; out[q + 7] = 1; }
    return q / 8;
  }
}

// Direction of the strands at each hair card vertex and, for a pony tail, how freely it swings.
function strand(c) {
  const n = c.pos.length / 3, dir = new Float32Array(n * 3).fill(0), tri = c.tri, uv = c.uv; for (let i = 0; i < n; i++) dir[i * 3 + 1] = -1;
  if (tri && uv) { dir.fill(0); for (let t = 0; t < tri.length; t += 3) { const [a, b, e] = [tri[t], tri[t + 1], tri[t + 2]], p = (i) => [c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]], e1 = vsub(p(b), p(a)), e2 = vsub(p(e), p(a)), u1 = uv[b * 2] - uv[a * 2], v1 = uv[b * 2 + 1] - uv[a * 2 + 1], u2 = uv[e * 2] - uv[a * 2], v2 = uv[e * 2 + 1] - uv[a * 2 + 1], det = u1 * v2 - u2 * v1; if (Math.abs(det) < 1e-12) continue; const g = vmul(vsub(vmul(e2, u1), vmul(e1, u2)), Math.sign(det)); for (const i of [a, b, e]) for (let k = 0; k < 3; k++) dir[i * 3 + k] += g[k]; } for (let i = 0; i < n; i++) { const v = vunit([dir[i * 3], dir[i * 3 + 1], dir[i * 3 + 2]]); dir.set(v, i * 3); } }
  if (c.name !== 'hair_f') return { dir }; let hi = -9, zb = 9; for (let i = 0; i < n; i++) { hi = Math.max(hi, c.pos[i * 3 + 1]); zb = Math.min(zb, c.pos[i * 3 + 2]); }
  const free = new Float32Array(n), tieY = hi - 0.14; for (let i = 0; i < n; i++) { const y = c.pos[i * 3 + 1], z = c.pos[i * 3 + 2]; free[i] = smooth(tieY, tieY - 0.24, y) * smooth(-0.045, -0.075, z) * 1.0; } return { dir, free, tie: [0, tieY, zb + 0.03] };
}
