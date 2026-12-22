// Reads assets/body.bin: named arrays behind a JSON directory, deflated, smooth data stored as differences.
// Made by tools/body/make.py. Runs in the browser and in Node.

export async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export class BodyData {
  static async open(bytes) { return new BodyData(await inflate(bytes)); }
  constructor(raw) {
    const n = new DataView(raw.buffer, raw.byteOffset).getUint32(0, true); this.raw = raw;
    Object.assign(this, JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + n))));
    let at = 4 + n; this.dir = new Map(); this.cache = new Map();
    for (const a of this.arrays) { const count = a.s.reduce((x, y) => x * y, 1); this.dir.set(a.n, { ...a, at, count }); at += count * a.w; }
    this.at = Object.fromEntries(this.bones.map((b, i) => [b, i]));
  }

  // Integer values as stored.
  ints(name) {
    if (this.cache.has(name)) return this.cache.get(name);
    const a = this.dir.get(name), { count: n, at, w, s, p } = a, b = this.raw, out = w === 2 ? new Uint16Array(n) : new Uint8Array(n);
    if (w === 2) for (let i = 0; i < n; i++) out[i] = b[at + i] | (b[at + n + i] << 8); else out.set(b.subarray(at, at + n));
    const un = (v) => (v & 1 ? -((v + 1) >> 1) : v >> 1); let r = out;
    if (p === 'step') {      // differences down each column, columns one after the other
      const c = s.length > 1 ? s[s.length - 1] : 1, rows = n / c; r = w === 2 ? new Uint16Array(n) : new Uint8Array(n);
      for (let k = 0, q = 0; k < c; k++) { let v = 0; for (let i = 0; i < rows; i++) { v += un(out[q++]); r[i * c + k] = v; } }
    } else if (p === 'plane') {
      const [Z, Y, X] = s; let q = 0;
      for (let z = 0; z < Z; z++) for (let y = 0; y < Y; y++) for (let x = 0; x < X; x++, q++) { const l = x ? r[q - 1] : 0, u = y ? r[q - X] : 0, d = x && y ? r[q - X - 1] : 0; r[q] = un(out[q]) + l + u - d; }
    } else if (p === 'row') {
      const [Z, Y, X] = s; let q = 0;
      for (let z = 0; z < Z; z++) for (let y = 0; y < Y; y++) for (let x = 0; x < X; x++, q++) if (y) r[q] += r[q - X];
    }
    this.cache.set(name, r); return r;
  }
  floats(name) { const q = this.dir.get(name).q || 1, a = this.ints(name), f = new Float32Array(a.length); for (let i = 0; i < f.length; i++) f[i] = a[i] * q; return f; }
  // Positions in metres.
  points(name) { const f = this.floats(name), o = this.org; for (let i = 0; i < f.length; i += 3) { f[i] += o[0]; f[i + 1] += o[1]; f[i + 2] += o[2]; } return f; }
  // Morph targets as [{ at, d }], one per name in `morphs`.
  morph(tag) {
    if (!this.count[tag]?.length) return this.morphs.map(() => ({ at: new Uint16Array(0), d: new Float32Array(0) }));
    const ix = this.ints(`${tag}.morph.at`), d = this.floats(`${tag}.morph.d`); let o = 0;
    return this.count[tag].map((n) => { const at = new Uint16Array(n), v = new Float32Array(n * 3); let k = 0; for (let i = 0; i < n; i++) { k += ix[o + i]; at[i] = k; for (let a = 0; a < 3; a++) v[i * 3 + a] = d[(o + i) * 3 + a] - 0.08; } o += n; return { at, d: v }; });
  }
  free() { this.cache.clear(); }

  // Everything the simulation side needs for one person, as plain arrays that can be posted to the worker.
  forSolver(sex) {
    const s = sex === 'f' ? 'f' : 'm', B = this.body[s], pos = this.points(`skin.pos.${s}`), n = pos.length / 3, hem = this.floats(`skin.hem.${s}`).map((v) => (v / 255) * 0.12 - 0.06);
    const uvAt = this.ints('skin.at').slice(), tri = Uint32Array.from(this.ints('skin.tri'));
    const cards = [`hair_${s}`, `brow_${s}`, 'lash'].map((k) => ({ name: k, pos: this.points(`${k}.pos.${s}`), bone: this.ints(`${k}.bone`).slice(), weight: this.ints(`${k}.weight`).slice(), tri: Uint32Array.from(this.ints(`${k}.tri`)), uv: this.floats(`${k}.uv`), morph: this.morph(k) }));
    return {
      sex: s, n, pos, hem, bone: this.ints('skin.bone').slice(), weight: this.ints('skin.weight').slice(), at: uvAt, tri, morph: this.morph('skin'), cards, flesh: this.flesh(s, pos, uvAt, tri), eye: B.eye, head: B.head, tail: B.tail, bones: this.bones, parent: this.parent, morphs: this.morphs,
    };
  }

  // How much soft tissue lies between the skin and the nearest bone straight below it, in metres.
  flesh(s, pos, at, tri) {
    const n = pos.length / 3, nrm = new Float32Array(pos.length), out = new Float32Array(n), B = this.body[s], [X, Y, Z] = B.dim, bone = this.ints(`vox.bone.${s}`), dep = this.ints(`vox.depth.${s}`), h = this.vox;
    vertexNormals(pos, at, tri, nrm);
    for (let i = 0; i < n; i++) {
      let d = 0.003;
      for (; d < 0.075; d += 0.004) {
        const x = Math.round((pos[i * 3] - nrm[i * 3] * d - B.lo[0]) / h), y = Math.round((pos[i * 3 + 1] - nrm[i * 3 + 1] * d - B.lo[1]) / h), z = Math.round((pos[i * 3 + 2] - nrm[i * 3 + 2] * d - B.lo[2]) / h);
        if (x < 0 || y < 0 || z < 0 || x >= X || y >= Y || z >= Z) { d *= 0.5; break; }
        const k = (z * Y + y) * X + x; if (bone[k] > 6) break; if (d > 0.008 && dep[k] < 24) { d *= 0.5; break; }
      }
      out[i] = d;
    }
    return out;
  }
}

// Area-weighted normals of the shared vertices; `at` maps render vertices to shared ones.
export function vertexNormals(P, at, tri, N) {
  N.fill(0);
  for (let t = 0; t < tri.length; t += 3) {
    const a = at[tri[t]] * 3, b = at[tri[t + 1]] * 3, c = at[tri[t + 2]] * 3, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    N[a] += x; N[a + 1] += y; N[a + 2] += z; N[b] += x; N[b + 1] += y; N[b + 2] += z; N[c] += x; N[c + 1] += y; N[c + 2] += z;
  }
  for (let i = 0; i < N.length; i += 3) { const l = 1 / (Math.hypot(N[i], N[i + 1], N[i + 2]) || 1); N[i] *= l; N[i + 1] *= l; N[i + 2] *= l; }
  return N;
}
