// GLSL for kitchens: vessels of glass and steel, and liquids in which every drop has its own colour. A ray walks through
// air, glass and liquid and is bent at each boundary, whichever of them meet there.
import { COMMON, LIGHTS, ENV_FN, BACKDROP } from './shaders.js';

// Vessels are turned shapes: a texture holds the distance to the wall over radius and height, and its normal.
export const VESSEL = `
#define NV 8
uniform highp sampler2DArray uProf;
uniform vec4 uVesP[NV], uVesQ[NV], uVesD[NV];      // position and layer | turn | width, lowest point and height of the outline, radius of a ball around it
uniform int uVes, uClearN;                         // how many there are, how many of them are glass (these come first)
vec3 spin(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec3 intoVessel(int k, vec3 p) { vec4 q = uVesQ[k]; return spin(vec4(-q.xyz, q.w), p - uVesP[k].xyz); }
vec4 wallOf(int k, vec3 q) {
  vec3 D = uVesD[k].xyz; vec2 u = vec2(length(q.xz) / D.x, (q.y - D.y) / D.z), c = clamp(u, 0.0, 1.0);
  vec4 s = textureLod(uProf, vec3((c * vec2(127.0, 255.0) + 0.5) / vec2(128.0, 256.0), uVesP[k].w), 0.0); s.x += length((u - c) * D.xz); return s;
}
vec3 wallNormal(int k, vec3 q, vec2 n) { float r = max(length(q.xz), 1e-6); return spin(uVesQ[k], normalize(vec3(q.x / r * n.x, n.y, q.z / r * n.x))); }
vec3 centreOf(int k) { return uVesP[k].xyz + spin(uVesQ[k], vec3(0.0, uVesD[k].y + uVesD[k].z * 0.5, 0.0)); }
// Nearest wall in cells, its normal towards this side, and which side this is: 0 outside, k + 1 in the hollow of vessel k.
float nearWall(vec3 p, float reach, out vec3 n, out float side) {
  float best = 1e3; n = vec3(0.0, 1.0, 0.0); side = 0.0;
  for (int k = 0; k < NV; k++) { if (k >= uVes) break; vec3 e = p - centreOf(k); float R = uVesD[k].w + reach; if (dot(e, e) > R * R) continue; vec3 q = intoVessel(k, p); vec4 s = wallOf(k, q); if (s.y > 0.5) side = float(k + 1); if (s.x < best) { best = s.x; n = wallNormal(k, q, s.zw); } }
  return best;
}
`;

// Every cell of the grid learns how far the nearest wall is and which side of it it lies on.
export const WALLS_FS = (GRID) => GRID + VESSEL + `
out vec4 frag;
void main() {
  vec2 t = floor(gl_FragCoord.xy / uN.xz), c = gl_FragCoord.xy - t * uN.xz; float s = t.x + t.y * uCols; if (s >= uN.y || t.x >= uCols) { frag = vec4(1e3, 0.0, 0.0, 0.0); return; }
  vec3 n; float side, d = nearWall(vec3(c.x, s + 0.5, c.y) * uCell + uLo, uCell * 4.0, n, side); frag = vec4(d / uCell, side + (n.y < 0.0 ? 0.25 : 0.0), n.xz);
}`;

// Opaque drinks and sauces cast shadows: every drop is a small disc facing the light.
export const BLOB_VS = `
uniform sampler2D uPart, uKS; uniform mat4 uViewProj; uniform float uD; uniform vec2 uScale; out vec2 vQ; flat out float vA;
void main() {
  ivec2 c = ivec2(gl_InstanceID & 1023, gl_InstanceID >> 10); vec4 P = texelFetch(uPart, c, 0), k = texelFetch(uKS, c, 0); vA = 1.0 - exp(-(k.w * 1.6 + dot(k.rgb, vec3(0.33)) * 0.8) * uD * 1000.0 * 0.5);
  vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; if (vA < 0.12) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_Position = uViewProj * vec4(P.xyz, 1.0); gl_Position.xy += vQ * uD * 0.62 * uScale;
}`;
export const BLOB_FS = COMMON + `
in vec2 vQ; flat in float vA; uniform float uSeed;
void main() { if (dot(vQ, vQ) > 1.0) discard; vec2 c = floor(gl_FragCoord.xy), q = mod(c, 2.0); if ((q.x + 2.0 * mod(q.x + q.y, 2.0) + hash12(floor(c * 0.5) + uSeed * 61.0)) * 0.25 > vA) discard; }`;

// What a mixture looks like: colour of a thick layer from what it absorbs and scatters (Kubelka and Munk).
export const MIXTURE = `
uniform sampler2D uMixF;
vec4 mixAt(vec3 p) {
  vec3 g = clamp((p - uLo) / uCell, vec3(0.5), uN - 0.5); float y = g.y - 0.5, s = floor(y);
  return mix(textureLod(uMixF, (tileOf(s) + g.xz) / uAtlas, 0.0), textureLod(uMixF, (tileOf(min(s + 1.0, uN.y - 1.0)) + g.xz) / uAtlas, 0.0), y - s);
}
vec3 thick(vec4 m) { vec3 q = m.rgb / max(m.w, 1e-4); return max(1.0 + q - sqrt(q * q + 2.0 * q), vec3(0.0)); }
`;

export const KITCHEN_FS = (TRACE) => COMMON + LIGHTS + ENV_FN + BACKDROP + TRACE + `
in vec2 vUv; out vec4 frag;
uniform sampler2D uScene, uSceneZ, uSpan, uDrops, uDropM;
uniform mat4 uViewProj, uInvViewProj; uniform vec2 uRes; uniform vec3 uRight, uUp, uFloorLit;
uniform float uPixel, uWet, uFade, uNear, uFar; uniform vec3 uHi;
const vec3 GLASS = vec3(5.5, 1.8, 3.0);      // what a metre of soda glass takes away

float viewZ(float z) { return 2.0 * uNear * uFar / (uFar + uNear - (z * 2.0 - 1.0) * (uFar - uNear)); }
vec3 toScreen(vec3 p) { vec4 q = uViewProj * vec4(p, 1.0); return vec3(q.xy / q.w * 0.5 + 0.5, q.w); }
bool onScreen(vec3 q) { return q.z > 0.02 && all(greaterThan(q.xy, vec2(0.002))) && all(lessThan(q.xy, vec2(0.998))); }
float sceneZ(vec2 uv) { return viewZ(texelFetch(uSceneZ, ivec2(uv * uRes), 0).r); }
#ifdef MIRROR
vec3 sceneCol(vec2 uv) { vec4 c = textureLod(uScene, uv, 0.0); return min(c.rgb + (1.0 - c.a) * uFloorLit, vec3(40.0)); }
#else
vec3 sceneCol(vec2 uv) { return min(textureLod(uScene, uv, 0.0).rgb, vec3(40.0)); }
#endif
vec3 irradiance(vec3 p, vec3 n, float wrap, float noise) {
  float k = min(uSceneR, 1.0); vec3 e = uKeyCol * sat((dot(n, uKeyDir) + wrap) / sq(1.0 + wrap)) * keyShadow(p + n * (uD * 0.9 + 0.002), n, noise);
  for (int i = 0; i < DOME; i++) { float g = sat((dot(n, uDomeDir[i]) + wrap) / sq(1.0 + wrap)); if (g > 0.0) { float s = domeShadow(i, p + n * (uD * 1.1 + 0.008 * k), n, noise); e += (uDomeCol[i].rgb * s + uAvgIrr * 0.2 * (1.0 - s) * uDomeCol[i].w) * g; } }
  return e;
}
vec3 glint(vec3 p, vec3 n, vec3 V, float f0, float noise) {
  float nl = dot(n, uKeyDir); if (nl <= 0.0) return vec3(0.0); vec3 H = normalize(uKeyDir + V); float a = clamp(uKeyTan * 0.42, 0.012, 0.3), vh = max(dot(V, H), 0.0);
  return min(uKeyCol * nl * PI * D_ggx(max(dot(n, H), 0.0), a) * V_smith(max(dot(n, V), 0.02), nl, a) * (f0 + (1.0 - f0) * pow(1.0 - vh, 5.0)) * keyShadow(p + n * (uD * 0.9 + 0.002), n, noise), vec3(30.0));
}
// What a ray sees once it is clear of all glass and liquid.
vec3 look(vec3 o, vec3 d, float jitter) {
  float tf = d.y < -1e-3 ? (uFloorY - o.y) / d.y : 1e9, t = 0.004, tp = 0.0, s = 0.008;
  for (int i = 0; i < LOOK; i++) {
    float u = t + s * jitter * 0.5; if (u > min(tf, 3.0)) break; vec3 q = toScreen(o + d * u); if (!onScreen(q)) break; float dz = q.z - sceneZ(q.xy);
    if (dz > 0.001 && dz < s * 1.6 + 0.012) { float a = tp, b = u; for (int k = 0; k < 4; k++) { float m = (a + b) * 0.5; vec3 r = toScreen(o + d * m); if (r.z > sceneZ(r.xy) + 0.001) b = m; else a = m; } return sceneCol(toScreen(o + d * b).xy); }
    tp = u; t += s; s *= 1.34;
  }
  if (tf < 40.0 && uFloorY > -1.0) {
    vec3 p = o + d * tf, q = toScreen(p), c = mix(uFloorLit, backdrop(d), smoothstep(uFade * 0.35, uFade, length(p.xz)));
    if (onScreen(q) && abs(sceneZ(q.xy) - q.z) < 0.01 + q.z * 0.02) { vec2 e = min(q.xy, 1.0 - q.xy); return mix(c, sceneCol(q.xy), smoothstep(0.0, 0.05, min(e.x, e.y))); }
    return c;
  }
  return min(backdrop(d), vec3(40.0));
}

// Only the glasses the ray comes near are looked at.
int near_[NV]; int nearN = 0;
float glassAt(vec3 p, out int id) { float g = 1e3; id = -1; for (int i = 0; i < nearN; i++) { int k = near_[i]; float s = wallOf(k, intoVessel(k, p)).x; if (s < g) { g = s; id = k; } } return g; }
bool beyond(vec3 p) {
  for (int i = 0; i < nearN; i++) { vec3 e = p - centreOf(near_[i]); float R = uVesD[near_[i]].w; if (dot(e, e) < R * R) return false; }
  return uWet < 0.5 || any(lessThan(p, uLo)) || any(greaterThan(p, uHi));
}
float ior(int m) { return m == 0 ? 1.0 : m == 1 ? 1.5 : uIor; }

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy); vec2 uv = gl_FragCoord.xy / uRes;
  vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0); vec3 o = uEye, d = normalize(far.xyz / far.w - o);
  vec3 d0 = d;   float z = texelFetch(uSceneZ, px, 0).r; vec4 sp = uInvViewProj * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0); float ts = z >= 0.99998 ? 1e3 : length(sp.xyz / sp.w - o), t00 = 0.0;
  vec4 back = texelFetch(uScene, px, 0);
  #ifdef MIRROR
  if (d.y < 1e-4) discard; t00 = max((uFloorY - o.y) / d.y, 0.0) + 1e-4;
  #endif
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy), jit = uPhoto == 1 ? noise : 0.5;

  // ---- where on the ray to look
  float t0 = 1e9, t1 = -1.0;
  for (int k = 0; k < NV; k++) { if (k >= uClearN) break; vec3 e = centreOf(k) - o; float b = dot(e, d), R = uVesD[k].w, h = R * R - (dot(e, e) - b * b); if (h <= 0.0 || b + R < 0.0) continue; h = sqrt(h); near_[nearN++] = k; t0 = min(t0, b - h); t1 = max(t1, b + h); }
  if (uWet > 0.5) {
    ivec2 sz = textureSize(uSpan, 0); vec2 g = uv * vec2(sz) - 0.5; ivec2 g0 = ivec2(floor(g)); vec2 r = vec2(1e4, 0.0);
    for (int i = 0; i < 4; i++) { vec2 v = texelFetch(uSpan, clamp(g0 + ivec2(i & 1, i >> 1), ivec2(0), sz - 1), 0).rg; r = vec2(min(r.x, v.x), min(r.y, v.y)); }
    if (r.y < 0.0) { t0 = min(t0, r.x); t1 = max(t1, -r.y); }
  }
  vec4 drop = texelFetch(uDrops, px, 0); bool bead = drop.z > t00 && drop.z < ts + drop.w * 0.6;
  t0 = max(t0, t00); if (!bead && (t1 < 0.0 || t0 > ts)) discard;

  // What the drink gives back is gathered in G and lit once at the end, and so are the two rays that look out into the
  // scene: the one that comes out behind and the first reflection. That keeps the shader small enough to build quickly.
  vec3 col = vec3(0.0), G = vec3(0.0), T = vec3(1.0), p = o, litP = o, litN = vec3(0.0, 1.0, 0.0), outP[2], outD[2], outW[2]; outW[0] = outW[1] = vec3(0.0); outP[0] = outP[1] = o; outD[0] = outD[1] = d; float wrap = 0.35; float hit = -1.0, skim = 1e9, t = t0; int med = 0; bool lit = false, done = false, touched = false;
  int budget = MARCH;
  for (int b = 0; b < BOUNCES && !done; b++) {
    float tp = b == 0 ? t0 : 0.0, g = 1.0, f = 1.0, gp = 1.0, fp = 1.0; int id = -1, nx = -1; if (b > 0) t = 1.5e-4;
    for (; budget > 0; budget--) {
      vec3 x = p + d * t;
      if (b == 0) {
        if (bead && t > drop.z) { nx = 6; break; }
        if (t > min(ts, t1)) { nx = 5; break; }
      } else {
        vec3 q = toScreen(x);
        if (onScreen(q)) { float dz = q.z - sceneZ(q.xy); if (dz > 0.0004 && dz < (t - tp) * 1.5 + 0.012) { float lo = tp, hi = t; for (int k = 0; k < 4; k++) { float m = (lo + hi) * 0.5; vec3 r = toScreen(p + d * m); if (r.z > sceneZ(r.xy) + 0.0004) hi = m; else lo = m; } if (med == 2) { vec4 m = mixAt(p + d * hi); vec3 s = (m.rgb + m.w) * 1000.0, a = exp(-s * max(hi - tp, 0.0)); G += T * thick(m) * (1.0 - a); T *= a; } col += T * sceneCol(toScreen(p + d * hi).xy); T = vec3(0.0); nx = 4; break; } }
        if (x.y < uFloorY) { col += T * (onScreen(q) ? sceneCol(q.xy) : uFloorLit); T = vec3(0.0); nx = 4; break; }
        if (med == 0 && beyond(x)) { nx = 5; break; }
      }
      g = glassAt(x, id); f = uWet > 0.5 ? phi(x).x : 1.0;
      int m = g < 0.0 ? 1 : f < 0.0 ? 2 : 0;
      if (m != med) { nx = m; break; }
      float s; if (med == 1) { s = max(-g * 0.95, 2.5e-4); T *= exp(-GLASS * s); }
      else if (med == 0) { s = max(min(g, f * 0.85), 3.5e-4); if (b == 0) skim = min(skim, min(g, f) / max(t, 1e-3)); }
      else {      // through the drink: it takes light away and gives back its own colour
        s = max(min(g + 2e-4, max(-f * 0.8, uCell * 0.45)), 3e-4); vec4 mx = mixAt(x + d * s * 0.5); vec3 k = (mx.rgb + mx.w) * 1000.0, a = exp(-k * s); G += T * thick(mx) * (1.0 - a); T *= a; if (max(T.r, max(T.g, T.b)) < 0.006) { T = vec3(0.0); nx = 4; break; }
      }
      tp = t; gp = g; fp = f; t += s;
    }
    if (nx == 4) { done = true; break; }
    if (nx == 6) break;
    if (nx < 0 || nx == 5) { if (b == 0) break; outP[0] = p + d * (nx < 0 ? 0.0 : t); outD[0] = d; outW[0] = T; T = vec3(0.0); done = true; break; }

    // ---- a boundary
    touched = true; bool wall = nx == 1 || med == 1; id = max(id, 0); float lo = tp, hi = t;
    for (int k = 0; k < 4; k++) { float m = (lo + hi) * 0.5; float h = wall ? wallOf(id, intoVessel(id, p + d * m)).x * (nx == 1 ? 1.0 : -1.0) : phi(p + d * m).x * (nx == 2 ? 1.0 : -1.0); if (h > 0.0) lo = m; else hi = m; }
    t = hi; p += d * t; if (b == 0) hit = t; vec3 n; vec2 fo = vec2(0.0);
    if (wall) { vec3 q = intoVessel(id, p); n = wallNormal(id, q, wallOf(id, q).zw); if (nx == 2 && med == 1) fo = phi(p + d * 5e-4); }
    else { n = slope(p); fo = phi(p - n * uD * 0.3); if (fo.y > 0.05) { vec3 w = p * 900.0; n = normalize(n + (vec3(vnoise(w), vnoise(w + 31.0), vnoise(w + 67.0)) - 0.5) * 0.5 * sat(fo.y)); } }
    if (dot(n, d) > 0.0) n = -n; float c = max(-dot(n, d), 0.0); if (c < 0.02) { n = normalize(n - d * (0.02 - c)); c = 0.02; }
    float e1 = ior(med), e2 = ior(nx), F = fresnel(c, e1 / e2); vec3 R = reflect(d, n);
    if (nx == 2 && !lit) { lit = true; litP = p; litN = n; }
    if (F >= 0.999) { d = R; p += d * 2e-4; continue; }
    if (F > 0.004 && b < 5) { if (b == 0 && med == 0 && R.y <= 0.0) { outP[1] = p + n * 0.002; outD[1] = R; outW[1] = T * F; } else col += T * F * envSpec(R, b == 0 ? 0.0 : 0.06); if (med == 0 && b < 4) col += T * glint(p, n, -d, 0.03, noise); }
    T *= 1.0 - F; vec3 r = refract(d, n, e1 / e2); d = r == vec3(0.0) ? R : normalize(r); med = nx;
    // froth: bubbles lie white and dense on what is underneath
    if (nx == 2 && fo.y > 0.12) { vec4 mx = mixAt(p + d * uCell * 0.5); vec3 w = mix(thick(mx), vec3(0.93, 0.91, 0.87), 0.35 + 0.3 * fo.y); float bub = vnoise(p * 1500.0) * 0.55 + vnoise(p * 620.0) * 0.45, k = sat(fo.y * 1.25 - 0.1) * (0.72 + 0.28 * bub); G += T * w * (0.80 + 0.28 * bub) * k; T *= 1.0 - k; }
    p += d * 1.2e-4;
  }

  if (bead && (hit < 0.0 || drop.z < hit)) {
    vec4 mx = texelFetch(uDropM, px, 0); vec3 side = cross(uUp, uRight), n = normalize(uRight * drop.x + uUp * drop.y + side * sqrt(max(1.0 - dot(drop.xy, drop.xy), 0.0))); if (dot(n, d) > 0.0) n = normalize(n - 2.0 * dot(n, d) * d);
    vec3 q0 = o + d * drop.z, r = refract(d, n, 1.0 / uIor); float F = fresnel(sat(-dot(d, n)), 1.0 / uIor), ch = -2.0 * dot(r, n) * drop.w; vec3 q = q0 + r * ch, m = normalize(q - (q0 - n * drop.w)), y = refract(r, -m, uIor), k = (mx.rgb + mx.w) * 1000.0, a = exp(-k * ch);
    float nl = max(dot(n, uKeyDir), 0.0); col = F * envSpec(reflect(d, n), 0.05) + min(uKeyCol * nl * PI * D_ggx(max(dot(n, normalize(uKeyDir - d)), 0.0), clamp(uKeyTan * 0.42, 0.012, 0.3)) * 0.02, vec3(20.0));
    G = (1.0 - F) * thick(mx) * (1.0 - a); lit = true; litP = q0; litN = n; wrap = 0.4; outP[0] = q; outD[0] = y; outW[0] = (1.0 - F) * a; outW[1] = vec3(0.0); T = vec3(0.0); hit = drop.z; touched = true;
  }
  if (!touched) {
    // a silhouette that grazes the pixel covers part of it
    float edge = skim < uPixel ? 1.0 - max(skim, 0.0) / uPixel : 0.0; if (edge <= 0.0) discard; col += T * envSpec(reflect(d, normalize(cross(cross(d, vec3(0.0, 1.0, 0.0)), d))), 0.15) * 0.3 * edge; T *= 1.0 - 0.3 * edge;
  }
  else if (!done && hit > 0.0 && max(T.r, max(T.g, T.b)) > 0.0) { outP[0] = p; outD[0] = d; outW[0] = T; T = vec3(0.0); }
  if (lit) col += G * irradiance(litP, litN, wrap, noise) / PI;
  for (int i = 0; i < 2; i++) if (max(outW[i].r, max(outW[i].g, outW[i].b)) > 0.002) col += outW[i] * look(outP[i], outD[i], i == 0 ? jit : 0.5);
  col += T * back.rgb;
  #ifdef MIRROR
  frag = vec4(min(col, vec3(40.0)), 1.0 - T.g * (1.0 - back.a));
  #else
  frag = vec4(min(col, vec3(40.0)), 1.0);
  #endif
  if (hit > 0.0) { vec4 c = uViewProj * vec4(o + d0 * hit, 1.0); gl_FragDepth = clamp(c.z / c.w * 0.5 + 0.5, 0.0, 1.0); } else gl_FragDepth = z;
}`;
