// Renders the preset thumbnails (assets/*.webp) with the real solver and renderer.
// Needs Playwright with Chromium: node tools/make-thumbs.mjs [scenes|fabrics|envs] [--try id,id --out file.webp]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const page = `<!doctype html><canvas id=c></canvas><script type=module>
import { Renderer } from '/src/render/renderer.js'; import { createHost } from '/src/sim/host.js'; import { S, applyScene, applyFabric, applyEnv, buildLook, params, LIGHT_KEYS, LIQUID_KEYS, bodyParams, bodyLook } from '/src/ui/settings.js';
import { BodyData } from '/src/body/data.js'; import { SCENES, sceneById } from '/src/sim/scenes.js'; import { FABRICS } from '/src/fabrics.js'; import { ENVIRONMENTS } from '/src/render/env.js';
const c = document.getElementById('c'), rad = Math.PI / 180; let R, last;
const host = createHost((m) => { if (m.type === 'error') throw new Error(m.message); if (m.solids) R.setSolids(m.solids); if (m.topo) R.setTopology(m.topo); if (m.type === 'frame') { const n = m.nv * 4, f = new Float32Array(m.buf); R.setFrame(f.subarray(0, n), f.subarray(n, n * 2), f.subarray(n * 2, n * 3), m.nv, m.box, m.spacing); R.moveSolids(m.tr); if (m.water) R.setWater(m.water); if (m.body !== undefined) R.body.setFrame(m.body); last = m; } });
let data; const get = async (n) => { const r = await fetch('/assets/body' + n); if (!r.ok) throw new Error(n); return r; }, picture = async (n) => createImageBitmap(await (await get('-' + n + '.webp')).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
const person = async () => { if (!data) { data = await BodyData.open(new Uint8Array(await (await get('.bin')).arrayBuffer())); const im = {}; for (const n of ['skin-m', 'dark-m', 'skin-f', 'dark-f', 'hair']) im[n.replace('-', '_')] = await picture(n); R.body.load(data, im); } await host({ type: 'bodyData', d: data.forSolver(S.bodySex) }); R.body.setPerson(S.bodySex); Object.assign(R.body.look, bodyLook()); R.body.lens = [0.5, 0.5, S.lensSize]; };
window.shoot = async ({ w, h, scene, fabric, env, frames, res, cam, spp, cut, after, ev = 1 }) => {
  const eyeOf = (q) => { const a = q.az * rad, l = q.el * rad, t = q.target; return [t[0] + Math.sin(a) * Math.cos(l) * q.dist, t[1] + Math.sin(l) * q.dist, t[2] + Math.cos(a) * Math.cos(l) * q.dist]; };
  c.width = w * 2; c.height = h * 2; R ||= new Renderer(c);
  if (scene) { applyScene(scene); if (fabric) applyFabric(fabric); await host({ type: 'init' }); if (sceneById(scene).person) await person();
    await host({ type: 'load', scene, res, params: params(), body: sceneById(scene).person ? bodyParams() : undefined }); await host({ type: 'tick', steps: frames, dt: 1 / 60 });
    if (cut) { const e = eyeOf(sceneById(scene).cam); for (const [a, b] of cut) await host({ type: 'cutPath', front: S.cutLayers === 'front', eye: e, dirs: Array.from({ length: 25 }, (_, i) => { const d = a.map((v, k) => v + ((b[k] - v) * i) / 24 - e[k]), n = Math.hypot(...d); return d.map((v) => v / n); }) }); await host({ type: 'tick', steps: after, dt: 1 / 60 }); } }
  if (fabric) applyFabric(fabric); if (env) applyEnv(env);
  R.setLighting(Object.fromEntries(LIGHT_KEYS.map((k) => [k, S[k]]))); R.setFabric(buildLook()); R.setLiquid(Object.fromEntries(LIQUID_KEYS.map((k) => [k, S[k]]))); R.resize(c.width, c.height); R.samples = 0;
  const q = { ...sceneById(S.scene).cam, ...cam }, t = q.target, eye = eyeOf(q);
  for (let i = 0; i < spp; i++) R.render({ eye, at: t, fov: (q.fov || 35) * rad, focus: q.dist, aperture: 0 }, { photo: spp > 1, photoSamples: spp, floor: true, reflections: true, bloom: 0.12, exposure: ev, vignette: 0.2, grain: 0, contrast: 1.06, saturation: 1.05, warmth: 0, tonemap: 'aces', view: 0 });
  const o = document.createElement('canvas'); o.width = w; o.height = h; const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, w, h); return o.toDataURL('image/png');
};
window.pack = async (urls, w, h, q) => { const o = document.createElement('canvas'); o.width = w; o.height = h * urls.length; const g = o.getContext('2d'); for (let i = 0; i < urls.length; i++) { const im = new Image(); im.src = urls[i]; await im.decode(); g.drawImage(im, 0, i * h); } return o.toDataURL('image/webp', q); };
window.lists = { scenes: SCENES.map((s) => s.id), fabrics: FABRICS.map((f) => f.id), envs: ENVIRONMENTS.map((e) => e.id) };
</script>`;
const types = { '.js': 'text/javascript' };
const only = process.argv.slice(2), opt = (n) => { const i = only.indexOf(n); return i < 0 ? null : only.splice(i, 2)[1]; }, few = opt('--try')?.split(','), to = opt('--out');
const srv = createServer((q, r) => { const p = new URL(q.url, 'http://x').pathname; try { const d = p === '/' ? page : readFileSync(join(root, p)); r.writeHead(200, { 'content-type': types[extname(p)] || 'text/html' }); r.end(d); } catch { r.writeHead(404); r.end(); } }).listen(0);
await new Promise((r) => srv.once('listening', r));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const open = async () => { const p = await browser.newPage(); p.on('pageerror', (e) => console.log(String(e))); await p.goto(`http://localhost:${srv.address().port}/`); await p.waitForFunction('window.lists'); return p; };

// When each scene looks its best, in frames, and how close to stand.
const WHEN = { veil: 190, sphere: 170, curtain: 120, frame: 40, flag: 150, table: 170, twist: 470, layers: 200, spin: 330, skirt: 260, storm: 34, impact: 101, hammock: 100, ring: 110, steps: 190, line: 130,
  living: 30, treadmill: 100, workout: 141, explorer: 30, heart: 40, xray: 96, scan: 20, blanket: 150, cape: 150, landing: 52, dodge: 60,
  splash: 34, dunk: 60, sling: 90, tank: 60, gate: 50, shroud: 210, hose: 110, raft: 100, fountain: 100, spill: 330 };
const WET = { splash: 1, dunk: 1, sling: 1, tank: 1, gate: 1, shroud: 1, hose: 1, raft: 1, fountain: 1, spill: 1 };
const CUTS = { frame: { cut: [[[-0.42, 1.38, 0], [0.4, 0.62, 0]], [[0.4, 1.36, 0], [-0.4, 0.66, 0]]], after: 70 }, gate: { cut: [[[-0.1, 0.45, -0.1], [-0.1, 0.24, 0.1]]], after: 26 }, tank: { cut: [[[0.03, 0.46, 0.187], [0.08, 0.3, 0.172]]], after: 34 }, sling: { cut: [[[-0.14, 0.82, 0.16], [0.14, 0.82, 0.16]]], after: 22 } };
// Closer views for the small pictures.
const NEAR = { living: { dist: 1.75, target: [0, 1.42, 0], el: 4 }, explorer: { dist: 2.1, target: [0, 1.25, 0] }, scan: { dist: 2.6, target: [0, 1.15, 0] }, xray: { dist: 2.7, target: [0, 1.15, 0] }, workout: { dist: 3.6 }, cape: { dist: 2.9, target: [0, 1.15, 0] }, dodge: { dist: 3.2 } };
const jobs = {
  scenes: { w: 240, h: 160, q: 0.82, run: (p, id) => p.evaluate((o) => window.shoot(o), { w: 240, h: 160, scene: id, frames: WHEN[id], res: id in WET ? 112 : 88, spp: 1, cam: NEAR[id], ...CUTS[id] }) },
  envs: { w: 240, h: 160, q: 0.82, first: 'sphere', run: (p, id, i) => p.evaluate((o) => window.shoot(o), { w: 240, h: 160, scene: i ? null : 'sphere', fabric: 'cotton', env: id, frames: 170, res: 80, spp: 1 }) },
  fabrics: { w: 128, h: 128, q: 0.85, run: (p, id, i) => p.evaluate((o) => window.shoot(o), { w: 128, h: 128, scene: i ? null : 'sphere', fabric: id, env: 'studio', frames: 170, res: 110, spp: 1, ev: 1.25, cam: { az: 34, el: 26, dist: 0.66, target: [0.16, 0.6, 0.22] } }) },
};
await Promise.all(Object.entries(jobs).filter(([k]) => !only.length || only.includes(k)).map(async ([name, j]) => {
  const p = await open(), ids = (await p.evaluate('window.lists'))[name].filter((id) => !few || few.includes(id)), urls = new Array(ids.length); let next = 0;
  const pages = name === 'scenes' ? [p, await open(), await open()] : [p];
  await Promise.all(pages.map(async (pg) => { while (next < ids.length) { const i = next++; urls[i] = await j.run(pg, ids[i], i); } }));
  writeFileSync(to || join(root, 'assets', `${name}.webp`), Buffer.from((await p.evaluate(([u, w, h, q]) => window.pack(u, w, h, q), [urls, j.w, j.h, j.q])).split(',')[1], 'base64'));
  console.log(name, ids.length);
}));
await browser.close(); srv.close();
