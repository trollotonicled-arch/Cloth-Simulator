// Liquid renderer: builds the surface field, the caustic map and the refracted picture.
import { setUniforms, texture, framebuffer, bind, FULLSCREEN_VS } from './gl.js';
import * as W from './water-shaders.js';
import { glassProfile, vesselById } from '../food/vessels.js';
import { basis, normalize, cross, sub } from '../math.js';

const PW = 1024, LEVELS = 8;
const TIERS = {
  low: { cell: 0.86, cells: 0.5e6, grid: 128, map: 512, LOOK: 9, MARCH: 48, DEEP: 44, STEP: '2.0', BOUNCES: 3, span: 6, blur: 1 },
  medium: { cell: 0.74, cells: 1.0e6, grid: 192, map: 768, LOOK: 12, MARCH: 64, DEEP: 64, STEP: '1.6', BOUNCES: 3, span: 5, blur: 2 },
  high: { cell: 0.64, cells: 2.0e6, grid: 256, map: 1024, LOOK: 16, MARCH: 80, DEEP: 96, STEP: '1.25', BOUNCES: 4, span: 4, blur: 2 },
  ultra: { cell: 0.56, cells: 3.2e6, grid: 384, map: 1536, LOOK: 20, MARCH: 110, DEEP: 140, STEP: '1.0', BOUNCES: 5, span: 4, blur: 2 },
};

// The floor's reflection is dim, blurred and small, so it gets by with far fewer steps.
const POTS = 8, POT = [128, 256];      // most vessels at once, size of their outlines
const GLASSES = { low: { MARCH: 90, BOUNCES: 9, LOOK: 8 }, medium: { MARCH: 130, BOUNCES: 11, LOOK: 12 }, high: { MARCH: 180, BOUNCES: 13, LOOK: 16 }, ultra: { MARCH: 260, BOUNCES: 16, LOOK: 20 } };
const MIRROR = { LOOK: 6, MARCH: 40, DEEP: 32, STEP: '2.4', BOUNCES: 2, MIRROR: 1 };

export class Water {
  constructor(r) {
    this.r = r; this.gl = r.gl; this.n = 0; this.tank = null; this.look = null; this.stale = true; this.mix = false; this.pots = []; this.clear = 0; this.layers = [];
    this.views = [{ w: 0 }, { w: 0 }];      // screen buffers for the picture and for its reflection in the floor
    this.vao = this.gl.createVertexArray();
  }
  get on() { return this.n > 0 || !!this.tank || this.clear > 0; }
  get mixed() { return this.mix || this.pots.length > 0; }

  setQuality(q, defs) {
    const T = (this.q = TIERS[q]), r = this.r, gl = this.gl; this.defs = defs; this.qname = q; this.M = null;
    const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
    this.pSplat = r.prog('water splat', W.SPLAT_VS, W.SPLAT_FS); this.pResolve = r.prog('water resolve', FULLSCREEN_VS, W.RESOLVE_FS); this.pBlur = r.prog('water blur', FULLSCREEN_VS, W.BLUR_FS);
    this.pSpan = r.prog('water span', W.SPAN_VS, W.SPAN_FS); this.pDrop = r.prog('water drops', W.DROP_VS, W.DROP_FS);
    this.pLight = r.prog('water light paths', FULLSCREEN_VS, W.LIGHTPATH_FS, { GRIDN: T.grid }); this.pCaustic = r.prog('caustics', W.CAUSTIC_VS, W.CAUSTIC_FS, { GRIDN: T.grid });
    this.pWater = r.prog('water', FULLSCREEN_VS, W.WATER_FS, { ...defs, ...pick(T, ['LOOK', 'MARCH', 'DEEP', 'STEP', 'BOUNCES']) });
    this.pOver = r.prog('film over water', FULLSCREEN_VS, 'uniform sampler2D uTex; out vec4 frag; void main() { frag = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0); }');
    this.pMirror = r.prog('mirrored water', FULLSCREEN_VS, W.WATER_FS, { ...defs, ...MIRROR });
    this.freeAtlas(); this.freeCaustics(); this.views.forEach((v) => { v.w = 0; }); this.stale = true;
  }

  // The variants for mixtures and vessels are only built when a scene calls for them.
  mixPrograms() {
    if (this.M) return this.M; const r = this.r, T = this.q, D = { MIX: 1 }, G = GLASSES[this.qname], pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
    return (this.M = {
      walls: r.prog('vessel walls', FULLSCREEN_VS, W.WALLS_FS), blob: r.prog('drink shadows', W.BLOB_VS, W.BLOB_FS),
      splat: r.prog('mix splat', W.SPLAT_VS, W.SPLAT_FS, D), resolve: r.prog('mix resolve', FULLSCREEN_VS, W.RESOLVE_FS, D), blur: r.prog('mix blur', FULLSCREEN_VS, W.BLUR_FS, D), drop: r.prog('mix drops', W.DROP_VS, W.DROP_FS, D),
      light: r.prog('mix light paths', FULLSCREEN_VS, W.LIGHTPATH_FS, { GRIDN: T.grid, ...D }), caustic: r.prog('mix caustics', W.CAUSTIC_VS, W.CAUSTIC_FS, { GRIDN: T.grid, ...D }),
      water: r.prog('mixed water', FULLSCREEN_VS, W.WATER_FS, { ...this.defs, ...pick(T, ['LOOK', 'MARCH', 'DEEP', 'STEP', 'BOUNCES']), ...D }), mirrorWater: r.prog('mirrored mixed water', FULLSCREEN_VS, W.WATER_FS, { ...this.defs, ...MIRROR, ...D }),
      glass: r.prog('glassware', FULLSCREEN_VS, W.KITCHEN_FS, { ...this.defs, ...G, ...D }), mirrorGlass: r.prog('mirrored glassware', FULLSCREEN_VS, W.KITCHEN_FS, { ...this.defs, MARCH: 70, BOUNCES: 7, LOOK: 6, MIRROR: 1, ...D }),
    });
  }

  // Vessels of the scene: glass ones first, since only those are looked through.
  setVessels(solids) {
    const all = solids.filter((s) => s.type === 6 && s.pos[1] > -5), glass = all.filter((s) => s.mat === 'glass'), pots = [...glass, ...all.filter((s) => s.mat !== 'glass')].slice(0, POTS), gl = this.gl;
    const key = pots.map((s) => [s.vessel, ...s.pos, ...s.quat].map((v) => (v.toFixed ? v.toFixed(5) : v)).join()).join(';'); if (key === this.potKey) return; this.potKey = key; this.pots = pots; this.clear = Math.min(glass.length, POTS); this.stale = true; if (!pots.length) return;
    if (!this.tProf) { this.tProf = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tProf); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, ...POT, POTS); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v); }
    const used = new Set(pots.map((s) => s.vessel)); for (const id of used) if (!this.layers.includes(id)) {
      let l = this.layers.findIndex((v) => !used.has(v)); if (this.layers.length < POTS) l = this.layers.length; this.layers[l] = id; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tProf); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, l, ...POT, 1, gl.RGBA, gl.FLOAT, glassProfile(id, ...POT).data);
    }
    const P = new Float32Array(POTS * 4), Q = new Float32Array(POTS * 4), D = new Float32Array(POTS * 4); pots.forEach((s, i) => { const f = glassProfile(s.vessel, ...POT); P.set([...s.pos, this.layers.indexOf(s.vessel)], i * 4); Q.set(s.quat, i * 4); D.set([f.W, f.y0, f.T, Math.hypot(f.R, f.H / 2) + 0.002], i * 4); });
    this.potU = { uProf: 6, uVesP: P, uVesQ: Q, uVesD: D, uVes: pots.length, uClearN: this.clear };
  }
  vesselUniforms() { return this.pots.length ? this.potU : { uVes: 0, uClearN: 0, uProf: 6 }; }
  bindVessels() { const gl = this.gl; gl.activeTexture(gl.TEXTURE6); gl.bindSampler(6, null); if (this.tProf) gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tProf); else { this.tNone ||= (() => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, 1, 1, 1); return t; })(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tNone); } }

  rt(w, h, internal = this.gl.RGBA16F, type = this.gl.HALF_FLOAT, filter = this.gl.NEAREST, levels = 0) {
    const gl = this.gl; return texture(gl, { w, h, internal, format: gl.RGBA, type, min: levels ? gl.LINEAR_MIPMAP_LINEAR : filter, mag: filter, levels });
  }
  drop(...names) { const gl = this.gl; for (const n of names) { if (this[n]) { n[0] === 'f' ? gl.deleteFramebuffer(this[n]) : n[0] === 'b' ? gl.deleteBuffer(this[n]) : gl.deleteTexture(this[n]); } this[n] = null; } }
  freeAtlas() { this.drop('fSplat', 'fRaw', 'fField', 'fWalls', 'tA', 'tB', 'tC', 'tRaw', 'tField', 'tMixF', 'tWalls'); this.aw = 0; }
  freeCaustics() { this.drop('fPath', 'fCau', 'tPathA', 'tPathB', 'tPathC', 'tCau', 'bGrid'); }

  setParticles(m) {
    this.tank = m.tank || null; this.d = m.d; this.n = m.n; this.box = m.n ? m.box : null; this.stale = true;
    if (!!m.mix !== this.mix) { this.mix = !!m.mix; this.freeAtlas(); this.freeCaustics(); this.views.forEach((v) => { v.w = 0; }); }
    if (!m.n) return;
    const gl = this.gl, data = new Float32Array(m.buf);
    this.tPart ||= texture(gl, { w: PW, h: 40, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, min: gl.NEAREST, mag: gl.NEAREST });
    bind(gl, 0, gl.TEXTURE_2D, this.tPart); const full = Math.floor(m.n / PW), rest = m.n - full * PW;
    if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PW, full, gl.RGBA, gl.FLOAT, data, 0);
    if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, rest, 1, gl.RGBA, gl.FLOAT, data, full * PW * 4);
    if (m.mix) {
      this.tKS ||= texture(gl, { w: PW, h: 40, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, min: gl.NEAREST, mag: gl.NEAREST }); bind(gl, 0, gl.TEXTURE_2D, this.tKS);
      if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PW, full, gl.RGBA, gl.FLOAT, m.mix, 0); if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, rest, 1, gl.RGBA, gl.FLOAT, m.mix, full * PW * 4);
    }
    // only connected water goes into the grid, spray would blow it up
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; let k = 0;
    for (let i = 0; i < m.n * 4; i += 4) if (data[i + 3] % 16 >= 2) { k++; for (let a = 0; a < 3; a++) { const v = data[i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; } }
    this.body = k ? [lo, hi] : null;
  }

  // ------------------------------------------------------------------ field
  build(floor) {
    if (!this.stale) return; this.stale = false;
    const gl = this.gl, r = this.r; this.field = null;
    if (!this.body) return;
    const [lo, hi] = this.body, d = this.d; let c = this.q.cell * d; const pad = 2.6 * d, ext = lo.map((v, a) => hi[a] - v + 2 * pad);
    c = Math.max(c, Math.cbrt((ext[0] * ext[1] * ext[2]) / this.q.cells));
    const N = ext.map((e) => Math.ceil(e / c) + 1), o = lo.map((v) => v - pad), side = this.q.cells > 2.5e6 ? 2048 : 1536;
    const w = Math.max(side, N[0]), cols = Math.floor(w / N[0]), h = Math.ceil(N[1] / cols) * N[2];
    if (this.aw < w || this.ah < h) {
      this.freeAtlas(); this.aw = Math.ceil(w / 128) * 128; this.ah = Math.ceil((h * 1.25) / 128) * 128;
      this.tA = this.rt(this.aw, this.ah); this.tB = this.rt(this.aw, this.ah); if (this.mix) this.tC = this.rt(this.aw, this.ah); this.fSplat = framebuffer(gl, [this.tA, this.tB, this.tC].filter(Boolean));
      if (this.mix) { this.tMixF = this.rt(this.aw, this.ah, undefined, undefined, gl.LINEAR); this.tWalls = this.rt(this.aw, this.ah); this.fWalls = framebuffer(gl, [this.tWalls]); }
      this.tRaw = this.rt(this.aw, this.ah, undefined, undefined, gl.LINEAR); this.fRaw = framebuffer(gl, [this.tRaw, this.tMixF].filter(Boolean));
      this.tField = this.rt(this.aw, this.ah, undefined, undefined, gl.LINEAR); this.fField = framebuffer(gl, [this.tField]);
    }
    const R = (1.9 * d) / c, bulk = (this.bulk ?? 0.74) * d / c, u = (this.field = { uLo: o, uN: N, uCell: c, uCols: cols, uAtlas: [this.aw, this.ah], uInF: floor ? Math.ceil(-o[1] / c - 0.5) + 0.5 : -1e3 }), T = this.tank;
    if (T) { u.uIn0 = o.map((v, a) => Math.ceil((T.min[a] - v) / c - 0.5) + 0.5); u.uIn1 = o.map((v, a) => (a === 1 ? 1e4 : Math.floor((T.max[a] - v) / c - 0.5) + 0.5)); }
    this.hi = o.map((v, a) => v + N[a] * c);
    r.post.state(); gl.bindVertexArray(this.vao);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, this.aw, h); gl.viewport(0, 0, this.aw, this.ah);
    const M = this.mix && this.mixPrograms(), V = M ? { ...this.vesselUniforms(), uWalls: 3, uKS: 1, uC: 2 } : null;
    if (M && this.pots.length) { this.bindVessels(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fWalls); this.use(M.walls, { ...u, ...V }); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fSplat); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (M) { bind(gl, 1, gl.TEXTURE_2D, this.tKS); bind(gl, 3, gl.TEXTURE_2D, this.tWalls); this.bindVessels(); }
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);
    const K = Math.ceil(2 * R) + 1; bind(gl, 0, gl.TEXTURE_2D, this.tPart);
    this.use(M ? M.splat : this.pSplat, { ...u, ...V, uPart: 0, uK: K, uR: R, uBulk: bulk }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n * K);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fRaw); bind(gl, 0, gl.TEXTURE_2D, this.tA); bind(gl, 1, gl.TEXTURE_2D, this.tB);
    if (M) bind(gl, 2, gl.TEXTURE_2D, this.tC);
    this.use(M ? M.resolve : this.pResolve, { ...this.traceUniforms(floor), ...V, uA: 0, uB: 1, uFar: R - bulk, uR: R }); gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (M) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.fRaw); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0); gl.drawBuffers([gl.COLOR_ATTACHMENT0]); }
    for (let k = 0; k < this.q.blur; k++) {
      if (k) { [this.tRaw, this.tField] = [this.tField, this.tRaw]; [this.fRaw, this.fField] = [this.fField, this.fRaw]; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fField); bind(gl, 0, gl.TEXTURE_2D, this.tRaw);
      this.use(M ? M.blur : this.pBlur, { ...this.traceUniforms(floor), ...V, uField: 0, uWide: k ? 2 : 1 }); gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (M) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.fRaw); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.tMixF, 0); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); }
    gl.disable(gl.SCISSOR_TEST);
  }
  use(p, u) { p.finish(); this.gl.useProgram(p.p); setUniforms(this.gl, p, u); }

  traceUniforms(floor) {
    const t = this.tank, L = this.look;
    return { ...(this.field || { uLo: [0, -50, 0], uN: [2, 2, 2], uCell: 0.01, uCols: 1, uAtlas: [4, 4] }), uTankA: t ? [...t.min, 1] : [0, 0, 0, 0], uTankB: t ? [...t.max, t.wall ?? 0.01] : [0, 0, 0, 0.01], uD: this.d, uFloorY: floor ? 0 : -1e3, uIor: L.ior, uAbsorb: L.absorb, ...(this.mixed ? this.vesselUniforms() : null) };
  }

  // --------------------------------------------------------------- caustics
  caustics(kd, floor) {
    const gl = this.gl, r = this.r, G = this.q.grid, M = this.q.map; this.cau = null;
    if (!this.field || !this.look.caustics) return;
    if (!this.fPath) {
      const f = r.float ? [gl.RGBA32F, gl.FLOAT] : [gl.RGBA16F, gl.HALF_FLOAT];
      this.tPathA = this.rt(G, G, ...f); this.tPathB = this.rt(G, G, ...f); if (this.mix) this.tPathC = this.rt(G, G); this.fPath = framebuffer(gl, [this.tPathA, this.tPathB, this.tPathC].filter(Boolean));
      this.tCau = this.rt(M, M, gl.RGBA16F, gl.HALF_FLOAT, gl.LINEAR, Math.min(LEVELS, Math.floor(Math.log2(M)))); this.fCau = framebuffer(gl, [this.tCau]);
      const idx = new Uint32Array((G - 1) * (G - 1) * 6); let k = 0;
      for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) { const a = j * G + i, b = a + 1, c = a + G, e = c + 1; idx.set([a, b, c, b, e, c], k); k += 6; }
      this.bGrid = gl.createBuffer(); this.vGrid ||= gl.createVertexArray(); gl.bindVertexArray(this.vGrid); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bGrid); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); gl.bindVertexArray(null);
    }
    const [X, Y] = basis(kd), C = r.center, R = r.radius, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], F = this.field;
    for (let i = 0; i < 8; i++) {
      const p = [0, 1, 2].map((a) => ((i >> a) & 1 ? this.hi[a] : F.uLo[a]) - C[a]), q = [X, Y, kd.map((v) => -v)].map((v) => (v[0] * p[0] + v[1] * p[1] + v[2] * p[2]) / R);
      for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); }
    }
    const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], s = [Math.max((hi[0] - lo[0]) / 2, 1e-3), Math.max((hi[1] - lo[1]) / 2, 1e-3)], out = [c[0], c[1], s[0] * 1.35, s[1] * 1.35];
    const u = { ...this.traceUniforms(floor), uKeyDir: kd, uLx: X, uLy: Y, uSceneC: C, uSceneR: R, uRect: [...c, ...s], uZ: [lo[2], hi[2]], uKeyDepth: 2, uField: 0, uA: 0, uB: 1, uOut: out, uMapSize: M };
    r.post.state(); gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fPath); gl.viewport(0, 0, G, G); bind(gl, 0, gl.TEXTURE_2D, this.tField); bind(gl, 2, gl.TEXTURE_2D, r.keyTex);
    const X_ = this.mix && this.mixPrograms(); if (X_) { bind(gl, 5, gl.TEXTURE_2D, this.tMixF); this.bindVessels(); u.uMixF = 5; u.uC = 3; }
    this.use(X_ ? X_.light : this.pLight, u); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fCau); gl.viewport(0, 0, M, M); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);
    bind(gl, 0, gl.TEXTURE_2D, this.tPathA); bind(gl, 1, gl.TEXTURE_2D, this.tPathB); if (X_) bind(gl, 3, gl.TEXTURE_2D, this.tPathC); gl.bindVertexArray(this.vGrid);
    this.use(X_ ? X_.caustic : this.pCaustic, u); gl.drawElementsInstanced(gl.TRIANGLES, (G - 1) * (G - 1) * 6, gl.UNSIGNED_INT, 0, 2);
    gl.disable(gl.BLEND); bind(gl, 0, gl.TEXTURE_2D, this.tCau); gl.generateMipmap(gl.TEXTURE_2D);
    // the light's own size blurs the pattern
    const soft = r.wasPhoto ? 0 : (r.keyTan * 0.12) / R, texel = Math.max(out[2], out[3]) * 2 / M;
    this.cau = { uCauOn: this.look.caustics, uCauRect: [out[0], out[1], 1 / out[2], 1 / out[3]], uCauLod: Math.max(Math.log2(Math.max(soft / texel, 1)), 0.6), uCauSoft: soft / Math.max(out[2], out[3]) };
  }
  // Colour that the liquid gives to soaked cloth: a few millimetres of it, seen twice.
  stain() { const L = this.look; return L ? { uStain: [...L.absorb.map((a) => Math.exp(-a * 0.007)), 1 - Math.exp(-L.cloud * 0.004)], uStainCol: L.scatter } : { uStain: [1, 1, 1, 0], uStainCol: [1, 1, 1] }; }
  shadeUniforms() { return this.cau || { uCauOn: 0 }; }
  get causticTex() { return this.cau ? this.tCau : this.r.textiles.white; }

  // ---------------------------------------------------------------- picture
  resize(v, w, h) {
    if (w === v.w && h === v.h) return; const gl = this.gl; v.w = w; v.h = h;
    for (const k of ['fVeilA', 'fVeilB']) if (v[k]) { gl.deleteFramebuffer(v[k]); v[k] = null; }
    for (const k of ['tVeilA', 'tVeilB', 'tVeilD']) if (v[k]) gl.deleteTexture(v[k]);
    for (const k of ['fCopy', 'fSpan', 'fDrop']) if (v[k]) gl.deleteFramebuffer(v[k]);
    for (const k of ['tCol', 'tDep', 'tSpan', 'tDrop', 'tDropK', 'tDropD']) { if (v[k]) gl.deleteTexture(v[k]); v[k] = null; }
    const depth = () => texture(gl, { w, h, internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, min: gl.NEAREST, mag: gl.NEAREST });
    v.tCol = this.rt(w, h, undefined, undefined, gl.LINEAR); v.tDep = depth(); v.fCopy = framebuffer(gl, [v.tCol], v.tDep);
    v.sw = Math.ceil(w / this.q.span); v.sh = Math.ceil(h / this.q.span); v.tSpan = this.rt(v.sw, v.sh); v.fSpan = framebuffer(gl, [v.tSpan]);
    v.tDrop = this.rt(w, h); v.tDropD = depth(); if (this.mix) v.tDropK = this.rt(w, h); v.fDrop = framebuffer(gl, [v.tDrop, v.tDropK].filter(Boolean), v.tDropD);
  }

  // Finds where on screen water can be, and how far away it starts and ends. False if none is in view.
  spans(w, h, cam, o, mirror) {
    const gl = this.gl, r = this.r, { eye, vp, view } = cam, right = [view[0], view[4], view[8]], up = [view[1], view[5], view[9]], pix = r.pix;
    const v = this.views[mirror ? 1 : 0]; this.resize(v, w, h);
    const f = this.field, trace = this.traceUniforms(o.floor); v.rect = null; v.ready = true;
    // screen rectangle that can hold any of it
    let x0 = 1, y0 = 1, x1 = -1, y1 = -1; const pts = [], corner = (a, b) => { for (let i = 0; i < 8; i++) pts.push([0, 1, 2].map((k) => ((i >> k) & 1 ? b[k] : a[k]))); };
    if (this.box) corner(this.box.slice(0, 3).map((v) => v - 2 * this.d), this.box.slice(3).map((v) => v + 2 * this.d));
    if (this.tank) { const t = this.tank, k = t.wall ?? 0.01; corner([t.min[0] - k, t.min[1], t.min[2] - k], [t.max[0] + k, t.max[1], t.max[2] + k]); }
    for (let i = 0; i < this.clear; i++) { const s = this.pots[i], f = glassProfile(s.vessel, ...POT), R = Math.hypot(f.R, f.H / 2) + 0.002, up_ = [2 * (s.quat[0] * s.quat[1] - s.quat[2] * s.quat[3]), 1 - 2 * (s.quat[0] ** 2 + s.quat[2] ** 2), 2 * (s.quat[1] * s.quat[2] + s.quat[0] * s.quat[3])], c = s.pos.map((v, a) => v + up_[a] * f.H / 2); corner(c.map((v) => v - R), c.map((v) => v + R)); }
    for (const p of pts) { const q = [0, 1, 3].map((i) => vp[i] * p[0] + vp[4 + i] * p[1] + vp[8 + i] * p[2] + vp[12 + i]); if (q[2] < 0.05) { x0 = y0 = -1; x1 = y1 = 1; break; } const a = q[0] / q[2], b = q[1] / q[2]; x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b); }
    const px = (v, n) => Math.min(n, Math.max(0, (v * 0.5 + 0.5) * n)), sx = Math.floor(px(x0, w)), sy = Math.floor(px(y0, h)), sw = Math.ceil(px(x1, w)) - sx, sh = Math.ceil(px(y1, h)) - sy;
    if (sw <= 0 || sh <= 0) return false;
    v.rect = [sx, sy, sw, sh];

    r.post.state(); gl.bindVertexArray(this.vao);
    const pts2 = { ...trace, uPart: 0, uViewProj: vp, uEye: eye, uRight: right, uUp: up, uPixel: pix * (r.vh / h) };
    bind(gl, 0, gl.TEXTURE_2D, this.tPart || r.textiles.white);
    gl.bindFramebuffer(gl.FRAMEBUFFER, v.fDrop); gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.mix) bind(gl, 1, gl.TEXTURE_2D, this.tKS);
    if (this.n) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); this.use(this.mix ? this.mixPrograms().drop : this.pDrop, { ...pts2, uKS: 1 }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n * 4); gl.disable(gl.DEPTH_TEST); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, v.fSpan); gl.viewport(0, 0, v.sw, v.sh); gl.clearColor(1e4, 1e4, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (f) {
      gl.enable(gl.BLEND); gl.blendEquation(gl.MIN); gl.blendFunc(gl.ONE, gl.ONE);
      this.use(this.pSpan, { ...pts2, uRad: 1.75 * this.d, uPixel: pix * (r.vh / v.sh) }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
      gl.disable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD);
    }
    return true;
  }
  // Made only when see-through cloth and water meet.
  veilTargets(w, h) {
    const gl = this.gl, v = this.views[0];
    if (!v.fVeilA) {
      v.tVeilD = texture(gl, { w, h, internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, min: gl.NEAREST, mag: gl.NEAREST });
      for (const k of ['A', 'B']) { v['tVeil' + k] = this.rt(w, h); v['fVeil' + k] = framebuffer(gl, [v['tVeil' + k]], v.tVeilD); }
    }
    return [v.fVeilA, v.fVeilB];
  }
  bindFront(a, b) { const v = this.views[0]; bind(this.gl, a, this.gl.TEXTURE_2D, v.tSpan); bind(this.gl, b, this.gl.TEXTURE_2D, v.tDrop); }

  // src holds the finished scene (colour and depth); water and glass are drawn back into it.
  draw(src, w, h, cam, common, o, inv, mirror = false) {
    const gl = this.gl, r = this.r, v = this.views[mirror ? 1 : 0], { eye, vp, view, near, far } = cam, right = [view[0], view[4], view[8]], up = [view[1], view[5], view[9]], pix = r.pix;
    if (!v.ready) this.spans(w, h, cam, o, mirror);
    v.ready = false; if (!v.rect) return;
    const f = this.field, trace = this.traceUniforms(o.floor), [sx, sy, sw, sh] = v.rect;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, v.fCopy); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    r.post.state(); gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, src); gl.viewport(0, 0, w, h); gl.enable(gl.SCISSOR_TEST); gl.scissor(sx, sy, sw, sh);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS); gl.depthMask(true);
    bind(gl, 0, gl.TEXTURE_2D, v.tCol); bind(gl, 1, gl.TEXTURE_2D, v.tDep); bind(gl, 2, gl.TEXTURE_2D, v.tSpan); bind(gl, 3, gl.TEXTURE_2D, v.tDrop); bind(gl, 4, gl.TEXTURE_2D, this.tField || r.textiles.white);
    bind(gl, 7, gl.TEXTURE_2D, r.keyTex, r.cmp); bind(gl, 8, gl.TEXTURE_2D, r.keyTex); bind(gl, 9, gl.TEXTURE_2D, r.domeTex, r.cmp); bind(gl, 10, gl.TEXTURE_CUBE_MAP, r.cubeEnv); bind(gl, 12, gl.TEXTURE_2D, r.domeTex); bind(gl, 13, gl.TEXTURE_2D, this.causticTex);
    const L = this.look, F = r.env.floor; if (cam.veiled) { bind(gl, 14, gl.TEXTURE_2D, v.tVeilA); bind(gl, 15, gl.TEXTURE_2D, v.tVeilB); }
    const mixed = this.mixed && this.mixPrograms(), kitchen = this.pots.length > 0;
    if (mixed) { bind(gl, 5, gl.TEXTURE_2D, this.tMixF || r.textiles.white); this.bindVessels(); if (kitchen) bind(gl, 14, gl.TEXTURE_2D, v.tDropK || v.tDrop); }
    this.use(!mixed ? (mirror ? this.pMirror : this.pWater) : kitchen || !this.tank ? (mirror ? mixed.mirrorGlass : mixed.glass) : mirror ? mixed.mirrorWater : mixed.water, {
      uMixF: 5, uDropM: 14,
      ...common, ...r.envU, ...r.back, ...trace, uScene: 0, uSceneZ: 1, uSpan: 2, uDrops: 3, uField: 4, uEye: eye, uViewProj: vp, uInvViewProj: inv, uRes: [w, h], uRight: right, uUp: up, uPixel: pix * (r.vh / h),
      uFloorLit: r.back.uSkyShow ? r.avgIrr.map((v, k) => (v * F.color[k]) / Math.PI) : r.back.uBackLow, uScatter: L.scatter, uFoamCol: L.foamCol, uMurk: L.cloud, uFoam: L.foam, uGlass: this.tank ? 1 : 0, uWet: f ? 1 : 0, uFade: r.env.fade, uVeil: cam.veiled ? 1 : 0, uVeilA: 14, uVeilB: 15, uNear: near, uFar: far, uHi: this.hi || [0, 0, 0],
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST); gl.depthFunc(gl.LEQUAL);
  }

  // Drinks that let no light through, seen from a light.
  depth(vp, seed) {
    if (!this.mix || !this.n) return; const gl = this.gl, M = this.mixPrograms(), row = (i) => Math.hypot(vp[i], vp[i + 4], vp[i + 8]);
    bind(gl, 0, gl.TEXTURE_2D, this.tPart); bind(gl, 1, gl.TEXTURE_2D, this.tKS); gl.bindVertexArray(this.vao); this.use(M.blob, { uPart: 0, uKS: 1, uViewProj: vp, uD: this.d, uScale: [row(0), row(1)], uSeed: seed }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
  }

  // Lays the see-through cloth in front of the water over the picture.
  over(from, to, w, h) {
    const gl = this.gl, v = this.views[0];
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, v.fCopy); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    this.r.post.state(); gl.bindVertexArray(this.vao); gl.bindFramebuffer(gl.FRAMEBUFFER, to); gl.viewport(0, 0, w, h);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    bind(gl, 0, gl.TEXTURE_2D, v.tCol); this.use(this.pOver, { uTex: 0 }); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND); gl.depthMask(true);
  }
}

// Turns plain settings into optical coefficients. `clarity` is the depth in metres at which the liquid reaches its colour.
export function liquidLook(o, lin) {
  const c = lin(o.waterColor), depth = Math.max(o.clarity, 0.005);
  return { ior: o.ior, absorb: c.map((v) => -Math.log(Math.min(Math.max(v, 0.004), 0.998)) / depth), cloud: o.cloudy > 0 ? 0.06 * Math.pow(4000, o.cloudy) - 0.06 : 0, scatter: lin(o.scatterColor), foam: o.foam, foamCol: lin(o.foamColor), caustics: o.caustics };
}
