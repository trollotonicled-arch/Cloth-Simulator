// One living person: physiology, will, body and skin in step with each other.
import { Physiology } from './physiology.js';
import { Rig, SEG, SI } from './rig.js';
import { Ragdoll } from './ragdoll.js';
import { Motion } from './motion.js';
import { Skin } from './skin.js';
import { qmul, qinv, qaxis, qrot, qlog, vadd, vsub, vmul, vdot, vlen, vunit, vcross, clamp, smooth } from './quat.js';

export const BODY_DEFAULTS = { activity: 'stand', pace: 9, tone: 1, soft: 1, airTemp: 25, humidity: 45, altitude: 0, bodyClock: 10, follow: true, frozen: false };
const D = Math.PI / 180, HEAD = 5, KNOCK = 4.4;      // kg of head and neck; jump of its speed in m/s that puts the lights out

export class Human {
  // d: BodyData.forSolver(); o: { mass, at: [x, z], yaw, surface, activity, frozen }
  constructor(d, o = {}) {
    this.d = d; this.o = o; const f = d.sex === 'f', mass = (this.mass = o.mass || (f ? 54 : 74)); this.height = f ? 1.63 : 1.81;
    this.rig = new Rig(d, mass); this.phys = new Physiology({ mass, height: this.height, sex: d.sex }); this.doll = new Ragdoll(this.rig); this.motion = new Motion(this.rig); this.skin = new Skin(d, this.rig);
    this.p = { ...BODY_DEFAULTS }; this.face = d.morphs.map(() => 0); this.mi = Object.fromEntries(d.morphs.map((m, i) => [m, i])); this.time = 0; this.blinkAt = 2; this.blinkT = 9; this.gazeAt = null; this.eye = [0, 0]; this.saccade = [0, 0]; this.nextLook = 1; this.reflex = null; this.wince = 0; this.glow = [];
    this.state = 'up'; this.down = 0; this.still = 0; this.tone = 1; this.assist = 1; this.shake = this.rig.joints.map(() => [0, 0, 0]); this.press = null; this.grab = null; this.fold = null; this.events = [];
    const m = this.motion; m.origin = (o.at || [0, 0]).slice(); m.surface = o.surface || 0; m.yaw = m.wantYaw = o.yaw || 0; const r = qrot(qaxis([0, 1, 0], m.yaw), [1, 0, 0]); for (const s of ['L', 'R']) { const k = (s === 'L' ? 1 : -1) * m.stance; m.feet[s].p = [m.origin[0] + r[0] * k, 0, m.origin[1] + r[2] * k]; m.feet[s].yaw = m.yaw; }
    this.setActivity(o.activity || 'stand'); m.update(1 / 60, null); this.doll.target = m.targets.map((t) => t.slice()); this.doll.lastTarget = m.targets.map((t) => t.slice()); this.doll.place(m.root.x, m.root.q);
    this.frozen = false; if (o.frozen) this.freeze(true);
    this.collide(o.colliders || []); this.refresh(0);
  }

  // Boxes, balls and so on that carry the body: [{ type, dims, pos, quat, soft?, grip?, belt? }]
  collide(list) { const near = list.map((c) => { const r = c.type === 0 ? c.dims[0] : c.type === 1 ? Math.hypot(...(c.quat[3] > 0.99999 ? [0, c.dims[1], 0] : c.dims.slice(0, 3))) : c.dims[0] + c.dims[1]; return { ...c, top: c.pos[1] + r, bottom: c.pos[1] - r }; }); this.solids = near; this.doll.colliders = near; this.skin.colliders = near; }

  setParams(p) {
    const was = this.p; this.p = { ...was, ...p }; const e = this.phys.env; e.airTemp = this.p.airTemp; e.humidity = this.p.humidity; e.altitude = this.p.altitude; e.clock = this.p.bodyClock; if (p.light !== undefined) e.light = p.light; if (p.wind !== undefined) e.wind = Math.max(0.1, p.wind); if (p.gravity !== undefined) this.doll.gravity = p.gravity; if (p.floor !== undefined) this.doll.floor = this.skin.floor = p.floor;
    this.motion.pace = this.p.pace; if (this.doll.x && p.frozen !== undefined && !!p.frozen !== this.frozen && this.M) this.freeze(!!p.frozen); if (this.p.activity !== was.activity) this.setActivity(this.p.activity);
  }
  // Holds the pose of the voxel model, standing or on the back, so that a cross-section lines up with it.
  freeze(on) {
    if (on === this.frozen) return; this.frozen = on; const m = this.motion, { doll, d } = this; this.release();
    if (on) {
      const H = d.head[0], yaw = qaxis([0, 1, 0], m.yaw), flat = this.state === 'down' || m.activity === 'lie'; let back = 0; for (let i = 2; i < d.pos.length; i += 3) back = Math.min(back, d.pos[i]);
      const at = flat ? [m.origin[0], m.surface + H[2] - back, m.origin[1]] : vadd([m.origin[0], m.surface, m.origin[1]], qrot(yaw, H)); doll.target = m.targets.map(() => [0, 0, 0, 1]); doll.place(at, flat ? qmul(yaw, qaxis([1, 0, 0], -Math.PI / 2)) : yaw);
    } else { this.limp = false; this.state = 'up'; this.reflex = null; if (m.activity === 'rise') m.activity = m.after || 'stand'; m.follow = null; m.update(1 / 60, null); doll.target = m.targets.map((t) => t.slice()); doll.lastTarget = m.targets.map((t) => t.slice()); doll.place(m.root.x, m.root.q); }
    this.skin.fresh = true; this.refresh(0);
  }
  setActivity(a) {
    const m = this.motion; this.want = a; if (a === 'sleep' || a === 'lie') { m.after = a === 'sleep' ? 'lie' : a; } else m.after = a; this.phys.asleep = a === 'sleep' || this.phys.outT > 0 ? 1 : 0;
    const go = a === 'sleep' ? 'lie' : a; if (this.state === 'up' && m.activity !== 'rise') { if ((m.activity === 'lie') !== (go === 'lie') && this.time > 0.1) { if (go === 'lie') { this.state = 'down'; this.sit = 1; this.down = 0; } else this.rise(); } else m.activity = go; } if (m.activity !== 'walk') m.belt = 0;
  }
  fall() { if (this.state === 'down') return; this.state = 'down'; this.down = 0; this.still = 0; this.sit = 0; if (this.time > 0.2 && !this.limp) this.phys.startle(0.6); }
  drop() { this.limp = !this.limp; if (this.limp) this.fall(); }      // lets every muscle go, or takes hold again
  // A blow with momentum j (N s). The body can catch itself up to a point with a step; more takes it off its feet, and a
  // still harder one, or a sharp jolt to the head, knocks it out for some seconds.
  struck(s, p, j) {
    if (this.frozen) return; const b = (this.blow ||= { j: [0, 0, 0], head: [0, 0, 0], since: 9, at: this.time }), m = this.phys.body.mass, base = SEG[s].split('.')[0]; if (b.since > 0.6) { b.j = [0, 0, 0]; b.at = this.time; } b.since = 0; b.j = vadd(b.j, j); if (base === 'head') b.head = vadd(b.head, j);
    const dv = Math.hypot(b.j[0], b.j[2]) / m, legs = /thigh|shin|foot/.test(base), head = vlen(b.head) / HEAD; if (dv > (legs ? 0.45 : 0.72) * clamp(this.p.tone, 0.3, 1.3) || b.j[1] < -1.1 * m || (head > KNOCK && this.state === 'up')) this.topple();
    this.knock(Math.max(head / KNOCK, legs ? 0 : vlen(b.j) / m / 1.7));
  }
  topple() { if (this.state === 'down' && !this.sit) return; if (this.motion.activity === 'lie' && this.state === 'up') return; this.state = 'up'; this.fall(); this.assist = 0; }
  // `hard`: how far above the limit the jolt was, 1 = just enough.
  knock(hard) { if (hard < 1 || this.phys.asleep && !(this.phys.outT > 0)) return; this.phys.knock(clamp(3 + 5 * hard ** 1.5, 5, 25)); this.gazeAt = null; this.reflex = null; if (this.state === 'up') this.fall(); this.assist = 0; }
  rise() { const q0 = this.doll.rig.joints.map((j) => qmul(qinv(this.doll.getQ(j.p)), this.doll.getQ(j.c))), hip = this.doll.point(0, vsub(this.d.head[0], this.rig.seg[0].com)); this.motion.beginRise(q0, hip, this.doll.getQ(0)); this.state = 'up'; }

  // ---------------------------------------------------------------- touch
  nearestSkin(p) { const P = this.skin.P; let b = 1e9, at = 0; for (let i = 0; i < P.length; i += 3) { const e = (P[i] - p[0]) ** 2 + (P[i + 1] - p[1]) ** 2 + (P[i + 2] - p[2]) ** 2; if (e < b) { b = e; at = i / 3; } } return [at, Math.sqrt(b)]; }
  hold(p) { const [i] = this.nearestSkin(p), s = this.rig.owner[i], g = { s, r: this.doll.local(s, p), to: p.slice(), k: 2600, max: 900 }; this.doll.grips.set('grab', g); this.grab = g; this.touched(p, 0.25); }
  drag(p) { if (this.grab) this.grab.to = p.slice(); if (this.fold) this.fold.to = p.slice(); }
  release() { this.doll.grips.delete('grab'); this.grab = null; if (this.fold) { this.doll.grips.delete('fold'); this.skin.pinches = this.skin.pinches.filter((q) => q !== this.fold.p); this.fold = null; } this.press = null; this.skin.sphere = null; }
  pinch(p, across, size) { const f = this.skin.pinch(p, across, size); this.fold = { p: f, at: p.slice(), local: this.doll.local(f.seg, p), to: p.slice(), size }; this.touched(p, 0.9); this.phys.feel(0.9); this.react(f.seg, p, 0.8); }
  // A palm or finger pressing along dir with a force in newtons.
  push(p, dir, r, force) { const [i] = this.nearestSkin(p), s = this.rig.owner[i]; if (!this.press) { this.touched(p, 0.3); this.phys.feel(0.2 * Math.min(1, force / 200)); this.press = { t: 0 }; } Object.assign(this.press, { s, r: this.doll.local(s, p), dir, size: r, force, flesh: this.d.flesh[i] }); }
  touched(p, amount) { this.gazeAt = { p: p.slice(), t: 1.6, amount }; const i = this.nearestSkin(p)[0], s = this.rig.owner[i]; this.glow.push({ s, t: 0, amount }); if (this.glow.length > 6) this.glow.shift(); if (this.phys.asleep && amount > 0.5 && !(this.phys.outT > 0)) { this.phys.wake(); this.wokeAt = this.time; } }
  // The spinal cord answers a pinch before the brain knows about it.
  react(s, p, amount) { if (this.phys.asleep || this.state === 'down') return; this.reflex = { s, t: 0, amount, from: p }; }

  // ----------------------------------------------------------------- step
  step(dt) {
    this.time += dt; const { phys, motion: m, doll, skin, rig } = this;
    if (this.frozen) { this.think(dt); phys.met = 1.2; phys.step(dt); this.refresh(dt); return; }
    this.think(dt); this.breathing = phys.lungV; m.breath = clamp(phys.lungV / phys.lung / 1.2, 0, 1.6);
    const hip = doll.point(0, vsub(this.d.head[0], rig.seg[0].com)), up = qrot(doll.getQ(0), [0, 1, 0]), bal = doll.balance(), asleep = phys.asleep;
    if (this.state === 'down') this.lying(dt, up, bal);
    else {
      m.update(dt, { hip, vel: bal.v, held: !!this.grab }); const w = m.root.x, off = Math.hypot(hip[0] - w[0], hip[2] - w[2]), high = Math.abs(hip[1] - w[1]);
      if (m.activity !== 'rise' && m.activity !== 'lie') { const want = qrot(m.root.q, [0, 1, 0]), tilt = vdot(up, want); if (tilt < 0.62 || off > 0.42 || high > 0.45) this.fall(); }
      if (m.activity === 'rise' && off > 0.6) this.fall(); if (this.limp) this.fall();
    }
    const out = phys.outT > 0, loose = this.limp || out; if (out) this.dazed = 2.2; else if (this.dazed > 0) this.dazed -= dt; this.effort(dt); const lie = m.activity === 'lie' && this.state === 'up';
    const tone = this.p.tone * (this.state === 'down' ? (loose ? 0.03 : this.sit ? 0.35 : this.down < 0.9 ? 0.42 : 0.14) : lie ? (asleep ? 0.12 : 0.3) : 1); this.tone += (tone - this.tone) * Math.min(1, dt * (tone < this.tone ? 14 : 5)); doll.tone = Math.max(this.tone, 0.03);
    const assist = this.state === 'down' || this.p.tone < 0.35 ? 0 : lie ? 0 : m.activity === 'rise' ? 1.3 * smooth(-0.9, -0.1, m.riseT) : 1; this.assist += (assist - this.assist) * Math.min(1, dt * (assist < this.assist ? 30 : 6)); doll.root.on = this.assist < 0.03 ? 0 : this.assist; doll.root.x = m.root.x; doll.root.q = m.root.q; const gait = m.activity === 'walk' || m.activity === 'jacks'; doll.root.kh = gait ? 24000 : 5200; doll.root.fh = gait ? 900 : 450; doll.root.kv = gait ? 45000 : 15000; doll.root.fv = gait ? 2200 : 950;
    if (this.p.tone < 0.35 && this.state === 'up' && !lie) this.fall();
    doll.target = m.targets.map((t) => t.slice()); this.reflexes(dt); this.tremble(dt); this.hands(dt);
    for (const c of this.solids) if (c.belt) c.belt = m.activity === 'walk' && this.state === 'up' ? vmul(qrot(qaxis([0, 1, 0], m.yaw), [0, 0, -1]), m.pace / 3.6) : [0, 0, 1e-6];
    if (dt > 0) { doll.loose = this.state === 'down'; doll.step(dt); this.bump(dt); } this.breaks(); phys.step(dt); this.refresh(dt);
  }

  // After a blow the head may meet the floor or a wall on the way down; its own speed decides what that does.
  bump(dt) {
    const o = SI.head * 3, v = Array.from(this.doll.v.subarray(o, o + 3)), b = this.blow, was = this.headV; this.headV = v; if (!b) return; b.since += dt; if (b.since > 0.12) b.head = [0, 0, 0]; if (b.since > 2.5) { this.blow = null; return; }
    if (this.time - b.at < 0.5) { const u = this.doll.balance().v; this.knock(Math.hypot(u[0], u[2]) / 2.3); }      // swept away by something far heavier than the body
    if (was && this.state === 'down' && this.doll.load[SI.head] > 0) this.knock(vlen(vsub(v, was)) / KNOCK);
  }

  breaks() { let bad = false; for (const v of this.doll.x) if (!(Math.abs(v) < 60)) bad = true; if (bad) { this.motion.activity = this.motion.after || 'stand'; this.motion.follow = null; this.motion.update(1 / 60, null); this.doll.target = this.motion.targets.map((t) => t.slice()); this.doll.place(this.motion.root.x, this.motion.root.q); this.skin.fresh = true; this.state = 'up'; } }

  // On the ground: brace, come to rest, then get up again if awake and willing.
  lying(dt, up, bal) {
    const m = this.motion, k = rigIndex(this.rig); this.down += dt; const speed = vlen(bal.v); this.still = speed < 0.12 && this.doll.touching > 2 ? this.still + dt : 0;
    const e = (n, q) => { m.targets[k[n]] = q; }; m.t += dt; for (const n in k) e(n, m.targets[k[n]]);
    if (!this.limp && !(this.phys.outT > 0) && this.down < 0.9) { const b = this.sit ? 0.5 : 1; for (const s of ['.L', '.R']) { const x = s === '.L' ? 1 : -1, a = this.rig.seg[SI['uarm' + s]].axis; e('uarm' + s, qmul(qmul(qaxis([0, 0, 1], x * 24 * D), qmul(qaxis([1, 0, 0], -62 * b * D), qaxis([0, 0, 1], -x * m.hang * D))), qaxis(a, 0))); e('farm' + s, qaxis(this.rig.jointOf['farm' + s].hinge, 38 * D)); e('thigh' + s, qaxis([1, 0, 0], -38 * D)); e('shin' + s, qaxis([1, 0, 0], 52 * D)); } e('head', qaxis([1, 0, 0], 16 * D)); }
    if (this.want === 'lie' || this.want === 'sleep') { if (this.still > 0.8 && !this.limp) { const f = qrot(this.doll.getQ(0), [0, 0, 1]); if (f[1] > 0.3) { const h = vmul(up, 1); m.yaw = Math.atan2(h[0], h[2]) + Math.PI; const x = this.doll.point(0, vsub(this.d.head[0], this.rig.seg[0].com)); m.origin = [x[0], x[2]]; m.activity = 'lie'; this.state = 'up'; } } return; }
    if (!this.limp && this.still > 0.9 && this.down > 1.6 && !this.phys.asleep && !(this.dazed > 0) && this.p.tone >= 0.35 && !this.grab) this.rise();
  }

  // What the present activity costs, in multiples of rest.
  effort(dt) {
    const p = this.phys, m = this.motion, v = (this.p.pace * 1000) / 60, a = this.state === 'down' ? 'down' : m.activity; p.met = { stand: 1.3, walk: v < 2 ? 1.3 : 1 + (v < 125 ? 0.1 * v : 0.2 * v * 0.9) / 3.5, squat: 6, jacks: 8.5, stretch: 2.2, lie: 1, down: 1.2, rise: 3.2 }[a] ?? 1.3;
    if (m.stepped && this.time - (m.stepped - m.t + this.time) < 1.5) p.met += 0.8; const up = clamp(qrot(this.doll.getQ(2), [0, 1, 0])[1], 0, 1); p.upright += (up - p.upright) * Math.min(1, dt / 1.2); this.phys.env.cover = this.cover || 0;
    // nobody can go on for ever: a tired body takes a break and starts again when it has recovered
    if (['walk', 'squat', 'jacks'].includes(a)) { if (p.reserve < 0.04) { this.resting = a; m.activity = 'stand'; m.follow = null; this.events.push('tired'); } } else if (this.resting && p.reserve > 0.55 && this.state === 'up' && a === 'stand') { if (this.want === this.resting) m.activity = this.resting; this.resting = null; }
  }

  think(dt) {
    const { phys: p, motion: m, face, mi } = this, awake = !p.asleep, set = (n, v, r = 10) => { const i = mi[n]; face[i] += (v - face[i]) * Math.min(1, dt * r); }; for (const e of p.events.splice(0)) this.events.push(e);
    // eyes: jump from point to point, rest on the viewer, look at a touch
    if (this.time > this.nextLook) { this.nextLook = this.time + 0.5 + Math.random() * 2.2; this.saccade = [(Math.random() - 0.5) * 0.10, (Math.random() - 0.5) * 0.05]; if (Math.random() < 0.22) this.saccade = [(Math.random() - 0.5) * 0.7, (Math.random() - 0.5) * 0.22]; }
    let to = null; if (this.gazeAt) { this.gazeAt.t -= dt; if (this.gazeAt.t <= 0) this.gazeAt = null; else to = this.gazeAt.p; } if (!to && this.viewer && this.p.follow) to = this.viewer;
    const hq = this.doll.getQ(SI.head), cq = this.doll.getQ(SI.chest), hp = vadd(this.doll.getX(SI.head), qrot(hq, [0, 0.03, 0.09])); let look = [0, 0], eye = [0, 0];
    if (to && awake) { const v = qrot(qinv(cq), vsub(to, hp)), a = [Math.atan2(v[0], v[2]), Math.atan2(v[1], Math.hypot(v[0], v[2]))]; if (Math.abs(a[0]) < 1.9 || this.gazeAt) { look = [clamp(a[0], -1.2, 1.2), clamp(a[1], -0.75, 0.6)]; const w = qrot(qinv(hq), vsub(to, hp)); eye = [clamp(Math.atan2(w[0], w[2]), -0.62, 0.62), clamp(Math.atan2(w[1], Math.hypot(w[0], w[2])), -0.42, 0.38)]; } }
    m.lookTo = [look[0] + this.saccade[0] * 0.6, look[1] + this.saccade[1] * 0.6]; const j = Math.min(1, dt * 26); this.eye[0] += (eye[0] + this.saccade[0] - this.eye[0]) * j; this.eye[1] += (eye[1] + this.saccade[1] - this.eye[1]) * j; this.rig.face.gaze = this.eye; this.rig.face.verge = to ? clamp(0.031 / Math.max(vlen(vsub(to, hp)), 0.15), 0, 0.18) : 0.01;
    // face
    const wide = smooth(1.6, 0.2, p.startleT); this.blinkT += dt; if (this.time > this.blinkAt && awake) { this.blinkT = 0; this.blinkAt = this.time + 1.2 + Math.random() * 4.5 * (1.2 - p.arousal * 0.5); } const bt = this.blinkT, blink = bt < 0.07 ? bt / 0.07 : bt < 0.10 ? 1 : bt < 0.24 ? 1 - (bt - 0.10) / 0.14 : 0, shut = awake ? Math.max(blink, p.startleT < 0.12 ? 1 : 0) : 1, lower = clamp(0.13 - this.eye[1] * 0.9 - 0.3 * wide, 0, 0.4); this.wince = Math.max(0, this.wince - dt * 1.4); const hard = smooth(0.35, 0.9, p.command), heavy = smooth(18, 60, p.vt * p.rate);
    for (const n of ['blinkL', 'blinkR']) face[mi[n]] = awake ? Math.max(shut, lower) : Math.min(1, face[mi[n]] + dt * 1.2);
    set('open', 0.42 * heavy * (0.7 + 0.3 * clamp(p.lungV / Math.max(p.vt, 0.1), 0, 1)) + 0.25 * wide * (this.wince < 0.1 ? 1 : 0) + (p.asleep ? 0.05 : 0), 7); set('browUp', 0.10 * Math.sin(this.time * 0.31) ** 8 + 0.75 * wide, 9); set('browDown', 0.5 * this.wince + 0.35 * hard, 7); set('squint', 0.55 * this.wince + 0.3 * hard + 0.35 * smooth(0.85, 1.4, p.env.light), 7); set('wide', 0.8 * wide, 14); set('grimace', 0.32 * this.wince + 0.18 * hard, 7); set('smile', awake ? clamp(0.17 - hard - this.wince, 0, 1) : 0.04, 2); set('flare', 0.65 * heavy, 6);
    this.rig.face.jaw = 0.20 * face[mi.open]; this.rig.toes = m.toes.slice(); this.rig.grip = this.state === 'down' && !this.sit && (this.down < 1 || p.outT > 0) ? [0.12, 0.12] : m.grip.slice();
    for (const g of this.glow) g.t += dt; this.glow = this.glow.filter((g) => g.t < 1.3);
  }

  reflexes(dt) {
    const f = this.reflex; if (!f) return; f.t += dt; const lag = 0.05 + 0.03 * (/thigh|shin|foot/.test(SEG[f.s]) ? 1.6 : 1), t = f.t - lag, e = t < 0 ? 0 : f.amount * smooth(0, 0.09, t) * (1 - smooth(0.35, 1.1, t)); if (t > 0 && !f.done) { f.done = true; this.wince = 0.9; } if (t > 1.2) { this.reflex = null; return; } if (e < 0.01) return;
    const [base, side] = SEG[f.s].split('.'), k = rigIndex(this.rig), T = this.doll.target, bend = (n, axis, deg) => { T[k[n]] = qmul(T[k[n]], qaxis(axis, deg * D * e)); }, x = side === 'R' ? -1 : 1;
    if (['uarm', 'farm', 'hand'].includes(base)) { bend('farm.' + side, this.rig.jointOf['farm.' + side].hinge, 48); bend('uarm.' + side, [1, 0, 0], base === 'uarm' ? -8 : 22); bend('chest', [0, 1, 0], x * 6); }
    else if (['thigh', 'shin', 'foot'].includes(base)) { bend('thigh.' + side, [1, 0, 0], -16); bend('shin.' + side, [1, 0, 0], 28); bend('belly', [1, 0, 0], 7); } else { const v = qrot(qinv(this.doll.getQ(f.s)), vsub(f.from, this.doll.getX(f.s))), a = vunit([v[0], 0, v[2]]), n = base === 'head' ? 'head' : 'belly'; bend(n, [-a[2], 0, a[0]], 13); if (n === 'belly') bend('chest', [-a[2], 0, a[0]], 8); }
  }
  tremble(dt) { const s = this.phys.shiver; if (s < 4) return; const a = Math.min(1, s / 110) * 1.4 * D, T = this.doll.target; this.rig.joints.forEach((j, k) => { const q = this.shake[k]; for (let i = 0; i < 3; i++) q[i] = q[i] * 0.55 + (Math.random() - 0.5) * a * (j.base === 'thigh' || j.base === 'shin' ? 0.35 : 1); T[k] = qmul(T[k], [q[0], q[1], q[2], 1]); }); }

  // Fingers of the visitor: pushes and skin folds act on the segment below as well.
  hands(dt) {
    const { doll, skin } = this, pr = this.press, mass = this.phys.body.mass;
    // a step or two makes up for a light push; one stronger than a third of the body weight overcomes the balance
    this.shove = Math.max(0, (this.shove || 0) + ((pr ? pr.force * Math.min(1, pr.t / 0.12) : 0) - 2.9 * mass * this.p.tone) * dt); if (this.shove > 0.45 * mass) { this.shove = 0; if (this.state === 'up' && this.motion.activity !== 'lie') this.fall(); }
    if (pr) { pr.t += dt; const ramp = Math.min(1, pr.t / 0.12), p = doll.point(pr.s, pr.r), j = pr.force * ramp * dt; doll.impulse(pr.s, p, vmul(pr.dir, Math.min(j, 6))); const dent = Math.min(0.85 * pr.flesh + 0.002, (pr.force * ramp) / 9000 + 0.004 * ramp); skin.sphere = { c: vadd(p, vmul(pr.dir, dent - pr.size)), r: pr.size }; } else skin.sphere = null;
    const f = this.fold; if (f) { const now = doll.point(f.p.seg, f.local), v = vsub(f.to, now), l = vlen(v), give = Math.min(l, f.p.max); f.p.drag = l > 1e-6 ? vmul(v, give / l) : [0, 0, 0]; if (l > f.p.max + 0.004) doll.grips.set('fold', { s: f.p.seg, r: f.local, to: vsub(f.to, vmul(v, f.p.max / l)), k: 900, max: 160 }); else doll.grips.delete('fold'); this.wince = Math.max(this.wince, 0.25 + 0.5 * give / f.p.max); this.phys.touch = Math.max(this.phys.touch, 0.5); }
  }

  refresh(dt) {
    const { doll, rig, skin } = this, x = SEG.map((_, i) => doll.getX(i)), q = SEG.map((_, i) => doll.getQ(i)); this.M = rig.pose(x, q); skin.up = q.map((r) => qrot(r, [0, 1, 0])); skin.update(this.M, this.face, this.phys.lungV / this.phys.lung, doll.gravity * this.p.soft, dt);
  }

  // Heat, effort and mood that the renderer shows on the skin.
  look() { const p = this.phys; return { flush: smooth(8, 45, p.skinFlow) * 0.8 + 0.3 * p.adrenaline * 0 + 0.25 * smooth(0.3, 0.9, p.command), pallor: smooth(5, 1.2, p.skinFlow), sweat: smooth(40, 380, p.sweat), goose: smooth(31, 27, p.skin) * 0.8 + 0.2 * smooth(0.2, 0.5, p.adrenaline), blue: smooth(0.86, 0.68, p.sats), pupil: p.pupil / 2000 }; }
  heartState() { const p = this.phys; return { squeeze: p.squeeze, atrial: p.atrial, since: p.sinceP, rr: 60 / p.hr, fill: clamp((p.V.lv / p.k - 60) / 80, -0.5, 1), breath: p.lungV / p.lung }; }
}

const cache = new WeakMap();
function rigIndex(rig) { if (!cache.has(rig)) cache.set(rig, Object.fromEntries(rig.joints.map((j, i) => [j.name, i]))); return cache.get(rig); }
