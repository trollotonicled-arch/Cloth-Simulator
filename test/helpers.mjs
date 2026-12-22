// Shared helpers for the solver tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ClothSim } from '../src/sim/cloth.js';
import { BodyData } from '../src/body/data.js';

export const area = (s) => {
  let a = 0;
  for (let t = 0; t < s.nt; t++) {
    const [i, j, k] = s.TR.subarray(t * 3, t * 3 + 3), R = s.R;
    a += 0.5 * Math.abs((R[j * 4] - R[i * 4]) * (R[k * 4 + 1] - R[i * 4 + 1]) - (R[j * 4 + 1] - R[i * 4 + 1]) * (R[k * 4] - R[i * 4]));
  }
  return a;
};

export function checkMesh(s, label) {
  const edges = new Map(), R = s.R, sp = s.spacing;
  let sign = 0;
  for (let t = 0; t < s.nt; t++) {
    const v = Array.from(s.TR.subarray(t * 3, t * 3 + 3));
    assert.ok(v.every((i) => i >= 0 && i < s.nv), `${label}: index out of range`);
    assert.equal(new Set(v).size, 3, `${label}: degenerate triangle`);
    const [i, j, k] = v;
    const A = 0.5 * ((R[j * 4] - R[i * 4]) * (R[k * 4 + 1] - R[i * 4 + 1]) - (R[j * 4 + 1] - R[i * 4 + 1]) * (R[k * 4] - R[i * 4]));
    if (!sign) sign = Math.sign(A);
    assert.ok(A * sign > sp * sp * 1e-3, `${label}: inverted or collapsed triangle, area ${A * sign / (sp * sp)} of a cell`);
    for (let e = 0; e < 3; e++) {
      const key = `${v[e]}>${v[(e + 1) % 3]}`;
      assert.ok(!edges.has(key), `${label}: edge ${key} used twice in one direction`);
      edges.set(key, t);
    }
  }
  // vertex manifoldness: each vertex fan is a single edge-connected component
  const fans = new Map();
  for (let t = 0; t < s.nt; t++) for (let e = 0; e < 3; e++) { const v = s.TR[t * 3 + e]; if (!fans.has(v)) fans.set(v, []); fans.get(v).push(t); }
  for (const [v, ts] of fans) {
    const seen = new Set([ts[0]]), q = [ts[0]];
    while (q.length) {
      const t = q.pop();
      for (let e = 0; e < 3; e++) {
        const a = s.TR[t * 3 + e], b = s.TR[t * 3 + ((e + 1) % 3)];
        if (a !== v && b !== v) continue;
        const o = edges.get(`${b}>${a}`);
        if (o !== undefined && !seen.has(o)) { seen.add(o); q.push(o); }
      }
    }
    assert.equal(seen.size, ts.length, `${label}: vertex ${v} joins separate fans`);
  }
}

export const finite = (s) => { for (let i = 0; i < s.nv * 4; i++) if (!Number.isFinite(s.P[i])) return false; return true; };

// Drags a blade through screen-space points on the z = 0 plane, as the UI does.
export function stroke(s, pts, eye = [0, 1, 3]) {
  s.cutBegin();
  const dir = (p) => { const d = [p[0] - eye[0], p[1] - eye[1], -eye[2]], l = Math.hypot(...d); return d.map((x) => x / l); };
  let hits = 0;
  for (let i = 1; i < pts.length; i++) hits += s.cutSegment(eye, dir(pts[i - 1]), dir(pts[i]));
  return hits;
}
export const line = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
export const circle = (c, r, n, turns = 1.02) => Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * Math.PI * 2 * turns; return [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]; });


// The people of the body scenes, prepared once per test file.
let people = null;
export async function bodyData() { if (!people) { const d = await BodyData.open(new Uint8Array(readFileSync(new URL('../assets/body.bin', import.meta.url)))); people = { m: d.forSolver('m'), f: d.forSolver('f') }; } return people; }
// Loads a scene with its own wind, settings and person, as the app does.
export async function openScene(def, res = 48, body = {}) {
  const s = await ClothSim.create();
  if (def.person) { const v = def.set || {}; s.people = await bodyData(); s.setBody({ sex: v.bodySex || 'm', activity: def.person.activity, pace: v.bodyPace ?? 9, airTemp: v.airTemp ?? 25, frozen: (v.section || 'none') !== 'none', ...body }); }
  s.setParams({ windSpeed: def.wind?.speed || 0, windDir: def.wind?.dir || 0, gust: def.wind?.gust || 0, turb: def.wind?.turb || 0, ...def.params });
  s.load(def.id, res); return s;
}
