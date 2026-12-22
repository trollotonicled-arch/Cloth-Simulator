// GLSL for food: one shader paints every fruit, loaf and cheese from its rest shape, so a slice shows what lies inside.
import { COMMON, LIGHTS } from './shaders.js';
import { STYLES } from '../food/kinds.js';

const NAMES = STYLES.map((s, i) => `#define S_${s.toUpperCase()} ${i}\n`).join('');

// Five texels per piece: three rows of the matrix from rest space to the world, the stain, and wetness, seed, kind, size.
const FETCH = `
uniform sampler2D uXf;
vec4 xf(int i, int k) { return texelFetch(uXf, ivec2((i & 63) * 5 + k, i >> 6), 0); }
`;

export const FOOD_VS = FETCH + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aNrm;
layout(location = 2) in ivec2 aTag;      // what kind of surface, which piece
uniform mat4 uViewProj; uniform float uPush;
out vec3 vPos, vN, vO, vON; flat out int vTag; flat out vec4 vStain, vMisc;
void main() {
  int i = aTag.y; vec4 a = xf(i, 0), b = xf(i, 1), c = xf(i, 2), o = vec4(aPos, 1.0);
  vPos = vec3(dot(a, o), dot(b, o), dot(c, o)); vO = aPos; vON = aNrm.xyz;
  vN = vec3(dot(cross(b.xyz, c.xyz), aNrm.xyz), dot(cross(c.xyz, a.xyz), aNrm.xyz), dot(cross(a.xyz, b.xyz), aNrm.xyz));      // normals under squeezing
  vTag = aTag.x; vStain = xf(i, 3); vMisc = xf(i, 4);
  gl_Position = uViewProj * vec4(vPos, 1.0); gl_Position.z += uPush;
}`;
export const FOOD_DEPTH_VS = FETCH + `
layout(location = 0) in vec3 aPos; layout(location = 2) in ivec2 aTag; uniform mat4 uViewProj;
void main() { int i = aTag.y; vec4 o = vec4(aPos, 1.0); gl_Position = uViewProj * vec4(dot(xf(i, 0), o), dot(xf(i, 1), o), dot(xf(i, 2), o), 1.0); }`;

// Colours: 0 skin, 1 second skin colour, 2 under the skin, 3 flesh, 4 second flesh colour, 5 seeds or stone, 6 leaf, 7 stalk.
const LOOKS = NAMES + `
struct Look { vec3 base; float rough, coat, h, wrap, thin, clear, fuzz, occ; };
uniform vec3 uCol[8]; uniform float uP[8], uBumps; uniform int uStyle; uniform float uGloss, uFuzz, uBend, uLen, uR, uAxisX, uTime;
uniform highp sampler3D uSkin; uniform vec3 uFo, uFn; uniform float uFh;
float uPx;
float lod(float f) { return sat(1.7 - f * uPx * 1.6); }      // fades detail that is finer than a pixel
float n3(vec3 p, float f) { return mix(0.5, vnoise(p * f), lod(f)); }
float f3(vec3 p, float f) { return n3(p, f) * 0.53 + n3(p + 3.1, f * 2.03) * 0.27 + n3(p + 7.7, f * 4.1) * 0.13 + n3(p + 1.3, f * 8.3) * 0.07; }
// Distance to the nearest of a scatter of points, how far the next one is, and a number for the nearest.
vec3 dots3(vec3 p) {
  vec3 i = floor(p), f = p - i; float a = 9.0, b = 9.0, id = 0.0;
  for (int k = 0; k < 27; k++) { vec3 g = vec3(k % 3, (k / 3) % 3, k / 9) - 1.0, c = i + g, r = g + 0.5 + (vec3(hash13(c), hash13(c + 41.3), hash13(c + 87.1)) - 0.5) * 0.8 - f; float d = dot(r, r); if (d < a) { b = a; a = d; id = hash13(c + 13.7); } else b = min(b, d); }
  return vec3(sqrt(a), sqrt(b), id);
}
vec3 dots2(vec2 p) {
  vec2 i = floor(p), f = p - i; float a = 9.0, b = 9.0, id = 0.0;
  for (int k = 0; k < 9; k++) { vec2 g = vec2(k % 3, k / 3) - 1.0, c = i + g, r = g + 0.5 + (hash22(c) - 0.5) * 0.8 - f; float d = dot(r, r); if (d < a) { b = a; a = d; id = hash12(c + 13.7); } else b = min(b, d); }
  return vec3(sqrt(a), sqrt(b), id);
}
// Air bubbles in dough of many sizes: how deep the point is inside one, 0 to 1.
float crumbs(vec3 p, float s, out float edge) {
  vec3 a = dots3(p / (s * 3.2)), b = dots3(p / (s * 1.5) + 5.0), c = dots3(p / (s * 0.8) + 9.0);
  float r = max(max(smoothstep(0.48 * (0.35 + 0.65 * a.z), 0.0, a.x) * lod(0.3 / s), smoothstep(0.46 * (0.3 + 0.7 * b.z), 0.0, b.x) * 0.85 * lod(0.6 / s)), smoothstep(0.45, 0.0, c.x) * 0.5 * lod(1.2 / s));
  edge = smoothstep(0.1, 0.35, r) * (1.0 - smoothstep(0.35, 0.8, r)); return r;
}
// One drop-shaped pip, lying along y.
float pip(vec3 p, float len, float wide) { float t = clamp(p.y / len, -1.0, 1.0); return length(vec3(p.x, p.y - t * len * 0.6, p.z)) - wide * (0.75 - 0.4 * t); }

void look(vec3 o, vec3 on, float dep, bool cut, float seed, inout Look L) {
  // q: the same place with the long axis upright and the bend taken out; rn: 0 on the axis, 1 at the skin
  vec3 q = o; if (uAxisX > 0.5) { float t = o.x / uLen; q = vec3(o.y - uBend * (t * t - 0.33) * uLen, o.x, o.z); }
  float r = length(q.xz), a = atan(q.z, q.x), rn = r / max(r + dep, 1e-5), l = length(q), Y = q.y / uLen; vec2 e = q.xz / max(r, 1e-6);
  vec3 c0 = uCol[0], c1 = uCol[1], c2 = uCol[2], c3 = uCol[3], c4 = uCol[4], c5 = uCol[5], ring = vec3(e, Y);
  float grain = f3(o, 420.0), soft = f3(o, 60.0); L.occ = 1.0; L.thin = 0.0; L.clear = 0.0; L.fuzz = 0.0;
  if (cut) { L.rough = 0.42; L.coat = 0.55; L.wrap = 0.35; L.h = (grain - 0.5) * 0.00025; } else { L.rough = 0.45; L.coat = 0.0; L.wrap = 0.25; L.h = 0.0; }
  L.base = cut ? c3 : c0;

  if (uStyle == S_PLAIN) {
    if (cut) { L.base = mix(c3, c4, sat((f3(o, uP[4]) - 0.5) * 2.0 * uP[5] + 0.3)); L.base = mix(c2, L.base, smoothstep(uP[2] * 0.6, uP[2] * 1.4 + 1e-5, dep)); L.wrap = uP[6] * 0.8; L.rough = 0.5; L.coat = 0.35; L.h = (f3(o, uP[4] * 2.0) - 0.5) * 0.0004; }
    else { float n = f3(o, uP[0]), sp = smoothstep(0.62, 0.75, n3(o + 9.0, uP[0] * 5.0)); L.base = mix(c0, c1, smoothstep(0.35, 0.68, n)); L.base = mix(L.base, c5, sp * uP[1]); L.rough = uP[3]; L.h = (f3(o, uP[0] * 3.0) - 0.5) * 0.0011 * (0.25 + uP[1]) - sp * uP[1] * 0.0004; L.wrap = uP[6] * 0.6; }
  }
  else if (uStyle == S_POME) {
    float top = sat(1.0 - r / (0.36 * uR)) * step(0.0, q.y);
    if (cut) {
      float w = 6.2832 / uP[3], sec = abs(mod(a + 0.3, w) - w * 0.5) / w * 2.0, y = q.y / uR, core = r / uR;
      L.base = mix(c3, c4, 0.35 * soft + 0.5 * smoothstep(0.0025, 0.0, dep)); L.base = mix(L.base, c2, 0.4 * smoothstep(0.0009, 0.0002, dep));
      float line = abs(length(vec2(core * 1.05, y * 0.9)) - 0.42 - 0.03 * cos(a * uP[3])); L.base = mix(L.base, c4 * vec3(0.86, 0.9, 0.62), 0.5 * smoothstep(0.035, 0.0, line));
      // five pockets with a pip in each
      float pocket = length(vec3((core - 0.17) / 0.135, y / 0.27, (1.0 - sec) * core * 2.6 / 0.10)); L.base = mix(L.base, c4 * vec3(0.72, 0.68, 0.45), smoothstep(1.12, 0.96, pocket)); L.occ = 1.0 - 0.45 * smoothstep(1.0, 0.7, pocket);
      float ang = (1.0 - sec) * core * uR * 0.63; float s = pip(vec3((core - 0.16) * uR, -q.y, ang), 0.0062, 0.0024); if (s < 0.0) { L.base = c5; L.rough = 0.3; L.occ = 0.9; }
      L.base = mix(L.base, c5 * 1.6, 0.6 * smoothstep(0.045, 0.02, core) * step(abs(y), 0.6)); L.coat = 0.6; L.h = (n3(o, 900.0) - 0.5) * 0.0002;
    } else {
      float st = n3(vec3(e * 13.0, Y * 1.6), 1.0) * 0.6 + n3(vec3(e * 31.0, Y * 2.2), 1.0) * 0.4, side = fbm(vec3(e * 0.9, Y * 0.9) + 2.0 + seed * 7.0), m = smoothstep(0.62, 0.30, side * 0.62 + st * 0.38 - (uP[0] - 0.5) * 0.55);
      L.base = mix(c1, c0, m); L.base = mix(L.base, c0 * vec3(0.55, 0.5, 0.6), m * 0.35 * smoothstep(0.4, 0.75, st)); L.base = mix(L.base, c2, 0.55 * smoothstep(0.65, 1.0, top) + 0.35 * smoothstep(0.4, 0.0, r / uR) * step(q.y, 0.0));
      vec3 d = dots3(o * 300.0 + seed); L.base = mix(L.base, c2, smoothstep(0.17, 0.10, d.x) * uP[1] * 0.75 * lod(150.0));
      L.rough = 0.33; L.coat = 0.55 * (1.0 - top); L.h = (n3(o, 700.0) - 0.5) * 0.00006; L.occ = 1.0 - 0.6 * top * top;
    }
  }
  else if (uStyle == S_CITRUS) {
    if (cut) {
      float rind = uP[1] * uR, n = uP[0], w = 6.2832 / n, s = (abs(mod(a + 0.2, w) - w * 0.5)) * r, wall = w * 0.5 * r - s, pith = dep - rind * 0.42, in_ = min(dep - rind, min(wall * 0.98, (r - uP[2] * uR)));
      float R1 = r + dep - rind; vec2 v = vec2((a) * 5.5 * n / 6.2832 * 2.0, r / uR * 2.4 + q.y / uR * 1.0); vec3 k = dots3(vec3(e * (4.5 + 1.8 * n * 0.4), 0.0) * 1.7 + vec3(0.0, 0.0, r / uR * 2.1 + q.y / uR * 5.0)); float cell = smoothstep(0.02, 0.18, k.y - k.x);
      vec3 pulp = mix(c4, c3, cell * (0.6 + 0.5 * k.z)) * (0.86 + 0.22 * k.z);
      L.base = mix(c2, pulp, smoothstep(0.00015, 0.0006, in_ - 0.00045)); L.base = mix(c1, L.base, smoothstep(-0.0004, 0.0006, pith));
      float pit = smoothstep(0.00025, 0.0, in_ - 0.0005); L.clear = 0.0; L.thin = in_ > 0.0006 ? 1.0 : 0.35; L.rough = mix(0.22, 0.6, pit); L.coat = mix(1.0, 0.1, pit); L.h = in_ > 0.0004 ? cell * 0.0005 + k.z * 0.0002 : 0.0007; L.wrap = 0.6;
      // a pip here and there, next to the middle
      float id = hash12(vec2(floor((a + 0.2) / w), floor(q.y / 0.009) + 3.0 + floor(seed * 50.0))); if (id > 0.72) { float g = pip(vec3(r - uP[2] * uR - 0.006, mod(q.y, 0.009) - 0.0045, (mod(a + 0.2, w) - w * 0.5) * r), 0.0045, 0.0022); if (g < 0.0) { L.base = c5; L.rough = 0.4; L.thin = 0.0; } }
    } else {
      vec3 d = dots3(o * 640.0 / uP[3]), d2 = dots3(o * 330.0 / uP[3] + 4.0); float p = smoothstep(0.42, 0.1, d.x) * lod(320.0) * 0.6 + smoothstep(0.4, 0.1, d2.x) * lod(165.0) * 0.4;
      L.base = mix(c0, c1, 0.35 * soft + 0.5 * p); L.h = -p * 0.00034 * uP[3] + (soft - 0.5) * 0.0004; L.rough = 0.36; L.coat = 0.5; L.occ = 1.0 - 0.15 * p; L.wrap = 0.3;
    }
  }
  else if (uStyle == S_STONE) {
    vec3 s = q - vec3(0.0, uP[5] * uR, 0.0); vec3 rad = vec3(uP[0], uP[1], uP[2]) * uR * (uAxisX > 0.5 ? vec3(1.0) : vec3(1.0)); if (uP[0] > 0.9) rad = vec3(0.62, 1.05, 0.26) * uR; float k = length(s / rad), core = (k - 1.0) * min(rad.x, min(rad.y, rad.z));
    if (cut) {
      float fib = n3(vec3(normalize(s + 1e-6) * 26.0), 1.0); L.base = mix(c3, c2, 0.75 * smoothstep(0.0032, 0.0002, dep)); L.base = mix(L.base, c4, uP[3] * smoothstep(0.009, 0.0, core) * (0.4 + 0.9 * fib) + 0.18 * soft);
      if (uP[4] > -0.5 && core < 0.0) { float g = f3(s, 330.0); L.base = c5 * (0.65 + 0.7 * g); L.rough = 0.7; L.coat = 0.05; L.h = g * 0.0011; L.occ = 0.75 + 0.25 * smoothstep(0.0, -0.002, core); if (k < 0.72) { L.base = mix(c4, vec3(0.8, 0.72, 0.56), 0.8); L.h = 0.0; } }
      else { L.coat = 0.75; L.rough = 0.34; L.thin = 0.4; L.occ = 1.0 - 0.5 * smoothstep(0.0012, 0.0, core); L.h = (fib - 0.5) * 0.0004; } L.wrap = 0.5;
    } else {
      float m = fbm(vec3(e * 1.1, Y * 1.1) + seed * 9.0), b = smoothstep(0.62, 0.36, m); L.base = mix(c0, c1, b * (0.35 + uP[4] * 0.65)); L.base = mix(L.base, c1, 0.25 * f3(o, 90.0));
      if (uP[0] > 0.9) L.base = mix(L.base, c2, 0.5 * smoothstep(0.5, 0.75, fbm(o * 24.0 + 4.0)));
      vec3 d = dots3(o * 420.0); L.base = mix(L.base, c2, 0.35 * smoothstep(0.16, 0.08, d.x) * lod(200.0));
      if (uBumps > 0.5) { float g = f3(o, 330.0); L.h = g * 0.0016; L.base = mix(c0, c1, smoothstep(0.4, 0.75, g)); L.rough = 0.62; L.coat = 0.12; } else { L.rough = 0.34; L.coat = 0.5 * (1.0 - uFuzz); }
      float bloom = (1.0 - uFuzz) * (1.0 - uGloss) * smoothstep(0.35, 0.7, fbm(o * 60.0)) * step(uP[0], 0.45); L.base = mix(L.base, vec3(0.42, 0.44, 0.56), bloom * 0.16); L.fuzz = uFuzz * 0.6; if (uFuzz > 0.5) L.rough = 0.8;
    }
  }
  else if (uStyle == S_MELON) {
    int type = int(uP[1] + 0.5); float hollow = uP[4] * uR;
    if (cut) {
      float rind = uP[2] * uR, white = rind + uP[3] * uR; L.base = mix(c3, c4, 0.55 * f3(o, 90.0) * (type == 0 ? 0.8 : 0.4)); L.base = mix(c2, L.base, smoothstep(rind * 0.9, white + 0.001, dep)); L.base = mix(c0 * 1.4, L.base, smoothstep(0.0004, rind + 0.0008, dep));
      L.coat = 0.7; L.rough = 0.36; L.thin = 0.3; L.wrap = 0.5; L.h = (f3(o, 520.0) - 0.5) * 0.0007;
      if (type == 0) { vec3 k = dots3(vec3(e * 5.2, q.y / 0.021)); float ring_ = smoothstep(0.17, 0.05, abs(rn - uP[4])); float s = k.x + (1.0 - ring_) * 0.4; if (s < 0.17 && k.z > 0.25) { L.base = c5; L.rough = 0.28; L.coat = 0.8; L.h = 0.0005; } else L.base = mix(L.base, c3 * 0.75, 0.35 * smoothstep(0.32, 0.18, s)); }
      else { float g = r - hollow * (0.92 + 0.16 * n3(ring * 4.0, 1.0)) * sqrt(max(1.0 - Y * Y * 1.3, 0.0)); if (g < 0.0) { vec3 k = dots3(o / 0.0068); float s = smoothstep(0.42, 0.30, k.x); vec3 str = c4 * (0.55 + 0.5 * f3(o, 160.0)); L.base = mix(str, c5, s * (type == 3 ? 0.9 : 1.0)); L.rough = 0.3; L.coat = 0.9; L.h = s * 0.0025; L.occ = 0.62 + 0.38 * smoothstep(-0.012, 0.0, g) + 0.15 * s; } else L.base = mix(L.base, c4, 0.4 * smoothstep(0.005, 0.0, g)); }
    } else {
      if (type == 0) { float z = a / 6.2832 * uP[0] + (fbm(vec3(q.y * 34.0, e * 3.0)) - 0.5) * 1.1 + (n3(vec3(q.y * 190.0, e * 9.0), 1.0) - 0.5) * 0.35, s = abs(fract(z) - 0.5) * 2.0; L.base = mix(c0, c1, smoothstep(0.42, 0.62, s) * (0.65 + 0.35 * f3(o, 130.0))); L.base = mix(L.base, c0, 0.4 * smoothstep(0.55, 0.7, f3(o, 70.0))); L.rough = 0.36; L.coat = 0.4; }
      else if (type == 1) { vec3 k = dots3(o * 105.0), k2 = dots3(o * 210.0 + 3.0); float net = max(smoothstep(0.16, 0.03, k.y - k.x), 0.6 * smoothstep(0.13, 0.03, k2.y - k2.x)); float rib = smoothstep(0.12, 0.0, abs(fract(a / 6.2832 * uP[0]) - 0.5)); L.base = mix(mix(c2, c0, 0.65), c1, net); L.base = mix(L.base, c2 * 0.8, rib * 0.5); L.h = net * 0.0008 - rib * 0.001; L.rough = 0.72; }
      else if (type == 2) { L.base = mix(c0, c1, smoothstep(0.4, 0.68, fbm(ring * 1.6 + seed * 5.0) + Y * 0.12)); L.base = mix(L.base, c5, 0.35 * smoothstep(0.7, 0.8, f3(o, 180.0))); L.rough = 0.42; L.coat = 0.3; }
      else { float rib = abs(sin(a * 5.0)); L.base = mix(c0, c1, 0.6 * f3(o, 45.0) + 0.3 * rib); L.h = (f3(o, 210.0) - 0.5) * 0.0006; L.rough = 0.5; L.coat = 0.25; }
    }
  }
  else if (uStyle == S_STRAWB) {
    if (cut) { float v = n3(vec3(e * 9.0, Y * 2.0), 1.0), h = smoothstep(0.38, 0.05, rn); L.base = mix(c3, c4, 0.75 * smoothstep(0.75, 0.25, rn) * (0.55 + 0.6 * v)); L.base = mix(L.base, c0, smoothstep(0.0035, 0.0002, dep) * 0.85); L.base = mix(L.base, c4 * 1.05, h * 0.75); L.occ = 1.0 - 0.35 * smoothstep(0.16, 0.05, rn) * step(abs(Y), 0.4); L.coat = 0.85; L.rough = 0.3; L.thin = 0.7; L.wrap = 0.6; }
    else {
      // seeds sit in rows of little pits
      float row = Y * 5.6, i = floor(row), wide = max(r / uR, 0.15), n = floor(17.0 * wide) + 4.0, col = a / 6.2832 * n + mod(i, 2.0) * 0.5; vec2 g = vec2(fract(col) - 0.5, fract(row) - 0.5) * vec2(6.2832 * r / n, uLen / 5.6); float d = length(g * vec2(1.0, 0.72)), pit = smoothstep(0.0013, 0.0004, d), s = smoothstep(0.00062, 0.00045, length(g * vec2(1.35, 0.8)));
      s *= lod(700.0); L.base = mix(c0, c1, 0.45 * soft + 0.25 * smoothstep(0.6, 1.0, Y)); L.base = mix(L.base, c4, 0.35 * smoothstep(0.82, 1.0, Y)); L.base = mix(L.base, c0 * 0.55, pit * 0.5); L.base = mix(L.base, c5, s); L.h = -pit * 0.0006 + s * 0.0005; L.rough = 0.3; L.coat = 0.85; L.wrap = 0.45; L.occ = 1.0 - 0.3 * pit; L.thin = 0.25;
    }
  }
  else if (uStyle == S_DRUPE) {
    if (cut) { vec3 k = dots3(o / 0.0032); L.base = mix(c3, c2, smoothstep(0.2, 0.5, k.x)); L.base = mix(L.base, c4, smoothstep(0.45, 0.2, rn)); if (k.x < 0.2 && rn > 0.45) L.base = c5; L.coat = 1.0; L.rough = 0.25; L.wrap = 0.6; L.occ = 1.0 - 0.6 * smoothstep(0.22, 0.12, rn); }
    else { vec3 k = dots3(o / 0.0033); L.base = mix(c0, c1, 0.6 * smoothstep(0.4, 0.05, k.x)); L.rough = 0.32; L.coat = 0.75; L.wrap = 0.5; L.fuzz = uP[0] * 0.5; L.thin = 0.35; L.occ = 0.6 + 0.4 * smoothstep(0.55, 0.2, k.x); }
  }
  else if (uStyle == S_SMOOTH) {
    if (cut) { L.base = mix(c3, c4, 0.4 * soft + 0.5 * smoothstep(0.35, 0.1, rn)); L.base = mix(c0, L.base, smoothstep(0.0002, 0.0007, dep)); L.coat = 1.0; L.rough = 0.22; L.thin = 0.8 * uP[1]; L.wrap = 0.6; if (uP[2] > 0.5) { vec3 s = vec3(abs(q.x) - 0.0022, q.y, q.z); if (pip(s, 0.0028, 0.0013) < 0.0) { L.base = c5; L.thin = 0.0; } } else { vec3 k = dots3(o / 0.0016); if (k.x < 0.2 && rn < 0.6 && rn > 0.2) L.base = c5; } }
    else { float b = fbm(o * 170.0 + seed * 9.0), st = n3(ring * vec3(8.0, 8.0, 1.5), 1.0); L.base = mix(c0, c1, 0.5 * st); L.base = mix(L.base, c2, uP[0] * smoothstep(0.32, 0.68, b) * 0.65); L.rough = mix(0.22, 0.5, uP[0] * b); L.coat = 0.8 * (1.0 - uP[0] * b); L.thin = uP[1] * 0.8; L.wrap = 0.5; if (uP[2] < 0.5) { float cr = smoothstep(0.0024, 0.0016, r) * step(0.0, q.y); L.base = mix(L.base, c0 * 0.4, cr); L.h = -cr * 0.0006; } }
  }
  else if (uStyle == S_KIWI) {
    float core = uP[0], sr = uP[1];
    if (cut) {
      float ray = n3(vec3(e * 17.0, Y * 2.0), 1.0) * 0.6 + n3(vec3(e * 38.0, Y * 2.0), 1.0) * 0.4; L.base = mix(c3, c2, 0.6 * smoothstep(0.5, 0.95, rn) + 0.35 * ray * smoothstep(0.2, 0.4, rn)); L.base = mix(L.base, c4, smoothstep(core + 0.07, core - 0.04, rn) + 0.35 * ray * smoothstep(0.75, 0.3, rn) * step(0.01, core)); L.base = mix(c1, L.base, smoothstep(0.0003, 0.0013, dep));
      if (core == 0.0 && sr == 0.0) L.base = mix(c2, c3, smoothstep(0.0015, 0.0042, dep)); if (core == 0.0 && sr > 0.0) { L.base = mix(c2, mix(c3, c4, ray), smoothstep(0.0024, 0.0044, dep)); }
      vec3 g = core > 0.0 ? vec3(e * 9.5, q.y / 0.0033 * 0.5) : o / (0.0034 / max(uP[3] * 0.55, 0.6)); vec3 k = dots3(g); float s = core > 0.0 ? (abs(rn - sr) < 0.13 ? k.x : 1.0) : (dep > 0.0042 ? k.x * (sr > 0.0 ? 0.9 : 1.15) : 1.0); if (s < 0.23) { L.base = c5; L.coat = 1.0; } L.coat = 0.9; L.rough = 0.27; L.thin = 0.75; L.wrap = 0.6; L.h = (ray - 0.5) * 0.0005;
    } else if (uFuzz > 0.5) { float hair = n3(vec3(o.x * 260.0, o.yz * 1500.0), 1.0); L.base = mix(c0, c1, hair * 0.7 + 0.3 * soft) * (0.75 + 0.4 * hair); L.h = hair * 0.0005; L.rough = 0.85; L.fuzz = 0.7; }
    else { L.base = mix(c0, c1, 0.7 * f3(ring * 0.02 + o * 0.6, 60.0)); L.rough = 0.42; L.coat = 0.25; if (sr > 0.0) L.base = mix(L.base, c1 * 1.5, 0.35 * smoothstep(0.5, 0.8, n3(ring * vec3(14.0, 14.0, 1.2), 1.0))); }
  }
  else if (uStyle == S_BANANA) {
    float end = smoothstep(0.86, 0.98, abs(Y));
    if (cut) { float w = 6.2832 / 3.0, s = abs(mod(a, w) - w * 0.5) / w * 2.0; L.base = mix(c3, c4, 0.35 * soft + 0.45 * smoothstep(0.55, 0.2, rn) * (0.5 + 0.5 * s)); if (uP[2] < 0.5) { if (dep < 0.0028) L.base = mix(c2, c4, smoothstep(0.0022, 0.0028, dep)); if (dep < 0.0005) L.base = c0; } float d = length(vec2(r - 0.0022, (1.0 - s) * r * 2.0)); L.base = mix(L.base, c5, 0.75 * smoothstep(0.0009, 0.0005, d) * smoothstep(0.35, 0.6, n3(o, 900.0))); L.coat = 0.3; L.rough = 0.5; L.wrap = 0.6; L.occ = 1.0 - 0.5 * (1.0 - uP[2]) * smoothstep(0.0004, 0.0, abs(dep - 0.0028)); }
    else { float sp = smoothstep(0.70, 0.78, f3(o + seed, 130.0)); L.base = mix(c0, c1, 0.5 * f3(vec3(e, Y * 2.0) * 0.02 + o, 60.0)); L.base = mix(L.base, uCol[6], 0.55 * smoothstep(0.7, 0.95, abs(Y))); L.base = mix(L.base, c5, sat(sp * uP[0] * 6.0 * 0.8 + end * 0.9 * (1.0 - 0.6 * uP[2]))); L.base = mix(L.base, c5, 0.35 * uP[1] * smoothstep(0.72, 0.8, n3(vec3(e * 9.0, Y * 7.0), 1.0))); L.rough = 0.44; L.coat = 0.25; L.wrap = 0.35; }
  }
  else if (uStyle == S_CUKE) {
    if (cut) {
      float sr = uP[0], w = 6.2832 / 3.0, sec = abs(mod(a, w) - w * 0.5) / w * 2.0; L.base = mix(c3, c4, 0.4 * soft); L.base = mix(L.base, c2, 0.8 * smoothstep(0.004, 0.0004, dep)); L.base = mix(c0, L.base, smoothstep(0.0003, 0.0009, dep));
      float inn = smoothstep(sr + 0.06, sr - 0.06, rn); L.base = mix(L.base, c4 * vec3(0.9, 0.95, 0.78), inn * 0.65); L.clear = 0.0; vec3 k = dots3(vec3(q.x, q.y * 0.5, q.z) / 0.0046); float s = smoothstep(0.30, 0.22, k.x * (1.0 + (1.0 - inn) * 5.0)); L.base = mix(L.base, c5, s * 0.85 * step(0.02, sr)); L.coat = 0.8; L.rough = 0.3; L.thin = 0.4 + 0.4 * inn; L.wrap = 0.55; L.h = s * 0.0003;
    } else { float st = n3(vec3(e * 7.0, Y * 1.4), 1.0) * 0.6 + n3(vec3(e * 17.0, Y * 2.6), 1.0) * 0.4; L.base = mix(c0, c1, uP[1] * smoothstep(0.42, 0.72, st) + 0.2 * soft * step(0.01, uP[1])); vec3 k = dots3(o * 190.0); L.base = mix(L.base, c1 * 1.3, 0.5 * uP[1] * smoothstep(0.16, 0.08, k.x)); L.h = uP[1] * smoothstep(0.3, 0.05, k.x) * 0.0004; L.rough = 0.3 - 0.08 * uGloss; L.coat = 0.5 + 0.4 * uGloss; }
  }
  else if (uStyle == S_ONION) {
    if (cut) { float t = uP[0], z = dep / t, i = floor(z), f = fract(z), skin = smoothstep(0.08, 0.0, min(f, 1.0 - f)); L.base = mix(c3, c4, 0.35 * soft + 0.25 * f); if (uP[1] > 0.5) L.base = mix(L.base, c4, smoothstep(0.75, 1.0, 1.0 - f) * 0.9 + 0.15); else L.base = mix(L.base, c4, 0.5 * skin); if (uP[1] > 0.1 && uP[1] < 0.5) { float w = 6.2832 / 9.0, s = abs(mod(a + 0.3, w) - w * 0.5) * r; skin = smoothstep(0.0009, 0.0003, abs(w * 0.5 * r - s)) * step(0.004, r); L.base = mix(c3, c2 * 0.9, skin); f = 0.5; } if (dep < 0.0006) L.base = c0; L.occ = 1.0 - 0.28 * skin; L.h = -skin * 0.0007; L.coat = 0.85; L.rough = 0.3; L.thin = 0.6; L.wrap = 0.6; L.base = mix(L.base, c5, 0.7 * smoothstep(0.006, 0.0, r) * smoothstep(-0.75, -0.95, Y)); }
    else { float st = n3(vec3(e * 24.0, Y * 0.7), 1.0) * 0.5 + n3(vec3(e * 58.0, Y * 0.8), 1.0) * 0.5; L.base = mix(c0, c1, st) * (0.8 + 0.35 * f3(o, 40.0)); L.base = mix(L.base, c2, 0.5 * smoothstep(0.6, 0.9, fbm(ring * 2.5 + seed))); L.base = mix(L.base, c5, 0.6 * smoothstep(0.75, 1.0, abs(Y))); L.h = st * 0.0002; L.rough = 0.36; L.coat = 0.35; }
  }
  else if (uStyle == S_TOMATO) {
    float n = uP[0], wall = uP[1] * uR;
    if (n < 0.5) {      // peppers are hollow, the ribs and seeds hang inside
      bool inner = !cut && dot(on.xz, q.xz) < -0.2 * r && q.y < 0.039 - 0.017 * exp(-r * r * 6250.0); if (inner) { L.base = mix(c2, c4, soft); L.rough = 0.4; L.coat = 0.5; vec3 k = dots3(o / 0.0042); if (k.x < 0.3 && r < 0.016 && q.y > 0.0) { L.base = c5; L.h = 0.0008; } }
      else if (cut) { L.base = mix(c3, c4, 0.3 + 0.4 * soft); L.base = mix(L.base, c0, smoothstep(0.0012, 0.0003, dep)); if (r < 0.015 && q.y > 0.0) { vec3 k = dots3(o / 0.0036); L.base = mix(vec3(0.82, 0.84, 0.66), c5, smoothstep(0.4, 0.3, k.x)); } L.coat = 0.8; L.rough = 0.3; L.thin = 0.5; L.wrap = 0.5; }
      else { L.base = mix(c0, c1, 0.4 * soft); L.rough = 0.2; L.coat = 1.0; L.wrap = 0.3; }
    } else if (cut) {
      float w = 6.2832 / n, sec = (0.5 * w - abs(mod(a + 0.4 + 0.25 * sin(a * 2.0), w) - 0.5 * w)) * r, g = min(dep - wall, min(sec - 0.10 * uR, r - 0.17 * uR)); vec3 k = dots3(o / 0.0044); float gel = smoothstep(0.0, 0.0012, g);
      L.base = mix(mix(c3, c4, 0.5 * soft + 0.3 * smoothstep(0.35, 0.1, rn)), c3 * vec3(0.9, 0.95, 0.55), gel); float s = smoothstep(0.27, 0.2, k.x) * step(0.0004, g); L.base = mix(L.base, c5, s); L.base = mix(c0, L.base, smoothstep(0.0002, 0.0008, dep)); L.base = mix(L.base, c4 * 1.1, 0.6 * smoothstep(0.16, 0.05, rn));
      L.rough = mix(0.32, 0.12, gel); L.coat = 1.0; L.thin = 0.45 + 0.45 * gel; L.h = -gel * 0.0009 + s * 0.0006; L.occ = 1.0 - 0.3 * gel * (1.0 - s); L.wrap = 0.6;
    } else { L.base = mix(c0, c1, 0.35 * soft + 0.4 * smoothstep(0.7, 1.0, Y)); vec3 d = dots3(o * 480.0); L.base = mix(L.base, c2, 0.25 * smoothstep(0.14, 0.08, d.x) * lod(240.0)); L.rough = 0.2; L.coat = 1.0 * uP[2]; L.wrap = 0.4; L.thin = 0.15; }
  }
  else if (uStyle == S_ROOT) {
    if (cut) { float ray = n3(vec3(e * 15.0, Y * 2.0), 1.0); L.base = mix(c3, c4, 0.3 * ray + 0.2 * soft); if (uP[0] > 0.0) { L.base = mix(L.base, c4, smoothstep(uP[0] + 0.05, uP[0] - 0.05, rn) * 0.65); L.base = mix(L.base, c3 * 0.82, 0.5 * smoothstep(0.05, 0.0, abs(rn - uP[0]))); } if (uP[1] > 0.0) L.base = mix(L.base, c4, 0.55 * smoothstep(0.35, 0.9, sin(rn * uP[1] * 6.2832 + ray) * 0.5 + 0.5)); L.base = mix(c2, L.base, smoothstep(0.0002, 0.0011, dep)); L.coat = 0.6; L.rough = 0.38; L.wrap = 0.45; L.thin = uP[0] == 0.0 ? 0.35 : 0.2; }
    else { float g = n3(vec3(e * 1.7, q.y * 230.0), 1.0), l2 = smoothstep(0.62, 0.8, g) * uP[2]; L.base = mix(c0, c1, 0.6 * soft); L.base = mix(L.base, c5, 0.55 * l2 + 0.3 * smoothstep(0.62, 0.8, f3(o, 170.0)) * (0.3 + uP[1] * 0.12)); L.h = -l2 * 0.0004 + (soft - 0.5) * 0.0005; L.rough = 0.5; L.coat = 0.2; if (uP[2] == 0.0 && uP[1] == 0.0) { L.base = mix(L.base, c3, smoothstep(-0.35, -0.75, Y)); L.rough = 0.32; L.coat = 0.5; } }
  }
  else if (uStyle == S_CRUMB) {
    float crust = uP[0], type = uP[3], ed, b = crumbs(o, uP[1], ed), big = fbm(o * 34.0 + 3.0);
    if (cut) { L.base = mix(c3, c4, 0.35 + 0.4 * f3(o, 200.0)); float brown = smoothstep(crust * 1.8, crust * 0.2, dep); L.base = mix(L.base, c2, smoothstep(crust * 3.2, crust, dep) * 0.55); L.base = mix(L.base, c0, brown); b *= 1.0 - brown * 0.8; L.base *= 1.0 - 0.42 * b * uP[2] * 1.6; L.base = mix(L.base, c4, ed * 0.25); L.h = -b * uP[1] * 0.55 + (grain - 0.5) * 0.0003; L.occ = 1.0 - 0.55 * b; L.rough = 0.92; L.coat = 0.0; L.wrap = 0.55; if (type == 2.0) { vec3 k = dots3(o / 0.0135); if (k.x < 0.29) { L.base = c5; L.rough = 0.45; L.coat = 0.3; L.h = 0.0; L.occ = 1.0; } } }
    else {
      float top_ = smoothstep(-0.35, 0.6, on.y), cr = f3(o, 95.0); L.base = mix(c1, c0, sat(top_ * 0.85 + (cr - 0.5) * 0.9)); L.base = mix(L.base, c2, 0.5 * smoothstep(0.1, -0.5, on.y) + 0.3 * smoothstep(0.62, 0.78, cr)); L.h = (cr - 0.5) * 0.0013 + (f3(o, 520.0) - 0.5) * 0.0006; L.rough = 0.62; L.coat = 0.08; L.wrap = 0.25;
      if (type == 2.0) { vec3 k = dots3(o / 0.0135); float s = smoothstep(0.34, 0.28, k.x); L.base = mix(L.base, c5, s); L.h += s * 0.0012 + big * 0.002; L.rough = mix(0.8, 0.42, s); }
      if (type == 3.0) { float ice = smoothstep(0.001, 0.0022, q.y + 0.0035 * sin(a * 7.0 + 1.0) * 0.6 + 0.002 * sin(a * 13.0) - 0.0015); vec2 s = q.xz * 300.0; vec3 k = dots2(s); vec2 v = hash22(floor(s) + 3.0); L.base = mix(L.base, c5, ice); L.h = mix(L.h, 0.0012, ice); L.rough = mix(L.rough, 0.25, ice); L.coat = max(L.coat, 0.8 * ice); float sp = ice * smoothstep(0.2, 0.15, k.x) * step(0.45, k.z) * step(0.3, on.y); vec3 sc = k.z < 0.6 ? vec3(0.9, 0.85, 0.15) : k.z < 0.75 ? vec3(0.1, 0.5, 0.85) : k.z < 0.88 ? vec3(0.95, 0.95, 0.92) : vec3(0.15, 0.65, 0.25); L.base = mix(L.base, sc, sp); L.h += sp * 0.0009; }
    }
  }
  else if (uStyle == S_CHEESE) {
    float hole = 0.0; if (uP[0] > 0.5) { vec3 k = dots3(o / 0.021); hole = smoothstep(0.02, -0.02, k.x - 0.36 * k.z); }
    L.base = mix(c3, c4, 0.5 * f3(o, 26.0) + 0.15 * grain); L.rough = 0.4; L.coat = 0.3; L.wrap = 0.6; L.thin = 0.35; L.h = (f3(o, 160.0) - 0.5) * 0.0005;
    if (uP[1] > 0.0) { if (!cut) { L.base = mix(c0, c1, f3(o, 150.0)); L.rough = 0.9; L.coat = 0.0; L.h = (f3(o, 330.0) - 0.5) * 0.0009; } else { L.base = mix(c0, L.base, smoothstep(uP[1] * 0.7, uP[1] * 1.3, dep)); L.rough = 0.32; L.coat = 0.6; } }
    else if (uP[2] > 0.5) { L.base = mix(c3, c4, 0.35 * f3(o * vec3(0.3, 1.0, 1.0), 70.0)); L.rough = 0.3; L.coat = 0.5; }
    else if (!cut && uP[0] > 0.5 && dep < 0.001 && dot(on, vec3(1.0, 0.0, 0.0)) > 0.9) L.base = c2;
  }
  else if (uStyle == S_ICE) { float c = smoothstep(0.35, 1.0, 1.0 - l / (uR * 1.1)) * fbm(o * vec3(300.0, 160.0, 300.0)); L.base = vec3(0.86, 0.92, 0.95); L.clear = 0.93 - 0.75 * sat(c * 1.5); L.rough = cut ? 0.2 : 0.09; L.coat = 1.0; L.h = (fbm(o * 90.0) - 0.5) * 0.0014; L.wrap = 0.7; L.thin = 0.8; }
  else if (uStyle == S_FLORET) {
    float bud = smoothstep(0.55, 0.75, l / uR) * step(-0.018, q.y); vec3 k = dots3(o * 640.0), c = dots3(o * 105.0);
    if (cut) { L.base = mix(c3, c4, 0.6 * smoothstep(0.7, 0.2, l / uR) + 0.2 * soft); L.base = mix(L.base, c0, smoothstep(0.0085, 0.0025, dep) * step(-0.012, q.y)); L.base = mix(L.base, c2, smoothstep(0.0012, 0.0003, dep) * step(q.y, -0.012)); L.h = smoothstep(0.009, 0.004, dep) * k.x * 0.0007; L.coat = 0.3; }
    else if (bud > 0.02 && on.y > -0.55) { L.base = mix(c0, c1, 0.75 * smoothstep(0.55, 0.05, k.x) + 0.2 * c.z); L.base = mix(L.base, c5, 0.5 * smoothstep(0.35, 0.6, k.x) + 0.45 * smoothstep(0.2, 0.0, c.y - c.x)); L.h = -k.x * 0.0011 - c.x * 0.003; L.rough = 0.8; L.occ = 0.55 + 0.45 * smoothstep(0.02, 0.35, c.y - c.x); L.fuzz = 0.15; }
    else { L.base = mix(c2, c3, soft); L.rough = 0.5; L.coat = 0.2; }
  }
  else if (uStyle == S_SHELL) {
    bool inner = !cut && dot(on, o) < 0.0; float fib = n3(o * vec3(0.5, 1.0, 1.0), 520.0), g = f3(o, uP[1] == 1.0 ? 120.0 : 260.0);
    if (inner) { L.base = c3; L.rough = 0.45; L.coat = 0.3; L.wrap = 0.5; }
    else if (!cut) { L.base = mix(c0, c1, 0.7 * g); L.rough = 0.62; L.coat = 0.1; if (uP[1] == 1.0) { float h = n3(vec3(e * 30.0, Y * 3.0), 1.0); L.base = mix(c2, c1, h) * (0.6 + 0.6 * g); L.h = h * 0.0012 + g * 0.0009; L.rough = 0.92; L.fuzz = 0.3; } else if (uP[1] == 2.0) { float w = abs(fbm(o * 230.0) - 0.5) * 2.0; L.h = w * 0.0016; L.base *= 0.62 + 0.75 * w; L.rough = 0.75; } else { float w = n3(o * vec3(0.25, 1.0, 1.0), 900.0); L.h = w * 0.0002; L.base = mix(L.base, c2, 0.4 * w); L.rough = 0.5; } }
    else if (dep < uP[0]) { L.base = c2 * (0.8 + 0.4 * g); L.rough = 0.7; L.coat = 0.0; }
    else if (uP[1] == 2.0) { float w = fbm(o * 260.0 + 2.0), gap = smoothstep(0.42, 0.36, w); L.base = mix(mix(c3, c4, soft), c5, smoothstep(0.0032, 0.0022, dep) * 0.5); L.base *= 1.0 - 0.6 * gap; L.h = -gap * 0.001; L.rough = 0.6; L.coat = 0.15; }
    else { L.base = mix(c3, c4, soft); L.base = mix(L.base, c2, 0.4 * smoothstep(uP[0] * 2.0, uP[0], dep)); L.rough = 0.5; L.coat = 0.25; L.wrap = 0.5; }
  }
  else if (uStyle == S_EGG) {
    float yolk = length(q + vec3(0.0, 0.002, 0.0)) - uP[1] * uR;
    if (cut) { L.base = c3; L.wrap = 0.75; L.rough = 0.35; L.coat = 0.55; L.thin = 0.3; if (yolk < 0.0) { float g = f3(o, 600.0); L.base = mix(c5, c5 * vec3(0.96, 0.85, 0.7), smoothstep(-0.0016, 0.0, yolk) * 0.6 + 0.3 * g); L.rough = 0.75; L.coat = 0.12; L.h = g * 0.0006; L.thin = 0.0; } }
    else if (uP[0] > 0.5) { L.base = c0; L.rough = 0.3; L.coat = 0.6; L.wrap = 0.7; L.h = (f3(o, 40.0) - 0.5) * 0.0003; }
    else { vec3 k = dots3(o * 1400.0); L.base = mix(c0, c1, 0.7 * f3(o, 120.0)); L.base = mix(L.base, c1 * 0.7, 0.35 * smoothstep(0.7, 0.78, f3(o + seed, 330.0))); L.h = -smoothstep(0.3, 0.1, k.x) * 0.00008; L.rough = 0.5; L.coat = 0.18; L.wrap = 0.35; }
  }
  else if (uStyle == S_PINE) {
    if (cut) { float ray = n3(vec3(e * 20.0, Y * 3.0), 1.0), core = uP[1] / uR * 0.75; L.base = mix(c3, c4, 0.5 * ray + 0.3 * soft); L.base = mix(L.base, c4, 0.7 * smoothstep(core + 0.05, core - 0.03, rn)); L.base = mix(L.base, c3 * 0.8, 0.4 * smoothstep(0.03, 0.0, abs(rn - core))); vec3 k = dots3(vec3(e * 7.0, q.y / 0.013)); L.base = mix(L.base, c2 * 0.6, 0.6 * smoothstep(0.2, 0.08, k.x) * smoothstep(0.82, 0.9, rn)); L.base = mix(mix(c0, c1, ray), L.base, smoothstep(0.002, 0.0042, dep)); L.coat = 0.95; L.rough = 0.26; L.thin = 0.7; L.wrap = 0.6; L.h = (ray - 0.5) * 0.0008; }
    else { // eyes in crossing spirals
      float u = a / 6.2832 * uP[0], v = q.y / uP[1]; vec2 g = vec2(u + v * 0.5, u - v * 0.5); vec2 f = fract(g) - 0.5; float d = max(abs(f.x), abs(f.y)) * 2.0, eye = smoothstep(0.32, 0.12, length(f)); float n = f3(o, 210.0); L.base = mix(c0, c1, smoothstep(0.9, 0.3, d) * (0.55 + 0.7 * n)); L.base = mix(L.base, uCol[6] * 0.8, 0.5 * smoothstep(0.55, 0.95, d) * smoothstep(-0.6, 0.6, Y + 0.3)); L.base = mix(L.base, c5, 0.8 * eye * smoothstep(0.35, 0.6, n) + 0.55 * smoothstep(0.86, 1.0, d)); L.h = (1.0 - d * d) * 0.0042 + eye * 0.0012 + n * 0.0008; L.rough = 0.66; L.coat = 0.12; L.occ = 0.55 + 0.45 * smoothstep(1.0, 0.7, d); }
  }
  else if (uStyle == S_CORN) {
    if (cut) { float k = smoothstep(0.0085, 0.0075, dep); L.base = mix(c4, mix(c3, c0, 0.55), k); float w = 6.2832 / uP[0], s = abs(mod(a, w) - w * 0.5) / w * 2.0; L.base = mix(L.base, c4 * 0.8, smoothstep(0.82, 0.95, s) * k); L.base = mix(L.base, c5 * 0.9, 0.6 * smoothstep(0.42, 0.36, rn) * f3(o, 300.0)); L.rough = 0.4; L.coat = 0.6 * k; L.thin = 0.4 * k; L.wrap = 0.5; }
    else { float w = 6.2832 / uP[0], u = mod(a, w) / w - 0.5, z = q.y / uLen * uP[1] * 0.5 + 0.5 * step(0.5, fract(floor(a / w) * 0.5)), v = fract(z) - 0.5, id = hash12(vec2(floor(a / w), floor(z))); float d = pow(pow(abs(u * 2.0), 4.0) + pow(abs(v * 2.0), 4.0), 0.25); L.base = mix(mix(c0, c1, id), c2, 0.4 * smoothstep(0.5, 0.0, d)); L.base = mix(L.base, c5 * 0.6, 0.7 * smoothstep(0.82, 1.0, d)); L.h = (1.0 - d * d) * 0.0017; L.rough = 0.24; L.coat = 0.85; L.thin = 0.3; L.wrap = 0.45; L.occ = 0.6 + 0.4 * smoothstep(1.0, 0.75, d); }
  }
  else if (uStyle == S_FISH) {
    float z = (o.x + abs(o.z) * 0.9 + (fbm(o * 30.0) - 0.5) * 0.010) / uP[0], f = abs(fract(z) - 0.5) * 2.0, fat = smoothstep(0.80, 0.95, f + 0.12 * soft); L.base = mix(mix(c0, c3, soft), c4, fat * 0.8); L.base = mix(L.base, c4, 0.7 * smoothstep(0.0011, 0.0004, abs(o.z) + 0.0003 * soft)); L.h = -fat * 0.0005 + (n3(o * vec3(0.3, 1.0, 1.0), 700.0) - 0.5) * 0.0003; L.rough = 0.24; L.coat = 0.9; L.wrap = 0.65; L.thin = 0.5;
    if (!cut && on.y < -0.7) { vec3 k = dots2(o.xz * vec2(260.0, 330.0)); L.base = mix(c5, c5 * 0.5, k.x); L.h = -k.x * 0.0004; L.rough = 0.28; L.thin = 0.0; }
  }
  else if (uStyle == S_POMEG) {
    if (cut) { float n = uP[0], w = 6.2832 / n, sec = abs(mod(a + 0.2 * sin(q.y * 90.0), w) - w * 0.5) * r, g = min(dep - uP[1] * uR, w * 0.5 * r - sec - 0.0009); vec3 k = dots3(o / 0.0068); float s = smoothstep(0.0, 0.002, g) * step(0.0, 0.56 - k.x); L.base = mix(c2, mix(c3, c4, 0.6 * smoothstep(0.35, 0.05, k.x)), s); if (k.x < 0.17 && s > 0.5) L.base = mix(c5, c3, 0.45); L.base = mix(c0, L.base, smoothstep(0.0004, 0.0014, dep)); L.h = s * (0.56 - k.x) * 0.004; L.rough = mix(0.6, 0.12, s); L.coat = s; L.thin = s * 0.9; L.wrap = 0.6; L.occ = mix(1.0, 0.45 + 0.55 * smoothstep(0.02, 0.25, k.y - k.x), s); }
    else { L.base = mix(c0, c1, sat(1.4 * fbm(ring * 1.7 + seed * 3.0) - 0.25)); L.base = mix(L.base, c5 * 0.5, 0.3 * smoothstep(0.62, 0.8, f3(o, 160.0))); L.rough = 0.4; L.coat = 0.35; L.h = (soft - 0.5) * 0.0006; }
  }
  else if (uStyle == S_JELLY) { L.base = c3; L.clear = 0.9; L.rough = 0.1; L.coat = 1.0; L.wrap = 0.8; L.thin = 1.0; L.h = cut ? (soft - 0.5) * 0.0004 : 0.0; }
  else if (uStyle == S_CAKE) {
    // p: crust thickness, how brown, how raw the middle still is, icing thickness, pore size, icing on the sides, radius of the raw part
    float ed, raw = uP[2] * smoothstep(uP[6] * 1.05, uP[6] * 0.55, length(vec2(r, q.y * 1.4))), b = crumbs(o * vec3(1.0, 1.15, 1.0), uP[4], ed), iced = uP[3] > 0.0 ? 1.0 : 0.0, brown = uP[1];
    if (cut) { L.base = mix(c3, c4, 0.4 * f3(o, 230.0)); float d = dep - uP[3], cr = smoothstep(uP[0] * 1.6, uP[0] * 0.3, d); L.base = mix(L.base, mix(c2, c0, brown), cr * (0.4 + 0.6 * brown)); b *= (1.0 - raw) * (1.0 - 0.7 * cr); L.base *= 1.0 - 0.38 * b; L.h = -b * uP[4] * 0.6 + (grain - 0.5) * 0.0003; L.occ = 1.0 - 0.5 * b; L.rough = 0.92; L.coat = 0.0; L.wrap = 0.6; L.base = mix(L.base, c5, raw); L.rough = mix(L.rough, 0.25, raw); L.coat = raw * 0.9; if (iced > 0.5 && d < 0.0) { L.base = uCol[6]; L.rough = 0.4; L.coat = 0.3; L.h = 0.0; L.occ = 1.0; L.wrap = 0.7; } }
    else { float up = smoothstep(0.2, 0.75, on.y), g = f3(o, 75.0); L.base = mix(c1, c0, sat(up * 0.7 + (g - 0.5) * 0.8 + brown * 0.35)); L.base = mix(c4, L.base, sat(brown * 1.5 + 0.12)); float lip_ = smoothstep(uR * 0.80, uR * 0.985, r) * up, mot = fbm(o * 21.0 + seed); L.base = mix(L.base, c0 * 0.62, (0.45 * lip_ + 0.5 * smoothstep(0.42, 0.72, mot) * up) * brown); L.base = mix(L.base, c4, 0.35 * smoothstep(0.55, 0.3, mot) * up * max(0.0, 0.9 - brown)); L.base *= 0.86 + 0.28 * f3(o, 420.0); L.h = (g - 0.5) * 0.0012 + (f3(o, 420.0) - 0.5) * 0.0007; L.rough = 0.72; L.coat = 0.05; if (uP[5] > 0.02) { vec2 w2 = q.xz + 0.012 * vec2(fbm(o * 40.0) - 0.5, fbm(o * 40.0 + 7.0) - 0.5); float an = atan(w2.y, w2.x), lw = abs(sin(an * 1.5 + 0.7 + r * 6.0)) * length(w2), ck = smoothstep(0.0042 * uP[5], 0.0, lw) * smoothstep(uR * 0.62, uR * 0.2, r) * up; L.base = mix(L.base, mix(c3, c4, f3(o, 260.0)), ck * 0.85); L.h -= ck * 0.004; L.occ = 1.0 - 0.45 * ck; } L.base = mix(L.base, c5, raw * 0.9); L.rough = mix(L.rough, 0.22, raw); L.coat = max(L.coat, raw * 0.8); if (iced > 0.5) { float sw = sin(length(q.xz) * 330.0 + a * 1.0 + 1.5 * f3(o, 60.0)) * 0.5 + 0.5; L.base = uCol[6] * (0.94 + 0.06 * sw); L.h = sw * 0.0009; L.rough = 0.42; L.coat = 0.3; L.wrap = 0.7; L.occ = 1.0; } }
  }
}`;

export const FOOD_FS = COMMON + LIGHTS + LOOKS + `
in vec3 vPos, vN, vO, vON; flat in int vTag; flat in vec4 vStain, vMisc;
uniform float uClip; uniform vec3 uFloorLit;
out vec4 frag;
// How far the key light has travelled through the food to get here.
float depthInside(vec3 p, float noise) {
  vec3 q = (uKeyMat * vec4(p, 1.0)).xyz * 0.5 + 0.5; float s = 0.0, texel = 1.0 / float(textureSize(uKeyDepth, 0).x);
  for (int i = 0; i < 5; i++) s += max(q.z - textureLod(uKeyDepth, q.xy + vogel(i, 5, noise * 6.28) * texel * 5.0, 0.0).r, 0.0);
  return s * 0.2 * 2.0 * uSceneR;
}
void main() {
  if (vPos.y < uClip) discard;
  uPx = max(length(dFdx(vO)), length(dFdy(vO)));
  vec3 V = normalize(uEye - vPos), G = normalize(vN), on = normalize(vON); float s1 = min(uSceneR, 1.0);
  bool leaf = vTag <= -10, cut = vTag >= 0; if (leaf && dot(G, V) < 0.0) { G = -G; }
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy);
  float dep = max(-textureLod(uSkin, ((vO - uFo) / uFh + 0.5) / uFn, 0.0).r, 0.0); Look L;
  if (leaf) {
    bool stalk = vTag < -11; float v = f3(vO, 260.0); L.base = uCol[stalk ? 7 : 6] * (0.68 + 0.6 * v); L.rough = 0.5; L.coat = 0.15; L.h = v * 0.0005; L.wrap = 0.3; L.thin = stalk ? 0.0 : 0.8; L.clear = 0.0; L.fuzz = 0.1; L.occ = 1.0;
  } else look(vO, on, cut ? dep : 0.0, cut, vMisc.y, L);
  // what it has been dipped in clings to it
  float wet = sat(vMisc.x), S = vStain.w; vec3 K = vStain.rgb;
  if (wet > 0.01) {
    vec3 k = K / max(S, 1e-4), Ri = 1.0 + k - sqrt(k * k + 2.0 * k); float film = wet * 0.28 * (0.55 + 0.9 * f3(vO, 130.0)); float cover = 1.0 - exp(-S * film * 2.0);
    if (L.clear < 0.5) L.base *= mix(vec3(1.0), exp(-K * film * 2.0) * 0.86, 1.0 - cover); L.base = mix(L.base, Ri, cover); L.clear *= 1.0 - cover; L.coat = mix(L.coat, 1.0, wet); L.rough = mix(L.rough, 0.2, wet * 0.75); L.h *= 1.0 - 0.6 * wet; L.fuzz *= 1.0 - wet;
  }
  // relief from the height the look came up with
  vec3 dx = dFdx(vPos), dy = dFdy(vPos), r1 = cross(dy, G), r2 = cross(G, dx); float det = dot(dx, r1); vec3 g = sign(det) * (clamp(dFdx(L.h), -0.002, 0.002) * r1 + clamp(dFdy(L.h), -0.002, 0.002) * r2); g *= min(1.0, 0.9 * abs(det) / max(length(g), 1e-12));
  vec3 n = normalize(abs(det) * G - g), R = reflect(-V, n); float nv = max(dot(n, V), 1e-3), a = max(L.rough * L.rough, 0.02);

  vec3 dif = vec3(0.0), spc = vec3(0.0), thru = vec3(0.0); const vec3 f0 = vec3(0.04); vec3 deep = pow(max(L.base, vec3(0.002)), vec3(0.6));
  float ng = dot(G, uKeyDir), nl = dot(n, uKeyDir), w = L.wrap, wl = sat((nl + w) / sq(1.0 + w)); vec3 key = uKeyCol * caustic(vPos);
  float vis = ng > -w ? keyShadow(vPos + G * (0.0035 + 0.006 * (1.0 - max(ng, 0.0))) * s1, G, noise) : 0.0;
  // red light carries on under the skin where the light turns away
  dif += key * vis * mix(vec3(max(nl, 0.0)), vec3(wl), vec3(0.55, 0.38, 0.3) + 0.3 * deep);
  if (ng > 0.0 && nl > 0.0) {
    vec3 E = key * vis * nl, H = normalize(uKeyDir + V); float nh = dot(n, H), vh = max(dot(V, H), 0.0), ka = max(a, uKeyTan * 0.35), ca = max(0.035, uKeyTan * 0.4);
    spc += E * PI * D_ggx(nh, ka) * V_smith(nv, nl, ka) * F_schlick(f0, vh); spc += E * PI * L.coat * D_ggx(nh, ca) * V_smith(nv, nl, ca) * F_schlick(f0, vh);
    if (L.fuzz > 0.0) spc += E * L.fuzz * 0.10 * PI * D_charlie(nh, 0.35) * V_neubelt(nv, nl) * (0.5 + 0.5 * L.base);
  }
  if (L.thin > 0.0) { float t = leaf ? 0.0008 : depthInside(vPos - G * 0.001, noise); thru = key * L.thin * exp(-t * (1.0 - 0.85 * deep) * 330.0) * (0.35 + 0.65 * sat(-nl)) * smoothstep(0.25, -0.15, ng) * (leaf ? keyShadow(vPos - G * 0.004 * s1, -G, noise) : 1.0) * 0.7; }
  float so = 0.0, sw = 1e-4;
  for (int i = 0; i < DOME; i++) {
    vec3 D = uDomeDir[i]; float gd = dot(G, D), p = sat((dot(n, D) + w * 0.6) / sq(1.0 + w * 0.6)), wR = pow(max(dot(R, D), 0.0), 4.0) + 0.01;
    float sh = gd > -0.35 ? domeShadow(i, vPos + G * (0.008 + 0.01 * (1.0 - abs(gd))) * s1, G, noise) : 0.0;
    dif += (uDomeCol[i].rgb * sh + uAvgIrr * (0.12 + 0.16 * deep) * (1.0 - sh) * uDomeCol[i].w) * p; so += wR * sh; sw += wR;
    if (L.thin > 0.0) thru += uDomeCol[i].rgb * sat(-gd) * L.thin * (leaf ? 0.3 : 0.10);
  }
  float occ = sat(so / sw * 1.05) * mix(L.occ, 1.0, 0.3); vec2 ab = envBRDF(L.rough, nv);
  spc += envSpec(R, L.rough) * occ * (f0 * ab.x + ab.y) * (L.rough > 0.8 ? 0.6 : 1.0);
  float fr = (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * L.coat; spc = spc * (1.0 - fr) + envSpec(R, 0.07 + 0.25 * L.rough) * occ * fr; dif *= 1.0 - fr;
  if (L.fuzz > 0.0) spc += uAvgIrr / PI * L.fuzz * pow(1.0 - nv, 3.0) * 0.55 * (0.4 + 0.6 * L.base) * occ;
  vec3 col = L.base * dif * L.occ / PI + deep * thru / PI;
  if (L.clear > 0.0) {      // ice and jelly: what is behind, bent and tinted by the way through
    vec3 T = refract(-V, n, 1.0 / 1.33), T2 = refract(-V, n, 1.0 / 1.36); float path = min(vMisc.w * 1.5, 0.05) * (0.5 + nv); vec3 tint = uStyle == S_JELLY ? pow(L.base, vec3(path / 0.018)) : pow(vec3(0.90, 0.95, 0.97), vec3(path / 0.02));
    vec3 below = uFloorLit * mix(0.55, 1.0, sat(so / sw)), back = mix(below, envSpec(normalize(vec3(T.x, abs(T.y), T.z)), 0.12), smoothstep(-0.25, 0.25, T.y)), edge = envSpec(reflect(T2, G), 0.1);
    vec3 glow = L.base * (thru + dif * 0.35) / PI; col = mix(col, tint * mix(back, edge, 0.22 + 0.5 * pow(1.0 - nv, 2.0)) + glow * (uStyle == S_JELLY ? 0.8 : 0.45), L.clear);
  }
  frag = vec4(col + spc, 1.0);
}`;
