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

static int32_t FCp[MAXFC];       // particle, bit 30 set: on the back of the triangle
static int32_t FTT[MAXT], FTS[MAXT + 1];   // triangles with contacts, and where each one's contacts start
static int nFTT, nFC;
// WT: wetness 0..1, WA: mass of the water layer that moves with a vertex, GS: own mass / effective mass (declared in cloth.c)
static uint8_t WC[MAXV + 16];    // touched by water at the last refresh
static uint8_t WN[2][MAXV + 16];    // particles close by on either side
static vec4 WU[MAXV + 16] A16;       // velocity of the water around a vertex, w = particle count
static float WB[MAXV + 16];          // 1 where water surrounds the cloth
static int wetCloth;             // 1: some vertex is wet, 2: water rests on the cloth

enum {
  WP_SPACING = 0, WP_VISC, WP_COHESION, WP_WEIGHT, WP_SEEP, WP_ABSORB, WP_DRY, WP_GRIP, WP_PUSHX, WP_PUSHZ,
  WP_BUDGET, WP_FLOORLIFE, WP_REACH, WP_PUMP, WP_SOAK, WP_FOAM, WP_WALLGRIP, WP_CLING,
  WP_KEEPX, WP_KEEPZ, WP_KEEPR, WP_COUNT = 32      // KEEP: a round vessel inside the tank that the pump fills and must not drain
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
EXPORT(getNF) int getNF(void) { return nF; }
EXPORT(getMaxF) int getMaxF(void) { return MAXF; }
EXPORT(getNFC) int getNFC(void) { return nFC; }

EXPORT(waterReset) void waterReset(void) {
  nF = nFC = nFTT = 0; rndState = 0x9E3779B1u; wetCloth = 0;
  fD = f_max(WP[WP_SPACING], 0.006f); fH = 1.8f * fD; fIH = 1.0f / fH; fIH2 = fIH * fIH; fRC = 0.5f * fD;
  fRho0 = 3.45f;                 // kernel sum of a settled block, so that poured volume is kept
  for (int i = 0; i < MAXV + 16; i++) { WT[i] = WA[i] = WB[i] = 0; GS[i] = 1; WC[i] = 0; }
  for (int e = 0; e < MAXEMIT; e++) EMT[e][9] = EMT[e][11] = 0;
  for (int i = MAXF; i < MAXF + 16; i++) { FP[i].x = 1e4f; FP[i].y = 1e4f; FP[i].z = 1e4f; FP[i].w = 0; FB[i] = FP[i]; FB[i].w = 0; FV[i].x = FV[i].y = FV[i].z = FV[i].w = 0; }
}

EXPORT(waterClear) void waterClear(void) { nF = nFC = nFTT = 0; }

static int waterAdd(float x, float y, float z, float vx, float vy, float vz) {
  if (nF >= MAXF || nF >= (int)WP[WP_BUDGET]) return 0;
  int i = nF++;
  FP[i].x = x; FP[i].y = y; FP[i].z = z; FP[i].w = 0; FF[i] = 0; FQ[i] = FP[i];
  FV[i].x = vx; FV[i].y = vy; FV[i].z = vz; FV[i].w = 0; FCI[i] = -1; FSP[i] = 0; FNN[i] = 0; FID[i] = (uint8_t)(rnd() * 255.9f);
  return 1;
}

static int blocked(float x, float y, float z);

EXPORT(waterFill) int waterFill(float x0, float y0, float z0, float x1, float y1, float z1, float vx, float vy, float vz, int round) {
  int n0 = nF, nx = (int)((x1 - x0) / fD + 0.5f), ny = (int)((y1 - y0) / fD + 0.5f), nz = (int)((z1 - z0) / fD + 0.5f);
  for (int j = 0; j < ny; j++) for (int k = 0; k < nz; k++) for (int i = 0; i < nx; i++) {
    float x = x0 + (i + 0.5f + (rnd() - 0.5f) * 0.12f) * (x1 - x0) / nx, y = y0 + (j + 0.5f + (rnd() - 0.5f) * 0.12f) * (y1 - y0) / ny, z = z0 + (k + 0.5f + (rnd() - 0.5f) * 0.12f) * (z1 - z0) / nz;
    if (round) { float a = (2 * x - x0 - x1) / (x1 - x0), b = (2 * z - z0 - z1) / (z1 - z0); if (a * a + b * b > 1) continue; }
    if (!blocked(x, y, z)) waterAdd(x, y, z, vx, vy, vz);
  }
  return nF - n0;
}

INLINE int inTank(float x, float z) { return TK[0] > 0.5f && x > TK[1] && x < TK[4] && z > TK[3] && z < TK[6]; }

INLINE int inKeep(float x, float z) { float a = x - WP[WP_KEEPX], b = z - WP[WP_KEEPZ], r = WP[WP_KEEPR]; return r > 0 && a * a + b * b < r * r; }
// How much water the vessel holds.
EXPORT(waterKept) int waterKept(void) { int n = 0; for (int i = 0; i < nF; i++) n += FV[i].w >= 0 && inKeep(FP[i].x, FP[i].z); return n; }

static void emitWater(float dt, float h) {
  for (int e = 0; e < MAXEMIT; e++) {
    float *E = EMT[e];
    if (E[0] < 0.5f || E[8] <= 0) continue;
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
        if (waterAdd(p.x, p.y, p.z, v.x, v.y, v.z)) at = nF - 1;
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
  PERM(FP); PERM(FQ); PERM(FV);
#undef PERM
  for (int i = 0; i < n; i++) FCELL[i] = FSP[FORD[i]];
  for (int i = 0; i < n; i++) { FSP[i] = (uint8_t)FCELL[i]; FX[i] = FF[FORD[i]]; }
  for (int i = 0; i < n; i++) { FF[i] = FX[i]; FCELL[i] = FID[FORD[i]]; }
  for (int i = 0; i < n; i++) FID[i] = (uint8_t)FCELL[i];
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
    } else if (fl && y < fH) { R += planeFill(y, &g); b.y += g; }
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
    if (l > 0 && k >= 0 && CO[k][20] > 0.5f) {       // floating things feel the pressure they displace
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
        FF[i] = f_min(FF[i] * keep + a * f_min(sp2 * 0.5f, 1) * fk, 1);
        calm = 0.35f * f_max(0, 1.0f - sp2 * 60.0f);       // still water comes to rest instead of simmering
      }
      float bi = (b + calm * (1 - b)) * iw;
      FT[i].x = FV[i].x + hsum(sx) * bi; FT[i].y = FV[i].y + hsum(sy) * bi; FT[i].z = FV[i].z + hsum(sz) * bi; FT[i].w = FV[i].w;
    }
    for (int i = 0; i < nF; i++) FV[i] = FT[i];
  }
}

// ------------------------------------------------------------------ solids --

// Is there an object where water is about to be put?
static int blocked(float x, float y, float z) {
  for (int k = 0; k < nCol; k++) {
    const float *c = CO[k]; vec3 n;
    if (c[25] < 0.5f || c[27] > 0.5f) continue;
    if (shapeDist(c, qrotInv(c + 8, v3(x - c[5], y - c[6], z - c[7])), &n) < fRC) return 1;
  }
  return 0;
}

static void refreshWaterSolids(float skin) {
  for (int i = 0; i < nF; i++) FCI[i] = -1;
  for (int k = 0; k < nCol; k++) {
    const float *c = CO[k];
    if (c[25] < 0.5f || c[27] > 1.5f) continue;            // the tank keeps its own glass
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

static void waterSolids(float dt) {
  int tank = TK[0] > 0.5f, fl = PR[PR_FLOOR] > 0.5f;
  float rc = fRC, x0 = TK[1] + rc, y0 = TK[2] + rc, z0 = TK[3] + rc, x1 = TK[4] - rc, z1 = TK[6] - rc, rim = TK[5], th = TK[7];
  float m = 1000.0f * fD * fD * fD * WP[WP_WEIGHT], grip = f_min(WP[WP_WALLGRIP], 1.0f), slip = 1.0f - grip * 0.25f;
  for (int i = 0; i < nF; i++) {
    int k = FCI[i];
    if (k >= 0) {
      vec3 n; float d = colliderDist(i, &n) - rc;
      if (d > 0 && d < rc * 0.9f) { float c = f_min(WP[WP_CLING] * 50.0f * dt * dt, d * 0.2f); FP[i].x -= n.x * c; FP[i].y -= n.y * c; FP[i].z -= n.z * c; }
      if (d < 0) {
        FP[i].x -= n.x * d; FP[i].y -= n.y * d; FP[i].z -= n.z * d;
        vec3 rel = v3(FP[i].x - cPos[k][0], FP[i].y - cPos[k][1], FP[i].z - cPos[k][2]);
        vec3 sv = x3(v3(cAng[k][0], cAng[k][1], cAng[k][2]), rel);
        vec3 t = v3(FP[i].x - FQ[i].x - (sv.x + cVel[k][0]) * dt, FP[i].y - FQ[i].y - (sv.y + cVel[k][1]) * dt, FP[i].z - FQ[i].z - (sv.z + cVel[k][2]) * dt);
        t = sub3(t, mul3(n, d3(t, n)));
        float g = grip * 0.25f + 0.01f;
        FP[i].x -= t.x * g; FP[i].y -= t.y * g; FP[i].z -= t.z * g;
        if (CO[k][20] > 0.5f) for (int a = 0; a < 3; a++) cImp[k][a] += (a == 0 ? n.x * d + t.x * g : a == 1 ? n.y * d + t.y * g : n.z * d + t.z * g) * m;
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
    float m = f_max(MA[i], minA) * rho * (1.0f + soak * WT[i]), M = m + WA[i];
    P[i].w = 1.0f / M; GS[i] = m / M;
  }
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
    if (i % 5 == 0) { waterNeighbours(); refreshWaterSolids(2.0f * fD); }
    waterDensity(0); waterSolids(0.002f);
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
}

static void waterRefresh(float h, int every) {
  float dt = h * every, life = WP[WP_FLOORLIFE], reach = WP[WP_REACH];
  emitWater(dt, h);
  for (int i = 0; i < nF; i++) {
    float x = FP[i].x, y = FP[i].y, z = FP[i].z;
    if (!(f_abs(x) < reach && f_abs(z) < reach && y > -0.3f && y < 6.0f)) { FV[i].w = -1; continue; }
    if (y < fD * 1.6f && !inTank(x, z)) { FV[i].w += dt * (0.6f + 0.8f * rnd()); if (FV[i].w > life) FV[i].w = -1; }
  }
  waterNeighbours();
  refreshWaterSolids(fRC + 0.02f + 2.5f * dt);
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
