// Draws a person: the skin surface sent by the simulation, and the anatomy inside, skinned on the GPU.
import * as B from './body-shaders.js';
import { setUniforms, texture, framebuffer, bind, FULLSCREEN_VS } from './gl.js';
import { hexToLinear, mul } from '../math.js';
import { partInfo } from '../body/parts.js';
import { vertexNormals } from '../body/data.js';

const NOCUT = [0, 0, 0, -1];
export const LAYERS = ['Skin', 'Muscles', 'Vessels', 'Organs', 'Skeleton'];

export class BodyView {
  constructor(r) { this.r = r; this.on = false; this.ready = false; this.look = { tone: 0.12, hair: '#2a1b12', iris: '#4a6b82', cloth: '#26303c', peel: 0, xray: 0, gain: 1, section: 'none', cut: 0.5, classes: [1, 1, 1, 1, 1] }; this.picked = -1; this.lens = [0.5, 0.5, 0]; }

  // The programs are built with the first person, so that cloth scenes start without them.
  setQuality(D) {
    this.D = D; if (!this.data) return; const r = this.r, d = { ...D, PARTS: this.count || 112 }; this.pSkin = r.prog('skin', B.BODY_VS, B.SKIN_FS, D); this.pHair = r.prog('hair', B.BODY_VS, B.HAIR_FS, D); this.pEye = r.prog('eye', B.EYE_VS, B.EYE_FS, D); this.pInner = r.prog('anatomy', B.INNER_VS, B.INNER_FS, d);
    this.pDepth = r.prog('body depth', B.BODY_VS, B.BODY_DEPTH_FS); this.pInDepth = r.prog('anatomy depth', B.INNER_VS, 'in vec3 vRest;' + B.PICK_FS.replace('in vec3 vRest; ', '').replace('uniform vec2 uPeel', 'uniform vec2 uPeel'), d);
    this.pRaySkin = r.prog('ray skin', B.BODY_VS, B.RAY_FS); this.pRayIn = r.prog('ray anatomy', B.INNER_VS, B.RAY_FS, d); this.pXray = r.prog('x-ray', FULLSCREEN_VS, B.XRAY_FS); this.pSlice = r.prog('section', B.SLICE_VS, B.SLICE_FS, d); this.pShell = r.prog('shell', B.BODY_VS, B.SHELL_FS);
  }

  // data: BodyData; images: { skin_m, dark_m, skin_f, dark_f, hair }
  load(data, images) {
    const gl = this.r.gl; this.data = data; this.parts = data.parts.map(([n, k, nv, nt]) => ({ ...partInfo(n), cls: k, nv, nt })); this.count = this.parts.length; if (this.D) this.setQuality(this.D);
    const pic = (img) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); if (this.r.aniso) gl.texParameterf(gl.TEXTURE_2D, this.r.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8); return t; };
    this.tex = Object.fromEntries(Object.entries(images).map(([k, v]) => [k, pic(v)])); this.bones = texture(gl, { w: 3, h: data.bones.length, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, min: gl.NEAREST, mag: gl.NEAREST });
    this.sexes = {}; this.eyeMesh(); this.ready = true; if (this.wanted) this.setPerson(this.wanted);
  }

  eyeMesh() {
    const gl = this.r.gl, v = [], x = [], n = 22, m = 40; for (let i = 0; i <= n; i++) { const a = (i / n) ** 1.25 * 2.2; for (let j = 0; j <= m; j++) { const b = (j / m) * Math.PI * 2; v.push(Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)); } } for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = i * (m + 1) + j, b = a + m + 1; x.push(a, b, a + 1, a + 1, b, b + 1); }
    this.vEye = gl.createVertexArray(); gl.bindVertexArray(this.vEye); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(x), gl.STATIC_DRAW); gl.bindVertexArray(null); this.nEye = x.length;
  }

  // Buffers of one person; kept once built.
  setPerson(sex) {
    this.wanted = sex; if (!this.ready) return; this.sex = sex; if (this.sexes[sex]) { this.g = this.sexes[sex]; return; }
    const gl = this.r.gl, d = this.data, s = sex, info = d.body[s], g = (this.g = this.sexes[s] = { info }), buf = (type, data, use = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(type, b); gl.bufferData(type, data, use); return b; }, attr = (i, n, type, norm, stride = 0, off = 0) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, norm, stride, off); };
    // skin and cards in one set of buffers
    const pos = d.points(`skin.pos.${s}`), at = d.ints('skin.at'), bi = d.ints('skin.bone'), bw = d.ints('skin.weight'), arm = d.bones.map((b) => /^(upperarm|lowerarm|wrist|finger)/.test(b)), nr = at.length, cards = [`hair_${s}`, `brow_${s}`, 'lash'], cp = cards.map((k) => d.points(`${k}.pos.${s}`)), total = nr + cp.reduce((a, p) => a + p.length / 3, 0), rest = new Float32Array(total * 3), uv = new Float32Array(total * 2), hm = new Float32Array(total).fill(-1), idx = [];
    for (let i = 0; i < nr; i++) { rest.set(pos.subarray(at[i] * 3, at[i] * 3 + 3), i * 3); const a = at[i] * 4; hm[i] = 0; for (let k = 0; k < 4; k++) if (arm[bi[a + k]]) hm[i] += bw[a + k] / 255; } uv.set(d.floats('skin.uv')); for (let i = 1; i < nr * 2; i += 2) uv[i] = 1 - uv[i];
    idx.push(d.ints('skin.tri')); g.tri = Uint16Array.from(idx[0]); let o = nr; const range = [[0, idx[0].length]]; cards.forEach((k, i) => { rest.set(cp[i], o * 3); uv.set(d.floats(`${k}.uv`), o * 2); const t = d.ints(`${k}.tri`), q = new Uint32Array(t.length); for (let j = 0; j < t.length; j++) q[j] = t[j] + o; range.push([range[i][0] + range[i][1], t.length]); idx.push(q); o += cp[i].length / 3; });
    const all = new Uint16Array(range[3][0] + range[3][1]); idx.forEach((t, i) => all.set(t, range[i][0])); g.range = range; g.total = total; g.nr = nr;
    g.vSkin = gl.createVertexArray(); gl.bindVertexArray(g.vSkin); g.dyn = buf(gl.ARRAY_BUFFER, total * 32, gl.DYNAMIC_DRAW); attr(0, 3, gl.FLOAT, false, 32, 0); attr(1, 3, gl.FLOAT, false, 32, 12); attr(2, 2, gl.FLOAT, false, 32, 24); buf(gl.ARRAY_BUFFER, uv); attr(3, 2, gl.FLOAT, false); buf(gl.ARRAY_BUFFER, rest); attr(4, 3, gl.FLOAT, false); buf(gl.ARRAY_BUFFER, hm); attr(5, 1, gl.FLOAT, false); buf(gl.ELEMENT_ARRAY_BUFFER, all); gl.bindVertexArray(null);
    let top = 0; for (let i = 1; i < pos.length; i += 3) top = Math.max(top, pos[i]); const H = (b) => info.head[d.at[b]]; g.height = top; g.headY = H('jaw')[1] - 0.05; g.eyes = info.eye.map((e, i) => [...H(['eye.L', 'eye.R'][i]), e[3] * 0.977]); g.wear = { uHip: H('upperleg01.L'), uKnee: H('lowerleg01.L'), uShoulder: H('upperarm01.L'), uElbow: H('lowerarm01.L'), uTop: s === 'f' ? 1 : 0 };
    // anatomy
    const ip = d.points(`in.pos.${s}`), n = ip.length / 3, tri = d.ints('in.tri'), part = new Uint8Array(n), T = new Uint32Array(tri.length), nrm = new Float32Array(n * 3), id = new Uint32Array(n); let v0 = 0, t0 = 0; g.order = [[], [], [], [], []]; for (let i = 0; i < n; i++) id[i] = i;
    this.parts.forEach((p, i) => { part.fill(i, v0, v0 + p.nv); for (let k = t0 * 3; k < (t0 + p.nt) * 3; k++) T[k] = tri[k] + v0; p.v0 = v0; p.t0 = t0; g.order[p.cls].push(i); v0 += p.nv; t0 += p.nt; });
    const weld = weldMap(ip, part); vertexNormals(ip, weld, T, nrm); for (let i = 0; i < n; i++) if (weld[i] !== i) for (let a = 0; a < 3; a++) nrm[i * 3 + a] = nrm[weld[i] * 3 + a];
    this.tuck(ip, nrm); const fib = d.ints('in.fibre'), ten = tendons(ip, T, weld, fib, this.parts), pn = new Int8Array(n * 4); for (let i = 0; i < n; i++) { for (let a = 0; a < 3; a++) pn[i * 4 + a] = Math.round(nrm[i * 3 + a] * 127); pn[i * 4 + 3] = Math.round(ten[i] * 127); }
    g.vIn = gl.createVertexArray(); gl.bindVertexArray(g.vIn); buf(gl.ARRAY_BUFFER, ip); attr(0, 3, gl.FLOAT, false); buf(gl.ARRAY_BUFFER, pn); attr(1, 4, gl.BYTE, true); buf(gl.ARRAY_BUFFER, Uint8Array.from(d.ints('in.bone'))); gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_BYTE, 0, 0); buf(gl.ARRAY_BUFFER, Uint8Array.from(d.ints('in.weight'))); attr(3, 4, gl.UNSIGNED_BYTE, true); buf(gl.ARRAY_BUFFER, Uint8Array.from(fib)); attr(4, 2, gl.UNSIGNED_BYTE, true); buf(gl.ARRAY_BUFFER, part); gl.enableVertexAttribArray(5); gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_BYTE, 0, 0); buf(gl.ELEMENT_ARRAY_BUFFER, T); gl.bindVertexArray(null);
    // landmarks that drive breath and heartbeat
    const mid = (name) => { const p = this.parts.find((q) => q.name === name), lo = [9, 9, 9], hi = [-9, -9, -9]; for (let i = p.v0; i < p.v0 + p.nv; i++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], ip[i * 3 + a]); hi[a] = Math.max(hi[a], ip[i * 3 + a]); } return { lo, hi, c: lo.map((v, a) => (v + hi[a]) / 2) }; }, h = mid('heart'), l = mid('lung_l'), ax = [0.55, -0.72, 0.42], al = Math.hypot(...ax);
    g.inside = { uMarks: [H('root')[1], H('spine04')[1], H('spine02')[1], H('clavicle.L')[1]], uMidZ: (H('spine02')[2] + H('spine01')[2]) / 2, uHeart: [...h.c, 0.062], uHeartAxis: [...ax.map((v) => v / al), 0], uLungTop: [0, l.hi[1] - 0.04, l.c[2] - 0.01] }; g.dim = info.dim; g.lo = info.lo; d.cache.clear();
  }

  volumes() {
    const g = this.g; if (g.vol) return g.vol; const gl = this.r.gl, d = this.data, [X, Y, Z] = g.dim, s = this.sex, n = X * Y * Z, make = (data, internal, format, linear) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage3D(gl.TEXTURE_3D, 0, internal, X, Y, Z, 0, format, gl.UNSIGNED_BYTE, data); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST], [gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v); return t; };
    const b = d.ints(`vox.bone.${s}`), o = d.ints(`vox.organ.${s}`), m = d.ints(`vox.muscle.${s}`), mix = new Uint8Array(n * 4); for (let i = 0; i < n; i++) { mix[i * 4] = b[i] * 17; mix[i * 4 + 1] = o[i] * 17; mix[i * 4 + 2] = m[i] * 17; } gl.activeTexture(gl.TEXTURE0 + 14); gl.bindSampler(14, null);
    g.vol = { id: make(Uint8Array.from(d.ints(`vox.id.${s}`)), gl.R8, gl.RED, false), depth: make(Uint8Array.from(d.ints(`vox.depth.${s}`)), gl.R8, gl.RED, true), mix: make(mix, gl.RGBA8, gl.RGBA, true) }; d.cache.clear(); return g.vol;
  }

  // One frame from the simulation.
  setFrame(b) {
    if (!b) { this.on = false; return; } if (this.sex !== b.sex) this.setPerson(b.sex); if (!this.g) return; const gl = this.r.gl; this.on = true; this.state = b; this.box = b.box;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.g.dyn); gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(b.buf, 0, this.g.total * 8)); bind(gl, 0, gl.TEXTURE_2D, this.bones); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 3, this.data.bones.length, gl.RGBA, gl.FLOAT, b.M); this.r.samples = 0;
  }

  // Small repairs of the source models: the finest airways are pulled in where they would poke through the surface
  // of the lungs, and a stray corner far below the bladder joins the rest of it.
  tuck(P, N) {
    const b = this.parts.find((p) => p.name === 'bladder'); if (b) { const ys = []; for (let i = b.v0; i < b.v0 + b.nv; i++) ys.push(P[i * 3 + 1]); const lim = ys.slice().sort((x, y) => x - y)[Math.floor(b.nv * 0.06)] - 0.015, lo = ys.findIndex((y) => y > lim && y < lim + 0.02); ys.forEach((y, i) => { if (y < lim && lo >= 0) for (let k = 0; k < 3; k++) P[(b.v0 + i) * 3 + k] = P[(b.v0 + lo) * 3 + k]; }); }
    for (const s of ['l', 'r']) { const [air, lung] = ['airways_', 'lung_'].map((n) => this.parts.find((p) => p.name === n + s)); if (!air || !lung) continue;
      for (let i = air.v0; i < air.v0 + air.nv; i++) { if (Math.abs(P[i * 3]) < 0.05) continue; let best = 9e-4, j = -1; for (let q = lung.v0; q < lung.v0 + lung.nv; q++) { const e = (P[i * 3] - P[q * 3]) ** 2 + (P[i * 3 + 1] - P[q * 3 + 1]) ** 2 + (P[i * 3 + 2] - P[q * 3 + 2]) ** 2; if (e < best) { best = e; j = q; } }
        if (j < 0) continue; let h = 0.005; for (let k = 0; k < 3; k++) h += (P[i * 3 + k] - P[j * 3 + k]) * N[j * 3 + k]; if (h > 0) for (let k = 0; k < 3; k++) P[i * 3 + k] -= N[j * 3 + k] * h; } }
  }

  // Which layers are on show, from the peel slider: 0 skin, 1 muscles, 2 vessels, 3 organs, 4 bones.
  layers() { const L = this.look, p = L.peel, at = [4, 3, 1, 2, 3], c = L.classes; return { skin: Math.min(p, 1), inside: p > 0.001 && L.section === 'none', cls: at.map((e, k) => (!c[k] ? 1 : k === 0 ? 0 : Math.min(1, Math.max(0, p - e)))) }; }
  cutPlane() { const L = this.look, g = this.g; if (L.section === 'none') return NOCUT; const a = { sagittal: 0, axial: 1, coronal: 2 }[L.section], lo = g.lo[a], hi = lo + g.dim[a] * this.data.vox, n = [0, 0, 0, 0]; n[a] = 1; n[3] = -(lo + (hi - lo) * L.cut); return n; }
  partCols(only) { const L = this.look, a = (this.cols ||= new Float32Array(this.count * 4)); this.parts.forEach((p, i) => { const c = (p.lin ||= hexToLinear(p.color)); a.set(c, i * 4); a[i * 4 + 3] = only ? +only(p) : 1; }); return a; }
  common(vp, eye, cu, mirror) { const g = this.g, h = this.state.heart; return { ...cu, uViewProj: vp, uEye: eye, uClip: mirror ? 0 : -100, uHeadY: g.headY, uCut: this.cutPlane(), ...g.inside, uBreath: h.breath, uBeat: [h.squeeze, h.atrial, h.since, h.fill], uBones: 3, uPicked: this.picked, uSwell: 0, uPartKind: (this.kinds ||= new Int32Array(this.parts.map((p) => p.kind))) }; }
  peel(v) { return [v, this.g.height]; }
  use(p, u) { const gl = this.r.gl; p.finish(); gl.useProgram(p.p); setUniforms(gl, p, u); if (p.u.uPartKind && u.uPartKind) gl.uniform1iv(p.u.uPartKind.loc, u.uPartKind); return p; }
  tris(vao, from, n, type) { const gl = this.r.gl; gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, n, type, from * (type === gl.UNSIGNED_SHORT ? 2 : 4)); }
  // Runs of parts of one class are drawn together.
  eachClass(cls, fn) { const L = this.g.order[cls]; if (!L.length) return; const a = this.parts[L[0]], b = this.parts[L[L.length - 1]]; fn(a.t0 * 3, (b.t0 + b.nt - a.t0) * 3); }

  draw(vp, eye, cu, mirror) {
    if (!this.on || !this.g) return; const gl = this.r.gl, g = this.g, L = this.look, u = this.common(vp, eye, cu, mirror), lay = this.layers(), st = this.state.look, US = gl.UNSIGNED_SHORT, UI = gl.UNSIGNED_INT; this.r.bindAll(mirror); bind(gl, 3, gl.TEXTURE_2D, this.bones);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    if (L.section !== 'none') { this.slice(vp, cu); return; }
    if (lay.skin < 1) {
      bind(gl, 0, gl.TEXTURE_2D, this.tex[`skin_${this.sex}`]); bind(gl, 1, gl.TEXTURE_2D, this.tex[`dark_${this.sex}`]); bind(gl, 2, gl.TEXTURE_2D, this.tex.hair); u.uPeel = this.peel(lay.skin);
      this.use(this.pSkin, { ...u, uLight: 0, uDark: 1, uTone: L.tone, ...g.wear, uCloth: hexToLinear(L.cloth), uState: [st.flush, st.pallor, st.sweat, st.goose], uState2: [st.blue, 0, 0, 0] }); this.tris(g.vSkin, 0, g.range[0][1], US);
      this.eyes(this.pEye, u, L, st); const hair = this.use(this.pHair, { ...u, uAtlas: 2, uHair: hexToLinear(L.hair) }); if (!mirror) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); for (let k = 0; k < 3; k++) { gl.uniform1i(hair.u.uPart.loc, k); this.tris(g.vSkin, ...g.range[k + 1], US); } gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    }
    if (lay.inside || lay.skin < 1) {
      // with the skin on, only the teeth and the tongue can be seen
      const p = this.use(this.pInner, { ...u, uPartCol: this.partCols(lay.inside ? null : (q) => q.name === 'teeth' || q.name === 'tongue') }); for (let k = 0; k < 4; k++) { if (lay.cls[k] >= 1) continue; if (!lay.inside && k > 1) break; setUniforms(gl, p, { uClass: k, uPeel: this.peel(lay.cls[k]) }); this.eachClass(k, (a, n) => this.tris(g.vIn, a, n, UI)); }
      if (lay.inside && lay.skin >= 1 && lay.cls[1] < 1) this.eyes(this.pEye, { ...u, uPeel: this.peel(lay.cls[1]) }, L, st);
    }
  }
  // Drawn after everything solid: the clear shell around a cross-section.
  shell(vp, eye, cu) {
    if (!this.on || !this.g || this.look.section === 'none') return; const gl = this.r.gl; gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.enable(gl.CULL_FACE);
    this.use(this.pShell, { uViewProj: vp, uEye: eye, uAvgIrr: cu.uAvgIrr, uCut: this.cutPlane() }); for (const f of [gl.FRONT, gl.BACK]) { gl.cullFace(f); this.tris(this.g.vSkin, 0, this.g.range[0][1], gl.UNSIGNED_SHORT); } gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true);
  }
  eyes(p, u, L, st) { const gl = this.r.gl, M = this.state.M, d = this.data; const e = this.use(p, { ...u, uIris: hexToLinear(L.iris), uPupil: Math.min(0.8, st.pupil / 0.006), uLid: this.state.lid || 0 }); ['eye.L', 'eye.R'].forEach((b, i) => { const o = d.at[b] * 12; gl.uniform4fv(e.u.uRow.loc, M.subarray(o, o + 12)); gl.uniform4fv(e.u.uBall.loc, this.g.eyes[i]); this.tris(this.vEye, 0, this.nEye, gl.UNSIGNED_SHORT); }); }

  slice(vp, cu) {
    const gl = this.r.gl, g = this.g, v = this.volumes(), a = { sagittal: 0, axial: 1, coronal: 2 }[this.look.section], S = g.dim.map((n) => n * this.data.vox), o = g.lo.slice(), b = (a + 1) % 3, c = (a + 2) % 3, U = [0, 0, 0], W = [0, 0, 0]; o[a] += S[a] * this.look.cut - 0.0002; U[b] = S[b]; W[c] = S[c]; const root = this.data.at.root * 12;
    bind(gl, 14, gl.TEXTURE_3D, v.id); bind(gl, 15, gl.TEXTURE_3D, v.depth); bind(gl, 4, gl.TEXTURE_3D, v.mix); this.use(this.pSlice, { uViewProj: vp, uO: o, uU: U, uW: W, uId: 14, uDepthV: 15, uTissue: 4, uLo: g.lo, uSize: S, uPartCol: this.partCols(), uKeyCol: cu.uKeyCol, uAvgIrr: cu.uAvgIrr, uTone: this.look.tone }); gl.uniform4fv(this.pSlice.u.uRow.loc, this.state.M.subarray(root, root + 12)); gl.bindVertexArray(this.r.vEmpty); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  depth(vp) {
    if (!this.on || !this.g) return; const gl = this.r.gl, g = this.g, lay = this.layers(), u = this.common(vp, [0, 0, 0], {}, false);
    if (lay.skin < 1) { bind(gl, 2, gl.TEXTURE_2D, this.tex.hair); const p = this.use(this.pDepth, { uViewProj: vp, uCut: u.uCut, uPeel: this.peel(lay.skin), uAtlas: 2, uCards: 0 }); this.tris(g.vSkin, 0, g.range[0][1], gl.UNSIGNED_SHORT); gl.uniform1i(p.u.uCards.loc, 1); this.tris(g.vSkin, ...g.range[1], gl.UNSIGNED_SHORT); }
    if (lay.inside) { bind(gl, 3, gl.TEXTURE_2D, this.bones); const p = this.use(this.pInDepth, { ...u, uPartCol: this.partCols() }); for (let k = 0; k < 4; k++) if (lay.cls[k] < 1) { setUniforms(gl, p, { uPeel: this.peel(lay.cls[k]) }); this.eachClass(k, (a, n) => this.tris(g.vIn, a, n, gl.UNSIGNED_INT)); } }
  }

  // ---------------------------------------------------------------- X-ray
  resize(w, h) { this.w = w; this.h = h; const gl = this.r.gl; if (this.tRay) { gl.deleteTexture(this.tRay); gl.deleteFramebuffer(this.fRay); gl.deleteTexture(this.tOut); gl.deleteFramebuffer(this.fOut); } this.tRay = null; }
  xray(tex, vp, eye) {
    const L = this.look; if (!this.on || !this.g || !L.xray) return tex; const gl = this.r.gl, g = this.g, w = this.w, h = this.h;
    if (!this.tRay) { const mk = () => texture(gl, { w, h, internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT }); this.tRay = mk(); this.tOut = mk(); this.fRay = framebuffer(gl, [this.tRay]); this.fOut = framebuffer(gl, [this.tOut]); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fRay); gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE);
    const b = this.box, ref = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], u = { ...this.common(vp, eye, {}, false), uRef: ref, uCut: NOCUT }; bind(gl, 3, gl.TEXTURE_2D, this.bones);
    this.use(this.pRaySkin, { ...u, uChannel: [1, 0, 0, 0] }); this.tris(g.vSkin, 0, g.range[0][1], gl.UNSIGNED_SHORT);
    const pass = (cls, only, ch) => { this.use(this.pRayIn, { ...u, uChannel: ch, uPartCol: this.partCols(only) }); this.eachClass(cls, (a, n) => this.tris(g.vIn, a, n, gl.UNSIGNED_INT)); };
    pass(0, () => true, [0, 1, 0, 0]); pass(1, (p) => p.base === 'lung', [0, 0, 1, 0]); pass(1, (p) => ['heart', 'liver', 'spleen', 'kidney', 'stomach'].includes(p.base), [0, 0, 0, 1]);
    gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fOut); bind(gl, 0, gl.TEXTURE_2D, this.tRay); bind(gl, 1, gl.TEXTURE_2D, tex); this.use(this.pXray, { uThick: 0, uScene: 1, uLens: L.xray === 2 ? this.lens : [0.5, 0.5, 0], uAspect: w / h, uGain: L.gain, uTexel: [1 / w, 1 / h] }); gl.bindVertexArray(this.r.vEmpty); gl.drawArrays(gl.TRIANGLES, 0, 3); return this.tOut;
  }

  // The structure a ray meets on the plane of a cross-section, or -1.
  pickSlice(eye, dir) {      // -1 is outside the body, -3 is fat and connective tissue
    const g = this.g; if (!this.on || !g || this.look.section === 'none') return -1; const o = this.data.at.root * 12, M = this.state.M, V = this.data.vox, back = (v, t) => [0, 1, 2].map((a) => { let s = 0; for (let r = 0; r < 3; r++) s += M[o + r * 4 + a] * (v[r] - (t ? M[o + r * 4 + 3] : 0)); return s; });
    const e = back(eye, true), d = back(dir, false), n = this.cutPlane(), den = d[0] * n[0] + d[1] * n[1] + d[2] * n[2], t = -(e[0] * n[0] + e[1] * n[1] + e[2] * n[2] + n[3]) / den; if (!(t > 0)) return -1; this.ids ||= {}; const id = (this.ids[this.sex] ||= Uint8Array.from(this.data.ints(`vox.id.${this.sex}`)));
    const q = [0, 1, 2].map((a) => Math.floor((e[a] + d[a] * t - g.lo[a]) / V)); if (q.some((v, a) => v < 0 || v >= g.dim[a])) return -1; const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= g.dim[0] || y >= g.dim[1] || z >= g.dim[2] ? 0 : id[(z * g.dim[1] + y) * g.dim[0] + x]), v = at(...q); if (!v) return -1; if (v > 1 && v < 255) return v - 2; if (v === 255) return this.parts.findIndex((p) => p.name === 'heart');      // the blood in its chambers
    // between two parts: the nearest one within a centimetre, or else the tissue itself
    let best = 5, near = 0; for (let z = -2; z <= 2; z++) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) { const w = at(q[0] + x, q[1] + y, q[2] + z), l = x * x + y * y + z * z; if (l < best && w > 1 && w < 255) { best = l; near = w; } } return near ? near - 2 : -3;
  }

  // Index of the structure under a point of the view (0..1, from the bottom left), or -1.
  pick(x, y) {
    if (!this.on || !this.g || !this.last) return -1; const lay = this.layers(); if (!lay.inside) return -1; const gl = this.r.gl; if (!this.fPick) { this.tPick = texture(gl, { w: 1, h: 1, internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, min: gl.NEAREST, mag: gl.NEAREST }); this.fPick = framebuffer(gl, [this.tPick], texture(gl, { w: 1, h: 1, internal: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT, min: gl.NEAREST, mag: gl.NEAREST })); }
    // zoom the projection so that one pixel fills the target
    const { vp, eye } = this.last, W = this.w, H = this.h, z = new Float32Array([W, 0, 0, 0, 0, H, 0, 0, 0, 0, 1, 0, -(2 * x - 1) * W, -(2 * y - 1) * H, 0, 1]), u = this.common(mul(z, vp), eye, {}, false); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fPick); gl.viewport(0, 0, 1, 1); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); bind(gl, 3, gl.TEXTURE_2D, this.bones);
    if (lay.skin < 1) { gl.colorMask(false, false, false, false); this.use(this.pDepth, { uViewProj: u.uViewProj, uCut: u.uCut, uPeel: this.peel(lay.skin), uCards: 0, uAtlas: 2 }); this.tris(this.g.vSkin, 0, this.g.range[0][1], gl.UNSIGNED_SHORT); gl.colorMask(true, true, true, true); }
    const p = this.use(this.pInDepth, { ...u, uPartCol: this.partCols() }); for (let k = 0; k < 4; k++) if (lay.cls[k] < 1) { setUniforms(gl, p, { uPeel: this.peel(lay.cls[k]) }); this.eachClass(k, (a, n) => this.tris(this.g.vIn, a, n, gl.UNSIGNED_INT)); }
    const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return px[0] - 1;
  }
}

function weldMap(P, part) { const m = new Map(), out = new Uint32Array(P.length / 3); for (let i = 0; i < out.length; i++) { const k = `${part[i]},${Math.round(P[i * 3] * 3e4)},${Math.round(P[i * 3 + 1] * 3e4)},${Math.round(P[i * 3 + 2] * 3e4)}`, q = m.get(k); if (q === undefined) { m.set(k, i); out[i] = i; } else out[i] = q; } return out; }

// Muscles turn into tendon towards both ends of each separate belly.
function tendons(P, T, weld, fib, parts) {
  const n = P.length / 3, up = new Uint32Array(n), out = new Float32Array(n), find = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; }; for (let i = 0; i < n; i++) up[i] = weld[i]; const oct = (i) => { let x = (fib[i * 2] / 255) * 2 - 1, y = (fib[i * 2 + 1] / 255) * 2 - 1, z = 1 - Math.abs(x) - Math.abs(y); if (z < 0) { const t = x; x = (1 - Math.abs(y)) * (x < 0 ? -1 : 1); y = (1 - Math.abs(t)) * (y < 0 ? -1 : 1); } return [x, y, z]; };
  for (const p of parts) { if (p.cls !== 2) continue; for (let k = p.t0 * 3; k < (p.t0 + p.nt) * 3; k += 3) { const a = find(T[k]); up[find(T[k + 1])] = a; up[find(T[k + 2])] = a; } const lo = new Map(), hi = new Map(), t = new Float32Array(p.nv); for (let i = 0; i < p.nv; i++) { const v = p.v0 + i, r = find(v), f = oct(v); t[i] = P[v * 3] * f[0] + P[v * 3 + 1] * f[1] + P[v * 3 + 2] * f[2]; if (!(lo.get(r) <= t[i])) lo.set(r, t[i]); if (!(hi.get(r) >= t[i])) hi.set(r, t[i]); }
    const limb = /arm|calf|quad|ham|shin|foot|hand|delt/.test(p.name) ? 1 : 0.45; for (let i = 0; i < p.nv; i++) { const r = find(p.v0 + i), L = hi.get(r) - lo.get(r); if (L < 0.03) continue; const e = Math.min(t[i] - lo.get(r), hi.get(r) - t[i]) / L; out[p.v0 + i] = Math.max(0, Math.min(1, 1 - (e - 0.03) / 0.11)) * limb; } }
  return out;
}
