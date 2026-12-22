// Bloom, depth of field, tone mapping and the progressive accumulation used by photo mode.
import { createProgram, setUniforms, texture, framebuffer, bind, FULLSCREEN_VS } from './gl.js';

const DOWN_FS = `
in vec2 vUv; out vec4 frag; uniform sampler2D uTex; uniform vec2 uTexel; uniform float uThresh;
vec3 t(float x, float y) { return min(texture(uTex, vUv + vec2(x, y) * uTexel).rgb, vec3(24.0)); }
void main() {
  vec3 a = t(-2., 2.), b = t(0., 2.), c = t(2., 2.), d = t(-2., 0.), e = t(0., 0.), f = t(2., 0.), g = t(-2., -2.), h = t(0., -2.), i = t(2., -2.);
  vec3 j = t(-1., 1.), k = t(1., 1.), l = t(-1., -1.), m = t(1., -1.);
  vec3 r = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  if (uThresh > 0.0) { float v = max(r.r, max(r.g, r.b)); r *= max(v - uThresh, 0.0) / max(v, 1e-4); }
  frag = vec4(r, 1.0);
}`;
const UP_FS = `
in vec2 vUv; out vec4 frag; uniform sampler2D uTex; uniform vec2 uTexel;
void main() {
  vec3 s = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) s += texture(uTex, vUv + vec2(x, y) * uTexel).rgb * float((2 - abs(x)) * (2 - abs(y)));
  frag = vec4(s / 16.0, 1.0);
}`;

const DOF_FS = `
in vec2 vUv; out vec4 frag; uniform sampler2D uTex, uDepth; uniform float uNear, uFar, uFocus, uCoc, uMax; uniform vec2 uTexel;
float lin(vec2 uv) { float z = texture(uDepth, uv).r * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
float coc(float d) { return clamp((d - uFocus) / d * uCoc, -uMax, uMax); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  float cd = coc(lin(vUv)), a0 = ign(gl_FragCoord.xy) * 6.2832; vec3 c = min(texture(uTex, vUv).rgb, vec3(30.0)); float w = 1.0;
  const int S = 36;
  for (int i = 0; i < S; i++) {
    float r = sqrt((float(i) + 0.5) / float(S)) * uMax, a = float(i) * 2.39996 + a0; vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
    float s = coc(lin(uv)); if (s > cd) s = min(s, abs(cd) * 1.5 + 0.5);           // background must not bleed over a sharp foreground
    float k = smoothstep(r - 0.8, r + 0.8, abs(s)); c += min(texture(uTex, uv).rgb, vec3(30.0)) * k; w += k;
  }
  frag = vec4(c / w, 1.0);
}`;

const ACCUM_FS = `
in vec2 vUv; out vec4 frag; uniform sampler2D uTex, uPrev; uniform float uBlend;
void main() { frag = vec4(mix(texture(uPrev, vUv).rgb, min(texture(uTex, vUv).rgb, vec3(40.0)), uBlend), 1.0); }`;

const FINAL_FS = `
in vec2 vUv; out vec4 frag;
uniform sampler2D uTex, uBloomTex; uniform float uBloom, uExposure, uVignette, uGrain, uTime, uContrast, uSaturation, uWarmth; uniform vec2 uRes; uniform int uTone;
float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
// AgX (Troy Sobotka), polynomial fit by Benjamin Wrensch
vec3 agxCurve(vec3 x) { vec3 x2 = x * x, x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
vec3 agx(vec3 c) {
  const mat3 m = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 im = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  c = m * max(c, 0.0); c = clamp((log2(max(c, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0); c = agxCurve(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = pow(max(c, 0.0), vec3(uContrast)); c = l + (c - l) * uSaturation;
  return clamp(im * c, 0.0, 1.0);   // already display encoded
}
// ACES filmic (Stephen Hill's fit)
vec3 aces(vec3 c) {
  const mat3 i = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777), o = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = i * c; c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081); return clamp(o * c, 0.0, 1.0);
}
// Khronos PBR neutral: true base colours, highlights rolled off
vec3 neutral(vec3 c) {
  float x = min(c.r, min(c.g, c.b)), o = x < 0.08 ? x - 6.25 * x * x : 0.04; c -= o; float p = max(c.r, max(c.g, c.b)), s = 0.76; if (p < s) return c;
  float d = 1.0 - s, n = 1.0 - d * d / (p + d - s); c *= n / p; float g = 1.0 - 1.0 / (0.15 * (p - n) + 1.0); return mix(c, vec3(n), g);
}
vec3 grade(vec3 c) {   // linear in, display out
  c = mix(12.92 * c, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  c = mix(vec3(0.5), c, 1.0 + (uContrast - 1.0) * 0.8); float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); return clamp(l + (c - l) * uSaturation, 0.0, 1.0);
}
void main() {
  vec3 c = texture(uTex, vUv).rgb; c = mix(c, texture(uBloomTex, vUv).rgb, uBloom);
  vec2 q = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0) * 1.1; float v = 1.0 / (1.0 + dot(q, q) * uVignette); c *= v * v;
  c *= uExposure * vec3(1.0 + uWarmth * 0.12, 1.0, 1.0 - uWarmth * 0.12);
  c = uTone == 1 ? agx(c) : uTone == 2 ? grade(neutral(c * 0.92)) : grade(aces(c * 0.88));
  float g = h(gl_FragCoord.xy + fract(uTime) * 917.0) + h(gl_FragCoord.xy + 37.0 + fract(uTime) * 431.0) - 1.0;
  float y = dot(c, vec3(0.299, 0.587, 0.114)); c += g * (uGrain * 0.055 * (1.0 - y * 0.7) + 0.6 / 255.0);
  frag = vec4(c, 1.0);
}`;

export class Post {
  constructor(gl) {
    this.gl = gl;
    const p = (fs, n) => createProgram(gl, FULLSCREEN_VS, fs, {}, n);
    this.down = p(DOWN_FS, 'bloom down'); this.up = p(UP_FS, 'bloom up'); this.dof = p(DOF_FS, 'depth of field');
    this.acc = p(ACCUM_FS, 'accumulate'); this.final = p(FINAL_FS, 'final');
    this.w = 0;
  }

  rt(w, h, internal = this.gl.RGBA16F, type = this.gl.HALF_FLOAT) {
    const gl = this.gl, t = texture(gl, { w, h, internal, format: gl.RGBA, type });
    return { t, f: framebuffer(gl, [t]), w, h };
  }
  free(r) { if (r) { this.gl.deleteTexture(r.t); this.gl.deleteFramebuffer(r.f); } }

  resize(w, h, float32) {
    if (w === this.w && h === this.h) return;
    const gl = this.gl;
    (this.mips || []).forEach((m) => this.free(m)); [this.d, this.a0, this.a1].forEach((m) => this.free(m));
    this.w = w; this.h = h; this.mips = [];
    for (let i = 1, x = w, y = h; i <= 6; i++) { x = Math.max(2, x >> 1); y = Math.max(2, y >> 1); this.mips.push(this.rt(x, y)); }
    this.d = this.rt(w, h); this.a0 = this.a1 = null; this.float32 = float32;
  }

  draw(prog, target, w, h, u) {
    const gl = this.gl; prog.finish();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.viewport(0, 0, w, h);
    gl.useProgram(prog.p); setUniforms(gl, prog, u); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  state() { const gl = this.gl; gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE); }

  accumulate(tex, n) {
    const gl = this.gl;
    if (!this.a0) {
      const k = this.float32 ? [gl.RGBA32F, gl.FLOAT] : [gl.RGBA16F, gl.HALF_FLOAT];
      this.a0 = this.rt(this.w, this.h, ...k); this.a1 = this.rt(this.w, this.h, ...k);
      for (const a of [this.a0, this.a1]) { gl.bindTexture(gl.TEXTURE_2D, a.t); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); }
    }
    this.state();
    [this.a0, this.a1] = [this.a1, this.a0];
    bind(gl, 0, gl.TEXTURE_2D, tex); bind(gl, 1, gl.TEXTURE_2D, this.a1.t);
    this.draw(this.acc, this.a0.f, this.w, this.h, { uTex: 0, uPrev: 1, uBlend: 1 / n });
    return this.a0.t;
  }

  run(tex, depth, target, W, H, o) {
    const gl = this.gl; this.state();
    if (o.coc > 0.4) {
      bind(gl, 0, gl.TEXTURE_2D, tex); bind(gl, 1, gl.TEXTURE_2D, depth);
      this.draw(this.dof, this.d.f, this.w, this.h, { uTex: 0, uDepth: 1, uNear: o.near, uFar: o.far, uFocus: o.focus, uCoc: o.coc, uMax: Math.min(o.coc, 22), uTexel: [1 / this.w, 1 / this.h] });
      tex = this.d.t;
    }
    if (o.bloom > 0) {
      let src = tex, sw = this.w, sh = this.h;
      this.mips.forEach((m) => { bind(gl, 0, gl.TEXTURE_2D, src); this.draw(this.down, m.f, m.w, m.h, { uTex: 0, uTexel: [1 / sw, 1 / sh], uThresh: 0 }); src = m.t; sw = m.w; sh = m.h; });
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendColor(0, 0, 0, 0.62); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      for (let i = this.mips.length - 1; i > 0; i--) { const a = this.mips[i], b = this.mips[i - 1]; bind(gl, 0, gl.TEXTURE_2D, a.t); this.draw(this.up, b.f, b.w, b.h, { uTex: 0, uTexel: [1 / a.w, 1 / a.h] }); }
      gl.disable(gl.BLEND);
    }
    bind(gl, 0, gl.TEXTURE_2D, tex); bind(gl, 1, gl.TEXTURE_2D, this.mips[0].t);
    this.draw(this.final, target, W, H, { uTex: 0, uBloomTex: 1, uBloom: o.bloom * 0.35, uExposure: o.exposure, uVignette: o.vignette, uGrain: o.grain, uTime: o.time, uContrast: o.contrast, uSaturation: o.saturation, uWarmth: o.warmth, uTone: { aces: 0, agx: 1, neutral: 2 }[o.tonemap] ?? 0, uRes: [W, H] });
  }
}
