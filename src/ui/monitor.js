// The vitals monitor: live traces of the person's signals, the numbers beside them, and a line that says what the body is doing.
import { h } from './panel.js';
import { ICONS } from './icons.js';

const RATE = 200, KEEP = RATE * 16;
// channel in the stream, colour, seconds on screen, range, and the numbers beside the trace
const STRIPS = [
  { ch: 0, color: '#0aac23', name: 'Heart', trace: 'Electrocardiogram', span: 4, lo: -0.45, hi: 1.35, unit: '/min', val: (r) => r.hr, at: (v) => `${v.toFixed(2)} mV` },
  { ch: 1, color: '#eb6263', name: 'Blood pressure', trace: 'Pressure in the aorta', span: 4, fit: [60, 130], unit: 'mmHg', val: (r) => `${r.sbp}/${r.dbp}`, at: (v) => `${v.toFixed(0)} mmHg` },
  { ch: 2, color: '#00a888', name: 'Oxygen', trace: 'Finger pulse', span: 4, lo: -0.05, hi: 1.15, unit: '%', val: (r) => r.spo2, at: (v) => `${(v * 100).toFixed(0)}% of full scale` },
  { ch: 3, color: '#d28e05', name: 'Breathing', trace: 'Air in the lungs', span: 16, fit: [0, 0.9], unit: '/min', val: (r) => (r.hold ? 'held' : r.rr), at: (v) => `${v.toFixed(2)} l above rest` },
  { ch: 5, color: '#9887ef', name: 'Brain', trace: 'Electroencephalogram', span: 4, lo: -1.6, hi: 1.6, unit: '', val: (r) => (r.out > 0 ? 'out cold' : r.asleep ? 'asleep' : r.arousal > 0.72 ? 'alert' : r.arousal > 0.42 ? 'active' : 'calm'), at: (v) => `${(v * 50).toFixed(0)} \u00b5V` },
];
const TABLE = [
  ['Heart and vessels', [['Blood pumped', 'co', 'l/min', 1], ['Per beat', 'sv', 'ml'], ['Emptied per beat', 'ef', '%'], ['Mean pressure', 'map', 'mmHg']]],
  ['Lungs and blood gases', [['Air per breath', 'vt', 'l', 2], ['Air per minute', 've', 'l', 1], ['Oxygen in arteries', 'pao2', 'mmHg'], ['Carbon dioxide', 'paco2', 'mmHg'], ['Oxygen left in veins', 'svo2', '%']]],
  ['Heat', [['Core', 'core', '\u00b0C', 1], ['Skin', 'skin', '\u00b0C', 1], ['Sweat', 'sweat', 'l/h', 2], ['Shivering', 'shiver', 'W/m\u00b2']]],
  ['Energy and water', [['Power', 'watts', 'W'], ['Oxygen used', 'vo2', 'l/min', 2], ['Energy used', 'kcal', 'kcal', 1], ['Blood sugar', 'glucose', 'mmol/l', 1], ['Insulin', 'insulin', 'mU/l'], ['Lactate', 'lactate', 'mmol/l', 1], ['Water balance', 'water', 'l', 2], ['Bladder', 'bladder', 'ml']]],
  ['Nerves', [['Alarm nerves', 'stress', '%'], ['Calming nerves', 'calm', '%'], ['Adrenaline', 'adrenaline', '%'], ['Pupil', 'pupil', 'mm', 1], ['Effort', 'effort', '%'], ['Tiredness', 'fatigue', '%']]],
];

// One sentence on what matters most right now.
export function explain(b) {
  const r = b.report, cold = r.shiver > 12, wet = r.sweat > 0.25;
  if (r.hold) return r.spo2 < 90 ? `Holding for ${r.hold} s. Oxygen is running low and carbon dioxide (${r.paco2} mmHg) forces the next breath soon.` : `Holding for ${r.hold} s. Carbon dioxide builds up; that, more than low oxygen, makes the urge to breathe.`;
  if (r.out > 0) return 'Knocked out: the waking brain is off for some seconds. Heart and breathing carry on.';
  if (b.limp) return 'Every muscle is relaxed. Heart and breathing carry on, run by the brainstem.';
  if (b.state === 'down') return 'On the ground, bracing and getting ready to stand up.';
  if (b.state === 'rise') return 'Getting up. Blood sinks to the legs, so the heart speeds up to keep the pressure.';
  if (r.adrenaline > 28 && r.effort < 40) return 'Startled: adrenaline quickens the heart, raises the pressure and widens the pupils.';
  if (r.spo2 < 91) return `Thin air: the blood carries only ${r.spo2}% of its oxygen, so heart and breath speed up.`;
  if (r.fatigue > 90) return 'The muscles have used up their quick fuel. A rest pays the oxygen back.';
  if (r.effort > 55) return r.lactate > 2.5 ? `Hard work: ${r.co} litres of blood a minute, and lactate at ${r.lactate} mmol/l.` : 'Starting hard work: pulse, pressure and breath climb over the next minute or two.';
  if (cold) return `Shivering: the muscles burn fuel just to make heat. The skin is down to ${r.skin} \u00b0C.`;
  if (wet) return `Sweating ${r.sweat} l an hour. Its evaporation carries the heat away.`;
  if (r.effort > 18) return 'Working muscles draw more blood, and the breath follows the carbon dioxide they make.';
  if (r.core > 37.7) return `Core at ${r.core} \u00b0C: the skin vessels open wide to let the heat out.`;
  if (r.skin < 30) return 'The skin vessels close to keep the warmth inside.';
  if (r.glucose > 6.3) return 'The meal has reached the blood. Insulin moves the sugar into liver and muscle.';
  if (r.asleep) return 'Asleep: slow heart, slow breath and tall, slow brain waves.';
  return 'At rest. The heart slows a little with every breath out.';
}

export class Monitor {
  constructor(root) {
    this.root = root; this.buf = STRIPS.map(() => new Float32Array(KEEP)); this.n = 0; this.t = 0; this.fit = STRIPS.map((s) => (s.fit ? s.fit.slice() : [s.lo, s.hi])); this.point = null; this.dirty = true;
    this.canvas = h('canvas', { class: 'traces', 'aria-hidden': 'true' }); this.g = this.canvas.getContext('2d');
    this.vals = STRIPS.map((s) => h('b', {})); const rows = STRIPS.map((s, i) => h('div', { class: 'vital', 'data-short': ['Heart', 'Pressure', 'Oxygen', 'Breath', 'Brain'][i] }, h('span', { class: 'vname' }, h('i', { style: `background:${s.color}` }), s.name), h('span', { class: 'vval' }, this.vals[i], h('small', { text: s.unit }))));
    this.temp = h('b', {}); rows.push(h('div', { class: 'vital flat', 'data-short': 'Temp' }, h('span', { class: 'vname', text: 'Body temperature' }), h('span', { class: 'vval' }, this.temp, h('small', { text: '\u00b0C' }))));
    this.say = h('p', { class: 'say' }); this.tip = h('span', { class: 'tip', hidden: true }); this.cells = {};
    const table = h('table', {}, ...TABLE.map(([title, items]) => h('tbody', {}, h('tr', {}, h('th', { colspan: 2, scope: 'rowgroup', text: title })), ...items.map(([label, key, unit, dp]) => { const c = (this.cells[key] = h('b', {})); c.dp = dp || 0; return h('tr', {}, h('td', { text: label }), h('td', {}, c, h('small', { text: ` ${unit}` }))); }))));
    this.more = h('div', { class: 'more', hidden: true, tabindex: 0, role: 'region', 'aria-label': 'All values' }, table);
    this.moreBtn = h('button', { type: 'button', class: 'link', 'aria-expanded': 'false', text: 'All values', onclick: () => { const on = this.more.hidden; this.more.hidden = !on; this.moreBtn.setAttribute('aria-expanded', on); this.moreBtn.textContent = on ? 'Fewer values' : 'All values'; this.root.classList.toggle('open', on); } });
    this.foldBtn = h('button', { type: 'button', class: 'fold', title: 'Fold the monitor', 'aria-label': 'Fold the monitor', 'aria-expanded': 'true', html: ICONS.fold, onclick: () => { const on = root.classList.toggle('folded'); this.foldBtn.setAttribute('aria-expanded', !on); this.dirty = true; this.wake?.(); } });
    root.append(h('div', { class: 'mhead' }, h('h2', { text: 'Vitals' }), this.moreBtn, this.foldBtn), h('div', { class: 'strips' }, this.canvas, this.tip, ...rows), this.say, this.more);
    const strips = this.canvas.parentElement; strips.addEventListener('pointermove', (e) => { const r = this.canvas.getBoundingClientRect(); this.point = [e.clientX - r.left, e.clientY - r.top]; this.dirty = true; this.wake?.(); }); strips.addEventListener('pointerleave', () => { this.point = null; this.dirty = true; this.wake?.(); });
  }

  clear() { this.n = 0; this.buf.forEach((b) => b.fill(0)); this.fit = STRIPS.map((s) => (s.fit ? s.fit.slice() : [s.lo, s.hi])); this.last = 0; this.dirty = true; }

  // A frame message from the solver.
  feed(b) {
    const w = b.wave, c = b.channels; for (let i = 0; i + c <= w.length; i += c) { STRIPS.forEach((s, k) => { this.buf[k][this.n % KEEP] = w[i + s.ch]; }); this.n++; } this.state = b; if (w.length) this.dirty = true;
    const now = performance.now(); if (now - (this.last || 0) < 240) return; this.last = now; const r = b.report;
    STRIPS.forEach((s, i) => { const t = String(s.val(r)); if (this.vals[i].textContent !== t) this.vals[i].textContent = t; }); this.temp.textContent = r.core.toFixed(1); const say = explain(b); if (this.say.textContent !== say && now - (this.said || 0) > 1600) { this.said = now; this.say.textContent = say; }
    if (!this.more.hidden) for (const k in this.cells) this.cells[k].textContent = r[k].toFixed(this.cells[k].dp);
  }

  // The newest sample is written at the head, which sweeps from left to right as on a ward monitor.
  draw(dpr) {
    if (!this.dirty || this.root.hidden) return; this.dirty = false; const c = this.canvas, W = c.clientWidth, H = c.clientHeight; if (!W || !H) return; if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = this.g, rows = STRIPS.length, rh = H / rows; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.lineJoin = g.lineCap = 'round'; let tip = null;
    STRIPS.forEach((s, k) => {
      const b = this.buf[k], N = s.span * RATE, head = this.n % N, from = this.n - head, step = Math.max(1, Math.floor(N / W / 2)), y0 = k * rh + rh - 5, room = rh - 10, F = this.fit[k];
      if (s.fit) { let lo = 1e9, hi = -1e9; for (let i = Math.max(0, this.n - N); i < this.n; i += 4) { const v = b[i % KEEP]; if (v < lo) lo = v; if (v > hi) hi = v; } if (hi > lo) { const p = Math.max((hi - lo) * 0.1, (s.fit[1] - s.fit[0]) * 0.06); F[0] += (Math.min(lo - p, s.fit[0]) - F[0]) * 0.06; F[1] += (Math.max(hi + p, s.fit[1]) - F[1]) * 0.06; } }
      const X = (i) => (i / N) * W, Y = (v) => y0 - Math.max(0, Math.min(1, (v - F[0]) / (F[1] - F[0]))) * room; g.strokeStyle = '#303338'; g.lineWidth = 1; if (k) { g.beginPath(); g.moveTo(0, k * rh + 0.5); g.lineTo(W, k * rh + 0.5); g.stroke(); }
      g.strokeStyle = s.color; g.lineWidth = 1.7; const run = (a, e, base) => { if (e <= a || base + a < 0) return; g.beginPath(); for (let i = a, first = true; i < e; i += step, first = false) { let v = b[(base + i) % KEEP]; if (k === 0) for (let j = 1; j < step; j++) { const q = b[(base + i + j) % KEEP]; if (Math.abs(q) > Math.abs(v)) v = q; } first ? g.moveTo(X(i), Y(v)) : g.lineTo(X(i), Y(v)); } g.stroke(); };
      run(0, head, from); if (this.n >= N) run(head + Math.round(N * 0.04), N, from - N); if (this.n) { g.fillStyle = s.color; g.beginPath(); g.arc(X(head), Y(b[(this.n - 1 + KEEP) % KEEP]), 2.4, 0, 7); g.fill(); }
      const p = this.point; if (p && p[0] >= 0 && p[0] <= W && p[1] >= k * rh && p[1] < (k + 1) * rh) { const i = Math.floor((p[0] / W) * N), at = i < head ? from + i : from - N + i; if (at >= 0 && at < this.n) { const v = b[at % KEEP]; g.strokeStyle = '#a5a49e'; g.lineWidth = 1; g.beginPath(); g.moveTo(p[0], k * rh + 3); g.lineTo(p[0], (k + 1) * rh - 3); g.stroke(); g.fillStyle = '#efece6'; g.beginPath(); g.arc(p[0], Y(v), 3, 0, 7); g.fill(); tip = { x: p[0], y: k * rh, text: `${s.trace}: ${s.at(v)}` }; } }
    });
    this.tip.hidden = !tip; if (tip) { this.tip.textContent = tip.text; const w = this.root.clientWidth - 20; this.tip.style.left = `${Math.max(0, Math.min(tip.x - 60, w - 190))}px`; this.tip.style.top = `${tip.y < 20 ? rh - 2 : tip.y - 22}px`; }
  }
}
