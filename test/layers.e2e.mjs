// Z-fighting check: node test/layers.e2e.mjs [--map dir] [scene ... | 1/3]
// Every scene is simulated, viewed from three sides at several moments, and must show no pixel whose two
// nearest surfaces are too close to order, and next to none where an object pokes through the cloth.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENES } from '../src/sim/scenes.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2), at = args.indexOf('--map'), dir = at >= 0 ? args.splice(at, 2)[1] : null;
const part = args[0]?.match(/^(\d)\/(\d)$/), ids = args.length && !part ? args.filter((s) => s !== 'hard') : SCENES.map((s) => s.id), types = { '.js': 'text/javascript', '.html': 'text/html' };
const srv = createServer((q, r) => { try { const p = new URL(q.url, 'http://x').pathname, d = readFileSync(join(root, p)); r.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); r.end(d); } catch { r.writeHead(404); r.end(); } }).listen(0);
await new Promise((r) => srv.once('listening', r));
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
// scene defaults, then the hard cases: coarse meshes, distant cameras, thick cloth, everything dropped in a heap
const hard = [['curtain', { drop: true }], ['curtain', { drop: true, res: 64, q: 'low' }], ['table', { res: 64, q: 'low' }], ['table', { fabric: 'terry' }], ['steps', { res: 64, q: 'low' }], ['steps', { fabric: 'silk', far: 3 }],
  ['sphere', { res: 64, q: 'low' }], ['sphere', { fabric: 'terry', far: 3 }], ['veil', { res: 64, q: 'low', fabric: 'satin' }], ['frame', { far: 4 }], ['layers', { drop: true, res: 80 }], ['line', { drop: true, fabric: 'wool' }], ['skirt', { drop: true }], ['flag', { drop: true, q: 'low', res: 64 }],
  ['blanket', { res: 64, q: 'low' }], ['blanket', { drop: true, fabric: 'silk' }], ['cape', { far: 3 }], ['cape', { drop: true, q: 'low', res: 64 }], ['explorer', { far: 3 }],
  // food just cut, just hit, and just served into the blender
  ['board', { name: 'sliced', act: [{ act: 'cutting', eye: [0, 0.5, 0.4], a: [-0.12, -0.75, -0.65], b: [0.12, -0.75, -0.65], n: 6, gap: 0.008 }] }], ['smash', { name: 'hit', act: [{ act: 'strike', at: [0.02, 0.27, -0.03], force: 7 }] }], ['drinks', { name: 'filled', act: [{ act: 'serve', food: 'orange', prep: 'slices', n: 3, vessel: 1 }, { act: 'tap', vessel: 4, liquid: 'milk', ml: 150 }] }]];
let bad = 0; const queue = [...ids.map((id) => [id, {}]), ...(args.length && !part && !args.includes('hard') ? [] : args.includes('hard') ? hard.slice(-3) : hard)].filter((_, i) => !part || i % +part[2] === +part[1] - 1);
await Promise.all([0, 1, 2].map(async () => {
  const pg = await b.newPage(); pg.on('pageerror', (e) => { bad++; console.log(String(e).slice(0, 1500)); });
  await pg.goto(`http://localhost:${srv.address().port}/test/layers.html`); await pg.waitForFunction('window.ready');
  for (let job; (job = queue.shift());) {
    const [id, o] = job, name = [id, ...(o.name ? [o.name] : Object.entries(o)).map((e) => (Array.isArray(e) ? e : [e, true])).map(([k, v]) => (v === true ? k : `${k} ${v}`))].join(', ');
    try {
      const rows = await pg.evaluate(([i, x]) => window.check(i, [60, 120], x), [id, { ...o, map: !!dir }]), sum = (k) => rows.reduce((a, r) => a + r[k], 0), px = sum('px'), ok = sum('tie') + sum('close') <= px * 1e-5 && sum('poke') <= px * 1e-4;
      if (!ok) bad++;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(38)} undecided ${String(sum('tie')).padStart(5)}  layers touching ${String(sum('close')).padStart(5)}  poking through ${String(sum('poke')).padStart(6)}  of ${px} pixels${sum('cross') ? `, surfaces cross at ${sum('cross')}` : ''}${ok ? '' : `  pairs ${JSON.stringify(rows.map((r) => r.pairs))}`}${process.env.HIST ? '  gaps ' + rows.reduce((a, r) => a.map((v, i) => v + r.hist[i]), [0, 0, 0, 0, 0, 0]).join(' ') : ''}`);
      if (dir) rows.forEach((r, i) => writeFileSync(join(dir, `layers-${name.replace(/[^a-z0-9]+/g, '-')}-${i}.png`), Buffer.from(r.url.split(',')[1], 'base64')));
    } catch (e) { bad++; console.log('FAIL', id, String(e).slice(0, 400)); }
  }
}));
await b.close(); srv.close(); process.exit(bad ? 1 : 0);
