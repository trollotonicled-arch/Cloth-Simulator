// ---------------------------------------------------------------------------
// water.c - position based fluid, compiled as part of cloth.c
//
//   * one density iteration per substep, on the same clock as the cloth
//   * walls, floor and colliders add the density they displace, so water rests level against them
//   * particles meet the cloth triangle by triangle and exchange momentum with its vertices;
//     each contact remembers its side, so cloth holds water until it is cut
//   * cloth soaks up water, wicks it along the threads and gets heavier
// ---------------------------------------------------------------------------
#define MAXF 40960
#define NBMAX 48
#define FHASHBITS 15
#define FHASHN (1 << FHASHBITS)
#define MAXFC 131072
#define MAXEMIT 4

static vec4 FP[MAXF + 16] A16;   // position, w = lambda during the density solve
static vec4 FQ[MAXF + 16] A16;   // previous position
static vec4 FV[MAXF + 16] A16;   // velocity, w = seconds spent lying on the floor, < 0 = remove
static vec4 FT[MAXF + 16] A16;   // scratch: sorted copies, position changes
static vec4 FB[MAXF + 16] A16;   // boundary gradient
static vec4 FO[MAXF + 16] A16;   // render position, w = foam (fraction) + crowding (integer part, 0..15)
static vec4 FCP[MAXF + 16] A16;  // contact plane relative to a collider centre
static float FF[MAXF + 16];     // foam
static uint8_t FID[MAXF + 16];  // a constant random number per particle, for the renderer
static int32_t FCI[MAXF + 16];   // collider that owns the plane, -1 = none
static uint8_t FSP[MAXF + 16];   // refreshes left in which the particle seeps through cloth
static int32_t FNN[MAXF + 16], FNB[MAXF * NBMAX] A16;
static int32_t FHS[FHASHN + 4], FCELL[MAXF + 16], FORD[MAXF + 16];
static int nF;

// What each particle is made of. Colours mix as pigments do: absorption and scattering add up, reflectance does not.
static vec4 FK[MAXF + 16] A16;   // absorption r g b and scattering, per millimetre
static vec4 FM[MAXF + 16] A16;   // ln of the viscosity (Pa s), density relative to water, froth 0..1 or -1 for oil, temperature
static float PAINT[8][8];        // composition of what the emitters (0..3), fills (4) and spills (5) bring in
static int paint = 4;
static uint8_t FVE[MAXF + 16];   // 1 + the vessel whose wall is close by
static uint8_t FIN[MAXF + 16];   // the vessel that a drop is in, + 1; 255 none, 0 not known yet
static int into;                 // where drops that are let out now belong
EXPORT(ptrFIN) void *ptrFIN(void) { return FIN; }
EXPORT(waterInto) void waterInto(int k) { into = k; }
    // inner radius of a vessel over its height, 0 where it is closed
static float PST[MAXPC][4];      // colour of the liquid that a piece has been in, 0 while it is dry

static int32_t FCp[MAXFC];       // particle, bit 30 set: on the back of the triangle
static int32_t FTT[MAXT], FTS[MAXT + 1];   // triangles with contacts, and where each one's contacts start
static int nFTT, nFC;
// WT: wetness 0..1, WA: mass of the water layer that moves with a vertex, GS: own mass / effective mass (declared in cloth.c)
static uint8_t WC[MAXV + 16];    // touched by water at the last refresh
static uint8_t WN[2][MAXV + 16];    // particles close by on either side
static vec4 WU[MAXV + 16] A16;       // velocity of the water around a vertex, w = particle count
static float WB[MAXV + 16];          // 1 where water surrounds the cloth
static float LO[MAXV + 16]; static int laden;      // the load of food lying on the cloth
static int wetCloth;             // 1: some vertex is wet, 2: water rests on the cloth

enum {
  WP_SPACING = 0, WP_VISC, WP_COHESION, WP_WEIGHT, WP_SEEP, WP_ABSORB, WP_DRY, WP_GRIP, WP_PUSHX, WP_PUSHZ,
  WP_BUDGET, WP_FLOORLIFE, WP_REACH, WP_PUMP, WP_SOAK, WP_FOAM, WP_WALLGRIP, WP_CLING,
  WP_KEEPX, WP_KEEPZ, WP_KEEPR, WP_MIX, WP_BLEND, WP_COUNT = 32      // KEEP: a round vessel inside the tank that the pump fills and must not drain
};
static float WP[WP_COUNT];
static float TK[8];              // on, x0, y0, z0, x1, rim, z1, wall thickness
static float EMT[MAXEMIT][12];   // on, position, direction, radius, speed, distance since the last layer, spread, layer count

static float FX[MAXF + 16] A16, FY[MAXF + 16] A16, FZ[MAXF + 16] A16;   // sorted coordinates for the search
static float fD, fH, fIH, fIH2, fRho0, fRC;
static uint32_t rndState = 1;
INLINE float rnd(void) { rndState ^= rndState << 13; rndState ^= rndState >> 17; rndState ^= rndState << 5; return (rndState >> 8) * (1.0f / 16777216.0f); }

EXPORT(ptrFP) void *ptrFP(void) { return FP; }
EXPORT(ptrFV) void *ptrFV(void) { return FV; }
EXPORT(ptrFO) void *ptrFO(void) { return FO; }
EXPORT(ptrWP) void *ptrWP(void) { return WP; }
EXPORT(ptrTK) void *ptrTK(void) { return TK; }
EXPORT(ptrEMT) void *ptrEMT(void) { return EMT; }
EXPORT(ptrWT) void *ptrWT(void) { return WT; }
EXPORT(ptrFK) void *ptrFK(void) { return FK; }
EXPORT(ptrFM) void *ptrFM(void) { return FM; }
EXPORT(ptrPAINT) void *ptrPAINT(void) { return PAINT; }
EXPORT(ptrVGI) void *ptrVGI(void) { return VGI; }
EXPORT(ptrPST) void *ptrPST(void) { return PST; }
EXPORT(getNF) int getNF(void) { return nF; }
EXPORT(getMaxF) int getMaxF(void) { return MAXF; }
EXPORT(getNFC) int getNFC(void) { return nFC; }

EXPORT(waterReset) void waterReset(void) {
  nF = nFC = nFTT = 0; rndState = 0x9E3779B1u; wetCloth = 0;
  fD = f_max(WP[WP_SPACING], 0.0035f); fH = 1.8f * fD; fIH = 1.0f / fH; fIH2 = fIH * fIH; fRC = 0.5f * fD;
  fRho0 = 3.45f;                 // kernel sum of a settled block, so that poured volume is kept
  for (int i = 0; i < MAXV + 16; i++) { WT[i] = WA[i] = WB[i] = LO[i] = 0; GS[i] = 1; WC[i] = 0; } laden = 0;
  for (int e = 0; e < MAXEMIT; e++) EMT[e][9] = EMT[e][11] = 0;
  for (int i = MAXF; i < MAXF + 16; i++) { FP[i].x = 1e4f; FP[i].y = 1e4f; FP[i].z = 1e4f; FP[i].w = 0; FB[i] = FP[i]; FB[i].w = 0; FV[i].x = FV[i].y = FV[i].z = FV[i].w = 0; }
}

EXPORT(waterClear) void waterClear(void) { nF = nFC = nFTT = 0; }

static int blocked(float x, float y, float z);
static int waterAdd(float x, float y, float z, float vx, float vy, float vz) {
  if (nF >= MAXF || nF >= (int)WP[WP_BUDGET]) return 0;
  int i = nF++;
  FP[i].x = x; FP[i].y = y; FP[i].z = z; FP[i].w = 0; FF[i] = 0; FQ[i] = FP[i];
  FV[i].x = vx; FV[i].y = vy; FV[i].z = vz; FV[i].w = 0; FCI[i] = -1; FSP[i] = 0; FNN[i] = 0; FVE[i] = 0; FIN[i] = (uint8_t)into; for (int a = 0; a < 4; a++) { (&FK[i].x)[a] = PAINT[paint][a]; (&FM[i].x)[a] = PAINT[paint][4 + a]; } FID[i] = (uint8_t)(rnd() * 255.9f);
  return 1;
}

EXPORT(waterFill) int waterFill(float x0, float y0, float z0, float x1, float y1, float z1, float vx, float vy, float vz, int round) {
  paint = 4; int n0 = nF, nx = (int)((x1 - x0) / fD + 0.5f), ny = (int)((y1 - y0) / fD + 0.5f), nz = (int)((z1 - z0) / fD + 0.5f);
  for (int j = 0; j < ny; j++) for (int k = 0; k < nz; k++) for (int i = 0; i < nx; i++) {
    float x = x0 + (i + 0.5f + (rnd() - 0.5f) * 0.12f) * (x1 - x0) / nx, y = y0 + (j + 0.5f + (rnd() - 0.5f) * 0.12f) * (y1 - y0) / ny, z = z0 + (k + 0.5f + (rnd() - 0.5f) * 0.12f) * (z1 - z0) / nz;
    if (round) { float a = (2 * x - x0 - x1) / (x1 - x0), b = (2 * z - z0 - z1) / (z1 - z0); if (a * a + b * b > 1) continue; }
    if (!blocked(x, y, z)) waterAdd(x, y, z, vx, vy, vz);
  }
  return nF - n0;
}

// Radius of the hollow of a vessel at a height in its own frame.
static float hollow(int id, float y) {
  const float *M = VGM[id]; float t = (y - M[4]) / (M[5] - M[4]) * 63.0f; if (t < 0 || t > 63) return 0;
  int a = (int)t; if (a > 62) a = 62; float f = t - a; return VGI[id][a] * (1 - f) + VGI[id][a + 1] * f;
}
// Fills vessel k between two heights (as shares of its depth).
EXPORT(waterFillVessel) int waterFillVessel(int k, float a, float b) {
  int id = (int)CO[k][1], n0 = nF; const float *M = VGM[id]; float y0 = M[4] + (M[5] - M[4]) * a, y1 = M[4] + (M[5] - M[4]) * b, R = 0, g = fD * 1.0f; paint = 4;
  for (int i = 0; i < 64; i++) R = f_max(R, VGI[id][i]);
  int m = (int)(R / g) + 1; vec3 c = v3(CO[k][5], CO[k][6], CO[k][7]);
  for (float y = y0 + g * 0.5f; y < y1; y += g) { float r = hollow(id, y) - g * 0.55f; for (int j = -m; j <= m; j++) for (int i = -m; i <= m; i++) {
    float x = (i + 0.5f + (rnd() - 0.5f) * 0.1f) * g, z = (j + 0.5f + (rnd() - 0.5f) * 0.1f) * g; if (r <= 0 || x * x + z * z > r * r) continue;
    vec3 p = add3(c, qrot(CO[k] + 8, v3(x, y, z))); if (!blocked(p.x, p.y, p.z)) waterAdd(p.x, p.y, p.z, 0, 0, 0);
  } }
  return nF - n0;
}
EXPORT(waterSpawn) int waterSpawn(float x, float y, float z, float vx, float vy, float vz) { paint = 5; int r = waterAdd(x, y, z, vx, vy, vz); if (r) { float h = 1.0f / (60 * f_max(PR[PR_SUBSTEPS], 1)); FQ[nF - 1].x = x - vx * h; FQ[nF - 1].y = y - vy * h; FQ[nF - 1].z = z - vz * h; } return r; }
// Liquid inside vessel k: particles, highest one, and the mean of what they are made of.
static float VSUM[12];
EXPORT(ptrVSUM) void *ptrVSUM(void) { return VSUM; }
EXPORT(vesselHolds) int vesselHolds(int k) {
  int id = (int)CO[k][1], n = 0; const float *M = VGM[id]; for (int a = 0; a < 12; a++) VSUM[a] = 0; VSUM[8] = -1e9f;
  for (int i = 0; i < nF; i++) {
    vec3 l = qrotInv(CO[k] + 8, v3(FP[i].x - CO[k][5], FP[i].y - CO[k][6], FP[i].z - CO[k][7])); if (l.y < M[4] - 0.002f || l.y > M[5] + fD) continue;
    float r = hollow(id, f_min(l.y, M[5] - 0.0005f)); if (l.x * l.x + l.z * l.z > r * r) continue;
    n++; for (int a = 0; a < 4; a++) { VSUM[a] += (&FK[i].x)[a]; VSUM[4 + a] += (&FM[i].x)[a]; } if (l.y > VSUM[8]) VSUM[8] = l.y;
  }
  for (int a = 0; a < 8; a++) VSUM[a] /= n ? n : 1; return n;
}
// Takes the liquid out of vessel k, for a pan of batter that turns into a cake.
EXPORT(vesselEmpty) void vesselEmpty(int k) {
  int id = (int)CO[k][1]; const float *M = VGM[id];
  for (int i = 0; i < nF; i++) { vec3 l = qrotInv(CO[k] + 8, v3(FP[i].x - CO[k][5], FP[i].y - CO[k][6], FP[i].z - CO[k][7])); if (l.y < M[4] - 0.004f || l.y > M[5] + fD) continue; float r = hollow(id, f_min(l.y, M[5] - 0.0005f)); if (l.x * l.x + l.z * l.z <= r * r) FV[i].w = -1; }
}

INLINE int inTank(float x, float z) { return TK[0] > 0.5f && x > TK[1] && x < TK[4] && z > TK[3] && z < TK[6]; }

INLINE int inKeep(float x, float z) { float a = x - WP[WP_KEEPX], b = z - WP[WP_KEEPZ], r = WP[WP_KEEPR]; return r > 0 && a * a + b * b < r * r; }
// How much water the vessel holds.
EXPORT(waterKept) int waterKept(void) { int n = 0; for (int i = 0; i < nF; i++) n += FV[i].w >= 0 && inKeep(FP[i].x, FP[i].z); return n; }

static int emitted[MAXEMIT];      // drops let out so far, for a measured pour
EXPORT(getEmitted) int getEmitted(int e) { return emitted[e]; }
static void emitWater(float dt, float h) {
  for (int e = 0; e < MAXEMIT; e++) {
    float *E = EMT[e];
    if (E[0] < 0.5f || E[8] <= 0) continue; paint = e;
    E[9] += E[8] * dt;
    vec3 d = v3(E[4], E[5], E[6]), u = f_abs(d.y) < 0.9f ? v3(0, 1, 0) : v3(1, 0, 0), a = x3(u, d);
    a = mul3(a, 1.0f / (len3(a) + 1e-9f)); vec3 b = x3(d, a);
    const float gap = 1.17f * fD;      // a regular grid at rest density: any closer and the jet bursts
    while (E[9] >= gap) {
      E[9] -= gap; E[11] += 1;
      float R = E[7], off = ((int)E[11] & 1) * 0.5f * gap;
      int n = (int)(R / fD) + 1;
      for (int j = -n; j <= n; j++) for (int i = -n; i <= n; i++) {
        float x = (i + (j & 1) * 0.5f) * gap + off, y = j * gap * 0.95f;
        if (x * x + y * y > R * R) continue;
        x += (rnd() - 0.5f) * fD * 0.1f; y += (rnd() - 0.5f) * fD * 0.1f;
        vec3 p = add3(v3(E[1], E[2], E[3]), add3(add3(mul3(a, x), mul3(b, y)), mul3(d, E[9])));
        float sp = E[10];
        vec3 v = add3(mul3(d, E[8]), add3(mul3(a, (rnd() - 0.5f) * sp + x * sp * 4.0f), mul3(b, (rnd() - 0.5f) * sp + y * sp * 4.0f)));
        int at = -1;
        if (waterAdd(p.x, p.y, p.z, v.x, v.y, v.z)) { at = nF - 1; emitted[e]++; }
        else if (WP[WP_PUMP] > 0.5f && nF > 64) {
          // the pump: draw the deepest of a few random particles from the tank
          int best = -1; float by = 1e9f;
          for (int k = 0; k < 6; k++) { int q = (int)(rnd() * nF) % nF; if (FV[q].w >= 0 && inTank(FP[q].x, FP[q].z) && !inKeep(FP[q].x, FP[q].z) && FP[q].y < by && FP[q].y < TK[5]) { by = FP[q].y; best = q; } }
          if (best >= 0) {
            FP[best].x = p.x; FP[best].y = p.y; FP[best].z = p.z; FF[best] = 0; at = best;
            FV[best].x = v.x; FV[best].y = v.y; FV[best].z = v.z; FV[best].w = 0; FCI[best] = -1; FSP[best] = 0;
          }
        }
        // speeds are read back from the last move, so a new particle needs one
        if (at >= 0) { FQ[at].x = p.x - v.x * h; FQ[at].y = p.y - v.y * h; FQ[at].z = p.z - v.z * h; }
      }
    }
  }
}

// ------------------------------------------------------------- neighbours --

INLINE uint32_t fkey(int x, int y, int z) { return ((uint32_t)x + (uint32_t)y * 0x9E3779B1u + (uint32_t)z * 0x5bd1e995u) & (FHASHN - 1); }
#define FCELLSIZE (fH * 1.1f)

// Sort particles by cell, so that neighbours are close in memory, and list everything within reach.
static void waterNeighbours(void) {
  float ih = 1.0f / FCELLSIZE, r2 = FCELLSIZE * FCELLSIZE;
  for (int i = 0; i <= FHASHN; i++) FHS[i] = 0;
  int n = 0;
  for (int i = 0; i < nF; i++) {
    if (FV[i].w < 0) { FCELL[i] = -1; continue; }
    uint32_t k = fkey((int)f_floor(FP[i].x * ih), (int)f_floor(FP[i].y * ih), (int)f_floor(FP[i].z * ih));
    FCELL[i] = (int32_t)k; FHS[k + 1]++; n++;
  }
  for (int i = 0; i < FHASHN; i++) FHS[i + 1] += FHS[i];
  for (int i = 0; i < nF; i++) if (FCELL[i] >= 0) FORD[FHS[FCELL[i]]++] = i;
  for (int i = FHASHN; i > 0; i--) FHS[i] = FHS[i - 1];
  FHS[0] = 0;
  nF = n;
#define PERM(A) do { for (int i = 0; i < n; i++) FT[i] = A[FORD[i]]; for (int i = 0; i < n; i++) A[i] = FT[i]; } while (0)
  PERM(FP); PERM(FQ); PERM(FV); if (WP[WP_MIX] > 0.5f) { PERM(FK); PERM(FM); }
#undef PERM
  for (int i = 0; i < n; i++) FCELL[i] = FSP[FORD[i]];
  for (int i = 0; i < n; i++) { FSP[i] = (uint8_t)FCELL[i]; FX[i] = FF[FORD[i]]; }
  for (int i = 0; i < n; i++) { FF[i] = FX[i]; FCELL[i] = FID[FORD[i]]; }
  for (int i = 0; i < n; i++) { FID[i] = (uint8_t)FCELL[i]; FCELL[i] = FIN[FORD[i]] | FVE[FORD[i]] << 8; }
  for (int i = 0; i < n; i++) { FIN[i] = (uint8_t)(FCELL[i] & 255); FVE[i] = (uint8_t)(FCELL[i] >> 8); }
  for (int i = 0; i < n; i++) { FX[i] = FP[i].x; FY[i] = FP[i].y; FZ[i] = FP[i].z; }
  for (int i = n; i < n + 4 && i < MAXF + 16; i++) FX[i] = FY[i] = FZ[i] = 1e4f;
  // four candidates at a time; a shuffle packs the hits, so there is not a single unpredictable branch
  static uint8_t PACK[16][16] A16;
  if (!PACK[1][1]) for (int m = 0; m < 16; m++) for (int k = 0, o = 0; k < 4; k++) if (m >> k & 1) { for (int c = 0; c < 4; c++) PACK[m][o * 4 + c] = (uint8_t)(k * 4 + c); o++; }
  v128_t r2v = vsplat(r2), zero = vsplat(0), step = wasm_i32x4_make(0, 1, 2, 3);
  for (int s = 0; s < n; s++) {
    v128_t px = vsplat(FX[s]), py = vsplat(FY[s]), pz = vsplat(FZ[s]);
    int cx = (int)f_floor(FX[s] * ih), cy = (int)f_floor(FY[s] * ih), cz = (int)f_floor(FZ[s] * ih), m = 0;
    int32_t *L = FNB + s * NBMAX;
    for (int r = 0; r < 9; r++) {
      uint32_t k0 = fkey(cx - 1, cy + r % 3 - 1, cz + r / 3 - 1);
      int lo = FHS[k0], hi = k0 + 3 <= FHASHN ? FHS[k0 + 3] : FHS[FHASHN];
      for (int wrap = k0 + 3 > FHASHN; wrap >= 0; wrap--, lo = 0, hi = FHS[(k0 + 3) & (FHASHN - 1)]) for (int q = lo; q < hi; q += 4) {
        v128_t dx = vsub(px, wasm_v128_load(FX + q)), dy = vsub(py, wasm_v128_load(FY + q)), dz = vsub(pz, wasm_v128_load(FZ + q));
        v128_t d2 = vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz));
        uint32_t mask = wasm_i32x4_bitmask(wasm_v128_and(wasm_f32x4_lt(d2, r2v), wasm_f32x4_gt(d2, zero)));
        if (hi - q < 4) mask &= (1u << (hi - q)) - 1;
        wasm_v128_store(L + m, wasm_i8x16_swizzle(wasm_i32x4_add(wasm_i32x4_splat(q), step), wasm_v128_load(PACK[mask])));
        m += __builtin_popcount(mask);
        if (m > NBMAX - 4) goto full;
      }
    }
  full:
    FNN[s] = m;
  }
  for (int s = 0; s < n; s++) while (FNN[s] & 3) FNB[s * NBMAX + FNN[s]++] = MAXF;
}

// Four neighbours of i as separate x, y, z lanes.
#define GATHER(A, L, x, y, z, w) \
  v128_t x = vl(A + (L)[0]), y = vl(A + (L)[1]), z = vl(A + (L)[2]), w = vl(A + (L)[3]); TRANSPOSE4(x, y, z, w)
INLINE float hsum(v128_t a) { return wasm_f32x4_extract_lane(a, 0) + wasm_f32x4_extract_lane(a, 1) + wasm_f32x4_extract_lane(a, 2) + wasm_f32x4_extract_lane(a, 3); }

// Kernel sum of the solid half space beyond a plane at distance z, and its slope in units of the pair gradient.
INLINE float planeFill(float z, float *g) {
  float t = z * fIH;
  if (t >= 1) { *g = 0; return 0; }
  if (t < 0) t = 0;
  float t2 = t * t, u = 1 - t2, u2 = u * u;
  *g = 0.76341f * fH * u2 * u2;               // both scale with (H / d)^3
  return 4.58044f * (0.406349f - t * (1 - t2 * (1.333333f - t2 * (1.2f - t2 * (0.571429f - t2 * 0.111111f)))));
}

INLINE float colliderDist(int i, vec3 *n) {
  int k = FCI[i];
  *n = v3(FCP[i].x, FCP[i].y, FCP[i].z);
  return n->x * (FP[i].x - cPos[k][0]) + n->y * (FP[i].y - cPos[k][1]) + n->z * (FP[i].z - cPos[k][2]) - FCP[i].w;
}

static void waterDensity(float h) {
  // W = (1 - r^2/H^2)^3 needs neither roots nor divisions
  v128_t one = vsplat(1), zero = vsplat(0), ih2 = vsplat(fIH2);
  float ir = 1.0f / fRho0, k3 = 6.0f * fIH2 * ir;
  float eps = 0.02f * fH * fH;
  int tank = TK[0] > 0.5f, fl = PR[PR_FLOOR] > 0.5f;
  for (int i = 0; i < nF; i++) {
    v128_t px = vsplat(FP[i].x), py = vsplat(FP[i].y), pz = vsplat(FP[i].z);
    v128_t rho = zero, gx = zero, gy = zero, gz = zero, s2 = zero;
    const int32_t *L = FNB + i * NBMAX;
    for (int k = 0, n = FNN[i]; k < n; k += 4) {
      GATHER(FP, L + k, x, y, z, w);
      v128_t dx = vsub(px, x), dy = vsub(py, y), dz = vsub(pz, z);
      v128_t r2 = vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz));
      v128_t q = wasm_f32x4_pmax(zero, vsub(one, vmul(r2, ih2))), q2 = vmul(q, q);
      rho = vadd(rho, vmul(q2, q)); s2 = vadd(s2, vmul(vmul(q2, q2), r2));
      gx = vadd(gx, vmul(dx, q2)); gy = vadd(gy, vmul(dy, q2)); gz = vadd(gz, vmul(dz, q2));
    }
    float own = 1.0f + hsum(rho), R = 0, g, S = hsum(s2); vec3 b = v3(0, 0, 0);
    // solid matter beyond nearby surfaces counts as if it were water, as full of it as this side is
    float x = FP[i].x, y = FP[i].y, z = FP[i].z;
    if (tank && x > TK[1] && x < TK[4] && z > TK[3] && z < TK[6] && y < TK[5]) {
      R += planeFill(x - TK[1], &g); b.x += g; R += planeFill(TK[4] - x, &g); b.x -= g;
      R += planeFill(z - TK[3], &g); b.z += g; R += planeFill(TK[6] - z, &g); b.z -= g;
      R += planeFill(y - TK[2], &g); b.y += g;
    } else if (fl && y < fH && !(FCI[i] >= 0 && CO[FCI[i]][0] == 6)) { R += planeFill(y, &g); b.y += g; }
    if (FCI[i] >= 0) { vec3 n; float d = colliderDist(i, &n); R += planeFill(d, &g); b = add3(b, mul3(n, g)); }
    if (R > 0) { float f = f_clamp(own / f_max(fRho0 - R, 0.5f), 0, 1); b = mul3(b, f); R *= f; }
    R += own;
    float G0 = hsum(gx) + b.x, G1 = hsum(gy) + b.y, G2 = hsum(gz) + b.z;
    float C = R * ir - 1.0f, lam = 0;
    if (C > 0) lam = 0.35f * C / (k3 * (S + G0 * G0 + G1 * G1 + G2 * G2 + eps));     // under-relaxed: every particle moves at once
    FB[i].x = b.x; FB[i].y = b.y; FB[i].z = b.z; FP[i].w = lam;
  }
  // pull of surface tension and a short push that keeps particles from pairing up
  v128_t vc = vsplat(WP[WP_COHESION] * h * h * 3.0f * fIH), one_d = vsplat(0.3086f), vs_ = vsplat(0.10f), near = vsplat(0.21f);
  float lim = 0.35f * fD, lim2 = lim * lim, m = 1000.0f * fD * fD * fD * WP[WP_WEIGHT];
  for (int i = 0; i < nF; i++) {
    v128_t px = vsplat(FP[i].x), py = vsplat(FP[i].y), pz = vsplat(FP[i].z), li = vsplat(FP[i].w);
    v128_t ax = zero, ay = zero, az = zero, cx = zero, cy = zero, cz = zero;
    const int32_t *L = FNB + i * NBMAX;
    for (int k = 0, n = FNN[i]; k < n; k += 4) {
      GATHER(FP, L + k, x, y, z, lj);
      v128_t dx = vsub(px, x), dy = vsub(py, y), dz = vsub(pz, z);
      v128_t a = vmul(vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz)), ih2);      // (r / H)^2, one spacing is 0.31
      v128_t q = wasm_f32x4_pmax(zero, vsub(one, a));
      v128_t s = vadd(vmul(vadd(li, lj), vmul(q, q)), vmul(vs_, wasm_f32x4_pmax(zero, vsub(near, a))));
      v128_t t = vmul(vc, vmul(q, vsub(a, one_d)));
      cx = vadd(cx, vmul(dx, t)); cy = vadd(cy, vmul(dy, t)); cz = vadd(cz, vmul(dz, t));
      ax = vadd(ax, vmul(dx, s)); ay = vadd(ay, vmul(dy, s)); az = vadd(az, vmul(dz, s));
    }
    float l = FP[i].w, x = FP[i].x, y = FP[i].y, z = FP[i].z, A = hsum(cx), B = hsum(cy), D = hsum(cz);
    if (tank && y < TK[5] && x > TK[1] && x < TK[4] && z > TK[3] && z < TK[6]) {
      // glass attracts water about as much as water does, so it does not bead away from it
      float w = (A < 0 ? x - TK[1] : TK[4] - x) * fIH, v = (D < 0 ? z - TK[3] : TK[6] - z) * fIH;
      if (w < 1) A *= w > 0 ? w : 0; if (v < 1) D *= v > 0 ? v : 0;
    }
    float X = hsum(ax) - A + FB[i].x * l, Y = hsum(ay) - B + FB[i].y * l, Z = hsum(az) - D + FB[i].z * l;
    float q = X * X + Y * Y + Z * Z;
    if (q > lim2) { q = lim / f_sqrt(q); X *= q; Y *= q; Z *= q; }
    FT[i].x = X; FT[i].y = Y; FT[i].z = Z; FT[i].w = 0;
    int k = FCI[i];
    if (l > 0 && k >= 0 && k < MAXCOL && CO[k][20] > 0.5f && !(WP[WP_MIX] > 0.5f)) {       // floating things feel the pressure they displace
      vec3 n; float g, d = colliderDist(i, &n); planeFill(d, &g); g *= l * m;
      cImp[k][0] -= n.x * g; cImp[k][1] -= n.y * g; cImp[k][2] -= n.z * g;
    }
  }
  for (int i = 0; i < nF; i++) vs(FP + i, vadd(vl(FP + i), vl(FT + i)));
}

// Velocity smoothing (viscosity) and trapped air (foam), once per neighbour refresh.
static void waterViscosity(float dt) {
  v128_t one = vsplat(1), zero = vsplat(0), ih2 = vsplat(fIH2);
  float vis = WP[WP_VISC], keep = 1.0f - f_min(dt * 0.9f, 1.0f), fk = WP[WP_FOAM] * dt;
  int its = vis > 60 ? 3 : vis > 20 ? 2 : 1;
  float b = vis * dt / its; b = b / (1 + b);
  int mix = WP[WP_MIX] > 0.5f; if (mix) { float m = -20; for (int i = 0; i < nF; i++) m = f_max(m, FM[i].x); its = m > -0.5f ? 3 : m > -4.0f ? 2 : 1; }
  for (int it = 0; it < its; it++) {
    for (int i = 0; i < nF; i++) {
      v128_t px = vsplat(FP[i].x), py = vsplat(FP[i].y), pz = vsplat(FP[i].z), qx = vsplat(FV[i].x), qy = vsplat(FV[i].y), qz = vsplat(FV[i].z);
      v128_t sx = zero, sy = zero, sz = zero, sw = zero, air = zero;
      const int32_t *L = FNB + i * NBMAX;
      for (int k = 0, n = FNN[i]; k < n; k += 4) {
        GATHER(FP, L + k, x, y, z, w);
        GATHER(FV, L + k, u, v, t, e);
        v128_t dx = vsub(px, x), dy = vsub(py, y), dz = vsub(pz, z), du = vsub(u, qx), dv = vsub(v, qy), dt_ = vsub(t, qz);
        v128_t q = wasm_f32x4_pmax(zero, vsub(one, vmul(vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz)), ih2)));
        sx = vadd(sx, vmul(du, q)); sy = vadd(sy, vmul(dv, q)); sz = vadd(sz, vmul(dt_, q)); sw = vadd(sw, q);
        air = vadd(air, vmul(wasm_f32x4_pmax(zero, vadd(vmul(du, dx), vadd(vmul(dv, dy), vmul(dt_, dz)))), q));      // closing speed times distance
      }
      float W = hsum(sw), iw = W > 1e-6f ? 1.0f / W : 0, calm = 0;
      if (it == 0) {
        float a = f_clamp((hsum(air) * iw / fD - 0.22f) * 1.6f, 0, 1), sp2 = FV[i].x * FV[i].x + FV[i].y * FV[i].y + FV[i].z * FV[i].z;
        float froth = mix ? f_max(FM[i].z, 0) : 0.2f; FF[i] = f_min(FF[i] * (mix ? 1.0f - (1.0f - keep) * (1.6f - 1.5f * froth) : keep) + a * f_min(sp2 * 0.5f, 1) * fk * (mix ? 0.15f + 1.4f * froth : 1), 1);
        calm = 0.35f * f_max(0, 1.0f - sp2 * 60.0f);       // still water comes to rest instead of simmering
      }
      if (mix) { float m = f_exp(FM[i].x) * 1.0e-3f / (fD * fD * FM[i].y) * 6.0f * dt / its; b = m / (1 + m); }      // kinematic viscosity over the spacing squared
      float bi = (b + calm * (1 - b)) * iw;
      FT[i].x = FV[i].x + hsum(sx) * bi; FT[i].y = FV[i].y + hsum(sy) * bi; FT[i].z = FV[i].z + hsum(sz) * bi; FT[i].w = FV[i].w;
    }
    for (int i = 0; i < nF; i++) FV[i] = FT[i];
  }
}

// Neighbours trade what they are made of, faster where they slide past each other: a stirred drink evens out, a still
// one keeps its layers. Every trade is symmetric, so nothing is gained or lost. Light liquids rise through heavy ones.
static void layers(float dt) {
  // Drops at rest are packed too tightly to slip past each other, so a light one under a heavy one changes places with it,
  // as fast as a centimetre of it would rise: held back by inertia when thin and by friction when thick.
  float g = PR[PR_GRAVITY]; if (g < 0.1f) return; static uint8_t moved[MAXF + 16]; for (int i = 0; i < nF; i++) moved[i] = 0;
  for (int i = 0; i < nF; i++) {
    if (moved[i] || FNN[i] < 6) continue; int best = -1; float most = 0.012f; const int32_t *L = FNB + i * NBMAX;
    for (int k = 0, n = FNN[i] < NBMAX ? FNN[i] : NBMAX; k < n; k++) {
      int j = L[k]; if (j >= nF || moved[j]) continue; float dy = FP[j].y - FP[i].y, dx = FP[j].x - FP[i].x, dz = FP[j].z - FP[i].z, d = FM[j].y - FM[i].y; if (dy < 0.35f * fD || dy > 1.6f * fD || dx * dx + dz * dz > dy * dy * 1.5f) continue;
      if (d > most) { most = d; best = j; }
    }
    if (best < 0) continue; float mu = f_exp(f_max(FM[i].x, FM[best].x)), thin = f_sqrt(most * g * 0.01f), thick = most * 1000.0f * g * 1e-4f / (6.0f * mu), v = thin * thick / (thin + thick);
    if (rnd() > f_min(v * dt / fD, 0.6f)) continue;
    vec4 t = FK[i]; FK[i] = FK[best]; FK[best] = t; t = FM[i]; FM[i] = FM[best]; FM[best] = t; moved[i] = moved[best] = 1;
  }
}

static void waterMix(float dt) {
  v128_t one = vsplat(1), zero = vsplat(0), ih2 = vsplat(fIH2), D0 = vsplat(dt * (0.05f + WP[WP_BLEND])), D1 = vsplat(dt * 0.55f / fD), cap = vsplat(0.5f);
  float iw = 1.0f / 5.5f, g = PR[PR_GRAVITY] * dt; static vec4 T2[MAXF + 16] A16; static float ease[MAXF + 16]; for (int i = 0; i < nF; i++) ease[i] = 1.0f / (1.0f + 2.0f * f_exp(FM[i].x));      // honey stays a thread for a while
  for (int i = 0; i < nF; i++) {
    v128_t px = vsplat(FP[i].x), py = vsplat(FP[i].y), pz = vsplat(FP[i].z), qx = vsplat(FV[i].x), qy = vsplat(FV[i].y), qz = vsplat(FV[i].z), oil = vsplat(FM[i].z < -0.5f ? 1.0f : 0.0f);
    v128_t k0 = vl(FK + i), m0 = vl(FM + i), dk = zero, dm = zero, rho = zero, sw = zero;
    const int32_t *L = FNB + i * NBMAX;
    for (int k = 0, n = FNN[i]; k < n; k += 4) {
      GATHER(FP, L + k, x, y, z, w); GATHER(FV, L + k, u, v, t, e);
      v128_t dx = vsub(px, x), dy = vsub(py, y), dz = vsub(pz, z), du = vsub(u, qx), dv = vsub(v, qy), dw = vsub(t, qz);
      v128_t q = wasm_f32x4_pmax(zero, vsub(one, vmul(vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz)), ih2)));
      v128_t s = wasm_f32x4_sqrt(vadd(vadd(vmul(du, du), vmul(dv, dv)), vmul(dw, dw)));
      v128_t r = vmul(q, wasm_f32x4_pmin(cap, vadd(D0, vmul(s, D1)))); float R[4] A16, Q_[4] A16; wasm_v128_store(R, r); wasm_v128_store(Q_, q);
      for (int c = 0; c < 4; c++) { int j = L[k + c]; if (Q_[c] <= 0) continue; float same = (FM[j].z < -0.5f) == (FM[i].z < -0.5f) ? f_min(ease[i], ease[j]) : 0.0f; v128_t f = vsplat(R[c] * iw * same); dk = vadd(dk, vmul(vsub(vl(FK + j), k0), f)); dm = vadd(dm, vmul(vsub(vl(FM + j), m0), f)); rho = vadd(rho, vsplat(FM[j].y * Q_[c])); sw = vadd(sw, vsplat(Q_[c])); }
    }
    vs(FT + i, vadd(k0, dk)); vs(T2 + i, vadd(m0, dm));
    float W = wasm_f32x4_extract_lane(sw, 0); (void)oil;
    if (W > 1.0f) { float mean = wasm_f32x4_extract_lane(rho, 0) / W; FV[i].y += f_clamp((mean - FM[i].y) / FM[i].y, -0.5f, 0.5f) * g * 1.6f; }
  }
  for (int i = 0; i < nF; i++) { FK[i] = FT[i]; FM[i] = T2[i]; }
  layers(dt);
  if (HEAT[0] > 0.5f) for (int i = 0; i < nF; i++) {
    float r2 = sqr(FP[i].x - HEAT[4]) + sqr(FP[i].z - HEAT[5]); if (r2 > HEAT[2] * HEAT[2]) continue;
    if (FP[i].y < HEAT[1]) FM[i].w = f_min(FM[i].w + (HEAT[3] - FM[i].w) * dt * HEAT[6], 101);
    if (FM[i].w > 96) { if (rnd() < dt * 5) { FV[i].y += 0.35f + 0.5f * rnd(); FV[i].x += (rnd() - 0.5f) * 0.3f; FV[i].z += (rnd() - 0.5f) * 0.3f; FF[i] = f_min(FF[i] + 0.25f, 1); } }
    else FM[i].w -= dt * 0.02f * (FM[i].w - 20) * (FNN[i] < 24);
  }
}

// ------------------------------------------------------------------ solids --

// Is there an object where water is about to be put?
static int blocked(float x, float y, float z) {
  for (int k = 0; k < nCol; k++) {
    const float *c = CO[k]; vec3 n;
    if (c[25] < 0.5f || c[27] > 0.5f || c[0] == 6) continue;
    if (shapeDist(c, qrotInv(c + 8, v3(x - c[5], y - c[6], z - c[7])), &n) < fRC) return 1;
  }
  return 0;
}

static void refreshWaterSolids(float skin) {
  for (int i = 0; i < nF; i++) FCI[i] = -1;
  for (int k = 0; k < nCol; k++) {
    const float *c = CO[k];
    if (c[25] < 0.5f || c[27] > 1.5f || c[0] == 6) continue;            // the tank keeps its own glass
    float R = cRad[k] + skin, R2 = R * R;
    v128_t cpv = wasm_f32x4_make(cPos[k][0], cPos[k][1], cPos[k][2], 0);
    int sphere = (int)c[0] == 0, base = c[27] > 0.5f;
    for (int i = 0; i < nF; i++) {
      v128_t dv = vsub(vl(FP + i), cpv);
      float l2 = dot3(dv, dv);
      if (l2 > R2 || (base && inTank(FP[i].x, FP[i].z))) continue;
      vec3 rel = v3(FP[i].x - cPos[k][0], FP[i].y - cPos[k][1], FP[i].z - cPos[k][2]), n; float d;
      if (sphere) { float l = f_sqrt(l2) + 1e-12f; n = mul3(rel, 1.0f / l); d = l - c[1]; }
      else { d = shapeDist(c, qrotInv(cRot[k], rel), &n); if (d > skin) continue; n = qrot(cRot[k], n); }
      if (FCI[i] >= 0) { vec3 o; if (colliderDist(i, &o) <= d) continue; }
      FCI[i] = k; FCP[i].x = n.x; FCP[i].y = n.y; FCP[i].z = n.z; FCP[i].w = d3(n, rel) - d;
    }
  }
}

// In a glass or a bowl a ball is as large as the liquid is deep, so its lift is worked out from the level around it.
static void waterBalls(void) {
  int mix = WP[WP_MIX] > 0.5f;
  for (int k = 0; k < nCol; k++) {
    float *L = BLQ[k], was = L[1]; const float *c = CO[k]; L[1] = 0; if (!mix || c[20] < 0.5f || c[25] < 0.5f) continue;
    float R = c[1] + 1.8f * fD, top[8], u[3] = {0, 0, 0}, rho = 0, mu = 0; int n = 0, sect = 0; for (int a = 0; a < 8; a++) top[a] = -1e9f;
    for (int i = 0; i < nF; i++) {
      float x = FP[i].x - cPos[k][0], y = FP[i].y - cPos[k][1], z = FP[i].z - cPos[k][2]; if (x * x + y * y + z * z > R * R) continue;
      int a = (x > 0) | (z > 0) << 1 | (f_abs(x) > f_abs(z)) << 2; if (FNN[i] >= 14 && y + 0.5f * fD > top[a]) top[a] = y + 0.5f * fD;
      n++; u[0] += FV[i].x; u[1] += FV[i].y; u[2] += FV[i].z; rho += FM[i].y; mu += FM[i].x;
    }
    float lv = 0; for (int a = 0; a < 8; a++) if (top[a] > -1e8f) { sect++; lv += top[a]; } if (!n || !sect) continue;
    float in = 1.0f / n, l = cPos[k][1] + lv / sect; L[2] = u[0] * in; L[3] = u[1] * in; L[4] = u[2] * in; L[5] = 1000 * rho * in; L[6] = f_exp(mu * in); L[1] = f_min(sect / 5.0f, 1); L[0] = was > 0 && f_abs(l - L[0]) < 0.05f ? L[0] + (l - L[0]) * 0.35f : l;
  }
}

// Pieces of food close to the liquid, found through the hash grid, and what the liquid does around each of them.
static void waterPieces(float dt) {
  float ih = 1.0f / FCELLSIZE, near = 1.8f * fD, mp = 1000.0f * fD * fD * fD; int mix = WP[WP_MIX] > 0.5f;
  for (int p = 0; p < nPc; p++) {
    float *L = PLQ[p]; if (FD[p][PB_ON] < 0.5f) continue;
    float nWas = L[6], *D = PDR[p]; vec3 back = v3(0, 0, 0);
    if (nWas > 0) { float f = 1.0f / (nWas * mp * f_max(L[5] * 0.001f, 0.5f)); back = v3(f_clamp(D[0] * f, -0.4f, 0.4f), f_clamp(D[1] * f, -0.4f, 0.4f), f_clamp(D[2] * f, -0.4f, 0.4f)); }
    D[0] = D[1] = D[2] = 0;
    int k = MAXCOL + p; vec3 c = v3(cPos[k][0], cPos[k][1], cPos[k][2]); float skin = fRC + 0.004f + (1.2f + len3(v3(cVel[k][0], cVel[k][1], cVel[k][2]))) * dt, R = cRad[k] + f_max(skin, near), R2 = R * R;
    float top[8], u[3] = {0, 0, 0}, rho = 0, mu = 0, heat = 0, take = f_min(L[9] * dt, 0.5f); vec4 col = {0, 0, 0, 0}; int n = 0; for (int a = 0; a < 8; a++) top[a] = -1e9f;
    int x0 = (int)f_floor((c.x - R) * ih), x1 = (int)f_floor((c.x + R) * ih), y0 = (int)f_floor((c.y - R) * ih), y1 = (int)f_floor((c.y + R) * ih), z0 = (int)f_floor((c.z - R) * ih), z1 = (int)f_floor((c.z + R) * ih);
    for (int z = z0; z <= z1; z++) for (int y = y0; y <= y1; y++) {
      uint32_t k0 = fkey(x0, y, z), k1 = k0 + (uint32_t)(x1 - x0) + 1; int s = FHS[k0], e = FHS[k1 <= FHASHN ? k1 : FHASHN];
      for (int wrap = k1 > FHASHN; wrap >= 0; wrap--, s = 0, e = FHS[k1 & (FHASHN - 1)]) for (int i = s; i < e; i++) {
        vec3 r = v3(FP[i].x - c.x, FP[i].y - c.y, FP[i].z - c.z); if (d3(r, r) > R2) continue;
        vec3 m; float d = pieceDist(p, qrotInv(cRot[k], r), &m);
        if (d < near) {
          int a = (r.x > 0) | (r.z > 0) << 1 | (f_abs(r.x) > f_abs(r.z)) << 2; if (FNN[i] >= 16 && r.y + 0.5f * fD > top[a]) top[a] = r.y + 0.5f * fD;
          n++; u[0] += FV[i].x; u[1] += FV[i].y; u[2] += FV[i].z; if (mix) { rho += FM[i].y; mu += FM[i].x; col.x += FK[i].x; col.y += FK[i].y; col.z += FK[i].z; col.w += FK[i].w; heat += FM[i].w; FM[i].w += (L[10] - FM[i].w) * take; }
          FV[i].x += back.x; FV[i].y += back.y; FV[i].z += back.z;
        }
        if (d > skin) continue; m = qrot(cRot[k], m);
        if (FCI[i] >= 0) { vec3 o; if (colliderDist(i, &o) <= d) continue; }
        FCI[i] = k; FCP[i].x = m.x; FCP[i].y = m.y; FCP[i].z = m.z; FCP[i].w = d3(m, r) - d;
      }
    }
    int sect = 0; float lv = 0; for (int a = 0; a < 8; a++) if (top[a] > -1e8f) { sect++; lv += top[a]; }
    L[6] = n; if (!n) { L[1] = 0; FD[p][PB_WET] = f_max(0, FD[p][PB_WET] - dt * 0.05f); continue; }
    float in = 1.0f / n; L[2] = u[0] * in; L[3] = u[1] * in; L[4] = u[2] * in; L[5] = 1000.0f * (mix ? rho * in : WP[WP_WEIGHT]); L[7] = mix ? f_exp(mu * in) : 0.001f * (1 + WP[WP_VISC]); L[8] = mix ? heat * in : 20;
    // a level seen from few sides is a splash, not a pool
    L[1] = sect ? f_min(sect / 5.0f, 1) * f_min(n / 5.0f, 1) : 0; if (sect) { float l = c.y + lv / sect; L[0] = nWas > 0 && f_abs(l - L[0]) < 0.05f ? L[0] + (l - L[0]) * 0.35f : l; }
    // a few drops wet only the share of the skin that they cover
    float size = 0.02f; for (int a = 0; a < 6; a++) size -= (size - FD[p][PB_VOL] / (size * size)) / 3; float cover = f_min(1, 0.17f * n * fD * fD / (size * size)), *wet = &FD[p][PB_WET]; *wet = *wet < cover ? f_min(cover, *wet + dt * 4) : f_max(cover, *wet - dt * 0.05f); if (mix) { float f = f_min(dt * 1.2f, 1); PST[p][0] += (col.x * in - PST[p][0]) * f; PST[p][1] += (col.y * in - PST[p][1]) * f; PST[p][2] += (col.z * in - PST[p][2]) * f; PST[p][3] += (col.w * in - PST[p][3]) * f; }
  }
}

// Whether a point lies in the hollow of a vessel, below its rim.
INLINE int inHollow(int id, vec3 l) { return l.y > VGM[id][4] && l.y < VGM[id][5] && l.x * l.x + l.z * l.z < hollow(id, l.y) * hollow(id, l.y); }

// Which drops are close enough to a vessel to reach its wall before the next refresh, and which vessel each one is in.
static void refreshVessels(float dt) {
  for (int i = 0; i < nF; i++) { FVE[i] = FIN[i] && FIN[i] < 255 ? 0 : FVE[i] ? 254 : 0; if (FIN[i] && FIN[i] < 255) { int k = FIN[i] - 1; if (k >= nCol || CO[k][0] != 6 || CO[k][25] < 0.5f) FIN[i] = 255; } }
  for (int k = 0; k < nCol; k++) {
    const float *c = CO[k]; if (c[0] != 6 || c[25] < 0.5f) continue; int id = (int)c[1]; float R = cRad[k] + 2 * fD, rim = VGM[id][5]; vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]);
    for (int i = 0; i < nF; i++) {
      vec3 r = v3(FP[i].x - cp.x, FP[i].y - cp.y, FP[i].z - cp.z), n, l; int in = FIN[i] == k + 1; if (!in && d3(r, r) > R * R) continue; l = qrotInv(cRot[k], r);
      if (in && l.y >= rim && !underLid(k)) { FIN[i] = 255; in = 0; }      // over the rim and gone
      else if (!in && inHollow(id, l) && (FIN[i] == 0 || FVE[i] == 0)) { FIN[i] = (uint8_t)(k + 1); in = 1; }      // it fell in through the opening, clear of the wall
      float d = in ? wellDist(id, l, &n) : vesselDist(id, l, &n), sp = f_sqrt(FV[i].x * FV[i].x + FV[i].y * FV[i].y + FV[i].z * FV[i].z), near = 2.0f * fRC + 0.5f * fD + 0.002f + (sp + 0.6f) * 1.4f * dt;
      if (in && underLid(k)) d = f_min(d, rim - l.y);
      if (d > near) continue; if (in || !FVE[i] || FVE[i] == 254 || d < fD) if (!(FVE[i] && FIN[i] == FVE[i])) FVE[i] = (uint8_t)(k + 1);
      if (d < fH && !(FCI[i] >= 0)) { n = qrot(cRot[k], n); FCI[i] = k; FCP[i].x = n.x; FCP[i].y = n.y; FCP[i].z = n.z; FCP[i].w = d3(n, r) - d; }
    }
  }
  for (int i = 0; i < nF; i++) { if (FVE[i] == 254) FVE[i] = 0; if (!FIN[i]) FIN[i] = 255; }
}

// Walls of glasses and bowls are only millimetres thick, so they are tested against the real shape in every substep.
// Being pushed out of an overlap must not turn into speed: along the normal a drop leaves no faster than the surface moves.
INLINE void settleSpeed(int i, vec3 n, vec3 sv, float dt) {
  float e = (FP[i].x - FQ[i].x) * n.x + (FP[i].y - FQ[i].y) * n.y + (FP[i].z - FQ[i].z) * n.z - f_max(d3(sv, n), 0) * dt - 0.03f * dt;
  if (e > 0) { FQ[i].x += n.x * e; FQ[i].y += n.y * e; FQ[i].z += n.z * e; }
}

static void vesselSolve(float dt) {
  float rc = fRC, grip = f_min(WP[WP_WALLGRIP], 1.0f);
  for (int i = 0; i < nF; i++) {
    if (!FVE[i]) continue; int k = FVE[i] - 1, id = (int)CO[k][1]; vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]), l = qrotInv(cRot[k], v3(FP[i].x - cp.x, FP[i].y - cp.y, FP[i].z - cp.z)), n;
    float d, rim = VGM[id][5]; int lid = underLid(k), in = FIN[i] == k + 1;
    if (in && l.y >= rim && !lid) { FIN[i] = 255; in = 0; }
    if (!in && l.y < rim && inHollow(id, l)) { vec3 l0 = qrotInv(cRot[k], v3(FQ[i].x - cp.x, FQ[i].y - cp.y, FQ[i].z - cp.z)); if (l0.y > rim - 0.002f) { FIN[i] = (uint8_t)(k + 1); in = 1; } }
    if (in) {      // the hollow holds it, whatever pushes; only over the rim is there a way out
      if (lid && l.y > rim - rc) { l.y = rim - rc; float s = l.x * l.x + l.z * l.z, m = VGI[id][63] - rc; if (s > m * m) { s = m / f_sqrt(s); l.x *= s; l.z *= s; } d = 0; n = v3(0, -1, 0); if (wellDist(id, l, &n) >= rc) n = v3(0, -1, 0); }
      else d = wellDist(id, l, &n);
      if (d >= rc) continue;
      for (int t = 0; t < 4; t++) { l = add3(l, mul3(n, rc - d)); vec3 m; float e = wellDist(id, l, &m); if (e >= 0.7f * rc || (t && l.y >= rim)) break; d = e; n = m; }
    } else {
      d = vesselDist(id, l, &n);
      if (d >= rc) { if (!inHollow(id, l) || l.y > rim - rc) continue; d = -1; }      // a long shove took it right through the wall
      if (d < 0.2f * rc) {      // deep: make sure that it leaves on the side it came from
        vec3 l0 = qrotInv(cRot[k], v3(FQ[i].x - cp.x, FQ[i].y - cp.y, FQ[i].z - cp.z)), n0; float d0 = vesselDist(id, l0, &n0); if (d == -1 || d3(n, n0) < (d < 0 && d0 > 0 ? 0.75f : 0.2f)) { l = l0; n = n0; d = f_min(d0, rc); }
      }
      l = add3(l, mul3(n, rc - d));
    }
    vec3 w = qrot(cRot[k], l), nw = qrot(cRot[k], n), sv = x3(v3(cAng[k][0], cAng[k][1], cAng[k][2]), w);
    vec3 p = add3(cp, w), t = v3(p.x - FQ[i].x - (sv.x + cVel[k][0]) * dt, p.y - FQ[i].y - (sv.y + cVel[k][1]) * dt, p.z - FQ[i].z - (sv.z + cVel[k][2]) * dt); t = sub3(t, mul3(nw, d3(t, nw)));
    float g = 0.012f + grip * 0.25f; if (WP[WP_MIX] > 0.5f) g += f_min(f_exp(FM[i].x) * 0.06f, 0.35f);
    FP[i].x = p.x - t.x * g; FP[i].y = p.y - t.y * g; FP[i].z = p.z - t.z * g;
    settleSpeed(i, nw, v3(sv.x + cVel[k][0], sv.y + cVel[k][1], sv.z + cVel[k][2]), dt);
  }
}

static void waterSolids(float dt) {
  int tank = TK[0] > 0.5f, fl = PR[PR_FLOOR] > 0.5f;
  float rc = fRC, x0 = TK[1] + rc, y0 = TK[2] + rc, z0 = TK[3] + rc, x1 = TK[4] - rc, z1 = TK[6] - rc, rim = TK[5], th = TK[7];
  float m = 1000.0f * fD * fD * fD * WP[WP_WEIGHT], grip = f_min(WP[WP_WALLGRIP], 1.0f), slip = 1.0f - grip * 0.25f;
  for (int i = 0; i < nF; i++) {
    int k = FCI[i];
    if (k >= 0 && CO[k][0] != 6) {
      vec3 n; float d = colliderDist(i, &n) - rc;
      if (d > 0 && d < rc * 0.9f) { float c = f_min(WP[WP_CLING] * 50.0f * dt * dt, d * 0.2f); FP[i].x -= n.x * c; FP[i].y -= n.y * c; FP[i].z -= n.z * c; }
      if (d < 0) {
        if (k >= MAXCOL) d = f_max(d, -0.45f * fD);      // food nudges a drop out of the way over a few steps
        FP[i].x -= n.x * d; FP[i].y -= n.y * d; FP[i].z -= n.z * d;
        vec3 rel = v3(FP[i].x - cPos[k][0], FP[i].y - cPos[k][1], FP[i].z - cPos[k][2]);
        vec3 sv = x3(v3(cAng[k][0], cAng[k][1], cAng[k][2]), rel);
        vec3 t = v3(FP[i].x - FQ[i].x - (sv.x + cVel[k][0]) * dt, FP[i].y - FQ[i].y - (sv.y + cVel[k][1]) * dt, FP[i].z - FQ[i].z - (sv.z + cVel[k][2]) * dt);
        t = sub3(t, mul3(n, d3(t, n)));
        float g = grip * 0.25f + 0.01f;
        FP[i].x -= t.x * g; FP[i].y -= t.y * g; FP[i].z -= t.z * g;
        if (k >= MAXCOL) settleSpeed(i, n, v3(sv.x + cVel[k][0], sv.y + cVel[k][1], sv.z + cVel[k][2]), dt);
        if (CO[k][20] > 0.5f && k < MAXCOL && !(WP[WP_MIX] > 0.5f)) for (int a = 0; a < 3; a++) cImp[k][a] += (a == 0 ? n.x * d + t.x * g : a == 1 ? n.y * d + t.y * g : n.z * d + t.z * g) * m;
      }
    }
    float floorY = fl ? rc : -1e9f;
    if (tank) {
      float X = FQ[i].x, Z = FQ[i].z;
      int in = X > TK[1] && X < TK[4] && Z > TK[3] && Z < TK[6];
      if (in) {
        if (FP[i].y < rim) {
          int hit = 0;
          if (FP[i].x < x0) { FP[i].x = x0; hit = 1; } else if (FP[i].x > x1) { FP[i].x = x1; hit = 1; }
          if (FP[i].z < z0) { FP[i].z = z0; hit = 1; } else if (FP[i].z > z1) { FP[i].z = z1; hit = 1; }
          if (hit) { FP[i].x = FQ[i].x + (FP[i].x - FQ[i].x) * slip; FP[i].y = FQ[i].y + (FP[i].y - FQ[i].y) * slip; FP[i].z = FQ[i].z + (FP[i].z - FQ[i].z) * slip; }
        }
        floorY = y0;
      } else if (FP[i].y < rim + rc) {
        // over the rim or outside: the wall is solid from this side too
        float a = TK[1] - th - rc - FP[i].x, b = FP[i].x - (TK[4] + th + rc), c = TK[3] - th - rc - FP[i].z, d = FP[i].z - (TK[6] + th + rc);
        if (a < 0 && b < 0 && c < 0 && d < 0) {
          float e = f_max(f_max(a, b), f_max(c, d));
          if (FQ[i].y >= rim && FP[i].y - rim > -rc * 2) { FP[i].y = rim + rc; FP[i].x += (FP[i].x > (TK[1] + TK[4]) * 0.5f ? 1 : -1) * 1e-4f; }   // balanced on the edge
          else if (e == a) FP[i].x += a; else if (e == b) FP[i].x -= b; else if (e == c) FP[i].z += c; else FP[i].z -= d;
        }
      }
    }
    if (FP[i].y < floorY) {
      FP[i].y = floorY;
      float g = (floorY == y0 ? 0.01f : 0.03f) + grip * 0.25f;
      FP[i].x -= (FP[i].x - FQ[i].x) * g; FP[i].z -= (FP[i].z - FQ[i].z) * g;
    }
  }
}

// ------------------------------------------------------------------- cloth --

// Pressure pushes a layer of water along with the cloth. Giving that layer's mass to the vertices keeps
// light fabric and heavy water stable; gravity still only acts on what the cloth itself weighs.
static void clothMass(void) {
  float s = PR[PR_SPACING], minA = s * s * 0.12f, rho = f_max(PR[PR_DENSITY], 0.005f), soak = WP[WP_SOAK];
  for (int i = 0; i < nV; i++) {
    if (FL[i] & F_PIN) continue;
    float m = f_max(MA[i], minA) * rho * (1.0f + soak * WT[i]), M = m + WA[i] + LO[i];
    P[i].w = 1.0f / M; GS[i] = m / M;
  }
}

// An apple outweighs the few points of cloth under it five thousand times over. While it lies on them they carry a share
// of its mass, so that the pull of the whole sheet reaches it.
static void foodLoad(void) {
  static int n[MAXPC]; int any = 0; float th = PR[PR_THICK] + 0.0015f; for (int k = 0; k < nPc; k++) n[k] = 0;
  for (int pass = 0; pass < 2; pass++) for (int i = 0; i < nV; i++) {
    int k = CI[i] - MAXCOL, on = 0; if (k >= 0 && k < nPc && !(FL[i] & F_PIN)) { const float *c = cPos[k + MAXCOL]; on = CP[i].x * (P[i].x - c[0]) + CP[i].y * (P[i].y - c[1]) + CP[i].z * (P[i].z - c[2]) - CP[i].w < th; }
    if (!pass) { if (on) n[k]++; continue; }
    if (on) { LO[i] += (f_min(0.6f * FD[k][PB_MASS] / n[k], 0.01f) - LO[i]) * 0.5f; any = 1; } else if (LO[i] > 0) { LO[i] = LO[i] < 1e-6f ? 0 : LO[i] * 0.7f; any = 1; }
  }
  if (any || laden) clothMass(); laden = any;
}

INLINE void closestOnTri(vec3 p, vec3 a, vec3 b, vec3 c, float *u, float *w) {
  // barycentric coordinates (of b and c) of the closest point; Ericson, Real-Time Collision Detection 5.1.5
  vec3 ab = sub3(b, a), ac = sub3(c, a), ap = sub3(p, a);
  float d1 = d3(ab, ap), d2 = d3(ac, ap);
  if (d1 <= 0 && d2 <= 0) { *u = 0; *w = 0; return; }
  vec3 bp = sub3(p, b); float d3_ = d3(ab, bp), d4 = d3(ac, bp);
  if (d3_ >= 0 && d4 <= d3_) { *u = 1; *w = 0; return; }
  float vc = d1 * d4 - d3_ * d2;
  if (vc <= 0 && d1 >= 0 && d3_ <= 0) { *u = d1 / (d1 - d3_ + 1e-20f); *w = 0; return; }
  vec3 cp = sub3(p, c); float d5 = d3(ab, cp), d6 = d3(ac, cp);
  if (d6 >= 0 && d5 <= d6) { *u = 0; *w = 1; return; }
  float vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { *u = 0; *w = d2 / (d2 - d6 + 1e-20f); return; }
  float va = d3_ * d6 - d5 * d4;
  if (va <= 0 && d4 - d3_ >= 0 && d5 - d6 >= 0) { *w = (d4 - d3_) / (d4 - d3_ + d5 - d6 + 1e-20f); *u = 1 - *w; return; }
  float den = 1.0f / (va + vb + vc + 1e-30f); *u = vb * den; *w = vc * den;
}

static void refreshWaterCloth(float dt) {
  nFC = nFTT = 0;
  float ih = 1.0f / FCELLSIZE, seep = WP[WP_SEEP] * dt, side = 0.3f * fD;
  float lo[3] = {1e9f, 1e9f, 1e9f}, hi[3] = {-1e9f, -1e9f, -1e9f};
  for (int i = 0; i < nF; i++) {
    lo[0] = f_min(lo[0], FP[i].x); lo[1] = f_min(lo[1], FP[i].y); lo[2] = f_min(lo[2], FP[i].z);
    hi[0] = f_max(hi[0], FP[i].x); hi[1] = f_max(hi[1], FP[i].y); hi[2] = f_max(hi[2], FP[i].z);
    if (FSP[i]) FSP[i]--;
  }
  for (int i = 0; i < nV; i++) { WC[i] = WN[0][i] = WN[1][i] = 0; WU[i].x = WU[i].y = WU[i].z = WU[i].w = 0; }
  for (int t = 0; t < nT; t++) {
    int ia = TR[t * 3], ib = TR[t * 3 + 1], ic = TR[t * 3 + 2];
    vec3 a = v3(P[ia].x, P[ia].y, P[ia].z), b = v3(P[ib].x, P[ib].y, P[ib].z), c = v3(P[ic].x, P[ic].y, P[ic].z);
    float sp = f_sqrt(V[ia].x * V[ia].x + V[ia].y * V[ia].y + V[ia].z * V[ia].z);
    float M = f_min(fRC + (0.7f + sp) * dt, 2.0f * fD);
    float x0 = f_min(a.x, f_min(b.x, c.x)) - M, x1 = f_max(a.x, f_max(b.x, c.x)) + M;
    float y0 = f_min(a.y, f_min(b.y, c.y)) - M, y1 = f_max(a.y, f_max(b.y, c.y)) + M;
    float z0 = f_min(a.z, f_min(b.z, c.z)) - M, z1 = f_max(a.z, f_max(b.z, c.z)) + M;
    if (x0 > hi[0] || x1 < lo[0] || y0 > hi[1] || y1 < lo[1] || z0 > hi[2] || z1 < lo[2]) continue;
    int cx = (int)f_floor(x0 * ih), ex = (int)f_floor(x1 * ih), cy = (int)f_floor(y0 * ih), ey = (int)f_floor(y1 * ih), cz = (int)f_floor(z0 * ih), ez = (int)f_floor(z1 * ih);
    vec3 n = v3(0, 0, 0), m = n, qa = n; int ready = 0, start = nFC;
    v128_t nx = vsplat(0), ny = nx, nz = nx, off = nx, gx = nx, gy = nx, gz = nx, slab = vsplat(M), ball = nx;
    for (int z = cz; z <= ez; z++) for (int y = cy; y <= ey; y++) {
      uint32_t k0 = fkey(cx, y, z), k1 = k0 + (uint32_t)(ex - cx) + 1;
      int s = FHS[k0], e = FHS[k1 <= FHASHN ? k1 : FHASHN];
      for (int wrap = k1 > FHASHN; wrap >= 0; wrap--, s = 0, e = FHS[k1 & (FHASHN - 1)]) {
        if (s >= e) continue;
        if (!ready) {
          ready = 1; n = x3(sub3(b, a), sub3(c, a)); float l = len3(n); if (l < 1e-12f) goto next; n = mul3(n, 1.0f / l);
          nx = vsplat(n.x); ny = vsplat(n.y); nz = vsplat(n.z); off = vsplat(d3(n, a));
          vec3 g = mul3(add3(a, add3(b, c)), 1.0f / 3); gx = vsplat(g.x); gy = vsplat(g.y); gz = vsplat(g.z);
          vec3 ga = sub3(a, g), gb = sub3(b, g), gc = sub3(c, g); float R = f_sqrt(f_max(d3(ga, ga), f_max(d3(gb, gb), d3(gc, gc)))) + side;
          ball = vsplat(R * R);
          qa = v3(Q[ia].x, Q[ia].y, Q[ia].z);
          m = x3(sub3(v3(Q[ib].x, Q[ib].y, Q[ib].z), qa), sub3(v3(Q[ic].x, Q[ic].y, Q[ic].z), qa));
        }
        for (int q = s; q < e; q += 4) {
          // in the slab around the plane, and over the triangle's circle
          v128_t X = wasm_v128_load(FX + q), Y = wasm_v128_load(FY + q), Z = wasm_v128_load(FZ + q);
          v128_t d4 = vsub(vadd(vadd(vmul(X, nx), vmul(Y, ny)), vmul(Z, nz)), off);
          v128_t dx = vsub(X, gx), dy = vsub(Y, gy), dz = vsub(Z, gz), r2 = vsub(vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz)), vmul(d4, d4));
          uint32_t mask = wasm_i32x4_bitmask(wasm_v128_and(wasm_f32x4_lt(wasm_f32x4_abs(d4), slab), wasm_f32x4_lt(r2, ball)));
          if (e - q < 4) mask &= (1u << (e - q)) - 1;
          for (; mask; mask &= mask - 1) {
            int i = q + __builtin_ctz(mask);
            if (FSP[i]) continue;
            float u, w; vec3 p = v3(FP[i].x, FP[i].y, FP[i].z);
            closestOnTri(p, a, b, c, &u, &w);
            vec3 r = sub3(p, add3(a, add3(mul3(sub3(b, a), u), mul3(sub3(c, a), w))));
            float d = d3(r, n), d2 = d3(r, r);
            // its neighbour answers for anything that is well past the edge
            if (d2 - d * d > side * side || d2 > M * M) continue;
            if (f_abs(d) < fRC * 1.15f) {
              WC[ia] = WC[ib] = WC[ic] = 1;
              if (seep > 0 && rnd() < seep) { FSP[i] = 16; continue; }
            }
            // the side comes from the last resolved positions: since then the cloth may have been pulled past the water
            int back = d3(sub3(v3(FQ[i].x, FQ[i].y, FQ[i].z), qa), m) < 0;
            if (f_abs(d) < fD) { uint8_t *w = WN[back]; if (w[ia] < 200) w[ia]++; if (w[ib] < 200) w[ib]++; if (w[ic] < 200) w[ic]++;
              v128_t f = wasm_f32x4_replace_lane(vl(FV + i), 3, 1.0f); vs(WU + ia, vadd(vl(WU + ia), f)); vs(WU + ib, vadd(vl(WU + ib), f)); vs(WU + ic, vadd(vl(WU + ic), f)); }
            if (nFC < MAXFC) FCp[nFC++] = i | (back ? 1 << 30 : 0);
          }
        }
      }
    }
  next:
    if (nFC > start) { FTT[nFTT] = t | (f_min(WB[ia], f_min(WB[ib], WB[ic])) > 0.5f ? 1 << 30 : 0); FTS[nFTT++] = start; }
  }
  FTS[nFTT] = nFC;
  // wetness and the moving layer
  float up = 1.0f - 1.0f / (1.0f + WP[WP_ABSORB] * dt), layer = 1000.0f * WP[WP_WEIGHT] * fD * (0.4f + PR[PR_TAUT]), down = dt / f_max(WP[WP_DRY], 0.5f);
  int any = 0;
  for (int i = 0; i < nV; i++) {
    int f = WN[0][i], b = WN[1][i], lo_ = f < b ? f : b, hi_ = f < b ? b : f;
    WB[i] += ((lo_ >= 2 && lo_ * 3 > hi_ ? 1.0f : 0.0f) - WB[i]) * 0.25f;
    if (WC[i]) { WT[i] += (1.0f - WT[i]) * up; WA[i] += (MA[i] * layer - WA[i]) * 0.35f; any = 2; }
    else { if (WT[i] > 0) { WT[i] = f_max(0, WT[i] - down); any |= 1; } if (WA[i] > 0) { WA[i] = WA[i] < 1e-7f ? 0 : WA[i] * 0.6f; any |= 1; } }
  }
  if (any || wetCloth) clothMass();
  wetCloth = any;
}

// Capillary flow: wet threads feed dry ones, faster downhill. The square makes a crisp front.
static void wick(float dt) {
  float k = f_min(WP[WP_ABSORB] * dt * 0.35f, 0.2f);
  for (int e = 0; e < nE; e++) {
    int a = EA[e], b = EB[e]; float x = WT[a], y = WT[b];
    if (x == y) continue;
    float m = f_max(x, y), f = k * (x - y) * m * m, dn = P[a].y - P[b].y;
    if ((dn > 0) == (f > 0)) f *= 1.6f;
    WT[a] = x - f * 0.4f; WT[b] = f_min(y + f, 1);
    if (WT[a] > 1) WT[a] = 1;
  }
}

// With water on both sides the pressures cancel, so there is no wall to push against: folds may close up without
// squeezing particles between them. Cloth and water share their momentum instead, which can only take energy out.
static void dragUnderWater(int k, int ia, int ib, int ic, vec3 a, vec3 b, vec3 c, float wp, float grip) {
  vec3 n = x3(sub3(b, a), sub3(c, a)); float l = len3(n); if (l < 1e-12f) return; n = mul3(n, 1.0f / l);
  float wa = P[ia].w, wb = P[ib].w, wc = P[ic].w;
  for (int q = FTS[k]; q < FTS[k + 1]; q++) {
    int i = FCp[q] & 0x3fffffff; vec3 p = v3(FP[i].x, FP[i].y, FP[i].z);
    if (f_abs(d3(sub3(p, a), n)) > fD) continue;
    float u, w; closestOnTri(p, a, b, c, &u, &w);
    float o = 1 - u - w, is = 1.0f / (wp + o * o * wa + u * u * wb + w * w * wc);
    vec3 mv = v3(FP[i].x - FQ[i].x - (o * (P[ia].x - Q[ia].x) + u * (P[ib].x - Q[ib].x) + w * (P[ic].x - Q[ic].x)),
                 FP[i].y - FQ[i].y - (o * (P[ia].y - Q[ia].y) + u * (P[ib].y - Q[ib].y) + w * (P[ic].y - Q[ic].y)),
                 FP[i].z - FQ[i].z - (o * (P[ia].z - Q[ia].z) + u * (P[ib].z - Q[ib].z) + w * (P[ic].z - Q[ic].z)));
    vec3 D = mul3(add3(mul3(mv, grip * 0.6f), mul3(n, d3(mv, n) * 0.3f)), is);
    FP[i].x -= D.x * wp; FP[i].y -= D.y * wp; FP[i].z -= D.z * wp;
    float fa = o * wa, fb = u * wb, fc = w * wc;
    P[ia].x += D.x * fa; P[ia].y += D.y * fa; P[ia].z += D.z * fa;
    P[ib].x += D.x * fb; P[ib].y += D.y * fb; P[ib].z += D.z * fb;
    P[ic].x += D.x * fc; P[ic].y += D.y * fc; P[ic].z += D.z * fc;
  }
}

// The layer of water that clings to the threads carries them along.
static void entrain(float h) {
  float grip = 0.3f + WP[WP_GRIP] * 2.0f, k1 = 1.0f - 1.0f / (1.0f + 14.0f * grip * h), k2 = 1.0f - 1.0f / (1.0f + 50.0f * grip * h);
  for (int i = 0; i < nV; i++) {
    if (WU[i].w < 1 || P[i].w == 0) continue;
    float k = k1 + (k2 - k1) * WB[i], s = k / WU[i].w;
    V[i].x += WU[i].x * s - V[i].x * k; V[i].y += WU[i].y * s - V[i].y * k; V[i].z += WU[i].z * s - V[i].z * k;
  }
}

static void solveWaterCloth(float h) {
  float out = 0.3f * h, rc = fRC, wp = 1.0f / (1000.0f * fD * fD * fD * f_max(WP[WP_WEIGHT], 0.01f)), grip = f_min(0.02f + WP[WP_GRIP] * 0.3f, 0.6f), lim = fD * 0.6f, cling = WP[WP_CLING] * 80.0f * h * h, reach = cling > 0 ? rc * 1.9f : rc;
  for (int k = 0; k < nFTT; k++) {
    int under = FTT[k] >> 30, t = FTT[k] & 0x3fffffff, ia = TR[t * 3], ib = TR[t * 3 + 1], ic = TR[t * 3 + 2];
    vec3 a = v3(P[ia].x, P[ia].y, P[ia].z), b = v3(P[ib].x, P[ib].y, P[ib].z), c = v3(P[ic].x, P[ic].y, P[ic].z);
    if (under) { dragUnderWater(k, ia, ib, ic, a, b, c, wp, grip); continue; }
    vec3 n = x3(sub3(b, a), sub3(c, a)); float l = len3(n); if (l < 1e-12f) continue; n = mul3(n, 1.0f / l);
    v128_t vn = wasm_f32x4_make(n.x, n.y, n.z, 0), va = wasm_f32x4_make(a.x, a.y, a.z, 0);
    float wa = P[ia].w, wb = P[ib].w, wc = P[ic].w; int moved = 0;
    for (int q = FTS[k]; q < FTS[k + 1]; q++) {
      int i = FCp[q] & 0x3fffffff; float side = FCp[q] >> 30 ? -1.0f : 1.0f;
      float d = dot3(vsub(vl(FP + i), va), vn) * side;
      if (d >= reach || d < -2.5f * rc) continue;
      vec3 p = v3(FP[i].x, FP[i].y, FP[i].z); float u, w;
      closestOnTri(p, a, b, c, &u, &w);
      float o = 1 - u - w;
      vec3 r = sub3(p, add3(add3(mul3(a, o), mul3(b, u)), mul3(c, w))), dir; float dist2 = d3(r, r), dist;
      if (d >= rc) {      // just off the cloth: adhesion draws it back, so that water runs along the threads
        if (o < 0.01f || u < 0.01f || w < 0.01f) continue;
        v128_t D = vmul(vn, vsplat(side * f_min(cling, (d - rc) * 0.2f) / (wp + o * o * wa + u * u * wb + w * w * wc)));
        vs(FP + i, vsub(vl(FP + i), vmul(D, vsplat(wp)))); vs(P + ia, vadd(vl(P + ia), vmul(D, vsplat(o * wa)))); vs(P + ib, vadd(vl(P + ib), vmul(D, vsplat(u * wb)))); vs(P + ic, vadd(vl(P + ic), vmul(D, vsplat(w * wc))));
        continue;
      }
      if (o > 0 && u > 0 && w > 0) { dir = mul3(n, side); dist = d; }
      else {
        if (dist2 >= rc * rc) continue;
        // beside a cut there is nothing to hold it back: it leaves through any gap, however narrow
        int e = w <= 0 ? TE[t * 3] : o <= 0 ? TE[t * 3 + 1] : TE[t * 3 + 2];
        if (ET1[e] < 0 && !((FL[EA[e]] & F_BORDER) && (FL[EB[e]] & F_BORDER))) continue;
        dist = f_sqrt(dist2);
        if (d < 0.05f * rc || dist < 1e-6f) { if (dist2 - d * d > rc * rc * 0.3f) continue; dir = mul3(n, side); dist = d; }
        else dir = mul3(r, 1.0f / dist);
      }
      float ws = wp + o * o * wa + u * u * wb + w * w * wc;
      vec3 mv = v3(FP[i].x - FQ[i].x - (o * (P[ia].x - Q[ia].x) + u * (P[ib].x - Q[ib].x) + w * (P[ic].x - Q[ic].x)),
                   FP[i].y - FQ[i].y - (o * (P[ia].y - Q[ia].y) + u * (P[ib].y - Q[ib].y) + w * (P[ic].y - Q[ic].y)),
                   FP[i].z - FQ[i].z - (o * (P[ia].z - Q[ia].z) + u * (P[ib].z - Q[ib].z) + w * (P[ic].z - Q[ic].z)));
      // stop the approach; overlap that was there before is let out slowly, or light cloth would shoot off
      float s = f_min(rc - dist, f_min(out - d3(mv, dir), lim)) / ws;
      if (s <= 0) continue;
      vec3 D = mul3(dir, s);
      // tangential drag between water and threads
      mv = sub3(mv, mul3(dir, d3(mv, dir)));
      D = sub3(D, mul3(mv, grip / ws));
      FP[i].x += D.x * wp; FP[i].y += D.y * wp; FP[i].z += D.z * wp;
      float fa = o * wa, fb = u * wb, fc = w * wc;
      P[ia].x -= D.x * fa; P[ia].y -= D.y * fa; P[ia].z -= D.z * fa;
      P[ib].x -= D.x * fb; P[ib].y -= D.y * fb; P[ib].z -= D.z * fb;
      P[ic].x -= D.x * fc; P[ic].y -= D.y * fc; P[ic].z -= D.z * fc;
      a = v3(P[ia].x, P[ia].y, P[ia].z); b = v3(P[ib].x, P[ib].y, P[ib].z); c = v3(P[ic].x, P[ic].y, P[ic].z);
      va = wasm_f32x4_make(a.x, a.y, a.z, 0);
      if (++moved % 6 == 0) { n = x3(sub3(b, a), sub3(c, a)); l = len3(n); if (l < 1e-12f) break; n = mul3(n, 1.0f / l); vn = wasm_f32x4_make(n.x, n.y, n.z, 0); }
    }
  }
}

// Lets freshly filled water find its rest density before it may move.
EXPORT(waterRelax) void waterRelax(int n) {
  for (int k = 0; k < nCol; k++) {
    cRad[k] = boundRadius(CO[k]);
    for (int a = 0; a < 3; a++) cPos[k][a] = CO[k][5 + a];
    for (int a = 0; a < 4; a++) cRot[k][a] = CO[k][8 + a];
  }
  for (int i = 0; i < n; i++) {
    if (i % 5 == 0) { waterNeighbours(); refreshWaterSolids(2.0f * fD); refreshVessels(0.004f); }
    waterDensity(0); waterSolids(0.002f); vesselSolve(0.002f);
    for (int q = 0; q < nF; q++) FQ[q] = FP[q];
  }
  for (int k = 0; k < nCol; k++) for (int a = 0; a < 3; a++) cImp[k][a] = 0;
}

// ------------------------------------------------------------------- clock --

static void waterPredict(float h) {
  v128_t g = wasm_f32x4_make(WP[WP_PUSHX] * h, -PR[PR_GRAVITY] * h, WP[WP_PUSHZ] * h, 0), dt = vsplat(h);
  for (int i = 0; i < nF; i++) {
    v128_t v = vadd(vl(FV + i), g), p = vl(FP + i);
    vs(FV + i, v); vs(FQ + i, p);
    vs(FP + i, vadd(p, vmul(wasm_f32x4_replace_lane(v, 3, 0.0f), dt)));
  }
  if (BLD[0] > 0.5f && (int)BLD[1] < nCol) {
    // the blades drag liquid round, throw it outwards and lift it along the wall; it falls back down the middle
    int k = (int)BLD[1]; const float *q = cRot[k]; vec3 c = v3(cPos[k][0], cPos[k][1], cPos[k][2]); float R = BLD[3], f = f_min(BLD[5] * h, 0.6f), lim = 0.75f * fD / h;
    for (int i = 0; i < nF; i++) {
      vec3 l = v3(FP[i].x - c.x, FP[i].y - c.y, FP[i].z - c.z); if (d3(l, l) > 0.02f) continue; l = qrotInv(q, l);
      float r = f_sqrt(l.x * l.x + l.z * l.z); if (r > R || f_abs(l.y - BLD[2]) > BLD[6]) continue; float ir = 1.0f / (r + 1e-5f), s = f_min(f_abs(BLD[4]) * r * 0.75f, lim) * (BLD[4] < 0 ? -1 : 1), out = f_min(f_abs(BLD[4]) * 0.004f, 1.1f) * r / R;
      vec3 v = qrot(q, v3(-l.z * ir * s + l.x * ir * out, out * 0.55f, l.x * ir * s + l.z * ir * out));
      float dx = (v.x - FV[i].x) * f, dy = (v.y - FV[i].y) * f, dz = (v.z - FV[i].z) * f; FV[i].x += dx; FV[i].y += dy; FV[i].z += dz; FP[i].x += dx * h; FP[i].y += dy * h; FP[i].z += dz * h;
    }
  }
}

static void waterRefresh(float h, int every) {
  float dt = h * every, life = WP[WP_FLOORLIFE], reach = WP[WP_REACH];
  emitWater(dt, h);
  for (int i = 0; i < nF; i++) {
    float x = FP[i].x, y = FP[i].y, z = FP[i].z;
    if (!(f_abs(x) < reach && f_abs(z) < reach && y > -0.3f && y < 6.0f)) { FV[i].w = -1; continue; }
    if (y < fD * 1.6f && !inTank(x, z) && !FVE[i]) { FV[i].w += dt * (0.6f + 0.8f * rnd()); if (FV[i].w > life) FV[i].w = -1; }
  }
  waterNeighbours();
  refreshWaterSolids(fRC + 0.02f + 2.5f * dt);
  waterBalls(); if (nPc) waterPieces(dt);
  refreshVessels(dt);
  refreshWaterCloth(dt);
}

static void waterVelocities(float h) {
  float ih = 1.0f / h, vmax = 0.9f * fD * ih, vmax2 = vmax * vmax;
  for (int i = 0; i < nF; i++) {
    v128_t v = vmul(vsub(vl(FP + i), vl(FQ + i)), vsplat(ih));
    float l2 = dot3(v, v);
    if (l2 > vmax2) v = vmul(v, vsplat(vmax / f_sqrt(l2)));
    vs(FV + i, wasm_f32x4_replace_lane(v, 3, FV[i].w));
  }
}

// Velocities come from positions, so anything that edits them has to run last.

// Render positions: pulled towards the local centre of mass, so that calm surfaces come out flat.
EXPORT(waterFrame) int waterFrame(void) {
  v128_t one = vsplat(1), zero = vsplat(0), ih2 = vsplat(fIH2);
  for (int i = 0; i < nF; i++) {
    v128_t px = vsplat(FP[i].x), py = vsplat(FP[i].y), pz = vsplat(FP[i].z), sx = zero, sy = zero, sz = zero, sw = zero;
    const int32_t *L = FNB + i * NBMAX;
    int bad = FNN[i] > NBMAX;
    for (int k = 0, n = bad ? 0 : FNN[i]; k < n; k += 4) {
      GATHER(FP, L + k, x, y, z, w);
      v128_t dx = vsub(x, px), dy = vsub(y, py), dz = vsub(z, pz);
      v128_t q = wasm_f32x4_pmax(zero, vsub(one, vmul(vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz)), ih2)));
      sx = vadd(sx, vmul(dx, q)); sy = vadd(sy, vmul(dy, q)); sz = vadd(sz, vmul(dz, q)); sw = vadd(sw, q);
    }
    float W = hsum(sw), k = 0.8f / (W + 2.0f);
    FO[i].x = FP[i].x + hsum(sx) * k; FO[i].y = FP[i].y + hsum(sy) * k; FO[i].z = FP[i].z + hsum(sz) * k;
    int crowd = (int)(W * 1.2f); if (crowd > 15) crowd = 15;
    FO[i].w = 16.0f * FID[i] + (float)crowd + f_min(FF[i], 0.99f);
  }
  return nF;
}
#ifdef BENCH
EXPORT(benchWater) int benchWater(int what, int n) {
  float h = 1.0f / 480; int c = 0;
  for (int k = 0; k < n; k++) switch (what) {
    case 0: waterNeighbours(); break;
    case 1: waterDensity(h); break;
    case 2: waterViscosity(h); break;
    case 3: refreshWaterSolids(0.04f); break;
    case 4: waterSolids(h); break;
    case 5: waterPredict(h); waterVelocities(h); break;
    case 6: waterFrame(); break;
    case 7: refreshWaterCloth(1.0f / 150); break;
    case 8: solveWaterCloth(h); break;
  }
  for (int i = 0; i < nF; i++) c += FNN[i];
  return c;
}
#endif
