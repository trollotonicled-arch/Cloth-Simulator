import test from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '../src/sim/host.js';
import { sceneById } from '../src/sim/scenes.js';
import { applyScene, params } from '../src/ui/settings.js';
import { FOODS, foodById } from '../src/food/kinds.js';
import { LIQUIDS, liquidById } from '../src/food/liquids.js';
import { drinkOf } from '../src/food/drinks.js';

// A kitchen driven the way the page drives it: messages in, frames out.
async function kitchen(scene, edit) {
  const out = {}, host = createHost((m) => { if (m.type === 'error') throw new Error(m.message); out[m.type] = m; }); await host({ type: 'init' });
  const def = sceneById(scene), build = def.build; if (edit) def.build = () => { const b = build(); edit(b); return b; };
  applyScene(scene); await host({ type: 'load', scene, res: 72, detail: 1, params: params(), warm: 0 }); def.build = build;
  const sim = host.sim, K = sim.kitchen, run = (n) => { for (let i = 0; i < n; i++) sim.step(1 / 60); };
  const act = (m) => host({ type: 'food', ...m }), pieces = (id) => K.pieces.filter((p) => p && (!id || p.food.id === id)), vol = (id) => pieces(id).reduce((s, p) => s + p.vol, 0) * 1e6;
  const info = async () => { await host({ type: 'tick', steps: 0, force: true, dt: 1 / 60 }); return out.frame.food.info; };
  return { host, sim, K, run, act, pieces, vol, info, out };
}
const bare = (b) => { b.kitchen.pieces = []; b.kitchen.serve = []; };
// the line of a cut: from above, across x, through a point
const line = (at, len = 0.3) => { const eye = [at[0], 0.8, at[2]], u = (z) => { const v = [0, at[1] - eye[1], z], l = Math.hypot(...v); return v.map((x) => x / l); }; return { eye, a: u(-len / 2), b: u(len / 2) }; };

test('the tables of foods and liquids are complete', () => {
  assert.ok(FOODS.length >= 65, `${FOODS.length} foods`); assert.ok(LIQUIDS.length >= 60, `${LIQUIDS.length} liquids`);
  assert.equal(new Set(FOODS.map((f) => f.id)).size, FOODS.length); assert.equal(new Set(LIQUIDS.map((l) => l.id)).size, LIQUIDS.length);
  for (const f of FOODS) { assert.ok(f.name && f.group && f.box, `${f.id} ${Object.keys(f)}`); assert.ok(liquidById('water') && foodById(f.id) === f); }
});

test('a knife stroke comes down, cuts in two and keeps the volume; undo joins it again', async () => {
  const k = await kitchen('board', bare); await k.act({ act: 'serve', food: 'apple', at: [0, 0.03, 0], n: 1, prep: 'whole' }); k.run(60);
  assert.equal(k.pieces().length, 1); const p = k.pieces()[0], v = k.vol(), at = k.K.at(p.slot);
  await k.act({ act: 'cutting', ...line(at), n: 1, gap: 0.006 }); let low = 9; for (let i = 0; i < 120; i++) { k.run(1); for (const c of k.sim.colliders) if (c.blade || c.knife) low = Math.min(low, c.pos[1]); }
  assert.equal(k.pieces().length, 2); assert.ok(Math.abs(k.vol() / v - 1) < 0.03, `volume ${k.vol()} of ${v}`); assert.ok(low < 0.4, `knife at ${low}`);
  await k.host({ type: 'undo' }); k.run(2); assert.equal(k.pieces().length, 1);
});

test('several cuts at once give even slices', async () => {
  const k = await kitchen('board', bare); await k.act({ act: 'serve', food: 'cucumber', at: [0, 0.03, 0], n: 1, prep: 'whole' }); k.run(60);
  const p = k.pieces()[0], v = k.vol(); await k.act({ act: 'cutting', ...line(k.K.at(p.slot)), n: 6, gap: 0.01 }); k.run(420);
  assert.ok(k.pieces().length >= 6, `${k.pieces().length} pieces`); assert.ok(Math.abs(k.vol() / v - 1) < 0.05, `volume ${k.vol()} of ${v}`);
});

test('a hard blow smashes a melon and cracks an egg, a light one does not', async () => {
  const hit = async (food, force) => { const k = await kitchen('smash', bare); await k.act({ act: 'serve', food, at: [0, 0.03, 0], n: 1, prep: 'whole' }); k.run(70); const p = k.pieces()[0], q = k.K.at(p.slot); const n = k.sim.x.getNF(); await k.act({ act: 'strike', at: [q[0], q[1] + p.R, q[2]], force }); k.run(70); return { n: k.pieces().length, wet: k.sim.x.getNF() - n }; };
  const hard = await hit('watermelon', 9), soft = await hit('watermelon', 0.4), egg = await hit('egg', 3);
  assert.ok(hard.n >= 3 && hard.wet > 20, `melon: ${hard.n} pieces, ${hard.wet} drops`); assert.equal(soft.n, 1); assert.ok(egg.wet > 10, `egg: ${egg.wet} drops`);
});

test('the blender turns fruit and milk into a drink, which pours into a glass', async () => {
  const k = await kitchen('smoothie'); k.run(200); const before = (await k.info()), jar = before.read[0]; assert.ok(jar.ml > 300, `jar ${jar.ml} ml`);
  assert.equal(k.pieces().length, 22, `${k.pieces().length} pieces fell in`);
  await k.act({ act: 'blend', on: true, speed: 1 }); k.run(500); await k.act({ act: 'blend', on: false }); k.run(90); const now = (await k.info());
  const left = k.vol('strawberry') + k.vol('bananapeeled'); assert.ok(left < 12, `${left} ml of fruit left whole`); assert.ok(now.read[0].ml > jar.ml, 'the fruit adds to the drink');
  assert.ok(now.read[0].mu > jar.mu * 2, 'it is thicker than milk'); assert.ok(now.mix.length >= 3, 'several ingredients');
  const c = now.read[0].col; assert.ok(c[0] > c[1] * 1.5 && c[2] > c[1], `berry colour ${now.read[0].col}`);
  let out = 0; for (let i = 0; i < k.sim.x.getNF(); i++) if (k.sim.FP[i * 4 + 1] < 0.02 && Math.hypot(k.sim.FP[i * 4] + 0.1, k.sim.FP[i * 4 + 2]) > 0.09) out++; assert.ok(out < 60, `${out} drops spilt`);
  const glass = now.read.find((r) => r.i !== 0), had = glass?.ml || 0; await k.act({ act: 'pourFrom', from: 0, to: glass ? glass.i : 1 }); k.run(420); const end = (await k.info()); assert.ok(end.read.find((r) => r.i === (glass ? glass.i : 1)).ml > had + 60, JSON.stringify(end.read));
});

test('a tap adds what it says, and rinsing empties the jar', async () => {
  const k = await kitchen('blendbar'); await k.act({ act: 'tap', vessel: 0, liquid: 'orange', ml: 250 }); k.run(330); const r = (await k.info()).read[0]; assert.ok(r.ml > 200 && r.ml < 310, `${r.ml} ml`);
  await k.act({ act: 'rinse', vessel: 0 }); k.run(20); assert.ok((await k.info()).read[0].ml < 5);
});

test('oil floats on water, syrup sinks', async () => {
  const k = await kitchen('drinks', (b) => { bare(b); b.kitchen.fill = []; }), y = (id) => { const c = liquidById(id); let s = 0, n = 0; for (let i = 0; i < k.sim.x.getNF(); i++) if (Math.abs(k.sim.fluid.FM[i * 4 + 1] - c.dens) < 0.02) { s += k.sim.FP[i * 4 + 1]; n++; } return n ? s / n : NaN; };
  await k.act({ act: 'tap', vessel: 1, liquid: 'water', ml: 90 }); k.run(200); await k.act({ act: 'tap', vessel: 1, liquid: 'oliveoil', ml: 60 }); k.run(400); assert.ok(y('oliveoil') > y('water') + 0.008, `oil at ${y('oliveoil')}, water at ${y('water')}`);
});

test('ice floats, a grape sinks', async () => {
  const k = await kitchen('drinks', (b) => { bare(b); b.kitchen.fill = [{ vessel: 4, liquid: 'water', to: 0.6 }]; }); await k.act({ act: 'serve', food: 'icecube', vessel: 4 }); await k.act({ act: 'serve', food: 'grape', vessel: 4 }); k.run(300);
  const y = (id) => k.K.at(k.pieces(id)[0].slot)[1]; assert.ok(y('icecube') > y('grape') + 0.02, `ice ${y('icecube')}, grape ${y('grape')}`);
});

test('cloth carries fruit without letting it through or throwing it about', async () => {
  const k = await kitchen('fruitcloth'); let up = 0; for (let i = 0; i < 24; i++) { k.run(10); for (const p of k.pieces()) up = Math.max(up, k.K.state(p.slot).vel[1]); }
  const on = k.pieces().filter((p) => k.K.at(p.slot)[1] > 0.2); assert.ok(on.length >= 7, `${on.length} of 8 lie in the cloth`); assert.ok(up < 2.4, `flung up at ${up} m/s`);
  for (const p of on) assert.ok(Math.hypot(...k.K.state(p.slot).vel) < 0.25, `${p.food.id} still moves`);
});

test('a drink is named after what went in', () => {
  const mix = (...a) => a.map(([id, ml, f]) => ({ id, ml, type: f ? 'food' : 'liquid', name: (f ? foodById(id) : liquidById(id)).name }));
  const name = (...a) => drinkOf(mix(...a))?.name; assert.equal(drinkOf([]), null); assert.equal(name(['milk', 300], ['strawberry', 60, 1], ['bananapeeled', 90, 1]), 'Banana and strawberry smoothie');
  assert.equal(name(['cola', 300], ['icecream', 60, 1]), 'Cola float'); assert.match(name(['tomato', 100, 1], ['cucumber', 90, 1], ['pepper', 60, 1], ['water', 50]), /Gazpacho/); assert.equal(name(['milk', 200], ['kiwi', 50, 1], ['icecream', 80, 1]), 'Kiwi milkshake');
  for (const f of FOODS) for (const l of ['water', 'milk', 'cola', 'oliveoil']) assert.ok(name([f.id, 80, 1], [l, 200]).length > 3, `${f.id} in ${l}`);
});

test('pieces put inside each other part without driving themselves about', async () => {
  for (const food of ['strawberry', 'carrot', 'orange']) {
    const k = await kitchen('board', bare); for (let i = 0; i < 3; i++) await k.act({ act: 'serve', food, at: [0.002 * i, 0.05, 0.001 * i], n: 1, prep: 'whole' }); k.run(40);
    const P = k.pieces(), K = k.K; assert.equal(P.length, 3); for (const p of P) K.B.set([0.001 * (p.slot % 3), 0.06, 0], p.slot * 32 + 2); k.sim.x.foodWake(); let top = 0; for (let i = 0; i < 20; i++) { k.run(3); for (const p of P) top = Math.max(top, Math.hypot(...K.state(p.slot).vel)); } k.run(200);
    assert.ok(top < 1.3, `${food}: thrown out at ${top} m/s`); for (const p of P) { const a = K.at(p.slot), v = Math.hypot(...K.state(p.slot).vel); assert.ok(v < 0.08, `${food} still moves at ${v} m/s`); for (const q of P) if (q.slot > p.slot) { const b = K.at(q.slot), d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); assert.ok(d > Math.cbrt(p.vol) * 0.6, `${food}: ${d} m apart`); } }
  }
});

test('a glass takes what fits and refuses the rest', async () => {
  const k = await kitchen('drinks'), before = new Set(k.pieces()); await k.act({ act: 'serve', food: 'orange', prep: 'chunks', n: 5, vessel: 1 }); k.run(420);
  const P = k.pieces().filter((p) => !before.has(p)); assert.ok(P.length >= 4 && k.K.brim === 1, `${P.length} pieces, refused ${k.K.brim} times`); const v = k.K.vessels[1]; const off = P.filter((p) => { const a = k.K.at(p.slot); return Math.hypot(a[0] - v.pos[0], a[2] - v.pos[2]) > 0.09; }); assert.ok(off.length <= 1, `${off.length} fell beside the glass`);
});

test('a few drops do not stain a whole cake, a bath wets all of a fruit', async () => {
  const ray = (e, p) => p.map((v, i) => v - e[i]), eye = [0.3, 0.75, 0.9], k = await kitchen('cakecut'); await k.act({ act: 'cutting', eye, a: ray(eye, [0.21, 0.07, 0.01]), b: ray(eye, [0.21, 0.07, 0.27]), n: 1 }); k.run(100);
  const cakes = k.pieces().filter((p) => p.vol > 2e-4); assert.equal(cakes.length, 2, 'the cake is halved'); for (const p of cakes) assert.ok(k.K.B[p.slot * 32 + 29] < 0.1, 'strawberry juice covers all of the cake');
  const b = await kitchen('fruitsplash'); b.run(160); const all = b.pieces(), inside = all.filter((p) => { const x = b.K.at(p.slot); return Math.hypot(x[0], x[2]) < 0.115; }); assert.ok(inside.length >= all.length - 2, `${inside.length} of ${all.length} stayed in the bowl`);      // one that lands on the heap may hop out
  for (const p of inside) assert.ok(b.K.B[p.slot * 32 + 29] > 0.9, `${p.food.id} is dry in the water`);
});
