// Pointer input: camera gestures, the tools, and the 2D overlay that shows what they will do.
import { S } from './settings.js';
import { add, sub, scale, normalize } from '../math.js';
import { latheMesh, shapeOf } from '../food/vessels.js';
import { foodById } from '../food/kinds.js';
import { qrot, qinv } from '../body/quat.js';

const TAU = Math.PI * 2;

// Outline of a punch shape, unit radius, closed.
export function outline(shape) {
  const p = [];
  if (shape === 'square') { const s = 0.86; for (const [a, b] of [[[-s, -s], [s, -s]], [[s, -s], [s, s]], [[s, s], [-s, s]], [[-s, s], [-s, -s]]]) for (let i = 0; i < 7; i++) p.push([a[0] + ((b[0] - a[0]) * i) / 7, a[1] + ((b[1] - a[1]) * i) / 7]); }
  else if (shape === 'star') { const v = []; for (let i = 0; i < 10; i++) { const r = i & 1 ? 0.45 : 1.08, a = (i / 10) * TAU + Math.PI / 2; v.push([Math.cos(a) * r, Math.sin(a) * r]); } for (let i = 0; i < 10; i++) for (let k = 0; k < 4; k++) { const a = v[i], b = v[(i + 1) % 10]; p.push([a[0] + ((b[0] - a[0]) * k) / 4, a[1] + ((b[1] - a[1]) * k) / 4]); } }
  else if (shape === 'heart') for (let i = 0; i < 44; i++) { const t = (i / 44) * TAU + 0.35; p.push([Math.sin(t) ** 3, (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 15 + 0.12]); }
  else for (let i = 0; i < 40; i++) { const a = (i / 40) * TAU; p.push([Math.cos(a), Math.sin(a)]); }
  p.push(p[0].slice(), [p[0][0] + (p[1][0] - p[0][0]) * 0.6, p[0][1] + (p[1][1] - p[0][1]) * 0.6]);      // overlap closes the loop
  return p;
}

// Distance along a ray to a triangle given by offsets into P, or a very large number.
const cross3 = (o, d, P, a, b, c) => {
  const ax = P[a], ay = P[a + 1], az = P[a + 2], ex = P[b] - ax, ey = P[b + 1] - ay, ez = P[b + 2] - az, fx = P[c] - ax, fy = P[c + 1] - ay, fz = P[c + 2] - az, px = d[1] * fz - d[2] * fy, py = d[2] * fx - d[0] * fz, pz = d[0] * fy - d[1] * fx, det = ex * px + ey * py + ez * pz; if (Math.abs(det) < 1e-14) return 1e9;
  const tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az, u = (tx * px + ty * py + tz * pz) / det; if (u < 0 || u > 1) return 1e9; const qx = ty * ez - tz * ey, qy = tz * ex - tx * ez, qz = tx * ey - ty * ex, v = (d[0] * qx + d[1] * qy + d[2] * qz) / det; if (v < 0 || u + v > 1) return 1e9;
  const t = (fx * qx + fy * qy + fz * qz) / det; return t > 0.01 ? t : 1e9;
};

export class Tools {
  // app: { camera, send(msg), mesh() -> {P, tri, nt, pins}, wake() }
  constructor(stage, overlay, app) {
    this.el = stage; this.ov = overlay; this.g = overlay.getContext('2d'); this.app = app;
    this.pointers = new Map(); this.mode = null; this.trail = []; this.hover = null; this.w = this.h = 1;
    const on = (t, f, o) => stage.addEventListener(t, f, o);
    on('pointerdown', (e) => this.down(e)); on('pointermove', (e) => this.move(e)); on('pointerup', (e) => this.up(e)); on('pointercancel', (e) => this.up(e, true));
    on('pointerleave', () => { if (!this.mode) { this.hover = null; app.wake(); } });
    on('contextmenu', (e) => e.preventDefault());
    on('wheel', (e) => this.wheel(e), { passive: false });
    on('dblclick', (e) => this.focus(e));
  }

  resize(w, h, dpr) { this.w = w; this.h = h; this.dpr = dpr; this.ov.width = Math.round(w * dpr); this.ov.height = Math.round(h * dpr); }
  local(e) { const r = this.el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  ray(p) { return this.app.camera.ray((p[0] / this.w) * 2 - 1, 1 - (p[1] / this.h) * 2); }

  // Nearest triangle of the cloth, of the person, or of either under a screen point.
  pick(p) { const m = this.app.mesh(); return m.P ? this.hit(p, m.P, m.tri, m.nt, 4) : null; }
  pickBody(p) { const m = this.app.body?.(); return m ? this.hit(p, m.P, m.tri, m.tri.length / 3, 8) : null; }
  pickAny(p) { const a = this.pick(p), b = this.pickBody(p); return b && (!a || b.t < a.t) ? { ...b, body: true } : a; }
  hit(p, P, t, nt, W) {
    const o = this.app.camera.eye, d = this.ray(p);
    let best = 1e9;
    for (let i = 0; i < nt * 3; i += 3) {
      const a = t[i] * W, b = t[i + 1] * W, c = t[i + 2] * W, ax = P[a], ay = P[a + 1], az = P[a + 2];
      const e1x = P[b] - ax, e1y = P[b + 1] - ay, e1z = P[b + 2] - az, e2x = P[c] - ax, e2y = P[c + 1] - ay, e2z = P[c + 2] - az;
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x, det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-14 && det < 1e-14) continue;
      const k = 1 / det, tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az, u = (tx * px + ty * py + tz * pz) * k;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (d[0] * qx + d[1] * qy + d[2] * qz) * k;
      if (v < 0 || u + v > 1) continue;
      const s = (e2x * qx + e2y * qy + e2z * qz) * k;
      if (s > 0.01 && s < best) best = s;
    }
    return best < 1e9 ? { p: add(o, scale(d, best)), t: best } : null;
  }

  // World point under the screen point at a fixed view depth.
  atDepth(p, depth) { const d = this.ray(p), z = this.app.camera.axes()[2]; return add(this.app.camera.eye, scale(d, depth / -(d[0] * z[0] + d[1] * z[1] + d[2] * z[2]))); }

  down(e) {
    if (e.pointerType === 'mouse' && e.button > 2) return;
    e.preventDefault(); this.el.focus({ preventScroll: true });
    this.el.setPointerCapture(e.pointerId);
    const p = this.local(e); this.pointers.set(e.pointerId, p); this.app.touched?.();
    if (this.pointers.size === 2 && this.mode === 'vessel') { this.tipFrom = [e.pointerId, p[0], this.tip]; return; }      // a second finger tips what the first one holds
    if (this.pointers.size > 1) { this.cancel(); this.mode = 'gesture'; this.gesture = null; return; }
    this.last = p; this.hover = p;
    if (this.app.locked() || e.button === 2 || e.altKey) { this.mode = e.shiftKey ? 'pan' : 'orbit'; return; }
    if (e.button === 1) { this.mode = 'pan'; return; }
    this[S.tool](p, e);
    this.app.wake();
  }

  move(e) {
    const p = this.local(e);
    if (!this.pointers.has(e.pointerId)) { this.hover = p; if (S.xray === '2' || ['punch', 'seal', 'pin', 'ball', 'blow', 'pour', 'food', 'smash'].includes(S.tool)) this.app.wake(); return; }
    this.pointers.set(e.pointerId, p); if (this.mode === 'vessel' && this.tipFrom?.[0] === e.pointerId) { this.tilt(this.tipFrom[2] + (p[0] - this.tipFrom[1]) * 0.012); return; } this.hover = p;
    const c = this.app.camera, dx = p[0] - (this.last?.[0] ?? p[0]), dy = p[1] - (this.last?.[1] ?? p[1]);
    switch (this.mode) {
      case 'orbit': c.orbit(dx, dy); break;
      case 'pan': c.pan(dx, dy, this.h); break;
      case 'gesture': {
        const [a, b] = [...this.pointers.values()]; if (!b) break;
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d = Math.hypot(a[0] - b[0], a[1] - b[1]), g = this.gesture;
        if (g) { c.orbit(m[0] - g.m[0], m[1] - g.m[1]); c.zoom(g.d / Math.max(d, 1)); }
        this.gesture = { m, d }; break;
      }
      case 'grab': this.app.send({ type: 'drag', p: this.atDepth(p, this.depth) }); break;
      case 'hold': case 'pinch': this.app.send({ type: 'body', do: 'drag', p: this.atDepth(p, this.depth) }); break;
      case 'push': this.press(p); break;
      case 'cut': for (const q of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) this.snip(this.local(q)); break;
      case 'line': case 'slice': this.lineEnd = p; break;
      case 'piece': case 'strand': case 'vessel': this.cook('drag', { p: this.atDepth(p, this.depth) }); break;
      case 'twirl': this.cook('twirl', { at: this.forkAt(p) }); break;
      case 'seal': this.brush(p); break;
      case 'blow': this.puff(p); break;
      case 'pour': this.stream(p); break;
      default: break;
    }
    this.last = p; this.app.wake();
  }

  up(e, cancelled) {
    if (!this.pointers.delete(e.pointerId)) return; if (this.mode === 'vessel' && this.tipFrom?.[0] === e.pointerId) { this.tipFrom = null; return; }
    if (this.mode === 'gesture') { if (!this.pointers.size) this.mode = null; this.gesture = null; return; }
    if (this.mode === 'line' && !cancelled) this.path([this.lineStart, this.lineEnd], 1);
    if (this.mode === 'punch' && !cancelled) this.stamp(this.hover);
    if (this.mode === 'slice' && !cancelled) this.carve(this.lineStart, this.lineEnd);
    if (this.tap && !cancelled && Math.hypot(this.hover[0] - this.tap[0], this.hover[1] - this.tap[1]) < 6) this.app.inspect(this.tap);
    this.cancel();
    if (e.pointerType !== 'mouse') this.hover = null;
    this.app.wake();
  }

  cancel() {
    if (this.mode === 'grab') this.app.send({ type: 'drop' });
    if (['piece', 'strand', 'vessel'].includes(this.mode)) this.cook('release'); if (this.mode === 'twirl') this.cook('twirl', { want: 'up' }); this.tipFrom = null;
    if (['hold', 'push', 'pinch'].includes(this.mode)) this.app.send({ type: 'body', do: 'release' });
    if (this.mode === 'blow') this.app.send({ type: 'blow', on: false });
    if (this.mode === 'pour') this.app.send({ type: 'pour', on: false });
    if (this.mode === 'cut') this.app.send({ type: 'cutEnd' });
    if (this.mode === 'seal') this.app.send({ type: 'sealEnd' });
    this.mode = null; this.lineStart = this.cutLast = this.tap = null;
  }

  wheel(e) {
    e.preventDefault();
    const d = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1)));
    if (this.mode === 'vessel') { this.tilt(this.tip + d * 0.0035); return; }
    if (['piece', 'strand'].includes(this.mode)) { this.depth = Math.min(8, Math.max(0.1, this.depth * Math.exp(-d * 0.001))); this.cook('drag', { p: this.atDepth(this.last, this.depth) }); return; }
    if (['grab', 'hold', 'pinch'].includes(this.mode)) { const p = this.atDepth(this.last, (this.depth = Math.min(8, Math.max(0.2, this.depth * Math.exp(-d * 0.001))))); this.app.send(this.mode === 'grab' ? { type: 'drag', p } : { type: 'body', do: 'drag', p }); }
    else this.app.camera.zoom(Math.exp(d * 0.0014 * (e.ctrlKey ? 5 : 1)));
    this.app.wake();
  }

  // Double-click with the grab tool looks at that spot and focuses the lens there.
  focus(e) { if (S.tool !== 'grab' && !this.app.locked()) return; const q = this.pickAll(this.local(e)); if (q) { this.app.camera.goal.target = q.p; this.app.wake(); } }

  // ---------------------------------------------------------------- tools
  grab(p) {
    const q = this.pickAll(p);
    if (!q) { this.mode = 'orbit'; return; }
    if (q.kind) { if (q.kind === 'vessel' && q.fixed) { this.mode = 'orbit'; return; } this.mode = q.kind; this.depth = this.app.camera.depth(q.p); this.tip = 0; this.cook('grab', { piece: q.piece, vessel: q.vessel, strand: q.kind === 'strand', p: q.p }); this.app.held?.(q); return; }
    this.mode = q.body ? 'hold' : 'grab'; this.depth = this.app.camera.depth(q.p);
    this.app.send(q.body ? { type: 'body', do: 'hold', p: q.p } : { type: 'grab', p: q.p, r: S.grabSize });
  }
  // The hand follows the body once it has touched it, even if the pointer slides past the edge.
  push(p) { if (this.pickBody(p)) { this.mode = 'push'; this.press(p); } else this.mode = 'orbit'; }
  press(p) { const q = this.pickBody(p); if (q) this.app.send({ type: 'body', do: 'push', p: q.p, dir: this.ray(p), r: 0.035, force: S.pushForce }); }
  pinch(p) {
    const q = this.pickBody(p); if (!q) { this.mode = 'orbit'; return; }
    this.mode = 'pinch'; this.depth = this.app.camera.depth(q.p); this.app.send({ type: 'body', do: 'pinch', p: q.p, across: this.app.camera.axes()[0], size: S.pinchSize });
  }
  inspect(p) { this.mode = 'orbit'; this.tap = p; }
  knife(p) { this.mode = 'cut'; this.app.send({ type: 'cutBegin', front: S.cutLayers === 'front' }); this.cutLast = p; this.trail.push({ p, t: performance.now(), start: true }); }
  snip(p) {
    const a = this.cutLast; if (!a || Math.hypot(p[0] - a[0], p[1] - a[1]) < 3) return;
    this.app.send({ type: 'cut', eye: this.app.camera.eye, a: this.ray(a), b: this.ray(p) });
    this.cutLast = p; this.trail.push({ p, t: performance.now() });
  }
  line(p) { this.mode = 'line'; this.lineStart = p; this.lineEnd = p; }
  path(pts, close = 0) {
    const out = [];
    for (let i = 1; i < pts.length; i++) { const [a, b] = [pts[i - 1], pts[i]], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 28)); for (let k = i > 1 ? 1 : 0; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]); }
    if (out.length < 2 || (close && Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) < 6)) return;
    const t = performance.now(); out.forEach((q, i) => this.trail.push({ p: q, t, start: !i }));
    this.app.send({ type: 'cutPath', front: S.cutLayers === 'front', eye: this.app.camera.eye, dirs: out.map((q) => this.ray(q)) });
  }
  punch() { this.mode = 'punch'; }
  // Size on screen of a length at the depth of what lies under the pointer.
  span(size, q) { const c = this.app.camera; return (size / ((q ? c.depth(q.p) : c.now.dist) * Math.tan((c.fov * Math.PI) / 360))) * (this.h / 2); }
  seal(p) { this.mode = 'seal'; this.app.send({ type: 'sealBegin' }); this.sealLast = null; this.brush(p); }
  brush(p) {
    const a = this.sealLast || p, d = Math.hypot(p[0] - a[0], p[1] - a[1]), n = Math.min(24, Math.ceil(d / Math.max(4, this.span(S.sealSize, this.pick(p)) * 0.6)));
    const dirs = n ? Array.from({ length: n }, (_, i) => this.ray([a[0] + ((p[0] - a[0]) * (i + 1)) / n, a[1] + ((p[1] - a[1]) * (i + 1)) / n])) : [this.ray(p)];
    this.sealLast = p; this.app.send({ type: 'seal', eye: this.app.camera.eye, dirs, r: S.sealSize });
  }
  punchShape(p) {
    const q = this.pick(p), r = this.span(S.punchSize, q);
    return { hit: !!q, pts: outline(S.shape).map(([x, y]) => [p[0] + x * r, p[1] - y * r]) };
  }
  stamp(p) { if (!p) return; const s = this.punchShape(p); if (s.hit) { const t = performance.now(); s.pts.forEach((q, i) => this.trail.push({ p: q, t, start: !i })); this.app.send({ type: 'cutPath', front: S.cutLayers === 'front', eye: this.app.camera.eye, dirs: s.pts.map((q) => this.ray(q)) }); } }
  pin(p) { const q = this.pick(p); if (q) this.app.send({ type: 'pin', p: q.p, r: S.pinSize, mode: 0 }); else this.mode = 'orbit'; }
  blow(p) { this.mode = 'blow'; this.puff(p); }
  puff(p) { this.app.send({ type: 'blow', on: true, o: this.app.camera.eye, d: this.ray(p), speed: S.blowPower }); }
  pour(p) { this.mode = 'pour'; const q = this.pickAll(p, true); this.depth = q ? this.app.camera.depth(q.p) : this.app.camera.depth(this.app.camera.now.target); this.stream(p); }
  // Follows the pointer at the depth where the stream started, so that crossing an edge does not make it jump.
  stream(p) {
    const c = this.app.camera, at = this.atDepth(p, this.depth), r = S.pourSize, small = this.app.food?.()?.small, v = small && this.pickVessel(p); let pos, dir;
    if (S.pourFrom === 'hose') {
      const eye = c.eye, side = scale(c.axes()[1], -0.16), from = add(add(eye, scale(this.ray(p), Math.min(0.5, c.now.dist * 0.3))), side), v = sub(at, from), t = Math.hypot(...v) / S.pourSpeed;
      v[1] += Math.min(0.5 * S.gravity * t * t, Math.hypot(...v)); pos = from; dir = normalize(v);
    } else { pos = v ? [v.pos[0], v.pos[1] + v.rim + 0.07, v.pos[2]] : [at[0], Math.max(at[1], r + 0.02) + (small ? 0.12 : 0.3), at[2]]; dir = [0, -1, 0]; }
    this.app.send({ type: 'pour', on: true, pos, dir, r, speed: S.pourSpeed, liquid: S.pourLiquid === 'same' ? undefined : S.pourLiquid });
  }
  ball(p) {
    const c = this.app.camera, d = this.ray(p), q = this.pickAll(p, true), eye = c.eye, start = add(eye, scale(d, Math.min(0.35 + S.ballSize, c.now.dist * 0.3)));
    // aim up a little, so that gravity brings the ball onto the spot that was clicked
    const to = q ? q.p : add(eye, scale(d, c.now.dist)), t = Math.hypot(...sub(to, start)) / S.ballSpeed, v = scale(normalize(sub(to, start)), S.ballSpeed);
    v[1] += Math.min(0.5 * S.gravity * t, S.ballSpeed * 0.7);
    if (start[1] < S.ballSize) start[1] = S.ballSize + 0.01;
    const most = 22590 * (4 / 3) * Math.PI * S.ballSize ** 3, mass = Math.min(S.ballMass, most);      // solid osmium, the densest metal there is
    if (mass < S.ballMass) this.app.hint(`No ball of this size can weigh ${S.ballMass.toFixed(1)} kg. This one weighs ${most.toFixed(1)} kg, as if it were solid osmium.`);
    this.app.send({ type: 'ball', pos: start, vel: v, r: S.ballSize, mass, mat: ['lacquer', 'steel', 'brass', 'porcelain'][(this.balls = (this.balls || 0) + 1) % 4] });
  }

  // -------------------------------------------------------------- kitchen
  cook(act, o = {}) { this.app.send({ type: 'food', act, ...o }); }
  // Glasses, bowls and what belongs to them (the handle of the jar) under a screen point.
  pickVessel(p) {
    const k = this.app.food?.(); if (!k?.solids || !k.tr) return null; const o = this.app.camera.eye, d = this.ray(p); let best = null, n = -1; const vessels = [];
    k.solids.forEach((c, i) => {
      const at = k.tr.subarray(i * 7, i * 7 + 3), quat = Array.from(k.tr.subarray(i * 7 + 3, i * 7 + 7)), inv = qinv(quat), lo = qrot(inv, sub(o, at)), ld = qrot(inv, d); let t = 1e9;
      if (c.vessel) {
        n++; const s = shapeOf(c.vessel); vessels.push({ vessel: n, id: c.vessel, pos: Array.from(at), rim: s.rim, R: s.inner[63], fixed: c.vessel === 'tin' || c.vessel === 'plate' }); const m = (this.lathes ||= new Map()).get(c.vessel) || latheMesh(c.vessel, 20); this.lathes.set(c.vessel, m);
        const b = -(lo[0] * ld[0] + (lo[1] - s.H / 2) * ld[1] + lo[2] * ld[2]), e = [lo[0] + ld[0] * b, lo[1] - s.H / 2 + ld[1] * b, lo[2] + ld[2] * b]; if (Math.hypot(...e) > Math.hypot(s.R, s.H / 2) * 1.02) return;
        const { pos: P, idx: T } = m; for (let q = 0; q < T.length; q += 3) t = Math.min(t, cross3(lo, ld, P, T[q] * 3, T[q + 1] * 3, T[q + 2] * 3));
      } else if (c.on !== undefined && c.type === 1) {
        let a = 0, b = 1e9; for (let x = 0; x < 3; x++) { const u = (-c.dims[x] - 0.004 - lo[x]) / (ld[x] || 1e-9), w = (c.dims[x] + 0.004 - lo[x]) / (ld[x] || 1e-9); a = Math.max(a, Math.min(u, w)); b = Math.min(b, Math.max(u, w)); } if (a < b) t = a;
      }
      if (t < (best?.t ?? 1e9)) best = { t, of: c.vessel ? n : c.on };
    });
    return best ? { kind: 'vessel', p: add(o, scale(d, best.t)), t: best.t, ...vessels[best.of] } : null;
  }
  // Whatever lies nearest: cloth, a person, food, a strand of spaghetti or a glass. `solid`: also the counter, if nothing else is hit.
  pickAll(p, solid) {
    const k = this.app.food?.(), o = this.app.camera.eye, d = this.ray(p); let q = this.pickAny(p);
    if (k) {
      const near = (h) => { if (h && (!q || h.t < q.t)) q = h; }, f = k.food.pick(o, d), s = k.food.pasta.pick(o, d), v = this.pickVessel(p);
      if (f) near({ kind: 'piece', piece: f.piece, t: f.t, p: f.p || add(o, scale(d, f.t)) }); if (s) near({ kind: 'strand', t: s.t, p: s.p });
      // food behind glass can be reached unless the glass is full of drink
      if (v && !(q?.kind && q.t < v.t + v.R * 2.4 && !(k.read(v.vessel) > 25))) near(v);
    }
    if (!q && solid && d[1] < -0.02) { const t = -o[1] / d[1]; q = { t, p: add(o, scale(d, t)) }; } return q;
  }
  tilt(a) { this.tip = Math.max(-2.6, Math.min(2.6, a)); this.cook('drag', { tip: this.tip }); this.app.wake(); }
  forkAt(p) { const d = this.ray(p), o = this.app.camera.eye, t = d[1] < -0.02 ? (0.035 - o[1]) / d[1] : 0; const q = add(o, scale(d, t)), r = Math.hypot(q[0], q[2]); return r > 0.07 ? [(q[0] * 0.07) / r, 0.03, (q[2] * 0.07) / r] : [q[0], 0.03, q[2]]; }
  food(p) {
    const v = this.pickVessel(p), q = this.pickAll(p, true), n = Math.round(S.foodCount), it = { food: S.food, prep: S.prep, n }; this.mode = 'serve';
    if (v && !['plate', 'tin'].includes(v.id) && (!q || q.t >= v.t - 0.02 || q.kind === 'vessel')) { this.cook('serve', { ...it, vessel: v.vessel }); return; }
    const at = q ? q.p : this.atDepth(p, this.app.camera.depth(this.app.camera.now.target)); this.cook('serve', { ...it, at: [at[0], Math.max(at[1], 0) + 0.05, at[2]] });
  }
  slice(p) { this.mode = 'slice'; this.lineStart = p; this.lineEnd = p; }
  carve(a, b) { if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 8) { this.app.say?.('Drag a line across the food, then let go.'); return; } this.cook('cutting', { eye: this.app.camera.eye, a: this.ray(a), b: this.ray(b), n: Math.round(S.sliceCount), gap: S.sliceGap }); }
  smash(p) {
    const q = this.pickAll(p, true); if (!q || (q.kind === 'vessel' && !q.fixed)) { this.mode = 'orbit'; if (q) this.app.say?.('Not the glass. Aim at some food.'); return; } this.mode = 'serve'; let at = q.p;
    if (q.kind === 'piece') { const s = this.app.food().food.slots.get(q.piece); if (s) at = [at[0] * 0.3 + s.at[0] * 0.7, Math.max(at[1], s.at[1] + s.rad * 0.8), at[2] * 0.3 + s.at[2] * 0.7]; }
    this.cook('strike', { at, force: S.smashForce });
  }
  twirl(p) { if (this.app.camera.depth([0, 0.03, 0]) > 0) { this.mode = 'twirl'; this.cook('twirl', { at: this.forkAt(p), want: 'down', speed: S.twirlSpeed }); } }

  // -------------------------------------------------------------- overlay
  // Returns true while something on the overlay is still animating.
  draw(now) {
    const g = this.g, d = this.dpr || 1; g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, this.w, this.h);
    if (this.app.locked()) { this.trail.length = 0; return false; }
    const LIFE = 420; this.trail = this.trail.filter((q) => now - q.t < LIFE);
    g.lineCap = g.lineJoin = 'round';
    for (let i = 1; i < this.trail.length; i++) {
      const a = this.trail[i - 1], b = this.trail[i]; if (b.start) continue;
      const k = 1 - (now - b.t) / LIFE; g.strokeStyle = `rgba(255,255,255,${k * 0.95})`; g.lineWidth = 0.6 + k * 2.2;
      g.beginPath(); g.moveTo(...a.p); g.lineTo(...b.p); g.stroke();
    }
    const dash = (path) => { path(); g.setLineDash([]); g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.45)'; g.stroke(); path(); g.setLineDash([6, 5]); g.lineWidth = 1.6; g.strokeStyle = '#fff'; g.stroke(); g.setLineDash([]); };
    if (this.mode === 'line') dash(() => { g.beginPath(); g.moveTo(...this.lineStart); g.lineTo(...this.lineEnd); });
    if (this.mode === 'slice') {
      const [a, b] = [this.lineStart, this.lineEnd], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, n = Math.round(S.sliceCount), w = n > 1 ? this.span(S.sliceGap, { p: this.app.camera.now.target }) : 0, nx = -(b[1] - a[1]) / l, ny = (b[0] - a[0]) / l;
      dash(() => { g.beginPath(); for (let i = 0; i < n; i++) { const o = (i - (n - 1) / 2) * w; g.moveTo(a[0] + nx * o, a[1] + ny * o); g.lineTo(b[0] + nx * o, b[1] + ny * o); } });
    }
    const p = this.hover;
    if (p && S.tool === 'food' && !this.mode) { const f = foodById(S.food), v = this.pickVessel(p); g.globalAlpha = 0.9; dash(() => { g.beginPath(); if (v) { const q = this.app.camera.project([v.pos[0], v.pos[1] + v.rim, v.pos[2]]), r = this.span(v.R, { p: v.pos }); g.ellipse(((q[0] + 1) / 2) * this.w, ((1 - q[1]) / 2) * this.h, r, r * 0.32, 0, 0, TAU); } else g.arc(...p, Math.max(6, this.span(f.R || 0.03, { p: this.app.camera.now.target })), 0, TAU); }); g.globalAlpha = 1; }
    if (p && S.tool === 'smash' && !this.mode) dash(() => { g.beginPath(); g.arc(...p, Math.max(8, this.span(0.034, { p: this.app.camera.now.target })), 0, TAU); });
    if (p && S.tool === 'punch' && (!this.mode || this.mode === 'punch')) { const s = this.punchShape(p); g.globalAlpha = s.hit ? 1 : 0.35; dash(() => { g.beginPath(); s.pts.forEach((q, i) => (i ? g.lineTo(...q) : g.moveTo(...q))); }); g.globalAlpha = 1; }
    if (S.tool === 'seal') {
      const m = this.app.mesh(), E = m.edges, c = this.app.camera, at = (i) => { const q = c.project([m.P[i * 4], m.P[i * 4 + 1], m.P[i * 4 + 2]]); return q && [((q[0] + 1) / 2) * this.w, ((1 - q[1]) / 2) * this.h]; };
      if (E && m.P) {
        g.beginPath(); for (let i = 0; i < E.length; i += 4) if (E[i + 3]) { const a = at(E[i]), b = at(E[i + 1]); if (a && b) { g.moveTo(...a); g.lineTo(...b); } }
        g.lineWidth = 3.4; g.strokeStyle = 'rgba(0,0,0,.4)'; g.stroke(); g.lineWidth = 1.8; g.strokeStyle = '#ffc857'; g.stroke();
      }
      if (p && (!this.mode || this.mode === 'seal')) dash(() => { g.beginPath(); g.arc(...p, Math.max(5, this.span(S.sealSize, this.pick(p))), 0, TAU); });
    }
    if (p && this.mode === 'push') { const r = 9 + 26 * Math.sqrt(S.pushForce / 600); g.fillStyle = 'rgba(255,255,255,.16)'; g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.5; g.beginPath(); g.arc(...p, r, 0, TAU); g.fill(); g.stroke(); }
    if (p && this.mode === 'blow') { const r = 16 + ((now / 14) % 26); g.strokeStyle = `rgba(255,255,255,${0.7 * (1 - (r - 16) / 26)})`; g.lineWidth = 1.5; g.beginPath(); g.arc(...p, r, 0, TAU); g.stroke(); }
    if (p && this.mode === 'pour') { g.strokeStyle = 'rgba(150,215,235,.85)'; g.lineWidth = 1.5; for (let i = 0; i < 2; i++) { const k = ((now / 700) + i * 0.5) % 1; g.globalAlpha = 1 - k; g.beginPath(); g.ellipse(p[0], p[1], 6 + k * 18, 3 + k * 8, 0, 0, TAU); g.stroke(); } g.globalAlpha = 1; }
    if (S.tool === 'pin') {
      const m = this.app.mesh(), pins = m.pins || [], n = Math.max(1, Math.ceil(pins.length / 260)); g.fillStyle = '#ff6a4d'; g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = 1;
      for (let i = 0; i < pins.length; i += n) { const o = pins[i] * 4, q = m.P && this.app.camera.project([m.P[o], m.P[o + 1], m.P[o + 2]]); if (q) { g.beginPath(); g.arc(((q[0] + 1) / 2) * this.w, ((1 - q[1]) / 2) * this.h, 3, 0, TAU); g.fill(); g.stroke(); } }
    }
    return this.trail.length > 0 || this.mode === 'blow' || this.mode === 'pour';
  }
}
