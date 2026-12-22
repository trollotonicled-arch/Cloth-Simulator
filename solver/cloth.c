// ---------------------------------------------------------------------------
// cloth.c - XPBD cloth solver core (freestanding, compiled to wasm32 + SIMD)
//
//   * small-step XPBD: many substeps, one Gauss-Seidel sweep each
//   * orthotropic membrane: edge constraints whose compliance depends on the
//     edge's angle to the warp/weft, so the fabric shears long before it stretches
//   * quadratic isometric bending (Bergou et al. 2006), optional plastic creases
//   * long range attachments (Kim et al. 2012) over geodesic distance
//   * particle self collision with friction, spatially hashed
//   * analytic + baked-SDF colliders, two-way coupled dynamic balls
//   * exact cutting: triangles are split along the blade plane and the mesh is
//     separated along the resulting edge chain; tearing splits overloaded vertices
//
// No libc. All state lives in static arrays that JS views directly.
// ---------------------------------------------------------------------------
#include <stdint.h>
#include <wasm_simd128.h>

#define EXPORT(name) __attribute__((export_name(#name)))
#define INLINE static inline __attribute__((always_inline))

#define MAXV 98304
#define MAXT 196608
#define MAXE (MAXV + MAXT)
#define MAXSE (MAXE + 512)
#define MAXPAIR 1200000
#define HASHBITS 16
#define HASHN (1 << HASHBITS)
#define EHASHN (1 << 20)
#define MAXCOL 48
#define MAXPC 320                  // pieces of food; they follow the colliders in every table
#define MAXGRAB 4096
#define MAXGROUP 8
#define MAXSDF (112 * 144 * 112)

typedef struct { float x, y, z, w; } vec4;
typedef struct { float x, y, z; } vec3;

void *memset(void *d, int c, unsigned long n) {
  unsigned char *p = d;
  while (n--) *p++ = (unsigned char)c;
  return d;
}
void *memcpy(void *d, const void *s, unsigned long n) {
  unsigned char *p = d; const unsigned char *q = s;
  while (n--) *p++ = *q++;
  return d;
}

INLINE float f_sqrt(float x) { return __builtin_sqrtf(x); }
INLINE float f_abs(float x) { return __builtin_fabsf(x); }
INLINE float f_min(float a, float b) { return a < b ? a : b; }
INLINE float f_max(float a, float b) { return a > b ? a : b; }
INLINE float f_clamp(float x, float a, float b) { return x < a ? a : (x > b ? b : x); }
INLINE float f_floor(float x) { return __builtin_floorf(x); }
INLINE float sqr(float x) { return x * x; }
INLINE float f_exp(float x) {       // good to about 1e-4
  x = f_clamp(x * 1.44269504f, -60.0f, 60.0f); float i = f_floor(x), f = x - i; union { int n; float v; } u; u.n = ((int)i + 127) << 23;
  return u.v * (1.0f + f * (0.693147f + f * (0.240227f + f * (0.0555f + f * (0.0096f + f * 0.0013f)))));
}

// ------------------------------------------------------------------ state --

#define A16 __attribute__((aligned(16)))
static vec4 P[MAXV + 16] A16;   // position, w = inverse mass
static vec4 Q[MAXV + 16] A16;   // previous position
static vec4 V[MAXV + 16] A16;   // velocity, w unused
static vec4 N[MAXV + 16] A16;   // unit normal
static vec4 TG[MAXV + 16] A16;  // unit warp tangent, w = wetness (render)
static vec4 OP[MAXV + 16] A16;  // render position, w = warp strain
static vec4 RN[MAXV + 16] A16;  // render normal, w = weft strain
static vec4 SM[MAXV + 16] A16;  // scratch
static vec4 WD[MAXV + 16] A16;  // wind velocity at vertex, w = dynamic aero factor
static vec4 CP[MAXV + 16] A16;  // cached contact plane (normal, offset)
static int32_t CI[MAXV + 16];   // collider that owns the cached plane, -1 = none
static vec4 RS[MAXV + 16] A16;  // material coords u, v (metres), sheet id, flags as float
static vec4 PL[MAXV + 16] A16;  // pin local position, w = pin group
static float WT[MAXV + 16];     // wetness (water.c)
static float WA[MAXV + 16], GS[MAXV + 16];
static float MA[MAXV + 16];     // vertex area
static uint8_t FL[MAXV + 16];   // flags
#define F_PIN 1
#define F_BORDER 2

static int32_t TR[MAXT * 3];
static int32_t TR2[MAXT * 3];
static int nV, nT, nE;

// unique edges
static int32_t EA[MAXE], EB[MAXE], ET0[MAXE], ET1[MAXE];
static uint8_t EM[MAXE];           // marked as cut
static int32_t TE[MAXT * 3];       // triangle -> edges (01, 12, 20)
static int32_t EHASH[EHASHN];

// vertex -> triangle CSR
static int32_t VS[MAXV + 2], VT[MAXT * 3];
// vertex -> vertex CSR (for geodesics)
static int32_t AS[MAXV + 2], AV[MAXE * 2];

// coloured solver constraints; groups of four never share a vertex
static int32_t SA[MAXSE] A16, SB[MAXSE] A16;
static float SR[MAXSE] A16, SC[MAXSE] A16;   // rest length, compliance
static int nSE;
static int32_t HA[MAXSE] A16, HB[MAXSE] A16, HC[MAXSE] A16, HD[MAXSE] A16;
static float HK0[MAXSE] A16, HK1[MAXSE] A16, HK2[MAXSE] A16, HK3[MAXSE] A16;
static float HAL[MAXSE] A16;                 // (A0 + A1) / 3
static float HL[MAXSE] A16;                  // hinge edge length
static float HR[MAXSE] A16;                  // plastic rest curvature (signed)
static float HX[MAXSE] A16, HY[MAXSE] A16, HZ[MAXSE] A16; // rest vector this frame
static int nH;
static int hasRest;

static uint64_t CM[MAXV + 16];               // colour masks
static int32_t ORD[MAXSE];
static uint8_t COLR[MAXSE];

// boundary edges for rendering (a, b, opposite vertex, isCut)
static int32_t BE[MAXE * 4];
static int nBE;

// components
static int32_t UF[MAXV + 16];
static int nComp, topoN;             // topoN counts topology changes

// long range attachments
static int32_t LA[MAXV + 16];
static float LD[MAXV + 16];
static int hasLRA;

// self collision
static int32_t HS[HASHN + 4], HC2[MAXV + 16], SO[MAXV + 16];
static vec4 SP[MAXV + 16] A16;
static int32_t PA[MAXPAIR], PB[MAXPAIR];
static float PD[MAXPAIR];
static int nPair;

// grab
static int32_t GI[MAXGRAB];
static vec4 GO[MAXGRAB];
static int nGrab;
static vec3 gp0, gp1;

// cut stroke
static int32_t MKA[65536], MKB[65536];
static int nMark;
static int32_t TIP[4096], TIPB[4096];   // crack tips, and mid-chain vertices of the last segment
static int nTip, nTipB;
static float SD[MAXV + 16];
static uint8_t ONP[MAXV + 16];
static float SNT[MAXV + 16];
static int32_t SNE[MAXV + 16];
static int32_t ESPL[MAXE];

// ------------------------------------------------------------- parameters --

enum {
  PR_GRAVITY = 0, PR_SUBSTEPS, PR_DENSITY, PR_KWARP, PR_KWEFT, PR_KSHEAR, PR_KBEND,
  PR_DAMP, PR_BENDDAMP, PR_WINDX, PR_WINDY, PR_WINDZ, PR_GUST, PR_TURB, PR_TURBSCALE,
  PR_CD, PR_CF, PR_FRICTION, PR_SELF, PR_SELFTHICK, PR_SELFFRIC, PR_THICK, PR_TEAR,
  PR_TEARLIM, PR_PLASTIC, PR_YIELD, PR_LRA, PR_FLOOR, PR_FLOORFRIC, PR_COMPRESS,
  PR_VMAX, PR_SPACING, PR_BLOWON, PR_BLOWX, PR_BLOWY, PR_BLOWZ, PR_BLOWDX, PR_BLOWDY,
  PR_BLOWDZ, PR_BLOWSPEED, PR_STRETCHDAMP, PR_TAUT, PR_COUNT = 48
};
static float PR[PR_COUNT];

static float G_POS[MAXGROUP * 2][4]; // group translation, previous & current
static float G_ROT[MAXGROUP * 2][4]; // group quaternion, previous & current

// Collider block: 32 floats each.
//  0 type | 1..4 dims | 5..7 pos | 8..11 quat | 12..14 prev pos | 15..18 prev quat
// 19 friction | 20 dynamic | 21 mass | 22..24 vel | 25 enabled | 26 rolling speed | 27 tank part: 1 base, 2 glass
static float CO[MAXCOL + MAXPC][32];
static int nCol;
static float SDF[MAXSDF];
static int sdfN[3];
static float sdfO[3], sdfH;

static float simTime;
static int frameNo;
static int statTorn, statCut, statContacts;
static float statStrain, statEnergy;

// ------------------------------------------------------------ JS accessors --

EXPORT(ptrP) void *ptrP(void) { return P; }
EXPORT(ptrQ) void *ptrQ(void) { return Q; }
EXPORT(ptrV) void *ptrV(void) { return V; }
EXPORT(ptrN) void *ptrN(void) { return RN; }
EXPORT(ptrTG) void *ptrTG(void) { return TG; }
EXPORT(ptrOP) void *ptrOP(void) { return OP; }
EXPORT(ptrRS) void *ptrRS(void) { return RS; }
EXPORT(ptrPL) void *ptrPL(void) { return PL; }
EXPORT(ptrFL) void *ptrFL(void) { return FL; }
EXPORT(ptrTR) void *ptrTR(void) { return TR; }
EXPORT(ptrBE) void *ptrBE(void) { return BE; }
EXPORT(ptrPR) void *ptrPR(void) { return PR; }
EXPORT(ptrCO) void *ptrCO(void) { return CO; }
EXPORT(ptrGP) void *ptrGP(void) { return G_POS; }
EXPORT(ptrGR) void *ptrGR(void) { return G_ROT; }
EXPORT(ptrSDF) void *ptrSDF(void) { return SDF; }
EXPORT(ptrUF) void *ptrUF(void) { return UF; }
EXPORT(ptrMKA) void *ptrMKA(void) { return MKA; }
EXPORT(ptrMKB) void *ptrMKB(void) { return MKB; }
EXPORT(getNV) int getNV(void) { return nV; }
EXPORT(getNT) int getNT(void) { return nT; }
EXPORT(getNE) int getNE(void) { return nE; }
EXPORT(getNBE) int getNBE(void) { return nBE; }
EXPORT(getNPair) int getNPair(void) { return nPair; }
EXPORT(getNComp) int getNComp(void) { return nComp; }
EXPORT(getNMark) int getNMark(void) { return nMark; }
EXPORT(getTorn) int getTorn(void) { return statTorn; }
EXPORT(getContacts) int getContacts(void) { return statContacts; }
EXPORT(getStrain) float getStrain(void) { return statStrain; }
EXPORT(getEnergy) float getEnergy(void) { return statEnergy; }
EXPORT(getMaxV) int getMaxV(void) { return MAXV; }
EXPORT(getMaxT) int getMaxT(void) { return MAXT; }
EXPORT(getMaxSDF) int getMaxSDF(void) { return MAXSDF; }
EXPORT(setCounts) void setCounts(int v, int t) { nV = v; nT = t; }
EXPORT(setMarks) void setMarks(int m) { nMark = m; }
// A person: capsules (CO[k][28] set) that balls and water feel, and points on the skin that the cloth lies on.
#define MAXSKIN 12288
static vec4 SK0[MAXSKIN], SK1[MAXSKIN], SKN[MAXSKIN];      // positions at the start and end of the frame, normals
static float HIT[MAXCOL][8];                               // impulse of balls on each capsule: sum of J, |J| p, |J|; on a glass: J, moment about its foot, |J|
static vec3 GVW[MAXCOL];                                   // speed that a limb or a glass has gained from being struck in this frame
static float BLQ[MAXCOL][8];                               // liquid around a ball: level, share of its sides covered, velocity, density, viscosity
static int nSkin;
EXPORT(ptrSK0) vec4 *ptrSK0(void) { return SK0; }
EXPORT(ptrSK1) vec4 *ptrSK1(void) { return SK1; }
EXPORT(ptrSKN) vec4 *ptrSKN(void) { return SKN; }
EXPORT(ptrHIT) float *ptrHIT(void) { return &HIT[0][0]; }
static int skTouch;
EXPORT(getSkinTouch) int getSkinTouch(void) { return skTouch; }      // cloth points close to the skin
EXPORT(getMaxSkin) int getMaxSkin(void) { return MAXSKIN; }
EXPORT(setSkin) void setSkin(int n) { nSkin = n > MAXSKIN ? MAXSKIN : n; }
EXPORT(setColliders) void setColliders(int n) { nCol = n > MAXCOL ? MAXCOL : n; }
EXPORT(setTime) void setTime(float t) { simTime = t; frameNo = 0; statTorn = 0; }
EXPORT(setSDF) void setSDF(int nx, int ny, int nz, float ox, float oy, float oz, float h) {
  sdfN[0] = nx; sdfN[1] = ny; sdfN[2] = nz;
  sdfO[0] = ox; sdfO[1] = oy; sdfO[2] = oz; sdfH = h;
}

// ------------------------------------------------------------ small vectors --

INLINE v128_t vl(const vec4 *a) { return wasm_v128_load(a); }
INLINE void vs(vec4 *a, v128_t v) { wasm_v128_store(a, v); }
INLINE v128_t vsplat(float f) { return wasm_f32x4_splat(f); }
#define vadd wasm_f32x4_add
#define vsub wasm_f32x4_sub
#define vmul wasm_f32x4_mul
#define vdiv wasm_f32x4_div
#define vsqrt wasm_f32x4_sqrt
INLINE float dot3(v128_t a, v128_t b) {
  v128_t m = vmul(a, b);
  return wasm_f32x4_extract_lane(m, 0) + wasm_f32x4_extract_lane(m, 1) + wasm_f32x4_extract_lane(m, 2);
}
INLINE v128_t cross3(v128_t a, v128_t b) {
  v128_t a1 = wasm_i32x4_shuffle(a, a, 1, 2, 0, 3), b1 = wasm_i32x4_shuffle(b, b, 1, 2, 0, 3);
  v128_t c = vsub(vmul(a, b1), vmul(a1, b));
  return wasm_i32x4_shuffle(c, c, 1, 2, 0, 3);
}
INLINE vec3 v3(float x, float y, float z) { vec3 r = {x, y, z}; return r; }
INLINE vec3 sub3(vec3 a, vec3 b) { return v3(a.x - b.x, a.y - b.y, a.z - b.z); }
INLINE vec3 add3(vec3 a, vec3 b) { return v3(a.x + b.x, a.y + b.y, a.z + b.z); }
INLINE vec3 mul3(vec3 a, float s) { return v3(a.x * s, a.y * s, a.z * s); }
INLINE float d3(vec3 a, vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
INLINE vec3 x3(vec3 a, vec3 b) { return v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
INLINE float len3(vec3 a) { return f_sqrt(d3(a, a)); }
INLINE vec3 qrot(const float *q, vec3 v) {
  vec3 u = v3(q[0], q[1], q[2]);
  vec3 t = mul3(x3(u, v), 2.0f);
  return add3(add3(v, mul3(t, q[3])), x3(u, t));
}
INLINE vec3 qrotInv(const float *q, vec3 v) {
  float c[4] = {-q[0], -q[1], -q[2], q[3]};
  return qrot(c, v);
}
static void qlerp(const float *a, const float *b, float t, float *r) {
  float d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  float s = d < 0 ? -1.0f : 1.0f, l = 0;
  for (int i = 0; i < 4; i++) { r[i] = a[i] * (1 - t) + b[i] * t * s; l += r[i] * r[i]; }
  l = 1.0f / f_sqrt(l + 1e-20f);
  for (int i = 0; i < 4; i++) r[i] *= l;
}

#define TRANSPOSE4(a, b, c, d) do {                         \
  v128_t _t0 = wasm_i32x4_shuffle(a, b, 0, 4, 1, 5);        \
  v128_t _t1 = wasm_i32x4_shuffle(a, b, 2, 6, 3, 7);        \
  v128_t _t2 = wasm_i32x4_shuffle(c, d, 0, 4, 1, 5);        \
  v128_t _t3 = wasm_i32x4_shuffle(c, d, 2, 6, 3, 7);        \
  a = wasm_i32x4_shuffle(_t0, _t2, 0, 1, 4, 5);             \
  b = wasm_i32x4_shuffle(_t0, _t2, 2, 3, 6, 7);             \
  c = wasm_i32x4_shuffle(_t1, _t3, 0, 1, 4, 5);             \
  d = wasm_i32x4_shuffle(_t1, _t3, 2, 3, 6, 7);             \
} while (0)

// ---------------------------------------------------------------- topology --

INLINE uint32_t ehash(int a, int b) {
  uint32_t h = (uint32_t)a * 0x9E3779B1u ^ (uint32_t)b * 0x85EBCA77u;
  h ^= h >> 15;
  return h & (EHASHN - 1);
}
static int edgeFind(int a, int b) {
  if (a > b) { int t = a; a = b; b = t; }
  uint32_t h = ehash(a, b);
  while (EHASH[h] >= 0) {
    int e = EHASH[h];
    if (EA[e] == a && EB[e] == b) return e;
    h = (h + 1) & (EHASHN - 1);
  }
  return -1;
}

static void buildEdges(void) {
  // Clear with wide stores, this table is 4 MB.
  v128_t m1 = wasm_i32x4_splat(-1);
  for (int i = 0; i < EHASHN; i += 4) wasm_v128_store(EHASH + i, m1);
  nE = 0;
  for (int t = 0; t < nT; t++) {
    for (int k = 0; k < 3; k++) {
      int a = TR[t * 3 + k], b = TR[t * 3 + (k + 1) % 3];
      if (a > b) { int x = a; a = b; b = x; }
      uint32_t h = ehash(a, b);
      int found = -1;
      while (EHASH[h] >= 0) {
        int e = EHASH[h];
        if (EA[e] == a && EB[e] == b) { found = e; break; }
        h = (h + 1) & (EHASHN - 1);
      }
      if (found < 0) {
        found = nE++;
        EHASH[h] = found;
        EA[found] = a; EB[found] = b; ET0[found] = t; ET1[found] = -1; EM[found] = 0;
      } else if (ET1[found] < 0) ET1[found] = t;
      TE[t * 3 + k] = found;
    }
  }
  // vertex -> triangle
  for (int i = 0; i <= nV; i++) VS[i] = 0;
  for (int i = 0; i < nT * 3; i++) VS[TR[i] + 1]++;
  for (int i = 0; i < nV; i++) VS[i + 1] += VS[i];
  for (int i = 0; i < nT * 3; i++) VT[VS[TR[i]]++] = i / 3;
  for (int i = nV; i > 0; i--) VS[i] = VS[i - 1];
  VS[0] = 0;
}

static float triAreaUV(int a, int b, int c) {
  return 0.5f * ((RS[b].x - RS[a].x) * (RS[c].y - RS[a].y) - (RS[b].y - RS[a].y) * (RS[c].x - RS[a].x));
}

static int ufFind(int32_t *u, int a) {
  while (u[a] != a) { u[a] = u[u[a]]; a = u[a]; }
  return a;
}

static float edgeCompliance(float du, float dv, float len) {
  // Stiffness is blended by the angle between the edge and the thread directions.
  float c = du / len, s = dv / len;
  float c2 = c * c, s2 = s * s;
  float shear = 4.0f * c2 * s2;                // sin^2(2 theta)
  float axial = PR[PR_KWARP] * c2 + PR[PR_KWEFT] * s2;
  float k = axial * (1.0f - shear) + PR[PR_KSHEAR] * shear;
  return 1.0f / f_max(k, 1e-3f);
}

// Greedy colouring, then bucket by colour and pad so that every SIMD lane group is
// vertex-disjoint. Padding constraints reference dummy immovable vertices.
static int32_t DUMMY(int lane, int k) { return MAXV + ((lane * 4 + k) & 15); }

static void colourSolver(void) {
  for (int i = 0; i < nV; i++) CM[i] = 0;
  int cnt[65];
  for (int i = 0; i < 65; i++) cnt[i] = 0;
  for (int e = 0; e < nE; e++) {
    uint64_t m = ~(CM[EA[e]] | CM[EB[e]]);
    int c = m ? __builtin_ctzll(m) : 63;
    COLR[e] = (uint8_t)c; cnt[c]++;
    CM[EA[e]] |= 1ull << c; CM[EB[e]] |= 1ull << c;
  }
  int start[65], at = 0;
  for (int c = 0; c < 64; c++) { start[c] = at; at += (cnt[c] + 3) & ~3; }
  nSE = at;
  for (int i = 0; i < nSE; i++) ORD[i] = -1;
  for (int e = 0; e < nE; e++) ORD[start[COLR[e]]++] = e;
  for (int i = 0; i < nSE; i++) {
    int e = ORD[i];
    if (e < 0) { SA[i] = DUMMY(i & 3, 0); SB[i] = DUMMY(i & 3, 1); SR[i] = 0; SC[i] = 1; continue; }
    int a = EA[e], b = EB[e];
    float du = RS[a].x - RS[b].x, dv = RS[a].y - RS[b].y;
    float l = f_max(f_sqrt(du * du + dv * dv), 1e-6f);
    SA[i] = a; SB[i] = b; SR[i] = l; SC[i] = edgeCompliance(du, dv, l);
  }
}

INLINE float cot2(float ax, float ay, float bx, float by) {
  float d = ax * bx + ay * by, c = f_abs(ax * by - ay * bx);
  return f_clamp(d / f_max(c, 1e-12f), -12.0f, 12.0f);
}

static int oppVert(int t, int a, int b) {
  for (int k = 0; k < 3; k++) { int v = TR[t * 3 + k]; if (v != a && v != b) return v; }
  return -1;
}

static float OLDR[MAXE];
static void colourHinges(void) {
  for (int i = 0; i < nV; i++) CM[i] = 0;
  int cnt[65];
  for (int i = 0; i < 65; i++) cnt[i] = 0;
  for (int e = 0; e < nE; e++) {
    COLR[e] = 255;
    if (ET1[e] < 0) continue;
    int c = oppVert(ET0[e], EA[e], EB[e]), d = oppVert(ET1[e], EA[e], EB[e]);
    if (c < 0 || d < 0 || c == d) continue;
    uint64_t m = ~(CM[EA[e]] | CM[EB[e]] | CM[c] | CM[d]);
    if (!m) continue;
    int k = __builtin_ctzll(m);
    COLR[e] = (uint8_t)k; cnt[k]++;
    uint64_t bit = 1ull << k;
    CM[EA[e]] |= bit; CM[EB[e]] |= bit; CM[c] |= bit; CM[d] |= bit;
  }
  int start[65], at = 0;
  for (int c = 0; c < 64; c++) { start[c] = at; at += (cnt[c] + 3) & ~3; }
  nH = at;
  for (int i = 0; i < nH; i++) ORD[i] = -1;
  for (int e = 0; e < nE; e++) if (COLR[e] != 255) ORD[start[COLR[e]]++] = e;
  for (int i = 0; i < nH; i++) {
    int e = ORD[i];
    HR[i] = 0; HX[i] = HY[i] = HZ[i] = 0;
    if (e < 0) {
      HA[i] = DUMMY(i & 3, 0); HB[i] = DUMMY(i & 3, 1); HC[i] = DUMMY(i & 3, 2); HD[i] = DUMMY(i & 3, 3);
      HK0[i] = HK1[i] = HK2[i] = HK3[i] = 0; HAL[i] = 1; HL[i] = 1;
      continue;
    }
    int a = EA[e], b = EB[e], c = oppVert(ET0[e], a, b), d = oppVert(ET1[e], a, b);
    HA[i] = a; HB[i] = b; HC[i] = c; HD[i] = d;
    float e0x = RS[b].x - RS[a].x, e0y = RS[b].y - RS[a].y;
    float e1x = RS[c].x - RS[a].x, e1y = RS[c].y - RS[a].y;
    float e2x = RS[d].x - RS[a].x, e2y = RS[d].y - RS[a].y;
    float e3x = RS[c].x - RS[b].x, e3y = RS[c].y - RS[b].y;
    float e4x = RS[d].x - RS[b].x, e4y = RS[d].y - RS[b].y;
    float c01 = cot2(e0x, e0y, e1x, e1y), c02 = cot2(e0x, e0y, e2x, e2y);
    float c03 = cot2(-e0x, -e0y, e3x, e3y), c04 = cot2(-e0x, -e0y, e4x, e4y);
    HK0[i] = c03 + c04; HK1[i] = c01 + c02; HK2[i] = -c01 - c03; HK3[i] = -c02 - c04;
    float A = f_abs(triAreaUV(a, b, c)) + f_abs(triAreaUV(a, b, d));
    HAL[i] = A / 3.0f;
    HL[i] = f_sqrt(e0x * e0x + e0y * e0y);
    if (hasRest) HR[i] = OLDR[e];
  }
}

static void computeMass(void) {
  for (int i = 0; i < nV; i++) MA[i] = 0;
  for (int t = 0; t < nT; t++) {
    int a = TR[t * 3], b = TR[t * 3 + 1], c = TR[t * 3 + 2];
    float A = f_abs(triAreaUV(a, b, c)) / 3.0f;
    MA[a] += A; MA[b] += A; MA[c] += A;
  }
  float s = PR[PR_SPACING];
  float minA = s * s * 0.12f, rho = f_max(PR[PR_DENSITY], 0.005f);
  for (int i = 0; i < nV; i++) {
    // Slivers left by a cut would otherwise be nearly weightless and jitter.
    float m = f_max(MA[i], minA) * rho;
    P[i].w = (FL[i] & F_PIN) ? 0.0f : 1.0f / m;
  }
  for (int i = MAXV; i < MAXV + 16; i++) {
    P[i].x = (float)(i - MAXV); P[i].y = -50; P[i].z = 0; P[i].w = 0; Q[i] = P[i];
    N[i].x = 0; N[i].y = 1; N[i].z = 0; N[i].w = 0;
  }
}

static int32_t HEAPV[MAXV + 16], HEAPI[MAXV + 16];
static int heapN;
INLINE void hset(int i, int v) { HEAPV[i] = v; HEAPI[v] = i; }
static void heapUp(int i) {
  int v = HEAPV[i]; float d = LD[v];
  while (i > 0) { int p = (i - 1) >> 1; if (LD[HEAPV[p]] <= d) break; hset(i, HEAPV[p]); i = p; }
  hset(i, v);
}
static void heapDown(int i) {
  int v = HEAPV[i]; float d = LD[v];
  for (;;) {
    int c = i * 2 + 1; if (c >= heapN) break;
    if (c + 1 < heapN && LD[HEAPV[c + 1]] < LD[HEAPV[c]]) c++;
    if (LD[HEAPV[c]] >= d) break;
    hset(i, HEAPV[c]); i = c;
  }
  hset(i, v);
}

// Spreads the distances of the vertices on the heap over the mesh.
static void geodesics(int straight) {
  while (heapN > 0) {
    int v = HEAPV[0]; heapN--;
    if (heapN > 0) { hset(0, HEAPV[heapN]); heapDown(0); }
    HEAPI[v] = -2;
    for (int k = AS[v]; k < AS[v + 1]; k++) {
      int w = AV[k];
      if (HEAPI[w] == -2) continue;
      float du = RS[v].x - RS[w].x, dv = RS[v].y - RS[w].y;
      float nd = LD[v] + f_sqrt(du * du + dv * dv);
      if (straight) {
        // Film does not shear like a weave, so the straight distance holds. Paths along mesh edges are up to
        // 8% longer than that; anything beyond has gone around a cut.
        int a = LA[v]; float ax = RS[a].x - RS[w].x, ay = RS[a].y - RS[w].y, l = f_sqrt(ax * ax + ay * ay);
        if (nd <= l * 1.09f && RS[a].z == RS[w].z) nd = l;
      }
      if (nd < LD[w]) {
        LD[w] = nd; LA[w] = LA[v];
        if (HEAPI[w] < 0) { hset(heapN, w); heapN++; heapUp(heapN - 1); }
        else heapUp(HEAPI[w]);
      }
    }
  }
}

// Film pulled tight by water draws back from a cut. These edges lie beside one; `gape` shortens them while it is wet.
static int32_t RE[MAXSE];
static float REL[MAXSE], REF[MAXSE];
static int nRE;

// Geodesic distance from every vertex to its nearest pin, through the remaining material.
static void computeLRA(void) {
  hasLRA = 0; heapN = 0;
  for (int i = 0; i < nRE; i++) if (RE[i] < nSE && SA[RE[i]] < MAXV) { int a = SA[RE[i]], b = SB[RE[i]]; float du = RS[a].x - RS[b].x, dv = RS[a].y - RS[b].y; SR[RE[i]] = f_sqrt(du * du + dv * dv); }
  nRE = 0;
  for (int i = 0; i < nV; i++) { LA[i] = -1; LD[i] = 1e9f; HEAPI[i] = -1; }
  if (PR[PR_LRA] < 0.5f) return;
  for (int i = 0; i < nV; i++) if (FL[i] & F_PIN) {
    LA[i] = i; LD[i] = 0; hset(heapN, i); heapN++; hasLRA = 1;
  }
  if (!hasLRA) return;
  for (int i = 0; i <= nV; i++) AS[i] = 0;
  for (int e = 0; e < nE; e++) { AS[EA[e] + 1]++; AS[EB[e] + 1]++; }
  for (int i = 0; i < nV; i++) AS[i + 1] += AS[i];
  for (int e = 0; e < nE; e++) { AV[AS[EA[e]]++] = EB[e]; AV[AS[EB[e]]++] = EA[e]; }
  for (int i = nV; i > 0; i--) AS[i] = AS[i - 1];
  AS[0] = 0;
  geodesics(PR[PR_TAUT] > 0);
  if (PR[PR_TAUT] <= 0) return;
  // Film beside an open cut has lost its tension: give it room to gape. SNT keeps the distances to the pins.
  const float reach = 0.07f; int cuts = 0;
  for (int i = 0; i < nV; i++) SNT[i] = LD[i];
  for (int i = 0; i < nV; i++) { LD[i] = reach; HEAPI[i] = -1; SNE[i] = LA[i]; }
  for (int k = 0; k < nBE; k++) if (BE[k * 4 + 3]) for (int j = 0; j < 2; j++) {
    int i = BE[k * 4 + j]; if (HEAPI[i] >= 0) continue;
    LD[i] = 0; hset(heapN, i); heapN++; heapUp(heapN - 1); cuts = 1;
  }
  if (cuts) {
    geodesics(0);
    for (int i = 0; i < nSE; i++) {
      if (SA[i] >= MAXV) continue;
      float d = f_min(LD[SA[i]], LD[SB[i]]); if (d < reach) { RE[nRE] = i; REL[nRE] = SR[i]; REF[nRE++] = 1 - d / reach; }
    }
  }
  for (int i = 0; i < nV; i++) { LA[i] = SNE[i]; LD[i] = SNT[i] + 0.6f * (reach - f_min(LD[i], reach)); }
}

static void saveRest(void) {
  // Carry plastic creases across a rebuild: hinge values are keyed by edge.
  hasRest = 0;
  if (PR[PR_PLASTIC] <= 0) return;
  for (int e = 0; e < nE; e++) OLDR[e] = 0;
  for (int i = 0; i < nH; i++) {
    if (HA[i] >= MAXV || HR[i] == 0) continue;
    int e = edgeFind(HA[i], HB[i]);
    if (e >= 0) { OLDR[e] = HR[i]; hasRest = 1; }
  }
}

static void buildBoundary(void) {
  nBE = 0;
  for (int e = 0; e < nE; e++) {
    if (ET1[e] >= 0) continue;
    int t = ET0[e], a = EA[e], b = EB[e];
    // keep triangle winding
    for (int k = 0; k < 3; k++)
      if (TR[t * 3 + k] == b && TR[t * 3 + (k + 1) % 3] == a) { int x = a; a = b; b = x; break; }
    BE[nBE * 4] = a; BE[nBE * 4 + 1] = b; BE[nBE * 4 + 2] = oppVert(t, a, b);
    BE[nBE * 4 + 3] = ((FL[a] & F_BORDER) && (FL[b] & F_BORDER)) ? 0 : 1;
    nBE++;
  }
}

static void buildComponents(void) {
  for (int i = 0; i < nV; i++) UF[i] = i;
  for (int e = 0; e < nE; e++) {
    int a = ufFind(UF, EA[e]), b = ufFind(UF, EB[e]);
    if (a != b) { if (a < b) UF[b] = a; else UF[a] = b; }
  }
  nComp = 0;
  for (int i = 0; i < nV; i++) { UF[i] = ufFind(UF, i); if (UF[i] == i && VS[i + 1] > VS[i]) nComp++; }
}

static void rebuildConstraints(void) {
  // Expects buildEdges() to be current. Vertex ids are stable across a cut, so the old
  // hinge list can still hand its plastic creases to the edges that survived.
  saveRest();
  computeMass();
  colourSolver();
  colourHinges();
  buildComponents();
  buildBoundary();
  computeLRA();
  nPair = 0; topoN++;
}

EXPORT(rebuild) void rebuild(void) {
  buildEdges(); rebuildConstraints();
  for (int i = 0; i < nV; i++) CI[i] = -1;
}

// Material parameters changed: refresh masses and compliances without touching topology.
EXPORT(refreshMaterial) void refreshMaterial(void) {
  computeMass();
  for (int i = 0; i < nSE; i++) {
    if (SA[i] >= MAXV) continue;
    float du = RS[SA[i]].x - RS[SB[i]].x, dv = RS[SA[i]].y - RS[SB[i]].y;
    SC[i] = edgeCompliance(du, dv, SR[i]);
  }
  if (PR[PR_PLASTIC] <= 0) for (int i = 0; i < nH; i++) { HR[i] = HX[i] = HY[i] = HZ[i] = 0; }
}
EXPORT(refreshPins) void refreshPins(void) { computeMass(); computeLRA(); }

// ----------------------------------------------------------- normals, frame --

static void computeNormals(void) {
  v128_t z = vsplat(0);
  for (int i = 0; i < nV; i++) vs(&N[i], z);
  for (int t = 0; t < nT; t++) {
    int a = TR[t * 3], b = TR[t * 3 + 1], c = TR[t * 3 + 2];
    v128_t pa = vl(P + a);
    v128_t n = cross3(vsub(vl(P + b), pa), vsub(vl(P + c), pa));
    vs(N + a, vadd(vl(N + a), n)); vs(N + b, vadd(vl(N + b), n)); vs(N + c, vadd(vl(N + c), n));
  }
  for (int i = 0; i < nV; i++) {
    v128_t n = vl(N + i);
    float l = f_sqrt(dot3(n, n));
    if (l > 1e-14f) vs(N + i, vmul(n, vsplat(1.0f / l)));
    else { N[i].x = 0; N[i].y = 1; N[i].z = 0; }
    N[i].w = 0;
  }
}

// Relaxing a position pulls it towards the inside of whatever the cloth is wrapped around: put it back on the surface.
static float cPos[MAXCOL + MAXPC][3];
INLINE v128_t clearOf(int i, v128_t p) {
  float th = PR[PR_THICK] * 0.8f;
  int k = CI[i];
  if (k >= 0) {
    v128_t n = vl(CP + i);
    float d = dot3(n, vsub(p, wasm_f32x4_make(cPos[k][0], cPos[k][1], cPos[k][2], 0))) - CP[i].w - th;
    if (d < 0) p = vsub(p, vmul(wasm_f32x4_replace_lane(n, 3, 0.0f), vsplat(d)));
  }
  float y = wasm_f32x4_extract_lane(p, 1);
  if (PR[PR_FLOOR] > 0.5f && y < th * 0.7f && P[i].y >= 0) p = wasm_f32x4_replace_lane(p, 1, th * 0.7f);
  return p;
}

// Render-side vertex frame: normals, warp tangents and warp/weft strain.
EXPORT(computeFrame) void computeFrame(void) {
  computeNormals();
  v128_t z = vsplat(0);
  for (int i = 0; i < nV; i++) { vs(&TG[i], z); OP[i].w = 0; N[i].w = 0; }
  float maxS = 0;
  for (int t = 0; t < nT; t++) {
    int a = TR[t * 3], b = TR[t * 3 + 1], c = TR[t * 3 + 2];
    float u1 = RS[b].x - RS[a].x, v1 = RS[b].y - RS[a].y, u2 = RS[c].x - RS[a].x, v2 = RS[c].y - RS[a].y;
    float det = u1 * v2 - u2 * v1;
    if (f_abs(det) < 1e-12f) continue;
    float id = 1.0f / det, ar = f_abs(det) * 0.5f;
    v128_t pa = vl(P + a), d1 = vsub(vl(P + b), pa), d2 = vsub(vl(P + c), pa);
    v128_t wu = vmul(vsub(vmul(d1, vsplat(v2)), vmul(d2, vsplat(v1))), vsplat(id));
    v128_t wv = vmul(vsub(vmul(d2, vsplat(u1)), vmul(d1, vsplat(u2))), vsplat(id));
    float lu = f_sqrt(dot3(wu, wu)), lv = f_sqrt(dot3(wv, wv));
    float su = (lu - 1.0f) * ar, sv = (lv - 1.0f) * ar;
    v128_t T = vmul(wu, vsplat(ar));
    vs(TG + a, vadd(vl(TG + a), T)); vs(TG + b, vadd(vl(TG + b), T)); vs(TG + c, vadd(vl(TG + c), T));
    OP[a].w += su; OP[b].w += su; OP[c].w += su;
    N[a].w += sv; N[b].w += sv; N[c].w += sv;
    float m = f_max(lu, lv) - 1.0f; if (m > maxS) maxS = m;
  }
  statStrain = maxS;
  float en = 0;
  // Resolve the frame, then relax normals and interior positions a little over the one-ring:
  // folds that run diagonally to the grid would otherwise glitter with its staircase.
  for (int i = 0; i < nV; i++) {
    float ia = 1.0f / f_max(MA[i] * 3.0f, 1e-12f);
    WD[i].w = N[i].w * ia; OP[i].w *= ia;
    SP[i] = P[i]; SP[i].w = 0;
    SM[i] = N[i]; SM[i].w = 0;
    CM[i] = 0;
  }
  for (int e = 0; e < nE; e++) {
    int a = EA[e], b = EB[e];
    v128_t na = wasm_f32x4_replace_lane(vl(N + a), 3, 1.0f), nb = wasm_f32x4_replace_lane(vl(N + b), 3, 1.0f);
    vs(SM + a, vadd(vl(SM + a), nb)); vs(SM + b, vadd(vl(SM + b), na));
    if (ET1[e] < 0) { CM[a] = CM[b] = 1; }
    vs(SP + a, vadd(vl(SP + a), vsub(vl(P + b), wasm_f32x4_make(0, 0, 0, P[b].w))));
    vs(SP + b, vadd(vl(SP + b), vsub(vl(P + a), wasm_f32x4_make(0, 0, 0, P[a].w))));
  }
  for (int i = 0; i < nV; i++) {
    float deg = SM[i].w, su = OP[i].w, sv = WD[i].w;
    v128_t p = vl(P + i);
    if (!CM[i] && deg > 0 && P[i].w > 0) p = clearOf(i, vadd(p, vmul(vsub(vmul(vl(SP + i), vsplat(1.0f / (deg + 1))), p), vsplat(0.45f))));
    v128_t n = wasm_f32x4_replace_lane(vadd(vl(SM + i), vmul(vl(N + i), vsplat(deg * 0.35f))), 3, 0.0f);
    float l = f_sqrt(dot3(n, n));
    if (l > 1e-9f) n = vmul(n, vsplat(1.0f / l)); else n = wasm_f32x4_replace_lane(vl(N + i), 3, 0.0f);
    v128_t T = wasm_f32x4_replace_lane(vl(TG + i), 3, 0.0f);
    T = vsub(T, vmul(n, vsplat(dot3(T, n))));
    l = f_sqrt(dot3(T, T));
    T = l > 1e-12f ? vmul(T, vsplat(1.0f / l)) : wasm_f32x4_make(1, 0, 0, 0);
    vs(TG + i, wasm_f32x4_replace_lane(T, 3, WT[i]));
    vs(OP + i, wasm_f32x4_replace_lane(p, 3, su));
    vs(RN + i, wasm_f32x4_replace_lane(n, 3, sv));
    if (P[i].w > 0) en += 0.5f / P[i].w * dot3(vl(V + i), vl(V + i));
  }
  statEnergy = en;
}

// -------------------------------------------------------------------- wind --

INLINE float nhash(int x, int y, int z) {
  uint32_t h = (uint32_t)x * 0x8da6b343u ^ (uint32_t)y * 0xd8163841u ^ (uint32_t)z * 0xcb1ab31fu;
  h ^= h >> 13; h *= 0x5bd1e995u; h ^= h >> 15;
  return (float)(h & 0xffffff) * (2.0f / 16777215.0f) - 1.0f;
}
static float noise3(float x, float y, float z) {
  float fx = f_floor(x), fy = f_floor(y), fz = f_floor(z);
  int ix = (int)fx, iy = (int)fy, iz = (int)fz;
  x -= fx; y -= fy; z -= fz;
  x = x * x * (3 - 2 * x); y = y * y * (3 - 2 * y); z = z * z * (3 - 2 * z);
  float a = nhash(ix, iy, iz), b = nhash(ix + 1, iy, iz), c = nhash(ix, iy + 1, iz), d = nhash(ix + 1, iy + 1, iz);
  float e = nhash(ix, iy, iz + 1), f = nhash(ix + 1, iy, iz + 1), g = nhash(ix, iy + 1, iz + 1), h = nhash(ix + 1, iy + 1, iz + 1);
  float p = a + (b - a) * x, q = c + (d - c) * x, r = e + (f - e) * x, s = g + (h - g) * x;
  p += (q - p) * y; r += (s - r) * y;
  return p + (r - p) * z;
}

#define WG 11
static vec4 WL[WG * WG * WG] A16;   // turbulence lattice over the cloth's bounding box
static int windActive;

static void computeWind(void) {
  float wx = PR[PR_WINDX], wy = PR[PR_WINDY], wz = PR[PR_WINDZ];
  float sp = f_sqrt(wx * wx + wy * wy + wz * wz);
  float gust = PR[PR_GUST], turb = PR[PR_TURB];
  int blow = PR[PR_BLOWON] > 0.5f, was = windActive;
  windActive = sp > 1e-3f || turb > 1e-3f || blow;
  if (!windActive) {
    if (was || frameNo == 0) for (int i = 0; i < nV; i++) { WD[i].x = WD[i].y = WD[i].z = 0; }
    return;
  }
  float t = simTime;
  // Large scale gust: slow noise in time.
  float g1 = noise3(t * 0.45f, 3.7f, 9.1f) * 0.65f + noise3(t * 1.35f, 11.2f, 5.3f) * 0.35f;
  float amp = f_max(0.0f, 1.0f + gust * g1 * 1.6f);
  float k = 1.0f / f_max(PR[PR_TURBSCALE], 0.05f);
  float ts = turb * (0.35f + 0.65f * f_min(sp, 6.0f) * 0.4f);
  v128_t base = wasm_f32x4_make(wx * amp, wy * amp, wz * amp, 0);

  // Turbulence is evaluated on a lattice, carried downwind, and interpolated per vertex.
  int useT = ts > 1e-3f;
  v128_t lo = vsplat(1e9f), hi = vsplat(-1e9f);
  if (useT) {
    for (int i = 0; i < nV; i++) { v128_t p = vl(P + i); lo = wasm_f32x4_pmin(lo, p); hi = wasm_f32x4_pmax(hi, p); }
    lo = wasm_f32x4_max(lo, vsplat(-4)); hi = wasm_f32x4_min(hi, vsplat(4));
    v128_t cell = vmul(vsub(hi, lo), vsplat(1.0f / (WG - 1)));
    cell = wasm_f32x4_max(cell, vsplat(1e-3f));
    float ox = wasm_f32x4_extract_lane(lo, 0), oy = wasm_f32x4_extract_lane(lo, 1), oz = wasm_f32x4_extract_lane(lo, 2);
    float dx = wasm_f32x4_extract_lane(cell, 0), dy = wasm_f32x4_extract_lane(cell, 1), dz = wasm_f32x4_extract_lane(cell, 2);
    float w = t * 0.9f;
    for (int c = 0, z = 0; z < WG; z++) for (int y = 0; y < WG; y++) for (int x = 0; x < WG; x++, c++) {
      float X = (ox + x * dx) * k - wx * k * t * 0.8f, Y = (oy + y * dy) * k - wy * k * t * 0.8f, Z = (oz + z * dz) * k - wz * k * t * 0.8f;
      WL[c].x = ts * (noise3(X, Y + w, Z) + 0.5f * noise3(X * 2.3f + 7, Y * 2.3f, Z * 2.3f + w));
      WL[c].y = ts * 0.7f * (noise3(X + 31.4f, Y, Z + w) + 0.5f * noise3(X * 2.3f, Y * 2.3f + 13, Z * 2.3f + w));
      WL[c].z = ts * (noise3(X, Y + 47.2f + w, Z) + 0.5f * noise3(X * 2.3f, Y * 2.3f + w, Z * 2.3f + 29));
    }
    hi = vdiv(vsplat(1), cell);
  }
  vec3 bo = v3(PR[PR_BLOWX], PR[PR_BLOWY], PR[PR_BLOWZ]), bd = v3(PR[PR_BLOWDX], PR[PR_BLOWDY], PR[PR_BLOWDZ]);
  float bs = PR[PR_BLOWSPEED];
  v128_t top = vsplat(WG - 1.001f);
  for (int i = 0; i < nV; i++) {
    v128_t W = base;
    if (useT) {
      v128_t g = wasm_f32x4_max(vsplat(0), wasm_f32x4_min(top, vmul(vsub(vl(P + i), lo), hi)));
      v128_t f = wasm_f32x4_floor(g), r = vsub(g, f), I = wasm_i32x4_trunc_sat_f32x4(f);
      const vec4 *L = WL + (wasm_i32x4_extract_lane(I, 2) * WG + wasm_i32x4_extract_lane(I, 1)) * WG + wasm_i32x4_extract_lane(I, 0);
      v128_t fx = wasm_i32x4_shuffle(r, r, 0, 0, 0, 0), fy = wasm_i32x4_shuffle(r, r, 1, 1, 1, 1), fz = wasm_i32x4_shuffle(r, r, 2, 2, 2, 2);
#define MIX(a, b, q) vadd(a, vmul(vsub(b, a), q))
      v128_t a = MIX(vl(L), vl(L + 1), fx), b = MIX(vl(L + WG), vl(L + WG + 1), fx);
      const vec4 *M = L + WG * WG;
      v128_t c = MIX(vl(M), vl(M + 1), fx), d = MIX(vl(M + WG), vl(M + WG + 1), fx);
      a = MIX(a, b, fy); c = MIX(c, d, fy);
      W = vadd(W, MIX(a, c, fz));
#undef MIX
    }
    if (blow) {
      vec3 r = sub3(v3(P[i].x, P[i].y, P[i].z), bo);
      float a = d3(r, bd);
      if (a > 0) {
        vec3 l = sub3(r, mul3(bd, a));
        float rad = 0.07f + a * 0.16f, q = d3(l, l) / (rad * rad);
        if (q < 9) {
          float s = bs / (1.0f + a * 0.35f) / (1.0f + q * q);
          s *= 1.0f + 0.35f * noise3(P[i].x * 9 + t * 20, P[i].y * 9, P[i].z * 9);
          W = vadd(W, wasm_f32x4_make((bd.x + l.x * 0.6f) * s, (bd.y + l.y * 0.6f) * s, (bd.z + l.z * 0.6f) * s, 0));
        }
      }
    }
    vs(WD + i, W);
  }
}

// ------------------------------------------------------------- constraints --

INLINE void load4(const vec4 *A, const int32_t *I, v128_t *x, v128_t *y, v128_t *z, v128_t *w) {
  v128_t a = vl(A + I[0]), b = vl(A + I[1]), c = vl(A + I[2]), d = vl(A + I[3]);
  TRANSPOSE4(a, b, c, d);
  *x = a; *y = b; *z = c; *w = d;
}
INLINE void store4(vec4 *A, const int32_t *I, v128_t x, v128_t y, v128_t z, v128_t w) {
  TRANSPOSE4(x, y, z, w);
  vs(A + I[0], x); vs(A + I[1], y); vs(A + I[2], z); vs(A + I[3], w);
}

INLINE void stretchGroup(int i, v128_t idt2, v128_t comp, v128_t gam, const int damp) {
  v128_t ax, ay, az, aw, bx, by, bz, bw;
  load4(P, SA + i, &ax, &ay, &az, &aw);
  load4(P, SB + i, &bx, &by, &bz, &bw);
  v128_t dx = vsub(ax, bx), dy = vsub(ay, by), dz = vsub(az, bz);
  v128_t l2 = vadd(vadd(vmul(dx, dx), vmul(dy, dy)), vmul(dz, dz));
  v128_t il = vdiv(vsplat(1), vsqrt(vadd(l2, vsplat(1e-16f))));
  v128_t len = vmul(l2, il);
  v128_t C = vsub(len, wasm_v128_load(SR + i));
  v128_t al = vmul(wasm_v128_load(SC + i), idt2);
  // Real fabric buckles instead of compressing, so compression is much softer.
  al = wasm_v128_bitselect(vmul(al, comp), al, wasm_f32x4_lt(C, vsplat(0)));
  v128_t w = vadd(aw, bw);
  v128_t num = C, den = vadd(vadd(w, al), vsplat(1e-9f));
  if (damp) {
    v128_t qx, qy, qz, qw, rx, ry, rz, rw;
    load4(Q, SA + i, &qx, &qy, &qz, &qw);
    load4(Q, SB + i, &rx, &ry, &rz, &rw);
    v128_t vx = vsub(vsub(ax, qx), vsub(bx, rx)), vy = vsub(vsub(ay, qy), vsub(by, ry)), vz = vsub(vsub(az, qz), vsub(bz, rz));
    v128_t cd = vmul(vadd(vadd(vmul(vx, dx), vmul(vy, dy)), vmul(vz, dz)), il);
    num = vadd(num, vmul(gam, cd));
    den = vadd(den, vmul(gam, w));
  }
  v128_t s = vmul(vdiv(num, den), il);
  v128_t sa = vmul(s, aw), sb = vmul(s, bw);
  store4(P, SA + i, vsub(ax, vmul(dx, sa)), vsub(ay, vmul(dy, sa)), vsub(az, vmul(dz, sa)), aw);
  store4(P, SB + i, vadd(bx, vmul(dx, sb)), vadd(by, vmul(dy, sb)), vadd(bz, vmul(dz, sb)), bw);
}

static void solveStretch(float dt, int reverse) {
  v128_t idt2 = vsplat(1.0f / (dt * dt)), comp = vsplat(f_max(PR[PR_COMPRESS], 1.0f));
  float g = PR[PR_STRETCHDAMP] / dt;
  v128_t gam = vsplat(g);
  if (g > 0.01f) {
    if (reverse) for (int i = nSE - 4; i >= 0; i -= 4) stretchGroup(i, idt2, comp, gam, 1);
    else for (int i = 0; i < nSE; i += 4) stretchGroup(i, idt2, comp, gam, 1);
  } else {
    if (reverse) for (int i = nSE - 4; i >= 0; i -= 4) stretchGroup(i, idt2, comp, gam, 0);
    else for (int i = 0; i < nSE; i += 4) stretchGroup(i, idt2, comp, gam, 0);
  }
}

INLINE void bendGroup(int i, v128_t ka, v128_t gam, const int damp, const int rest) {
  v128_t ax, ay, az, aw, bx, by, bz, bw, cx, cy, cz, cw, dx, dy, dz, dw;
  load4(P, HA + i, &ax, &ay, &az, &aw);
  load4(P, HB + i, &bx, &by, &bz, &bw);
  load4(P, HC + i, &cx, &cy, &cz, &cw);
  load4(P, HD + i, &dx, &dy, &dz, &dw);
  v128_t k0 = wasm_v128_load(HK0 + i), k1 = wasm_v128_load(HK1 + i), k2 = wasm_v128_load(HK2 + i), k3 = wasm_v128_load(HK3 + i);
#define COMB(a, b, c, d) vadd(vadd(vmul(k0, a), vmul(k1, b)), vadd(vmul(k2, c), vmul(k3, d)))
  v128_t ex = COMB(ax, bx, cx, dx), ey = COMB(ay, by, cy, dy), ez = COMB(az, bz, cz, dz);
  v128_t W = vadd(vadd(vmul(vmul(k0, k0), aw), vmul(vmul(k1, k1), bw)), vadd(vmul(vmul(k2, k2), cw), vmul(vmul(k3, k3), dw)));
  v128_t den = vadd(W, vmul(wasm_v128_load(HAL + i), ka));
  v128_t nx = ex, ny = ey, nz = ez;
  if (rest) {
    nx = vsub(nx, wasm_v128_load(HX + i)); ny = vsub(ny, wasm_v128_load(HY + i)); nz = vsub(nz, wasm_v128_load(HZ + i));
  }
  if (damp) {
    v128_t qa, qb, qc, qd, ra, rb, rc, rd, sa, sb, sc, sd, t;
    load4(Q, HA + i, &qa, &ra, &sa, &t); load4(Q, HB + i, &qb, &rb, &sb, &t);
    load4(Q, HC + i, &qc, &rc, &sc, &t); load4(Q, HD + i, &qd, &rd, &sd, &t);
    nx = vadd(nx, vmul(gam, vsub(ex, COMB(qa, qb, qc, qd))));
    ny = vadd(ny, vmul(gam, vsub(ey, COMB(ra, rb, rc, rd))));
    nz = vadd(nz, vmul(gam, vsub(ez, COMB(sa, sb, sc, sd))));
    den = vadd(den, vmul(gam, W));
  }
  v128_t s = vdiv(vsplat(-1), vadd(den, vsplat(1e-9f)));
  nx = vmul(nx, s); ny = vmul(ny, s); nz = vmul(nz, s);
  v128_t f0 = vmul(k0, aw), f1 = vmul(k1, bw), f2 = vmul(k2, cw), f3 = vmul(k3, dw);
  store4(P, HA + i, vadd(ax, vmul(nx, f0)), vadd(ay, vmul(ny, f0)), vadd(az, vmul(nz, f0)), aw);
  store4(P, HB + i, vadd(bx, vmul(nx, f1)), vadd(by, vmul(ny, f1)), vadd(bz, vmul(nz, f1)), bw);
  store4(P, HC + i, vadd(cx, vmul(nx, f2)), vadd(cy, vmul(ny, f2)), vadd(cz, vmul(nz, f2)), cw);
  store4(P, HD + i, vadd(dx, vmul(nx, f3)), vadd(dy, vmul(ny, f3)), vadd(dz, vmul(nz, f3)), dw);
#undef COMB
}

// Bending is soft next to stretching, so it runs on a coarser clock: `rate` substeps at
// once, with the impulse scaled to match.
static void solveBend(float dt, int reverse, int rate) {
  float kb = PR[PR_KBEND] * rate;
  if (kb <= 0) return;
  v128_t ka = vsplat(1.0f / (kb * dt * dt));
  float g = PR[PR_BENDDAMP] / dt;
  v128_t gam = vsplat(g);
  int rest = PR[PR_PLASTIC] > 0;
#define RUN(D, R) \
  if (reverse) for (int i = nH - 4; i >= 0; i -= 4) bendGroup(i, ka, gam, D, R); \
  else for (int i = 0; i < nH; i += 4) bendGroup(i, ka, gam, D, R);
  if (g > 0.01f) { if (rest) { RUN(1, 1) } else { RUN(1, 0) } }
  else { if (rest) { RUN(0, 1) } else { RUN(0, 0) } }
#undef RUN
}

// Hinges that bend past the yield angle remember part of the fold.
static void updatePlastic(void) {
  float pl = PR[PR_PLASTIC];
  if (pl <= 0) return;
  float yield = PR[PR_YIELD];
  for (int i = 0; i < nH; i++) {
    if (HA[i] >= MAXV) continue;
    vec4 *a = P + HA[i], *b = P + HB[i], *c = P + HC[i], *d = P + HD[i];
    vec3 k = v3(HK0[i] * a->x + HK1[i] * b->x + HK2[i] * c->x + HK3[i] * d->x,
                HK0[i] * a->y + HK1[i] * b->y + HK2[i] * c->y + HK3[i] * d->y,
                HK0[i] * a->z + HK1[i] * b->z + HK2[i] * c->z + HK3[i] * d->z);
    vec3 n = v3(N[HA[i]].x + N[HB[i]].x, N[HA[i]].y + N[HB[i]].y, N[HA[i]].z + N[HB[i]].z);
    float l = len3(n);
    if (l < 1e-6f) continue;
    n = mul3(n, 1.0f / l);
    float cur = d3(k, n), th = yield * HL[i], ex = cur - HR[i];
    if (ex > th) HR[i] += (ex - th) * pl; else if (ex < -th) HR[i] += (ex + th) * pl;
    float lim = 2.2f * HL[i];
    HR[i] = f_clamp(HR[i], -lim, lim);
    HX[i] = n.x * HR[i]; HY[i] = n.y * HR[i]; HZ[i] = n.z * HR[i];
  }
}

static void solveLRA(void) {
  for (int i = 0; i < nV; i++) {
    int a = LA[i];
    if (a < 0 || P[i].w == 0) continue;
    v128_t d = vsub(vl(P + i), vl(P + a));
    float l2 = dot3(d, d), L = LD[i] * 1.012f;
    if (l2 <= L * L) continue;
    float l = f_sqrt(l2), s = (L - l) / l * 0.6f;
    float w = P[i].w;
    vs(P + i, vadd(vl(P + i), vmul(d, vsplat(s))));
    P[i].w = w;
  }
}

// ---------------------------------------------------------- self collision --

INLINE uint32_t cellKey(int x, int y, int z) {
  // x neighbours land in adjacent buckets, so two cells scan as one range
  return ((uint32_t)x + (uint32_t)y * 0x9E3779B1u + (uint32_t)z * 0x5bd1e995u) & (HASHN - 1);
}

static void buildPairs(float thick, float margin) {
  float r = thick + margin, r2 = r * r, ih = 0.5f / r;   // cells are 2r wide
  float sp = PR[PR_SPACING], skip2 = sp * sp * 2.6f * 2.6f, near2 = thick * thick;
  for (int i = 0; i <= HASHN; i++) HS[i] = 0;
  for (int i = 0; i < nV; i++) {
    uint32_t k = cellKey((int)f_floor(P[i].x * ih), (int)f_floor(P[i].y * ih), (int)f_floor(P[i].z * ih));
    HC2[i] = (int32_t)k; HS[k + 1]++;
  }
  for (int i = 0; i < HASHN; i++) HS[i + 1] += HS[i];
  for (int i = 0; i < nV; i++) { int s = HS[HC2[i]]++; SO[s] = i; SP[s] = P[i]; }
  for (int i = HASHN; i > 0; i--) HS[i] = HS[i - 1];
  HS[0] = 0;
  nPair = 0;
  for (int s = 0; s < nV; s++) {
    float x = SP[s].x, y = SP[s].y, z = SP[s].z;
    int i = SO[s];
    // the r-ball around the point reaches at most the nearer half of its neighbours
    float gx = x * ih, gy = y * ih, gz = z * ih;
    int cx = (int)f_floor(gx - 0.5f), cy = (int)f_floor(gy - 0.5f), cz = (int)f_floor(gz - 0.5f);
    v128_t ps = vl(SP + s);
    for (int dz = 0; dz <= 1; dz++) for (int dy = 0; dy <= 1; dy++) {
      uint32_t k0 = cellKey(cx, cy + dy, cz + dz);
      int lo = HS[k0], hi = k0 + 2 <= HASHN ? HS[k0 + 2] : HS[HASHN];
      if (lo <= s) lo = s + 1;
      // a row that runs past the last bucket goes on at the first
      for (int wrap = k0 + 2 > HASHN; wrap >= 0; wrap--, lo = s + 1, hi = HS[1]) for (int q = lo; q < hi; q++) {
        v128_t d = vsub(ps, vl(SP + q));
        float l2 = dot3(d, d);
        if (l2 > r2) continue;
        int j = SO[q];
        float du = RS[i].x - RS[j].x, dv = RS[i].y - RS[j].y;
        float m2 = du * du + dv * dv;
        if (UF[i] == UF[j] ? m2 < skip2 : m2 < near2) continue;
        if (nPair >= MAXPAIR) return;
        PA[nPair] = i; PB[nPair] = j;
        PD[nPair] = thick;
        nPair++;
      }
    }
  }
}

static void solvePairs(void) {
  float fr = PR[PR_SELFFRIC] * 0.5f;
  for (int k = 0; k < nPair; k++) {
    int i = PA[k], j = PB[k];
    v128_t pi = vl(P + i), pj = vl(P + j);
    v128_t d = vsub(pi, pj);
    float l2 = dot3(d, d), m = PD[k];
    if (l2 >= m * m || l2 < 1e-14f) continue;
    float wi = P[i].w, wj = P[j].w, w = wi + wj;
    if (w == 0) continue;
    float l = f_sqrt(l2), s = (m - l) / (l * w);
    v128_t ni = vadd(pi, vmul(d, vsplat(s * wi)));
    v128_t nj = vsub(pj, vmul(d, vsplat(s * wj)));
    // friction: pull the tangential parts of both displacements together
    v128_t rv = vsub(vsub(ni, vl(Q + i)), vsub(nj, vl(Q + j)));
    float vn = dot3(rv, d) / l2;
    rv = vsub(rv, vmul(d, vsplat(vn)));
    ni = vsub(ni, vmul(rv, vsplat(fr * wi / w)));
    nj = vadd(nj, vmul(rv, vsplat(fr * wj / w)));
    vs(P + i, wasm_f32x4_replace_lane(ni, 3, wi));
    vs(P + j, wasm_f32x4_replace_lane(nj, 3, wj));
  }
}

// --------------------------------------------------------------- colliders --

static float cRot[MAXCOL + MAXPC][4], cVel[MAXCOL + MAXPC][3], cAng[MAXCOL + MAXPC][3], cImp[MAXCOL + MAXPC][3], cRad[MAXCOL + MAXPC];
static float vesselDist(int k, vec3 p, vec3 *n);
static float pieceDist(int i, vec3 p, vec3 *n);
static int nPc;
static float cTrq[MAXCOL + MAXPC][3];

static float sdfSample(vec3 p, vec3 *g) {
  float x = (p.x - sdfO[0]) / sdfH, y = (p.y - sdfO[1]) / sdfH, z = (p.z - sdfO[2]) / sdfH;
  int nx = sdfN[0], ny = sdfN[1], nz = sdfN[2];
  if (x < 1 || y < 1 || z < 1 || x > nx - 2.001f || y > ny - 2.001f || z > nz - 2.001f) { *g = v3(0, 1, 0); return 1e3f; }
  int ix = (int)x, iy = (int)y, iz = (int)z;
  float fx = x - ix, fy = y - iy, fz = z - iz;
  const float *b = SDF + (iz * ny + iy) * nx + ix;
  int sy = nx, sz = nx * ny;
  float c000 = b[0], c100 = b[1], c010 = b[sy], c110 = b[sy + 1];
  float c001 = b[sz], c101 = b[sz + 1], c011 = b[sz + sy], c111 = b[sz + sy + 1];
  float x00 = c000 + (c100 - c000) * fx, x10 = c010 + (c110 - c010) * fx;
  float x01 = c001 + (c101 - c001) * fx, x11 = c011 + (c111 - c011) * fx;
  float y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
  float gx = ((c100 - c000) * (1 - fy) + (c110 - c010) * fy) * (1 - fz) + ((c101 - c001) * (1 - fy) + (c111 - c011) * fy) * fz;
  float gy = (x10 - x00) * (1 - fz) + (x11 - x01) * fz;
  float gz = y1 - y0;
  float l = f_sqrt(gx * gx + gy * gy + gz * gz) + 1e-12f;
  *g = v3(gx / l, gy / l, gz / l);
  return y0 + gz * fz;
}

// Signed distance and normal in collider space.
static float shapeDist(const float *c, vec3 p, vec3 *n) {
  int type = (int)c[0];
  if (type == 0) { // sphere
    float l = len3(p) + 1e-12f;
    *n = mul3(p, 1.0f / l);
    return l - c[1];
  }
  if (type == 1) { // rounded box: half extents 1..3, radius 4
    float r = c[4];
    float qx = f_abs(p.x) - (c[1] - r), qy = f_abs(p.y) - (c[2] - r), qz = f_abs(p.z) - (c[3] - r);
    float sx = p.x < 0 ? -1.0f : 1.0f, sy = p.y < 0 ? -1.0f : 1.0f, sz = p.z < 0 ? -1.0f : 1.0f;
    float mx = f_max(qx, 0), my = f_max(qy, 0), mz = f_max(qz, 0);
    float o = f_sqrt(mx * mx + my * my + mz * mz);
    if (o > 1e-9f) { *n = v3(sx * mx / o, sy * my / o, sz * mz / o); return o - r; }
    if (qx > qy && qx > qz) { *n = v3(sx, 0, 0); return qx - r; }
    if (qy > qz) { *n = v3(0, sy, 0); return qy - r; }
    *n = v3(0, 0, sz); return qz - r;
  }
  if (type == 2) { // capsule along y: radius, half height
    float h = f_clamp(p.y, -c[2], c[2]);
    vec3 d = v3(p.x, p.y - h, p.z);
    float l = len3(d) + 1e-12f;
    *n = mul3(d, 1.0f / l);
    return l - c[1];
  }
  if (type == 3) { // torus around y: major, minor
    float l = f_sqrt(p.x * p.x + p.z * p.z) + 1e-12f;
    vec3 d = v3(p.x - p.x / l * c[1], p.y, p.z - p.z / l * c[1]);
    float k = len3(d) + 1e-12f;
    *n = mul3(d, 1.0f / k);
    return k - c[2];
  }
  if (type == 4) { // rounded cylinder along y: radius, half height, rounding
    float r = c[3], l = f_sqrt(p.x * p.x + p.z * p.z) + 1e-12f;
    float qx = l - (c[1] - r), qy = f_abs(p.y) - (c[2] - r), sy = p.y < 0 ? -1.0f : 1.0f;
    float mx = f_max(qx, 0), my = f_max(qy, 0), o = f_sqrt(mx * mx + my * my);
    float nr, ny, dist;
    if (o > 1e-9f) { nr = mx / o; ny = sy * my / o; dist = o - r; }
    else if (qx > qy) { nr = 1; ny = 0; dist = qx - r; }
    else { nr = 0; ny = sy; dist = qy - r; }
    *n = v3(p.x / l * nr, ny, p.z / l * nr);
    return dist;
  }
  if (type == 6) return vesselDist((int)c[1], p, n);
  if (type == 7) return pieceDist((int)c[1], p, n);
  return sdfSample(p, n);
}

static float boundRadius(const float *c) {
  switch ((int)c[0]) {
    case 0: return c[1];
    case 1: return f_sqrt(c[1] * c[1] + c[2] * c[2] + c[3] * c[3]);
    case 2: return c[1] + c[2];
    case 3: return c[1] + c[2];
    case 4: return f_sqrt(c[1] * c[1] + c[2] * c[2]);
    case 6: return c[2];
  }
  return 1e6f;
}

static float cWas[MAXCOL + MAXPC][3];  // centre of a collider at the start of the substep

static void refreshContacts(float skin) {
  for (int i = 0; i < nV; i++) CI[i] = -1;
  statContacts = 0; float lo[3] = {1e9f, 1e9f, 1e9f}, hi[3] = {-1e9f, -1e9f, -1e9f};
  if (nPc) for (int i = 0; i < nV; i++) { const float *p = &P[i].x; for (int a = 0; a < 3; a++) { lo[a] = f_min(lo[a], p[a]); hi[a] = f_max(hi[a], p[a]); } }
  for (int e = 0; e < nCol + nPc; e++) {
    int k = e < nCol ? e : MAXCOL + e - nCol; const float *c = CO[k];
    if (c[25] < 0.5f || c[28] > 0.5f || c[30] > 0.5f) continue;      // 30: a rail that the cloth hangs from
    if (e >= nCol) { float r = cRad[k] + skin; int off = 0; for (int a = 0; a < 3; a++) if (cPos[k][a] + r < lo[a] || cPos[k][a] - r > hi[a]) off = 1; if (off) continue; }
    float R = cRad[k] + skin, R2 = R * R;
    vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]);
    v128_t cpv = wasm_f32x4_make(cp.x, cp.y, cp.z, 0);
    int sphere = (int)c[0] == 0;
    for (int i = 0; i < nV; i++) {
      v128_t dv = vsub(vl(P + i), cpv);
      float l2 = dot3(dv, dv);
      if (l2 > R2) continue;
      vec3 rel = v3(P[i].x - cp.x, P[i].y - cp.y, P[i].z - cp.z), n;
      float d;
      if (sphere) {
        float l = f_sqrt(l2) + 1e-12f;
        n = mul3(rel, 1.0f / l); d = l - c[1];
        if (c[20] > 0.5f && k < MAXCOL) {      // a point that tension has drawn into or across a ball goes back to the side that it came from
          vec3 r0 = v3(Q[i].x - cWas[k][0], Q[i].y - cWas[k][1], Q[i].z - cWas[k][2]), m = sub3(rel, r0); float l0 = len3(r0), mm = d3(m, m);
          if (l0 > 0.7f * c[1]) { vec3 u = mul3(r0, 1 / l0), q = add3(r0, mul3(m, f_clamp(-d3(r0, m) / (mm + 1e-12f), 0, 1))); if (len3(q) < 0.85f * c[1]) { n = u; d = d3(u, rel) - c[1]; } }
        }
      } else {
        vec3 lp = qrotInv(cRot[k], rel);
        d = shapeDist(c, lp, &n);
        if (d > skin) continue;
        n = qrot(cRot[k], n);
      }
      if (CI[i] >= 0) {
        // keep the closest surface
        vec4 *o = CP + i;
        float *op = cPos[CI[i]];
        float od = o->x * (P[i].x - op[0]) + o->y * (P[i].y - op[1]) + o->z * (P[i].z - op[2]) - o->w;
        if (od <= d) continue;
      }
      CI[i] = k; statContacts++;
      // plane relative to the collider centre: n . (x - c) = w is the surface
      CP[i].x = n.x; CP[i].y = n.y; CP[i].z = n.z;
      CP[i].w = d3(n, rel) - d;
    }
  }
}

// The skin as a smooth surface: a weighted plane through the nearest skin points, found with a grid.
#define SKCELL 0.028f
#define SKGRID 262144
static int skStart[SKGRID + 1], skItem[MAXSKIN], skN[3];
static float skLo[3];
static vec4 SKP[MAXV], SKM[MAXV];      // plane n, w at the last refresh; surface motion per frame, w = 1 when in use
static float skAt;                    // moment of the last refresh, 0..1 of the frame

static void skinGrid(void) {
  float hi[3] = {-1e9f, -1e9f, -1e9f}; skLo[0] = skLo[1] = skLo[2] = 1e9f;
  for (int i = 0; i < nSkin; i++) { const float *p = &SK1[i].x; for (int a = 0; a < 3; a++) { skLo[a] = f_min(skLo[a], p[a]); hi[a] = f_max(hi[a], p[a]); } }
  for (int a = 0; a < 3; a++) { skN[a] = (int)((hi[a] - skLo[a]) / SKCELL) + 1; if (skN[a] > 120) skN[a] = 120; }
  while (skN[0] * skN[1] * skN[2] > SKGRID) { int m = skN[0] > skN[1] ? 0 : 1; if (skN[2] > skN[m]) m = 2; skN[m]--; }
  int cells = skN[0] * skN[1] * skN[2];
  for (int i = 0; i <= cells; i++) skStart[i] = 0;
  #define SKC(p) ({ int q_[3]; const float *f_ = &(p).x; for (int a = 0; a < 3; a++) { q_[a] = (int)((f_[a] - skLo[a]) / SKCELL); if (q_[a] < 0) q_[a] = 0; if (q_[a] >= skN[a]) q_[a] = skN[a] - 1; } (q_[2] * skN[1] + q_[1]) * skN[0] + q_[0]; })
  for (int i = 0; i < nSkin; i++) skStart[SKC(SK1[i]) + 1]++;
  for (int i = 0; i < cells; i++) skStart[i + 1] += skStart[i];
  for (int i = nSkin - 1; i >= 0; i--) { int c = SKC(SK1[i]); skItem[--skStart[c + 1]] = i; }
  for (int i = 0; i < cells; i++) skStart[i] = skStart[i + 1];
  skStart[cells] = nSkin;
}

static void refreshSkin(float f, float reach) {
  skAt = f; skTouch = 0;
  const float R2 = 0.040f * 0.040f;
  for (int i = 0; i < nV; i++) {
    SKM[i].w = 0;
    if (P[i].w == 0) continue;
    int q[3]; const float *x = &P[i].x; int out = 0;
    for (int a = 0; a < 3; a++) { float t = (x[a] - skLo[a]) / SKCELL; if (t < -1.4f || t > skN[a] + 1.4f) { out = 1; break; } q[a] = (int)(t + 2.0f) - 2; }
    if (out) continue;
    int best = -1; float bd = R2;
    for (int cz = q[2] - 1; cz <= q[2] + 1; cz++) { if (cz < 0 || cz >= skN[2]) continue; for (int cy = q[1] - 1; cy <= q[1] + 1; cy++) { if (cy < 0 || cy >= skN[1]) continue; for (int cx = q[0] - 1; cx <= q[0] + 1; cx++) { if (cx < 0 || cx >= skN[0]) continue;
      int c = (cz * skN[1] + cy) * skN[0] + cx;
      for (int e = skStart[c]; e < skStart[c + 1]; e++) { int j = skItem[e]; float dx = x[0] - SK1[j].x, dy = x[1] - SK1[j].y, dz = x[2] - SK1[j].z, d2 = dx * dx + dy * dy + dz * dz; if (d2 < bd) { bd = d2; best = j; } }
    } } }
    if (best < 0) continue;
    vec3 n = v3(0, 0, 0), p = v3(0, 0, 0), m = v3(0, 0, 0); float sw = 0, B2 = f_min(R2, 4.0f * bd + 0.018f * 0.018f);
    for (int cz = q[2] - 1; cz <= q[2] + 1; cz++) { if (cz < 0 || cz >= skN[2]) continue; for (int cy = q[1] - 1; cy <= q[1] + 1; cy++) { if (cy < 0 || cy >= skN[1]) continue; for (int cx = q[0] - 1; cx <= q[0] + 1; cx++) { if (cx < 0 || cx >= skN[0]) continue;
      int c = (cz * skN[1] + cy) * skN[0] + cx;
      for (int e = skStart[c]; e < skStart[c + 1]; e++) {
        int j = skItem[e]; float dx = x[0] - SK1[j].x, dy = x[1] - SK1[j].y, dz = x[2] - SK1[j].z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > B2 || SKN[j].x * SKN[best].x + SKN[j].y * SKN[best].y + SKN[j].z * SKN[best].z < 0.2f) continue;
        float w = 1.0f - d2 / B2; w *= w; sw += w;
        n.x += w * SKN[j].x; n.y += w * SKN[j].y; n.z += w * SKN[j].z; p.x += w * SK1[j].x; p.y += w * SK1[j].y; p.z += w * SK1[j].z;
        m.x += w * (SK1[j].x - SK0[j].x); m.y += w * (SK1[j].y - SK0[j].y); m.z += w * (SK1[j].z - SK0[j].z);
      }
    } } }
    if (sw < 1e-6f) continue;
    float k = 1.0f / sw, l = 1.0f / (len3(n) + 1e-9f); n = mul3(n, l); p = mul3(p, k); m = mul3(m, k);
    float w = d3(n, p) - d3(n, m) * (1.0f - f), d = d3(n, v3(x[0], x[1], x[2])) - w;
    if (d > reach || d < -0.05f) continue;
    SKP[i].x = n.x; SKP[i].y = n.y; SKP[i].z = n.z; SKP[i].w = w; SKM[i].x = m.x; SKM[i].y = m.y; SKM[i].z = m.z; SKM[i].w = 1; skTouch++;
  }
}

INLINE void friction(int i, vec3 n, vec3 sv, float depth, float mu) {
  // Coulomb friction on the displacement of this substep, relative to the surface
  vec3 d = v3(P[i].x - Q[i].x - sv.x, P[i].y - Q[i].y - sv.y, P[i].z - Q[i].z - sv.z);
  float dn = d3(d, n);
  d = sub3(d, mul3(n, dn));
  float l = len3(d);
  if (l < 1e-12f) return;
  float s = mu * depth / l;
  if (s > 1) s = 1;
  P[i].x -= d.x * s; P[i].y -= d.y * s; P[i].z -= d.z * s;
}

// Balls and the faces of the cloth. Points alone would let a ball through wherever the mesh is wider than the ball or is
// drawn apart, so every triangle near a ball takes part, and the ball stays on the side that it came from.
#define MAXBT 16384
static int32_t BTT[MAXBT]; static int16_t BTB[MAXBT]; static float BRD[MAXCOL + MAXPC]; static int nBT, tinyBall;
static vec3 HLD[MAXCOL], HLN[MAXCOL]; static float pieceCore(int i);  // way back that tight cloth asks of a ball, and the sum of the normals where cloth lies on it

static void nearBalls(float dt) {
  nBT = tinyBall = 0; if (!nT) return; float lo[3] = {1e9f, 1e9f, 1e9f}, hi[3] = {-1e9f, -1e9f, -1e9f}; int any = 0;
  for (int k = 0; k < nCol; k++) if (CO[k][20] > 0.5f && CO[k][25] > 0.5f && CO[k][0] == 0) any = 1;
  if (nPc) any = 1;
  if (!any) return;
  for (int i = 0; i < nV; i++) { const float *p = &P[i].x; for (int a = 0; a < 3; a++) { lo[a] = f_min(lo[a], p[a]); hi[a] = f_max(hi[a], p[a]); } }
  for (int e = 0; e < nCol + nPc; e++) {
    int k = e < nCol ? e : MAXCOL + e - nCol; const float *c = CO[k]; if (c[20] < 0.5f || c[25] < 0.5f || (e < nCol && c[0] != 0)) continue;
    float rad = e < nCol ? c[1] : cRad[k], R = rad + PR[PR_THICK] + 0.03f + 2.0f * PR[PR_SPACING] + (f_sqrt(sqr(c[22]) + sqr(c[23]) + sqr(c[24])) + 1.0f) * dt * 1.3f, R2 = R * R; int off = 0;
    for (int a = 0; a < 3; a++) if (cPos[k][a] + R < lo[a] || cPos[k][a] - R > hi[a]) off = 1;
    if (off) continue;
    if (e >= nCol) rad = 0.9f * pieceCore(e - nCol);
    BRD[k] = rad; if (rad < 0.002f) continue;
    if (rad < 3.0f * PR[PR_SPACING]) tinyBall = 1;
    v128_t cp = wasm_f32x4_make(cPos[k][0], cPos[k][1], cPos[k][2], 0);
    for (int t = 0; t < nT && nBT < MAXBT; t++) { v128_t d = vsub(vl(P + TR[t * 3]), cp); if (dot3(d, d) < R2) { BTT[nBT] = t; BTB[nBT++] = (int16_t)k; } }
  }
}

// Cloth that is pulled tight between the ball and the place it hangs from cannot follow any further: the ball has to stop.
INLINE void holdBack(int k, int i, vec3 n) {
  HLN[k] = add3(HLN[k], n); int a = LA[i]; if (a < 0 || a == i) return;
  vec3 u = v3(P[a].x - P[i].x, P[a].y - P[i].y, P[a].z - P[i].z); float l = len3(u), e = l - LD[i] * 1.05f - 0.004f; if (e <= 0) return;
  float c = -d3(n, u) / l; if (c < 0.12f) return;
  float w = f_min(e / c, 0.03f) + d3(n, HLD[k]); if (w > 0) HLD[k] = sub3(HLD[k], mul3(n, w));
}

// Barycentric place of the point of a triangle (a, a + ab, a + ac) that is nearest to a + ap.
INLINE vec3 nearTri(vec3 ab, vec3 ac, vec3 ap) {
  float d1 = d3(ab, ap), d2 = d3(ac, ap); if (d1 <= 0 && d2 <= 0) return v3(1, 0, 0);
  float ll = d3(ab, ab), lc = d3(ac, ac), bc = d3(ab, ac), e3 = d1 - ll, e4 = d2 - bc; if (e3 >= 0 && e4 <= e3) return v3(0, 1, 0);
  float vc = d1 * e4 - e3 * d2; if (vc <= 0 && d1 >= 0 && e3 <= 0) { float v = d1 / (d1 - e3); return v3(1 - v, v, 0); }
  float e5 = d1 - bc, e6 = d2 - lc; if (e6 >= 0 && e5 <= e6) return v3(0, 0, 1);
  float vb = e5 * d2 - d1 * e6; if (vb <= 0 && d2 >= 0 && e6 <= 0) { float w = d2 / (d2 - e6); return v3(1 - w, 0, w); }
  float va = e3 * e6 - e5 * e4; if (va <= 0 && e4 - e3 >= 0 && e5 - e6 >= 0) { float w = (e4 - e3) / ((e4 - e3) + (e5 - e6)); return v3(0, 1 - w, w); }
  float q = 1 / (va + vb + vc); return v3(1 - (vb + vc) * q, vb * q, vc * q);
}

static int32_t BTH[1024]; static int nBTH;      // the faces that touched a ball
static void ballFaces(int again) {
  float th = PR[PR_THICK]; if (!again) nBTH = 0;
  for (int g_ = 0, end = again ? nBTH : nBT; g_ < end; g_++) {
    int e = again ? BTH[g_] : g_, t = BTT[e] * 3, k = BTB[e], v[3] = {TR[t], TR[t + 1], TR[t + 2]}; float r = BRD[k] + th;
    #define VP(A, i) v3(A[i].x, A[i].y, A[i].z)
    vec3 c = v3(cPos[k][0], cPos[k][1], cPos[k][2]), a = VP(P, v[0]), ab = sub3(VP(P, v[1]), a), ac = sub3(VP(P, v[2]), a), ap = sub3(c, a), mid = sub3(ap, mul3(add3(ab, ac), 1.0f / 3)); float far = r + 0.03f + f_sqrt(f_max(d3(ab, ab), d3(ac, ac))); if (d3(mid, mid) > far * far) continue;
    vec3 n = x3(ab, ac); float A2 = d3(n, n); if (A2 < 1e-16f) continue;
    float A = f_sqrt(A2), d; n = mul3(n, 1 / A); float s = d3(ap, n); if (f_abs(s) > r + 0.05f) continue;
    vec3 a0 = VP(Q, v[0]), b0 = sub3(VP(Q, v[1]), a0), c0 = sub3(VP(Q, v[2]), a0), p0 = sub3(v3(cWas[k][0], cWas[k][1], cWas[k][2]), a0), m0 = x3(b0, c0); float s0 = d3(p0, m0) / (len3(m0) + 1e-12f); vec3 b;
    if (s0 * s < 0) {      // the centre has changed sides: did it go through this face?
      float f = s0 / (s0 - s), g = 1 - f; vec3 A1 = add3(mul3(b0, g), mul3(ab, f)), A3 = add3(mul3(c0, g), mul3(ac, f)), X = add3(mul3(p0, g), mul3(ap, f)), M = x3(A1, A3); float M2 = d3(M, M) + 1e-20f, u = d3(x3(X, A3), M) / M2, w = d3(x3(A1, X), M) / M2;
      if (u < -0.05f || w < -0.05f || u + w > 1.05f) continue;
      u = f_clamp(u, 0, 1); w = f_clamp(w, 0, 1 - u); b = v3(1 - u - w, u, w); if (s0 < 0) n = mul3(n, -1); d = r + f_abs(s);
    } else {
      b = nearTri(ab, ac, ap); vec3 o = sub3(ap, add3(mul3(ab, b.y), mul3(ac, b.z))); float l = len3(o); d = r - l; if (d <= 0 || l < 1e-6f || b.x > 0.999f || b.y > 0.999f || b.z > 0.999f) continue;      // corners belong to the points
      n = mul3(o, 1 / l);
    }
    float w0 = P[v[0]].w, w1 = P[v[1]].w, w2 = P[v[2]].w, w = b.x * b.x * w0 + b.y * b.y * w1 + b.z * b.z * w2, W = 1.0f / f_max(CO[k][21], 1e-3f); vec3 o = mul3(n, -1);
    if (!again && nBTH < 1024) BTH[nBTH++] = e;
    if (w <= 0) { if (k < MAXCOL) { HLD[k] = add3(HLD[k], mul3(n, d)); HLN[k] = add3(HLN[k], o); } continue; }
    float q = d / (w + W); vec3 f = mul3(n, -q);
    P[v[0]].x += f.x * b.x * w0; P[v[0]].y += f.y * b.x * w0; P[v[0]].z += f.z * b.x * w0;
    P[v[1]].x += f.x * b.y * w1; P[v[1]].y += f.y * b.y * w1; P[v[1]].z += f.z * b.y * w1;
    P[v[2]].x += f.x * b.z * w2; P[v[2]].y += f.y * b.z * w2; P[v[2]].z += f.z * b.z * w2;
    cImp[k][0] -= f.x; cImp[k][1] -= f.y; cImp[k][2] -= f.z;
    if (k < MAXCOL) for (int j = 0; j < 3; j++) holdBack(k, v[j], o);
    #undef VP
  }
}

static void pullBalls(float dt) {
  for (int k = 0; k < nCol; k++) {
    float s = len3(HLD[k]), l = len3(HLN[k]), *c = CO[k]; vec3 n = mul3(HLN[k], -1 / (l + 1e-9f)); HLD[k] = HLN[k] = v3(0, 0, 0); if (s <= 0 || l < 0.1f) continue;
    // a tight sheet presses evenly wherever it lies on the ball, so its pull points along the mean of those directions
    float v = c[22] * n.x + c[23] * n.y + c[24] * n.z, dv = f_min(s / dt, f_max(0, -v) + 0.1f);
    if (PR[PR_TEAR] > 0) dv = f_min(dv, 2500.0f * 2 * c[1] * dt / f_max(c[21], 1e-3f));      // about what cloth carries where it bursts, over the width of the ball; beyond that it rips
    c[22] += n.x * dv; c[23] += n.y * dv; c[24] += n.z * dv; for (int a = 0; a < 3; a++) cVel[k][a] = c[22 + a];
  }
}

static void solveContacts(float dt, float f, float df) {
  float th = PR[PR_THICK];
  float mu = PR[PR_FRICTION], muF = PR[PR_FLOORFRIC], ts = th + f_min(0.22f * PR[PR_SPACING], 0.0055f);      // a wider gap on the body keeps fingers and toes from showing between the points of the cloth
  int fl = PR[PR_FLOOR] > 0.5f;
  float fy = th * 0.6f;
  for (int i = 0; i < nV; i++) {
    float w = P[i].w;
    if (w == 0) continue;
    int k = CI[i];
    if (k >= 0) {
      vec3 n = v3(CP[i].x, CP[i].y, CP[i].z), rel = v3(P[i].x - cPos[k][0], P[i].y - cPos[k][1], P[i].z - cPos[k][2]);
      float d = d3(n, rel) - CP[i].w - th;
      if (d < 0) {
        P[i].x -= n.x * d; P[i].y -= n.y * d; P[i].z -= n.z * d;
        vec3 sv = x3(v3(cAng[k][0], cAng[k][1], cAng[k][2]), rel);
        sv = v3((sv.x + cVel[k][0]) * dt, (sv.y + cVel[k][1]) * dt, (sv.z + cVel[k][2]) * dt);
        friction(i, n, sv, -d, mu * CO[k][19]);
        if (CO[k][20] > 0.5f) {
          float m = 1.0f / w;
          cImp[k][0] += n.x * d * m; cImp[k][1] += n.y * d * m; cImp[k][2] += n.z * d * m;
          if (k < MAXCOL) holdBack(k, i, n);
          if (k >= MAXCOL) { vec3 t = x3(rel, mul3(n, d * m)); cTrq[k][0] += t.x; cTrq[k][1] += t.y; cTrq[k][2] += t.z; }
        }
      }
    }
    if (nSkin && SKM[i].w > 0) {
      vec3 n = v3(SKP[i].x, SKP[i].y, SKP[i].z), m = v3(SKM[i].x, SKM[i].y, SKM[i].z);
      float d = n.x * P[i].x + n.y * P[i].y + n.z * P[i].z - SKP[i].w - d3(n, m) * (f - skAt) - ts;
      if (d < 0) {
        float c = f_max(d, -0.006f), was = n.x * Q[i].x + n.y * Q[i].y + n.z * Q[i].z - SKP[i].w - d3(n, m) * (f - df - skAt) - ts;
        P[i].x -= n.x * c; P[i].y -= n.y * c; P[i].z -= n.z * c;
        // a point that was already too deep is moved out without gaining speed
        if (was < 0) { float e = f_max(was, c); Q[i].x -= n.x * e; Q[i].y -= n.y * e; Q[i].z -= n.z * e; }
        friction(i, n, mul3(m, df), -c, mu);
      }
    }
    if (fl && P[i].y < fy) {
      float d = fy - P[i].y;
      P[i].y = fy;
      friction(i, v3(0, 1, 0), v3(0, 0, 0), d, muF);
    }
  }
  if (nBT) { ballFaces(0); if (nBTH) ballFaces(!tinyBall); pullBalls(dt); }      // next to a ball no wider than a few points every face is looked at twice
}

// Dynamic balls: gravity, floor, each other, static shapes; cloth reaction comes in as impulse.
INLINE void giveWay(int q, vec3 n, float j, vec3 p) {      // what was struck takes up the blow with its own mass
  float *h = HIT[q], m = f_max(CO[q][21], 0.02f); h[0] -= n.x * j; h[1] -= n.y * j; h[2] -= n.z * j; h[6] += j;
  if (CO[q][0] == 6) { vec3 t = x3(sub3(p, v3(cPos[q][0], cPos[q][1], cPos[q][2])), mul3(n, -j)); h[3] += t.x; h[4] += t.y; h[5] += t.z; } else { h[3] += j * p.x; h[4] += j * p.y; h[5] += j * p.z; }
  GVW[q] = sub3(GVW[q], mul3(n, j / m));
}
static void ballsMove(float dt, float part) {      // part: share of the cloth's push that belongs to this short step
  for (int k = 0; k < nCol; k++) {
    float *c = CO[k];
    if (c[20] < 0.5f || c[25] < 0.5f) continue;
    float im = 1.0f / f_max(c[21], 1e-3f);
    if (part > 0) for (int a = 0; a < 3; a++) {
      // clamp reaction so a stiff sheet cannot fling a ball away
      float j = cImp[k][a] / (dt * part) * im;
      c[22 + a] += f_clamp(j, -2.5f, 2.5f);
      cImp[k][a] = 0;
    }
    c[23] -= PR[PR_GRAVITY] * dt;
    // the air slows a light ball far more than a heavy one: 0.5 rho Cd A v2
    float spd = f_sqrt(c[22] * c[22] + c[23] * c[23] + c[24] * c[24]), drag = 1.0f / (1.0f + (0.5f * 1.2f * 0.47f * 3.1416f * c[1] * c[1] * spd * im + 0.01f) * dt);
    if (BLQ[k][1] > 0) {      // Archimedes on the part of the ball below the surface, drag and the liquid that has to move with it
      const float *L = BLQ[k]; float R = c[1], h = f_clamp(L[0] - cPos[k][1] + R, 0, 2 * R), V = 1.0472f * h * h * (3 * R - h) * L[1], full = 4.18879f * R * R * R, m = c[21], M = m + 0.5f * L[5] * V;
      c[23] += dt * PR[PR_GRAVITY] * (L[5] * V / M + 1 - m / M); vec3 u = v3(L[2] - c[22], L[3] - c[23], L[4] - c[24]); float in = V / full, kd = in * (0.5f * L[5] * 3.1416f * R * R * 0.6f * len3(u) + 18.8f * R * L[6]) / M, f = 1 - 1 / (1 + kd * dt);
      c[22] += u.x * f; c[23] += u.y * f; c[24] += u.z * f;
    }
    for (int a = 0; a < 3; a++) { c[22 + a] *= drag; cPos[k][a] += c[22 + a] * dt; }
    float r = c[1];
    if (PR[PR_FLOOR] > 0.5f && cPos[k][1] < r) {
      cPos[k][1] = r;
      if (c[23] < 0) c[23] = c[23] < -0.4f ? -c[23] * 0.38f : 0;
      float f = 1.0f - 1.1f * dt; c[22] *= f; c[24] *= f;
    }
    for (int q = 0; q < nCol; q++) {
      if (q == k || CO[q][25] < 0.5f) continue;
      int dyn = CO[q][20] > 0.5f, body = CO[q][28] > 0.5f || (CO[q][0] == 6 && CO[q][21] > 0);      // body: gives way when struck
      if (dyn && q < k) continue;
      vec3 rel = v3(cPos[k][0] - cPos[q][0], cPos[k][1] - cPos[q][1], cPos[k][2] - cPos[q][2]);
      if (len3(rel) > cRad[q] + r) continue;
      vec3 n; float d = shapeDist(CO[q], qrotInv(cRot[q], rel), &n) - r;
      if (d >= 0) continue;
      n = qrot(cRot[q], n);
      float wa = im, wb = dyn ? 1.0f / f_max(CO[q][21], 1e-3f) : 0, ws = wa + wb;
      for (int a = 0; a < 3; a++) {
        float na = a == 0 ? n.x : a == 1 ? n.y : n.z;
        cPos[k][a] -= na * d * wa / ws; cPos[q][a] += na * d * wb / ws;
      }
      vec3 rv = v3(c[22] - (dyn ? CO[q][22] : cVel[q][0]), c[23] - (dyn ? CO[q][23] : cVel[q][1]), c[24] - (dyn ? CO[q][24] : cVel[q][2]));
      if (body) rv = sub3(rv, GVW[q]); else if (!dyn) rv = sub3(rv, x3(v3(cAng[q][0], cAng[q][1], cAng[q][2]), sub3(v3(cPos[k][0] - n.x * r, cPos[k][1] - n.y * r, cPos[k][2] - n.z * r), v3(cPos[q][0], cPos[q][1], cPos[q][2]))));
      float vn = d3(rv, n);
      if (vn < 0) {
        // a limb gives way: it answers with its own mass and little bounce
        float j = body ? -(vn < -0.4f ? 1.15f : 1.0f) * vn / (wa + 1.0f / f_max(CO[q][21], CO[q][0] == 6 ? 0.02f : 0.4f)) : -(1.0f + (vn < -0.4f ? 0.4f : 0.0f)) * vn / ws;
        if (body) giveWay(q, n, j, v3(cPos[k][0] - n.x * r, cPos[k][1] - n.y * r, cPos[k][2] - n.z * r));
        c[22] += n.x * j * wa; c[23] += n.y * j * wa; c[24] += n.z * j * wa;
        if (dyn) { CO[q][22] -= n.x * j * wb; CO[q][23] -= n.y * j * wb; CO[q][24] -= n.z * j * wb; }
      }
    }
    // rolling: integrate orientation from linear velocity (visual only)
    vec3 w = v3(c[24] / r, 0, -c[22] / r);
    float *q0 = cRot[k];
    float hx = w.x * dt * 0.5f, hz = w.z * dt * 0.5f;
    float q[4] = {q0[0] + hx * q0[3] - hz * q0[1], q0[1] + hz * q0[0] - hx * q0[2],
                  q0[2] + hz * q0[3] + hx * q0[1], q0[3] - hx * q0[0] - hz * q0[2]};
    float l = 1.0f / f_sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (int a = 0; a < 4; a++) q0[a] = q[a] * l;
    for (int a = 0; a < 3; a++) cVel[k][a] = c[22 + a];
    cAng[k][0] = w.x; cAng[k][1] = 0; cAng[k][2] = w.z;
  }
}

// A small, fast ball moves in steps shorter than its own radius, so that it cannot skip over a thin wall.
static void stepBalls(float dt) {
  int n = 1; for (int k = 0; k < nCol; k++) if (CO[k][20] > 0.5f && CO[k][25] > 0.5f) { float v = f_sqrt(sqr(CO[k][22]) + sqr(CO[k][23]) + sqr(CO[k][24])); int m = (int)(v * dt / (0.4f * CO[k][1])) + 1; if (m > n) n = m > 12 ? 12 : m; }
  for (int i = 0; i < n; i++) ballsMove(dt / n, i == 0 ? n : 0);
}

#include "food.c"
#include "water.c"
#include "pasta.c"

// ------------------------------------------------------------------- grab --

EXPORT(grabBegin) int grabBegin(float x, float y, float z, float r) {
  nGrab = 0;
  int best = -1; float bd = 1e9f;
  for (int i = 0; i < nV; i++) {
    float dx = P[i].x - x, dy = P[i].y - y, dz = P[i].z - z, d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = i; }
  }
  if (best < 0) return 0;
  for (int i = 0; i < nV && nGrab < MAXGRAB; i++) {
    if (UF[i] != UF[best] || P[i].w == 0) continue;
    float du = RS[i].x - RS[best].x, dv = RS[i].y - RS[best].y, m = f_sqrt(du * du + dv * dv);
    float dx = P[i].x - x, dy = P[i].y - y, dz = P[i].z - z, d = f_sqrt(dx * dx + dy * dy + dz * dz);
    if (i != best && (m > r || d > r)) continue;
    float f = 1.0f - f_min(m / r, 1.0f);
    GI[nGrab] = i;
    GO[nGrab].x = dx; GO[nGrab].y = dy; GO[nGrab].z = dz; GO[nGrab].w = i == best ? 1.0f : f * f * (3 - 2 * f);
    nGrab++;
  }
  gp0 = gp1 = v3(x, y, z);
  return nGrab;
}
EXPORT(grabMove) void grabMove(float x, float y, float z) { gp1 = v3(x, y, z); }
EXPORT(grabEnd) void grabEnd(void) { nGrab = 0; }

EXPORT(pinNear) int pinNear(float x, float y, float z, float r, int mode) {
  // mode 0 toggles based on the closest vertex, 1 pins, 2 releases
  int best = -1; float bd = 1e9f;
  for (int i = 0; i < nV; i++) {
    float dx = P[i].x - x, dy = P[i].y - y, dz = P[i].z - z, d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = i; }
  }
  if (best < 0) return -1;
  int on = mode == 0 ? 1 : mode == 1;
  if (mode == 0)
    for (int i = 0; i < nV; i++) {
      float dx = P[i].x - x, dy = P[i].y - y, dz = P[i].z - z;
      if ((FL[i] & F_PIN) && dx * dx + dy * dy + dz * dz < r * r * 1.5f) { on = 0; break; }
    }
  for (int i = 0; i < nV; i++) {
    float dx = P[i].x - x, dy = P[i].y - y, dz = P[i].z - z;
    if (i != best && (dx * dx + dy * dy + dz * dz > r * r || UF[i] != UF[best])) continue;
    if (on) { FL[i] |= F_PIN; PL[i].x = P[i].x; PL[i].y = P[i].y; PL[i].z = P[i].z; PL[i].w = 0; }
    else FL[i] &= ~F_PIN;
  }
  refreshPins();
  return on;
}
EXPORT(unpinAll) void unpinAll(void) {
  for (int i = 0; i < nV; i++) FL[i] &= ~F_PIN;
  refreshPins();
}

// ---------------------------------------------------------------- cutting --

static int addVertex(void) { return nV < MAXV ? nV++ : -1; }

static int lerpVertex(int a, int b, float t, int boundary) {
  int m = addVertex();
  if (m < 0) return -1;
  v128_t T = vsplat(t);
#define LP(A) vs(A + m, vadd(vl(A + a), vmul(vsub(vl(A + b), vl(A + a)), T)))
  LP(P); LP(Q); LP(V); LP(N); LP(TG); LP(WD); LP(RS); LP(PL);
#undef LP
  RS[m].z = RS[a].z;
  FL[m] = 0;
  if ((FL[a] & F_PIN) && (FL[b] & F_PIN) && PL[a].w == PL[b].w) { FL[m] |= F_PIN; PL[m].w = PL[a].w; }
  if (boundary && (FL[a] & F_BORDER) && (FL[b] & F_BORDER)) FL[m] |= F_BORDER;
  CI[m] = -1; MA[m] = 0; WT[m] = WT[a] + (WT[b] - WT[a]) * t; WA[m] = 0; GS[m] = 1;
  return m;
}
static int32_t SRC[MAXV + 16];   // which vertex a duplicate came from
static int copyVertex(int a) {
  int m = addVertex();
  if (m < 0) return -1;
  SRC[m] = a;
  P[m] = P[a]; Q[m] = Q[a]; V[m] = V[a]; N[m] = N[a]; TG[m] = TG[a]; WD[m] = WD[a];
  RS[m] = RS[a]; PL[m] = PL[a]; FL[m] = FL[a]; CI[m] = CI[a]; CP[m] = CP[a]; MA[m] = MA[a]; WT[m] = WT[a]; WA[m] = WA[a] * 0.5f; GS[m] = 1;
  return m;
}

// Give every edge-connected component of each touched vertex fan its own vertex.
// Marked edges do not connect. Reads TR/TE/VS/VT, writes corners into TR.
static uint8_t TOUCH[MAXV + 16];
static int separate(void) {
  int added = 0, nv0 = nV;
  for (int i = 0; i < nT * 3; i++) TR2[i] = TR[i];
  for (int v = 0; v < nv0; v++) {
    if (!TOUCH[v]) continue;
    int s = VS[v], n = VS[v + 1] - s;
    if (n < 2 || n > 64) continue;
    int comp[64];
    for (int i = 0; i < n; i++) comp[i] = i;
    for (int i = 0; i < n; i++) {
      int t = VT[s + i];
      for (int k = 0; k < 3; k++) {
        int e = TE[t * 3 + k];
        if (EM[e] || ET1[e] < 0 || (EA[e] != v && EB[e] != v)) continue;
        int o = ET0[e] == t ? ET1[e] : ET0[e];
        for (int j = 0; j < n; j++) if (VT[s + j] == o) {
          int a = i, b = j;
          while (comp[a] != a) a = comp[a];
          while (comp[b] != b) b = comp[b];
          if (a < b) comp[b] = a; else comp[a] = b;
        }
      }
    }
    int id[64];
    for (int i = 0; i < n; i++) {
      int r = i; while (comp[r] != r) r = comp[r];
      if (r == 0) { id[i] = v; continue; }
      if (r == i) { id[i] = copyVertex(v); if (id[i] < 0) id[i] = v; else added++; }
      else id[i] = id[r];
      int t = VT[s + i];
      for (int k = 0; k < 3; k++) if (TR[t * 3 + k] == v) TR2[t * 3 + k] = id[i];
    }
  }
  for (int i = 0; i < nT * 3; i++) TR[i] = TR2[i];
  return added;
}

static void markEdge(int q, int u, int v) {
  if (EM[q]) return;
  EM[q] = 1;
  if (ET1[q] >= 0 && nMark < 65535) { MKA[nMark] = u; MKB[nMark] = v; nMark++; }
}

static int cutFront;
EXPORT(cutBegin) void cutBegin(int front) { nTip = nTipB = 0; cutFront = front; }

// Cutting the front layer only: finds the crossings that lie behind other cloth as seen from the eye.
// Whatever hides a point of the blade is crossed by the blade itself, so all of it happens in one plane.
static float CX[MAXE], CY[MAXE];
static uint8_t HID[MAXE];
static void hideBehind(vec3 e, vec3 a, vec3 up, float ymax) {
  int nS = 0; const int cap = MAXV / 4; float tol = PR[PR_SPACING] * 2.5f, x0 = 1e9f;
  for (int i = 0; i < nE; i++) {
    HID[i] = 0; CX[i] = -1;
    int u = EA[i], v = EB[i]; if ((SD[u] > 0) == (SD[v] > 0)) continue;
    float t = SD[u] / (SD[u] - SD[v]);
    vec3 r = v3(P[u].x + (P[v].x - P[u].x) * t - e.x, P[u].y + (P[v].y - P[u].y) * t - e.y, P[u].z + (P[v].z - P[u].z) * t - e.z);
    CX[i] = d3(r, a); CY[i] = d3(r, up);
  }
  for (int t = 0; t < nT && nS < cap; t++) {       // SM: one segment per crossed triangle
    int k0 = -1, k1 = -1;
    for (int k = 0; k < 3; k++) if (CX[TE[t * 3 + k]] > 0) { if (k0 < 0) k0 = TE[t * 3 + k]; else k1 = TE[t * 3 + k]; }
    if (k1 < 0) continue;
    if ((CY[k0] < 0 && CY[k1] < 0) || (CY[k0] > ymax * CX[k0] && CY[k1] > ymax * CX[k1])) continue;
    SM[nS].x = CX[k0]; SM[nS].y = CY[k0]; SM[nS].z = CX[k1] - CX[k0]; SM[nS++].w = CY[k1] - CY[k0]; x0 = f_min(x0, f_min(CX[k0], CX[k1]));
  }
  for (int i = 0; i < nE; i++) {
    if (CX[i] <= x0 + tol) continue;
    float s = CY[i] / CX[i]; if (s < -0.02f || s > ymax + 0.02f) continue;
    for (int q = 0; q < nS && !HID[i]; q++) {
      float den = SM[q].w - s * SM[q].z; if (f_abs(den) < 1e-9f) continue;
      float k = (s * SM[q].x - SM[q].y) / den; if (k < 0 || k > 1) continue;
      if (SM[q].x + k * SM[q].z < CX[i] - tol) HID[i] = 1;
    }
  }
}

// Cut everything the blade sweeps between rays eye->a and eye->b.
EXPORT(cutSegment) int cutSegment(float ex, float ey, float ez, float ax, float ay, float az, float bx, float by, float bz) {
  if (nT > MAXT - 4096 || nV > MAXV - 4096) return 0;
  vec3 e = v3(ex, ey, ez), a = v3(ax, ay, az), b = v3(bx, by, bz);
  vec3 n = x3(a, b);
  float nl = len3(n);
  if (nl < 1e-9f) return 0;
  n = mul3(n, 1.0f / nl);
  vec3 la = x3(n, a), lb = x3(b, n);   // inward side planes of the wedge
  float ila = 1.0f / len3(la), ilb = 1.0f / len3(lb);
  la = mul3(la, ila); lb = mul3(lb, ilb);
  const float SNAP = 0.22f;
  float eps = PR[PR_SPACING] * 0.02f;

  for (int i = 0; i < nV; i++) {
    vec3 r = v3(P[i].x - e.x, P[i].y - e.y, P[i].z - e.z);
    SD[i] = d3(r, n);
    if (SD[i] == 0) SD[i] = 1e-9f;
    ONP[i] = 0; SNT[i] = 1e9f; SNE[i] = -1;
  }
  for (int i = 0; i < nTipB; i++) ONP[TIPB[i]] = 3;
  for (int i = 0; i < nTip; i++) ONP[TIP[i]] = 2;

#define INWEDGE(px, py, pz) ({ vec3 _r = v3((px) - e.x, (py) - e.y, (pz) - e.z); \
    d3(_r, la) > -eps && d3(_r, lb) > -eps && d3(_r, a) + d3(_r, b) > 0; })
// angular distance left to the end ray
#define ALONG(i) ({ vec3 _r = v3(P[i].x - e.x, P[i].y - e.y, P[i].z - e.z); d3(_r, lb) / (len3(_r) + 1e-9f); })

  if (cutFront) { float c = d3(a, b) / (len3(a) * len3(b)); hideBehind(e, mul3(a, 1.0f / len3(a)), mul3(la, 1.0f / len3(la)), f_sqrt(f_max(1 - c * c, 0)) / f_max(c, 0.05f)); }

  // 1. crossings close to an existing vertex snap to it, which avoids slivers
  int crossings = 0;
  for (int i = 0; i < nE; i++) {
    int u = EA[i], v = EB[i];
    if ((SD[u] > 0) == (SD[v] > 0)) continue;
    float t = SD[u] / (SD[u] - SD[v]);
    float px = P[u].x + (P[v].x - P[u].x) * t, py = P[u].y + (P[v].y - P[u].y) * t, pz = P[u].z + (P[v].z - P[u].z) * t;
    if (!INWEDGE(px, py, pz) || (cutFront && HID[i])) continue;
    crossings++;
    int s = t < SNAP ? u : t > 1 - SNAP ? v : -1;
    if (s < 0) continue;
    float q = f_min(t, 1 - t);
    if (q < SNT[s]) { SNT[s] = q; SNE[s] = i; }
  }
  if (!crossings) return 0;

  for (int s = 0; s < nV; s++) {
    if (SNE[s] < 0) continue;
    int i = SNE[s], o = EA[i] == s ? EB[i] : EA[i];
    // neighbouring snaps on the same edge would collapse it; only move free interior vertices
    int movable = !(FL[s] & F_PIN) && ONP[s] == 0;
    for (int k = VS[s]; movable && k < VS[s + 1]; k++) {
      int t = VT[k];
      for (int j = 0; j < 3; j++) {
        int q = TE[t * 3 + j];
        if (EA[q] != s && EB[q] != s) continue;
        if (ET1[q] < 0 || EM[q]) { movable = 0; break; }
      }
    }
    if (movable) {
      float t = SNT[s];
      float ou = RS[s].x, ov = RS[s].y;
      float nu = ou + (RS[o].x - ou) * t, nv = ov + (RS[o].y - ov) * t;
      for (int k = VS[s]; k < VS[s + 1]; k++) {
        int *c = TR + VT[k] * 3;
        float A0 = triAreaUV(c[0], c[1], c[2]);
        RS[s].x = nu; RS[s].y = nv;
        float A1 = triAreaUV(c[0], c[1], c[2]);
        RS[s].x = ou; RS[s].y = ov;
        if (A1 / A0 < 0.3f) { movable = 0; break; }
      }
      if (movable) {
        RS[s].x = nu; RS[s].y = nv;
        P[s].x += (P[o].x - P[s].x) * t; P[s].y += (P[o].y - P[s].y) * t; P[s].z += (P[o].z - P[s].z) * t;
        Q[s].x += (Q[o].x - Q[s].x) * t; Q[s].y += (Q[o].y - Q[s].y) * t; Q[s].z += (Q[o].z - Q[s].z) * t;
      }
    }
    ONP[s] = 1; SD[s] = 0;
  }

  // 2. split the remaining crossed edges
  int nE0 = nE;
  for (int i = 0; i < nE0; i++) {
    ESPL[i] = -1;
    int u = EA[i], v = EB[i];
    if (SD[u] * SD[v] >= 0) continue;
    float t = SD[u] / (SD[u] - SD[v]);
    float px = P[u].x + (P[v].x - P[u].x) * t, py = P[u].y + (P[v].y - P[u].y) * t, pz = P[u].z + (P[v].z - P[u].z) * t;
    if (!INWEDGE(px, py, pz) || (cutFront && HID[i])) continue;
    int m = lerpVertex(u, v, t, ET1[i] < 0);
    if (m < 0) continue;
    ESPL[i] = m; ONP[m] = 1; SD[m] = 0;
  }
  // earlier marks on edges that were just split
  int nm0 = nMark;
  for (int i = 0; i < nm0; i++) {
    int q = edgeFind(MKA[i], MKB[i]);
    if (q >= 0 && ESPL[q] >= 0 && nMark < 65535) {
      MKA[nMark] = ESPL[q]; MKB[nMark] = MKB[i]; nMark++;
      MKB[i] = ESPL[q];
    }
  }

  // 3. retriangulate
  int nT0 = nT;
  for (int t = 0; t < nT0; t++) {
    int *c = TR + t * 3, *te = TE + t * 3;
    int m0 = ESPL[te[0]], m1 = ESPL[te[1]], m2 = ESPL[te[2]];
    int cnt = (m0 >= 0) + (m1 >= 0) + (m2 >= 0);
    if (!cnt) continue;
    int v0 = c[0], v1 = c[1], v2 = c[2];
    if (cnt == 1) {
      // rotate so that the split edge is v0-v1
      if (m1 >= 0) { int x = v0; v0 = v1; v1 = v2; v2 = x; m0 = m1; }
      else if (m2 >= 0) { int x = v2; v2 = v1; v1 = v0; v0 = x; m0 = m2; }
      c[0] = v0; c[1] = m0; c[2] = v2;
      int *d = TR + nT++ * 3; d[0] = m0; d[1] = v1; d[2] = v2;
    } else if (cnt == 2) {
      // rotate so that both split edges meet at v0: (v0-v1) and (v2-v0)
      if (m0 >= 0 && m1 >= 0) { int x = v0; v0 = v1; v1 = v2; v2 = x; int y = m0; m0 = m1; m2 = y; }
      else if (m1 >= 0 && m2 >= 0) { int x = v2; v2 = v1; v1 = v0; v0 = x; int y = m1; m0 = m2; m2 = y; }
      c[0] = v0; c[1] = m0; c[2] = m2;
      float d1 = (RS[m0].x - RS[v2].x) * (RS[m0].x - RS[v2].x) + (RS[m0].y - RS[v2].y) * (RS[m0].y - RS[v2].y);
      float d2 = (RS[m2].x - RS[v1].x) * (RS[m2].x - RS[v1].x) + (RS[m2].y - RS[v1].y) * (RS[m2].y - RS[v1].y);
      int *d = TR + nT * 3; nT += 2;
      if (d1 < d2) { d[0] = m0; d[1] = v1; d[2] = v2; d[3] = m0; d[4] = v2; d[5] = m2; }
      else { d[0] = m0; d[1] = v1; d[2] = m2; d[3] = v1; d[4] = v2; d[5] = m2; }
    }
  }
  buildEdges();

  // 4. mark mesh edges that lie on the blade path
  for (int i = 0; i < nV; i++) TOUCH[i] = 0;
  for (int i = 0; i < nMark; i++) { int q = edgeFind(MKA[i], MKB[i]); if (q >= 0) EM[q] = 1; }
  for (int t = 0; t < nT; t++) {
    int *c = TR + t * 3;
    int o[3];
    for (int k = 0; k < 3; k++) o[k] = ONP[c[k]] == 3 ? 0 : ONP[c[k]];
    int cnt = (o[0] > 0) + (o[1] > 0) + (o[2] > 0);
    if (cnt < 2) continue;
    int skip = -1;
    if (cnt == 3) {
      // The path visits the three in order; the edge joining first and last is not on it.
      float L = -1, w[3];
      for (int k = 0; k < 3; k++) w[k] = ALONG(c[k]);
      for (int k = 0; k < 3; k++) { float l = f_abs(w[k] - w[(k + 1) % 3]); if (l > L) { L = l; skip = k; } }
    }
    for (int k = 0; k < 3; k++) {
      int u = c[k], v = c[(k + 1) % 3];
      if (k == skip || !o[k] || !o[(k + 1) % 3] || (o[k] == 2 && o[(k + 1) % 3] == 2)) continue;
      markEdge(TE[t * 3 + k], u, v);
    }
  }
  // Where the blade meets a saddle in the folds a third branch leaves from the middle of the
  // previous chain. Join it there, but only if the new vertex found no proper tip to join.
  for (int i = 0; i < nV; i++) SNE[i] = 0;
  for (int i = 0; i < nE; i++) {
    int u = EA[i], v = EB[i];
    if (ONP[u] == 1 && ONP[v] == 1 && EM[i]) { SNE[u]++; SNE[v]++; }
    if ((ONP[u] == 1 && ONP[v] == 2) || (ONP[u] == 2 && ONP[v] == 1)) { SNE[u] += 2; SNE[v] += 2; }
    if (ET1[i] < 0) { SNE[u]++; SNE[v]++; }
  }
  for (int i = 0; i < nE; i++) {
    int u = EA[i], v = EB[i];
    if (ONP[u] == 3) { int x = u; u = v; v = x; }
    if (ONP[u] == 1 && ONP[v] == 3 && SNE[u] < 2) { SNE[u] = 2; ONP[v] = 2; markEdge(i, u, v); }
  }
  int nm = 0;
  for (int e2 = 0; e2 < nE; e2++) if (EM[e2]) { TOUCH[EA[e2]] = TOUCH[EB[e2]] = 1; }

  // 5. crack tips: every loose chain end the next segment may continue from. Where the cloth
  //    folds away behind its silhouette a chain has several, one per layer, and tips on layers
  //    this segment did not reach stay alive. A linked end on the fabric border is finished.
  for (int i = 0; i < nV; i++) SNE[i] = 0;
  for (int i = 0; i < nE; i++) {
    int u = EA[i], v = EB[i];
    if (ET1[i] < 0) { SNE[u] |= 256; SNE[v] |= 256; continue; }
    if (EM[i] && ONP[u] && ONP[v] && !(ONP[u] >= 2 && ONP[v] >= 2)) { SNE[u]++; SNE[v]++; }
  }
  nTip = nTipB = 0;
  for (int i = 0; i < nV; i++) {
    if (!ONP[i] || ONP[i] == 3) continue;
    int deg = SNE[i] & 255, border = SNE[i] >> 8;
    if (deg == 0 || (deg == 1 && !border)) { if (nTip < 4096) TIP[nTip++] = i; }
    else if (ONP[i] == 1 && nTipB < 4096) TIPB[nTipB++] = i;
  }

  int nv1 = nV, added = separate();
  for (int i = 0, n = nTipB; i < n; i++) SNE[TIPB[i]] = -7;
  for (int i = nv1; i < nV && nTipB < 4096; i++) if (SNE[SRC[i]] == -7) TIPB[nTipB++] = i;
  buildEdges();
  // keep only marks that still join two triangles
  for (int i = 0; i < nMark; i++) {
    int q = edgeFind(MKA[i], MKB[i]);
    if (q >= 0 && ET1[q] >= 0) { MKA[nm] = MKA[i]; MKB[nm] = MKB[i]; nm++; }
  }
  nMark = nm;
  rebuildConstraints();
  statCut += added;
  return crossings;
}

// Tear overloaded vertices: split the fan across the most stretched direction.
static uint8_t TB[MAXV + 16];
static int tearPass(void) {
  float thr = PR[PR_TEAR];
  if (thr <= 0 || nV > MAXV - 1024) return 0;
  int limit = (int)f_max(PR[PR_TEARLIM], 1.0f), torn = 0;
  for (int i = 0; i < nV; i++) TB[i] = 0;
  float lim2 = (1 + thr) * (1 + thr);
  int stride = 7919 % (nSE > 0 ? nSE : 1), at = frameNo % (nSE > 0 ? nSE : 1);
  if (stride == 0) stride = 1;
  // Pick the worst offenders, scanning in a shuffled order so tears do not follow the index order.
  for (int pass = 0; pass < 2 && torn < limit; pass++) {
    float need = pass == 0 ? lim2 * 1.25f : lim2;
    for (int c = 0; c < nSE && torn < limit; c++) {
      at += stride; if (at >= nSE) at -= nSE;
      int a = SA[at], b = SB[at];
      if (a >= MAXV || TB[a] || TB[b]) continue;
      v128_t d = vsub(vl(P + a), vl(P + b));
      float l2 = dot3(d, d), r = SR[at];
      if (l2 < r * r * need) continue;
      int v = nhash(a, b, frameNo) > 0 ? a : b;
      if (P[v].w == 0) v = v == a ? b : a;
      if (P[v].w == 0) continue;
      int s = VS[v], n = VS[v + 1] - s;
      if (n < 2) { v = v == a ? b : a; s = VS[v]; n = VS[v + 1] - s; if (n < 2) continue; }
      // every vertex around the split is locked for this pass
      int busy = 0;
      for (int i = 0; i < n && !busy; i++) for (int k = 0; k < 3; k++) if (TB[TR[VT[s + i] * 3 + k]]) busy = 1;
      if (busy) continue;
      vec3 dir = v3(wasm_f32x4_extract_lane(d, 0), wasm_f32x4_extract_lane(d, 1), wasm_f32x4_extract_lane(d, 2));
      int pos = 0;
      uint8_t side[64];
      if (n > 64) continue;
      for (int i = 0; i < n; i++) {
        int *c3 = TR + VT[s + i] * 3;
        vec3 m = v3((P[c3[0]].x + P[c3[1]].x + P[c3[2]].x) / 3 - P[v].x, (P[c3[0]].y + P[c3[1]].y + P[c3[2]].y) / 3 - P[v].y,
                    (P[c3[0]].z + P[c3[1]].z + P[c3[2]].z) / 3 - P[v].z);
        side[i] = d3(m, dir) > 0; pos += side[i];
      }
      if (pos == 0 || pos == n) continue;
      int m = copyVertex(v);
      if (m < 0) break;
      for (int i = 0; i < n; i++) {
        int *c3 = TR + VT[s + i] * 3;
        for (int k = 0; k < 3; k++) { TB[c3[k]] = 1; }
        if (side[i]) for (int k = 0; k < 3; k++) if (c3[k] == v) c3[k] = m;
      }
      TB[m] = 1; torn++;
    }
  }
  if (torn) {
    buildEdges();
    for (int i = 0; i < nV; i++) TOUCH[i] = TB[i];
    if (separate()) buildEdges();
    rebuildConstraints();
    statTorn += torn;
  }
  return torn;
}

// ---------------------------------------------------------------- sealing --
// Both rims of a cut still know where they sat in the uncut cloth, so the partner of every rim
// vertex is the one with the same material coordinates. Sealing draws partners together like a
// zip and then makes them one vertex again. A piece that fell off comes back the same way.

#define MAXZIP 16384
static int32_t ZA[MAXZIP], ZB[MAXZIP];
static float ZG[MAXZIP], ZW[MAXZIP], ZT[MAXZIP];   // gap still allowed, share of the move a makes, age
static int nZip, zipWait;
static int32_t TW[MAXV + 16];    // next vertex at the same material point, a ring; -1 without partner
static int32_t MAP[MAXV + 16], RIM[MAXV + 16], RKEY[MAXV + 16];
static int nRim, twinTopo = -1;

EXPORT(ptrZA) void *ptrZA(void) { return ZA; }
EXPORT(ptrZB) void *ptrZB(void) { return ZB; }
EXPORT(getNZip) int getNZip(void) { return nZip; }
EXPORT(setNZip) void setNZip(int n) { nZip = n; }

INLINE int samePoint(int a, int b) { return RS[a].x == RS[b].x && RS[a].y == RS[b].y && RS[a].z == RS[b].z; }
INLINE uint32_t restKey(int i) {
  union { float f; uint32_t u; } a, b; a.f = RS[i].x; b.f = RS[i].y;
  uint32_t h = a.u * 0x9E3779B1u ^ b.u * 0x85EBCA77u; h ^= h >> 15;
  return h & (HASHN - 1);
}

// Lists the vertices on open edges and links those that share a material point.
static void linkTwins(void) {
  for (int i = 0; i < nV; i++) TW[i] = -1;
  for (int i = 0; i < nV; i++) TOUCH[i] = 0;
  nRim = 0;
  for (int e = 0; e < nE; e++) if (ET1[e] < 0) for (int k = 0; k < 2; k++) {
    int v = k ? EB[e] : EA[e];
    if (!TOUCH[v]) { TOUCH[v] = 1; RIM[nRim++] = v; }
  }
  for (int i = 0; i < nRim; i++) HS[restKey(RIM[i])] = -1;
  for (int i = 0; i < nRim; i++) {
    int v = RIM[i]; uint32_t k = restKey(v);
    RKEY[v] = HS[k]; HS[k] = v;
    for (int q = RKEY[v]; q >= 0; q = RKEY[q]) if (samePoint(q, v)) { TW[v] = TW[q] < 0 ? q : TW[q]; TW[q] = v; break; }
  }
  twinTopo = topoN;
  nPair = 0;                       // the search grid of the self collision was borrowed
}
INLINE int firstTwin(int v) { if (TW[v] < 0) return 1; for (int q = TW[v]; q != v; q = TW[q]) if (q < v) return 0; return 1; }

// Moves every copy of material point b onto a, unless that would fold a triangle.
static int snapRest(int a, int b) {
  float x = RS[a].x, y = RS[a].y, ox = RS[b].x, oy = RS[b].y; int q = b, ok = 1;
  do {
    if (FL[q] & F_BORDER) return 0;
    for (int k = VS[q]; ok && k < VS[q + 1]; k++) {
      int *c = TR + VT[k] * 3;
      for (int j = 0; j < 3; j++) if (samePoint(c[j], a)) return 0;
      float A0 = triAreaUV(c[0], c[1], c[2]);
      RS[q].x = x; RS[q].y = y; float A1 = triAreaUV(c[0], c[1], c[2]); RS[q].x = ox; RS[q].y = oy;
      if (A1 / A0 < 0.3f) ok = 0;
    }
    q = TW[q];
  } while (q >= 0 && q != b);
  if (!ok) return 0;
  q = b; do { int n = TW[q]; RS[q].x = x; RS[q].y = y; q = n; } while (q >= 0 && q != b);
  return 1;
}

// A later cut may have divided one rim of an older one and not the other, or both at slightly
// different points. Gives both rims the same vertices.
static int rimTopo = -1;      // the mesh whose rims match already
static void matchRims(void) {
  if (rimTopo == topoN) return;
  linkTwins();
  float sp = PR[PR_SPACING], near = sp * 0.22f, eps = sp * 0.02f; int moved = 0;
  for (int i = 0; i < nRim; i++) {
    int a = RIM[i]; if (TW[a] >= 0) continue;                  // points that have their partner stay where they are
    for (int j = i + 1; j < nRim; j++) {
      int b = RIM[j]; if (TW[b] >= 0) continue;
      float dx = RS[a].x - RS[b].x, dy = RS[a].y - RS[b].y;
      if (f_abs(dx) > near || f_abs(dy) > near || RS[a].z != RS[b].z || (dx == 0 && dy == 0) || dx * dx + dy * dy > near * near) continue;
      moved |= snapRest(a, b);
    }
  }
  if (moved) linkTwins();
  int split = 0;
  for (int pass = 0; pass < 12 && nT < MAXT - 4096 && nV < MAXV - 4096; pass++) {
    int nE0 = nE, some = 0;
    for (int e = 0; e < nE0; e++) {
      if (ET1[e] >= 0 || ((FL[EA[e]] & F_BORDER) && (FL[EB[e]] & F_BORDER))) continue;
      int a = EA[e], b = EB[e], best = -1; float ax = RS[a].x, ay = RS[a].y, ex = RS[b].x - ax, ey = RS[b].y - ay, l2 = ex * ex + ey * ey, bt = 0;
      if (l2 < 1e-14f) continue;
      float il = 1.0f / f_sqrt(l2), lim = f_min(near * il * 0.5f, 0.25f);
      for (int i = 0; i < nRim; i++) {
        int w = RIM[i]; float px = RS[w].x - ax, py = RS[w].y - ay, t = (px * ex + py * ey) / l2;
        if (t < lim || t > 1 - lim || RS[w].z != RS[a].z) continue;
        if (f_abs(px * ey - py * ex) * il > eps) continue;
        best = w; bt = t; break;
      }
      if (best < 0) continue;
      int t = ET0[e], *c = TR + t * 3, k = 0;
      while (k < 3 && !((c[k] == a && c[(k + 1) % 3] == b) || (c[k] == b && c[(k + 1) % 3] == a))) k++;
      if (k == 3) continue;                                   // its triangle was divided a moment ago: next pass
      int u = c[k], v = c[(k + 1) % 3], o = c[(k + 2) % 3], m = lerpVertex(u, v, u == a ? bt : 1 - bt, 1);
      if (m < 0) break;
      RS[m].x = RS[best].x; RS[m].y = RS[best].y;
      c[0] = u; c[1] = m; c[2] = o;
      int *d = TR + nT++ * 3; d[0] = m; d[1] = v; d[2] = o;
      some = 1;
    }
    if (!some) break;
    split = 1; buildEdges(); linkTwins();
  }
  if (split || moved) { buildEdges(); rebuildConstraints(); linkTwins(); }
  rimTopo = topoN;
}

static int32_t CSZ[MAXV + 16];
static int zipGroup(int v) {
  int added = 0;
  for (int q = TW[v]; q >= 0 && q != v; q = TW[q]) {
    int dup = 0;
    for (int k = 0; k < nZip && !dup; k++) dup = (ZA[k] == v && ZB[k] == q) || (ZA[k] == q && ZB[k] == v);
    if (dup || nZip >= MAXZIP) continue;
    vec3 d = v3(P[v].x - P[q].x, P[v].y - P[q].y, P[v].z - P[q].z);
    float na = CSZ[UF[v]], nb = CSZ[UF[q]];
    ZA[nZip] = v; ZB[nZip] = q; ZG[nZip] = len3(d); ZT[nZip] = 0;
    ZW[nZip] = UF[v] == UF[q] || na + nb < 1 ? 0.5f : nb / (na + nb);      // the loose scrap travels, not the big sheet
    nZip++; added++;
  }
  return added;
}
static void pieceSizes(void) { for (int i = 0; i < nV; i++) CSZ[i] = 0; for (int i = 0; i < nV; i++) CSZ[UF[i]]++; }

// Starts closing every open edge within r of the ray, on the nearest layer that has one.
EXPORT(sealAt) int sealAt(float ex, float ey, float ez, float dx, float dy, float dz, float r) {
  if (!nT) return 0;
  matchRims(); pieceSizes();
  vec3 e = v3(ex, ey, ez), d = v3(dx, dy, dz); float r2 = r * r, zmin = 1e9f; int added = 0;
  for (int pass = 0; pass < 2; pass++) for (int i = 0; i < nRim; i++) {
    int v = RIM[i]; if (TW[v] < 0) continue;
    vec3 x = sub3(v3(P[v].x, P[v].y, P[v].z), e); float t = d3(x, d); if (t < 0.02f) continue;
    vec3 o = sub3(x, mul3(d, t)); float h = d3(o, o);
    if (h > r2) {
      // the pointer may run down the middle of a cut that gapes
      for (int q = TW[v]; q != v && h > r2; q = TW[q]) {
        vec3 s = v3(P[q].x - P[v].x, P[q].y - P[v].y, P[q].z - P[v].z); float ll = d3(s, s);
        if (ll > 0.09f || ll < 1e-10f) continue;
        vec3 sp = sub3(s, mul3(d, d3(s, d))); float k = f_clamp(-d3(o, sp) / (d3(sp, sp) + 1e-12f), 0, 1); vec3 c = add3(o, mul3(sp, k)); h = d3(c, c);
      }
      if (h > r2) continue;
    }
    if (pass == 0) { if (t < zmin) zmin = t; }
    else if (t < zmin + 0.05f + 2 * r) added += zipGroup(v);
  }
  return added;
}
EXPORT(sealAll) int sealAll(void) {
  if (!nT) return 0;
  matchRims(); pieceSizes(); nZip = 0; int added = 0;
  for (int i = 0; i < nRim; i++) if (TW[RIM[i]] >= 0 && firstTwin(RIM[i])) added += zipGroup(RIM[i]);
  return added;
}
// Open edges that have a partner somewhere, i.e. what sealing could still close.
EXPORT(openRims) int openRims(void) {
  if (!nT) return 0;
  if (twinTopo != topoN) linkTwins();
  int n = 0; for (int i = 0; i < nRim; i++) n += TW[RIM[i]] >= 0;
  return n;
}

static void solveZips(float h) {
  for (int k = 0; k < nZip; k++) {
    int a = ZA[k], b = ZB[k]; ZT[k] += h;
    ZG[k] = f_max(0, ZG[k] - f_max(0.3f, ZG[k] * 6.0f) * h);
    v128_t d = vsub(vl(P + b), vl(P + a)); float l = f_sqrt(dot3(d, d));
    if (l <= ZG[k] || l < 1e-9f) continue;
    float pa = P[a].w == 0 ? 0 : ZW[k], pb = P[b].w == 0 ? 0 : 1 - ZW[k]; if (pa + pb == 0) continue;
    float s = (l - ZG[k]) / (l * (pa + pb)); d = wasm_f32x4_replace_lane(d, 3, 0.0f);
    vs(P + a, vadd(vl(P + a), vmul(d, vsplat(s * pa)))); vs(P + b, vsub(vl(P + b), vmul(d, vsplat(s * pb))));
  }
}

static void moveVertex(int to, int from) {
  if (to == from) return;
  P[to] = P[from]; Q[to] = Q[from]; V[to] = V[from]; N[to] = N[from]; TG[to] = TG[from]; WD[to] = WD[from]; RS[to] = RS[from]; PL[to] = PL[from];
  FL[to] = FL[from]; MA[to] = MA[from]; WT[to] = WT[from]; WA[to] = WA[from]; GS[to] = GS[from]; OP[to] = OP[from]; RN[to] = RN[from]; WB[to] = WB[from];
}

// Partners that have met become one vertex, wherever that closes an edge.
static int weldZips(void) {
  if (!nZip) return 0;
  float tol = PR[PR_SPACING] * 0.3f; int closed = 0; zipWait++;
  for (int k = 0; k < nZip; k++) if (ZG[k] <= 0) {
    v128_t d = vsub(vl(P + ZA[k]), vl(P + ZB[k]));
    if (dot3(d, d) < tol * tol || ZT[k] > 1.2f) { ZG[k] = -1; closed++; }
  }
  if (!closed || (closed < nZip && zipWait < 10)) return 0;
  zipWait = 0;
  int32_t *G = MAP, *head = SNE, *next = ESPL;       // group of each vertex; open edges by their lower group
  for (int i = 0; i < nV; i++) { G[i] = i; head[i] = -1; ONP[i] = 0; }
  for (int k = 0; k < nZip; k++) if (ZG[k] < 0) { int a = ufFind(G, ZA[k]), b = ufFind(G, ZB[k]); if (a < b) G[b] = a; else G[a] = b; }
  for (int i = 0; i < nV; i++) G[i] = ufFind(G, i);
  for (int e = 0; e < nE; e++) if (ET1[e] < 0) {
    int a = G[EA[e]], b = G[EB[e]]; if (a > b) { int x = a; a = b; b = x; }
    int q = head[a]; for (; q >= 0; q = next[q]) if (G[EA[q]] == b || G[EB[q]] == b) break;
    if (q >= 0) ONP[a] = ONP[b] = 1; else { next[e] = head[a]; head[a] = e; }
  }
  int any = 0;
  for (int i = 0; i < nV; i++) { if (!ONP[G[i]]) G[i] = i; else if (G[i] != i) any = 1; }
  if (!any) {          // a lone pair that closes nothing: let go in the end
    int n = 0; for (int k = 0; k < nZip; k++) if (ZT[k] < 2.5f) { ZA[n] = ZA[k]; ZB[n] = ZB[k]; ZG[n] = f_max(ZG[k], 0); ZW[n] = ZW[k]; ZT[n++] = ZT[k]; }
    nZip = n; return 0;
  }
  // average each group into its first vertex; a pinned member keeps its place
  for (int i = 0; i < nV; i++) { SNT[i] = 1; SM[i].w = (FL[i] & F_PIN) ? 1.0f : 0.0f; }
  for (int i = 0; i < nV; i++) {
    int g = G[i]; if (g == i) continue;
    if ((FL[i] & F_PIN) && SM[g].w == 0) { P[g] = P[i]; Q[g] = Q[i]; V[g] = V[i]; PL[g] = PL[i]; FL[g] |= F_PIN; SM[g].w = 1; WT[g] = f_max(WT[g], WT[i]); continue; }
    WT[g] = f_max(WT[g], WT[i]); if (SM[g].w > 0) continue;
    float n = SNT[g]++; v128_t t = vsplat(1.0f / (n + 1));
    vs(P + g, vadd(vl(P + g), vmul(vsub(vl(P + i), vl(P + g)), t))); vs(Q + g, vadd(vl(Q + g), vmul(vsub(vl(Q + i), vl(Q + g)), t))); vs(V + g, vadd(vl(V + g), vmul(vsub(vl(V + i), vl(V + g)), t)));
  }
  // close the gaps the welded vertices leave in the arrays
  int n = 0;
  for (int i = 0; i < nV; i++) if (G[i] == i) { moveVertex(n, i); TOUCH[n] = ONP[i]; SO[i] = n++; }
  for (int i = 0; i < nV; i++) G[i] = SO[G[i]];
  int nWas = nV; nV = n;
  for (int i = 0; i < nT * 3; i++) TR[i] = G[TR[i]];
  for (int i = 0; i < nH; i++) if (HA[i] < MAXV) { HA[i] = G[HA[i]]; HB[i] = G[HB[i]]; }
  for (int i = 0; i < nGrab; i++) GI[i] = G[GI[i]];
  for (int i = 0; i < nTip; i++) TIP[i] = G[TIP[i]];
  for (int i = 0; i < nTipB; i++) TIPB[i] = G[TIPB[i]];
  int m = 0;
  for (int i = 0; i < nMark; i++) { int a = G[MKA[i]], b = G[MKB[i]]; if (a != b && !TOUCH[a] && !TOUCH[b]) { MKA[m] = a; MKB[m++] = b; } }
  nMark = m; m = 0;
  for (int k = 0; k < nZip; k++) { int a = G[ZA[k]], b = G[ZB[k]]; if (a != b && ZT[k] < 2.5f) { ZA[m] = a; ZB[m] = b; ZG[m] = f_max(ZG[k], 0); ZW[m] = ZW[k]; ZT[m++] = ZT[k]; } }
  nZip = m;
  buildEdges();
  if (separate()) {                    // copies that met in a point but share no closed edge part again
    buildEdges(); linkTwins();
    for (int i = n; i < nV; i++) if (TW[i] >= 0) zipGroup(i);      // and go on closing with the edges beside them
  }
  rebuildConstraints();
  for (int i = 0; i < nV; i++) CI[i] = -1;
  return nWas - n;
}

static void gape(void) {
  float full = 1.0f / (1000.0f * WP[WP_WEIGHT] * WP[WP_SPACING] * (0.4f + PR[PR_TAUT]) + 1e-6f), k = 0.13f;
  for (int i = 0; i < nRE; i++) {
    int e = RE[i], a = SA[e], b = SB[e]; float w = (WA[a] / (MA[a] + 1e-9f) + WA[b] / (MA[b] + 1e-9f)) * full;      // 0..2: is water pressing on it?
    SR[e] = REL[i] * (1 - k * REF[i] * f_min(w, 2));
  }
}

// ------------------------------------------------------------------- step --

static void integrate(float dt) {
  float g = -PR[PR_GRAVITY] * dt;
  float keep = 1.0f - f_min(PR[PR_DAMP] * dt, 0.5f);
  float vmax = PR[PR_VMAX], vmax2 = vmax * vmax;
  float cn = 0.6125f * PR[PR_CD] * dt, ct = 0.6125f * PR[PR_CF] * dt;   // rho/2 = 0.6125
  v128_t vg = wasm_f32x4_make(0, g, 0, 0), vk = vsplat(keep), vdt = vsplat(dt);
  float irho = 1.0f / f_max(PR[PR_DENSITY], 0.005f);
  int aero = cn > 0 || ct > 0;
  cn *= irho; ct *= irho;   // area / mass is one over the area density
  v128_t laze = vsplat(1.0f - f_min(dt * 14.0f, 0.3f));
  for (int i = 0; i < nV; i++) {
    v128_t p = vl(P + i);
    if (P[i].w == 0) { vs(Q + i, p); continue; }
    v128_t v = vadd(vmul(vl(V + i), LO[i] > 0 ? vmul(vk, laze) : vk), vmul(vg, vsplat(GS[i])));      // woven cloth swallows the bounce of what lands in it
    if (aero && GS[i] > 0.3f) {     // not under water
      v128_t r = vsub(vl(WD + i), v);
      v128_t n = vl(N + i);
      float s = f_sqrt(dot3(r, r)), vn = dot3(r, n);
      // pressure acts along the normal, skin friction along the surface; both integrated implicitly
      float kn = cn * s, kt = ct * s;
      kn = kn / (1 + kn); kt = kt / (1 + kt);
      v = vadd(v, vadd(vmul(n, vsplat(vn * (kn - kt))), vmul(r, vsplat(kt))));
    }
    v = wasm_f32x4_replace_lane(v, 3, 0.0f);
    float l2 = dot3(v, v);
    if (l2 > vmax2) v = vmul(v, vsplat(vmax / f_sqrt(l2)));
    vs(V + i, v);
    vs(Q + i, p);
    vs(P + i, vadd(p, vmul(v, vdt)));
  }
}

static void applyKinematics(float s) {
  float q[MAXGROUP][4], t[MAXGROUP][3];
  for (int g = 0; g < MAXGROUP; g++) {
    qlerp(G_ROT[g], G_ROT[MAXGROUP + g], s, q[g]);
    for (int a = 0; a < 3; a++) t[g][a] = G_POS[g][a] + (G_POS[MAXGROUP + g][a] - G_POS[g][a]) * s;
  }
  for (int i = 0; i < nV; i++) {
    if (!(FL[i] & F_PIN)) continue;
    int g = (int)(PL[i].w + 0.5f);
    vec3 r = g ? qrot(q[g], v3(PL[i].x, PL[i].y, PL[i].z)) : v3(PL[i].x, PL[i].y, PL[i].z);
    P[i].x = r.x + t[g][0]; P[i].y = r.y + t[g][1]; P[i].z = r.z + t[g][2];
  }
  if (nGrab) {
    vec3 g = add3(gp0, mul3(sub3(gp1, gp0), s));
    for (int k = 0; k < nGrab; k++) {
      int i = GI[k];
      if (P[i].w == 0) continue;
      float w = GO[k].w * 0.35f;
      P[i].x += (g.x + GO[k].x - P[i].x) * w;
      P[i].y += (g.y + GO[k].y - P[i].y) * w;
      P[i].z += (g.z + GO[k].z - P[i].z) * w;
    }
  }
}

static void colliderPose(float s0, float s1, float h) {
  // pose at the end of the substep, velocities across the whole frame
  for (int k = 0; k < nCol; k++) {
    float *c = CO[k];
    if (c[20] > 0.5f) continue;
    float q0[4], q1[4];
    qlerp(c + 15, c + 8, s0, q0); qlerp(c + 15, c + 8, s1, q1);
    for (int a = 0; a < 3; a++) {
      float p0 = c[12 + a] + (c[5 + a] - c[12 + a]) * s0, p1 = c[12 + a] + (c[5 + a] - c[12 + a]) * s1;
      cPos[k][a] = p1; cVel[k][a] = (p1 - p0) / h;
    }
    // omega = 2 * (q1 * conj(q0)).xyz / dt
    float x = -q0[0], y = -q0[1], z = -q0[2], w = q0[3];
    cAng[k][0] = 2 * (q1[3] * x + q1[0] * w + q1[1] * z - q1[2] * y) / h;
    cAng[k][1] = 2 * (q1[3] * y - q1[0] * z + q1[1] * w + q1[2] * x) / h;
    cAng[k][2] = 2 * (q1[3] * z + q1[0] * y - q1[1] * x + q1[2] * w) / h;
    for (int a = 0; a < 4; a++) cRot[k][a] = q1[a];
  }
}

EXPORT(step) int step(float dt) {
  int sub = (int)f_clamp(PR[PR_SUBSTEPS], 1, 80);
  float h = dt / sub;
  float thick = PR[PR_THICK];
  int self = PR[PR_SELF] > 0.5f;
  float sthick = f_max(PR[PR_SELFTHICK], PR[PR_SPACING] * 0.9f);
  if (sthick > PR[PR_SPACING] * 1.6f) sthick = PR[PR_SPACING] * 1.6f;
  int nEvery = sub <= 6 ? 2 : 6, pEvery = sub <= 8 ? 3 : 6, bEvery = sub <= 6 ? 1 : 2;

  for (int k = 0; k < nCol; k++) {
    cRad[k] = boundRadius(CO[k]);
    for (int a = 0; a < 3; a++) { cPos[k][a] = CO[k][12 + a]; cImp[k][a] = 0; }
    for (int a = 0; a < 4; a++) cRot[k][a] = CO[k][15 + a];
    if (CO[k][20] > 0.5f) for (int a = 0; a < 3; a++) cVel[k][a] = CO[k][22 + a];
  }
  if (nPc) foodBegin(dt);
  int wet = WP[WP_SPACING] > 0, wEvery = sub <= 4 ? 2 : sub <= 6 ? 3 : 4;
  for (int e = 0, on = nF; e < MAXEMIT; e++) { if (EMT[e][0] > 0.5f) on = 1; if (e == MAXEMIT - 1 && !on && !wetCloth) wet = 0; }
  for (int k = 0; k < nCol; k++) { GVW[k] = v3(0, 0, 0); for (int a = 0; a < 8; a++) HIT[k][a] = 0; if (!wet) BLQ[k][1] = 0; }
  if (nSkin && nV) skinGrid();
  nearBalls(dt);
  updatePlastic();
  computeWind();
  if (wet) wick(dt);
  if (nRE) gape();
  for (int s = 0; s < sub; s++) {
    if (s % nEvery == 0) computeNormals();
    if (wetCloth & 2) entrain(h);
    integrate(h);
    if (wet) waterPredict(h);
    applyKinematics((float)(s + 1) / sub);
    colliderPose((float)s / sub, (float)(s + 1) / sub, h);
    for (int k = 0; k < nCol; k++) for (int a = 0; a < 3; a++) cWas[k][a] = cPos[k][a];
    for (int k = MAXCOL; k < MAXCOL + nPc; k++) for (int a = 0; a < 3; a++) cWas[k][a] = cPos[k][a];
    stepBalls(h);
    malletMove(h);
    if (s % 3 == 0) lidMove(3 * h);      // also when nothing solid is left in the jar
    if (nPc) { foodPredict(h); foodBlades(h); if (s % 3 == 0) foodRefresh(3 * h); foodSolve(h); foodWell(); malletHit(); foodVelocities(h); }
    if (nPN) pastaStep(h, s, sub, 4);
    solveStretch(h, s & 1);
    if ((wetCloth & 2) || laden) for (int k = 0; k < 4; k++) solveStretch(h, (s ^ k ^ 1) & 1);      // water is heavy: carry the load without rubbery stretch
    if (s % bEvery == 0) solveBend(h, (s / bEvery) & 1, bEvery);
    if (hasLRA) for (int k = (PR[PR_TAUT] > 0 && (wetCloth & 2)) || laden ? 6 : 1; k > 0; k--) solveLRA();
    if (nZip) solveZips(h);
    if (self) {
      if (s % pEvery == 0) buildPairs(sthick, sthick * 0.55f);
      solvePairs();
    }
    if ((s & 1) == 0) { refreshContacts(thick + 0.03f); if (nPc && nV) foodLoad(); }
    if (nSkin && s % (sub / 3 + 1) == 0) refreshSkin((float)(s + 1) / sub, thick + 0.03f);
    if (wet) {
      if (s % wEvery == 0) { waterRefresh(h, wEvery); if (nPN) pastaWater(wEvery * h); }
      waterDensity(h);
      solveWaterCloth(h);
      waterSolids(h); vesselSolve(h);
    }
    solveContacts(h, (float)(s + 1) / sub, 1.0f / sub);
    if (wet) { waterVelocities(h); if (s % wEvery == wEvery - 1 || s == sub - 1) { waterViscosity(h * wEvery); if (s == sub - 1 && WP[WP_MIX] > 0.5f) waterMix(dt); } }
    v128_t ih = vsplat(1.0f / h);
    for (int i = 0; i < nV; i++) {
      v128_t v = vmul(vsub(vl(P + i), vl(Q + i)), ih);
      vs(V + i, wasm_f32x4_replace_lane(v, 3, 0.0f));
    }
  }
  if (nPc) foodWellAll();
  if (nPN) { if (!wet) pastaWater(dt); pastaEnd(dt); }
  gp0 = gp1;
  for (int k = 0; k < nCol; k++) {
    float *c = CO[k];
    if (c[20] > 0.5f) {
      for (int a = 0; a < 3; a++) c[5 + a] = cPos[k][a];
      for (int a = 0; a < 4; a++) c[8 + a] = cRot[k][a];
    }
    for (int a = 0; a < 3; a++) c[12 + a] = c[5 + a];
    for (int a = 0; a < 4; a++) c[15 + a] = c[8 + a];
  }
  for (int g = 0; g < MAXGROUP; g++) for (int a = 0; a < 4; a++) {
    G_POS[g][a] = G_POS[MAXGROUP + g][a]; G_ROT[g][a] = G_ROT[MAXGROUP + g][a];
  }
  int torn = tearPass();
  torn += weldZips();
  // last line of defence against numerical blow-ups
  int bad = 0;
  for (int i = 0; i < nV; i++) {
    float m = f_abs(P[i].x) + f_abs(P[i].y) + f_abs(P[i].z);
    if (!(m < 500.0f)) {
      bad++;
      float w = P[i].w;
      P[i] = Q[i];
      if (!(f_abs(P[i].x) + f_abs(P[i].y) + f_abs(P[i].z) < 500.0f)) { P[i].x = 0; P[i].y = 0.01f; P[i].z = 0; }
      P[i].w = w; Q[i] = P[i]; V[i].x = V[i].y = V[i].z = 0;
    }
  }
  simTime += dt; frameNo++;
  return bad ? -bad : torn;
}
