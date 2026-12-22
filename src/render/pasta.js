// Spaghetti in the picture: every link of a strand is a short piece of a smooth tube whose front half faces the viewer.
import { setUniforms, texture, bind } from './gl.js';
import { COMMON, LIGHTS, DEPTH_FS } from './shaders.js';

const SIDES = 7, RINGS = 7, WIDE = 1024;      // the first and last ring close the ends
const TUBE = `
layout(location = 0) in vec2 aQ;      // ring, angle across the half that faces the viewer
uniform sampler2D uNodes; uniform mat4 uViewProj; uniform vec3 uFrom; uniform float uPar, uPush;
vec4 node(int i) { return texelFetch(uNodes, ivec2((i & 511) * 2, i >> 9), 0); }
vec4 coat(int i) { return texelFetch(uNodes, ivec2((i & 511) * 2 + 1, i >> 9), 0); }
bool tube(int i, out vec3 p, out vec3 n, out vec3 T, out float t) {
  vec4 a = node(i), b = node(i + 1); p = n = T = vec3(0.0); t = 0.0; if (a.w < 0.0) return false; vec4 z = i > 0 ? node(i - 1) : vec4(-1.0), c = node(i + 2); bool first = z.w <= 0.0, last = b.w < 0.0;
  if (first) z.xyz = 2.0 * a.xyz - b.xyz; if (last) c.xyz = 2.0 * b.xyz - a.xyz;
  int ring = int(aQ.x + 0.5); t = clamp((aQ.x - 1.0) / ${(RINGS - 3).toFixed(1)}, 0.0, 1.0); vec3 m0 = (b.xyz - z.xyz) * 0.5, m1 = (c.xyz - a.xyz) * 0.5; float t2 = t * t, t3 = t2 * t;
  p = (2.0 * t3 - 3.0 * t2 + 1.0) * a.xyz + (t3 - 2.0 * t2 + t) * m0 + (-2.0 * t3 + 3.0 * t2) * b.xyz + (t3 - t2) * m1; T = normalize((6.0 * t2 - 6.0 * t) * a.xyz + (3.0 * t2 - 4.0 * t + 1.0) * m0 + (6.0 * t - 6.0 * t2) * b.xyz + (3.0 * t2 - 2.0 * t) * m1);
  float r = mix(a.w, abs(b.w), t); vec3 E = uPar > 0.5 ? uFrom : normalize(uFrom - p), s = cross(T, E); float l = length(s); s = l > 1e-3 ? s / l : normalize(cross(T, vec3(0.3, 0.8, 0.52))); vec3 u = cross(s, T);
  n = s * cos(aQ.y) + u * sin(aQ.y); bool cap = (ring == 0 && first) || (ring == ${RINGS - 1} && last); p += n * r * (cap ? 0.0 : 1.0); if (cap) n = ring == 0 ? -T : T; return true;
}`;
const VS = TUBE + `
out vec3 vPos, vN, vT; flat out vec4 vA, vB; out float vAt; flat out int vId;
void main() { int i = gl_InstanceID; vec3 p, n, T; float t; if (!tube(i, p, n, T, t)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } vPos = p; vN = n; vT = T; vA = coat(i); vB = coat(i + 1); vAt = t; vId = i; gl_Position = uViewProj * vec4(p, 1.0); }`;
const DVS = TUBE + `
void main() { vec3 p, n, T; float t; gl_Position = tube(gl_InstanceID, p, n, T, t) ? uViewProj * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0); }`;
const FS = COMMON + LIGHTS + `
in vec3 vPos, vN, vT; flat in vec4 vA, vB; in float vAt; flat in int vId; uniform float uClip; out vec4 frag;
// The colour of the coat, its thickness in millimetres, how wet it is and how far cooked.
void unpack(vec4 v, out vec4 K, out vec3 q) { float s = mod(v.w, 256.0), r = floor(v.w / 256.0), c = mod(r, 32.0); r = floor(r / 32.0); float w = mod(r, 8.0); K = vec4(v.rgb, (s + 0.5) / 256.0 * 12.0 * step(0.5, s)); q = vec3(c / 32.0, w / 7.0, floor(r / 8.0) / 63.0); }
void main() {
  if (vPos.y < uClip) discard;
  vec4 K0, K1; vec3 q0, q1; unpack(vA, K0, q0); unpack(vB, K1, q1); vec4 K = mix(K0, K1, vAt); vec3 q = mix(q0, q1, vAt); float s1 = min(uSceneR, 1.0);
  vec3 V = normalize(uEye - vPos), G = normalize(vN); if (dot(G, V) < 0.0) G = -G; float grain = vnoise(vPos * 2600.0), id = hash12(vec2(float(vId / 37), 3.0));
  float cook = q.z, wet = max(q.y, cook * 0.55), film = q.x * (0.75 + 0.6 * vnoise(vPos * 420.0));
  vec3 dry = vec3(0.90, 0.56, 0.16), done = vec3(0.95, 0.73, 0.36), base = mix(dry, done, smoothstep(0.0, 0.8, cook)) * (0.95 + 0.08 * id); base *= 0.94 + 0.10 * grain * (1.0 - cook);
  vec3 k = K.rgb / max(K.w, 1e-4), Ri = 1.0 + k - sqrt(k * k + 2.0 * k); float cover = 1.0 - exp(-(K.w + dot(K.rgb, vec3(0.2))) * film * 2.4); if (film > 0.004) base = mix(base * exp(-K.rgb * film * 2.0), Ri, cover);
  float rough = mix(mix(0.42, 0.30, cook), 0.16, wet), gloss = mix(0.35, 1.0, wet), w = mix(0.45, 0.6, cook) * (1.0 - 0.6 * cover);
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy);
  vec3 n = G, R = reflect(-V, n), deep = pow(max(base, vec3(0.002)), vec3(0.6)); float nv = max(dot(n, V), 1e-3), a = max(rough * rough, 0.02), ng = dot(G, uKeyDir);
  vec3 dif = vec3(0.0), spc = vec3(0.0), key = uKeyCol * caustic(vPos); const vec3 f0 = vec3(0.045);
  float vis = ng > -w ? keyShadow(vPos + G * (0.0010 + 0.0022 * (1.0 - max(ng, 0.0))) * s1, G, noise) : 0.0;
  dif += key * vis * mix(vec3(max(ng, 0.0)), vec3(sat((ng + w) / sq(1.0 + w))), 0.35 + 0.5 * deep);
  if (ng > 0.0) { vec3 E = key * vis * ng, H = normalize(uKeyDir + V); float nh = dot(n, H), vh = max(dot(V, H), 0.0), ka = max(a, uKeyTan * 0.35); spc += E * PI * gloss * D_ggx(nh, ka) * V_smith(nv, ng, ka) * F_schlick(f0, vh); }
  float so = 0.0, sw = 1e-4;
  for (int i = 0; i < DOME; i++) { vec3 D = uDomeDir[i]; float gd = dot(G, D), p = sat((gd + w * 0.6) / sq(1.0 + w * 0.6)), wR = pow(max(dot(R, D), 0.0), 4.0) + 0.01, sh = gd > -0.35 ? domeShadow(i, vPos + G * (0.0035 + 0.004 * (1.0 - abs(gd))) * s1, G, noise) : 0.0; dif += (uDomeCol[i].rgb * sh + uAvgIrr * (0.10 + 0.22 * deep) * (1.0 - sh) * uDomeCol[i].w) * p; so += wR * sh; sw += wR; }
  float occ = sat(so / sw * 1.05), fr = (0.045 + 0.955 * pow(1.0 - nv, 5.0)) * gloss; spc += envSpec(R, rough) * occ * fr; dif *= 1.0 - fr;
  frag = vec4(base * dif / PI + spc, 1.0);
}`;

export class PastaView {
  constructor(r) { this.r = r; this.gl = r.gl; this.n = 0; this.box = null; }
  setQuality(D) { this.D = D; this.p = null; }
  get on() { return this.n > 1; }
  programs() {
    if (this.p) return; const r = this.r, gl = this.gl; this.p = r.prog('spaghetti', VS, FS, this.D); this.pd = r.prog('spaghetti depth', DVS, DEPTH_FS); if (this.vao) return;
    const v = [], t = []; for (let i = 0; i < RINGS; i++) for (let k = 0; k < SIDES; k++) v.push(i, (k / (SIDES - 1)) * 1.06 * Math.PI - 0.03 * Math.PI);
    for (let i = 0; i < RINGS - 1; i++) for (let k = 0; k < SIDES - 1; k++) { const a = i * SIDES + k; t.push(a, a + 1, a + SIDES, a + 1, a + SIDES + 1, a + SIDES); }
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(t), gl.STATIC_DRAW); gl.bindVertexArray(null); this.count = t.length;
  }
  set(m) {
    this.n = m ? m.n : 0; this.box = null; if (!this.n) return; const gl = this.gl, a = m.a; this.a = a;
    if (!this.tex) this.tex = texture(gl, { w: WIDE, h: 9, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, min: gl.NEAREST, mag: gl.NEAREST }); bind(gl, 0, gl.TEXTURE_2D, this.tex);
    const full = m.n >> 9, rest = m.n & 511; if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDE, full, gl.RGBA, gl.FLOAT, a, 0); if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, rest * 2, 1, gl.RGBA, gl.FLOAT, a, full * WIDE * 4);
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < m.n; i++) { const o = i * 8; if (Math.hypot(a[o], a[o + 2]) > 0.9) continue; for (let k = 0; k < 3; k++) { if (a[o + k] < lo[k]) lo[k] = a[o + k]; if (a[o + k] > hi[k]) hi[k] = a[o + k]; } } this.box = lo[0] < 1e8 ? [...lo.map((v) => v - 0.002), ...hi.map((v) => v + 0.002)] : null;
  }
  // Nearest strand under a ray: { t, p }.
  pick(o, d, slack = 0.0025) {
    let best = null; const a = this.a; for (let i = 0; i < this.n; i++) { const k = i * 8, x = a[k] - o[0], y = a[k + 1] - o[1], z = a[k + 2] - o[2], t = x * d[0] + y * d[1] + z * d[2], e = x * x + y * y + z * z - t * t; if (t > 0 && e < (slack + 0.002) ** 2 && (!best || t < best.t)) best = { t, p: [a[k], a[k + 1], a[k + 2]], strand: true }; } return best;
  }
  depth(vp) {
    if (!this.on) return; const gl = this.gl; this.programs(); this.pd.finish(); gl.useProgram(this.pd.p); const l = Math.hypot(vp[2], vp[6], vp[10]) || 1; bind(gl, 0, gl.TEXTURE_2D, this.tex);
    setUniforms(gl, this.pd, { uViewProj: vp, uNodes: 0, uPar: 1, uFrom: [-vp[2] / l, -vp[6] / l, -vp[10] / l], uOpacity: 1, uSeed: 0 }); gl.bindVertexArray(this.vao); gl.drawElementsInstanced(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0, this.n - 1);
  }
  draw(vp, eye, common, mirror) {
    if (!this.on) return; const gl = this.gl; this.programs(); this.p.finish(); gl.useProgram(this.p.p); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); bind(gl, 0, gl.TEXTURE_2D, this.tex);
    setUniforms(gl, this.p, { ...common, uViewProj: vp, uEye: eye, uFrom: eye, uPar: 0, uNodes: 0, uClip: mirror ? 0 : -100 }); gl.bindVertexArray(this.vao); gl.drawElementsInstanced(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0, this.n - 1); gl.bindVertexArray(null);
  }
}
