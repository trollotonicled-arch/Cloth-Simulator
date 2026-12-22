// Sculpted colliders: signed distance functions baked to a grid that both the solver
// (trilinear lookups) and the renderer (surface nets) consume.

const { sqrt, abs, max, min, sin, cos, exp } = Math;

const len = (x, y, z) => sqrt(x * x + y * y + z * z);
const smin = (a, b, k) => {
  const h = max(k - abs(a - b), 0) / k;
  return min(a, b) - h * h * k * 0.25;
};
const smax = (a, b, k) => -smin(-a, -b, k);
const ellipsoid = (x, y, z, rx, ry, rz) => {
  const k0 = len(x / rx, y / ry, z / rz);
  const k1 = len(x / (rx * rx), y / (ry * ry), z / (rz * rz));
  return k1 < 1e-9 ? -min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
};
const capsule = (px, py, pz, ax, ay, az, bx, by, bz, ra, rb) => {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / (dx * dx + dy * dy + dz * dz)));
  return len(px - ax - dx * t, py - ay - dy * t, pz - az - dz * t) - (ra + (rb - ra) * t);
};
const roundedCylinder = (x, y, z, r, h, k) => {
  const qx = sqrt(x * x + z * z) - (r - k), qy = abs(y) - (h - k);
  return min(max(qx, qy), 0) + sqrt(max(qx, 0) ** 2 + max(qy, 0) ** 2) - k;
};

// Classical bust. Origin at the underside of the socle, facing +z. The head is built around
// the eye line: chin 0.115 below it, crown 0.12 above.
function bust(x, y, z) {
  const ax = abs(x), Y = y - 0.515;
  // cranium, face, jaw
  let d = ellipsoid(x, Y - 0.032, z + 0.014, 0.076, 0.086, 0.096);
  d = smin(d, ellipsoid(x, Y + 0.03, z - 0.018, 0.061, 0.078, 0.066), 0.04);
  d = smin(d, capsule(ax, Y, z, 0.052, -0.04, -0.012, 0.02, -0.096, 0.05, 0.02, 0.019), 0.035);
  d = smin(d, ellipsoid(x, Y + 0.101, z - 0.062, 0.02, 0.0165, 0.018), 0.022);              // chin
  d = smin(d, ellipsoid(ax - 0.037, Y + 0.026, z - 0.05, 0.022, 0.02, 0.022), 0.03);         // cheekbone
  d = smin(d, capsule(ax, Y, z, 0.01, 0.022, 0.081, 0.044, 0.02, 0.062, 0.009, 0.008), 0.02); // brow
  d = smax(d, -ellipsoid(ax - 0.031, Y - 0.001, z - 0.092, 0.018, 0.0105, 0.019), 0.02);      // socket
  d = smin(d, ellipsoid(ax - 0.0305, Y - 0.0005, z - 0.0615, 0.0145, 0.0115, 0.0145), 0.005); // eyelid
  d = smin(d, capsule(x, Y, z, 0, 0.016, 0.082, 0, -0.032, 0.103, 0.0065, 0.0088), 0.015);    // nose
  d = smin(d, ellipsoid(ax - 0.0105, Y + 0.036, z - 0.0915, 0.0072, 0.0062, 0.0085), 0.007);
  d = smin(d, ellipsoid(x, Y + 0.0605, z - 0.08, 0.0205, 0.0052, 0.0105), 0.007);             // lips
  d = smin(d, ellipsoid(x, Y + 0.0715, z - 0.0785, 0.017, 0.006, 0.0105), 0.007);
  d = smax(d, -capsule(ax, Y, z, 0, -0.0658, 0.094, 0.021, -0.0645, 0.082, 0.0014, 0.001), 0.006);
  d = smin(d, ellipsoid(ax - 0.077, Y + 0.012, z + 0.012, 0.0075, 0.027, 0.0165), 0.008);     // ear
  // hair swept back from the forehead into a knot
  const back = 0.664 * (Y + 0.012) - 0.75 * (z - 0.004);
  let hair = ellipsoid(x, Y - 0.042, z + 0.024, 0.0865, 0.092, 0.104);
  hair += 0.0022 * sin(210 * (0.55 * ax + 0.32 * Y - 0.1 * z) + 5 * sin(26 * z));
  hair = smax(hair, -back, 0.012);
  d = smin(d, hair, 0.006);
  d = smin(d, ellipsoid(x, Y - 0.018, z + 0.132, 0.041, 0.04, 0.034) + 0.0018 * sin(170 * (x + 0.6 * Y)), 0.014);
  // neck set back under the jaw, shoulders, chest
  d = smin(d, capsule(x, y, z, 0, 0.45, -0.03, 0, 0.3, -0.026, 0.045, 0.054), 0.02);
  d = smin(d, capsule(ax, y, z, 0.05, 0.455, -0.032, 0.014, 0.312, 0.03, 0.009, 0.0085), 0.024);
  let t = ellipsoid(x, y - 0.212, z + 0.012, 0.162, 0.115, 0.084);
  t = smin(t, ellipsoid(ax - 0.15, y - 0.242, z + 0.018, 0.056, 0.056, 0.056), 0.06);
  t = smin(t, capsule(ax, y, z, 0, 0.36, -0.035, 0.13, 0.275, -0.026, 0.045, 0.034), 0.05);    // trapezius
  t = smin(t, capsule(ax, y, z, 0.016, 0.3, 0.036, 0.142, 0.293, 0.008, 0.0095, 0.0105), 0.022); // clavicle
  t = smin(t, ellipsoid(ax - 0.064, y - 0.178, z - 0.046, 0.056, 0.054, 0.046), 0.05);
  // the classical sweeping cut under the chest
  t = smax(t, -(y - 0.125 - 1.9 * x * x), 0.02);
  d = smin(d, t, 0.035);
  // socle
  d = smin(d, capsule(x, y, z, 0, 0.17, 0, 0, 0.07, 0, 0.05, 0.034), 0.05);
  d = smin(d, roundedCylinder(x, y - 0.026, z, 0.088, 0.026, 0.01), 0.022);
  d = min(d, roundedCylinder(x, y - 0.058, z, 0.062, 0.012, 0.01));
  return d;
}

// Tailor's dress form, hips at the origin height of the stand.
function dressform(x, y, z) {
  const ax = abs(x);
  let d = ellipsoid(x, y - 1.0, z + 0.005, 0.172, 0.16, 0.122);             // hips
  d = smin(d, ellipsoid(ax - 0.05, y - 0.97, z + 0.06, 0.09, 0.1, 0.075), 0.08);
  d = smin(d, ellipsoid(x, y - 1.19, z, 0.122, 0.16, 0.092), 0.12);          // waist
  d = smin(d, ellipsoid(x, y - 1.38, z, 0.155, 0.15, 0.1), 0.1);             // rib cage
  d = smin(d, ellipsoid(ax - 0.068, y - 1.37, z - 0.075, 0.062, 0.062, 0.05), 0.045);
  d = smin(d, ellipsoid(ax - 0.128, y - 1.485, z + 0.01, 0.062, 0.05, 0.055), 0.07);
  d = smin(d, capsule(x, y, z, 0, 1.5, -0.005, 0, 1.62, 0.002, 0.056, 0.048), 0.06);
  d = smax(d, y - 1.615, 0.012);
  d = smax(d, -(y - 0.885), 0.02);
  d = min(d, roundedCylinder(x, y - 1.63, z, 0.05, 0.012, 0.008));           // neck cap
  d = min(d, ellipsoid(x, y - 1.66, z, 0.02, 0.026, 0.02));                  // finial
  d = min(d, roundedCylinder(x, y - 0.46, z, 0.017, 0.45, 0.004));           // stand
  d = min(d, roundedCylinder(x, y - 0.02, z, 0.2, 0.016, 0.008));
  return d;
}

export const SDF_SHAPES = {
  bust: { fn: bust, min: [-0.23, -0.02, -0.19], max: [0.23, 0.67, 0.14], h: 0.0056 },
  dressform: { fn: dressform, min: [-0.26, -0.05, -0.26], max: [0.26, 1.74, 0.26], h: 0.0125 },
};

export function bakeSDF(name, scale = 1, maxCells = Infinity) {
  const s = SDF_SHAPES[name];
  let h = s.h;
  const pad = 5;
  let n;
  for (;;) {
    n = [0, 1, 2].map((a) => Math.ceil((s.max[a] - s.min[a]) / h) + pad * 2);
    if (n[0] * n[1] * n[2] <= maxCells) break;
    h *= 1.05;
  }
  const o = s.min.map((v) => v - pad * h);
  const data = new Float32Array(n[0] * n[1] * n[2]);
  let i = 0;
  for (let z = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++)
    data[i++] = s.fn(o[0] + x * h, o[1] + y * h, o[2] + z * h) * scale;
  return { n, o: o.map((v) => v * scale), h: h * scale, data };
}

// Naive surface nets with gradient normals.
export function meshSDF({ n, o, h, data }) {
  const [nx, ny, nz] = n;
  const at = (x, y, z) => data[(z * ny + y) * nx + x];
  const grad = (px, py, pz) => {
    const s = (x, y, z) => {
      const ix = min(nx - 2, max(0, Math.floor(x))), iy = min(ny - 2, max(0, Math.floor(y))), iz = min(nz - 2, max(0, Math.floor(z)));
      const fx = x - ix, fy = y - iy, fz = z - iz;
      const l = (a, b, t) => a + (b - a) * t;
      return l(l(l(at(ix, iy, iz), at(ix + 1, iy, iz), fx), l(at(ix, iy + 1, iz), at(ix + 1, iy + 1, iz), fx), fy),
        l(l(at(ix, iy, iz + 1), at(ix + 1, iy, iz + 1), fx), l(at(ix, iy + 1, iz + 1), at(ix + 1, iy + 1, iz + 1), fx), fy), fz);
    };
    const e = 0.75;
    const g = [s(px + e, py, pz) - s(px - e, py, pz), s(px, py + e, pz) - s(px, py - e, pz), s(px, py, pz + e) - s(px, py, pz - e)];
    const l = len(...g) || 1;
    return [g[0] / l, g[1] / l, g[2] / l];
  };
  const id = new Int32Array(nx * ny * nz).fill(-1);
  const pos = [], nrm = [], idx = [];
  const C = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float64Array(8);
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    let m = 0;
    for (let k = 0; k < 8; k++) { v[k] = at(x + C[k][0], y + C[k][1], z + C[k][2]); if (v[k] < 0) m |= 1 << k; }
    if (m === 0 || m === 255) continue;
    let sx = 0, sy = 0, sz = 0, c = 0;
    for (const [a, b] of E) {
      if ((v[a] < 0) === (v[b] < 0)) continue;
      const t = v[a] / (v[a] - v[b]);
      sx += C[a][0] + (C[b][0] - C[a][0]) * t; sy += C[a][1] + (C[b][1] - C[a][1]) * t; sz += C[a][2] + (C[b][2] - C[a][2]) * t; c++;
    }
    const px = x + sx / c, py = y + sy / c, pz = z + sz / c;
    id[(z * ny + y) * nx + x] = pos.length / 3;
    pos.push(o[0] + px * h, o[1] + py * h, o[2] + pz * h);
    nrm.push(...grad(px, py, pz));
  }
  const I = (x, y, z) => id[(z * ny + y) * nx + x];
  const quad = (a, b, c, d, flip) => flip ? idx.push(a, c, b, a, d, c) : idx.push(a, b, c, a, c, d);
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
    const s = at(x, y, z) < 0;
    if (s !== at(x + 1, y, z) < 0) quad(I(x, y - 1, z - 1), I(x, y, z - 1), I(x, y, z), I(x, y - 1, z), !s);
    if (s !== at(x, y + 1, z) < 0) quad(I(x - 1, y, z - 1), I(x - 1, y, z), I(x, y, z), I(x, y, z - 1), !s);
    if (s !== at(x, y, z + 1) < 0) quad(I(x - 1, y - 1, z), I(x, y - 1, z), I(x, y, z), I(x - 1, y, z), !s);
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint32Array(idx) };
}
