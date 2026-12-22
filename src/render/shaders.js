// GLSL for the scene passes. Everything is linear HDR; tone mapping happens in post.js.

export const COMMON = `
#define PI 3.14159265359
float sat(float x) { return clamp(x, 0.0, 1.0); }
vec2 sat2(vec2 x) { return clamp(x, 0.0, 1.0); }
float sq(float x) { return x * x; }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec2 hash22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;

// ------------------------------------------------------------------ lights --
// A key light with contact-hardening shadows plus DOME directional lights that together
// integrate the environment. Each dome light owns a tile in a shadow atlas, so ambient
// light is properly occluded by folds and shines through thin fabric.
export const LIGHTS = `
uniform vec3 uEye;
uniform vec3 uKeyDir, uKeyCol;
uniform float uKeyTan;                  // tangent of the angular radius
uniform mat4 uKeyMat;
uniform float uSceneR;
uniform vec3 uSceneC;
uniform sampler2DShadow uKeyShadow;
uniform sampler2D uKeyDepth;
uniform sampler2DShadow uDomeShadow;
uniform sampler2D uDomeDepth;
uniform float uDomeTan[DOME];           // angular radius each light stands in for
uniform vec3 uDomeDir[DOME];
uniform vec3 uDomeX[DOME];
uniform vec3 uDomeY[DOME];
uniform vec4 uDomeCol[DOME];            // radiance / pdf / N, solid angle weight
uniform float uDomeTiles, uDomeTexel;
uniform samplerCube uEnv;
uniform float uEnvLods;
uniform vec3 uAvgIrr;                   // mean irradiance, for interreflection
uniform float uSeed;
uniform int uPhoto;

uniform sampler2D uCaustic;             // change of the key light by water, zero where it is undisturbed
uniform vec4 uCauRect;                  // in light space: centre, one over half size
uniform float uCauOn, uCauLod, uCauSoft;

vec2 vogel(int i, int n, float phi) {
  float r = sqrt((float(i) + 0.5) / float(n)), a = float(i) * 2.39996323 + phi;
  return vec2(cos(a), sin(a)) * r;
}

vec3 caustic(vec3 p) {
  if (uCauOn <= 0.0) return vec3(1.0);
  vec2 a = ((uKeyMat * vec4(p, 1.0)).xy - uCauRect.xy) * uCauRect.zw, e = abs(a);
  if (max(e.x, e.y) > 0.99) return vec3(1.0);
  vec3 s = vec3(0.0); a = a * 0.5 + 0.5;
  for (int i = 0; i < 4; i++) s += textureLod(uCaustic, a + (vec2(i & 1, i >> 1) - 0.5) * uCauSoft, uCauLod).rgb;
  return max(1.0 + s * 0.25 * uCauOn * smoothstep(0.99, 0.9, max(e.x, e.y)), 0.0);
}

// Depth change across the receiver's own plane, so that wide filters never shadow the surface they sit on.
vec2 planeSlope(vec3 k) { vec2 g = k.xy / (k.z + (k.z < 0.0 ? -0.05 : 0.05)); float l = length(g); return l > 3.0 ? g * (3.0 / l) : g; }

float keyShadow(vec3 p, vec3 n, float noise) {
  vec3 q = (uKeyMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  if (any(lessThan(q.xy, vec2(0.0))) || any(greaterThan(q.xy, vec2(1.0)))) return 1.0;      // depth may run past the map: distant ground still receives
  vec3 kn = (uKeyMat * vec4(n * uSceneR, 0.0)).xyz; vec2 g = planeSlope(vec3(kn.xy, -kn.z));
  float phi = noise * 2.0 * PI;
  float texel = 1.0 / float(textureSize(uKeyDepth, 0).x);
  if (uPhoto == 1) {
    // the light itself is jittered between accumulated frames
    float s = 0.0;
    for (int i = 0; i < 4; i++) s += texture(uKeyShadow, vec3(q.xy + vogel(i, 4, phi) * texel * 0.9, min(q.z - 0.0006, 0.9999)));
    return s * 0.25;
  }
  float search = clamp(uKeyTan * 0.35, 3.0 * texel, 0.035), zb = 0.0, nb = 0.0;
  for (int i = 0; i < KEY_BLOCK; i++) {
    vec2 o = vogel(i, KEY_BLOCK, phi) * search;
    float z = texture(uKeyDepth, q.xy + o).r - dot(g, o);
    if (z + dot(g, o) < min(q.z - 0.0008 - search * 0.02 + dot(g, o), 0.9999)) { zb += z; nb += 1.0; }
  }
  if (nb < 0.5) return 1.0;
  zb /= nb;
  // depth spans 2R and width spans 2R, so the ratio carries over directly
  float pen = clamp((q.z - zb) * uKeyTan, 1.1 * texel, 0.06), s = 0.0;
  for (int i = 0; i < KEY_PCF; i++) {
    vec2 o = vogel(i, KEY_PCF, phi) * pen;
    s += texture(uKeyShadow, vec3(q.xy + o, min(q.z + dot(g, o) - 0.0006 - pen * 0.03, 0.9999)));
  }
  return s / float(KEY_PCF);
}

float domeShadow(int i, vec3 p, vec3 n, float noise) {
  vec3 r = (p - uSceneC) / uSceneR;
  vec3 q = vec3(dot(r, uDomeX[i]), dot(r, uDomeY[i]), -dot(r, uDomeDir[i])) * 0.5 + 0.5;
  if (any(lessThan(q.xy, vec2(0.004))) || any(greaterThan(q.xy, vec2(0.996)))) return 1.0;
  vec2 g = planeSlope(vec3(dot(n, uDomeX[i]), dot(n, uDomeY[i]), dot(n, uDomeDir[i])));
  vec2 tile = vec2(mod(float(i), uDomeTiles), floor(float(i) / uDomeTiles));
  float s = 0.0, phi = noise * 6.2832 + float(i) * 2.4, pen = uDomeTexel * 1.2;
  if (uPhoto == 0) {
    // every light stands in for a patch of sky: widen its penumbra with blocker distance
    float zb = 0.0, nb = 0.0, wide = min(uDomeTan[i] * 0.10, 0.07);
    for (int k = 0; k < 3; k++) {
      vec2 o = clamp(q.xy + vogel(k, 3, phi) * wide, 0.004, 0.996);
      float z = texture(uDomeDepth, (tile + o) / uDomeTiles).r - dot(g, o - q.xy);
      if (z + dot(g, o - q.xy) < min(q.z - 0.004 + dot(g, o - q.xy), 0.9999)) { zb += z; nb += 1.0; }
    }
    pen = nb > 0.0 ? clamp((q.z - zb / nb) * uDomeTan[i], uDomeTexel * 2.0, 0.09) : uDomeTexel * 2.6;
  }
  for (int k = 0; k < DOME_PCF; k++) {
    vec2 o = clamp(q.xy + vogel(k, DOME_PCF, phi) * pen, 0.004, 0.996);
    s += texture(uDomeShadow, vec3((tile + o) / uDomeTiles, min(q.z + dot(g, o - q.xy) - 0.0025 - pen * 0.06, 0.9999)));
  }
  return s / float(DOME_PCF);
}

float D_ggx(float nh, float a) { float a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d + 1e-7); }
float V_smith(float nv, float nl, float a) { float a2 = a * a; return 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2) + 1e-5); }
vec3 F_schlick(vec3 f0, float vh) { float f = pow(1.0 - vh, 5.0); return f0 + (1.0 - f0) * f; }
float D_aniso(float th, float bh, float nh, float ax, float ay) {
  float a2 = ax * ay; vec3 v = vec3(ay * th, ax * bh, a2 * nh); float v2 = dot(v, v), w = a2 / v2;
  return a2 * w * w / PI;
}
float V_aniso(float ax, float ay, float tv, float bv, float tl, float bl, float nv, float nl) {
  return 0.5 / (nl * length(vec3(ax * tv, ay * bv, nv)) + nv * length(vec3(ax * tl, ay * bl, nl)) + 1e-5);
}
float D_charlie(float nh, float r) { float ia = 1.0 / r, s2 = max(1.0 - nh * nh, 0.0078); return (2.0 + ia) * pow(s2, ia * 0.5) / (2.0 * PI); }
float V_neubelt(float nv, float nl) { return 1.0 / (4.0 * (nl + nv - nl * nv) + 1e-4); }
vec2 envBRDF(float r, float nv) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022), c1 = vec4(1.0, 0.0425, 1.04, -0.04), t = r * c0 + c1;
  float a = min(t.x * t.x, exp2(-9.28 * nv)) * t.x + t.y;
  return vec2(-1.04, 1.04) * a + t.zw;
}
vec3 envSpec(vec3 r, float rough) { return textureLod(uEnv, r, rough * (uEnvLods - 1.0)).rgb; }
`;

// ----------------------------------------------------------- cloth geometry --
// Vertex data lives in float textures. Each triangle is drawn as an instanced patch and
// evaluated as a PN triangle, so folds stay round at any zoom level.
const CLOTH_FETCH = `
uniform sampler2D uPos, uNrm, uTan, uUvs;
ivec2 at(int i) { return ivec2(i & 1023, i >> 10); }
`;

export const CLOTH_VS = COMMON + CLOTH_FETCH + `
layout(location = 0) in vec2 aBary;
layout(location = 1) in ivec3 aTri;
uniform mat4 uViewProj;
uniform float uSide, uThick, uSmooth, uHand;
out vec3 vPos, vN;
out vec4 vT;
out vec4 vUv;          // material u, v, sheet, distance to hem
out vec3 vBary;
out vec2 vStrain;
flat out float vCut;
void main() {
  ivec2 a = at(aTri.x), b = at(aTri.y), c = at(aTri.z);
  vec4 P1 = texelFetch(uPos, a, 0), P2 = texelFetch(uPos, b, 0), P3 = texelFetch(uPos, c, 0);
  vec4 N1 = texelFetch(uNrm, a, 0), N2 = texelFetch(uNrm, b, 0), N3 = texelFetch(uNrm, c, 0);
  float w = 1.0 - aBary.x - aBary.y, u = aBary.x, v = aBary.y;
  vec3 p1 = P1.xyz, p2 = P2.xyz, p3 = P3.xyz, n1 = N1.xyz, n2 = N2.xyz, n3 = N3.xyz;
  vec3 p = p1 * w + p2 * u + p3 * v;
  #if TESS > 1
  vec3 b210 = (2.0 * p1 + p2 - dot(p2 - p1, n1) * n1) / 3.0, b120 = (2.0 * p2 + p1 - dot(p1 - p2, n2) * n2) / 3.0;
  vec3 b021 = (2.0 * p2 + p3 - dot(p3 - p2, n2) * n2) / 3.0, b012 = (2.0 * p3 + p2 - dot(p2 - p3, n3) * n3) / 3.0;
  vec3 b102 = (2.0 * p3 + p1 - dot(p1 - p3, n3) * n3) / 3.0, b201 = (2.0 * p1 + p3 - dot(p3 - p1, n1) * n1) / 3.0;
  vec3 E = (b210 + b120 + b021 + b012 + b102 + b201) / 6.0, V = (p1 + p2 + p3) / 3.0, b111 = E + (E - V) * 0.5;
  vec3 q = p1 * w * w * w + p2 * u * u * u + p3 * v * v * v
    + 3.0 * (b210 * w * w * u + b120 * w * u * u + b201 * w * w * v + b021 * u * u * v + b102 * w * v * v + b012 * u * v * v)
    + 6.0 * b111 * w * u * v;
  p = mix(p, q, uSmooth);
  #endif
  vec3 n = normalize(n1 * w + n2 * u + n3 * v + 1e-7);
  vec4 t = texelFetch(uTan, a, 0) * w + texelFetch(uTan, b, 0) * u + texelFetch(uTan, c, 0) * v;
  p += n * uSide * uThick * 0.5;
  vPos = p; vN = n * uSide; vT = t;
  vUv = texelFetch(uUvs, a, 0) * w + texelFetch(uUvs, b, 0) * u + texelFetch(uUvs, c, 0) * v;
  vStrain = vec2(P1.w * w + P2.w * u + P3.w * v, N1.w * w + N2.w * u + N3.w * v);
  vBary = vec3(w, u, v);
  vCut = 0.0;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

// The wall that closes the two shells along every open edge.
export const RIM_VS = COMMON + CLOTH_FETCH + `
layout(location = 0) in vec2 aBary;    // along, across (-1..1)
layout(location = 1) in ivec4 aEdge;
uniform mat4 uViewProj;
uniform float uThick, uSmooth;
out vec3 vPos, vN;
out vec4 vT;
out vec4 vUv;
out vec3 vBary;
out vec2 vStrain;
flat out float vCut;
void main() {
  ivec2 a = at(aEdge.x), b = at(aEdge.y);
  vec3 p1 = texelFetch(uPos, a, 0).xyz, p2 = texelFetch(uPos, b, 0).xyz, n1 = texelFetch(uNrm, a, 0).xyz, n2 = texelFetch(uNrm, b, 0).xyz;
  float t = aBary.x, s = 1.0 - t;
  vec3 p = p1 * s + p2 * t;
  #if TESS > 1
  vec3 c1 = (2.0 * p1 + p2 - dot(p2 - p1, n1) * n1) / 3.0, c2 = (2.0 * p2 + p1 - dot(p1 - p2, n2) * n2) / 3.0;
  p = mix(p, p1 * s * s * s + 3.0 * c1 * s * s * t + 3.0 * c2 * s * t * t + p2 * t * t * t, uSmooth);
  #endif
  vec3 n = normalize(n1 * s + n2 * t), e = normalize(p2 - p1 + 1e-9), o = cross(e, n);
  p += n * aBary.y * uThick * 0.5;
  vPos = p;
  vN = normalize(o + n * aBary.y * 0.8);
  vT = vec4(e, mix(texelFetch(uTan, a, 0).w, texelFetch(uTan, b, 0).w, t));
  vUv = mix(texelFetch(uUvs, a, 0), texelFetch(uUvs, b, 0), t);
  vStrain = vec2(0.0); vBary = vec3(1.0); vCut = float(aEdge.w) + 1.0;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

// Loose yarn ends along cut edges: camera facing ribbons that never get thinner than a pixel.
export const FRAY_VS = COMMON + CLOTH_FETCH + `
layout(location = 0) in vec2 aBary;    // along the yarn, side
layout(location = 1) in ivec4 aEdge;
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform float uFray, uYarn, uPix, uTime;
uniform int uPerEdge;
uniform vec2 uGravityDrop;
out vec3 vPos, vN;
out vec4 vT;
out vec4 vUv;
out float vAlpha;
out float vWarp;
void main() {
  ivec2 a = at(aEdge.x), b = at(aEdge.y);
  vec3 p1 = texelFetch(uPos, a, 0).xyz, p2 = texelFetch(uPos, b, 0).xyz, n1 = texelFetch(uNrm, a, 0).xyz, n2 = texelFetch(uNrm, b, 0).xyz;
  vec4 u1 = texelFetch(uUvs, a, 0), u2 = texelFetch(uUvs, b, 0);
  vec2 seed = floor((u1.xy + u2.xy) * 5000.0) + float(gl_InstanceID % uPerEdge) * 17.3;
  vec2 h = hash22(seed), g = hash22(seed + 91.7);
  vec3 p = mix(p1, p2, h.x), n = normalize(mix(n1, n2, h.x)), e = normalize(p2 - p1 + 1e-9), o = cross(e, n);
  vec4 uv = mix(u1, u2, h.x);
  // yarns leave the edge along the thread direction that crosses it best
  vec2 d = normalize(u2.xy - u1.xy + 1e-9);
  bool warp = abs(d.y) > abs(d.x) ? g.x < 0.85 : g.x < 0.15;
  vec3 T = normalize(texelFetch(uTan, a, 0).xyz), B = cross(n, T), dir = warp ? T : B;
  dir *= dot(dir, o) < 0.0 ? -1.0 : 1.0;
  dir = normalize(dir + o * 0.35 + e * (g.y - 0.5) * 0.9 + n * (h.y - 0.5) * 0.9);
  float L = uFray * (0.25 + 1.4 * h.y * h.y) * (aEdge.w == 1 ? 1.0 : 0.0);
  float t = aBary.x;
  vec3 curl = n * (g.x - 0.5) * 1.6 + e * (h.x - 0.5) * 1.3;
  vec3 q = p + dir * L * t + curl * L * t * t * 0.5 - vec3(0.0, 1.0, 0.0) * L * t * t * 0.35;
  vec3 tan = normalize(dir * L + curl * L * t - vec3(0.0, 1.0, 0.0) * L * t * 0.7 + 1e-7);
  vec3 view = uEye - q; float dist = length(view); view /= dist;
  vec3 side = normalize(cross(tan, view) + 1e-7);
  float wd = uYarn * (1.0 - 0.6 * t), mn = uPix * dist * 0.75;
  vAlpha = sat(wd / mn) * smoothstep(1.0, 0.55, t);
  q += side * aBary.y * max(wd, mn) * 0.5;
  vPos = q; vN = normalize(view + side * aBary.y * 0.7); vT = vec4(tan, texelFetch(uTan, a, 0).w); vUv = uv; vWarp = warp ? 1.0 : 0.0;
  gl_Position = L > 0.0 ? uViewProj * vec4(q, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;

export const CLOTH_DEPTH_VS = CLOTH_FETCH + `
uniform mat4 uViewProj;
void main() { gl_Position = uViewProj * vec4(texelFetch(uPos, at(gl_VertexID), 0).xyz, 1.0); }`;

export const DEPTH_FS = COMMON + `
uniform float uOpacity, uSeed;
void main() {
  if (uOpacity < 0.995) {
    // stratified over 2x2 texels, so that one filtered lookup already averages close to the true opacity
    vec2 c = floor(gl_FragCoord.xy), q = mod(gl_FrontFacing ? c : c.yx + 1.0, 2.0);
    if ((q.x + 2.0 * mod(q.x + q.y, 2.0) + hash12(floor(c * 0.5) + uSeed * 61.0)) * 0.25 > uOpacity) discard;
  }
}`;

// ----------------------------------------------------------- cloth shading --
export const CLOTH_FS = COMMON + LIGHTS + `
in vec3 vPos, vN;
in vec4 vT;
in vec4 vUv;
#ifdef FRAY
in float vAlpha, vWarp;
#else
in vec3 vBary;
in vec2 vStrain;
flat in float vCut;
#endif
uniform sampler2D uWeaveA, uWeaveB, uPrint;
uniform float uTile, uWeaveDepth, uHand;
uniform vec2 uPrintScale, uPrintOffset;
uniform vec3 uTint[4];              // per sheet
uniform vec3 uWeft; uniform float uWeftMix;
uniform float uRough, uAniso, uSpec, uSpecTint, uMetal, uCoat;
uniform vec3 uSheen; uniform float uSheenRough;
uniform float uTrans, uOpacity, uGaps, uFuzz, uSlub, uCrumple, uHem;
uniform float uFilm;                // clear sheet: highlights stay bright however thin it is
uniform int uLayer; uniform sampler2D uFront, uBeads; uniform float uFrontPad;   // 1: leave out what lies in front of water, 2: only that
uniform float uClip;                // mirror pass: discard below the floor
uniform int uBlend;                 // sheer fabric: one sorted, blended surface instead of two shells
uniform int uView;                  // 0 shaded, 1 tension, 2 wireframe, 3 clay
uniform float uStrainMax;
uniform vec4 uStain;                // what soaked cloth looks through: colour of the liquid, share of it that is opaque
uniform vec3 uStainCol;
out vec4 frag;

vec3 heat(float t) {
  t = sat(t);
  return mix(mix(vec3(0.03, 0.09, 0.30), vec3(0.02, 0.45, 0.42), sat(t * 3.0)), mix(vec3(0.95, 0.72, 0.12), vec3(0.75, 0.04, 0.03), sat(t * 2.0 - 1.0)), smoothstep(0.28, 0.55, t));
}
// Fine wrinkles below mesh resolution. xy = slope, periodic nowhere.
vec2 crumple(vec2 p, float k) {
  vec2 e = vec2(0.02, 0.0);
  float a = vnoise(vec3(p, 1.0)) + 0.5 * vnoise(vec3(p * 2.1, 4.0));
  return k * vec2(vnoise(vec3(p + e.xy, 1.0)) + 0.5 * vnoise(vec3((p + e.xy) * 2.1, 4.0)) - a, vnoise(vec3(p + e.yx, 1.0)) + 0.5 * vnoise(vec3((p + e.yx) * 2.1, 4.0)) - a) / e.x;
}

void main() {
  if (vPos.y < uClip) discard;
  if (uLayer > 0) {
    float near = 1e4, bead = texelFetch(uBeads, ivec2(gl_FragCoord.xy), 0).z; ivec2 sz = textureSize(uFront, 0), g = ivec2(floor(gl_FragCoord.xy / vec2(textureSize(uBeads, 0)) * vec2(sz) - 0.5));
    for (int i = 0; i < 4; i++) near = min(near, texelFetch(uFront, clamp(g + ivec2(i & 1, i >> 1), ivec2(0), sz - 1), 0).r);
    near += uFrontPad; if (bead > 0.0) near = min(near, bead);
    if ((near < 1e3 && length(uEye - vPos) < near) != (uLayer == 2)) discard;
  }
  vec3 V = normalize(uEye - vPos), N = normalize(vN), G; float hand = uHand;
  #ifndef FRAY
  if (uBlend == 1 && vCut < 0.5 && !gl_FrontFacing) { N = -N; hand = -hand; }
  #endif
  G = N;
  vec3 T = normalize(vT.xyz - N * dot(N, vT.xyz) + 1e-7);
  vec3 B = cross(N, T) * hand;
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy);
  int sheet = int(vUv.z + 0.5) & 3;
  float wet = (1.0 - uFilm) * smoothstep(0.03, 0.75, vT.w + (texture(uWeaveB, vUv.xy / uTile * 0.31).w - 0.5) * 0.12 * step(0.01, vT.w));

  // ---- weave: slopes, their second moments, yarn id, coverage, height
  vec2 wuv = vUv.xy / uTile;
  vec4 wa = texture(uWeaveA, wuv), wb = texture(uWeaveB, wuv);
  vec2 slope = wa.xy * uWeaveDepth * (1.0 - 0.45 * wet);
  vec2 var = max(wb.xy - wa.xy * wa.xy, 0.0) * uWeaveDepth * uWeaveDepth * (1.0 - 0.7 * wet);
  float warpM = wa.z, cover = wa.w, height = wb.z, fibre = wb.w;
  // slow variation so that repeats never line up
  float slub = texture(uWeaveB, vec2(vUv.x * 0.37, vUv.y * 7.0) / uTile * 0.13).w * 0.5 + texture(uWeaveB, vec2(vUv.x * 7.0, vUv.y * 0.37) / uTile * 0.13).w * 0.5;

  float edge = 0.0, hemLine = 0.0;
  #ifdef FRAY
    float alpha = vAlpha; warpM = vWarp; slope = vec2(0.0); var = vec2(0.02); cover = 1.0; height = 0.7;
    if (alpha < 0.02) discard;
  #else
    edge = step(0.5, vCut);
    float alpha = mix(1.0, cover, uGaps) * uOpacity;
    alpha = mix(alpha, max(alpha, mix(0.85, 0.4, uFilm)), edge);
    if (uFilm > 0.0) alpha = 1.0 - pow(1.0 - alpha, 1.0 / max(abs(dot(N, V)), 0.12));      // a longer way through at a slant
    // hem: folded, stitched border on the original outline
    float hd = vUv.w;
    if (uHem > 0.0 && edge < 0.5) {
      float in1 = smoothstep(uHem + 0.0012, uHem, hd);
      float near = sat(0.0011 / fwidth(hd));
      float bump = exp(-sq((hd - uHem) / 0.0011)) * near;
      float run = (vUv.x + vUv.y) / 0.0042;
      float st = smoothstep(0.62, 0.5, abs(fract(run) - 0.5) * 2.0 * 0.62) * exp(-sq((hd - uHem * 0.82) / 0.00055)) * near;
      hemLine = bump * 0.45 + st * 0.0;
      height = mix(height, 1.0, st * 0.8);
      alpha = mix(alpha, 1.0 - (1.0 - alpha) * (1.0 - alpha), in1);
      hemLine -= st * 0.5;
    }
    if (uClip > -10.0 && alpha < noise) discard;
    if (alpha < 0.999 && uBlend == 0) { alpha = sat(alpha + (noise - 0.5) * 0.25); if (alpha < 0.03) discard; }
    slope += crumple(vUv.xy * 38.0 + 7.0, 0.05 * uCrumple);
    // compression along a thread direction shows as fine buckles across it
    vec2 c = sat2(-vStrain * 9.0 - 0.06) * uCrumple;
    if (c.x + c.y > 0.0) {
      float wob = vnoise(vec3(vUv.xy * 30.0, 2.0)) * 7.0;
      slope += vec2(c.x * cos(vUv.x * 520.0 + wob), c.y * cos(vUv.y * 520.0 + wob)) * 0.22;
    }
    slope *= 1.0 - edge * 0.6;
  #endif

  vec3 n = normalize(N - T * slope.x - B * slope.y);
  if (dot(n, V) < 0.02) n = normalize(n + V * (0.02 - dot(n, V)));

  // ---- colour
  vec4 print = texture(uPrint, vUv.xy * uPrintScale + uPrintOffset);
  vec3 base = print.rgb * uTint[sheet];
  base = mix(base, uWeft * mix(vec3(1.0), uTint[sheet], 0.12), (1.0 - warpM) * uWeftMix);
  float cavity = mix(1.0, 0.45 + 0.55 * height, sat(uWeaveDepth * 0.9));
  base *= mix(1.0, 0.72 + 0.56 * fibre, 0.55) * (1.0 + (slub - 0.5) * uSlub);
  base *= cavity * (1.0 - max(hemLine, 0.0));
  #ifndef FRAY
    base *= 1.0 - 0.12 * edge;
    if (uView == 1) base = heat(max(vStrain.x, vStrain.y) / uStrainMax);
    else if (uView == 3) base = vec3(0.52, 0.5, 0.48);
  #endif
  // water between the fibres lets light sink in deeper: the colour darkens and saturates
  if (wet > 0.0 && (uView == 0 || uView == 2)) base = mix(base, mix(pow(base, vec3(1.55)) * 0.86 * uStain.rgb, uStainCol, uStain.a), wet);
  base = min(base, vec3(0.92));

  // ---- BRDF parameters
  float rough = mix(uRough, min(uRough, 0.42), wet), coat = max(uCoat, wet * 0.75), fuzz = uFuzz * (1.0 - 0.8 * wet), trans = mix(uTrans, min(uTrans + 0.18, 1.0), wet);
  float a = rough * rough;
  float ax = clamp(sqrt(sq(a * (1.0 + uAniso)) + 2.0 * var.x), 0.02, 1.0);
  float ay = clamp(sqrt(sq(a * (1.0 - uAniso)) + 2.0 * var.y), 0.02, 1.0);
  // warp and weft floats reflect along their own axis
  vec2 al = mix(vec2(ay, ax), vec2(ax, ay), warpM);
  vec3 f0 = mix(vec3(uSpec), base, uMetal) * mix(vec3(1.0), base / max(lum(base), 0.04), uSpecTint * (1.0 - uMetal));
  f0 = min(f0, vec3(0.95));
  vec3 diffuse = base * (1.0 - uMetal), sheen = uSheen * (1.0 - 0.8 * wet) * mix(vec3(1.0), base / max(max(base.r, max(base.g, base.b)), 0.05), 0.55);
  if (uView == 1 || uView == 3) { f0 = vec3(0.03); sheen = vec3(0.02); }
  float nv = max(dot(n, V), 1e-3), tv = dot(T, V), bv = dot(B, V);
  float sheenLoss = 1.0 - 0.45 * max(sheen.r, max(sheen.g, sheen.b)) * (0.35 + 0.65 * pow(1.0 - nv, 3.0));
  vec3 transCol = diffuse * sqrt(max(diffuse, 0.0)) * 1.25 * trans;   // light is filtered twice
  diffuse *= 1.0 - 0.55 * trans;

  vec3 dif = vec3(0.0), tra = vec3(0.0), shn = vec3(0.0), spc = vec3(0.0);

  // ---- key light
  {
    vec3 L = uKeyDir; float nl = dot(n, L), ng = dot(G, L), s = ng >= 0.0 ? 1.0 : -1.0;
    float bias = 0.0035 + 0.0045 * (1.0 - abs(ng));
    float vis = keyShadow(vPos + G * s * bias + L * 0.002, G, noise);
    if (vis > 0.0) {
      vec3 E = uKeyCol * vis * caustic(vPos);
      float w = fuzz * 0.35;
      float lit = sat((nl + w) / sq(1.0 + w)) * smoothstep(-0.12, 0.1, ng + w * 0.5);
      dif += E * lit;
      tra += E * sat(-nl * 0.8 + 0.2) * smoothstep(0.08, -0.15, ng);
      if (nl > 0.0 && ng > 0.0) {
        vec3 H = normalize(L + V); float nh = dot(n, H), vh = max(dot(V, H), 0.0);
        spc += E * nl * PI * D_aniso(dot(T, H), dot(B, H), nh, al.x, al.y) * V_aniso(al.x, al.y, tv, bv, dot(T, L), dot(B, L), nv, nl) * F_schlick(f0, vh);
        if (coat > 0.0) spc += E * nl * PI * coat * D_ggx(nh, 0.06) * V_smith(nv, nl, 0.06) * F_schlick(vec3(0.04), vh);
      }
      vec3 H = normalize(L + V); float nlw = sat(nl * 0.85 + 0.15);
      shn += E * nlw * PI * D_charlie(sat(dot(n, H)), uSheenRough) * V_neubelt(nv, nlw) * step(0.0, ng + 0.12);
    }
  }

  // ---- environment
  vec3 R = reflect(-V, n);
  float so = 0.0, sw = 1e-4;
  vec3 bounce = base * uAvgIrr * 0.55;
  for (int i = 0; i < DOME; i++) {
    vec3 L = uDomeDir[i]; float nl = dot(n, L), ng = dot(G, L), s = ng >= 0.0 ? 1.0 : -1.0;
    float vis = domeShadow(i, vPos + G * s * (0.007 + 0.009 * (1.0 - abs(ng))), G, noise);
    vec3 c = uDomeCol[i].rgb;
    float p = max(nl, 0.0) * step(0.0, ng), q = max(-nl, 0.0) * step(ng, 0.0);
    dif += (c * vis + bounce * (1.0 - vis) * uDomeCol[i].w) * p;
    tra += (c * vis + bounce * (1.0 - vis) * uDomeCol[i].w * 0.6) * q;
    if (p > 0.0) { vec3 H = normalize(L + V); shn += c * vis * p * PI * D_charlie(sat(dot(n, H)), uSheenRough) * V_neubelt(nv, p); }
    float wR = pow(max(dot(R, L), 0.0), 3.0) + 0.02;
    so += wR * vis; sw += wR;
  }
  float specOcc = sat(so / sw); specOcc *= mix(1.0, cavity, 0.6);

  // stretched reflections: a few taps across the wide axis of the highlight
  float rx = sqrt(al.x), ry = sqrt(al.y), rmin = min(rx, ry), amax = max(al.x, al.y), amin = min(al.x, al.y);
  vec3 W = al.x > al.y ? T : B; float spread = sqrt(max(amax * amax - amin * amin, 0.0));
  vec3 env = vec3(0.0); float ew = 0.0;
  for (int k = -2; k <= 2; k++) {
    float o = float(k) * 0.5 * spread * 1.1, g = exp(-float(k * k) * 0.35);
    vec3 m = normalize(n + W * o); env += envSpec(reflect(-V, m), min(rmin + spread * 0.12, 1.0)) * g; ew += g;
  }
  vec2 ab = envBRDF(sqrt((al.x + al.y) * 0.5), nv);
  spc += env / ew * specOcc * (f0 * ab.x + ab.y * sat(lum(f0) * 25.0));
  if (coat > 0.0) spc += envSpec(R, 0.24) * specOcc * coat * (0.04 * envBRDF(0.24, nv).x + envBRDF(0.24, nv).y);

  spc *= uMetal > 0.0 ? 1.0 : cavity;
  vec3 col = (diffuse * dif + transCol * tra) / PI * sheenLoss + spc + sheen * shn / PI;

  #ifndef FRAY
    if (uView == 2 || uView == 1) {
      vec3 d = fwidth(vBary), g = smoothstep(vec3(0.0), d * 1.2, vBary);
      float l = 1.0 - min(g.x, min(g.y, g.z));
      if (edge < 0.5) col = mix(col, uView == 2 ? vec3(0.004) : col * 0.55, l * (uView == 2 ? 0.8 : 0.5));
    }
  #endif
  #ifndef FRAY
  if (uBlend == 1) { frag = vec4(col * alpha + spc * (1.0 - alpha) * uFilm, 1.0 - (1.0 - alpha) * (1.0 - uFilm * sat(0.05 * ab.x + ab.y))); return; }
  #endif
  frag = vec4(col, uClip > -10.0 ? 1.0 : alpha);
}`;

export const VEIL_FS = COMMON + `
in vec3 vPos, vN; uniform vec3 uEye; out vec4 frag;
void main() { frag = vec4(normalize(vN), length(uEye - vPos)); }`;

// ----------------------------------------------------------- solid objects --
export const SOLID_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
uniform mat4 uViewProj, uModel;
uniform float uPush;      // clip-space depth offset that reads as a few millimetres further away: contact is never a tie
out vec3 vPos, vN, vObj, vObjN;
void main() {
  vec4 p = uModel * vec4(aPos, 1.0);
  vPos = p.xyz; vN = mat3(uModel) * aNrm; vObj = aPos; vObjN = aNrm;
  gl_Position = uViewProj * p; gl_Position.z += uPush;
}`;

const SURFACE = `
// kind: 0 porcelain 1 marble 2 plaster 3 brass 4 steel 5 walnut 6 lacquer 7 linen 8 enamel 9 cutting board 10 a glowing element
void surface(int kind, vec3 o, vec3 on, vec3 tint, out vec3 base, out vec3 f0, out float rough, out float coat, out vec3 bump) {
  base = vec3(0.8); f0 = vec3(0.04); rough = 0.5; coat = 0.0; bump = vec3(0.0);
  if (kind == 0) { base = vec3(0.79, 0.77, 0.73); rough = 0.38; coat = 0.8; }
  else if (kind == 1) {
    vec3 q = o * 5.5; q += 0.9 * vec3(fbm(q + 3.1), fbm(q + 11.7), fbm(q + 23.0));
    float v = abs(fbm(q * 1.15) - 0.5) * 2.0, v2 = abs(fbm(q * 2.7 + 9.0) - 0.5) * 2.0;
    base = mix(vec3(0.74, 0.725, 0.70), vec3(0.44, 0.44, 0.45), 0.45 * exp(-v * 13.0) + 0.16 * exp(-v2 * 14.0));
    base *= 0.95 + 0.1 * fbm(o * 22.0); rough = 0.42; coat = 0.14;
  }
  else if (kind == 2) { base = vec3(0.66, 0.645, 0.62) * (0.94 + 0.12 * fbm(o * 14.0)); rough = 0.88; vec3 p = o * 260.0; bump = (vec3(vnoise(p), vnoise(p + 40.0), vnoise(p + 80.0)) - 0.5) * 0.10; }
  else if (kind == 3) { base = vec3(0.0); f0 = vec3(0.90, 0.66, 0.31); rough = 0.24 + 0.14 * fbm(o * 30.0); }
  else if (kind == 4) { base = vec3(0.0); f0 = vec3(0.60, 0.61, 0.62); rough = 0.3 + 0.1 * fbm(o * vec3(300.0, 20.0, 300.0)); }
  else if (kind == 5) {
    vec3 q = o * vec3(7.0, 7.0, 7.0); vec3 w = abs(on);
    // grain runs along the longest direction of the part; tops get long planks
    float ring = fbm(vec3(q.x * 0.55, q.y * 0.55, q.z * 5.0) + 2.0);
    float g = sin((ring * 9.0 + q.z * 2.2) * 3.0) * 0.5 + 0.5, pores = smoothstep(0.62, 0.8, vnoise(vec3(o.x * 38.0, o.y * 38.0, o.z * 620.0)));
    base = mix(vec3(0.145, 0.066, 0.031), vec3(0.30, 0.155, 0.078), g * 0.75 + 0.25 * ring); base *= 1.0 - 0.4 * pores; rough = 0.42 + 0.2 * pores; coat = 0.25;
  }
  else if (kind == 6) {
    float band = smoothstep(0.012, 0.0, abs(abs(o.y) / max(length(o), 1e-4) - 0.32) - 0.028), sp = abs(fract(atan(o.z, o.x) / 6.28318 * 6.0) - 0.5);
    base = mix(tint, vec3(0.75, 0.72, 0.65), max(band, smoothstep(0.035, 0.028, sp))); rough = 0.5; coat = 1.0;
  }
  else if (kind == 8) { base = tint; rough = 0.34; coat = 0.7; }
  else if (kind == 9) {      // strips of maple glued side by side
    float w = 0.034, i = floor(o.z / w), id = hash12(vec2(i, 3.0)); vec3 q = vec3(o.x * 9.0 + id * 31.0, o.y * 60.0, o.z * 90.0 + id * 7.0); float ring = fbm(q + vec3(0.0, fbm(q * 0.5) * 1.5, 0.0)), fine = vnoise(vec3(o.x * 40.0, o.y * 900.0, o.z * 1500.0)), seam = smoothstep(0.0011, 0.0, abs(fract(o.z / w) - 0.5) * -w + 0.5 * w);
    base = mix(vec3(0.50, 0.32, 0.17), vec3(0.66, 0.46, 0.27), ring * 0.8 + 0.45 * id - 0.1) * (0.92 + 0.14 * fine) * (1.0 - 0.22 * seam); rough = 0.5 + 0.12 * fine; coat = 0.12; bump = vec3(0.0, 0.0, (fine - 0.5) * 0.03);
  }
  else if (kind == 7) { vec2 p = vec2(atan(o.z, o.x) * 90.0, o.y * 620.0); base = o.y > 1.612 || o.y < 0.88 ? vec3(0.07, 0.04, 0.025) : vec3(0.60, 0.53, 0.42) * (0.86 + 0.16 * sin(p.x * 6.2) * sin(p.y)); rough = 0.85; }
}`;

export const SOLID_FS = COMMON + LIGHTS + SURFACE + `
in vec3 vPos, vN, vObj, vObjN;
uniform int uKind; uniform vec3 uTintC; uniform float uClip;
out vec4 frag;
void main() {
  if (vPos.y < uClip) discard;
  vec3 base, f0, bump; float rough, coat;
  surface(uKind, vObj, normalize(vObjN), uTintC, base, f0, rough, coat, bump);
  vec3 V = normalize(uEye - vPos), G = normalize(vN), n = normalize(G + bump), R = reflect(-V, n);
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy);
  float nv = max(dot(n, V), 1e-3), a = rough * rough;
  vec3 dif = vec3(0.0), spc = vec3(0.0);
  float ng = dot(G, uKeyDir), nl = dot(n, uKeyDir);
  if (ng > 0.0 && nl > 0.0) {
    vec3 E = uKeyCol * caustic(vPos) * keyShadow(vPos + G * (0.003 + 0.005 * (1.0 - ng)) * min(uSceneR, 1.0), G, noise) * nl;
    vec3 H = normalize(uKeyDir + V); float nh = dot(n, H), vh = max(dot(V, H), 0.0);
    float ka = max(a, uKeyTan * 0.35), ca = max(0.05, uKeyTan * 0.4);
    dif += E; spc += E * PI * D_ggx(nh, ka) * V_smith(nv, nl, ka) * F_schlick(f0, vh);
    spc += E * PI * coat * D_ggx(nh, ca) * V_smith(nv, nl, ca) * F_schlick(vec3(0.04), vh);
  }
  float so = 0.0, sw = 1e-4;
  for (int i = 0; i < DOME; i++) {
    vec3 L = uDomeDir[i]; float g = dot(G, L), p = max(dot(n, L), 0.0) * step(0.0, g), wR = pow(max(dot(R, L), 0.0), 4.0) + 0.01;
    float vis = g > -0.2 ? domeShadow(i, vPos + G * (0.008 + 0.01 * (1.0 - abs(g))) * min(uSceneR, 1.0), G, noise) : 0.0;
    dif += (uDomeCol[i].rgb * vis + uAvgIrr * 0.18 * (1.0 - vis) * uDomeCol[i].w) * p;
    so += wR * vis; sw += wR;
  }
  float occ = sat(so / sw * 1.05); vec2 ab = envBRDF(rough, nv);
  spc += envSpec(R, rough) * occ * (f0 * ab.x + ab.y);
  if (coat > 0.0) { float fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0); spc = spc * (1.0 - fr * coat) + envSpec(R, 0.08) * occ * fr * coat; dif *= 1.0 - fr * coat; }
  frag = vec4(base * dif / PI + spc, 1.0); if (uKind == 10) frag.rgb += uTintC;
}`;

export const SOLID_DEPTH_VS = `
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj, uModel;
void main() { gl_Position = uViewProj * uModel * vec4(aPos, 1.0); }`;

// ------------------------------------------------------------ environment --
// One analytic model covers every setting: a gradient sky, clouds, a sun glow and up to
// eight rectangular emitters (softboxes, windows, neon tubes).
export const ENV_FN = `
uniform vec3 uZenith, uHorizon, uGround, uGlow;
uniform vec3 uSunDir;
uniform float uCloud;
uniform vec4 uBoxDir[8];     // direction, softness
uniform vec4 uBoxShape[8];   // half width, half height, roll, mullions
uniform vec3 uBoxCol[8];
uniform int uBoxes;
vec3 envRadiance(vec3 d) {
  float h = d.y;
  vec3 c = mix(uHorizon, uZenith, pow(sat(h), 0.55));
  if (uCloud > 0.0 && h > 0.0) {
    vec2 p = d.xz / (h + 0.22) * 1.3;
    float f = fbm(vec3(p, 1.7) + 0.6 * fbm(vec3(p * 1.7, 9.0))), m = smoothstep(0.42, 0.78, f) * smoothstep(0.02, 0.3, h) * uCloud;
    c = mix(c, mix(uHorizon, vec3(lum(uHorizon) * 1.25), 0.65) * (1.05 - 0.45 * smoothstep(0.6, 0.95, f)), m);
  }
  float s = max(dot(d, uSunDir), 0.0);
  c += uGlow * (pow(s, 6.0) * 0.12 + pow(s, 48.0) * 0.5 + pow(s, 700.0) * 3.0);
  c = mix(c, uGround, smoothstep(0.015, -0.03, h));
  for (int i = 0; i < 8; i++) {
    if (i >= uBoxes) break;
    vec3 z = uBoxDir[i].xyz, x = normalize(cross(vec3(0.0, 1.0, 0.0), z) + vec3(1e-5, 0.0, 0.0)), y = cross(z, x);
    float dz = dot(d, z); if (dz <= 0.0) continue;
    vec2 q = vec2(dot(d, x), dot(d, y)) / dz; float cr = cos(uBoxShape[i].z), sr = sin(uBoxShape[i].z);
    q = mat2(cr, sr, -sr, cr) * q;
    vec2 e = smoothstep(uBoxShape[i].xy, uBoxShape[i].xy * (1.0 - uBoxDir[i].w), abs(q));
    float m = e.x * e.y;
    if (uBoxShape[i].w > 0.5) { vec2 g = abs(fract(q / uBoxShape[i].xy * vec2(1.0, 1.5) + 0.5) - 0.5); m *= smoothstep(0.03, 0.06, min(g.x, g.y)); }
    c = mix(c, uBoxCol[i] * (0.8 + 0.2 * e.x * e.y), m);
  }
  return c;
}`;

export const ENV_EQUIRECT_FS = COMMON + ENV_FN + `
in vec2 vUv; out vec4 frag;
void main() { float p = (vUv.x * 2.0 - 1.0) * PI, t = vUv.y * PI; frag = vec4(envRadiance(vec3(sin(t) * cos(p), cos(t), sin(t) * sin(p))), 1.0); }`;

const FACE = `
uniform int uFace;
vec3 faceDir(vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -p.y, -p.x)); if (uFace == 1) return normalize(vec3(-1.0, -p.y, p.x));
  if (uFace == 2) return normalize(vec3(p.x, 1.0, p.y)); if (uFace == 3) return normalize(vec3(p.x, -1.0, -p.y));
  if (uFace == 4) return normalize(vec3(p.x, -p.y, 1.0)); return normalize(vec3(-p.x, -p.y, -1.0));
}`;
export const ENV_CUBE_FS = COMMON + ENV_FN + FACE + `
in vec2 vUv; out vec4 frag;
void main() { frag = vec4(min(envRadiance(faceDir(vUv)), vec3(60.0)), 1.0); }`;

export const ENV_FILTER_FS = COMMON + FACE + `
in vec2 vUv; out vec4 frag;
uniform samplerCube uSrc; uniform float uRoughness, uSize;
void main() {
  vec3 N = faceDir(vUv), up = abs(N.y) < 0.99 ? vec3(0, 1, 0) : vec3(1, 0, 0), X = normalize(cross(up, N)), Y = cross(N, X);
  float a = uRoughness * uRoughness, wsum = 0.0; vec3 c = vec3(0.0);
  const int S = 96;
  for (int i = 0; i < S; i++) {
    float u = (float(i) + 0.5) / float(S), v = fract(float(i) * 0.61803399);
    float ct = sqrt((1.0 - u) / (1.0 + (a * a - 1.0) * u)), st = sqrt(1.0 - ct * ct), ph = 6.2831853 * v;
    vec3 H = X * st * cos(ph) + Y * st * sin(ph) + N * ct, L = reflect(-N, H); float nl = dot(N, L);
    if (nl <= 0.0) continue;
    float pdf = a * a / (PI * sq(ct * ct * (a * a - 1.0) + 1.0)) * 0.25;
    float lod = 0.5 * log2(uSize * uSize * 6.0 / (4.0 * PI * float(S) * pdf + 1e-4)) + 0.6;
    c += textureLod(uSrc, L, max(lod, 0.0)).rgb * nl; wsum += nl;
  }
  frag = vec4(c / max(wsum, 1e-4), 1.0);
}`;

// ------------------------------------------------------- backdrop and floor --
export const BACKDROP = `
uniform vec3 uBackTop, uBackLow;      // radiance; negative x in uBackTop: show the sky instead
uniform vec3 uBackCenter;
uniform float uSkyShow;
vec3 backdrop(vec3 d) {
  if (uSkyShow > 0.5) return envRadiance(normalize(vec3(d.x, max(d.y, 0.004), d.z)));
  float f = pow(sat(dot(d, uBackCenter) * 0.5 + 0.5), 3.0);
  return mix(uBackLow, uBackTop, smoothstep(-0.05, 0.55, d.y)) * (0.78 + 0.27 * f);
}`;

export const SKY_VS = `
uniform mat4 uInvViewProj; out vec3 vDir;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0;
  vec4 a = uInvViewProj * vec4(p, 1.0, 1.0), b = uInvViewProj * vec4(p, -1.0, 1.0);
  vDir = a.xyz / a.w - b.xyz / b.w; gl_Position = vec4(p, 0.99999, 1.0);
}`;
export const SKY_FS = COMMON + ENV_FN + BACKDROP + `
in vec3 vDir; out vec4 frag;
void main() { frag = vec4(min(backdrop(normalize(vDir)), vec3(40.0)), 1.0); }`;

export const FLOOR_VS = `
uniform mat4 uViewProj; uniform float uPush; out vec3 vPos;
void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vPos = vec3(p.x, 0.0, p.y) * 40.0; gl_Position = uViewProj * vec4(vPos, 1.0); gl_Position.z += uPush; }`;

export const FLOOR_FS = COMMON + LIGHTS + ENV_FN + BACKDROP + `
in vec3 vPos;
uniform int uFloorKind; uniform vec3 uFloorCol; uniform float uFloorRough, uFade, uReflect;
uniform sampler2D uMirror; uniform vec2 uInvRes; uniform float uMirrorLods;
out vec4 frag;
// 0 seamless paper, 1 concrete, 2 oak, 3 marble, 4 stone paving, 5 quartz worktop
vec3 floorMat(vec2 p, float dist, out vec2 bump, out float rough) {
  bump = vec2(0.0); rough = uFloorRough; float fade = exp(-dist * 0.16);
  if (uFloorKind == 0) return uFloorCol * (0.985 + 0.03 * vnoise(vec3(p * 700.0, 0.0)) * fade);
  if (uFloorKind == 1) {
    float a = fbm(vec3(p * 1.1, 2.0)), b = fbm(vec3(p * 6.0, 5.0)), c = vnoise(vec3(p * 160.0, 3.0));
    rough = clamp(uFloorRough + (b - 0.45) * 0.3 + (a - 0.45) * 0.2, 0.08, 1.0); bump = (vec2(vnoise(vec3(p * 90.0, 1.0)), vnoise(vec3(p * 90.0, 7.0))) - 0.5) * 0.03 * fade;
    vec2 j = abs(fract(p / 2.4 + 0.29) - 0.5) * 2.4; float joint = smoothstep(0.004, 0.0015, min(1.2 - j.x, 1.2 - j.y));
    return uFloorCol * (0.82 + 0.16 * a + 0.2 * b + 0.10 * (c - 0.5) * fade) * (1.0 - 0.6 * joint * fade);
  }
  if (uFloorKind == 2) {
    // herringbone-free long planks: random offsets per row
    vec2 q = p.yx * vec2(1.0, 1.0); float row = floor(q.y / 0.145), off = hash12(vec2(row, 3.0)) * 1.9; float cell = floor((q.x + off) / 1.9);
    vec2 l = vec2(fract((q.x + off) / 1.9) * 1.9, fract(q.y / 0.145) * 0.145); float id = hash12(vec2(row, cell + 7.0));
    vec3 g = vec3(q.x * 1.6 + id * 37.0, q.y * 22.0, id * 9.0); float ring = fbm(g + vec3(0.0, 1.5 * fbm(g * 0.4), 0.0)), fine = vnoise(vec3(q.x * 14.0, q.y * 520.0, id * 5.0));
    float gap = smoothstep(0.0022, 0.0008, min(min(l.y, 0.145 - l.y), min(l.x, 1.9 - l.x)));
    rough = clamp(uFloorRough + ring * 0.18 + fine * 0.06, 0.1, 1.0); bump = vec2((fine - 0.5) * 0.014, 0.0) * fade;
    vec3 c = uFloorCol * mix(vec3(0.72, 0.66, 0.6), vec3(1.2, 1.17, 1.1), ring * 0.8 + id * 0.35) * (0.9 + 0.2 * mix(0.5, fine, fade));
    return c * (1.0 - 0.75 * gap * fade);
  }
  if (uFloorKind == 3) {
    vec2 t = floor(p / 0.9); vec2 f = fract(p / 0.9) * 0.9; float id = hash12(t);
    vec3 q = vec3((mod(t.x + t.y, 2.0) < 0.5 ? p : p.yx * vec2(-1.0, 1.0)) * 1.9 + id * 13.0, id * 5.0); q += 0.8 * vec3(fbm(q + 1.0), fbm(q + 5.0), 0.0);
    float v = abs(fbm(q) - 0.5) * 2.0, v2 = abs(fbm(q * 2.6 + 4.0) - 0.5) * 2.0, gap = smoothstep(0.0028, 0.0012, min(min(f.x, 0.9 - f.x), min(f.y, 0.9 - f.y)));
    return uFloorCol * (1.0 - 0.55 * exp(-v * 11.0) - 0.22 * exp(-v2 * 16.0)) * (1.0 - 0.5 * gap * fade);
  }
  if (uFloorKind == 5) {      // a worktop of quartz: fine grain, a few soft veins
    vec3 q = vec3(p * 5.2, 4.0); q += 0.9 * vec3(fbm(q + 1.0), fbm(q + 5.0), 0.0); float v = abs(fbm(q) - 0.5) * 2.0, near = exp(-dist * 0.9), g = vnoise(vec3(p * 900.0, 1.0)), s = vnoise(vec3(p * 330.0, 9.0));
    rough = uFloorRough + 0.05 * (g - 0.5) * near; return uFloorCol * (1.0 - 0.15 * exp(-v * 20.0)) * (0.955 + 0.05 * fbm(vec3(p * 14.0, 2.0)) + (0.09 * (g - 0.5) - 0.16 * smoothstep(0.80, 0.90, s)) * near);
  }
  vec2 g = p / vec2(0.62, 0.41); float r = floor(g.y); g.x += r * 0.5; vec2 id = floor(g), f = fract(g); float h = hash12(id);
  float m = min(min(f.x, 1.0 - f.x) * 0.62, min(f.y, 1.0 - f.y) * 0.41), gap = smoothstep(0.009, 0.004, m), a = fbm(vec3(p * 8.0, h * 7.0)), c = vnoise(vec3(p * 110.0, 1.0));
  bump = (vec2(vnoise(vec3(p * 60.0, 1.0)), vnoise(vec3(p * 60.0, 5.0))) - 0.5) * 0.12 * fade;
  return uFloorCol * (0.76 + 0.22 * h + 0.36 * a + 0.16 * (c - 0.5) * fade) * (1.0 - 0.45 * gap * fade);
}
void main() {
  vec3 ray = vPos - uEye; float dist = length(ray); vec3 V = -ray / dist;
  float r = length(vPos.xz);
  float fade = smoothstep(uFade * 0.35, uFade, r);
  vec3 bg = backdrop(-V);
  if (fade > 0.998) { frag = vec4(bg, 1.0); return; }
  vec2 bump; float rough; vec3 base = floorMat(vPos.xz, dist, bump, rough);
  vec3 n = normalize(vec3(-bump.x, 1.0, -bump.y));
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy);
  vec3 p = vPos + vec3(0.0, 0.0015 * min(uSceneR, 1.0), 0.0);
  vec3 dif = vec3(0.0); float occ = 0.0, wo = 1e-4;
  if (uKeyDir.y > 0.0) dif += uKeyCol * caustic(vPos) * max(dot(n, uKeyDir), 0.0) * keyShadow(p, vec3(0.0, 1.0, 0.0), noise);
  vec3 R = reflect(-V, n);
  for (int i = 0; i < DOME; i++) {
    vec3 L = uDomeDir[i]; if (L.y <= 0.0) continue;
    float vis = domeShadow(i, p, vec3(0.0, 1.0, 0.0), noise), w = pow(max(dot(R, L), 0.0), 2.0) + 0.02;
    dif += (uDomeCol[i].rgb * vis + uAvgIrr * 0.12 * (1.0 - vis) * uDomeCol[i].w) * L.y * (n.y);
    occ += w * vis; wo += w;
  }
  float nv = max(dot(n, V), 0.02);
  vec3 col = base * dif / PI;
  float spec = uReflect;
  if (spec > 0.0) {
    vec2 uv = gl_FragCoord.xy * uInvRes + n.xz * vec2(0.35, 0.35);
    vec4 m = textureLod(uMirror, uv, clamp(rough * rough * 9.0 + 0.3, 0.0, uMirrorLods));
    vec3 far = envSpec(R, rough), refl = mix(far * mix(1.0, occ / wo, 0.7), m.rgb / max(m.a, 1e-3), m.a);
    vec2 ab = envBRDF(rough, nv); col += refl * (0.04 * ab.x + ab.y) * spec;
    if (uKeyDir.y > 0.0) { vec3 H = normalize(uKeyDir + V); float a = max(rough * rough, uKeyTan * 0.4), nl = max(dot(n, uKeyDir), 0.0); col += uKeyCol * nl * D_ggx(max(dot(n, H), 0.0), a) * V_smith(nv, nl, a) * 0.04 * spec * keyShadow(p, vec3(0.0, 1.0, 0.0), noise); }
  }
  frag = vec4(mix(col, bg, fade), 1.0);
}`;
