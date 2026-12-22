// Lighting environments. Boxes are rectangular emitters: [direction, width, height, colour, soft, roll, mullions].
import { normalize } from '../math.js';

const deg = Math.PI / 180;
const dir = (az, el) => [Math.sin(az * deg) * Math.cos(el * deg), Math.sin(el * deg), Math.cos(az * deg) * Math.cos(el * deg)];
const gray = (v, k = 1) => [v * k, v, v / k];

export const ENVIRONMENTS = [
  {
    id: 'studio', name: 'Photo studio',
    zenith: gray(0.20), horizon: gray(0.16), clouds: 0,
    boxes: [[dir(-76, 32), 0.5, 0.8, gray(3.6, 0.97), 0.35], [dir(118, 20), 0.2, 1.1, gray(5.4, 0.97), 0.35], [dir(172, 52), 0.7, 0.28, gray(2.4), 0.4]],
    key: { az: 58, el: 46, color: [1.0, 0.955, 0.89], power: 3.9, size: 8 },
    floor: { kind: 0, color: [0.60, 0.585, 0.565], rough: 0.55, reflect: 0.25 }, back: { top: 0.45, low: 0.9, center: dir(200, 12) }, fade: 6.5, exposure: 0.62,
  },
  {
    id: 'window', name: 'Window light',
    zenith: [0.13, 0.115, 0.10], horizon: [0.17, 0.15, 0.13], clouds: 0,
    boxes: [[dir(-68, 24), 0.42, 0.72, [7.6, 8.6, 10.2], 0.06, 0, 1], [dir(-104, 24), 0.42, 0.72, [6.8, 7.8, 9.4], 0.06, 0, 1], [dir(80, 8), 1.6, 0.9, [0.42, 0.36, 0.30], 0.6]],
    key: { az: -58, el: 34, color: [1.0, 0.93, 0.82], power: 4.4, size: 4 },
    floor: { kind: 2, color: [0.36, 0.23, 0.135], rough: 0.36, reflect: 1 }, back: { top: 0.42, low: 0.62, tint: [1.0, 0.94, 0.86], center: dir(150, 10) }, fade: 7, exposure: 1.05,
  },
  {
    id: 'kitchen', name: 'Kitchen',
    zenith: [0.36, 0.355, 0.345], horizon: [0.30, 0.285, 0.265], clouds: 0,
    boxes: [[dir(-74, 26), 0.5, 0.62, [8.2, 8.9, 10.0], 0.08, 0, 1], [dir(20, 74), 0.5, 0.2, [5.6, 5.0, 4.2], 0.25], [dir(104, 22), 0.9, 0.7, [0.9, 0.82, 0.72], 0.5]],
    key: { az: -52, el: 42, color: [1.0, 0.95, 0.87], power: 4.3, size: 6 },
    floor: { kind: 5, color: [0.60, 0.585, 0.56], rough: 0.2, reflect: 1 }, back: { top: 0.34, low: 0.66, tint: [1.0, 0.965, 0.91], center: dir(160, 12) }, fade: 4.5, exposure: 0.74,
  },
  {
    id: 'day', name: 'Clear day',
    zenith: [0.20, 0.40, 0.86], horizon: [0.92, 1.05, 1.2], clouds: 0.8, glow: [1.5, 1.35, 1.1], boxes: [],
    key: { az: 42, el: 46, color: [1.0, 0.94, 0.84], power: 5.4, size: 0.9 },
    floor: { kind: 4, color: [0.42, 0.40, 0.365], rough: 0.8, reflect: 0.3 }, sky: true, fade: 34, exposure: 0.74,
  },
  {
    id: 'overcast', name: 'Overcast',
    zenith: [0.98, 1.03, 1.1], horizon: [0.78, 0.82, 0.87], clouds: 0.55, boxes: [],
    key: { az: 40, el: 56, color: [1.0, 0.99, 0.97], power: 1.7, size: 22 },
    floor: { kind: 1, color: [0.36, 0.355, 0.345], rough: 0.5, reflect: 0.9 }, sky: true, fade: 30, exposure: 1.0,
  },
  {
    id: 'sunset', name: 'Golden hour',
    zenith: [0.17, 0.21, 0.40], horizon: [1.05, 0.66, 0.44], clouds: 0.75, glow: [4.6, 2.4, 1.0], boxes: [],
    key: { az: -52, el: 14, color: [1.0, 0.70, 0.42], power: 6.4, size: 1.6 },
    floor: { kind: 4, color: [0.42, 0.40, 0.375], rough: 0.7, reflect: 0.45 }, sky: true, fade: 34, exposure: 1.1,
  },
  {
    id: 'gallery', name: 'Marble gallery',
    zenith: [0.30, 0.31, 0.33], horizon: [0.17, 0.165, 0.16], clouds: 0,
    boxes: [[dir(-62, 56), 0.75, 0.55, [6.4, 6.7, 7.2], 0.12, 0, 1], [dir(128, 16), 0.32, 0.9, [2.5, 2.3, 2.0], 0.4]],
    key: { az: -46, el: 48, color: [1.0, 0.975, 0.94], power: 4.6, size: 7 },
    floor: { kind: 3, color: [0.68, 0.665, 0.64], rough: 0.13, reflect: 1 }, back: { top: 0.16, low: 0.42, tint: [1.0, 0.98, 0.95], center: dir(150, 14) }, fade: 8, exposure: 0.78,
  },
  {
    id: 'night', name: 'Night set',
    zenith: [0.018, 0.02, 0.03], horizon: [0.03, 0.032, 0.045], clouds: 0,
    boxes: [[dir(-96, 14), 0.10, 1.5, [9.5, 1.5, 3.2], 0.3], [dir(98, 18), 0.10, 1.5, [1.0, 4.4, 9.5], 0.3], [dir(178, 40), 0.9, 0.12, [3.4, 3.2, 3.0], 0.4]],
    key: { az: 24, el: 54, color: [1.0, 0.92, 0.82], power: 3.4, size: 5 },
    floor: { kind: 1, color: [0.085, 0.085, 0.09], rough: 0.26, reflect: 1 }, back: { top: 0.05, low: 0.17, tint: [0.8, 0.9, 1.15], center: dir(180, 5) }, fade: 6, exposure: 1.15,
  },
  {
    id: 'void', name: 'Black void',
    zenith: [0.004, 0.004, 0.004], horizon: [0.004, 0.004, 0.004], clouds: 0,
    boxes: [[dir(-112, 38), 0.35, 0.9, gray(6.2, 0.97), 0.35], [dir(118, 34), 0.35, 1.3, gray(5.2, 1.03), 0.35], [dir(0, 80), 0.5, 0.5, gray(1.4), 0.5]],
    key: { az: 54, el: 40, color: [1.0, 0.97, 0.93], power: 2.0, size: 10 },
    floor: { kind: 0, color: [0.014, 0.014, 0.015], rough: 0.5, reflect: 0.7 }, back: { top: 0.25, low: 0.5, center: dir(180, 0) }, fade: 5, exposure: 1.1,
  },
];

export const envById = (id) => ENVIRONMENTS.find((e) => e.id === id) || ENVIRONMENTS[0];
export const keyDirection = (az, el) => normalize(dir(az, el));

// Uniforms for ENV_FN. Ground radiance is filled in once the irradiance is known.
export function envUniforms(e, sun, ground = [0, 0, 0]) {
  const d = new Float32Array(32), s = new Float32Array(32), c = new Float32Array(24);
  e.boxes.forEach((b, i) => { d.set([...normalize(b[0]), b[4]], i * 4); s.set([b[1], b[2], b[5] || 0, b[6] || 0], i * 4); c.set(b[3], i * 3); });
  return { uZenith: e.zenith, uHorizon: e.horizon, uGround: ground, uGlow: e.glow || [0, 0, 0], uSunDir: sun, uCloud: e.clouds, uBoxDir: d, uBoxShape: s, uBoxCol: c, uBoxes: e.boxes.length };
}

// Low-discrepancy importance sampling of an equirectangular radiance map (w x h, RGBA float).
export class DomeSampler {
  constructor(px, w, h) {
    this.w = w; this.h = h; this.px = px;
    const lumi = new Float32Array(w * h);
    let total = 0, area = 0;
    this.sa = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      this.sa[y] = ((2 * Math.PI) / w) * (Math.cos((y / h) * Math.PI) - Math.cos(((y + 1) / h) * Math.PI));
      for (let x = 0; x < w; x++) {
        const i = y * w + x, o = i * 4;
        lumi[i] = (0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]) * this.sa[y];
        total += lumi[i]; area += this.sa[y];
      }
    }
    // mixing in a uniform term keeps dim directions sampled and weights bounded
    this.pdf = new Float32Array(w * h); this.rows = new Float32Array(h + 1); this.cols = new Float32Array((w + 1) * h);
    for (let y = 0; y < h; y++) {
      let r = 0;
      for (let x = 0; x < w; x++) {
        const p = 0.6 * (lumi[y * w + x] / (total || 1)) + (0.4 * this.sa[y]) / area;
        this.pdf[y * w + x] = p; r += p; this.cols[y * (w + 1) + x + 1] = r;
      }
      for (let x = 1; x <= w; x++) this.cols[y * (w + 1) + x] /= r || 1;
      this.rows[y + 1] = this.rows[y] + r;
    }
  }

  sample(n, sx = 0.5, sy = 0.5) {
    const out = [];
    const find = (a, o, m, u) => { let lo = 0, hi = m - 1; while (lo < hi) { const c = (lo + hi) >> 1; if (a[o + c + 1] > u) hi = c; else lo = c + 1; } return lo; };
    for (let i = 0; i < n; i++) {
      // R2 sequence, stratified along elevation
      const u = ((i + sx) / n) % 1, v = (i * 0.6180339887 + sy) % 1;
      const t = u * this.rows[this.h];
      const y = find(this.rows, 0, this.h, t), fy = (t - this.rows[y]) / (this.rows[y + 1] - this.rows[y] || 1);
      const o = y * (this.w + 1), x = find(this.cols, o, this.w, v), fx = (v - this.cols[o + x]) / (this.cols[o + x + 1] - this.cols[o + x] || 1);
      const th = ((y + Math.min(Math.max(fy, 0), 1)) / this.h) * Math.PI, ph = (((x + fx) / this.w) * 2 - 1) * Math.PI;
      const d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      const w = this.sa[y] / (this.pdf[y * this.w + x] * n), k = (y * this.w + x) * 4;
      out.push({ dir: d, col: [this.px[k] * w, this.px[k + 1] * w, this.px[k + 2] * w], w });
    }
    return out;
  }

  // Irradiance on an upward facing plane, and the mean over the sphere.
  irradiance() {
    const up = [0, 0, 0], mean = [0, 0, 0];
    for (let y = 0; y < this.h; y++) {
      const c = Math.cos(((y + 0.5) / this.h) * Math.PI);
      for (let x = 0; x < this.w; x++) for (let k = 0; k < 3; k++) {
        const L = this.px[(y * this.w + x) * 4 + k] * this.sa[y];
        if (c > 0) up[k] += L * c;
        mean[k] += L / 4;
      }
    }
    return { up, mean };
  }
}
