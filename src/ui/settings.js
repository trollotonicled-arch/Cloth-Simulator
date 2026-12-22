// The settings model: every adjustable value, how it is shown, and how presets fill it in.
import { DEFAULTS } from '../sim/cloth.js';
import { sceneById, SCENES } from '../sim/scenes.js';
import { FABRICS, fabricById } from '../fabrics.js';
import { ENVIRONMENTS, envById } from '../render/env.js';
import { hexToHsl, hslToHex, hexToLinear } from '../math.js';

export const PHYS_KEYS = Object.keys(DEFAULTS);
export const LOOK_KEYS = ['color', 'color2', 'color3', 'print', 'printSize', 'roughness', 'anisotropy', 'specular', 'coat', 'metal', 'sheen', 'translucency',
  'opacity', 'weaveDepth', 'threadScale', 'fuzz', 'slub', 'crumple', 'hem', 'thickness', 'fray'];
export const LIGHT_KEYS = ['env', 'keyAz', 'keyEl', 'keyPower', 'keySize', 'ambient'];
export const LIQUID_KEYS = ['waterColor', 'clarity', 'ior', 'cloudy', 'scatterColor', 'foam', 'foamColor', 'caustics'];
const AIR = ['windSpeed', 'windDir', 'windLift', 'gust', 'turb', 'turbScale'];

export const S = {
  ...DEFAULTS,
  liquid: 'water', waterColor: '#9fd6e0', clarity: 1.4, ior: 1.33, cloudy: 0, scatterColor: '#ffffff', foam: 1, foamColor: '#f4f8fa', caustics: 1, waterDetail: '1',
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
export const LIQUIDS = [
  { id: 'water', name: 'Water', set: {} },
  { id: 'pool', name: 'Pool', set: { waterColor: '#3fbfd8', clarity: 0.7, caustics: 1.4 } },
  { id: 'sea', name: 'Sea', set: { waterColor: '#1d7480', clarity: 0.45, cloudy: 0.16, scatterColor: '#3c9c9a', foam: 1.8, foamRate: 11 } },
  { id: 'wine', name: 'Red wine', set: { waterColor: '#6a0c18', clarity: 0.022, cloudy: 0.3, scatterColor: '#7a0a18', foam: 0.35, foamColor: '#d9a0a4', caustics: 0.8 } },
  { id: 'ink', name: 'Ink', set: { waterColor: '#141c52', clarity: 0.012, foam: 0.15, foamColor: '#8a90c8', caustics: 0.4 } },
  { id: 'milk', name: 'Milk', set: { waterColor: '#fff4e2', clarity: 0.3, ior: 1.35, cloudy: 0.88, scatterColor: '#f7f1e6', foam: 0.5, viscosity: 3, caustics: 0 } },
  { id: 'juice', name: 'Orange juice', set: { waterColor: '#ff9d1e', clarity: 0.05, ior: 1.35, cloudy: 0.62, scatterColor: '#ff9320', foam: 0.8, foamColor: '#ffd9a0', viscosity: 2.5, caustics: 0.3 } },
  { id: 'honey', name: 'Honey', set: { waterColor: '#f0a62e', clarity: 0.055, ior: 1.49, cloudy: 0.12, scatterColor: '#d98a1c', foam: 0, viscosity: 90, wallDrag: 0.7, tension: 40, waterWeight: 1.4, caustics: 0.8 } },
  { id: 'slime', name: 'Slime', set: { waterColor: '#5cdc2a', clarity: 0.045, ior: 1.42, cloudy: 0.4, scatterColor: '#59d42c', foam: 0, viscosity: 60, wallDrag: 0.45, tension: 45, caustics: 0.5 } },
];
export function applyLiquid(id) { const l = LIQUIDS.find((x) => x.id === id) || LIQUIDS[0]; put({ ...FLUID, ...l.set, liquid: l.id }); }
const FLOW = ['waterLevel', 'seep', 'absorb', 'dryTime', 'clothDrag', 'cling', 'soak', 'waves', 'wavePeriod', 'flow', 'floorLife', 'friction'];

export function applyScene(id) {
  const c = sceneById(id);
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
}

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
  for (const k of ['color', 'color2', 'color3', 'waterColor', 'scatterColor', 'foamColor']) if (r[k] && !/^#[0-9a-f]{6}$/i.test(r[k])) delete r[k];
  if (r.scene && !SCENES.some((x) => x.id === r.scene)) delete r.scene;
  if (r.fabric && !FABRICS.some((x) => x.id === r.fabric)) delete r.fabric;
  if (r.liquid && !LIQUIDS.some((x) => x.id === r.liquid)) delete r.liquid;
  if (r.env && !ENVIRONMENTS.some((x) => x.id === r.env)) delete r.env;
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
const sl = (k, label, min, max, o = {}) => ({ t: 'slider', k, label, min, max, ...o });
const tg = (k, label, tip) => ({ t: 'toggle', k, label, tip });
const se = (k, label, opts, tip) => ({ t: 'select', k, label, opts, tip });
const co = (k, label) => ({ t: 'colour', k, label });
const bt = (label, act) => ({ t: 'button', label, act });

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
export const TOOLS = [
  { id: 'grab', key: 'G', name: 'Grab', hint: 'Drag the cloth to pull it. Drag the background to look around.', items: [sl('grabSize', 'Grip size', 0.012, 0.25, { log: true, unit: 'cm', scale: 100, dp: 1 })] },
  { id: 'knife', key: 'C', name: 'Cut', hint: 'Drag across the cloth to cut it. Right-drag or use two fingers to look around.', items: [layers] },
  { id: 'line', key: 'X', name: 'Straight cut', hint: 'Drag a line and let go to cut along it.', items: [layers] },
  { id: 'punch', key: 'H', name: 'Punch', hint: 'Click to cut a shape out of the cloth.', items: [se('shape', 'Shape', [['circle', 'Circle'], ['square', 'Square'], ['star', 'Star'], ['heart', 'Heart']]), sl('punchSize', 'Size', 0.025, 0.4, { log: true, unit: 'cm', scale: 200, dp: 0 }), layers] },
  { id: 'seal', key: 'E', name: 'Seal', hint: 'Brush along a cut to close it again. Open cuts are outlined.', items: [sl('sealSize', 'Brush', 0.01, 0.12, { log: true, unit: 'cm', scale: 200, dp: 0 }), bt('Seal every cut', 'sealAll')] },
  { id: 'pin', key: 'P', name: 'Pin', hint: 'Click the cloth to pin it in place, or click a pin to release it.', items: [sl('pinSize', 'Pin size', 0.008, 0.2, { log: true, unit: 'cm', scale: 100, dp: 1 }), bt('Release all pins', 'unpinAll')] },
  { id: 'pour', key: 'W', name: 'Pour water', hint: 'Hold to pour water. It works in every scene.', items: [se('pourFrom', 'From', [['above', 'Above'], ['hose', 'The camera']]), sl('pourSize', 'Width', 0.008, 0.05, { log: true, unit: 'cm', scale: 200, dp: 1 }), sl('pourSpeed', 'Speed', 0.3, 7, { log: true, unit: 'm/s', dp: 1 }), bt('Drain', 'drain')] },
  { id: 'blow', key: 'B', name: 'Blow', hint: 'Hold to blow air at the cloth.', items: [sl('blowPower', 'Strength', 3, 60, { log: true, unit: 'm/s', dp: 0 })] },
  { id: 'ball', key: 'T', name: 'Throw ball', hint: 'Click to throw a ball at that spot.', items: [sl('ballSize', 'Size', 0.03, 0.22, { log: true, unit: 'cm', scale: 200, dp: 0 }), sl('ballMass', 'Weight', 0.05, 30, { log: true, unit: 'kg', dp: 1 }), sl('ballSpeed', 'Speed', 1, 14, { unit: 'm/s', dp: 0 })] },
];
