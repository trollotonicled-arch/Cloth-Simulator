// Position-based rigid body dynamics (XPBD) for one person: joints with ranges of motion, muscles that steer
// towards a target pose with limited strength, contact of the real skin with floors and objects, grips and pushes.
import { qmul, qinv, qrot, qnorm, qlog, vadd, vsub, vmul, vdot, vcross, vlen, clamp } from './quat.js';
import { SEG, SI } from './rig.js';

const SELF = [['farm', 'pelvis'], ['farm', 'belly'], ['farm', 'chest'], ['farm', 'thigh'], ['hand', 'pelvis'], ['hand', 'belly'], ['hand', 'chest'], ['hand', 'thigh'], ['hand', 'head'], ['farm', 'head']];

export class Ragdoll {
  constructor(rig) {
    this.rig = rig; const n = (this.n = SEG.length), F = () => new Float64Array(n * 3);
    this.x = F(); this.px = F(); this.v = F(); this.w = F(); this.ax = F(); this.q = new Float64Array(n * 4); this.pq = new Float64Array(n * 4); this.R = new Float64Array(n * 9);
    this.im = Float64Array.from(rig.seg, (s) => 1 / s.m); this.i1 = Float64Array.from(rig.seg, (s) => 1 / Math.max(s.inertia[0], 0.0012)); this.i2 = Float64Array.from(rig.seg, (s) => 1 / Math.max(s.inertia[1], 0.0022));
    this.target = rig.joints.map(() => [0, 0, 0, 1]); this.lastTarget = rig.joints.map(() => [0, 0, 0, 1]); this.spin = rig.joints.map(() => [0, 0, 0]);
    this.tone = 1; this.strength = Float64Array.from(rig.joints, () => 1); this.gravity = 9.81; this.friction = 0.75; this.floor = true; this.colliders = [];
    this.root = { on: 0, x: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], px: null, fh: 450, fv: 950, tq: 420, kh: 5200, kv: 15000 };
    this.grips = new Map(); this.pushes = [];
    const c = rig.contacts; this.cs = Uint8Array.from(c, (p) => p.s); this.cr = Float64Array.from(c.flatMap((p) => p.r)); this.cl = new Float64Array(c.length); this.cn = new Float64Array(c.length * 3); this.loose = false; this.load = new Float64Array(n); this.touching = 0;
    this.caps = rig.capsules.map((k) => ({ s: k.s, a: vsub(k.a, rig.seg[k.s].com), b: vsub(k.b, rig.seg[k.s].com), r: k.r, wa: [0, 0, 0], wb: [0, 0, 0] }));
    this.pairs = []; const base = (i) => rig.seg[this.caps[i].s];
    for (let i = 0; i < this.caps.length; i++) for (let j = i + 1; j < this.caps.length; j++) {
      const a = base(i), b = base(j), hit = SELF.some(([p, r]) => (a.base === p && b.base === r) || (a.base === r && b.base === p)) || (a.base === b.base && ['thigh', 'shin', 'farm', 'hand', 'foot'].includes(a.base) && a.side !== b.side) || (['farm', 'hand'].includes(a.base) && ['farm', 'hand'].includes(b.base) && a.side !== b.side);
      if (hit) { const A = this.caps[i], B = this.caps[j], ca = vadd(A.a, a.com), cb = vadd(A.b, a.com), da = vadd(B.a, b.com), db = vadd(B.b, b.com), [p, q] = nearest(ca, cb, da, db); this.pairs.push([i, j, Math.min(0, vlen(vsub(p, q)) - A.r - B.r - 0.002)]); }
    }
    this.reset();
  }

  reset() { this.rig.seg.forEach((s, i) => { this.x.set(s.com, i * 3); this.q.set([0, 0, 0, 1], i * 4); }); this.v.fill(0); this.w.fill(0); this.px.set(this.x); this.pq.set(this.q); this.root.px = null; this.grips.clear(); }

  // Puts every segment exactly where the target pose wants it.
  place(root, rot) {
    const { rig } = this; this.setQ(0, rot); this.x.set(vadd(root, qrot(rot, vsub(rig.seg[0].com, rig.d.head[0]))), 0);
    rig.joints.forEach((j, k) => { const p = this.getX(j.p), q = this.getQ(j.p), c = qnorm(qmul(q, this.target[k])); this.setQ(j.c, c); const a = vadd(p, qrot(q, vsub(j.at, rig.seg[j.p].com))); this.x.set(vsub(a, qrot(c, vsub(j.at, rig.seg[j.c].com))), j.c * 3); });
    this.v.fill(0); this.w.fill(0); this.px.set(this.x); this.pq.set(this.q); this.root.px = null;
  }

  getX(i) { return [this.x[i * 3], this.x[i * 3 + 1], this.x[i * 3 + 2]]; }
  getQ(i) { return [this.q[i * 4], this.q[i * 4 + 1], this.q[i * 4 + 2], this.q[i * 4 + 3]]; }
  setQ(i, q) { this.q.set(q, i * 4); }
  point(i, r) { return vadd(this.getX(i), qrot(this.getQ(i), r)); }
  local(i, p) { return qrot(qinv(this.getQ(i)), vsub(p, this.getX(i))); }
  velocityAt(i, p) { const r = vsub(p, this.getX(i)), w = [this.w[i * 3], this.w[i * 3 + 1], this.w[i * 3 + 2]]; return vadd([this.v[i * 3], this.v[i * 3 + 1], this.v[i * 3 + 2]], vcross(w, r)); }
  impulse(i, p, j) { const r = vsub(p, this.getX(i)), t = this.invI(i, vcross(r, j)); for (let a = 0; a < 3; a++) { this.v[i * 3 + a] += j[a] * this.im[i]; this.w[i * 3 + a] += t[a]; } }

  invI(i, v) { const a0 = this.ax[i * 3], a1 = this.ax[i * 3 + 1], a2 = this.ax[i * 3 + 2], d = (a0 * v[0] + a1 * v[1] + a2 * v[2]) * (this.i1[i] - this.i2[i]), k = this.i2[i]; return [v[0] * k + a0 * d, v[1] * k + a1 * d, v[2] * k + a2 * d]; }
  axes() { for (let i = 0; i < this.n; i++) this.ax.set(qrot(this.getQ(i), this.rig.seg[i].axis), i * 3); }
  turn(i, d) {      // small world rotation d
    const o = i * 4, q = this.q, x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3], a = d[0] / 2, b = d[1] / 2, c = d[2] / 2;
    const X = x + a * w + b * z - c * y, Y = y + b * w + c * x - a * z, Z = z + c * w + a * y - b * x, W = w - a * x - b * y - c * z, l = 1 / Math.sqrt(X * X + Y * Y + Z * Z + W * W); q[o] = X * l; q[o + 1] = Y * l; q[o + 2] = Z * l; q[o + 3] = W * l;
  }

  // Moves two segments (b = -1: the world) so that the gap d at their anchors closes. Returns the multiplier.
  pull(a, ra, b, rb, d, alpha, cap = Infinity) {
    const l = vlen(d); if (l < 1e-9) return 0; const n = vmul(d, 1 / l), ta = vcross(ra, n), ia = this.invI(a, ta); let w = this.im[a] + vdot(ta, ia), tb, ib;
    if (b >= 0) { tb = vcross(rb, n); ib = this.invI(b, tb); w += this.im[b] + vdot(tb, ib); }
    const lam = Math.min(l / (w + alpha), cap); for (let k = 0; k < 3; k++) this.x[a * 3 + k] += n[k] * lam * this.im[a]; this.turn(a, vmul(ia, lam));
    if (b >= 0) { for (let k = 0; k < 3; k++) this.x[b * 3 + k] -= n[k] * lam * this.im[b]; this.turn(b, vmul(ib, -lam)); } return lam;
  }
  // Turns two segments against each other by the world rotation vector e.
  twist(a, b, e, alpha, cap = Infinity) {
    const l = vlen(e); if (l < 1e-7) return 0; const n = vmul(e, 1 / l), ia = this.invI(a, n), ib = b >= 0 ? this.invI(b, n) : null, w = vdot(n, ia) + (ib ? vdot(n, ib) : 0), lam = Math.min(l / (w + alpha), cap);
    this.turn(a, vmul(ia, lam)); if (ib) this.turn(b, vmul(ib, -lam)); return lam;
  }

  step(dt, sub = 16) {
    const h = dt / sub, { rig, n, x, q, v, w } = this, J = rig.joints, root = this.root, rv = root.px ? vmul(vsub(root.x, root.px), 1 / dt) : [0, 0, 0], r0 = root.px || root.x.slice(), rq0 = root.pq || root.q;
    J.forEach((_, k) => { this.spin[k] = vmul(qlog(qmul(qinv(this.lastTarget[k]), this.target[k])), 1 / dt); if (vlen(this.spin[k]) > 25) this.spin[k] = [0, 0, 0]; });
    const rw = vmul(qlog(qmul(root.q, qinv(rq0))), 1 / dt); this.load.fill(0); this.touching = 0;
    for (let s = 0; s < sub; s++) {
      for (let i = 0; i < n; i++) { const o = i * 3; v[o + 1] -= this.gravity * h; for (let a = 0; a < 3; a++) { this.px[o + a] = x[o + a]; x[o + a] += v[o + a] * h; } for (let a = 0; a < 4; a++) this.pq[i * 4 + a] = q[i * 4 + a]; this.turn(i, [w[o] * h, w[o + 1] * h, w[o + 2] * h]); }
      this.axes(); const ih2 = 1 / (h * h), f = (s + 1) / sub;
      // muscles
      for (let k = 0; k < J.length; k++) {
        const j = J[k], qp = this.getQ(j.p), qc = this.getQ(j.c), t = this.strength[k] * this.tone, rel = qmul(qinv(qp), qc);
        if (t > 0.01) { const goal = this.target[k], back = vmul(this.spin[k], -(1 - f) * dt), want = qmul(goal, qnorm([back[0] / 2, back[1] / 2, back[2] / 2, 1])), e = qlog(qmul(qmul(qp, want), qinv(qc))); this.twist(j.c, j.p, e, ih2 / (j.k * t * t), j.tau * t * h * h); }
        // range of motion
        const r = qlog(rel); let over = null; for (const a of j.axes) { const c = vdot(r, a.v), m = c < a.lo ? a.lo - c : c > a.hi ? a.hi - c : 0; if (m) over = over ? vadd(over, vmul(a.v, m)) : vmul(a.v, m); }
        if (over) this.twist(j.c, j.p, qrot(qp, over), ih2 / 4000);
      }
      if (root.on > 0) {
        const X = vadd(r0, vmul(vsub(root.x, r0), f)), hip = this.point(0, vsub(rig.d.head[0], rig.seg[0].com)), d = vsub(X, hip), g = root.on;
        this.pull(0, vsub(hip, this.getX(0)), -1, null, [d[0], 0, d[2]], ih2 / (root.kh * g), root.fh * g * h * h); this.pull(0, vsub(hip, this.getX(0)), -1, null, [0, d[1], 0], ih2 / (root.kv * g), root.fv * g * h * h);
        const e = qlog(qmul(root.q, qinv(this.getQ(0)))); this.twist(0, -1, vsub(e, vmul(rw, (1 - f) * dt)), ih2 / (1400 * g), root.tq * g * h * h);
      }
      for (const g of this.grips.values()) { const p = this.point(g.s, g.r); this.pull(g.s, vsub(p, this.getX(g.s)), -1, null, vsub(g.to, p), ih2 / g.k, g.max * h * h); }
      // joints hold together, twice, outwards and back
      for (let it = 0; it < 2; it++) for (let m = 0; m < J.length; m++) { const j = J[it ? J.length - 1 - m : m], qp = this.getQ(j.p), qc = this.getQ(j.c), rp = qrot(qp, vsub(j.at, rig.seg[j.p].com)), rc = qrot(qc, vsub(j.at, rig.seg[j.c].com)), d = vsub(vadd(this.getX(j.p), rp), vadd(this.getX(j.c), rc)); this.pull(j.c, rc, j.p, rp, d, 0); }
      if (s % 2 === 0) this.selfContact(ih2);
      this.contact(h, ih2);
      for (let i = 0; i < n; i++) {
        const o = i * 3; for (let a = 0; a < 3; a++) v[o + a] = (x[o + a] - this.px[o + a]) / h;
        const p = [this.pq[i * 4], this.pq[i * 4 + 1], this.pq[i * 4 + 2], this.pq[i * 4 + 3]], d = qmul(this.getQ(i), qinv(p)), g = (d[3] < 0 ? -2 : 2) / h; for (let a = 0; a < 3; a++) w[o + a] = d[a] * g;
        const sp = Math.hypot(w[o], w[o + 1], w[o + 2]), lim = 38; if (sp > lim) for (let a = 0; a < 3; a++) w[o + a] *= lim / sp;
      }
      // a body that falls does not bounce: what pushed it out of the floor leaves no speed behind
      if (this.loose) for (let c = 0; c < this.cs.length; c++) { if (!(this.cl[c] > 0)) continue; const i = this.cs[c], n_ = [this.cn[c * 3], this.cn[c * 3 + 1], this.cn[c * 3 + 2]], r = qrot(this.getQ(i), [this.cr[c * 3], this.cr[c * 3 + 1], this.cr[c * 3 + 2]]), o = i * 3, vp = vadd([v[o], v[o + 1], v[o + 2]], vcross([w[o], w[o + 1], w[o + 2]], r)), vn = vdot(vp, n_); if (vn < 0.1) continue; const t = vcross(r, n_), ti = this.invI(i, t), j = -(vn - 0.1) / (this.im[i] + vdot(t, ti)); for (let a = 0; a < 3; a++) { v[o + a] += n_[a] * j * this.im[i]; w[o + a] += ti[a] * j; } }
      // tissue and muscles damp the joints; an active muscle damps towards the motion it wants
      for (let k = 0; k < J.length; k++) {
        const j = J[k], t = this.strength[k] * this.tone, qp = this.getQ(j.p), want = qrot(qmul(qp, this.target[k]), this.spin[k]), a = j.c * 3, b = j.p * 3, c = j.k * (0.030 * t + 0.006) * h;
        const d = [w[a] - w[b] - want[0] * t, w[a + 1] - w[b + 1] - want[1] * t, w[a + 2] - w[b + 2] - want[2] * t], l = vlen(d); if (l < 1e-6) continue; const nn = vmul(d, 1 / l), ia = this.invI(j.c, nn), ib = this.invI(j.p, nn), W = vdot(nn, ia) + vdot(nn, ib), P = l * c / (1 + c * W);
        for (let m = 0; m < 3; m++) { w[a + m] -= ia[m] * P; w[b + m] += ib[m] * P; }
      }
      if (root.on > 0) { const g = Math.min(1, 26 * h * root.on), gy = Math.min(1, 30 * h * root.on), t = Math.min(1, 24 * h * root.on), lim = root.fh * h * 6; for (let a = 0; a < 3; a++) { const o = a, dv = clamp((rv[a] - v[o]) * (a === 1 ? gy : g), -lim, lim); v[o] += dv; w[o] += clamp((rw[a] - w[o]) * t, -2, 2); } }
      for (const g of this.grips.values()) { const p = this.point(g.s, g.r), u = this.velocityAt(g.s, p); this.impulse(g.s, p, vmul(u, -clamp(0.10 * g.k * h * 0.16, 0, 0.25 / this.im[g.s]))); }
      const air = Math.exp(-0.05 * h); for (let i = 0; i < n * 3; i++) { v[i] *= air; w[i] *= air; }
    }
    root.px = root.x.slice(); root.pq = root.q.slice(); this.lastTarget = this.target.map((t) => t.slice());
  }

  contact(h, ih2) {
    const { cs, cr, cl, x, q, px, pq } = this, N = cs.length, cols = this.colliders, soft = ih2 / 14000;
    for (let c = 0; c < N; c++) {
      const s = cs[c], o = s * 3, k = s * 4, rx = cr[c * 3], ry = cr[c * 3 + 1], rz = cr[c * 3 + 2], a = q[k], b = q[k + 1], d = q[k + 2], e = q[k + 3];
      const tx = 2 * (b * rz - d * ry), ty = 2 * (d * rx - a * rz), tz = 2 * (a * ry - b * rx), wx = rx + e * tx + b * tz - d * ty, wy = ry + e * ty + d * tx - a * tz, wz = rz + e * tz + a * ty - b * tx;
      const X = x[o] + wx, Y = x[o + 1] + wy, Z = x[o + 2] + wz; let dep = 0, n = null, vs = null, stiff = 1, mu = this.friction; cl[c] = 0;
      if (this.floor && Y < 0) { dep = -Y; n = UP; }
      for (const g of cols) { const hit = distance(g, X, Y, Z); if (hit < 0 && -hit > dep) { dep = -hit; n = OUT.slice(); vs = g.belt && OUT[1] > 0.7 ? g.belt : null; stiff = g.soft || 1; mu = g.grip ?? this.friction; } }
      if (!n) continue;
      const r = [wx, wy, wz], t = vcross(r, n), it = this.invI(s, t), w = this.im[s] + vdot(t, it), lam = dep / (w + soft / (stiff * (1 + 6 * (dep / 0.02) ** 2)));      // flesh gives way a little, the bone under it does not
      this.cn[c * 3] = n[0]; this.cn[c * 3 + 1] = n[1]; this.cn[c * 3 + 2] = n[2];  cl[c] = lam * ih2; this.load[s] += lam * ih2; this.touching++;
      for (let m = 0; m < 3; m++) x[o + m] += n[m] * lam * this.im[s]; this.turn(s, vmul(it, lam));
      // friction holds the contact point where it was, up to the Coulomb limit
      const A = pq[k], B = pq[k + 1], D = pq[k + 2], E = pq[k + 3], ux = 2 * (B * rz - D * ry), uy = 2 * (D * rx - A * rz), uz = 2 * (A * ry - B * rx), P = [px[o] + rx + E * ux + B * uz - D * uy, px[o + 1] + ry + E * uy + D * ux - A * uz, px[o + 2] + rz + E * uz + A * uy - B * ux];
      let sl = [X - P[0], Y - P[1], Z - P[2]]; if (vs) sl = vsub(sl, vmul(vs, h)); const sn = vdot(sl, n); sl = vsub(sl, vmul(n, sn)); const l = vlen(sl);
      if (l > 1e-8) { const nt = vmul(sl, -1 / l), tt = vcross(r, nt), ii = this.invI(s, tt), wt = this.im[s] + vdot(tt, ii), lt = Math.min(l / wt, mu * lam); for (let m = 0; m < 3; m++) x[o + m] += nt[m] * lt * this.im[s]; this.turn(s, vmul(ii, lt)); }
    }
  }

  capsuleEnds() { for (const c of this.caps) { const q = this.getQ(c.s), p = this.getX(c.s); c.wa = vadd(p, qrot(q, c.a)); c.wb = vadd(p, qrot(q, c.b)); } }
  selfContact(ih2) {
    this.capsuleEnds();
    for (const [i, j, slack] of this.pairs) {
      const A = this.caps[i], B = this.caps[j], reach = A.r + B.r, m = Math.abs(A.wa[1] + A.wb[1] - B.wa[1] - B.wb[1]) / 2; if (m > reach + 0.5) continue;
      const [p, q] = nearest(A.wa, A.wb, B.wa, B.wb), d = vsub(p, q), l = vlen(d), gap = l - reach - slack; if (gap >= 0 || l < 1e-6) continue;
      this.pull(A.s, vsub(p, this.getX(A.s)), B.s, vsub(q, this.getX(B.s)), vmul(d, -gap / l), ih2 / 30000);
    }
  }

  // Centre of mass and its velocity.
  balance() { const c = [0, 0, 0], u = [0, 0, 0]; let m = 0; this.rig.seg.forEach((s, i) => { m += s.m; for (let a = 0; a < 3; a++) { c[a] += this.x[i * 3 + a] * s.m; u[a] += this.v[i * 3 + a] * s.m; } }); return { c: vmul(c, 1 / m), v: vmul(u, 1 / m) }; }
}

const UP = [0, 1, 0], OUT = [0, 1, 0];
// Signed distance to a box, ball, capsule or cylinder; the outward normal goes to OUT.
export function distance(g, X, Y, Z) {
  const p = g.pos, q = g.quat; let x = X - p[0], y = Y - p[1], z = Z - p[2]; const turned = q[3] < 0.99999;
  if (turned) [x, y, z] = qrot(qinv(q), [x, y, z]); const D = g.dims; let nx = 0, ny = 1, nz = 0, d;
  if (g.type === 0) { const l = Math.hypot(x, y, z) || 1e-9; nx = x / l; ny = y / l; nz = z / l; d = l - D[0]; }
  else if (g.type === 1) {
    const r = D[3], ax = Math.abs(x) - D[0] + r, ay = Math.abs(y) - D[1] + r, az = Math.abs(z) - D[2] + r; if (ax > 0.1 + r || ay > 0.1 + r || az > 0.1 + r) return 1;
    const mx = Math.max(ax, 0), my = Math.max(ay, 0), mz = Math.max(az, 0), o = Math.sqrt(mx * mx + my * my + mz * mz);
    if (o > 1e-9) { nx = Math.sign(x) * mx / o; ny = Math.sign(y) * my / o; nz = Math.sign(z) * mz / o; d = o - r; } else if (ax > ay && ax > az) { nx = Math.sign(x); ny = 0; d = ax - r; } else if (ay > az) { ny = Math.sign(y); d = ay - r; } else { ny = 0; nz = Math.sign(z); d = az - r; }
  } else if (g.type === 2) { const c = clamp(y, -D[1], D[1]), l = Math.hypot(x, y - c, z) || 1e-9; nx = x / l; ny = (y - c) / l; nz = z / l; d = l - D[0]; }
  else if (g.type === 4) { const l = Math.hypot(x, z) || 1e-9, a = l - D[0], b = Math.abs(y) - D[1]; if (a > b) { nx = x / l; nz = z / l; ny = 0; d = a; } else { ny = Math.sign(y); d = b; } if (a > 0 && b > 0) d = Math.hypot(a, b); }
  else return 1;
  if (turned) { const o = qrot(q, [nx, ny, nz]); OUT[0] = o[0]; OUT[1] = o[1]; OUT[2] = o[2]; } else { OUT[0] = nx; OUT[1] = ny; OUT[2] = nz; }
  return d;
}
export const outward = OUT;

// Closest points of two segments.
export function nearest(a, b, c, d) {
  const u = vsub(b, a), v = vsub(d, c), r = vsub(a, c), A = vdot(u, u), E = vdot(v, v), F = vdot(v, r), C = vdot(u, r), B = vdot(u, v), den = A * E - B * B; let s = den > 1e-9 ? clamp((B * F - C * E) / den, 0, 1) : 0.5, t = (B * s + F) / (E || 1e-9);
  if (t < 0) { t = 0; s = clamp(-C / (A || 1e-9), 0, 1); } else if (t > 1) { t = 1; s = clamp((B - C) / (A || 1e-9), 0, 1); }
  return [vadd(a, vmul(u, s)), vadd(c, vmul(v, t))];
}
