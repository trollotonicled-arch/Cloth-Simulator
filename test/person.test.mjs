// The body in the scene: balance, falls, reflexes, touch, cloth on the skin and balls against the limbs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneById } from '../src/sim/scenes.js';
import { SI } from '../src/body/rig.js';
import { bodyData, openScene, finite } from './helpers.mjs';
import { Human } from '../src/body/human.js';

const go = (s, seconds, each) => { for (let i = 0; i < seconds * 60; i++) { s.step(1 / 60); each?.(i / 60); } };
const alone = async (sex, activity, o = {}) => { const h = new Human((await bodyData())[sex], { activity, ...o }); h.setParams({ activity, ...o }); return h; };
const steps = (h, seconds, each) => { for (let i = 0; i < seconds * 60; i++) { h.step(1 / 60); each?.(i / 60); } };
const hip = (h) => h.doll.getX(0);

test('both people stand quietly', async () => { for (const x of ['m', 'f']) { const h = await alone(x, 'stand'), a = hip(h); steps(h, 5); const b = hip(h); assert.equal(h.state, 'up'); assert.ok(Math.hypot(b[0] - a[0], b[2] - a[2]) < 0.06 && Math.abs(b[1] - a[1]) < 0.05, `${a} to ${b}`); } });
test('walking and running stay on the spot without bouncing', async () => {
  for (const [x, pace, up] of [['m', 5, 0.12], ['f', 5, 0.1], ['m', 9.5, 0.16], ['f', 9.5, 0.14]]) { const h = await alone(x, 'walk', { pace }); let lo = 9, hi = -9, side = 0; steps(h, 6, (t) => { if (t < 3) return; const p = hip(h); lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); side = Math.max(side, Math.abs(p[0])); }); assert.equal(h.state, 'up'); assert.ok(hi - lo < up, `${x} at ${pace} km/h moves ${(hi - lo).toFixed(3)} m up and down`); assert.ok(side < 0.07, `${x} at ${pace} km/h sways ${side.toFixed(3)} m`); }
});
test('lying skin rests on the ground', async () => { for (const x of ['m', 'f']) { const h = await alone(x, 'lie'); steps(h, 3); let lo = 9; const P = h.skin.P; for (let i = 1; i < h.skin.n * 3; i += 3) lo = Math.min(lo, P[i]); assert.ok(lo > -0.006 && lo < 0.02, `lowest skin at ${lo}`); } });
test('a push makes the person step and stay up, a hard one brings them down, and they get up again', async () => {
  const h = await alone('m', 'stand'); steps(h, 1); const at = () => { const c = h.doll.getX(SI.chest); return [c[0], c[1], c[2] + 0.11]; };
  h.push(at(), [0, 0, -1], 0.035, 120); steps(h, 0.5); h.release(); steps(h, 3); assert.equal(h.state, 'up'); assert.ok(hip(h)[1] > 0.85);
  let fell = false; h.push(at(), [0, 0, -1], 0.035, 600); steps(h, 0.8, () => { fell ||= h.state === 'down'; }); h.release(); steps(h, 2, () => { fell ||= h.state === 'down'; }); assert.ok(fell, 'a hard push topples'); steps(h, 9); assert.equal(h.state, 'up'); assert.ok(hip(h)[1] > 0.8, `hips at ${hip(h)[1]}`);
});
test('a pinched forearm pulls away before the face shows it', async () => {
  const h = await alone('f', 'stand'); steps(h, 1); const s = SI['farm.L'], own = h.rig.owner, P = h.skin.P; let i = 0; for (let k = 0; k < h.skin.n; k++) if (own[k] === s) i = k;
  const hand = () => h.doll.getX(SI['hand.L']), a = hand(), hr = h.phys.hr; h.pinch([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], [1, 0, 0], 0.02); let moved = 0, first = 0, face = 0; steps(h, 1, (t) => { const d = Math.hypot(...hand().map((v, k) => v - a[k])); moved = Math.max(moved, d); if (d > 0.02 && !first) first = t; if (h.face[h.mi.grimace] > 0.08 && !face) face = t; });
  h.release(); assert.ok(moved > 0.06, `the hand moved ${moved}`); assert.ok(first < 0.35 && first <= face, `arm at ${first} s, face at ${face} s`); steps(h, 2); assert.ok(h.phys.hr > hr - 3); assert.equal(h.skin.pinches.length, 0);
});
test('a limp body falls and takes hold again', async () => { const h = await alone('f', 'stand'); steps(h, 0.5); h.drop(); steps(h, 3); assert.equal(h.state, 'down'); assert.ok(hip(h)[1] < 0.4); h.drop(); steps(h, 9); assert.equal(h.state, 'up'); assert.ok(hip(h)[1] > 0.7, `hips at ${hip(h)[1]}`); });
test('the pose for a slice is exact, and the person lives on afterwards', async () => {
  for (const act of ['walk', 'lie']) { const h = await alone('m', act, { surface: 0.2 }); steps(h, 1); h.setParams({ frozen: true }); steps(h, 0.5); const M = h.M, r = h.d.bones.indexOf('root') * 12; for (const b of ['head', 'foot.L', 'wrist.R']) { const o = h.d.bones.indexOf(b) * 12; for (let k = 0; k < 12; k++) assert.ok(Math.abs(M[o + k] - M[r + k]) < 2e-3, `${act}: ${b} moves on its own`); } h.setParams({ frozen: false }); steps(h, 2); assert.equal(h.state, 'up'); assert.ok(h.skin.P.every(Number.isFinite)); }
});
test('tone below a third lets the body sink down', async () => { const h = await alone('m', 'stand'); steps(h, 0.5); h.setParams({ tone: 0.1 }); steps(h, 3); assert.equal(h.state, 'down'); h.setParams({ tone: 1 }); steps(h, 9); assert.equal(h.state, 'up'); });

test('balls bounce off the body, which feels them', async () => { const s = await openScene(sceneById('dodge')), h = s.person.human; let hits = 0, last; go(s, 7, () => { if (s.person.lastHit !== last) { last = s.person.lastHit; hits++; } }); assert.ok(hits >= 2, `${hits} hits`); assert.equal(h.state, 'up'); });
test('the blanket lies on the sleeper and keeps them warm', async () => {
  const s = await openScene(sceneById('blanket'), 72), h = s.person.human; go(s, 3); assert.ok(finite(s)); assert.ok(h.cover > 0.5, `cover ${h.cover}`); let still = 0; const old = s.P.slice(0, s.nv * 4); go(s, 0.1); for (let i = 0; i < s.nv; i++) if (Math.hypot(s.P[i * 4] - old[i * 4], s.P[i * 4 + 1] - old[i * 4 + 1], s.P[i * 4 + 2] - old[i * 4 + 2]) < 0.012) still++; assert.ok(still > s.nv * 0.97, `${s.nv - still} of ${s.nv} points move`);
  const { P, N, n } = h.skin; let inside = 0, seen = 0; for (let i = 0; i < s.nv; i += 5) { let b = 9e-4, j = -1; for (let k = 0; k < n; k++) { const e = (s.P[i * 4] - P[k * 3]) ** 2 + (s.P[i * 4 + 1] - P[k * 3 + 1]) ** 2 + (s.P[i * 4 + 2] - P[k * 3 + 2]) ** 2; if (e < b) { b = e; j = k; } } if (j < 0) continue; seen++; const d = [0, 1, 2].reduce((a, c) => a + (s.P[i * 4 + c] - P[j * 3 + c]) * N[j * 3 + c], 0); if (d < -0.002) inside++; } assert.ok(seen > 60 && inside <= seen * 0.03, `${inside} of ${seen} points are inside the skin`);
});
test('the cape follows the shoulders of a runner', async () => { const s = await openScene(sceneById('cape'), 56, { activity: 'walk', pace: 9 }), h = s.person.human; go(s, 3); let near = 9, far = 0; const c = h.doll.getX(SI.chest); for (let i = 0; i < s.nv; i++) if (s.FL[i] & 1) { const d = Math.hypot(s.P[i * 4] - c[0], s.P[i * 4 + 1] - c[1], s.P[i * 4 + 2] - c[2]); near = Math.min(near, d); far = Math.max(far, d); } assert.ok(near > 0.05 && far < 0.45, `the collar is ${near} to ${far} m from the chest`); assert.equal(s.unstable || 0, 0); });

test('what hits a person moves them by its momentum: a ball leaves them standing, 30 kg lays them out until they come round', async () => {
  const hit = async (mass, speed, y, r, seconds) => {
    const s = await openScene(sceneById('living')), h = s.person.human; for (let i = 0; i < 40; i++) s.step(1 / 60); s.throwBall([0, y, 1.3], [0, (6.4 * 1.3) / speed, -speed], r, mass, 'steel'); const o = { low: 9, bounce: 0, fast: 0, out: 0 }; let landed = -1;
    for (let i = 0; i < seconds * 60; i++) { s.step(1 / 60); const head = h.doll.getX(SI.head)[1]; o.low = Math.min(o.low, head); if (landed < 0 && head < 0.12) landed = i; if (landed >= 0 && i - landed < 90) o.bounce = Math.max(o.bounce, head); if (h.phys.outT > 0) o.out++; if (i < 60) o.fast = Math.max(o.fast, Math.hypot(...h.doll.balance().v)); }
    return { ...o, state: h.state, events: h.events.join(), head: h.doll.getX(SI.head)[1] };
  };
  const [ball, shove, heavy] = await Promise.all([hit(0.45, 10, 1.3, 0.11, 3), hit(5, 7, 1.2, 0.12, 4), hit(30, 7, 1.2, 0.2, 19)]);
  assert.ok(ball.low > 1.6 && ball.out === 0 && ball.fast < 0.25, `football: ${JSON.stringify(ball)}`); assert.ok(shove.low > 1.55 && shove.out === 0 && shove.fast > 0.25, `5 kg: ${JSON.stringify(shove)}`);
  assert.ok(heavy.fast > 1.8 && heavy.low < 0.2 && heavy.out > 240, `30 kg: ${JSON.stringify(heavy)}`); assert.ok(heavy.bounce < 0.25, `the head bounces to ${heavy.bounce}`); assert.ok(heavy.state !== 'down' && heavy.head > 1.55, `up again: ${JSON.stringify(heavy)}`);
});
