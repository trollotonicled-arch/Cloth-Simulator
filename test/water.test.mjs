// Water on its own, and water together with cloth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ClothSim, DEFAULTS } from '../src/sim/cloth.js';
import { sceneById } from '../src/sim/scenes.js';
import { fabricById } from '../src/fabrics.js';

const start = async (id, extra = {}, res = 96) => {
  const s = await ClothSim.create(), c = sceneById(id), phys = Object.fromEntries(Object.entries(fabricById(c.fabric).phys).filter(([k]) => k in DEFAULTS));
  s.setParams({ ...DEFAULTS, ...phys, ...c.params, ...extra }); s.load(id, res); return s;
};
const run = (s, n) => { for (let i = 0; i < n; i++) s.step(1 / 60); };
const drops = (s) => Array.from({ length: s.x.getNF() }, (_, i) => Array.from(s.FP.subarray(i * 4, i * 4 + 3)));
const speed = (s) => { const n = s.x.getNF(); let v = 0; for (let i = 0; i < n; i++) v += Math.hypot(s.FV[i * 4], s.FV[i * 4 + 1], s.FV[i * 4 + 2]); return v / n; };
const inside = ([x, , z], { min, max }) => x > min[0] && x < max[0] && z > min[2] && z < max[2];

test('a tank keeps its water, at the right level, and it comes to rest', async () => {
  const s = await start('splash'), t = s.water.tank, n = s.x.getNF(), f = sceneById('splash').build().water.fill[0];
  run(s, 330); const p = drops(s), wet = p.filter((q) => inside(q, t));
  assert.equal(p.length, n, 'no particle disappears'); assert.ok(wet.length > n * 0.985, `${n - wet.length} of ${n} splashed out`);
  const volume = f.max.reduce((a, v, k) => a * (v - f.min[k]), 1), area = (t.max[0] - t.min[0]) * (t.max[2] - t.min[2]) - 3 * Math.PI * 0.035 ** 2;
  // thickness of the layer: particle centres, plus half a spacing above and below (they rest a small gap above the floor)
  const y = wet.map((q) => q[1]).sort((m, n) => m - n), thick = y[Math.floor(y.length * 0.98)] - y[Math.floor(y.length * 0.02)] + s.water.d, want = (volume / area) * (wet.length / n);
  assert.ok(Math.abs(thick / want - 1) < 0.08, `layer ${thick.toFixed(3)} m, expected ${want.toFixed(3)} m`);
  assert.ok(speed(s) < 0.09, `still moving at ${speed(s).toFixed(3)} m/s`);
});

test('a cloth sling holds water until it is cut, then empties', async () => {
  const s = await start('sling'), n = s.x.getNF(); run(s, 100);
  const y = Math.min(...Array.from({ length: s.nv }, (_, i) => s.P[i * 4 + 1])), below = () => drops(s).filter((q) => q[1] < y - 0.02).length / n, leak = below();
  assert.ok(leak < 0.05, `${(leak * 100).toFixed(1)}% leaked through whole cloth`);
  // slice across the lowest point, seen from below
  const eye = [0, y - 0.5, 0.001], dir = (x) => { const d = [x, 0.5, 0], l = Math.hypot(...d); return d.map((v) => v / l); };
  s.cutBegin(); let cut = 0; for (let i = 0; i < 16; i++) cut += s.cutSegment(eye, dir(-0.16 + i * 0.02), dir(-0.14 + i * 0.02));
  assert.ok(cut > 0, 'the cut lands'); run(s, 170);
  assert.ok(below() > 0.6, `only ${(below() * 100).toFixed(0)}% ran out`);
});

test('light things float and heavy things sink', async () => {
  const s = await start('raft', { waves: 0 }); run(s, 260);
  const top = drops(s).map((q) => q[1]).sort((a, b) => b - a)[Math.floor(s.x.getNF() * 0.03)], ball = (mat) => s.colliders.find((c) => c.ball && c.mat === mat);
  assert.ok(ball('lacquer').pos[1] > top - 0.035, 'the light ball rides on the surface');
  assert.ok(ball('brass').pos[1] < s.water.tank.min[1] + 0.045, 'the brass ball lies on the bottom');
  let y = 0; for (let i = 0; i < s.nv; i++) y += s.P[i * 4 + 1] / s.nv; assert.ok(y > top - 0.06, 'the canvas stays near the surface');
});

test('water can be poured over any scene, wets the cloth, and drains', async () => {
  const s = await start('table', {}, 72); run(s, 60); assert.equal(s.x.getNF(), 0);
  s.pour({ pos: [0, 1.3, 0], dir: [0, -1, 0], r: 0.02, speed: 1.5 }); run(s, 90); s.pour(null);
  const n = s.x.getNF(); const litres = Math.PI * 0.02 ** 2 * 1.5 * 1.5 * 1000, got = n * s.water.d ** 3 * 1000; assert.ok(got > litres * 0.5 && got < litres * 1.2, `${got.toFixed(2)} l poured, the nozzle gives ${litres.toFixed(2)} l`); let wet = 0; for (let i = 0; i < s.nv; i++) if (s.WT[i] > 0.3) wet++;
  assert.ok(wet > 10, 'the cloth under the stream is soaked'); assert.ok(wet < s.nv * 0.8, 'the rest is dry'); assert.ok(Number.isFinite(speed(s)));
  s.x.waterClear(); run(s, 2); assert.equal(s.x.getNF(), 0);
});

test('a thick liquid that sticks to surfaces creeps, water rushes', async () => {
  const front = async (o) => { const s = await start('splash', o); run(s, 30); return drops(s).map((q) => q[0]).sort((a, b) => a - b).at(-40); };
  const [thin, thick] = [await front({}), await front({ viscosity: 90, wallDrag: 0.7 })]; assert.ok(thick < thin - 0.15, `front at ${thick.toFixed(2)} and ${thin.toFixed(2)} m`);
});

test('the same scene gives the same water twice', async () => {
  const hash = async () => { const s = await start('gate'); run(s, 40); let h = 0; for (const v of s.FP.subarray(0, s.x.getNF() * 4)) h = (h * 31 + Math.round(v * 1e6)) | 0; return h; };
  assert.equal(await hash(), await hash());
});

test('the tank holds its water, empties through a cut, and fills up again once sealed', async () => {
  const s = await start('tank'), n = s.x.waterKept(); run(s, 60);
  assert.ok(s.x.waterKept() > n * 0.985, `${s.x.waterKept()} of ${n} drops kept by the whole tank`);
  let r = 0; for (let i = 0; i < s.nv; i++) r = Math.max(r, Math.hypot(s.P[i * 4], s.P[i * 4 + 2])); assert.ok(r < 0.19 + 0.016, `the film bulges by ${((r - 0.19) * 1000).toFixed(0)} mm`);
  const eye = [0.97, 0.88, 2], dir = (a, y) => { const d = [Math.cos(a) * 0.19 - eye[0], y - eye[1], Math.sin(a) * 0.19 - eye[2]], l = Math.hypot(...d); return d.map((v) => v / l); }, path = Array.from({ length: 21 }, (_, i) => dir(0.8 + i * 0.035, 0.27));
  s.setParams({ flow: 0 }); s.cutBegin(true); for (let i = 1; i < path.length; i++) s.cutSegment(eye, path[i - 1], path[i]); s.sweepCrumbs(); assert.ok(s.x.openRims() > 0); const full = s.x.waterKept(); run(s, 110);
  const low = s.x.waterKept(); assert.ok(low < full * 0.97, `${low} of ${full} drops left, water should pour out of the cut`);
  s.setParams({ flow: 1 }); let k = 0; for (const d of path) k += s.seal(eye, d, 0.03); assert.ok(k > 0); run(s, 60);
  assert.equal(s.x.openRims(), 0, 'the cut closes against the pressure'); const shut = s.x.waterKept(); run(s, 150);
  assert.ok(s.x.waterKept() > shut + n * 0.01, `from ${shut} to ${s.x.waterKept()} drops, the pump should fill the tank`); assert.equal(s.stats().pieces, 1);
});
