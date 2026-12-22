// The kitchen card: what is in every glass, the blender's switch, the cake in the oven, the fork in the pasta, and a line
// that says what is going on.
import { h } from './panel.js';
import { S, ICINGS } from './settings.js';
import { ICONS } from './icons.js';
import { drinkOf } from '../food/drinks.js';
import { inGlass } from '../food/liquids.js';
import { linearToHex } from '../math.js';

const ml = (v) => (v < 0.5 ? 'empty' : `${v < 100 ? Math.round(v) : Math.round(v / 5) * 5} ml`), clock = (m) => `${Math.floor(m)} min`;
const thick = (mu) => (mu < 0.0022 ? 'runs like water' : mu < 0.015 ? 'runs like milk' : mu < 0.12 ? 'runs like cream' : mu < 0.8 ? 'pours like a smoothie' : mu < 5 ? 'as thick as yoghurt' : 'too thick to pour well');

// One sentence on what matters most right now.
function explain(q, i, c, jar) {
  if (i.oven) {
    const o = i.oven; if (o.phase === 'moving') return 'On its way.'; if (o.phase === 'batter') return `${Math.round(o.grams)} g of batter with ${Math.round(o.ml)} ml of volume, much of it air beaten into the butter and eggs.`;
    if (o.hot) return o.core < 60 ? 'The rim warms first. Baking powder gives off gas, and the bubbles that were beaten in begin to swell.' : o.core < 80 ? 'The middle still flows and is pushed up from below. This is when the dome forms.' : o.core < 97 ? 'Egg and starch have set, so the bubbles stay. Now water leaves the crust and it browns.' : 'The middle has reached the boiling point. From here it only dries out and browns.';
    return `${o.verdict[0].toUpperCase()}${o.verdict.slice(1)}.`;
  }
  if (i.pasta) {
    const p = i.pasta, k = Math.round(p.cooked * 100); if (c.id === 'boil') return p.temp < 60 ? 'Stiff as glass until the water reaches it.' : k < 35 ? 'Starch swells from the outside in. The strands under water already bend, the ends in the air do not.' : k < 85 ? 'Al dente comes just before the last thin core of dry starch disappears.' : 'Cooked through. The strands have taken up more than their own weight in water.';
    if (c.id === 'snap') return p.snaps ? `Snapped ${p.snaps} time${p.snaps === 1 ? '' : 's'}. The first break sends a wave along the rod that breaks it again, which is why it hardly ever makes just two halves.` : 'Grab an end and bend. Dry pasta gives way when its outer side is stretched by about one and a half per cent.';
    return p.fork === 'down' ? 'Every turn presses the strands harder against the tines, so the grip multiplies.' : p.fork === 'up' ? 'What was wound up holds. The rest slides off, slowed by sauce and starch.' : 'Soft strands slide past each other and never pass through one another.';
  }
  const b = i.blender; if (b) {
    if (b.rpm > 20) return i.pieces > 60 ? 'The blades chop, the whirl pulls everything down the middle and up along the glass.' : i.pieces > 8 ? 'The big lumps are gone. What is left is ground until it no longer catches on the blades.' : 'Smooth. More blending only beats in air, which makes it paler and thicker.';
    if (i.busy) return 'The lid is off. How it runs over the lip depends on how thick it turned out.'; if (jar?.ml > 20 && i.pieces < 4) return `It ${thick(jar.mu).replace(/^(as|too)/, 'is $1')}${jar.temp < 12 ? `, chilled to ${Math.round(jar.temp)} \u00b0C by the ice` : ''}.`;
    return i.pieces || jar?.ml > 5 ? 'Every piece floats or sinks by its real density. Switch the blender on when it is all in.' : 'Clean and empty. Add food and something to drink from the Food tab.';
  }
  if (q?.ml > 5 && c.id === 'drinks') return `What is in the ${q.name.toLowerCase()} ${thick(q.mu).replace(/^(as|too)/, 'is $1')} and weighs ${q.dens.toFixed(2)} kg a litre. Lighter liquids float on it, heavier ones sink through.`;
  return { board: 'Each vegetable is solid all the way through, so every cut shows what is really inside there.', fruitcut: 'Seeds, segments and stones sit where they grow. Slice the slices, too.', loaf: 'A cheese gives or cracks by how stiff and how strong it is. Try the mallet on each.', smash: 'Food breaks where the blow goes beyond its strength: a melon at 3 m/s, a coconut much later.', eggs: 'An eggshell is a third of a millimetre thick. A drop of a few centimetres is enough.', cakecut: 'Crumb is foam: it squashes under the blade and springs back.', fruitsplash: 'An apple is a quarter air and floats. A grape is mostly sugar water and sinks.', fruitcloth: 'The linen carries the fruit and stretches under its weight.' }[c.id] || 'Food, cloth and liquids push on each other here.';
}

export class KitchenCard {
  // on: { send(act, options), panel() shows the Food tab }
  constructor(root, panel, on) {
    this.root = root; this.on = on; this.target = 0; this.t = 0; this.info = null; this.rows = []; const btn = (text, fn, cls = '') => h('button', { type: 'button', class: `btn small ${cls}`, text, onclick: fn }), slide = (k, label, min, max, o) => panel.control({ t: 'slider', k, label, min, max, ...o });
    const fold = h('button', { type: 'button', class: 'fold', 'aria-label': 'Fold the kitchen card', 'aria-expanded': 'true', html: ICONS.fold, onclick: () => { const f = root.classList.toggle('folded'); fold.setAttribute('aria-expanded', !f); } }); this.foldBtn = fold;
    this.title = h('h2', {}); this.quick = h('div', { class: 'kquick' });
    this.vessels = h('div', { class: 'kvessels', role: 'radiogroup', 'aria-label': 'Food and drink go into' });
    this.blendBtn = btn('Blend', () => on.send('blend', { on: !this.info?.blender?.on, speed: S.blendSpeed }), 'primary'); this.pourBtn = btn('Pour into a glass', () => this.pour()); this.rinseBtn = btn('Rinse', () => on.send('rinse', { vessel: this.target }));
    this.blender = h('div', { class: 'kpart' }, slide('blendSpeed', 'Speed', 0.1, 1, { unit: '%', scale: 100, dp: 0 })); this.name = h('p', { class: 'kname' }); this.parts = h('p', { class: 'kparts' });
    this.bakeBtn = btn('Bake', () => on.send('bake', { on: !this.info?.oven?.hot, temp: S.bakeTemp, minutes: S.bakeTime, pace: S.bakePace }), 'primary'); this.outBtn = btn('Turn out', () => on.send('turnOut')); this.newBtn = btn('New batter', () => on.batter());
    this.cells = {}; const cell = (k, label) => h('div', {}, (this.cells[k] = h('b', {})), h('small', { text: label }));
    this.oven = h('div', { class: 'kpart' }, h('div', { class: 'kbar' }, (this.bar = h('i', {}))), h('div', { class: 'kcells' }, cell('time', 'baked'), cell('core', 'in the middle'), cell('top', 'crust'), cell('rise', 'tall')), slide('bakeTemp', 'Oven', 90, 280, { unit: '\u00b0C', step: 5, dp: 0 }), slide('bakeTime', 'Time', 5, 120, { unit: 'min', step: 1, dp: 0 }));
    this.icing = h('div', { class: 'chips' }, ...Object.keys(ICINGS).map((id) => h('button', { type: 'button', class: 'chip', 'data-id': id, text: id === 'none' ? 'Plain' : id[0].toUpperCase() + id.slice(1), onclick: () => on.send('ice', { id }) })));
    this.pasta = h('div', { class: 'kpart' }, h('div', { class: 'kcells' }, cell('strands', 'strands'), cell('cooked', 'cooked'), cell('heat', 'temperature'), cell('snaps', 'snapped'))); this.forkBtn = btn('Wind up', () => { const f = this.info?.pasta?.fork; on.send('twirl', f === 'down' ? { want: 'up' } : { at: [0, 0.03, 0], want: 'down', speed: S.twirlSpeed }); }, 'primary'); this.awayBtn = btn('Lay the fork aside', () => on.send('twirl', { want: 'away' }));
    this.clearBtn = btn('Clear the counter', () => on.send('rinse', { vessel: -1 })); this.addBtn = btn('Add food or drink', () => on.panel()); this.say = h('p', { class: 'say' });
    this.quick.append(this.blendBtn, this.pourBtn, this.bakeBtn, this.outBtn, this.forkBtn, this.awayBtn);
    root.append(h('div', { class: 'mhead' }, this.title, fold), h('div', { class: 'kbody' }, this.vessels, this.name, this.parts, this.oven, this.pasta, this.blender), this.quick, h('div', { class: 'kbody' }, this.icing, this.say, h('div', { class: 'kquick' }, this.addBtn, this.rinseBtn, this.clearBtn, this.newBtn)));
  }
  clear(c) {
    this.info = null; this.scene = c; this.target = 0; this.t = 0; this.rows = []; this.vessels.replaceChildren(); this.hinted = null; this.title.textContent = c?.blender ? 'Blender' : c?.oven ? 'Cake' : c?.pasta ? 'Spaghetti' : 'Kitchen'; this.say.textContent = ''; this.on.vessels([]);
  }
  // The next vessel that still has room.
  pour() { const r = this.info?.read || []; const from = r.find((q) => q.i === this.target && q.ml > 10) || r.find((q) => q.ml > 10); if (!from) return; const to = r.filter((q) => q !== from).sort((a, b) => a.ml / a.full - b.ml / b.full)[0]; if (to) this.on.send('pourFrom', { from: from.i, to: to.i }); }
  aim(i) { this.target = i; this.t = 0; this.on.vessels(this.info?.read || [], i); if (this.info) this.draw(); }
  feed(info) {
    const was = this.info; this.info = info; if (was && info.missed > was.missed) this.on.say('The knife met nothing. Draw the line across some food.'); if (was && info.ajar > was.ajar) this.on.say('The lid does not close. Take something out, or cut it smaller.'); if (was && info.brim > was.brim) this.on.say('It is full to the brim. Pour some out, or pick another glass.'); if (was && info.full > was.full) this.on.say('The counter is full. Clear some of it first.');
    const now = performance.now(), key = `${info.blender?.on}${info.busy}${info.oven?.phase}${info.pasta?.fork}${info.oven?.icing}`; if (now - this.t < 160 && key === this.key) return; this.t = now; this.key = key; this.draw();
  }
  draw() {
    const i = this.info, c = this.scene, set = (e, t) => { if (e.textContent !== t) e.textContent = t; }, show = (e, on) => { if (e.hidden === on) e.hidden = !on; }, r = i.read;
    if (this.rows.length !== r.length) { this.rows = r.map((q) => { const dot = h('i', {}), name = h('span', { class: 'kn', text: q.name }), val = h('span', { class: 'kv' }), fill = h('em', {}); const b = h('button', { type: 'button', role: 'radio', class: 'kves', onclick: () => this.aim(q.i) }, dot, name, val, h('span', { class: 'kfill' }, fill)); return { b, dot, val, fill, i: q.i }; }); this.vessels.replaceChildren(...this.rows.map((x) => x.b)); if (!r.some((q) => q.i === this.target)) this.target = r[0]?.i ?? 0; this.on.vessels(r, this.target); }
    r.forEach((q, k) => { const x = this.rows[k], col = q.ml > 0.5 ? linearToHex(inGlass(q.K, q.S)) : 'transparent'; set(x.val, ml(q.ml)); if (x.col !== col) { x.col = col; x.dot.style.background = x.fill.style.background = col; } x.fill.style.width = `${Math.min(100, (q.ml / q.full) * 100)}%`; x.b.setAttribute('aria-checked', q.i === this.target); });
    show(this.vessels, r.length > 0 && !i.oven); const q = r.find((x) => x.i === this.target), b = i.blender, jar = b && r[0];
    show(this.blendBtn, !!b); show(this.blender, !!b); show(this.pourBtn, r.length > 1); if (b) set(this.blendBtn, b.on ? 'Stop' : 'Blend'); this.blendBtn.disabled = i.busy; this.pourBtn.disabled = i.busy || !r.some((x) => x.ml > 10); set(this.pourBtn, i.busy ? 'Pouring' : b && this.target === 0 ? 'Pour into a glass' : 'Pour into the next'); show(this.rinseBtn, r.length > 0);
    const d = b ? drinkOf(i.mix) : null; show(this.name, !!d); show(this.parts, !!d && d.parts.length > 1); if (d) { set(this.name, d.name); set(this.parts, d.parts.slice(0, 7).map(([n, v]) => `${n} ${v < 100 ? Math.round(v) : Math.round(v / 5) * 5} ml`).join(', ')); }
    const o = i.oven, out = o && (o.phase === 'out' || o.phase === 'served'); show(this.oven, !!o && c.id !== 'cakecut'); show(this.bakeBtn, !!o && o.phase !== 'served' && c.id !== 'cakecut'); show(this.outBtn, !!o && o.phase === 'out'); show(this.newBtn, !!o && c.id !== 'cakecut'); show(this.icing, !!out);
    if (o) { set(this.bakeBtn, o.hot ? 'Take it out' : o.phase === 'out' ? 'Bake longer' : 'Bake'); this.bakeBtn.disabled = o.phase === 'moving'; set(this.cells.time, clock(o.minutes)); set(this.cells.core, `${Math.round(o.core)} \u00b0C`); set(this.cells.top, `${Math.round(o.top)} \u00b0C`); set(this.cells.rise, `${Math.round(o.height)} mm`); this.bar.style.width = `${Math.min(100, (o.minutes / o.want) * 100)}%`; for (const x of this.icing.children) x.setAttribute('aria-pressed', x.dataset.id === o.icing); }
    const p = i.pasta; show(this.pasta, !!p); show(this.forkBtn, !!p?.fork); show(this.awayBtn, !!p?.fork && p.fork !== 'away'); if (p) { set(this.cells.strands, `${p.strands}`); set(this.cells.cooked, `${Math.round(p.cooked * 100)}%`); set(this.cells.heat, `${Math.round(p.temp)} \u00b0C`); set(this.cells.snaps, `${p.snaps}\u00d7`); set(this.forkBtn, p.fork === 'down' ? 'Lift the fork' : 'Wind up'); }
    show(this.clearBtn, !r.length && !o && !p); set(this.say, explain(q, i, c, jar)); show(this.quick, !!(b || o || p?.fork || r.length > 1));
  }
}
