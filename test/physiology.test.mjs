// The living model must sit at healthy values at rest and answer in the right direction, by the right amount.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Physiology } from '../src/body/physiology.js';

const MAN = { mass: 74, height: 1.81, sex: 'm' }, WOMAN = { mass: 54, height: 1.63, sex: 'f' };
const run = (p, seconds, each) => { for (let i = 0; i < seconds * 60; i++) { p.step(1 / 60); each?.(p, i / 60); } return p.report(); };
const within = (v, a, b, what) => assert.ok(v >= a && v <= b, `${what} is ${v}, expected ${a} to ${b}`);

for (const [who, body] of [['man', MAN], ['woman', WOMAN]]) test(`a ${who} at rest has healthy values`, () => {
  const p = new Physiology(body), r = run(p, 40);
  within(r.hr, 55, 88, 'pulse'); within(r.sbp, 100, 132, 'upper pressure'); within(r.dbp, 60, 88, 'lower pressure'); within(r.ef, 52, 72, 'emptied share'); within(r.co, 3.4, 7, 'heart output');
  within(r.spo2, 95, 100, 'oxygen'); within(r.rr, 9, 20, 'breaths'); within(r.paco2, 35, 45, 'carbon dioxide'); within(r.core, 36.4, 37.3, 'core'); within(r.skin, 32, 35, 'skin'); within(r.glucose, 4, 6, 'sugar'); within(r.lactate, 0.5, 1.6, 'lactate');
  const flows = Object.values(p.V).reduce((a, v) => a + v, 0); assert.ok(Math.abs(flows - p.bloodVolume) < 0.03 * p.bloodVolume, 'no blood is lost');
});

test('running raises pulse, breath, pressure and heat, and rest brings them down', () => {
  const p = new Physiology(MAN), a = run(p, 20); p.met = 9.6; const b = run(p, 200); p.met = 1.3; const c = run(p, 150);
  within(b.hr, 125, 175, 'running pulse'); assert.ok(b.sbp > a.sbp + 15, `pressure ${a.sbp} to ${b.sbp}`); assert.ok(b.ve > 4 * a.ve, `air ${a.ve} to ${b.ve}`); assert.ok(b.co > 2 * a.co, `output ${a.co} to ${b.co}`); assert.ok(b.vo2 > 6 * a.vo2); assert.ok(b.spo2 >= 93); assert.ok(c.hr < b.hr - 30, `recovery ${b.hr} to ${c.hr}`);
});
test('sleep slows heart and breath', () => { const p = new Physiology(MAN), a = run(p, 10); p.sleep(); p.upright = 0; p.met = 0.95; const b = run(p, 90); assert.ok(b.hr < a.hr - 12, `${a.hr} to ${b.hr}`); assert.ok(b.sbp < a.sbp); assert.ok(b.arousal < 0.15); within(b.hr, 38, 62, 'sleeping pulse'); });
test('a held breath ends by itself while oxygen is still safe', () => {
  const p = new Physiology(MAN); run(p, 5); p.hold(true); let t = 0; while (p.holding && t < 200) { p.step(1 / 60); t += 1 / 60; }
  within(t, 40, 130, 'breath hold'); const s = p.report(); within(s.spo2, 70, 95, 'oxygen'); assert.ok(s.paco2 > 48, `carbon dioxide ${s.paco2}`); const r = run(p, 60); assert.ok(r.spo2 >= 95, `back to ${r.spo2}`);
});
test('thin air lowers oxygen and speeds the heart', () => { const p = new Physiology(WOMAN), a = run(p, 10); p.env.altitude = 4500; const b = run(p, 240); within(b.spo2, 76, 91, 'oxygen at 4,500 m'); assert.ok(b.hr > a.hr + 5); assert.ok(b.paco2 < a.paco2); });
test('cold closes the skin and brings shivering, heat brings sweat', () => {
  const c = new Physiology(WOMAN), h = new Physiology(MAN); for (const p of [c, h]) p.env.clock = 30; c.env.airTemp = 2; c.env.wind = 1; h.env.airTemp = 41; h.met = 3;
  const a = run(c, 60), b = run(h, 60); assert.ok(a.shiver > 20, `shivering ${a.shiver}`); assert.ok(a.skin < 29, `skin ${a.skin}`); assert.ok(a.core > 35.4, `core ${a.core}`); assert.ok(b.sweat > 0.3, `sweat ${b.sweat}`); assert.ok(b.core < 39.5, `core ${b.core}`); assert.ok(b.water < 0);
});
test('a meal raises sugar and insulin, which bring it back', () => { const p = new Physiology(MAN); p.env.clock = 60; p.eat(75); let top = 0, ins = 0; run(p, 60, () => { top = Math.max(top, p.glucose); ins = Math.max(ins, p.insulin); }); within(top, 6, 10.5, 'highest sugar'); assert.ok(ins > 18, `insulin ${ins}`); const r = run(p, 120); within(r.glucose, 4, 6.4, 'sugar three hours later'); });
test('drinking fills the bladder', () => { const p = new Physiology(MAN); p.env.clock = 60; const a = run(p, 20); p.drink(0.8); const b = run(p, 40); assert.ok(b.urine > a.urine * 1.3, `${a.urine} to ${b.urine} ml/min`); });
test('a fright is quick and passes', () => { const p = new Physiology(MAN), a = run(p, 10); p.startle(1); let top = 0, wide = 0; run(p, 6, () => { top = Math.max(top, p.hr); wide = Math.max(wide, p.pupil); }); const c = run(p, 150); assert.ok(top > a.hr + 18, `${a.hr} to ${top}`); assert.ok(wide > +a.pupil + 0.4); assert.ok(Math.abs(c.hr - a.hr) < 8, `${c.hr} after ${a.hr}`); });
test('a pinch is felt without lasting', () => { const p = new Physiology(MAN), a = run(p, 10); p.feel(0.9); let top = 0; run(p, 5, () => { top = Math.max(top, p.hr); }); assert.ok(top > a.hr + 3, `${a.hr} to ${top}`); const c = run(p, 90); assert.ok(Math.abs(c.hr - a.hr) < 7); });
test('it stays finite whatever happens', () => { const p = new Physiology(WOMAN); p.env.clock = 60; for (let k = 0; k < 24; k++) { p.met = [1, 14, 6][k % 3]; p.env.airTemp = [-10, 48][k % 2]; p.env.altitude = (k % 4) * 2100; if (k % 5 === 0) p.startle(1); if (k % 7 === 0) p.hold(true); p.eat(120); p.drink(1); run(p, 4); } for (const [k, v] of Object.entries(p.report())) assert.ok(Number.isFinite(+v), `${k} is ${v}`); });
