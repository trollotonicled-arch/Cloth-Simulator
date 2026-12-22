import { createProgram, setUniforms, texture, framebuffer, bind, FULLSCREEN_VS } from './gl.js';
import * as S from './shaders.js';
import { Textiles } from './textiles.js';
import { Post } from './post.js';
import { meshFor } from './meshes.js';
import { Water, liquidLook } from './water.js';
import { BodyView } from './body.js';
import { FoodView } from './food.js';
import { envById, envUniforms, keyDirection, DomeSampler } from './env.js';
import { add, sub, scale, dot, cross, normalize, mul, perspective, lookAt, orthoLight, basis, fromTRS, hexToLinear } from '../math.js';

const TEXW = 1024;
const KINDS = { porcelain: 0, marble: 1, plaster: 2, brass: 3, steel: 4, walnut: 5, lacquer: 6, linen: 7, enamel: 8, board: 9, glow: 10 };
const parked = (s) => s.pos[1] < -5;      // a tool that is put away waits far below the floor

export const QUALITY = {
  low: { dome: 8, tile: 256, domePcf: 3, key: 1024, block: 6, pcf: 8, tess: 1, msaa: 2, update: 2, mirror: 0.35 },
  medium: { dome: 10, tile: 384, domePcf: 3, key: 1536, block: 8, pcf: 12, tess: 2, msaa: 4, update: 5, mirror: 0.5 },
  high: { dome: 16, tile: 512, domePcf: 4, key: 2048, block: 12, pcf: 20, tess: 2, msaa: 4, update: 16, mirror: 0.5 },
  ultra: { dome: 24, tile: 640, domePcf: 5, key: 3072, block: 16, pcf: 28, tess: 3, msaa: 4, update: 24, mirror: 0.75 },
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.float = !!gl.getExtension('EXT_color_buffer_float');
    if (!this.float && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('This GPU cannot render to floating point targets.');
    gl.getExtension('OES_texture_float_linear');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.programs = new Map();
    this.textiles = new Textiles(gl, this.aniso);
    this.post = new Post(gl);
    this.water = new Water(this); this.body = new BodyView(this); this.food = new FoodView(this);
    this.solids = []; this.meshCache = new Map();
    this.nv = this.nt = this.nb = 0; this.hand = 1;
    this.center = [0, 0.8, 0]; this.radius = 1.8;
    this.samples = 0; this.frame = 0;
    this.initGeometry(); this.initEnv();
    this.setQuality('high');
  }

  // ---------------------------------------------------------------- set-up
  prog(name, vs, fs, defs = {}) {
    const key = name + JSON.stringify(defs);
    let p = this.programs.get(key);
    if (!p) { p = createProgram(this.gl, vs, fs, defs, name); this.programs.set(key, p); }
    return p;
  }

  setQuality(q) {
    if (this.qname === q) return;
    this.qname = q; const Q = (this.q = QUALITY[q]), gl = this.gl;
    const D = { DOME: Q.dome, DOME_PCF: Q.domePcf, KEY_BLOCK: Q.block, KEY_PCF: Q.pcf, TESS: Q.tess };
    this.pCloth = this.prog('cloth', S.CLOTH_VS, S.CLOTH_FS, D);
    this.pRim = this.prog('rim', S.RIM_VS, S.CLOTH_FS, D);
    this.pFray = this.prog('fray', S.FRAY_VS, S.CLOTH_FS, { ...D, FRAY: 1 });
    this.pVeil = this.prog('cloth surface', S.CLOTH_VS, S.VEIL_FS, D);
    this.pSolid = this.prog('solid', S.SOLID_VS, S.SOLID_FS, D);
    this.pFloor = this.prog('floor', S.FLOOR_VS, S.FLOOR_FS, D);
    this.pSky = this.prog('sky', S.SKY_VS, S.SKY_FS);
    this.pDepth = this.prog('cloth depth', S.CLOTH_DEPTH_VS, S.DEPTH_FS);
    this.pSolidDepth = this.prog('solid depth', S.SOLID_DEPTH_VS, S.DEPTH_FS);
    this.water.setQuality(q, D); this.body.setQuality(D); this.food.setQuality(D);
    for (const t of [this.keyTex, this.domeTex]) if (t) gl.deleteTexture(t);
    for (const f of [this.keyFbo, this.domeFbo]) if (f) gl.deleteFramebuffer(f);
    const depth = (n) => texture(gl, { w: n, h: n, internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, min: gl.NEAREST, mag: gl.NEAREST });
    this.keyTex = depth(Q.key); this.keyFbo = framebuffer(gl, [], this.keyTex);
    this.tiles = Math.ceil(Math.sqrt(Q.dome));
    this.domeTex = depth(this.tiles * Q.tile); this.domeFbo = framebuffer(gl, [], this.domeTex);
    this.domeNext = 0; this.domeAll = true;
    this.buildPatch(Q.tess);
    if (this.env) this.buildDome();
    this.vw = 0; this.samples = 0;
  }

  initGeometry() {
    const gl = this.gl;
    this.texH = 96;
    const dt = () => texture(gl, { w: TEXW, h: this.texH, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, min: gl.NEAREST, mag: gl.NEAREST });
    this.tPos = dt(); this.tNrm = dt(); this.tTan = dt(); this.tUv = dt();
    this.bIndex = gl.createBuffer(); this.bTri = gl.createBuffer(); this.bEdge = gl.createBuffer();
    this.bPatch = gl.createBuffer(); this.bPatchIdx = gl.createBuffer(); this.bRim = gl.createBuffer(); this.bFray = gl.createBuffer();
    this.vDepth = gl.createVertexArray(); this.vCloth = gl.createVertexArray(); this.vRim = gl.createVertexArray(); this.vFray = gl.createVertexArray(); this.vEmpty = gl.createVertexArray();
    gl.bindVertexArray(this.vDepth); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bIndex); gl.bindVertexArray(null);
    this.cmp = gl.createSampler();
    for (const [k, v] of [[gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.samplerParameteri(this.cmp, k, v);
    // fray ribbons: 5 segments
    const fr = []; for (let i = 0; i <= 5; i++) fr.push(i / 5, -1, i / 5, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bFray); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(fr), gl.STATIC_DRAW);
    this.perEdge = 7;
  }

  buildPatch(T) {
    const gl = this.gl, v = [], idx = [], id = {};
    for (let j = 0; j <= T; j++) for (let i = 0; i <= T - j; i++) { id[`${i},${j}`] = v.length / 2; v.push(i / T, j / T); }
    for (let j = 0; j < T; j++) for (let i = 0; i < T - j; i++) {
      idx.push(id[`${i},${j}`], id[`${i + 1},${j}`], id[`${i},${j + 1}`]);
      if (i + j < T - 1) idx.push(id[`${i + 1},${j}`], id[`${i + 1},${j + 1}`], id[`${i},${j + 1}`]);
    }
    this.patchCount = idx.length;
    gl.bindVertexArray(this.vCloth);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bPatch); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bTri);
    gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 3, gl.INT, 0, 0); gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bPatchIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    const rim = []; for (let i = 0; i <= T; i++) rim.push(i / T, -1, i / T, 1);
    this.rimCount = rim.length / 2;
    gl.bindVertexArray(this.vRim);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bRim); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rim), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bEdge);
    gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 4, gl.INT, 0, 0); gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(this.vFray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bFray); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bEdge);
    gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 4, gl.INT, 0, 0); gl.vertexAttribDivisor(1, this.perEdge);
    gl.bindVertexArray(null);
  }

  // ----------------------------------------------------------- environment
  initEnv() {
    const gl = this.gl;
    this.pEq = this.prog('env equirect', FULLSCREEN_VS, S.ENV_EQUIRECT_FS);
    this.pCube = this.prog('env cube', FULLSCREEN_VS, S.ENV_CUBE_FS);
    this.pFilter = this.prog('env filter', FULLSCREEN_VS, S.ENV_FILTER_FS);
    this.eqW = 96; this.eqH = 48;
    this.eqTex = texture(gl, { w: this.eqW, h: this.eqH, internal: this.float ? gl.RGBA32F : gl.RGBA16F, format: gl.RGBA, type: this.float ? gl.FLOAT : gl.HALF_FLOAT, min: gl.NEAREST, mag: gl.NEAREST });
    this.eqFbo = framebuffer(gl, [this.eqTex]);
    this.cubeSize = 256; this.cubeLods = 6;
    const cube = () => {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_CUBE_MAP, t);
      gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 9, gl.RGBA16F, this.cubeSize, this.cubeSize);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    };
    this.cubeRaw = cube(); this.cubeEnv = cube();
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.cubeEnv); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAX_LEVEL, this.cubeLods - 1);
    this.cubeFbo = gl.createFramebuffer();
  }

  // o: { env, keyAz, keyEl, keyPower, keySize, ambient }
  setLighting(o) {
    const key = JSON.stringify(o);
    if (key === this.lightKey) return;
    this.lightKey = key;
    const gl = this.gl, e = envById(o.env);
    this.env = e; this.light = o;
    const kd = keyDirection(o.keyAz, o.keyEl);
    this.keyDir = kd; this.keyTan = Math.tan((o.keySize * Math.PI) / 180);
    this.keyCol = e.key.color.map((c) => c * o.keyPower);
    const amb = o.ambient;
    const fl = e.floor.color, ny = Math.max(kd[1], 0);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.bindVertexArray(this.vEmpty);
    // first without a ground, to learn how brightly the ground is lit
    const px = new Float32Array(this.eqW * this.eqH * 4);
    const eq = (ground) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.eqFbo); gl.viewport(0, 0, this.eqW, this.eqH);
      this.pEq.finish(); gl.useProgram(this.pEq.p); setUniforms(gl, this.pEq, envUniforms(e, kd, ground)); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, this.eqW, this.eqH, gl.RGBA, gl.FLOAT, px);
      return new DomeSampler(px.slice(), this.eqW, this.eqH);
    };
    const up = eq([0, 0, 0]).irradiance().up;
    const lit = up.map((v, k) => v * amb + this.keyCol[k] * ny);
    this.ground = lit.map((v, k) => (v * fl[k] * 0.72) / Math.PI / amb);     // some of it is always shadowed
    this.sampler = eq(this.ground);
    this.envU = envUniforms(e, kd, this.ground);
    const mean = this.sampler.irradiance().mean;
    this.avgIrr = mean.map((v, k) => v * amb + this.keyCol[k] * 0.25);
    // the seamless backdrop is the same paper as the floor, falling off with height
    const b = e.back, t = (b && b.tint) || [1, 1, 1], face = lit.map((v, k) => (v * fl[k]) / Math.PI);
    this.back = b ? { uBackTop: face.map((v, k) => v * b.top * t[k] * 1.1), uBackLow: face.map((v, k) => v * b.low * t[k]), uBackCenter: normalize(b.center), uSkyShow: 0 }
      : { uBackTop: [0, 0, 0], uBackLow: [0, 0, 0], uBackCenter: [0, 0, 1], uSkyShow: 1 };
    if (e.floor.kind !== 0 && b) { const w = [0.5, 0.48, 0.45]; this.back.uBackTop = lit.map((v, k) => (v * w[k] * b.top * t[k]) / Math.PI); this.back.uBackLow = lit.map((v, k) => (v * w[k] * b.low * t[k]) / Math.PI); }

    this.pCube.finish(); this.pFilter.finish();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cubeFbo);
    gl.useProgram(this.pCube.p); setUniforms(gl, this.pCube, this.envU); gl.viewport(0, 0, this.cubeSize, this.cubeSize);
    const face2 = (tex, i, l) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, tex, l);
    for (const tex of [this.cubeRaw, this.cubeEnv]) for (let i = 0; i < 6; i++) { face2(tex, i, 0); setUniforms(gl, this.pCube, { uFace: i }); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    bind(gl, 0, gl.TEXTURE_CUBE_MAP, this.cubeRaw); gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    gl.useProgram(this.pFilter.p);
    for (let l = 1; l < this.cubeLods; l++) {
      gl.viewport(0, 0, this.cubeSize >> l, this.cubeSize >> l);
      for (let i = 0; i < 6; i++) { face2(this.cubeEnv, i, l); setUniforms(gl, this.pFilter, { uFace: i, uSrc: 0, uRoughness: l / (this.cubeLods - 1), uSize: this.cubeSize }); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    }
    this.buildDome();
    this.samples = 0;
  }

  buildDome(jx = 0.5, jy = 0.37) {
    const n = this.q.dome, amb = this.light.ambient, s = this.sampler.sample(n, jx, jy);
    this.dome = s.map((q) => { const [x, y] = basis(q.dir); return { ...q, x, y }; });
    const f = (k, m) => { const a = new Float32Array(n * m); this.dome.forEach((q, i) => a.set(k(q), i * m)); return a; };
    this.domeU = { uDomeDir: f((q) => q.dir, 3), uDomeX: f((q) => q.x, 3), uDomeY: f((q) => q.y, 3), uDomeCol: f((q) => [...q.col.map((c) => c * amb), q.w / Math.PI], 4), uDomeTan: f((q) => [Math.min(Math.sqrt(q.w / Math.PI), 1.1)], 1) };
    this.domeAll = true;
  }

  // ---------------------------------------------------------------- fabric
  setFabric(f) {
    this.fabric = f;
    this.textiles.bakeWeave(f.weave);
    const lin = f.colors.map(hexToLinear);
    this.textiles.bakePrint(f.print, lin[0], lin[1], lin[2]);
    this.samples = 0;
  }
  setLiquid(o) { this.water.look = liquidLook(o, hexToLinear); this.samples = 0; }
  setWater(m) { this.water.setParticles(m); this.samples = 0; }
  setFood(m) { this.food.set(m); this.samples = 0; }
  setPrintImage(img) { this.textiles.setImage(img); }

  // --------------------------------------------------------------- content
  upload(tex, data, nv) {
    const gl = this.gl, rows = Math.ceil(nv / TEXW);
    bind(gl, 0, gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const full = Math.floor(nv / TEXW), rest = nv - full * TEXW;
    if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEXW, full, gl.RGBA, gl.FLOAT, data, 0);
    if (rest && rows > full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, rest, 1, gl.RGBA, gl.FLOAT, data, full * TEXW * 4);
  }

  setTopology({ tri, edges, uv, nv, hand, meta }) {
    const gl = this.gl;
    this.nv = nv; this.nt = tri.length / 3; this.nb = edges.length / 4; this.hand = hand; this.meta = meta; this.tri = tri;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bIndex); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(tri.buffer, tri.byteOffset, tri.length), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bTri); gl.bufferData(gl.ARRAY_BUFFER, tri, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bEdge); gl.bufferData(gl.ARRAY_BUFFER, edges, gl.DYNAMIC_DRAW);
    this.upload(this.tUv, uv, nv);
  }

  // Back-to-front triangle order for sheer fabrics: one counting sort over quantised depth.
  sortTriangles(eye) {
    const P = this.cpuP, t = this.tri, n = this.nt, B = 8192;
    if (!P || !n) return;
    if (!this.sKey || this.sKey.length < n) { this.sKey = new Uint16Array(n * 1.3 | 0); this.sOut = new Int32Array((n * 1.3 | 0) * 3); this.sCnt = new Uint32Array(B + 1); this.sD = new Float32Array(n * 1.3 | 0); }
    const { sKey, sOut, sCnt, sD } = this; let lo = 1e9, hi = -1e9;
    for (let i = 0, k = 0; i < n; i++, k += 3) {
      const a = t[k] * 4, b = t[k + 1] * 4, c = t[k + 2] * 4;
      const x = (P[a] + P[b] + P[c]) / 3 - eye[0], y = (P[a + 1] + P[b + 1] + P[c + 1]) / 3 - eye[1], z = (P[a + 2] + P[b + 2] + P[c + 2]) / 3 - eye[2];
      const d = Math.sqrt(x * x + y * y + z * z); sD[i] = d; if (d < lo) lo = d; if (d > hi) hi = d;
    }
    const s = (B - 1) / (hi - lo || 1); sCnt.fill(0);
    for (let i = 0; i < n; i++) { const q = (hi - sD[i]) * s | 0; sKey[i] = q; sCnt[q + 1]++; }
    for (let i = 0; i < B; i++) sCnt[i + 1] += sCnt[i];
    for (let i = 0; i < n; i++) { const o = sCnt[sKey[i]]++ * 3, k = i * 3; sOut[o] = t[k]; sOut[o + 1] = t[k + 1]; sOut[o + 2] = t[k + 2]; }
    const gl = this.gl; gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, this.bTri); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sOut, 0, n * 3);
  }

  setFrame(P, N, T, nv, box, spacing = 0.012) {
    this.cpuP = P; this.gap = this.kitchen && !nv ? 0.0003 : Math.min(Math.max(spacing * 0.45, 0.004), 0.012);
    this.upload(this.tPos, P, nv); this.upload(this.tNrm, N, nv); this.upload(this.tTan, T, nv);
    this.nv = nv; this.box = box;
    this.samples = 0;
  }

  setSolids(list) {
    const gl = this.gl, keep = new Set(); this.kitchen = list.some((c) => c.type === 6 || c.kitchen);
    this.solids = list.map((c) => {
      const key = JSON.stringify([c.type, c.dims, c.sdf, c.scale, c.vessel, c.shape]); keep.add(key);
      if (!this.meshCache.has(key)) {
        const m = meshFor(c), vao = gl.createVertexArray(), bufs = [];
        const buf = (target, data) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); bufs.push(b); };
        gl.bindVertexArray(vao);
        buf(gl.ARRAY_BUFFER, m.pos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        buf(gl.ARRAY_BUFFER, m.nrm); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
        buf(gl.ELEMENT_ARRAY_BUFFER, m.idx); gl.bindVertexArray(null);
        let r = 0; for (let i = 0; i < m.pos.length; i += 3) r = Math.max(r, Math.hypot(m.pos[i], m.pos[i + 1], m.pos[i + 2]));
        this.meshCache.set(key, { vao, bufs, n: m.idx.length, r });
      }
      return { ...c, mesh: this.meshCache.get(key), model: fromTRS(c.pos, c.quat) };
    });
    for (const [k, m] of this.meshCache) if (!keep.has(k)) { gl.deleteVertexArray(m.vao); m.bufs.forEach((b) => gl.deleteBuffer(b)); this.meshCache.delete(k); }
  }
  moveSolids(tr) { this.solids.forEach((s, i) => { const o = i * 7; if (o + 6 < tr.length) { s.pos = [tr[o], tr[o + 1], tr[o + 2]]; s.quat = [tr[o + 3], tr[o + 4], tr[o + 5], tr[o + 6]]; s.model = fromTRS(s.pos, s.quat); } }); }

  // --------------------------------------------------------------- shadows
  fitBounds() {
    const b = this.box, wb = this.water.body, lo = b ? b.slice(0, 3) : [1e9, 1e9, 1e9], hi = b ? b.slice(3, 6) : [-1e9, -1e9, -1e9];
    if (wb) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], wb[0][a]); hi[a] = Math.max(hi[a], wb[1][a]); }
    if (this.body.on) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], this.body.box[a]); hi[a] = Math.max(hi[a], this.body.box[a + 3]); }
    if (this.food.box) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], this.food.box[a]); hi[a] = Math.max(hi[a], this.food.box[a + 3]); }
    for (const s of this.solids) { if (parked(s)) continue; const r = Math.min(s.mesh.r, 1.3); for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], s.pos[a] - r); hi[a] = Math.max(hi[a], s.pos[a] + r); } }
    for (let a = 0; a < 3; a++) { lo[a] = Math.max(lo[a], a === 1 ? -0.05 : -2.6); hi[a] = Math.min(hi[a], a === 1 ? 3.6 : 2.6); if (hi[a] < lo[a]) hi[a] = lo[a] + 0.1; }
    const q = this.kitchen ? 0.04 : 0.1, c = lo.map((v, a) => Math.round((v + hi[a]) / 2 / q) * q);
    let r = 0; for (let a = 0; a < 3; a++) r += ((hi[a] - lo[a]) / 2) ** 2;
    r = Math.sqrt(r); r = this.kitchen && r < 0.7 ? Math.ceil((r + 0.02) / 0.06) * 0.06 : Math.ceil((r + 0.12) / 0.2) * 0.2;
    if (r !== this.radius || c.some((v, i) => v !== this.center[i])) { this.radius = r; this.center = c; this.domeAll = true; }
  }

  drawDepth(vp, seed) {
    const gl = this.gl, f = this.fabric;
    // thin or open fabrics let part of the light through: a stochastic shadow map
    const op = Math.min(1, f.opacity * (1 - (f.weaveOpen || 0) * f.gaps));
    this.pDepth.finish(); gl.useProgram(this.pDepth.p); setUniforms(gl, this.pDepth, { uViewProj: vp, uPos: 0, uOpacity: op, uSeed: seed });
    bind(gl, 0, gl.TEXTURE_2D, this.tPos);
    if (this.nt) { gl.bindVertexArray(this.vDepth); gl.drawElements(gl.TRIANGLES, this.nt * 3, gl.UNSIGNED_INT, 0); }
    this.pSolidDepth.finish();
    if (this.solids.length) {
      gl.useProgram(this.pSolidDepth.p); setUniforms(gl, this.pSolidDepth, { uViewProj: vp, uOpacity: 1 });
      for (const s of this.solids) { if (s.mat === 'glass' || parked(s)) continue; gl.uniformMatrix4fv(this.pSolidDepth.u.uModel.loc, false, s.model); gl.bindVertexArray(s.mesh.vao); gl.drawElements(gl.TRIANGLES, s.mesh.n, gl.UNSIGNED_INT, 0); }
    }
    this.body.depth(vp); this.food.depth(vp); this.water.depth(vp, seed);
    // glass keeps a little of the light back
    if (this.water.clear) { gl.useProgram(this.pSolidDepth.p); setUniforms(gl, this.pSolidDepth, { uViewProj: vp, uOpacity: 0.13, uSeed: seed }); for (const s of this.solids) if (s.type === 6 && s.mat === 'glass' && !parked(s)) { gl.uniformMatrix4fv(this.pSolidDepth.u.uModel.loc, false, s.model); gl.bindVertexArray(s.mesh.vao); gl.drawElements(gl.TRIANGLES, s.mesh.n, gl.UNSIGNED_INT, 0); } }
  }

  shadows(kd, seed) {
    const gl = this.gl, Q = this.q;
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    this.keyMat = orthoLight(kd, this.center, this.radius);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.keyFbo); gl.viewport(0, 0, Q.key, Q.key); gl.clear(gl.DEPTH_BUFFER_BIT);
    this.drawDepth(this.keyMat, seed);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.domeFbo);
    gl.enable(gl.SCISSOR_TEST);
    const n = this.domeAll ? Q.dome : Math.min(Q.update, Q.dome);
    for (let k = 0; k < n; k++) {
      const i = this.domeAll ? k : this.domeNext++ % Q.dome, x = (i % this.tiles) * Q.tile, y = Math.floor(i / this.tiles) * Q.tile;
      gl.viewport(x, y, Q.tile, Q.tile); gl.scissor(x, y, Q.tile, Q.tile); gl.clear(gl.DEPTH_BUFFER_BIT);
      this.drawDepth(orthoLight(this.dome[i].dir, this.center, this.radius), seed + i);
    }
    gl.disable(gl.SCISSOR_TEST);
    this.domeAll = false;
  }

  // --------------------------------------------------------------- targets
  resize(w, h) {
    if (w === this.vw && h === this.vh) return;
    const gl = this.gl;
    this.vw = w; this.vh = h; this.samples = 0;
    for (const r of [this.rbC, this.rbD]) if (r) gl.deleteRenderbuffer(r);
    for (const f of [this.fMs, this.fRes, this.fMir]) if (f) gl.deleteFramebuffer(f);
    for (const t of [this.tCol, this.tDep, this.tMir, this.tMirD]) if (t) gl.deleteTexture(t);
    const ms = Math.min(this.q.msaa, gl.getParameter(gl.MAX_SAMPLES));
    this.rbC = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.rbC); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, ms, gl.RGBA16F, w, h);
    this.rbD = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.rbD); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, ms, gl.DEPTH_COMPONENT24, w, h);
    this.fMs = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fMs);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.rbC);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.rbD);
    this.tCol = texture(gl, { w, h, internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT });
    this.tDep = texture(gl, { w, h, internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, min: gl.NEAREST, mag: gl.NEAREST });
    this.fRes = framebuffer(gl, [this.tCol], this.tDep);
    const mw = (this.mw = Math.max(8, Math.round(w * this.q.mirror))), mh = (this.mh = Math.max(8, Math.round(h * this.q.mirror)));
    this.mLods = Math.floor(Math.log2(Math.max(mw, mh)));
    this.tMir = texture(gl, { w: mw, h: mh, internal: gl.RGBA16F, levels: this.mLods + 1, min: gl.LINEAR_MIPMAP_LINEAR });
    this.tMirD = texture(gl, { w: mw, h: mh, internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, min: gl.NEAREST, mag: gl.NEAREST });
    this.fMir = framebuffer(gl, [this.tMir], this.tMirD);
    this.post.resize(w, h, this.float); this.body.resize(w, h);
  }

  // ------------------------------------------------------------------ draw
  // Everything opaque first; sheer cloth is blended over the finished background.
  bindAll(mirror) {
    const gl = this.gl;
    bind(gl, 0, gl.TEXTURE_2D, this.tPos); bind(gl, 1, gl.TEXTURE_2D, this.tNrm); bind(gl, 2, gl.TEXTURE_2D, this.tTan); bind(gl, 3, gl.TEXTURE_2D, this.tUv);
    bind(gl, 4, gl.TEXTURE_2D, this.textiles.A); bind(gl, 5, gl.TEXTURE_2D, this.textiles.B); bind(gl, 6, gl.TEXTURE_2D, this.textiles.P);
    bind(gl, 7, gl.TEXTURE_2D, this.keyTex, this.cmp); bind(gl, 8, gl.TEXTURE_2D, this.keyTex); bind(gl, 9, gl.TEXTURE_2D, this.domeTex, this.cmp); bind(gl, 10, gl.TEXTURE_CUBE_MAP, this.cubeEnv);
    bind(gl, 12, gl.TEXTURE_2D, this.domeTex); bind(gl, 11, gl.TEXTURE_2D, mirror ? this.textiles.white : this.tMir); bind(gl, 13, gl.TEXTURE_2D, this.water.causticTex);
  }

  get sheer() { const f = this.fabric; return f.opacity * (1 - f.gaps * (f.weaveOpen || 0)) < 0.99; }

  drawSolids(vp, eye, common, mirror, proj) {
    const gl = this.gl, u = { ...common, uViewProj: vp, uEye: eye, uClip: mirror ? 0.0 : -100 };
    this.bindAll(mirror);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);

    if (this.solids.length) {
      gl.disable(gl.CULL_FACE); gl.useProgram(this.pSolid.p); setUniforms(gl, this.pSolid, u);
      for (const s of this.solids) {
        if (s.mat === 'glass' || parked(s)) continue;
        setUniforms(gl, this.pSolid, { uModel: s.model, uPush: this.pushSolid(proj, eye, s), uKind: KINDS[s.mat] ?? 0, uTintC: s.tint || [0.30, 0.022, 0.018] });
        gl.bindVertexArray(s.mesh.vao); gl.drawElements(gl.TRIANGLES, s.mesh.n, gl.UNSIGNED_INT, 0);
      }
    }
    this.body.draw(vp, eye, common, mirror); this.food.draw(vp, eye, common, mirror); if (this.food.on) this.bindAll(mirror);
  }

  // layer: see uLayer. Water is drawn between the cloth behind it and the see-through cloth in front.
  drawCloth(vp, eye, common, mirror, layer = 0) {
    if (!this.nt) return;
    const gl = this.gl, f = this.fabric, m = this.meta, sheer = this.sheer && !mirror;
    const u = {
      ...common, uViewProj: vp, uEye: eye, uClip: mirror ? 0.0 : -100, ...this.fabricUniforms(f), uHand: this.hand, uBlend: sheer ? 1 : 0, uLayer: layer, uFrontPad: layer ? this.water.d * 2 : 0,
      uPrintScale: f.printWhole ? [1 / m.w, 1 / m.h] : [1 / f.printSize, 1 / f.printSize],
    };
    this.bindAll(mirror); if (layer) this.water.bindFront(14, 15);
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
    gl.useProgram(this.pCloth.p); setUniforms(gl, this.pCloth, u);
    if (sheer) {
      this.sortTriangles(eye);
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE); setUniforms(gl, this.pCloth, { uSide: 1, uThick: 0 });
      // Layers never reject each other: a triangle sorted slightly out of turn must not punch a hole. Depth follows afterwards.
      const all = () => gl.drawElementsInstanced(gl.TRIANGLES, this.patchCount, gl.UNSIGNED_SHORT, 0, this.nt);
      gl.bindVertexArray(this.vCloth); gl.depthMask(false); all();
      if (f.film && this.nb) { gl.useProgram(this.pRim.p); setUniforms(gl, this.pRim, u); gl.bindVertexArray(this.vRim); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.rimCount, this.nb); gl.useProgram(this.pCloth.p); gl.bindVertexArray(this.vCloth); }
      gl.depthMask(true); gl.disable(gl.BLEND);
      if (layer === 2 || f.film) return;      // clear film leaves no depth: rays in the water go on to whatever is behind it
      gl.colorMask(false, false, false, false); all(); gl.colorMask(true, true, true, true);
    } else {
      gl.enable(gl.CULL_FACE); gl.bindVertexArray(this.vCloth);
      for (const side of [1, -1]) {
        gl.cullFace((side > 0) === !mirror ? gl.BACK : gl.FRONT);
        setUniforms(gl, this.pCloth, { uSide: side, uHand: this.hand * side });
        gl.drawElementsInstanced(gl.TRIANGLES, this.patchCount, gl.UNSIGNED_SHORT, 0, this.nt);
      }
      gl.disable(gl.CULL_FACE);
    }
    if (!this.nb || mirror) return;
    if (!sheer) { gl.useProgram(this.pRim.p); setUniforms(gl, this.pRim, u); gl.bindVertexArray(this.vRim); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.rimCount, this.nb); }
    if (f.fray > 0 && common.uView === 0) {
      gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      gl.useProgram(this.pFray.p); setUniforms(gl, this.pFray, { ...u, uFray: f.fray, uYarn: f.yarn, uPerEdge: this.perEdge, uPix: this.pix });
      gl.bindVertexArray(this.vFray); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 12, this.nb * this.perEdge);
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    }
  }

  // Notes the nearest and the farthest layer of the cloth for the water behind and between them.
  drawVeil(vp, eye, targets, W, H) {
    const gl = this.gl; this.bindAll(false);
    this.pVeil.finish(); gl.useProgram(this.pVeil.p); setUniforms(gl, this.pVeil, { uPos: 0, uNrm: 1, uTan: 2, uUvs: 3, uViewProj: vp, uEye: eye, uSide: 1, uThick: 0, uSmooth: 0.85, uHand: this.hand });
    gl.bindVertexArray(this.vCloth); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0);
    targets.forEach((f, far) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.clearDepth(far ? 0 : 1); gl.depthFunc(far ? gl.GEQUAL : gl.LEQUAL); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawElementsInstanced(gl.TRIANGLES, this.patchCount, gl.UNSIGNED_SHORT, 0, this.nt);
    });
    gl.clearDepth(1); gl.depthFunc(gl.LEQUAL);
  }

  fabricUniforms(f) {
    return {
      uPos: 0, uNrm: 1, uTan: 2, uUvs: 3, uWeaveA: 4, uWeaveB: 5, uPrint: 6,
      uThick: f.thickness, uSmooth: 0.85, uTile: f.weave.threads * f.weave.pitch, uWeaveDepth: f.weaveDepth, uPrintOffset: [0, 0],
      uTint: f.sheetTints, uWeft: hexToLinear(f.weftColor || '#ffffff'), uWeftMix: f.weftMix || 0,
      uRough: f.roughness, uAniso: f.anisotropy, uSpec: f.specular, uSpecTint: f.specTint, uMetal: f.metal, uCoat: f.coat,
      uSheen: hexToLinear(f.sheenColor).map((c) => c * f.sheen), uSheenRough: f.sheenRoughness,
      ...this.water.stain(), uTrans: f.translucency, uOpacity: f.opacity, uGaps: f.gaps, uFuzz: f.fuzz, uSlub: f.slub, uCrumple: f.crumple, uHem: f.hem, uFilm: f.film || 0, uFront: 14, uBeads: 15,
    };
  }

  // The near plane sits just in front of the closest thing in view, which leaves the depth buffer hundreds of
  // times finer than any gap in the scene.
  nearPlane(eye, x, y, z, t, aspect) {
    let d = 4;
    const box = (lo, hi) => { let s = 0; for (let a = 0; a < 3; a++) s += Math.max(lo[a] - eye[a], 0, eye[a] - hi[a]) ** 2; d = Math.min(d, Math.sqrt(s)); };
    if (this.box) box(this.box.slice(0, 3), this.box.slice(3, 6));
    if (this.water.body) box(...this.water.body);
    if (this.body.on) box(this.body.box.slice(0, 3), this.body.box.slice(3, 6));
    if (this.food.box) box(this.food.box.slice(0, 3), this.food.box.slice(3, 6));
    for (const s of this.solids) if (!parked(s)) d = Math.min(d, Math.max(0, Math.hypot(s.pos[0] - eye[0], s.pos[1] - eye[1], s.pos[2] - eye[2]) - s.mesh.r));
    for (const a of [-1, 1]) for (const b of [-1, 1]) { const v = x[1] * a * t * aspect + y[1] * b * t - z[1]; if (v < 0) d = Math.min(d, eye[1] / -v); }
    return Math.max(0.02, d * 0.6);
  }

  // Clip-space offset that makes a surface at distance `dist` compare as `metres` further away.
  push(proj, dist, metres) { return proj[14] * (1 / (1 + metres / dist) - 1); }
  // Coarse cloth cuts corners across round edges, so the margin grows with the mesh spacing, but never beyond the object itself.
  margin(s) { if (s.type === 6 || s.type === 8) return Math.min(this.gap, 0.0004); const d = s.dims, thin = s.type === 5 ? 1 : s.type === 1 ? Math.min(d[0], d[1], d[2]) : s.type === 3 ? d[1] : s.type === 4 ? Math.min(d[0], d[1]) : d[0]; return Math.min(this.gap, thin * 0.6); }
  pushSolid(proj, eye, s) { return this.push(proj, Math.max(0.12, Math.hypot(s.pos[0] - eye[0], s.pos[1] - eye[1], s.pos[2] - eye[2]) - Math.min(s.mesh.r, 1.2) * 0.5), this.margin(s)); }
  pushFloor(proj, eye) { return this.push(proj, Math.max(Math.abs(eye[1]), 0.02), this.gap); }

  // Matrices for one lens sample (lx, ly) and sub-pixel offset (jx, jy).
  camera(cam, jx, jy, lx, ly) {
    const W = this.vw, H = this.vh, far = 80, aspect = W / H, t = 1 / Math.tan(cam.fov / 2);
    const z = normalize(sub(cam.eye, cam.at)), x = normalize(cross([0, 1, 0], z)), y = cross(z, x), near = this.nearPlane(cam.eye, x, y, z, 1 / t, aspect);
    const eye = add(cam.eye, add(scale(x, lx), scale(y, ly))), at = add(cam.at, add(scale(x, lx), scale(y, ly)));
    // shifting the frustum keeps the focal plane fixed while the lens sample moves
    const proj = perspective(cam.fov, aspect, near, far, (jx * 2) / W - ((t / aspect) * lx) / cam.focus, (jy * 2) / H - (t * ly) / cam.focus);
    const view = lookAt(eye, at);
    return { near, far, eye, proj, view, vp: mul(proj, view) };
  }

  // cam: { eye, at, fov, focus, aperture } ; o: look options
  render(cam, o) {
    const gl = this.gl, W = this.vw, H = this.vh;
    if (!(this.nt || this.water.on || this.body.on || this.food.on || this.kitchen) || !this.fabric || !this.env) return;
    for (const p of [this.pCloth, this.pRim, this.pFray, this.pSolid, this.pFloor, this.pSky]) p.finish();
    if (this.solids.some((s) => s.mat === 'glass')) this.water.look ||= liquidLook({ waterColor: '#9fd6e0', clarity: 1.4, ior: 1.33, cloudy: 0, scatterColor: '#ffffff', foam: 1, foamColor: '#f4f8fa', caustics: 1 }, hexToLinear);
    this.frame++;
    this.water.setVessels(this.solids); this.fitBounds();
    const photo = o.photo ? 1 : 0;
    if (photo && this.samples >= o.photoSamples) return this.present(cam, o, this.post.a0.t, true);

    let jx = 0, jy = 0, lx = 0, ly = 0, seed = 0, kd = this.keyDir;
    if (photo) {
      const n = this.samples, r2 = (a) => (0.5 + n * a) % 1;
      seed = n + 1;
      jx = (r2(0.7548776662) - 0.5) * 1.15; jy = (r2(0.569840291) - 0.5) * 1.15;
      const lr = Math.sqrt(r2(0.8191725134)) * cam.aperture, la = r2(0.6710436067) * Math.PI * 2; lx = Math.cos(la) * lr; ly = Math.sin(la) * lr;
      const kr = Math.sqrt(r2(0.5497004779)) * this.keyTan, ka = r2(0.8566748838) * Math.PI * 2, [bx, by] = basis(this.keyDir);
      kd = normalize(add(this.keyDir, add(scale(bx, Math.cos(ka) * kr), scale(by, Math.sin(ka) * kr))));
      this.buildDome(r2(0.6180339887), r2(0.3819660113 + 0.11));
      this.wasPhoto = true;
    } else if (this.wasPhoto) { this.wasPhoto = false; this.buildDome(); }

    this.shadows(kd, seed);
    const wet = this.water.on && !!this.water.look; if (wet) { this.water.build(o.floor); this.water.caustics(kd, o.floor); }

    const { near, far, eye, proj, view, vp } = this.camera(cam, jx, jy, lx, ly);
    this.near = near; this.far = far; this.body.last = { vp, eye };
    this.pix = (2 * Math.tan(cam.fov / 2)) / H;

    const F = this.env.floor, common = {
      ...this.domeU, uKeyDir: kd, uKeyCol: this.keyCol, uKeyTan: this.keyTan, uKeyMat: this.keyMat, uSceneR: this.radius, uSceneC: this.center,
      uKeyShadow: 7, uKeyDepth: 8, uDomeShadow: 9, uDomeDepth: 12, uEnv: 10, uEnvLods: this.cubeLods, uDomeTiles: this.tiles, uDomeTexel: 1 / this.q.tile, uAvgIrr: this.avgIrr,
      uCaustic: 13, ...(wet ? this.water.shadeUniforms() : { uCauOn: 0 }), uFloorLit: this.back.uSkyShow ? this.avgIrr.map((v, k) => (v * F.color[k]) / Math.PI) : this.back.uBackLow, uSeed: seed, uPhoto: photo, uView: o.view || 0, uStrainMax: o.strainMax || 0.12,
    };

    const reflect = o.reflections && F.reflect > 0 && o.floor;
    if (reflect) {
      const mv = mul(view, new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fMir); gl.viewport(0, 0, this.mw, this.mh); gl.depthMask(true); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const me = [eye[0], -eye[1], eye[2]], mvp = mul(proj, mv);
      this.drawSolids(mvp, me, common, true, proj); this.drawCloth(mvp, me, common, true);
      if (wet) this.water.draw(this.fMir, this.mw, this.mh, { eye: me, vp: mvp, view: mv, near, far }, common, o, invert(mvp), true);
      bind(gl, 11, gl.TEXTURE_2D, this.tMir); gl.generateMipmap(gl.TEXTURE_2D);
    }

    const veiled = wet && this.sheer && this.nt > 0 && this.water.spans(W, H, { eye, vp, view, near, far }, o, false);
    if (veiled) this.drawVeil(vp, eye, this.water.veilTargets(W, H), W, H);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fMs); gl.viewport(0, 0, W, H); gl.depthMask(true); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawSolids(vp, eye, common, false, proj);
    if (!this.sheer) this.drawCloth(vp, eye, common, false);
    gl.bindVertexArray(this.vEmpty); gl.disable(gl.CULL_FACE);
    if (o.floor) {
      gl.useProgram(this.pFloor.p);
      setUniforms(gl, this.pFloor, { ...common, ...this.envU, ...this.back, uViewProj: vp, uEye: eye, uPush: this.pushFloor(proj, eye), uFloorKind: F.kind, uFloorCol: F.color, uFloorRough: F.rough, uFade: this.env.fade, uReflect: reflect ? F.reflect : 0, uMirror: 11, uInvRes: [1 / W, 1 / H], uMirrorLods: Math.min(this.mLods, 6) });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.useProgram(this.pSky.p);
    gl.depthFunc(gl.LEQUAL);
    setUniforms(gl, this.pSky, { ...this.envU, ...this.back, uInvViewProj: invert(vp) }); gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.body.shell(vp, eye, common);
    if (this.sheer) this.drawCloth(vp, eye, common, false, veiled ? 1 : 0);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fMs); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fRes);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    if (wet || (!photo && cam.aperture > 0)) gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    if (!veiled) gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);

    if (wet) this.water.draw(this.fRes, W, H, { eye, vp, view, near, far, veiled }, common, o, invert(vp));
    if (veiled) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fMs); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      this.drawCloth(vp, eye, common, false, 2);
      this.water.over(this.fMs, this.fRes, W, H);
    }

    let tex = this.body.xray(this.tCol, vp, eye);
    if (photo) { this.samples++; tex = this.post.accumulate(tex, this.samples); }
    this.present(cam, o, tex, !!photo);
  }

  present(cam, o, tex, photo) {
    const gl = this.gl, near = this.near, far = this.far, cw = this.canvas.width, ch = this.canvas.height;
    // circle of confusion in pixels for a point far behind the focal plane
    const coc = photo ? 0 : (cam.aperture / cam.focus) * (this.vh / (2 * Math.tan(cam.fov / 2)));
    this.post.run(tex, this.tDep, null, cw, ch, {
      coc, near, far, focus: cam.focus, bloom: o.bloom, exposure: this.env.exposure * o.exposure, vignette: o.vignette, grain: o.grain, contrast: o.contrast, saturation: o.saturation, warmth: o.warmth, tonemap: o.tonemap,
      time: photo ? 0.37 : (this.frame * 0.0137) % 1,
    });
  }
}

function invert(m) {
  const r = new Float32Array(16), a = m;
  const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
  const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
  const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
  r[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * d; r[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * d; r[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * d; r[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * d;
  r[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * d; r[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * d; r[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * d; r[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * d;
  r[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * d; r[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * d; r[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * d; r[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * d;
  r[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * d; r[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * d; r[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * d; r[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * d;
  return r;
}
