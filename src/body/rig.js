// The skeleton: 16 rigid segments for the physics, 69 bones for the skin, and how one drives the other.
// Rest pose: upright, facing +z, left side on +x, arms a little away from the body. Every segment has no rotation at rest.
import { qmul, qinv, qaxis, qrot, qslerp, qtwist, qpart, qlog, vadd, vsub, vmul, vmix, vdot, vcross, vlen, vunit, smooth } from './quat.js';

export const SEG = ['pelvis', 'belly', 'chest', 'head', 'uarm.L', 'farm.L', 'hand.L', 'thigh.L', 'shin.L', 'foot.L', 'uarm.R', 'farm.R', 'hand.R', 'thigh.R', 'shin.R', 'foot.R'];
export const SI = Object.fromEntries(SEG.map((s, i) => [s, i]));
const SHARE = { pelvis: 0.112, belly: 0.163, chest: 0.16, head: 0.069, uarm: 0.027, farm: 0.016, hand: 0.006, thigh: 0.1416, shin: 0.0433, foot: 0.0137 };
const PARENT = { belly: 'pelvis', chest: 'belly', head: 'chest', uarm: 'chest', farm: 'uarm', hand: 'farm', thigh: 'pelvis', shin: 'thigh', foot: 'shin' };
const D = Math.PI / 180;
// Segment that moves each bone, for contact points and touch.
const HOME = [[/^(root)$/, 'pelvis'], [/^spine0[54]/, 'belly'], [/^(spine0[321]|clavicle|shoulder01)/, 'chest'], [/^(neck|head|jaw|eye)/, 'head'], [/^upperarm/, 'uarm'], [/^lowerarm/, 'farm'], [/^(wrist|finger)/, 'hand'], [/^upperleg/, 'thigh'], [/^lowerleg/, 'shin'], [/^(foot|toes)/, 'foot']];

export class Rig {
  // d: BodyData.forSolver(), mass in kg
  constructor(d, mass) {
    this.d = d; this.mass = mass; const at = (this.at = Object.fromEntries(d.bones.map((b, i) => [b, i]))), H = (b) => d.head[at[b]], T = (b) => d.tail[at[b]]; this.nb = d.bones.length;
    this.homeOf = d.bones.map((b) => { const s = HOME.find(([r]) => r.test(b))[1], side = b.match(/\.[LR]$/); return SI[s] ?? SI[s + (side ? side[0] : '')]; });
    const ends = { pelvis: [H('root'), H('spine04')], belly: [H('spine04'), H('spine02')], chest: [H('spine02'), H('neck01')], head: [H('neck02'), T('head')] };
    for (const s of ['.L', '.R']) Object.assign(ends, { ['uarm' + s]: [H('upperarm01' + s), H('lowerarm01' + s)], ['farm' + s]: [H('lowerarm01' + s), H('wrist' + s)], ['hand' + s]: [H('wrist' + s), H('finger3-2' + s)], ['thigh' + s]: [H('upperleg01' + s), H('lowerleg01' + s)], ['shin' + s]: [H('lowerleg01' + s), H('foot' + s)], ['foot' + s]: [H('foot' + s), H('toes' + s)] });
    this.seg = SEG.map((name) => {
      const [base, side = ''] = name.split('.'), e = ends[name], m = SHARE[base] * mass, com = vmix(e[0], e[1], { head: 0.6, uarm: 0.45, farm: 0.44, thigh: 0.42, shin: 0.43, chest: 0.42 }[base] ?? 0.5), len = Math.max(vlen(vsub(e[1], e[0])), 0.12);
      if (base === 'pelvis') com[1] = e[0][1] + 0.01; if (base === 'foot') com[1] = 0.04;
      const r = { pelvis: 0.13, belly: 0.12, chest: 0.13, head: 0.085, uarm: 0.045, farm: 0.036, hand: 0.035, thigh: 0.072, shin: 0.05, foot: 0.045 }[base], axis = vunit(vsub(e[1], e[0])), I1 = m * r * r * 0.5, I2 = m * (r * r / 4 + (len * len) / 12);
      return { name, base, side: side === 'L' ? 1 : side === 'R' ? -1 : 0, m, com, a: e[0], b: e[1], axis, len, r, inertia: [I1, I2] };
    });
    this.joints = SEG.filter((n) => n !== 'pelvis').map((name) => {
      const [base, side] = name.split('.'), c = SI[name], p = SI[PARENT[base] + (side && !['uarm', 'thigh'].includes(base) ? '.' + side : '')], x = side === 'R' ? -1 : 1;
      const at_ = { belly: H('spine04'), chest: H('spine02'), head: vmix(H('neck02'), H('neck03'), 0.5) }[base] || ends[name][0];
      return { name, base, p, c, at: at_, x, ...this.limits(base, x, ends, name) };
    });
    this.jointOf = Object.fromEntries(this.joints.map((j) => [j.name, j]));
    this.fingers = []; for (const s of ['L', 'R']) { const k = vunit(vsub(H(`finger2-1.${s}`), H(`finger5-1.${s}`))), palm = vunit(vcross(vsub(H(`finger3-1.${s}`), H(`wrist.${s}`)), k)), inward = s === 'L' ? -1 : 1, n = palm[0] * inward > 0 ? palm : vmul(palm, -1); for (let f = 1; f < 6; f++) for (let j = 1; j < 4; j++) { const b = `finger${f}-${j}.${s}`, dir = vunit(vsub(T(b), H(b))); this.fingers.push({ b: at[b], f, j, s: s === 'L' ? 0 : 1, axis: f === 1 ? vunit(vadd(vcross(dir, n), vmul(k, 0.4))) : vunit(vcross(dir, n)) }); } }
    this.fit();
    this.Q = d.bones.map(() => [0, 0, 0, 1]); this.P = d.bones.map((_, i) => d.head[i].slice()); this.M = new Float32Array(this.nb * 12);
    this.face = { jaw: 0, gaze: [0, 0], verge: 0 }; this.grip = [0.22, 0.22]; this.toes = [0, 0]; this.tail = d.tail;
  }

  // Range of motion as a box around rest, per anatomical axis: [axis, low, high] in the parent's rest frame. Positive bends forward or outward.
  limits(base, x, ends, name) {
    const X = [-1, 0, 0], Y = [0, x, 0], Z = [0, 0, x], lim = (...a) => ({ axes: a.map(([v, l, h]) => ({ v, lo: l * D, hi: h * D })) });
    switch (base) {
      case 'belly': return { ...lim([[1, 0, 0], -12, 34], [[0, 1, 0], -18, 18], [[0, 0, 1], -16, 16]), k: 1300, tau: 420 };
      case 'chest': return { ...lim([[1, 0, 0], -14, 30], [[0, 1, 0], -28, 28], [[0, 0, 1], -20, 20]), k: 1100, tau: 380 };
      case 'head': return { ...lim([[1, 0, 0], -48, 42], [[0, 1, 0], -72, 72], [[0, 0, 1], -38, 38]), k: 150, tau: 70 };
      case 'uarm': { const d = ends[name], t = vunit(vsub(d[1], d[0])); return { ...lim([X, -55, 172], [vmul(t, x), -75, 65], [Z, -32, 158]), k: 190, tau: 110, cone: true }; }
      case 'farm': { const d = ends[name], t = vunit(vsub(d[1], d[0])), h = vunit(vcross(t, [0, 0, 1])); return { ...lim([h, 0, 142], [vcross(t, h), -4, 4], [t, -4, 4]), hinge: h, k: 130, tau: 80 }; }
      case 'hand': { const d = ends['farm' + name.slice(4)], t = vunit(vsub(d[1], d[0])), u = vunit(vcross(t, [0, 0, 1])); return { ...lim([vmul(t, x), -85, 60], [u, -22, 32], [vcross(t, u), -65, 68]), k: 22, tau: 16 }; }
      case 'thigh': return { ...lim([X, -28, 122], [Y, -38, 42], [Z, -28, 48]), k: 1400, tau: 420 };
      case 'shin': return { ...lim([[1, 0, 0], -2, 148], [[0, 1, 0], -5, 5], [[0, 0, 1], -4, 4]), hinge: [1, 0, 0], k: 1100, tau: 380 };
      case 'foot': return { ...lim([X, -48, 28], [[0, 1, 0], -12, 12], [[0, 0, 1], -16, 16]), k: 600, tau: 260 };
      default: return {};
    }
  }

  // Capsules for touching balls, water and other limbs, and contact points on the real skin; both measured from the mesh.
  fit() {
    const { d } = this, n = d.pos.length / 3; this.owner = new Uint8Array(n);
    for (let i = 0; i < n; i++) { const w = new Float32Array(SEG.length); for (let k = 0; k < 4; k++) w[this.homeOf[d.bone[i * 4 + k]]] += d.weight[i * 4 + k]; let b = 0; for (let k = 1; k < w.length; k++) if (w[k] > w[b]) b = k; this.owner[i] = b; }
    const p = (i) => [d.pos[i * 3], d.pos[i * 3 + 1], d.pos[i * 3 + 2]], list = SEG.map(() => []); for (let i = 0; i < n; i++) list[this.owner[i]].push(i);
    const cap = (s, a, b, q) => { const ab = vsub(b, a), l2 = vdot(ab, ab), r = list[s].map((i) => { const v = vsub(p(i), a), t = vdot(v, ab) / l2; return t < 0 || t > 1 ? 9 : vlen(vsub(v, vmul(ab, t))); }).filter((v) => v < 0.3).sort((x, y) => x - y); return { s, a, b, r: r[Math.floor(r.length * q)] || 0.05 }; };
    const at = this.at, H = (b) => d.head[at[b]], T = (b) => d.tail[at[b]], cs = [];
    { const l = vmix(H('upperleg01.L'), H('root'), 0.25), r = vmix(H('upperleg01.R'), H('root'), 0.25), up = [0, 0.035, 0.005]; cs.push(cap(0, vadd(l, up), vadd(r, up), 0.5)); }
    { const a = vadd(vmix(H('spine05'), H('spine04'), 0.6), [0.055, 0, 0.035]), b = vadd(vmix(H('spine05'), H('spine04'), 0.6), [-0.055, 0, 0.035]); cs.push(cap(1, a, b, 0.5)); }
    for (const [y, w] of [[0.22, 0.07], [0.62, 0.085]]) { const c = vadd(vmix(H('spine02'), H('neck01'), y), [0, 0, 0.045]); cs.push(cap(2, vadd(c, [w, 0, 0]), vadd(c, [-w, 0, 0]), 0.5)); }
    cs.push({ ...cap(3, H('neck01'), H('neck03'), 0.4) }); { const c = vmix(H('head'), T('head'), 0.52); cs.push({ s: 3, a: vadd(c, [0, -0.02, 0.055]), b: vadd(c, [0, 0.005, 0.0]), r: 0.083 }); }
    for (const s of ['L', 'R']) for (const [a, b, g, t, q] of [['upperarm01', 'lowerarm01', 'uarm', 1, 0.5], ['lowerarm01', 'wrist', 'farm', 0.95, 0.5], ['upperleg01', 'lowerleg01', 'thigh', 1, 0.5], ['lowerleg01', 'foot', 'shin', 0.95, 0.5]]) cs.push(cap(SI[`${g}.${s}`], vmix(H(`${a}.${s}`), H(`${b}.${s}`), g === 'thigh' ? 0.12 : 0.05), vmix(H(`${a}.${s}`), H(`${b}.${s}`), t), q));
    for (const s of ['L', 'R']) { cs.push({ s: SI[`hand.${s}`], a: vmix(H(`wrist.${s}`), H(`finger3-1.${s}`), 0.35), b: H(`finger3-2.${s}`), r: 0.03 }); cs.push({ s: SI[`foot.${s}`], a: vadd(H(`foot.${s}`), [0, -0.034, -0.01]), b: vadd(H(`toes.${s}`), [0, 0.002, -0.02]), r: 0.036 }); }
    this.capsules = cs;
    // farthest point sampling: a coarse shell of real skin points carries the weight on floors and beds
    const pick = [], far = new Float32Array(n).fill(1e9), take = (i) => { pick.push(i); const q = p(i); for (let k = 0; k < n; k++) { const e = (d.pos[k * 3] - q[0]) ** 2 + (d.pos[k * 3 + 1] - q[1]) ** 2 + (d.pos[k * 3 + 2] - q[2]) ** 2; if (e < far[k]) far[k] = e; } };
    const scale = SEG.map((s) => (/foot/.test(s) ? 2.6 : /hand/.test(s) ? 1.3 : /head/.test(s) ? 1.35 : 1)), finger = (i) => d.bones[d.bone[i * 4]].startsWith('finger') && !/^finger[23]-[13]/.test(d.bones[d.bone[i * 4]]);
    take(0); while (pick.length < 150) { let b = 0, v = -1; for (let i = 0; i < n; i++) { const e = far[i] * scale[this.owner[i]] ** 2; if (e > v && !finger(i)) { v = e; b = i; } } take(b); }
    // the hips rest on their back: make sure that points sit there
    for (const [s, x, dir] of [[0, 1, -1], [0, -1, -1], [0, 1, 1], [0, -1, 1], [1, 0, -1]]) { let b = -1, v = -9; for (let i = 0; i < n; i++) { if (this.owner[i] !== s) continue; const q = vsub(p(i), this.seg[s].com), e = q[2] * dir - Math.abs(q[0] - x * 0.075) * 0.35; if (e > v) { v = e; b = i; } } if (b >= 0) take(b); }
    this.contacts = pick.map((i) => ({ i, s: this.owner[i], r: vsub(p(i), this.seg[this.owner[i]].com) }));
  }

  // Segments -> bones. x: positions of the centres of mass, q: rotations.
  pose(x, q) {
    const { d, at, Q, P } = this, S = SI, B = (b, r) => { Q[at[b]] = r; }, head = d.head;
    const c = q[S.chest], h = q[S.head], a = q[S.belly], p = q[S.pelvis];
    B('root', p); B('spine05', qslerp(p, a, 0.4)); B('spine04', a); B('spine03', qslerp(a, c, 0.45)); B('spine02', qslerp(a, c, 0.85)); B('spine01', c);
    B('neck01', qslerp(c, h, 0.3)); B('neck02', qslerp(c, h, 0.58)); B('neck03', qslerp(c, h, 0.84)); B('head', h); B('jaw', qmul(h, qaxis([1, 0, 0], this.face.jaw)));
    const g = this.face.gaze; for (const s of ['L', 'R']) B(`eye.${s}`, qmul(h, qmul(qaxis([0, 1, 0], g[0] + (s === 'L' ? -1 : 1) * this.face.verge), qaxis([1, 0, 0], -g[1]))));
    for (const s of ['L', 'R']) {
      const x1 = s === 'L' ? 1 : -1, arm = q[S[`uarm.${s}`]], fore = q[S[`farm.${s}`]], hand = q[S[`hand.${s}`]], axA = this.seg[S[`uarm.${s}`]].axis, axF = this.seg[S[`farm.${s}`]].axis;
      const rel = qmul(qinv(c), arm), [sw, tw] = qtwist(rel, axA), dir = qrot(rel, axA), lift = smooth(-0.55, 0.95, dir[1]), fwd = Math.max(0, dir[2]) * 0.35;
      const clav = qmul(c, qmul(qaxis([0, 0, 1], x1 * lift * 0.42), qaxis([0, 1, 0], -x1 * fwd * 0.35)));      // the shoulder blade follows a raised arm
      B(`clavicle.${s}`, clav); B(`shoulder01.${s}`, qslerp(clav, qmul(c, sw), 0.18)); B(`upperarm01.${s}`, qmul(c, qmul(sw, qpart(tw, 0.45)))); B(`upperarm02.${s}`, arm);
      const tw2 = qtwist(qmul(qinv(fore), hand), axF)[1]; B(`lowerarm01.${s}`, qmul(fore, qpart(tw2, 0.22))); B(`lowerarm02.${s}`, qmul(fore, qpart(tw2, 0.68))); B(`wrist.${s}`, hand);
      const thigh = q[S[`thigh.${s}`]], shin = q[S[`shin.${s}`]], foot = q[S[`foot.${s}`]], axT = this.seg[S[`thigh.${s}`]].axis, [hs, ht] = qtwist(qmul(qinv(p), thigh), axT);
      B(`upperleg01.${s}`, qmul(p, qmul(qslerp([0, 0, 0, 1], hs, 0.94), qpart(ht, 0.5)))); B(`upperleg02.${s}`, thigh); B(`lowerleg01.${s}`, shin); B(`lowerleg02.${s}`, qslerp(shin, foot, 0.06)); B(`foot.${s}`, foot); B(`toes.${s}`, qmul(foot, qaxis([1, 0, 0], -this.toes[s === 'L' ? 0 : 1])));
    }
    for (const f of this.fingers) {
      const c1 = this.grip[f.s], wave = 0.06 * (f.f - 3), bend = f.f === 1 ? (f.j === 1 ? c1 * 0.35 : c1 * 0.75) : (f.j === 1 ? 0.10 + c1 * 1.45 : f.j === 2 ? 0.14 + c1 * 1.65 : 0.08 + c1 * 1.0) * (1 + wave);
      Q[f.b] = qmul(Q[d.parent[f.b]], qaxis(f.axis, bend));
    }
    P[0] = vadd(x[0], qrot(q[0], vsub(head[0], this.seg[0].com)));
    for (let i = 1; i < this.nb; i++) { const k = d.parent[i]; P[i] = vadd(P[k], qrot(Q[k], vsub(head[i], head[k]))); }
    // legs end exactly where the physics put them
    for (let i = 0, o = 0; i < this.nb; i++, o += 12) {
      const [x_, y, z, w] = Q[i], M = this.M, v = head[i], t = P[i];
      const m = [1 - 2 * (y * y + z * z), 2 * (x_ * y - z * w), 2 * (x_ * z + y * w), 2 * (x_ * y + z * w), 1 - 2 * (x_ * x_ + z * z), 2 * (y * z - x_ * w), 2 * (x_ * z - y * w), 2 * (y * z + x_ * w), 1 - 2 * (x_ * x_ + y * y)];
      for (let r = 0; r < 3; r++) { M[o + r * 4] = m[r * 3]; M[o + r * 4 + 1] = m[r * 3 + 1]; M[o + r * 4 + 2] = m[r * 3 + 2]; M[o + r * 4 + 3] = t[r] - (m[r * 3] * v[0] + m[r * 3 + 1] * v[1] + m[r * 3 + 2] * v[2]); }
    }
    return this.M;
  }
}
