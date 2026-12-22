// The kitchen side of the simulation: which pieces of food exist, what a blade, a mallet or an oven does to them, and
// vessels that are carried and tipped. Runs beside the solver; the page only sees frames and sends commands.
import { foodById } from './kinds.js';
import { bakeField, meshField, measure, inverse, cutBody, spread, sampleField } from './mesh.js';
import { liquidById, paintOf, pureePaint, colourOf } from './liquids.js';
import { shapeOf } from './vessels.js';
import { Oven } from './cake.js';
import { Pasta } from './pasta.js';
import { axis, qmul, qrot, qinv, vadd, vsub, vmul, vlen, clamp } from '../body/quat.js';

// Mirrors PB_* in food.c
const ON = 0, KIND = 1, X = 2, Q = 5, V = 9, W = 12, MASS = 15, C = 16, MU = 19, E = 20, STRENGTH = 21, YIELD = 22, BOUNCE = 23, NPLANE = 24, NPOINT = 25, RAD = 26, VOL = 27, REST = 28, WET = 29, COOL = 31;
const STRIDE = 32, MAXPOINT = 40, MAXPLANE = 20, NSAMPLE = 12, KINDS = 40, KINDCELLS = 46656, MAXVES = 10, VESCELLS = 24576, ROW = 20, FILL = 2, POUR = 3;
const { random, sin, cos, min, max, abs, hypot, PI, cbrt, round, floor } = Math;
const any = () => { const z = random() * 2 - 1, a = random() * 2 * PI, r = Math.sqrt(1 - z * z); return [cos(a) * r, z, sin(a) * r]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = hypot(...a) || 1; return a.map((v) => v / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const count = (x) => floor(x) + (random() < x - floor(x) ? 1 : 0);

export class Kitchen {
  constructor(sim) {
    const x = (this.x = sim.x), m = x.memory.buffer, f = (p, n) => new Float32Array(m, p, n); this.sim = sim; this.max = x.getMaxPC();
    this.B = f(x.ptrPB(), this.max * STRIDE); this.I = f(x.ptrPII(), this.max * 9); this.F = f(x.ptrPFM(), this.max * 9); this.PP = f(x.ptrPPS(), this.max * 6); this.EL = f(x.ptrPEL(), this.max * 6);
    this.PL = f(x.ptrPPL(), this.max * MAXPLANE * 4); this.PT = f(x.ptrPPT(), this.max * MAXPOINT * 4); this.VS = f(x.ptrPVS(), this.max * NSAMPLE * 4); this.LQ = f(x.ptrPLQ(), this.max * 12); this.ST = f(x.ptrPST(), this.max * 4);
    this.KD = f(x.ptrKSD(), KINDS * KINDCELLS); this.KM = f(x.ptrKSM(), KINDS * 8); this.VR = f(x.ptrVGR(), MAXVES * VESCELLS); this.VM = f(x.ptrVGM(), MAXVES * 8); this.VI = f(x.ptrVGI(), MAXVES * 64);
    this.EV = f(x.ptrFEV(), 96 * 12); this.BL = f(x.ptrBLD(), 12); this.HT = f(x.ptrHEAT(), 8); this.PA = f(x.ptrPAINT(), 64); this.SUM = f(x.ptrVSUM(), 12);
    this.fields = new Map(); this.pasta = new Pasta(this); this.reset();
  }

  reset() {
    this.x.foodReset(); this.pieces = []; this.kinds = []; this.profiles = []; this.n = 0; this.serial = 0; this.plane = 0; this.fresh = []; this.gone = []; this.newKinds = []; this.ledger = new Map(); this.busy = null; this.held = null;
    this.blender = null; this.mallet = null; this.oven = null; this.tick = 0; this.read = []; this.vessels = []; this.note = null; this.queue = []; this.tapOn = false; this.pasta.reset();
  }
  get active() { return this.n > 0 || this.vessels.length > 0 || this.pasta.on; }

  // ----------------------------------------------------------- what exists --
  profile(id) {
    let k = this.profiles.indexOf(id); if (k >= 0) return k; k = this.profiles.length; if (k >= MAXVES) throw new Error('Too many kinds of vessels'); this.profiles.push(id);
    const s = shapeOf(id, VESCELLS); this.VR.set(s.data, k * VESCELLS); this.VM.set([s.nr, s.ny, s.h, s.y0, s.bottom, s.rim, 0, 0], k * 8); this.VI.set(s.inner, k * 64); return k;
  }
  kind(id) {
    let k = this.kinds.findIndex((q) => q && q.id === id); if (k >= 0) return k;
    if (this.kinds.length < KINDS) k = this.kinds.length; else { const used = new Set(this.pieces.filter(Boolean).map((p) => p.kind)); k = this.kinds.findIndex((q, i) => !used.has(i)); if (k < 0) return -1; }
    const food = foodById(id); let g = this.fields.get(id);
    if (!g || g.of !== food) { g = { of: food, field: bakeField(food.f, ...food.box, KINDCELLS), mesh: meshField(food.f, ...food.box, food.cells ** 3) }; g.mesh.deco = food.deco ? food.deco() : null; this.fields.set(id, g); }
    const { n, o, h, data } = g.field; this.KD.set(data, k * KINDCELLS); this.KM.set([...n, ...o, h, 0], k * 8); this.kinds[k] = { id, food, ...g }; this.newKinds.push(k); if (id === 'egg') this.kind('eggshell'); return k;
  }

  // Puts a food into the scene. Returns the piece, or null when there is no room left.
  add(id, pos, { quat = [0, 0, 0, 1], vel = [0, 0, 0], spin = [0, 0, 0], scoop } = {}) {
    const k = this.kind(id); if (k < 0) return null; const { mesh, food } = this.kinds[k], c = measure(mesh).c;
    return this.place({ kind: k, food, body: { mesh, planes: [] }, sap: food.juice, gen: 0, seed: random(), scoop }, { pos: vadd(pos, qrot(quat, c)), quat, vel, spin });
  }
  slot() { for (let i = 0; i < this.max; i++) if (!this.pieces[i]) return i; return -1; }

  // Fills the solver's tables for a piece whose body was made or cut. `like`: slot of the piece it came from.
  place(p, { pos, quat, vel, spin, strain, elastic }) {
    const i = this.slot(); if (i < 0) return null; const { B, food = p.food } = this, b = i * STRIDE, m = p.body.mesh, q = measure(m); if (!(q.vol > 2e-9)) return null;
    const rho = p.rho || food.body.d, body = food.body, R = this.reach(m, q.c); p.id = ++this.serial; p.vol = q.vol; p.c = q.c; p.slot = i; p.rho = rho; p.R = R; p.left ??= 1;
    B.fill(0, b, b + STRIDE); B[b + KIND] = p.kind; B.set(pos, b + X); B.set(quat, b + Q); B.set(vel, b + V); B.set(spin, b + W); B[b + MASS] = rho * q.vol; B.set(q.c, b + C);
    B[b + MU] = body.mu; B[b + E] = p.E || body.E; B[b + STRENGTH] = q.vol < 4e-7 ? 0 : (p.S ?? body.S); B[b + YIELD] = body.y; B[b + BOUNCE] = body.b; B[b + RAD] = R; B[b + VOL] = q.vol; B[b + COOL] = p.cool || 0.02;
    const inv = inverse(q.I).map((v) => v / rho); this.I.set(inv, i * 9); this.PP.fill(0, i * 6, i * 6 + 6); this.EL.fill(0, i * 6, i * 6 + 6); if (strain) this.PP.set(strain, i * 6); if (elastic) this.EL.set(elastic, i * 6); this.LQ.fill(0, i * 12, i * 12 + 12); this.ST.set(p.stain || [0, 0, 0, 0], i * 4);
    // planes: the ones that matter most for its shape come first
    const pl = p.body.planes.slice(-MAXPLANE); pl.forEach((v, k) => this.PL.set(v.slice(0, 4), (i * MAXPLANE + k) * 4)); B[b + NPLANE] = pl.length;
    const pts = spread(m.pos, q.vol < 1.5e-6 ? 14 : q.vol < 1e-5 ? 24 : MAXPOINT - (m.deco ? 6 : 0), q.c); if (m.deco) pts.push(...spread(m.deco.pos, 6, q.c)); pts.slice(0, MAXPOINT).forEach((v, k) => this.PT.set([...vsub(v, q.c), 0], (i * MAXPOINT + k) * 4)); B[b + NPOINT] = min(MAXPOINT, pts.length);
    this.samples(i, p, q); B[b + ON] = 1; this.pieces[i] = p; this.n = max(this.n, i + 1); this.x.foodCount(this.n); this.x.pieceShaped(i); this.fresh.push(i); return p;
  }
  reach(m, c) { let r = 0; for (const s of [m, m.deco]) if (s) for (let i = 0; i < s.pos.length; i += 3) r = max(r, (s.pos[i] - c[0]) ** 2 + (s.pos[i + 1] - c[1]) ** 2 + (s.pos[i + 2] - c[2]) ** 2); return Math.sqrt(r); }

  // Twelve spots spread through the inside, centred on the centre of mass: buoyancy acts on each of them.
  inner(p, n, tries = 24) {
    const g = this.kinds[p.kind].field, P = p.body.mesh.pos, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], out = []; for (let i = 0; i < P.length; i++) { lo[i % 3] = min(lo[i % 3], P[i]); hi[i % 3] = max(hi[i % 3], P[i]); }
    for (let t = 0; t < n * tries && out.length < n; t++) { const v = [0, 1, 2].map((a) => lo[a] + (hi[a] - lo[a]) * random()); if (sampleField(g, ...v) < 0 && p.body.planes.every((q) => q[0] * v[0] + q[1] * v[1] + q[2] * v[2] < q[3])) out.push(v); }
    return out;
  }
  samples(i, p, q) {
    const all = this.inner(p, 60, 10), pick = all.length > NSAMPLE ? spread(all.flat(), NSAMPLE, q.c) : all; while (pick.length < NSAMPLE) pick.push(q.c.slice());
    const m = [0, 1, 2].map((a) => pick.reduce((s, v) => s + v[a], 0) / NSAMPLE), size = cbrt(q.vol / NSAMPLE); pick.forEach((v, k) => this.VS.set([...vsub(v, m), size], (i * NSAMPLE + k) * 4));
  }
  state(i) { const { B } = this, b = i * STRIDE, g = (o, n) => Array.from(B.subarray(b + o, b + o + n)); return { pos: g(X, 3), quat: g(Q, 4), vel: g(V, 3), spin: g(W, 3), strain: Array.from(this.PP.subarray(i * 6, i * 6 + 6)), elastic: Array.from(this.EL.subarray(i * 6, i * 6 + 6)) }; }
  remove(i) { if (!this.pieces[i]) return; if (this.held?.piece === i) this.release(); this.B[i * STRIDE] = 0; this.pieces[i] = null; this.gone.push(i); while (this.n && !this.pieces[this.n - 1]) this.n--; this.x.foodCount(this.n); }

  // ------------------------------------------------------- blades and force --
  // World plane n . x = d in the piece's rest space.
  local(i, n, d) {
    const F = this.F.subarray(i * 9, i * 9 + 9), s = this.state(i), c = this.pieces[i].c, r = qrot(qinv(s.quat), n), m = [0, 1, 2].map((a) => F[a] * r[0] + F[3 + a] * r[1] + F[6 + a] * r[2]), l = hypot(...m) || 1, e = d - dot(n, s.pos);
    return [m.map((v) => v / l), e / l + dot(m, c) / l];
  }
  toWorld(i, v) { const F = this.F.subarray(i * 9, i * 9 + 9), r = vsub(v, this.pieces[i].c); return qrot(Array.from(this.B.subarray(i * STRIDE + Q, i * STRIDE + Q + 4)), [0, 3, 6].map((a) => F[a] * r[0] + F[a + 1] * r[1] + F[a + 2] * r[2])); }

  // Splits a piece by a plane in its rest space. Each part keeps the motion it had there; `push` drives them apart.
  split(i, n, d, push = 0.04) {
    const p = this.pieces[i], parts = cutBody(p.body, n, d, this.plane % 30000); if (!parts || parts.length < 2) return null; this.plane++;
    if (parts.some((q) => measure(q.mesh).vol < p.vol * 0.004)) { if (parts.length === 2) return null; }
    const s = this.state(i), nw = unit(qrot(s.quat, n)), kids = parts.map((q) => { const c = measure(q.mesh).c, r = this.toWorld(i, c); return { q, pos: vadd(s.pos, r), vel: vadd(vadd(s.vel, cross(s.spin, r)), vmul(nw, -push * q.side)) }; });
    const stain = Array.from(this.ST.subarray(i * 4, i * 4 + 4)), held = this.held?.piece === i ? this.held : null; this.remove(i); const out = [];
    for (const k of kids) { const r = this.place({ ...p, body: k.q, gen: p.gen + 1, stain, cool: 0.03 }, { ...s, pos: k.pos, vel: k.vel }); if (r) out.push(r); else this.puree({ ...p, body: k.q, vol: measure(k.q.mesh).vol }, k.pos, k.vel); }
    if (held && out.length) this.grab({ piece: out.sort((a, b) => b.vol - a.vol)[0].slot, p: held.at }); return out;
  }

  // Cuts along the plane that holds the eye and the drawn line; `n` parallel slices, `gap` metres apart.
  slice({ eye, a, b, n = 1, gap = 0.006 }) {
    const nr = unit(cross(a, b)), mid = unit(vadd(a, b)); let hits = 0; if (!(hypot(...cross(a, b)) > 1e-6)) return 0;
    const u = unit(vsub(b, vmul(a, dot(a, b)))), end = Math.atan2(dot(b, u), dot(b, a));
    for (let k = 0; k < n; k++) for (const p of this.pieces.slice()) {
      if (!p || this.pieces[p.slot] !== p) continue; const i = p.slot, x = this.state(i).pos, r = vsub(x, eye), off = (k - (n - 1) / 2) * gap; if (dot(r, mid) < 0 || abs(dot(nr, r) - off) > p.R * 1.02) continue;
      const t = Math.atan2(dot(r, u), dot(r, a)), pad = (p.R * 0.55) / hypot(...r); if (t < -pad || t > end + pad) continue;
      if (p.food.smash === 'egg' && p.food.id === 'egg') { this.crackEgg(i, [0, 1, 0]); hits++; continue; }
      const [m, d] = this.local(i, nr, dot(nr, eye) + off), out = this.split(i, m, d, 0.02); if (!out) continue; hits++;
      if (p.food.juice > 0.08) this.juice(p, p.vol * p.food.juice * 0.05, vadd(x, vmul(nr, -(dot(nr, r) - off))), [0, -0.05, 0], 0.12, p.R * 0.5);
      if (p.food.inside) this.spillInside(p, x);
    }
    if (this.pasta.on) for (let k = 0; k < n; k++) hits += this.pasta.slice(eye, nr, (k - (n - 1) / 2) * gap, a, end, u);
    if (hits) this.x.foodWake(); return hits;
  }

  particle() { return this.sim.water.d ** 3; }
  paint(slot, v) { this.PA.set(v, slot * 8); }
  // Juice leaves as liquid, and the piece keeps count of how much is left.
  juice(p, vol, at, vel = [0, 0, 0], speed = 0.4, r = 0.005) {
    const n = min(400, count(vol / this.particle())); if (!n) return 0; const j = p.food.puree; if (!j) return 0;
    this.paint(5, pureePaint({ ...j, visc: min(j.visc, 0.004) + 0.0005, S: j.S * 0.35, foam: 0.1, dens: 1.03 }));
    for (let k = 0; k < n; k++) { const a = any(), s = cbrt(random()) * r; this.x.waterSpawn(at[0] + a[0] * s, max(at[1] + a[1] * s, 0.003), at[2] + a[2] * s, vel[0] + a[0] * speed * random(), vel[1] + abs(a[1]) * speed * random() * 0.8, vel[2] + a[2] * speed * random()); }
    return n;
  }
  // The whole piece turns into pulp.
  puree(p, pos, vel, spin) {
    const n = count(p.vol / this.particle()), j = p.food.puree; if (!j) return; this.paint(5, pureePaint(j, p.food.melt?.at < 10 ? -8 : 18)); if (p.food.id === 'icecube') this.PA[5 * 8 + 7] = -30;      // the heat it takes to melt it
    const at = this.inner(p, n, 6); for (let k = 0; k < n; k++) { const r = at[k] ? vsub(at[k], p.c || measure(p.body.mesh).c) : vmul(any(), 0.003), a = any(); this.x.waterSpawn(pos[0] + r[0], max(pos[1] + r[1], 0.003), pos[2] + r[2], vel[0] + a[0] * 0.05, vel[1] + a[1] * 0.05, vel[2] + a[2] * 0.05); }
    this.note_(p.food.name, p.vol * 1e6, p.food.id, 'food');
  }
  mash(i) { const p = this.pieces[i], s = this.state(i); this.remove(i); this.puree(p, s.pos, s.vel); }
  note_(name, ml, id, type) { const q = this.ledger.get(id) || { id, name, ml: 0, type }; q.ml += ml; this.ledger.set(id, q); }
  spillInside(p, at) { if (p.spilt || !p.food.inside) return; p.spilt = true; for (const q of this.pieces) if (q && q.food === p.food && q.seed === p.seed) q.spilt = true; const l = liquidById(p.food.inside.liquid); this.paint(5, paintOf(l)); this.drops(p.food.inside.ml * 1e-6, at, [0, 0, 0], 0.1, p.R * 0.45); this.note_(l.name, p.food.inside.ml, l.id, 'liquid'); }
  drops(vol, at, vel, speed, r) { for (let k = count(vol / this.particle()); k > 0; k--) { const a = any(), s = cbrt(random()) * r; this.x.waterSpawn(at[0] + a[0] * s, max(at[1] + a[1] * s, 0.003), at[2] + a[2] * s, vel[0] + a[0] * speed, vel[1] + a[1] * speed, vel[2] + a[2] * speed); } }

  crackEgg(i, dir) {
    const p = this.pieces[i], s = this.state(i); this.remove(i); const shell = this.kind('eggshell'); if (shell < 0) return;
    const { mesh, food } = this.kinds[shell], whole = this.place({ kind: shell, food, body: { mesh, planes: [] }, sap: 0, gen: 0, seed: p.seed, cool: 0.4 }, { ...s, strain: undefined, elastic: undefined }); if (!whole) return;
    const halves = this.split(whole.slot, unit(vadd([0, 1, 0], vmul(any(), 0.25))), 0.003 * (random() - 0.5), 0.22) || []; for (const h of halves) if (random() < 0.6) this.split(h.slot, unit(vadd(any(), [0, 0.2, 0])), dot(h.c, [0, 0, 0]) + 0.006, 0.12);
    const at = [s.pos[0], max(s.pos[1], 0.012), s.pos[2]]; this.paint(5, paintOf(liquidById('eggwhite'))); this.drops(33e-6, at, s.vel.map((v) => v * 0.3), 0.06, 0.017); this.paint(5, paintOf(liquidById('eggyolk'))); this.drops(17e-6, at, s.vel.map((v) => v * 0.3), 0.01, 0.0135); this.note_('Egg', 50, 'egg', 'food');
  }

  // Overloaded: how a food gives way. `dir`: the direction it was squeezed along, in its own frame.
  give(i, dir, s) {
    const p = this.pieces[i], f = p.food, st = this.state(i), hard = min(s, 6), side = () => unit(cross(dir, any())), mid = () => dot(p.c, [0, 0, 0]);
    if (f.id === 'egg') return this.crackEgg(i, dir); if (f.inside) this.spillInside(p, st.pos);
    const squirt = (share) => { const v = min(p.sap, f.juice * share) * p.vol; if (v <= 0) return; p.sap -= v / p.vol; const n = this.juice(p, v, [st.pos[0], st.pos[1] * 0.7, st.pos[2]], st.vel.map((a) => a * 0.2), 0.35 + 0.45 * hard, p.R * 0.5); if (n && this.pieces[i] === p) { this.B[i * STRIDE + MASS] *= 1 - v / p.vol; } };
    const cut = (list) => { let live = [p]; for (const make of list) { const next = []; for (const q of live) { const [n, off] = make(q), r = this.pieces[q.slot] === q && q.vol > 5e-7 ? this.split(q.slot, n, dot(n, q.c) + off, 0.1 + 0.14 * hard * random()) : null; if (r) next.push(...r); else if (this.pieces[q.slot] === q) next.push(q); } live = next; } return live; };
    const near = (n) => (q) => [n, (random() - 0.5) * q.R * 0.35], room = this.n < this.max - 40;
    if (p.gen > 7 || (f.smash === 'shatter' && p.vol < 1.6e-6)) { this.B[i * STRIDE + STRENGTH] = 0; return; }
    if (!room) { if (p.vol < 6e-6) this.mash(i); return; }
    switch (f.smash) {
      case 'snap': { const long = f.axis === 'x' ? [1, 0, 0] : unit(cross(dir, any())); cut([near(unit(vadd(long, vmul(any(), 0.12))))]); break; }
      case 'shatter': cut(Array.from({ length: min(4, 2 + round(hard * 0.5)) }, () => (q) => near(unit(vadd(side(), vmul(any(), 0.5))))(q))); break;
      case 'crack': squirt(0.35); cut(Array.from({ length: hard > 2.5 ? 3 : hard > 1.4 ? 2 : 1 }, () => (q) => near(unit(vadd(side(), vmul(any(), 0.18))))(q))); break;
      case 'mush': case 'burst': {      // it bursts: juice out, flesh flat, and only a hard blow takes it apart
        squirt(0.5); if (p.vol < 3.5e-7) return this.mash(i); const o = i * 6, k = min(0.4, 0.16 * hard); for (let a = 0; a < 3; a++) this.PP[o + a] += k * (0.42 - 1.42 * dir[a] * dir[a]); this.x.pieceShaped(i); p.S = (p.S ?? f.body.S) * 0.8; p.E = max(4e3, (p.E || f.body.E) * 0.55); this.B[i * STRIDE + STRENGTH] = p.S; this.B[i * STRIDE + E] = p.E; this.B[i * STRIDE + COOL] = 0.015;
        if (hard > 1.6 || random() < 0.35) cut(hard > 3 ? [near(side()), near(side())] : [near(side())]); break;
      }
    }
  }

  // ------------------------------------------------------------ appliances --
  setup(def = {}) {      // def: the scene's `kitchen` entry, once colliders and water stand
    const { sim } = this; this.def = def; this.vessels = sim.colliders.filter((c) => c.type === 6); for (const c of this.vessels) { c.home = c.pos.slice(); c.turn = c.quat.slice(); }
    for (const c of sim.colliders) if (c.on !== undefined) { const v = this.vessels[c.on]; c.off = vsub(c.pos, v.pos); c.tilt0 = c.quat.slice(); }
    for (const f of def.fill || []) { this.paint(4, paintOf(liquidById(f.liquid))); const n = this.x.waterFillVessel(this.vessels[f.vessel].slot, f.from || 0, f.to); this.note_(liquidById(f.liquid).name, n * this.particle() * 1e6, f.liquid, 'liquid'); }
    if (def.fill) this.x.waterRelax(def.relax ?? 20);
    if (def.blender) this.blender = { rpm: 0, want: 0, angle: 0, speed: 0.7, ...def.blender };
    if (def.heat) this.HT.set([1, def.heat.y, def.heat.r, def.heat.temp, def.heat.x || 0, def.heat.z || 0, def.heat.rate || 0.6]);
    for (const q of def.pieces || []) {      // cut: [n, d], one or more planes in the food's own frame; what lies beyond them is left out
      let p = this.add(q.food, q.at, { quat: q.quat || (q.turn ? axis(0, 1, 0, q.turn) : undefined), vel: q.vel });
      for (const [n, d] of q.cut || []) { if (!p) break; const kids = this.split(p.slot, n, d, 0) || []; p = null; for (const k of kids) if (dot(k.c, n) < d && !p) p = k; else this.remove(k.slot); }
    }
    if (def.pasta) this.pasta.setup(def.pasta);
    if (def.oven) this.oven = new Oven(this, def.oven);
    this.mallet = sim.colliders.find((c) => c.mallet) || null; if (this.mallet) { this.mallet.v = 0; this.park(this.mallet); }
    this.measure();
  }
  put(c, pos, quat = c.quat) { c.pos = pos; c.quat = quat; if (c.slot !== undefined) { this.sim.CO.set(pos, c.slot * 32 + 5); this.sim.CO.set(quat, c.slot * 32 + 8); } }
  jump(c) { if (c.slot !== undefined) { const o = c.slot * 32, C_ = this.sim.CO; for (let a = 0; a < 7; a++) C_[o + 12 + a] = C_[o + 5 + a]; } }
  park(m) { m.phase = null; for (const c of [m, ...this.sim.colliders.filter((q) => q.handle)]) { this.put(c, [0, -9, 0]); this.jump(c); if (c.slot !== undefined) this.sim.CO[c.slot * 32 + 25] = 0; } }

  strike({ at, force = 3 }) {      // brings the mallet down on a spot
    const m = this.mallet; if (!m || m.phase) return; m.at = at; m.phase = 'swing'; m.v = 0; m.force = force; m.y = at[1] + 0.2; m.low = null; this.poseMallet(); for (const c of [m, ...this.sim.colliders.filter((q) => q.handle)]) this.jump(c); this.sim.CO[m.slot * 32 + 25] = 1;
  }
  poseMallet() { const m = this.mallet, h = m.dims[1]; this.put(m, [m.at[0], m.y + h, m.at[2]]); for (const c of this.sim.colliders) if (c.handle) this.put(c, [m.at[0] + c.handle[0], m.y + h + c.handle[1], m.at[2] + c.handle[2]]); }
  swing(dt) {
    const m = this.mallet; if (!m?.phase) return; const hit = this.sim.HIT[m.slot * 8 + 1] * dt / max(1, this.sim.p.substeps), mass = 1.3, ground = this.ground(m.at) + 0.003;
    if (m.phase === 'swing') { m.v = max(m.v - (12 + m.force * 22) * dt, -m.force) + max(0, hit) / mass; m.y += m.v * dt; if (m.y <= ground) { m.y = ground; m.phase = 'rest'; m.t = 0.12; } else if (m.v > -0.05 && hit > 0) { m.phase = 'rest'; m.t = 0.1; } }
    else if (m.phase === 'rest') { if ((m.t -= dt) <= 0) m.phase = 'lift'; }
    else { m.y += 0.9 * dt; if (m.y > m.at[1] + 0.2) return this.park(m); }
    this.poseMallet();
  }
  // Height of the board or counter under a spot.
  ground([x, , z]) { let y = 0; for (const c of this.sim.colliders) if (c.type === 1 && !c.ghost && abs(x - c.pos[0]) < c.dims[0] && abs(z - c.pos[2]) < c.dims[2]) y = max(y, c.pos[1] + c.dims[1]); return y; }

  // Height of the inside of a dish, or of the board, under a point.
  floorAt(p) {
    let y = this.ground(p); for (const c of this.vessels) { const s = shapeOf(c.vessel), r = hypot(p[0] - c.pos[0], p[2] - c.pos[2]); if (r > s.inner[63]) continue; for (let j = 0; j < 64; j++) if (s.inner[j] >= r + 0.004) { y = max(y, c.pos[1] + s.bottom + ((s.rim - s.bottom) * j) / 63); break; } } return y;
  }

  // -- vessels in the hand
  grab({ piece = -1, vessel = -1, strand = false, p }) {
    this.release(); if (strand) { if (this.x.pastaGrab(...p, 0.012) > 0) this.held = { strand: true, piece: -1, at: p }; return; } if (piece >= 0 && this.pieces[piece]) { this.held = { piece, at: p }; this.x.foodGrab(piece, ...p, 2600); this.x.foodWake(); }
    else if (vessel >= 0 && this.vessels[vessel]) { const v = this.vessels[vessel]; this.busy = null; this.held = { vessel, piece: -1, off: vsub(v.pos, p), at: p, tip: 0 }; }
  }
  drag({ p, tip }) { const h = this.held; if (!h) return; if (tip !== undefined) h.tip = tip; if (!p) return; h.at = p; if (h.piece >= 0) this.x.foodDrag(...p); else if (h.strand) this.x.pastaDrag(...p); }
  release() { const h = this.held; if (!h) return; if (h.piece >= 0) this.x.foodGrab(-1, 0, 0, 0, 0); else if (h.strand) this.x.pastaDrop(); else { const v = this.vessels[h.vessel]; v.home = [v.pos[0], this.ground(v.pos) + (v.lift || 0), v.pos[2]]; v.settle = true; } this.held = null; }

  // Tips one vessel over another: `u` points from the first to the second, the lip stays above the middle of the target.
  pourFrom(from, to) { const a = this.vessels[from], b = this.vessels[to]; if (!a || !b || this.busy) return; if (this.blender) this.blender.want = 0; this.busy = { a, b, t: 0, tip: 0, start: a.pos.slice(), full: this.holds(b).ml }; }
  pourStep(dt) {
    const j = this.busy; if (!j) return; const { a, b } = j, sa = shapeOf(a.vessel), sb = shapeOf(b.vessel), d = [b.pos[0] - j.start[0], 0, b.pos[2] - j.start[2]], l = hypot(...d) || 1, u = vmul(d, 1 / l), up = [0, 1, 0]; j.t += dt;
    if (j.done) j.tip = max(0, j.tip - 2.2 * dt); else if (j.t > 0.9) {
      if (j.t - (j.last || 0) > 0.12) { j.last = j.t; const q = this.holds(b), w = this.holds(a); if (q.ml > sb.ml * 0.72 || w.ml < 12 || j.tip > 2.5 || j.t > 14) j.done = true; j.rate = q.ml - (j.seen ?? q.ml); j.seen = q.ml; }
      j.tip = min(2.6, j.tip + dt * (j.rate > sb.ml * 0.035 ? -0.1 : 0.42));      // eases off while it runs well
    }
    if (j.tip > 0.3 && a.quat[3] < 0.999) {      // the lip gathers what runs over it into one stream, right down to the glass
      const { FP, FV } = this.sim, top = b.pos[1] + sb.rim, R = sb.inner[63], l0 = vadd(a.pos, qrot(a.quat, vadd(vmul(u, sa.inner[63]), vmul(up, sa.rim)))), inv = qinv(a.quat);
      for (let i = 0, n = this.x.getNF() * 4; i < n; i += 4) {
        const y = FP[i + 1]; if (y < top - 0.004 || y > l0[1] + 0.012) continue; const x = FP[i] - b.pos[0], z = FP[i + 2] - b.pos[2], r = hypot(x, z); if (r > 0.11) continue;
        const q = qrot(inv, [FP[i] - a.pos[0], y - a.pos[1], FP[i + 2] - a.pos[2]]), e = hypot(q[0], q[2]); if (q[1] < sa.rim - 0.002 && e < sa.R * 0.97) continue;      // still in the jug
        const fall = max(0.03, (y - top) / max(0.25, -FV[i + 1] + 0.25)), k = r > R * 0.4 ? 0.55 : 0.2; FV[i] += (-x / fall - FV[i]) * k; FV[i + 2] += (-z / fall - FV[i + 2]) * k; if (r > R * 0.9) FV[i + 1] = max(FV[i + 1], -0.5);
      }
    }
    // the wall below the lip stays clear of the glass, and the foot clear of the counter
    const clear = -(sb.R + 0.007) + (j.tip < 1.5 ? 0.03 * Math.tan(j.tip) : 1), lip = vadd(vadd(b.pos, [0, sb.rim + 0.03, 0]), vmul(u, min(-sb.inner[63] * 0.3, clear))), quat = axis(u[2], 0, -u[0], j.tip), rim = vadd(vmul(u, sa.R), vmul(up, sa.rim)), over = vsub(lip, qrot(quat, rim)); over[1] = max(over[1], 0.004 + sa.ring[1][0] * sin(j.tip) + sa.R * 0.2 * sin(j.tip));
    const k = j.done && j.tip <= 0 ? 0 : 1;
    j.blend = clamp((j.blend || 0) + (k ? 1 : -1) * dt * 1.25, 0, 1); const e = j.blend * j.blend * (3 - 2 * j.blend), hop = 4 * e * (1 - e) * 0.04;
    this.put(a, [0, 1, 2].map((c) => j.start[c] + (over[c] - j.start[c]) * e + (c === 1 ? hop : 0)), quat); if (!k && j.blend <= 0) { this.put(a, j.start, [0, 0, 0, 1]); this.busy = null; }
  }
  carry(dt) {
    const h = this.held; if (h?.vessel >= 0) {
      const v = this.vessels[h.vessel], g = vadd(h.at, h.off); g[1] = max(g[1], this.ground(g) + (v.lift || 0)); const d = vsub(g, v.pos), l = vlen(d), s = min(1, (1.1 * dt) / (l || 1), dt * 14); v.tip = (v.tip || 0) + clamp((h.tip || 0) - (v.tip || 0), -2.4 * dt, 2.4 * dt); this.put(v, vadd(v.pos, vmul(d, s)), axis(0, 0, 1, -v.tip));
    }
    for (const v of this.vessels) if (v.settle && !(h && this.vessels[h.vessel] === v)) { const d = vsub(v.home, v.pos), l = vlen(d); v.tip = (v.tip || 0) * Math.exp(-dt * 6); const s = min(1, (0.5 * dt) / (l || 1)); this.put(v, vadd(v.pos, vmul(d, s)), axis(0, 0, 1, -v.tip)); if (l < 1e-5 && abs(v.tip) < 0.002) { v.tip = 0; v.settle = false; this.put(v, v.home, [0, 0, 0, 1]); } }
    this.pourStep(dt);
    const q = this.blender; if (q) { q.rpm += (q.want - q.rpm) * min(1, dt * (q.want > q.rpm ? 3 : 2)); if (q.rpm < 2) q.rpm = q.want ? q.rpm : 0; q.angle += q.rpm * dt * 0.35; const v = this.vessels[q.vessel]; this.BL.set([q.rpm > 8 ? 1 : 0, v.slot, q.y, q.r, q.rpm, 55, 0.012]); q.time = q.rpm > 40 ? (q.time || 0) + dt : 0; this.sim.WP[this.sim.WI.blend] = q.rpm > 8 ? 1.4 * q.rpm / 260 : 0; }
    for (const c of this.sim.colliders) if (c.on !== undefined) {      // parts that belong to a vessel
      const v = this.vessels[c.on]; let t = c.tilt0; if (c.blade !== undefined && q) t = qmul(axis(0, 1, 0, q.angle + c.blade), t); const off = c.blade !== undefined && q ? qrot(axis(0, 1, 0, q.angle + c.blade), c.off0 || (c.off0 = c.off)) : c.off; let pos = vadd(v.pos, qrot(v.quat, off));
      if (c.lid) { const on = q && q.rpm > 4 && v.pos[1] < 0.5; if (c.slot !== undefined) this.sim.CO[c.slot * 32 + 25] = on ? 1 : 0; c.show = clamp((c.show ?? 0) + (on ? 6 : -6) * dt, 0, 1); pos = c.show > 0 ? vadd(pos, [0, (1 - c.show) * 0.06, 0]) : [0, -9, 0]; }
      this.put(c, pos, qmul(v.quat, t));
    }
  }
  twirl(q) { this.pasta.twirl(q); }
  blend({ on, speed }) { const q = this.blender; if (!q) return; if (speed !== undefined) q.speed = speed; if (on !== undefined) q.on = on; q.want = q.on && !this.busy ? 60 + 260 * q.speed : 0; if (q.on) this.x.foodWake(); }

  // Pours a measured amount into a vessel from above.
  tap({ vessel = 0, liquid, ml = 100 }) {
    const v = this.vessels[vessel]; if (!v) return; const l = liquidById(liquid), s = shapeOf(v.vessel), r = min(0.007 + 0.0015 * Math.log10(l.mu * 1000 + 1), s.inner[63] * 0.35), speed = l.mu > 1 ? 0.5 : 0.8, rate = PI * r * r * speed * 1e6; this.paint(FILL, paintOf(l));
    (this.queue ||= []).push({ v, l, r, speed, t: ml / rate, ml });
  }
  runTap(dt) {
    const o = FILL * 12, E_ = this.sim.EM, j = this.queue?.[0]; if (!j) { if (this.tapOn) { E_[o] = 0; this.tapOn = false; } return; }
    const s = shapeOf(j.v.vessel); if (!j.on) { j.on = true; this.tapOn = true; this.paint(FILL, paintOf(j.l)); this.note_(j.l.name, j.ml, j.l.id, 'liquid'); }
    E_.set([1, j.v.pos[0] + s.inner[63] * 0.25, j.v.pos[1] + s.rim + 0.07, j.v.pos[2], 0, -1, 0, j.r, j.speed], o); E_[o + 10] = 0.02; if ((j.t -= dt) <= 0) { this.queue.shift(); E_[o] = 0; }
  }

  // ------------------------------------------------------------------ steps --
  before(dt) { if (!this.active) return; this.swing(dt); this.carry(dt); this.runTap(dt); if (this.pasta.on) this.pasta.before(dt); if (this.oven) this.oven.step(dt); }
  after(dt) {
    if (!this.active) return; if (this.pasta.on) this.pasta.after(); const n = this.x.getNEV(), { EV, B } = this, seen = new Set(); let work = 0;
    const list = Array.from({ length: n }, (_, k) => Array.from(EV.subarray(k * 12, k * 12 + 9))); this.x.clearEV();
    for (const e of list) {
      const i = e[1], p = this.pieces[i]; if (!p || seen.has(p.id)) continue; seen.add(p.id); if (work > 6) { B[i * STRIDE + COOL] = 0; continue; } work++;
      if (e[0] === 0) this.give(i, e.slice(5, 8), e[8]);
      else {      // the blades: chop, and grind what is small enough
        const crowd = this.pieces.reduce((a, q) => a + (q ? 1 : 0), 0), grind = crowd > 200 ? 8e-6 : crowd > 120 ? 4e-6 : 1.4e-6 * (1 + (this.blender?.time || 0)); if (p.food.inside) this.spillInside(p, this.state(i).pos);
        if (p.food.id === 'egg') this.crackEgg(i, [0, 1, 0]); else if (p.vol < grind || p.gen > 11) this.mash(i); else { const m = unit(vadd(e.slice(5, 8), vmul(any(), 0.9))), at = vadd(vmul(e.slice(2, 5), 0.35), vmul(p.c, 0.65)); if (!this.split(i, m, dot(m, at), 0.15) && p.vol < 1.2e-5) this.mash(i); }
      }
    }
    for (let i = 0; i < this.n; i++) {      // lost over the edge, or melting away
      const p = this.pieces[i]; if (!p) continue; const b = i * STRIDE; if (B[b + X + 1] < -0.5 || hypot(B[b + X], B[b + X + 2]) > 3.2) { this.remove(i); continue; }
      const wet = this.LQ[i * 12 + 6]; if (p.food.melt && wet > 0) this.melt(i, p, dt);
    }
    if (this.tick++ % 12 === 0) this.measure();
  }
  // Heat from the liquid eats into ice, butter and chocolate, and the liquid cools by the same amount.
  melt(i, p, dt) {
    const o = i * 12, T = this.LQ[o + 8], { at, liquid } = p.food.melt, over = T - at; this.LQ[o + 9] = at < 10 ? 0.5 : 0.15; this.LQ[o + 10] = min(at, 0) || at; if (over <= 0 || at < -10 && over <= 0) return;
    const rate = (at < 10 ? 0.0011 : 0.0025) * over / 20 * this.LQ[o + 1] / (p.R * cbrt(p.left)) * (at < -10 ? 1.5 : 3), was = p.left; p.left = max(0, p.left - rate * dt); p.owed = (p.owed || 0) + (was - p.left) * p.vol; const l = liquidById(liquid), one = this.particle();
    if (p.owed > one) { this.paint(5, paintOf({ ...l, temp: max(at, 0) })); const s = this.state(i); while (p.owed > one) { p.owed -= one; const a = any(); this.x.waterSpawn(s.pos[0] + a[0] * p.R * 0.7, s.pos[1] - abs(a[1]) * p.R * 0.5, s.pos[2] + a[2] * p.R * 0.7, 0, 0, 0); } }
    if (p.left < 0.06) return this.remove(i); const k = cbrt(p.left), b = i * STRIDE; for (let a = 0; a < 3; a++) this.PP[i * 6 + a] = k - 1; this.B[b + MASS] = p.rho * p.vol * p.left; this.B[b + VOL] = p.vol * p.left; if (abs((p.shown || 1) - k) > 0.01) { const f = ((p.shown || 1) / k) ** 5; for (let a = 0; a < 9; a++) this.I[i * 9 + a] *= f; p.shown = k; this.x.pieceShaped(i); }
  }

  holds(c) { const n = this.x.vesselHolds(c.slot), S = this.SUM, col = colourOf([S[0], S[1], S[2]], S[3]); return { ml: n * this.particle() * 1e6, col, K: [S[0], S[1], S[2]], S: S[3], mu: Math.exp(S[4]), dens: S[5], temp: S[7], top: S[8] }; }
  measure() { this.read = this.vessels.filter((c) => !c.dish).map((c) => ({ name: c.label || c.vessel, i: this.vessels.indexOf(c), full: shapeOf(c.vessel).ml, ...this.holds(c) })); }

  // ----------------------------------------------------------------- frames --
  // Five texels per piece: rows of the matrix from rest space to the world, the stain, and wetness and age.
  frame(transfer) {
    const { n, B, F, ST } = this, a = new Float32Array(max(1, n) * ROW), msg = { n, xf: a };
    for (let i = 0; i < n; i++) {
      const p = this.pieces[i], b = i * STRIDE, o = i * ROW; if (!p) continue; const [x, y, z, w] = B.subarray(b + Q, b + Q + 4), f = i * 9, R = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
      for (let r = 0; r < 3; r++) { let t = B[b + X + r]; for (let c = 0; c < 3; c++) { const v = R[r * 3] * F[f + c] + R[r * 3 + 1] * F[f + 3 + c] + R[r * 3 + 2] * F[f + 6 + c]; a[o + r * 4 + c] = v; t -= v * p.c[c]; } a[o + r * 4 + 3] = t; }
      for (let c = 0; c < 4; c++) a[o + 12 + c] = ST[i * 4 + c]; a[o + 16] = B[b + WET]; a[o + 17] = p.seed; a[o + 18] = p.kind; a[o + 19] = p.R;
    }
    transfer.push(a.buffer);
    if (this.newKinds.length) { msg.kinds = this.newKinds.map((k) => { const { id, food, field } = this.kinds[k]; return { k, id, style: food.style, col: food.col, p: food.p, gloss: food.gloss || 0, fuzz: food.fuzz || 0, bumpy: food.bumpy || 0, R: food.R, axis: food.axis === 'x' ? 1 : 0, bend: food.bend || 0, L: food.L || (food.axis === 'x' ? (food.box[1][0] - food.box[0][0]) / 2.1 : (food.box[1][1] - food.box[0][1]) / 2.1), field: { n: field.n, o: field.o, h: field.h, data: field.data.slice() } }; }); this.newKinds = []; }
    if (this.gone.length || this.fresh.length) { msg.gone = this.gone; msg.fresh = [...new Set(this.fresh)].filter((i) => this.pieces[i]).map((i) => { const p = this.pieces[i], m = p.body.mesh; return { i, id: p.id, kind: p.kind, food: p.food.id, pos: m.pos, nrm: m.nrm, tri: m.tri, tag: m.tag, deco: m.deco }; }); this.gone = []; this.fresh = []; }
    const q = this.blender; msg.info = { read: this.read, pieces: this.pieces.reduce((s, p) => s + (p ? 1 : 0), 0), blender: q && { on: !!q.on, rpm: q.rpm, speed: q.speed }, busy: !!this.busy, queue: this.queue?.length || 0, mix: [...this.ledger.values()], oven: this.oven?.info(), pasta: this.pasta.on ? this.pasta.info() : undefined }; if (this.pasta.on) msg.pasta = this.pasta.frame(transfer);
    return msg;
  }
  // After a reload of the page's side everything has to be sent again.
  resend() { this.newKinds = this.kinds.map((_, k) => k); this.fresh = this.pieces.flatMap((p, i) => (p ? [i] : [])); this.gone = []; }

  snapshot() { return this.pieces.flatMap((p, i) => (p ? [{ p: { ...p, stain: Array.from(this.ST.subarray(i * 4, i * 4 + 4)) }, s: this.state(i) }] : [])); }
  restore(list) { for (let i = 0; i < this.pieces.length; i++) this.remove(i); for (const { p, s } of list) { const k = this.kind(p.food.id); if (k >= 0) this.place({ ...p, kind: k }, s); } }
}
