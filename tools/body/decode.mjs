// node decode.mjs <anatomy.glb> <out prefix> : unpacks the meshes of open-anatomy-3d for the Python side.
// Needs meshoptimizer (npm i --no-save meshoptimizer); MESHOPT may point at its folder.
import { readFileSync, writeFileSync } from 'node:fs';
const { MeshoptDecoder } = await import((process.env.MESHOPT || 'meshoptimizer') + '/meshopt_decoder.mjs');
await MeshoptDecoder.ready;
const [, , src, out] = process.argv, d = readFileSync(src), n = d.readUInt32LE(12), j = JSON.parse(d.subarray(20, 20 + n).toString()), bin = d.subarray(28 + n);
const views = j.bufferViews.map((v) => {
  const e = v.extensions?.EXT_meshopt_compression, o = (e || v).byteOffset || 0; if (!e) return new Uint8Array(bin.subarray(o, o + v.byteLength));
  const u = new Uint8Array(e.count * e.byteStride); MeshoptDecoder.decodeGltfBuffer(u, e.count, e.byteStride, new Uint8Array(bin.subarray(o, o + e.byteLength)), e.mode, e.filter); return u;
});
const T = { 5120: ['getInt8', 1, 127], 5121: ['getUint8', 1, 255], 5122: ['getInt16', 2, 32767], 5123: ['getUint16', 2, 65535], 5125: ['getUint32', 4, 1], 5126: ['getFloat32', 4, 1] };
const read = (i) => {
  const a = j.accessors[i], [get, size, q] = T[a.componentType], v = j.bufferViews[a.bufferView], k = a.type === 'VEC3' ? 3 : 1, st = v.extensions?.EXT_meshopt_compression?.byteStride || v.byteStride || size * k, b = views[a.bufferView], dv = new DataView(b.buffer, b.byteOffset), r = [];
  for (let x = 0; x < a.count; x++) for (let c = 0; c < k; c++) { const z = dv[get]((a.byteOffset || 0) + x * st + c * size, true); r.push(a.normalized ? Math.max(z / q, -1) : z); }
  return r;
};
const parent = new Map(), meta = [], chunks = []; let off = 0;
j.nodes.forEach((x, i) => (x.children || []).forEach((c) => parent.set(c, i)));
const put = (t) => { chunks.push(Buffer.from(t.buffer)); const o = off; off += t.byteLength; return o; };
j.nodes.forEach((nd, i) => {
  if (nd.mesh === undefined) return;
  const P = [], I = [], up = []; for (let k = i; k !== undefined; k = parent.get(k)) up.push(j.nodes[k]);
  for (const pr of j.meshes[nd.mesh].primitives) {
    const p = read(pr.attributes.POSITION), b = P.length / 3; for (const q of read(pr.indices)) I.push(q + b);
    for (let v = 0; v < p.length; v += 3) { let q = [p[v], p[v + 1], p[v + 2]]; for (const u of up) { const s = u.scale || [1, 1, 1], t = u.translation || [0, 0, 0]; q = q.map((c, a) => c * s[a] + t[a]); } P.push(...q); }
  }
  meta.push({ name: nd.name, nv: P.length / 3, nt: I.length / 3, p: put(new Float32Array(P)), i: put(new Uint32Array(I)) });
});
writeFileSync(out + '.json', JSON.stringify(meta)); writeFileSync(out + '.bin', Buffer.concat(chunks));
