// Things stay solid: nothing passes through glass, wood or steel, and what is struck moves as its weight allows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openScene } from './helpers.mjs';
import { sceneById } from '../src/sim/scenes.js';
import { shapeOf } from '../src/food/vessels.js';
import { distance } from '../src/body/ragdoll.js';
import { qrot, qinv, vsub, vadd, vcross, vdot } from '../src/body/quat.js';

const run = (s, n, f) => { for (let i = 0; i < n; i++) { s.step(1 / 60); f?.(i); } };
const open = async (id) => { const s = await openScene(sceneById(id), 104); return { s, K: s.kitchen }; };
const tilt = (v) => (Math.acos(Math.min(1, 1 - 2 * (v.quat[0] ** 2 + v.quat[2] ** 2))) * 180) / Math.PI, moved = (v, a) => Math.hypot(v.pos[0] - a[0], v.pos[2] - a[2]);
// Every corner of a piece's skin, in the room.
function skin(K, p) {
  const { B, F } = K, b = p.slot * 32, f = p.slot * 9, q = Array.from(B.subarray(b + 5, b + 9)), at = K.at(p.slot), P = p.body.mesh.pos, out = [];
  for (let k = 0; k < P.length; k += 3) { const a = [P[k] - p.c[0], P[k + 1] - p.c[1], P[k + 2] - p.c[2]]; out.push(vadd(at, qrot(q, [0, 1, 2].map((r) => F[f + r * 3] * a[0] + F[f + r * 3 + 1] * a[1] + F[f + r * 3 + 2] * a[2])))); } return out;
}
// How far a piece in the vessel reaches into its wall, in metres.
function depth(K, v, p) {
  const s = shapeOf(v.vessel); let d = 0;
  for (const w of skin(K, p)) { const l = qrot(qinv(v.quat), vsub(w, v.pos)); if (l[1] > s.rim - 0.001) continue; const x = Math.min(Math.hypot(l[0], l[2]) / s.h, s.nr - 1.01), y = Math.min(Math.max((l[1] - s.y0) / s.h, 0), s.ny - 1.01), i = x | 0, j = y | 0, a = x - i, b = y - j, g = (m, n) => s.well[n * s.nr + m]; d = Math.max(d, -((g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b)); }
  return d;
}

test('an overfull blender keeps everything in, and runs only with its lid shut', async () => {
  const { s, K } = await open('blendbar'), v = K.vessels[0], rim = shapeOf(v.vessel).rim; K.tap({ vessel: 0, liquid: 'milk', ml: 250 }); for (const [food, prep, n] of [['carrot', 'whole', 1], ['orange', 'halves', 3], ['icecube', 'whole', 4], ['banana', 'whole', 1]]) K.serve({ food, prep, n, vessel: 0 });
  run(s, 200); const out = () => { let n = 0; for (let i = 0; i < s.x.getNF(); i++) { const x = s.FP[i * 4] - v.pos[0], y = s.FP[i * 4 + 1] - v.pos[1], z = s.FP[i * 4 + 2] - v.pos[2]; if (y < 0 || Math.hypot(x, z) > shapeOf(v.vessel).R + 0.002 || y > rim + 0.004) n++; } return n; };
  K.blend({ on: true, speed: 1 }); let deep = 0, high = 0, open_ = 0, ran = 0, before = -1, worst = 0;
  run(s, 720, (i) => { const { rpm, lid } = K.blender; if (rpm > 8 && (!lid || K.BL[10] > 0.004)) open_++; if (rpm < 40) return; ran++; if (i % 6) return; if (before < 0) before = out(); worst = Math.max(worst, out() - before); for (const p of K.pieces) if (p && K.IN[p.slot] === 1) { deep = Math.max(deep, depth(K, v, p)); for (const w of skin(K, p)) high = Math.max(high, w[1] - v.pos[1] - rim); } });
  assert.ok(ran > 200, `it ran for ${ran} frames`); assert.equal(open_, 0, 'the blades wait for the lid'); assert.ok(deep < 0.002, `a piece reaches ${(deep * 1000).toFixed(1)} mm into the glass`); assert.ok(high < 0.002, `${(high * 1000).toFixed(1)} mm above the lid`); assert.ok(worst <= 3, `${worst} drops got out`);
});

test('the jar is lifted over its base when it pours', async () => {
  const { s, K } = await open('smoothie'), v = K.vessels[0], base = s.colliders.filter((c) => c.slot !== undefined && c.on === undefined && [1, 4].includes(c.type) && c.pos[1] > 0 && !c.ball); run(s, 120); K.pourFrom({ from: 0, to: 1 }); let d = 0;
  run(s, 480, () => { for (const p of v.ware.points) { const w = vadd(v.pos, qrot(v.quat, p)); for (const c of base) d = Math.max(d, -distance(c, ...w)); } }); assert.ok(base.length > 0 && d < 0.003, `${(d * 1000).toFixed(1)} mm into the base`); assert.ok(K.holds(K.vessels[1]).ml > 100, 'the glass is filled');
});

test('a glass stands still, slides or falls over as hard as it is hit', async () => {
  const hit = async (mass, speed) => { const { s, K } = await open('drinks'), v = K.vessels[0]; run(s, 60); const a = v.pos.slice(), ml = K.holds(v).ml; assert.ok(moved(v, a) < 1e-6); s.throwBall([v.pos[0], 0.11, v.pos[2] + 0.35], [0, 0.3, -speed], 0.022, mass, 'steel'); run(s, 120); return { far: moved(v, a), tilt: tilt(v), spilt: ml - K.holds(v).ml }; };
  const light = await hit(0.01, 1.5), hard = await hit(0.6, 3.5); assert.ok(light.far < 0.01 && light.tilt < 3 && light.spilt < 15, JSON.stringify(light)); assert.ok(hard.far > 0.05 && hard.tilt > 45 && hard.spilt > 60, JSON.stringify(hard));
});

test('a glass that is carried pushes its neighbour instead of going through it', async () => {
  const { s, K } = await open('drinks'), [a, b] = K.vessels, from = b.pos.slice(), p = [a.pos[0], 0.05, a.pos[2]], dx = b.pos[0] - a.pos[0], dz = b.pos[2] - a.pos[2]; run(s, 20); K.grab({ vessel: 0, p }); let near = 9;
  run(s, 80, (i) => { const t = Math.min(1, i / 60) * 1.3; K.drag({ p: [p[0] + dx * t, 0.05, p[2] + dz * t] }); if (tilt(b) < 5) near = Math.min(near, Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2])); });
  assert.ok(moved(b, from) > 0.04, `the neighbour moved ${moved(b, from)}`); assert.ok(near > a.ware.foot + b.ware.foot - 0.002, `they came as close as ${near}`);
});

test('fruit lies on the oven, and a small fast ball does not skip through a glass', async () => {
  const { s, K } = await open('bake'), p = K.add('orange', [-0.15, 0.4, -0.16]); run(s, 90); assert.ok(K.at(p.slot)[1] > 0.33, `the orange is at ${K.at(p.slot)[1]}`);
  const { s: d, K: L } = await open('drinks'), v = L.vessels[4]; d.throwBall([v.pos[0], 0.12, v.pos[2] + 0.4], [0, 0, -14], 0.015, 0.005, 'steel'); const b = d.solid.at(-1); let through = false; run(d, 20, () => { const at = Array.from(d.CO.subarray(b.slot * 32 + 5, b.slot * 32 + 8)); if (at[2] < v.pos[2] - 0.03 && Math.abs(at[0] - v.pos[0]) < 0.03 && tilt(v) < 20) through = true; }); assert.ok(!through);
});

test('balls float, sink or rest on pasta by their weight', async () => {
  const drop = async (id, mass, r) => { const { s } = await open(id); run(s, 40); s.throwBall([0, 0.16, 0], [0, -0.2, 0], r, mass, 'steel'); const b = s.solid.at(-1); run(s, 140); return s.CO[b.slot * 32 + 6]; };
  const [cork, steel, light, heavy] = [await drop('fruitsplash', 0.02, 0.025), await drop('fruitsplash', 0.5, 0.025), await drop('spaghetti', 0.02, 0.03), await drop('spaghetti', 1.2, 0.03)];
  assert.ok(cork > steel + 0.03, `the light ball floats at ${cork}, the steel one lies at ${steel}`); assert.ok(light > heavy + 0.015, `on pasta: ${light} and ${heavy}`);
});

test('no push is lost in a collision: what one side loses, the other gains', async () => {
  const total = (s, K, b) => K.pieces.reduce((t, p) => t + (p && K.at(p.slot)[1] > 0.15 ? K.B[p.slot * 32 + 15] * K.state(p.slot).vel[2] : 0), b ? s.CO[b.slot * 32 + 21] * s.CO[b.slot * 32 + 24] : 0);
  for (const [food, mass, speed] of [['tomato', 1, 4], ['orange', 0.1, 4], ['apple', 0.3, 2]]) {
    const { s, K } = await open('smash'), p = K.add(food, [0, 0.7, 0.6]); run(s, 1); const a = K.at(p.slot), vy = K.state(p.slot).vel[1], r = p.food.box[1][2]; s.throwBall([a[0], a[1], a[2] + r + 0.05], [0, vy, -speed], 0.03, mass, 'steel'); const b = s.solid.at(-1);
    run(s, 12); const got = total(s, K, b), left = s.CO[b.slot * 32 + 24]; assert.ok(left > -speed * 0.95, `${food}: the ball goes on at ${left}`); assert.ok(Math.abs(got + mass * speed) < 0.03 * mass * speed, `${food}: ${got} of ${-mass * speed}`);
  }
});

test('no ball goes through hanging cloth, whatever it weighs; with tearing on, a heavy one rips it', async () => {
  // Follows the ball's centre against the face of the cloth that it is in front of.
  const through = (s, a, b, P0) => {
    let n = 0; for (let t = 0; t < s.nt; t++) {
      const v = s.TR.subarray(t * 3, t * 3 + 3), g = (P, k) => [P[k * 4], P[k * 4 + 1], P[k * 4 + 2]], side = (P, c) => { const o = g(P, v[0]), e = vsub(g(P, v[1]), o), f = vsub(g(P, v[2]), o), d = vsub(c, o), m = vcross(e, f), w = vdot(m, m) || 1, x = vdot(vcross(d, f), m) / w, y = vdot(vcross(e, d), m) / w; return vdot(d, d) < 0.06 && x > 0 && y > 0 && x + y < 1 ? Math.sign(vdot(d, m)) : 0; };
      const p = side(P0, a); if (p && side(s.P, b) === -p) n++;
    } return n;
  };
  const shoot = async (id, mass, r, speed, tear) => {
    const s = await openScene(sceneById(id), 64); if (tear) s.setParams({ tear: true, tearLimit: 0.25 }); run(s, 30); s.setParams({ substeps: Math.ceil(s.p.substeps / 4) }); const n = s.nv; s.throwBall([0, id === 'flag' ? 1.7 : 1.3, 0.9], [0, 1, -speed], r, mass, 'steel'); const o = s.solid.at(-1).slot * 32 + 5, at = () => Array.from(s.CO.subarray(o, o + 3)); let hit = 0, far = 0;
    for (let i = 0; i < 200; i++) { const a = at(), P0 = s.P.slice(0, s.nv * 4), nt = s.nt; s.step(1 / 240); if (s.nt === nt) hit += through(s, a, at(), P0); far = Math.min(far, at()[2]); } return { hit, far, torn: s.nv - n };
  };
  for (const [id, mass, r, speed] of [['curtain', 2, 0.09, 7], ['curtain', 100, 0.18, 8], ['curtain', 0.5, 0.02, 14], ['flag', 30, 0.15, 8]]) { const { hit, torn } = await shoot(id, mass, r, speed); assert.equal(hit, 0, `${mass} kg goes through the ${id}`); assert.equal(torn, 0); }
  const rip = await shoot('curtain', 30, 0.15, 14, true); assert.ok(rip.torn > 20 && rip.far < -3, JSON.stringify(rip));
});
