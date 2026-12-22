// Every liquid that can be poured. `set` drives the liquid of a whole scene; the numbers below it describe a drop that
// can mix with others: viscosity in Pa s, density relative to water, how well it froths (-1: oil, stays apart), scattering
// per millimetre and temperature. Colours of mixtures come from absorption and scattering, which add up; paint does the same.
import { hexToLinear } from '../math.js';

const { log, log10, max, min } = Math;
const L = (id, name, group, mu, dens, froth, col, o = {}) => {
  // clear liquids give the colour that is reached at a depth of `clarity` metres; cloudy ones the colour of a thick layer
  const { S = 0, clarity = 0.05, temp = 20, ior = 1.34, foamCol, gloss, set = {}, fizz = 0 } = o, cloudy = S > 1 ? 0.88 : S > 0.3 ? 0.7 : S > 0.05 ? 0.4 : S > 0.005 ? 0.14 : 0, lg = max(0, log10(mu / 0.001));
  return {
    id, name, group, mu, dens, froth, S, col, clarity, temp, fizz, gloss,
    set: { waterColor: col, clarity: S > 0.3 ? min(clarity, 0.05) : clarity, ior, cloudy, scatterColor: col, foam: froth <= 0 ? 0.05 : 0.3 + froth, foamColor: foamCol || col, foamRate: 2 + 8 * max(froth, 0), viscosity: +min(200, 1.2 + 5.5 * lg * lg).toFixed(1), tension: 20 + (lg > 2 ? 15 : 0), waterWeight: dens, wallDrag: +min(0.8, lg * lg * 0.045).toFixed(2), caustics: S > 0.3 ? 0 : S > 0.05 ? 0.4 : 1, ...set },
  };
};
const old = (id, name, group, mu, dens, froth, S, set, o = {}) => ({ id, name, group, mu, dens, froth, S, col: set.cloudy > 0.3 ? set.scatterColor : set.waterColor || '#9fd6e0', clarity: set.clarity || 1.4, temp: 20, fizz: 0, set, ...o });

export const LIQUID_GROUPS = ['Water', 'Milk and cream', 'Juice', 'Coffee, tea and soft drinks', 'Wine and beer', 'Syrups', 'Sauces and oils', 'Other'];
export const LIQUIDS = [
  old('water', 'Water', 'Water', 0.001, 1, 0, 0, {}),
  L('sparkling', 'Sparkling water', 'Water', 0.001, 1, 0.05, '#b8e2e8', { clarity: 1.6, fizz: 1 }),
  L('coconutwater', 'Coconut water', 'Water', 0.0012, 1.02, 0.1, '#e6ecd8', { clarity: 0.12, S: 0.012 }),
  L('hotwater', 'Boiling water', 'Water', 0.0003, 0.96, 0, '#a6d8de', { clarity: 1.4, temp: 100 }),
  old('milk', 'Milk', 'Milk and cream', 0.002, 1.03, 0.8, 2.2, { waterColor: '#fff4e2', clarity: 0.3, ior: 1.35, cloudy: 0.88, scatterColor: '#f7f1e6', foam: 0.5, viscosity: 3, caustics: 0 }),
  L('cream', 'Cream', 'Milk and cream', 0.03, 1.0, 1, '#faf3df', { S: 5, ior: 1.36 }),
  L('yoghurt', 'Yoghurt', 'Milk and cream', 1.5, 1.04, 0.3, '#f8f4ea', { S: 5, ior: 1.36 }),
  L('oatmilk', 'Oat milk', 'Milk and cream', 0.008, 1.03, 0.6, '#e6d7bb', { S: 1.4, ior: 1.35 }),
  L('almondmilk', 'Almond milk', 'Milk and cream', 0.004, 1.02, 0.4, '#ece2cf', { S: 1.2, ior: 1.35 }),
  L('coconutmilk', 'Coconut milk', 'Milk and cream', 0.03, 1.0, 0.5, '#f7f5f0', { S: 3.5, ior: 1.36 }),
  L('vanillamilk', 'Vanilla shake', 'Milk and cream', 0.12, 0.9, 1, '#f7ebca', { S: 3, ior: 1.36, temp: 3 }),
  L('chocomilk', 'Chocolate milk', 'Milk and cream', 0.006, 1.05, 0.8, '#8c5a3a', { S: 1.8, ior: 1.35, foamCol: '#b98a68' }),
  old('juice', 'Orange juice', 'Juice', 0.0025, 1.04, 0.35, 0.42, { waterColor: '#ff9d1e', clarity: 0.05, ior: 1.35, cloudy: 0.62, scatterColor: '#ff9320', foam: 0.8, foamColor: '#ffd9a0', viscosity: 2.5, caustics: 0.3 }),
  L('applejuice', 'Apple juice', 'Juice', 0.0015, 1.05, 0.25, '#e8b04a', { clarity: 0.07, foamCol: '#f4e2b8' }),
  L('lemonjuice', 'Lemon juice', 'Juice', 0.0015, 1.03, 0.15, '#f4e68a', { clarity: 0.05, S: 0.12 }),
  L('limejuice', 'Lime juice', 'Juice', 0.0015, 1.03, 0.15, '#cfe08a', { clarity: 0.05, S: 0.12 }),
  L('grapefruitjuice', 'Grapefruit juice', 'Juice', 0.002, 1.04, 0.3, '#f2907c', { S: 0.3, clarity: 0.05, foamCol: '#f9cfc2' }),
  L('pineapplejuice', 'Pineapple juice', 'Juice', 0.002, 1.05, 0.7, '#f5d44a', { S: 0.35, clarity: 0.05, foamCol: '#fdf0b4' }),
  L('cranberry', 'Cranberry juice', 'Juice', 0.0015, 1.05, 0.2, '#b5142c', { clarity: 0.03, foamCol: '#eba4ae' }),
  L('cherryjuice', 'Cherry juice', 'Juice', 0.0018, 1.05, 0.2, '#6e0a1c', { clarity: 0.02, foamCol: '#d9808e' }),
  L('grapejuice', 'Grape juice', 'Juice', 0.0018, 1.06, 0.2, '#4a1040', { clarity: 0.018, foamCol: '#b880aa' }),
  L('pomjuice', 'Pomegranate juice', 'Juice', 0.0018, 1.06, 0.2, '#8a0c24', { clarity: 0.022, S: 0.02, foamCol: '#e08a98' }),
  L('mangojuice', 'Mango nectar', 'Juice', 0.03, 1.06, 0.3, '#f8a424', { S: 0.8, foamCol: '#fcd68c' }),
  L('tomatojuice', 'Tomato juice', 'Juice', 0.05, 1.03, 0.2, '#c93a20', { S: 0.8, foamCol: '#e88a70' }),
  L('carrotjuice', 'Carrot juice', 'Juice', 0.004, 1.04, 0.4, '#f2741a', { S: 0.7, foamCol: '#fbb878' }),
  L('beetjuice', 'Beetroot juice', 'Juice', 0.003, 1.05, 0.3, '#5c0426', { S: 0.12, clarity: 0.012, foamCol: '#c84a80' }),
  L('melonjuice', 'Watermelon juice', 'Juice', 0.0015, 1.03, 0.25, '#ef5a54', { S: 0.12, clarity: 0.045, foamCol: '#f9b0a8' }),
  L('coffee', 'Coffee', 'Coffee, tea and soft drinks', 0.0008, 1.0, 0.2, '#2e1408', { clarity: 0.02, temp: 80, foamCol: '#b07a48' }),
  L('espresso', 'Espresso', 'Coffee, tea and soft drinks', 0.003, 1.03, 0.9, '#1c0a04', { clarity: 0.008, temp: 80, foamCol: '#b8793c' }),
  L('latte', 'Latte', 'Coffee, tea and soft drinks', 0.0018, 1.02, 1, '#b98a5c', { S: 1.6, temp: 65, foamCol: '#eadcc4' }),
  L('tea', 'Black tea', 'Coffee, tea and soft drinks', 0.0008, 1.0, 0.1, '#a84a12', { clarity: 0.045, temp: 80, foamCol: '#e0b080' }),
  L('greentea', 'Green tea', 'Coffee, tea and soft drinks', 0.0009, 1.0, 0.1, '#cdc460', { clarity: 0.07, temp: 70 }),
  L('matcha', 'Matcha latte', 'Coffee, tea and soft drinks', 0.003, 1.03, 1, '#a8bf68', { S: 1.5, foamCol: '#cfdca0' }),
  L('cocoa', 'Hot chocolate', 'Coffee, tea and soft drinks', 0.01, 1.06, 0.7, '#5a3020', { S: 1.2, temp: 70, foamCol: '#a87858' }),
  L('cola', 'Cola', 'Coffee, tea and soft drinks', 0.0012, 1.04, 0.45, '#3a1608', { clarity: 0.022, fizz: 1, foamCol: '#d8b690' }),
  L('lemonade', 'Lemonade', 'Coffee, tea and soft drinks', 0.0013, 1.03, 0.15, '#f3eeb0', { clarity: 0.1, S: 0.03, fizz: 1 }),
  L('gingerbeer', 'Ginger beer', 'Coffee, tea and soft drinks', 0.0013, 1.03, 0.4, '#e9d9a0', { clarity: 0.08, S: 0.06, fizz: 1 }),
  L('bluesoda', 'Blue raspberry soda', 'Coffee, tea and soft drinks', 0.0013, 1.04, 0.3, '#1478e0', { clarity: 0.05, fizz: 1, foamCol: '#b8d8f6' }),
  old('wine', 'Red wine', 'Wine and beer', 0.0016, 0.99, 0.1, 0.01, { waterColor: '#6a0c18', clarity: 0.022, cloudy: 0.3, scatterColor: '#7a0a18', foam: 0.35, foamColor: '#d9a0a4', caustics: 0.8 }),
  L('whitewine', 'White wine', 'Wine and beer', 0.0015, 0.99, 0.05, '#ecd98a', { clarity: 0.1 }),
  L('rose', 'Rosé', 'Wine and beer', 0.0015, 0.99, 0.05, '#f0988a', { clarity: 0.08 }),
  L('beer', 'Lager', 'Wine and beer', 0.0016, 1.01, 0.95, '#eaa520', { clarity: 0.07, fizz: 1, foamCol: '#fdf6e4' }),
  L('stout', 'Stout', 'Wine and beer', 0.002, 1.02, 1, '#1a0a05', { clarity: 0.01, fizz: 0.6, foamCol: '#d8ba90' }),
  old('honey', 'Honey', 'Syrups', 8, 1.42, 0, 0.01, { waterColor: '#f0a62e', clarity: 0.055, ior: 1.49, cloudy: 0.12, scatterColor: '#d98a1c', foam: 0, viscosity: 90, wallDrag: 0.7, tension: 40, waterWeight: 1.4, caustics: 0.8 }),
  L('maple', 'Maple syrup', 'Syrups', 0.17, 1.32, 0, '#a24a0e', { clarity: 0.03, ior: 1.46 }),
  L('treacle', 'Treacle', 'Syrups', 6, 1.42, 0, '#1a0804', { clarity: 0.005, ior: 1.49 }),
  L('syrup', 'Sugar syrup', 'Syrups', 0.06, 1.25, 0, '#f6f0d8', { clarity: 0.4, ior: 1.42 }),
  L('grenadine', 'Grenadine', 'Syrups', 0.08, 1.28, 0, '#c00a20', { clarity: 0.016, ior: 1.43 }),
  L('bluesyrup', 'Blue syrup', 'Syrups', 0.03, 1.12, 0, '#0a50d8', { clarity: 0.02, ior: 1.41 }),
  L('mintsyrup', 'Mint syrup', 'Syrups', 0.06, 1.25, 0, '#0a8a4a', { clarity: 0.02, ior: 1.42 }),
  L('caramel', 'Caramel sauce', 'Syrups', 4, 1.3, 0.05, '#b8641c', { S: 0.5, ior: 1.47 }),
  L('chocolate', 'Melted chocolate', 'Syrups', 2.2, 1.2, 0, '#42200f', { S: 0.8, ior: 1.47, temp: 40 }),
  L('ketchup', 'Ketchup', 'Sauces and oils', 9, 1.14, 0, '#a8160c', { S: 0.8, ior: 1.38 }),
  L('tomatosauce', 'Tomato sauce', 'Sauces and oils', 1.2, 1.05, 0, '#b8300f', { S: 0.7, ior: 1.38, temp: 60 }),
  L('bechamel', 'Cheese sauce', 'Sauces and oils', 1.5, 1.05, 0.2, '#f6dc94', { S: 3, ior: 1.38, temp: 60 }),
  L('pesto', 'Pesto', 'Sauces and oils', 3, 0.99, 0, '#5c7a22', { S: 0.9, ior: 1.42 }),
  L('mustard', 'Mustard', 'Sauces and oils', 7, 1.06, 0, '#d9a212', { S: 1.5, ior: 1.39 }),
  L('mayo', 'Mayonnaise', 'Sauces and oils', 9, 0.95, 0.1, '#f6ecc8', { S: 6, ior: 1.42 }),
  L('soy', 'Soy sauce', 'Sauces and oils', 0.003, 1.17, 0.1, '#1c0804', { clarity: 0.006, foamCol: '#a87048' }),
  L('oliveoil', 'Olive oil', 'Sauces and oils', 0.08, 0.915, -1, '#d8c02a', { clarity: 0.05, ior: 1.47 }),
  L('meltedbutter', 'Melted butter', 'Sauces and oils', 0.05, 0.91, -1, '#f5cf4a', { clarity: 0.04, S: 0.03, ior: 1.46, temp: 45 }),
  L('eggwhite', 'Egg white', 'Sauces and oils', 0.2, 1.035, 0.9, '#f3edc0', { clarity: 0.12, S: 0.004, foamCol: '#fffdf6' }),
  L('eggyolk', 'Egg yolk', 'Sauces and oils', 1.2, 1.03, 0.3, '#f5a010', { S: 1.6, ior: 1.42 }),
  L('batter', 'Cake batter', 'Sauces and oils', 3.5, 1.02, 0.3, '#f2d99a', { S: 2.4, ior: 1.42 }),
  L('chocobatter', 'Chocolate batter', 'Sauces and oils', 3.8, 1.04, 0.3, '#5a2e1a', { S: 1.2, ior: 1.42 }),
  old('pool', 'Pool', 'Other', 0.001, 1, 0, 0, { waterColor: '#3fbfd8', clarity: 0.7, caustics: 1.4 }),
  old('sea', 'Sea', 'Other', 0.0011, 1.025, 0.05, 0.002, { waterColor: '#1d7480', clarity: 0.45, cloudy: 0.16, scatterColor: '#3c9c9a', foam: 1.8, foamRate: 11 }),
  old('ink', 'Ink', 'Other', 0.0012, 1.01, 0, 0, { waterColor: '#141c52', clarity: 0.012, foam: 0.15, foamColor: '#8a90c8', caustics: 0.4 }),
  old('slime', 'Slime', 'Other', 6, 1.1, 0, 0.1, { waterColor: '#5cdc2a', clarity: 0.045, ior: 1.42, cloudy: 0.4, scatterColor: '#59d42c', foam: 0, viscosity: 60, wallDrag: 0.45, tension: 45, caustics: 0.5 }),
];
export const liquidById = (id) => LIQUIDS.find((l) => l.id === id) || LIQUIDS[0];

// Absorption for a thick layer to have colour R while it scatters S per millimetre (Kubelka and Munk), and the reverse.
export const absorbFor = (R, S) => ((1 - R) * (1 - R)) / (2 * R) * S;
export const colourOf = (K, S) => K.map((k) => { const q = k / max(S, 1e-6); return max(0, 1 + q - Math.sqrt(q * q + 2 * q)); });

// The colour of a layer of so many millimetres in front of white: what a drink looks like in a glass.
export const inGlass = (K, S, mm = 16) => K.map((k) => { const s = max(S, 1e-4), a = 1 + k / s, b = Math.sqrt(max(a * a - 1, 1e-9)), c = b / Math.tanh(b * s * mm); return min(1, max(0, (1 - a + c) / (a - 1 + c))); });

// The eight numbers a particle carries: absorption rgb and scattering, ln of the viscosity, density, froth, temperature.
export function paintOf(l) {
  const c = hexToLinear(l.col).map((v) => min(0.985, max(0.004, v))), clear = c.map((v) => -log(v) / (l.clarity * 1000));
  const K = l.S > 0.05 ? c.map((v) => absorbFor(v, l.S)) : l.S > 0 ? clear.map((v) => v * 0.9) : clear;
  return [...K, l.S, log(l.mu), l.dens, l.froth, l.temp];
}
export const pureePaint = (p, temp = 18) => { const c = hexToLinear(p.col).map((v) => min(0.97, max(0.004, v))); return [...c.map((v) => absorbFor(v, p.S)), p.S, log(p.visc), p.dens ?? 1.04, p.foam ?? 0.2, temp]; };
export const foamColour = (l) => l.set.foamColor || '#f4f8fa';
