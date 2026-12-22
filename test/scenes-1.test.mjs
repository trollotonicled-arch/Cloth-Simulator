import test from 'node:test';
import assert from 'node:assert/strict';
import { SCENES } from '../src/sim/scenes.js';
import { checkMesh, finite, openScene } from './helpers.mjs';

for (const def of SCENES.filter((_, i) => i % 2 === 0)) test(`scene "${def.id}" runs stably`, async () => {
  const s = await openScene(def);
  checkMesh(s, def.id);
  for (let i = 0; i < 150; i++) s.step();
  assert.ok(finite(s)); assert.equal(s.unstable || 0, 0);
  let vm = 0; for (let i = 0; i < s.nv; i++) vm = Math.max(vm, Math.hypot(s.V[i * 4], s.V[i * 4 + 1], s.V[i * 4 + 2]));
  assert.ok(vm < 14.5, `runaway velocity ${vm}`);
  if (s.person) { const h = s.person.human, x = h.doll.getX(0); assert.ok(x.every(Number.isFinite) && Math.hypot(x[0], x[2]) < 0.6 && x[1] > 0.05 && x[1] < 2, `the person is at ${x}`); assert.ok(h.skin.P.every(Number.isFinite)); }
});
