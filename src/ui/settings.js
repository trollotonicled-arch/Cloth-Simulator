// The settings model: every adjustable value, how it is shown, and how presets fill it in.
import { DEFAULTS } from '../sim/cloth.js';
import { sceneById, SCENES } from '../sim/scenes.js';
import { FABRICS, fabricById } from '../fabrics.js';
import { ENVIRONMENTS, envById } from '../render/env.js';
import { FOODS } from '../food/kinds.js';
import { LIQUIDS } from '../food/liquids.js';
import { RECIPE, CAKES, ICINGS } from '../food/cake.js';
import { hexToHsl, hslToHex, hexToLinear } from '../math.js';

export const PHYS_KEYS = Object.keys(DEFAULTS);
export const LOOK_KEYS = ['color', 'color2', 'color3', 'print', 'printSize', 'roughness', 'anisotropy', 'specular', 'coat', 'metal', 'sheen', 'translucency',
  'opacity', 'weaveDepth', 'threadScale', 'fuzz', 'slub', 'crumple', 'hem', 'thickness', 'fray'];
export const LIGHT_KEYS = ['env', 'keyAz', 'keyEl', 'keyPower', 'keySize', 'ambient'];
export const LIQUID_KEYS = ['waterColor', 'clarity', 'ior', 'cloudy', 'scatterColor', 'foam', 'foamColor', 'caustics'];
// What the person is and does goes to the solver; how they look goes to the renderer.
export const BODY_KEYS = ['bodySex', 'activity', 'bodyPace', 'tone', 'softness', 'airTemp', 'humidity', 'altitude', 'bodyClock', 'followEyes'];
export const BODY_LOOK_KEYS = ['skinTone', 'hairColor', 'eyeColor', 'wearColor', 'peel', 'showBones', 'showOrgans', 'showMuscles', 'showVessels', 'xray', 'xrayGain', 'section', 'cut'];
const PERSON = { bodySex: 'm', skinTone: 0.14, hairColor: '#2a1b12', eyeColor: '#4a6b82', wearColor: '#26303c' };
const BODY = { bodyPace: 9, tone: 1, softness: 1, airTemp: 25, humidity: 45, altitude: 0, bodyClock: 10, followEyes: true, peel: 0, showBones: true, showOrgans: true, showMuscles: true, showVessels: true, xray: '0', xrayGain: 1, section: 'none', cut: 0.5 };
// What the cook has in hand. None of it reaches the solver until a tool or a button is used.
const COOK = { food: 'strawberry', prep: 'whole', foodCount: 1, tapMl: 120, blendSpeed: 0.7, sliceCount: 1, sliceGap: 0.008, smashForce: 4, twirlSpeed: 1.1 };
const OVEN = { bakeTemp: 175, bakeTime: 45, bakePace: 60, flour: RECIPE.flour, sugar: RECIPE.sugar, butter: RECIPE.butter, eggs: RECIPE.eggs, cakeMilk: RECIPE.milk, powder: RECIPE.powder, cocoa: RECIPE.cocoa };
export const recipe = () => ({ flour: S.flour, sugar: S.sugar, butter: S.butter, eggs: S.eggs, milk: S.cakeMilk, powder: S.powder, cocoa: S.cocoa });
const AIR = ['windSpeed', 'windDir', 'windLift', 'gust', 'turb', 'turbScale'];

export const S = {
  ...DEFAULTS,
  liquid: 'water', waterColor: '#9fd6e0', clarity: 1.4, ior: 1.33, cloudy: 0, scatterColor: '#ffffff', foam: 1, foamColor: '#f4f8fa', caustics: 1, waterDetail: '1',
  ...PERSON, ...BODY, activity: 'stand', monitor: true, lensSize: 0.17, pushForce: 140, pinchSize: 0.022,
  ...COOK, ...OVEN, kitchenCard: true, pourLiquid: 'same',
  scene: 'veil', fabric: 'chiffon', res: 'auto', keepLook: false,
  color: '#ece6da', color2: '#f7dcc3', color3: '#7a3a12', print: 'solid', printSize: 0.2, threadScale: 1,
  env: 'gallery', keyAz: 0, keyEl: 45, keyPower: 3, keySize: 6, ambient: 1,
  fov: 35, aperture: 0.004, exposure: 1, bloom: 0.12, vignette: 0.35, grain: 0.2, contrast: 1.06, saturation: 1.05, warmth: 0, tonemap: 'aces',
  reflections: true, showFloor: true, autoRotate: false, view: '0', strainMax: 0.12,
  quality: 'auto', autoScale: true, renderScale: 1, photoSamples: '192',
  speed: 1, paused: false, stats: true,
  tool: 'knife', cutLayers: 'all', sealSize: 0.025, grabSize: 0.045, shape: 'circle', punchSize: 0.09, pinSize: 0.03, blowPower: 16, ballSize: 0.09, ballMass: 2, ballSpeed: 7, pourFrom: 'above', pourSize: 0.018, pourSpeed: 1.6,
};

// Values set by the active presets. Controls that differ from these are marked as changed.
export const base = {};
const touched = new Set();
export const touch = (k) => touched.add(k);
const put = (o) => { Object.assign(S, o); Object.assign(base, o); };

export function applyFabric(id, { keepColor = false, keepPrint = false } = {}) {
  const f = fabricById(id), l = f.look, phys = {};
  for (const [k, v] of Object.entries(f.phys)) if (k in DEFAULTS) phys[k] = v;
  const look = { threadScale: 1, printSize: l.printSize };
  for (const k of LOOK_KEYS) if (typeof l[k] === 'number') look[k] = l[k];
  put({ fabric: f.id, ...phys, ...look });
  if (!keepColor) { put({ color: l.colors[0], color2: l.colors[1], color3: l.colors[2] }); touched.delete('color'); }
  if (!keepPrint) { put({ print: l.print || 'solid' }); touched.delete('print'); }
}
// A colour or print the person chose themselves survives a change of fabric.
export const pickFabric = (id) => applyFabric(id, { keepColor: touched.has('color'), keepPrint: touched.has('print') });

export function applyEnv(id) {
  const e = envById(id);
  put({ env: e.id, keyAz: e.key.az, keyEl: e.key.el, keyPower: e.key.power, keySize: e.key.size, ambient: 1 });
}

// Liquids set both how the water moves and how it looks. `clarity` is the depth in metres at which it reaches its colour.
const FLUID = { viscosity: DEFAULTS.viscosity, tension: DEFAULTS.tension, waterWeight: 1, foamRate: DEFAULTS.foamRate, wallDrag: DEFAULTS.wallDrag, waterColor: '#9fd6e0', clarity: 1.4, ior: 1.33, cloudy: 0, scatterColor: '#ffffff', foam: 1, foamColor: '#f4f8fa', caustics: 1 };
export { LIQUIDS };
export function applyLiquid(id) { const l = LIQUIDS.find((x) => x.id === id) || LIQUIDS[0]; put({ ...FLUID, ...l.set, liquid: l.id }); }
const FLOW = ['waterLevel', 'seep', 'absorb', 'dryTime', 'clothDrag', 'cling', 'soak', 'waves', 'wavePeriod', 'flow', 'floorLife', 'friction'];

// Glasses and grapes need a thinner stream and a smaller ball than a flag does.
const SMALL = { pourSize: 0.006, pourSpeed: 0.9, ballSize: 0.022, ballMass: 0.06, ballSpeed: 3 }, LARGE = Object.fromEntries(Object.keys(SMALL).map((k) => [k, S[k]]));
export function applyScene(id) {
  const c = sceneById(id), was = sceneById(S.scene);
  if (!!c.food !== !!was.food) put(c.food ? SMALL : LARGE);
  put({ scene: c.id });
  if (!S.keepLook) {
    applyFabric(c.fabric);
    put({ color: c.color || S.color, print: c.pattern || S.print });
    applyEnv(c.env); applyLiquid(c.liquid);
    if (c.tool) S.tool = { cut: 'knife' }[c.tool] || c.tool;
  }
  const w = c.wind || {};
  const flow = Object.fromEntries(FLOW.map((k) => [k, k === 'friction' ? fabricById(S.fabric).phys.friction ?? DEFAULTS.friction : DEFAULTS[k]]));
  put({ cutLayers: c.layers || 'all' });
  put({
    ...flow, substeps: fabricById(S.fabric).phys.substeps ?? DEFAULTS.substeps, gravity: DEFAULTS.gravity, damp: DEFAULTS.damp, floor: true, floorFriction: DEFAULTS.floorFriction, tear: false, tearLimit: fabricById(S.fabric).phys.tearLimit, tearRate: DEFAULTS.tearRate,
    windSpeed: w.speed || 0, windDir: w.dir || 0, windLift: 0, gust: w.gust ?? DEFAULTS.gust, turb: w.turb ?? 0, turbScale: DEFAULTS.turbScale, ...(c.params || {}),
  });
  if (c.ball) put(c.ball);
  if (c.oven) put(OVEN);
  if (c.food && c.set && !S.keepLook) put(c.set);
  if (c.person) {
    const set = { ...PERSON, ...BODY, activity: c.person.activity, ...c.set };
    for (const k in PERSON) if (touched.has(k)) delete set[k];      // choices about the person survive a change of scene
    put(set);
  }
}

// Weather and places that the body has to answer to.
export const CLIMATES = [
  { id: 'mild', name: 'Mild room', set: { airTemp: 25, humidity: 45, altitude: 0 } },
  { id: 'cold', name: 'Cold snap', set: { airTemp: 2, humidity: 70, altitude: 0 } },
  { id: 'heat', name: 'Heat wave', set: { airTemp: 40, humidity: 35, altitude: 0 } },
  { id: 'humid', name: 'Tropics', set: { airTemp: 33, humidity: 90, altitude: 0 } },
  { id: 'peak', name: 'High mountain', set: { airTemp: 8, humidity: 40, altitude: 4500 } },
];
export const applyClimate = (c) => put(c.set);
export const applyCake = (c) => { const { milk, ...r } = c.recipe; put({ ...r, cakeMilk: milk, bakeTemp: c.temp }); };
export { CAKES, ICINGS, FOODS };
export const ACTIVITIES = [['stand', 'Stand'], ['walk', 'Walk or run'], ['squat', 'Squats'], ['jacks', 'Jumping jacks'], ['stretch', 'Stretch'], ['lie', 'Lie down'], ['sleep', 'Sleep']];
export const hasPerson = () => !!sceneById(S.scene).person;
// Tools that have something to work on in this scene.
export const sceneTools = () => { const c = sceneById(S.scene), cloth = !(c.dry && (c.person || c.food)); return TOOLS.filter((t) => (t.body ? !!c.person : t.cloth ? cloth : t.food ? !c.person && t.food(c) : true)); };
export const hasFood = () => !!sceneById(S.scene).food;

export const CONDITIONS = [
  { id: 'still', name: 'Still air', set: { gravity: 9.81, damp: 0.12, windSpeed: 0, gust: 0.5, turb: 0 } },
  { id: 'breeze', name: 'Breeze', set: { gravity: 9.81, damp: 0.12, windSpeed: 3, gust: 0.8, turb: 0.7 } },
  { id: 'gale', name: 'Gale', set: { gravity: 9.81, damp: 0.12, windSpeed: 15, gust: 0.8, turb: 1.5 } },
  { id: 'updraft', name: 'Updraft', set: { gravity: 9.81, damp: 0.12, windSpeed: 9, windLift: 80, gust: 0.5, turb: 1.1 } },
  { id: 'moon', name: 'Moon', set: { gravity: 1.62, damp: 0.02, windSpeed: 0, gust: 0, turb: 0 } },
  { id: 'zero', name: 'Zero gravity', set: { gravity: 0, damp: 0.25, windSpeed: 0.35, windLift: 25, gust: 1, turb: 0.5 } },
  { id: 'water', name: 'Underwater', set: { gravity: 1.1, damp: 2.2, windSpeed: 0.5, gust: 1, turb: 0.35 } },
  { id: 'heavy', name: 'Jupiter', set: { gravity: 24.8, damp: 0.12, windSpeed: 0, gust: 0, turb: 0 } },
];
export const applyCondition = (c) => put({ windLift: 0, ...c.set });

export function randomise() {
  if (sceneById(S.scene).food && sceneById(S.scene).dry) { const e = ENVIRONMENTS.filter((x) => x.id !== S.env); applyEnv(e[(Math.random() * e.length) | 0].id); return; }
  const pick = (a) => a[(Math.random() * a.length) | 0], f = pick(FABRICS);
  applyFabric(f.id); S.view = '0';
  const h = Math.random(), s = 0.25 + Math.random() * 0.5, l = 0.25 + Math.random() * 0.45;
  if (Math.random() < 0.7) put({ color: hslToHex(h, s, l), color2: hslToHex((h + pick([0.08, 0.5, 0.42])) % 1, s * 0.6, l > 0.45 ? 0.2 : 0.85), color3: hslToHex((h + 0.6) % 1, s, 0.2) });
  if (Math.random() < 0.45) put({ print: pick(['stripes', 'gingham', 'tartan', 'dots', 'damask', 'floral', 'chevron', 'grid', 'ombre', 'tiedye', 'checker', 'pinstripe']), printSize: 0.1 + Math.random() * 0.25 });
  applyEnv(pick(ENVIRONMENTS).id);
  applyCondition(pick(CONDITIONS.filter((c) => !['heavy', 'gale'].includes(c.id))));
}

const WHOLE = new Set(['image', 'ombre', 'tiedye']);
export function buildLook() {
  const f = fabricById(S.fabric), l = { ...f.look };
  for (const k of LOOK_KEYS) if (k in l) l[k] = S[k];
  l.colors = [S.color, S.color2, S.color3];
  l.print = S.print; l.printSize = S.printSize; l.printWhole = WHOLE.has(S.print);
  l.weave = { ...l.weave, pitch: l.weave.pitch * S.threadScale };
  // several sheets in one scene take neighbouring hues
  const hue = sceneById(S.scene).sheetHue || 0, [h, s, li] = hexToHsl(S.color), b = hexToLinear(S.color);
  l.sheetTints = [0, 1, 2, 3].flatMap((i) => (i && hue ? hexToLinear(hslToHex((h + i * hue) % 1, s, li)).map((v, k) => Math.min(v / Math.max(b[k], 0.02), 6)) : [1, 1, 1]));
  return l;
}

export const params = () => Object.fromEntries(PHYS_KEYS.map((k) => [k, S[k]]));

// ------------------------------------------------------------ persistence
const TRANSIENT = new Set(['paused', 'speed']), KEY = 'cloth-simulator';
const defaults = { ...S };
const clean = (o) => {
  const r = {};
  if (o && typeof o === 'object') for (const k in defaults) if (k in o && (typeof o[k] === typeof defaults[k] || k === 'res') && (typeof o[k] !== 'number' || Number.isFinite(o[k])) && !TRANSIENT.has(k)) r[k] = o[k];
  for (const k of ['color', 'color2', 'color3', 'waterColor', 'scatterColor', 'foamColor', 'hairColor', 'eyeColor', 'wearColor']) if (r[k] && !/^#[0-9a-f]{6}$/i.test(r[k])) delete r[k];
  if (r.scene && !SCENES.some((x) => x.id === r.scene)) delete r.scene;
  if (r.fabric && !FABRICS.some((x) => x.id === r.fabric)) delete r.fabric;
  if (r.liquid && !LIQUIDS.some((x) => x.id === r.liquid)) delete r.liquid;
  if (r.pourLiquid && r.pourLiquid !== 'same' && !LIQUIDS.some((x) => x.id === r.pourLiquid)) delete r.pourLiquid;
  if (r.food && !FOODS.some((x) => x.id === r.food)) delete r.food;
  if (r.env && !ENVIRONMENTS.some((x) => x.id === r.env)) delete r.env;
  for (const [k, l] of [['bodySex', ['m', 'f']], ['activity', ACTIVITIES.map((a) => a[0])], ['xray', ['0', '1', '2']], ['section', ['none', 'sagittal', 'axial', 'coronal']], ['prep', PREPS.map((p) => p[0])]]) if (k in r && !l.includes(r[k])) delete r[k];
  if (r.print === 'image') r.print = 'solid';      // an uploaded picture is not part of the settings
  return r;
};
const store = { get(k) { try { return JSON.parse(localStorage.getItem(`${KEY}:${k}`)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(`${KEY}:${k}`, JSON.stringify(v)); } catch { /* private mode */ } } };

export const snapshot = () => clean(S);
export function restore(o) {
  const c = clean(o);
  if (c.scene) applyScene(c.scene);
  if (c.fabric) applyFabric(c.fabric);
  if (c.env) applyEnv(c.env);
  if (c.liquid) applyLiquid(c.liquid);
  Object.assign(S, c);
}
export const saveState = () => store.set('state', snapshot());
export const loadState = () => { const o = store.get('state'); if (!o) return false; restore(o); return true; };
export const presets = () => { const p = store.get('presets'); return Array.isArray(p) ? p.filter((x) => x && typeof x.name === 'string' && x.data) : []; };
export const setPresets = (p) => store.set('presets', p);

// A compact text code with only what differs from the defaults.
export function encode() {
  const o = snapshot();
  for (const k in o) if (o[k] === defaults[k] || k === 'tool' || k === 'quality') delete o[k];
  o.scene = S.scene;
  for (const k in o) if (typeof o[k] === 'number') o[k] = +o[k].toPrecision(5);
  return btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decode(code) {
  const o = JSON.parse(atob(code.trim().replace(/-/g, '+').replace(/_/g, '/')));
  if (!o || typeof o !== 'object' || !o.scene) throw new Error('not a settings code');
  return { ...defaults, ...clean(o) };
}

// --------------------------------------------------------------- controls
export const PREPS = [['whole', 'Whole'], ['halves', 'Halves'], ['slices', 'Slices'], ['chunks', 'Chunks']];
const sl = (k, label, min, max, o = {}) => ({ t: 'slider', k, label, min, max, ...o });
const tg = (k, label, tip) => ({ t: 'toggle', k, label, tip });
const se = (k, label, opts, tip) => ({ t: 'select', k, label, opts, tip });
const co = (k, label) => ({ t: 'colour', k, label });
const bt = (label, act) => ({ t: 'button', label, act });

const CUT = sl('cut', 'Slice position', 0, 1, { unit: '%', scale: 100, dp: 0, when: (s) => s.section !== 'none' });
export const PRINT_NAMES = { solid: 'Solid', stripes: 'Stripes', pinstripe: 'Pinstripe', gingham: 'Gingham', tartan: 'Tartan', dots: 'Dots', checker: 'Checker', chevron: 'Chevron', grid: 'Grid', damask: 'Damask', floral: 'Floral', ombre: 'Ombre', tiedye: 'Tie-dye', image: 'Your image' };

export const TABS = [
  { id: 'scene', name: 'Scene', sections: [
    { custom: 'scenes' },
    { title: 'Cloth detail', items: [
      se('res', 'Mesh resolution', [['auto', 'Automatic'], [64, '4 thousand points'], [96, '9 thousand points'], [128, '16 thousand points'], [160, '26 thousand points'], [200, '40 thousand points'], [256, '65 thousand points']], 'Restarts the scene. More points give finer folds, cuts and water and cost more processor time.'),
      sl('substeps', 'Solver steps per frame', 6, 40, { step: 1, dp: 0, tip: 'More steps make the cloth stretch less and collide more reliably.' }),
    ] },
    { title: 'Your presets', custom: 'presets' },
  ] },
  { id: 'fabric', name: 'Fabric', sections: [
    { custom: 'fabrics' },
    { title: 'Colour and print', custom: 'print', items: [sl('printSize', 'Print size', 0.03, 1.2, { log: true, unit: 'cm', scale: 100, dp: 0 })] },
    { title: 'Surface', items: [
      sl('roughness', 'Roughness', 0.12, 1), sl('specular', 'Shine', 0, 0.5), sl('anisotropy', 'Thread highlight', 0, 0.9, { tip: 'Stretches highlights across the threads, as in satin.' }),
      sl('sheen', 'Velvet sheen', 0, 1), sl('coat', 'Glossy coating', 0, 1), sl('metal', 'Metallic', 0, 1),
      sl('translucency', 'Light passing through', 0, 1), sl('opacity', 'Opacity', 0.15, 1),
    ] },
    { title: 'Weave and edges', items: [
      sl('threadScale', 'Thread size', 0.4, 6, { log: true, unit: '\u00d7' }), sl('weaveDepth', 'Weave relief', 0, 2.5), sl('fuzz', 'Fuzz', 0, 1), sl('slub', 'Uneven yarn', 0, 1), sl('crumple', 'Fine creases', 0, 2.5),
      sl('thickness', 'Visible thickness', 0.0002, 0.008, { log: true, unit: 'mm', scale: 1000 }), sl('hem', 'Hem width', 0, 0.05, { unit: 'mm', scale: 1000, dp: 0 }), sl('fray', 'Fraying on cuts', 0, 0.05, { unit: 'mm', scale: 1000, dp: 0 }),
    ] },
  ] },
  { id: 'physics', name: 'Physics', sections: [
    { title: 'Material', reset: 'fabric', items: [
      sl('density', 'Weight', 0.02, 1.5, { log: true, unit: 'g/m\u00b2', scale: 1000, dp: 0 }),
      sl('kWarp', 'Stiffness along the cloth', 40, 40000, { log: true, unit: 'N/m', dp: 0 }), sl('kWeft', 'Stiffness across the cloth', 40, 40000, { log: true, unit: 'N/m', dp: 0 }),
      sl('kShear', 'Diagonal stiffness', 2, 12000, { log: true, unit: 'N/m', dp: 0, tip: 'Low values drape softly on the bias. High values behave like paper.' }),
      sl('kBend', 'Fold stiffness', 5e-7, 4e-3, { log: true, unit: '\u00b5N m', scale: 1e6, dp: 1 }),
      sl('compress', 'Buckling softness', 1, 40, { log: true, unit: '\u00d7', dp: 1, tip: 'How much more easily the threads give way when pushed than when pulled.' }),
      tg('lra', 'Limit total stretch', 'Stops long drops of cloth from sagging like rubber.'),
    ] },
    { title: 'Creasing', items: [sl('plastic', 'Crease memory', 0, 0.5, { tip: 'Sharp folds stay in the cloth.' }), sl('yield', 'Fold sharpness needed', 0.02, 1.2, { unit: 'rad' })] },
    { title: 'Tearing', items: [
      tg('tear', 'Tear when overstretched'), sl('tearLimit', 'Stretch before tearing', 0.02, 2, { log: true, unit: '%', scale: 100, dp: 0 }), sl('tearRate', 'Tears per step', 1, 96, { step: 1, dp: 0 }),
    ] },
    { title: 'Contact', items: [
      sl('friction', 'Grip on objects', 0, 1.5), tg('selfCollision', 'Cloth collides with itself'), sl('selfFric', 'Grip on itself', 0, 1.2),
      sl('selfThick', 'Gap between layers', 0.002, 0.014, { unit: 'mm', scale: 1000, dp: 1 }), sl('thick', 'Gap to objects', 0.001, 0.012, { unit: 'mm', scale: 1000, dp: 1 }),
    ] },
    { title: 'Damping', items: [sl('damp', 'Motion', 0, 4, { unit: '/s' }), sl('bendDamp', 'Folding', 0, 0.05, { dp: 3 }), sl('stretchDamp', 'Stretching', 0, 0.02, { dp: 4 }), sl('vmax', 'Speed limit', 2, 30, { unit: 'm/s', dp: 0 })] },
  ] },
  { id: 'body', name: 'Body', sections: [
    { custom: 'nobody' },
    { title: 'Person', person: true, custom: 'person', items: [sl('skinTone', 'Skin tone', 0, 1), se('activity', 'Activity', ACTIVITIES), sl('bodyPace', 'Pace', 1, 16, { unit: 'km/h', dp: 1, tip: 'Walking turns into running at about 8 km/h.', when: (s) => s.activity === 'walk' })] },
    { title: 'Try something', person: true, custom: 'deeds' },
    { title: 'Look inside', person: true, custom: 'layers', items: [
      tg('showMuscles', 'Muscles'), tg('showVessels', 'Blood vessels'), tg('showOrgans', 'Organs and nerves'), tg('showBones', 'Bones'),
      se('xray', 'X-ray', [['0', 'Off'], ['1', 'Whole picture'], ['2', 'Lens at the pointer']]), sl('xrayGain', 'X-ray exposure', 0.4, 2.5, { log: true, unit: '\u00d7', when: (s) => s.xray !== '0' }), sl('lensSize', 'Lens size', 0.06, 0.45, { unit: '%', scale: 100, dp: 0, when: (s) => s.xray === '2' }),
      se('section', 'Slice', [['none', 'Off'], ['sagittal', 'Left to right'], ['axial', 'Feet to head'], ['coronal', 'Back to front']], 'Shows a cut through the resting body, as in a scanner.'), CUT,
    ] },
    { title: 'Surroundings', person: true, custom: 'climates', items: [
      sl('airTemp', 'Air temperature', -10, 48, { unit: '\u00b0C', dp: 0 }), sl('humidity', 'Humidity', 5, 100, { unit: '%', dp: 0 }), sl('altitude', 'Altitude', 0, 6500, { unit: 'm', dp: 0 }),
      sl('bodyClock', 'Slow processes run', 1, 60, { log: true, unit: '\u00d7', dp: 0, tip: 'Heat, digestion and water balance take minutes to hours. This speeds them up. Heartbeat and breath stay in real time.' }),
    ] },
    { title: 'Body', person: true, items: [
      sl('tone', 'Muscle tone', 0, 1.5, { unit: '%', scale: 100, dp: 0, tip: 'Below about 35% the legs no longer carry the body.' }), sl('softness', 'Softness', 0, 2.5, { unit: '\u00d7', dp: 1 }),
      tg('followEyes', 'Looks at you'), tg('monitor', 'Show the vitals monitor'),
    ] },
    { person: true, custom: 'bodynote' },
  ] },
  { id: 'food', name: 'Food', sections: [
    { title: 'Blender', when: (c) => c.blender, custom: 'blender' },
    { title: 'Cake', when: (c) => c.oven, custom: 'cakes', items: [
      sl('flour', 'Flour', 60, 400, { unit: 'g', step: 5, dp: 0 }), sl('sugar', 'Sugar', 0, 400, { unit: 'g', step: 5, dp: 0 }), sl('butter', 'Butter', 0, 350, { unit: 'g', step: 5, dp: 0 }), sl('eggs', 'Eggs', 0, 8, { step: 1, dp: 0 }),
      sl('cakeMilk', 'Milk', 0, 200, { unit: 'ml', step: 5, dp: 0 }), sl('powder', 'Baking powder', 0, 30, { unit: 'g', step: 0.5, dp: 1, tip: 'Makes the gas that lifts the cake. Too much, and it rises fast, then falls in.' }), sl('cocoa', 'Cocoa', 0, 90, { unit: 'g', step: 1, dp: 0 }),
    ] },
    { title: 'Oven', when: (c) => c.oven, custom: 'oven', items: [
      sl('bakeTemp', 'Temperature', 90, 280, { unit: '\u00b0C', step: 5, dp: 0 }), sl('bakeTime', 'Baking time', 5, 120, { unit: 'min', step: 1, dp: 0 }), sl('bakePace', 'Minutes pass at', 10, 240, { log: true, unit: '\u00d7', dp: 0, tip: 'At 60 a minute in the oven takes one second.' }),
    ] },
    { title: 'Icing', when: (c) => c.oven, custom: 'icing' },
    { custom: 'larder' },
    { items: [tg('kitchenCard', 'Show the kitchen card')] },
  ] },
  { id: 'water', name: 'Water', sections: [
    { title: 'Liquid', custom: 'liquids', items: [
      sl('viscosity', 'Thickness', 0, 200, { step: 0.1, dp: 1, tip: 'Low is water, high is honey.', curve: 3 }), sl('tension', 'Surface tension', 0, 90, { dp: 0, tip: 'Holds drops and streams together.' }), sl('wallDrag', 'Sticks to objects', 0, 1, { tip: 'Slows the liquid where it touches glass, the floor and other objects.' }),
    ] },
    { title: 'Amount and flow', items: [
      sl('waterLevel', 'Fill level', 0.2, 1.5, { unit: '%', scale: 100, dp: 0, tip: 'Restarts the scene.' }), sl('flow', 'Tap and pump flow', 0, 2, { unit: '%', scale: 100, dp: 0 }),
      sl('waves', 'Waves', 0, 5, { dp: 1, tip: 'Rocks the water from side to side.' }), sl('wavePeriod', 'Time between waves', 0.4, 4, { log: true, unit: 's' }), sl('floorLife', 'Puddles on the floor last', 0.5, 40, { log: true, unit: 's', dp: 0 }),
      se('waterDetail', 'Water detail', [['0.8', 'Coarse'], ['1', 'Normal'], ['1.2', 'Fine'], ['1.4', 'Very fine']], 'Restarts the scene. Finer water costs more processor time.'), bt('Drain all water', 'drain'),
    ] },
    { title: 'Water and cloth', items: [
      sl('waterWeight', 'Weight on the cloth', 0.1, 4, { log: true, unit: '\u00d7', tip: 'How heavily water presses on the cloth and on floating things.' }), sl('clothDrag', 'Drag on the cloth', 0, 1, { tip: 'How strongly running water pulls the cloth along.' }),
      sl('cling', 'Clings to surfaces', 0, 1, { tip: 'Makes water run along cloth and objects instead of dropping off.' }),
      sl('seep', 'Leaks through', 0, 12, { dp: 1, tip: 'At zero the cloth is watertight until you cut it.' }), sl('absorb', 'Soaks up water', 0, 12, { dp: 1 }), sl('soak', 'Extra weight when soaked', 0, 4, { unit: '\u00d7', dp: 1 }), sl('dryTime', 'Drying time', 2, 600, { log: true, unit: 's', dp: 0 }),
    ] },
    { title: 'Look', items: [
      co('waterColor', 'Colour'), sl('clarity', 'See-through depth', 0.005, 6, { log: true, unit: 'cm', scale: 100, dp: 1, tip: 'How deep it gets before it takes on its full colour.' }), sl('cloudy', 'Cloudiness', 0, 1), co('scatterColor', 'Cloud colour'),
      sl('ior', 'Bending of light', 1, 1.8, { tip: 'Refractive index. Water is 1.33, honey 1.49.' }), sl('foam', 'Foam', 0, 3), sl('foamRate', 'Foam build-up', 0, 30, { dp: 0 }), sl('caustics', 'Light patterns', 0, 3, { tip: 'Bright lines where the surface focuses light. Strongest under a small, bright light such as the sun.' }),
    ] },
  ] },
  { id: 'world', name: 'World', sections: [
    { title: 'Conditions', custom: 'conditions' },
    { title: 'Wind', custom: 'winddial', items: [
      sl('windSpeed', 'Speed', 0, 30, { unit: 'm/s', dp: 1 }), sl('windDir', 'Direction', -180, 180, { unit: '\u00b0', dp: 0 }), sl('windLift', 'Upward angle', -90, 90, { unit: '\u00b0', dp: 0 }),
      sl('gust', 'Gusts', 0, 1), sl('turb', 'Turbulence', 0, 4), sl('turbScale', 'Eddy size', 0.1, 2.5, { log: true, unit: 'm' }), sl('cd', 'Air drag', 0, 3), sl('cf', 'Air skin friction', 0, 0.5),
    ] },
    { title: 'Ground and gravity', items: [sl('gravity', 'Gravity', -5, 30, { unit: 'm/s\u00b2' }), tg('floor', 'Solid floor'), sl('floorFriction', 'Floor grip', 0, 1.5)] },
  ] },
  { id: 'light', name: 'Light', sections: [
    { custom: 'envs' },
    { title: 'Main light', custom: 'keypad', items: [
      sl('keyAz', 'Direction', -180, 180, { unit: '\u00b0', dp: 0 }), sl('keyEl', 'Height', 3, 90, { unit: '\u00b0', dp: 0 }), sl('keyPower', 'Brightness', 0, 12), sl('keySize', 'Shadow softness', 0.3, 30, { log: true, unit: '\u00b0', dp: 1 }), sl('ambient', 'Surrounding light', 0, 2.5),
    ] },
    { title: 'Ground', items: [tg('showFloor', 'Show the ground'), tg('reflections', 'Reflections')] },
  ] },
  { id: 'camera', name: 'Camera', sections: [
    { title: 'Lens', items: [sl('fov', 'Field of view', 12, 80, { unit: '\u00b0', dp: 0 }), sl('aperture', 'Background blur', 0, 0.05, { unit: 'mm', scale: 1000, dp: 1 }), sl('exposure', 'Exposure', 0.2, 4, { log: true, unit: '\u00d7' }), tg('autoRotate', 'Rotate slowly')] },
    { title: 'Grade', items: [
      se('tonemap', 'Film response', [['aces', 'ACES'], ['agx', 'AgX'], ['neutral', 'Neutral']]), sl('contrast', 'Contrast', 0.7, 1.5), sl('saturation', 'Saturation', 0, 1.8), sl('warmth', 'Warmth', -1, 1),
      sl('bloom', 'Glow', 0, 1), sl('vignette', 'Vignette', 0, 1), sl('grain', 'Film grain', 0, 1),
    ] },
    { title: 'Display', items: [
      se('view', 'View', [['0', 'Rendered'], ['1', 'Stretch map'], ['2', 'Wireframe'], ['3', 'Clay']]), sl('strainMax', 'Stretch map range', 0.01, 1, { log: true, unit: '%', scale: 100, dp: 0 }), tg('stats', 'Show statistics'),
    ] },
    { title: 'Quality', items: [
      se('quality', 'Rendering', [['auto', 'Automatic'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']]), tg('autoScale', 'Lower the resolution to stay smooth'), sl('renderScale', 'Resolution', 0.35, 1.5, { unit: '%', scale: 100, dp: 0 }),
      se('photoSamples', 'Photo mode samples', [['64', '64'], ['192', '192'], ['512', '512'], ['1024', '1,024']]),
    ] },
  ] },
];

const layers = se('cutLayers', 'Cuts', [['all', 'Every layer'], ['front', 'Front layer']]);
const thing = () => { const c = sceneById(S.scene); return c.person ? 'an arm or leg' : c.food ? 'food, a glass or a strand' : 'cloth'; };
export const TOOLS = [
  { id: 'grab', key: 'G', name: 'Grab', get hint() { return `Drag ${thing()} to ${hasFood() ? 'move it. Scroll while you hold a glass to tip it' : 'pull it'}. Drag the background to look around.`; }, items: [sl('grabSize', 'Grip size', 0.012, 0.25, { log: true, unit: 'cm', scale: 100, dp: 1, when: () => !(sceneById(S.scene).food && sceneById(S.scene).dry) })] },
  { id: 'food', key: 'A', name: 'Add food', food: () => true, hint: 'Click where the food should drop. Click a glass or the blender to drop it in. Pick the food in the Food tab.', items: [se('food', 'Food', FOODS.map((f) => [f.id, f.name])), se('prep', 'As', PREPS), sl('foodCount', 'Pieces', 1, 12, { step: 1, dp: 0 })] },
  { id: 'slice', key: 'D', name: 'Slice food', food: () => true, hint: 'Drag a line across the food and let go. The knife makes as many cuts as you set.', items: [sl('sliceCount', 'Cuts', 1, 12, { step: 1, dp: 0 }), sl('sliceGap', 'Slice width', 0.003, 0.03, { log: true, unit: 'mm', scale: 1000, dp: 0, when: (s) => s.sliceCount > 1 })] },
  { id: 'smash', key: 'Q', name: 'Smash', food: (c) => c.food, hint: 'Click some food to bring the mallet down on it.', items: [sl('smashForce', 'Speed', 0.5, 9, { unit: 'm/s', dp: 1 })] },
  { id: 'twirl', key: 'Y', name: 'Twirl fork', food: (c) => c.id === 'spaghetti', hint: 'Hold the fork in the pasta to wind it up. Let go to lift it.', items: [sl('twirlSpeed', 'Turns', 0.3, 2.5, { unit: '/s', dp: 1 })] },
  { id: 'knife', key: 'C', cloth: true, name: 'Cut', hint: 'Drag across the cloth to cut it. Right-drag or use two fingers to look around.', items: [layers] },
  { id: 'line', key: 'X', cloth: true, name: 'Straight cut', hint: 'Drag a line and let go to cut along it.', items: [layers] },
  { id: 'punch', key: 'H', cloth: true, name: 'Punch', hint: 'Click to cut a shape out of the cloth.', items: [se('shape', 'Shape', [['circle', 'Circle'], ['square', 'Square'], ['star', 'Star'], ['heart', 'Heart']]), sl('punchSize', 'Size', 0.025, 0.4, { log: true, unit: 'cm', scale: 200, dp: 0 }), layers] },
  { id: 'seal', key: 'E', cloth: true, name: 'Seal', hint: 'Brush along a cut to close it again. Open cuts are outlined.', items: [sl('sealSize', 'Brush', 0.01, 0.12, { log: true, unit: 'cm', scale: 200, dp: 0 }), bt('Seal every cut', 'sealAll')] },
  { id: 'pin', key: 'P', cloth: true, name: 'Pin', hint: 'Click the cloth to pin it in place, or click a pin to release it.', items: [sl('pinSize', 'Pin size', 0.008, 0.2, { log: true, unit: 'cm', scale: 100, dp: 1 }), bt('Release all pins', 'unpinAll')] },
  { id: 'pour', key: 'W', name: 'Pour', hint: 'Hold to pour. Over a glass the stream goes straight in. It works in every scene.', items: [se('pourLiquid', 'Liquid', [['same', 'Same as the scene'], ...LIQUIDS.map((l) => [l.id, l.name])]), se('pourFrom', 'From', [['above', 'Above'], ['hose', 'The camera']]), sl('pourSize', 'Width', 0.003, 0.05, { log: true, unit: 'cm', scale: 200, dp: 1 }), sl('pourSpeed', 'Speed', 0.3, 7, { log: true, unit: 'm/s', dp: 1 }), bt('Drain', 'drain')] },
  { id: 'blow', key: 'B', name: 'Blow', hint: 'Hold to blow air.', items: [sl('blowPower', 'Strength', 3, 60, { log: true, unit: 'm/s', dp: 0 })] },
  { id: 'push', key: 'J', name: 'Push', body: true, hint: 'Press on the body. Hold and drag to lean on it.', items: [sl('pushForce', 'Force', 20, 600, { log: true, unit: 'N', dp: 0 })] },
  { id: 'pinch', key: 'K', name: 'Pinch', body: true, hint: 'Pinch a fold of skin and pull. The nearest limb pulls away.', items: [sl('pinchSize', 'Fold', 0.012, 0.04, { log: true, unit: 'cm', scale: 200, dp: 1 })] },
  { id: 'inspect', key: 'L', name: 'Inspect', body: true, hint: 'Click a structure to see what it is. Drag to look around.', items: [sl('peel', 'Layers', 0, 4, { dp: 1, tip: '0 skin, 1 muscles, 2 vessels, 3 organs, 4 bones', when: (s) => s.section === 'none' }), CUT] },
  { id: 'ball', key: 'T', name: 'Throw ball', hint: 'Click to throw a ball at that spot.', items: [sl('ballSize', 'Size', 0.015, 0.22, { log: true, unit: 'cm', scale: 200, dp: 0 }), sl('ballMass', 'Weight', 0.01, 100, { log: true, unit: 'kg', dp: 1, tip: 'A ball gets no heavier than solid osmium, the densest metal, would be at its size.' }), sl('ballSpeed', 'Speed', 1, 14, { unit: 'm/s', dp: 0 })] },
];

// What the person in the scene needs to know: how to live, and how to look.
export const LIGHT_LEVEL = { kitchen: 0.85, night: 0.12, void: 0.2, window: 0.5, gallery: 0.55, studio: 0.6, sunset: 0.75, overcast: 0.95, day: 1.1 };
export const bodyParams = () => ({ sex: S.bodySex, activity: S.activity, pace: S.bodyPace, tone: S.tone, soft: S.softness, airTemp: S.airTemp, humidity: S.humidity, altitude: S.altitude, bodyClock: S.bodyClock, follow: S.followEyes, frozen: S.section !== 'none', light: (LIGHT_LEVEL[S.env] ?? 0.6) * S.ambient });
export const bodyLook = () => ({ tone: S.skinTone, hair: S.hairColor, iris: S.eyeColor, cloth: S.wearColor, peel: S.peel, xray: +S.xray, gain: S.xrayGain, section: S.section, cut: S.cut, classes: [S.showBones, S.showOrgans, S.showMuscles, S.showVessels, S.showOrgans].map(Number) });
