// Builds the settings panel from the schema in settings.js and keeps it in step with the state.
import { S, base, touch, TABS, TOOLS, PRINT_NAMES, CONDITIONS, LIQUIDS, CLIMATES, CAKES, FOODS, PREPS, hasPerson, sceneTools, presets, setPresets, snapshot } from './settings.js';
import { SCENES, sceneById } from '../sim/scenes.js';
import { FOOD_GROUPS } from '../food/kinds.js';
import { LIQUID_GROUPS } from '../food/liquids.js';
import { FABRICS } from '../fabrics.js';
import { ENVIRONMENTS } from '../render/env.js';
import { clamp } from '../math.js';
import { ICONS } from './icons.js';

export const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v; else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'style') e.style.cssText = v;
    else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.filter((k) => k != null));
  return e;
};
let uid = 0;

export class Panel {
  // on: { change(key), scene(id), fabric(id), env(id), condition(c), climate(c), deed(name), action(name), image(file), preset(data) }
  constructor(root, toolbar, on) { this.on = on; this.syncers = []; this.build(root); this.buildTools(toolbar); this.sync(); }

  sync() { for (const f of this.syncers) f(); }
  set(k, v) { S[k] = v; touch(k); this.on.change(k); this.sync(); }

  // ------------------------------------------------------------- controls
  control(c) { const e = this[c.t](c); if (c.when) this.syncers.push(() => { e.hidden = !c.when(S); }); return e; }

  slider(c) {
    const id = `c${++uid}`, k = c.k, log = c.log, scale = c.scale || 1, dp = c.dp ?? 2;
    const pow = c.curve || 1;      // gives more room to small values where a logarithm cannot reach zero
    const to = (v) => (log ? Math.log(v / c.min) / Math.log(c.max / c.min) : Math.max((v - c.min) / (c.max - c.min), 0) ** (1 / pow));
    const from = (x) => { let v = log ? c.min * (c.max / c.min) ** x : c.min + x ** pow * (c.max - c.min); if (c.step) v = Math.round(v / c.step) * c.step; return v; };
    const fmt = (v) => { const x = v * scale; return x !== 0 && Math.abs(x) < 10 ** -dp ? x.toPrecision(1) : x.toFixed(Math.abs(x) >= 100 ? Math.min(dp, 0) : dp); };
    const name = h('label', { for: id, text: c.label, title: c.tip });
    const reset = h('button', { class: 'reset', type: 'button', title: 'Back to the preset value', 'aria-label': `Reset ${c.label}`, html: ICONS.reset, onclick: () => { S[k] = base[k]; this.on.change(k); this.sync(); } });
    const num = h('input', { type: 'text', inputmode: 'decimal', class: 'num', 'aria-label': `${c.label} value` });
    const range = h('input', { type: 'range', id, min: 0, max: 1000, step: 1 });
    range.addEventListener('input', () => this.set(k, from(range.value / 1000)));
    num.addEventListener('change', () => { const v = parseFloat(num.value.replace(',', '.')); if (Number.isFinite(v)) this.set(k, clamp(v / scale, c.min, c.max)); this.sync(); });
    num.addEventListener('focus', () => num.select());
    num.addEventListener('keydown', (e) => { if (e.key === 'Enter') num.blur(); });
    const row = h('div', { class: 'row slider' }, h('div', { class: 'head' }, name, reset, h('span', { class: 'val' }, num, h('span', { class: 'unit', text: c.unit || '' }))), range);
    this.syncers.push(() => {
      const x = clamp(to(S[k]), 0, 1) * 1000, text = fmt(S[k]);
      if (document.activeElement !== range || Math.abs(range.value - x) > 1) range.value = x;
      if (document.activeElement !== num) num.value = text;
      num.style.width = `${Math.max(text.length, 2) + 1.2}ch`;
      range.style.setProperty('--f', `${x / 10}%`); range.setAttribute('aria-valuetext', `${text} ${c.unit || ''}`);
      const changed = k in base && Math.abs(to(base[k]) - to(S[k])) > 0.002; row.classList.toggle('changed', changed); reset.tabIndex = changed ? 0 : -1;
    });
    return row;
  }

  toggle(c) {
    const box = h('input', { type: 'checkbox', role: 'switch', onchange: () => this.set(c.k, box.checked) });
    this.syncers.push(() => { box.checked = S[c.k]; });
    return h('label', { class: 'row toggle', title: c.tip }, h('span', { text: c.label }), box);
  }

  select(c) {
    const s = h('select', { onchange: () => this.set(c.k, c.opts[s.selectedIndex][0]) }, ...c.opts.map(([, t]) => h('option', { text: t })));
    this.syncers.push(() => { s.selectedIndex = Math.max(0, c.opts.findIndex(([v]) => v === S[c.k])); });
    return h('label', { class: 'row select', title: c.tip }, h('span', { text: c.label }), s);
  }

  colour(c) {
    const i = h('input', { type: 'color', oninput: () => this.set(c.k, i.value) }); this.syncers.push(() => { i.value = S[c.k]; });
    return h('label', { class: 'row pick', title: c.tip }, h('span', { text: c.label }), i);
  }

  button(c) { return h('button', { type: 'button', class: 'btn small', text: c.label, onclick: () => this.on.action(c.act) }); }

  // -------------------------------------------------------------- layout
  build(root) {
    const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Settings' }), body = h('div', { class: 'body' });
    this.pages = {};
    const show = (id, focus) => {
      this.tab = id;
      for (const [k, p] of Object.entries(this.pages)) { const on = k === id; p.page.hidden = !on; p.tab.setAttribute('aria-selected', on); p.tab.tabIndex = on ? 0 : -1; if (on && focus) p.tab.focus(); }
      body.scrollTop = 0;
    };
    this.show = show;
    TABS.forEach((t, i) => {
      const tab = h('button', { type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-controls': `page-${t.id}`, text: t.name, onclick: () => show(t.id) });
      tab.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); let k = i; do k = (k + d + TABS.length) % TABS.length; while (this.pages[TABS[k].id].tab.hidden); show(TABS[k].id, true); } });
      const page = h('div', { class: 'page', role: 'tabpanel', id: `page-${t.id}`, 'aria-labelledby': `tab-${t.id}` });
      for (const s of t.sections) {
        const sec = h('section', {});
        if (s.title) sec.append(h('h2', {}, h('span', { text: s.title }), s.reset ? h('button', { type: 'button', class: 'link', text: 'Reset to preset', onclick: () => this.on.action('resetFabric') }) : null));
        if (s.custom) sec.append(...[this[s.custom]()].flat());
        for (const c of s.items || []) sec.append(this.control(c));
        if (s.person) this.syncers.push(() => { sec.hidden = !hasPerson(); });
        if (s.when) this.syncers.push(() => { sec.hidden = !s.when(sceneById(S.scene)); });
        page.append(sec);
      }
      this.pages[t.id] = { tab, page }; tabs.append(tab); body.append(page);
    });
    root.append(tabs, body);
    // a person or a kitchen: only one of the two tabs has something to show
    this.syncers.push(() => { const p = hasPerson(); this.pages.body.tab.hidden = !p; this.pages.food.tab.hidden = p; if (this.pages[this.tab].tab.hidden) show('scene'); });
    show('scene');
  }

  buildTools(bar) {
    this.toolBtns = TOOLS.map((t) => h('button', { type: 'button', class: 'tool', 'data-tool': t.id, title: `${t.name} (${t.key})`, 'aria-label': t.name, html: ICONS[t.id], onclick: () => this.on.action('tool', t.id) }));
    bar.append(...this.toolBtns);
    const opt = document.getElementById('toolopts');
    const groups = TOOLS.map((t) => { const g = h('div', { class: 'opts' }, ...t.items.map((c) => this.control(c))); opt.append(g); return g; });
    this.syncers.push(() => { const show = sceneTools(); bar.classList.toggle('many', show.length > 9); bar.classList.toggle('most', show.length > 11); TOOLS.forEach((t, i) => { this.toolBtns[i].hidden = !show.includes(t); }); });
    this.syncers.push(() => TOOLS.forEach((t, i) => { const on = t.id === S.tool; this.toolBtns[i].setAttribute('aria-pressed', on); groups[i].hidden = !on; if (on) opt.hidden = ![...groups[i].children].some((c) => !c.hidden); }));
  }

  // ------------------------------------------------------------- galleries
  scenes() {
    const cards = SCENES.map((c, i) => h('button', { type: 'button', class: 'card', title: c.note, onclick: () => this.on.scene(c.id) }, h('span', { class: 'thumb', style: `--i:${i};--n:${SCENES.length - 1}` }), h('span', { class: 'name', text: c.name })));
    const kind = (c) => (c.person ? 'body' : c.food ? 'food' : c.wet ? 'water' : 'cloth'), group = (name, k) => [h('h3', { text: name }), h('div', { class: 'cards' }, ...cards.filter((_, i) => kind(SCENES[i]) === k))];
    const note = h('p', { class: 'note' });
    this.syncers.push(() => { SCENES.forEach((c, i) => { cards[i].setAttribute('aria-pressed', c.id === S.scene); if (c.id === S.scene) note.textContent = c.note; }); });
    return [note, ...group('Food', 'food'), ...group('Body', 'body'), ...group('Water', 'water'), ...group('Cloth', 'cloth'), this.toggle({ k: 'keepLook', label: 'Keep my fabric, liquid and light when switching' })];
  }

  fabrics() {
    const out = [], items = [];
    for (const g of [...new Set(FABRICS.map((f) => f.group))]) {
      const row = h('div', { class: 'swatches' });
      FABRICS.forEach((f, i) => { if (f.group !== g) return; const b = h('button', { type: 'button', class: 'swatch', onclick: () => this.on.fabric(f.id) }, h('span', { class: 'weave', style: `--i:${i};--n:${FABRICS.length - 1}` }), h('span', { class: 'name', text: f.name })); items.push([f.id, b]); row.append(b); });
      out.push(h('h3', { text: g }), row);
    }
    this.syncers.push(() => items.forEach(([id, b]) => b.setAttribute('aria-pressed', id === S.fabric)));
    return out;
  }

  print() {
    const colour = (k, label) => { const i = h('input', { type: 'color', 'aria-label': label, oninput: () => this.set(k, i.value) }); this.syncers.push(() => { i.value = S[k]; }); return h('label', { class: 'colour' }, i, h('span', { text: label })); };
    const chips = Object.entries(PRINT_NAMES).filter(([k]) => k !== 'image').map(([k, n]) => [k, h('button', { type: 'button', class: 'chip', text: n, onclick: () => this.set('print', k) })]);
    const file = h('input', { type: 'file', accept: 'image/*', class: 'sr', tabindex: -1, 'aria-hidden': 'true', onchange: () => { if (file.files[0]) this.on.image(file.files[0]); file.value = ''; } });
    const own = h('button', { type: 'button', class: 'chip', text: 'Use an image\u2026', onclick: () => file.click() });
    this.syncers.push(() => { chips.forEach(([k, b]) => b.setAttribute('aria-pressed', S.print === k)); own.setAttribute('aria-pressed', S.print === 'image'); });
    return [h('div', { class: 'colours' }, colour('color', 'Main'), colour('color2', 'Second'), colour('color3', 'Third')), h('div', { class: 'chips' }, ...chips.map(([, b]) => b), own, file)];
  }

  envs() {
    const items = ENVIRONMENTS.map((e, i) => h('button', { type: 'button', class: 'card', onclick: () => this.on.env(e.id) }, h('span', { class: 'thumb env', style: `--i:${i};--n:${ENVIRONMENTS.length - 1}` }), h('span', { class: 'name', text: e.name })));
    this.syncers.push(() => ENVIRONMENTS.forEach((e, i) => items[i].setAttribute('aria-pressed', e.id === S.env)));
    return h('div', { class: 'cards' }, ...items);
  }

  conditions() { return h('div', { class: 'chips' }, ...CONDITIONS.map((c) => h('button', { type: 'button', class: 'chip', text: c.name, onclick: () => this.on.condition(c) }))); }

  liquids() {
    return this.bottles((id) => this.on.liquid(id), (l) => l.id === S.liquid);
  }
  // Every liquid as a chip with its colour, by group.
  bottles(pick, on) {
    const chips = LIQUIDS.map((l) => h('button', { type: 'button', class: 'chip', onclick: () => pick(l.id) }, h('i', { class: 'drop', style: `background:${l.col}` }), l.name)); this.syncers.push(() => LIQUIDS.forEach((l, i) => chips[i].setAttribute('aria-pressed', !!on(l))));
    return LIQUID_GROUPS.flatMap((g) => [h('h3', { text: g }), h('div', { class: 'chips' }, ...chips.filter((_, i) => LIQUIDS[i].group === g))]);
  }

  // ------------------------------------------------------------- kitchen
  // The vessels on the counter, as chips. Food and drinks go into the pressed one.
  vesselRow() {
    const row = h('div', { class: 'chips' }), box = h('div', {}, h('h3', { text: 'Goes into' }), row); (this.rowsOf ||= []).push((list, at) => { box.hidden = !list.length; row.replaceChildren(...list.map((q) => { const b = h('button', { type: 'button', class: 'chip', text: q.name, onclick: () => this.on.aim(q.i) }); b.setAttribute('aria-pressed', q.i === at); return b; })); }); box.hidden = true; return box;
  }
  showVessels(list, at) { for (const f of this.rowsOf || []) f(list, at); }
  // Two aisles, food and drinks, each with its shelves; one shelf is open at a time.
  larder() {
    const at = { aisle: 'food', food: FOOD_GROUPS[0], drink: 'Milk and cream', scene: '' }, chip = (text, fn) => h('button', { type: 'button', class: 'chip', text, onclick: () => { fn(); draw(); } }), note = h('p', { class: 'note' });
    const aisles = [['food', 'Food'], ['drink', 'Drinks and sauces']].map(([k, n]) => [k, chip(n, () => { at.aisle = k; })]), shelves = { food: FOOD_GROUPS.map((g) => [g, chip(g, () => { at.food = g; })]), drink: LIQUID_GROUPS.map((g) => [g, chip(g, () => { at.drink = g; })]) };
    const foods = FOOD_GROUPS.map((g) => { const row = h('div', { class: 'swatches foods' }); FOODS.forEach((f, i) => { if (f.group !== g) return; const b = h('button', { type: 'button', class: 'swatch', onclick: () => { this.set('food', f.id); this.on.serve(); } }, h('span', { class: 'weave food', style: `--i:${i};--n:${FOODS.length - 1}` }), h('span', { class: 'name', text: f.name })); this.syncers.push(() => b.setAttribute('aria-pressed', f.id === S.food)); row.append(b); }); return [g, row]; });
    const drinks = LIQUID_GROUPS.map((g) => { const row = h('div', { class: 'chips' }); LIQUIDS.forEach((l) => { if (l.group !== g) return; const b = h('button', { type: 'button', class: 'chip', onclick: () => { this.set('pourLiquid', l.id); this.on.tap(l.id); } }, h('i', { class: 'drop', style: `background:${l.col}` }), l.name); this.syncers.push(() => b.setAttribute('aria-pressed', l.id === S.pourLiquid)); row.append(b); }); return [g, row]; });
    const prep = h('div', { class: 'chips' }, ...PREPS.map(([k, n]) => { const b = h('button', { type: 'button', class: 'chip', text: n, onclick: () => this.set('prep', k) }); this.syncers.push(() => b.setAttribute('aria-pressed', S.prep === k)); return b; }));
    const open = h('div', { class: 'inline' }, h('button', { type: 'button', class: 'btn primary', text: 'Open the blender', onclick: () => this.on.scene('smoothie') })), row = (list) => h('div', { class: 'chips tight' }, ...list.map(([, b]) => b)), wide = row(aisles); wide.classList.add('halves');
    const food = h('div', {}, row(shelves.food), ...foods.map(([, r]) => r), h('h3', { text: 'Cut into' }), prep, this.slider({ k: 'foodCount', label: 'Pieces at a time', min: 1, max: 12, step: 1, dp: 0 })), drink = h('div', {}, row(shelves.drink), ...drinks.map(([, r]) => r), this.slider({ k: 'tapMl', label: 'Amount', min: 10, max: 500, step: 5, dp: 0, unit: 'ml' }));
    const draw = () => {
      const c = sceneById(S.scene), glass = c.food && (c.blender || ['drinks', 'eggs', 'fruitsplash'].includes(c.id)); if (at.scene !== c.id) { at.scene = c.id; at.aisle = c.id === 'drinks' ? 'drink' : 'food'; }
      food.hidden = at.aisle !== 'food'; drink.hidden = !food.hidden; open.hidden = !!c.food; for (const [k, b] of aisles) b.setAttribute('aria-pressed', k === at.aisle); for (const k of ['food', 'drink']) for (const [g, b] of shelves[k]) b.setAttribute('aria-pressed', g === at[k]); for (const [g, r] of foods) r.hidden = g !== at.food; for (const [g, r] of drinks) r.hidden = g !== at.drink;
      note.textContent = at.aisle === 'food' ? (glass ? 'Click a food and it drops into the glass picked here. The Add food tool puts it wherever you click.' : c.food ? 'Click a food and it drops onto the counter. The Add food tool puts it wherever you click.' : 'Food works in this scene too: click one to drop it in. The kitchens under Scene have a blender, glasses, an oven and spaghetti.') : glass ? 'Click a liquid to pour a measured amount. The Pour tool then pours the same one.' : 'Click a liquid, then hold the pointer on the picture to pour it.';
    };
    this.syncers.push(draw); return [note, open, this.vesselRow(), wide, food, drink];
  }
  blender() { return [this.slider({ k: 'blendSpeed', label: 'Speed', min: 0.1, max: 1, unit: '%', scale: 100, dp: 0 }), h('div', { class: 'inline' }, h('button', { type: 'button', class: 'btn', text: 'Blend or stop', onclick: () => this.on.action('blend') }), h('button', { type: 'button', class: 'btn', text: 'Pour into a glass', onclick: () => this.on.action('pourOut') }))]; }
  cakes() { return h('div', { class: 'chips' }, ...CAKES.map((c) => { const b = h('button', { type: 'button', class: 'chip', text: c.name, onclick: () => this.on.cake(c) }); this.syncers.push(() => { const { milk, ...r } = c.recipe; b.setAttribute('aria-pressed', S.cakeMilk === milk && Object.entries(r).every(([k, v]) => S[k] === v)); }); return b; })); }
  oven() { return h('div', { class: 'inline first' }, h('button', { type: 'button', class: 'btn primary', text: 'Bake or take out', onclick: () => this.on.action('bake') }), h('button', { type: 'button', class: 'btn', text: 'New batter', onclick: () => this.on.action('batter') })); }
  icing() { return [h('p', { class: 'note', text: 'Once the cake is out of the oven.' }), h('div', { class: 'chips' }, ...[['none', 'Plain'], ['vanilla', 'Vanilla'], ['chocolate', 'Chocolate'], ['strawberry', 'Strawberry'], ['lemon', 'Lemon']].map(([id, n]) => h('button', { type: 'button', class: 'chip', text: n, onclick: () => this.on.action('ice', id) })))]; }

  // ---------------------------------------------------------------- body
  nobody() {
    const box = h('div', {}, h('p', { class: 'note', text: 'Nobody is in this scene. Open one with a person: their heart, breath, nerves, muscles and body heat run live and act on each other.' }), h('div', { class: 'inline' }, h('button', { type: 'button', class: 'btn primary', text: 'Meet the living person', onclick: () => this.on.scene('living') })));
    this.syncers.push(() => { box.parentElement && (box.parentElement.hidden = hasPerson()); }); return box;
  }
  person() {
    const colour = (k, label) => { const i = h('input', { type: 'color', 'aria-label': label, oninput: () => this.set(k, i.value) }); this.syncers.push(() => { i.value = S[k]; }); return h('label', { class: 'colour' }, i, h('span', { text: label })); };
    const chips = [['f', 'Woman'], ['m', 'Man']].map(([k, n]) => [k, h('button', { type: 'button', class: 'chip', text: n, onclick: () => this.set('bodySex', k) })]); this.syncers.push(() => chips.forEach(([k, b]) => b.setAttribute('aria-pressed', S.bodySex === k)));
    return [h('div', { class: 'chips' }, ...chips.map(([, b]) => b)), h('div', { class: 'colours' }, colour('hairColor', 'Hair'), colour('eyeColor', 'Eyes'), colour('wearColor', 'Clothes'))];
  }
  deeds() {
    const make = (id, text) => h('button', { type: 'button', class: 'chip', text, onclick: () => this.on.deed(id) }), breath = make('breath', 'Hold breath'), limp = make('limp', 'Go limp');
    this.live = (b) => { const s = b ? [b.holding, b.limp] : [false, false]; breath.textContent = s[0] ? 'Breathe again' : 'Hold breath'; limp.textContent = s[1] ? 'Take hold again' : 'Go limp'; breath.setAttribute('aria-pressed', s[0]); limp.setAttribute('aria-pressed', s[1]); };
    return h('div', { class: 'chips' }, make('startle', 'Startle'), breath, make('eat', 'Eat a meal'), make('drink', 'Drink water'), limp);
  }
  layers() {
    const row = h('div', { class: 'chips' }, ...['Skin', 'Muscles', 'Vessels', 'Organs', 'Skeleton'].map((n, i) => { const b = h('button', { type: 'button', class: 'chip', text: n, onclick: () => this.set('peel', i) }); this.syncers.push(() => b.setAttribute('aria-pressed', Math.abs(S.peel - i) < 0.05)); return b; }));
    return [row, this.slider({ k: 'peel', label: 'Layers', min: 0, max: 4, dp: 1, tip: 'Peels from the top down: skin, muscles, vessels, organs, then only the skeleton.' })];
  }
  climates() { return h('div', { class: 'chips' }, ...CLIMATES.map((c) => { const b = h('button', { type: 'button', class: 'chip', text: c.name, onclick: () => this.on.climate(c) }); this.syncers.push(() => b.setAttribute('aria-pressed', Object.entries(c.set).every(([k, v]) => S[k] === v))); return b; })); }
  bodynote() {
    const link = (href, text) => h('a', { href, text, target: '_blank', rel: 'noopener' });
    return [h('p', { class: 'note', text: 'A simplified teaching model of a healthy, invented adult. It is not medical advice.' }), h('p', { class: 'note' }, 'Anatomy: BodyParts3D \u00a9 The Database Center for Life Science, modified by ', link('https://github.com/MervinR07/open-anatomy-3d', 'open-anatomy-3d'), ' and further changed here, ', link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0'), '. Body and hair: MakeHuman, CC0.')];
  }

  // A round pad. Drag to aim; the sliders below it do the same from the keyboard.
  pad(read, write, hint) {
    const dot = h('span', { class: 'dot' }), line = h('span', { class: 'ray' }), pad = h('div', { class: 'pad', 'aria-hidden': 'true' }, line, dot);
    const move = (e) => { const r = pad.getBoundingClientRect(); write(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1); };
    pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); move(e); });
    pad.addEventListener('pointermove', (e) => { if (pad.hasPointerCapture(e.pointerId)) move(e); });
    this.syncers.push(() => { const [x, y] = read(); dot.style.left = `${50 + x * 50}%`; dot.style.top = `${50 + y * 50}%`; line.style.width = `${Math.hypot(x, y) * 50}%`; line.style.transform = `rotate(${Math.atan2(y, x)}rad)`; });
    return h('div', { class: 'padrow' }, pad, h('p', { text: hint }));
  }
  winddial() {
    const M = 20;
    return this.pad(
      () => { const a = (S.windDir * Math.PI) / 180, r = Math.sqrt(clamp(S.windSpeed / M, 0, 1)); return [Math.cos(a) * r, -Math.sin(a) * r]; },
      (x, y) => { const r = Math.min(Math.hypot(x, y), 1); S.windDir = (Math.atan2(-y, x) * 180) / Math.PI; this.set('windSpeed', r < 0.08 ? 0 : r * r * M); },
      'Seen from above. Drag the dot to where the wind should blow. Further out is stronger.');
  }
  keypad() {
    return this.pad(
      () => { const a = (S.keyAz * Math.PI) / 180, r = (90 - S.keyEl) / 90; return [Math.sin(a) * r, Math.cos(a) * r]; },
      (x, y) => { const r = Math.min(Math.hypot(x, y), 0.966); S.keyAz = (Math.atan2(x, y) * 180) / Math.PI; this.set('keyEl', 90 - r * 90); },
      'Seen from above. Drag the light around the cloth. The centre is directly overhead.');
  }

  presets() {
    const list = h('div', { class: 'plist' }), name = h('input', { type: 'text', maxlength: 40, placeholder: 'Preset name', 'aria-label': 'Preset name' });
    const draw = () => {
      const p = presets();
      list.replaceChildren(...p.map((x, i) => h('div', { class: 'pitem' }, h('button', { type: 'button', class: 'pname', text: x.name, onclick: () => this.on.preset(x.data) }),
        h('button', { type: 'button', class: 'icon', 'aria-label': `Delete ${x.name}`, title: 'Delete', html: ICONS.trash, onclick: () => { setPresets(presets().filter((_, j) => j !== i)); draw(); } }))));
      if (!p.length) list.append(h('p', { class: 'note', text: 'Save the current scene, fabric, light and every slider under a name.' }));
    };
    const save = () => { const p = presets(), n = name.value.trim() || `Preset ${p.length + 1}`, at = p.findIndex((x) => x.name === n), item = { name: n, data: snapshot() }; if (at >= 0) p[at] = item; else p.push(item); setPresets(p); name.value = ''; draw(); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    draw();
    return [list, h('div', { class: 'inline' }, name, h('button', { type: 'button', class: 'btn', text: 'Save', onclick: save })),
      h('div', { class: 'inline' }, h('button', { type: 'button', class: 'btn', text: 'Copy settings code', onclick: () => this.on.action('copy') }), h('button', { type: 'button', class: 'btn', text: 'Load a code', onclick: () => this.on.action('loadCode') }))];
  }
}
