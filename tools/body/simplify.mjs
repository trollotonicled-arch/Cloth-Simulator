// node simplify.mjs <in.json> <in.bin> <out.bin> : [{ nv, nt, p, i, keep, err }] -> reduced index lists over the same vertices
import { readFileSync, writeFileSync } from 'node:fs';
const { MeshoptSimplifier: S } = await import((process.env.MESHOPT || 'meshoptimizer') + '/meshopt_simplifier.js');
await S.ready;
const [, , a, b, c] = process.argv, list = JSON.parse(readFileSync(a)), bin = readFileSync(b), out = [];
for (const m of list) {
  const P = new Float32Array(bin.buffer.slice(bin.byteOffset + m.p, bin.byteOffset + m.p + m.nv * 12)), I = new Uint32Array(bin.buffer.slice(bin.byteOffset + m.i, bin.byteOffset + m.i + m.nt * 12));
  const r = m.keep < m.nt ? S.simplify(I, P, 3, m.keep * 3, m.err ?? 1, [])[0] : I; out.push(new Uint32Array([r.length]), r);
}
writeFileSync(c, Buffer.concat(out.map((t) => Buffer.from(t.buffer, t.byteOffset, t.byteLength))));
