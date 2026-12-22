// Closed triangle meshes for food: made from a distance function, cut by planes (with proper caps), split into loose
// parts and weighed. A mesh is { pos, nrm, tri, tag } plus thin parts like leaves in `deco`; tag -1 is skin, others are cuts.
import { meshSDF } from '../sim/sdf.js';

const { abs, max, min, floor, ceil, cbrt, hypot } = Math;

// Samples f / |grad f| on a grid of at most `cells` cells: a distance near the surface, whatever f is.
export function bakeField(f, lo, hi, cells, pad = 2) {
  const ext = lo.map((v, a) => hi[a] - v); let h = cbrt((ext[0] * ext[1] * ext[2]) / cells), n;
  for (;;) { n = ext.map((e) => ceil(e / h) + 1 + pad * 2); if (n[0] * n[1] * n[2] <= cells) break; h *= 1.03; }
  const o = lo.map((v, a) => (v + hi[a]) / 2 - ((n[a] - 1) * h) / 2), data = new Float32Array(n[0] * n[1] * n[2]), e = h * 0.35;
  for (let z = 0, i = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++, i++) {
    const X = o[0] + x * h, Y = o[1] + y * h, Z = o[2] + z * h, v = f(X, Y, Z);
    const g = hypot(f(X + e, Y, Z) - f(X - e, Y, Z), f(X, Y + e, Z) - f(X, Y - e, Z), f(X, Y, Z + e) - f(X, Y, Z - e)) / (2 * e);
    data[i] = v / max(g, 0.25);
  }
  return { n, o, h, data };
}

// The same for a function that already is a distance.
export function plainField(f, lo, hi, cells) {
  const ext = lo.map((v, a) => hi[a] - v); let h = cbrt((ext[0] * ext[1] * ext[2]) / cells), n; for (;;) { n = ext.map((e) => ceil(e / h) + 5); if (n[0] * n[1] * n[2] <= cells) break; h *= 1.03; }
  const o = lo.map((v, a) => (v + hi[a]) / 2 - ((n[a] - 1) * h) / 2), data = new Float32Array(n[0] * n[1] * n[2]); for (let z = 0, i = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++, i++) data[i] = f(o[0] + x * h, o[1] + y * h, o[2] + z * h); return { n, o, h, data };
}
export function meshField(f, lo, hi, cells) {
  const g = bakeField(f, lo, hi, cells), m = meshSDF(g), P = m.pos, N = m.nrm, e = g.h * 0.12;
  for (let i = 0; i < P.length; i += 3) {
    for (let k = 0; k < 4; k++) {      // slide onto the true surface; the last round only fetches the normal
      const x = P[i], y = P[i + 1], z = P[i + 2], a = f(x + e, y, z) - f(x - e, y, z), b = f(x, y + e, z) - f(x, y - e, z), c = f(x, y, z + e) - f(x, y, z - e), l = hypot(a, b, c) || 1e-9;
      if (k === 3) { N[i] = a / l; N[i + 1] = b / l; N[i + 2] = c / l; break; }
      const s = max(-0.4 * g.h, min(0.4 * g.h, (f(x, y, z) / l) * 2 * e)); P[i] -= (a / l) * s; P[i + 1] -= (b / l) * s; P[i + 2] -= (c / l) * s;
    }
  }
  const out = { pos: P, nrm: N, tri: m.idx, tag: new Int16Array(m.idx.length / 3).fill(-1), deco: null };
  if (measure(out).vol < 0) for (let i = 0; i < out.tri.length; i += 3) { const t = out.tri[i]; out.tri[i] = out.tri[i + 1]; out.tri[i + 1] = t; }
  return out;
}

// Volume, centre and inertia (about the centre, unit density) of a closed mesh, summed over tetrahedra.
export function measure({ pos: P, tri: T }) {
  const o = [P[0] || 0, P[1] || 0, P[2] || 0]; let V = 0; const C = [0, 0, 0], S = [0, 0, 0, 0, 0, 0];      // second moments xx yy zz xy xz yz
  for (let i = 0; i < T.length; i += 3) {
    const q = [0, 1, 2].map((k) => { const v = T[i + k] * 3; return [P[v] - o[0], P[v + 1] - o[1], P[v + 2] - o[2]]; }), [a, b, c] = q;
    const d = (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    V += d; const s = [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]]; for (let k = 0; k < 3; k++) C[k] += (d * s[k]) / 4;
    const m = (i_, j) => (d / 20) * (a[i_] * a[j] + b[i_] * b[j] + c[i_] * c[j] + s[i_] * s[j]);
    S[0] += m(0, 0); S[1] += m(1, 1); S[2] += m(2, 2); S[3] += m(0, 1); S[4] += m(0, 2); S[5] += m(1, 2);
  }
  if (!V) return { vol: 0, c: o, I: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const c = C.map((v) => v / V), xx = S[0] - V * c[0] * c[0], yy = S[1] - V * c[1] * c[1], zz = S[2] - V * c[2] * c[2], xy = S[3] - V * c[0] * c[1], xz = S[4] - V * c[0] * c[2], yz = S[5] - V * c[1] * c[2];
  return { vol: V, c: c.map((v, a) => v + o[a]), I: [yy + zz, -xy, -xz, -xy, xx + zz, -yz, -xz, -yz, xx + yy] };
}

export function inverse(m) {
  const a = m[4] * m[8] - m[5] * m[7], b = m[5] * m[6] - m[3] * m[8], c = m[3] * m[7] - m[4] * m[6], d = 1 / (m[0] * a + m[1] * b + m[2] * c);
  return [a * d, (m[2] * m[7] - m[1] * m[8]) * d, (m[1] * m[5] - m[2] * m[4]) * d, b * d, (m[0] * m[8] - m[2] * m[6]) * d, (m[2] * m[3] - m[0] * m[5]) * d, c * d, (m[1] * m[6] - m[0] * m[7]) * d, (m[0] * m[4] - m[1] * m[3]) * d];
}

// ---------------------------------------------------------- triangulation --
// Ear clipping. Holes are joined to the outline by a bridge first. p: flat xy pairs, loops: arrays of point indices.
const cross2 = (p, a, b, c) => (p[b * 2] - p[a * 2]) * (p[c * 2 + 1] - p[a * 2 + 1]) - (p[b * 2 + 1] - p[a * 2 + 1]) * (p[c * 2] - p[a * 2]);
const areaOf = (p, l) => { let s = 0; for (let i = 0, j = l.length - 1; i < l.length; j = i++) s += p[l[j] * 2] * p[l[i] * 2 + 1] - p[l[i] * 2] * p[l[j] * 2 + 1]; return s / 2; };
const holds = (p, l, x, y) => { let r = false; for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const ax = p[l[i] * 2], ay = p[l[i] * 2 + 1], bx = p[l[j] * 2], by = p[l[j] * 2 + 1]; if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) r = !r; } return r; };

export function triangulate(p, loops) {
  const out = [], rings = loops.filter((l) => l.length > 2).map((l) => ({ l, a: areaOf(p, l) })), outer = rings.filter((r) => r.a > 0), holes = rings.filter((r) => r.a < 0);
  for (const o of outer) o.holes = [];
  for (const h of holes) {
    const x = p[h.l[0] * 2], y = p[h.l[0] * 2 + 1]; let best = null; for (const o of outer) if (o.a > -h.a && holds(p, o.l, x, y) && (!best || o.a < best.a)) best = o;
    if (best) best.holes.push(h.l);
  }
  for (const o of outer) {
    let ring = o.l.slice();
    for (const h of o.holes.sort((a, b) => max(...b.map((i) => p[i * 2])) - max(...a.map((i) => p[i * 2])))) {
      // from the rightmost point of the hole to the nearest outline point that it can see
      let s = 0; for (let i = 1; i < h.length; i++) if (p[h[i] * 2] > p[h[s] * 2]) s = i;
      const m = h[s], order = ring.map((v, i) => [hypot(p[v * 2] - p[m * 2], p[v * 2 + 1] - p[m * 2 + 1]), i]).sort((a, b) => a[0] - b[0]); let at = order[0][1];
      for (const [, i] of order.slice(0, 60)) { let ok = true; const a = m, b = ring[i]; for (const l of [ring, h]) for (let k = 0, j = l.length - 1; ok && k < l.length; j = k++) { const c = l[j], d = l[k]; if (c === a || d === a || c === b || d === b) continue; if (cross2(p, a, b, c) > 0 !== cross2(p, a, b, d) > 0 && cross2(p, c, d, a) > 0 !== cross2(p, c, d, b) > 0) ok = false; } if (ok) { at = i; break; } }
      ring = [...ring.slice(0, at + 1), ...h.slice(s), ...h.slice(0, s + 1), ...ring.slice(at)];
    }
    // flat ears are kept as well: dropping one would leave a gap in the skin
    let n = ring.length; const nx = new Int32Array(n), pv = new Int32Array(n); for (let i = 0; i < n; i++) { nx[i] = (i + 1) % n; pv[i] = (i + n - 1) % n; }
    const refl = new Uint8Array(n), isRefl = (i) => cross2(p, ring[pv[i]], ring[i], ring[nx[i]]) <= 0; for (let i = 0; i < n; i++) refl[i] = isRefl(i) ? 1 : 0;
    const ear = (i) => {
      const a = ring[pv[i]], b = ring[i], c = ring[nx[i]]; if (cross2(p, a, b, c) <= 1e-16) return false;
      for (let k = nx[nx[i]]; k !== pv[i]; k = nx[k]) { if (!refl[k]) continue; const v = ring[k]; if (v === a || v === b || v === c) continue; if (cross2(p, a, b, v) >= 0 && cross2(p, b, c, v) >= 0 && cross2(p, c, a, v) >= 0) return false; }
      return true;
    };
    let i = 0, stall = 0;
    while (n > 3) {
      if (ear(i) || stall > n) { out.push(ring[pv[i]], ring[i], ring[nx[i]]); const a = pv[i], b = nx[i]; nx[a] = b; pv[b] = a; n--; refl[a] = isRefl(a) ? 1 : 0; refl[b] = isRefl(b) ? 1 : 0; i = nx[b]; stall = 0; }
      else { i = nx[i]; stall++; }
    }
    out.push(ring[pv[i]], ring[i], ring[nx[i]]);
  }
  return out;
}

// ----------------------------------------------------------------- cutting --
const pack = (P, N, tri, tag) => {      // keeps only the points in use
  const map = new Map(), pos = [], nrm = [], t = new Uint32Array(tri.length);
  for (let i = 0; i < tri.length; i++) { const v = tri[i]; let k = map.get(v); if (k === undefined) { k = map.size; map.set(v, k); pos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); nrm.push(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]); } t[i] = k; }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), tri: t, tag: Int16Array.from(tag) };
};

function clip(m, n, d, id, cap) {
  const { pos: P0, nrm: N0, tri: T, tag: G } = m, nv = P0.length / 3, s = new Float32Array(nv); let a = 0, b = 0;
  for (let i = 0; i < nv; i++) { let v = n[0] * P0[i * 3] + n[1] * P0[i * 3 + 1] + n[2] * P0[i * 3 + 2] - d; if (abs(v) < 1e-7) v = 1e-7; s[i] = v; v < 0 ? a++ : b++; }
  if (!a || !b) return a ? [m, null] : [null, m];
  const P = Array.from(P0), N = Array.from(N0), A = [], B = [], ga = [], gb = [], edge = new Map(), next = new Map();
  const at = (i, j) => {
    const lo = min(i, j), hi = max(i, j), key = lo * nv + hi; let v = edge.get(key); if (v !== undefined) return v;
    const t = s[lo] / (s[lo] - s[hi]); v = P.length / 3; edge.set(key, v);
    for (let k = 0; k < 3; k++) P.push(P[lo * 3 + k] + (P[hi * 3 + k] - P[lo * 3 + k]) * t);
    const q = [0, 1, 2].map((k) => N[lo * 3 + k] + (N[hi * 3 + k] - N[lo * 3 + k]) * t), l = hypot(...q) || 1; N.push(q[0] / l, q[1] / l, q[2] / l); return v;
  };
  const link = (i, j) => { const l = next.get(i); if (l) l.push(j); else next.set(i, [j]); };
  for (let q = 0; q < T.length; q += 3) {
    const v = [T[q], T[q + 1], T[q + 2]], g = G[q / 3], c = (s[v[0]] < 0) + (s[v[1]] < 0) + (s[v[2]] < 0);
    if (c === 3) { A.push(...v); ga.push(g); continue; } if (!c) { B.push(...v); gb.push(g); continue; }
    const lone = v.findIndex((i) => s[i] < 0 === (c === 1)), i = v[lone], j = v[(lone + 1) % 3], k = v[(lone + 2) % 3], p = at(i, j), r = at(i, k), [X, gx, Y, gy] = c === 1 ? [A, ga, B, gb] : [B, gb, A, ga];
    X.push(i, p, r); gx.push(g); Y.push(p, j, k, p, k, r); gy.push(g, g);
    c === 1 ? link(r, p) : link(p, r);      // the cap of the near side runs the other way round
  }
  if (cap) {
    const u0 = abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], c = n[0] * u0[0] + n[1] * u0[1] + n[2] * u0[2]; let u = u0.map((v, k) => v - n[k] * c); const ul = hypot(...u); u = u.map((v) => v / ul);
    const w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]], ids = [], loops = [], num = new Map(), xy = [];
    const point = (v) => { let k = num.get(v); if (k === undefined) { k = ids.length; num.set(v, k); ids.push(v); xy.push(P[v * 3] * u[0] + P[v * 3 + 1] * u[1] + P[v * 3 + 2] * u[2], P[v * 3] * w[0] + P[v * 3 + 1] * w[1] + P[v * 3 + 2] * w[2]); } return k; };
    for (const start of next.keys()) for (;;) {
      if (!next.get(start)?.length) break; const l = []; let v = start; do { l.push(point(v)); const q = next.get(v); if (!q?.length) break; v = q.pop(); } while (v !== start && l.length < 1e5);
      if (v === start) loops.push(l);
    }
    const t = triangulate(xy, loops);
    for (let i = 0; i < t.length; i += 3) { const x = ids[t[i]], y = ids[t[i + 1]], z = ids[t[i + 2]]; A.push(x, y, z); ga.push(id); B.push(x, z, y); gb.push(id); }
  }
  return [A.length ? pack(P, N, A, ga) : null, B.length ? pack(P, N, B, gb) : null];
}

// Loose parts. An inside-out shell is a hollow and stays with the part around it.
function parts(m) {
  const nv = m.pos.length / 3, up = new Int32Array(nv).map((_, i) => i), root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; }, T = m.tri;
  for (let i = 0; i < T.length; i += 3) { const a = root(T[i]); up[root(T[i + 1])] = a; up[root(T[i + 2])] = a; }
  const by = new Map(); for (let i = 0; i < T.length; i += 3) { const r = root(T[i]); let q = by.get(r); if (!q) by.set(r, (q = { tri: [], tag: [] })); q.tri.push(T[i], T[i + 1], T[i + 2]); q.tag.push(m.tag[i / 3]); }
  if (by.size < 2) return [m];
  const all = [...by.values()].map((q) => { const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (const v of q.tri) for (let k = 0; k < 3; k++) { lo[k] = min(lo[k], m.pos[v * 3 + k]); hi[k] = max(hi[k], m.pos[v * 3 + k]); } return { ...q, lo, hi, vol: measure({ pos: m.pos, tri: q.tri }).vol }; });
  const solid = all.filter((q) => q.vol > 1e-12); if (!solid.length) return [m];
  for (const h of all) if (h.vol <= 1e-12) { let best = null; for (const s of solid) if (s.lo.every((v, k) => v <= h.lo[k] + 1e-6) && s.hi.every((v, k) => v >= h.hi[k] - 1e-6) && (!best || s.vol < best.vol)) best = s; if (best && h.vol < -1e-12) { best.more = [...(best.more || []), h]; } }
  return solid.map((s) => pack(m.pos, m.nrm, [...s.tri, ...(s.more || []).flatMap((h) => h.tri)], [...s.tag, ...(s.more || []).flatMap((h) => h.tag)]));
}

// A plane between two parts of the same body, so that each one's distance field forgets about the other.
function between(a, b) {
  const ca = measure(a).c, cb = measure(b).c, n = cb.map((v, k) => v - ca[k]), l = hypot(...n); if (l < 1e-6) return null; n.forEach((v, k) => { n[k] = v / l; });
  let hi = -1e9, lo = 1e9; for (let i = 0; i < a.pos.length; i += 3) hi = max(hi, a.pos[i] * n[0] + a.pos[i + 1] * n[1] + a.pos[i + 2] * n[2]); for (let i = 0; i < b.pos.length; i += 3) lo = min(lo, b.pos[i] * n[0] + b.pos[i + 1] * n[1] + b.pos[i + 2] * n[2]);
  return hi <= lo + 1e-4 ? [...n, (hi + lo) / 2] : null;
}

// Cuts a body { mesh, planes: [[nx, ny, nz, d], ...] } by the plane n . x = d. Returns the bodies left and right of it.
export function cutBody(body, n, d, id) {
  const [A, B] = clip(body.mesh, n, d, id, true); if (!A || !B) return null;
  const dec = body.mesh.deco ? clip(body.mesh.deco, n, d, -2, false) : [null, null], out = [];
  for (const [m, s, dc] of [[A, 1, dec[0]], [B, -1, dec[1]]]) {
    const ps = parts(m);
    ps.forEach((q, i) => {
      q.deco = null; const used = new Set(q.tag), planes = body.planes.filter((p) => p.free || used.has(p.id)), P = [...n.map((v) => v * s), d * s]; P.id = id; if (used.has(id)) planes.push(P);
      ps.forEach((o, k) => { if (k !== i) { const w = between(q, o); if (w) { w.free = true; planes.push(w); } } });
      out.push({ mesh: q, planes, side: s });
    });
    if (dc) {      // leaves and stalks go with whichever part they are closest to
      const c = [0, 1, 2].map((k) => { let v = 0; for (let i = k; i < dc.pos.length; i += 3) v += dc.pos[i]; return v / (dc.pos.length / 3); }), mine = out.filter((q) => q.side === s); let best = null, bd = 1e9;
      for (const q of mine) for (let i = 0; i < q.mesh.pos.length; i += 3) { const e = (q.mesh.pos[i] - c[0]) ** 2 + (q.mesh.pos[i + 1] - c[1]) ** 2 + (q.mesh.pos[i + 2] - c[2]) ** 2; if (e < bd) { bd = e; best = q; } }
      if (best) best.mesh.deco = dc;
    }
  }
  return out;
}

// Well spread points of a surface, corners first.
export function spread(pos, n, c, have) {      // have: points that are there already
  const nv = pos.length / 3, d = new Float32Array(nv).fill(1e9), out = []; if (!nv) return out; let at = 0, far = -1;
  for (let i = 0; i < nv; i++) { const e = (pos[i * 3] - c[0]) ** 2 + (pos[i * 3 + 1] - c[1]) ** 2 + (pos[i * 3 + 2] - c[2]) ** 2; if (e > far) { far = e; at = i; } }
  if (have?.length) { let b = -1; for (let i = 0; i < nv; i++) { for (const v of have) { const e = (pos[i * 3] - v[0]) ** 2 + (pos[i * 3 + 1] - v[1]) ** 2 + (pos[i * 3 + 2] - v[2]) ** 2; if (e < d[i]) d[i] = e; } if (d[i] > b) { b = d[i]; at = i; } } }
  for (let k = 0; k < n; k++) {
    const x = pos[at * 3], y = pos[at * 3 + 1], z = pos[at * 3 + 2]; out.push([x, y, z]); let b = -1;
    for (let i = 0; i < nv; i++) { const e = (pos[i * 3] - x) ** 2 + (pos[i * 3 + 1] - y) ** 2 + (pos[i * 3 + 2] - z) ** 2; if (e < d[i]) d[i] = e; if (d[i] > b) { b = d[i]; at = i; } }
    if (b < 1e-8) break;
  }
  return out;
}

export const sampleField = ({ n, o, h, data }, x, y, z) => {
  const X = max(0, min(n[0] - 1.001, (x - o[0]) / h)), Y = max(0, min(n[1] - 1.001, (y - o[1]) / h)), Z = max(0, min(n[2] - 1.001, (z - o[2]) / h)), i = floor(X), j = floor(Y), k = floor(Z), a = X - i, b = Y - j, c = Z - k, at = (p, q, r) => data[((k + r) * n[1] + j + q) * n[0] + i + p], l = (u, v, t) => u + (v - u) * t;
  return l(l(l(at(0, 0, 0), at(1, 0, 0), a), l(at(0, 1, 0), at(1, 1, 0), a), b), l(l(at(0, 0, 1), at(1, 0, 1), a), l(at(0, 1, 1), at(1, 1, 1), a), b), c);
};

// Directions spread evenly over the sphere.
const around = (n, turn = 0) => Array.from({ length: n }, (_, i) => { const y = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - y * y), a = i * 2.399963 + turn; return [r * Math.cos(a), y, r * Math.sin(a)]; });
const DIRS = around(96, 0.4);
// Points that a piece touches others with: how far it reaches in each direction decides, so that no corner is missed, and
// the rest is spread over its sides. `slack` is what still sticks out between them.
export function outposts(pos, n, c) {
  const m = pos.length, best = DIRS.map((d) => { let b = -1e9, at = 0; for (let i = 0; i < m; i += 3) { const e = pos[i] * d[0] + pos[i + 1] * d[1] + pos[i + 2] * d[2]; if (e > b) { b = e; at = i; } } return { b, at }; }), out = [], got = new Set();
  // the direction that is served worst so far names the next point
  const reach = DIRS.map(() => -1e9), want = Math.ceil(n * 0.7);
  while (out.length < want) { let w = 0, k = -1; for (let j = 0; j < DIRS.length; j++) { const e = best[j].b - reach[j]; if (e > w) { w = e; k = j; } } if (k < 0 || w < 2e-5) break; const i = best[k].at, v = [pos[i], pos[i + 1], pos[i + 2]]; got.add(i); out.push(v); for (let j = 0; j < DIRS.length; j++) reach[j] = Math.max(reach[j], v[0] * DIRS[j][0] + v[1] * DIRS[j][1] + v[2] * DIRS[j][2]); }
  let slack = 0; for (let j = 0; j < DIRS.length; j++) slack = Math.max(slack, best[j].b - reach[j]);
  for (const v of spread(pos, n - out.length, c, out)) out.push(v); return { pts: out, slack };
}
