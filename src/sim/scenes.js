// Scene definitions. Shared by the worker (builds the simulation) and the UI (lists them).
//
// build(person) returns { sheets, colliders, props, animate }.
//   sheets    rect / disc patches of cloth with a rest shape and a placement function
//   colliders shapes the solver sees and the renderer draws (ghost: true = draw only)
//   animate   drives pin groups 1..7 and kinematic colliders over time

import { foodScenes } from '../food/menu.js';

const { PI, sin, cos, min, max, abs, floor, sqrt, hypot, atan2 } = Math;
const axis = (x, y, z, a) => { const s = sin(a / 2); return [x * s, y * s, z * s, cos(a / 2)]; };
// Lays an upright shape down along the horizontal direction (x, z).
const turn = (x, z) => { const l = hypot(x, z); return axis(z / l, 0, -x / l, PI / 2); };
const ease = (t) => { t = min(1, max(0, t)); return t * t * (3 - 2 * t); };
const ID = [0, 0, 0, 1];

export const sphere = (r, pos, o = {}) => ({ type: 0, dims: [r, 0, 0, 0], pos, quat: ID, mat: 'porcelain', ...o });
export const box = (hx, hy, hz, r, pos, o = {}) => ({ type: 1, dims: [hx, hy, hz, r], pos, quat: ID, mat: 'plaster', ...o });
export const capsule = (r, h, pos, o = {}) => ({ type: 2, dims: [r, h, 0, 0], pos, quat: ID, mat: 'brass', ...o });
export const torus = (R, r, pos, o = {}) => ({ type: 3, dims: [R, r, 0, 0], pos, quat: ID, mat: 'brass', ...o });
export const cylinder = (r, h, k, pos, o = {}) => ({ type: 4, dims: [r, h, k, 0], pos, quat: ID, mat: 'walnut', ...o });
export const sculpt = (name, pos, scale = 1, o = {}) => ({ type: 5, dims: [0, 0, 0, 0], pos, quat: ID, sdf: name, scale, mat: 'marble', ...o });

// The block a tank stands on.
const plinth = (t, mat = 'plaster') => { const h = t.min[1] / 2, m = 0.045; return box((t.max[0] - t.min[0]) / 2 + m, h, (t.max[2] - t.min[2]) / 2 + m, 0.006, [(t.min[0] + t.max[0]) / 2, h, (t.min[2] + t.max[2]) / 2], { mat, base: true }); };

const flat = (y, cx = 0, cz = 0, yaw = 0) => (u, v, w, h) => {
  const x = u - w / 2, z = v - h / 2;
  // a whisper of asymmetry so that folds do not form in perfect symmetry
  const n = 0.004 * sin(u * 7.3 + v * 3.1) + 0.003 * sin(v * 9.7 - u * 4.3);
  return [cx + x * cos(yaw) - z * sin(yaw), y + n, cz + x * sin(yaw) + z * cos(yaw)];
};

export const SCENES = [
  {
    id: 'veil', name: 'Veiled bust', note: 'A sheer veil settles over a marble bust. Cut it to unveil the face.',
    fabric: 'chiffon', color: '#ece6da', env: 'gallery', cam: { az: 26, el: 4, dist: 1.75, target: [0, 1.12, 0] }, size: 1.55,
    build: () => ({
      sheets: [{ kind: 'rect', w: 1.55, h: 1.55, map: flat(1.62, 0, 0.03, 0.72) }],
      colliders: [sculpt('bust', [0, 0.74, 0], 1.12, { friction: 4 }), cylinder(0.17, 0.37, 0.012, [0, 0.37, 0], { mat: 'plaster' })],
    }),
  },
  {
    id: 'sphere', name: 'Sphere drape', note: 'The classic. A square sheet drops over a ball and pools on the floor.',
    fabric: 'satin', color: '#a3142b', env: 'studio', cam: { az: 32, el: 17, dist: 3.3, target: [0, 0.42, 0] }, size: 1.9,
    build: () => ({ sheets: [{ kind: 'rect', w: 1.9, h: 1.9, map: flat(1.08, 0, 0, 0.35) }], colliders: [sphere(0.42, [0, 0.46, 0], { mat: 'porcelain', friction: 4 })] }),
  },
  {
    id: 'curtain', name: 'Curtain', note: 'Gathered on brass rings with a light draught. Made for long vertical cuts.',
    fabric: 'velvet', color: '#1d4a43', env: 'window', cam: { az: 16, el: 4, dist: 3.9, target: [0, 1.22, 0] }, size: 2.7,
    wind: { speed: 0.9, dir: 78, gust: 0.7, turb: 0.5 },
    build: () => {
      const W = 2.9, H = 2.1, rings = 13, span = 2.05, top = 2.32;
      const rail = capsule(0.013, 1.25, [0, top + 0.055, 0], { quat: axis(0, 0, 1, PI / 2), ghost: true });
      const caps = [-1, 1].map((s) => sphere(0.032, [s * 1.27, top + 0.055, 0], { mat: 'brass', ghost: true }));
      const loops = Array.from({ length: rings }, (_, i) => torus(0.024, 0.0032, [(i / (rings - 1) - 0.5) * span, top + 0.043, 0], { quat: axis(0, 0, 1, PI / 2), mat: 'brass', ghost: true }));
      return {
        sheets: [{
          kind: 'rect', w: W, h: H,
          map: (u, v) => {
            const s = u / W, p = s * (rings - 1);
            const d = 0.052 * sin(p * PI * 2 + PI / 2) * (1 - 0.0 * v) - 0.052;
            return [(s - 0.5) * span, top - v, d + 0.012 * sin(v * 5 + s * 9)];
          },
          pin: (u, v) => v < 1e-4 && abs(((u / W) * (rings - 1)) - Math.round((u / W) * (rings - 1))) < 0.12 ? 0 : -1,
        }],
        colliders: [rail, ...caps, ...loops],
      };
    },
  },
  {
    id: 'frame', name: 'Cutting frame', note: 'Fabric stretched drum-tight in a frame. Cuts spring open under tension.',
    fabric: 'linen', color: '#c9bda6', env: 'studio', cam: { az: 14, el: 5, dist: 2.75, target: [0, 0.98, 0] }, size: 1.5, tool: 'cut',
    build: () => {
      const W = 1.5, H = 1.5, k = 1.012, cy = 0.98, t = 0.028;
      const bar = (hx, hy, x, y) => box(hx, hy, 0.022, 0.006, [x, y, -0.014], { mat: 'walnut', ghost: true });
      const o = (W * k) / 2 + t * 0.6;
      return {
        sheets: [{
          kind: 'rect', w: W, h: H, map: (u, v) => [(u - W / 2) * k, cy - (v - H / 2) * k, 0.012 + 0.0008 * sin(u * 11) * sin(v * 13)],
          pin: (u, v) => (u < 1e-4 || v < 1e-4 || u > W - 1e-4 || v > H - 1e-4 ? 0 : -1),
        }],
        colliders: [bar(o + t, t, 0, cy + o), bar(o + t, t, 0, cy - o), bar(t, o - t, -o, cy), bar(t, o - t, o, cy),
          box(0.03, cy * 0.5 - o * 0.5, 0.03, 0.006, [-0.55, (cy - o) / 2, -0.02], { mat: 'walnut', ghost: true }),
          box(0.03, cy * 0.5 - o * 0.5, 0.03, 0.006, [0.55, (cy - o) / 2, -0.02], { mat: 'walnut', ghost: true })],
      };
    },
  },
  {
    id: 'flag', name: 'Flag in the wind', note: 'Hoisted on a pole in a gusting breeze.',
    fabric: 'nylon', color: '#c22a1f', pattern: 'stripes', env: 'day', cam: { az: -14, el: -1, dist: 4.1, target: [0.1, 1.95, 0] }, size: 1.9,
    wind: { speed: 7.5, dir: 4, gust: 0.55, turb: 0.8 },
    build: () => {
      const W = 2.0, H = 1.25, top = 2.6, x0 = -0.95;
      return {
        sheets: [{ kind: 'rect', w: W, h: H, map: (u, v) => [x0 + 0.03 + u, top - v - u * 0.04, 0.05 * sin(u * 4) * (u / W)], pin: (u) => (u < 1e-4 ? 0 : -1) }],
        colliders: [cylinder(0.024, 1.42, 0.006, [x0, 1.42, 0], { mat: 'steel' }), sphere(0.045, [x0, 2.87, 0], { mat: 'brass' })],
      };
    },
  },
  {
    id: 'table', name: 'Round tablecloth', note: 'A circular cloth falls onto a pedestal table.',
    fabric: 'cotton', color: '#eceae4', pattern: 'gingham', env: 'window', cam: { az: 28, el: 16, dist: 3.4, target: [0, 0.5, 0] }, size: 1.7,
    build: () => ({
      sheets: [{ kind: 'disc', r: 0.92, map: (x, z) => [x, 0.98 + 0.004 * sin(x * 9 + z * 5), z] }],
      colliders: [cylinder(0.5, 0.017, 0.012, [0, 0.74, 0]), cylinder(0.04, 0.34, 0.01, [0, 0.38, 0]), cylinder(0.24, 0.014, 0.01, [0, 0.016, 0])],
    }),
  },
  {
    id: 'twist', name: 'Wringing', note: 'Two bars twist a towel into a rope and back: a stress test for self collision.',
    fabric: 'terry', color: '#3e7f8c', env: 'overcast', cam: { az: 24, el: 8, dist: 3.1, target: [0, 1.05, 0] }, size: 1.4,
    build: () => {
      const W = 1.65, H = 0.54, y = 1.12, TURN = PI * 2.6, PULL = 0.2;
      const q = axis(0, 0, 0, 0), qb = axis(1, 0, 0, PI / 2);
      const L = capsule(0.018, 0.34, [-W / 2 - 0.018, y, 0], { quat: qb, ghost: true, mat: 'steel' }), R = capsule(0.018, 0.34, [W / 2 + 0.018, y, 0], { quat: qb, ghost: true, mat: 'steel' });
      return {
        sheets: [{ kind: 'rect', w: W, h: H, map: (u, v) => [u - W / 2, y + 0.006 * sin(v * 14 + u * 5), v - H / 2], pin: (u) => (u < 1e-4 ? 1 : u > W - 1e-4 ? 2 : -1) }],
        groups: { 1: { pos: [-W / 2, y, 0], quat: q }, 2: { pos: [W / 2, y, 0], quat: q } },
        colliders: [L, R],
        animate(t, api) {
          const T = 22, p = (t % T) / T;
          const a = (p < 0.5 ? ease((p - 0.03) / 0.4) : 1 - ease((p - 0.55) / 0.38)) * TURN;
          const pull = PULL * (a / TURN) ** 2;
          const qa = axis(1, 0, 0, a), qc = axis(1, 0, 0, -a);
          api.group(1, [-W / 2 + pull, y, 0], qa); api.group(2, [W / 2 - pull, y, 0], qc);
          api.collider(0, [-W / 2 + pull - 0.018, y, 0], axis(1, 0, 0, PI / 2 + a)); api.collider(1, [W / 2 - pull + 0.018, y, 0], axis(1, 0, 0, PI / 2 - a));
        },
      };
    },
  },
  {
    id: 'layers', name: 'Falling layers', note: 'Three loose sheets land on each other over a ball and a cube.',
    fabric: 'chiffon', color: '#e08a4c', sheetHue: 0.055, env: 'sunset', cam: { az: 30, el: 20, dist: 2.7, target: [0.03, 0.22, 0] }, size: 2.3,
    build: () => ({
      sheets: [0, 1, 2].map((i) => ({ kind: 'rect', w: 1.3, h: 1.3, map: flat(0.92 + i * 0.22, (i - 1) * 0.1, (1 - i) * 0.07, 0.25 + i * 0.52) })),
      colliders: [sphere(0.25, [-0.25, 0.25, 0.08], { mat: 'porcelain' }), box(0.19, 0.19, 0.19, 0.02, [0.32, 0.19, -0.1], { quat: axis(0, 1, 0, 0.5), mat: 'plaster' })],
    }),
  },
  {
    id: 'spin', name: 'Spinning ball', note: 'Friction winds the cloth up as the ball beneath it starts to turn.',
    fabric: 'satin', color: '#27428f', env: 'studio', cam: { az: 30, el: 20, dist: 3.2, target: [0, 0.4, 0] }, size: 1.7,
    params: { friction: 0.9, floorFriction: 0.55 },
    build: () => ({
      sheets: [{ kind: 'rect', w: 1.7, h: 1.7, map: flat(1.02, 0, 0, 0.2) }],
      colliders: [sphere(0.4, [0, 0.43, 0], { mat: 'lacquer', friction: 1.6 })],
      animate(t, api) {
        const w = 1.9, t0 = 2.2, r = 1.2, p = t % 16;
        const ang = p < t0 ? 0 : p < t0 + r ? (w * (p - t0) ** 2) / (2 * r) : (w * r) / 2 + w * (min(p, 11) - t0 - r);
        api.collider(0, [0, 0.43, 0], axis(0, 1, 0, floor(t / 16) * 0 + ang));
      },
    }),
  },
  {
    id: 'skirt', name: 'Twirling skirt', note: 'A circle skirt on a rotating dress form flares and winds.',
    fabric: 'silk', color: '#c0476b', env: 'studio', cam: { az: 20, el: 5, dist: 2.9, target: [0, 0.92, 0] }, size: 1.9,
    build: () => {
      const waist = 1.2;
      return {
        sheets: [{
          kind: 'disc', r: 0.98, hole: 0.135,
          map: (x, z) => { const r = hypot(x, z), a = atan2(z, x), q = r - 0.135; return [cos(a) * (0.137 + q * 0.62) , waist - q * 0.75 + 0.02 * sin(a * 9) * q, sin(a) * (0.112 + q * 0.62)]; },
          pin: (x, z) => (hypot(x, z) < 0.1355 ? 1 : -1),
        }],
        groups: { 1: { pos: [0, 0, 0], quat: ID } },
        colliders: [sculpt('dressform', [0, 0, 0], 1, { mat: 'linen', friction: 0.4 })],
        animate(t, api) {
          // sweep back and forth with a hold in between, integrated analytically per frame
          const a = 5.2 * (1 - cos(t * 0.62)) / 0.62 * 0.62;
          const q = axis(0, 1, 0, a * 1.35);
          api.group(1, [0, 0, 0], q); api.collider(0, [0, 0, 0], q);
        },
      };
    },
  },
  {
    id: 'storm', name: 'Storm sail', note: 'A sail pinned at four corners in a gale. It will not survive.',
    fabric: 'canvas', color: '#d8cdb4', env: 'overcast', cam: { az: 26, el: 2, dist: 4.4, target: [0, 1.35, 0] }, size: 2.1,
    wind: { speed: 16, dir: 72, gust: 0.85, turb: 1.6 }, params: { tear: true, tearLimit: 0.09 },
    build: () => {
      const W = 2.1, H = 1.7, y = 2.3;
      return {
        sheets: [{ kind: 'rect', w: W, h: H, map: (u, v) => [u - W / 2, y - v, 0.02 * sin(u * 5)], pin: (u, v) => ((u < 0.05 || u > W - 0.05) && (v < 0.05 || v > H - 0.05) ? 0 : -1) }],
        colliders: [-1, 1].map((s) => cylinder(0.022, 1.25, 0.006, [s * (W / 2 + 0.02), 1.25, 0], { mat: 'steel', ghost: true })),
      };
    },
  },
  {
    id: 'impact', name: 'Ball impact', note: 'Heavy balls are thrown through a hanging sheet. Click with the ball tool for more.',
    fabric: 'cotton', color: '#d7dde0', env: 'night', cam: { az: 38, el: 8, dist: 4.2, target: [0, 1.05, 0] }, size: 1.7, tool: 'ball',
    params: { tear: true, tearLimit: 0.16 },
    build: () => {
      const W = 1.7, H = 1.7, top = 2.1;
      return {
        sheets: [{ kind: 'rect', w: W, h: H, map: (u, v) => [u - W / 2, top - v, 0.015 * sin(u * 9) * (v / H)], pin: (u, v) => (v < 1e-4 ? 0 : v > H - 1e-4 && (u < 0.05 || u > W - 0.05) ? 0 : -1) }],
        colliders: [capsule(0.013, 1.0, [0, top + 0.012, 0], { quat: axis(0, 0, 1, PI / 2), ghost: true, mat: 'steel' })],
        shots: [{ t: 1.4, r: 0.12, mass: 5, pos: [0.15, 1.1, 2.6], vel: [-0.2, 1.7, -11] }, { t: 3.4, r: 0.09, mass: 4, pos: [-0.9, 1.5, 2.6], vel: [1.4, 1.2, -13] }],
      };
    },
  },
  {
    id: 'hammock', name: 'Trampoline', note: 'Pinned at the corners, catching balls that fall into it.',
    fabric: 'jersey', color: '#e3b23c', env: 'day', cam: { az: 32, el: 14, dist: 3.8, target: [0, 0.72, 0] }, size: 1.7,
    build: () => {
      const W = 1.7, y = 1.05;
      return {
        sheets: [{ kind: 'rect', w: W, h: W, map: flat(y), pin: (u, v) => ((u < 0.045 || u > W - 0.045) && (v < 0.045 || v > W - 0.045) ? 0 : -1) }],
        colliders: [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => cylinder(0.02, y / 2, 0.006, [a * W / 2, y / 2, b * W / 2], { mat: 'steel', ghost: true })),
        shots: [{ t: 1.2, r: 0.16, mass: 1.6, pos: [0.12, 2.3, 0.05], vel: [0, 0, 0] }, { t: 2.6, r: 0.11, mass: 0.8, pos: [-0.25, 2.5, -0.15], vel: [0, 0, 0] }, { t: 4.0, r: 0.13, mass: 1, pos: [0.1, 2.6, -0.2], vel: [0, 0, 0] }],
      };
    },
  },
  {
    id: 'ring', name: 'Silk through a ring', note: 'The magician\u2019s test: a whole scarf drawn through a brass ring.',
    fabric: 'silk', color: '#6b2fa0', env: 'night', cam: { az: 24, el: 14, dist: 3.0, target: [0, 1.0, 0] }, size: 1.2,
    params: { friction: 0.12 },
    build: () => {
      const y = 1.42;
      return {
        sheets: [{ kind: 'disc', r: 0.62, map: (x, z) => [x, y + 0.045 - 0.05 * Math.exp(-(x * x + z * z) / 0.01) + 0.003 * sin(x * 13 + z * 7), z], pin: (x, z) => (hypot(x, z) < 0.03 ? 1 : -1) }],
        groups: { 1: { pos: [0, y - 0.005, 0], quat: ID } },
        colliders: [torus(0.19, 0.024, [0, y, 0], { friction: 0.5 }), cylinder(0.014, y / 2 - 0.01, 0.004, [0.214, y / 2 - 0.01, 0], { mat: 'brass', friction: 0.5 })],
        animate(t, api) {
          const T = 15, p = t % T;
          const d = p < 10 ? 1.32 * ease((p - 0.8) / 7.5) : 1.32;
          api.group(1, [0, y - 0.005 - d, 0], ID);
        },
      };
    },
  },
  {
    id: 'steps', name: 'Down the steps', note: 'Heavy cloth slumps down a flight of plaster steps.',
    fabric: 'wool', color: '#6f7f4f', env: 'overcast', cam: { az: 42, el: 16, dist: 4.0, target: [0.05, 0.45, 0] }, size: 1.8,
    params: { friction: 0.25 },
    build: () => ({
      sheets: [{ kind: 'rect', w: 2.0, h: 1.05, map: (u, v) => [u - 1.15, 1.28 - u * 0.12 + 0.004 * sin(u * 8 + v * 5), v - 0.52] }],
      colliders: [0, 1, 2, 3].map((i) => box(0.16, 0.12 * (4 - i), 0.75, 0.014, [-0.62 + i * 0.32, 0.12 * (4 - i), 0], { mat: 'plaster' })),
    }),
  },
  {
    id: 'line', name: 'Washing line', note: 'A sheet pegged at two corners, swaying outdoors.',
    fabric: 'cotton', color: '#f1f0ec', env: 'day', cam: { az: 22, el: 3, dist: 4.0, target: [0, 1.3, 0] }, size: 1.9,
    wind: { speed: 2.4, dir: 70, gust: 0.9, turb: 0.8 },
    build: () => {
      const W = 1.9, H = 1.5, y = 2.2;
      return {
        sheets: [{
          kind: 'rect', w: W, h: H, map: (u, v) => [(u - W / 2) * 0.93, y - v, 0.03 * sin(u * 6)],
          pin: (u, v) => (v < 1e-4 && [0.02, W * 0.5, W - 0.02].some((p) => abs(u - p) < 0.022) ? 0 : -1),
        }],
        colliders: [capsule(0.0035, 1.7, [0, y + 0.008, 0], { quat: axis(0, 0, 1, PI / 2), ghost: true, mat: 'steel' }),
          ...[0.02, W * 0.5, W - 0.02].map((p) => box(0.006, 0.032, 0.007, 0.003, [(p - W / 2) * 0.93, y + 0.002, 0], { ghost: true, mat: 'walnut' }))],
      };
    },
  },
  // ------------------------------------------------------------------ water
  {
    id: 'splash', name: 'Dam break', wet: true, dry: true, note: 'A wall of water collapses, slams into three columns and sloshes back.',
    fabric: 'silk', env: 'studio', cam: { az: 28, el: 17, dist: 2.05, target: [0, 0.42, 0] }, size: 1, tool: 'ball',
    params: { substeps: 7 },
    build: () => {
      const y = 0.2, t = { min: [-0.5, y, -0.19], max: [0.5, y + 0.46, 0.19], wall: 0.01 };
      return {
        sheets: [],
        colliders: [plinth(t), cylinder(0.035, 0.17, 0.004, [0.14, y + 0.17, -0.1], { mat: 'marble' }), cylinder(0.035, 0.17, 0.004, [0.14, y + 0.17, 0.1], { mat: 'marble' }), cylinder(0.035, 0.17, 0.004, [0.27, y + 0.17, 0], { mat: 'marble' })],
        water: { d: 0.0165, budget: 11000, tank: t, fill: [{ min: [-0.5, y, -0.19], max: [-0.18, y + 0.36, 0.19] }] },
      };
    },
  },
  {
    id: 'dunk', name: 'Silk in water', wet: true, note: 'A silk square drops into a glass tank, drinks its fill and drifts down.',
    fabric: 'silk', color: '#c22a1f', env: 'studio', cam: { az: 24, el: 12, dist: 1.75, target: [0, 0.39, 0] }, size: 0.5,
    params: { substeps: 8, seep: 3 }, meshScale: 0.55,
    build: () => {
      const y = 0.2, t = { min: [-0.36, y, -0.21], max: [0.36, y + 0.44, 0.21], wall: 0.01 };
      return {
        sheets: [{ kind: 'rect', w: 0.5, h: 0.36, map: flat(0.8, 0.0, 0, 0.12) }],
        colliders: [plinth(t), sphere(0.062, [-0.17, y + 0.062, 0.04], { mat: 'porcelain' }), sphere(0.042, [0.2, y + 0.042, -0.07], { mat: 'brass' })],
        water: { d: 0.0175, budget: 12000, tank: t, fill: [{ min: [-0.36, y, -0.21], max: [0.36, y + 0.245, 0.21] }] },
      };
    },
  },
  {
    id: 'sling', name: 'Water sling', wet: true, note: 'A nylon sling holds twenty litres of water. Cut it open and let it pour.',
    fabric: 'nylon', color: '#e0a526', env: 'studio', cam: { az: 28, el: 14, dist: 2.7, target: [0, 0.62, 0] }, size: 0.9, tool: 'cut',
    params: { substeps: 10 }, meshScale: 0.55,
    build: () => {
      const R = 0.42, top = 1.02, t = { min: [-0.27, 0.12, -0.27], max: [0.27, 0.42, 0.27], wall: 0.01 };
      return {
        sheets: [{ kind: 'disc', r: R * 1.12, map: (x, z) => [x / 1.12, top - 0.2 * (1 - (x * x + z * z) / (R * 1.12) ** 2), z / 1.12], pin: (x, z) => (hypot(x, z) > R * 1.12 - 1e-3 ? 0 : -1) }],
        colliders: [plinth(t), torus(R + 0.0155, 0.014, [0, top + 0.003, 0], { mat: 'steel', ghost: true }), ...[0, 1, 2].map((i) => cylinder(0.011, top / 2, 0.004, [cos(i * 2.0944 + 0.5) * (R + 0.0275), top / 2, sin(i * 2.0944 + 0.5) * (R + 0.0275)], { mat: 'steel', ghost: true }))],
        water: { d: 0.0155, budget: 9000, tank: t, fill: [{ min: [-0.17, top - 0.12, -0.17], max: [0.17, top + 0.05, 0.17], fixed: true }] },
      };
    },
  },
  {
    id: 'tank', name: 'Water tank', wet: true, note: 'A clear vinyl tank, full to the brim. Cut it and it jets; seal the cut and the pump fills it up again.',
    fabric: 'vinyl', color: '#dceef2', env: 'studio', cam: { az: 26, el: 11, dist: 2.35, target: [0, 0.43, 0] }, size: 0.8, tool: 'cut', layers: 'front',
    params: { substeps: 10, seep: 0, absorb: 0, cling: 0.12 }, meshScale: 0.55,
    build: () => {
      const y = 0.12, R = 0.19, H = 0.56, W = 2 * PI * R, at = -2.6, lo = y + 0.012, top = lo + H, t = { min: [-0.46, y, -0.46], max: [0.46, y + 0.16, 0.46], wall: 0.01 };
      const ring = (a, r, h) => [cos(a) * r, h, sin(a) * r], steel = { mat: 'steel', ghost: true };
      return {
        // one sheet rolled into a tube: clamped to the foot, the rim and a strip down the seam
        sheets: [{ kind: 'rect', w: W, h: H, map: (u, v) => ring(at + u / R, R, top - v), pin: (u, v) => (v < 1e-4 || top - v < y + 0.046 || u < 1e-4 || u > W - 1e-4 ? 0 : -1) }],
        colliders: [plinth(t), cylinder(R - 0.0045, 0.025, 0.004, [0, y + 0.025, 0], { mat: 'marble' }),
          torus(R + 0.0085, 0.005, [0, y + 0.028, 0], steel), torus(R + 0.007, 0.0085, [0, top + 0.0105, 0], steel), capsule(0.005, H / 2 - 0.01, ring(at, R + 0.0085, lo + H / 2), steel),
          ...[0, 1, 2, 3].map((i) => cylinder(0.006, (top - y) / 2 + 0.004, 0.003, ring(at + PI / 4 + (i * PI) / 2, R + 0.0215, (top + y) / 2 + 0.004), steel)),
          cylinder(0.011, 0.46, 0.003, [-0.3, 0.46 + y, -0.24], { mat: 'brass', ghost: true }), capsule(0.011, 0.192, [-0.15, 0.92 + y, -0.12], { quat: turn(0.78, 0.625), mat: 'brass', ghost: true }), cylinder(0.024, 0.03, 0.005, [0, 0.9 + y, 0], { mat: 'brass', ghost: true })],
        shots: [{ t: 0.2, r: 0.036, mass: 0.05, pos: [0.06, top + 0.05, 0.05], vel: [0, 0, 0], mat: 'lacquer' }, { t: 0.5, r: 0.028, mass: 0.03, pos: [-0.07, top + 0.05, 0.02], vel: [0, 0, 0], mat: 'porcelain' }, { t: 0.8, r: 0.022, mass: 0.35, pos: [0.02, top + 0.05, -0.08], vel: [0, 0, 0], mat: 'brass' }],
        water: { d: 0.0178, budget: 11500, tank: t, pump: true, keep: { r: R }, fill: [{ min: [-R + 0.011, y + 0.052, -R + 0.011], max: [R - 0.011, y + 0.052 + 0.485, R - 0.011], round: true }], emitters: [{ pos: [0, 0.865 + y, 0], dir: [0, -1, 0], r: 0.021, speed: 1.6, spread: 0.02 }] },
      };
    },
  },
  {
    id: 'gate', name: 'Cloth dam', wet: true, note: 'A canvas wall holds back the water. One cut and the valley floods.',
    fabric: 'canvas', color: '#b8452b', env: 'day', cam: { az: 24, el: 20, dist: 1.95, target: [0, 0.38, 0] }, size: 0.5, tool: 'cut',
    params: { substeps: 9, seep: 0 }, meshScale: 0.42,
    build: () => {
      const y = 0.2, W = 0.36, H = 0.33, x0 = -0.1, t = { min: [-0.48, y, -W / 2], max: [0.48, y + 0.4, W / 2], wall: 0.01 }, house = (x, z, r) => box(0.028, 0.03, 0.036, 0.003, [x, y + 0.03, z], { quat: axis(0, 1, 0, r), mat: 'plaster', friction: 1 });
      return {
        sheets: [{ kind: 'rect', w: W + 0.004, h: H, map: (u, v) => [x0 + 0.05 * sin((PI * u) / W) * sin((PI * min(v, H * 0.92)) / (H * 0.92)) , y + 0.0015 + H - v, u - W / 2 - 0.002], pin: (u, v) => (u < 1e-4 || u > W + 0.0039 || v > H - 1e-4 || v < 1e-4 ? 0 : -1) }],
        colliders: [plinth(t, 'marble'), house(0.16, -0.08, 0.3), house(0.24, 0.07, -0.4), house(0.36, -0.05, 0.1), capsule(0.006, W / 2, [x0, y + H + 0.0085, 0], { quat: axis(1, 0, 0, PI / 2), mat: 'steel', ghost: true })],
        water: { d: 0.0155, budget: 10000, tank: t, fill: [{ min: [-0.48, y, -W / 2], max: [x0 - 0.012, y + 0.27, W / 2] }] },
      };
    },
  },
  {
    id: 'shroud', name: 'Wet drapery', wet: true, note: 'Water runs over a veiled marble bust. The cloth soaks, darkens and clings.',
    fabric: 'silk', color: '#cfc4b0', env: 'gallery', cam: { az: 28, el: 9, dist: 2.15, target: [0, 0.78, 0] }, size: 0.95,
    params: { substeps: 9, friction: 0.6, absorb: 9, clothDrag: 0.8, cling: 0.8, dryTime: 90 }, meshScale: 0.62,
    build: () => {
      const y = 0.18, t = { min: [-0.36, y, -0.3], max: [0.36, y + 0.2, 0.3], wall: 0.01 };
      return {
        sheets: [{ kind: 'rect', w: 1.0, h: 1.0, map: flat(1.2, 0, 0.02, 0.72) }],
        colliders: [plinth(t), cylinder(0.12, 0.12, 0.01, [0, y + 0.12, 0], { mat: 'marble' }), sculpt('bust', [0, y + 0.24, 0], 0.92, { friction: 4 }),
          cylinder(0.036, 0.028, 0.006, [0, 1.378, 0.02], { mat: 'brass', ghost: true }), cylinder(0.013, 0.9, 0.004, [0, 2.29, 0.02], { mat: 'brass', ghost: true })],
        water: { d: 0.0155, budget: 9000, tank: t, pump: true, fill: [{ min: [-0.36, y, -0.3], max: [0.36, y + 0.045, 0.3], fixed: true }], emitters: [{ pos: [0, 1.345, 0.02], dir: [0, -1, 0], r: 0.03, speed: 1.3, spread: 0.02, on: [1.0, 1e9] }] },
      };
    },
  },
  {
    id: 'hose', name: 'Hose and curtain', wet: true, note: 'A jet hits a hanging sheet, bends it back and runs off. Slash it to let the jet through.',
    fabric: 'canvas', color: '#dfe6ea', env: 'day', cam: { az: 42, el: 10, dist: 2.75, target: [0.05, 0.7, -0.12] }, size: 0.85, tool: 'cut',
    params: { substeps: 9 }, meshScale: 0.55,
    build: () => {
      const y = 0.12, W = 0.7, H = 0.86, top = 1.26, t = { min: [-0.42, y, -0.86], max: [0.42, y + 0.2, 0.06], wall: 0.01 };
      return {
        sheets: [{ kind: 'rect', w: W, h: H, map: (u, v) => [(u - W / 2) * 0.94, top - v, -0.1 + 0.018 * sin(u * 26) * (1 - 0.6 * v)], pin: (u, v) => (v < 1e-4 ? 0 : -1) }],
        colliders: [plinth(t), capsule(0.009, 0.42, [0, top + 0.008, -0.1], { quat: axis(0, 0, 1, PI / 2), mat: 'brass', ghost: true }), ...[-1, 1].map((s) => cylinder(0.011, (top - 0.02) / 2, 0.004, [s * 0.46, (top - 0.02) / 2 + 0.014, -0.1], { mat: 'brass', ghost: true })),
          cylinder(0.026, 0.055, 0.004, [0, 0.63, 0.645], { quat: axis(1, 0, 0, -0.85), mat: 'brass', ghost: true }), cylinder(0.012, 0.295, 0.004, [0, 0.295, 0.665], { mat: 'brass', ghost: true })],
        water: { d: 0.0155, budget: 9000, tank: t, pump: true, reach: 1.2, fill: [{ min: [-0.42, y, -0.86], max: [0.42, y + 0.06, 0.06], fixed: true }], emitters: [{ pos: [0, 0.668, 0.6], dir: [0, 0.66, -0.75], r: 0.022, speed: 3.5, spread: 0.04, on: [0.5, 1e9] }] },
      };
    },
  },
  {
    id: 'raft', name: 'Wave tank', wet: true, note: 'A canvas raft and three balls ride waves that rock back and forth.',
    fabric: 'canvas', color: '#e2b13c', env: 'sunset', cam: { az: 28, el: 17, dist: 2.0, target: [0, 0.38, 0] }, size: 0.4, tool: 'ball',
    params: { substeps: 7, waves: 1.7, wavePeriod: 1.15, absorb: 0.6 }, meshScale: 0.4,
    build: () => {
      const y = 0.2, t = { min: [-0.48, y, -0.19], max: [0.48, y + 0.44, 0.19], wall: 0.01 };
      return {
        sheets: [{ kind: 'rect', w: 0.36, h: 0.26, map: flat(0.47, -0.02, 0, 0.1) }],
        colliders: [plinth(t, 'marble')],
        shots: [{ t: 0.3, r: 0.045, mass: 0.13, pos: [-0.32, 0.55, 0.06], vel: [0, 0, 0], mat: 'lacquer' }, { t: 0.4, r: 0.036, mass: 0.07, pos: [0.32, 0.55, -0.05], vel: [0, 0, 0], mat: 'porcelain' }, { t: 0.5, r: 0.03, mass: 0.6, pos: [0.38, 0.6, 0.09], vel: [0, 0, 0], mat: 'brass' }],
        water: { d: 0.0165, budget: 13000, tank: t, fill: [{ min: [-0.48, y, -0.19], max: [0.48, y + 0.16, 0.19] }] },
      };
    },
  },
  {
    id: 'fountain', name: 'Fountain', wet: true, dry: true, note: 'Three jets climb out of a pool and fall back into it. Water only.',
    fabric: 'silk', env: 'day', cam: { az: 30, el: 14, dist: 2.3, target: [0, 0.52, 0] }, size: 1, tool: 'ball',
    params: { substeps: 7 },
    build: () => {
      const y = 0.16, t = { min: [-0.44, y, -0.3], max: [0.44, y + 0.22, 0.3], wall: 0.01 }, jet = (x, z, v, dx = 0, dz = 0) => ({ pos: [x, y + 0.16, z], dir: [dx, sqrt(1 - dx * dx - dz * dz), dz], r: 0.02, speed: v, spread: 0.02 });
      const pipe = (x, z) => cylinder(0.02, 0.078, 0.004, [x, y + 0.078, z], { mat: 'brass', ghost: true });
      return {
        sheets: [],
        colliders: [plinth(t), pipe(0, 0), pipe(-0.3, 0), pipe(0.3, 0)],
        water: { d: 0.0155, budget: 12000, tank: t, pump: true, fill: [{ min: [-0.44, y, -0.3], max: [0.44, y + 0.1, 0.3] }], emitters: [jet(0, 0, 3.0, 0.02, 0.05), jet(-0.3, 0, 2.5, 0.24), jet(0.3, 0, 2.5, -0.24)] },
      };
    },
  },
  {
    id: 'spill', name: 'Red wine spill', wet: true, note: 'Wine runs across a white tablecloth. The stain creeps outward through the threads.',
    fabric: 'linen', color: '#efe9dd', env: 'window', cam: { az: 24, el: 24, dist: 2.25, target: [0, 0.62, 0] }, size: 1.2, liquid: 'wine',
    params: { substeps: 8, absorb: 6, seep: 1.2, dryTime: 400, friction: 0.6 }, meshScale: 0.7,
    build: () => ({
      sheets: [{ kind: 'disc', r: 0.62, map: (x, z) => [x, 0.78 + 0.004 * sin(x * 9 + z * 5), z] }],
      colliders: [cylinder(0.36, 0.015, 0.01, [0, 0.72, 0]), cylinder(0.035, 0.34, 0.01, [0, 0.37, 0]), cylinder(0.2, 0.014, 0.01, [0, 0.016, 0])],
      water: { d: 0.0135, budget: 2600, reach: 1.4, emitters: [{ pos: [0.02, 1.06, 0.0], dir: [0.25, -0.968, 0.06], r: 0.013, speed: 0.9, spread: 0.05, on: [1.5, 5.2] }] },
    }),
  },
  // ------------------------------------------------------------- people
  // person: who stands in the scene; `set` fills in the settings of the Body tab.
  {
    id: 'living', name: 'Living person', dry: true, note: 'Heart, lungs, nerves, muscles and body heat work together. Push, pinch or startle the person and watch the monitor.',
    fabric: 'jersey', env: 'gallery', cam: { az: 20, el: 4, dist: 3.5, target: [0, 0.95, 0] }, size: 1, tool: 'push',
    person: { activity: 'stand' }, set: { bodySex: 'm', skinTone: 0.14, hairColor: '#2a1b12', eyeColor: '#4a6b82', wearColor: '#26303c' },
    build: () => ({ sheets: [], colliders: [] }),
  },
  {
    id: 'treadmill', name: 'Treadmill run', dry: true, note: 'Pulse, breath, blood pressure and sweat climb with the pace. Change it under Body.',
    fabric: 'jersey', env: 'studio', cam: { az: 58, el: 6, dist: 3.9, target: [0, 1.0, 0] }, size: 1, tool: 'grab',
    person: { activity: 'walk', surface: 0.16 }, set: { bodySex: 'f', skinTone: 0.42, hairColor: '#1d120c', eyeColor: '#4b3320', wearColor: '#a8324a', bodyPace: 9.5 },
    build: () => {
      const slats = Array.from({ length: 9 }, (_, i) => box(0.26, 0.0012, 0.006, 0.001, [0, 0.1606, 0], { mat: 'plaster', ghost: true, slat: { at: (i / 9) * 1.62, span: 1.62, z: 0 } })), post = (x) => cylinder(0.022, 0.56, 0.006, [x, 0.72, 0.98], { mat: 'steel', ghost: true });
      return { sheets: [], colliders: [box(0.27, 0.08, 0.84, 0.02, [0, 0.08, 0], { mat: 'linen', belt: true }), ...[-1, 1].map((s) => box(0.045, 0.07, 0.95, 0.02, [s * 0.32, 0.07, 0], { mat: 'steel' })), box(0.36, 0.09, 0.12, 0.03, [0, 0.09, 0.93], { mat: 'steel' }), post(-0.33), post(0.33), box(0.36, 0.09, 0.02, 0.012, [0, 1.3, 0.98], { mat: 'linen', ghost: true, quat: axis(1, 0, 0, -0.5) }), ...slats] };
    },
  },
  {
    id: 'workout', name: 'Workout', dry: true, note: 'Jumping jacks until the muscles tire. The body rests, recovers and starts again.',
    fabric: 'jersey', env: 'day', cam: { az: 24, el: 5, dist: 4.1, target: [0, 1.0, 0] }, size: 1, tool: 'grab',
    person: { activity: 'jacks' }, set: { bodySex: 'm', skinTone: 0.8, hairColor: '#0e0b0a', eyeColor: '#3a2416', wearColor: '#2f5d50' },
    build: () => ({ sheets: [], colliders: [] }),
  },
  {
    id: 'explorer', name: 'Anatomy explorer', dry: true, note: 'Drag the Layers slider from skin to skeleton. Click a structure with the Inspect tool to learn what it does.',
    fabric: 'jersey', env: 'studio', cam: { az: 16, el: 3, dist: 3.4, target: [0, 0.95, 0] }, size: 1, tool: 'inspect',
    person: { activity: 'stand' }, set: { bodySex: 'm', skinTone: 0.14, hairColor: '#2a1b12', eyeColor: '#4a6b82', wearColor: '#26303c', peel: 1 },
    build: () => ({ sheets: [], colliders: [] }),
  },
  {
    id: 'heart', name: 'Heart and lungs', dry: true, note: 'The chest at work: every beat and breath comes from the living model. Startle the person to make the heart race.',
    fabric: 'jersey', env: 'gallery', cam: { az: 12, el: 3, dist: 1.05, target: [0, 1.25, 0.03] }, size: 1, tool: 'inspect',
    person: { activity: 'stand' }, set: { bodySex: 'm', skinTone: 0.14, hairColor: '#2a1b12', eyeColor: '#4a6b82', wearColor: '#26303c', peel: 3, showBones: false },
    build: () => ({ sheets: [], colliders: [] }),
  },
  {
    id: 'xray', name: 'X-ray run', dry: true, note: 'The skeleton in motion, seen through the body. Switch to the lens under Body to look inside only where you point.',
    fabric: 'jersey', env: 'studio', cam: { az: 72, el: 3, dist: 3.6, target: [0, 0.95, 0] }, size: 1, tool: 'grab',
    person: { activity: 'walk' }, set: { bodySex: 'm', skinTone: 0.14, hairColor: '#2a1b12', eyeColor: '#4a6b82', wearColor: '#26303c', bodyPace: 9, xray: '1' },
    build: () => ({ sheets: [], colliders: [] }),
  },
  {
    id: 'scan', name: 'Body scan', dry: true, note: 'A slice through the whole body, as in a scanner. Move it with the slider, click a part to name it, and change the direction under Body.',
    fabric: 'jersey', env: 'void', cam: { az: 22, el: 12, dist: 3.5, target: [0, 0.92, 0] }, size: 1, tool: 'inspect',
    person: { activity: 'stand', frozen: true }, set: { bodySex: 'f', skinTone: 0.14, hairColor: '#2a1b12', eyeColor: '#4a6b82', wearColor: '#26303c', section: 'coronal', cut: 0.5 },
    build: () => ({ sheets: [], colliders: [] }),
  },
  {
    id: 'blanket', name: 'Asleep under a blanket', note: 'Slow heart, slow breath, slow brain waves. The blanket rises and falls with the chest and keeps the body warm.',
    fabric: 'wool', color: '#8a5a44', env: 'window', cam: { az: -46, el: 27, dist: 3.2, target: [0.05, 0.5, 0.02] }, size: 1.5, tool: 'grab',
    person: { activity: 'sleep', surface: 0.42 }, set: { bodySex: 'f', skinTone: 0.2, hairColor: '#5a3a22', eyeColor: '#4d6b4a', wearColor: '#6f7f92', airTemp: 19 }, params: { friction: 0.8 },
    build: () => ({
      sheets: [{ kind: 'rect', w: 1.5, h: 1.62, map: flat(0.86, 0, 0.36) }],
      colliders: [box(0.56, 0.12, 1.08, 0.05, [0, 0.30, 0], { mat: 'linen', soft: 0.35, friction: 2 }), box(0.6, 0.09, 1.12, 0.01, [0, 0.09, 0], { mat: 'walnut' }), box(0.33, 0.05, 0.2, 0.045, [0, 0.462, -0.80], { mat: 'linen', soft: 0.2, friction: 2 })],
    }),
  },
  {
    id: 'cape', name: 'Cape in the wind', note: 'A cape hangs from the shoulders and moves with the body. Cut it, or make the person run.',
    fabric: 'satin', color: '#9c1626', env: 'sunset', cam: { az: 128, el: 4, dist: 3.9, target: [0, 0.98, -0.2] }, size: 1.3, tool: 'knife', wind: { speed: 2.6, dir: 90, gust: 0.7, turb: 0.6 },
    person: { activity: 'stand', follow: { 1: 'chest' } }, set: { bodySex: 'm', skinTone: 0.3, hairColor: '#17100c', eyeColor: '#4b3320', wearColor: '#20242c' },
    build: (person) => {
      const W = 1.35, H = 1.3, n = 33, A = (i) => PI * (0.30 + (1.4 * i) / (n - 1)), ring = person ? person.collar(Array.from({ length: n }, (_, i) => A(i))) : Array.from({ length: n }, (_, i) => [sin(A(i)) * 0.09, 1.5, cos(A(i)) * 0.09]);
      const top = (u) => { const x = min((u / W) * (n - 1), n - 1.0001), i = floor(x), f = x - i; return [0, 1, 2].map((k) => ring[i][k] * (1 - f) + ring[i + 1][k] * f); };
      return { sheets: [{ kind: 'rect', w: W, h: H, pin: (u, v) => (v < 1e-4 ? 1 : -1), map: (u, v) => { const p = top(u), a = A((u / W) * (n - 1)), out = min(v * 0.85, 0.27); return [p[0] + sin(a) * out, p[1] + 0.004 - (v < 0.32 ? v * 0.5 : 0.16 + (v - 0.32) * 0.97), p[2] + cos(a) * out]; } }], groups: { 1: { pos: [0, 0, 0], quat: ID } }, colliders: [] };
    },
  },
  {
    id: 'landing', name: 'Soft landing', dry: true, note: 'A limp body drops onto a thick mat, comes round and gets back up. Use Go limp under Body to do it again.',
    fabric: 'jersey', env: 'day', cam: { az: 34, el: 13, dist: 4.6, target: [0, 0.8, 0] }, size: 1, tool: 'grab',
    person: { activity: 'stand', surface: 0.3, drop: { y: 1.75, tilt: -1.25, turn: 0.35, wake: 2.4 } }, set: { bodySex: 'm', skinTone: 0.6, hairColor: '#120d0a', eyeColor: '#3a2416', wearColor: '#7a5a1e' },
    build: () => ({ sheets: [], colliders: [box(1.35, 0.15, 1.35, 0.05, [0, 0.15, 0], { mat: 'linen', soft: 0.12 })] }),
  },
  {
    id: 'dodge', name: 'Ball game', dry: true, note: 'Light balls bounce off the body. The person flinches, looks and keeps their balance. Throw more yourself.',
    fabric: 'jersey', env: 'day', cam: { az: 28, el: 6, dist: 4.0, target: [0, 0.95, 0] }, size: 1, tool: 'ball',
    person: { activity: 'stand' }, set: { bodySex: 'f', skinTone: 0.12, hairColor: '#8a5a2c', eyeColor: '#5b7f95', wearColor: '#3a5f8a' }, ball: { ballSize: 0.105, ballMass: 0.4, ballSpeed: 6 },
    build: () => ({ sheets: [], colliders: [], shots: [[1.2, 0.2, 1.25], [2.6, -0.5, 1.0], [4.2, 0.6, 1.3], [5.8, 0.0, 0.7]].map(([t, x, y], i) => ({ t, r: 0.105, mass: 0.4, pos: [x * 2, 1.3, 2.4], vel: [-x * 2 / 0.48, (y - 1.3) / 0.48 + 4.9 * 0.48, -5], mat: ['lacquer', 'brass', 'porcelain', 'steel'][i] })) }),
  },
  // ---------------------------------------------------------------- kitchen
  ...foodScenes({ box, capsule, cylinder }),
];

export const sceneById = (id) => SCENES.find((s) => s.id === id) || SCENES[0];
