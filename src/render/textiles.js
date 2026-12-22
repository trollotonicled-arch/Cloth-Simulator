// Procedural textiles. `WEAVE` builds a tileable height field of real yarn geometry, which is
// turned into slopes plus their second moments, so that when the threads are too small to
// see they become the right anisotropic roughness instead of aliasing. `PRINT` bakes dyed patterns.
import { createProgram, setUniforms, texture, framebuffer, bind, FULLSCREEN_VS } from './gl.js';

export const WEAVES = { plain: 0, twill: 1, satin: 2, knit: 3, felt: 4, leather: 5, ripstop: 6, velvet: 7, net: 8, burlap: 9, paper: 10, smooth: 11, terry: 12, lace: 13, corduroy: 14 };
export const PRINTS = { solid: 0, stripes: 1, gingham: 2, tartan: 3, dots: 4, damask: 5, floral: 6, chevron: 7, grid: 8, ombre: 9, tiedye: 10, checker: 11, pinstripe: 12, image: 13 };

const NOISE = `
#define PI 3.14159265359
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 h22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
// tileable value noise with period n
float tn(vec2 p, float n) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec2 a = mod(i, n), b = mod(i + 1.0, n);
  return mix(mix(h21(a), h21(vec2(b.x, a.y)), f.x), mix(h21(vec2(a.x, b.y)), h21(b), f.x), f.y); }
float tfbm(vec2 uv, float n) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * tn(uv * n + float(i) * 3.0 * n, n); n *= 2.0; a *= 0.5; } return s; }
float sat(float x) { return clamp(x, 0.0, 1.0); }
`;

const HEIGHT_FS = NOISE + `
in vec2 vUv; out vec4 frag;
uniform int uType; uniform float uN, uGap, uIrr;
bool warpUp(vec2 c) {
  if (uType == 1) return mod(c.x + c.y, 4.0) < 2.5;             // 3/1 twill
  if (uType == 2) return mod(c.x * 3.0 + c.y, 8.0) > 0.5;       // 8-harness satin
  return mod(c.x + c.y, 2.0) < 0.5;
}
float over(vec2 c) { return warpUp(mod(c, uN)) ? 1.0 : -1.0; }
// height, warp mask, coverage, fibre shade
vec4 woven(vec2 uv) {
  vec2 p = uv * uN;
  vec2 wob = (vec2(tn(uv * vec2(uN, 24.0), 24.0 * uN), tn(uv.yx * vec2(uN, 24.0) + 5.0, 24.0 * uN)) - 0.5) * uIrr;
  p += wob;
  vec2 c = floor(p);
  float w = 1.0 - uGap;
  if (uType == 9) w *= 0.86;
  vec2 th = vec2(h21(vec2(mod(c.x, uN), 1.7)), h21(vec2(mod(c.y, uN), 9.2)));   // yarn thickness
  vec2 hw = 0.5 * w * (1.0 - uIrr * 0.55 * th);
  if (uType == 6) { if (mod(c.x, 8.0) < 0.5) hw.x *= 1.3; if (mod(c.y, 8.0) < 0.5) hw.y *= 1.3; }
  vec2 f = fract(p) - 0.5;
  float px = f.x / hw.x, py = f.y / hw.y;
  float rx = sqrt(max(0.0, 1.0 - px * px)), ry = sqrt(max(0.0, 1.0 - py * py));
  // crimp: yarn centre line interpolated between crossings
  float v0 = floor(p.y - 0.5), fv = smoothstep(0.0, 1.0, p.y - 0.5 - v0), u0 = floor(p.x - 0.5), fu = smoothstep(0.0, 1.0, p.x - 0.5 - u0);
  float zw = mix(over(vec2(c.x, v0)), over(vec2(c.x, v0 + 1.0)), fv), zf = -mix(over(vec2(u0, c.y)), over(vec2(u0 + 1.0, c.y)), fu);
  float ax = abs(px) < 1.0 ? 0.5 + 0.22 * zw + 0.30 * rx : -1.0, ay = abs(py) < 1.0 ? 0.5 + 0.22 * zf + 0.30 * ry : -1.0;
  bool warp = ax > ay;
  float h = max(ax, ay), cov = h > 0.0 ? 1.0 : 0.0;
  // plied fibres spiral around each yarn
  float along = warp ? p.y : p.x, across = warp ? px : py;
  float ply = sin((along * 1.0 + across * 0.55) * PI * 2.0 * 2.0 + (warp ? c.x : c.y) * 2.1), fine = tn(vec2(along * 3.0 + across * 2.0, across * 7.0 + (warp ? c.x : c.y) * 13.0) + 64.0, 4096.0);
  h += cov * (ply * 0.018 + (fine - 0.5) * 0.05);
  return vec4(max(h, 0.0), warp ? 1.0 : 0.0, cov, 0.5 + 0.22 * ply + 0.55 * (fine - 0.5));
}
vec4 knit(vec2 uv) {
  vec2 p = uv * vec2(uN, uN * 1.25); float col = floor(p.x), x = fract(p.x) - 0.5, s = abs(x);
  float y = p.y + s * 1.25 - 0.1 * cos(s * 6.28), r = fract(y) - 0.5;
  float dx = (s - 0.245) / 0.25, dy = r / 0.5, q = 1.0 - dx * dx - dy * dy * 0.75;
  float h = q > 0.0 ? 0.25 + 0.65 * sqrt(q) : 0.12;
  float ply = sin((p.y * 3.0 - s * 7.0 * sign(x)) * 6.28318), fine = tn(vec2(p.x * 9.0, y * 5.0) + 32.0, 4096.0);
  return vec4(h + ply * 0.02 + (fine - 0.5) * 0.08, 1.0, 1.0, 0.5 + ply * 0.12 + (fine - 0.5) * 0.5);
}
vec4 leather(vec2 uv) {
  vec2 q = uv * uN + (vec2(tfbm(uv, 8.0), tfbm(uv + 0.37, 8.0)) - 0.5) * 2.2; vec2 i = floor(q), f = fract(q); float d1 = 9.0, d2 = 9.0; float id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y), o = h22(mod(i + g, uN)); float d = length(g + o - f); if (d < d1) { d2 = d1; d1 = d; id = o.x; } else d2 = min(d2, d); }
  float e = smoothstep(0.0, 0.32, d2 - d1), n = tfbm(uv, 64.0);
  return vec4(0.32 + 0.42 * e * (0.8 + 0.3 * id) + 0.2 * n, 1.0, 1.0, 0.35 + 0.3 * e + 0.3 * n);
}
vec4 fibres(vec2 uv, float n, float len) {
  // layered strands in random directions
  float h = 0.0, sh = 0.5;
  for (int k = 0; k < 5; k++) {
    float a = float(k) * 0.628 + 0.2; vec2 d = vec2(floor(cos(a) * 4.0 + 0.5), floor(sin(a) * 4.0 + 0.5));
    vec2 q = vec2(dot(uv, d), dot(uv, vec2(-d.y, d.x))) * n; q.y += 0.9 * tn(uv * 16.0 + float(k) * 16.0, 16.0);
    float s = tn(vec2(q.x * 0.10 * len, q.y) + float(k) * 64.0, 4096.0), r = 1.0 - abs(2.0 * s - 1.0); r *= r * r; if (r > h) { h = r; sh = fract(s * 7.0); }
  }
  return vec4(0.25 + 0.6 * h * (0.7 + 0.6 * tfbm(uv, 24.0)), 1.0, 1.0, 0.3 + 0.4 * sh);
}
vec4 net(vec2 uv) {
  vec2 q = uv * vec2(uN, uN * 0.5) * vec2(1.0, 1.1547 * 1.732 / 2.0 * 2.0); vec2 r = vec2(1.0, 1.7320508), h = r * 0.5;
  q = uv * vec2(uN, floor(uN / 1.7320508) * 1.7320508);
  vec2 a = mod(q, r) - h, b = mod(q - h, r) - h, g = dot(a, a) < dot(b, b) ? a : b; vec2 t = abs(g);
  float d = 0.5 - max(dot(t, normalize(vec2(1.0, 1.7320508))), t.x), w = 0.085 + uGap * 0.05;
  float c = smoothstep(w, w * 0.6, d);
  return vec4(c * (0.4 + 0.5 * sqrt(max(0.0, 1.0 - d * d / (w * w)))), step(0.5, fract(q.x)), c, 0.5);
}
vec4 lace(vec2 uv) {
  vec4 n = net(uv);
  float m = 0.0, rel = 0.0;
  for (int k = 0; k < 2; k++) {
    vec2 q = uv * 2.0 + (k == 1 ? vec2(0.5) : vec2(0.0)), f = fract(q) - 0.5; float r = length(f), a = atan(f.y, f.x) + (k == 1 ? 0.52 : 0.0);
    float petal = 0.21 + 0.105 * abs(cos(a * 3.0)) + 0.02 * cos(a * 18.0); float s = k == 0 ? 1.0 : 0.66;
    float in1 = smoothstep(petal * s, petal * s - 0.012, r), vein = smoothstep(0.012, 0.004, abs(r - petal * s * 0.93)) + smoothstep(0.05, 0.0, abs(sin(a * 3.0)) * r * 3.0) * step(0.04, r);
    float holes = smoothstep(0.018, 0.028, abs(length(vec2(abs(fract(a * 6.0 / 6.28318) - 0.5) * 0.10, r - petal * s * 0.52))));
    in1 *= holes; m = max(m, in1); rel = max(rel, in1 * (0.55 + 0.45 * sat(vein) + 0.12 * sin(a * 60.0 + r * 160.0)));
  }
  vec2 v = uv * 2.0; float vine = abs(fract(v.x + 0.13 * sin(v.y * PI * 2.0) + 0.25) - 0.5) - 0.012; float vm = smoothstep(0.012, 0.0, vine) * (1.0 - m);
  m = max(m, vm); rel = max(rel, vm * 0.8);
  return vec4(max(n.x * 0.5, rel), 1.0, max(n.z, m), 0.5 + 0.2 * rel);
}
void main() {
  vec2 uv = vUv; vec4 r;
  if (uType == 3) r = knit(uv);
  else if (uType == 4) r = fibres(uv, uN, 1.0);
  else if (uType == 5) r = leather(uv);
  else if (uType == 7) { float a = tn(uv * uN * 4.0, uN * 4.0), b = tn(uv * uN * 9.0 + 9.0, uN * 9.0), c = tfbm(uv, 6.0); r = vec4(0.2 + 0.5 * a + 0.3 * b, 1.0, 1.0, 0.25 + 0.3 * b + 0.4 * c); }
  else if (uType == 8) r = net(uv);
  else if (uType == 10) { vec4 f = fibres(uv, uN, 0.6); r = vec4(0.35 * f.x + 0.5 * tfbm(uv, 32.0), 1.0, 1.0, 0.45 + 0.2 * (f.x - 0.4)); }
  else if (uType == 11) r = vec4(0.5 + 0.05 * tfbm(uv, 32.0), 1.0, 1.0, 0.5);
  else if (uType == 12) { // looped pile: overlapping arches
    vec2 q = uv * uN; float h = 0.0, sh = 0.0; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = floor(q) + vec2(x, y), o = h22(mod(g, uN)), d = q - g - 0.2 - 0.6 * o; float a = o.x * 6.28, cu = dot(d, vec2(cos(a), sin(a))), cv = dot(d, vec2(-sin(a), cos(a))); float e = abs(length(vec2(cu, cv * 0.55)) - 0.36), v = sqrt(max(0.0, 1.0 - sq(e / 0.2))) * (0.6 + 0.4 * o.y); if (v > h) { h = v; sh = o.y; } } r = vec4(0.08 + 0.85 * h, 1.0, 1.0, 0.3 + 0.35 * sh); }
  else if (uType == 13) r = lace(uv);
  else if (uType == 14) { float x = fract(uv.x * uN) - 0.5, rib = pow(max(0.0, 1.0 - 4.0 * x * x), 0.6); float a = tn(uv * vec2(uN * 16.0, uN * 6.0), uN * 96.0); r = vec4(0.1 + 0.75 * rib + 0.15 * a * rib, 1.0, 1.0, 0.3 + 0.3 * a + 0.2 * rib); }
  else r = woven(uv);
  frag = r;
}`.replace('void main() {', 'float sq_(float x) { return x * x; }\nvoid main() {').replaceAll('sq(e / 0.2)', 'sq_(e / 0.2)');

const SLOPE_FS = `
in vec2 vUv; layout(location = 0) out vec4 A; layout(location = 1) out vec4 B;
uniform sampler2D uH; uniform float uScale;
void main() {
  vec2 e = 1.0 / vec2(textureSize(uH, 0));
  #define S(i, j) texture(uH, vUv + vec2(i, j) * e).x
  vec4 c = texture(uH, vUv);
  vec2 g = vec2((S(1, -1) + 2.0 * S(1, 0) + S(1, 1)) - (S(-1, -1) + 2.0 * S(-1, 0) + S(-1, 1)), (S(-1, 1) + 2.0 * S(0, 1) + S(1, 1)) - (S(-1, -1) + 2.0 * S(0, -1) + S(1, -1))) / 8.0;
  g *= uScale; g /= sqrt(1.0 + dot(g, g) * 0.18);
  A = vec4(g, c.y, c.z); B = vec4(g * g, c.x, c.w);
}`;

const PRINT_FS = NOISE + `
in vec2 vUv; out vec4 frag;
uniform int uType; uniform vec3 uC0, uC1, uC2; uniform sampler2D uImg; uniform float uFlip;
float aa(float d) { return sat(0.5 - d / fwidth(d)); }
float petals(vec2 p, float r, float n, float k) { float a = atan(p.y, p.x), l = length(p); return l - r * (0.62 + 0.38 * pow(abs(cos(a * n * 0.5 + k)), 0.7)); }
float leaf(vec2 p, float a, float l, float w) { float c = cos(a), s = sin(a); p = mat2(c, -s, s, c) * p; p.x -= l; float t = p.x / l; return abs(p.y) - w * max(0.0, 1.0 - t * t) * (1.0 - 0.3 * t); }
void main() {
  vec2 p = vUv; vec3 c = uC0; vec2 f = fract(p);
  if (uType == 1) { float s = fract(p.y * 1.0); c = s < 0.5 ? uC0 : uC1; }
  else if (uType == 2) { float a = step(0.5, f.x), b = step(0.5, f.y), t = fract((gl_FragCoord.x + gl_FragCoord.y) / 8.0); c = mix(uC0, uC1, (a + b) * 0.5); }
  else if (uType == 3) {
    // sett threads mirrored around the pivot; weft over warp in a 2/2 twill look
    vec2 q = abs(f - 0.5) * 2.0; vec3 w[2]; for (int k = 0; k < 2; k++) { float x = k == 0 ? q.x : q.y; vec3 s = uC0; if (x > 0.30 && x < 0.62) s = uC1; if ((x > 0.06 && x < 0.10) || (x > 0.42 && x < 0.50)) s = uC2; if (x > 0.80 && x < 0.835) s = uC2; if (x > 0.90) s = mix(uC1, uC0, 0.25); w[k] = s; }
    float tw = step(0.5, fract((p.x + p.y) * 128.0)); c = mix(w[0], w[1], mix(0.5, tw, 0.35));
  }
  else if (uType == 4) { vec2 q = fract(p * 2.0) - 0.5, r = fract(p * 2.0 + 0.5) - 0.5; float d = min(length(q), length(r)) - 0.19; c = mix(uC0, uC1, aa(d)); }
  else if (uType == 5) {
    vec2 q = f - 0.5; float m = 0.0;
    for (int k = 0; k < 2; k++) {
      vec2 g = k == 0 ? q : fract(f + 0.5) - 0.5; g.x = abs(g.x);
      float d = petals(g - vec2(0.0, 0.05), 0.12, 6.0, 0.0); d = max(d, -(abs(length(g - vec2(0.0, 0.05)) - 0.062) - 0.007));
      d = min(d, leaf(g - vec2(0.0, -0.02), 0.35, 0.12, 0.035)); d = min(d, leaf(g - vec2(0.02, -0.09), -0.35, 0.10, 0.03)); d = min(d, leaf(g - vec2(0.0, 0.13), 1.05, 0.085, 0.026));
      d = min(d, abs(length(g - vec2(0.10, -0.15)) - 0.055) - 0.006); d = min(d, leaf(g - vec2(0.0, -0.21), 0.9, 0.07, 0.02)); d = min(d, abs(g.x) - 0.005 + step(0.0, g.y + 0.02) * 9.0); d = min(d, length(g - vec2(0.0, 0.215)) - 0.018);
      m = max(m, aa(d));
    }
    c = mix(uC0, uC1, m);
  }
  else if (uType == 6) {
    for (int k = 0; k < 14; k++) {
      vec2 o = h22(vec2(float(k) * 1.7, 4.3)); float s = 0.055 + 0.075 * h21(vec2(float(k), 2.0)), ro = h21(vec2(float(k), 8.0)) * 6.28; vec2 q = fract(f - o + 0.5) - 0.5; float cr = cos(ro), sr = sin(ro); q = mat2(cr, sr, -sr, cr) * q;
      float l = min(leaf(q, 0.6, s * 1.05, s * 0.24), leaf(q, 3.5, s * 0.95, s * 0.22)); vec3 lc = mix(uC2, uC0, 0.15 + 0.35 * h21(vec2(float(k), 5.0))); c = mix(c, lc, aa(l));
      float d = petals(q, s, 5.0, 0.0); float t = length(q) / s; vec3 pc = mix(uC1 * (0.62 + 0.38 * t), mix(uC1, uC0, 0.45), smoothstep(0.55, 1.0, t)); pc *= 1.0 - 0.14 * smoothstep(0.2, 0.0, abs(sin(atan(q.y, q.x) * 2.5))); c = mix(c, pc, aa(d));
      c = mix(c, mix(uC2, vec3(0.9, 0.65, 0.12), 0.75), aa(length(q) - s * 0.2)); }
  }
  else if (uType == 7) { float z = abs(fract(p.x) - 0.5) * 1.0, s = fract(p.y + z); c = s < 0.5 ? uC0 : uC1; }
  else if (uType == 8) { vec2 g = abs(fract(p * 5.0 + 0.5) - 0.5), G = abs(fract(p + 0.5) - 0.5); c = mix(c, uC1, 0.45 * step(min(g.x, g.y), 0.02)); c = mix(c, uC1, step(min(G.x, G.y), 0.007)); }
  else if (uType == 9) { float t = smoothstep(0.05, 0.95, f.y + 0.05 * (tfbm(p, 6.0) - 0.5)); c = t < 0.5 ? mix(uC0, uC1, t * 2.0) : mix(uC1, uC2, t * 2.0 - 1.0); }
  else if (uType == 10) { vec2 q = f - 0.5; float r = length(q), a = atan(q.y, q.x), n = tfbm(f, 8.0), n2 = tfbm(f + 0.31, 24.0); float s = sin(a * 1.0 + r * 21.0 + n * 5.0) * 0.5 + 0.5, w = sin(r * 34.0 + a * 2.0 + n2 * 7.0) * 0.5 + 0.5; c = mix(uC0, uC1, smoothstep(0.25, 0.7, s)); c = mix(c, uC2, smoothstep(0.55, 0.9, w) * 0.8); c = mix(c, vec3(0.86, 0.85, 0.8), smoothstep(0.62, 0.78, n2) * 0.7); }
  else if (uType == 11) { float k = mod(step(0.5, f.x) + step(0.5, f.y), 2.0); c = mix(uC0, uC1, k); }
  else if (uType == 12) { c = mix(uC0, uC1, step(abs(f.x - 0.5), 0.035)); }
  else if (uType == 13) { vec4 t = texture(uImg, vec2(p.x, uFlip > 0.5 ? p.y : p.y)); c = mix(uC0, pow(t.rgb, vec3(2.2)), t.a); }
  frag = vec4(c, 1.0);
}`;

export class Textiles {
  constructor(gl, aniso) {
    this.gl = gl; this.aniso = aniso;
    this.height = createProgram(gl, FULLSCREEN_VS, HEIGHT_FS, {}, 'weave height');
    this.slope = createProgram(gl, FULLSCREEN_VS, SLOPE_FS, {}, 'weave slope');
    this.print = createProgram(gl, FULLSCREEN_VS, PRINT_FS, {}, 'print');
    this.size = 1024;
    const g = gl;
    this.h = texture(g, { w: this.size, h: this.size, internal: g.RGBA16F, format: g.RGBA, type: g.HALF_FLOAT, wrap: g.REPEAT });
    this.hf = framebuffer(g, [this.h]);
    const mk = () => { const t = texture(g, { w: this.size, h: this.size, internal: g.RGBA16F, levels: 11, min: g.LINEAR_MIPMAP_LINEAR, wrap: g.REPEAT }); this.filter(t); return t; };
    this.A = mk(); this.B = mk();
    this.sf = framebuffer(g, [this.A, this.B]);
    this.ps = 2048;
    this.P = texture(g, { w: this.ps, h: this.ps, internal: g.SRGB8_ALPHA8, levels: 12, min: g.LINEAR_MIPMAP_LINEAR, wrap: g.REPEAT });
    this.filter(this.P);
    this.pf = framebuffer(g, [this.P]);
    this.white = texture(g, { w: 1, h: 1, internal: g.RGBA8, format: g.RGBA, type: g.UNSIGNED_BYTE, data: new Uint8Array([255, 255, 255, 255]) });
    this.img = this.white;
  }

  filter(t) {
    const gl = this.gl;
    if (this.aniso) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT))); }
  }

  pass(prog, fbo, size, u) {
    const gl = this.gl;
    prog.finish();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    gl.useProgram(prog.p); setUniforms(gl, prog, u); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  bakeWeave(w) {
    const gl = this.gl, key = JSON.stringify(w);
    if (key === this.wkey) return;
    this.wkey = key;
    this.pass(this.height, this.hf, this.size, { uType: WEAVES[w.type], uN: w.threads, uGap: w.gap || 0, uIrr: w.irregular || 0 });
    bind(gl, 0, gl.TEXTURE_2D, this.h);
    // slope is height change per pixel, scaled so that depth reads the same at any thread count
    this.pass(this.slope, this.sf, this.size, { uH: 0, uScale: (this.size / w.threads) * 0.62 });
    for (const t of [this.A, this.B]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); }
  }

  bakePrint(type, c0, c1, c2) {
    const gl = this.gl, key = [type, c0, c1, c2, this.imgId || 0].join();
    if (key === this.pkey) return;
    this.pkey = key;
    bind(gl, 0, gl.TEXTURE_2D, this.img);
    // WebGL does not encode to sRGB on write in every driver the same way: ES3 does so by default
    this.pass(this.print, this.pf, this.ps, { uType: PRINTS[type], uC0: c0, uC1: c1, uC2: c2, uImg: 0, uFlip: 0 });
    gl.bindTexture(gl.TEXTURE_2D, this.P); gl.generateMipmap(gl.TEXTURE_2D);
  }

  setImage(source) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.img !== this.white) gl.deleteTexture(this.img);
    this.img = t; this.imgId = (this.imgId || 0) + 1;
  }
}
