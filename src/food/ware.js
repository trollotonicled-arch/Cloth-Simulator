// Glasses, bowls and plates as rigid bodies: they slide, tip over, roll, knock against each other and stop at whatever
// stands in their way. What they hold counts as part of their weight. A vessel that nothing disturbs stays exactly put.
import { qmul, qinv, qrot, qnorm, qslerp, vadd, vsub, vmul, vdot, vcross, vlen, clamp } from '../body/quat.js';
import { distance, outward } from '../body/ragdoll.js';
import { shapeOf } from './vessels.js';

const { PI, cos, sin, max, min, abs, hypot, sqrt } = Math, DENSITY = { glass: 2500, porcelain: 2400, steel: 7850 }, SEG = 12, UP = [0, 1, 0];

// Mass, centre and moments of a turned wall, and the points on its outline that can touch something.
const cache = new Map();
function wareOf(id, mat) {
  if (cache.has(id)) return cache.get(id); const s = shapeOf(id), { ring } = s, rho = DENSITY[mat] || 2500; let m = 0, my = 0, r2 = 0, y2 = 0;
  for (let i = 0; i < ring.length; i++) {      // Green's theorem over the outline, turned about the axis
    const [r0, y0] = ring[i], [r1, y1] = ring[(i + 1) % ring.length], dy = y1 - y0; for (let k = 0; k < 4; k++) { const t = (k + 0.5) / 4, r = r0 + (r1 - r0) * t, y = y0 + dy * t, a = dy / 4; m += PI * r * r * a; my += PI * r * r * y * a; y2 += PI * r * r * y * y * a; r2 += (PI / 2) * r ** 4 * a; }
  }
  const sg = Math.sign(m) || 1; m *= sg * rho; my *= sg * rho; r2 *= sg * rho; y2 *= sg * rho; const cy = my / m, out = [];
  // the outside as radius over height, and three rings of points: foot, widest place, lip
  const outer = new Float32Array(64); for (let k = 0; k < 64; k++) { const y = (s.H * k) / 63; let r = 0; for (let i = 0; i < ring.length; i++) { const [r0, a] = ring[i], [r1, b] = ring[(i + 1) % ring.length]; if ((a - y) * (b - y) <= 0 && a !== b) r = max(r, r0 + ((r1 - r0) * (y - a)) / (b - a)); } outer[k] = r; } outer[0] = max(outer[0], outer[1]); outer[63] = max(outer[63], outer[62]);
  let foot = 0; for (const [r, y] of ring) if (y < 0.0004) foot = max(foot, r); const wide = ring.reduce((a, p) => (p[0] > a[0] ? p : a)), lip = ring.reduce((a, p) => (p[1] > a[1] ? p : a)), rows = [[foot, 0], wide, [lip[0], lip[1]]]; if (wide[1] < s.H * 0.8 && wide[1] > s.H * 0.02) rows.push([outer[40], (s.H * 40) / 63]); else rows.push([outer[32], (s.H * 32) / 63]);
  const facing = rows.map((q) => q.slice()); for (const [r, y] of rows) for (let k = 0; k < SEG; k++) out.push([r * cos((k / SEG) * 2 * PI), y, r * sin((k / SEG) * 2 * PI)]);
  const w = { m, cy, Ia: r2, It: r2 / 2 + y2 - m * cy * cy, outer, foot, facing, points: out, H: s.H, R: s.R }; cache.set(id, w); return w;
}

export class Ware {
  constructor(kitchen) { this.k = kitchen; this.list = []; }

  setup() {
    const { k } = this; this.list = k.vessels; this.solids = null;
    for (const v of this.list) { v.ware = wareOf(v.vessel, v.mat); v.vel = [0, 0, 0]; v.om = [0, 0, 0]; v.rest = 1; v.place = v.pos.slice(); v.load = null; v.in = null; }
    this.weigh();
  }
  // A blender's jar stands locked on its base; a cake tin is moved by the baker alone.
  bolted(v) { return v.fixed === 2 || (v.fixed === 1 && vlen(vsub(v.pos, v.place)) < 0.004); }

  // Weight of the wall and of what is in it.
  weigh() {
    const { k } = this; for (const v of this.list) {
      const w = v.ware, s = shapeOf(v.vessel); let m = w.m, my = w.m * w.cy, It = w.It, c = [];
      const q = k.holds(v), ml = q.ml; if (ml > 0.5) { const mass = (ml * (q.dens || 1)) / 1000, h = max(0.004, min(q.top, s.rim) - s.bottom); c.push([mass, s.bottom + h / 2, h * h / 12 + (s.R * 0.6) ** 2 / 4]); }
      for (const p of k.pieces) if (p && k.IN[p.slot] === v.slot + 1) { const y = clamp(qrot(qinv(v.quat), vsub(k.at(p.slot), v.pos))[1], 0, s.H); c.push([p.rho * p.vol * (p.left ?? 1), y, p.R ** 2 * 0.4]); }
      for (const [a, y] of c) { m += a; my += a * y; } const cy = my / m; It += w.m * (w.cy - cy) ** 2; for (const [a, y, e] of c) It += a * ((y - cy) ** 2 + e); v.load = { m, cy, It, Ia: w.Ia + (m - w.m) * (s.R * 0.3) ** 2 }; k.sim.CO[v.slot * 32 + 21] = this.bolted(v) ? 0 : m;
    }
  }
  com(v) { return vadd(v.pos, qrot(v.quat, [0, v.load.cy, 0])); }
  turnInv(v, t) { const a = qrot(v.quat, UP), { It, Ia } = v.load, d = vdot(a, t) * (1 / Ia - 1 / It); return [t[0] / It + a[0] * d, t[1] / It + a[1] * d, t[2] / It + a[2] * d]; }
  wake(v) { if (!this.bolted(v)) v.rest = 0; }

  near() {      // boxes, balls and posts that a vessel can stand on or run into
    return this.solids ||= this.k.sim.solid.filter((c) => [0, 1, 2, 4].includes(c.type) && !c.ball && !c.limb && !c.mallet && !c.lid && !(c.pos[1] < -5) && !(c.on !== undefined && c.blade !== undefined));
  }

  // How far v has to be raised at this place and tilt so that it clears the solids and every vessel but `to`. The search starts
  // from `up`, just under the height it had, so that a thin plate cannot end up between two of its points.
  above(v, at, quat, to, up = 0) {
    up = max(0, up); const own = (c) => c.on !== undefined && this.list[c.on] === v, S = this.near().filter((c) => !own(c)), W = this.list.filter((w) => w !== v && w !== to), P = v.ware.points.map((p) => vadd(at, qrot(quat, p)));
    for (let it = 0; it < 24; it++) { let d = 0; for (const p of P) { for (const c of S) d = max(d, -distance(c, p[0], p[1] + up, p[2]) - 0.0004); for (const w of W) d = max(d, -(this.against(w, [p[0], p[1] + up, p[2]], false)?.d ?? 0)); } if (d < 0.0002) break; up += max(d, 0.002); } return up;
  }

  // Lowest way out of the other vessel for a point: up over its rim, out at its side, or down at its foot. When this vessel
  // stands in the other one, the hollow holds it instead.
  against(w, p, inside) {
    const l = qrot(qinv(w.quat), vsub(p, w.pos)), W = w.ware, s = shapeOf(w.vessel), r = hypot(l[0], l[2]); if (l[1] < -0.002 || l[1] > W.H || r > W.R) return null; let d, n;
    if (inside) { if (l[1] >= s.rim) return null; const x = min(r / s.h, s.nr - 1.01), y = clamp((l[1] - s.y0) / s.h, 0, s.ny - 1.01), i = x | 0, j = y | 0, g = (a, b) => s.well[b * s.nr + a]; d = g(i, j); if (d >= 0) return null; let gr = g(i + 1, j) - g(i, j), gy = g(i, j + 1) - g(i, j); const m = hypot(gr, gy) || 1; gr /= m; gy /= m; n = r > 1e-6 ? [(l[0] / r) * gr, gy, (l[2] / r) * gr] : [0, 1, 0]; }
    else { const t = clamp((l[1] / W.H) * 63, 0, 62.99), i = t | 0, R = W.outer[i] + (W.outer[i + 1] - W.outer[i]) * (t - i), a = r - R, b = l[1] - W.H, c = -l[1]; if (a >= 0) return null; if (a >= b && a >= c) { d = a; n = r > 1e-6 ? [l[0] / r, 0, l[2] / r] : [1, 0, 0]; } else if (b >= c) { d = b; n = [0, 1, 0]; } else { d = c; n = [0, -1, 0]; } }
    return { d, n: qrot(w.quat, n) };
  }
  // The points of v that look straight at w, so that two round walls meet exactly and not only between their outline points.
  toward(v, w) { const o = vadd(w.pos, qrot(w.quat, [0, w.ware.H / 2, 0])), l = qrot(qinv(v.quat), vsub(o, v.pos)), m = hypot(l[0], l[2]) || 1; return v.ware.facing.map(([r, y]) => vadd(v.pos, qrot(v.quat, [(l[0] / m) * r, y, (l[2] / m) * r]))); }
  // Whether v stands in w: decided when its foot passes the rim, and true until it is lifted out again.
  nest(v, w) {
    const s = shapeOf(w.vessel), l = qrot(qinv(w.quat), vsub(v.pos, w.pos)), r = hypot(l[0], l[2]); if (v.in === w) { if (l[1] > s.rim || r > s.R * 1.2) v.in = null; } else if (!v.in && l[1] <= s.rim && l[1] > s.rim - 0.03 && r < s.inner[63] * 0.75 && v.ware.R < s.inner[63]) v.in = w; return v.in === w;
  }

  // One frame. `held`: vessels led by a hand (1), which stop at walls and push what is loose, or by the pouring (2), which knows its way.
  step(dt, held) {
    const { k } = this, H = k.sim.HIT, g = k.sim.p.gravity ?? 9.81; let any = false;
    for (const v of this.list) {      // what struck it in the last frame
      const o = v.slot * 8, J = [H[o], H[o + 1], H[o + 2]], T = [H[o + 3], H[o + 4], H[o + 5]]; v.lead = held.has(v); if (this.bolted(v) || v.lead) { v.J = null; if (v.lead) any = true; continue; }
      const { m, cy } = v.load, still = m * g * dt, side = hypot(J[0], J[2]), tip = hypot(T[0], T[2]);
      if (v.rest >= 1 && (side > 0.3 * (still - min(0, J[1])) || tip > 0.9 * v.ware.foot * (still - min(0, J[1])) || J[1] > still)) v.rest = 0; if (v.rest < 1) any = true;
      v.J = v.rest < 1 && (J[0] || J[1] || J[2]) ? { J, T: vsub(T, vcross(qrot(v.quat, [0, cy, 0]), J)) } : null;
    }
    if (!any) return; const live = this.list, n = 8, h = dt / n, solids = this.near();
    for (const v of live) if (v.J) { v.vel = vadd(v.vel, vmul(v.J.J, 1 / v.load.m)); v.om = vadd(v.om, this.turnInv(v, v.J.T)); const w = vlen(v.om); if (w > 40) v.om = vmul(v.om, 40 / w); }
    for (const v of live) if (v.lead) { v.from = { p: v.was || v.pos.slice(), q: v.wasQ || v.quat.slice() }; v.to = { p: v.pos.slice(), q: v.quat.slice() }; v.vel = vmul(vsub(v.to.p, v.from.p), 1 / dt); v.om = [0, 0, 0]; v.yield = [0, 0, 0]; }
    for (let s = 1; s <= n; s++) {
      for (const v of live) {
        if (v.lead) { v.pos = vadd(vadd(v.from.p, vmul(vsub(v.to.p, v.from.p), s / n)), v.yield); v.quat = qslerp(v.from.q, v.to.q, s / n); continue; } if (this.bolted(v) || v.rest >= 1) continue;
        v.vel[1] -= g * h; const c = vadd(this.com(v), vmul(v.vel, h)), w = vlen(v.om) * h; if (w > 1e-9) { const a = vmul(v.om, sin(w / 2) / vlen(v.om)); v.quat = qnorm(qmul([...a, cos(w / 2)], v.quat)); } v.pos = vsub(c, qrot(v.quat, [0, v.load.cy, 0]));
      }
      const hits = []; for (const v of live) {
        const loose = !v.lead && !this.bolted(v) && v.rest < 1; const pts = v.ware.points.map((p) => vadd(v.pos, qrot(v.quat, p))), mid = vadd(v.pos, qrot(v.quat, [0, v.ware.H / 2, 0])), reach = hypot(v.ware.R, v.ware.H / 2) + 0.01;
        if (loose || v.lead) {
          if (k.sim.p.floor !== false) for (const p of pts) if (p[1] < 0) hits.push({ v, w: null, p, n: UP, d: p[1] });
          for (const c of solids) { const R = c.type === 0 ? c.dims[0] : c.type === 1 ? hypot(...c.dims.slice(0, 3)) : c.dims[0] + c.dims[1]; if (hypot(c.pos[0] - mid[0], c.pos[1] - mid[1], c.pos[2] - mid[2]) > R + reach || (v.lead && c.on !== undefined && live[c.on] === v)) continue; for (const p of pts) { const d = distance(c, ...p); if (d < 0) hits.push({ v, w: null, p, n: outward.slice(), d }); }
            // corners and posts thinner than the gaps between the points
            const q = this.inmost(v, c); if (q) hits.push({ v, w: null, ...q }); }
        }
        for (const w of live) { if (w === v || hypot(...vsub(vadd(w.pos, qrot(w.quat, [0, w.ware.H / 2, 0])), mid)) > reach + hypot(w.ware.R, w.ware.H / 2)) continue; const lw = !w.lead && !this.bolted(w); if (!loose && !lw && !v.lead) continue; if (v.rest >= 1 && w.rest >= 1 && !v.lead && !w.lead) continue; const inside = this.nest(v, w); if (w.in === v) continue; for (const p of inside ? pts : [...pts, ...this.toward(v, w)]) { const q = this.against(w, p, inside); if (q) { if (lw && w.rest >= 1 && q.d < -0.0003) w.rest = 0; hits.push({ v, w, p, ...q }); } } }
      }
      const free = (v) => v && !v.lead && v.rest < 1 && !this.bolted(v); const speed = (v, r) => (!v || (!v.lead && !free(v)) ? [0, 0, 0] : vadd(v.vel, vcross(v.om, r))), inv = (v, r, n_) => { if (!free(v)) return 0; const t = vcross(r, n_); return 1 / v.load.m + vdot(t, this.turnInv(v, t)); }, push = (v, r, J) => { if (!free(v)) return; v.vel = vadd(v.vel, vmul(J, 1 / v.load.m)); v.om = vadd(v.om, this.turnInv(v, vcross(r, J))); };
      for (const c of hits) { c.rv = vsub(c.p, this.com(c.v)); c.rw = c.w ? vsub(c.p, this.com(c.w)) : null; const u = vsub(speed(c.v, c.rv), speed(c.w, c.rw)), vn = vdot(u, c.n); c.goal = vn < -0.25 ? -0.25 * vn : 0; c.K = inv(c.v, c.rv, c.n) + (c.w ? inv(c.w, c.rw, c.n) : 0); c.l = 0; }
      for (let it = 0; it < 8; it++) for (const c of hits) {
        if (!(c.K > 0)) continue; let u = vsub(speed(c.v, c.rv), speed(c.w, c.rw)); const vn = vdot(u, c.n), was = c.l; c.l = max(0, was + (c.goal - vn) / c.K); const j = c.l - was; if (j) { push(c.v, c.rv, vmul(c.n, j)); push(c.w, c.rw, vmul(c.n, -j)); u = vsub(speed(c.v, c.rv), speed(c.w, c.rw)); }
        const t = vsub(u, vmul(c.n, vdot(u, c.n))), l = vlen(t); if (l > 1e-6 && c.l > 0) { const a = vmul(t, -1 / l), Kt = inv(c.v, c.rv, a) + (c.w ? inv(c.w, c.rw, a) : 0), f = min(l / Kt, max(0, 0.35 * c.l - (c.f || 0))); if (f > 0) { c.f = (c.f || 0) + f * 0.5; push(c.v, c.rv, vmul(a, f)); push(c.w, c.rw, vmul(a, -f)); } }
      }
      // overlap is let out by moving, never by speed: the deepest point of each pair counts
      const deep = new Map(); for (const c of hits) { const key = `${this.list.indexOf(c.v)}:${c.w ? this.list.indexOf(c.w) : 'x' + c.n.map((q) => q.toFixed(1))}`, o = deep.get(key); if (!o || c.d < o.d) deep.set(key, c); }
      for (const c of deep.values()) { const led = (v) => (v.lead && held.get(v) !== 2 ? 1e-3 : 0), a = free(c.v) ? 1 / c.v.load.m : led(c.v), b = c.w ? (free(c.w) ? 1 / c.w.load.m : led(c.w)) : 0; if (!(a + b)) continue; const e = max(0, -c.d - 0.0002) * (c.v.lead || c.w?.lead ? 1 : 0.6), move = (v, x) => { if (!v || !x) return; const m = vmul(c.n, x); v.pos = vadd(v.pos, m); if (v.lead) { if (held.get(v) === 2) { v.pos = vsub(v.pos, m); return; } v.yield = vadd(v.yield, m); } }; move(c.v, (e * a) / (a + b)); move(c.w, (-e * b) / (a + b)); }
    }
    for (const v of live) {
      if (this.bolted(v) && !v.lead) continue; if (v.rest >= 1 && !v.lead) continue;
      if (!v.lead) { const quiet = vlen(v.vel) < 0.03 && vlen(v.om) < 0.25; v.calm = quiet ? (v.calm || 0) + dt : 0; if (v.calm > 0.35) { v.rest = 1; v.vel = [0, 0, 0]; v.om = [0, 0, 0]; } if (v.pos[1] < -1 || hypot(v.pos[0], v.pos[2]) > 6) { v.vel = [0, 0, 0]; v.om = [0, 0, 0]; v.rest = 1; } v.home = v.pos.slice(); }
      k.put(v, v.pos, v.quat); v.was = v.pos.slice(); v.wasQ = v.quat.slice();
    }
  }
  // A slim solid inside the outline of a vessel: its axis against the outside of the vessel.
  inmost(v, c) {
    if (c.type === 1 && min(c.dims[0], c.dims[2]) > 0.02 || c.type === 0) return null; let best = null; const a = c.type === 1 ? (c.dims[1] >= max(c.dims[0], c.dims[2]) ? [0, 1, 0] : c.dims[0] > c.dims[2] ? [1, 0, 0] : [0, 0, 1]) : [0, 1, 0], L = c.type === 1 ? max(...c.dims.slice(0, 3)) : c.dims[1], th = c.type === 1 ? min(...c.dims.slice(0, 3)) : c.dims[0];
    if (c.type === 4 && c.dims[0] > 0.02) return null; const d = qrot(c.quat, a); for (let i = 0; i <= 12; i++) { const p = vadd(c.pos, vmul(d, (i / 6 - 1) * L)), q = this.against(v, p, false); if (q && (!best || q.d < best.q.d)) best = { q, p }; } if (!best) return null; return { p: vsub(best.p, vmul(best.q.n, best.q.d)), n: vmul(best.q.n, -1), d: best.q.d - th };
  }
}
