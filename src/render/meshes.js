// Render meshes for collider primitives. Shapes are drawn a hair smaller than the solver
// sees them, which hides the contact gap.
import { utensilMesh } from '../food/utensils.js';
import { bakeSDF, meshSDF } from '../sim/sdf.js';
import { latheMesh } from '../food/vessels.js';

function grid(nu, nv, f) {
  const pos = [], nrm = [], idx = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const [p, n] = f(i / nu, j / nv); pos.push(...p); nrm.push(...n); }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint32Array(idx) };
}
const { PI, sin, cos } = Math;

// Surface of revolution from a profile [(radius, y, normalRadius, normalY)], top to bottom.
const lathe = (prof, seg = 96) => grid(seg, prof.length - 1, (u, v) => {
  const [r, y, nr, ny] = prof[Math.round(v * (prof.length - 1))], a = -u * 2 * PI;
  return [[r * cos(a), y, r * sin(a)], [nr * cos(a), ny, nr * sin(a)]];
});

export function meshFor(c) {
  const d = c.dims;
  if (c.type === 0) return grid(96, 64, (u, v) => { const a = -u * 2 * PI, b = v * PI, n = [sin(b) * cos(a), cos(b), sin(b) * sin(a)]; return [n.map((x) => x * d[0]), n]; });
  if (c.type === 1) {
    // rounded box: six faces of a subdivided cube pushed onto the rounded surface
    const parts = [], N = 10, r = d[3], h = [d[0] - r, d[1] - r, d[2] - r];
    const coord = (t) => { // dense near the rounded edges
      const k = [0, 0.3, 0.55, 0.7, 0.85, 1][Math.min(5, Math.abs(Math.round((t - 0.5) * 10)))]; return Math.sign(t - 0.5) * k; };
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) parts.push(grid(N, N, (u, v) => {
      const q = [0, 0, 0], b = (ax + 1) % 3, e = (ax + 2) % 3, ta = coord(u) * s, tb = coord(v);
      // |t| in (0.55..1] spans the rounding, below that the flat part
      const f = (t, H) => { const a = Math.abs(t); return a <= 0.55 ? [(t / 0.55) * H, 0] : [Math.sign(t) * H, Math.sign(t) * Math.tan(((a - 0.55) / 0.45) * PI / 4)]; };
      const [pb, nb] = f(ta, h[b]), [pe, ne] = f(tb, h[e]);
      const n = [0, 0, 0]; n[ax] = s; n[b] = nb; n[e] = ne; const l = Math.hypot(...n); n.forEach((x, i) => (n[i] = x / l));
      q[ax] = s * h[ax]; q[b] = pb; q[e] = pe;
      return [q.map((x, i) => x + n[i] * r), n];
    }));
    return merge(parts);
  }
  if (c.type === 2) {
    const p = []; for (let i = 0; i <= 16; i++) { const a = (i / 16) * PI / 2; p.push([d[0] * sin(a), d[1] + d[0] * cos(a), sin(a), cos(a)]); }
    for (let i = 0; i <= 16; i++) { const a = PI / 2 + (i / 16) * PI / 2; p.push([d[0] * sin(a), -d[1] + d[0] * cos(a), sin(a), cos(a)]); }
    return lathe(p, 40);
  }
  if (c.type === 3) return grid(144, 32, (u, v) => { const a = u * 2 * PI, b = v * 2 * PI, n = [cos(b) * cos(a), sin(b), cos(b) * sin(a)]; return [[d[0] * cos(a) + n[0] * d[1], n[1] * d[1], d[0] * sin(a) + n[2] * d[1]], n]; });
  if (c.type === 4) {
    const [R, H, r] = d, p = [[0, H, 0, 1]];
    for (let i = 0; i <= 8; i++) { const a = (i / 8) * PI / 2; p.push([R - r + r * sin(a), H - r + r * cos(a), sin(a), cos(a)]); }
    for (let i = 0; i <= 8; i++) { const a = PI / 2 + (i / 8) * PI / 2; p.push([R - r + r * sin(a), -H + r + r * cos(a), sin(a), cos(a)]); }
    p.push([0, -H, 0, -1]);
    return lathe(p, 96);
  }
  if (c.type === 6) return latheMesh(c.vessel, 96);
  if (c.type === 8) return utensilMesh(c.shape);
  return meshSDF(bakeSDF(c.sdf, c.scale));
}

function merge(parts) {
  let nv = 0, ni = 0; for (const p of parts) { nv += p.pos.length; ni += p.idx.length; }
  const r = { pos: new Float32Array(nv), nrm: new Float32Array(nv), idx: new Uint32Array(ni) };
  let v = 0, i = 0;
  for (const p of parts) { r.pos.set(p.pos, v); r.nrm.set(p.nrm, v); for (let k = 0; k < p.idx.length; k++) r.idx[i + k] = p.idx[k] + v / 3; v += p.pos.length; i += p.idx.length; }
  return r;
}
