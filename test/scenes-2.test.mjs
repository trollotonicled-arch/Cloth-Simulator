import test from 'node:test';
import assert from 'node:assert/strict';
import { ClothSim } from '../src/sim/cloth.js';
import { SCENES } from '../src/sim/scenes.js';
import { checkMesh, finite } from './helpers.mjs';

for (const def of SCENES.filter((_, i) => i % 2 === 1)) test(`scene "${def.id}" runs stably`, async () => {
  const s = await ClothSim.create();
  s.setParams({ windSpeed: def.wind?.speed || 0, windDir: def.wind?.dir || 0, gust: def.wind?.gust || 0, turb: def.wind?.turb || 0, ...def.params });
  s.load(def.id, 48);
  checkMesh(s, def.id);
  for (let i = 0; i < 150; i++) s.step();
  assert.ok(finite(s)); assert.equal(s.unstable || 0, 0);
  let vm = 0; for (let i = 0; i < s.nv; i++) vm = Math.max(vm, Math.hypot(s.V[i * 4], s.V[i * 4 + 1], s.V[i * 4 + 2]));
  assert.ok(vm < 14.5, `runaway velocity ${vm}`);
});
