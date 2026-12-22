// Cutlery as distance fields, meshed when first shown. Metres; a fork stands on its tips, a knife lies along x with the
// edge down at y = 0.
import { meshField } from './mesh.js';
const { min, max, abs, hypot, sqrt } = Math, mix = (a, b, t) => a + (b - a) * t, step = (a, b, x) => { const t = min(1, max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const slab = (x, z, w, t, r) => { const a = abs(x) - w + r, b = abs(z) - t + r; return hypot(max(a, 0), max(b, 0)) + min(max(a, b), 0) - r; };
const blend = (a, b, k) => { const h = max(k - abs(a - b), 0) / k; return min(a, b) - h * h * k * 0.25; };

const FORK = {
  f: (x, y, z) => {
    const bow = 0.006 * (1 - min(1, y / 0.044)) ** 2 - 0.001 + 0.010 * step(0.05, 0.105, y) - 0.012 * step(0.12, 0.2, y); const s = 1 - 0.12 * min(1, y / 0.044) ** 3; let d = 1e9;
    if (y < 0.06) for (const k of [-1.5, -0.5, 0.5, 1.5]) { const w = mix(0.0006, 0.00115, step(0, 0.012, y)); d = min(d, max(slab(x - k * 0.005 * s, z - bow, w, 0.00115, 0.0006), -y, y - 0.052)); }
    const w = y < 0.075 ? mix(0.0090, 0.0032, step(0.052, 0.076, y)) : mix(0.0032, 0.0074, step(0.095, 0.185, y)), t = mix(0.0012, 0.0016, step(0.05, 0.08, y)), top = y - 0.196 + 0.0075 * (1 - sqrt(max(0, 1 - (x / 0.0078) ** 2)));
    return blend(d, max(slab(x, z - bow, w, t, 0.001), 0.046 - y, top), 0.0016) * 0.85;
  }, box: [[-0.011, -0.002, -0.010], [0.011, 0.199, 0.012]], cells: 420000,
};
// A 20 cm chef's knife
const KNIFE = {
  f: (x, y, z) => {
    const L = 0.2, u = x / L, back = 0.044 - 0.038 * max(0, (u - 0.55) / 0.45) ** 2.2, edge = 0.0045 * max(0, (u - 0.5) / 0.5) ** 2.4, h = min(1, max(0, (y - edge) / 0.044)), t = 0.0001 + 0.00105 * h * (1 - 0.6 * max(0, u)), blade = max(abs(z) - t, y - back, edge - y, x - L, -x);
    const hx = x + 0.058, grip = max(hypot(max(0, abs(y - 0.030 + 0.003 * Math.sin(hx * 55)) - 0.007), max(0, abs(z) - 0.0035)) - 0.006, abs(hx) - 0.058 + 0.002) , bolster = max(hypot(max(0, abs(y - 0.026) - 0.011), max(0, abs(z) - 0.003)) - 0.005, abs(x) - 0.007);
    return min(blade, blend(grip, bolster, 0.004)) * 0.9;
  }, box: [[-0.12, -0.002, -0.012], [0.204, 0.048, 0.012]], cells: 700000,
};
const SHAPES = { fork: FORK, knife: KNIFE }, cache = new Map();
export function utensilMesh(id) { let m = cache.get(id); if (!m) { const s = SHAPES[id], q = meshField(s.f, ...s.box, s.cells); m = { pos: Float32Array.from(q.pos), nrm: Float32Array.from(q.nrm), idx: Uint32Array.from(q.tri) }; cache.set(id, m); } return m; }
