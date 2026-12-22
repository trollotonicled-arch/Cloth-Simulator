// GLSL for people: skin, clothing, hair and eyes, the anatomy underneath, X-ray and cross-section.
import { COMMON, LIGHTS } from './shaders.js';

// How breathing and the heartbeat move what lies inside. Rest space, metres. Matches the skin in src/body/skin.js.
const INSIDE = `
uniform vec4 uMarks;                    // heights: hip, lower ribs, breast bone, collar bone
uniform float uMidZ, uBreath;           // breath: litres above rest, for an average chest
uniform vec4 uBeat;                     // ventricles, atria, seconds since the beat began, filling
uniform vec4 uHeart, uHeartAxis;        // centre and half length; direction base to apex
uniform vec3 uLungTop;
vec3 chestAir(vec3 p) {
  float f = smoothstep(-0.03, 0.09, p.z - uMidZ), ax = abs(p.x);
  float chest = smoothstep(uMarks.y, uMarks.z + 0.05, p.y) * (1.0 - smoothstep(uMarks.w - 0.04, uMarks.w + 0.07, p.y)) * (1.0 - smoothstep(0.13, 0.21, ax));
  float belly = smoothstep(uMarks.x, uMarks.x + 0.07, p.y) * (1.0 - smoothstep(uMarks.z, uMarks.z + 0.1, p.y)) * (1.0 - smoothstep(0.13, 0.2, ax));
  return vec3(chest * 0.034 * p.x, chest * f * 0.006, f * (chest * 0.0105 + belly * 0.012)) * uBreath;
}
// kind: 0 follows the body, 1 lung, 2 hangs on the diaphragm, 3 heart, 4 diaphragm, 5 artery
vec3 alive(vec3 p, vec3 n, int kind) {
  vec3 q = p + chestAir(p); float deep = min(uBreath, 3.0);
  if (kind == 1) { vec3 c = vec3(sign(p.x) * 0.055, uLungTop.y, uLungTop.z), d = p - c; q = p + d * vec3(0.035, 0.055, 0.04) * deep + chestAir(p) * 0.6; }
  else if (kind == 2) q.y -= 0.010 * deep * smoothstep(uMarks.x + 0.02, uMarks.y + 0.06, p.y);
  else if (kind == 4) { float dome = 1.0 - smoothstep(0.03, 0.13, length((p - vec3(0.0, 0.0, uMidZ)).xz * vec2(0.8, 1.0))); q.y -= 0.016 * deep * dome; }
  else if (kind == 3) {
    vec3 d = p - uHeart.xyz, a = uHeartAxis.xyz; float t = dot(d, a) / uHeart.w; vec3 r = d - a * t * uHeart.w;
    float low = smoothstep(-0.45, 0.1, t), up = 1.0 - low, s = uBeat.x * low;                // ventricles below, atria above
    float w = s * 0.42, c = cos(w * t), k = sin(w * t); r = r * c + cross(a, r) * k;           // wringing motion
    q = uHeart.xyz + a * (t * uHeart.w * (1.0 - 0.10 * s) + 0.010 * uBeat.x * up) + r * (1.0 - 0.17 * s - 0.11 * uBeat.y * up + 0.035 * uBeat.w * low); q.y -= 0.006 * deep;
  } else if (kind == 5) {
    float d = length(p - uHeart.xyz), t = uBeat.z - 0.17 - d / 6.0, pulse = t > 0.0 ? exp(-t / 0.16) * (1.0 - exp(-t / 0.03)) * 1.9 : 0.0; q += n * 0.0011 * pulse;
  }
  return q;
}`;

// ------------------------------------------------------------------- skin --
export const BODY_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
layout(location = 2) in vec2 aMisc;      // blood in the skin; 1 for hair cards
layout(location = 3) in vec2 aUv;
layout(location = 4) in vec3 aRest;
layout(location = 5) in float aHem;      // skin: how much of the arm; the shader finds the edges of the clothes itself
uniform mat4 uViewProj;
out vec3 vPos, vN, vRest; out vec2 vUv; out float vHem, vBlood;
void main() { vPos = aPos; vN = aNrm; vRest = aRest; vUv = aUv; vHem = aHem; vBlood = aMisc.x; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

// Slider position of the peel: a front that travels from head to foot and lets the next layer show.
const PEEL = `
uniform vec2 uPeel;                      // progress 0..1 of this layer, body height
uniform vec4 uCut;                       // cross-section plane in rest space
void peel(vec3 r) {
  if (dot(vec4(r, 1.0), uCut) > 0.0) discard;
  if (uPeel.x > 0.0 && (uPeel.x >= 1.0 || r.y > mix(uPeel.y + 0.03, -0.03, uPeel.x) + 0.012 * sin(r.x * 38.0 + r.z * 21.0))) discard;
}`;

export const BODY_DEPTH_FS = COMMON + PEEL + `
in vec3 vRest; in vec2 vUv; uniform sampler2D uAtlas; uniform int uCards;
void main() { peel(vRest); if (uCards == 1 && texture(uAtlas, vUv).a < 0.5) discard; }`;

export const SKIN_FS = COMMON + LIGHTS + PEEL + `
in vec3 vPos, vN, vRest; in vec2 vUv; in float vHem, vBlood;
uniform sampler2D uLight, uDark;
uniform float uTone, uClip, uHeadY, uDebug;
uniform vec3 uCloth;
uniform vec4 uState, uState2;            // flush, pallor, sweat, goosebumps; blue lips
out vec4 frag;

// Nearest bump of a jittered grid: centre offset and distance.
// Light through skin: where the body itself is the blocker, the shadow map tells how much tissue lies in between.
vec3 through(vec3 p, vec3 n, float noise, float dark) {
  vec3 q = (uKeyMat * vec4(p, 1.0)).xyz * 0.5 + 0.5; if (any(lessThan(q.xy, vec2(0.0))) || any(greaterThan(q.xy, vec2(1.0)))) return vec3(1.0);
  float w = 0.0030 / uSceneR, z = 0.0; for (int i = 0; i < 12; i++) z += max(0.0, q.z - texture(uKeyDepth, q.xy + vogel(i, 12, uPhoto == 1 ? noise * 6.2832 : 0.7) * w).r); float th = max(z / 12.0 * 2.0 * uSceneR - 0.0035, 0.0);
  return exp(-vec3(th) / (vec3(0.0075, 0.0026, 0.0017) * (1.0 - 0.45 * dark)));
}
vec4 bumps(vec3 p) { vec3 i = floor(p), f = p - i; float b = 9.0; vec3 v = vec3(0.0); float id = 0.0; for (int k = 0; k < 8; k++) { vec3 o = vec3(k & 1, (k >> 1) & 1, k >> 2) + step(0.5, f) - 1.0, h = vec3(hash13(i + o), hash13(i + o + 19.1), hash13(i + o + 47.7)), q = o + 0.2 + 0.6 * h - f; float d = dot(q, q); if (d < b) { b = d; v = q; id = h.x; } } return vec4(v, id); }
// Signed distance to the edges of the clothes, the same shapes as tools/body/volume.py cuts. arm: share of the arm in this point.
uniform vec3 uHip, uKnee, uShoulder, uElbow; uniform float uTop;
float garment(vec3 p, float arm) {
  float x = abs(p.x), k = uHip.y / 0.97; vec2 leg = uKnee.xy - uHip.xy; float L = length(vec3(leg, uKnee.z - uHip.z)), d = min(uHip.y + 0.088 * k - p.y, L * 0.42 - dot(vec2(x, p.y) - uHip.xy, leg) / L);
  if (uTop > 0.5) {
    float neck = (length(vec2(x, min(p.y - uShoulder.y - 0.066, 0.0))) - 0.074), side = uShoulder.x - 0.008 + clamp(uShoulder.y - 0.05 - p.y, 0.0, 0.1) * 1.2 - x + clamp(uShoulder.y - 0.12 - p.y, 0.0, 1.0);
    vec3 q = vec3(x, p.yz) - uShoulder, e = uElbow - uShoulder; float t = clamp(dot(q, e) / dot(e, e), 0.0, 1.0), hole = length(q - e * t) - mix(0.056, 0.045, t);
    d = max(d, min(min(min(p.y - uHip.y, neck), min(side, hole)), uShoulder.y + 0.12 - p.y));
  }
  return x > uShoulder.x + 0.05 ? min(d, (0.45 - arm) * 0.09) : d;
}
vec3 slope(vec3 p) { const vec2 e = vec2(0.35, -0.35); return e.xyy * vnoise(p + e.xyy) + e.yyx * vnoise(p + e.yyx) + e.yxy * vnoise(p + e.yxy) + e.xxx * vnoise(p + e.xxx); }

void main() {
  if (vPos.y < uClip) discard;
  peel(vRest);
  vec3 V = normalize(uEye - vPos), G = normalize(vN); if (dot(cross(dFdx(vPos), dFdy(vPos)), G) == 0.0) G = V;
  float hem = garment(vRest, vHem), fw = max(fwidth(hem), 1e-5), cloth = smoothstep(-fw, fw, hem), pix = length(fwidth(vRest));
  vec3 lt = texture(uLight, vUv).rgb, dk = texture(uDark, vUv).rgb;
  vec3 alb = exp(mix(log(lt * lt + 1e-4), log(dk * dk + 1e-4), uTone)); alb = pow(alb, vec3(1.0));
  // the picture knows creases, lips and nails that the mesh does not have
  float h = lum(lt), red = sat((lt.r - lt.g * 1.28) * 3.2 - 0.08), head = smoothstep(uHeadY - 0.05, uHeadY + 0.03, vRest.y), lips = red * head * step(0.05, vRest.z);
  vec3 dpx = dFdx(vPos), dpy = dFdy(vPos), r1 = cross(dpy, G), r2 = cross(G, dpx); float det = dot(dpx, r1); vec2 dh = vec2(dFdx(h), dFdy(h)) * 0.0024 * (1.0 - 0.35 * uTone);
  vec3 n = normalize(G * abs(det) - sign(det) * (dh.x * r1 + dh.y * r2) * step(pix, 0.004) + 1e-12);
  float fine = 1.0 - smoothstep(0.0004, 0.0011, pix), mid = 1.0 - smoothstep(0.0012, 0.0032, pix), rough = 0.47, oil = 0.0, wet = 0.0;
  float cheek = head * smoothstep(0.045, 0.012, abs(abs(vRest.x) - 0.042)) * smoothstep(uHeadY + 0.10, uHeadY + 0.06, vRest.y) * smoothstep(uHeadY - 0.01, uHeadY + 0.035, vRest.y) * step(0.05, vRest.z), nose = head * smoothstep(0.02, 0.006, abs(vRest.x)) * smoothstep(0.145, 0.165, vRest.z);
  if (cloth < 1.0) {
    if (fine > 0.0) n = normalize(n - (slope(vRest * 1250.0) * 0.16 + slope(vRest * 2600.0) * 0.10) * fine);
    if (mid > 0.0) n = normalize(n - slope(vRest * 420.0) * 0.09 * mid);
    float mott = fbm(vRest * 60.0); alb *= 0.93 + 0.14 * mott;
    if (uState.w > 0.02 && mid > 0.0) { vec4 b = bumps(vRest * 330.0); float d = length(b.xyz); n = normalize(n - b.xyz * smoothstep(0.55, 0.15, d) * 0.55 * uState.w * mid * (1.0 - head)); }
    // blood: pressed out of the skin, flushed by heat and effort, dark when oxygen runs low
    float flush = uState.x * (0.35 + 0.65 * max(cheek, nose * 0.8)) + max(vBlood, 0.0) * 0.8 + 0.16 * cheek, pale = sat(max(-vBlood, uState.y * 0.45));
    alb *= mix(vec3(1.0), vec3(1.03, 0.70, 0.69), sat(flush) * (1.0 - 0.45 * uTone)); alb = mix(alb, vec3(lum(alb)) * vec3(1.16, 1.06, 0.95) * 1.06, pale * 0.62 * (1.0 - 0.5 * uTone));
    alb = mix(alb, lum(alb) * vec3(0.98, 0.86, 1.22), uState2.x * (0.25 + 0.65 * lips));
    oil = head * 0.35 + nose * 0.3; rough = mix(0.56, 0.43, oil); rough = mix(rough, 0.33, lips);
    if (uState.z > 0.01) {
      vec3 q = vRest * vec3(185.0, 150.0, 185.0); vec4 b = bumps(q); float where = sat(0.35 + head * 0.6 + smoothstep(1.1, 1.3, vRest.y) * 0.2), on = step(b.w, uState.z * where * 0.85), d = length(b.xyz), drop = on * smoothstep(0.42, 0.34, d) * mid;
      n = normalize(n - normalize(b.xyz + 1e-5) * smoothstep(0.05, 0.4, d) * drop * 0.85); wet = max(drop, uState.z * 0.45 * where); rough = mix(rough, 0.20, uState.z * where * 0.7); rough = mix(rough, 0.09, drop);
    }
  }
  float sheen = 0.0; vec3 f0 = vec3(0.028);
  if (cloth > 0.0) {
    vec2 k = vUv * vec2(1500.0, 1900.0); float vis = 1.0 - smoothstep(0.25, 0.7, max(fwidth(k.x), fwidth(k.y))), rib = sin(k.x * 3.14159) * vis, loop = sin(k.y * 3.14159 + (mod(floor(k.x), 2.0) * 2.0 - 1.0) * 0.9) * vis;
    float seam = smoothstep(0.0012, 0.0004, abs(abs(hem - 0.014) - 0.0016)) * (0.6 + 0.4 * sin(vRest.x * 1700.0 + vRest.y * 900.0)), fold = smoothstep(0.0022, 0.0, hem);
    vec3 t = normalize(cross(vec3(0.0, 1.0, 0.0), G) + 1e-4), c = uCloth * (0.90 + 0.16 * fbm(vRest * vec3(900.0, 260.0, 900.0))) * (0.86 + 0.09 * rib + 0.07 * loop) * (1.0 - 0.30 * seam) * (1.0 - 0.35 * fold);
    vec3 m = normalize(G - t * rib * 0.16 - cross(G, t) * (loop * 0.10 + seam * 0.2)); alb = mix(alb, c, cloth); n = normalize(mix(n, m, cloth)); rough = mix(rough, 0.82, cloth); wet *= 1.0 - cloth; oil *= 1.0 - cloth; sheen = cloth;
  } else alb *= 1.0 - 0.38 * smoothstep(-0.006, 0.0, hem);

  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : 0.16 * ign(gl_FragCoord.xy), nv = max(dot(n, V), 1e-3), a = rough * rough, live = 1.0 - cloth;
  vec3 R = reflect(-V, n), dif = vec3(0.0), spc = vec3(0.0), soft = normalize(mix(n, G, 0.7));
  vec3 wrap = vec3(0.30, 0.11, 0.05) * live * (1.0 - 0.45 * uTone);            // light travels furthest through skin when it is red
  {
    vec3 L = uKeyDir; float ng = dot(G, L), nl = dot(n, L); vec3 ns = vec3(dot(soft, L), mix(dot(soft, L), nl, 0.6), nl), d = max((ns + wrap) / ((1.0 + wrap) * (1.0 + wrap)), 0.0);
    vec3 E = uKeyCol * caustic(vPos); float s = ng > 0.0 ? keyShadow(vPos + G * (0.0035 + 0.007 * (1.0 - ng)), G, noise) : 0.0; vec3 tr = live > 0.5 ? through(vPos, G, noise, uTone) : vec3(0.0);
    dif += E * (d * mix(vec3(s), max(vec3(s), tr), 0.55 * live) + tr * live * 0.13 * smoothstep(0.35, -0.45, ng));                      // ears, nostrils and fingers glow when lit from behind
    if (nl > 0.0 && ng > 0.0) {
      vec3 H = normalize(L + V); float nh = dot(n, H), vh = max(dot(V, H), 0.0), ka = max(a, uKeyTan * 0.35), kb = max(ka * 0.45, 0.012); vec3 K = E * s * nl * PI;
      spc += K * F_schlick(f0, vh) * (mix(D_ggx(nh, ka) * V_smith(nv, nl, ka), D_ggx(nh, kb) * V_smith(nv, nl, kb), 0.10 + 0.4 * oil) * (live + 0.35 * cloth)) * (1.0 + wet * 0.8);
      spc += K * sheen * mix(uCloth, vec3(0.6), 0.4) * 0.10 * D_charlie(max(nh, 0.0), 0.55) * V_neubelt(nv, nl);
    }
  }
  float so = 0.0, sw = 1e-4;
  for (int i = 0; i < DOME; i++) {
    vec3 L = uDomeDir[i]; float g = dot(G, L), nl = dot(n, L), nsl = dot(soft, L), wR = pow(max(dot(R, L), 0.0), 4.0) + 0.01, vis = g > -0.3 ? domeShadow(i, vPos + G * (0.007 + 0.009 * (1.0 - abs(g))), G, noise) : 0.0;
    vec3 p = max((vec3(nsl, mix(nsl, nl, 0.6), nl) + wrap) / ((1.0 + wrap) * (1.0 + wrap)), 0.0) * smoothstep(-0.3, 0.02, g);
    dif += (uDomeCol[i].rgb * pow(vec3(vis), mix(vec3(1.0), vec3(0.86, 0.98, 1.03), live)) + uAvgIrr * mix(vec3(0.18), alb * vec3(0.72, 0.56, 0.50) + 0.06, live) * (1.0 - vis) * uDomeCol[i].w) * p; so += wR * vis; sw += wR;
  }
  float occ = sat(so / sw * 1.05); vec2 ab = envBRDF(rough, nv), ac = envBRDF(rough * 0.62, nv);
  spc += occ * mix(envSpec(R, rough) * (f0 * ab.x + ab.y), envSpec(R, rough * 0.62) * (f0 * ac.x + ac.y), 0.10 + 0.35 * oil) * (1.0 + wet * 0.5) * (1.0 - 0.35 * cloth);
  dif *= 1.0 - 0.5 * pow(1.0 - nv, 5.0);
  frag = vec4(alb * dif / PI + spc, 1.0);
}`;

// ------------------------------------------------------------------- hair --
export const HAIR_FS = COMMON + LIGHTS + PEEL + `
in vec3 vPos, vN, vRest; in vec2 vUv; in float vHem;
uniform sampler2D uAtlas; uniform vec3 uHair; uniform float uClip, uHeadY; uniform int uPart;      // 0 hair, 1 brows, 2 lashes
out vec4 frag;
void main() {
  if (vPos.y < uClip) discard;
  peel(vRest); vec4 t = texture(uAtlas, vUv); float st = vnoise(vec3(vUv.x * 2600.0, vUv.y * 70.0, 1.0)) * 0.6 + vnoise(vec3(vUv.x * 900.0, vUv.y * 40.0, 5.0)) * 0.4, al = uPart == 0 ? sat((t.a - 0.55 + (st - 0.5) * 0.9) * 3.0 + 0.5) : t.a * 1.25; if (al < 0.04) discard;
  vec3 V = normalize(uEye - vPos), T = normalize(vN + (vec3(st, vnoise(vec3(vUv * vec2(700.0, 50.0), 9.0)), 1.0 - st) - 0.5) * 0.35 + 1e-5), G = normalize(cross(dFdx(vPos), dFdy(vPos))); G = dot(G, V) < 0.0 ? -G : G;
  float l = clamp(t.r + (uPart == 0 ? (st - 0.5) * 0.30 : 0.0), 0.0, 1.0), noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy); vec3 out_ = normalize(vec3(vRest.x, (vRest.y - uHeadY - 0.09) * 0.8, vRest.z - 0.03)); vec3 N = normalize(mix(G, out_, 0.35));
  vec3 base = uPart == 2 ? vec3(0.012, 0.009, 0.008) : uHair * (uPart == 1 ? 0.75 : 1.0) * mix(0.35, 1.9, l * l * 1.6), dif = vec3(0.0), spc = vec3(0.0); float shift = (l - 0.43) * 0.5;
  vec3 T1 = normalize(T - N * (shift - 0.10)), T2 = normalize(T - N * (shift + 0.16)); float tv1 = dot(T1, V), tv2 = dot(T2, V);
  { vec3 L = uKeyDir; float g = dot(N, L), s = keyShadow(vPos + G * 0.004 + L * 0.006, L, noise); vec3 E = uKeyCol * s; float th = dot(T, L);
    dif += E * sat(g * 0.7 + 0.3) * sqrt(max(1.0 - th * th, 0.0)); float h1 = dot(T1, normalize(L + V)), h2 = dot(T2, normalize(L + V)), f = smoothstep(-0.2, 0.3, g);
    spc += E * f * (pow(max(1.0 - h1 * h1, 0.0), 60.0) * 0.045 + base * pow(max(1.0 - h2 * h2, 0.0), 12.0) * 0.6); }
  float occ = 0.0, w = 1e-4;
  for (int i = 0; i < DOME; i++) { vec3 L = uDomeDir[i]; float g = dot(N, L), vis = domeShadow(i, vPos + G * 0.006 + L * 0.012, L, noise), th = dot(T, L); dif += (uDomeCol[i].rgb * vis + uAvgIrr * 0.10 * (1.0 - vis) * uDomeCol[i].w) * sat(g * 0.7 + 0.3) * sqrt(max(1.0 - th * th, 0.0)) * 0.9; float q = max(g, 0.0) + 0.05; occ += vis * q; w += q; }
  vec3 R = reflect(-V, normalize(N - T1 * dot(N, T1))); spc += envSpec(R, 0.6) * (0.007 + base * 0.26) * occ / w * (0.25 + 1.3 * l * l);
  frag = vec4(base * dif / PI * 1.15 + spc * (uPart == 2 ? 0.2 : 1.0) * smoothstep(0.1, 0.5, l + 0.15), al);
}`;

// ------------------------------------------------------------------- eyes --
export const EYE_VS = `
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj; uniform vec4 uRow[3], uBall; out vec3 vPos, vN, vDir, vRest; out vec2 vUv;
void main() { vDir = aPos; float r = uBall.w * (1.0 + 0.07 * smoothstep(0.90, 1.0, aPos.z)); vec4 p = vec4(uBall.xyz + aPos * r, 1.0); vRest = p.xyz; vUv = vec2(0.0);
  vPos = vec3(dot(uRow[0], p), dot(uRow[1], p), dot(uRow[2], p)); vN = vec3(dot(uRow[0].xyz, aPos), dot(uRow[1].xyz, aPos), dot(uRow[2].xyz, aPos)); gl_Position = uViewProj * vec4(vPos, 1.0); }`;
export const EYE_FS = COMMON + LIGHTS + PEEL + `
in vec3 vPos, vN, vDir, vRest; uniform vec4 uRow[3]; uniform vec3 uIris; uniform float uPupil, uClip, uLid; out vec4 frag;
void main() {
  if (vPos.y < uClip) discard;
  peel(vRest); vec3 d = normalize(vDir), V = normalize(uEye - vPos), G = normalize(vN), v = V.x * vec3(uRow[0].xyz) + V.y * vec3(uRow[1].xyz) + V.z * vec3(uRow[2].xyz);
  float rim = 0.405, rho = length(d.xy); vec3 alb, n = G;
  // clear cornea in front of a flat iris: follow the bent ray down to it
  vec3 cn = normalize(vec3(d.xy * 1.75, d.z)), q = refract(-v, cn, 0.75); float t = (d.z * 1.045 - 0.895) / max(-q.z, 0.15); vec2 at = d.xy * 1.045 + q.xy * max(t, 0.0); float r = length(at) / rim, ang = atan(at.y, at.x), edge = smoothstep(rim * 1.05, rim * 0.93, rho);
  float veins = smoothstep(0.62, 0.80, fbm(vec3(d.xy * vec2(7.0, 24.0), 3.0))) * smoothstep(0.45, 0.9, rho); vec3 white = mix(vec3(0.72, 0.70, 0.67), vec3(0.62, 0.30, 0.26), 0.35 * veins + 0.32 * smoothstep(0.72, 1.0, abs(d.x)));
  float fib = 0.5 * vnoise(vec3(ang * 14.0, r * 3.5, 1.0)) + 0.5 * vnoise(vec3(ang * 34.0, r * 5.0, 7.0)), ring = smoothstep(uPupil + 0.20, uPupil + 0.04, r); vec3 iris = uIris * (0.45 + 1.25 * fib) * mix(1.0, 1.25, ring); iris = mix(iris, vec3(0.30, 0.17, 0.07) * (0.5 + fib), ring * 0.35);
  iris *= 1.0 - 0.72 * smoothstep(0.78, 1.0, r); iris = mix(vec3(0.004), iris, smoothstep(uPupil - 0.03, uPupil + 0.03, r)); alb = mix(white, iris, edge); n = normalize(mix(G, normalize(cn.x * vec3(uRow[0].x, uRow[1].x, uRow[2].x) + cn.y * vec3(uRow[0].y, uRow[1].y, uRow[2].y) + cn.z * vec3(uRow[0].z, uRow[1].z, uRow[2].z)), edge));
  float noise = ign(gl_FragCoord.xy), nv = max(dot(n, V), 1e-3); vec3 R = reflect(-V, n), dif = vec3(0.0), spc = vec3(0.0); float occ = 0.0, w = 1e-4;
  { float nl = dot(G, uKeyDir), s = keyShadow(vPos + G * 0.004, G, noise); dif += uKeyCol * s * max(nl + 0.15, 0.0) / 1.15; float l = dot(n, uKeyDir); if (l > 0.0) { vec3 H = normalize(uKeyDir + V); float ka = max(0.035, uKeyTan * 0.4); spc += uKeyCol * s * PI * D_ggx(dot(n, H), ka) * V_smith(nv, l, ka) * F_schlick(vec3(0.03), max(dot(V, H), 0.0)) * l; } }
  for (int i = 0; i < DOME; i++) { vec3 L = uDomeDir[i]; float g = dot(G, L), vis = domeShadow(i, vPos + G * 0.008, G, noise), k = max(dot(R, L), 0.0); dif += (uDomeCol[i].rgb * vis + uAvgIrr * vec3(0.30, 0.2, 0.17) * (1.0 - vis) * uDomeCol[i].w) * max(g + 0.2, 0.0) / 1.2; k = k * k + 0.02; occ += vis * k; w += k; }
  float shade = mix(1.0, 0.42, smoothstep(0.10 - uLid, 0.42 - uLid, d.y)) * mix(1.0, 0.72, smoothstep(0.55, 0.9, abs(d.x)));      // the lids and lashes keep light off
  spc += envSpec(R, 0.03) * mix(0.35, 1.0, sat(occ / w * 1.2)) * (0.025 + 0.6 * pow(1.0 - nv, 5.0)) * mix(0.45, 1.0, shade);
  frag = vec4(alb * dif / PI * shade + spc, 1.0);
}`;

// ---------------------------------------------------------------- anatomy --
export const INNER_VS = COMMON + INSIDE + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aNrm;       // and how much of a tendon it is
layout(location = 2) in uvec4 aBone;
layout(location = 3) in vec4 aWeight;
layout(location = 4) in vec2 aFibre;
layout(location = 5) in uint aPart;
uniform mat4 uViewProj; uniform highp sampler2D uBones; uniform vec4 uPartCol[PARTS]; uniform int uPartKind[PARTS]; uniform float uSwell;
out vec3 vPos, vN, vRest, vCol; out vec2 vUv; flat out vec3 vFib; out float vTendon; flat out int vPart;
void main() {
  vec4 col = uPartCol[aPart]; vPart = int(aPart); vCol = col.rgb; vUv = vec2(0.0); vTendon = aNrm.w; vRest = aPos;
  if (col.a < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vPos = vN = vFib = vec3(0.0); return; }
  vec3 n = normalize(aNrm.xyz), p = alive(aPos, n, uPartKind[aPart]) + n * (uSwell - (uPartKind[aPart] == 1 ? 0.0018 : 0.0)); vec4 a = vec4(0.0), b = vec4(0.0), c = vec4(0.0);
  for (int k = 0; k < 4; k++) { int j = int(aBone[k]); float w = aWeight[k]; if (w <= 0.0) continue; a += w * texelFetch(uBones, ivec2(0, j), 0); b += w * texelFetch(uBones, ivec2(1, j), 0); c += w * texelFetch(uBones, ivec2(2, j), 0); }
  vec4 q = vec4(p, 1.0); vPos = vec3(dot(a, q), dot(b, q), dot(c, q)); vN = vec3(dot(a.xyz, n), dot(b.xyz, n), dot(c.xyz, n));
  vec2 f = aFibre * 2.0 - 1.0; vec3 g = vec3(f, 1.0 - abs(f.x) - abs(f.y)); if (g.z < 0.0) g.xy = (1.0 - abs(g.yx)) * vec2(g.x < 0.0 ? -1.0 : 1.0, g.y < 0.0 ? -1.0 : 1.0); vFib = normalize(g);
  gl_Position = uViewProj * vec4(vPos, 1.0);
}`;
export const INNER_FS = COMMON + LIGHTS + PEEL + `
in vec3 vPos, vN, vRest, vCol; flat in vec3 vFib; in float vTendon; flat in int vPart;
uniform int uClass, uPicked; uniform float uClip; out vec4 frag;
void main() {
  if (vPos.y < uClip) discard;
  peel(vRest); vec3 V = normalize(uEye - vPos), G = normalize(vN); if (!gl_FrontFacing) G = -G;
  vec3 alb = vCol, bump = vec3(0.0), f0 = vec3(0.04); float rough = 0.5, coat = 0.0, pix = length(fwidth(vRest)), near = 1.0 - smoothstep(0.0005, 0.0022, pix);
  if (uClass == 0) { float m = fbm(vRest * 95.0), p = vnoise(vRest * 900.0); alb *= 0.80 + 0.30 * m; alb = mix(alb, alb * vec3(0.86, 0.74, 0.58), smoothstep(0.52, 0.72, fbm(vRest * 38.0 + 5.0)) * 0.5); bump = (vec3(p, vnoise(vRest * 900.0 + 31.0), vnoise(vRest * 900.0 + 71.0)) - 0.5) * 0.22 * near; rough = 0.52; coat = 0.10; }
  else if (uClass == 2) {
    // fibres: noise that is stretched along the muscle
    vec3 q = vRest - vFib * dot(vRest, vFib) * 0.965; float s = vnoise(q * 1500.0) * near + vnoise(q * 620.0) * (1.0 - near * 0.4), b = vnoise(q * 230.0); alb *= 0.62 + 0.34 * s + 0.30 * b; alb = mix(alb, vec3(0.72, 0.66, 0.56) * (0.8 + 0.25 * s), vTendon * 0.92);
    vec3 side = normalize(cross(vFib, G) + 1e-5); bump = side * (vnoise(q * 1500.0) - 0.5) * 0.45 * near + side * (b - 0.5) * 0.3; rough = 0.46; coat = 0.28;
  } else if (uClass == 1) { alb *= 0.86 + 0.28 * fbm(vRest * 130.0); rough = 0.40; coat = 0.38; bump = (vec3(vnoise(vRest * 420.0), vnoise(vRest * 420.0 + 31.0), vnoise(vRest * 420.0 + 71.0)) - 0.5) * 0.12 * near; }
  else { rough = 0.36; coat = 0.4; }
  vec3 n = normalize(G + bump), R = reflect(-V, n); if (uPicked >= 0) { if (vPart == uPicked) alb = mix(alb, vec3(0.95, 0.62, 0.12), 0.62); else alb = mix(alb, vec3(lum(alb)), 0.55) * 0.8; }
  float noise = uPhoto == 1 ? fract(ign(gl_FragCoord.xy) + uSeed * 0.61803399) : ign(gl_FragCoord.xy), nv = max(dot(n, V), 1e-3), a = rough * rough; vec3 dif = vec3(0.0), spc = vec3(0.0);
  float ng = dot(G, uKeyDir), nl = dot(n, uKeyDir); vec3 wrap = uClass == 0 ? vec3(0.08, 0.06, 0.04) : vec3(0.16, 0.05, 0.04);
  { float s = ng > -0.15 ? keyShadow(vPos + G * (0.003 + 0.004 * (1.0 - max(ng, 0.0))), G, noise) : 0.0; vec3 E = uKeyCol * s; dif += E * max((vec3(nl) + wrap) / ((1.0 + wrap) * (1.0 + wrap)), 0.0);
    if (nl > 0.0 && ng > 0.0) { vec3 H = normalize(uKeyDir + V); float nh = dot(n, H), vh = max(dot(V, H), 0.0), ka = max(a, uKeyTan * 0.35), ca = max(0.045, uKeyTan * 0.4); spc += E * nl * PI * (D_ggx(nh, ka) * V_smith(nv, nl, ka) + coat * D_ggx(nh, ca) * V_smith(nv, nl, ca)) * F_schlick(f0, vh); } }
  float so = 0.0, sw = 1e-4;
  for (int i = 0; i < DOME; i++) { vec3 L = uDomeDir[i]; float g = dot(G, L), wR = pow(max(dot(R, L), 0.0), 4.0) + 0.01, vis = g > -0.2 ? domeShadow(i, vPos + G * (0.005 + 0.007 * (1.0 - abs(g))), G, noise) : 0.0; dif += (uDomeCol[i].rgb * vis + uAvgIrr * (0.10 + 0.35 * alb) * (1.0 - vis) * uDomeCol[i].w) * max((vec3(dot(n, L)) + wrap) / ((1.0 + wrap) * (1.0 + wrap)), 0.0) * step(-0.2, g); so += wR * vis; sw += wR; }
  float occ = sat(so / sw * 1.05), fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0); vec2 ab = envBRDF(rough, nv); spc += envSpec(R, rough) * occ * (f0 * ab.x + ab.y) + envSpec(R, 0.12) * occ * fr * coat;
  frag = vec4(alb * dif / PI + spc, 1.0);
}`;
export const PICK_FS = PEEL + `
in vec3 vRest; flat in int vPart; out vec4 frag; void main() { peel(vRest); frag = vec4(float(vPart + 1) / 255.0, 0.0, 0.0, 1.0); }`;

// ------------------------------------------------------------------ X-ray --
// Every surface adds the distance to the eye, minus going in and plus coming out: the sum is the thickness along the ray.
export const RAY_FS = `
in vec3 vPos, vRest; in vec2 vUv; uniform vec3 uEye, uRef; uniform vec4 uChannel; uniform sampler2D uAtlas; uniform int uHemOnly; out vec4 frag;
void main() { vec3 d = normalize(vPos - uEye); float t = dot(vPos - uRef, d); frag = uChannel * (gl_FrontFacing ? -t : t); }`;
export const XRAY_FS = COMMON + `
in vec2 vUv; uniform sampler2D uThick, uScene; uniform vec3 uLens; uniform float uAspect, uGain; uniform vec2 uTexel; out vec4 frag;
void main() {
  vec3 bg = texture(uScene, vUv).rgb; vec2 d = (vUv - uLens.xy) * vec2(uAspect, 1.0); float r = length(d), in_ = uLens.z <= 0.0 ? 1.0 : smoothstep(uLens.z, uLens.z - 0.004, r), ring = uLens.z <= 0.0 ? 0.0 : smoothstep(0.006, 0.0015, abs(r - uLens.z - 0.002));
  vec4 t = vec4(0.0); for (int i = 0; i < 4; i++) t += texture(uThick, vUv + (vec2(i & 1, i >> 1) - 0.5) * uTexel) * 0.25; t = max(t, 0.0);
  // attenuation per metre at diagnostic energies: water-like tissue 20, bone about 3 times that, air next to nothing
  float mu = 3.6 * max(t.r - t.b * 0.90, 0.0) + 44.0 * t.g + 2.6 * t.a, dose = exp(-mu * uGain), v = pow(1.0 - dose, 1.35); v += 0.012 * (hash12(gl_FragCoord.xy) - 0.5) * (0.3 + v); vec3 film = mix(vec3(0.0035, 0.006, 0.011), vec3(0.86, 0.97, 1.05), sat(v));
  frag = vec4(mix(mix(bg, film, in_), vec3(0.75, 0.85, 0.9), ring), 1.0);
}`;

// ---------------------------------------------------------- cross-section --
export const SLICE_VS = `
uniform mat4 uViewProj; uniform vec3 uO, uU, uW; uniform vec4 uRow[3]; out vec3 vPos;
void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1); vPos = uO + uU * q.x + uW * q.y; vec4 p = vec4(vPos, 1.0); gl_Position = uViewProj * vec4(dot(uRow[0], p), dot(uRow[1], p), dot(uRow[2], p), 1.0); }`;
export const SLICE_FS = COMMON + `
precision highp sampler3D;
in vec3 vPos; uniform sampler3D uId, uDepthV, uTissue; uniform vec3 uLo, uSize, uN; uniform vec4 uPartCol[PARTS]; uniform vec3 uKeyCol, uAvgIrr; uniform float uTone; out vec4 frag;
void main() {
  vec3 q = (vPos - uLo) / uSize; if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) discard;
  float dep = texture(uDepthV, q).r * 255.0 * 0.0008 - 0.02; if (dep < 0.0) discard;
  vec3 e = 0.5 / vec3(textureSize(uId, 0)), t = vec3(0.0); for (int i = 0; i < 4; i++) t += texture(uTissue, q + (vec3(i & 1, i >> 1, (i & 1) ^ (i >> 1)) - 0.5) * e).rgb * 0.25;
  int id = int(texture(uId, q).r * 255.0 + 0.5); float grain = fbm(vPos * 420.0), streak = fbm(vPos * vec3(160.0, 900.0, 160.0));
  vec3 c = vec3(0.86, 0.74, 0.46) * (0.86 + 0.24 * grain);                                       // fat
  c = mix(c, vec3(0.60, 0.26, 0.21) * (0.80 + 0.36 * streak), smoothstep(0.38, 0.55, t.b));
  vec3 o = id == 255 ? vec3(0.36, 0.10, 0.10) : id > 1 && id - 2 < PARTS ? mix(uPartCol[id - 2].rgb, vec3(0.8, 0.7, 0.62), 0.22) * (0.86 + 0.24 * grain) : c; c = mix(c, o, id == 255 ? 1.0 : smoothstep(0.35, 0.55, t.g));
  float b = smoothstep(0.34, 0.5, t.r), core = smoothstep(0.86, 0.99, t.r); c = mix(c, mix(vec3(0.90, 0.88, 0.80), vec3(0.74, 0.58, 0.46) * (0.8 + 0.3 * grain), core * 0.6), b);
  vec3 skin = mix(vec3(0.74, 0.46, 0.36), vec3(0.20, 0.10, 0.065), uTone); c = mix(skin, c, smoothstep(0.0012, 0.0026, dep));
  frag = vec4(c * (uKeyCol * 0.30 + uAvgIrr * 0.85) / PI, 1.0);
}`;
// The rest of the body during a cross-section: a clear shell that shows where the plane is.
export const SHELL_FS = `
in vec3 vPos, vN, vRest; uniform vec3 uEye, uAvgIrr; uniform vec4 uCut; out vec4 frag;
void main() { vec3 V = normalize(uEye - vPos), n = normalize(vN); float f = pow(1.0 - abs(dot(n, V)), 2.2), near = exp(-abs(dot(vec4(vRest, 1.0), uCut)) * 130.0), a = 0.02 + 0.34 * f; frag = vec4(mix(vec3(0.55, 0.78, 0.95), vec3(1.0, 0.93, 0.8), near) * uAvgIrr * (0.012 + 0.20 * f + 0.06 * near), a); }`;
