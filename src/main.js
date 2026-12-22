// The app: connects the solver (in a worker), the renderer, the tools and the panel.
import { Renderer } from './render/renderer.js';
import { createHost } from './sim/host.js';
import { sceneById } from './sim/scenes.js';
import { fabricById } from './fabrics.js';
import { S, PHYS_KEYS, LOOK_KEYS, LIGHT_KEYS, LIQUID_KEYS, BODY_KEYS, BODY_LOOK_KEYS, LIQUIDS, TOOLS, touch, hasPerson, sceneTools, applyClimate, applyScene, applyCake, recipe, pickFabric, applyFabric, applyEnv, applyCondition, applyLiquid, randomise, buildLook, params, restore, saveState, loadState, encode, decode, bodyParams, bodyLook } from './ui/settings.js';
import { Panel, h } from './ui/panel.js';
import { OrbitCamera } from './ui/camera.js';
import { Tools } from './ui/tools.js';
import { ICONS } from './ui/icons.js';
import { Monitor } from './ui/monitor.js';
import { KitchenCard } from './ui/kitchen.js';
import { liquidById, paintOf } from './food/liquids.js';
import { BodyData } from './body/data.js';
import { clamp } from './math.js';

const $ = (id) => document.getElementById(id);
const app = $('app'), stage = $('stage'), canvas = $('view');
const phone = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600;
const PHYS = new Set(PHYS_KEYS), LOOK = new Set([...LOOK_KEYS, 'printWhole']), LIGHT = new Set(LIGHT_KEYS), LIQUID = new Set(LIQUID_KEYS), BODY = new Set(BODY_KEYS), BODYLOOK = new Set(BODY_LOOK_KEYS);

const camera = new OrbitCamera();
let renderer, panel, tools, host, monitor, card;
let mesh = { P: null, tri: null, nt: 0, pins: [] }, current = null, spare = null, spareWater = null;       // `current` is on screen, `spare` goes back to the solver
let busy = false, loading = true, force = false, acc = 0, dirty = true, paramsDirty = true, lookDirty = true, lightDirty = true, liquidDirty = true;
let stats = null, simMs = 0, undoCount = 0;
const auto = { dry: phone ? 80 : 128, wet: phone ? 80 : 128, food: phone ? 72 : 104 }, probed = {};      // mesh resolution picked for this processor, with and without water
let person = null, spareBody = null, bodyAssets = null, bodySent = {}, bodyLookDirty = true, part = null;      // the person on screen, their buffer on its way back, and the loaded model
let info = null, table = { solids: null, tr: null }, mixT = 0;      // what the kitchen reports, and where its glasses stand
let photo = false, photoDone = 0, uploaded = null, saveSoon = 0;

// ------------------------------------------------------------------ solver
function connect(onmessage) {
  let ready = false, live = null, backlog = [];
  const local = () => {
    if (live) live.terminate?.();
    const handle = createHost((m) => setTimeout(onmessage, 0, m)); let q = Promise.resolve();
    live = { postMessage: (m) => { q = q.then(() => new Promise((r) => setTimeout(r, 0))).then(() => handle(m)); } };
    const b = backlog; backlog = []; b.forEach((m) => live.postMessage(m));
  };
  try {
    const src = globalThis.CLOTH_WORKER;      // set by the single-file build
    const w = src ? new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))) : new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' });
    live = w;
    const fall = () => { if (!ready && live === w) { console.info('Worker unavailable, running the solver on the main thread.'); local(); } };
    w.onmessage = (e) => { if (live !== w) return; if (!ready) { ready = true; backlog = []; } onmessage(e.data); };
    w.onerror = (e) => { e.preventDefault?.(); fall(); };
    setTimeout(fall, 8000);
  } catch { local(); }
  return (m, t) => { if (!ready) backlog.push(m); live.postMessage(m, t); };
}

function receive(m) {
  switch (m.type) {
    case 'ready': startScene(true); break;
    case 'frame': {
      busy = false; force = false;
      const n = m.nv * 4, f = new Float32Array(m.buf);
      if (m.solids) { renderer.setSolids(m.solids); table.solids = m.solids; } table.tr = m.tr;
      if (m.topo) { renderer.setTopology(m.topo); mesh.tri = m.topo.tri; mesh.edges = m.topo.edges; mesh.nt = m.topo.tri.length / 3; }
      if (m.pins) mesh.pins = m.pins;
      renderer.setFrame(f.subarray(0, n), f.subarray(n, n * 2), f.subarray(n * 2, n * 3), m.nv, m.box, m.spacing);
      mesh.P = f; renderer.moveSolids(m.tr);
      if (m.water) { renderer.setWater(m.water); spareWater = m.water.buf; }
      if (m.body !== undefined) { spareBody = person?.buf || null; person = m.body; renderer.body.setFrame(person); if (person) { monitor.feed(person); bodyEvents(person); } }
      if (m.food !== undefined) { renderer.setFood(m.food); info = m.food ? m.food.info : null; if (info && !loading) card.feed(info); }
      if (current) spare = current;
      current = m.buf;
      if (m.stats.steps) simMs += (m.stats.ms / m.stats.steps - simMs) * 0.1;
      stats = m.stats;
      if (undoCount !== m.undo) { undoCount = m.undo; syncTransport(); }
      wake(); break;
    }
    case 'loaded':
      // On the first load, lower the mesh resolution if this processor cannot keep up.
      if (S.res === 'auto' && kind() === 'food' && !probed.food) {
        probed.food = true; const want = clamp(Math.round((m.res * Math.sqrt(clamp(9 / m.ms, 0.12, 1.6))) / 8) * 8, 72, phone ? 88 : 128);
        if (want < m.res * 0.93 || want > m.res * 1.1) { auto.food = want; startScene(false); break; }
      }
      if (S.res === 'auto' && m.nv && kind() !== 'food' && !probed[kind()]) {
        const k = kind(), wet = k === 'wet'; probed[k] = true;
        const fit = Math.round((m.res * Math.sqrt(clamp((wet ? 13 : 8.5) / m.ms, 0.12, 1.6))) / 8) * 8, want = clamp(fit, wet ? 72 : 56, phone ? 104 : wet ? 128 : 144);
        if (!probed[wet ? 'dry' : 'wet']) auto[wet ? 'dry' : 'wet'] = Math.min(auto.dry, want + (wet ? 24 : 0));
        if (want < m.res * 0.93 || want > m.res * 1.1) { auto[k] = want; startScene(false); break; }
      }
      simMs = m.ms; loading = false; acc = 0; $('loading').classList.add('done'); if (sceneById(S.scene).oven && sceneById(S.scene).id === 'bake' && JSON.stringify(recipe()) !== JSON.stringify(info?.oven?.recipe)) kitchenDo('batter', { recipe: recipe() }); wake(); break;
    case 'sealed': if (!m.n) hint(m.all ? 'There is no open cut to seal.' : 'No open cut under the brush.', 2600); else if (S.paused) hint('The cut closes as soon as the scene plays.', 3200); break;
    case 'idle': busy = false; force = false; break;
    case 'error': busy = false; loading = false; console.error(m.message); $('loading').classList.add('done'); hint('The solver hit an error. Reset the scene to carry on.'); break;
    default: break;
  }
}
const send = (m, t) => { host(m, t); if (m.type !== 'params') force = true; wake(); };
const wake = () => { dirty = true; };

const kind = () => { const c = sceneById(S.scene); return c.food ? 'food' : c.wet ? 'wet' : 'dry'; };
const paint = () => paintOf(liquidById(S.liquid));

// ----------------------------------------------------------------- kitchen
const kitchenDo = (act, o = {}) => send({ type: 'food', act, ...o });
const cardShown = () => { const c = sceneById(S.scene); card.root.hidden = !c.food || !S.kitchenCard; };
// A food from the list goes into the picked glass, or drops onto the middle of what is in view.
function serve() {
  const o = { food: S.food, prep: S.prep, n: Math.round(S.foodCount) }, c = sceneById(S.scene); if (info?.read.length && !c.oven) { kitchenDo('serve', { ...o, vessel: card.target }); return; }
  const t = camera.now.target, a = Math.random() * 6.3, r = c.food ? 0.03 : 0.1; kitchenDo('serve', { ...o, at: [t[0] + Math.cos(a) * r, c.food ? t[1] + 0.2 : t[1] + (current && !c.dry ? 0.9 : 0.4), t[2] + Math.sin(a) * r] });
}
function tap(id) { if (info?.read.length && !sceneById(S.scene).oven) kitchenDo('tap', { vessel: card.target, liquid: id, ml: S.tapMl }); else { setTool('pour', true); hint(`Hold over the picture to pour ${liquidById(id).name.toLowerCase()}.`); } }

// ------------------------------------------------------------------ person
const asset = (name) => fetch(globalThis.CLOTH_ASSETS?.[name] || new URL(`../assets/${name}`, import.meta.url)).then((r) => { if (!r.ok) throw new Error(`${name}: ${r.status}`); return r; });
// The body model is large, so it is fetched with the first scene that needs it. Some hosts do not hand out .bin files;
// put the same bytes next to it as base64 in assets/body.txt there.
let bodyWait = null;
function loadBody() {
  return (bodyWait ||= (async () => {
    const picture = async (n) => createImageBitmap(await (await asset(`body-${n}.webp`)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const [bin, skin_m, dark_m, skin_f, dark_f, hair] = await Promise.all([asset('body.bin').then((r) => r.arrayBuffer()).catch(async () => Uint8Array.from(atob(await (await asset('body.txt')).text()), (c) => c.charCodeAt(0))), ...['skin-m', 'dark-m', 'skin-f', 'dark-f', 'hair'].map(picture)]);
    bodyAssets = { data: await BodyData.open(new Uint8Array(bin)), images: { skin_m, dark_m, skin_f, dark_f, hair } }; renderer.body.load(bodyAssets.data, bodyAssets.images);
  })().catch((e) => { bodyWait = null; throw e; }));
}
let bodyWas = {};
function bodyEvents(b) {
  if (b.holding !== bodyWas.holding || b.limp !== bodyWas.limp) panel.live(b); bodyWas = { holding: b.holding, limp: b.limp };
  for (const e of b.events) { if (e === 'breath') hint('The urge to breathe won.', 3200); if (e === 'out') hint('That was too heavy to stand up to. Out cold for a few seconds.', 4200); if (e === 'back') hint('Coming round again.', 3200); if (e === 'tired') hint('The muscles are tired. The body rests until it has recovered.', 4200); }
}
function showPart(i) {
  part = i; renderer.body.picked = i ?? -1; const p = i == null || i < 0 ? null : renderer.body.parts[i], box = $('part'); box.hidden = !p && i !== -2 && i !== -3; renderer.samples = 0; wake(); if (box.hidden) return;
  if (i === -3) { $('partname').textContent = 'Fat and connective tissue'; $('parttext').textContent = 'Wraps and cushions the organs and muscles, stores energy, and carries small vessels and nerves.'; return; }
  $('partname').textContent = p ? p.label : 'Skin'; $('parttext').textContent = p ? p.text : 'The largest organ, almost two square metres. It keeps water in and germs out, feels touch and pain, and sheds heat through its vessels and about three million sweat glands.';
}
function inspect(p) {
  if (!renderer.body.on) return; const d = tools.ray(p);
  if (S.section !== 'none') { const i = renderer.body.pickSlice(camera.eye, d); showPart(i === -1 ? null : i); return; }
  const i = renderer.body.pick(p[0] / tools.w, 1 - p[1] / tools.h); showPart(i >= 0 ? i : S.peel < 1 && tools.pickBody(p) ? -2 : null); if (S.peel < 0.05) hint('Move the Layers slider to look beneath the skin.', 3200);
}

const titleOf = () => { const c = sceneById(S.scene); if ((c.person || c.food) && c.dry) return c.name; const f = fabricById(S.fabric).name.toLowerCase(), l = LIQUIDS.find((x) => x.id === S.liquid).name.toLowerCase(); return `${c.name}, ${!c.wet ? f : c.dry ? l : `${f} and ${l}`}`; };
// A kitchen has to fit between the toolbar and the open card: step back if it is too wide, and centre it there.
function beside(c) {
  const v = canvas.getBoundingClientRect(), q = c.cam; if (!c.food || !v.width) return q;
  const bar = $('tools').getBoundingClientRect(), k = $('kitchen'), open = S.kitchenCard && !k.classList.contains('folded'), h = v.height / 2, right = open ? k.getBoundingClientRect().left || v.right - 276 : v.right;
  const l = (bar.width ? bar.right : v.left) + 10 - v.left, r = right - 10 - v.left, [x0, x1] = q.span, portrait = clamp((1.12 * v.height) / v.width, 1, 1.9), m = clamp((x1 - x0) / ((r - l) / h) / portrait, 1, 1.7), a = (q.az * Math.PI) / 180, dist = q.dist * m;
  const t = Math.tan((S.fov * Math.PI) / 360) * dist * portrait, off = ((x0 + x1) / 2 / m / portrait - ((l + r) / 2 - v.width / 2) / h) * t; return { ...q, dist, target: [q.target[0] + Math.cos(a) * off, q.target[1] - 0.025 * dist, q.target[2] - Math.sin(a) * off] };
}
function startScene(snap) {
  const c = sceneById(S.scene), token = ++starting;
  loading = true; mesh.pins = []; stats = null; renderer.samples = 0;
  paramsDirty = false; showPart(null); monitor.clear(); monitor.root.hidden = !c.person || !S.monitor; info = null; table = { solids: null, tr: null }; card.clear(c); cardShown();
  if (snap !== undefined) camera.set(beside(c), snap);
  $('subtitle').textContent = titleOf();
  const load = () => host({ type: 'load', scene: c.id, res: S.res === 'auto' ? auto[kind()] : S.res, detail: +S.waterDetail || 1, params: params(), paint: paint(), body: c.person ? bodyParams() : undefined, warm: 6 });
  if (!c.person) { load(); return; }
  if (!bodyAssets) { $('loadtext').textContent = 'Preparing the body'; $('loading').classList.remove('done'); }
  loadBody().then(() => {
    if (token !== starting) return; if (!bodySent[S.bodySex]) { bodySent[S.bodySex] = true; host({ type: 'bodyData', d: bodyAssets.data.forSolver(S.bodySex) }); }
    renderer.body.setPerson(S.bodySex); bodyLookDirty = true; load();
  }).catch((e) => { console.info(e); if (token !== starting) return; applyScene('veil'); changedAll(); startScene(false); hint('The body model could not be loaded, so here is a cloth scene. Check the connection and try again.', 7000); });
}
let starting = 0;

// ---------------------------------------------------------------- settings
function changed(k) {
  if (PHYS.has(k) || k.startsWith('wind')) paramsDirty = true;
  if (LOOK.has(k)) lookDirty = true;
  if (LIGHT.has(k)) lightDirty = true;
  if (LIQUID.has(k)) liquidDirty = lookDirty = true;
  if (k === 'kitchenCard') cardShown();
  if (k === 'blendSpeed' && info?.blender?.on) kitchenDo('blend', { speed: S.blendSpeed });
  if (k === 'bakeTemp' || k === 'bakeTime' || k === 'bakePace') { if (info?.oven?.hot) kitchenDo('bake', { on: true, temp: S.bakeTemp, minutes: S.bakeTime, pace: S.bakePace }); }
  if (MIX.has(k) && info?.oven?.phase === 'batter') { clearTimeout(mixT); mixT = setTimeout(() => kitchenDo('batter', { recipe: recipe() }), 350); }
  if (BODY.has(k) || k === 'env' || k === 'ambient' || k === 'section') paramsDirty = true;
  if (BODYLOOK.has(k)) { bodyLookDirty = true; if (part !== null) showPart(null); }
  if (k === 'bodySex' && hasPerson()) startScene();
  if (k === 'monitor') monitor.root.hidden = !hasPerson() || !S.monitor;
  if (k === 'res' || k === 'waterDetail') startScene();
  if (k === 'waterLevel') { clearTimeout(refillT); refillT = setTimeout(startScene, 260); }
  if (k === 'quality') { scaler.reset(); applyQuality(); }
  if (k === 'renderScale' || k === 'autoScale') { scaler.reset(); resize(); }
  if (k === 'view' || k === 'strainMax') legend();
  if (k === 'stats') $('stats').hidden = !S.stats;
  if (k === 'photoSamples') photoDone = 0;
  renderer.samples = 0; persist(); wake();
}
const MIX = new Set(['flour', 'sugar', 'butter', 'eggs', 'cakeMilk', 'powder', 'cocoa']); let refillT = 0;
function changedAll() { paramsDirty = lookDirty = lightDirty = liquidDirty = bodyLookDirty = true; monitor.root.hidden = !hasPerson() || !S.monitor; cardShown(); renderer.samples = 0; applyQuality(); legend(); panel.sync(); setTool(S.tool, true); persist(); wake(); $('stats').hidden = !S.stats; $('subtitle').textContent = titleOf(); }
let persistT = 0;
const persist = () => { clearTimeout(persistT); persistT = setTimeout(saveState, 400); };

function legend() { $('legend').hidden = S.view !== '1'; $('legendmax').textContent = `${Math.round(S.strainMax * 100)}%`; }

let hintT = 0;
function hint(text, ms = 5200) { const p = $('hint'); p.replaceChildren(h('span', { text })); p.classList.add('on'); clearTimeout(hintT); hintT = setTimeout(() => p.classList.remove('on'), ms); }

function setTool(id, quiet) { S.tool = sceneTools().some((t) => t.id === id) ? id : 'grab'; stage.dataset.tool = S.tool; tools.cancel(); panel.sync(); persist(); wake(); if (!quiet) hint(TOOLS.find((t) => t.id === S.tool).hint); }

const SPEEDS = [1, 0.5, 0.25, 0.1];
let playBtn, undoBtn, speedBtn, recBtn;
function syncTransport() {
  playBtn.innerHTML = S.paused ? ICONS.play : ICONS.pause; playBtn.setAttribute('aria-label', S.paused ? 'Play' : 'Pause');
  undoBtn.disabled = !undoCount; speedBtn.textContent = { 1: '1\u00d7', 0.5: '\u00bd\u00d7', 0.25: '\u00bc\u00d7', 0.1: '0.1\u00d7' }[S.speed]; speedBtn.setAttribute('aria-pressed', S.speed !== 1);
}

const actions = {
  tool: (id) => setTool(id),
  pause() { S.paused = !S.paused; acc = 0; syncTransport(); },
  step() { S.paused = true; syncTransport(); if (!busy) tick(1); },
  speed() { S.speed = SPEEDS[(SPEEDS.indexOf(S.speed) + 1) % SPEEDS.length]; syncTransport(); },
  reset() { startScene(); },
  undo() { if (undoCount) send({ type: 'undo' }); },
  sealAll() { send({ type: 'sealAll' }); },
  drain() { send({ type: 'drain' }); },
  unpinAll() { send({ type: 'unpinAll' }); },
  blend() { card.blendBtn.click(); }, pourOut() { card.pour(); }, bake() { card.bakeBtn.click(); }, batter() { kitchenDo('batter', { recipe: recipe() }); }, ice(id) { if (!info?.oven || ['batter', 'oven', 'moving'].includes(info.oven.phase)) hint('Bake the cake first. Icing goes on once it is out of the oven.'); else kitchenDo('ice', { id }); },
  view() { S.view = String((+S.view + 1) % 4); changed('view'); panel.sync(); hint(['Rendered', 'Stretch map', 'Wireframe', 'Clay'][+S.view], 1400); },
  resetFabric() { applyFabric(S.fabric); changedAll(); },
  random() { randomise(); changedAll(); if (uploaded) lookDirty = true; },
  home() { camera.reset(); wake(); },
  panel() { app.classList.toggle('nopanel'); const open = !app.classList.contains('nopanel'); panelBtn.setAttribute('aria-pressed', open); resize(); },
  help() { $('help').showModal(); },
  photo() { enterPhoto(); },
  save() { saveImage(); },
  record() { toggleRecord(); },
  async copy() {
    const code = encode();
    try { await navigator.clipboard.writeText(code); hint('Settings code copied.', 2400); }
    catch { $('codetext').value = code; $('codeerror').textContent = 'Copy the code above by hand.'; $('code').showModal(); $('codetext').select(); }
  },
  loadCode() { $('codetext').value = ''; $('codeerror').textContent = ''; $('code').showModal(); },
};
let panelBtn;

function buildTransport() {
  const b = (id, label, icon, key, cls) => h('button', { type: 'button', title: key ? `${label} (${key})` : label, 'aria-label': label, html: icon, class: cls, onclick: () => actions[id]() });
  const sep = () => h('span', { class: 'sep' });
  playBtn = b('pause', 'Pause', ICONS.pause, 'Space'); undoBtn = b('undo', 'Undo', ICONS.undo, 'Z');
  speedBtn = b('speed', 'Playback speed', '', 'S'); speedBtn.className = 'speed';
  recBtn = b('record', 'Record video', ICONS.record, 'V', 'wide'); panelBtn = b('panel', 'Settings', ICONS.panel, 'U');
  panelBtn.setAttribute('aria-pressed', !app.classList.contains('nopanel'));
  $('transport').append(playBtn, b('step', 'Step one frame', ICONS.step, '.', 'wide'), speedBtn, sep(), undoBtn, b('reset', 'Restart scene', ICONS.reset, 'R'), sep(), b('home', 'Reset view', ICONS.home, '0', 'wide'), b('random', 'Random look', ICONS.dice, 'N'), b('photo', 'Photo mode', ICONS.photo, 'F'), recBtn, sep(), b('help', 'Controls', ICONS.help, '?', 'wide'), panelBtn);
  if (!canvas.captureStream || !globalThis.MediaRecorder) recBtn.hidden = true;
  syncTransport();
}

// ------------------------------------------------------------------ images
async function useImage(file) {
  try {
    const bmp = await createImageBitmap(file), k = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k)); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    uploaded = c; renderer.setPrintImage(c); S.print = 'image'; touch('print'); changed('print'); panel.sync();
  } catch { hint('That file could not be read as an image.'); }
}

let saver = null;      // the claude.ai download service, when the page is served there
globalThis.claude?.use?.('downloads').then((d) => { saver = d; }).catch(() => {});
async function saveBlob(blob, filename) {
  if (saver) { try { await saver.save({ filename, data: blob }); } catch (e) { hint(e?.code === 'declined' ? 'Not saved.' : 'Saving is not available here.'); } return; }
  if (globalThis.claude?.use) { hint('Saving is not available in this view.'); return; }
  const a = h('a', { href: URL.createObjectURL(blob), download: filename }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
}
const fileName = (ext) => (kind() === 'food' ? `kitchen-${S.scene}.${ext}` : `cloth-${S.scene}-${S.fabric}.${ext}`);
function saveImage() { saveSoon = 1; wake(); }
function capture() { saveSoon = 0; canvas.toBlob((b) => (b ? saveBlob(b, fileName('png')) : hint('The image could not be saved.')), 'image/png'); }

let recorder = null;
function toggleRecord() {
  if (recorder) { recorder.stop(); return; }
  const type = ['video/mp4;codecs=avc1.640033', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) { hint('This browser cannot record video.'); return; }
  const chunks = [], stream = canvas.captureStream(60);
  recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 24e6 });
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => { recorder = null; stream.getTracks().forEach((t) => t.stop()); recBtn.setAttribute('aria-pressed', 'false'); saveBlob(new Blob(chunks, { type }), fileName(type.includes('mp4') ? 'mp4' : 'webm')); };
  recorder.start(500); recBtn.setAttribute('aria-pressed', 'true'); hint('Recording. Press the button again to stop and save.');
}

// -------------------------------------------------------------- photo mode
function enterPhoto() { if (photo || loading) return; photo = true; photoDone = 0; tools.cancel(); app.classList.add('photo'); $('photobar').hidden = false; $('photodone').focus(); resize(); renderer.samples = 0; }
function leavePhoto() { if (!photo) return; photo = false; app.classList.remove('photo'); $('photobar').hidden = true; acc = 0; resize(); wake(); }

// ----------------------------------------------------------------- quality
// Holds the frame rate by changing the internal resolution, then the quality tier.
const scaler = {
  scale: 1, tier: 0, cap: 1, t: 0, n: 0, sum: 0, good: 0,
  tiers: ['high', 'medium', 'low'],
  reset() { this.scale = 1; this.cap = 1; this.n = this.sum = this.good = 0; if (S.quality !== 'auto') this.tier = 0; },
  frame(ms) {
    if (!S.autoScale || photo || loading || ms > 400) return;
    this.sum += ms; this.n++;
    if (this.sum < 700 || this.n < 6) return;
    const avg = this.sum / this.n; this.sum = this.n = 0;
    if (avg > 21) {
      this.good = 0; this.cap = this.scale;
      const next = clamp(this.scale * clamp(Math.sqrt(17 / avg), 0.6, 0.93), 0.45, 1);
      if (this.scale <= 0.6 && S.quality === 'auto' && this.tier < 2) { this.tier++; this.scale = this.cap = 1; applyQuality(); resize(); }
      else if (next < this.scale) { this.scale = next; resize(); }
    } else if (avg < 18.5 && ++this.good > 6 && this.scale < this.cap * 0.96) { this.good = 0; this.scale = Math.min(1, this.scale * 1.08); resize(); }
  },
};
function applyQuality() { renderer.setQuality(S.quality === 'auto' ? scaler.tiers[scaler.tier] : S.quality); vw = 0; resize(); }

let vw = 0, vh = 0;
function resize() {
  const r = stage.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), w = Math.max(r.width, 16), ht = Math.max(r.height, 16);
  const cw = Math.round(w * dpr), ch = Math.round(ht * dpr);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const k = photo ? Math.max(1, S.renderScale) : S.renderScale * (S.autoScale ? scaler.scale : 1), iw = Math.max(16, Math.round((cw * k) / 2) * 2), ih = Math.max(16, Math.round((ch * k) / 2) * 2);
  if (iw !== vw || ih !== vh) { vw = iw; vh = ih; renderer.resize(iw, ih); }
  const before = camera.aspect; camera.aspect = w / ht;
  if (Math.abs(clamp(1.12 / before, 1, 1.9) - clamp(1.12 / camera.aspect, 1, 1.9)) > 0.01) camera.goal.dist *= clamp(1.12 / camera.aspect, 1, 1.9) / clamp(1.12 / before, 1, 1.9);
  tools.resize(w, ht, dpr); wake();
}

// --------------------------------------------------------------- main loop
function tick(steps) {
  if (paramsDirty) { paramsDirty = false; host({ type: 'params', params: params(), paint: paint(), body: hasPerson() ? bodyParams() : undefined }); }
  const buf = spare, wbuf = spareWater, bbuf = spareBody; spare = spareWater = spareBody = null; busy = true;
  host({ type: 'tick', steps, dt: S.speed / 60, buf, wbuf, bbuf, viewer: person ? camera.eye : undefined, force: force || steps === 0 }, [buf, wbuf, bbuf].filter(Boolean));
}

let last = 0, avgMs = 16.7, fps = 60, statT = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const ms = now - last; last = now;
  if (!renderer || renderer.lost) return;
  const dt = Math.min(ms / 1000, 0.1);
  if (ms < 10000) { avgMs += (ms - avgMs) * 0.08; fps = 1000 / Math.max(avgMs, 1); scaler.frame(ms); }

  if (!loading && !busy) {
    if (S.paused || photo) { acc = 0; if (force || (paramsDirty && !photo)) tick(0); }
    else { acc = Math.min(acc + dt * 60, 3); const n = Math.min(Math.floor(acc + 0.05), simMs > 11 ? 1 : 2); if (n > 0) { acc = Math.max(0, acc - n); tick(n); } }
  } else if (!S.paused && !loading) acc = Math.min(acc + dt * 60, 3);

  camera.fov = S.fov;
  const moving = camera.update(dt, S.autoRotate && !photo);
  const drawing = tools.draw(now);
  if (moving) { renderer.samples = 0; dirty = true; }
  if (lightDirty) { lightDirty = false; renderer.setLighting(Object.fromEntries(LIGHT_KEYS.map((k) => [k, S[k]]))); dirty = true; }
  if (lookDirty) { lookDirty = false; renderer.setFabric(buildLook()); dirty = true; }
  if (liquidDirty) { liquidDirty = false; renderer.setLiquid(Object.fromEntries(LIQUID_KEYS.map((k) => [k, S[k]]))); dirty = true; }
  if (photo && renderer.samples < +S.photoSamples) dirty = true;
  if (bodyLookDirty) { bodyLookDirty = false; Object.assign(renderer.body.look, bodyLook()); renderer.samples = 0; dirty = true; }
  if (S.xray === '2') { const p = tools.hover || (renderer.body.lens[2] ? null : [tools.w / 2, tools.h * 0.42]); if (p) renderer.body.lens = [p[0] / tools.w, 1 - p[1] / tools.h, S.lensSize]; }
  if (person && !photo) monitor.draw(Math.min(devicePixelRatio || 1, 2));

  if (dirty && current) {
    dirty = false;
    const eye = camera.eye, at = camera.now.target;
    renderer.render({ eye, at, fov: (S.fov * Math.PI) / 180, focus: Math.max(0.1, Math.hypot(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2])), aperture: S.aperture }, {
      photo, photoSamples: +S.photoSamples, floor: S.showFloor, reflections: S.reflections, bloom: S.bloom, exposure: S.exposure, vignette: S.vignette, grain: S.grain,
      contrast: S.contrast, saturation: S.saturation, warmth: S.warmth, tonemap: S.tonemap, view: +S.view, strainMax: S.strainMax,
    });
    if (saveSoon) capture();
  }
  if (drawing) dirty = true;

  if (photo && photoDone !== renderer.samples) { photoDone = renderer.samples; $('photofill').style.width = `${(photoDone / +S.photoSamples) * 100}%`; $('phototext').textContent = photoDone >= +S.photoSamples ? 'Finished' : `${photoDone} of ${S.photoSamples}`; }
  if (stats && now - statT > 250) {
    statT = now; const s = stats, slow = !S.paused && simMs > 17 ? `, ${Math.round((1670 / simMs))}% speed` : '';
    const wide = innerWidth > 820, num = (v) => v.toLocaleString('en'), pieces = s.nv ? [`${s.pieces} piece${s.pieces === 1 ? '' : 's'}`] : [];
    const parts = wide ? [...(s.nv ? [`${num(s.nv)} points`] : []), ...pieces, ...(s.water ? [`${num(s.water)} drops`] : []), ...(info?.pieces ? [`${num(info.pieces)} piece${info.pieces === 1 ? '' : 's'} of food`] : [])] : pieces;
    $('stats').textContent = `${Math.round(fps)} fps${wide ? `, solver ${simMs.toFixed(1)} ms${slow}` : ''}\n${parts.join(', ')}`;
  }
}

// -------------------------------------------------------------------- keys
const KEYS = [...TOOLS.map((t) => [t.key.toLowerCase(), () => setTool(t.id), t.name]), [' ', actions.pause, 'Pause'], ['.', actions.step, 'Step'], ['z', actions.undo, 'Undo'], ['r', actions.reset, 'Restart'], ['s', actions.speed, 'Speed'],
  ['f', () => (photo ? leavePhoto() : enterPhoto()), 'Photo mode'], ['i', actions.save, 'Save image'], ['v', actions.record, 'Record'], ['m', actions.view, 'Next view'], ['n', actions.random, 'Random look'], ['o', () => { S.peel = S.peel > 3.95 ? 0 : Math.floor(S.peel + 1.01); changed('peel'); panel.sync(); }, 'Next layer'], ['0', actions.home, 'Reset view'], ['u', actions.panel, 'Settings'], ['?', actions.help, 'Controls'],
  ['[', () => size(1 / 1.15), 'Smaller tool'], [']', () => size(1.15), 'Larger tool']];
function size(f) { const t = TOOLS.find((x) => x.id === S.tool), c = t.items.find((x) => x.t === 'slider'); if (c) { S[c.k] = clamp(S[c.k] * f, c.min, c.max); panel.sync(); wake(); } }
function onKey(e) {
  if (e.target.closest?.('input:not([type=range]):not([type=checkbox]), textarea, select, dialog')) return;
  if (e.key === 'Escape' && photo) { leavePhoto(); return; }
  if (e.ctrlKey || e.metaKey) { if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); actions.undo(); } return; }
  if (e.altKey || (e.key === ' ' && e.target.closest?.('button, input'))) return;
  if (S.tool && e.target === stage && e.key.startsWith('Arrow')) { e.preventDefault(); camera.orbit({ ArrowLeft: 24, ArrowRight: -24 }[e.key] || 0, { ArrowUp: 24, ArrowDown: -24 }[e.key] || 0); wake(); return; }
  const k = KEYS.find(([x]) => x === e.key.toLowerCase()); if (k && (!photo || ['f', 'i'].includes(k[0]))) { e.preventDefault(); k[1](); }
}

// ------------------------------------------------------------------- start
function setup() { renderer = new Renderer(canvas); Object.assign(globalThis, { CLOTH_RENDERER: renderer, CLOTH_CAMERA: camera, CLOTH_TABLE: () => (table.solids || []).map((c, i) => ({ vessel: c.vessel, at: Array.from(table.tr.subarray(i * 7, i * 7 + 3)) })) }); }      // for the console and the tests
function software() { const gl = renderer.gl, x = gl.getExtension('WEBGL_debug_renderer_info'); return /swiftshader|llvmpipe|software|basic render/i.test(x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : ''); }

function start() {
  try { setup(); }
  catch (e) { console.error(e); const l = $('loading'); l.classList.add('failed'); $('loadtext').textContent = `${e.message} Try a current version of Chrome, Edge, Firefox or Safari with hardware acceleration turned on.`; return; }
  if (!loadState()) { applyScene('veil'); S.tool = 'knife'; }
  if (software()) scaler.tier = 2; else if (phone) scaler.tier = 1;
  if (phone || innerWidth <= 1120) { $('monitor').classList.add('folded'); $('kitchen').classList.add('folded'); }
  if (innerWidth <= 820 || (phone && innerHeight <= 520)) app.classList.add('nopanel');
  tools = new Tools(stage, $('overlay'), { camera, send, mesh: () => mesh, wake, locked: () => photo, inspect, hint,
    body: () => (person && renderer.body.on && renderer.body.g && S.section === 'none' ? { P: (person.view ||= new Float32Array(person.buf)), tri: renderer.body.g.tri } : null),
    food: () => (hasPerson() ? null : { food: renderer.food, small: !!sceneById(S.scene).food, solids: table.solids, tr: table.tr, read: (i) => info?.read.find((q) => q.i === i)?.ml || 0 }), say: (t) => hint(t, 3000), held(q) { if (q.kind === 'vessel') hint(phone ? 'Slide a second finger sideways to tip it.' : 'Scroll to tip it.', 3200); } });
  monitor = new Monitor($('monitor')); monitor.wake = wake; $('partclose').onclick = () => showPart(null);
  panel = new Panel($('panel'), $('tools'), {
    change: changed, action: (n, a) => actions[n](a), image: useImage,
    scene(id) { applyScene(id); changedAll(); startScene(false); if (innerWidth > 820) hint(TOOLS.find((t) => t.id === S.tool).hint, 3800); },
    fabric(id) { pickFabric(id); changedAll(); }, env(id) { applyEnv(id); changedAll(); }, condition(c) { applyCondition(c); changedAll(); }, climate(c) { applyClimate(c); changedAll(); }, deed(id) { send({ type: 'body', do: id }); }, serve, tap, aim: (i) => card.aim(i), cake(c) { applyCake(c); changedAll(); if (info?.oven) kitchenDo('batter', { recipe: recipe() }); else changed('flour'); },
    liquid(id) { applyLiquid(id); changedAll(); },
    preset(d) { restore(d); changedAll(); startScene(false); },
  });
  card = new KitchenCard($('kitchen'), panel, { send: kitchenDo, say: (t) => hint(t, 3000), batter: () => actions.batter(), vessels: (list, at) => panel.showVessels(list, at), panel() { if (app.classList.contains('nopanel')) actions.panel(); if (phone || innerWidth <= 820) $('kitchen').classList.add('folded'); panel.show('food'); } }); panel.sync();
  buildTransport();
  stage.dataset.tool = S.tool; $('stats').hidden = !S.stats; legend(); applyQuality();
  $('keys').append(...KEYS.map(([k, , n]) => h('div', {}, h('dt', { text: k === ' ' ? 'Space' : k.toUpperCase() }), h('dd', { text: n }))));
  $('photosave').onclick = saveImage; $('photodone').onclick = leavePhoto;
  $('codeload').onclick = () => { try { restore(decode($('codetext').value)); $('code').close(); changedAll(); startScene(false); } catch { $('codeerror').textContent = 'That is not a valid settings code.'; } };

  new ResizeObserver(resize).observe(stage);
  addEventListener('keydown', onKey);
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/')); if (f) useImage(f); });
  document.addEventListener('visibilitychange', () => { last = performance.now(); acc = 0; });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); renderer.lost = true; });
  canvas.addEventListener('webglcontextrestored', () => { setup(); if (uploaded) renderer.setPrintImage(uploaded); if (bodyAssets) renderer.body.load(bodyAssets.data, bodyAssets.images); vw = 0; current = spare = spareWater = spareBody = person = info = null; changedAll(); startScene(); });
  resize();
  host = connect(receive); host({ type: 'init' });
  requestAnimationFrame((t) => { last = t; loop(t); });
  setTimeout(() => hint(TOOLS.find((t) => t.id === S.tool).hint, 7000), 1600);
}
start();
