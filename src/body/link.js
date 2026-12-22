// Ties a person to the rest of the scene: cloth lies on the skin, balls and water meet the limbs, hits push back.
import { Human } from './human.js';
import { SI } from './rig.js';
import { qmul, qinv, qrot, vsub, vmul, vadd, vlen, clamp } from './quat.js';

const WAVES = 6;      // ecg, arterial pressure, finger pulse, lung volume, carbon dioxide, brain
const upTo = (d) => { const l = Math.hypot(...d) || 1, y = d[1] / l, q = y < -0.9999 ? [1, 0, 0, 0] : [d[2] / l, 0, -d[0] / l, 1 + y], n = Math.hypot(...q); return q.map((v) => v / n); };

export class BodyLink {
  // d: BodyData.forSolver(); o: the scene's `person` entry; p: settings of the person
  constructor(sim, d, o, p = {}) {
    this.sim = sim; this.d = d; this.o = o; const h = (this.human = new Human(d, { at: o.at, yaw: o.yaw, surface: o.surface, activity: p.activity || o.activity, frozen: o.frozen }));
    if (o.drop && !o.frozen) { const { y, tilt, turn, wake } = o.drop, a = [Math.sin(tilt / 2), 0, 0, Math.cos(tilt / 2)], b = [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)]; h.setParams(p); h.limp = true; h.state = 'down'; h.sit = 0; h.doll.tone = h.tone = 0.03; h.doll.root.on = h.assist = 0; h.doll.place([h.motion.origin[0], y, h.motion.origin[1] + 0.15], qmul(b, a)); h.skin.fresh = true; h.refresh(0); this.wake = wake; }
    h.setParams(p); if (h.phys.asleep) { h.phys.met = 0.95; h.phys.upright = 0; h.phys.settle(45); }      // the scene opens in deep sleep
    h.phys.trace = []; this.travel = 0; this.pool = []; this.box = null;
    // an even selection of skin points is enough for the cloth
    const cell = 0.0085, seen = new Map(), list = [], P = d.pos, max = sim.x.getMaxSkin(), key = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + z + 512, inner = innerPoints(d);
    for (let i = 0; i < d.n && list.length < max; i++) {
      if (inner[i]) continue; const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], a = Math.floor(x / cell), b = Math.floor(y / cell), c = Math.floor(z / cell); let near = false;
      for (let u = -1; u < 2 && !near; u++) for (let v = -1; v < 2 && !near; v++) for (let w = -1; w < 2 && !near; w++) for (const j of seen.get(key(a + u, b + v, c + w)) || []) if ((P[j * 3] - x) ** 2 + (P[j * 3 + 1] - y) ** 2 + (P[j * 3 + 2] - z) ** 2 < cell * cell) { near = true; break; }
      if (near) continue; const k = key(a, b, c); if (!seen.has(k)) seen.set(k, []); seen.get(k).push(i); list.push(i);
    }
    this.points = Uint16Array.from(list);
    // fingers and toes are thinner than the mesh of the cloth, so it meets them a little further out
    this.pad = Float32Array.from(list, (i) => { const b = d.bones[d.bone[i * 4]]; return /^toe/.test(b) ? 0.009 : /^finger/.test(b) ? 0.006 : 0; });
  }

  // Places that scenes use to hang things on: the ring of a collar around the base of the neck.
  collar(angles, y = 0.045, gap = 0.012) {
    const { P } = this.human.skin, H = this.d.head, at = this.human.rig.at, top = H[at['clavicle.L']][1] + y, c = this.human.doll.point(SI.chest, vsub([0, H[at.neck01][1], H[at.neck01][2]], this.human.rig.seg[SI.chest].com)), dy = c[1] - H[at.neck01][1];
    return angles.map((a) => { const d = [Math.sin(a), Math.cos(a)]; let r = 0.04; for (let i = 0; i < P.length; i += 3) { if (Math.abs(P[i + 1] - top - dy) > 0.014) continue; const x = P[i] - c[0], z = P[i + 2] - c[2], l = x * d[0] + z * d[1]; if (l > r && Math.abs(x * d[1] - z * d[0]) < 0.022 && l < 0.17) r = l; } return [c[0] + d[0] * (r + gap), top + dy, c[2] + d[1] * (r + gap)]; });
  }

  // Called once the scene stands: limbs become colliders, pinned cloth follows the segment it hangs on.
  attach(s) {
    const { sim, human: h } = this, C = sim.CO; h.collide((s.colliders || []).filter((c) => !c.ghost && c.type !== 5 && !c.mass));
    h.doll.capsuleEnds(); this.slots = h.doll.caps.map((c) => { const len = vlen(vsub(c.wb, c.wa)) / 2, i = sim.addSolid({ type: 2, dims: [c.r, len, 0, 0], pos: [0, 0, 0], quat: [0, 0, 0, 1], limb: true }); if (i >= 0) { C[i * 32 + 28] = 1; C[i * 32 + 21] = h.rig.seg[c.s].m; } return i; });
    sim.x.setColliders(sim.solid.length); this.follow = Object.entries(this.o.follow || {}).map(([g, n]) => ({ g: +g, s: SI[n] }));
    for (const f of this.follow) { const x = h.doll.getX(f.s), q = qinv(h.doll.getQ(f.s)); for (let i = 0; i < sim.nv; i++) if ((sim.FL[i] & 1) && sim.PL[i * 4 + 3] === f.g) { const p = qrot(q, [sim.P[i * 4] - x[0], sim.P[i * 4 + 1] - x[1], sim.P[i * 4 + 2] - x[2]]); sim.PL.set(p, i * 4); } }
    this.slats = sim.colliders.filter((c) => c.slat); this.pose(); this.skin(true); sim.x.setSkin(this.points.length); sim.settleKinematics();
  }

  pose() {
    const { sim, human: h } = this, C = sim.CO; h.doll.capsuleEnds();
    h.doll.caps.forEach((c, k) => { const i = this.slots[k]; if (i < 0) return; const q = upTo(vsub(c.wb, c.wa)); C.set(vmul(vadd(c.wa, c.wb), 0.5), i * 32 + 5); C.set(q, i * 32 + 8); });
    for (const f of this.follow) sim.group(f.g, h.doll.getX(f.s), h.doll.getQ(f.s));
  }

  skin(first) {
    const { sim, points, pad } = this, { P, N } = this.human.skin, A = sim.SK0, B = sim.SK1, Q = sim.SKN, n = points.length * 4; if (!first) A.set(B.subarray(0, n));
    for (let k = 0, o = 0; k < points.length; k++, o += 4) { const i = points[k] * 3; const e = pad[k]; B[o] = P[i] + N[i] * e; B[o + 1] = P[i + 1] + N[i + 1] * e; B[o + 2] = P[i + 2] + N[i + 2] * e; Q[o] = N[i]; Q[o + 1] = N[i + 1]; Q[o + 2] = N[i + 2]; } if (first) A.set(B.subarray(0, n));
  }

  before(dt) {
    const h = this.human; if (this.wake && (this.wake -= dt) <= 0) { this.wake = 0; if (h.limp) h.drop(); }
    h.step(dt); this.pose(); this.skin(false);
    const belt = h.solids.find((c) => c.belt && c.belt !== true); if (belt && this.slats.length) { this.travel += belt.belt[2] * dt; for (const c of this.slats) { const L = c.slat.span; let z = (c.slat.at + this.travel) % L; if (z < 0) z += L; c.pos = [c.pos[0], c.pos[1], c.slat.z + z - L / 2]; } }
  }

  // Balls that struck a limb pass their momentum on, and the person feels it.
  after(dt) {
    const { sim, human: h } = this, T = sim.HIT; let hard = 0, all = [0, 0, 0];
    h.doll.caps.forEach((c, k) => { const o = this.slots[k] * 8, w = T[o + 6]; if (o < 0 || !(w > 1e-6)) return; const j = [T[o], T[o + 1], T[o + 2]], p = [T[o + 3] / w, T[o + 4] / w, T[o + 5] / w], l = vlen(j); h.doll.impulse(c.s, p, j); all = vadd(all, j); if (l > hard) { hard = l; this.hitAt = p; this.hitOn = c.s; } });
    // what merely rests on the body presses evenly; only what goes beyond that is a blow
    const was = this.weight || 0, now = vlen(all), new_ = now > 0 ? Math.max(0, 1 - (1.6 * was) / now) : 0; this.weight = was + (now - was) * Math.min(1, dt * 5); hard *= new_; if (now * new_ > 2) h.struck(this.hitOn, this.hitAt, vmul(all, new_));
    if (hard > 0.6 && h.time - (this.lastHit ?? -1) > 0.25) { this.lastHit = h.time; h.touched(this.hitAt, clamp(hard / 8, 0.2, 1)); h.phys.feel(clamp(hard / 10, 0.1, 1)); if (hard > 3) h.react(this.hitOn, this.hitAt, clamp(hard / 12, 0.2, 0.8)); if (hard > 5) h.phys.startle(clamp(hard / 24, 0.15, 0.7)); }
    if (sim.nv) h.cover = clamp((sim.x.getSkinTouch() * sim.spacing ** 2) / (0.42 * h.phys.area), 0, 1); else h.cover = 0;
  }

  // The part of a frame message that shows the person. Buffers travel to the renderer and come back.
  frame(transfer) {
    const h = this.human, n = h.skin.total * 8; let buf = this.pool.pop(); if (!buf || buf.byteLength < n * 4) buf = new ArrayBuffer(n * 4);
    const f = new Float32Array(buf), P = h.skin.P, lo = [9, 9, 9], hi = [-9, -9, -9]; h.skin.write(f, h.M); for (let i = 0; i < P.length; i += 12) for (let a = 0; a < 3; a++) { const v = P[i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    const M = h.M.slice(), wave = Float32Array.from(h.phys.trace); h.phys.trace.length = 0; transfer.push(buf, M.buffer, wave.buffer);
    return { sex: this.d.sex, buf, M, box: [...lo.map((v) => v - 0.03), ...hi.map((v) => v + 0.03)], look: h.look(), heart: h.heartState(), lid: h.face[h.mi.blinkL], report: h.phys.report(), wave, channels: WAVES, events: h.events.splice(0), state: h.state === 'down' ? (h.limp ? 'limp' : 'down') : h.motion.activity, want: h.want, holding: h.phys.holding, limp: !!h.limp, out: h.phys.outT > 0 };
  }

  act(m) {
    const h = this.human, p = h.phys;
    ({ eat: () => p.eat(m.amount || 60), drink: () => p.drink(m.amount || 0.4), breath: () => { if (!p.asleep) p.hold(!p.holding); }, startle: () => p.startle(1), limp: () => { if (!(p.outT > 0)) h.drop(); }, hold: () => h.hold(m.p), drag: () => h.drag(m.p), release: () => h.release(), pinch: () => h.pinch(m.p, m.across, m.size), push: () => h.push(m.p, m.dir, m.r, m.force) })[m.do]?.();
  }
}

// Skin that no cloth can reach: the inside of the mouth and behind the lids, told by normals that face into the head.
function innerPoints(d) {
  const out = new Uint8Array(d.n), at = Object.fromEntries(d.bones.map((b, i) => [b, i])), eyes = d.eye.map((_, i) => d.head[at[i ? 'eye.R' : 'eye.L']]), jaw = d.head[at.jaw], tip = d.tail[at.jaw];
  for (let i = 0; i < d.n; i++) { const x = d.pos[i * 3], y = d.pos[i * 3 + 1], z = d.pos[i * 3 + 2]; if (eyes.some((e) => Math.hypot(x - e[0], y - e[1], z - e[2]) < 0.0128)) out[i] = 1; if (Math.abs(x) < 0.03 && y > tip[1] + 0.012 && y < jaw[1] + 0.03 && z > jaw[2] - 0.03 && z < tip[2] - 0.004) out[i] = 1; }
  return out;
}
