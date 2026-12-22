import test from 'node:test';
import assert from 'node:assert/strict';
import { ClothSim } from '../src/sim/cloth.js';
import { checkMesh, finite } from './helpers.mjs';

test('tearing keeps the mesh manifold', async () => {
  const s = await ClothSim.create();
  s.setParams({ tear: true, tearLimit: 0.09, windSpeed: 16, windDir: 72, turb: 1.6, density: 0.5 });
  s.load('storm', 56);
  for (let i = 0; i < 90; i++) s.step();
  assert.ok(s.stats().torn > 0, 'something tore');
  checkMesh(s, 'torn'); assert.ok(finite(s));
});

test('hanging cloth does not sag like rubber', async () => {
  const s = await ClothSim.create();
  s.setParams({ tear: false, windSpeed: 0, turb: 0, density: 0.15 });
  s.load('line', 90);
  for (let i = 0; i < 150; i++) s.step();
  let low = 9; for (let i = 0; i < s.nv; i++) low = Math.min(low, s.P[i * 4 + 1]);
  assert.ok(low > 2.2 - 1.5 * 1.09 && low < 2.2 - 1.3, `lowest point ${low}`);
});
