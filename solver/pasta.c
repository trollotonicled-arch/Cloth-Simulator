// Spaghetti. Every strand is a chain of short links that hardly stretch and that resist bending as a rod of its
// thickness would: like glass while dry, like string once cooked. Links touch each other as capsules, so strands pile up,
// tangle and wrap around a fork. Hot water softens them; dry ones snap when they are bent too far.

#define MAXPN 4096
#define MAXNPAIR 49152
#define PHASHN 8192
#define NCOLL 4
#define APART __attribute__((noinline))      // keeps the profiler readable

static vec3 NP[MAXPN], NQ[MAXPN], NV[MAXPN];
static float NW[MAXPN], NR[MAXPN], NL[MAXPN], NB[MAXPN];         // inverse mass, radius, length of the link to the next node (0: none), bending stiffness E I
static float NC[MAXPN][8];                                       // cooked 0..1, temperature, wet 0..1, coat (mm), colour of the coat (absorption r g b, scattering)
static float NO[MAXPN * 8];                                      // for the picture: position, radius | coat and colour packed by the host
static vec3 NK0[MAXPN], NK1[MAXPN];                              // where driven nodes (the fork) start and end in this frame
static int16_t NCO[MAXPN][NCOLL]; static uint8_t NCN[MAXPN];     // solids close to a node
static int nPN, nKin;                                            // driven nodes come first
static int32_t PPA[MAXNPAIR], PPB[MAXNPAIR]; static int8_t PPD[MAXNPAIR]; static uint8_t PPF[MAXNPAIR]; static int nPP;      // two links, and the side on which the first crosses the second
static int32_t PHS[PHASHN + 2], PHO[MAXPN], PHC[MAXPN];
static float NSET[8] = {1, 1, 8e-3f, 0.0009f, 0.00135f, 1, 1, 3e-9f};      // speed of cooking, fragile, link length, dry radius, cooked radius, friction, 1 while nothing pulls at it
static int ngN; static int16_t NG[256]; static vec3 NGO[256], ngT;  // strands between the fingers
static float NTC[MAXPN];                                         // 1 where a node rests on something
static int nSnap; static uint8_t NRN[MAXPN + 32];                 // whole links in a row up to a node

EXPORT(ptrNP) void *ptrNP(void) { return NP; }
EXPORT(ptrNV) void *ptrNV(void) { return NV; }
EXPORT(ptrNQ) void *ptrNQ(void) { return NQ; }
EXPORT(ptrNLK) void *ptrNLK(void) { return NL; }
EXPORT(ptrNRD) void *ptrNRD(void) { return NR; }
EXPORT(ptrNC) void *ptrNC(void) { return NC; }
EXPORT(ptrNK) void *ptrNK(void) { return NK1; }
EXPORT(ptrNSET) void *ptrNSET(void) { return NSET; }
EXPORT(getNPN) int getNPN(void) { return nPN; }
EXPORT(getNPP) int getNPP(void) { return nPP; }
EXPORT(getSnaps) int getSnaps(void) { int n = nSnap; nSnap = 0; return n; }

// Weight, thickness and stiffness follow from how far a node is cooked. Dry: 1.8 mm, 5 GPa. Al dente: 2.7 mm, about 100 kPa.
static void pastaTie(int i) {
  if (i < nKin) { NW[i] = 0; return; }
  float c = f_clamp(NC[i][0], 0, 1), r = NSET[3] + (NSET[4] - NSET[3]) * c, rho = 1450 - 340 * c, L = NSET[2];
  NR[i] = r; NW[i] = 1.0f / (rho * 3.1416f * r * r * L); NB[i] = f_exp(-5.95f + (-16.4f + 5.95f) * f_min(c * 1.25f, 1));
}
EXPORT(pastaSet) void pastaSet(int n, int kin) {
  nPN = n > MAXPN ? MAXPN : n; nKin = kin; nPP = 0; ngN = 0;
  for (int i = 0; i < nPN; i++) { NQ[i] = NP[i]; NCN[i] = 0; if (i < nKin) { NK0[i] = NK1[i] = NP[i]; } pastaTie(i); }
}
EXPORT(pastaReset) void pastaReset(void) { nPN = nKin = nPP = ngN = nSnap = 0; for (int i = 0; i < MAXPN; i++) { NL[i] = 0; NV[i] = v3(0, 0, 0); for (int a = 0; a < 8; a++) NC[i][a] = a == 1 ? 20 : 0; } }

EXPORT(pastaJump) void pastaJump(void) { for (int i = 0; i < nKin; i++) { NK0[i] = NP[i] = NQ[i] = NK1[i]; NV[i] = v3(0, 0, 0); } }
// Takes hold of the strands around a point.
EXPORT(pastaGrab) int pastaGrab(float x, float y, float z, float r) {
  ngN = 0; ngT = v3(x, y, z); for (int i = nKin; i < nPN && ngN < 96; i++) { vec3 d = sub3(NP[i], ngT); if (d3(d, d) < r * r) { NGO[ngN] = d; NG[ngN++] = i; } } return ngN;
}
EXPORT(ptrNG) void *ptrNG(void) { return NG; }
EXPORT(ptrNGO) void *ptrNGO(void) { return NGO; }
EXPORT(pastaHold) void pastaHold(int n) { ngN = n > 256 ? 256 : n; }
EXPORT(pastaDrag) void pastaDrag(float x, float y, float z) { ngT = v3(x, y, z); }
EXPORT(pastaDrop) void pastaDrop(void) { ngN = 0; }

INLINE uint32_t pkey(int x, int y, int z) { return ((uint32_t)x + (uint32_t)y * 0x9E3779B1u + (uint32_t)z * 0x5bd1e995u) & (PHASHN - 1); }
static float MX[MAXPN + 8] A16, MY[MAXPN + 8] A16, MZ[MAXPN + 8] A16;      // middles of the links, sorted by cell

// Shortest line between two links: from the point t along j to the point s along i.
INLINE vec3 linkGap(int i, int j, float *ps, float *pt) {
  vec3 a = sub3(NP[i + 1], NP[i]), b = sub3(NP[j + 1], NP[j]), r = sub3(NP[i], NP[j]); float A = d3(a, a) + 1e-12f, E = d3(b, b) + 1e-12f, F = d3(b, r), C = d3(a, r), B = d3(a, b), D = A * E - B * B, s, t;
  s = D > 1e-6f * A * E ? f_clamp((B * F - C * E) / D, 0, 1) : 0.5f; t = (B * s + F) / E; if (t < 0) { t = 0; s = f_clamp(-C / A, 0, 1); } else if (t > 1) { t = 1; s = f_clamp((B - C) / A, 0, 1); }
  *ps = s; *pt = t; return sub3(add3(r, mul3(a, s)), mul3(b, t));
}

// Links that may touch before the next search, and the solids near every node.
static APART void pastaRefresh(float dt) {
  float L = NSET[2], cell = L + 2 * NSET[4] + 0.003f, ih = 1.0f / cell, vm = 0;
  for (int i = 0; i < nPN; i++) { float v = d3(NV[i], NV[i]); if (v > vm) vm = v; }
  float vk = 0; for (int i = 0; i < nKin; i++) { float v = d3(NV[i], NV[i]); if (v > vk) vk = v; }
  vk = f_min(f_sqrt(vk) * dt * 1.2f, 0.0025f);
  for (int i = 0; i <= PHASHN; i++) PHS[i] = 0;
  for (int i = 0; i < nPN; i++) if (NL[i] > 0) { vec3 m = mul3(add3(NP[i], NP[i + 1]), 0.5f); PHC[i] = pkey((int)f_floor(m.x * ih), (int)f_floor(m.y * ih), (int)f_floor(m.z * ih)); PHS[PHC[i]]++; }
  for (int i = 0, s = 0; i <= PHASHN; i++) { int c = PHS[i]; PHS[i] = s; s += c; }
  for (int i = 0; i < nPN; i++) if (NL[i] > 0) PHO[PHS[PHC[i]]++] = i;
  for (int i = PHASHN; i > 0; i--) PHS[i] = PHS[i - 1];
  PHS[0] = 0; nPP = 0; int nl = PHS[PHASHN];
  for (int q = 0; q < nl; q++) { int i = PHO[q]; MX[q] = 0.5f * (NP[i].x + NP[i + 1].x); MY[q] = 0.5f * (NP[i].y + NP[i + 1].y); MZ[q] = 0.5f * (NP[i].z + NP[i + 1].z); }
  for (int o = 0; o < nl; o++) {
    int i = PHO[o]; vec3 m = v3(MX[o], MY[o], MZ[o]), a = sub3(NP[i + 1], NP[i]); int x0 = (int)f_floor(m.x * ih), y0 = (int)f_floor(m.y * ih), z0 = (int)f_floor(m.z * ih);
    float skin = f_min(0.0004f + vk + f_sqrt(d3(NV[i], NV[i])) * dt * 1.5f, 0.003f), R = L * 1.08f + 2 * NSET[4] + skin; v128_t R2 = wasm_f32x4_splat(R * R), px = wasm_f32x4_splat(m.x), py = wasm_f32x4_splat(m.y), pz = wasm_f32x4_splat(m.z);
    for (int row = 0; row < 9; row++) {
      uint32_t k0 = pkey(x0 - 1, y0 + row % 3 - 1, z0 + row / 3 - 1), k1 = k0 + 3;
      for (int part = 0; part < (k1 > PHASHN ? 2 : 1); part++) {
        int q = part ? 0 : PHS[k0], e = part ? PHS[k1 - PHASHN] : PHS[k1 > PHASHN ? PHASHN : k1]; if (q <= o) q = o + 1;      // each pair once
        for (; q < e; q += 4) {
          v128_t x = wasm_f32x4_sub(wasm_v128_load(MX + q), px), y = wasm_f32x4_sub(wasm_v128_load(MY + q), py), z = wasm_f32x4_sub(wasm_v128_load(MZ + q), pz);
          int hit = wasm_i32x4_bitmask(wasm_f32x4_lt(wasm_f32x4_add(wasm_f32x4_add(wasm_f32x4_mul(x, x), wasm_f32x4_mul(y, y)), wasm_f32x4_mul(z, z)), R2));
          for (; hit; hit &= hit - 1) {
            int g = q + __builtin_ctz(hit); if (g >= e) break; int j = PHO[g]; if (j == i + 1 || j == i - 1 || (i < nKin && j < nKin)) continue;
            vec3 d = v3(MX[g] - m.x, MY[g] - m.y, MZ[g] - m.z), b = sub3(NP[j + 1], NP[j]), cr = x3(a, b); float cl = d3(cr, cr), r = NR[i] + NR[j] + skin, pe = d3(d, cr); if (pe * pe > r * r * cl && cl > 1e-14f) continue;
            float ps, pt; vec3 w = linkGap(i, j, &ps, &pt); if (d3(w, w) > r * r) continue; float side = d3(w, cr); int8_t sd = cl > 0.09f * d3(a, a) * d3(b, b) ? (side > 0 ? 1 : -1) : 0;
            if (nPP < MAXNPAIR) { PPA[nPP] = i; PPB[nPP] = j; PPD[nPP++] = sd; }
          }
        }
      }
    }
  }
  for (int i = 0; i < nPN; i++) NCN[i] = 0;
  for (int k = 0; k < MAXCOL + nPc; k = k == nCol - 1 && k < MAXCOL ? MAXCOL : k + 1) {
    if (k < MAXCOL && k >= nCol) { k = MAXCOL - 1; continue; }
    const float *c = CO[k]; if (c[25] < 0.5f || c[29] > 0.5f) continue; vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]);
    float sp = len3(v3(cVel[k][0], cVel[k][1], cVel[k][2])) + cRad[k] * len3(v3(cAng[k][0], cAng[k][1], cAng[k][2])), R = cRad[k] + 0.004f + (sp + f_sqrt(vm)) * dt * 1.3f, R2 = R * R;
    for (int i = nKin; i < nPN; i++) {
      vec3 r = sub3(NP[i], cp), n; if (d3(r, r) > R2) continue; float sk = NR[i] + 0.002f + (sp + f_sqrt(d3(NV[i], NV[i]))) * dt * 1.4f;
      if (shapeDist(c, qrotInv(cRot[k], r), &n) < sk && NCN[i] < NCOLL) NCO[i][NCN[i]++] = (int16_t)k;
    }
  }
}

// What the liquid around a node does to it and it to the liquid: drag, lift, heat and a coat of whatever it is.
static APART void pastaWater(float dt) {
  if (!nF) { for (int i = nKin; i < nPN; i++) { NC[i][1] += (20 - NC[i][1]) * f_min(dt * 0.02f * NSET[0], 1); } return; }
  float ih = 1.0f / FCELLSIZE, R = 0.95f * fD, R2 = R * R, mp = 1000.0f * fD * fD * fD; int mix = WP[WP_MIX] > 0.5f;
  for (int i = nKin; i < nPN; i++) {
    vec3 p = NP[i], u = v3(0, 0, 0); float rho = 0, mu = 0, T = 0, w = 0; vec4 K = {0, 0, 0, 0}; int near[24], n = 0;
    int x0 = (int)f_floor((p.x - R) * ih), x1 = (int)f_floor((p.x + R) * ih), y0 = (int)f_floor((p.y - R) * ih), y1 = (int)f_floor((p.y + R) * ih), z0 = (int)f_floor((p.z - R) * ih), z1 = (int)f_floor((p.z + R) * ih);
    for (int z = z0; z <= z1; z++) for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) {
      uint32_t k = fkey(x, y, z) & (FHASHN - 1); for (int j = FHS[k]; j < FHS[k + 1] && n < 24; j++) {
        vec3 d = v3(FP[j].x - p.x, FP[j].y - p.y, FP[j].z - p.z); if (d3(d, d) > R2) continue; int dup = 0; for (int q = 0; q < n; q++) dup |= near[q] == j; if (dup) continue;
        near[n++] = j; u.x += FV[j].x; u.y += FV[j].y; u.z += FV[j].z; if (mix) { mu += FM[j].x; rho += FM[j].y; T += FM[j].w; K.x += FK[j].x; K.y += FK[j].y; K.z += FK[j].z; K.w += FK[j].w; }
      }
    }
    float *C = NC[i]; if (!n) { C[2] = f_max(0, C[2] - dt * 0.03f); C[1] += (20 - C[1]) * f_min(dt * 0.02f * NSET[0], 1); continue; }
    float in = 1.0f / n, sub = f_min(n / 3.5f, 1); u = mul3(u, in); mu = mix ? f_exp(mu * in) : 0.001f * (1 + WP[WP_VISC]); rho = mix ? rho * in : 1; T = mix ? T * in : 20; (void)w;
    float L = NSET[2], r = NR[i], m = 1.0f / NW[i], disp = 3.1416f * r * r * L * 1000 * rho; vec3 rel = sub3(u, NV[i]); float sp = len3(rel);
    // a slender rod in a stream, solved implicitly; the liquid takes the opposite push
    float kd = sub * L * (6.3f * f_min(mu, 8) + 0.6f * 1000 * rho * 2 * r * sp), mf = n * mp * rho, g = dt * kd / (1 + dt * kd * (1.0f / m + 1.0f / mf)); vec3 J = mul3(rel, g);
    NV[i] = add3(NV[i], mul3(J, 1.0f / m)); NV[i].y += PR[PR_GRAVITY] * dt * f_min(disp * sub / m, 0.98f);
    float bk = 1.0f / mf; for (int q = 0; q < n; q++) { vec4 *f = FV + near[q]; f->x -= J.x * bk; f->y -= J.y * bk; f->z -= J.z * bk; }
    C[2] = f_min(1, C[2] + dt * 5); C[1] += (T - C[1]) * f_min(dt * 0.4f * NSET[0] / (1 + NSET[0] * dt), 1);
    float want = f_clamp(0.02f + 0.28f * f_sqrt(mu), 0.02f, 0.7f) * sub, f = f_min(dt * 2.5f, 1); C[3] += (want - C[3]) * (want > C[3] ? f : f * 0.35f);
    if (mix) { float a = f_min(dt * 3, 1) * f_min(want / (C[3] + 0.02f), 1); C[4] += (K.x * in - C[4]) * a; C[5] += (K.y * in - C[5]) * a; C[6] += (K.z * in - C[6]) * a; C[7] += (K.w * in - C[7]) * a; }
    if (C[1] > 70 && C[0] < 1) { C[0] = f_min(1, C[0] + dt * NSET[0] * (C[1] - 70) / 30 / 540); }      // nine minutes at the boil
  }
  // a noodle's own friction: neighbours along the strand cannot shake against each other
  float f = f_min(dt * 160, 0.45f); for (int i = nKin + 1; i + 1 < nPN; i++) { if (NC[i][2] < 0.3f || NL[i - 1] <= 0 || NL[i] <= 0) continue; vec3 m = mul3(add3(NV[i - 1], NV[i + 1]), 0.5f); NV[i] = add3(NV[i], mul3(sub3(m, NV[i]), f)); }
}

static APART void pastaPredict(float h, float s1) {
  float g = PR[PR_GRAVITY], L0 = NSET[2];
  for (int i = 0; i < nKin; i++) { NQ[i] = NP[i]; NP[i] = add3(NK0[i], mul3(sub3(NK1[i], NK0[i]), s1)); }
  for (int i = nKin; i < nPN; i++) {
    NQ[i] = NP[i]; vec3 v = NV[i]; v.y -= g * h; float d = 1 - h * (0.25f + 1.2f * f_clamp(NC[i][0], 0, 1)); v = mul3(v, d); float s = d3(v, v), cap = 0.35f * L0 / h; if (cap > 6) cap = 6; if (s > cap * cap) v = mul3(v, cap / f_sqrt(s));
    NV[i] = v; NP[i] = add3(NP[i], mul3(v, h));
  }
}

INLINE void pastaBend(int a, int b, int c, float al) {      // pulls b between a and c
  vec3 d = v3(NP[a].x - 2 * NP[b].x + NP[c].x, NP[a].y - 2 * NP[b].y + NP[c].y, NP[a].z - 2 * NP[b].z + NP[c].z); float w = NW[a] + 4 * NW[b] + NW[c]; if (w == 0) return;
  float s = 1.0f / (w + al); NP[a] = sub3(NP[a], mul3(d, NW[a] * s)); NP[b] = add3(NP[b], mul3(d, 2 * NW[b] * s)); NP[c] = sub3(NP[c], mul3(d, NW[c] * s));
}
INLINE void pastaLink(int i) {
  vec3 d = sub3(NP[i + 1], NP[i]); float l = len3(d), w = NW[i] + NW[i + 1]; if (l < 1e-9f || w == 0) return; float k = (l - NL[i]) / (l * w); NP[i] = add3(NP[i], mul3(d, NW[i] * k)); NP[i + 1] = sub3(NP[i + 1], mul3(d, NW[i + 1] * k));
}

static APART void pastaPairs(int last, int look) {      // pairs clearly apart in the first short step sit out the other two
  float mu = 0.10f * NSET[5], tack = NSET[7];
  for (int q = 0; q < nPP; q++) {
    if (!look && PPF[q]) continue; int i = PPA[q], j = PPB[q]; if (!(NL[i] > 0) || !(NL[j] > 0)) continue;
    float s, t; vec3 d = linkGap(i, j, &s, &t); float R = NR[i] + (NR[i + 1] - NR[i]) * s + NR[j] + (NR[j + 1] - NR[j]) * t, l2 = d3(d, d); if (look) PPF[q] = l2 > (R + 0.0005f) * (R + 0.0005f); if (l2 >= R * R) continue;
    float l = f_sqrt(l2), gap = R - l; vec3 n = l > 1e-7f ? mul3(d, 1.0f / l) : v3(0, 1, 0);
    // pulled through to the other side since the last search: back it goes
    if (PPD[q]) { vec3 cr = x3(sub3(NP[i + 1], NP[i]), sub3(NP[j + 1], NP[j])); float e = d3(d, cr) * PPD[q]; if (e < 0 && e * e > 0.3f * l2 * d3(cr, cr)) { n = mul3(n, -1); gap = R + l; } }
    float a0 = 1 - s, a1 = s, b0 = 1 - t, b1 = t, w = NW[i] * a0 * a0 + NW[i + 1] * a1 * a1 + NW[j] * b0 * b0 + NW[j + 1] * b1 * b1; if (w == 0) continue;
    float dl = f_min(gap, i < nKin || j < nKin ? 0.003f : 0.0009f) / w; vec3 p = mul3(n, dl);
    if (last || i < nKin || j < nKin) { NTC[i] = NTC[i + 1] = NTC[j] = NTC[j + 1] = 1;      // friction, and the tack of starch and sauce
      vec3 va = add3(mul3(sub3(NP[i], NQ[i]), a0), mul3(sub3(NP[i + 1], NQ[i + 1]), a1)), vb = add3(mul3(sub3(NP[j], NQ[j]), b0), mul3(sub3(NP[j + 1], NQ[j + 1]), b1)), v = sub3(va, vb); v = sub3(v, mul3(n, d3(v, n))); float vl_ = len3(v);
      if (vl_ > 1e-10f) p = sub3(p, mul3(v, f_min(1.0f / w * 0.8f, (i < nKin || j < nKin ? 1.2f * dl + 1e-7f : mu * dl + tack) / vl_)));
    }
    NP[i] = add3(NP[i], mul3(p, NW[i] * a0)); NP[i + 1] = add3(NP[i + 1], mul3(p, NW[i + 1] * a1)); NP[j] = sub3(NP[j], mul3(p, NW[j] * b0)); NP[j + 1] = sub3(NP[j + 1], mul3(p, NW[j + 1] * b1));
  }
}

static vec3 BED[MAXCOL];      // where the strands that touch a ball push it, one unit each
static APART void pastaSolids(float h) {
  int fl = PR[PR_FLOOR] > 0.5f; float ff = PR[PR_FLOORFRIC] * 0.45f;
  for (int i = nKin; i < nPN; i++) {
    float r = NR[i];
    for (int q = 0; q < NCN[i]; q++) {
      int k = NCO[i][q]; const float *c = CO[k]; vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]), l = qrotInv(cRot[k], sub3(NP[i], cp)), n; float d = shapeDist(c, l, &n); if (d >= r) continue;
      if (c[0] == 6 && d < 0.3f * r) { vec3 l0 = qrotInv(cRot[k], sub3(NQ[i], cp)), n0; float d0 = shapeDist(c, l0, &n0); if (d3(n, n0) < 0) { l = l0; n = n0; d = d0; } }
      NTC[i] = 1; float pen = f_min(r - d, 0.004f); vec3 nw = qrot(cRot[k], n), p = c[0] == 6 && d >= r ? v3(0, 0, 0) : add3(cp, qrot(cRot[k], add3(l, mul3(n, pen)))), rel = sub3(p, cp), sv = x3(v3(cAng[k][0], cAng[k][1], cAng[k][2]), rel); if (d >= r) { NP[i] = add3(cp, qrot(cRot[k], l)); continue; }
      vec3 t = v3(p.x - NQ[i].x - (sv.x + cVel[k][0]) * h, p.y - NQ[i].y - (sv.y + cVel[k][1]) * h, p.z - NQ[i].z - (sv.z + cVel[k][2]) * h); t = sub3(t, mul3(nw, d3(t, nw))); float tl = len3(t), mu = f_min(c[19], 1.2f) * (0.6f - 0.25f * NC[i][2]) * NSET[5], f = tl > 1e-10f ? f_min(1, mu * pen / tl) : 0;
      vec3 old = NP[i]; NP[i] = sub3(p, mul3(t, f));
      if (c[20] > 0.5f) { BED[k] = sub3(BED[k], nw); float m = 1.0f / NW[i]; vec3 J = mul3(sub3(NP[i], old), -m); cImp[k][0] += J.x; cImp[k][1] += J.y; cImp[k][2] += J.z; vec3 T = x3(rel, J); cTrq[k][0] += T.x; cTrq[k][1] += T.y; cTrq[k][2] += T.z; }
    }
    if (fl && NP[i].y < r) { NTC[i] = 1; float pen = r - NP[i].y; vec3 t = v3(NP[i].x - NQ[i].x, 0, NP[i].z - NQ[i].z); float tl = len3(t), f = tl > 1e-10f ? f_min(1, ff * pen / tl) : 0; NP[i].y = r; NP[i].x -= t.x * f; NP[i].z -= t.z * f; }
  }
}

// Stiffness on three scales, so that long pieces of a dry rod straighten at once, and the length of every link.
static APART void pastaRods(int it, int back, float ih2) {
  float L = NSET[2];
  for (int k = it == 0 ? 9 : it == 1 ? 3 : 1; k > 0; k = k == 1 ? 0 : k / 3) {
    float len = L * k, l3 = len * len * len * ih2;
    for (int i = nKin + k; i + k < nPN; i += k > 1 ? 2 : 1) if (NRN[i + k] >= 2 * k && (k == 1 || NC[i][0] < 0.55f)) pastaBend(i - k, i, i + k, l3 / NB[i]);
  }
  if (back) { for (int i = nPN - 2; i >= nKin; i--) if (NL[i] > 0) pastaLink(i); } else for (int i = nKin; i < nPN - 1; i++) if (NL[i] > 0) pastaLink(i);
}

// A heap of strands carries a load up to a point and then yields slowly, like a thick paste. Single strands are far too light
// to show that by their own momentum, so a ball feels it from the number of strands under it.
static void pastaBed(float H) {
  for (int k = 0; k < nCol; k++) {
    float *c = CO[k]; if (c[20] < 0.5f || c[25] < 0.5f) continue; vec3 u = mul3(BED[k], 1.0f / 3); float n = len3(u); BED[k] = v3(0, 0, 0); if (n < 0.5f) continue; u = mul3(u, 1.0f / n);
    float v = -(c[22] * u.x + c[23] * u.y + c[24] * u.z); vec3 t = add3(v3(c[22], c[23], c[24]), mul3(u, v)); float tl = len3(t);
    if (tl > 1e-6f) { t = mul3(t, f_min(1, n * 0.02f * H / (f_max(c[21], 1e-3f) * tl))); c[22] -= t.x; c[23] -= t.y; c[24] -= t.z; }      // it is sticky: a ball does not roll far on it
    if (v <= 0) { for (int a = 0; a < 3; a++) cVel[k][a] = c[22 + a]; continue; } float e = f_min(v, n * (0.04f + 0.6f * v) * H / f_max(c[21], 1e-3f));
    c[22] += u.x * e; c[23] += u.y * e; c[24] += u.z * e; cPos[k][0] += u.x * e * H; cPos[k][1] += u.y * e * H; cPos[k][2] += u.z * e * H; for (int a = 0; a < 3; a++) cVel[k][a] = c[22 + a];
  }
}

// Three short steps with one pass each hold knots and wound strands far better than one step with three passes.
static APART void pastaStep(float H, int s, int sub, int every) {
  if (s % every == 0) pastaRefresh(every * H);
  float h = H / 3, ih = 1.0f / h, ih2 = ih * ih, L = NSET[2], slow = 0.006f * h * NSET[6];
  for (int i = nKin, r = 0; i < nPN; i++) { r = i > nKin && NL[i - 1] > 0 ? (r < 250 ? r + 1 : r) : 0; NRN[i] = r; }
  for (int c = 0; c < 3; c++) {
    pastaPredict(h, (s + (c + 1) / 3.0f) / sub);
    pastaRods(c, (c + s) & 1, ih2); pastaPairs(1, c == 0);
    for (int q = 0; q < ngN; q++) { int i = NG[q]; NP[i] = add3(NP[i], mul3(sub3(add3(ngT, NGO[q]), NP[i]), 0.2f)); }
    pastaSolids(h);
    // what lies on something and barely moves holds still, as static friction would have it
    for (int i = 0; i < nPN; i++) { vec3 d = sub3(NP[i], NQ[i]); if (i >= nKin && NTC[i] > 0) { NTC[i] -= 0.34f; float e = d3(d, d); if (e < slow * slow) { d = mul3(d, e / (slow * slow)); NP[i] = add3(NQ[i], d); } } NV[i] = mul3(d, ih); }
  }
  pastaBed(H);
  // dry pasta gives way at about one and a half per cent of strain in its outer fibre
  if (NSET[1] > 0.5f) for (int i = nKin + 3; i + 3 < nPN; i++) {
    if (NC[i][0] > 0.3f || NRN[i + 3] < 6) continue;
    vec3 d = add3(sub3(NP[i - 3], mul3(NP[i], 2)), NP[i + 3]); float k = len3(d) / (9 * L * L); if (k * NR[i] > 0.0165f * (1 + 6 * NC[i][0])) { NL[i] = 0; nSnap++; i += 3; }
  }
}
static void pastaEnd(float dt) { for (int i = 0; i < nKin; i++) NK0[i] = NK1[i]; for (int i = nKin; i < nPN; i++) { pastaTie(i); if (NL[i] > 0) NL[i] = NSET[2] * (1 + 0.08f * f_min(NC[i][0], NC[i + 1][0])); } }
