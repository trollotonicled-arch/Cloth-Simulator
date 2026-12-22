// Round vessels: glasses, jars, bowls, pans and plates. Each is an outline of its wall, turned around the y axis.
// The outline becomes a distance field for the solver and the glass shader, and a mesh for opaque ware.
const { PI, max, min, sqrt, hypot, ceil, cos, sin } = Math;

// A smooth curve through [r, y] points; a third value of 1 keeps a corner sharp. Tangents follow the length of the
// pieces on either side, so that a short lip next to a long wall does not overshoot.
function smooth(p, k = 6) {
  const out = [], len = (a, b) => hypot(b[0] - a[0], b[1] - a[1]) || 1e-9, dir = (a, b) => { const l = len(a, b); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const tan = (i, side) => { const b = p[i], a = p[i - 1], c = p[i + 1]; if (!a || (c && side > 0 && b[2])) return dir(b, c); if (!c || b[2]) return dir(a, b); const u = dir(a, b), v = dir(b, c), l = len(a, b), m = len(b, c), t = [(u[0] * l + v[0] * m) / (l + m), (u[1] * l + v[1] * m) / (l + m)], n = hypot(...t) || 1; return [t[0] / n, t[1] / n]; };
  for (let i = 0; i < p.length - 1; i++) {
    const b = p[i], c = p[i + 1], L = len(b, c), u = tan(i, 1), v = tan(i + 1, -1);
    for (let j = 0; j < k; j++) { const t = j / k, a = t * t * (3 - 2 * t), h = t * (1 - t) * (1 - t) * L, g = -t * t * (1 - t) * L, f = (n) => b[n] * (1 - a) + c[n] * a + u[n] * h + v[n] * g; out.push([max(0, f(0)), f(1)]); }
  }
  out.push([p[p.length - 1][0], p[p.length - 1][1]]); return out;
}

// out: from the middle of the foot up to the rim; inn: from the rim down to the middle of the hollow.
const V = (id, name, out, inn, o = {}) => ({ id, name, out, inn, glass: true, ...o });
export const VESSELS = [
  V('jar', 'Blender jar', [[0, 0, 1], [0.043, 0, 1], [0.046, 0.004], [0.049, 0.02], [0.056, 0.09], [0.0655, 0.215], [0.067, 0.226]], [[0.0655, 0.2265], [0.063, 0.215], [0.0535, 0.09], [0.0462, 0.024], [0.042, 0.013], [0.034, 0.0085], [0, 0.007]]),
  V('highball', 'Tall glass', [[0, 0, 1], [0.0285, 0, 1], [0.0305, 0.003], [0.0315, 0.012], [0.0355, 0.148], [0.0352, 0.1495]], [[0.0342, 0.1495], [0.0336, 0.147], [0.0293, 0.02], [0.0275, 0.0135], [0.021, 0.0115], [0, 0.011]]),
  V('tumbler', 'Tumbler', [[0, 0, 1], [0.0345, 0, 1], [0.0375, 0.003], [0.039, 0.012], [0.042, 0.092], [0.0415, 0.0935]], [[0.0402, 0.0935], [0.0394, 0.091], [0.0362, 0.022], [0.034, 0.015], [0.027, 0.0125], [0, 0.012]]),
  V('smoothie', 'Milkshake glass', [[0, 0, 1], [0.034, 0, 1], [0.0355, 0.0025], [0.03, 0.007], [0.0165, 0.016], [0.017, 0.022], [0.0255, 0.04], [0.031, 0.08], [0.04, 0.17], [0.0398, 0.1715]], [[0.0386, 0.1715], [0.038, 0.169], [0.0288, 0.08], [0.023, 0.044], [0.017, 0.032], [0.008, 0.0275], [0, 0.027]]),
  V('wineglass', 'Wine glass', [[0, 0, 1], [0.036, 0, 1], [0.0365, 0.0016], [0.03, 0.0036], [0.01, 0.0085], [0.0045, 0.02], [0.0042, 0.075], [0.0075, 0.089], [0.024, 0.099], [0.0395, 0.122], [0.0428, 0.15], [0.0365, 0.202], [0.036, 0.203]], [[0.035, 0.203], [0.0352, 0.2], [0.0405, 0.15], [0.0372, 0.1235], [0.0225, 0.1025], [0.009, 0.0955], [0, 0.0945]]),
  V('cocktail', 'Cocktail glass', [[0, 0, 1], [0.038, 0, 1], [0.0385, 0.0016], [0.03, 0.0036], [0.009, 0.009], [0.0045, 0.022], [0.0042, 0.085], [0.0085, 0.0935], [0.0585, 0.1545], [0.0582, 0.156]], [[0.057, 0.156], [0.0555, 0.1545], [0.0095, 0.099], [0.004, 0.0965], [0, 0.096]]),
  V('mug', 'Mug', [[0, 0.002, 1], [0.03, 0.002, 1], [0.034, 0, 0], [0.0385, 0.003], [0.041, 0.012], [0.0415, 0.088], [0.0412, 0.0935]], [[0.0385, 0.0935], [0.0372, 0.088], [0.0368, 0.014], [0.0335, 0.0085], [0.025, 0.0065], [0, 0.006]], { glass: false, mat: 'porcelain' }),
  V('bowl', 'Glass bowl', [[0, 0, 1], [0.045, 0, 1], [0.05, 0.002], [0.07, 0.014], [0.096, 0.05], [0.112, 0.103], [0.1145, 0.1065]], [[0.1115, 0.1075], [0.1085, 0.103], [0.0925, 0.052], [0.067, 0.0185], [0.045, 0.0075], [0, 0.005]]),
  V('steelbowl', 'Mixing bowl', [[0, 0, 1], [0.05, 0, 1], [0.058, 0.002], [0.085, 0.018], [0.112, 0.06], [0.122, 0.115], [0.1285, 0.117], [0.1295, 0.1185]], [[0.128, 0.1205], [0.1195, 0.1185], [0.109, 0.061], [0.083, 0.021], [0.058, 0.0055], [0, 0.003]], { glass: false, mat: 'steel' }),
  V('plate', 'Plate', [[0, 0.003, 1], [0.062, 0.003, 1], [0.066, 0, 0], [0.071, 0.002], [0.095, 0.011], [0.133, 0.0195], [0.135, 0.021]], [[0.133, 0.0232], [0.095, 0.0148], [0.082, 0.0085], [0.07, 0.0067], [0, 0.0065]], { glass: false, mat: 'porcelain' }),
  V('pastabowl', 'Pasta bowl', [[0, 0.003, 1], [0.05, 0.003, 1], [0.054, 0, 0], [0.06, 0.003], [0.09, 0.026], [0.103, 0.039], [0.132, 0.045], [0.134, 0.0465]], [[0.132, 0.049], [0.103, 0.0435], [0.0875, 0.0305], [0.058, 0.009], [0.045, 0.0068], [0, 0.0065]], { glass: false, mat: 'porcelain' }),
  V('tin', 'Cake tin', [[0, 0, 1], [0.0935, 0, 1], [0.0965, 0.0025], [0.0985, 0.012], [0.1, 0.068], [0.1035, 0.069], [0.1042, 0.0705]], [[0.1025, 0.072], [0.0978, 0.0705], [0.0958, 0.012], [0.0935, 0.0045], [0.09, 0.003], [0, 0.003]], { glass: false, mat: 'steel' }),
  V('pot', 'Saucepan', [[0, 0, 1], [0.1, 0, 1], [0.107, 0.003], [0.11, 0.012], [0.11, 0.142], [0.1135, 0.1445], [0.1135, 0.1465]], [[0.111, 0.1475], [0.1065, 0.143], [0.1062, 0.014], [0.103, 0.0075], [0.096, 0.0058], [0, 0.0055]], { glass: false, mat: 'steel' }),
  V('jug', 'Carafe', [[0, 0, 1], [0.045, 0, 1], [0.0485, 0.003], [0.053, 0.022], [0.052, 0.06], [0.036, 0.11], [0.0265, 0.15], [0.0275, 0.18], [0.0345, 0.205], [0.0345, 0.2065]], [[0.0325, 0.206], [0.025, 0.18], [0.0238, 0.15], [0.0332, 0.109], [0.0492, 0.06], [0.05, 0.023], [0.045, 0.01], [0.036, 0.008], [0, 0.0075]]),
];
export const vesselById = (id) => VESSELS.find((v) => v.id === id) || VESSELS[1];

const cache = new Map();
// { nr, ny, h, y0, data, well, bottom, rim, inner[64], ring (closed outline), R, H, ml }
export function shapeOf(id, cells = 24576) {
  if (cache.has(id)) return cache.get(id);
  const v = vesselById(id), o = smooth(v.out), n = smooth(v.inn), ring = [...o, ...n], R = max(...ring.map((p) => p[0])), H = max(...ring.map((p) => p[1])), pad = 0.004;
  let h = sqrt(((R + pad) * (H + 2 * pad)) / cells), nr, ny; for (;;) { nr = ceil((R + pad) / h) + 1; ny = ceil((H + 2 * pad) / h) + 1; if (nr * ny <= cells) break; h *= 1.01; }
  const data = new Float32Array(nr * ny), y0 = -pad, rim = v.inn[0][1], hollow = [...n, [0, rim]], well = new Float32Array(nr * ny);      // well: how far a point in the hollow is from its wall; all that is not hollow counts as wall
  for (let j = 0, q = 0; j < ny; j++) for (let i = 0; i < nr; i++, q++) {
    const x = i * h, y = y0 + j * h; let d = 1e9, inside = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
      const [px, py] = ring[b], [qx, qy] = ring[a];
      if (qy > y !== py > y && x < ((px - qx) * (y - qy)) / (py - qy) + qx) inside = !inside;
      if (px === 0 && qx === 0) continue;      // the axis is not a surface
      const ex = qx - px, ey = qy - py, t = max(0, min(1, ((x - px) * ex + (y - py) * ey) / (ex * ex + ey * ey || 1e-12))); d = min(d, hypot(x - px - ex * t, y - py - ey * t));
    }
    data[q] = inside ? -d : d; let e = 1e9, open = y >= rim;
    for (let a = 0, b = hollow.length - 1; a < hollow.length; b = a++) {
      const [px, py] = hollow[b], [qx, qy] = hollow[a]; if (y < rim && qy > y !== py > y && x < ((px - qx) * (y - qy)) / (py - qy) + qx) open = !open; if (a === 0 || a === hollow.length - 1) continue;      // neither the axis nor the opening is a wall
      const ex = qx - px, ey = qy - py, t = max(0, min(1, ((x - px) * ex + (y - py) * ey) / (ex * ex + ey * ey || 1e-12))); e = min(e, hypot(x - px - ex * t, y - py - ey * t));
    }
    well[q] = open ? e : -e;
  }
  const bottom = v.inn[v.inn.length - 1][1], inner = new Float32Array(64); let ml = 0;
  for (let k = 0; k < 64; k++) { const y = bottom + ((rim - bottom) * k) / 63; let r = 0; for (let a = 1; a < n.length; a++) { const [r0, a0] = n[a - 1], [r1, a1] = n[a]; if ((a0 - y) * (a1 - y) <= 0 && a0 !== a1) r = max(r, r0 + ((r1 - r0) * (y - a0)) / (a1 - a0)); } inner[k] = r; ml += (PI * r * r * (rim - bottom)) / 63 * 1e6; }
  const s = { id, nr, ny, h, y0, data, well, bottom, rim, inner, ring, R, H, ml }; cache.set(id, s); return s;
}

// Turned mesh for opaque ware.
export function latheMesh(id, seg = 72) {
  const { ring } = shapeOf(id), n = ring.length, pos = [], nrm = [], idx = [];
  for (let i = 0; i < n; i++) {
    const a = ring[max(0, i - 1)], b = ring[min(n - 1, i + 1)], c = ring[i], tx = b[0] - a[0], ty = b[1] - a[1], l = hypot(tx, ty) || 1, nr = ty / l, ny = -tx / l;
    for (let s = 0; s <= seg; s++) { const t = (s / seg) * 2 * PI; pos.push(c[0] * cos(t), c[1], c[0] * sin(t)); nrm.push(nr * cos(t), ny, nr * sin(t)); }
  }
  for (let i = 0; i < n - 1; i++) for (let s = 0; s < seg; s++) { const a = i * (seg + 1) + s, b = a + seg + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint32Array(idx) };
}
export const inside = (id, y) => { const s = shapeOf(id), t = ((y - s.bottom) / (s.rim - s.bottom)) * 63; if (t < 0 || t > 63) return 0; const a = min(62, Math.floor(t)); return s.inner[a] + (s.inner[a + 1] - s.inner[a]) * (t - a); };

// The same outline for the picture, finer and with smooth normals: distance, 1 inside the hollow, and the normal in (r, y).
const profiles = new Map();
export function glassProfile(id, nr = 128, ny = 256) {
  if (profiles.has(id)) return profiles.get(id); const v = vesselById(id), { ring, R, H, rim, bottom } = shapeOf(id), n = ring.length, pad = 0.006, W = R + pad, y0 = -pad, T = H + 2 * pad, data = new Float32Array(nr * ny * 4), io = smooth(v.out).length;
  const seg = ring.map((p, i) => { const q = ring[(i + 1) % n], x = q[0] - p[0], y = q[1] - p[1], l = hypot(x, y) || 1; return [y / l, -x / l, l]; });      // points out of the glass
  const at = ring.map((_, i) => { const a = seg[(i + n - 1) % n], b = seg[i], c = a[0] * b[0] + a[1] * b[1]; if (c < 0.6 || a[2] < 1e-7 || b[2] < 1e-7) return null; const x = a[0] + b[0], y = a[1] + b[1], l = hypot(x, y); return [x / l, y / l]; });
  for (let j = 0, q = 0; j < ny; j++) for (let i = 0; i < nr; i++, q += 4) {
    const x = (i / (nr - 1)) * W, y = y0 + (j / (ny - 1)) * T; let d = 1e9, inside_ = false, nx = 0, nY = 1, near = 0;
    for (let a = 0; a < n; a++) {
      const [px, py] = ring[a], b = (a + 1) % n, [qx, qy] = ring[b]; if (qy > y !== py > y && x < ((px - qx) * (y - qy)) / (py - qy) + qx) inside_ = !inside_; if (px === 0 && qx === 0) continue;
      const ex = qx - px, ey = qy - py, t = max(0, min(1, ((x - px) * ex + (y - py) * ey) / (ex * ex + ey * ey || 1e-12))), e = hypot(x - px - ex * t, y - py - ey * t);
      if (e < d - 1e-9) { d = e; near = a; const m = at[a] || seg[a], o = at[b] || seg[a], u = m[0] + (o[0] - m[0]) * t, w = m[1] + (o[1] - m[1]) * t, l = hypot(u, w) || 1; nx = u / l; nY = w / l; }
    }
    // the hollow reaches up to the rim and out to the middle of the wall
    const hollow = near >= io && y > bottom * 0.4 && y < rim + 0.0004 ? 1 : 0; data.set([inside_ ? -d : d, hollow, nx, nY], q);
  }
  const s = { id, nr, ny, W, y0, T, data, R, H }; profiles.set(id, s); return s;
}
