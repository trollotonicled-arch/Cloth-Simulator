// JS wrapper around the WASM solver. Runs in the worker, and in Node for the tests.
import { WASM_BASE64 } from './cloth-wasm.js';
import { sceneById } from './scenes.js';
import { bakeSDF } from './sdf.js';
import { BodyLink } from '../body/link.js';
import { distance } from '../body/ragdoll.js';
import { Kitchen } from '../food/kitchen.js';
import { shapeOf } from '../food/vessels.js';
import { liquidById, paintOf } from '../food/liquids.js';

// Mirrors the PR_* enum in cloth.c.
const PR = ['gravity', 'substeps', 'density', 'kWarp', 'kWeft', 'kShear', 'kBend', 'damp', 'bendDamp', 'windX', 'windY', 'windZ',
  'gust', 'turb', 'turbScale', 'cd', 'cf', 'friction', 'self', 'selfThick', 'selfFric', 'thick', 'tear', 'tearRate', 'plastic',
  'yield', 'lra', 'floor', 'floorFriction', 'compress', 'vmax', 'spacing', 'blowOn', 'blowX', 'blowY', 'blowZ', 'blowDX', 'blowDY',
  'blowDZ', 'blowSpeed', 'stretchDamp', 'taut'];
const PI_ = Object.fromEntries(PR.map((k, i) => [k, i]));
// Mirrors the WP_* enum in water.c.
const WP = ['spacing', 'viscosity', 'tension', 'waterWeight', 'seep', 'absorb', 'dryTime', 'clothDrag', 'pushX', 'pushZ', 'budget', 'floorLife', 'reach', 'pump', 'soak', 'foamRate', 'wallDrag', 'cling', 'keepX', 'keepZ', 'keepR', 'mix', 'blend'];
const WI = Object.fromEntries(WP.map((k, i) => [k, i]));
const EMITTERS = 4, POUR = 3;       // the last emitter belongs to the pour tool

// Sheets sit side by side in material space so that rest distances never alias.
export const SHEET_STRIDE = 8;
const F_PIN = 1, F_BORDER = 2, GROUPS = 8, MAXCOL = 48;

function decodeBase64(s) {
  if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64');
  const b = atob(s), a = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
  return a;
}

export const DEFAULTS = {
  gravity: 9.81, substeps: 18, density: 0.15, kWarp: 3000, kWeft: 3000, kShear: 60, kBend: 1.5e-5, damp: 0.12, bendDamp: 0.004,
  windSpeed: 0, windDir: 0, windLift: 0, gust: 0.5, turb: 0, turbScale: 0.6, cd: 1.3, cf: 0.05, friction: 0.45, selfCollision: true,
  selfThick: 0.006, selfFric: 0.35, thick: 0.004, tear: false, tearLimit: 0.25, tearRate: 24, plastic: 0, yield: 0.5, lra: true,
  floor: true, floorFriction: 0.5, compress: 12, vmax: 14, stretchDamp: 0, taut: 0,
  waterLevel: 1, viscosity: 1.2, tension: 20, waterWeight: 1, seep: 0, absorb: 3, dryTime: 30, clothDrag: 0.25, cling: 0.3, wallDrag: 0, soak: 1.2, foamRate: 6,
  waves: 0, wavePeriod: 1.3, flow: 1, floorLife: 6,
};

// Four panes of glass around the water. The cloth meets them as ordinary boxes.
function tankWalls({ min, max, wall = 0.01 }) {
  const h = (max[1] - min[1]) / 2, y = min[1] + h, x = (min[0] + max[0]) / 2, z = (min[2] + max[2]) / 2, w = (max[0] - min[0]) / 2, d = (max[2] - min[2]) / 2, t = wall / 2;
  const pane = (hx, hz, px, pz, face) => ({ type: 1, dims: [hx, h, hz, Math.min(t, 0.002)], pos: [px, y, pz], quat: [0, 0, 0, 1], mat: 'glass', face, friction: 0.3 });
  return [pane(t, d + wall, min[0] - t, z, [-1, 0, 0]), pane(t, d + wall, max[0] + t, z, [1, 0, 0]), pane(w, t, x, min[2] - t, [0, 0, -1]), pane(w, t, x, max[2] + t, [0, 0, 1])];
}

export class ClothSim {
  static async create() {
    const { instance } = await WebAssembly.instantiate(decodeBase64(WASM_BASE64), {});
    return new ClothSim(instance.exports);
  }

  constructor(x) {
    this.x = x;
    const m = x.memory.buffer, nv = x.getMaxV(), nt = x.getMaxT();
    const f = (p, n) => new Float32Array(m, p, n);
    this.P = f(x.ptrP(), nv * 4); this.Q = f(x.ptrQ(), nv * 4); this.V = f(x.ptrV(), nv * 4);
    this.N = f(x.ptrN(), nv * 4); this.T = f(x.ptrTG(), nv * 4); this.O = f(x.ptrOP(), nv * 4);
    this.R = f(x.ptrRS(), nv * 4); this.PL = f(x.ptrPL(), nv * 4);
    this.FL = new Uint8Array(m, x.ptrFL(), nv);
    this.TR = new Int32Array(m, x.ptrTR(), nt * 3);
    this.BE = new Int32Array(m, x.ptrBE(), (nv + nt) * 4);
    this.UF = new Int32Array(m, x.ptrUF(), nv);
    this.MKA = new Int32Array(m, x.ptrMKA(), 65536); this.MKB = new Int32Array(m, x.ptrMKB(), 65536);
    this.ZA = new Int32Array(m, x.ptrZA(), 16384); this.ZB = new Int32Array(m, x.ptrZB(), 16384);
    this.PR = f(x.ptrPR(), 48);
    this.CO = f(x.ptrCO(), MAXCOL * 32);
    this.GP = f(x.ptrGP(), GROUPS * 8); this.GR = f(x.ptrGR(), GROUPS * 8);
    this.SDF = f(x.ptrSDF(), x.getMaxSDF());
    this.maxF = x.getMaxF();
    this.FP = f(x.ptrFP(), this.maxF * 4); this.FV = f(x.ptrFV(), this.maxF * 4); this.FO = f(x.ptrFO(), this.maxF * 4);
    this.fluid = { FK: f(x.ptrFK(), this.maxF * 4), FM: f(x.ptrFM(), this.maxF * 4) };
    this.WP = f(x.ptrWP(), 32); this.TK = f(x.ptrTK(), 8); this.EM = f(x.ptrEMT(), EMITTERS * 12); this.WT = f(x.ptrWT(), nv);
    const ns = x.getMaxSkin() * 4; this.SK0 = f(x.ptrSK0(), ns); this.SK1 = f(x.ptrSK1(), ns); this.SKN = f(x.ptrSKN(), ns); this.HIT = f(x.ptrHIT(), MAXCOL * 8);
    this.maxV = nv; this.maxT = nt;
    this.people = {}; this.person = null; this.bodyParams = {};      // prepared data per sex, the one in the scene, and their settings
    this.p = { ...DEFAULTS };
    this.colliders = [];
    this.undoStack = []; this.crumbs = [];
    this.topo = 0;
    this.time = 0;
    this.sdfCache = new Map();
    this.WI = WI; this.scenePaint = paintOf(liquidById('water')); this.kitchen = new Kitchen(this);
  }

  // ------------------------------------------------------------- parameters
  setParams(p) {
    const before = this.p;
    this.p = { ...this.p, ...p };
    this.writeParams(); this.bodyChanged();
    const mat = ['density', 'kWarp', 'kWeft', 'kShear', 'plastic'].some((k) => before[k] !== this.p[k]);
    if ((before.lra !== this.p.lra || before.taut !== this.p.taut) && this.nv) this.x.refreshPins();
    if (mat && this.nv) this.x.refreshMaterial();
  }

  setBody(p) { this.bodyParams = { ...this.bodyParams, ...p }; this.bodyChanged(); }
  bodyChanged() { if (this.person) this.person.human.setParams({ ...this.bodyParams, wind: this.p.windSpeed, gravity: Math.max(0, this.p.gravity), floor: this.p.floor }); }

  writeParams() {
    const p = this.p, w = (k, v) => { this.PR[PI_[k]] = v; };
    for (const k of PR) if (k in p && typeof p[k] === 'number') w(k, p[k]);
    const a = (p.windDir * Math.PI) / 180, e = (p.windLift * Math.PI) / 180;
    w('windX', Math.cos(a) * Math.cos(e) * p.windSpeed);
    w('windY', Math.sin(e) * p.windSpeed);
    w('windZ', -Math.sin(a) * Math.cos(e) * p.windSpeed);
    w('self', p.selfCollision ? 1 : 0); w('lra', p.lra ? 1 : 0); w('floor', p.floor ? 1 : 0);
    w('tear', p.tear ? p.tearLimit : 0);
    w('spacing', this.spacing || 0.012);
    for (const k of WP) if (k in p) this.WP[WI[k]] = p[k];
  }

  // ------------------------------------------------------------------ water
  // Spacing follows the mesh resolution: the particle count grows like the number of cloth points.
  loadWater(def, res, detail) {
    const w = this.water = { d: 0.017, budget: 9000, ...def }, W = (k, v) => { this.WP[WI[k]] = v; };
    w.d *= (128 / res) ** (2 / 3) / detail;
    w.budget = Math.min(this.maxF, Math.round(w.budget * (def?.d ?? 0.017) ** 3 / w.d ** 3));
    W('spacing', w.d); W('budget', w.budget); W('reach', w.reach || 1.9); W('pump', w.pump ? 1 : 0); W('pushX', 0); W('pushZ', 0);
    this.TK.fill(0); this.EM.fill(0);
    if (w.tank) { const { min, max, wall = 0.01 } = w.tank; this.TK.set([1, ...min, ...max, wall]); }
    for (let k = 0; k < 8; k++) this.kitchen.paint(k, this.scenePaint);
    W('mix', w.mix ? 1 : 0); W('blend', 0); this.x.waterReset();
    W('keepX', w.keep?.x || 0); W('keepZ', w.keep?.z || 0); W('keepR', w.keep?.r || 0);
    for (const { min, max, vel = [0, 0, 0], fixed, round } of w.fill || []) {
      const top = fixed ? max[1] : Math.min(min[1] + (max[1] - min[1]) * this.p.waterLevel, w.tank && !w.keep ? w.tank.max[1] - w.d : 9);
      this.x.waterFill(...min, max[0], top, max[2], ...vel, round ? 1 : 0);
    }
    if (w.fill) this.x.waterRelax(25);
    if (w.keep) { w.full = this.x.waterKept(); w.low = false; }
    this.runWater();
  }
  // Emitters switch on and off with the scene clock; waves rock the water sideways.
  runWater() {
    const w = this.water, t = this.time; if (!w) return;
    // a float valve: the vessel is topped up when it has lost water, until it is full again
    if (w.keep) { const n = this.x.waterKept(); w.low = n < w.full * (w.low ? 0.995 : 0.965); }
    (w.emitters || []).forEach((e, i) => {
      const [a, b] = e.on || [0, 1e9], on = t >= a && t < b && this.p.flow > 0 && (!w.keep || w.low), s = e.speed * Math.max(this.p.flow, 0.05) ** 0.5;
      this.EM.set([on ? 1 : 0, ...e.pos, ...e.dir, e.r * Math.max(this.p.flow, 0.05) ** 0.25, s], i * 12); this.EM[i * 12 + 10] = e.spread ?? 0.1;
    });
    const a = this.p.waves + (w.waves || 0), T = this.p.wavePeriod;
    this.WP[WI.pushX] = a ? a * Math.sin((2 * Math.PI * t) / T) : 0; this.WP[WI.pushZ] = a ? a * 0.35 * Math.sin((2 * Math.PI * t) / (T * 1.37)) : 0;
  }
  // From here on every drop has its own colour and thickness. Until now all of them were the liquid of the scene.
  startMix() {
    if (this.WP[WI.mix]) return; this.WP[WI.mix] = 1; const { FK, FM } = this.fluid, s = this.scenePaint;
    for (let i = 0, n = this.x.getNF() * 4; i < n; i += 4) { FK.set(s.slice(0, 4), i); FM.set(s.slice(4), i); }
  }
  pour(q) {
    const o = POUR * 12; if (q?.liquid) { this.startMix(); this.kitchen.paint(POUR, paintOf(liquidById(q.liquid))); } else if (q) this.kitchen.paint(POUR, this.scenePaint);
    this.EM[o] = q ? 1 : 0;
    if (q) { this.EM.set([1, ...q.pos, ...q.dir, q.r, q.speed], o); this.EM[o + 10] = 0.12; }
  }

  // ------------------------------------------------------------------ scene
  load(sceneId, res = 128, detail = 1) {
    const def = sceneById(sceneId), who = def.person && (this.people[this.bodyParams.sex] || Object.values(this.people)[0]); this.x.setSkin(0);
    if (def.person && !who) throw new Error('The body data has not arrived');
    this.person = who ? new BodyLink(this, who, def.person, this.bodyParams) : null; const s = def.build(this.person);
    this.def = def; this.scene = s; this.time = 0; this.undoStack = []; this.crumbs = [];
    this.x.grabEnd(); this.x.setMarks(0); this.x.setNZip(0); this.blow(null);
    this.shots = (s.shots || []).map((q) => ({ ...q })); this.kitchen.reset();

    // One spacing for every sheet keeps the solver conditioning uniform.
    let area = 0;
    for (const q of s.sheets) area += q.kind === 'disc' ? Math.PI * (q.r * q.r - (q.hole || 0) ** 2) : q.w * q.h;
    this.spacing = area ? Math.sqrt(area) / (res * (def.meshScale || 1)) : 0.02;
    this.nv = 0; this.nt = 0;
    s.sheets.forEach((q, i) => (q.kind === 'disc' ? this.addDisc(q, i) : this.addRect(q, i)));
    this.Q.set(this.P.subarray(0, this.nv * 4));
    this.V.fill(0, 0, this.nv * 4);

    this.GP.fill(0); this.GR.fill(0);
    for (let g = 0; g < GROUPS * 2; g++) this.GR[g * 4 + 3] = 1;
    for (const [g, t] of Object.entries(s.groups || {})) { this.group(+g, t.pos, t.quat); this.group(+g, t.pos, t.quat, true); }

    this.setSceneColliders([...(s.water?.tank ? tankWalls(s.water.tank) : []), ...(s.colliders || [])]);
    this.writeParams();
    this.x.setCounts(this.nv, this.nt);
    this.x.setTime(0);
    if (s.animate) { this.animate(0); this.settleKinematics(); }
    if (this.person) { this.person.attach(s); this.bodyChanged(); }
    this.loadWater(s.water, res, detail); this.kitchen.setup(s.kitchen);
    this.x.rebuild();
    this.x.computeFrame();
    this.topo++;
    return this;
  }

  addVertex(sheet, u, v, pos, pin, border, inset) {
    const i = this.nv++;
    if (i >= this.maxV) throw new Error('Too many vertices for this resolution');
    this.R.set([u + sheet * SHEET_STRIDE, v, sheet, inset], i * 4);   // w = distance to the hem
    this.P.set([pos[0], pos[1], pos[2], 0], i * 4);
    this.FL[i] = (pin >= 0 ? F_PIN : 0) | (border ? F_BORDER : 0);
    if (pin >= 0) {
      // Grouped pins live in the frame of their group.
      const g = (this.scene.groups || {})[pin];
      const o = pin && g ? g.pos : [0, 0, 0];
      this.PL.set([pos[0] - o[0], pos[1] - o[1], pos[2] - o[2], pin], i * 4);
    } else this.PL.set([0, 0, 0, 0], i * 4);
    return i;
  }

  addTri(a, b, c) { this.TR.set([a, b, c], this.nt++ * 3); }

  addRect(s, k) {
    const nx = Math.max(4, Math.round(s.w / this.spacing)), ny = Math.max(4, Math.round(s.h / this.spacing));
    const base = this.nv;
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const u = (i / nx) * s.w, v = (j / ny) * s.h;
      this.addVertex(k, u, v, s.map(u, v, s.w, s.h), s.pin ? s.pin(u, v) : -1, i === 0 || j === 0 || i === nx || j === ny, Math.min(u, s.w - u, v, s.h - v));
    }
    // Alternating diagonals remove the directional bias of a regular triangulation.
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = base + j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      if ((i + j) & 1) { this.addTri(a, c, b); this.addTri(b, c, d); } else { this.addTri(a, c, d); this.addTri(a, d, b); }
    }
  }

  addDisc(s, k) {
    // Concentric rings, each with a vertex count matched to its circumference.
    const h0 = s.hole || 0, rings = Math.max(4, Math.round((s.r - h0) / (this.spacing * 0.95)));
    const start = [], count = [];
    const put = (r, a, edge) => {
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      return this.addVertex(k, x + s.r, z + s.r, s.map(x, z), s.pin ? s.pin(x, z) : -1, edge, h0 ? Math.min(s.r - r, r - h0) : s.r - r);
    };
    for (let j = 0; j <= rings; j++) {
      const r = h0 + ((s.r - h0) * j) / rings;
      const n = r < 1e-6 ? 1 : Math.max(6, Math.round((2 * Math.PI * r) / this.spacing));
      start.push(this.nv); count.push(n);
      for (let i = 0; i < n; i++) put(r, ((i + (j & 1) * 0.5) / n) * Math.PI * 2, j === rings || (h0 > 0 && j === 0));
    }
    for (let j = 0; j < rings; j++) {
      const n0 = count[j], n1 = count[j + 1], a = start[j], b = start[j + 1];
      const o0 = (j & 1) * 0.5, o1 = ((j + 1) & 1) * 0.5;
      if (n0 === 1) { for (let i = 0; i < n1; i++) this.addTri(a, b + ((i + 1) % n1), b + i); continue; }
      let p = 0, q = 0;
      while (p < n0 || q < n1) {
        const ap = (p + 1 + o0) / n0, aq = (q + 1 + o1) / n1;
        if (q >= n1 || (p < n0 && ap < aq)) { this.addTri(a + (p % n0), a + ((p + 1) % n0), b + (q % n1)); p++; }
        else { this.addTri(a + (p % n0), b + ((q + 1) % n1), b + (q % n1)); q++; }
      }
    }
  }

  // -------------------------------------------------------------- colliders
  setSceneColliders(list) {
    // Colliders that never touch the cloth are left to the renderer.
    this.colliders = list.map((c) => ({ ...c }));
    this.solid = [];
    this.CO.fill(0);
    for (const c of this.colliders) if (!c.ghost) this.addSolid(c);
    // Rails, posts, pipes and ovens stop everything but the cloth that hangs from them. Spouts let their own water out.
    const spouts = (this.scene?.water?.emitters || []).map((e) => e.pos);
    for (const c of this.colliders) if (c.ghost && c.type < 5 && c.pos[1] > -5 && !(c.slat || c.handle || c.lid || c.blade !== undefined || c.element) && this.solid.length < MAXCOL - 6 && !spouts.some((q) => distance(c, ...q) < 0.05)) { const i = this.addSolid(c); if (i >= 0) this.CO[i * 32 + 30] = 1; }
    this.x.setColliders(this.solid.length);
  }

  addSolid(c) {
    const i = this.solid.length, o = i * 32, C = this.CO;
    if (i >= MAXCOL) return -1;
    if (c.type === 5) {
      const key = `${c.sdf}:${c.scale}`;
      if (!this.sdfCache.has(key)) this.sdfCache.set(key, bakeSDF(c.sdf, c.scale, this.x.getMaxSDF()));
      const g = this.sdfCache.get(key);
      this.SDF.set(g.data);
      this.x.setSDF(...g.n, ...g.o, g.h);
      C[o + 1] = 0;
    } else if (c.type === 6) {
      const q = shapeOf(c.vessel); c.dims = [this.kitchen.profile(c.vessel), Math.hypot(q.R, q.H), q.R, q.H]; C.set(c.dims, o + 1);
    } else C.set(c.dims, o + 1);
    C[o] = c.type;
    C.set(c.pos, o + 5); C.set(c.quat, o + 8); C.set(c.pos, o + 12); C.set(c.quat, o + 15);
    C[o + 19] = c.friction ?? 1; C[o + 20] = c.mass ? 1 : 0; C[o + 21] = c.mass || 0;
    if (c.vel) C.set(c.vel, o + 22);
    C[o + 25] = 1; C[o + 27] = c.mat === 'glass' ? 2 : c.base ? 1 : 0;
    c.slot = i;
    this.solid.push(c);
    return i;
  }

  throwBall(pos, vel, r = 0.09, mass = 2, mat = 'lacquer') {
    const c = { type: 0, dims: [r, 0, 0, 0], pos, quat: [0, 0, 0, 1], mass, vel, mat, ball: true };
    if (this.solid.length < MAXCOL) { this.colliders.push(c); this.addSolid(c); }
    else {
      // recycle the oldest ball
      const old = this.solid.filter((q) => q.ball).sort((a, b) => (a.born || 0) - (b.born || 0))[0];
      if (!old) return;
      Object.assign(old, { dims: c.dims, mass, vel, mat, pos });
      const o = old.slot * 32;
      this.CO.set(c.dims, o + 1); this.CO.set(pos, o + 5); this.CO.set(pos, o + 12); this.CO.set(vel, o + 22); this.CO[o + 21] = mass;
      old.born = this.time;
    }
    c.born = this.time;
    this.x.setColliders(this.solid.length);
    this.collidersDirty = true;
  }

  group(g, pos, quat, prev = false) {
    const o = (prev ? g : GROUPS + g) * 4;
    this.GP.set(pos, o); this.GR.set(quat, o);
  }

  animate(t) {
    if (!this.scene.animate) return;
    this.scene.animate(t, {
      group: (g, p, q) => this.group(g, p, q),
      collider: (i, p, q) => {
        const c = this.colliders[i + (this.scene.water?.tank ? 4 : 0)];
        c.pos = p; c.quat = q;
        if (c.slot !== undefined) { this.CO.set(p, c.slot * 32 + 5); this.CO.set(q, c.slot * 32 + 8); }
      },
    });
  }

  settleKinematics() {
    for (let g = 0; g < GROUPS * 4; g++) { this.GP[g] = this.GP[GROUPS * 4 + g]; this.GR[g] = this.GR[GROUPS * 4 + g]; }
    for (const c of this.solid) { const o = c.slot * 32; for (let a = 0; a < 7; a++) this.CO[o + 12 + a] = this.CO[o + 5 + a]; }
  }

  // ------------------------------------------------------------------- step
  step(dt = 1 / 60) {
    this.time += dt;
    this.animate(this.time); this.runWater();
    for (const s of this.shots) if (!s.done && this.time >= s.t) { s.done = true; this.throwBall(s.pos.slice(), s.vel.slice(), s.r, s.mass, s.mat); }
    if (this.person) this.person.before(dt); this.kitchen.before(dt);
    const nv = this.x.getNV();
    const r = this.x.step(dt); if (this.person) this.person.after(dt); this.kitchen.after(dt);
    if (this.x.getNV() !== nv || r > 0) this.syncCounts();
    if (r < 0) this.unstable = (this.unstable || 0) - r;
    for (const c of this.solid) if (c.mass) { const o = c.slot * 32; c.pos = Array.from(this.CO.subarray(o + 5, o + 8)); c.quat = Array.from(this.CO.subarray(o + 8, o + 12)); }
    return r;
  }

  syncCounts() { this.nv = this.x.getNV(); this.nt = this.x.getNT(); this.topo++; }

  // ---------------------------------------------------------------- editing
  snapshot() {
    const n = this.nv * 4, m = this.x.getNMark();
    return {
      nv: this.nv, nt: this.nt, P: this.P.slice(0, n), V: this.V.slice(0, n), R: this.R.slice(0, n), PL: this.PL.slice(0, n),
      FL: this.FL.slice(0, this.nv), WT: this.WT.slice(0, this.nv), TR: this.TR.slice(0, this.nt * 3), A: this.MKA.slice(0, m), B: this.MKB.slice(0, m), crumbs: this.crumbs.slice(), food: this.kitchen.snapshot(), pasta: this.kitchen.pasta.snapshot(),
    };
  }

  pushUndo() { this.undoStack.push(this.snapshot()); if (this.undoStack.length > 12) this.undoStack.shift(); }

  undo() {
    const s = this.undoStack.pop();
    if (!s) return false;
    this.x.grabEnd(); this.x.setNZip(0);
    this.P.set(s.P); this.Q.set(s.P); this.V.set(s.V); this.R.set(s.R); this.PL.set(s.PL); this.FL.set(s.FL); this.WT.set(s.WT); this.TR.set(s.TR);
    this.MKA.set(s.A); this.MKB.set(s.B); this.x.setMarks(s.A.length);
    this.crumbs = s.crumbs; this.x.setCounts(s.nv, s.nt);
    this.x.rebuild();
    this.syncCounts(); this.kitchen.restore(s.food); this.kitchen.pasta.restore(s.pasta);
    return true;
  }

  // front: leave the layers behind the first one alone
  cutBegin(front = false) { this.pushUndo(); this.x.cutBegin(front ? 1 : 0); }
  cutSegment(eye, a, b) {
    const n = this.x.cutSegment(...eye, ...a, ...b);
    if (n) this.syncCounts();
    return n;
  }
  // Closes open edges near a ray; the solver draws them together and welds them over the next frames.
  seal(eye, dir, r) {
    this.returnCrumbs((x, y, z) => { const a = x - eye[0], b = y - eye[1], c = z - eye[2], t = a * dir[0] + b * dir[1] + c * dir[2]; return t > 0 && a * a + b * b + c * c - t * t < r * r; });
    const n = this.x.sealAt(...eye, ...dir, r);
    if (this.x.getNV() !== this.nv) this.syncCounts();
    return n;
  }
  sealAll() { this.returnCrumbs(() => true); const n = this.x.sealAll(); if (this.x.getNV() !== this.nv) this.syncCounts(); return n; }
  // Specks that were dropped where cuts crossed come back at the rim they belong to, or sealing would leave pinholes.
  returnCrumbs(near) {
    if (!this.crumbs.length || this.nv > this.maxV - 4096) return;
    const { P, R, BE } = this, key = (r, i) => `${r[i]},${r[i + 1]}`, rim = new Map();
    for (let e = 0, n = this.x.getNBE() * 4; e < n; e += 4) for (let k = 0; k < 2; k++) rim.set(key(R, BE[e + k] * 4), BE[e + k] * 4);
    const nv = this.nv;
    this.crumbs = this.crumbs.filter((c) => {
      const at = c.v.map((q) => rim.get(key(q.R, 0))), here = at.filter((i) => i !== undefined);
      if (here.length < 2 || here.filter((i) => near(P[i], P[i + 1], P[i + 2])).length < 2) return true;
      const mid = [0, 1, 2].map((k) => here.reduce((a, i) => a + P[i + k], 0) / here.length), base = this.nv;
      c.v.forEach((q, k) => {
        const i = this.nv++, o = i * 4, f = at[k], p = f === undefined ? mid : [P[f], P[f + 1], P[f + 2]];
        P.set([...p, 1], o); this.Q.set([...p, 1], o); this.V.fill(0, o, o + 4); R.set(q.R, o); this.PL.fill(0, o, o + 4); this.FL[i] = q.F; this.WT[i] = f === undefined ? 0 : this.WT[f >> 2];
      });
      for (const [a, b, d] of c.t) this.addTri(base + a, base + b, base + d);
      return false;
    });
    if (this.nv !== nv) { this.x.setCounts(this.nv, this.nt); this.x.rebuild(); this.syncCounts(); this.returnCrumbs(near); }      // the next speck may belong beside this one
  }
  // Drops the specks that self-crossing strokes leave behind: loose pieces smaller than about one mesh cell.
  sweepCrumbs() {
    const { TR, R, UF } = this, area = new Map();
    if (this.x.getNComp() < 2) return 0;
    for (let t = 0; t < this.nt * 3; t += 3) {
      const a = TR[t] * 4, b = TR[t + 1] * 4, c = TR[t + 2] * 4, k = UF[TR[t]];
      area.set(k, (area.get(k) || 0) + 0.5 * Math.abs((R[b] - R[a]) * (R[c + 1] - R[a + 1]) - (R[b + 1] - R[a + 1]) * (R[c] - R[a])));
    }
    const limit = 1.3 * this.spacing ** 2, drop = new Set([...area].filter(([, a]) => a < limit).map(([k]) => k));
    if (!drop.size) return 0;
    for (const k of drop) {
      const v = [], t = [], id = new Map();
      for (let i = 0; i < this.nv; i++) if (UF[i] === k) { id.set(i, v.length); v.push({ R: R.slice(i * 4, i * 4 + 4), F: this.FL[i] & F_BORDER }); }
      for (let q = 0; q < this.nt * 3; q += 3) if (UF[TR[q]] === k) t.push([id.get(TR[q]), id.get(TR[q + 1]), id.get(TR[q + 2])]);
      this.crumbs.push({ v, t });
    }
    const map = new Int32Array(this.nv).fill(-1); let n = 0, m = 0;
    for (let i = 0; i < this.nv; i++) if (!drop.has(UF[i])) map[i] = n++;
    for (let i = 0; i < this.nv; i++) {
      const j = map[i]; if (j < 0 || j === i) continue;
      for (const A of [this.P, this.Q, this.V, R, this.PL]) A.copyWithin(j * 4, i * 4, i * 4 + 4);
      this.FL[j] = this.FL[i]; this.WT[j] = this.WT[i];
    }
    for (let t = 0; t < this.nt * 3; t += 3) if (map[TR[t]] >= 0) { for (let k = 0; k < 3; k++) TR[m + k] = map[TR[t + k]]; m += 3; }
    let q = 0; const marks = this.x.getNMark();
    for (let i = 0; i < marks; i++) { const a = map[this.MKA[i]], b = map[this.MKB[i]]; if (a >= 0 && b >= 0) { this.MKA[q] = a; this.MKB[q++] = b; } }
    let z = 0; const zips = this.x.getNZip();
    for (let i = 0; i < zips; i++) { const a = map[this.ZA[i]], b = map[this.ZB[i]]; if (a < 0 || b < 0) this.ZA[i] = this.ZB[i] = -1; else { this.ZA[i] = a; this.ZB[i] = b; z++; } }
    if (z < zips) this.x.setNZip(0);      // a zip lost its partner: whatever is still open can be sealed again
    this.x.setMarks(q); this.x.setCounts(n, m / 3); this.x.rebuild(); this.syncCounts();
    return drop.size;
  }
  grabBegin(p, r) { return this.x.grabBegin(p[0], p[1], p[2], r); }
  grabMove(p) { this.x.grabMove(p[0], p[1], p[2]); }
  grabEnd() { this.x.grabEnd(); }
  pin(p, r, mode = 0) { return this.x.pinNear(p[0], p[1], p[2], r, mode); }
  unpinAll() { this.x.unpinAll(); }
  blow(b) {
    const w = (k, v) => { this.PR[PI_[k]] = v; };
    w('blowOn', b ? 1 : 0);
    if (b) { w('blowX', b.o[0]); w('blowY', b.o[1]); w('blowZ', b.o[2]); w('blowDX', b.d[0]); w('blowDY', b.d[1]); w('blowDZ', b.d[2]); w('blowSpeed', b.speed); }
  }

  stats() {
    const x = this.x;
    return { nv: this.nv, nt: this.nt, pieces: x.getNComp(), pairs: x.getNPair(), contacts: x.getContacts(), strain: x.getStrain(), energy: x.getEnergy(), torn: x.getTorn(), time: this.time, water: x.getNF() };
  }
}
