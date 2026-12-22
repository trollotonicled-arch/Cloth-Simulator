// What the body wants to do: target poses over time for standing, walking and running, exercise, lying and getting up.
// The ragdoll follows these with limited strength, so pushes, grabs and falls play out physically.
import { qmul, qinv, qaxis, qrot, qslerp, qfrom, qnorm, qexp, vadd, vsub, vmul, vmix, vlen, vcross, vdot, clamp, smooth } from './quat.js';
import { SI } from './rig.js';

const D = Math.PI / 180, { sin, cos, PI, max, min, abs } = Math, X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];

// Angles in degrees. Arms: [forward, outward from hanging, inward turn]; elbow: [bend, palm turn]; thigh: [forward, outward, outward turn].
const NEUTRAL = { belly: [0, 0, 0], chest: [0, 0, 0], head: [0, 0, 0], uarm: [2, 8, 4], farm: [14, 0], hand: [4, 0], thigh: [0, 1, 4], shin: [2], foot: [0], root: [0, 0, 0] };
const pose = (o = {}) => { const p = {}; for (const k of ['belly', 'chest', 'head', 'root']) p[k] = (o[k] || NEUTRAL[k]).slice(); for (const k of ['uarm', 'farm', 'hand', 'thigh', 'shin', 'foot']) for (const s of ['.L', '.R']) p[k + s] = (o[k + s] || o[k] || NEUTRAL[k]).slice(); return p; };
const blend = (a, b, t) => { const r = {}; for (const k in a) r[k] = a[k].map((v, i) => v + (b[k][i] - v) * t); return r; };

// Joint angles over one stride, heel strike to heel strike; a periodic smooth curve runs through the points.
const track = (pts) => { const n = pts.length; return (t) => { t -= Math.floor(t); let i = 0; while (i < n - 1 && pts[i + 1][0] <= t) i++; const g = (k) => { const w = Math.floor(k / n), p = pts[((k % n) + n) % n]; return [p[0] + w, p[1]]; }, [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)], h = c[0] - b[0], u = (t - b[0]) / h, m0 = ((c[1] - a[1]) / (c[0] - a[0])) * h, m1 = ((d[1] - b[1]) / (d[0] - b[0])) * h, u2 = u * u, u3 = u2 * u; return b[1] * (2 * u3 - 3 * u2 + 1) + m0 * (u3 - 2 * u2 + u) + c[1] * (3 * u2 - 2 * u3) + m1 * (u3 - u2); }; };
const WALK = { hip: track([[0, 29], [0.1, 24], [0.2, 14], [0.3, 4], [0.4, -5], [0.5, -10], [0.6, -3], [0.7, 14], [0.8, 26], [0.9, 31]]), knee: track([[0, 4], [0.07, 12], [0.14, 17], [0.27, 8], [0.4, 4], [0.5, 11], [0.6, 36], [0.7, 59], [0.76, 58], [0.86, 34], [0.95, 6]]), ankle: track([[0, 1], [0.06, -6], [0.18, 3], [0.32, 8], [0.45, 10], [0.55, -2], [0.62, -17], [0.7, -8], [0.8, 0], [0.92, 2]]) };
const RUN = { hip: track([[0, 36], [0.1, 29], [0.2, 13], [0.3, -3], [0.38, -9], [0.46, -4], [0.6, 26], [0.72, 48], [0.84, 50], [0.94, 41]]), knee: track([[0, 16], [0.1, 36], [0.16, 41], [0.26, 28], [0.35, 17], [0.45, 42], [0.6, 88], [0.7, 97], [0.8, 74], [0.9, 32], [0.96, 15]]), ankle: track([[0, 4], [0.1, 17], [0.18, 23], [0.28, 7], [0.36, -20], [0.45, -14], [0.6, 0], [0.8, 4]]) };

export class Motion {
  constructor(rig) {
    this.rig = rig; const d = rig.d, at = rig.at, H = (b) => d.head[at[b]]; this.t = 0; this.activity = 'stand'; this.pace = 5; this.look = [0, 0]; this.lookTo = [0, 0]; this.breath = 0;
    this.leg = {}; for (const s of ['L', 'R']) { const hip = H(`upperleg01.${s}`), knee = H(`lowerleg01.${s}`), ankle = H(`foot.${s}`); this.leg[s] = { hip: vsub(hip, H('root')), up: vsub(knee, hip), low: vsub(ankle, knee), l1: vlen(vsub(knee, hip)), l2: vlen(vsub(ankle, knee)), ankle: ankle[1] }; }
    this.legLen = this.leg.L.l1 + this.leg.L.l2; this.rootY = H('root')[1]; this.hang = Math.asin(rig.seg[SI['uarm.L']].axis[0]) / D;
    this.home = [0, 0]; this.yaw = 0; this.wantYaw = 0; const w = abs(H('upperleg01.L')[0]) * 0.98;
    this.stance = w; this.feet = { L: { p: [w, 0, 0.0], yaw: 0, from: null, t: 1 }, R: { p: [-w, 0, 0.0], yaw: 0, from: null, t: 1 } }; this.zAnkle = -0.035;
    this.surface = 0; this.origin = [0, 0]; this.phase = 0; this.targets = rig.joints.map(() => [0, 0, 0, 1]); this.root = { x: [0, this.rootY, 0], q: [0, 0, 0, 1] }; this.toes = [0, 0]; this.grip = [0.22, 0.22]; this.jaw = 0; this.sway = [0, 0]; this.weight = 0; this.weightTo = 0; this.nextShift = 4; this.amp = 0; this.bodyDrop = 0;
  }

  // Pose in degrees -> joint targets.
  joints(p) {
    const out = this.targets, k = (n) => this.rig.joints.indexOf(this.rig.jointOf[n]), e = (a) => qmul(qaxis(Z, a[2] * D), qmul(qaxis(Y, a[1] * D), qaxis(X, a[0] * D)));
    for (const n of ['belly', 'chest', 'head']) out[k(n)] = e(p[n]);
    for (const s of ['L', 'R']) {
      const x = s === 'L' ? 1 : -1, ua = p[`uarm.${s}`], fa = p[`farm.${s}`], ha = p[`hand.${s}`], th = p[`thigh.${s}`], jf = this.rig.jointOf[`farm.${s}`], axA = this.rig.seg[SI[`uarm.${s}`]].axis, axF = this.rig.seg[SI[`farm.${s}`]].axis;
      // first bring the arm to hanging, then forward, then outward
      out[k(`uarm.${s}`)] = qmul(qmul(qaxis(Z, x * ua[1] * D), qmul(qaxis(X, -ua[0] * D), qaxis(Z, -x * this.hang * D))), qaxis(axA, x * ua[2] * D));
      out[k(`farm.${s}`)] = qaxis(jf.hinge, fa[0] * D); out[k(`hand.${s}`)] = qmul(qaxis(axF, x * fa[1] * D), qaxis(vcross(axF, vcross(axF, Z)).map((v) => v * -x), ha[0] * D));
      out[k(`thigh.${s}`)] = qmul(qaxis(Z, x * th[1] * D), qmul(qaxis(X, -th[0] * D), qaxis(Y, x * th[2] * D))); out[k(`shin.${s}`)] = qaxis(X, p[`shin.${s}`][0] * D); out[k(`foot.${s}`)] = qaxis(X, -p[`foot.${s}`][0] * D);
    }
    return out;
  }
  put(n, q) { this.targets[this.rig.joints.indexOf(this.rig.jointOf[n])] = q; }

  // Two-bone inverse kinematics: ankle to a world point with the foot turned as given; the knee points where the foot does.
  plant(s, root, rot, ankle, foot) {
    const g = this.leg[s], hip = vadd(root, qrot(rot, g.hip)), want = qrot(qinv(rot), vsub(ankle, hip)), L = min(vlen(want), (g.l1 + g.l2) * 0.9985), [ux, uy, uz] = g.up, [lx, ly, lz] = g.low;
    // |up + turn(bend) low| = L has a closed form
    const A = uy * ly + uz * lz, B = uz * ly - uy * lz, bend = Math.atan2(B, A) + Math.acos(clamp(((L * L - g.l1 * g.l1 - g.l2 * g.l2) / 2 - ux * lx) / Math.hypot(A, B), -1, 1)), kq = qaxis(X, max(bend, 0)), v = vadd(g.up, qrot(kq, g.low)), t0 = qfrom(v, want);
    // turn about the hip-ankle line until the knee looks along the foot
    const fwd = qrot(qinv(rot), qrot(foot, Z)), ax = vmul(want, 1 / (vlen(want) || 1)), now = qrot(t0, Z), flat = (u) => { const w = vsub(u, vmul(ax, vdot(u, ax))); return vmul(w, 1 / (vlen(w) || 1)); }, a = flat(now), b = flat(fwd), ang = Math.atan2(vdot(vcross(a, b), ax), vdot(a, b)), th = qmul(qaxis(ax, ang * 0.8), t0);
    this.put(`thigh.${s}`, th); this.put(`shin.${s}`, kq); this.put(`foot.${s}`, qmul(qinv(qmul(rot, qmul(th, kq))), foot));
  }

  // Lowest point of the target pose below the hips; tells how high the hips must be.
  drop(rot, feetOnly = false) {
    const { rig } = this, Q = [rot], R = [[0, 0, 0]], hips = vsub(rig.d.head[0], rig.seg[0].com); let lo = 9; Q.length = R.length = rig.seg.length; R[0] = vmul(qrot(rot, hips), -1);
    rig.joints.forEach((j, k) => { Q[j.c] = qmul(Q[j.p], this.targets[k]); R[j.c] = vsub(vadd(R[j.p], qrot(Q[j.p], vsub(j.at, rig.seg[j.p].com))), qrot(Q[j.c], vsub(j.at, rig.seg[j.c].com))); });
    this.segQ = Q; this.segX = R; for (const c of rig.contacts) { if (feetOnly && rig.seg[c.s].base !== 'foot') continue; const q = Q[c.s], r = c.r, y = R[c.s][1] + 2 * (q[0] * q[1] + q[2] * q[3]) * r[0] + (1 - 2 * (q[0] * q[0] + q[2] * q[2])) * r[1] + 2 * (q[1] * q[2] - q[0] * q[3]) * r[2]; if (y < lo) lo = y; }
    return -lo;
  }

  idle(dt) {
    const t = this.t, b = this.breath, n = (f, p) => sin(t * f + p); if (t > this.nextShift) { this.nextShift = t + 6 + Math.random() * 9; this.weightTo = (Math.random() * 2 - 1) * 0.8; }
    this.weight += (this.weightTo - this.weight) * dt / 0.9; const w = this.weight;
    return pose({ belly: [-1 + 0.5 * n(0.5, 1), 0.6 * n(0.31, 0), -1.6 * w], chest: [1.5 - 1.3 * b, 0.7 * n(0.27, 2), -1.2 * w], head: [-this.look[1] * 0.55 / D - 1 + 0.8 * n(0.43, 3), this.look[0] * 0.62 / D + 0.8 * n(0.23, 1), 1.3 * w + 0.6 * n(0.37, 5)],
      'uarm.L': [3 + 1.2 * n(0.6, 0) + b, 8 + 0.8 * b + 1.5 * w, 5], 'uarm.R': [2 + 1.2 * n(0.52, 2) + b, 8 + 0.8 * b - 1.5 * w, 5], 'farm.L': [15 + 2 * n(0.41, 1), 8], 'farm.R': [17 + 2 * n(0.36, 4), 8], hand: [5, 0] });
  }

  // dt seconds; info: { hip: [x,y,z], vel: [x,y,z] } from the physics, so that the feet can answer a push
  update(dt, info) {
    this.t += dt; const k = 1 - Math.exp(-dt / 0.18); for (let i = 0; i < 2; i++) this.look[i] += (this.lookTo[i] - this.look[i]) * k; this.toes = [0, 0]; this.grip = [0.2 + 0.02 * sin(this.t * 0.7), 0.22 + 0.02 * sin(this.t * 0.6 + 1)];
    switch (this.activity) {
      case 'walk': this.gait(dt); break; case 'squat': this.squat(dt); break; case 'jacks': this.jacks(dt); break; case 'stretch': this.stretch(dt); break; case 'lie': this.lie(); break; case 'rise': this.rise(dt); break;
      default: this.stand(dt, info);
    }
    return this.root;
  }

  stand(dt, info, p = this.idle(dt), crouch = 0, sway = 1) {
    const F = this.feet, mid = [(F.L.p[0] + F.R.p[0]) / 2, (F.L.p[2] + F.R.p[2]) / 2], stepping = F.L.t < 1 || F.R.t < 1;
    this.joints(p); this.steps(dt, info, mid);
    const turn = Math.atan2(sin(F.L.yaw) + sin(F.R.yaw), cos(F.L.yaw) + cos(F.R.yaw)); this.yaw += Math.atan2(sin(turn - this.yaw), cos(turn - this.yaw)) * min(1, dt * 5);
    const yaw = qaxis(Y, this.yaw), side = qrot(yaw, X), fwd = qrot(yaw, Z), s = this.weight * sway * 0.022, hip = [mid[0] + side[0] * s + fwd[0] * (this.zAnkle + 0.012), 0, mid[1] + side[2] * s + fwd[2] * (this.zAnkle + 0.012)];
    const rot = qmul(yaw, qmul(qaxis(Z, this.weight * sway * 1.7 * D), qaxis(X, (p.root[0] + crouch * 8) * D))); let y = this.surface + this.legLen * 0.989 + this.leg.L.ankle - this.leg.L.hip[1] - crouch * 0.43 * this.legLen - 0.004 * abs(this.weight);
    if (stepping) y -= 0.018; this.follow ||= [hip[0], hip[2]]; const f = min(1, dt * (stepping ? 7 : 4)); this.follow[0] += (hip[0] - this.follow[0]) * f; this.follow[1] += (hip[2] - this.follow[1]) * f; this.root = { x: [this.follow[0], y, this.follow[1]], q: rot };
    for (const q of ['L', 'R']) {
      const g = F[q]; let p0 = g.p, yw = g.yaw, pitch = 0;
      if (g.t < 1) { const e = smooth(0, 1, g.t); p0 = vmix(g.from, g.p, e); p0[1] += sin(PI * g.t) * g.lift; yw = g.yaw0 + Math.atan2(sin(g.yaw - g.yaw0), cos(g.yaw - g.yaw0)) * e; pitch = sin(PI * g.t) * 14 * (1 - g.t) * 1.4; }
      const foot = qmul(qaxis(Y, yw + (q === 'L' ? 1 : -1) * 6 * D), qaxis(X, pitch * D)), ankle = vadd([p0[0], this.surface + p0[1], p0[2]], qrot(foot, [0, this.leg[q].ankle, this.zAnkle])); this.plant(q, this.root.x, rot, ankle, foot);
    }
  }

  // Recovery and turning steps: a foot moves when the body leaves the base of support.
  steps(dt, info, mid) {
    const F = this.feet; for (const q of ['L', 'R']) if (F[q].t < 1) F[q].t = min(1, F[q].t + dt / F[q].dur); if (!info || F.L.t < 1 || F.R.t < 1) return;
    const yaw = this.yaw, ex = info.hip[0] + info.vel[0] * 0.2 - mid[0], ez = info.hip[2] + info.vel[2] * 0.2 - mid[1], fz = this.zAnkle, dx = ex - sin(yaw) * fz, dz = ez - cos(yaw) * fz, off = Math.hypot(dx, dz), turn = Math.atan2(sin(this.wantYaw - yaw), cos(this.wantYaw - yaw));
    const spread = Math.hypot(F.L.p[0] - F.R.p[0], F.L.p[2] - F.R.p[2]), untidy = spread > this.stance * 2.9 || spread < this.stance * 1.3 || abs((F.L.p[2] - F.R.p[2]) * cos(yaw) + (F.L.p[0] - F.R.p[0]) * sin(yaw)) > 0.13, away = this.free ? 0 : Math.hypot(this.origin[0] - mid[0], this.origin[1] - mid[1]); this.rest = (this.rest || 0) + dt;
    let go = [0, 0], fast = false;
    if (off > 0.085) { const k = min(1.15, 0.36 / off + 0.35); go = [dx * k, dz * k]; fast = true; this.rest = 0; }
    else if (this.rest > 1.6 && away > 0.12 && !info.held) { const k = min(0.24, away) / away; go = [(this.origin[0] - mid[0]) * k, (this.origin[1] - mid[1]) * k]; } else if (!(abs(turn) > 0.3) && !(untidy && this.rest > 0.5)) return;
    const right = [cos(yaw), -sin(yaw)], lat = go[0] * right[0] + go[1] * right[1], q = this.lastStep && fast ? (this.lastStep === 'L' ? 'R' : 'L') : abs(lat) > 0.04 ? (lat > 0 ? 'L' : 'R') : (this.lastStep === 'L' ? 'R' : 'L'), g = F[q], yw = yaw + clamp(turn, -0.6, 0.6), c = cos(yw), s = sin(yw), side = (q === 'L' ? 1 : -1) * this.stance;
    Object.assign(g, { from: g.p.slice(), yaw0: g.yaw, yaw: yw, p: [mid[0] + go[0] * 1.25 + c * side, 0, mid[1] + go[1] * 1.25 - s * side], t: 0, dur: fast ? 0.25 : 0.46, lift: fast ? 0.075 : 0.05 }); this.lastStep = q; this.stepped = this.t;
  }

  gait(dt) {
    const v = this.pace / 3.6, run = smooth(1.95, 2.35, v), cad = (v < 0.1 ? 0.6 : (0.62 + 0.24 * min(v, 2.2)) * (1 - run) + (1.27 + 0.055 * v) * run), old = this.phase; this.phase += cad * dt; this.striking = Math.floor(old * 2) !== Math.floor(this.phase * 2);
    this.amp += ((v < 0.1 ? 0 : 1) - this.amp) * min(1, dt * 3); const f = this.phase, A = this.amp, w = clamp(v / 1.35, 0.35, 1.35), r = clamp(v / 3.1, 0.75, 1.45), leg = (o) => { const p = f + o, a = [WALK.hip(p) * w * 0.94 + 2, WALK.knee(p) * (0.7 + 0.3 * w), WALK.ankle(p)], b = [RUN.hip(p) * r * 0.98 + 2, RUN.knee(p) * (0.72 + 0.28 * r), RUN.ankle(p)]; return a.map((q, i) => (q + (b[i] - q) * run) * A); };
    const L = leg(0), R = leg(0.5), sw = cos(2 * PI * f), arm = (1 - run) * 19 * w + run * 34 * r, el = 18 + 74 * run, lean = 1.5 + 4.5 * run * r, tw = (4 + 4 * run) * A, h = [-this.look[1] / D * 0.4 - lean * 0.4, tw * 0.35 * sw * 0 + this.look[0] / D * 0.5, 0];
    const p = pose({ belly: [lean * 0.4, tw * 0.6 * sw, 1.6 * sin(2 * PI * f)], chest: [lean * 0.5 - this.breath, tw * 1.1 * sw, -1.2 * sin(2 * PI * f)], head: [h[0], h[1] - tw * 0.8 * sw, 0], 'uarm.L': [4 - arm * sw * A - 6 * run, 8 + 5 * run, 8], 'uarm.R': [4 + arm * sw * A - 6 * run, 8 + 5 * run, 8], 'farm.L': [el - 10 * sw * A, 14 * run], 'farm.R': [el + 10 * sw * A, 14 * run], 'thigh.L': [L[0], 0.4 - 4.5 * run, 3], 'thigh.R': [R[0], 0.4 - 4.5 * run, 3], 'shin.L': [max(0, L[1])], 'shin.R': [max(0, R[1])], 'foot.L': [L[2]], 'foot.R': [R[2]] });
    this.joints(p); const yaw = qaxis(Y, this.yaw - tw * 0.5 * sw * D), rot = qmul(yaw, qmul(qaxis(Z, 2 * sin(2 * PI * f) * A * D), qaxis(X, (lean * 0.5) * D))), y = this.drop(rot, true), hop = run * A * max(0, sin(4 * PI * (f - 0.27))) * (0.010 + 0.006 * r); this.bob = this.bob === undefined ? y : this.bob + (y - this.bob) * min(1, dt * (14 + 26 * (1 - run)));
    this.level = this.level === undefined ? this.bob : this.level + (this.bob - this.level) * min(1, dt / 0.8);
    this.root = { x: [this.origin[0] + 0.014 * (1 - run * 0.6) * sin(2 * PI * f) * A, this.surface + this.level + (this.bob - this.level) * (1 - 0.55 * run) + hop, this.origin[1]], q: rot }; this.grip = [0.2 + 0.42 * run, 0.2 + 0.42 * run]; this.toes = [L, R].map((l, i) => smooth(0.42, 0.56, (f + i * 0.5) % 1) * (1 - smooth(0.60 - 0.18 * run, 0.72 - 0.18 * run, (f + i * 0.5) % 1)) * 26 * D * A); this.belt = v; this.follow = null;
  }

  squat(dt) {
    const T = 2.9; this.phase += dt / T; const c = 0.5 - 0.5 * cos(2 * PI * this.phase), e = c * c * (3 - 2 * c), p = pose({ root: [24 * e, 0, 0], belly: [4 * e - 1, 0, 0], chest: [6 * e, 0, 0], head: [-30 * e, 0, 0], uarm: [4 + 82 * e, 6 + 3 * e, 6], farm: [14 - 4 * e, 10], hand: [2, 0] });
    this.weight *= 0.95; this.stand(dt, null, p, e, 0.2); const back = qrot(qaxis(Y, this.yaw), Z); this.root.x[0] -= back[0] * 0.11 * e; this.root.x[2] -= back[2] * 0.11 * e; this.spreadFeet(1.45);
    for (const q of ['L', 'R']) { const g = this.feet[q], foot = qaxis(Y, g.yaw + (q === 'L' ? 1 : -1) * 16 * D); this.plant(q, this.root.x, this.root.q, vadd([g.p[0], this.surface, g.p[2]], qrot(foot, [0, this.leg[q].ankle, this.zAnkle])), foot); }
  }
  spreadFeet(k) { const c = [(this.feet.L.p[0] + this.feet.R.p[0]) / 2, (this.feet.L.p[2] + this.feet.R.p[2]) / 2], r = qrot(qaxis(Y, this.yaw), X); for (const q of ['L', 'R']) { const s = (q === 'L' ? 1 : -1) * this.stance * k, g = this.feet[q]; if (g.t >= 1) { g.p = [g.p[0] + (c[0] + r[0] * s - g.p[0]) * 0.12, 0, g.p[2] + (c[1] + r[2] * s - g.p[2]) * 0.12]; g.yaw = this.yaw; } } }

  jacks(dt) {
    this.phase += dt / 1.06; const f = this.phase % 1, e = 0.5 - 0.5 * cos(2 * PI * f), hop = abs(sin(2 * PI * f)) ** 1.0 * 0.055, soft = max(0, cos(4 * PI * f)) * 13;
    const p = pose({ chest: [2, 0, 0], head: [-2, 0, 0], uarm: [8 - 4 * e, 10 + 148 * e, 6], farm: [16 + 8 * (1 - e), 0], thigh: [soft * 0.9, 1 + 19 * e, 4], shin: [2 + soft * 1.7], foot: [soft * 0.8 - 20 * abs(sin(2 * PI * f)), 0] }); this.joints(p);
    for (const s of ['L', 'R']) { const k = `foot.${s}`, x = s === 'L' ? 1 : -1; this.put(k, qmul(qaxis(X, -p[k][0] * D), qaxis(Z, -x * 15 * e * D))); } const rot = qmul(qaxis(Y, this.yaw), qaxis(X, 2 * D)); this.root = { x: [this.origin[0], this.surface + this.drop(rot, true) + hop, this.origin[1]], q: rot }; this.toes = [0.3 * abs(sin(2 * PI * f)), 0.3 * abs(sin(2 * PI * f))]; this.follow = null;
  }

  stretch(dt) {
    this.phase += dt / 9; const f = this.phase % 1, up = smooth(0, 0.16, f) * (1 - smooth(0.88, 1, f)), side = up * sin(2 * PI * clamp((f - 0.16) / 0.72, 0, 1)); this.weight *= 0.95;
    const p = pose({ belly: [-3 * up, 0, 11 * side], chest: [-5 * up - this.breath, 0, 13 * side], head: [-8 * up, 0, 9 * side], uarm: [20 * up, 8 + 150 * up, 6], farm: [16 + 10 * up, 0] }); this.stand(dt, null, p, 0, 0.2); this.root.x[0] -= 0.03 * side; for (const q of ['L', 'R']) { const g = this.feet[q], foot = qaxis(Y, g.yaw + (q === 'L' ? 1 : -1) * 6 * D); this.plant(q, this.root.x, this.root.q, vadd([g.p[0], this.surface, g.p[2]], qrot(foot, [0, this.leg[q].ankle, this.zAnkle])), foot); }
  }

  lie() {
    const t = this.t, b = this.breath, p = pose({ belly: [1, 0, 0.4 * sin(t * 0.11)], chest: [2 - b, 0, 0], head: [8, this.look[0] * 0.5 / D + 5 * sin(t * 0.07), 0], uarm: [4, 20, 18], farm: [24, 14], hand: [6, 0], thigh: [3, 6, 14], shin: [6], foot: [-20] });
    this.joints(p); const rot = qmul(qaxis(Y, this.yaw), qaxis(X, -PI / 2)); this.root = { x: [this.origin[0], this.surface + this.drop(rot) - 0.004, this.origin[1]], q: rot }; this.follow = null; this.grip = [0.3, 0.32];
  }

  // Starts from wherever the body lies: q0 joint rotations, root pose.
  beginRise(q0, x0, r0) {
    const up = qrot(r0, Y), f = qrot(r0, Z), supine = f[1] > -0.15; const h = supine ? vmul(up, -1) : up; this.yaw = Math.hypot(h[0], h[2]) > 0.2 ? Math.atan2(h[0], h[2]) : this.yaw; this.supine = supine; this.from = { q: q0.map((q) => q.slice()), x: x0.slice(), r: r0.slice() }; this.u = 0; this.activity = 'rise'; this.last = null;
    const K = supine ? [[0.0, -88, pose({ uarm: [2, 26, 10], farm: [20, 0], thigh: [4, 5, 6], shin: [8], foot: [-10], head: [10, 0, 0] })], [0.95, -42, pose({ belly: [22, 0, 0], chest: [22, 0, 0], head: [16, 0, 0], uarm: [-46, 24, 0], farm: [26, 0], hand: [-40, 0], thigh: [58, 8, 8], shin: [74], foot: [0] })], [1.75, 6, pose({ belly: [20, 0, 0], chest: [20, 0, 0], head: [-10, 0, 0], uarm: [58, 14, 0], farm: [24, 0], thigh: [112, 12, 10], shin: [136], foot: [26] })], [2.25, 34, pose({ belly: [12, 0, 0], chest: [10, 0, 0], head: [-24, 0, 0], uarm: [48, 10, 0], farm: [28, 0], thigh: [100, 7, 8], shin: [92], foot: [20] })]]
      : [[0.0, 88, pose({ uarm: [30, 48, 0], farm: [96, 0], head: [-18, 0, 0], thigh: [0, 6, 6], shin: [6], foot: [-34] })], [0.9, 66, pose({ belly: [4, 0, 0], chest: [0, 0, 0], head: [-32, 0, 0], uarm: [82, 6, 0], farm: [10, 0], hand: [-62, 0], thigh: [66, 3, 2], shin: [88], foot: [-30] })], [1.7, 26, pose({ belly: [14, 0, 0], chest: [10, 0, 0], head: [-12, 0, 0], uarm: [40, 12, 0], farm: [30, 0], 'thigh.L': [98, 4, 4], 'shin.L': [98], 'foot.L': [16], 'thigh.R': [18, 3, 4], 'shin.R': [104], 'foot.R': [10] })], [2.25, 24, pose({ belly: [10, 0, 0], chest: [6, 0, 0], head: [-14, 0, 0], uarm: [22, 10, 0], farm: [26, 0], 'thigh.L': [70, 4, 4], 'shin.L': [66], 'foot.L': [12], 'thigh.R': [30, 3, 4], 'shin.R': [58], 'foot.R': [-14] })]];
    this.keys = [{ t: -0.9, q: this.from.q, pitch: null }, ...K.map(([t, pitch, p]) => ({ t, pitch, q: this.joints(p).map((q) => q.slice()) })), { t: 2.95, pitch: 0, q: this.joints(pose()).map((q) => q.slice()) }]; this.riseT = -0.9; this.follow = null;
  }
  rise(dt) {
    this.riseT += dt; const K = this.keys, t = this.riseT; let i = 0; while (i < K.length - 2 && K[i + 1].t <= t) i++; const a = K[i], b = K[i + 1], u = smooth(0, 1, clamp((t - a.t) / (b.t - a.t), 0, 1)), yaw = qaxis(Y, this.yaw), R = (k) => (k.pitch === null ? this.from.r : qmul(yaw, qaxis(X, k.pitch * D)));
    this.targets = a.q.map((q, k) => qslerp(q, b.q[k], u)); const rot = qslerp(R(a), R(b), u), y = this.surface + this.drop(rot); this.last ||= { x: this.from.x.slice(), foot: null };
    // hips stay put until the feet carry the weight, then the feet do
    const s = this.supine ? ['foot.L', 'foot.R'] : ['foot.L'], foot = vmul(s.map((n) => this.segX[SI[n]]).reduce(vadd), 1 / s.length), carry = smooth(0.7, 1.2, t); let x = this.last.x; if (this.last.foot) x = [x[0] - (foot[0] - this.last.foot[0]) * carry, 0, x[2] - (foot[2] - this.last.foot[2]) * carry]; this.last = { x, foot };
    const y0 = this.from.x[1], lift = i === 0 ? y0 + (y - y0) * u : y; this.root = { x: [x[0], lift, x[2]], q: rot };
    if (t >= K[K.length - 1].t) { const hip = this.root.x, r = qrot(yaw, X), f = qrot(yaw, Z), c = [hip[0] - f[0] * (this.zAnkle + 0.012), hip[2] - f[2] * (this.zAnkle + 0.012)]; for (const q of ['L', 'R']) { const k = (q === 'L' ? 1 : -1) * this.stance; this.feet[q] = { p: [c[0] + r[0] * k, 0, c[1] + r[2] * k], yaw: this.yaw, t: 1 }; } this.follow = [hip[0], hip[2]]; this.activity = this.after || 'stand'; this.rest = 0; return true; }
    return false;
  }
}
