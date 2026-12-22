"""Clothing, voxel interior and helpers for the body bake."""
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree
from fit import surface, normals

VOX = 0.005
smooth = lambda x: x * x * (3 - 2 * x)


def weld(V, F, cell=2e-5):
    q = np.round(V / cell).astype(np.int64); _, first, inv = np.unique(q, axis=0, return_index=True, return_inverse=True); F = inv.ravel()[F]
    F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]; return V[first], F


def neighbours(F, n):
    from scipy.sparse import coo_matrix
    E = np.r_[F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]; E = np.r_[E, E[:, ::-1]]; A = coo_matrix((np.ones(len(E)), (E[:, 0], E[:, 1])), shape=(n, n)).tocsr(); A.data[:] = 1
    d = np.asarray(A.sum(1)).ravel(); A = A.multiply(1 / np.maximum(d, 1)[:, None]).tocsr(); return A


def clothe(v, F, joint, arm, female):
    """Signed distance to the hem in metres (positive inside the garment) and the fitted, slightly padded surface.
    arm: how much of each vertex belongs to the arms."""
    hip, knee, sh = joint('upperleg01.L'), joint('lowerleg01.L'), joint('upperarm01.L'); x, y, z = np.abs(v[:, 0]), v[:, 1], v[:, 2]; k = hip[1] / 0.97
    leg = knee - hip; L = np.linalg.norm(leg); down = ((x - hip[0]) * leg[0] + (y - hip[1]) * leg[1]) / L
    d = np.minimum(hip[1] + 0.088 * k - y, L * 0.42 - down)                      # shorts, cut square to the leg
    if female:                                                                    # and a tank top with a high round neck that reaches the shorts
        neck = np.hypot(x, np.minimum(y - sh[1] - 0.066, 0)) - 0.074; e = joint('lowerarm01.L') - sh; q = np.c_[x, y, z] - sh; t = np.clip(q @ e / (e @ e), 0, 1); hole = np.linalg.norm(q - t[:, None] * e, axis=1) - (0.056 - 0.011 * t)
        side = sh[0] - 0.008 + np.clip(sh[1] - 0.05 - y, 0, 0.1) * 1.2 - x + np.clip(sh[1] - 0.12 - y, 0, 1); d = np.maximum(d, np.minimum.reduce([y - hip[1], neck, side, hole, sh[1] + 0.12 - y]))
    d = np.where(x > sh[0] + 0.05, np.minimum(d, (0.45 - arm) * 0.09), d); A = neighbours(F, len(v)); u = v.copy(); w = np.clip(d / 0.015 + 0.8, 0, 1)[:, None]
    for _ in range(40): u = u + (A @ u - u) * 0.6 * w
    # smoothing shrinks: give the girth back, but not the small shapes the fabric spans
    N = normals(u, F); lift = np.einsum('ij,ij->i', v - u, N)
    for _ in range(9): lift = A @ lift
    if female:      # the top is a firm knit that spans the chest: average over real distance, not over the uneven mesh
        i = np.flatnonzero((d > -0.01) & (y > hip[1] + 0.10) & (arm < 0.4)); u = u + N * lift[:, None]; lift = np.zeros(len(v)); g = np.clip(d[i] / 0.02 + 0.4, 0, 1)[:, None]
        for sigma in (0.024, 0.024, 0.02):
            S, SN = surface(u, F, 0.006); N = normals(u, F); t = cKDTree(S); near = t.query_ball_point(u[i], 2.4 * sigma); q = u[i].copy()
            for k, (j, js) in enumerate(zip(i, near)):
                js = np.array(js); f = SN[js] @ N[j]; wt = np.exp(-((S[js] - u[j]) ** 2).sum(1) / (2 * sigma * sigma)) * np.clip(f * 1.5, 0, 1); q[k] = (S[js] * wt[:, None]).sum(0) / max(wt.sum(), 1e-9) if wt.sum() > 1e-6 else u[j]
            u[i] += (q - u[i]) * g
        N = normals(u, F); S, SN = surface(v, F, 0.006); t = cKDTree(u[i]); e = np.einsum('ij,ij->i', v[i] - u[i], N[i]); near = t.query_ball_point(u[i], 0.09); a = np.zeros(len(v)); np.add.at(a, F.ravel(), np.repeat(np.linalg.norm(np.cross(v[F[:, 1]] - v[F[:, 0]], v[F[:, 2]] - v[F[:, 0]]), axis=1), 3)); a = a[i]
        for k, js in enumerate(near): js = np.array(js); wt = a[js] * np.exp(-((u[i][js] - u[i[k]]) ** 2).sum(1) / (2 * 0.038 ** 2)) * np.clip(N[i][js] @ N[i[k]], 0, 1); lift[i[k]] = (e[js] * wt).sum() / wt.sum() * g[k, 0]
    u = u + N * ((lift + 0.0035 + 0.0012 * np.clip(d / 0.004 + 0.5, 0, 1)) * w[:, 0])[:, None]
    return np.clip(d, -0.06, 0.06), u


def wind(V, F, lo, dim, h):
    """Points inside a closed surface, by signed crossings along all three axes and a majority vote."""
    votes = np.zeros(dim, np.int8); T = (V[F] - lo) / h - 0.5
    for ax in range(3):
        a, b = [k for k in range(3) if k != ax]; A, B, C = T[:, 0], T[:, 1], T[:, 2]
        area = (B[:, a] - A[:, a]) * (C[:, b] - A[:, b]) - (B[:, b] - A[:, b]) * (C[:, a] - A[:, a])
        mn, mx = np.ceil(T[:, :, [a, b]].min(1)).astype(int), np.floor(T[:, :, [a, b]].max(1)).astype(int); mn = np.maximum(mn, 0); mx = np.minimum(mx, [dim[a] - 1, dim[b] - 1])
        s = mx - mn + 1; ok = (s > 0).all(1) & (np.abs(area) > 1e-12); i = np.flatnonzero(ok); n = s[i, 0] * s[i, 1]; k = np.repeat(i, n); off = np.arange(n.sum()) - np.repeat(np.cumsum(n) - n, n)
        # tiny offsets keep rays off shared edges
        gx, gy = mn[k, 0] + off % s[k, 0], mn[k, 1] + off // s[k, 0]; px, py = gx + 1.37e-4, gy + 2.11e-4
        u = ((px - A[k, a]) * (C[k, b] - A[k, b]) - (py - A[k, b]) * (C[k, a] - A[k, a])) / area[k]; w = ((B[k, a] - A[k, a]) * (py - A[k, b]) - (B[k, b] - A[k, b]) * (px - A[k, a])) / area[k]
        m = (u >= 0) & (w >= 0) & (u + w <= 1); k, gx, gy, u, w = k[m], gx[m], gy[m], u[m], w[m]
        z = A[k, ax] + u * (B[k, ax] - A[k, ax]) + w * (C[k, ax] - A[k, ax]); iz = np.clip(np.ceil(z), 0, dim[ax]).astype(int); g = np.zeros((dim[a], dim[b], dim[ax] + 1), np.int16); np.add.at(g, (gx, gy, iz), np.sign(area[k]).astype(np.int16))
        inside = np.cumsum(g, 2)[:, :, :-1] != 0; votes += np.moveaxis(inside, 2, ax).astype(np.int8)
    return votes >= 2


def signed(V, F, lo, dim, h, band):
    """Signed distance to a closed surface, positive inside, exact near it."""
    P, N = surface(V, F, 0.0016); P = np.r_[P, V]; N = np.r_[N, normals(V, F)]; t = cKDTree(P); ins = wind(V, F, lo, dim, h)
    near = ndimage.binary_dilation(ins, iterations=int(band / h) + 1) & ~ndimage.binary_erosion(ins, iterations=int(band / h) + 1); i = np.argwhere(near); q = lo + (i + 0.5) * h
    d, j = t.query(q, k=4, workers=2); pl = np.abs(np.einsum('nki,nki->nk', q[:, None] - P[j], N[j])).mean(1); r = np.where(d[:, 0] < 0.004, np.minimum(pl, d[:, 0]), d[:, 0])
    out = np.where(ins, band, -band).astype(np.float32); out[tuple(i.T)] = np.clip(r, 0, band) * np.where(ins[tuple(i.T)], 1, -1); return out


def sample(f, P, lo, h):
    return ndimage.map_coordinates(f, ((P - lo) / h - 0.5).T, order=1, mode='nearest')


def tuck(P, sdf, lo, h, least, rounds=6):
    """Moves points that come too close to the skin back inside."""
    g = [ndimage.gaussian_filter(np.gradient(sdf, h, axis=a), 0.8) for a in range(3)]; P = P.copy()
    for _ in range(rounds):
        d = sample(sdf, P, lo, h); m = d < least
        if not m.any(): break
        G = np.stack([sample(q, P[m], lo, h) for q in g], 1); G /= np.linalg.norm(G, axis=1, keepdims=True) + 1e-9; P[m] += G * (least - d[m])[:, None]
    return P


def closed(sdf, h):
    """The same field with the mouth filled in, for keeping jaw and skull where they belong."""
    ins = sdf > 0; full = ndimage.binary_fill_holes(ndimage.binary_closing(np.pad(ins, 6), iterations=3))[6:-6, 6:-6, 6:-6] | ins; cave = full & ~ins
    d = ndimage.distance_transform_edt(full) * h; near = ndimage.binary_dilation(cave, iterations=5); return np.where(near, np.maximum(d - h / 2, sdf), sdf)


def fill(V, F, lo, dim, h):
    """Everything a surface encloses, even when it has small gaps or folded parts."""
    P, _ = surface(V, F, h * 0.4); i = np.floor((P - lo) / h).astype(int); i = i[((i >= 0) & (i < dim)).all(1)]; g = np.zeros(dim, bool); g[tuple(i.T)] = True; g = np.pad(g, 5)
    c = ndimage.binary_fill_holes(ndimage.binary_closing(g, iterations=2)); return ndimage.binary_erosion(c, iterations=1)[5:-5, 5:-5, 5:-5]


def interior(A, order, klass, sdf, lo, dim):
    """order: names in id order (id = index + 2); klass: name -> 0 bone, 1 organ, 2 muscle."""
    occ = np.zeros((3,) + dim, np.float32); best = np.zeros(dim, np.float32); ids = np.zeros(dim, np.uint8); pr = {0: 1.6, 1: 1.25, 2: 1.0}
    for n, name in enumerate(order):
        if name not in A or klass.get(name) is None: continue
        V, F = A[name]; a = np.maximum(np.floor((V.min(0) - lo) / VOX).astype(int) - 1, 0); b = np.minimum(np.ceil((V.max(0) - lo) / VOX).astype(int) + 1, dim); s = tuple(b - a)
        if min(s) < 1: continue
        fine = lo + a * VOX, tuple(2 * k for k in s), VOX / 2; w = wind(V, F, *fine)
        if klass[name] == 1 and not name.startswith('airways'): full = fill(V, F, *fine); cave = full & ~w if name == 'heart' else None; w = w | full
        if name == 'small_intestine': w = ndimage.binary_dilation(w, iterations=2)          # loops lie close together
        w = w.astype(np.float32).reshape(s[0], 2, s[1], 2, s[2], 2).mean((1, 3, 5)); sl = tuple(slice(i, j) for i, j in zip(a, b)); k = klass[name]
        occ[k][sl] = np.maximum(occ[k][sl], w); sc = w * (3 if name.startswith('airways') else 1.1 if name.startswith('lung') else pr[k]); m = (sc > best[sl]) & (w > 0.24); best[sl] = np.where(m, sc, best[sl]); ids[sl] = np.where(m, n + 2, ids[sl])
        if name == 'heart': c = cave.astype(np.float32).reshape(s[0], 2, s[1], 2, s[2], 2).mean((1, 3, 5)) > 0.5; ids[sl] = np.where(c, 255, ids[sl])     # the blood in its chambers
    ids[(ids == 0) & (sdf > 0)] = 1; ids[sdf < -VOX] = 0
    occ = np.stack([ndimage.gaussian_filter(o, 0.45) for o in occ]); return occ, ids


def vessel_points(V, F, cell=0.008):
    from fit import parts
    P, _ = surface(V, F, 0.0012); k = np.floor(P / cell).astype(np.int64); _, inv, cnt = np.unique(k, axis=0, return_inverse=True, return_counts=True); inv = inv.ravel(); c = np.stack([np.bincount(inv, P[:, a]) / cnt for a in range(3)], 1)
    # the mean distance from the local axis is the radius
    out = []
    for i in np.flatnonzero(cnt >= 6):
        q = P[inv == i] - c[i]; a = np.linalg.svd(q, full_matrices=False)[2][0]; r = np.linalg.norm(q - np.outer(q @ a, a), axis=1).mean(); out.append([*c[i], min(r, 0.013)])
    return np.array(out)
