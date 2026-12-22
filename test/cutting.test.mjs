import test from 'node:test';
import assert from 'node:assert/strict';
import { ClothSim } from '../src/sim/cloth.js';
import { outline } from '../src/ui/tools.js';
import { area, checkMesh, finite, stroke, line, circle } from './helpers.mjs';

test('a straight cut across the sheet leaves two clean pieces', async () => {
  const s = await ClothSim.create();
  for (const n of [1, 7, 60, 240]) for (const tilt of [0, 0.013, 0.31]) {
    s.load('frame', 60);
    const a0 = area(s);
    stroke(s, line([-1, 0.98 - tilt], [1, 0.98 + tilt], n));
    checkMesh(s, `line n=${n} tilt=${tilt}`);
    assert.equal(s.stats().pieces, 2, `n=${n} tilt=${tilt}`);
    assert.ok(Math.abs(area(s) - a0) / a0 < 2e-3, `area drift ${Math.abs(area(s) - a0) / a0}`);
  }
});

test('a cut that stops inside the sheet leaves one piece with an open slit', async () => {
  const s = await ClothSim.create();
  s.load('frame', 60);
  const v0 = s.nv;
  stroke(s, line([-0.3, 0.9], [0.35, 1.13], 25));
  checkMesh(s, 'slit');
  assert.equal(s.stats().pieces, 1);
  assert.ok(s.nv > v0 + 20, 'the slit has two sides');
});

test('closed loops, crossings and scribbles stay manifold', async () => {
  const s = await ClothSim.create();
  s.load('frame', 60);
  stroke(s, circle([0.05, 1.02], 0.22, 48));
  checkMesh(s, 'circle');
  assert.ok(s.stats().pieces >= 2, 'the disc is free');
  stroke(s, line([-0.6, 0.5], [0.6, 1.5], 30)); checkMesh(s, 'cross 1');
  stroke(s, line([-0.6, 1.5], [0.6, 0.5], 30)); checkMesh(s, 'cross 2');
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 6; k++) {
    let p = [rnd() - 0.5, 0.6 + rnd()], a = rnd() * 6;
    const pts = [p];
    for (let i = 0; i < 40; i++) { a += (rnd() - 0.5) * 1.6; p = [p[0] + Math.cos(a) * 0.03, p[1] + Math.sin(a) * 0.03]; pts.push(p); }
    stroke(s, pts); checkMesh(s, `scribble ${k}`);
  }
  for (let i = 0; i < 40; i++) s.step();
  assert.ok(finite(s));
});

test('a thin slow drag, many tiny segments, stays continuous', async () => {
  const s = await ClothSim.create();
  s.load('frame', 60);
  stroke(s, line([-0.9, 0.7], [0.9, 1.3], 900));
  checkMesh(s, 'tiny segments');
  assert.equal(s.stats().pieces, 2);
});

test('cutting draped, moving, multi-layer cloth is safe', async () => {
  const s = await ClothSim.create();
  s.setParams({ selfCollision: true });
  s.load('sphere', 64);
  for (let i = 0; i < 70; i++) s.step();
  const a0 = area(s);
  stroke(s, line([-1, 0.35], [1, 0.62], 40), [0.4, 1.2, 3]);
  checkMesh(s, 'draped');
  assert.ok(s.stats().pieces >= 2);
  assert.ok(Math.abs(area(s) - a0) / a0 < 4e-3);
  for (let i = 0; i < 60; i++) s.step();
  assert.ok(finite(s)); assert.equal(s.unstable || 0, 0);
});

test('undo restores the uncut mesh', async () => {
  const s = await ClothSim.create();
  s.load('frame', 50);
  const nv = s.nv, nt = s.nt;
  stroke(s, line([-1, 1], [1, 1.1], 20));
  assert.notEqual(s.nv, nv);
  assert.ok(s.undo());
  assert.equal(s.nv, nv); assert.equal(s.nt, nt); assert.equal(s.stats().pieces, 1);
  checkMesh(s, 'undo');
  assert.equal(s.undo(), false);
});

test('full-width cuts through crumpled layers always separate', async () => {
  const s = await ClothSim.create();
  let whole = 0, n = 0;
  for (const scene of ['sphere', 'table', 'veil']) {
    s.load(scene, 56);
    for (let i = 0; i < 75; i++) s.step();
    const base = s.snapshot();
    for (let k = 0; k < 14; k++) {
      s.undoStack = [base]; s.undo();
      const a = (k / 14) * Math.PI, c = [0.1 * Math.sin(k), scene === 'veil' ? 1.1 : 0.5], L = 2.5;
      // straight through the middle in every orientation, from varying eye points
      const p = [c[0] - Math.cos(a) * L, c[1] - Math.sin(a) * L], q = [c[0] + Math.cos(a) * L, c[1] + Math.sin(a) * L];
      stroke(s, line(p, q, 30 + k * 9), [Math.sin(k * 2.1), 1.2 + 0.4 * Math.cos(k), 3]);
      checkMesh(s, `${scene} ${k}`);
      n++; if (s.stats().pieces < 2) whole++;
    }
  }
  assert.equal(whole, 0, `${whole} of ${n} cuts left the cloth connected`);
});

test('punched shapes leave exactly one hole and one offcut', async () => {
  const eye = [0.6, 1.1, 2.6];
  for (const [res, shape, r] of [[64, 'circle', 0.09], [64, 'star', 0.16], [96, 'heart', 0.12], [96, 'square', 0.06], [128, 'star', 0.1]]) {
    const s = await ClothSim.create(); s.load('frame', res);
    const dirs = outline(shape).map(([x, y]) => { const d = [x * r - eye[0], 0.98 + y * r - eye[1], -eye[2]], l = Math.hypot(...d); return d.map((v) => v / l); });
    s.cutBegin(); for (let i = 1; i < dirs.length; i++) s.cutSegment(eye, dirs[i - 1], dirs[i]);
    s.sweepCrumbs(); checkMesh(s, shape); s.step();
    assert.equal(s.stats().pieces, 2, `${shape} at ${res}`); assert.ok(finite(s));
  }
});
