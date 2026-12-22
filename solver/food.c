// Food: soft, breakable bodies with their real density, and round vessels. Included by cloth.c.
//
// A piece is the part of a base shape (a baked signed distance field) that lies behind a set of cutting planes, so a
// slice costs one more plane. Pieces move as rigid bodies with one homogeneous deformation on top (elastic and plastic
// strain driven by the mean stress of their contacts): enough for jelly to wobble and for a banana to be squashed flat.
// Contacts are compliant points against the field of the other body, solved position based like everything else here.

#define MAXKIND 40
#define KINDCELLS 46656
#define MAXPLANE 20
#define MAXPOINT 40
#define NSAMPLE 12
#define MAXVES 10
#define VESCELLS 24576
#define MAXFC2 24576
#define MAXEV 96

// Mirrors PB_* in src/food/pieces.js
enum {
  PB_ON = 0, PB_KIND, PB_X, PB_Y, PB_Z, PB_QX, PB_QY, PB_QZ, PB_QW, PB_VX, PB_VY, PB_VZ, PB_WX, PB_WY, PB_WZ, PB_MASS,
  PB_CX, PB_CY, PB_CZ, PB_MU, PB_E, PB_STRENGTH, PB_YIELD, PB_BOUNCE, PB_NPLANE, PB_NPOINT, PB_R, PB_VOL, PB_REST, PB_WET, PB_STRESS, PB_COOL
};
static float FD[MAXPC][32];
static float PII[MAXPC][9], PFM[MAXPC][9], PFI[MAXPC][9];   // inverse inertia, deformation and its inverse, all in the piece's own frame
static float PEL[MAXPC][6], PED[MAXPC][6], PPS[MAXPC][6];   // elastic strain, its rate, plastic strain: xx yy zz xy xz yz
static float PSG[MAXPC][6], PSN[MAXPC][6];                  // filtered stress, stress of this substep
static float PPL[MAXPC][MAXPLANE][4], PPT[MAXPC][MAXPOINT][4], PVS[MAXPC][NSAMPLE][4];
static vec3 PPX[MAXPC]; static float PPQ[MAXPC][4];         // pose at the start of the substep
static float PIM[MAXPC];
static float PLQ[MAXPC][12];    // liquid around a piece: level, share covered, velocity, density, particles, viscosity, temperature; heat it takes up: rate, temperature
static float PDR[MAXPC][3];     // momentum owed to that liquid

static float KSD[MAXKIND * KINDCELLS]; static float KSM[MAXKIND][8];   // fields; nx ny nz ox oy oz h
static float VGI[MAXVES][64]; static float VGR[MAXVES * VESCELLS]; static float VGM[MAXVES][8];      // vessel profiles over (radius, height): nr ny h y0
static float FEV[MAXEV][12]; static int nEV;                           // what happened: type, piece, point and direction in its frame, strength

typedef struct { int a, b; vec3 ra, n; float off, mu, al, ln, vn; } FCon;    // b: a piece, -1 the floor, -2 - k collider k. n and off live in b's frame
static FCon FCC[MAXFC2]; static int nFCC;

static int fgP = -1; static vec3 fgL, fgT; static float fgK;           // the piece in hand
static float ML[8];              // mallet: on, collider, speed, push (m/s2), top speed, mass, lowest height, height now
EXPORT(ptrML) float *ptrML(void) { return ML; }
static float mlHit;
static float PIS[MAXPC];         // how fast a piece came down on the cloth
static float PVP[MAXPC], PVC[MAXPC];      // speed before the contacts act, and the most that a piece stuck inside another may have after them
static uint8_t PIN[MAXPC];      // the vessel that a piece lies in, + 1
EXPORT(ptrPIN) void *ptrPIN(void) { return PIN; }
static float BLD[12];           // blender: on, collider of the jar, height of the blades, radius, spin (rad/s), grip, half height
static float HEAT[8];           // hot plate: on, height, radius, temperature, x, z, rate

EXPORT(ptrPB) void *ptrPB(void) { return FD; }
EXPORT(ptrPII) void *ptrPII(void) { return PII; }
EXPORT(ptrPFM) void *ptrPFM(void) { return PFM; }
EXPORT(ptrPPS) void *ptrPPS(void) { return PPS; }
EXPORT(ptrPEL) void *ptrPEL(void) { return PEL; }
EXPORT(ptrPPL) void *ptrPPL(void) { return PPL; }
EXPORT(ptrPPT) void *ptrPPT(void) { return PPT; }
EXPORT(ptrPVS) void *ptrPVS(void) { return PVS; }
EXPORT(ptrPLQ) void *ptrPLQ(void) { return PLQ; }
EXPORT(ptrKSD) void *ptrKSD(void) { return KSD; }
EXPORT(ptrKSM) void *ptrKSM(void) { return KSM; }
EXPORT(ptrVGR) void *ptrVGR(void) { return VGR; }
EXPORT(ptrVGM) void *ptrVGM(void) { return VGM; }
EXPORT(ptrFEV) void *ptrFEV(void) { return FEV; }
EXPORT(ptrBLD) void *ptrBLD(void) { return BLD; }
EXPORT(ptrHEAT) void *ptrHEAT(void) { return HEAT; }
EXPORT(getNEV) int getNEV(void) { return nEV; }
EXPORT(clearEV) void clearEV(void) { nEV = 0; }
EXPORT(getMaxPC) int getMaxPC(void) { return MAXPC; }
EXPORT(getNFCC) int getNFCC(void) { return nFCC; }

INLINE vec3 pX(int i) { return v3(FD[i][PB_X], FD[i][PB_Y], FD[i][PB_Z]); }
INLINE vec3 m3(const float *m, vec3 v) { return v3(m[0] * v.x + m[1] * v.y + m[2] * v.z, m[3] * v.x + m[4] * v.y + m[5] * v.z, m[6] * v.x + m[7] * v.y + m[8] * v.z); }
INLINE float at3(const vec3 *v, int a) { return a == 0 ? v->x : a == 1 ? v->y : v->z; }

static void inv3(const float *m, float *o) {
  float a = m[4] * m[8] - m[5] * m[7], b = m[5] * m[6] - m[3] * m[8], c = m[3] * m[7] - m[4] * m[6], d = 1.0f / (m[0] * a + m[1] * b + m[2] * c + 1e-20f);
  o[0] = a * d; o[1] = (m[2] * m[7] - m[1] * m[8]) * d; o[2] = (m[1] * m[5] - m[2] * m[4]) * d;
  o[3] = b * d; o[4] = (m[0] * m[8] - m[2] * m[6]) * d; o[5] = (m[2] * m[3] - m[0] * m[5]) * d;
  o[6] = c * d; o[7] = (m[1] * m[6] - m[0] * m[7]) * d; o[8] = (m[0] * m[4] - m[1] * m[3]) * d;
}

// Deformation from the two strains. The solver only ever sees this matrix.
static void pieceShape(int i) {
  float e[6]; for (int a = 0; a < 6; a++) e[a] = PEL[i][a] + PPS[i][a];
  for (int a = 0; a < 3; a++) e[a] = f_clamp(e[a], -0.82f, 1.3f);
  for (int a = 3; a < 6; a++) e[a] = f_clamp(e[a], -0.4f, 0.4f);
  float *F = PFM[i];
  F[0] = 1 + e[0]; F[4] = 1 + e[1]; F[8] = 1 + e[2]; F[1] = F[3] = e[3]; F[2] = F[6] = e[4]; F[5] = F[7] = e[5];
  inv3(F, PFI[i]);
}
EXPORT(pieceShaped) void pieceShaped(int i) { pieceShape(i); }

// ------------------------------------------------------------------ fields --

static float kindSample(int k, vec3 p, vec3 *g) {
  const float *M = KSM[k]; float ih = 1.0f / M[6], x = (p.x - M[3]) * ih, y = (p.y - M[4]) * ih, z = (p.z - M[5]) * ih, out = 0;
  int nx = (int)M[0], ny = (int)M[1], nz = (int)M[2]; vec3 o = v3(0, 0, 0);
  // beyond the grid: carry on from its edge
  if (x < 0) { o.x = x; x = 0; } else if (x > nx - 1.001f) { o.x = x - (nx - 1.001f); x = nx - 1.001f; }
  if (y < 0) { o.y = y; y = 0; } else if (y > ny - 1.001f) { o.y = y - (ny - 1.001f); y = ny - 1.001f; }
  if (z < 0) { o.z = z; z = 0; } else if (z > nz - 1.001f) { o.z = z - (nz - 1.001f); z = nz - 1.001f; }
  out = d3(o, o);
  int ix = (int)x, iy = (int)y, iz = (int)z; float fx = x - ix, fy = y - iy, fz = z - iz;
  const float *b = KSD + k * KINDCELLS + (iz * ny + iy) * nx + ix; int sy = nx, sz = nx * ny;
  float c000 = b[0], c100 = b[1], c010 = b[sy], c110 = b[sy + 1], c001 = b[sz], c101 = b[sz + 1], c011 = b[sz + sy], c111 = b[sz + sy + 1];
  float x00 = c000 + (c100 - c000) * fx, x10 = c010 + (c110 - c010) * fx, x01 = c001 + (c101 - c001) * fx, x11 = c011 + (c111 - c011) * fx;
  float y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
  vec3 G = v3(((c100 - c000) * (1 - fy) + (c110 - c010) * fy) * (1 - fz) + ((c101 - c001) * (1 - fy) + (c111 - c011) * fy) * fz, (x10 - x00) * (1 - fz) + (x11 - x01) * fz, y1 - y0);
  float l = len3(G) + 1e-12f; *g = mul3(G, 1.0f / l);
  float d = y0 + (y1 - y0) * fz;
  if (out > 0) { out = f_sqrt(out); *g = add3(*g, mul3(o, 2.0f / out)); l = len3(*g) + 1e-9f; *g = mul3(*g, 1.0f / l); d += out * M[6]; }
  return d;
}

// Distance in the rest space of a piece: its base shape, cut by planes.
static float pieceRest(int i, vec3 X, vec3 *g) {
  float d = kindSample((int)FD[i][PB_KIND], X, g);
  for (int q = 0, n = (int)FD[i][PB_NPLANE]; q < n; q++) { const float *P_ = PPL[i][q]; float e = P_[0] * X.x + P_[1] * X.y + P_[2] * X.z - P_[3]; if (e > d) { d = e; *g = v3(P_[0], P_[1], P_[2]); } }
  return d;
}

// Distance from a point given relative to the centre of the piece, in its rotated frame.
static float pieceDist(int i, vec3 p, vec3 *n) {
  vec3 X = m3(PFI[i], p), g; X.x += FD[i][PB_CX]; X.y += FD[i][PB_CY]; X.z += FD[i][PB_CZ];
  float d = pieceRest(i, X, &g); g = m3(PFI[i], g); float l = len3(g) + 1e-9f;
  *n = mul3(g, 1.0f / l); return d / l;
}

// Wall of a vessel, a surface of revolution around y. Negative inside the material.
static float vesselDist(int k, vec3 p, vec3 *n) {
  const float *M = VGM[k]; float r = f_sqrt(p.x * p.x + p.z * p.z), ih = 1.0f / M[2], x = r * ih, y = (p.y - M[3]) * ih, out = 0;
  int nr = (int)M[0], ny = (int)M[1];
  if (x > nr - 1.001f) { out += x - (nr - 1.001f); x = nr - 1.001f; }
  if (y < 0) { out -= y; y = 0; } else if (y > ny - 1.001f) { out += y - (ny - 1.001f); y = ny - 1.001f; }
  int ix = (int)x, iy = (int)y; float fx = x - ix, fy = y - iy; const float *b = VGR + k * VESCELLS + iy * nr + ix;
  float a0 = b[0], a1 = b[1], b0 = b[nr], b1 = b[nr + 1], gr = (a1 - a0) * (1 - fy) + (b1 - b0) * fy, y0 = a0 + (a1 - a0) * fx, y1 = b0 + (b1 - b0) * fx, gy = y1 - y0;
  float l = 1.0f / (f_sqrt(gr * gr + gy * gy) + 1e-12f), ir = gr * l / (r + 1e-9f);
  *n = v3(p.x * ir, gy * l, p.z * ir); return y0 + gy * fy + out * M[2];
}

// ------------------------------------------------------------------ pieces --

EXPORT(foodReset) void foodReset(void) {
  nPc = 0; nFCC = 0; nEV = 0; fgP = -1;
  for (int i = 0; i < MAXPC; i++) { FD[i][PB_ON] = 0; CO[MAXCOL + i][25] = 0; }
  for (int a = 0; a < 12; a++) BLD[a] = 0; for (int a = 0; a < 8; a++) ML[a] = 0; for (int a = 0; a < 8; a++) HEAT[a] = 0;
}
EXPORT(foodCount) void foodCount(int n) { nPc = n > MAXPC ? MAXPC : n; }
EXPORT(foodWake) void foodWake(void) { for (int i = 0; i < nPc; i++) FD[i][PB_REST] = 0; }
EXPORT(foodGrab) void foodGrab(int i, float x, float y, float z, float k) {
  fgP = i; if (i < 0) return; vec3 r = sub3(v3(x, y, z), pX(i)); fgL = qrotInv(FD[i] + PB_QX, r); fgT = v3(x, y, z); fgK = k; FD[i][PB_REST] = 0;
}
EXPORT(foodDrag) void foodDrag(float x, float y, float z) { fgT = v3(x, y, z); if (fgP >= 0) FD[fgP][PB_REST] = 0; }

static void foodEvent(int type, int i, vec3 p, vec3 n, float s) {
  if (nEV >= MAXEV) return; float *e = FEV[nEV++]; vec3 X = m3(PFI[i], p);
  e[0] = type; e[1] = i; e[2] = X.x + FD[i][PB_CX]; e[3] = X.y + FD[i][PB_CY]; e[4] = X.z + FD[i][PB_CZ]; e[5] = n.x; e[6] = n.y; e[7] = n.z; e[8] = s;
}

INLINE void turn3(float *q, vec3 w) {       // small rotation vector in world space
  float x = w.x * 0.5f, y = w.y * 0.5f, z = w.z * 0.5f;
  float a = q[0] + x * q[3] + y * q[2] - z * q[1], b = q[1] + y * q[3] + z * q[0] - x * q[2], c = q[2] + z * q[3] + x * q[1] - y * q[0], d = q[3] - x * q[0] - y * q[1] - z * q[2];
  float l = 1.0f / f_sqrt(a * a + b * b + c * c + d * d); q[0] = a * l; q[1] = b * l; q[2] = c * l; q[3] = d * l;
}
INLINE vec3 iinv(int i, vec3 t) { const float *q = FD[i] + PB_QX; return qrot(q, m3(PII[i], qrotInv(q, t))); }

// The pose seen by cloth, liquid and spaghetti, which treat a piece like any other collider.
static void piecePublish(int i) {
  int k = MAXCOL + i; const float *b = FD[i];
  for (int a = 0; a < 3; a++) { cPos[k][a] = b[PB_X + a]; cVel[k][a] = b[PB_VX + a]; cAng[k][a] = b[PB_WX + a]; }
  for (int a = 0; a < 4; a++) cRot[k][a] = b[PB_QX + a];
  float *F = PFM[i], s = f_max(f_max(F[0], F[4]), F[8]); cRad[k] = b[PB_R] * (s > 1 ? s : 1);
}

static void foodBegin(float dt) {
  for (int i = 0; i < nPc; i++) {
    float *c = CO[MAXCOL + i], *b = FD[i]; c[25] = b[PB_ON]; if (b[PB_ON] < 0.5f) continue;
    c[0] = 7; c[1] = i; c[19] = b[PB_MU] * 2.0f; c[20] = 1; c[21] = b[PB_MASS]; c[27] = c[28] = 0;
    PIM[i] = b[PB_MASS] > 0 ? 1.0f / b[PB_MASS] : 0; if (b[PB_COOL] > 0) b[PB_COOL] -= dt; b[PB_STRESS] *= 0.8f;
    for (int a = 0; a < 3; a++) { cImp[MAXCOL + i][a] = 0; cTrq[MAXCOL + i][a] = 0; }
    piecePublish(i);
  }
}

INLINE int asleep(int i) { return FD[i][PB_REST] > 0.6f; }

static void foodPredict(float h) {
  float g = PR[PR_GRAVITY];
  for (int i = 0; i < nPc; i++) {
    float *b = FD[i]; if (b[PB_ON] < 0.5f) continue;
    PPX[i] = pX(i); for (int a = 0; a < 4; a++) PPQ[i][a] = b[PB_QX + a];
    for (int a = 0; a < 6; a++) PSN[i][a] = 0;
    if (asleep(i)) { b[PB_VX] = b[PB_VY] = b[PB_VZ] = b[PB_WX] = b[PB_WY] = b[PB_WZ] = 0; continue; }
    // cloth and spaghetti push back
    int k = MAXCOL + i; float im = PIM[i] / h; vec3 T = v3(cTrq[k][0] / h, cTrq[k][1] / h, cTrq[k][2] / h), dw = iinv(i, T);
    vec3 J = v3(f_clamp(cImp[k][0] * im, -1.5f, 1.5f), f_clamp(cImp[k][1] * im, -1.5f, 1.5f), f_clamp(cImp[k][2] * im, -1.5f, 1.5f)); float jl = len3(J); PIS[i] *= 1.0f - 5.0f * h; for (int a = 0; a < 3; a++) cImp[k][a] = cTrq[k][a] = 0;
    if (jl > 1e-7f) {      // cloth gives back less speed than came in
      vec3 u = mul3(J, 1.0f / jl); float v = d3(v3(b[PB_VX], b[PB_VY], b[PB_VZ]), u); if (-v > PIS[i]) PIS[i] = -v; float most = 0.12f + 0.45f * PIS[i]; if (v + jl > most) jl = f_max(most - v, 0); b[PB_VX] += u.x * jl; b[PB_VY] += u.y * jl; b[PB_VZ] += u.z * jl;
      float rub = 1.0f - f_min(10.0f * h, 0.3f); for (int a = 0; a < 3; a++) { b[PB_VX + a] *= rub; b[PB_WX + a] *= rub; }
    }
    float wl = len3(dw); if (wl > 20) dw = mul3(dw, 20 / wl); b[PB_WX] += dw.x; b[PB_WY] += dw.y; b[PB_WZ] += dw.z;
    float *L = PLQ[i], sub = L[1], m = b[PB_MASS];
    b[PB_VY] -= g * h;
    if (L[6] > 0) {
      // Archimedes, sample by sample, so that half a melon turns its flat side up; drag towards the liquid's own motion
      float rho = L[5], dV = b[PB_VOL] / NSAMPLE, lift = 0; vec3 tq = v3(0, 0, 0); const float *q = b + PB_QX;
      for (int s = 0; s < NSAMPLE; s++) {
        vec3 r = qrot(q, m3(PFM[i], v3(PVS[i][s][0], PVS[i][s][1], PVS[i][s][2])));
        float w = f_clamp((L[0] - b[PB_Y] - r.y) / (0.5f * PVS[i][s][3]) * 0.5f + 0.5f, 0, 1) * sub; if (w <= 0) continue;
        float f = w * dV * rho * g; lift += f; tq.x -= r.z * f; tq.z += r.x * f;
      }
      float in = g > 0.01f ? lift / (b[PB_VOL] * rho * g) : sub, M = m + 0.5f * rho * b[PB_VOL] * in, R = f_max(b[PB_R] * 0.8f, 0.004f), A = 3.14f * R * R * f_min(b[PB_VOL] / (2.4f * R * R * R), 1.0f);
      b[PB_VY] += h * (lift / m) * (m / M) + h * g * (1 - m / M);       // the liquid it has to push aside moves with it
      vec3 u = v3(L[2] - b[PB_VX], L[3] - b[PB_VY], L[4] - b[PB_VZ]); float sp = len3(u);
      float kd = in * (0.5f * rho * A * 0.8f * sp + 18.8f * R * L[7]) / M, f = 1.0f - 1.0f / (1.0f + kd * h);
      b[PB_VX] += u.x * f; b[PB_VY] += u.y * f; b[PB_VZ] += u.z * f;
      PDR[i][0] -= u.x * f * M; PDR[i][1] -= u.y * f * M; PDR[i][2] -= u.z * f * M;
      dw = iinv(i, tq); b[PB_WX] += dw.x * h; b[PB_WZ] += dw.z * h; b[PB_WY] += dw.y * h;
      float s = 1.0f - f_min(h * in * (3.0f + 0.02f * L[7] / (R * R * 100.0f)), 0.5f); b[PB_WX] *= s; b[PB_WY] *= s; b[PB_WZ] *= s;
    }
    float ad = 1.0f - 0.35f * h; b[PB_WX] *= ad; b[PB_WY] *= ad; b[PB_WZ] *= ad;
    float v2 = b[PB_VX] * b[PB_VX] + b[PB_VY] * b[PB_VY] + b[PB_VZ] * b[PB_VZ], cap = f_max(b[PB_R], 0.004f) * 0.45f / h; if (cap > 12) cap = 12;
    if (v2 > cap * cap) { float s = cap / f_sqrt(v2); b[PB_VX] *= s; b[PB_VY] *= s; b[PB_VZ] *= s; }
    float w2 = b[PB_WX] * b[PB_WX] + b[PB_WY] * b[PB_WY] + b[PB_WZ] * b[PB_WZ]; if (w2 > 3600) { float s = 60 / f_sqrt(w2); b[PB_WX] *= s; b[PB_WY] *= s; b[PB_WZ] *= s; }
    b[PB_X] += b[PB_VX] * h; b[PB_Y] += b[PB_VY] * h; b[PB_Z] += b[PB_VZ] * h;
    turn3(b + PB_QX, v3(b[PB_WX] * h, b[PB_WY] * h, b[PB_WZ] * h));
    piecePublish(i);
  }
}

static void addCon(int a, int b, vec3 ra, vec3 n, float off, float mu, float al) {
  if (nFCC >= MAXFC2) return; FCon *c = FCC + nFCC++; c->a = a; c->b = b; c->ra = ra; c->n = n; c->off = off; c->mu = mu; c->al = al; c->ln = 0; c->vn = 0;
}
INLINE float softness(int i) { float L = FD[i][PB_R]; return 1.0f / (f_max(FD[i][PB_E], 2000.0f) * L * 1.2f); }     // metres per newton of one contact

// Points of a piece that got past the middle of another would leave it on the far side and hold the two together for good.
// Both pieces part along the line between their centres instead. rel: centre of the pushed piece seen from the other, l: the point.
INLINE void part(const float *q, vec3 rel, vec3 l, vec3 *n, float d) {
  if (d > -0.001f) return; vec3 u = qrotInv(q, rel); float s = len3(u); u = s > 1e-4f ? mul3(u, 1.0f / s) : v3(0, 1, 0); if (d3(u, *n) < 0) *n = u;
}
// Lists every point of a piece that may touch something before the next refresh.
static float hollow(int id, float y);
// A piece leaves a glass over its rim and no other way, however hard it is thrown about.
static void foodKeep(float dt) {
  int jar = BLD[0] > 0.5f && BLD[8] > 0 ? (int)BLD[1] : -1;
  for (int i = 0; i < nPc; i++) {
    float *b = FD[i]; if (b[PB_ON] < 0.5f) { PIN[i] = 0; continue; }
    if (jar >= 0 && i != fgP) {      // the lid is on: it presses down whatever still sticks out, and nothing gets past it
      vec3 cp = v3(cPos[jar][0], cPos[jar][1], cPos[jar][2]), l = qrotInv(cRot[jar], sub3(pX(i), cp)); float lid = BLD[8] - 0.4f * f_min(cRad[MAXCOL + i], 0.03f);
      if (l.x * l.x + l.z * l.z < sqr(hollow((int)CO[jar][1], BLD[8] - 0.01f)) && l.y > 0 && l.y < BLD[8] + 0.12f) { int was = PIN[i] == jar + 1; PIN[i] = (uint8_t)(jar + 1); if (l.y > lid) { l.y = f_max(lid, l.y - (was && l.y < BLD[8] + 0.01f ? 9.0f : 0.8f) * dt); vec3 w = add3(cp, qrot(cRot[jar], l)); b[PB_X] = w.x; b[PB_Y] = w.y; b[PB_Z] = w.z; if (b[PB_VY] > -0.2f) b[PB_VY] = -0.2f; piecePublish(i); } if (l.y > BLD[8] - 0.01f) continue; }
    }
    if (PIN[i]) {
      int k = PIN[i] - 1; const float *c = CO[k]; if (k >= nCol || c[0] != 6 || c[25] < 0.5f || i == fgP) { PIN[i] = 0; continue; }
      const float *M = VGM[(int)c[1]]; vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]), l = qrotInv(cRot[k], sub3(pX(i), cp)); if (l.y >= M[5]) { PIN[i] = 0; continue; }
      float y = f_max(l.y, M[4] + 0.002f), R = f_max(hollow((int)c[1], y) - 0.002f, 0.001f), r = f_sqrt(l.x * l.x + l.z * l.z); if (r <= R && y == l.y) continue;
      if (r > R) { l.x *= R / r; l.z *= R / r; } l.y = y; vec3 w = add3(cp, qrot(cRot[k], l)); b[PB_X] = w.x; b[PB_Y] = w.y; b[PB_Z] = w.z; b[PB_VX] *= 0.2f; b[PB_VY] *= 0.2f; b[PB_VZ] *= 0.2f; piecePublish(i);
    } else for (int k = 0; k < nCol; k++) {
      const float *c = CO[k]; if (c[0] != 6 || c[25] < 0.5f) continue; const float *M = VGM[(int)c[1]];
      vec3 l = qrotInv(cRot[k], sub3(pX(i), v3(cPos[k][0], cPos[k][1], cPos[k][2]))); if (l.y < M[4] + 0.002f || l.y > M[5] - 0.004f) continue; float R = hollow((int)c[1], l.y) - 0.002f; if (l.x * l.x + l.z * l.z < R * R) { PIN[i] = (uint8_t)(k + 1); break; }
    }
  }
}

static void foodRefresh(float dt) {
  foodKeep(dt);
  nFCC = 0; int fl = PR[PR_FLOOR] > 0.5f;
  for (int i = 0; i < nPc; i++) {
    float *b = FD[i]; if (b[PB_ON] < 0.5f) continue;
    vec3 x = pX(i); const float *q = b + PB_QX; int np = (int)b[PB_NPOINT], si = asleep(i);
    float R = cRad[MAXCOL + i], sp = f_sqrt(b[PB_VX] * b[PB_VX] + b[PB_VY] * b[PB_VY] + b[PB_VZ] * b[PB_VZ]) + R * f_sqrt(b[PB_WX] * b[PB_WX] + b[PB_WY] * b[PB_WY] + b[PB_WZ] * b[PB_WZ]);
    float skin = 0.0012f + sp * dt * 1.5f, al = softness(i);
    vec3 rp[MAXPOINT], wp[MAXPOINT];
    for (int k = 0; k < np; k++) { rp[k] = m3(PFM[i], v3(PPT[i][k][0], PPT[i][k][1], PPT[i][k][2])); wp[k] = add3(x, qrot(q, rp[k])); }
    if (si) for (int k = 0; k < nCol; k++) {      // something that moves comes close: wake up
      const float *c = CO[k]; float v2 = sqr(cVel[k][0]) + sqr(cVel[k][1]) + sqr(cVel[k][2]) + 0.01f * (sqr(cAng[k][0]) + sqr(cAng[k][1]) + sqr(cAng[k][2])); if (c[25] < 0.5f || v2 < 1e-5f) continue;
      vec3 rel = sub3(x, v3(cPos[k][0], cPos[k][1], cPos[k][2])); float S = cRad[k] + R + 0.01f; if (d3(rel, rel) < S * S) { b[PB_REST] = 0; si = 0; }
    }
    if (!si && fl && x.y < R + skin) for (int k = 0; k < np; k++) if (wp[k].y < skin) addCon(i, -1, rp[k], v3(0, 1, 0), 0, b[PB_MU] * PR[PR_FLOORFRIC] * 2.0f, al);
    if (!si) for (int k = 0; k < nCol; k++) {
      const float *c = CO[k]; if (c[25] < 0.5f || c[28] > 0.5f || (PIN[i] && k + 1 == (int)BLD[9])) continue;      // what is in the jar is kept in by foodKeep, not by the lid
      vec3 cp = v3(cPos[k][0], cPos[k][1], cPos[k][2]), rel = sub3(x, cp); float sk = skin + len3(v3(cVel[k][0], cVel[k][1], cVel[k][2])) * dt * 1.5f, Rk = cRad[k] + R + sk;
      if (d3(rel, rel) > Rk * Rk) continue;
      int thin = c[0] > 5.5f; vec3 n0; if (thin) shapeDist(c, qrotInv(cRot[k], rel), &n0);
      for (int j = 0; j < np; j++) {
        vec3 l = qrotInv(cRot[k], sub3(wp[j], cp)), n; float d = shapeDist(c, l, &n);
        // through a thin wall: the centre of the piece tells which side it belongs to
        if (thin && d < 0) { vec3 m, lc = qrotInv(cRot[k], rel); float e = shapeDist(c, mul3(add3(l, lc), 0.5f), &m); if (e > 0 && d3(m, n) < 0) { n = m; d = -0.002f; } }
        if (d < sk) addCon(i, -2 - k, rp[j], n, d3(n, l) - d, b[PB_MU] * f_min(c[19], 1.5f), al);
      }
      if (!thin && cRad[k] < R * 1.3f) {      // a mallet is smaller than the gaps between a melon's points: test its own nearest point too
        vec3 l = qrotInv(cRot[k], rel), n; float d = shapeDist(c, l, &n); vec3 v = sub3(l, mul3(n, d)), m = qrotInv(q, sub3(add3(cp, qrot(cRot[k], v)), x)); float e = pieceDist(i, m, &n);
        if (d > 0 && e < sk && e > -0.5f * R) { vec3 nc = mul3(qrotInv(cRot[k], qrot(q, n)), -1); addCon(i, -2 - k, sub3(m, mul3(n, e)), nc, d3(nc, v), b[PB_MU] * f_min(c[19], 1.5f), al); }
      }
      if (thin && R > 0.018f) {      // the rim against the flat sides of something large
        const float *M = VGM[(int)c[1]]; float rr = VGI[(int)c[1]][63], ca = 1, sa = 0;
        for (int j = 0; j < 24; j++) {
          vec3 v = v3(rr * ca, M[5], rr * sa); float cn = ca * 0.9659258f - sa * 0.2588190f; sa = ca * 0.2588190f + sa * 0.9659258f; ca = cn; vec3 w = sub3(add3(cp, qrot(cRot[k], v)), x); if (d3(w, w) > (R + skin) * (R + skin)) continue;
          vec3 l = qrotInv(q, w), n; float d = pieceDist(i, l, &n); if (d < skin && d > -0.012f) { vec3 nc = mul3(qrotInv(cRot[k], qrot(q, n)), -1); addCon(i, -2 - k, sub3(l, mul3(n, d)), nc, d3(nc, v), b[PB_MU] * f_min(c[19], 1.5f), al); }
        }
      }
    }
    for (int j = i + 1; j < nPc; j++) {
      float *e = FD[j]; if (e[PB_ON] < 0.5f || (si && asleep(j))) continue;
      vec3 y = pX(j), rel = sub3(y, x); float Rj = cRad[MAXCOL + j], S = R + Rj + 0.002f + (sp + f_sqrt(e[PB_VX] * e[PB_VX] + e[PB_VY] * e[PB_VY] + e[PB_VZ] * e[PB_VZ])) * dt * 1.5f; if (d3(rel, rel) > S * S) continue;
      float mu = f_sqrt(b[PB_MU] * e[PB_MU]), as = al + softness(j); const float *qj = e + PB_QX; float sk = skin + 0.001f;
      for (int k = 0; k < np; k++) {
        vec3 r = sub3(wp[k], y); if (d3(r, r) > (Rj + sk) * (Rj + sk)) continue;
        vec3 l = qrotInv(qj, r), n; float d = pieceDist(j, l, &n); if (d < sk) { part(qj, mul3(rel, -1), l, &n, d); addCon(i, j, rp[k], n, d3(n, l) - d, mu, as); }
      }
      for (int k = 0, m = (int)e[PB_NPOINT]; k < m; k++) {
        vec3 rj = m3(PFM[j], v3(PPT[j][k][0], PPT[j][k][1], PPT[j][k][2])), r = sub3(add3(y, qrot(qj, rj)), x); if (d3(r, r) > (R + sk) * (R + sk)) continue;
        vec3 l = qrotInv(q, r), n; float d = pieceDist(i, l, &n); if (d < sk) { part(q, rel, l, &n, d); addCon(j, i, rj, n, d3(n, l) - d, mu, as); }
      }
    }
  }
}

INLINE void stress(int i, vec3 r, vec3 f) {      // r and f in world space; summed in the piece's frame
  const float *q = FD[i] + PB_QX; vec3 a = qrotInv(q, r), b = qrotInv(q, f); float *S = PSN[i];
  S[0] += a.x * b.x; S[1] += a.y * b.y; S[2] += a.z * b.z; S[3] += 0.5f * (a.x * b.y + a.y * b.x); S[4] += 0.5f * (a.x * b.z + a.z * b.x); S[5] += 0.5f * (a.y * b.z + a.z * b.y);
}
INLINE void nudge(int i, vec3 r, vec3 p) { float *b = FD[i]; float m = PIM[i]; b[PB_X] += p.x * m; b[PB_Y] += p.y * m; b[PB_Z] += p.z * m; turn3(b + PB_QX, iinv(i, x3(r, p))); }
INLINE float reach3(int i, vec3 r, vec3 n) { vec3 c = x3(r, n); return PIM[i] + d3(c, iinv(i, c)); }

INLINE float pace(const float *b) { return f_sqrt(b[PB_VX] * b[PB_VX] + b[PB_VY] * b[PB_VY] + b[PB_VZ] * b[PB_VZ]) + b[PB_R] * f_sqrt(b[PB_WX] * b[PB_WX] + b[PB_WY] * b[PB_WY] + b[PB_WZ] * b[PB_WZ]); }
static void foodSolve(float h) {
  float ih2 = 1.0f / (h * h);
  for (int i = 0; i < nPc; i++) { PVP[i] = FD[i][PB_ON] > 0.5f ? pace(FD[i]) : 0; PVC[i] = 1e9f; }
  for (int it = 0; it < 2; it++) for (int k = 0; k < nFCC; k++) {
    FCon *c = FCC + k; int a = c->a, b = c->b; float *A = FD[a]; if (it == 0) c->ln = 0;
    vec3 ra = qrot(A + PB_QX, c->ra), xa = add3(pX(a), ra), n = c->n, org = v3(0, 0, 0); const float *qb = 0; int kc = -1;
    if (b >= 0) { org = pX(b); qb = FD[b] + PB_QX; } else if (b < -1) { kc = -2 - b; org = v3(cPos[kc][0], cPos[kc][1], cPos[kc][2]); qb = cRot[kc]; }
    if (qb) n = qrot(qb, n);
    vec3 rb = sub3(xa, org); float C = d3(n, rb) - c->off;
    if (C >= 0) continue;
    int sa = asleep(a), sb = b >= 0 ? asleep(b) : 1;
    float wa = sa ? 0 : reach3(a, ra, n), wb = b >= 0 && !sb ? reach3(b, rb, n) : 0, al = c->al * ih2; if (wa + wb == 0) continue;
    if (b >= 0 && C < -0.002f) { float m = f_max(f_max(PVP[a], PVP[b]), 0.03f); PVC[a] = PVC[a] > 1e8f ? m : f_max(PVC[a], m); PVC[b] = PVC[b] > 1e8f ? m : f_max(PVC[b], m); }
    if (C < -0.006f) C = -0.006f;          // deep overlap is let out over several steps
    float dl = (-C - al * c->ln) / (wa + wb + al); if (c->ln + dl < 0) dl = -c->ln; if (dl == 0) continue;
    c->ln += dl; vec3 p = mul3(n, dl), pv = v3(0, 0, 0);
    // friction acts on how far the contact has slid in this substep
    vec3 da = sub3(xa, add3(PPX[a], qrot(PPQ[a], c->ra))), db = pv;
    if (b >= 0) { vec3 lb = qrotInv(qb, rb); db = sub3(xa, add3(PPX[b], qrot(PPQ[b], lb))); }
    else if (kc >= 0) { vec3 s = x3(v3(cAng[kc][0], cAng[kc][1], cAng[kc][2]), rb); db = v3((s.x + cVel[kc][0]) * h, (s.y + cVel[kc][1]) * h, (s.z + cVel[kc][2]) * h); }
    vec3 t = sub3(da, db); t = sub3(t, mul3(n, d3(t, n))); float tl = len3(t);
    if (tl > 1e-9f) {
      vec3 u = mul3(t, 1.0f / tl); float wt = (sa ? 0 : reach3(a, ra, u)) + (b >= 0 && !sb ? reach3(b, rb, u) : 0), f = f_min(tl / wt, c->mu * c->ln); p = sub3(p, mul3(u, f * 0.7f));
    }
    if (!sa) nudge(a, ra, p); if (b >= 0 && !sb) nudge(b, rb, mul3(p, -1));
    if (b < 0 || C > -0.002f) { vec3 f = mul3(p, ih2); stress(a, ra, f); if (b >= 0) stress(b, rb, mul3(f, -1)); }      // parting after an overlap is no load on the food
    if (kc >= 0 && CO[kc][20] > 0.5f) { cImp[kc][0] -= p.x; cImp[kc][1] -= p.y; cImp[kc][2] -= p.z; }
    else if (kc >= 0) { HIT[kc][0] -= p.x / h; HIT[kc][1] -= p.y / h; HIT[kc][2] -= p.z / h; }
    if (sa && b >= 0 && !sb) { vec3 v = v3(FD[b][PB_VX], FD[b][PB_VY], FD[b][PB_VZ]); if (d3(v, v) > 0.0025f) A[PB_REST] = 0; }
    if (b >= 0 && sb && !sa) { vec3 v = v3(A[PB_VX], A[PB_VY], A[PB_VZ]); if (d3(v, v) > 0.0025f) FD[b][PB_REST] = 0; }
  }
  if (fgP >= 0 && fgP < nPc && FD[fgP][PB_ON] > 0.5f) {
    vec3 r = qrot(FD[fgP] + PB_QX, fgL), d = sub3(fgT, add3(pX(fgP), r)); float l = len3(d);
    if (l > 1e-6f) { vec3 u = mul3(d, 1.0f / l); float w = reach3(fgP, r, u), s = f_min(l / (w + 1.0f / (fgK * FD[fgP][PB_MASS]) * ih2), FD[fgP][PB_MASS] * 90.0f * h * h); nudge(fgP, r, mul3(u, s)); }
  }
}

// Mean stress drives the shape: elastic up to the yield strain, then for good. Too much of it breaks the piece.
static void foodSoften(int i, float h) {
  float *b = FD[i], *S = PSG[i], *N_ = PSN[i], iv = 1.0f / (b[PB_VOL] + 1e-9f), k = f_min(h / 0.0025f, 1.0f), E = f_max(b[PB_E], 500.0f), s2 = 0;
  for (int a = 0; a < 6; a++) { S[a] += (N_[a] * iv - S[a]) * k; s2 += S[a] * S[a] * (a > 2 ? 2 : 1); }
  float s = f_sqrt(s2); if (s > b[PB_STRESS]) b[PB_STRESS] = s;
  if (b[PB_STRENGTH] > 0 && s > b[PB_STRENGTH] && b[PB_COOL] <= 0) {
    // the direction it is squeezed along: a few power iterations
    vec3 v = v3(0.3f, 0.9f, 0.2f); for (int q = 0; q < 6; q++) { vec3 w = v3(S[0] * v.x + S[3] * v.y + S[4] * v.z, S[3] * v.x + S[1] * v.y + S[5] * v.z, S[4] * v.x + S[5] * v.y + S[2] * v.z); float l = len3(w); if (l < 1e-9f) break; v = mul3(w, 1.0f / l); }
    foodEvent(0, i, v3(0, 0, 0), v, s / b[PB_STRENGTH]); b[PB_COOL] = 0.05f;
  }
  if (b[PB_E] > 4e6f && b[PB_YIELD] <= 0) return;
  float L = b[PB_R], w0 = f_min(3.1f * f_sqrt(E * b[PB_VOL] / (b[PB_MASS] + 1e-6f)) / (2 * L), 0.35f / h), tr = S[0] + S[1] + S[2], moved = 0, dev = 0;
  for (int a = 0; a < 6; a++) {
    float goal = (1.45f * S[a] - (a < 3 ? 0.45f * tr : 0)) / E; goal = f_clamp(goal, -0.6f, 0.6f);
    PED[i][a] += h * (w0 * w0 * (goal - PEL[i][a]) - 2 * 0.12f * w0 * PED[i][a]); PEL[i][a] += h * PED[i][a]; dev += PEL[i][a] * PEL[i][a] * (a > 2 ? 2 : 1); moved += f_abs(PEL[i][a]);
  }
  dev = f_sqrt(dev); float y = b[PB_YIELD];
  if (y > 0 && dev > y) { float f = (1 - y / dev) * f_min(h * 90.0f, 0.5f); for (int a = 0; a < 6; a++) { float d = PEL[i][a] * f; PEL[i][a] -= d; PPS[i][a] += d; }
    // what gives way in one direction swells out in the others
    float v = (1 + PPS[i][0]) * (1 + PPS[i][1]) * (1 + PPS[i][2]); if (v > 0.01f && v < 0.94f) { float g = f_min((0.94f - v) * 0.4f, 0.02f); for (int a = 0; a < 3; a++) if (PPS[i][a] > -0.06f) PPS[i][a] += g; } }
  if (moved > 1e-5f || PFM[i][0] == 0) pieceShape(i);
}

// The mallet falls under the hand's push and its own weight, and every contact slows it: what it hits takes up its energy.
static void malletMove(float h) {
  if (ML[0] < 0.5f) return; int k = (int)ML[1]; ML[2] = f_max(ML[2] - ML[3] * h, -ML[4]); ML[7] += ML[2] * h; if (ML[7] < ML[6]) { ML[7] = ML[6]; ML[2] = 0; ML[3] = 9.81f; }
  cPos[k][1] = ML[7]; cVel[k][0] = cVel[k][2] = 0; cVel[k][1] = ML[2]; mlHit = HIT[k][1];
}
static void malletHit(void) { if (ML[0] < 0.5f) return; float j = HIT[(int)ML[1]][1] - mlHit; if (j > 0) { ML[2] = f_min(ML[2] + j / ML[5], 0.4f); if (j > 0.002f) ML[3] = 9.81f; } }

static void foodVelocities(float h) {
  float ih = 1.0f / h;
  for (int i = 0; i < nPc; i++) {
    float *b = FD[i]; if (b[PB_ON] < 0.5f) continue;
    if (asleep(i)) continue; foodSoften(i, h);
    vec3 x = pX(i), v = mul3(sub3(x, PPX[i]), ih); const float *q1 = b + PB_QX, *q0 = PPQ[i];
    float s = q1[0] * q0[0] + q1[1] * q0[1] + q1[2] * q0[2] + q1[3] * q0[3] < 0 ? -2 * ih : 2 * ih, X = -q0[0], Y = -q0[1], Z = -q0[2], W = q0[3];
    vec3 w = v3(s * (q1[3] * X + q1[0] * W + q1[1] * Z - q1[2] * Y), s * (q1[3] * Y - q1[0] * Z + q1[1] * W + q1[2] * X), s * (q1[3] * Z + q1[0] * Y - q1[1] * X + q1[2] * W));
    b[PB_VX + 0] = v.x; b[PB_VY] = v.y; b[PB_VZ] = v.z; b[PB_WX] = w.x; b[PB_WY] = w.y; b[PB_WZ] = w.z;
  }
  // bounce, and the patch of contact that slows rolling
  for (int k = 0; k < nFCC; k++) {
    FCon *c = FCC + k; if (c->ln <= 0) { c->vn = 0; continue; }
    int a = c->a, b = c->b; float *A = FD[a]; if (asleep(a)) continue; vec3 n = c->n; if (b >= 0) n = qrot(FD[b] + PB_QX, n); else if (b < -1) n = qrot(cRot[-2 - b], n);
    float roll = 1.0f - f_min(c->ln * PIM[a] * ih * 0.05f / (FD[a][PB_R] + 0.004f) * 0.5f, 0.02f); A[PB_WX] *= roll; A[PB_WY] *= roll; A[PB_WZ] *= roll;
    vec3 ra = qrot(A + PB_QX, c->ra), va = add3(v3(A[PB_VX], A[PB_VY], A[PB_VZ]), x3(v3(A[PB_WX], A[PB_WY], A[PB_WZ]), ra)), vb = v3(0, 0, 0), rb = vb;
    if (b >= 0) { float *B = FD[b]; rb = sub3(add3(pX(a), ra), pX(b)); vb = add3(v3(B[PB_VX], B[PB_VY], B[PB_VZ]), x3(v3(B[PB_WX], B[PB_WY], B[PB_WZ]), rb)); }
    else if (b < -1) { int q = -2 - b; vb = v3(cVel[q][0], cVel[q][1], cVel[q][2]); }
    float vn = d3(sub3(va, vb), n), out = c->vn < -0.3f ? -c->vn * A[PB_BOUNCE] : 0;
    if (vn > out + 0.02f || vn < out) {      // neither thrown out by overlap nor left without its bounce
      float dv = (vn > out + 0.02f && out == 0) ? f_max(out + 0.02f - vn, -0.5f * vn) : vn < out && out > 0 ? out - vn : 0; if (dv == 0) continue;
      float wa = reach3(a, ra, n), wb = b >= 0 && !asleep(b) ? reach3(b, rb, n) : 0, j = dv / (wa + wb); vec3 p = mul3(n, j), dw = iinv(a, x3(ra, p));
      A[PB_VX] += p.x * PIM[a]; A[PB_VY] += p.y * PIM[a]; A[PB_VZ] += p.z * PIM[a]; A[PB_WX] += dw.x; A[PB_WY] += dw.y; A[PB_WZ] += dw.z;
      if (wb > 0) { float *B = FD[b]; dw = iinv(b, x3(rb, p)); B[PB_VX] -= p.x * PIM[b]; B[PB_VY] -= p.y * PIM[b]; B[PB_VZ] -= p.z * PIM[b]; B[PB_WX] -= dw.x; B[PB_WY] -= dw.y; B[PB_WZ] -= dw.z; }
    }
  }
  // coming apart must not make two pieces faster than they were
  for (int i = 0; i < nPc; i++) if (PVC[i] < 1e8f && FD[i][PB_ON] > 0.5f && !asleep(i)) { float *b = FD[i], v = pace(b); if (v > PVC[i]) { float s = PVC[i] / v; for (int a = 0; a < 3; a++) { b[PB_VX + a] *= s; b[PB_WX + a] *= s; } } }
  // approach speed for the bounce of the next substep
  for (int k = 0; k < nFCC; k++) {
    FCon *c = FCC + k; int a = c->a, b = c->b; float *A = FD[a]; vec3 n = c->n, vb = v3(0, 0, 0); if (c->ln > 0) { c->vn = 0; continue; }
    if (b >= 0) { n = qrot(FD[b] + PB_QX, n); vb = v3(FD[b][PB_VX], FD[b][PB_VY], FD[b][PB_VZ]); } else if (b < -1) n = qrot(cRot[-2 - b], n);
    vec3 ra = qrot(A + PB_QX, c->ra); c->vn = d3(sub3(add3(v3(A[PB_VX], A[PB_VY], A[PB_VZ]), x3(v3(A[PB_WX], A[PB_WY], A[PB_WZ]), ra)), vb), n);
  }
  for (int i = 0; i < nPc; i++) {
    float *b = FD[i]; if (b[PB_ON] < 0.5f || asleep(i)) continue;
    float e = b[PB_VX] * b[PB_VX] + b[PB_VY] * b[PB_VY] + b[PB_VZ] * b[PB_VZ] + b[PB_R] * b[PB_R] * (b[PB_WX] * b[PB_WX] + b[PB_WY] * b[PB_WY] + b[PB_WZ] * b[PB_WZ]);
    if (e < 0.0004f && i != fgP && PLQ[i][6] == 0) b[PB_REST] += h; else b[PB_REST] = 0;
    piecePublish(i);
  }
}

// The blades: chop what they touch and fling it round.
static void foodBlades(float h) {
  if (BLD[0] < 0.5f) return; int k = (int)BLD[1]; if (k < 0 || k >= nCol) return;
  float R = BLD[3], H = BLD[6], om = BLD[4];
  for (int i = 0; i < nPc; i++) {
    float *b = FD[i]; if (b[PB_ON] < 0.5f) continue; vec3 l = qrotInv(cRot[k], sub3(pX(i), v3(cPos[k][0], cPos[k][1], cPos[k][2]))); float rp = cRad[MAXCOL + i]; vec3 v0 = v3(b[PB_VX], b[PB_VY], b[PB_VZ]);
    float r = f_sqrt(l.x * l.x + l.z * l.z);
    if (r < 0.075f && l.y > 0 && l.y < 0.24f) {
      // the liquid turns over: out at the blades, up along the wall, in at the top and down the middle. That is what feeds a blender
      float g = f_min(f_abs(om) / 300.0f, 1), top = PLQ[i][6] > 0 ? f_max(PLQ[i][0] - cPos[k][1], BLD[2] + 0.03f) : l.y, up = f_clamp((l.y - BLD[2]) / (top - BLD[2]), 0, 1.2f), x = r / 0.055f, ir = 1.0f / (r + 0.004f);
      float in = up > 0.3f ? -0.75f : 0.35f, y = x < 0.55f ? -1.2f : up < 0.45f ? 0.55f : -0.35f, spin = om < 0 ? -16.0f : 16.0f, f = f_min(h * (30.0f + 50.0f * f_min(up, 1)), 0.6f) * g;
      vec3 v = qrot(cRot[k], v3(in * l.x * ir - l.z * spin, y, in * l.z * ir + l.x * spin));
      b[PB_VX] += (v.x - b[PB_VX]) * f; b[PB_VY] += (v.y - b[PB_VY]) * f; b[PB_VZ] += (v.z - b[PB_VZ]) * f; b[PB_REST] = 0;
    }
#define MOVED b[PB_X] += (b[PB_VX] - v0.x) * h; b[PB_Y] += (b[PB_VY] - v0.y) * h; b[PB_Z] += (b[PB_VZ] - v0.z) * h;      /* speeds are read back from positions */
    if (r > R + rp || f_abs(l.y - BLD[2]) > H + rp) { MOVED continue; }
    // nearest point of the blades' disc, tested against the piece itself
    float s = r > 1e-5f ? f_min(R * 0.95f, r) / r : 0; vec3 t = v3(l.x * s, f_clamp(l.y, BLD[2] - H, BLD[2] + H), l.z * s), w = add3(v3(cPos[k][0], cPos[k][1], cPos[k][2]), qrot(cRot[k], t)), p = qrotInv(b + PB_QX, sub3(w, pX(i))), n;
    if (pieceDist(i, p, &n) > 0.001f) { MOVED continue; }
    vec3 tip = qrot(cRot[k], v3(-t.z * om, 0, t.x * om)); float sp = len3(tip), cap = 3.2f; if (sp > cap) tip = mul3(tip, cap / sp);
    float f = f_min(h * 60.0f, 1); b[PB_VX] += (tip.x - b[PB_VX]) * f; b[PB_VZ] += (tip.z - b[PB_VZ]) * f; b[PB_VY] += (tip.y + 0.8f - b[PB_VY]) * f * 0.4f; b[PB_REST] = 0; MOVED
    if (b[PB_COOL] <= 0) { foodEvent(1, i, p, qrotInv(b + PB_QX, sp > 1e-6f ? mul3(tip, 1.0f / f_min(sp, cap)) : v3(1, 0, 0)), 1); b[PB_COOL] = 0.045f; }
  }
}
