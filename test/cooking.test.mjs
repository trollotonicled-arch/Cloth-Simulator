import test from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '../src/sim/host.js';
import { sceneById } from '../src/sim/scenes.js';
import { applyScene, params } from '../src/ui/settings.js';
import { Bake, CAKES } from '../src/food/cake.js';

async function kitchen(scene) {
  const out = {}, host = createHost((m) => { if (m.type === 'error') throw new Error(m.message); out[m.type] = m; }); await host({ type: 'init' }); applyScene(scene); await host({ type: 'load', scene, res: 72, detail: 1, params: params(), warm: 0 });
  const sim = host.sim; return { sim, K: sim.kitchen, host, act: (m) => host({ type: 'food', ...m }), run: (n) => { for (let i = 0; i < n; i++) sim.step(1 / 60); }, info: async () => { await host({ type: 'tick', steps: 0, force: true, dt: 1 / 60 }); return out.frame.food.info; } };
}
const baked = (minutes, temp, recipe = {}) => { const c = new Bake({ ...CAKES[0].recipe, ...recipe }); for (let t = 0; t < minutes * 60; t += 5) c.step(5, temp); return c; };

test('a cake rises, sets from the outside in and browns with time and heat', () => {
  const raw = baked(8, 180), good = baked(38, 180), hot = baked(38, 230), low = baked(38, 120);
  assert.ok(raw.done < 0.6 && good.done > 0.9, `set ${raw.done} then ${good.done}`); assert.ok(good.rise > 1.4 && good.rise < 3, `rise ${good.rise}`); assert.ok(good.core > 84 && good.core < 101, `core ${good.core}`);
  assert.ok(hot.brown > good.brown + 0.1 && good.brown > low.brown + 0.05, `browning ${low.brown} ${good.brown} ${hot.brown}`);
});

test('without raising agent a cake stays flat', () => { const flat = baked(38, 180, { powder: 0 }), good = baked(38, 180); assert.ok(good.rise > flat.rise + 0.2, `${flat.rise} against ${good.rise}`); });

test('baking in the kitchen: into the oven, out again, onto the plate, iced and sliced', async () => {
  const k = await kitchen('bake'); k.run(10); assert.equal((await k.info()).oven.phase, 'batter'); const y0 = k.K.oven.tin.pos.slice();
  await k.act({ act: 'bake', on: true, temp: 180, minutes: 38, pace: 240 }); let hot = false, phase = ''; for (let i = 0; i < 1500 && !(hot && phase === 'out'); i++) { k.run(1); const o = k.K.oven.info(); hot ||= o.hot; phase = o.phase; }
  assert.ok(hot, 'it went in'); assert.equal(phase, 'out'); assert.ok(Math.hypot(...y0.map((v, a) => v - k.K.oven.tin.pos[a])) < 0.02, 'the tin came home'); const o = (await k.info()).oven; assert.ok(o.done > 0.9 && o.rise > 1.3, `done ${o.done}, rise ${o.rise}`);
  await k.act({ act: 'turnOut' }); k.run(220); assert.equal((await k.info()).oven.phase, 'served'); await k.act({ act: 'ice', id: 'vanilla' }); k.run(30); assert.equal((await k.info()).oven.icing, 'vanilla');
  const p = k.K.pieces.find((q) => q && q.food.id.startsWith('cake')) || k.K.pieces.find(Boolean), at = k.K.at(p.slot), eye = [at[0], 0.9, at[2]], dir = (z) => { const v = [0, at[1] - eye[1], z], l = Math.hypot(...v); return v.map((x) => x / l); };
  const n = k.K.pieces.filter(Boolean).length; await k.act({ act: 'cutting', eye, a: dir(-0.2), b: dir(0.2), n: 1 }); k.run(120); assert.equal(k.K.pieces.filter(Boolean).length, n + 1);
});

test('dry spaghetti snaps, cooked spaghetti does not', async () => {
  const dry = await kitchen('snap'); dry.run(30); const n = dry.K.pasta.snaps, P = dry.K.pasta.P; let i = 0; assert.ok((await dry.info()).pasta.strands > 10); assert.ok(P[i] === P[i]);
  await dry.act({ act: 'strike', at: [0, 0.02, 0], force: 6 }); dry.run(60); assert.ok(dry.K.pasta.snaps > n, `${dry.K.pasta.snaps} snaps`);
  const wet = await kitchen('spaghetti'); wet.run(60); assert.equal(wet.K.pasta.snaps, 0); assert.ok((await wet.info()).pasta.cooked > 0.8);
});

test('the fork winds up and lifts a real forkful', async () => {
  const k = await kitchen('spaghetti'), P = k.K.pasta.P, high = () => { let n = 0; for (let i = 0; i < k.K.pasta.n; i++) if (P[i * 3 + 1] > 0.075) n++; return n / k.K.pasta.n; }; k.run(30); const h0 = high(); const top = k.K.pasta.def.at || [0, 0.03, 0];
  await k.act({ act: 'twirl', at: [top[0], 0.03, top[2] ?? 0], want: 'down', speed: 1.1 }); k.run(270); await k.act({ act: 'twirl', want: 'up' }); k.run(150); assert.ok(high() > h0 + 0.12, `${high()} of the strands are lifted`);
});
