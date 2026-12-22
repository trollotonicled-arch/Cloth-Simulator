"""Carries the BodyParts3D anatomy (as repackaged by open-anatomy-3d, CC BY 4.0) into the two MakeHuman bodies.

First every limb segment is moved, turned and stretched onto its counterpart, then a smooth thin-plate warp pulls the
anatomy's own skin onto the target skin and takes everything inside along."""
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from people import turn, about


def parts(V, F):
    q = np.round(V * 2e4).astype(np.int64); u, inv = np.unique(q, axis=0, return_inverse=True); inv = inv.ravel(); E = inv[F]; n = len(u)
    k, l = connected_components(coo_matrix((np.ones(len(E) * 2), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 2]])), shape=(n, n)), directed=False)
    return [V[l[inv] == i] for i in range(k)]


def ends(P, toward):
    """The two ends of a long bone, the one nearer to `toward` first."""
    c = P.mean(0); a = np.linalg.svd(P - c, full_matrices=False)[2][0]; t = (P - c) @ a
    e = [P[t <= np.quantile(t, 0.08)].mean(0), P[t >= np.quantile(t, 0.92)].mean(0)]
    return e if np.linalg.norm(e[0] - toward) < np.linalg.norm(e[1] - toward) else e[::-1]


def near(C, p): return C[int(np.argmin([np.linalg.norm(c.mean(0) - p) for c in C]))]


HAND = {1: [(.2918, .8572, .0377), (.3104, .8272, .054), (.318, .809, .0649)], 2: [(.2939, .7838, .045), (.3025, .7593, .0613), (.3071, .747, .0775)], 3: [(.2716, .7796, .0513), (.2742, .7556, .0678), (.2775, .7385, .0854)],
        4: [(.2484, .7867, .0492), (.25, .7616, .0668), (.2505, .7468, .0863)], 5: [(.2285, .7997, .0483), (.2258, .7748, .0636), (.2231, .7607, .0762)]}
TOES = {1: [(.1042, .016, .1006), (.1155, .0119, .1236)], 2: [(.1244, .0165, .0955), (.1389, .0109, .1254)], 3: [(.1358, .0149, .088), (.1517, .0106, .116)], 4: [(.145, .0148, .0734), (.1606, .0109, .0983)], 5: [(.1551, .0122, .0606), (.1658, .0101, .0808)]}
ANCHOR = {'hip': (.0966, .8944, -.024), 'knee': (.0765, .4495, -.025), 'ankle': (.0877, .0658, -.0368), 'shoulder': (.1669, 1.3958, -.0212), 'elbow': (.2106, 1.1238, -.0315), 'wrist': (.2519, .8912, .0137)}


def face_marks(V, eye):
    m = np.abs(V[:, 0]) < 0.012; P = V[m]; up = P[:, 1] - eye[1]
    nose = P[(up < -0.01) & (up > -0.07)]; nose = nose[np.argmax(nose[:, 2])]
    chin = P[(up < -0.088) & (up > -0.135)]; chin = chin[np.argmax(chin[:, 2] - 0.6 * chin[:, 1])]
    return nose, chin


def source_marks(A):
    M = {}
    for s, x in (('L', 1), ('R', -1)):
        k = s.lower(); f = np.array([x, 1, 1])
        for n, p in ANCHOR.items(): M[f'{n}.{s}'] = np.array(p) * f
        C = parts(*A['hand_' + k])
        for i, bones in HAND.items():
            prev, pts = M['wrist.' + s], []
            for b in bones: e = ends(near(C, np.array(b) * f), prev); pts.append(e); prev = e[1]
            M[f'finger{i}.{s}'] = [pts[0][0], (pts[0][1] + pts[1][0]) / 2, (pts[1][1] + pts[2][0]) / 2, pts[2][1]]
        C = parts(*A['foot_' + k])
        for i, (a, b) in TOES.items(): M[f'toe{i}.{s}'] = [ends(near(C, np.array(a) * f), M['ankle.' + s])[0], ends(near(C, np.array(b) * f), M['ankle.' + s])[1]]
        heel = near(C, np.array([.0747, .0392, -.0369]) * f); M['heel.' + s] = heel[np.argmin(heel[:, 2])]
        M['eye.' + s] = np.array([.0325 * x, 1.6, .054])
    M['nose'], M['chin'] = face_marks(A['skin'][0], M['eye.L'])
    return M


def target_marks(q, J):
    M = {}
    for s in 'LR':
        for n, b in (('hip', 'upperleg01'), ('knee', 'lowerleg01'), ('ankle', 'foot'), ('shoulder', 'upperarm01'), ('elbow', 'lowerarm01'), ('wrist', 'wrist')): M[f'{n}.{s}'] = J(f'{b}.{s}____head')
        for i in range(1, 6):
            tip = J(f'finger{i}-3.{s}____tail'); h = [J(f'finger{i}-{k}.{s}____head') for k in (1, 2, 3)]; M[f'finger{i}.{s}'] = h + [h[2] + (tip - h[2]) * 0.86]
            last = 2 if i == 1 else 3; a, b = J(f'toe{i}-1.{s}____head'), J(f'toe{i}-{last}.{s}____tail'); M[f'toe{i}.{s}'] = [a, a + (b - a) * 0.9]
        M['eye.' + s] = J(f'eye.{s}____head')
        foot = q[(np.sign(q[:, 0]) == (1 if s == 'L' else -1)) & (q[:, 1] < 0.045)]; h = foot[np.argmin(foot[:, 2])].copy(); M['heel.' + s] = h + [0, 0, 0.009]
    M['nose'], M['chin'] = face_marks(q, M['eye.L'])
    return M


def frame(a, side):
    a = a / np.linalg.norm(a); s = side - a * (side @ a); s /= np.linalg.norm(s); return np.stack([a, s, np.cross(a, s)], 1)


def segments(Ms, Mt):
    """(source ends, target ends, radius, start rotation, extra twist at the far end)"""
    seg = []
    def add(a, b, c, d, r, R=None, twist=0.0): seg.append((a, b, c, d, r, turn(b - a, d - c) if R is None else R, twist))
    mid = lambda M, n: (M[n + '.L'] + M[n + '.R']) / 2
    lift = lambda M, n, up, back: mid(M, n) + [0, up, back]
    hs, ht = mid(Ms, 'hip'), mid(Mt, 'hip'); ss, st = mid(Ms, 'shoulder'), mid(Mt, 'shoulder'); es, et = mid(Ms, 'eye'), mid(Mt, 'eye')
    k = (st - ht)[1] / (ss - hs)[1]
    I = np.eye(3)
    add(hs + [0, .02, .0], ss + [0, .02, 0], ht + [0, .02 * k, 0], st + [0, .02 * k, 0], .125, I)
    ns, nt = ss + [0, .085, -.012], st + [0, .085 * k, .004]
    add(ss + [0, .03, 0], ns, st + [0, .03 * k, 0], nt, .055, I); add(es + [0, -.03, -.065], es + [0, .05, -.075], et + [0, -.03, -.065], et + [0, .05, -.075], .075, I)
    for s, x in (('L', 1), ('R', -1)):
        g = lambda M, n: M[f'{n}.{s}']
        add(g(Ms, 'shoulder'), g(Ms, 'elbow'), g(Mt, 'shoulder'), g(Mt, 'elbow'), .045)
        def palm(M):
            f = [g(M, f'finger{i}')[1 if i == 1 else 0] for i in range(1, 6)]; w = g(M, 'wrist'); return frame((f[1] + f[2] + f[3]) / 3 - w, f[1] - f[4])
        Ps, Pt = palm(Ms), palm(Mt); Rh = Pt @ Ps.T
        a, b, c, d = g(Ms, 'elbow'), g(Ms, 'wrist'), g(Mt, 'elbow'), g(Mt, 'wrist'); R0 = turn(b - a, d - c); ax = (d - c) / np.linalg.norm(d - c)
        side = R0 @ Ps[:, 1]; want = Pt[:, 1]; p = lambda v: v - ax * (v @ ax); u, v = p(side), p(want); tw = np.arctan2(np.cross(u, v) @ ax, u @ v)
        print('  forearm twist %.0f degrees' % np.degrees(tw)); add(a, b, c, d, .035, R0, tw)
        ms, mt = [(g(M, 'finger2')[0] + g(M, 'finger3')[0] + g(M, 'finger4')[0]) / 3 for M in (Ms, Mt)]
        add(b, ms, d, mt, .03, Rh)
        for i in range(1, 6):
            fs, ft = g(Ms, f'finger{i}'), g(Mt, f'finger{i}')
            for k in range(3): add(fs[k], fs[k + 1], ft[k], ft[k + 1], .008, turn(Rh @ (fs[k + 1] - fs[k]), ft[k + 1] - ft[k]) @ Rh)
        add(g(Ms, 'hip'), g(Ms, 'knee'), g(Mt, 'hip'), g(Mt, 'knee'), .075); add(g(Ms, 'knee'), g(Ms, 'ankle'), g(Mt, 'knee'), g(Mt, 'ankle'), .048)
        up = np.array([0, 1.0, 0]); foot = lambda M: frame(g(M, 'toe2')[0] - g(M, 'heel'), up); Rf = foot(Mt) @ foot(Ms).T
        add(g(Ms, 'heel') + [0, .01, .01], (g(Ms, 'toe2')[0] + g(Ms, 'toe4')[0]) / 2, g(Mt, 'heel') + [0, .01, .01], (g(Mt, 'toe2')[0] + g(Mt, 'toe4')[0]) / 2, .03, Rf)
        for i in range(1, 6): t, w = g(Ms, f'toe{i}'), g(Mt, f'toe{i}'); add(t[0], t[1], w[0], w[1], .009, turn(Rf @ (t[1] - t[0]), w[1] - w[0]) @ Rf)
    return seg


def prepose(P, seg):
    num = np.zeros_like(P); den = np.zeros(len(P)); D = []
    for a, b, c, d, r, R, tw in seg:
        ab = b - a; L2 = ab @ ab; t = (P - a) @ ab / L2; tc = np.clip(t, 0, 1); D.append(np.linalg.norm(P - (a + tc[:, None] * ab), axis=1) / r)
    D = np.array(D); best = D.min(0)
    for (a, b, c, d, r, R, tw), q in zip(seg, D):
        w = np.exp(-np.clip((q - best) * (q + best), 0, 60) * 1.6) * (q < best + 3)
        ab = b - a; L2 = ab @ ab; L = np.sqrt(L2); t = (P - a) @ ab / L2; cd = d - c; ax = cd / np.linalg.norm(cd)
        rad = (P - (a + t[:, None] * ab)) @ R.T
        if tw:
            ang = tw * np.clip(t, 0, 1); cs, sn = np.cos(ang)[:, None], np.sin(ang)[:, None]; rad = rad * cs + np.cross(ax, rad) * sn + ax * (rad @ ax)[:, None] * (1 - cs)
        over = np.where(t < 0, t, np.where(t > 1, t - 1, 0)) * L; tc = np.clip(t, 0, 1)
        q2 = c + tc[:, None] * cd + ax * over[:, None] + rad; num += q2 * w[:, None]; den += w
    return num / den[:, None]


class Warp:
    """Thin-plate displacement field in 3D with smoothing."""
    def __init__(s, X, D, lam):
        n = len(X); s.X = X; K = np.linalg.norm(X[:, None] - X[None], axis=2); P = np.c_[np.ones(n), X]
        A = np.zeros((n + 4, n + 4)); A[:n, :n] = -K + np.diag(np.broadcast_to(lam, n)); A[:n, n:] = P; A[n:, :n] = P.T
        A[n + 1:, n + 1:] -= 0; s.w = np.linalg.lstsq(A, np.r_[D, np.zeros((4, 3))], rcond=None)[0] if n < 300 else np.linalg.solve(A, np.r_[D, np.zeros((4, 3))])
    def __call__(s, P):
        out = np.empty_like(P); n = len(s.X)
        for i in range(0, len(P), 20000):
            q = P[i:i + 20000]; d = np.sqrt(np.maximum((q * q).sum(1)[:, None] + (s.X * s.X).sum(1) - 2 * q @ s.X.T, 0)); out[i:i + 20000] = q - d @ s.w[:n] + s.w[n] + q @ s.w[n + 1:]
        return out


def normals(V, F):
    q = np.round(V * 5e4).astype(np.int64); _, inv = np.unique(q, axis=0, return_inverse=True); inv = inv.ravel(); T = V[F]; n = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]); N = np.zeros((inv.max() + 1, 3))
    for k in range(3): np.add.at(N, inv[F[:, k]], n)
    N = N[inv]; return N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-20)


def thin(P, cell):
    """One point per grid cell."""
    return np.unique(np.floor(P / cell).astype(np.int64), axis=0, return_index=True)[1]


def surface(V, F, step, seed=0):
    T = V[F]; n = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]); ar = np.linalg.norm(n, axis=1) / 2; k = np.random.default_rng(seed).poisson(ar / step ** 2); i = np.repeat(np.arange(len(F)), k)
    r = np.random.default_rng(seed + 1).random((len(i), 2)); m = r.sum(1) > 1; r[m] = 1 - r[m]; P = T[i, 0] + (T[i, 1] - T[i, 0]) * r[:, :1] + (T[i, 2] - T[i, 0]) * r[:, 1:]
    return P, (n / (2 * ar[:, None] + 1e-20))[i]


def fit(A, q, F, J, female):
    """Returns a function that takes points of the anatomy set into the rest pose of the body q."""
    Ms, Mt = source_marks(A), target_marks(q, J); seg = segments(Ms, Mt); steps = [lambda P: prepose(P, seg)]
    def run(P):
        for f in steps: P = f(P)
        return P
    # exact landmarks next
    ks = [k for k in Ms if k in Mt]; X = np.array([p for k in ks for p in (Ms[k] if isinstance(Ms[k], list) else [Ms[k]])]); Y = np.array([p for k in ks for p in (Mt[k] if isinstance(Mt[k], list) else [Mt[k]])])
    X = run(X); print('  landmark error after posing %.1f mm' % (1e3 * np.linalg.norm(X - Y, axis=1).mean())); steps.append(Warp(X, Y - X, 0.004)); LX, LY = run(np.array([p for k in ks for p in (Ms[k] if isinstance(Ms[k], list) else [Ms[k]])])), Y
    SV, SF = A['skin']; TP, TN = surface(q, F, 0.0035); tree = cKDTree(TP)
    groin = (np.abs(SV[:, 0]) < 0.06) & (SV[:, 1] > 0.72) & (SV[:, 1] < 0.875) & (SV[:, 2] > -0.03)
    def bust(P): return female & (P[:, 1] > Mt['shoulder.L'][1] - 0.20) & (P[:, 1] < Mt['shoulder.L'][1] - 0.055) & (P[:, 2] > 0.055) & (np.abs(P[:, 0]) < 0.17)
    for it, (cell, lam, reach) in enumerate([(.05, .05, .06), (.04, .02, .05), (.032, .01, .035), (.026, .005, .025), (.022, .003, .02), (.02, .002, .015)]):
        V = run(SV); N = normals(V, SF); fine = (V[:, 1] > Mt['chin'][1] - .02) | (np.abs(V[:, 0]) > np.abs(Mt['wrist.L'][0]) - .01) | (V[:, 1] < .09)
        i = np.r_[thin(V, cell), np.flatnonzero(fine)[thin(V[fine], cell * .45)]]; i = np.unique(i[~groin[i]]); P, Q = V[i], N[i]
        d, j = tree.query(P, k=24, distance_upper_bound=reach); ok = np.isfinite(d); j = np.where(ok, j, 0); good = ok & (np.einsum('ni,nki->nk', Q, TN[j]) > 0.45); has = good.any(1); first = good.argmax(1)
        y = TP[j[np.arange(len(j)), first]]; has &= ~bust(P); P, Q, y = P[has], Q[has], y[has]
        D = y - P; D = Q * (D * Q).sum(1, keepdims=True) * 0.7 + D * 0.3
        X = np.r_[P, LX]; steps.append(Warp(X, np.r_[D, LY - LX], np.r_[np.full(len(P), lam), np.full(len(LX), lam * 0.6)])); LX = steps[-1](LX)
        d2 = tree.query(run(SV)[~groin])[0]; print('  pass %d: %d points, skin gap mean %.1f mm, 95%% %.1f mm' % (it, len(P), d2.mean() * 1e3, np.quantile(d2, .95) * 1e3))
    return run
