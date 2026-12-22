// The living part: a lumped model of a healthy adult whose systems act on each other.
//
//   circulation  four chambers with time-varying stiffness, valves, elastic arteries, veins and lungs (mmHg, ml, s)
//   nerves       pressure reflex, central command, touch and startle responses, sleep, pupils
//   breathing    drive from carbon dioxide, oxygen and exercise; gas exchange and blood gas transport
//   heat         core and skin nodes (after Gagge), sweating, shivering, skin blood flow
//   energy       fuel use, blood sugar and insulin, lactate, water balance and the kidneys
//
// It is a teaching model, not a medical one. Values stay in the range of a healthy person.

const { exp, max, min, sqrt, sin, cos, PI, abs, pow } = Math;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const ramp = (x, a, b) => clamp((x - a) / (b - a), 0, 1);
const DT = 0.0025;

// Oxygen saturation of haemoglobin (Severinghaus), shifted by temperature and carbon dioxide.
export const saturation = (po2, pco2 = 40, temp = 37) => { const p = max(po2, 0.1) * pow(10, 0.024 * (37 - temp) + 0.06 * Math.log10(40 / max(pco2, 10)) * 6); return 1 / (23400 / (p * p * p + 150 * p) + 1); };

export const ENVIRONMENT = { airTemp: 25, humidity: 45, altitude: 0, wind: 0.1, cover: 0, light: 0.6, clock: 10 };

export class Physiology {
  // body: { mass, height, sex }
  constructor(body = {}) {
    const b = (this.body = { mass: 70, height: 1.8, sex: 'm', fitness: 0.5, ...body }), k = (this.k = b.mass / 70), f = b.sex === 'f';
    this.area = 0.007184 * pow(b.mass, 0.425) * pow(b.height * 100, 0.725);
    this.vo2max = ((f ? 33 : 38) + 16 * b.fitness) * b.mass / 1000;             // l/min
    this.hrIntrinsic = 100 + (f ? 5 : 0); this.hb = f ? 0.134 : 0.15; this.lung = (f ? 0.84 : 1) * k ** 0.5;
    this.env = { ...ENVIRONMENT };
    // what the body is doing; the motion side sets these
    this.met = 1.3; this.upright = 1; this.effort = 0; this.asleep = 0; this.outT = 0; this.holding = false; this.muscle = 0;
    this.time = 0; this.phase = 0; this.beats = 0; this.sinceP = 0; this.prevRR = 0.85; this.rr = 0.85;
    const bv = (this.bloodVolume = (f ? 66 : 70) * b.mass);
    this.V = { lv: 110 * k, la: 45 * k, rv: 115 * k, ra: 45 * k, ao: 0, pa: 0, pv: 0, vc: 0 };
    this.unstressed = { ao: 450 * k, pa: 80 * k, pv: 260 * k };
    this.V.ao = this.unstressed.ao + 92 * 1.6 * k; this.V.pa = this.unstressed.pa + 14 * 6 * k; this.V.pv = this.unstressed.pv + 7 * 14 * k;
    this.V.vc = bv - Object.values(this.V).reduce((a, c) => a + c, 0);
    Object.assign(this, { S: 0.15, N: 0.72, adrenaline: 0, baro: 93, pBar: 93, mapSlow: 93, command: 0, gMuscle: 0, gSkin: 0.05, thirst: 0 });
    Object.assign(this, { ventilation: 6, breath: 0, vt: 0.5, rate: 13, lungV: 0, lungAt: 0, flow: 0, inspired: 0, pAO2: 102, pACO2: 40, paO2: 95, paCO2: 40, cvO2: 0.15, pvCO2: 46, etCO2: 40, holdT: 0, capno: 0, mouthO2: 0 });
    Object.assign(this, { core: 36.9, skin: 33.6, sweat: 0, shiver: 0, skinFlow: 6.3, wet: 0.06, vo2: 0.25, vco2: 0.2, lactate: 0.9, reserve: 1, fatigue: 0 });
    Object.assign(this, { glucose: 5, insulin: 8, gutCarbs: 0, stomach: 0, liver: 95, muscleFuel: 380, energyUsed: 0, water: 0, urine: 0, bladder: 0.12, urineRate: 1, plasma: 0, gutWater: 0 });
    Object.assign(this, { arousal: 0.35, pupil: 3.6, touch: 0, startleT: 9, blink: 0, sats: 0.98, svo2: 0.74, venule: 0 });
    this.P = { lv: 8, la: 7, rv: 4, ra: 3, ao: 80, pa: 14, pv: 8, vc: 4 };
    this.beat = { sbp: 118, dbp: 76, map: 92, sv: 75, co: 5.2, ef: 0.6, hr: 68, lvMin: 45, lvMax: 120, lo: 200, hi: 0, sum: 0, n: 0, out: 0, vMax: 0, vMin: 999 };
    this.wave = { ecg: 0, art: 90, pleth: 0.5, resp: 0, co2: 0 }; this.plethLP = 90; this.plethDC = 90;
    this.events = []; this.acc = 0; this.eegPh = [0, 1, 2, 3, 4]; this.noise = 0;
    this.settle(70);
  }

  // Runs quickly to the steady state of the present conditions.
  settle(seconds = 60) { const c = this.env.clock; this.env.clock = 1; for (let i = 0, n = Math.round(seconds / 0.004); i < n; i++) this.tick(0.004); this.env.clock = c; this.events.length = 0; }

  step(dt) { this.acc = min(this.acc + dt, 0.25); while (this.acc >= DT) { this.acc -= DT; this.tick(DT); } }

  // -------------------------------------------------------------- actions
  // amount: 0 a brush, 1 a firm pinch. Nerve signals reach the brain and answer through the heart, breath and pupils.
  feel(amount) { this.touch = min(1.5, this.touch + amount); this.adrenaline = min(1, this.adrenaline + 0.10 * amount); this.startleT = min(this.startleT, amount > 0.6 ? 0 : 9); }
  startle(amount = 1) { this.startleT = 0; this.adrenaline = min(1, this.adrenaline + 0.45 * amount); if (this.outT > 0) return; this.arousal = 1; if (this.asleep) this.wake(); this.events.push('startle'); }
  hold(on) { if (on && !this.holding) { this.holding = true; this.holdT = 0; this.holdAt = 2.1 * this.lung; this.inspired = 0; } else if (!on) this.holding = false; }
  eat(grams = 60) { this.stomach = min(this.stomach + grams, 160); }
  drink(litres = 0.4) { this.gutWater = min(this.gutWater + litres, 1.5); }
  sleep() { this.asleep = 1; }
  wake() { if (!(this.outT > 0)) this.asleep = 0; }
  // A hard blow switches the waking brain off for a while. Heart and breath go on, run by the brainstem.
  knock(seconds) { if (!(this.outT > 0)) this.events.push('out'); this.outT = max(this.outT, seconds); this.asleep = 1; this.arousal = min(this.arousal, 0.08); this.holding = false; }

  // ----------------------------------------------------------------- tick
  tick(dt) {
    this.time += dt; const e = this.env, k = this.k, slow = dt * e.clock;
    this.metabolism(dt, slow); this.nerves(dt); this.heart(dt, k); this.breathe(dt); this.gases(dt); this.heat(slow); this.fluids(slow); this.signals(dt);
  }

  metabolism(dt, slow) {
    const rest = 0.0035 * this.body.mass, warm = 1 + 0.1 * (this.core - 36.9), base = (this.asleep ? 0.88 : 1) * rest * warm;
    const want = base + max(this.met - 1, 0) * rest * (1 + 0.12 * this.fatigue) + this.shiver * rest * 0.017 * this.area, limit = this.vo2max * (0.35 + 0.65 * this.sats ** 3) * clamp(this.beat.co / (5 * this.k), 0.9, 1.6) / 1.6 + rest;
    this.demand = want; const aim = min(want, limit);
    this.vo2 += (aim - this.vo2) * dt / (aim > this.vo2 ? 26 : 34);
    this.effort = clamp((want - rest) / (this.vo2max - rest), 0, 1.2);
    // the first half minute, and everything above the threshold, runs on stored energy and makes lactate
    const over = max(0, this.effort - 0.62), short = max(0, want - this.vo2) / this.vo2max;
    this.reserve = clamp(this.reserve + dt * (-over * 0.011 - short * 0.006 + (1 - this.reserve) * 0.006 * (1 - min(1, this.effort * 1.3))), 0, 1);
    this.lactate += dt * (over * 0.11 + short * 0.05 - (this.lactate - 0.9) * (0.0022 + 0.003 * min(this.effort, 0.5)));
    this.lactate = clamp(this.lactate, 0.6, 16); this.fatigue += (clamp(1 - this.reserve, 0, 1) - this.fatigue) * dt / 5;
    this.rq = clamp(0.80 + 0.17 * this.effort + 0.02 * (this.insulin - 8) / 40 + 0.12 * over, 0.72, 1.12); this.vco2 += (this.vo2 * this.rq - this.vco2) * dt / 12;
    const watts = this.vo2 / 60 * 20900; this.watts = watts; this.energyUsed += watts * slow / 4184;
    // fuel: grams of carbohydrate and what the liver does about blood sugar (mmol, minutes)
    const carb = watts * clamp((this.rq - 0.7) / 0.3, 0, 1) / 16700, m = slow / 60, liverShare = 0.25; this.muscleFuel = clamp(this.muscleFuel - carb * (1 - liverShare) * slow * ramp(this.effort, 0.02, 0.2), 20, 420);
    const empty = this.stomach * 0.018 * m; this.stomach -= empty; this.gutCarbs += empty; const absorb = this.gutCarbs * 0.05 * m; this.gutCarbs -= absorb;
    const G = this.glucose, I = this.insulin, vd = 13.5 * this.k, make = clamp(0.85 * (1 + 0.7 * (5 - G) - 0.045 * (I - 8)) + 1.6 * this.effort + 0.5 * this.adrenaline, 0, 4) * ramp(this.liver, 2, 25) * this.k;
    const use = (0.45 + 0.0098 * I * G + 1.6 * this.effort * G / 5) * this.k; this.glucose = clamp(G + m * (absorb * 5.55 / max(m, 1e-9) + make - use) / vd, 3.2, 13);
    this.insulin += m * 0.13 * (clamp(8 + 17 * max(0, G - 5) - 5 * this.effort - 8 * max(0, 5 - G), 2, 90) - I);
    this.liver = clamp(this.liver - make * 0.18 * m + max(0, I - 9) * 0.0085 * m * G / 5, 5, 115);
  }

  nerves(dt) {
    if (this.outT > 0 && (this.outT -= dt) <= 0) { this.outT = 0; this.asleep = 0; this.events.push('back'); }
    const asleep = this.asleep, p = this.P.ao;
    this.command += ((asleep ? 0 : clamp(this.effort, 0, 1)) - this.command) * dt / 7;
    this.adrenaline = max(0, this.adrenaline - dt * this.adrenaline / 34); this.touch = max(0, this.touch - dt * this.touch / 0.7); this.startleT += dt;
    this.arousal += ((asleep ? 0.04 : 0.34 + 0.4 * this.command + 0.5 * this.adrenaline + 0.2 * min(this.touch, 1)) - this.arousal) * dt / 1.6;
    // stretch receptors in the neck arteries feel both the pressure and how fast it rises; standing lowers what they feel
    this.baro += (p - 12 * this.upright - this.baro) * dt / 0.9;
    const set = 82 + 15 * this.command - 9 * asleep + 7 * this.adrenaline, err = (set - this.baro) / 40;
    const hyp = 0.5 * ramp(this.sats, 0.93, 0.76), warm = 0.11 * max(0, this.core - 37), slack = 0.10 * clamp(-this.plasma / 400, 0, 1);
    const breathGate = 0.10 * sin(PI * clamp(this.lungV / (this.vt + 0.05), 0, 1)) * (1 - this.command);
    const s = clamp(0.13 + 0.82 * pow(this.command, 1.15) + err * 0.9 + hyp * 0.75 + warm + slack + 0.42 * this.adrenaline - 0.06 * asleep, 0, 1);
    const n = clamp(0.72 - 1.35 * this.command - err * 0.85 - hyp * 1.0 - warm - 0.55 * this.adrenaline + 0.13 * asleep - breathGate - 0.5 * exp(-this.startleT / 4) + (this.holding ? 0.12 : 0), 0, 1);
    this.S += (s - this.S) * dt / (s > this.S ? 4 : 9); this.N += (n - this.N) * dt / 0.7;
    this.hr = clamp(this.hrIntrinsic + 95 * this.S - 58 * this.N, 38, 200);
    // pupils: light closes them, alertness opens them
    const light = this.env.light, d = asleep ? 2.4 : clamp(7.3 - 4.4 * light ** 0.45 + 1.8 * (this.arousal - 0.35), 1.9, 8); this.pupil += (d - this.pupil) * dt / (d < this.pupil ? 0.25 : 0.9);
  }

  heart(dt, k) {
    const V = this.V, P = this.P, U = this.unstressed, S = this.S, b = this.beat; this.phase += this.hr / 60 * dt; this.sinceP += dt;
    if (this.phase >= 1) {
      this.phase -= 1; this.prevRR = this.rr; this.rr = this.sinceP; this.sinceP = 0; this.beats++;
      if (b.n > 20) { const g = 0.45; b.sbp += (b.hi - b.sbp) * g; b.dbp += (b.lo - b.dbp) * g; b.map += (b.sum / b.n - b.map) * g; const sv = b.out; b.sv += (sv - b.sv) * g; b.ef += (sv / max(b.vMax, 1) - b.ef) * g; b.lvMax = b.vMax; b.lvMin = b.vMin; b.hr += (60 / this.rr - b.hr) * 0.5; b.co += (sv * 0.06 / this.rr - b.co) * 0.3; }
      b.lo = 400; b.hi = 0; b.sum = 0; b.n = 0; b.out = 0; b.vMax = 0; b.vMin = 999;
    }
    const RR = 60 / this.hr, PR = 0.155 - 0.045 * S, T = 0.165 + 0.165 * RR - 0.03 * S, wave = (t, T) => (t < 0 ? 0 : t < T ? 0.5 - 0.5 * cos(PI * t / T) : t < 1.5 * T ? 0.5 + 0.5 * cos(2 * PI * (t - T) / T) : 0);
    // a beat that starts before the last one has relaxed joins it smoothly
    const t = this.sinceP, sys = max(wave(t - PR, T), wave(t + this.rr - PR, T)), atr = wave(t - 0.02, 0.10); this.squeeze = sys; this.atrial = atr;
    const tone = 1 + 1.5 * S, Elv = (0.055 + (2.3 * tone) * sys) / k, Erv = (0.035 + 0.42 * tone * sys) / k, Ela = (0.11 + 0.16 * atr) / k, Era = (0.07 + 0.11 * atr) / k;
    const stiff = (v) => 0.35 * (exp(max(0, v / k - 95) * 0.034) - 1), breathP = -1.6 * this.lungV / 0.5 * 0.35;
    P.lv = Elv * (V.lv - 12 * k) + stiff(V.lv); P.rv = Erv * (V.rv - 14 * k) + 0.7 * stiff(V.rv); P.la = Ela * (V.la - 8 * k) + 1.2; P.ra = Era * (V.ra - 8 * k) + breathP * 0.4;
    P.ao = (V.ao - U.ao) / (1.3 * k * (1 - 0.42 * min(this.command * 1.3, 1))); P.pa = (V.pa - U.pa) / (5.2 * k); P.pv = (V.pv - U.pv) / (13 * k);
    // veins hold most of the blood; standing lets it pool in the legs, nerves and working muscles push it back
    const pool = (this.bloodVolume * 0.566 + 300 * k * this.upright * (1 - 0.8 * min(1, this.command * 2.2)) - 620 * k * (S - 0.15) - 520 * k * min(this.command * 1.5, 1)), cv = 78 * k; P.vc = (V.vc - pool) / cv;
    const flow = (a, b, r) => max(0, a - b) / r * k;
    const mitral = flow(P.la, P.lv, 0.0075), aortic = flow(P.lv, P.ao, 0.045 - 0.02 * this.command), tric = flow(P.ra, P.rv, 0.006), pulm = flow(P.rv, P.pa, 0.018);
    // each bed opens and closes for its own reasons: muscle for work, skin for heat, the rest for pressure
    const tight = 1 + 1.5 * (S - 0.15); this.gMuscle += (0.10 + 2.55 * clamp((this.vo2 - 0.0035 * this.body.mass) / (this.vo2max - 0.25), 0, 1.1) - this.gMuscle) * dt / 9; this.gSkin += (0.0068 * this.skinFlow * this.area / 1.9 - this.gSkin) * dt / 5;
    const g = (0.70 * (1 - 0.25 * this.asleep * 0.4) / tight + this.gMuscle / (1 + 0.35 * (S - 0.15)) + this.gSkin) * k, sys_ = max(0, P.ao - P.vc) * g, lungs = (P.pa - P.pv) / (0.10 - 0.055 * this.command) * k, back = (P.vc - P.ra) / 0.028 * k, pvb = (P.pv - P.la) / 0.012 * k;
    V.lv += (mitral - aortic) * dt; V.ao += (aortic - sys_) * dt; V.vc += (sys_ - back) * dt; V.ra += (back - tric) * dt; V.rv += (tric - pulm) * dt; V.pa += (pulm - lungs) * dt; V.pv += (lungs - pvb) * dt; V.la += (pvb - mitral) * dt;
    const total = V.lv + V.ao + V.vc + V.ra + V.rv + V.pa + V.pv + V.la; V.vc += (this.bloodVolume + this.plasma - total) * dt * 0.05;      // the kidneys and drinking change the filling slowly
    b.lo = min(b.lo, P.ao); b.hi = max(b.hi, P.ao); b.sum += P.ao; b.n++; b.out += aortic * dt; b.vMax = max(b.vMax, V.lv); b.vMin = min(b.vMin, V.lv); this.aortic = aortic; this.valves = { mitral: mitral > 0, aortic: aortic > 0, tricuspid: tric > 0, pulmonary: pulm > 0 };
    this.sysFlow = sys_;
  }

  breathe(dt) {
    // chemical drive: carbon dioxide mostly, oxygen once it runs low, and a head start from the moving muscles
    const ff = 863 * this.vco2 / 40, low = 1 + 1.15 * ramp(this.paO2, 74, 40) * clamp((this.paCO2 - 24) / 10, 0, 1.2), acid = max(0, this.lactate - 4) * 0.045, drive = max(1.2, (ff * (1 + acid) + 2.1 * (this.paCO2 - 40 + 7 * (low - 1))) * low + 14 * this.adrenaline * (this.startleT < 14 ? 1 : 0.35)) * (this.asleep ? 0.94 : 1);
    this.ventilation += (min(drive, this.holding ? ff * 1.9 : 1e3) - this.ventilation) * dt / 9;                 // alveolar, l/min
    const VD = 0.14 * this.lung, L = this.lung;
    if (this.holding) {
      this.holdT += dt; const was = this.lungV; this.lungV += (this.holdAt - was) * dt / 0.45; this.flow = this.holdT < 2.5 ? (this.lungV - was) / dt : 0; this.breath = 0.4; this.vt = this.holdAt; this.expStart = this.lungV;
      if (this.paCO2 > 53 || this.paO2 < 48 || this.holdT > 150) { this.holding = false; this.events.push('breath'); }
      return;
    }
    const TI = 0.38 + 0.1 * this.command; this.breath += this.rate / 60 * dt;
    if (this.breath >= 1 || !this.vtNow) {
      this.breath %= 1; const VE = this.ventilation + 12 * VD; let vt = clamp((0.17 + 2.9 * VE / (VE + 46)) * L, 0.35 * L, 3 * L); this.rate = clamp(this.ventilation / max(vt - VD, 0.12), 6, 58);
      this.vt = vt * (1 + 0.06 * sin(this.time * 1.7) + 0.04 * sin(this.time * 0.61)); if (this.startleT < 1.2) { this.vt *= 1.5; } this.vtNow = true; this.inspired = 0; this.start = this.lungV; this.minute = this.vt * this.rate;
    }
    const before = this.lungV, ph = this.breath; let v;
    if (ph < TI) { const x = ph / TI; v = this.start + (this.vt - this.start) * (0.5 - 0.5 * cos(PI * x)); this.expStart = v; }
    else { const x = (ph - TI) / (1 - TI), c = 3.4, r = 0.5 - 0.5 * cos(PI * min(1, x * 4)); v = this.expStart * (1 - (1 - exp(-c * x)) / (1 - exp(-c)) * (0.65 + 0.35 * r)); }
    this.lungV = v; this.flow = (v - before) / dt;
  }

  gases(dt) {
    const pb = 760 * exp(-this.env.altitude / 7990), pi = 0.2093 * (pb - 47), VA = (2.35 * this.lung + this.lungV), f = this.flow; this.pInspired = pi; let i2 = this.pAO2, ic = this.pACO2;
    if (f > 0) { this.inspired += f * dt; if (this.inspired > 0.14 * this.lung) { i2 = pi; ic = 0.3; } }
    const Q = max(this.beat.co, 1), cap = 1.36 * this.hb;
    this.paO2 = max(20, this.pAO2 - 4 - 0.05 * this.pAO2 - 9 * max(0, this.effort - 0.6)); this.paCO2 = this.pACO2 + 0.5; this.sats = saturation(this.paO2, this.paCO2, this.core);
    const ca = cap * this.sats + 3.1e-5 * this.paO2, up = Q * (ca - this.cvO2), off = Q * 0.0066 * (this.pvCO2 - this.pACO2), use = this.vo2, make = this.vco2;
    this.pAO2 += dt * (max(f, 0) * (i2 - this.pAO2) / VA - 863 / 60 * up / VA + 863 / 60 * 0.0 / VA); this.pACO2 += dt * (max(f, 0) * (ic - this.pACO2) / VA + 863 / 60 * off / VA);
    this.pAO2 = clamp(this.pAO2, 15, 160); this.pACO2 = clamp(this.pACO2, 12, 80);
    this.cvO2 = clamp(this.cvO2 + dt / 60 * (Q * (ca - this.cvO2) - use) / (3 * this.k), 0.02, ca); this.pvCO2 = clamp(this.pvCO2 + dt / 60 * (make - off) / (0.0066 * 8.5 * this.k), 15, 95); this.svo2 = clamp(this.cvO2 / cap, 0.05, 1); this.o2Content = ca;
    if (f < 0) { if (this.lungV < this.vt * 0.8) { this.capno += (this.pACO2 - this.capno) * dt / 0.07; this.etCO2 += (this.pACO2 - this.etCO2) * dt / 0.4; } } else if (f > 0.02) this.capno += (0 - this.capno) * dt / 0.05;
  }

  heat(dt) {
    const e = this.env, A = this.area, m = this.body.mass, Ta = e.airTemp, clo = 0.12 + e.cover * 1.9, moving = this.effort > 0.05 ? 0.7 * min(this.effort * 2, 1) : 0, hc = max(3.1, 8.6 * pow(e.wind + moving, 0.53)), h = hc + 4.7;
    const Fcl = 1 / (1 + 0.155 * clo * h), dry = h * Fcl * (this.skin - Ta), pSat = (t) => exp(18.6686 - 4030.183 / (t + 235)), pa = e.humidity / 100 * pSat(Ta), eMax = max(0, 2.2 * hc * Fcl * (pSat(this.skin) - pa));
    const wb = this.body.sex === 'f' ? 1 : 1.12, body = 0.1 * this.skin + 0.9 * this.core, warmB = max(0, body - 36.5), warmS = this.skin - 33.7, coldS = max(0, 33.7 - this.skin), coldC = max(0, 36.75 - this.core), warmC = max(0, this.core - 36.85);
    this.sweat += (min(700, 190 * wb * warmB * exp(warmS / 10.7) * (this.asleep ? 0.8 : 1)) * (1 + this.plasma / 2200) - this.sweat) * min(1, dt / 45);      // g/h/m2
    this.skinFlow += (clamp((6.3 + 85 * warmC) / (1 + 0.42 * coldS), 0.8, 80) - this.skinFlow) * min(1, dt / 30); this.shiver += (clamp(19.4 * coldS * coldC + 9 * max(0, coldS - 6), 0, 180) - this.shiver) * min(1, dt / 25);
    const regE = this.sweat * 0.68, wRsw = eMax > 0 ? min(1, regE / eMax) : 1, evap = eMax * (0.06 + 0.94 * wRsw) , resp = 0.0014 * this.watts / A * (34 - Ta) + 0.0173 * this.watts / A * max(0, 5.87 - pa / 7.5 * 1.0); this.wet += (0.06 + 0.94 * min(1, regE / max(eMax, 1)) - this.wet) * min(1, dt / 20); this.evap = min(evap, eMax);
    const alpha = 0.0418 + 0.745 / (this.skinFlow + 0.585), kc = 5.28 + 1.163 * this.skinFlow, across = kc * (this.core - this.skin), work = this.effort > 0.05 ? 0.17 : 0;
    const M = this.watts / A * (1 - work); this.core = clamp(this.core + dt * (M - resp - across) * A / (3490 * m * (1 - alpha)), 35, 40.2); this.skin = clamp(this.skin + dt * (across - dry - this.evap) * A / (3490 * m * alpha), 12, 40); this.dry = dry;
  }

  fluids(dt) {
    const h = dt / 3600, sweatL = this.sweat * this.area / 1000 * h, breathL = 0.0145 * h * (this.minute || 7) / 7, drink = min(this.gutWater, this.gutWater * 1.6 * h * 2); this.gutWater -= drink;
    const over = this.water; this.urineRate += (clamp(1 + (over > 0 ? 9 * over : 2.4 * over) - 0.4 * this.effort, 0.35, 12) - this.urineRate) * min(1, dt / 400);        // ml/min, set by the water hormone
    const u = this.urineRate * 0.06 * h; this.water = clamp(this.water + drink - sweatL - breathL * 0.5 - u + 0.067 * h, -4, 2); this.bladder = clamp(this.bladder + u, 0, 0.9); if (this.bladder > 0.45) this.bladder = 0.05;
    this.plasma = this.water * 85; this.thirst = clamp(-this.water / 1.4, 0, 1);
  }

  signals(dt) {
    const w = this.wave, t = this.sinceP, RR = 60 / this.hr, PR = 0.155 - 0.045 * this.S, q = clamp(0.36 * sqrt(RR), 0.2, 0.42), g = (x, c, s, a) => a * exp(-0.5 * ((x - c) / s) ** 2);
    const one = (x, q) => g(x, 0.045, 0.019, 0.13) + g(x, PR - 0.022, 0.008, -0.09) + g(x, PR + 0.006, 0.0095, 1.12) + g(x, PR + 0.032, 0.009, -0.24) + g(x, PR + q * 0.76, 0.045 * sqrt(q / 0.36), 0.27) + g(x, PR + q * 0.62, 0.05, 0.05);
    this.noise = this.noise * 0.9 + (Math.random() - 0.5) * 0.1; const shake = 0.012 + 0.05 * min(1, this.shiver / 60) + 0.035 * (this.command > 0.1 ? 1 : 0);
    w.ecg = one(t, q) + one(t + this.rr, q) + this.noise * shake + 0.03 * sin(2 * PI * this.breath); w.art = this.P.ao; w.resp = this.lungV; w.co2 = this.capno;
    // the finger clip sees the pressure wave late, blurred, and scaled by skin blood flow
    this.plethLP += (this.P.ao - this.plethLP) * dt / 0.055; this.plethDC += (this.plethLP - this.plethDC) * dt / 1.4; w.pleth = clamp(0.5 + (this.plethLP - this.plethDC) / 60 * clamp(0.45 + this.skinFlow / 12, 0.4, 1.4), 0, 1.4);
    // brain waves: slow and tall asleep, alpha at rest, small and fast when busy
    const a = this.arousal, ph = this.eegPh, f = [1.4, 5.5, 10, 21, 34], amp = [1.1 * (1 - ramp(a, 0.05, 0.25)) + 0.05, 0.4 * (1 - ramp(a, 0.1, 0.35)) + 0.05, 0.42 * exp(-(((a - 0.32) / 0.13) ** 2)), 0.08 + 0.22 * a, 0.03 + 0.16 * a]; let s = 0;
    for (let i = 0; i < 5; i++) { ph[i] += 2 * PI * f[i] * dt * (1 + 0.25 * sin(this.time * (0.7 + i * 0.37) + i)); s += amp[i] * sin(ph[i]) * (0.75 + 0.35 * sin(this.time * (0.9 + 0.3 * i) + 2 * i)); } w.eeg = s;
    if (this.trace && (this.odd = !this.odd)) { if (this.trace.length > 6000) this.trace.length = 0; this.trace.push(w.ecg, w.art, w.pleth, w.resp, w.co2, w.eeg); }      // 200 samples a second for the monitor
  }

  // What the monitor and the renderer show.
  report() {
    const b = this.beat, r = (x, d = 0) => { const q = 10 ** d; return Math.round(x * q) / q; };
    return {
      hr: r(b.hr), sbp: r(b.sbp), dbp: r(b.dbp), map: r(b.map), sv: r(b.sv), co: r(b.co, 1), ef: r(b.ef * 100), spo2: r(min(this.sats * 100, 99.4)), rr: r(this.holding ? 0 : this.rate), vt: r(this.vt, 2), ve: r(this.holding ? 0 : this.vt * this.rate, 1), etco2: r(this.etCO2), pao2: r(this.paO2), paco2: r(this.paCO2), svo2: r(this.svo2 * 100),
      core: r(this.core, 1), skin: r(this.skin, 1), sweat: r(this.sweat * this.area / 1000, 2), shiver: r(this.shiver), vo2: r(this.vo2, 2), rq: r(this.rq, 2), watts: r(this.watts), kcal: r(this.energyUsed, 1), lactate: r(this.lactate, 1), glucose: r(this.glucose, 1), insulin: r(this.insulin), water: r(this.water, 2), urine: r(this.urineRate, 1), bladder: r(this.bladder * 1000), liver: r(this.liver), muscleFuel: r(this.muscleFuel),
      stress: r(this.S * 100), calm: r(this.N * 100), adrenaline: r(this.adrenaline * 100), pupil: r(this.pupil, 1), arousal: r(this.arousal, 2), fatigue: r(this.fatigue * 100), effort: r(this.effort * 100), hold: r(this.holding ? this.holdT : 0), asleep: this.asleep, out: r(this.outT, 1),
    };
  }
}
