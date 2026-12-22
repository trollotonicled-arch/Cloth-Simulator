"""The anatomy set has the airway trees but no lung surfaces. The lungs are what is left of the chest: inside the ribs,
above the diaphragm, around the heart and the great vessels."""
import numpy as np
from scipy import ndimage
from fit import surface
from volume import wind, fill, neighbours

H = 0.0025


def nets(f):
    """Surface nets: one vertex per cell the surface f = 0.5 passes through."""
    s = f > 0.5; d = np.array(f.shape) - 1; c = [(i, j, k) for i in (0, 1) for j in (0, 1) for k in (0, 1)]
    at = lambda a, o: a[o[0]:o[0] + d[0], o[1]:o[1] + d[1], o[2]:o[2] + d[2]]
    n = sum(at(s, o).astype(int) for o in c); cell = np.argwhere((n > 0) & (n < 8)); idx = np.full(d, -1); idx[tuple(cell.T)] = np.arange(len(cell)); P = np.zeros((len(cell), 3)); W = np.zeros(len(cell))
    for a in c:
        for b in c:
            if sum(b) != sum(a) + 1 or any(x > y for x, y in zip(a, b)): continue
            u, v = f[tuple((cell + a).T)], f[tuple((cell + b).T)]; m = (u > 0.5) != (v > 0.5); t = (0.5 - u[m]) / (v[m] - u[m]); P[m] += cell[m] + a + (np.array(b) - a) * t[:, None]; W[m] += 1
    P /= W[:, None]; F = []
    for ax in range(3):
        u, v = [(1, 2), (2, 0), (0, 1)][ax]; e = np.zeros(3, int); e[ax] = 1; lo = s[tuple(slice(0, -1) if k == ax else slice(None) for k in range(3))]; hi = s[tuple(slice(1, None) if k == ax else slice(None) for k in range(3))]
        for way in (True, False):
            q = np.argwhere(lo & ~hi if way else ~lo & hi); q = q[(q[:, u] > 0) & (q[:, v] > 0) & (q[:, u] < d[u]) & (q[:, v] < d[v])]; du = np.zeros(3, int); du[u] = 1; dv = np.zeros(3, int); dv[v] = 1
            i = [idx[tuple((q - o).T)] for o in (du + dv, dv, 0 * du, du)]; i = i if way else i[::-1]; F += [np.stack([i[0], i[1], i[2]], 1), np.stack([i[0], i[2], i[3]], 1)]
    return P, np.concatenate(F)


def lungs(A):
    lo = np.array([-0.16, 1.05, -0.12]); dim = tuple(np.ceil((np.array([0.16, 1.48, 0.125]) - lo) / H).astype(int)); g = lambda n, f=wind: f(*A[n], lo, dim, H)
    # inner radius of the rib cage for every height and direction; the gaps between bones and cartilage are filled from around them
    c = np.array([0, 0.004]); R = np.full((dim[1], 120), 9.0)
    for n in ('ribs_l', 'ribs_r', 'intercostals_l', 'intercostals_r', 'sternum'):
        P, _ = surface(*A[n], 0.0015); q = P[:, [0, 2]] - c; y = ((P[:, 1] - lo[1]) / H).astype(int); t = ((np.arctan2(q[:, 1], q[:, 0]) / (2 * np.pi) % 1) * 120).astype(int) % 120; ok = (y >= 0) & (y < dim[1]); np.minimum.at(R, (y[ok], t[ok]), np.linalg.norm(q[ok], axis=1))
    known = (R < 1).astype(float); r = np.where(known > 0, R, 0); full, done = np.zeros_like(R), known.copy(); full[:] = r
    for sy, st in ((2, 2), (4, 5), (8, 10), (16, 20)):
        k = ndimage.gaussian_filter(known, (sy, st), mode=('nearest', 'wrap')); v = ndimage.gaussian_filter(r, (sy, st), mode=('nearest', 'wrap')) / np.maximum(k, 1e-9); m = (done == 0) & (k > 0.02); full[m] = v[m]; done[m] = 1
    full = ndimage.gaussian_filter(full, (3, 2.5), mode=('nearest', 'wrap')) - 0.0045; yy = lo[1] + (np.arange(dim[1]) + 0.5) * H; full *= np.sqrt(np.clip(1 - np.clip((yy - 1.385) / 0.062, 0, 1) ** 2, 0, 1))[:, None]
    X, Z = np.meshgrid(lo[0] + (np.arange(dim[0]) + 0.5) * H - c[0], lo[2] + (np.arange(dim[2]) + 0.5) * H - c[1], indexing='ij'); rr = np.hypot(X, Z); tt = (np.arctan2(Z, X) / (2 * np.pi) % 1) * 120 - 0.5
    inside = np.stack([rr < ndimage.map_coordinates(full[y], tt[None], order=1, mode='grid-wrap') for y in range(dim[1])], 1)
    # floor: the top of the diaphragm in every column, carried sideways where it has none
    dia = fill(*A['diaphragm'], lo, dim, H); top = np.where(dia.any(1), dim[1] - 1 - np.argmax(dia[:, ::-1], 1), 0).astype(float); i = ndimage.distance_transform_edt(~dia.any(1), return_distances=False, return_indices=True); top = ndimage.gaussian_filter(top[tuple(i)], 2)
    inside &= np.arange(dim[1])[None, :, None] > top[:, None, :] + 2.5
    keep = np.zeros(dim, bool)
    for n in ('heart', 'aorta', 'esophagus', 'trachea', 'vena_cava_superior', 'vena_cava_inferior', 'spine_thoracic', 'thymus'): keep |= fill(*A[n], lo, dim, H)
    inside &= ~ndimage.binary_dilation(keep, iterations=3); x = lo[0] + (np.arange(dim[0]) + 0.5) * H; out = {}
    for s, side in (('l', 1), ('r', -1)):
        m = inside & (x * side > 0.010)[:, None, None]; m = ndimage.binary_opening(m, iterations=3); l, k = ndimage.label(m); m = l == 1 + np.argmax(np.bincount(l.ravel())[1:]); f = ndimage.gaussian_filter(np.pad(m, 2).astype(float), 1.6); P, F = nets(f); B = neighbours(F, len(P))
        for _ in range(6): P = P + (B @ P - P) * 0.5
        out['lung_' + s] = (lo + (P - 2 + 0.5) * H, F); print('  lung %s: %.2f litres' % (s, m.sum() * H ** 3 * 1e3))
    return out
