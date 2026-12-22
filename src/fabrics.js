// Fabric presets. `phys` feeds the solver, `look` feeds the renderer.
//
// phys: density kg/m2, warp/weft/shear membrane stiffness N/m, bend rigidity N m
// look: weave geometry (threads per tile, pitch in metres), microfacet and sheen parameters

const P = (density, warp, weft, shear, bend, o = {}) => ({ density, kWarp: warp, kWeft: weft, kShear: shear, kBend: bend, bendDamp: 0.004, stretchDamp: 0, compress: 12, friction: 0.45, selfFric: 0.35, cd: 1.3, cf: 0.05, plastic: 0, yield: 0.5, tearLimit: 0.25, taut: 0, ...o });

const base = {
  weaveDepth: 1, weaveOpen: 0, gaps: 0, opacity: 1, film: 0, roughness: 0.6, anisotropy: 0, specular: 0.04, specTint: 0, metal: 0, coat: 0,
  sheen: 0.12, sheenColor: '#ffffff', sheenRoughness: 0.45, translucency: 0.2, fuzz: 0.2, slub: 0.2, crumple: 0.5, hem: 0.012, thickness: 0.0009,
  fray: 0.006, yarn: 0.00035, weftColor: '#ffffff', weftMix: 0, print: 'solid', printSize: 0.2, colors: ['#8a8a8a', '#ffffff', '#222222'],
};
const L = (o) => ({ ...base, ...o });
const W = (type, threads, pitch, gap = 0, irregular = 0.15) => ({ type, threads, pitch, gap, irregular });

export const FABRICS = [
  { id: 'cotton', name: 'Cotton', group: 'Everyday', phys: P(0.15, 3200, 2600, 55, 1.6e-5),
    look: L({ weave: W('plain', 48, 0.00055, 0.05, 0.3), roughness: 0.72, sheen: 0.10, sheenRoughness: 0.6, translucency: 0.32, crumple: 0.7, thickness: 0.0007, colors: ['#dfe3e6', '#7b93ab', '#38414f'] }) },
  { id: 'linen', name: 'Linen', group: 'Everyday', phys: P(0.2, 4200, 3600, 60, 3.2e-5, { plastic: 0.02, yield: 0.35 }),
    look: L({ weave: W('plain', 32, 0.0009, 0.12, 0.75), weaveDepth: 1.15, weaveOpen: 0.03, gaps: 0.5, roughness: 0.7, sheen: 0.08, translucency: 0.34, slub: 0.75, crumple: 1.1, thickness: 0.0009, fray: 0.014, yarn: 0.0004, colors: ['#c9bda6', '#8c7c62', '#4e4537'] }) },
  { id: 'denim', name: 'Denim', group: 'Everyday', phys: P(0.42, 9000, 7000, 260, 1.3e-4, { plastic: 0.03, yield: 0.4, friction: 0.6, tearLimit: 0.4 }),
    look: L({ weave: W('twill', 32, 0.0008, 0.03, 0.3), weaveDepth: 1.25, roughness: 0.75, sheen: 0.10, translucency: 0.03, weftColor: '#aab7c6', weftMix: 0.42, slub: 0.6, crumple: 0.6, thickness: 0.0016, hem: 0.014, fray: 0.013, yarn: 0.0005, colors: ['#27405f', '#c9ced4', '#172233'] }) },
  { id: 'canvas', name: 'Canvas', group: 'Everyday', phys: P(0.5, 14000, 12000, 700, 3e-4, { plastic: 0.03, yield: 0.45, tearLimit: 0.3 }),
    look: L({ weave: W('plain', 32, 0.0011, 0.04, 0.35), weaveDepth: 1.3, roughness: 0.78, sheen: 0.05, translucency: 0.10, slub: 0.35, crumple: 0.5, thickness: 0.0014, fray: 0.01, yarn: 0.0006, colors: ['#d8cdb4', '#8f7f5d', '#4d432e'] }) },
  { id: 'jersey', name: 'Jersey knit', group: 'Everyday', phys: P(0.19, 260, 170, 45, 0.9e-5, { compress: 8, tearLimit: 0.7 }),
    look: L({ weave: W('knit', 40, 0.0008), weaveDepth: 0.95, roughness: 0.75, sheen: 0.14, sheenRoughness: 0.5, translucency: 0.18, crumple: 0.25, thickness: 0.0010, fray: 0.002, colors: ['#e3b23c', '#f4ead2', '#6b4a12'] }) },
  { id: 'terry', name: 'Terry towel', group: 'Everyday', phys: P(0.42, 2600, 2300, 60, 5e-5, { friction: 0.8, selfFric: 0.6 }),
    look: L({ weave: W('terry', 30, 0.0016), weaveDepth: 1.5, roughness: 0.92, specular: 0.02, sheen: 0.24, sheenRoughness: 0.7, translucency: 0.05, fuzz: 0.75, crumple: 0.15, thickness: 0.0042, hem: 0.022, fray: 0.005, yarn: 0.0007, colors: ['#3e7f8c', '#e9ecea', '#1d3f46'] }) },

  { id: 'silk', name: 'Silk charmeuse', group: 'Fine', phys: P(0.075, 2400, 2200, 24, 4.2e-6, { friction: 0.24, selfFric: 0.15, bendDamp: 0.002 }),
    look: L({ weave: W('satin', 48, 0.00028, 0, 0.1), weaveDepth: 0.55, roughness: 0.46, anisotropy: 0.42, specular: 0.10, specTint: 0.35, sheen: 0.10, sheenRoughness: 0.35, translucency: 0.42, fuzz: 0, slub: 0.08, crumple: 0.35, thickness: 0.0004, hem: 0.005, fray: 0.004, yarn: 0.0002, colors: ['#c0476b', '#f0d9df', '#5a1430'] }) },
  { id: 'satin', name: 'Duchess satin', group: 'Fine', phys: P(0.2, 4800, 4300, 90, 3.6e-5, { friction: 0.3, selfFric: 0.2 }),
    look: L({ weave: W('satin', 48, 0.00034, 0, 0.08), weaveDepth: 0.5, roughness: 0.40, anisotropy: 0.5, specular: 0.17, specTint: 0.5, sheen: 0.06, sheenRoughness: 0.3, translucency: 0.05, fuzz: 0, slub: 0.06, crumple: 0.2, thickness: 0.0007, hem: 0.008, fray: 0.006, yarn: 0.00025, colors: ['#a3142b', '#e7c9b0', '#3d0610'] }) },
  { id: 'chiffon', name: 'Chiffon', group: 'Fine', phys: P(0.045, 1500, 1500, 14, 2.4e-6, { friction: 0.3, selfFric: 0.2, cd: 1.0, bendDamp: 0.002 }),
    look: L({ weave: W('plain', 48, 0.0004, 0.5, 0.25), weaveDepth: 0.6, weaveOpen: 0.3, gaps: 0.55, opacity: 0.66, roughness: 0.62, specular: 0.05, sheen: 0.10, translucency: 0.7, fuzz: 0, slub: 0.1, crumple: 0.6, thickness: 0.0003, hem: 0.004, fray: 0.003, yarn: 0.00015, colors: ['#e08a4c', '#f7dcc3', '#7a3a12'] }) },
  { id: 'velvet', name: 'Velvet', group: 'Fine', phys: P(0.34, 3600, 3200, 110, 4.6e-5, { friction: 0.7, selfFric: 0.5 }),
    look: L({ weave: W('velvet', 64, 0.0006), weaveDepth: 0.5, roughness: 0.95, specular: 0.015, sheen: 0.8, sheenRoughness: 0.17, translucency: 0.01, fuzz: 0.2, slub: 0.1, crumple: 0.35, thickness: 0.0020, hem: 0.0, fray: 0.004, yarn: 0.0003, colors: ['#1d4a43', '#a9893c', '#0a1c19'] }) },
  { id: 'lace', name: 'Lace', group: 'Fine', phys: P(0.09, 900, 900, 30, 4e-6, { friction: 0.4, cd: 0.7 }),
    look: L({ weave: W('lace', 60, 0.0016), weaveDepth: 0.9, weaveOpen: 0.42, gaps: 1, roughness: 0.6, sheen: 0.08, translucency: 0.35, crumple: 0.2, thickness: 0.0005, hem: 0.004, fray: 0, colors: ['#efeae0', '#ffffff', '#b9ae98'] }) },
  { id: 'tulle', name: 'Tulle', group: 'Fine', phys: P(0.03, 900, 900, 60, 9e-6, { friction: 0.35, cd: 0.45 }),
    look: L({ weave: W('net', 32, 0.0018), weaveDepth: 0.6, weaveOpen: 0.62, gaps: 1, roughness: 0.55, sheen: 0.05, translucency: 0.4, crumple: 0.1, thickness: 0.0003, hem: 0, fray: 0, colors: ['#e9c7cf', '#ffffff', '#a06b78'] }) },

  { id: 'wool', name: 'Wool felt', group: 'Heavy', phys: P(0.45, 2600, 2600, 420, 1.6e-4, { friction: 0.75, selfFric: 0.6, tearLimit: 0.35 }),
    look: L({ weave: W('felt', 64, 0.0007), weaveDepth: 0.55, roughness: 0.95, specular: 0.02, sheen: 0.22, sheenRoughness: 0.75, translucency: 0.01, fuzz: 0.7, slub: 0.25, crumple: 0.15, thickness: 0.0038, hem: 0, fray: 0.003, yarn: 0.0003, colors: ['#6f7f4f', '#d9d4c2', '#2e3620'] }) },
  { id: 'corduroy', name: 'Corduroy', group: 'Heavy', phys: P(0.38, 5200, 3400, 180, 1.0e-4, { friction: 0.65 }),
    look: L({ weave: W('corduroy', 16, 0.0034), weaveDepth: 0.8, roughness: 0.9, specular: 0.02, sheen: 0.45, sheenRoughness: 0.4, translucency: 0.01, fuzz: 0.4, slub: 0.1, crumple: 0.2, thickness: 0.0024, hem: 0.014, fray: 0.006, colors: ['#8a4b22', '#d8b48c', '#3b1d0b'] }) },
  { id: 'burlap', name: 'Burlap', group: 'Heavy', phys: P(0.32, 5200, 5200, 60, 1.1e-4, { friction: 0.85, plastic: 0.03, yield: 0.4 }),
    look: L({ weave: W('burlap', 24, 0.0022, 0.16, 0.8), weaveDepth: 1.5, weaveOpen: 0.16, gaps: 1, roughness: 0.85, sheen: 0.08, translucency: 0.15, slub: 0.8, crumple: 0.3, thickness: 0.0020, hem: 0, fray: 0.030, yarn: 0.0009, colors: ['#a88655', '#6c5230', '#3f2f1a'] }) },
  { id: 'leather', name: 'Leather', group: 'Heavy', phys: P(0.85, 16000, 16000, 6000, 1.1e-3, { friction: 0.7, plastic: 0.02, yield: 0.5, tearLimit: 0.5, bendDamp: 0.01 }),
    look: L({ weave: W('leather', 40, 0.0016), weaveDepth: 0.42, roughness: 0.48, specular: 0.045, coat: 0.18, sheen: 0, translucency: 0, fuzz: 0, slub: 0.35, crumple: 0.5, thickness: 0.0026, hem: 0.01, fray: 0, colors: ['#5a2d17', '#c08a5a', '#1e0e07'] }) },

  { id: 'nylon', name: 'Ripstop nylon', group: 'Technical', phys: P(0.065, 5200, 5200, 240, 1.3e-5, { friction: 0.28, selfFric: 0.2, tearLimit: 0.35 }),
    look: L({ weave: W('ripstop', 48, 0.00045, 0, 0.05), weaveDepth: 0.55, roughness: 0.42, specular: 0.055, sheen: 0.03, translucency: 0.45, fuzz: 0, slub: 0.04, crumple: 0.7, thickness: 0.0004, hem: 0.012, fray: 0.002, colors: ['#c22a1f', '#f0ede6', '#1d3a6b'] }) },
  { id: 'latex', name: 'Latex sheet', group: 'Technical', phys: P(0.4, 130, 130, 70, 1.4e-5, { compress: 2, friction: 1.1, selfFric: 0.9, stretchDamp: 0.002, tearLimit: 1.6 }),
    look: L({ weave: W('smooth', 8, 0.004), weaveDepth: 0.05, roughness: 0.30, specular: 0.045, coat: 0.65, sheen: 0, translucency: 0.10, fuzz: 0, slub: 0, crumple: 0.05, thickness: 0.0008, hem: 0, fray: 0, colors: ['#17181a', '#b3122b', '#4a4c50'] }) },
  { id: 'vinyl', name: 'Clear vinyl', group: 'Technical', phys: P(1.2, 60000, 60000, 20000, 4e-4, { taut: 6, friction: 0.6, selfFric: 0.5, bendDamp: 0.008, tearLimit: 0.6 }),
    look: L({ weave: W('smooth', 8, 0.004), weaveDepth: 0.02, opacity: 0.1, film: 1, roughness: 0.2, specular: 0.05, sheen: 0, translucency: 0.9, fuzz: 0, slub: 0, crumple: 0.12, thickness: 0.0014, hem: 0.013, fray: 0, colors: ['#dceef2', '#8fd3e6', '#3a6f86'] }) },
  { id: 'lame', name: 'Gold lam\u00e9', group: 'Technical', phys: P(0.12, 3600, 3600, 60, 9e-6, { friction: 0.25, selfFric: 0.2 }),
    look: L({ weave: W('plain', 48, 0.0005, 0, 0.2), weaveDepth: 0.7, roughness: 0.36, anisotropy: 0.2, metal: 0.92, specular: 0.5, sheen: 0, translucency: 0, fuzz: 0, slub: 0.05, crumple: 0.9, thickness: 0.0005, hem: 0.006, fray: 0.003, colors: ['#d8a441', '#f3deb0', '#7b5516'] }) },
  { id: 'paper', name: 'Paper', group: 'Technical', phys: P(0.09, 22000, 22000, 9000, 4.5e-4, { plastic: 0.22, yield: 0.12, friction: 0.4, cd: 1.5, tearLimit: 0.06, compress: 1.5 }),
    look: L({ weave: W('paper', 48, 0.0012), weaveDepth: 0.12, roughness: 0.75, specular: 0.04, sheen: 0, translucency: 0.35, fuzz: 0, slub: 0.05, crumple: 0.1, thickness: 0.0002, hem: 0, fray: 0, colors: ['#f0ede6', '#3a62a8', '#c3392c'] }) },
];

export const fabricById = (id) => FABRICS.find((f) => f.id === id) || FABRICS[0];
