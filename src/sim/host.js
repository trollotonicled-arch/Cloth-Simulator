// Message-driven simulation host. Identical whether it runs in a worker or on the main thread.
import { ClothSim, SHEET_STRIDE } from './cloth.js';

const UNDO = new Set(['cutting', 'slice', 'strike', 'serve', 'blend', 'rinse']);      // what a cook might want to take back
export function createHost(post) {
  let sim = null, ready = null, sentTopo = -1, pinsDirty = true, wasWet = true, seq = 0, hits = 0;
  const pool = [], waterPool = []; let bodyWas = false, foodWas = false;

  const topology = () => {
    const { nv, nt } = sim, nb = sim.x.getNBE();
    const uv = sim.R.slice(0, nv * 4);
    for (let i = 0; i < nv; i++) uv[i * 4] -= uv[i * 4 + 2] * SHEET_STRIDE;
    if (!nt) return { tri: new Int32Array(0), edges: new Int32Array(0), uv, nv, hand: 1, meta: { w: 1, h: 1 } };
    const [a, b, c] = sim.TR, R = sim.R;
    const hand = Math.sign((R[b * 4] - R[a * 4]) * (R[c * 4 + 1] - R[a * 4 + 1]) - (R[b * 4 + 1] - R[a * 4 + 1]) * (R[c * 4] - R[a * 4])) || 1;
    const s = sim.scene.sheets[0];
    return { tri: sim.TR.slice(0, nt * 3), edges: sim.BE.slice(0, nb * 4), uv, nv, hand, meta: s.kind === 'disc' ? { w: s.r * 2, h: s.r * 2 } : { w: s.w, h: s.h } };
  };

  const frame = (ms = 0, steps = 0) => {
    const n = sim.nv * 4;
    let buf = pool.pop();
    if (!buf || buf.byteLength < n * 12) buf = new ArrayBuffer(Math.ceil(n * 1.15) * 12);
    const f = new Float32Array(buf);
    f.set(sim.O.subarray(0, n), 0); f.set(sim.N.subarray(0, n), n); f.set(sim.T.subarray(0, n), n * 2);
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < n; i += 4) for (let a = 0; a < 3; a++) { const v = f[i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    const msg = { type: 'frame', buf, nv: sim.nv, box: n ? [...lo, ...hi] : null, spacing: sim.spacing, stats: { ...sim.stats(), ms, steps }, seq: seq++ }, transfer = [buf];
    if (sentTopo !== sim.topo) { sentTopo = sim.topo; msg.topo = topology(); transfer.push(msg.topo.tri.buffer, msg.topo.edges.buffer, msg.topo.uv.buffer); pinsDirty = true; }
    if (pinsDirty) { pinsDirty = false; const p = []; for (let i = 0; i < sim.nv; i++) if (sim.FL[i] & 1) p.push(i); msg.pins = p; }
    if (sim.collidersDirty) { sim.collidersDirty = false; msg.solids = describe(); }
    const nf = sim.x.getNF() ? sim.x.waterFrame() : 0;
    if (nf || wasWet) {
      let w = waterPool.pop();
      if (!w || w.byteLength < nf * 16) w = new ArrayBuffer(Math.ceil(nf * 1.2 + 256) * 16);
      const a = new Float32Array(w), F = sim.FO, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      a.set(F.subarray(0, nf * 4));
      for (let i = 0; i < nf * 4; i += 4) for (let k = 0; k < 3; k++) { const v = a[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      msg.water = { buf: w, n: nf, d: sim.water.d, tank: sim.water.tank, box: [...lo, ...hi] }; transfer.push(w);
      if (sim.WP[sim.WI.mix] > 0.5) { const m = sim.fluid.FK.slice(0, nf * 4); msg.water.mix = m; transfer.push(m.buffer); }      // the colour each drop carries
      wasWet = nf > 0;
    }
    const tr = new Float32Array(sim.colliders.length * 7);
    sim.colliders.forEach((c, i) => { tr.set(c.pos, i * 7); tr.set(c.quat, i * 7 + 3); });
    msg.tr = tr;
    msg.undo = sim.undoStack.length;
    if (sim.person) msg.body = sim.person.frame(transfer); else if (bodyWas) msg.body = null;
    bodyWas = !!sim.person;
    if (sim.kitchen.active) msg.food = sim.kitchen.frame(transfer); else if (foodWas) msg.food = null;
    foodWas = sim.kitchen.active;
    post(msg, transfer);
  };
  const describe = () => sim.colliders.map(({ type, dims, pos, quat, mat, sdf, scale, ball, face, vessel, shape, kitchen, tint, color, on }) => ({ type, dims, pos, quat, mat, sdf, scale, ball, face, vessel, shape, kitchen, tint, color, on }));

  const commands = {
    params: (m) => { if (m.paint) sim.scenePaint = m.paint; if (m.body) sim.setBody(m.body); sim.setParams(m.params); },
    bodyData: (m) => { sim.people[m.d.sex] = m.d; }, body: (m) => sim.person?.act(m),
    load(m) {
      sim.person = null; if (m.paint) sim.scenePaint = m.paint; if (m.body) sim.setBody(m.body); if (m.params) sim.setParams(m.params);
      sim.load(m.scene, m.res, m.detail || 1); sentTopo = -1; sim.collidersDirty = true; wasWet = true;
      // give the scene a head start, so that it opens mid-motion
      const t = performance.now(), warm = m.warm || 0;
      for (let i = 0; i < warm; i++) sim.step(1 / 60);
      const ms = (performance.now() - t) / (warm || 1);
      sim.x.computeFrame(); frame();
      post({ type: 'loaded', scene: m.scene, res: m.res, ms, nv: sim.nv });
    },
    tick(m) {
      if (m.buf) pool.push(m.buf);
      if (m.wbuf) waterPool.push(m.wbuf);
      if (m.bbuf && sim.person) sim.person.pool.push(m.bbuf);
      if (m.viewer && sim.person) sim.person.human.viewer = m.viewer;
      const t = performance.now();
      for (let i = 0; i < m.steps; i++) sim.step(m.dt);
      if (m.steps || m.force) { sim.x.computeFrame(); frame(performance.now() - t, m.steps); }
      else post({ type: 'idle' });
    },
    cutBegin: (m) => { hits = 0; sim.cutBegin(m.front); },
    cut: (m) => { const n = sim.cutSegment(m.eye, m.a, m.b); hits += n; if (n) post({ type: 'cut', n }); },
    cutEnd: () => { if (hits) sim.sweepCrumbs(); else sim.undoStack.pop(); },      // a stroke that missed leaves nothing to undo
    cutPath: (m) => { sim.cutBegin(m.front); let n = 0; for (let i = 1; i < m.dirs.length; i++) n += sim.cutSegment(m.eye, m.dirs[i - 1], m.dirs[i]); if (n) sim.sweepCrumbs(); else sim.undoStack.pop(); post({ type: 'cut', n }); },
    sealBegin: () => { hits = 0; sim.pushUndo(); },
    seal: (m) => { for (const d of m.dirs) hits += sim.seal(m.eye, d, m.r); },
    sealEnd: () => { if (!hits) sim.undoStack.pop(); post({ type: 'sealed', n: hits }); },
    sealAll: () => { sim.pushUndo(); const n = sim.sealAll(); if (!n) sim.undoStack.pop(); post({ type: 'sealed', n, all: true }); },
    undo: () => sim.undo(), drain: () => { sim.x.waterClear(); wasWet = true; },
    grab: (m) => sim.grabBegin(m.p, m.r), drag: (m) => sim.grabMove(m.p), drop: () => sim.grabEnd(),
    pin: (m) => { sim.pin(m.p, m.r, m.mode); pinsDirty = true; }, unpinAll: () => { sim.unpinAll(); pinsDirty = true; },
    blow: (m) => sim.blow(m.on ? m : null),
    pour: (m) => sim.pour(m.on ? m : null),
    food: (m) => { if (UNDO.has(m.act) && !(m.act === 'blend' && !m.on)) sim.pushUndo(); sim.kitchen[m.act]?.(m); }, addFood: (m) => { sim.kitchen.add(m.food, m.pos, m); },
    ball: (m) => sim.throwBall(m.pos, m.vel, m.r, m.mass, m.mat),
  };

  const run = async (m) => {
    if (m.type === 'init') { ready = ClothSim.create().then((s) => { sim = s; post({ type: 'ready', maxV: s.maxV }); }); return ready; }
    await ready;
    try { commands[m.type](m); } catch (e) { post({ type: 'error', message: String((e && e.stack) || e) }); }
  };
  Object.defineProperty(run, 'sim', { get: () => sim }); return run;      // for the tests
}
