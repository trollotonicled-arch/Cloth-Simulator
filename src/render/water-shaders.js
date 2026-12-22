// GLSL for liquids. Particles are splatted into a grid of signed distances (a 3D field laid out as slices in a 2D
// texture); camera rays and light rays are then marched through that field and refracted at every surface they cross.
import { COMMON, LIGHTS, ENV_FN, BACKDROP } from './shaders.js';
import { VESSEL, WALLS_FS as WALLS, KITCHEN_FS as KITCHEN, MIXTURE } from './glass-shaders.js';
// With MIX defined every drop carries its own colour, and vessels divide the space.

// ---------------------------------------------------------------- field ----
const GRID = `
uniform sampler2D uPart;
uniform vec3 uLo, uN;          // world corner, cells per axis
uniform float uCell, uCols;
uniform vec2 uAtlas;           // texture size
uniform vec4 uTankA, uTankB;   // inner corner, on | opposite corner (rim), wall thickness
uniform vec3 uIn0, uIn1; uniform float uInF;      // outermost cell centres inside the tank, lowest one above the floor
vec2 tileOf(float s) { return vec2(mod(s, uCols), floor(s / uCols)) * uN.xz; }
`;

// One quad per particle and slice it touches.
export const WALLS_FS = WALLS(GRID);
const IFMIX = (code) => `\n#ifdef MIX\n${code}\n#endif\n`;
export const SPLAT_VS = GRID + IFMIX(VESSEL + 'uniform sampler2D uKS; flat out vec4 vK; flat out float vSide;') + `
uniform int uK; uniform float uR, uBulk;
flat out vec3 vG; flat out vec2 vTile; flat out float vY; flat out vec3 vA;
void main() {
  int i = gl_InstanceID / uK; vec4 P = texelFetch(uPart, ivec2(i & 1023, i >> 10), 0);
  float w = mod(P.w, 16.0), crowd = floor(w), y; vG = (P.xyz - uLo) / uCell; y = ceil(vG.y - uR - 0.5) + float(gl_InstanceID % uK);
  vY = y + 0.5; vTile = tileOf(y); vA = vec3(uBulk * mix(0.86, 1.0, smoothstep(2.0, 7.0, crowd)), fract(w) / 0.99, crowd / 15.0);
  #ifdef MIX
  vK = texelFetch(uKS, ivec2(i & 1023, i >> 10), 0); vec3 wn; vSide = 0.0; if (uVes > 0) nearWall(P.xyz, 0.0, wn, vSide);
  #endif
  if (crowd < 1.5 || vY > vG.y + uR || y < 0.0 || y >= uN.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1), q = clamp(mix(floor(vG.xz - uR), ceil(vG.xz + uR), c), vec2(0.0), uN.xz);
  gl_Position = vec4((vTile + q) / uAtlas * 2.0 - 1.0, 0.0, 1.0);
}`;
export const SPLAT_FS = `
#ifdef MIX
uniform sampler2D uWalls; uniform int uVes; flat in vec4 vK; flat in float vSide; layout(location = 2) out vec4 k;
#endif
uniform float uR;
flat in vec3 vG; flat in vec2 vTile; flat in float vY; flat in vec3 vA;
layout(location = 0) out vec4 a; layout(location = 1) out vec4 b;
void main() {
  vec2 c = gl_FragCoord.xy - vTile; vec3 d = vG - vec3(c.x, vY, c.y); float q = 1.0 - dot(d, d) / (uR * uR);
  if (q <= 0.0) discard;
  float w = q * q * q; a = vec4(d, 1.0) * w; b = vec4(vA, 1.0) * w;
  #ifdef MIX
  if (uVes > 0 && abs(floor(texelFetch(uWalls, ivec2(gl_FragCoord.xy), 0).y) - vSide) > 0.5) discard;      // the wall is in between
  k = vK * w;
  #endif
}`;

// Distance to the weighted centre of the particles around a cell, minus their radius (Zhu and Bridson).
// Next to glass and floor all the particles lie on one side; dropping that pull lets the surface run up to the wall.
export const RESOLVE_FS = GRID + `
uniform sampler2D uA, uB; uniform float uFar, uR, uFloorY; layout(location = 0) out vec4 frag;
#ifdef MIX
uniform sampler2D uC, uWalls; uniform int uVes; layout(location = 1) out vec4 fragK;
#endif
float level(float d, float dist) { float k = clamp(dist / uR, 0.0, 1.0); return d > 0.0 ? d * k * k : d; }     // d points inward
void main() {
  vec4 a = texelFetch(uA, ivec2(gl_FragCoord.xy), 0);
  #ifdef MIX
  fragK = a.w < 1e-7 ? vec4(0.0) : texelFetch(uC, ivec2(gl_FragCoord.xy), 0) / a.w;
  #endif
  if (a.w < 1e-4) { frag = vec4(uFar, 0.0, 0.0, 1.0); return; }
  vec3 b = texelFetch(uB, ivec2(gl_FragCoord.xy), 0).xyz / a.w, m = a.xyz / a.w;
  vec2 t = floor(gl_FragCoord.xy / uN.xz), c = gl_FragCoord.xy - t * uN.xz; vec3 g = vec3(c.x, t.x + t.y * uCols + 0.5, c.y), lo = (uTankA.xyz - uLo) / uCell, hi = (uTankB.xyz - uLo) / uCell;
  float base = (uFloorY - uLo.y) / uCell;
  if (uTankA.w > 0.5 && all(greaterThan(g.xz, lo.xz)) && all(lessThan(g.xz, hi.xz))) {
    base = max(base, lo.y);
    if (g.y < hi.y) { m.x = level(m.x, g.x - lo.x); m.x = -level(-m.x, hi.x - g.x); m.z = level(m.z, g.z - lo.z); m.z = -level(-m.z, hi.z - g.z); }
  }
  m.y = level(m.y, g.y - base);
  #ifdef MIX
  if (uVes > 0) { vec4 wl = texelFetch(uWalls, ivec2(gl_FragCoord.xy), 0); vec3 wn = vec3(wl.z, sqrt(max(1.0 - dot(wl.zw, wl.zw), 0.0)) * (fract(wl.y) > 0.1 ? -1.0 : 1.0), wl.w); float c = dot(m, wn); if (wl.x < uR && c > 0.0) { float k = clamp(wl.x / uR, 0.0, 1.0); m += wn * c * (k * k - 1.0); } }
  #endif
  float f = length(m) - b.x;
  frag = vec4(min(mix(uFar, f, smoothstep(0.0, 0.02, a.w)), uFar), b.y, b.z, 1.0);
}`;

const SAMPLE = `
uniform sampler2D uField;
vec4 grid3(vec3 g) {
  g = clamp(g, vec3(0.5), uN - 0.5);
  float y = g.y - 0.5, s = floor(y);
  return mix(textureLod(uField, (tileOf(s) + g.xz) / uAtlas, 0.0), textureLod(uField, (tileOf(min(s + 1.0, uN.y - 1.0)) + g.xz) / uAtlas, 0.0), y - s);
}
// Keeps a grid position on this side of glass and floor. The field beyond them means nothing.
vec3 indoors(vec3 g) {
  vec3 p = g * uCell + uLo;
  if (uTankA.w > 0.5 && all(greaterThan(p.xz, uTankA.xz)) && all(lessThan(p.xz, uTankB.xz))) { if (p.y < uTankB.y) g.xz = clamp(g.xz, uIn0.xz, uIn1.xz); g.y = max(g.y, uIn0.y); }
  g.y = max(g.y, uInF); return g;
}`;

export const BLUR_FS = GRID + SAMPLE + `
uniform float uWide; out vec4 frag;
#ifdef MIX
uniform sampler2D uWalls; uniform int uVes;
#endif
void main() {
  vec4 c = texelFetch(uField, ivec2(gl_FragCoord.xy), 0);
  vec2 t = floor(gl_FragCoord.xy / uN.xz); float s = t.x + t.y * uCols;
  if (s >= uN.y || t.x >= uCols) { frag = c; return; }
  vec3 g = vec3(gl_FragCoord.x - t.x * uN.x, s + 0.5, gl_FragCoord.y - t.y * uN.z); vec4 m = vec4(0.0);
  // eight half-cell taps make a 1-2-1 filter along each axis
  bool in_ = uTankA.w > 0.5 && all(greaterThan(g, uIn0 - 0.01)) && all(lessThan(g, uIn1 + 0.01));
  vec3 wn = vec3(0.0); float wd = 1e3;
  #ifdef MIX
  if (uVes > 0) { vec4 wl = texelFetch(uWalls, ivec2(gl_FragCoord.xy), 0); wd = wl.x; wn = vec3(wl.z, sqrt(max(1.0 - dot(wl.zw, wl.zw), 0.0)) * (fract(wl.y) > 0.1 ? -1.0 : 1.0), wl.w); }
  #endif
  for (int i = 0; i < 8; i++) { vec3 q = g + (vec3(i & 1, (i >> 1) & 1, i >> 2) - 0.5) * uWide; if (wd < 3.0) q += wn * max(0.9 - wd - dot(q - g, wn), 0.0); if (in_) q = vec3(clamp(q.x, uIn0.x, uIn1.x), max(q.y, uIn0.y), clamp(q.z, uIn0.z, uIn1.z)); q.y = max(q.y, uInF); m += grid3(q); }
  m *= 0.125; frag = mix(c, m, smoothstep(0.4, 0.8, m.z)); frag.y = m.y;      // thin strands would be worn away
}`;

// Nearest and farthest water along each view ray, at low resolution: rays start next to the surface.
export const SPAN_VS = GRID + `
uniform mat4 uViewProj; uniform vec3 uEye, uRight, uUp; uniform float uRad, uPixel;
flat out vec3 vC; flat out float vR; out vec3 vW;
void main() {
  vec4 P = texelFetch(uPart, ivec2(gl_InstanceID & 1023, gl_InstanceID >> 10), 0);
  vC = P.xyz - uEye; float d = length(vC); vR = uRad + uPixel * d * 1.5;
  if (mod(P.w, 16.0) < 2.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 c = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * vR * 1.12;
  vW = vC + uRight * c.x + uUp * c.y; gl_Position = uViewProj * vec4(vW + uEye, 1.0); gl_Position.z = 0.0;
}`;
export const SPAN_FS = `
flat in vec3 vC; flat in float vR; in vec3 vW; out vec4 frag;
void main() {
  vec3 d = normalize(vW); float b = dot(vC, d), h = vR * vR - (dot(vC, vC) - b * b);
  if (h <= 0.0) discard;
  h = sqrt(h); frag = vec4(max(b - h, 0.0), -(b + h), 0.0, 0.0);
}`;

// Spray: every lone particle breaks up into a few round drops, drawn as exact spheres.
export const DROP_VS = GRID + `
uniform mat4 uViewProj; uniform vec3 uEye, uRight, uUp; uniform float uD, uPixel;
flat out vec3 vC; flat out float vR; out vec3 vW;
#ifdef MIX
uniform sampler2D uKS; flat out vec4 vK;
#endif
float h1(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  int i = gl_InstanceID / 4, k = gl_InstanceID % 4; vec4 P = texelFetch(uPart, ivec2(i & 1023, i >> 10), 0);
  float id = floor(P.w / 16.0) * 4.0 + float(k), s = k == 0 ? 0.27 : k == 1 ? 0.18 : k == 2 ? 0.12 : 0.08;
  vR = uD * s * (0.55 + 0.75 * h1(id + 0.7)); vec3 o = k == 0 ? vec3(0.0) : (vec3(h1(id + 1.3), h1(id + 5.1), h1(id + 9.7)) - 0.5) * uD * 2.4;
  vC = P.xyz + o; vC.y = max(vC.y, vR * 0.7); vC -= uEye;
  #ifdef MIX
  vK = texelFetch(uKS, ivec2(i & 1023, i >> 10), 0);
  #endif
  if (mod(P.w, 16.0) >= 2.0 || vR < uPixel * length(vC) * 0.6) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 c = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * vR * 1.12;
  vW = vC + uRight * c.x + uUp * c.y; gl_Position = uViewProj * vec4(vW + uEye, 1.0);
}`;
export const DROP_FS = `
uniform vec3 uRight, uUp; flat in vec3 vC; flat in float vR; in vec3 vW; layout(location = 0) out vec4 frag;
#ifdef MIX
flat in vec4 vK; layout(location = 1) out vec4 fragK;
#endif
void main() {
  vec3 d = normalize(vW); float b = dot(vC, d), h = vR * vR - (dot(vC, vC) - b * b);
  if (h <= 0.0) discard;
  float t = b - sqrt(h); vec3 n = (d * t - vC) / vR; frag = vec4(dot(n, uRight), dot(n, uUp), t, vR);
  #ifdef MIX
  fragK = vK;
  #endif
}`;

// --------------------------------------------------------------- tracing ----
const TRACE = GRID + SAMPLE + IFMIX(VESSEL + MIXTURE) + `
uniform float uD, uFloorY, uIor;
uniform vec3 uAbsorb;
// The field, continued flush to the glass and the floor.
vec2 phi(vec3 p) {
  if (uTankA.w > 0.5 && p.y < uTankB.y && p.y > uTankA.y) {
    vec2 o = max(uTankA.xz - p.xz, p.xz - uTankB.xz); float m = max(o.x, o.y); if (m > 0.0 && m < uTankB.w) return vec2(uCell, 0.0);
  }
  #ifdef MIX
  // the grid next to a wall belongs to both of its sides: read it a cell further in
  for (int k = 0; k < NV; k++) { if (k >= uVes) break; vec3 e = p - centreOf(k); float R = uVesD[k].w + uCell; if (dot(e, e) > R * R) continue; vec3 q = intoVessel(k, p); vec4 s = wallOf(k, q); float gap = uCell * 0.8 - s.x; if (gap > 0.0) p += wallNormal(k, q, s.zw) * gap; }
  #endif
  return grid3(indoors((p - uLo) / uCell)).xy * vec2(uCell, 1.0);
}
vec3 slope(vec3 p) {
  vec2 e = vec2(uCell * 0.8, 0.0);
  return normalize(vec3(phi(p + e.xyy).x - phi(p - e.xyy).x, phi(p + e.yxy).x - phi(p - e.yxy).x, phi(p + e.yyx).x - phi(p - e.yyx).x) + vec3(0.0, 1e-6, 0.0));
}
bool within(vec3 p) { return uTankA.w > 0.5 && all(greaterThan(p, uTankA.xyz)) && all(lessThan(p, uTankB.xyz)); }
// Where a ray meets the inside faces of the tank: entry distance and face, exit distance and face.
void tankSpan(vec3 o, vec3 d, vec3 lo, vec3 hi, out float t0, out vec3 n0, out float t1, out vec3 n1) {
  vec3 v = 1.0 / (d + vec3(equal(d, vec3(0.0))) * 1e-7), a = (lo - o) * v, b = (hi - o) * v, m = min(a, b), M = max(a, b);
  t0 = max(m.x, max(m.y, m.z)); t1 = min(M.x, min(M.y, M.z));
  n0 = -sign(d) * vec3(equal(m, vec3(t0))); n1 = sign(d) * vec3(equal(M, vec3(t1)));
  if (t1 <= t0) { t0 = 1e9; t1 = -1e9; }
}
float refine(vec3 o, vec3 d, float a, float b, float fa, float fb) {
  for (int i = 0; i < 4; i++) { float m = mix(a, b, clamp(fa / (fa - fb), 0.1, 0.9)), f = phi(o + d * m).x; if (f * fb > 0.0) { b = m; fb = f; } else { a = m; fa = f; } }
  return mix(a, b, clamp(fa / (fa - fb), 0.0, 1.0));
}
// Through air to the next water surface. skim: closest approach relative to distance, for soft silhouettes.
bool toWater(vec3 o, vec3 d, float t, float tmax, int steps, out float th, out vec3 n, out float skim) {
  float t0, t1; vec3 n0, n1; t0 = 1e9; n0 = vec3(0.0); skim = 1e9; th = tmax; n = vec3(0.0, 1.0, 0.0);
  if (uTankA.w > 0.5) tankSpan(o, d, uTankA.xyz, uTankB.xyz, t0, n0, t1, n1);
  float tp = t, fp = 1.0; bool face = false;
  for (int i = 0; i < steps; i++) {
    if (t >= tmax) return false;
    float f = phi(o + d * t).x;
    if (f < 0.0) {
      if (face && n0.y == 0.0) { th = t; n = n0; } else { th = i == 0 ? t : refine(o, d, tp, t, fp, f); n = slope(o + d * th); if (dot(n, d) > -0.02) n = normalize(n - d * (dot(n, d) + 0.02)); }
      return th < tmax;
    }
    skim = min(skim, f / max(t, 1e-3)); tp = t; fp = f; face = false;
    float s = t + max(f * 0.8, uCell * 0.3);
    if (t < t0 && s >= t0) { s = t0 + 2e-4; face = true; }
    t = s;
  }
  return false;
}
float fresnel(float c, float eta) {     // eta = n1 / n2, exact for unpolarised light
  float s2 = eta * eta * (1.0 - c * c); if (s2 >= 1.0) return 1.0;
  float ct = sqrt(1.0 - s2), a = (eta * c - ct) / (eta * c + ct), b = (eta * ct - c) / (eta * ct + c); return 0.5 * (a * a + b * b);
}
`;

// -------------------------------------------------------------- caustics ----
// First pass: what the water does to light on a regular grid of rays.
export const LIGHTPATH_FS = COMMON + TRACE + `
in vec2 vUv; layout(location = 0) out vec4 a; layout(location = 1) out vec4 b;
#ifdef MIX
layout(location = 2) out vec4 c;
#endif
uniform vec3 uKeyDir, uLx, uLy, uSceneC; uniform float uSceneR; uniform vec4 uRect; uniform vec2 uZ;   // light space: centre and half size, near and far
uniform sampler2D uKeyDepth;
float behind(vec3 p) { vec3 r = (p - uSceneC) / uSceneR; vec3 q = vec3(dot(r, uLx), dot(r, uLy), -dot(r, uKeyDir)) * 0.5 + 0.5; return q.z - textureLod(uKeyDepth, q.xy, 0.0).r; }
void main() {
  vec2 q = uRect.xy + (gl_FragCoord.xy - 0.5) / (float(GRIDN) - 1.0) * 2.0 * uRect.zw - uRect.zw;
  vec3 d = -uKeyDir, o = uSceneC + uSceneR * (q.x * uLx + q.y * uLy + uZ.x * d); float t, L = 0.0, sk, F = 0.0; vec3 n;
  a = vec4(o, 0.0); b = vec4(d, 0.0);
  #ifdef MIX
  c = vec4(1.0);
  #endif
  if (!toWater(o, d, 0.0, (uZ.y - uZ.x) * uSceneR, 160, t, n, sk)) return;
  vec3 p = o + d * t; if (behind(p) > 0.004) return;        // already in shadow
  F = fresnel(-dot(d, n), 1.0 / uIor); d = refract(d, n, 1.0 / uIor);
  float s = uCell * 1.3; bool wet = true;
  for (int k = 0; k < 3 && wet; k++) {
    float w0, w1 = 1e9; vec3 m0, m1 = vec3(0.0); if (within(p + d * 1e-3)) tankSpan(p, d, uTankA.xyz, uTankB.xyz, w0, m0, w1, m1);
    float u = s * 0.6, up = 0.0, f = 0.0; vec3 m = vec3(0.0);
    for (int i = 0; i < 90; i++) {
      if (u >= w1) { u = w1; m = m1.y > 0.5 ? vec3(0.0) : m1; break; }
      vec3 x = p + d * u; if (x.y < uFloorY || behind(x) > 0.001) { wet = false; break; }
      f = phi(x).x; if (f > 0.0) { u = refine(p, d, up, u, -1e-4, f); m = -slope(p + d * u); break; }
      up = u; u += s;
      #ifdef MIX
      vec4 mx = mixAt(x); c.rgb *= exp(-(mx.rgb + mx.w * 0.6) * 1000.0 * s);
      #endif
    }
    L += u; if (!wet) break;                                // lands under water: keep the straight path from here
    p += d * u; if (m == vec3(0.0) || m.y < -0.9) break;
    vec3 r = refract(d, -m * sign(dot(m, d)), uIor);
    if (r == vec3(0.0)) { d = reflect(d, m); p += d * 1e-3; } else { d = r; wet = false; p += d * 1e-3; }
    a = vec4(p, 1.0); b = vec4(d, L); if (!wet) { a.w = 1.0 - F; return; }
  }
  if (b.w == 0.0) { a = vec4(o + -uKeyDir * t, 1.0 - F); b = vec4(refract(-uKeyDir, n, 1.0 / uIor), L); } else a.w = 1.0 - F;
}`;

// Second pass: land every ray on the receiver below. Brightness is the ratio of areas before and after.
export const CAUSTIC_VS = `
uniform sampler2D uA, uB, uKeyDepth; uniform vec3 uKeyDir, uLx, uLy, uSceneC; uniform float uSceneR, uFloorY; uniform vec4 uRect, uOut;
out vec2 vOld; out vec2 vWet; flat out int vSign;
#ifdef MIX
uniform sampler2D uC; out vec3 vT;
#endif
vec3 light(vec3 p) { vec3 r = (p - uSceneC) / uSceneR; return vec3(dot(r, uLx), dot(r, uLy), -dot(r, uKeyDir)); }
void main() {
  ivec2 g = ivec2(gl_VertexID % GRIDN, gl_VertexID / GRIDN); vec4 a = texelFetch(uA, g, 0), b = texelFetch(uB, g, 0);
  vOld = uRect.xy + (vec2(g) / float(GRIDN - 1) * 2.0 - 1.0) * uRect.zw; vWet = vec2(a.w, b.w); vSign = gl_InstanceID;
  #ifdef MIX
  vT = texelFetch(uC, g, 0).rgb;
  #endif
  vec2 to = vOld;
  if (gl_InstanceID == 0 && a.w > 0.0) {
    float t = 0.0, tf = b.y < -1e-3 ? max((uFloorY - a.y) / b.y, 0.0) : 6.0;
    vec3 q = light(a.xyz), v = light(a.xyz + b.xyz) - q;
    for (int i = 0; i < 5; i++) { vec3 x = q + v * t; float z = textureLod(uKeyDepth, x.xy * 0.5 + 0.5, 0.0).r * 2.0 - 1.0; t = clamp((z - q.z) / max(v.z, 0.05), 0.0, tf); }
    to = q.xy + v.xy * t;
  }
  gl_Position = vec4((to - uOut.xy) / uOut.zw, 0.0, 1.0);
}`;
export const CAUSTIC_FS = `
in vec2 vOld; in vec2 vWet; flat in int vSign;
#ifdef MIX
in vec3 vT;
#endif
 uniform vec4 uOut; uniform vec3 uAbsorb; uniform float uMapSize; out vec4 frag;
void main() {
  vec2 px = 2.0 * uOut.zw / uMapSize, dx = dFdx(vOld) / px, dy = dFdy(vOld) / px;
  if (vWet.x < 0.4) discard;
  if (vSign == 1) { frag = vec4(-1.0); return; }
  #ifdef MIX
  vec3 T = vT;
  #else
  vec3 T = exp(-uAbsorb * vWet.y);
  #endif
  frag = vec4(min(abs(dx.x * dy.y - dx.y * dy.x), 14.0) * vWet.x * T, 1.0);
}`;

// --------------------------------------------------------------- picture ----
export const WATER_FS = COMMON + LIGHTS + ENV_FN + BACKDROP + TRACE + `
in vec2 vUv; out vec4 frag;
uniform sampler2D uScene, uSceneZ, uSpan, uDrops;
uniform mat4 uViewProj, uInvViewProj; uniform vec2 uRes; uniform vec3 uRight, uUp, uFloorLit;
uniform vec3 uScatter, uFoamCol; uniform float uMurk, uFoam, uPixel, uGlass, uWet, uFade, uNear, uFar;
uniform vec3 uHi;
uniform sampler2D uVeilA, uVeilB; uniform float uVeil;      // see-through cloth: normal and distance of the nearest and the farthest layer

float viewZ(float z) { return 2.0 * uNear * uFar / (uFar + uNear - (z * 2.0 - 1.0) * (uFar - uNear)); }
vec3 toScreen(vec3 p) { vec4 q = uViewProj * vec4(p, 1.0); return vec3(q.xy / q.w * 0.5 + 0.5, q.w); }
bool onScreen(vec3 q) { return q.z > 0.02 && all(greaterThan(q.xy, vec2(0.002))) && all(lessThan(q.xy, vec2(0.998))); }
float sceneZ(vec2 uv) { return viewZ(texelFetch(uSceneZ, ivec2(uv * uRes), 0).r); }
#ifdef MIRROR
// The mirror image holds objects only (alpha = coverage) and never the floor itself.
vec3 sceneCol(vec2 uv) { vec4 c = textureLod(uScene, uv, 0.0); return min(c.rgb + (1.0 - c.a) * uFloorLit, vec3(40.0)); }
vec3 floorCol(vec3 q) { return uFloorLit; }
#else
vec3 sceneCol(vec2 uv) { return min(textureLod(uScene, uv, 0.0).rgb, vec3(40.0)); }
vec3 floorCol(vec3 q) { return onScreen(q) ? sceneCol(q.xy) : uFloorLit; }
#endif

// Water that rests against see-through cloth takes the smooth shape of the cloth, not that of its own particles.
bool onVeil(vec3 p, inout vec3 n) {
  vec3 q = toScreen(p); if (uVeil < 0.5 || !onScreen(q)) return false;
  ivec2 c = ivec2(q.xy * uRes); vec4 a = texelFetch(uVeilA, c, 0), b = texelFetch(uVeilB, c, 0); float l = length(p - uEye), near = uD * 1.7;
  if (b.w > 0.0 && abs(b.w - l) < abs(a.w - l)) a = b;
  if (a.w <= 0.0 || abs(a.w - l) > near || abs(dot(a.xyz, n)) < 0.35) return false;
  n = dot(a.xyz, n) < 0.0 ? -a.xyz : a.xyz; return true;
}

vec3 sky(vec3 d, bool mirror) { return mirror ? envSpec(d, 0.0) : min(backdrop(d), vec3(40.0)); }
// What a ray sees after it has left the water: the rendered picture where it can answer, the set around it otherwise.
vec3 look(vec3 o, vec3 d, bool mirror, float jitter) {
  float tf = d.y < -1e-3 ? (uFloorY - o.y) / d.y : 1e9, t = 0.012, tp = 0.0, s = 0.02;
  for (int i = 0; i < LOOK; i++) {
    float u = t + s * jitter * 0.5; if (u > min(tf, 4.0)) break;
    vec3 q = toScreen(o + d * u); if (!onScreen(q)) break;
    float dz = q.z - sceneZ(q.xy);
    if (dz > 0.002 && dz < s * 1.6 + 0.02) {
      float a = tp, b = u; for (int k = 0; k < 4; k++) { float m = (a + b) * 0.5; vec3 r = toScreen(o + d * m); if (r.z > sceneZ(r.xy) + 0.002) b = m; else a = m; }
      return sceneCol(toScreen(o + d * b).xy);
    }
    tp = u; t += s; s *= 1.32;
  }
  if (tf < 40.0 && uFloorY > -1.0) {
    vec3 p = o + d * tf, q = toScreen(p); vec3 c = mix(uFloorLit, backdrop(d), smoothstep(uFade * 0.35, uFade, length(p.xz)));
    if (onScreen(q) && abs(sceneZ(q.xy) - q.z) < 0.02 + q.z * 0.02) { vec2 e = min(q.xy, 1.0 - q.xy); return mix(c, sceneCol(q.xy), smoothstep(0.0, 0.05, min(e.x, e.y))); }
    return c;
  }
  return sky(d, mirror);
}
vec3 glint(vec3 p, vec3 n, vec3 V, float f0, float noise) {
  float nl = dot(n, uKeyDir); if (nl <= 0.0) return vec3(0.0);
  vec3 H = normalize(uKeyDir + V); float a = clamp(uKeyTan * 0.45, 0.012, 0.3), vh = max(dot(V, H), 0.0);
  return uKeyCol * nl * PI * D_ggx(max(dot(n, H), 0.0), a) * V_smith(max(dot(n, V), 0.02), nl, a) * (f0 + (1.0 - f0) * pow(1.0 - vh, 5.0)) * keyShadow(p + n * 0.004, n, noise);
}
vec3 irradiance(vec3 p, vec3 n, float wrap, float noise) {
  vec3 e = uKeyCol * sat((dot(n, uKeyDir) + wrap) / sq(1.0 + wrap)) * keyShadow(p + n * 0.006, n, noise);
  for (int i = 0; i < DOME; i++) { float g = sat((dot(n, uDomeDir[i]) + wrap) / sq(1.0 + wrap)); if (g > 0.0) e += uDomeCol[i].rgb * g * domeShadow(i, p + n * 0.012, n, noise); }
  return e;
}
bool sceneNear(vec3 p, vec3 d, float reach, out vec3 c) {
  for (int i = 1; i <= 3; i++) { vec3 q = toScreen(p + d * reach * float(i) / 3.0); if (!onScreen(q)) return false; float dz = q.z - sceneZ(q.xy); if (dz > 0.0 && dz < reach * 2.0) { c = sceneCol(q.xy); return true; } }
  return false;
}
// Inside the water until something happens. The first skip metres count as water, dents between the particles included.
// 0 surface, 1 glass, 2 an object, 3 ran out
#ifdef MIX
vec3 gT, gGlow;      // light left after the last way through the water, and what the mixture gave back on it
#endif
int inside(vec3 o, vec3 d, float jitter, float skip, out float t, out vec3 n, out vec3 c, out float froth) {
  float w0, w1 = 1e9; vec3 m0, m1; n = vec3(0.0); c = vec3(0.0); froth = 0.0;
  if (within(o + d * 1e-3)) tankSpan(o, d, uTankA.xyz, uTankB.xyz, w0, m0, w1, m1);
  float s = uCell * STEP, tp = 0.0; t = s * (0.35 + 0.65 * jitter);
  #ifdef MIX
  gT = vec3(1.0); gGlow = vec3(0.0); float tm = 0.0;
  #endif
  for (int i = 0; i < DEEP; i++) {
    bool wall = t >= w1; if (wall) t = w1 - 2e-4;
    vec3 p = o + d * t; bool low = p.y < uFloorY; if (low) { t = (uFloorY - o.y) / d.y; p = o + d * t; }
    #ifdef MIX
    vec4 mx = mixAt(p); vec3 mk = exp(-(mx.rgb + mx.w) * 1000.0 * max(t - tm, 0.0)); gGlow += gT * thick(mx) * (1.0 - mk); gT *= mk; tm = t;
    #endif
    vec3 q = toScreen(p);
    if (onScreen(q)) {
      float dz = q.z - sceneZ(q.xy);
      if (dz > 0.0 && dz < s * 2.5 + 0.02) {
        float a = tp, b = t; for (int k = 0; k < 4; k++) { float m = (a + b) * 0.5; vec3 r = toScreen(o + d * m); if (r.z > sceneZ(r.xy)) b = m; else a = m; }
        t = b; c = sceneCol(toScreen(o + d * b).xy); return 2;
      }
    }
    if (low) { c = floorCol(q); return 2; }
    if (wall) { n = m1; if (n.y < -0.5) { c = floorCol(q); return 2; } if (n.y > 0.5) n = vec3(0.0); else return 1; w1 = 1e9; }
    vec2 f = phi(p); froth += f.y * s;
    if (f.x > 0.0 && t > skip) { t = refine(o, d, tp, t, -1e-4, f.x); n = slope(o + d * t); return 0; }
    tp = t; t += s;
  }
  return 3;
}
// Edge glow of cut glass: pale green, brightest where light enters the pane end on.
const vec3 GLASS = vec3(0.70, 0.90, 0.83);

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy); vec2 uv = gl_FragCoord.xy / uRes;
  vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0); vec3 o = uEye, d = normalize(far.xyz / far.w - o);
  float z = texelFetch(uSceneZ, px, 0).r; vec4 sp = uInvViewProj * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0); float ts = z >= 0.99998 ? 1e3 : length(sp.xyz / sp.w - o);
  vec4 back = texelFetch(uScene, px, 0); vec3 bg = back.rgb, acc = vec3(0.0), T = vec3(1.0); float hit = -1.0, t00 = 0.0;
  #ifdef MIRROR
  // the mirrored eye sits below the floor: nothing counts before the ray has come up through it
  if (d.y < 1e-4) discard;
  t00 = max((uFloorY - o.y) / d.y, 0.0) + 1e-4;
  #endif
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy), jit = uPhoto == 1 ? noise : 0.5;
  bool any_ = false;

  // ---- the near pane, the rim and the far pane of the tank
  float p1 = 1e9; vec3 e1 = vec3(0.0);
  if (uGlass > 0.5) {
    float wall = uTankB.w, t0, t1; vec3 n0, n1, lo = uTankA.xyz - vec3(wall, 0.0, wall), hi = uTankB.xyz + vec3(wall, 0.0, wall);
    tankSpan(o, d, lo, hi, t0, n0, t1, n1);
    if (t0 < 1e8 && t0 > t00 && t0 < ts - 0.0005 && n0.y > -0.5) {
      any_ = true; vec3 p = o + d * t0; float w = uPixel * t0;
      if (n0.y > 0.5) {
        // looking down on the rim: polished edges of the four panes
        vec2 in2 = min(p.xz - lo.xz, hi.xz - p.xz); float m = min(in2.x, in2.y), k = 1.0 - smoothstep(wall - w, wall + w, m);
        if (k > 0.0) { float F = 0.05 + 0.95 * pow(1.0 - max(-d.y, 0.0), 5.0); vec3 c = GLASS * (uAvgIrr / PI * 0.55 + sceneCol(uv) * 0.25) + F * envSpec(reflect(d, n0), 0.1) + glint(p, n0, -d, 0.05, noise); acc += T * c * k; T *= 1.0 - k; }
      } else {
        float c = max(-dot(d, n0), 0.0), F = fresnel(c, 1.0 / 1.5); F = 2.0 * F / (1.0 + F);
        acc += T * F * look(p + n0 * 0.002, reflect(d, n0), true, 0.5) + T * glint(p, n0, -d, 0.04, noise); T *= (1.0 - F) * mix(vec3(0.90, 0.97, 0.94), vec3(0.985, 0.995, 0.99), sqrt(c));
        vec2 e = abs(n0.x) > 0.5 ? vec2(min(p.z - lo.z, hi.z - p.z), hi.y - p.y) : vec2(min(p.x - lo.x, hi.x - p.x), hi.y - p.y);
        float k = 1.0 - smoothstep(wall * 0.55 - w, wall * 0.55 + w, e.x), top = 1.0 - smoothstep(0.0022 - w, 0.0022 + w, e.y);
        vec3 edge = GLASS * (uAvgIrr / PI * 0.5 + bg * 0.3) + 0.06 * envSpec(reflect(d, normalize(n0 + vec3(0.0, 0.5, 0.0))), 0.2);
        k = max(k * 0.62, top * 0.8); acc += T * edge * k; T *= 1.0 - k;
      }
    }
    float u0; vec3 m0; tankSpan(o, d, uTankA.xyz, uTankB.xyz, u0, m0, p1, e1); if (p1 < 0.0 || abs(e1.y) > 0.5 || u0 > 1e8) p1 = 1e9;
  }

  // ---- first water surface
  float th = 1e9, skim = 1e9; vec3 n = vec3(0.0); bool wet = false;
  if (uWet > 0.5) {
    ivec2 sz = textureSize(uSpan, 0); vec2 g = uv * vec2(sz) - 0.5; ivec2 g0 = ivec2(floor(g)); vec2 r = vec2(1e4, 0.0);
    for (int i = 0; i < 4; i++) { vec2 v = texelFetch(uSpan, clamp(g0 + ivec2(i & 1, i >> 1), ivec2(0), sz - 1), 0).rg; r = vec2(min(r.x, v.x), min(r.y, v.y)); }
    if (r.y < 0.0) wet = toWater(o, d, max(r.x, t00), min(-r.y, ts), MARCH, th, n, skim);
  }
  vec4 drop = texelFetch(uDrops, px, 0); bool bead = drop.z > t00 && drop.z < ts + drop.w * 0.6 && (!wet || drop.z < th);
  float edge = !wet && !bead && skim < uPixel ? 1.0 - skim / uPixel : 0.0;        // coverage of a silhouette that grazes the pixel

  if (bead) {
    // two refractions through a perfect sphere: every drop holds the scene upside down
    vec3 side = cross(uUp, uRight); n = normalize(uRight * drop.x + uUp * drop.y + -side * -sqrt(max(1.0 - dot(drop.xy, drop.xy), 0.0)));
    if (dot(n, d) > 0.0) n = normalize(n - 2.0 * dot(n, d) * d);
    vec3 p = o + d * drop.z; float F = fresnel(sat(-dot(d, n)), 1.0 / uIor); vec3 r = refract(d, n, 1.0 / uIor); float ch = -2.0 * dot(r, n) * drop.w;
    vec3 q = p + r * ch, m = normalize(q - (p - n * drop.w)), x = refract(r, -m, uIor);
    acc += T * F * look(p, reflect(d, n), true, 0.5) + T * glint(p, n, -d, 0.02, noise);
    vec3 lit = uScatter * irradiance(p, n, 0.4, noise) / PI, cl = vec3(1.0 - exp(-uMurk * ch * 3.0));
    acc += T * (1.0 - F) * mix(exp(-uAbsorb * ch) * look(q, x, false, 0.5), lit, cl); T = vec3(0.0); hit = drop.z; any_ = true;
  }
  else if (wet || edge > 0.0) {
    any_ = true;
    if (!wet) { th = min(ts, 1e3); }
    else {
      hit = th; vec3 p = o + d * th; float F = fresnel(sat(-dot(d, n)), 1.0 / uIor); bool pane = abs(th - p1) > 1e-6 && n.y == 0.0 && (abs(n.x) == 1.0 || abs(n.z) == 1.0) && within(p + d * 1e-3);
      bool veil = !pane && onVeil(p, n);
      if (veil) { pane = true; if (dot(n, d) > -0.05) n = normalize(n - d * (dot(n, d) + 0.05)); }
      float foam = phi(p - n * uD * 0.3).y;
      if (pane) F = 0.0;                                       // glass against water hardly reflects
      vec3 refl = F > 0.0 ? look(p + n * 0.003, reflect(d, n), true, jit) : vec3(0.0);
      vec3 col = F * refl + (pane ? vec3(0.0) : glint(p, n, -d, 0.02, noise)), X = vec3(1.0 - F);
      #ifdef MIX
      bool need = true;
      #else
      bool need = uMurk > 0.0 || foam > 0.02;
      #endif
      vec3 E = need ? irradiance(p, n, 0.35, noise) / PI : uAvgIrr / PI;
      vec3 r = refract(d, n, 1.0 / uIor), q = p; float froth = 0.0; bool done = false;
      for (int k = 0; k < BOUNCES && !done; k++) {
        float t, fr; vec3 m, c; int what = inside(q, r, jit, k == 0 && veil ? uD * 2.2 : 0.0, t, m, c, fr); froth += fr;
        #ifdef MIX
        col += X * gGlow * E; X *= gT;
        #else
        vec3 A = exp(-(uAbsorb + uMurk) * t); col += X * uScatter * E * (1.0 - exp(-uMurk * t)); X *= A;
        #endif
        q += r * t;
        if (what == 2) { col += X * c; done = true; break; }
        if (what == 3) { col += X * uFloorLit; done = true; break; }
        if (what == 0 && sceneNear(q, r, uD * 1.4, c)) { col += X * c; done = true; break; }   // water lying on something: no air in between
        bool out_ = what == 0 && onVeil(q, m); if (out_ && dot(m, r) < 0.02) m = normalize(m + r * (0.02 - dot(m, r)));
        vec3 x = refract(r, -m, uIor); float F2 = x == vec3(0.0) ? 1.0 : fresnel(sat(dot(r, m)), uIor);
        if (F2 >= 0.999) { r = reflect(r, m); q += r * 1e-3; continue; }
        if (F2 > 0.03) { vec3 b = reflect(r, m); col += X * F2 * mix(uFloorLit, envSpec(b, 0.1), sat(b.y * 2.0 + 0.5)) * 0.8; }
        X *= 1.0 - F2; q += x * 2e-3;
        // out in the air again: another sheet of water may follow
        float t2, sk; vec3 n2; vec3 v = 1.0 / (x + vec3(equal(x, vec3(0.0))) * 1e-7), M = max((uLo - q) * v, (uHi - q) * v); float lim = min(M.x, min(M.y, M.z));
        if (what == 0 && !out_ && k + 1 < BOUNCES && lim > 0.0 && toWater(q, x, uCell * 0.8, lim, 28, t2, n2, sk)) {
          vec3 s = toScreen(q + x * t2);
          if (!onScreen(s) || s.z < sceneZ(s.xy) + 0.01) { q += x * t2; float F3 = fresnel(sat(-dot(x, n2)), 1.0 / uIor); col += X * F3 * envSpec(reflect(x, n2), 0.05); X *= 1.0 - F3; r = refract(x, n2, 1.0 / uIor); continue; }
        }
        col += X * look(q, x, false, jit); done = true;
      }
      if (!done) col += X * mix(uFloorLit, envSpec(r, 0.2), sat(r.y * 2.0 + 0.5)) * 0.85;
      if (uFoam > 0.0) {
        float g = vnoise(p * 210.0) * 0.6 + vnoise(p * 90.0) * 0.4, f = sat((foam * 1.5 + froth * 9.0) * uFoam), k = smoothstep(1.0 - f, 1.35 - f, g + 0.18) * sat(f * 3.0);
        if (k > 0.0) { if (!need) E = irradiance(p, n, 0.35, noise) / PI; col = mix(col, uFoamCol * E * (0.75 + 0.35 * g), k * 0.92); }
      }
      acc += T * col; T = vec3(0.0);
    }
    if (edge > 0.0) { vec3 c = envSpec(reflect(d, normalize(cross(cross(d, vec3(0.0, 1.0, 0.0)), d))), 0.15); acc += T * mix(vec3(0.0), c, 0.35 * edge); T *= 1.0 - 0.35 * edge; }
  }
  if (!any_) discard;
  if (T.g > 0.0) {
    if (p1 < ts) { float F = fresnel(sat(dot(d, e1)), 1.0 / 1.5); F = 2.0 * F / (1.0 + F); acc += T * F * envSpec(reflect(d, -e1), 0.03) * 0.8; T *= (1.0 - F) * vec3(0.975, 0.992, 0.985); }
    acc += T * bg;
  }
  #ifdef MIRROR
  frag = vec4(min(acc, vec3(40.0)), 1.0 - T.g * (1.0 - back.a));      // premultiplied, like the clear parts around it
  #else
  frag = vec4(min(acc, vec3(40.0)), 1.0);
  #endif
  if (hit > 0.0) { vec4 c = uViewProj * vec4(o + d * hit, 1.0); gl_FragDepth = clamp(c.z / c.w * 0.5 + 0.5, 0.0, 1.0); } else gl_FragDepth = z;
}`;

export const KITCHEN_FS = KITCHEN(TRACE);
export { BLOB_VS, BLOB_FS } from './glass-shaders.js';
