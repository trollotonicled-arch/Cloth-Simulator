// The kitchen scenes. Built from the same colliders, water and cloth as every other scene, plus a `kitchen` entry that
// says which foods, liquids and appliances stand ready. The counter is the floor.
import { axis, qmul } from '../body/quat.js';

const { PI, cos, sin, sqrt, random } = Math, ID = [0, 0, 0, 1];
const DARK = [0.022, 0.022, 0.024], RED = [0.33, 0.018, 0.014], CREAM = [0.62, 0.55, 0.42], OVEN = [0.035, 0.036, 0.042];
const LIE = axis(0, 0, 1, PI / 2), SIDE = axis(1, 0, 0, PI / 2);
const vessel = (id, pos, o = {}) => ({ type: 6, dims: [0, 0, 0, 0], vessel: id, pos, quat: ID, mat: 'glass', friction: 0.4, ...o });
const ware = (id, pos, mat, o = {}) => vessel(id, pos, { mat, dish: true, friction: 0.45, ...o });
const put = (food, x, y, z, o = {}) => ({ food, at: [x, y, z], ...o });

export function foodScenes({ box, capsule, cylinder }) {
  // Tools that wait out of sight until they are used.
  const tools = () => [
    cylinder(0.034, 0.045, 0.006, [0, -9, 0], { mat: 'walnut', mallet: true, friction: 0.5 }), cylinder(0.011, 0.11, 0.004, [0, -9, 0], { mat: 'walnut', handle: [0.13, 0.012, 0], quat: LIE, ghost: true }),
    { type: 8, dims: [0, 0, 0, 0], shape: 'knife', knife: true, ghost: true, pos: [0, -9, 0], quat: ID, mat: 'steel', kitchen: true },
  ];
  const fork = () => ({ type: 8, dims: [0, 0, 0, 0], shape: 'fork', fork: true, ghost: true, pos: [0, -9, 0], quat: ID, mat: 'steel', kitchen: true });
  const board = (x = 0, z = 0, w = 0.19, d = 0.125) => box(w, 0.011, d, 0.006, [x, 0.011, z], { mat: 'board', friction: 0.6, kitchen: true });
  const mixer = (x, z, tint = RED) => {      // the jar has to be the first vessel of the scene
    const y = 0.112, part = (c, o) => ({ ...c, ghost: true, on: 0, ...o }), at = (a, b, c) => [x + a, y + b, z + c];
    return [
      vessel('jar', [x, y, z], { label: 'Blender' }),
      box(0.068, 0.048, 0.068, 0.016, [x, 0.050, z], { mat: 'enamel', tint }), cylinder(0.054, 0.0065, 0.002, [x, 0.1045, z], { mat: 'steel' }), cylinder(0.017, 0.006, 0.002, [x, 0.052, z + 0.071], { mat: 'steel', quat: SIDE, ghost: true }), box(0.0016, 0.0125, 0.0035, 0.001, [x, 0.052, z + 0.079], { mat: 'enamel', tint: DARK, ghost: true }),
      { ...cylinder(0.064, 0.007, 0.003, at(0, 0.233, 0), { mat: 'enamel', tint: DARK }), on: 0, lid: true }, part(cylinder(0.02, 0.007, 0.003, at(0, 0.246, 0), { mat: 'enamel', tint: DARK }), { lid: true }),
      part(cylinder(0.008, 0.009, 0.002, at(0, 0.0165, 0), { mat: 'steel' })),
      ...[0, 1, 2, 3].map((i) => part(box(0.0135, 0.0006, 0.0042, 0.0004, at(cos((i * PI) / 2) * 0.017, 0.0255 + (i % 2) * 0.0035, -sin((i * PI) / 2) * 0.017), { mat: 'steel' }), { blade: (i * PI) / 2, quat: axis(0, 0, 1, i % 2 ? -0.22 : 0.42), off0: [0.017, 0.0255 + (i % 2) * 0.0035, 0] })),
      part(box(0.005, 0.062, 0.0095, 0.004, at(-0.094, 0.135, 0), { mat: 'enamel', tint: DARK })), part(box(0.018, 0.005, 0.0095, 0.004, at(-0.078, 0.193, 0), { mat: 'enamel', tint: DARK })), part(box(0.018, 0.005, 0.0095, 0.004, at(-0.076, 0.077, 0), { mat: 'enamel', tint: DARK })),
    ];
  };
  const J = [-0.1, 0], spin = { vessel: 0, y: 0.026, r: 0.036 };
  // span: how far the things on the counter reach to the left and right, in half picture heights.
  const cam = (o) => ({ az: 14, el: 19, dist: 0.88, target: [0.03, 0.155, 0], span: [-0.78, 0.7], ...o });
  const S = (id, name, note, o) => ({ id, name, note, food: true, wet: true, dry: true, fabric: 'silk', env: 'kitchen', size: 0.4, tool: 'grab', ...o, params: { substeps: 8, floorLife: 40, viscosity: 1.2, ...o.params } });
  const blend = (id, name, note, liquid, to, foods, o = {}) => S(id, name, note, {
    cam: cam(), tool: 'food', liquid, blender: true, ...o,
    build: () => ({ sheets: [], colliders: [...mixer(...J, o.tint), vessel(o.glass || 'highball', [0.1, 0, 0.05], { label: 'Glass' }), vessel(o.glass2 || o.glass || 'highball', [0.21, 0, -0.03], { label: 'Second glass' }), ...tools()], water: { d: 0.006, budget: 12000, mix: 1 },
      kitchen: { blender: { ...spin }, fill: to ? [{ vessel: 0, liquid, to }] : undefined, serve: foods.map((q) => (Array.isArray(q) ? q : [q])) } }),
  });

  // An open-fronted worktop oven. Its elements glow while it is on.
  const oven = (x, z) => {
    const w = 0.165, h = 0.125, d = 0.15, y = 0.03, o = { mat: 'enamel', tint: OVEN, ghost: true, kitchen: true }, shell = { mat: 'steel', ghost: true, kitchen: true }, bar = (c) => ({ ...c, ghost: true });
    return [box(w + 0.02, 0.008, d + 0.01, 0.002, [x, y - 0.008, z], o), box(w + 0.02, 0.008, d + 0.01, 0.002, [x, y + 2 * h + 0.008, z], o), box(0.008, h, d + 0.01, 0.002, [x - w - 0.012, y + h, z], o), box(0.008, h, d + 0.01, 0.002, [x + w + 0.012, y + h, z], o), box(w + 0.02, h + 0.01, 0.006, 0.002, [x, y + h, z - d - 0.012], o),
      box(w + 0.063, 0.005, d + 0.022, 0.003, [x + 0.031, y + 2 * h + 0.021, z], shell), box(0.005, h + 0.0197, d + 0.02, 0.003, [x - w - 0.026, y + h - 0.0043, z], shell), box(0.036, h + 0.0197, d + 0.02, 0.003, [x + w + 0.057, y + h - 0.0043, z], shell), ...[0.17, 0.10].map((v) => cylinder(0.017, 0.008, 0.003, [x + w + 0.057, y + v, z + d + 0.027], { mat: 'enamel', tint: DARK, quat: SIDE, ghost: true })),
      ...[-0.105, 0.105].flatMap((q) => [0.232, 0.012].map((v) => bar(capsule(0.0032, w * 0.9, [x + q * 0 + 0, y + v, z + q], { mat: 'glow', tint: [0.02, 0.018, 0.017], quat: LIE, element: true })))),
      ...Array.from({ length: 13 }, (_, i) => bar(capsule(0.0013, d - 0.004, [x + (i - 6) * 0.025, y + 0.033, z], { mat: 'steel', quat: SIDE }))), ...[-1, 1].map((s) => bar(capsule(0.002, w - 0.002, [x, y + 0.0315, z + s * (d - 0.012)], { mat: 'steel', quat: LIE })))];
  };
  const bakery = (def, o = {}) => () => ({ sheets: [], colliders: [ware('tin', [-0.15, 0, 0.19], 'steel', { label: 'Cake tin' }), ware('plate', [0.22, 0, 0.14], 'porcelain'), ...(o.oven === false ? [] : oven(-0.15, -0.16)), ...tools()], water: { d: 0.006, budget: 7000, mix: 1 }, kitchen: { oven: { vessel: 0, plate: [0.22, 0.0066, 0.14], rack: [-0.15, 0.0655, -0.16], ...def }, ...o.kitchen } });

  const slices = (food, at, n, x0, gap, o = {}) => Array.from({ length: n }, (_, i) => ({ food, at: [at[0] + (o.out || 0) * i, at[1], at[2]], quat: o.quat, cut: [[[1, 0, 0], x0 + gap * (i + 1)], [[-1, 0, 0], -(x0 + gap * i)]] }));

  return [
    blend('smoothie', 'Berry smoothie', 'Strawberries, blueberries, banana, ice and milk. Turn the blender on, then pour yourself a glass.', 'milk', 0.3, [['strawberry', 'whole', 3], ['bananapeeled', 'chunks'], ['blueberry', 'whole', 4], ['raspberry', 'whole', 2], ['icecube', 'whole', 3]]),
    blend('greendrink', 'Green smoothie', 'Kiwi, apple, cucumber and avocado in coconut water. Watch the colour come together.', 'coconutwater', 0.3, [['kiwi', 'chunks'], ['greenapple', 'chunks'], ['cucumber', 'chunks'], ['avocado', 'halves'], ['icecube', 'whole', 2]], { tint: [0.10, 0.22, 0.10] }),
    blend('milkshake', 'Chocolate milkshake', 'Ice cream, chocolate, biscuits and milk. The chocolate takes the longest.', 'milk', 0.28, [['icecream', 'whole', 2], ['chocolate', 'chunks'], ['cookie', 'chunks']], { tint: CREAM, glass: 'smoothie' }),
    blend('blendbar', 'Empty blender', 'Everything is clean. Choose any food and any liquid in the Food tab and see what comes out.', 'water', 0, [], { tint: [0.03, 0.09, 0.20], glass: 'tumbler', glass2: 'smoothie' }),
    S('drinks', 'Pour and mix', 'Five glasses and every liquid from cola to olive oil. Pour them into each other: they mix, froth, sink or float.', {
      cam: cam({ span: [-1.06, 1.08], dist: 0.72, el: 14, target: [0.015, 0.09, 0] }), tool: 'pour', liquid: 'cola',
      build: () => ({ sheets: [], colliders: [vessel('highball', [-0.21, 0, 0.02], { label: 'Tall glass' }), vessel('tumbler', [-0.1, 0, 0.05], { label: 'Tumbler' }), vessel('wineglass', [0.01, 0, -0.03], { label: 'Wine glass' }), vessel('cocktail', [0.13, 0, 0.02], { label: 'Cocktail glass' }), vessel('smoothie', [0.24, 0, -0.03], { label: 'Milkshake glass' }), ...tools()], water: { d: 0.0055, budget: 12000, mix: 1 },
        kitchen: { fill: [{ vessel: 0, liquid: 'cola', to: 0.6 }, { vessel: 2, liquid: 'wine', from: 0, to: 0.5 }, { vessel: 3, liquid: 'juice', to: 0.35 }], pieces: [put('icecube', -0.213, 0.13, 0.02), put('icecube', -0.206, 0.165, 0.022), put('olive', 0.13, 0.17, 0.02)] } }),
    }),
    S('board', 'Chopping board', 'Vegetables ready to slice. Drag a line across them; the Slice tool can make up to twelve cuts at once.', {
      cam: cam({ span: [-0.87, 0.82], dist: 0.62, el: 34, target: [0, 0.035, 0] }), tool: 'slice', liquid: 'water',
      build: () => ({ sheets: [], colliders: [board(0, 0, 0.21, 0.135), ...tools()], water: { d: 0.004, budget: 9000, mix: 1 }, kitchen: { pieces: [put('tomato', -0.12, 0.057, -0.04), put('cucumber', 0.045, 0.044, 0.02, { turn: 0.12 }), put('carrot', 0.02, 0.042, 0.075, { turn: -0.08 }), put('onion', 0.03, 0.058, -0.075), put('pepper', 0.125, 0.07, -0.06), put('lemon', -0.135, 0.055, 0.055, { quat: axis(0, 0, 1, 1.45) }), put('mushroom', -0.06, 0.045, 0.045), put('radish', -0.045, 0.04, -0.09)] } }),
    }),
    S('fruitcut', 'Fruit to cut open', 'Every fruit is solid right through: seeds, segments, stones and all. Cut anywhere and at any angle.', {
      cam: cam({ span: [-0.95, 0.87], dist: 0.80, el: 27, target: [-0.03, 0.065, 0] }), tool: 'slice', liquid: 'water',
      build: () => ({ sheets: [], colliders: [board(0, 0, 0.24, 0.15), ...tools()], water: { d: 0.0045, budget: 10000, mix: 1 }, kitchen: { pieces: [put('watermelon', -0.105, 0.132, -0.035), put('orange', 0.06, 0.06, -0.085), put('kiwi', 0.03, 0.05, 0.075), put('dragonfruit', -0.315, 0.05, 0.06, { turn: 0.5 }), put('papaya', 0.045, 0.07, -0.005, { turn: 0.1 }), put('pomegranate', 0.155, 0.075, -0.09), put('fig', 0.1, 0.05, 0.095), put('strawberry', -0.035, 0.045, 0.105), put('strawberry', -0.08, 0.045, 0.115)] } }),
    }),
    S('loaf', 'Bread and cheese', 'A loaf, a baguette and three cheeses. Bread crumbles, brie gives, cheddar cracks.', {
      cam: cam({ span: [-0.92, 0.92], dist: 0.72, el: 27, target: [0, 0.04, 0.01] }), tool: 'slice', liquid: 'water',
      build: () => ({ sheets: [], colliders: [board(0, 0, 0.24, 0.15), ...tools()], water: { d: 0.005, budget: 5000, mix: 1 }, kitchen: { pieces: [put('bread', -0.11, 0.068, -0.05, { turn: 0.15 }), put('baguette', 0.02, 0.055, 0.105, { turn: -0.05 }), put('swiss', 0.09, 0.05, 0.02, { turn: 0.4 }), put('cheddar', 0.155, 0.047, -0.08, { turn: -0.3 }), put('brie', 0.045, 0.041, -0.095), put('cherrytomato', -0.02, 0.045, 0.045), put('cherrytomato', 0.012, 0.045, 0.055), put('butter', 0.18, 0.045, 0.06, { turn: 0.9 })] } }),
    }),
    S('smash', 'Watermelon and mallet', 'Pick a force and bring the mallet down. Melons burst, nuts crack, tomatoes squirt.', {
      cam: cam({ span: [-0.79, 0.75], dist: 0.80, el: 22, target: [0, 0.095, 0] }), tool: 'smash', liquid: 'water',
      build: () => ({ sheets: [], colliders: [board(0, 0, 0.23, 0.15), ...tools()], water: { d: 0.0055, budget: 12000, mix: 1 }, kitchen: { pieces: [put('watermelon', 0, 0.133, -0.03), put('tomato', -0.16, 0.06, 0.07), put('orange', 0.16, 0.06, 0.07), put('walnut', -0.06, 0.042, 0.11), put('hazelnut', -0.02, 0.035, 0.12), put('grape', 0.035, 0.036, 0.115), put('redgrape', 0.06, 0.036, 0.105), put('strawberry', 0.09, 0.045, 0.12)] } }),
    }),
    S('eggs', 'Break some eggs', 'Six eggs, a bowl and gravity. Tap one with the mallet, slice it, or drop it in.', {
      cam: cam({ span: [-0.92, 0.8], dist: 0.70, el: 32, target: [0, 0.045, 0] }), tool: 'grab', liquid: 'water',
      build: () => ({ sheets: [], colliders: [vessel('bowl', [0.09, 0, -0.02], { label: 'Glass bowl' }), board(-0.14, 0.02, 0.095, 0.12), ...tools()], water: { d: 0.0042, budget: 9000, mix: 1 }, kitchen: { pieces: [0, 1, 2, 3, 4].map((i) => put('egg', -0.185 + (i % 2) * 0.075, 0.049, -0.055 + ((i / 2) | 0) * 0.07 + (i % 2) * 0.02, { quat: axis(cos(i * 2), 0, sin(i * 2), PI / 2) })).concat([put('egg', 0.09, 0.2, -0.02, { quat: axis(1, 0, 0, 1.2), vel: [0, -1.6, 0] })]) } }),
    }),
    S('bake', 'Bake a cake', 'Set the recipe and the oven in the Food tab. Heat, moisture and bubbles decide whether it rises, sinks, browns or burns.', { cam: cam({ span: [-1, 0.96], az: 10, el: 21, dist: 1.12, target: [0.0, 0.10, 0.0] }), set: { keyAz: 24, keyEl: 30 }, tool: 'grab', liquid: 'batter', oven: true, build: bakery({}) }),
    S('cakecut', 'Cut the cake', 'A strawberry sponge fresh from the oven. Slice it, lift a piece out, and mind the crumbs.', {
      cam: cam({ span: [-0.66, 0.66], az: 12, el: 27, dist: 0.62, target: [0.21, 0.035, 0.12] }), tool: 'slice', liquid: 'batter', oven: true,
      build: bakery({ baked: true, minutes: 42, served: true, icing: 'strawberry' }, { oven: false, kitchen: { pieces: Array.from({ length: 9 }, (_, i) => { const a = i * 0.785, r = i < 8 ? 0.066 : 0; return put('strawberry', 0.22 + cos(a) * r, 0.076, 0.14 + sin(a) * r, { quat: qmul(axis(0, 1, 0, -a - PI / 2), SIDE), cut: [[[0, 0, 1], 0]] }); }) } }),
    }),
    S('spaghetti', 'Twirl spaghetti', 'Sixty cooked strands with tomato sauce. Hold the fork in the pile to wind it up, let go to lift.', {
      cam: cam({ span: [-0.79, 0.79], az: 16, el: 30, dist: 0.46, target: [0, 0.04, 0] }), tool: 'twirl', liquid: 'tomatosauce', pasta: true,
      build: () => ({ sheets: [], colliders: [ware('pastabowl', [0, 0, 0], 'porcelain', { label: 'Pasta bowl' }), fork(), ...tools()], water: { d: 0.0048, budget: 6000, mix: 1 }, kitchen: { pasta: { form: 'nest', count: 60, at: [0, 0.022, 0], r: 0.066, coat: 'tomatosauce' }, pieces: [put('cherrytomato', 0.035, 0.12, 0.02), put('cherrytomato', -0.03, 0.125, -0.02), put('olive', 0.01, 0.13, 0.03)] } }),
    }),
    S('snap', 'Snap dry spaghetti', 'Raw spaghetti is glass-hard. Bend it with the Grab tool and it breaks, usually into three.', {
      cam: cam({ span: [-0.8, 0.8], az: 12, el: 30, dist: 0.66, target: [0, 0.02, 0] }), tool: 'grab', liquid: 'water', pasta: true,
      build: () => ({ sheets: [], colliders: [board(0, 0, 0.19, 0.12), ...tools()], water: { d: 0.006, budget: 2000, mix: 1 }, kitchen: { pasta: { form: 'dry', count: 70, at: [0, 0.0225, 0], fork: false } } }),
    }),
    S('boil', 'Cook spaghetti', 'Straight into boiling water. It softens from the bottom, sinks and curls. Nine minutes pass in a few seconds.', {
      cam: cam({ span: [-0.5, 0.5], az: 16, el: 38, dist: 0.74, target: [0, 0.1, 0] }), tool: 'grab', liquid: 'hotwater', pasta: true,
      build: () => ({ sheets: [], colliders: [ware('pot', [0, 0.012, 0], 'steel', { label: 'Saucepan' }), cylinder(0.105, 0.006, 0.002, [0, 0.006, 0], { mat: 'enamel', tint: DARK }), ...tools()], water: { d: 0.0085, budget: 9000, mix: 1 }, kitchen: { heat: { y: 0.03, r: 0.1, temp: 118, x: 0, z: 0, rate: 0.9 }, fill: [{ vessel: 0, liquid: 'hotwater', to: 0.72 }], pasta: { form: 'pot', count: 60, at: [0, 0.02, 0], r: 0.1, fork: false, pace: 40 } } }),
    }),
    S('fruitsplash', 'Fruit splash', 'Fruit drops into a bowl of water. Apples and melons float, grapes and mangoes sink, as they do in your kitchen.', {
      cam: cam({ span: [-0.46, 0.46], dist: 0.68, el: 24, target: [0, 0.07, 0] }), tool: 'food', liquid: 'water',
      build: () => ({ sheets: [], colliders: [vessel('bowl', [0, 0, 0], { label: 'Glass bowl' }), ...tools()], water: { d: 0.0068, budget: 11000, mix: 1 }, kitchen: { fill: [{ vessel: 0, liquid: 'water', to: 0.62 }], pieces: [put('apple', -0.02, 0.3, 0.01), put('grape', 0.045, 0.36, 0.02), put('orange', 0.03, 0.46, -0.02), put('redgrape', -0.04, 0.42, 0.03), put('strawberry', 0.0, 0.56, 0.03), put('lime', -0.02, 0.62, -0.02), put('blueberry', 0.02, 0.68, 0.0), put('cherry', -0.03, 0.72, 0.02)] } }),
    }),
    {
      ...S('fruitcloth', 'Fruit in a cloth', 'Cloth and food in one simulation: a linen square catches falling fruit. Cut the cloth, or pull out a pin.', { cam: cam({ span: [-0.62, 0.62], az: 24, dist: 1.25, el: 24, target: [0, 0.29, 0] }), tool: 'grab', liquid: 'water' }), dry: false, fabric: 'linen', color: '#e8e0cf', meshScale: 0.6, size: 0.5, params: { substeps: 14 },
      build: () => ({
        sheets: [{ kind: 'rect', w: 0.62, h: 0.62, map: (u, v) => { const x = u - 0.31, z = v - 0.31; return [x * 0.968, 0.43 - 0.045 * (1 - (x * x + z * z) / 0.1922), z * 0.968]; }, pin: (u, v) => ((u < 0.02 || u > 0.6) && (v < 0.02 || v > 0.6) ? 0 : -1) }],
        colliders: [...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => cylinder(0.008, 0.215, 0.002, [a * 0.3, 0.215, b * 0.3], { mat: 'walnut', ghost: true })), ...tools()], water: { d: 0.006, budget: 4000, mix: 1 },
        kitchen: { pieces: [put('apple', -0.05, 0.62, 0.02), put('orange', 0.06, 0.72, -0.03), put('lemon', 0.0, 0.82, 0.05), put('plum', -0.04, 0.92, -0.03), put('peach', 0.05, 1.02, 0.03), put('lime', -0.02, 1.12, 0.0), put('strawberry', 0.03, 1.2, 0.05), put('cherry', -0.05, 1.26, 0.04)] },
      }),
    },
  ];
}
