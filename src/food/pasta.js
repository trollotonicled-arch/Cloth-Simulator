// Spaghetti on the table: how the strands are laid out, the fork that winds them up, and what the page needs to draw them.
import { axis, qmul, qrot, qinv, vadd, vsub, vmul, clamp } from '../body/quat.js';

const MAXN = 4096, LINK = 0.008, TINE = 6;
const { random, sin, cos, min, max, hypot, PI, floor, round, sqrt } = Math;

// Nodes of the fork in its own frame: the tips point down, y = 0 is where they end.
export const FORK = { tines: [-1.5, -0.5, 0.5, 1.5].map((k) => k * 0.005), radius: 0.00115, length: 0.044 };
const TINES = FORK.tines.flatMap((x) => Array.from({ length: TINE + 1 }, (_, i) => { const y = (i / TINE) * FORK.length; return [x * (1 - 0.12 * (y / FORK.length) ** 3), y, 0.006 * (1 - y / FORK.length) ** 2 - 0.001]; }));

export class Pasta {
  constructor(kitchen) {
    const x = (this.x = kitchen.x), m = x.memory.buffer, f = (p, n) => new Float32Array(m, p, n); this.k = kitchen;
    this.P = f(x.ptrNP(), MAXN * 3); this.L = f(x.ptrNLK(), MAXN); this.R = f(x.ptrNRD(), MAXN); this.C = f(x.ptrNC(), MAXN * 8); this.K = f(x.ptrNK(), MAXN * 3); this.V = f(x.ptrNV(), MAXN * 3); this.SET = f(x.ptrNSET(), 8); this.G = new Int16Array(m, x.ptrNG(), 256); this.GO = f(x.ptrNGO(), 256 * 3); this.reset();
  }
  reset() { this.x.pastaReset(); this.n = 0; this.kin = 0; this.fork = null; this.snaps = 0; this.strands = 0; this.cooked = 0; this.def = null; }
  get on() { return this.n > 0; }

  // def: { form: 'nest' | 'dry' | 'pot', count, at: [x, y, z], r, cooked, length }
  setup(def) {
    this.def = def; const { count = 60, form = 'nest', at = [0, 0, 0], r = 0.075, length = 0.256 } = def, per = min(floor((MAXN - 64) / count), round(length / LINK) + 1), cooked = def.cooked ?? (form === 'nest' ? 1 : 0); this.SET.set([def.pace ?? 30, 1, LINK, 0.0009, 0.00135, def.grip ?? 1, 1, 3e-9]);
    this.kin = def.fork === false ? 0 : TINES.length; let n = this.kin; for (let i = 0; i < this.kin; i++) { this.L[i] = i % (TINE + 1) === TINE ? 0 : FORK.length / TINE; { const y = (i % (TINE + 1)) / TINE; this.R[i] = 0.00055 + (FORK.radius - 0.00055) * min(1, y * 3); } this.P.set([0, -9, 0], i * 3); }
    for (let s = 0; s < count; s++) {
      const path = this.path(form, s, count, at, r, per); if (path.length < 4) continue;
      for (let i = 0; i < path.length; i++, n++) { this.P.set(path[i], n * 3); this.L[n] = i < path.length - 1 ? LINK : 0; this.C[n * 8] = cooked; this.C[n * 8 + 1] = def.temp ?? 20; }
    }
    this.n = n; this.strands = count; this.x.pastaSet(n, this.kin); if (this.kin) this.fork = { at: [0, -9, 0], turn: 0, spin: 0, lean: 0.1, want: 'away', y: 0.3, quat: [0, 0, 0, 1] };
  }
  path(form, s, count, at, r, per) {
    const out = [], u = (s + 0.5) / count;
    if (form === 'dry') {      // a bundle, side by side in layers
      const row = max(4, round(sqrt(count * 3))), c = s % row, l = floor(s / row), a = (random() - 0.5) * 0.025; for (let i = 0; i < per; i++) { const t = (i - (per - 1) / 2) * LINK; out.push([at[0] + t * cos(a), at[1] + 0.0012 + l * 0.0019, at[2] + (c - row / 2 + (l % 2) * 0.5) * 0.0021 + t * sin(a)]); } return out;
    }
    if (form === 'pot') {      // standing in the pot, fanned out against its rim
      const a = s * 2.39996, k = sqrt(u), foot = [cos(a) * r * 0.6 * k, 0.0012, sin(a) * r * 0.6 * k], top = [cos(a + 0.5) * r * (0.55 + 0.42 * k), 1, sin(a + 0.5) * r * (0.55 + 0.42 * k)], len = (per - 1) * LINK, h = Math.sqrt(max(0.01, len * len - (top[0] - foot[0]) ** 2 - (top[2] - foot[2]) ** 2)); top[1] = foot[1] + h;
      for (let i = 0; i < per; i++) { const t = i / (per - 1); out.push([0, 1, 2].map((c) => at[c] + foot[c] + (top[c] - foot[c]) * t)); } return out;
    }
    // a nest: loose loops of changing size, laid over each other
    let a = random() * 2 * PI, q = r * sqrt(0.02 + 0.6 * random()), h = 0.004 + 0.055 * u, p = [cos(a) * q, 0, sin(a) * q], d = a + PI / 2 * (random() < 0.5 ? 1 : -1), bend = 0;
    for (let i = 0; i < per; i++) { out.push([at[0] + p[0], at[1] + h + 0.01 * sin(i * 0.4 + s), at[2] + p[2]]); bend += (random() - 0.5) * 0.5; bend *= 0.9; const e = hypot(p[0], p[2]), home = Math.atan2(-p[2], -p[0]); let t = home - d; t = Math.atan2(sin(t), cos(t)); d += bend * 0.35 + t * clamp((e / r - 0.25) * 0.6, 0.04, 0.8); p = [p[0] + cos(d) * LINK, 0, p[2] + sin(d) * LINK]; }
    return out;
  }

  // Cuts every strand that the blade crosses. The plane holds the eye and the drawn line from a to b.
  slice(eye, nr, off, a, end, u) {
    let cut = 0; const { P, L } = this, dot = (v, w) => v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
    for (let i = this.kin; i < this.n - 1; i++) { if (!(L[i] > 0)) continue; const r = [P[i * 3] - eye[0], P[i * 3 + 1] - eye[1], P[i * 3 + 2] - eye[2]], q = [P[i * 3 + 3] - eye[0], P[i * 3 + 4] - eye[1], P[i * 3 + 5] - eye[2]]; if ((dot(nr, r) - off) * (dot(nr, q) - off) > 0) continue; const t = Math.atan2(dot(r, u), dot(r, a)); if (t < 0 || t > end) continue; L[i] = 0; cut++; }
    return cut;
  }

  // The fork: 'down' winds pasta up at a spot, 'up' lifts it, 'away' lays it aside.
  twirl({ at, want, speed }) { const f = this.fork; if (!f) return; if (speed !== undefined) f.speed = speed; if (at) { if (f.want === 'away' && f.at[1] < -5) { f.at = [at[0], at[1] + 0.12, at[2]]; f.fresh = true; } f.goal = at; } if (want) f.want = want; }
  before(dt) {
    const f = this.fork; this.busy = this.k.held?.strand || (f && f.at[1] > -5) ? 0.6 : max(0, (this.busy || 0) - dt); this.SET[6] = this.busy > 0 ? 0.0001 : 1; this.SET[7] = f?.want === 'up' && f.at[1] > -5 ? 1.5e-10 : 3e-9; if (!f) return;
    if (f.at[1] > -5) {
      const g = f.goal || f.at, floor_ = this.k.floorAt([f.at[0], g[1] + 0.05, f.at[2]]) + 0.0006, y = f.want === 'down' ? floor_ : floor_ + (f.want === 'up' ? 0.17 : 0.3), d = vsub([g[0], y, g[2]], f.at), side = hypot(d[0], d[2]), s = min(1, (0.35 * dt) / (side || 1)), v = f.want === 'down' ? 0.35 : f.want === 'up' ? 0.03 + 0.17 * clamp((f.lean - 0.95) * 3, 0, 1) : 0.2; f.at = [f.at[0] + d[0] * s, f.at[1] + clamp(d[1], -v * dt, v * dt), f.at[2] + d[2] * s];
      const want = f.want === 'down' && f.at[1] < y + 0.012 ? (f.speed ?? 1.5) * 2 * PI : f.want === 'up' && f.lean < 0.9 ? 5 : f.want === 'away' ? -9 : 0; f.spin += (want - f.spin) * min(1, dt * 5); f.turn += f.spin * dt; if (f.want === 'away' && f.at[1] > y - 0.01) { f.at = [0, -9, 0]; f.fresh = true; f.spin = 0; }
    }
    // it turns about its own length, and is tilted while it is lifted so that the roll stays on
    const lean = f.want === 'up' ? 1.5 : 0.1; f.lean += clamp(lean - f.lean, -1.6 * dt, 1.6 * dt); f.quat = f.at[1] < -5 ? [0, 0, 0, 1] : qmul(axis(0, 0, 1, -f.lean), axis(0, 1, 0, f.turn)); for (let i = 0; i < this.kin; i++) this.K.set(vadd(f.at, qrot(f.quat, TINES[i])), i * 3);
    this.lock(f);
    if (f.fresh) { this.P.set(this.K.subarray(0, this.kin * 3)); this.x.pastaJump(); f.fresh = false; }
    const c = f.solid ||= this.k.sim.colliders.find((q) => q.fork); if (c) { this.k.put(c, f.at.slice(), f.quat.slice()); }
  }
  // Every turn round the tines multiplies the grip, so what is wound up when the lift begins stays put and the rest hangs from it.
  lock(f) {
    if (f.want !== 'up' || f.at[1] < -5) { if (f.roll) { f.roll = null; if (!this.k.held?.strand) this.x.pastaHold(0); } return; }
    if (this.k.held?.strand) { f.roll = null; return; }
    if (!f.roll) {
      let near = [], id = 0; const q = qinv(f.quat), turns = new Map(); for (let i = this.kin; i < this.n; i++) { const p = qrot(q, [this.P[i * 3] - f.at[0], this.P[i * 3 + 1] - f.at[1], this.P[i * 3 + 2] - f.at[2]]); if (p[1] > -0.003 && p[1] < 0.05 && hypot(p[0], p[2]) < 0.0125) { near.push([i, p, id]); turns.set(id, (turns.get(id) || 0) + 1); } if (!(this.L[i] > 0)) id++; }
      const most = [...turns].sort((a, b) => b[1] - a[1]).slice(0, max(3, round(this.strands * 0.15))).filter(([, n]) => n > 3).map(([k]) => k), held = new Set(most); near = near.filter(([, , k]) => held.has(k));      // a mouthful, not the whole plate
      const step = max(1, near.length / 250); f.roll = []; for (let k = 0; k < near.length; k += step) f.roll.push(near[floor(k)]); f.roll.forEach(([i], k) => { this.G[k] = i; });
    }
    f.roll.forEach(([, p], k) => this.GO.set(qrot(f.quat, p), k * 3)); this.x.pastaDrag(...f.at); this.x.pastaHold(f.roll.length);
  }
  after() { this.snaps += this.x.getSnaps(); }

  frame(transfer) {
    const n = this.n - this.kin, a = new Float32Array(n * 8), { P, L, R, C, kin } = this; let cook = 0, t = 0;
    for (let i = 0, k = kin; i < n; i++, k++) { const o = i * 8, c = k * 8; a[o] = P[k * 3]; a[o + 1] = P[k * 3 + 1]; a[o + 2] = P[k * 3 + 2]; a[o + 3] = R[k] * (L[k] > 0 ? 1 : -1); a[o + 4] = C[c + 4]; a[o + 5] = C[c + 5]; a[o + 6] = C[c + 6]; a[o + 7] = C[c + 7]; cook += C[c]; t += C[c + 1]; }
    // the fourth number of the colour also carries the coat, how wet and how far cooked it is
    for (let i = 0, k = kin; i < n; i++, k++) { const c = k * 8, q = (v, m) => floor(clamp(v, 0, 0.999) * m); a[i * 8 + 7] = q(C[c + 7] / 12, 256) + 256 * (q(C[c + 3], 32) + 32 * (q(C[c + 2], 8) + 8 * q(C[c], 64))); }
    transfer.push(a.buffer); this.cooked = cook / max(1, n); this.temp = t / max(1, n); return { n, a, link: LINK };
  }
  info() { return { strands: this.strands, cooked: this.cooked, temp: this.temp, snaps: this.snaps, fork: this.fork ? this.fork.want : null }; }
  snapshot() { return this.on ? { P: this.P.slice(0, this.n * 3), L: this.L.slice(0, this.n), C: this.C.slice(0, this.n * 8), V: this.V.slice(0, this.n * 3) } : null; }
  restore(s) { if (!s) return; this.P.set(s.P); this.L.set(s.L); this.C.set(s.C); this.x.pastaSet(this.n, this.kin); this.V.set(s.V); }
}
