// A cake in the oven. The batter in the tin is a grid of rings and layers: heat comes in from the air and through the tin,
// water evaporates, baking powder and trapped air push the crumb up, starch and egg set it, and dry hot surfaces brown.
import { addFood, defineFood } from './kinds.js';
import { liquidById, paintOf } from './liquids.js';
import { linearToHex, hexToLinear } from '../math.js';
import { axis, qmul, vadd, vsub, vmul } from '../body/quat.js';
import { shapeOf } from './vessels.js';

const { exp, max, min, PI, sqrt, abs, sin, cos, round, hypot, pow, atan2 } = Math, clamp = (x, a, b) => min(b, max(a, x)), mix = (a, b, t) => a + (b - a) * t;
const NR = 9, NZ = 12, STEAM = 2.26e6;

export const RECIPE = { flour: 200, sugar: 200, butter: 200, eggs: 4, milk: 30, powder: 8, cocoa: 0 };
export const CAKES = [
  { id: 'sponge', name: 'Victoria sponge', recipe: { ...RECIPE }, temp: 175 },
  { id: 'chocolate', name: 'Chocolate cake', recipe: { ...RECIPE, flour: 160, cocoa: 45, milk: 60, sugar: 220 }, temp: 175 },
  { id: 'pound', name: 'Dense pound cake', recipe: { ...RECIPE, flour: 240, powder: 2, milk: 20 }, temp: 165 },
  { id: 'genoise', name: 'Light génoise', recipe: { flour: 150, sugar: 150, butter: 45, eggs: 6, milk: 0, powder: 4, cocoa: 0 }, temp: 180 },
];
export const ICINGS = { none: null, vanilla: '#f7eed8', chocolate: '#4a2616', strawberry: '#eea6ae', lemon: '#f6e69a' };

// What the amounts add up to: grams, volume, water, and how the batter behaves.
export function batterOf(q) {
  const egg = q.eggs * 50, mass = q.flour + q.sugar + q.butter + egg + q.milk + q.powder + q.cocoa || 1, water = q.flour * 0.13 + q.butter * 0.16 + egg * 0.75 + q.milk * 0.88, fat = q.butter * 0.82 + egg * 0.1 + q.cocoa * 0.15;
  const structure = (q.flour * 0.9 + egg * 0.5 + q.cocoa * 0.5) / mass, sweet = q.sugar / (water + 1), air = 0.10 + 0.45 * min(egg / mass, 0.5) + 0.12 * min(q.butter / mass, 0.3);
  const dens = 1.18 - 0.55 * air, wet = water / mass, thick = clamp(pow((q.flour + q.cocoa * 1.4) / (water + fat * 0.6 + 1), 2.2) * 9, 0.05, 60), dark = q.cocoa / mass;
  return { mass, ml: mass / dens, water: wet, fat: fat / mass, structure, sweet, air, dens, thick, dark, gas: (q.powder / mass) * 100, sugar: q.sugar / mass };
}
const blendHex = (a, b, t) => { const p = hexToLinear(a), q = hexToLinear(b); return linearToHex(p.map((v, i) => mix(v, q[i], t))); };

export class Bake {
  constructor(recipe, R = 0.095) { this.b = batterOf(recipe); this.R = R; this.reset(); }
  reset() {
    const { b, R } = this; this.h0 = (b.ml * 1e-6) / (PI * R * R); this.t = 0; const n = NR * NZ, f = (v) => new Float64Array(n).fill(v), e = (k, v) => new Float64Array(k).fill(v);
    this.T = f(21); this.W = f(b.water); this.S = f(0); this.G = f(0); this.phi = f(1); this.dz0 = this.h0 / NZ;
    this.top = { T: e(NR, 21), w: e(NR, 1), b: e(NR, 0) }; this.bot = { T: e(NR, 21), w: e(NR, 1), b: e(NR, 0) }; this.side = { T: e(NZ, 21), w: e(NZ, 1), b: e(NZ, 0) }; this.crack = 0; this.peak = 1; this.fell = 0;
  }
  // `air`: temperature around the tin; `h`: how fast it hands over heat; dt in seconds.
  step(dt, air, still = false) {
    const { b, T, W, S, G, phi, R } = this, dr = R / NR, k0 = 0.32, cp = 2700, H = still ? 9 : 17, sigma = 5.67e-8, dT = new Float64Array(NR * NZ), at = (i, j) => i * NZ + j; this.t += dt;
    const rho = (c) => (b.dens * 1000) / phi[c], k = (c) => (k0 / pow(phi[c], 0.55)) * (0.35 + 0.65 * min(1, W[c] / b.water)) + (T[c] > 60 ? 0.12 * min(1, (T[c] - 60) / 35) * min(1, W[c] / b.water) : 0);      // steam moving through the pores carries heat as well
    const skin = (s, i, c, d, hc, open) => {      // the surface: heat in, water out; what is dry gets hotter than boiling, and browns
      const g = k(c) / d, ps = exp(12.05 - 4060 / (s.T[i] + 235)) * 0.0099 * 101.3, ev = open * 1.5e-4 * s.w[i] * max(0, ps - 1.2) * (still ? 0.3 : 1), rad = still ? 5 : 4 * sigma * 0.85 * pow((air + s.T[i]) / 2 + 273, 3), h = hc + rad, want = (h * air + g * T[c] - ev * STEAM * 0.42) / (h + g); s.T[i] += (want - s.T[i]) * min(1, dt / 12);
      s.w[i] = clamp(s.w[i] + dt * (-ev / 1.1 - max(0, s.T[i] - 98) * 2.0e-5 * (1 + open) + 0.0011 * (W[c] / b.water) * (1 - s.w[i]) * (s.T[i] < 104 ? 1 : 0.25)), 0, 1);
      const sweet = 0.75 + 1.1 * min(b.sugar, 0.35); s.b[i] += dt * 6.3e-4 * sweet * exp((s.T[i] - 145) / 21) * (1 - 0.8 * s.w[i]); return g * (s.T[i] - T[c]);
    };
    for (let i = 0; i < NR; i++) {
      const r0 = i * dr, r1 = r0 + dr, A = PI * (r1 * r1 - r0 * r0); let up = 0; for (let j = 0; j < NZ; j++) up += phi[at(i, j)] * this.dz0;
      for (let j = 0; j < NZ; j++) {
        const c = at(i, j), d = phi[c] * this.dz0, m = b.dens * 1000 * A * this.dz0; let q = 0;
        if (j === 0) q += skin(this.bot, i, c, d / 2, H * 1.5, 0.12) * A; else { const e = at(i, j - 1), d2 = (d + phi[e] * this.dz0) / 2; q += ((k(c) + k(e)) / 2 / d2) * (T[e] - T[c]) * A; }
        if (j === NZ - 1) q += skin(this.top, i, c, d / 2, H, 1) * A; else { const e = at(i, j + 1), d2 = (d + phi[e] * this.dz0) / 2; q += ((k(c) + k(e)) / 2 / d2) * (T[e] - T[c]) * A; }
        if (i > 0) { const e = at(i - 1, j); q += ((k(c) + k(e)) / 2 / dr) * (T[e] - T[c]) * 2 * PI * r0 * d; }
        if (i < NR - 1) { const e = at(i + 1, j); q += ((k(c) + k(e)) / 2 / dr) * (T[e] - T[c]) * 2 * PI * r1 * d; } else q += skin(this.side, j, c, dr / 2, H * 1.2, 0.12) * 2 * PI * R * d;
        dT[c] = (q * dt) / (m * cp);
      }
    }
    const setAt = 78 + 9 * clamp(b.sweet / 1.4, 0, 1.6), weak = clamp((0.30 - b.structure) / 0.12, 0, 1);
    for (let c = 0; c < NR * NZ; c++) {
      let t = T[c] + dT[c]; const boil = 100 + 12 * max(0, 0.12 - W[c]) * 8; if (t > boil && W[c] > 0.02) { const dw = min(W[c] - 0.02, ((t - boil) * cp) / STEAM); W[c] -= dw; t -= (dw * STEAM) / cp; } else if (t > 80) W[c] = max(0.02, W[c] - dt * 1.2e-6 * (t - 80)); T[c] = t;
      S[c] += (1 - S[c]) * (1 - exp(-dt * 0.0045 * exp((t - setAt) / 5.5))) * (W[c] > 0.05 ? 1 : 0.4);
      const work = exp((min(t, 95) - 62) / 14) * 0.0021; G[c] += (1 - G[c]) * (1 - exp(-dt * work));
      // bubbles: gas from the powder, air that expands, and steam; the skin around them tears when it is stretched too far
      const hot = max(0, (t - 21) / 294), steam = 0.55 * exp((min(t, 100) - 100) / 13), hold = 1.35 + 2.9 * b.structure + 0.6 * b.air, gas = b.gas * 1.35 * G[c] * (1 + hot), want = 1 + (1.04 - 0.24 * clamp((air - 110) / 70, 0.2, 1.7) * pow(((c / NZ | 0) + 0.5) / NR, 2.5)) * (b.air * 0.9 * (hot + steam * 1.4) + gas * (0.55 + 0.45 * steam)) * (1 - 0.35 * weak), over = max(0, want - hold), soft = pow(1 - S[c], 1.5);
      const goal = max(1.02, min(want, hold) - over * 0.9); const sp = goal > phi[c] ? 0.014 * exp((min(t, 90) - 60) / 40) : 0.0035 * (t < 60 ? 1.6 : 1); phi[c] += (max(0.96, goal) - phi[c]) * min(1, dt * sp) * soft; if (over > 0) this.fell = max(this.fell, over * soft);
      if (S[c] < 0.6 && dT[c] < 0) { G[c] *= 1 - dt * 0.0012 * (1 - S[c]); if (phi[c] > goal + 0.08) this.fell = max(this.fell, 0.3); }      // taken out too soon, the bubbles give up
    }
    // batter that has not set levels out sideways
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NR - 1; i++) { const a = at(i, j), e = at(i + 1, j), s = 0.0005 * dt * pow((1 - S[a]) * (1 - S[e]), 2), f = (phi[a] - phi[e]) * min(0.2, s), ra = 2 * i + 1, re = 2 * i + 3; phi[a] -= (f * re) / (ra + re); phi[e] += (f * ra) / (ra + re); }
    // a crust that has set over a middle that still rises tears open
    const mid = S[at(0, NZ >> 1)], crust = S[at(1, NZ - 1)]; if (crust > 0.8 && mid < 0.4 && this.top.b[1] > 0.15) this.crack = min(1, this.crack + dt * 0.0035); this.peak = max(this.peak, this.rise);
  }
  column(i) { let h = 0; for (let j = 0; j < NZ; j++) h += this.phi[i * NZ + j] * this.dz0; return h; }
  get rise() { let v = 0; for (let i = 0; i < NR; i++) v += this.column(i) * (2 * i + 1); return v / (NR * NR) / this.h0; }
  heights() { return Array.from({ length: NR }, (_, i) => this.column(i)); }
  get core() { let t = 1e9; for (let j = 2; j < NZ - 1; j++) t = min(t, this.T[j]); return t; }
  get done() { let s = 0, n = 0; for (let i = 0; i < 4; i++) for (let j = 3; j < NZ - 2; j++) { s += this.S[i * NZ + j]; n++; } return s / n; }
  get brown() { let s = 0, n = 0; for (let i = 0; i < NR; i++) { s += this.top.b[i] * (2 * i + 1); n += 2 * i + 1; } return s / n; }
  get dry() { let s = 0; for (const w of this.W) s += w; return 1 - s / this.W.length / this.b.water; }
  // Radius of the part in the middle that is still batter.
  get raw() { let r = 0; for (let i = 0; i < NR; i++) if (this.S[i * NZ + (NZ >> 1)] < 0.55) r = ((i + 1) / NR) * this.R; return r; }
  verdict() {
    const b = this.brown, d = this.done, q = this.b, out = []; if (this.t < 30) return 'Batter, ready for the oven'; const rise = this.rise;
    if (d < 0.35) out.push('still liquid inside'); else if (d < 0.8) out.push('raw in the middle'); else if (this.dry > 0.5) out.push('dry'); else out.push('baked through');
    if (b < 0.18) out.push('pale'); else if (b < 0.42) out.push('lightly golden'); else if (b < 0.85) out.push('golden brown'); else if (b < 1.3) out.push('very dark'); else out.push('burnt on top');
    if (this.crack > 0.5) out.push('cracked'); if (d > 0.8 && rise < 1.35) out.push('dense'); if (d > 0.5 && (this.fell > 0.25 || this.peak - rise > 0.3)) out.push('sunken'); else if (rise > 2.1) out.push('light and airy'); if (q.structure < 0.2) out.push('falls apart easily'); if (q.sugar < 0.08) out.push('not sweet'); return out.join(', ');
  }
}

// The shape of the cake as a closed turned mesh, and its distance field. y = 0 is halfway up.
export function cakeShape(R, heights, ice = 0, rough = 0.0006) {
  const n = heights.length, hs = (r) => { const u = clamp((r / R) * n - 0.5, 0, n - 1), a = min(n - 2, u | 0), t = u - a, q = t * t * (3 - 2 * t); return mix(heights[a], heights[a + 1], q); }, mean = heights.reduce((s, h, i) => s + h * (2 * i + 1), 0) / (n * n), base = -mean / 2;
  const wob = (a, r) => rough * (sin(a * 3 + r * 90) * 0.6 + sin(a * 7 + 2 + r * 210) * 0.4) * min(1, r * 60), Q = R + ice, wall = 0.0025 + ice * 0.6, up = (r, a) => base + hs(min(r, R)) + ice + wob(a, r) * (ice ? 0.3 : 1);
  const line = []; for (let i = 0; i <= 26; i++) line.push([(i / 26) * (Q - wall), null, 0]); const round_ = 6; for (let i = 1; i <= round_; i++) { const t = (i / round_) * (PI / 2); line.push([Q - wall + sin(t) * wall, null, wall * (1 - cos(t))]); }
  for (let i = 1; i < 9; i++) line.push([Q, i / 9, 0]); line.push([Q, 1, 0.0015]); line.push([Q - 0.0015, 1, 0]); for (let i = 6; i >= 0; i--) line.push([((Q - 0.0015) * i) / 6.5, 1, 0]);
  const seg = 72, pos = [], tri = [], top = 26 + round_, edge = (a) => up(Q, a) - wall;
  const put = (k, s) => { const a = (s / seg) * 2 * PI, [r, v, d] = line[k]; const y = v === null ? up(min(r, Q), a) - d : v === 1 ? base + d : mix(edge(a), base + 0.0015, v); pos.push(r * cos(a), y, r * sin(a)); };
  pos.push(0, up(0, 0), 0); for (let k = 1; k < line.length - 1; k++) for (let s = 0; s < seg; s++) put(k, s); pos.push(0, base, 0); const last = pos.length / 3 - 1, id = (k, s) => 1 + (k - 1) * seg + (s % seg);
  for (let s = 0; s < seg; s++) { tri.push(0, id(1, s + 1), id(1, s)); for (let k = 1; k < line.length - 2; k++) tri.push(id(k, s), id(k, s + 1), id(k + 1, s), id(k, s + 1), id(k + 1, s + 1), id(k + 1, s)); tri.push(id(line.length - 2, s), id(line.length - 2, s + 1), last); }
  const nrm = new Float32Array(pos.length); for (let i = 0; i < tri.length; i += 3) { const [a, b, c] = [tri[i] * 3, tri[i + 1] * 3, tri[i + 2] * 3], u = [0, 1, 2].map((e) => pos[b + e] - pos[a + e]), w = [0, 1, 2].map((e) => pos[c + e] - pos[a + e]), g = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; for (const v of [a, b, c]) for (let e = 0; e < 3; e++) nrm[v + e] += g[e]; }
  for (let i = 0; i < nrm.length; i += 3) { const l = hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1; nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l; }
  const H = max(...heights) + ice + 0.002, f = (x, y, z) => { const r = hypot(x, z), a = atan2(z, x), dr = r - Q, dy = y - up(min(r, Q), a), k = 0.003, e = max(dr, dy), h = max(k - abs(dr - dy), 0) / k; return max(e + h * h * k * 0.25, base - y); };
  return { f, mesh: { pos: new Float32Array(pos), nrm, tri: Uint32Array.from(tri), tag: new Int16Array(tri.length / 3).fill(-1), deco: null }, box: [[-Q - 0.002, base - 0.002, -Q - 0.002], [Q + 0.002, base + H + 0.002, Q + 0.002]], R: Q, base, H };
}

export class Oven {
  constructor(kitchen, def) {
    this.k = kitchen; this.def = def; this.tin = kitchen.vessels[def.vessel ?? 0]; this.plate = def.plate; this.recipe = { ...RECIPE, ...def.recipe }; this.set = def.temp ?? 175; this.want = def.minutes ?? 45; this.pace = def.pace ?? 60; this.icing = 'none'; this.serial = 0; this.warm = 0; this.home = this.tin.pos.slice(); this.rods = kitchen.sim.colliders.filter((c) => c.element); this.fill();
    if (def.baked) this.instant(def);
  }
  get kitchenPiece() { return this.piece && this.k.pieces[this.piece.slot] === this.piece ? this.piece : null; }
  // Batter from the amounts, straight into the tin.
  fill(q) {
    this.trip = null; this.k.put(this.tin, this.home.slice()); this.k.jump(this.tin); if (q) this.recipe = { ...this.recipe, ...q }; for (const p of this.k.pieces) if (p?.cake) this.k.remove(p.slot); this.piece = null; this.icing = 'none'; this.phase = 'batter'; this.age = 0; this.move = null; this.bake = new Bake(this.recipe, this.inner());
    const { b } = this.bake, s = shapeOf(this.tin.vessel), l = b.dark > 0.01 ? 'chocobatter' : 'batter', paint = paintOf(liquidById('batter')), dark = paintOf(liquidById('chocobatter')), t = clamp(b.dark / 0.05, 0, 1); for (let i = 0; i < 4; i++) paint[i] = mix(paint[i], dark[i], t); paint[4] = Math.log(b.thick); paint[5] = b.dens;
    const x = this.k.x; x.vesselEmpty(this.tin.slot); this.k.paint(4, paint); let top = 0; for (let k_ = 0, v = 0; k_ < 63 && v < this.bake.b.ml; k_++) { v += PI * ((s.inner[k_] + s.inner[k_ + 1]) / 2) ** 2 * ((s.rim - s.bottom) / 63) * 1e6; top = (k_ + 1) / 63; } x.waterFillVessel(this.tin.slot, 0, top); x.waterRelax(10); this.liquid = l; this.k.x.foodWake();
  }
  inner() { return shapeOf(this.tin.vessel).inner[20] - 0.0006; }
  bakeIt({ on = true, temp, minutes, pace } = {}) { if (temp) this.set = temp; if (minutes) this.want = minutes; if (pace) this.pace = pace; if (this.move || this.trip) return; if (on && (this.phase === 'batter' || this.phase === 'out')) { if (this.phase === 'batter') this.shape(true); else if (this.bake.t / 60 >= this.want - 0.5) this.want = this.bake.t / 60 + 5; this.phase = 'oven'; this.travel(this.def.rack); } else if (!on && this.phase === 'oven') this.leave(); }
  // The tin is carried, with the cake in it: up, across, down.
  travel(to) { if (to) { const p = this.kitchenPiece, from = this.tin.pos.slice(); this.trip = { from, to: to.slice(), t: 0, ride: p && [0, 1, 2].map((a) => this.k.at(p.slot)[a] - from[a]) }; } }
  leave() { this.phase = 'out'; this.travel(this.def.rack && this.home); }
  carry(dt) {
    const q = this.trip, p = this.kitchenPiece, k = this.k; if (!q) return; q.t = min(1, q.t + dt / 1.7); const s = (a, b) => { const t = clamp((q.t - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }, high = max(q.from[1], q.to[1]) + 0.012, x = s(0, 0.42), z = s(0.3, 1), into = q.to[2] < q.from[2], e = into ? [x, z] : [s(0.58, 1), s(0, 0.7)], y = q.t < 0.5 ? mix(q.from[1], high, s(0, 0.35)) : mix(high, q.to[1], s(0.8, 1));
    const at = [mix(q.from[0], q.to[0], e[0]), y, mix(q.from[2], q.to[2], e[1])]; k.put(this.tin, at); if (p && q.ride && !p.stuck) { const o = p.slot * 32; k.B.set(at.map((v, a) => v + q.ride[a]), o + 2); k.B.fill(0, o + 9, o + 15); k.x.foodWake(); } if (q.t >= 1) this.trip = null;
  }
  instant({ temp = this.set, minutes = this.want } = {}) { this.set = temp; for (let t = 0; t < minutes * 60; t += 5) this.bake.step(5, temp); for (let t = 0; t < 3000; t += 5) this.bake.step(5, 21, true); this.phase = 'out'; this.shape(true); if (this.def.served) this.turnOut(true); if (this.def.icing) this.ice(this.def.icing); }

  // The food made of what the oven has done so far.
  food() {
    const { bake: B, icing } = this, { b } = B, d = clamp(b.dark / 0.05, 0, 1), br = clamp(B.brown / 1.0, 0, 1.6), tone = (a, c) => blendHex(a, c, d), toast = (light, dark, black) => (br < 1 ? blendHex(light, dark, clamp(br, 0, 1)) : blendHex(dark, black, clamp((br - 1) / 0.6, 0, 1)));
    const col = [toast(tone('#f0cf8a', '#5a3018'), tone('#8a4312', '#2c1408'), '#120a06'), toast(tone('#f3d79a', '#623620'), tone('#a8601f', '#341a0c'), '#1a0e08'), tone('#c98a42', '#40200f'), tone('#f3d483', '#4c2614'), tone('#fae7b2', '#6a3a22'), tone('#eccd86', '#4a2414'), ICINGS[icing] || '#f7eed8', '#7a4a20'];
    const s = cakeShape(B.R, B.heights(), icing === 'none' ? 0 : 0.0045), air = clamp((B.rise - 1) / 1.2, 0, 1), done = B.done, id = `cake${++this.serial}`, pulpCol = tone('#d9b26a', '#4a2614');
    return addFood({ ...defineFood(id, 'Cake', 'Bakery', { f: s.f, box: s.box, R: s.R }, 'cake', col, [0.0012 + 0.0022 * min(1, B.brown), clamp(br, 0, 1), done < 0.8 ? 1 : 0, icing === 'none' ? 0 : 0.0045, 0.0009 + 0.0016 * air, B.crack, max(B.raw, done < 0.8 ? 0.03 : 0)], { d: (b.dens * 1000) / B.rise * (1 - 0.1 * B.dry), E: 2.2e4, S: 7e3, y: 0.35, mu: 0.55, b: 0.02 }, { juice: 0, smash: 'mush', puree: { col: pulpCol, visc: 2.5, S: 1.6, foam: 0.1, dens: 0.8 } }), make: () => s, base: s.base, snug: true });
  }
  shape(first) {      // puts the present cake in place of the last one
    const { k, tin } = this, old = this.kitchenPiece, food = this.food(); let at = first && !old ? [tin.pos[0], tin.pos[1] + shapeOf(tin.vessel).bottom + 0.0004, tin.pos[2]] : null; if (first && !old) k.x.vesselEmpty(tin.slot);
    const home = old ? k.IN[old.slot] : tin.slot + 1;      // it stays in the tin that it rises in
    if (old) { const s = k.state(old.slot), c = old.c; at = [s.pos[0] - c[0], s.pos[1] - c[1] + (old.food.base ?? 0), s.pos[2] - c[2]]; k.remove(old.slot); }
    const p = k.add(food.id, [at[0], at[1] - food.base, at[2]]); if (p) { k.IN[p.slot] = p.home = home; if (home && (!old || old.stuck)) { const c = p.c; p.stuck = [c[0], shapeOf(tin.vessel).bottom + 0.0004 - food.base + c[1], c[2]]; k.x.pieceGlue(p.slot, tin.slot, ...p.stuck); }      // baked onto its tin until somebody turns it out
      p.cake = true; p.S = 0; this.piece = p; } this.shown = this.bake.heights(); this.look = this.bake.brown;
  }
  ice(id = 'vanilla') { if (!this.kitchenPiece || this.phase === 'oven') return; this.icing = id; const whole = this.kitchenPiece; if (whole.gen === 0) this.shape(false); }
  // Out of the tin and onto the plate, carried by the hand.
  turnOut(now) { const p = this.kitchenPiece; if (!p || this.phase === 'oven' || this.phase === 'served' || !this.plate || this.trip) return; const s = this.k.state(p.slot), c = p.c, to = [this.plate[0], this.plate[1] - (p.food.base ?? 0) + c[1] + 0.0008, this.plate[2]]; if (now) { this.k.IN[p.slot] = p.home = 0; p.stuck = null; this.k.x.pieceGlue(p.slot, -1, 0, 0, 0); this.k.B.set(to, p.slot * 32 + 2); this.k.x.foodWake(); this.phase = 'served'; return; } this.k.IN[p.slot] = p.home = 0; p.stuck = null; this.k.x.pieceGlue(p.slot, -1, 0, 0, 0); this.move = { from: s.pos, to, t: 0 }; }
  step(dt) {
    const p = this.kitchenPiece, m = this.move;
    if (m && p) { m.t = min(1, m.t + dt / 2.4); const e = m.t * m.t * (3 - 2 * m.t), hop = 0.16 * pow(sin(PI * min(1, m.t * 1.0)), 0.7), q = [0, 1, 2].map((a) => mix(m.from[a], m.to[a], a === 1 ? e : clamp((m.t - 0.22) / 0.56, 0, 1) ** 2 * (3 - 2 * clamp((m.t - 0.22) / 0.56, 0, 1))) + (a === 1 ? hop : 0)), o = p.slot * 32; this.k.B.set(q, o + 2); this.k.B.set([0, 0, 0, 1], o + 5); this.k.B.fill(0, o + 9, o + 15); this.k.x.foodWake(); if (m.t >= 1) { this.move = null; this.phase = 'served'; } return; }
    this.carry(dt); const lit = this.phase === 'oven' ? 1 : 0, was = this.warm; this.warm += (lit - this.warm) * min(1, dt * (lit ? 1.4 : 0.8)); if (abs(this.warm - (this.lit ?? -1)) > 0.02 || (this.warm < 0.01 && was >= 0.01)) { this.lit = this.warm; const w = this.warm ** 2; for (const c of this.rods) c.tint = [0.02 + 3.4 * w, 0.018 + 0.62 * w, 0.017 + 0.07 * w]; if (this.rods.length) this.k.sim.collidersDirty = true; }
    if (this.trip) return; if (this.phase !== 'oven' && !(this.phase === 'out' && this.bake.core > 30)) return;
    const hot = this.phase === 'oven', sec = dt * this.pace; for (let t = 0; t < sec; t += 6) this.bake.step(min(6, sec - t), hot ? this.set : 21, !hot);
    if (hot && this.bake.t / 60 >= this.want) this.leave();
    if (p && p.gen === 0) { this.age += dt; const h = this.bake.heights(), far = max(...h.map((v, i) => abs(v - (this.shown?.[i] ?? 0)))); if (this.age > 0.25 && (far > 0.0005 || abs(this.bake.brown - (this.look ?? 0)) > 0.02)) { this.age = 0; this.shape(false); } }
  }
  info() { const B = this.bake; return { phase: this.move || this.trip ? 'moving' : this.phase, hot: this.phase === 'oven', minutes: B.t / 60, want: this.want, set: this.set, core: B.core, top: B.top.T[2], rise: B.rise, done: B.done, brown: B.brown, dry: B.dry, height: max(...B.heights()) * 1000, verdict: B.verdict(), recipe: this.recipe, icing: this.icing, grams: B.b.mass, ml: B.b.ml }; }
}
