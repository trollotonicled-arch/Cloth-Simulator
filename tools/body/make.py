"""Bakes assets/body.bin and the body textures.

  python make.py <makehuman data folder> <ara3d-data assets folder> <decoded anatomy prefix> <work folder> <output folder>

Sources: MakeHuman base mesh, morphs, rig, hair, skins (CC0) and BodyParts3D anatomy via open-anatomy-3d (CC BY 4.0)."""
import gzip, json, os, pickle, struct, subprocess, sys, zlib
import numpy as np
from concurrent.futures import ProcessPoolExecutor
from PIL import Image, ImageFilter, ImageDraw
from scipy.spatial import cKDTree
import people as PP, fit, volume as vol
from lungs import lungs

MH, ARA, ANAT, WORK, OUT = sys.argv[1:6]
HERE = os.path.dirname(os.path.abspath(__file__)); B = PP.BONES.index; NB = len(PP.BONES)

# name: (class, id group for the simulation, triangle budget). Classes: 0 bone, 1 organ, 2 muscle, 3 vessel, 4 nerve
TABLE = {}
def both(n, *a): TABLE[n + '_l'] = a; TABLE[n + '_r'] = a
for n, t in (('skull', 7000), ('mandible', 1100), ('teeth', 2600), ('spine_cervical', 2600), ('spine_thoracic', 4600), ('spine_lumbar', 2800), ('sternum', 700), ('pelvis', 2600), ('rib_cartilage', 3600)): TABLE[n] = (0, t)
for n, t in (('ribs', 4200), ('clavicle', 300), ('scapula', 1000), ('humerus', 700), ('forearm', 400), ('hand', 1900), ('femur', 700), ('patella', 200), ('lower_leg', 600), ('foot', 2200)): both(n, 0, t)
for n, t in (('brain', 8000), ('cerebellum', 1200), ('brainstem', 500), ('spinal_cord', 300), ('heart', 4200), ('liver', 2600), ('stomach', 400), ('spleen', 400), ('pancreas', 700), ('gallbladder', 260), ('small_intestine', 2248), ('colon', 2028), ('bladder', 300),
             ('esophagus', 300), ('trachea', 500), ('bronchi', 700), ('larynx', 1500), ('pharynx', 900), ('thymus', 260), ('appendix', 160), ('diaphragm', 1500), ('tongue', 500), ('salivary_glands', 300)): TABLE[n] = (1, t)
for n, t in (('lung', 3000), ('kidney', 416), ('adrenal', 160)): both(n, 1, t)
both('airways', 1, 2600)
for n, t in (('abdominal_muscles', 4200), ('pelvic_floor', 600)): TABLE[n] = (2, t)
for n, t in (('back_muscles', 4200), ('calf', 1900), ('chest_muscles', 1500), ('deltoid', 1200), ('foot_muscles', 1600), ('forearm_muscles', 3400), ('gluteal', 1500), ('hamstrings', 1100), ('hand_muscles', 1300), ('iliopsoas', 500), ('adductors', 1000), ('intercostals', 2600), ('neck_muscles', 2200),
             ('quadriceps', 1700), ('rotator_cuff', 900), ('shin_muscles', 1500), ('shoulder_muscles', 2200), ('trapezius', 1500), ('upper_arm_muscles', 1300)): both(n, 2, t)
for n, t in (('aorta', 900), ('arteries_abdomen', 2600), ('arteries_thorax', 2600), ('arteries_head', 2600), ('arteries_pelvis', 1600), ('coronary_arteries', 1200), ('vena_cava_inferior', 300), ('vena_cava_superior', 300), ('pulmonary_vessels', 1200), ('veins_abdomen', 2200), ('veins_thorax', 2200), ('veins_pelvis', 1600)): TABLE[n] = (3, t)
for n, t in (('arteries_arm', 2400), ('arteries_leg', 3000), ('carotid', 300), ('veins_arm', 2400), ('veins_leg', 3000)): both(n, 3, t)
ORDER = sorted(TABLE, key=lambda n: (TABLE[n][0], n)); KLASS = {n: TABLE[n][0] for n in ORDER}
SOLID = {n: (0 if k == 0 else 2 if k == 2 else 1) for n, k in KLASS.items() if k in (0, 1, 2) or n in ('aorta', 'vena_cava_inferior', 'vena_cava_superior', 'pulmonary_vessels', 'carotid_l', 'carotid_r')}


_anatomy = None


def anatomy():
    global _anatomy
    if _anatomy is None:
        A = source(); A.update(airways_l=A.pop('lung_l'), airways_r=A.pop('lung_r')); A.update(lungs(A)); _anatomy = A
    return dict(_anatomy)


def bars(V, F):
    """The source shows the rib cartilage as pointed wedges. Each one becomes a rounded bar along the same line."""
    rng = np.random.default_rng(3); _, l = pieces(V, F); out, tri, base = [], [], 0; n, m = 9, 12
    for i in range(l.max() + 1):
        f = F[l[F[:, 0]] == i]; a, b, c = V[f[:, 0]], V[f[:, 1]], V[f[:, 2]]; area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
        if area.sum() < 2e-5: continue
        k = rng.choice(len(f), 1500, p=area / area.sum()); u, v = rng.random((2, 1500)); w = u + v > 1; u[w], v[w] = 1 - u[w], 1 - v[w]; P = a[k] + (b - a)[k] * u[:, None] + (c - a)[k] * v[:, None]
        mid = P.mean(0); ax = np.linalg.svd(P - mid, full_matrices=False)[2][0]; t = (P - mid) @ ax; lo, hi = np.percentile(t, [1, 99]); q = np.linspace(lo, hi, n); h = (hi - lo) / n
        if hi - lo < 0.012: continue
        L = np.array([P[np.abs(t - x) < h].mean(0) for x in q]); L[1:-1] = (L[:-2] + 2 * L[1:-1] + L[2:]) / 4; T = np.gradient(L, axis=0); T /= np.linalg.norm(T, axis=1)[:, None]
        Z = np.array([mid[0] * 2.0, 0, 0.12]); Z = Z / np.linalg.norm(Z) - T * (T @ (Z / np.linalg.norm(Z)))[:, None]; Z /= np.linalg.norm(Z, axis=1)[:, None]; Y = np.cross(T, Z); g = np.linspace(0, 2 * np.pi, m, endpoint=False); s = np.sin(np.linspace(0.35, np.pi - 0.35, n)) ** 0.35
        R = [L[j] + s[j] * (0.0072 * np.cos(g)[:, None] * Y[j] + 0.0046 * np.sin(g)[:, None] * Z[j]) for j in range(n)]; out += [np.concatenate(R), L[:1] - T[:1] * 0.002, L[-1:] + T[-1:] * 0.002]
        for j in range(n - 1):
            for e in range(m): p, r = base + j * m + e, base + j * m + (e + 1) % m; tri += [[p, r, p + m], [r, r + m, p + m]]
        for e in range(m): tri += [[base + n * m, base + (e + 1) % m, base + e], [base + n * m + 1, base + (n - 1) * m + e, base + (n - 1) * m + (e + 1) % m]]
        base += n * m + 2
    V, F = np.concatenate(out), np.array(tri); a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    return V, F if (a * np.cross(b, c)).sum() > 0 else F[:, ::-1]


def source():
    m = json.load(open(ANAT + '.json')); b = open(ANAT + '.bin', 'rb').read(); A = {}
    for q in m:
        if q['name'] != 'skin' and q['name'] not in TABLE: continue
        V = np.frombuffer(b, np.float32, q['nv'] * 3, q['p']).reshape(-1, 3).astype(float); F = np.frombuffer(b, np.uint32, q['nt'] * 3, q['i']).reshape(-1, 3).astype(int); A[q['name']] = (V, F) if q['name'][:4] in ('hand', 'foot') else vol.weld(V, F)
    # the source files the rib cartilage under the larynx: tell them apart by height
    V, F = A['larynx']; _, l = pieces(V, F); low = np.array([V[l == i][:, 1].mean() for i in range(l.max() + 1)])[l] < A['sternum'][0][:, 1].max() + 0.012
    def keep(m): t = F[m[F].all(1)]; u, i = np.unique(t, return_inverse=True); return V[u], i.reshape(-1, 3)
    A['rib_cartilage'] = bars(*keep(low)); A['larynx'] = keep(~low); print('rib cartilage', len(A['rib_cartilage'][1]), 'larynx', len(A['larynx'][1])); return A


def quads(f): return np.concatenate([f[:, [0, 1, 2]], f[:, [0, 2, 3]]])


def one_body(sex):
    """Everything that differs between the two bodies: clothed surface, fitted anatomy, voxel interior."""
    p = PP.people(MH); q, nb = p[sex], p['nbody']; v = q['v'].copy(); F = quads(p['faces'][:, :, 0]); W = p['weights']; rig = json.load(open(os.path.join(MH, 'rigs/default.mhskel')))
    J = lambda n: v[rig['joints'][n]].mean(0); arms = W[:nb, [i for i, b in enumerate(PP.BONES) if b.startswith(('upperarm', 'lowerarm', 'wrist', 'finger'))]].sum(1)
    hem, body = vol.clothe(v[:nb], F, lambda b: q['head'][B(b)], arms, sex == 'female')
    A = anatomy(); run = fit.fit(A, v[:nb], F, J, sex == 'female'); names = [n for n in A if n != 'skin']; cat = np.concatenate([A[n][0] for n in names]); warped = run(cat); at = 0; G = {}
    lo = body.min(0) - 0.012; dim = tuple(int(k) for k in np.ceil((body.max(0) + 0.012 - lo) / vol.VOX)); sdf = vol.signed(body, F, lo, dim, vol.VOX, 0.04)
    deep = vol.closed(sdf, vol.VOX)
    for n in names:
        k = len(A[n][0]); P = warped[at:at + k]; at += k; least = {0: 0.0042, 1: 0.006, 2: 0.0030, 3: 0.0026}[KLASS[n]]; least = 0.0012 if n.startswith(('hand_l', 'hand_r', 'foot_l', 'foot_r', 'teeth')) else least; G[n] = (vol.tuck(P, deep, lo, vol.VOX, least), A[n][1])
    occ, ids = vol.interior(G, ORDER, SOLID, sdf, lo, dim)
    ves = [np.pad(vol.vessel_points(*G[n]), ((0, 0), (0, 1)), constant_values=ORDER.index(n)) for n in ORDER if KLASS[n] == 3]
    print(sex, 'grid', dim, 'body litres %.1f' % ((sdf > 0).sum() * vol.VOX ** 3 * 1e3), 'bone %.1f organ %.1f muscle %.1f' % tuple((o * (sdf > 0)).sum() * vol.VOX ** 3 * 1e3 for o in occ), flush=True)
    pickle.dump({'sex': sex, 'v': v, 'body': body, 'hem': hem, 'head': q['head'], 'tail': q['tail'], 'G': {n: G[n][0] for n in G}, 'lo': lo, 'dim': dim, 'sdf': sdf, 'occ': occ, 'ids': ids, 'vessels': np.concatenate(ves)}, open(os.path.join(WORK, sex + '.pkl'), 'wb'))


# ------------------------------------------------------------------ packing
class Pack:
    """Named arrays behind a JSON directory, everything deflated together. Smooth data is stored as differences, bytes split by weight."""
    def __init__(s): s.dir, s.raw, s.at = [], [], 0
    def add(s, name, a, scale=None, pred='none'):
        a = np.asarray(a); shape = list(a.shape)
        if scale: a = np.round(a / scale)
        big = a.dtype.kind == 'f' and np.abs(a).max() > 127 or a.dtype.kind in 'iu' and a.max(initial=0) > 255; t = np.uint16 if big else np.uint8; a = a.astype(np.int64)
        if a.max(initial=0) >= 1 << 8 * t().itemsize or a.min(initial=0) < 0: raise ValueError(name + ' does not fit')
        if pred == 'step': d = a.reshape(-1, shape[-1]) if len(shape) > 1 else a.reshape(-1, 1); d = np.diff(d, axis=0, prepend=0).T.reshape(-1)
        elif pred == 'plane': b = np.pad(a, ((1, 0), (1, 0), (1, 0))); d = (b[1:, 1:, 1:] - b[1:, :-1, 1:] - b[1:, 1:, :-1] + b[1:, :-1, :-1]).reshape(-1)
        elif pred == 'row': b = np.pad(a, ((0, 0), (1, 0), (0, 0))); d = (b[:, 1:] - b[:, :-1]).reshape(-1)
        else: d = a.reshape(-1)
        half = 1 << 8 * t().itemsize - 1; d = (d + half) % (2 * half) - half     # differences wrap around, so any jump fits
        if pred in ('step', 'plane'): d = np.where(d < 0, -2 * d - 1, 2 * d)     # small steps of either sign become small numbers
        d = d.astype(t); by = d.view(np.uint8).reshape(-1, d.itemsize).T.tobytes()
        s.dir.append({'n': name, 's': shape, 'w': d.itemsize, 'p': pred, **({'q': scale} if scale else {})}); s.raw.append(by); print('  %-14s %9d bytes, %7d deflated' % (name, len(by), len(zlib.compress(by, 9))))
    def save(s, path, extra):
        h = json.dumps({'arrays': s.dir, **extra}, separators=(',', ':')).encode(); c = zlib.compressobj(9, zlib.DEFLATED, -15); body = struct.pack('<I', len(h)) + h + b''.join(s.raw); z = c.compress(body) + c.flush(); open(path, 'wb').write(z); print(path, len(z), 'of', len(body))


def top4(W):
    i = np.argsort(-W, axis=1)[:, :4]; w = np.take_along_axis(W, i, 1); w /= np.maximum(w.sum(1, keepdims=True), 1e-9); r = np.floor(w * 255).astype(int); r[:, 0] += 255 - r.sum(1); return i, r


def first_use(F, n):
    """Numbers vertices in the order the triangles meet them."""
    flat = F.reshape(-1); u, first = np.unique(flat, return_index=True); order = u[np.argsort(first)]; new = np.full(n, -1); new[order] = np.arange(len(order)); return order, new[F]


def ara(name):
    d = gzip.open(os.path.join(ARA, 'proxies', name + '.pack')).read(); n = struct.unpack('<I', d[4:8])[0]; j = json.loads(d[8:8 + n]); o = 8 + n; T = {'Uint32Array': np.uint32, 'Float32Array': np.float32, 'Uint8Array': np.uint8}
    return j['meta'], {a['name']: np.frombuffer(d, T[a['type']], a['length'], o + a['offset']) for a in j['arrays']}


def proxy(name, D, p):
    """Hair, brow and lash cards: positions for both bodies, texture coordinates, triangles, weights, morphs."""
    m, a = ara(name); r = a['refs'].reshape(-1, 3).astype(int); w = a['weights'].reshape(-1, 3); off = a['offsets'].reshape(-1, 3); fs, fv, ft = a['faceSizes'].astype(int), a['faceVerts'].astype(int), a['faceUVs'].astype(int); uv = a['uvs'].reshape(-1, 2); pos = []
    for d in D:
        v = d['v']; s = [abs(v[i, k] - v[j, k]) / 0.1 / q for k, (i, j, q) in enumerate(m['scale'])]; pos.append((v[r] * w[:, :, None]).sum(1) + off * s * 0.1)
    at = 0; tri = []
    for n in fs:
        for k in range(1, n - 1): tri.append([(fv[at + q], ft[at + q]) for q in (0, k, k + 1)])
        at += n
    tri = np.array(tri).reshape(-1, 2); u, inv = np.unique(tri, axis=0, return_inverse=True); F = inv.reshape(-1, 3); W = (p['weights'][r] * w[:, :, None]).sum(1); mo = {k: (e[r] * w[:, :, None]).sum(1)[u[:, 0]] for k, e in p['morphs'].items()}
    return {'pos': [q[u[:, 0]] for q in pos], 'uv': uv[u[:, 1]], 'F': F, 'W': W[u[:, 0]], 'morphs': mo, 'tex': m.get('material', {}).get('diffuse')}


def carry(name, V, F, skin, SW, head):
    """Weights of one structure of the anatomy: bones follow one joint, soft parts what the skin above them follows."""
    base = name[:-2] if name[-2:] in ('_l', '_r') else name; s = '.L' if name.endswith('_l') else '.R'; W = np.zeros((len(V), NB)); one = lambda b: W.__setitem__((slice(None), B(b)), 1)
    solo = {'skull': 'head', 'mandible': 'jaw', 'pelvis': 'root', 'sternum': 'spine02', 'clavicle': 'clavicle' + s, 'scapula': 'shoulder01' + s, 'humerus': 'upperarm02' + s, 'femur': 'upperleg02' + s, 'lower_leg': 'lowerleg01' + s, 'brain': 'head', 'cerebellum': 'head', 'brainstem': 'head', 'tongue': 'jaw'}
    if base in solo: one(solo[base]); return W
    if base == 'patella': W[:, B('upperleg02' + s)] = W[:, B('lowerleg01' + s)] = 0.5; return W
    n, l = pieces(V, F); mean = np.array([V[l == i].mean(0) for i in range(n)])
    if base == 'teeth': W[mean[l][:, 1] > np.median(V[:, 1]), B('head')] = 1; W[W.sum(1) == 0, B('jaw')] = 1; return W
    if base == 'forearm': m = mean[l][:, 2]; W[np.arange(len(V)), np.where(m > mean[:, 2].mean(), B('lowerarm02' + s), B('lowerarm01' + s))] = 1; return W
    if base in ('hand', 'foot'):
        J = [b for b in PP.BONES if b.endswith(s) and b.startswith('finger' if base == 'hand' else 'toes')]
        for i in range(n):
            c = mean[i]; P = V[l == i]; best = 'wrist' + s if base == 'hand' else 'foot' + s
            if base == 'hand':
                for b in J:
                    a, t = head[0][B(b)], head[1][B(b)]; k = np.clip((c - a) @ (t - a) / ((t - a) @ (t - a)), 0, 1); d = np.linalg.norm(c - a - k * (t - a))
                    if d < 0.007 and k > 0.12: best = b
            elif P[:, 2].min() > head[0][B('toes' + s)][2] - 0.012: best = 'toes' + s
            W[l == i, B(best)] = 1
        return W
    trunk = [B(b) for b in ('root', 'spine05', 'spine04', 'spine03', 'spine02', 'spine01', 'neck01', 'neck02', 'neck03', 'head')]
    if KLASS[name] <= 1 or base in ('aorta', 'vena_cava_inferior', 'vena_cava_superior', 'pulmonary_vessels', 'coronary_arteries'):
        at = np.array([head[0][b][1] for b in trunk]); P = mean[l] if KLASS[name] == 0 and base != 'rib_cartilage' else V; y = P[:, 1]
        if base in ('ribs',): y = np.clip(y + (np.array([V[l == i][np.argmin(V[l == i][:, 2])][1] for i in range(n)])[l] - y) * 0.5, at[3], at[5])
        for k in range(len(trunk)):      # tent functions between neighbouring joints
            c = [(at[k] + (at[k + 1] if k + 1 < len(at) else at[k] + .2)) / 2 for k in range(len(at))]; W[:, trunk[k]] = np.interp(y, c, np.eye(len(c))[k])
        return W
    d, i = cKDTree(skin).query(V, k=10); w = 1 / (d + 0.004) ** 2; w /= w.sum(1, keepdims=True); W = (SW[i] * w[:, :, None]).sum(1)
    if base not in ('hand_muscles', 'arteries_arm', 'veins_arm', 'forearm_muscles'): f = [k for k, b in enumerate(PP.BONES) if b.startswith('finger')]; W[:, f] = 0
    return W / np.maximum(W.sum(1, keepdims=True), 1e-9)


def pieces(V, F):
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    q = np.round(V / 2e-5).astype(np.int64); _, inv = np.unique(q, axis=0, return_inverse=True); inv = inv.ravel(); E = inv[F]; n = inv.max() + 1; k, l = connected_components(coo_matrix((np.ones(len(E) * 2), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 2]])), shape=(n, n)), directed=False); return k, l[inv]


def octa(n):
    n = n / (np.abs(n).sum(1, keepdims=True) + 1e-12); x, y = n[:, 0].copy(), n[:, 1].copy(); m = n[:, 2] < 0; x[m], y[m] = (1 - np.abs(n[m, 1])) * np.where(n[m, 0] < 0, -1, 1), (1 - np.abs(n[m, 0])) * np.where(n[m, 1] < 0, -1, 1); return np.round((np.stack([x, y], 1) * 0.5 + 0.5) * 255).astype(int)


def textures(D, p, cards):
    """Skins with everything under clothing blurred away, one atlas for all cards."""
    uv = p['uv']; T = p['faces']; N = 2048
    for d, s in zip(D, 'mf'):
        name = {'m': 'male', 'f': 'female'}[s]; im = Image.open(f'{ARA}/textures/skin_middleage_caucasian_{name}_bare.jpg').convert('RGB'); dk = Image.open(f'{ARA}/textures/skin_middleage_african_{name}_bare.jpg').convert('RGB'); mk = Image.new('L', (N, N)); dr = ImageDraw.Draw(mk)
        for f in T[(d['hem'][T[:, :, 0]] > -0.004).all(1)]: dr.polygon([(x * N, (1 - y) * N) for x, y in uv[f[:, 1]]], fill=255)
        soft = mk.filter(ImageFilter.GaussianBlur(5))
        for q, size, out, ql in ((im, 2048, 'skin', 95), (dk, 1024, 'dark', 92)):
            far = q.filter(ImageFilter.GaussianBlur(60)); q = Image.composite(far, q, soft); cover = Image.new('L', (N, N)); dc = ImageDraw.Draw(cover)
            for f in T: dc.polygon([(x * N, (1 - y) * N) for x, y in uv[f[:, 1]]], fill=255)
            flat = Image.new('RGB', (N, N), tuple(int(c) for c in np.asarray(q)[np.asarray(cover) > 0].mean(0))); q = Image.composite(q, flat, cover.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(3))); q.resize((size, size), Image.LANCZOS).save(f'{OUT}/body-{out}-{s}.webp', quality=ql, method=6)
    # cards: lightness in the colour, coverage in alpha; colour comes from the settings
    at = Image.new('RGBA', (2048, 2048)); spots = {'hair_m': (0, 0, 1024), 'hair_f': (1024, 0, 1024), 'brow_m': (0, 1024, 512), 'brow_f': (512, 1024, 512), 'lash': (1024, 1024, 512)}
    for k, (x, y, w) in spots.items():
        im = Image.open(f'{ARA}/textures/' + cards[k]['tex']).convert('RGBA').resize((w, w), Image.LANCZOS); a = np.asarray(im).astype(float); l = a[:, :, :3] @ [0.3, 0.55, 0.15]; al = a[:, :, 3]; al[-int(w * 0.03):] = 0; m = al > 128; l = np.clip(l / max(l[m].mean(), 1) * 110, 0, 255); l = np.where(al > 8, l, 110)
        at.paste(Image.fromarray(np.dstack([l, l, l, al]).astype(np.uint8), 'RGBA'), (x, y)); c = cards[k]; c['uv'] = np.stack([(x + c['uv'][:, 0] * w) / 2048, (y + (1 - c['uv'][:, 1]) * w) / 2048], 1)
    at.crop((0, 0, 2048, 1536)).save(f'{OUT}/body-hair.webp', quality=80, method=6, alpha_quality=80)
    for c in cards.values(): c['uv'][:, 1] *= 2048 / 1536


def main():
    todo = [s for s in PP.SEXES if not os.path.exists(os.path.join(WORK, s + '.pkl'))]
    with ProcessPoolExecutor(2) as ex: list(ex.map(one_body, todo))
    D = [pickle.load(open(os.path.join(WORK, s + '.pkl'), 'rb')) for s in PP.SEXES]; p = PP.people(MH); nb = p['nbody']; K = Pack(); m = D[0]
    # skin: render vertices are unique (position, texture) pairs
    f = p['faces']; tri = np.concatenate([f[:, [0, 1, 2]], f[:, [0, 2, 3]]]).reshape(-1, 2); u, inv = np.unique(tri, axis=0, return_inverse=True); order, F = first_use(inv.reshape(-1, 3), len(u)); u = u[order]
    used, pf = first_use(u[:, 0][F], nb); at = np.full(nb, -1); at[used] = np.arange(len(used)); Q = 3e-5; org = np.array([-0.6, -0.05, -0.4]); wi, wv = top4(p['weights'][:nb][used])
    # clothed surfaces only: the shape underneath stays out of the asset
    K.add('skin.at', at[u[:, 0]], pred='step'); K.add('skin.uv', np.clip(p['uv'][u[:, 1]], 0, 1), 1 / 16383, 'step'); K.add('skin.tri', F, pred='step'); K.add('skin.bone', wi); K.add('skin.weight', wv)
    for d, s in zip(D, 'mf'): K.add('skin.pos.' + s, d['body'][used] - org, Q, 'step'); K.add('skin.hem.' + s, np.round((d['hem'][used] + 0.06) / 0.12 * 255), pred='step')
    names = list(p['morphs'])
    def morph(tag, get, sel):
        ix, dx, cnt = [], [], []
        for k in names:
            e = get(k)[sel]; i = np.flatnonzero(np.abs(e).max(1) > 1.5e-4); ix.append(np.diff(i, prepend=0)); dx.append(e[i]); cnt.append(len(i))
        K.add(tag + '.at', np.concatenate(ix) if sum(cnt) else np.zeros(0, int)); K.add(tag + '.d', np.concatenate(dx) + 0.08, 1e-5); return cnt
    count = {'skin': morph('skin.morph', lambda k: p['morphs'][k][:nb], used)}
    cards = {'hair_m': proxy('hair_short02', D, p), 'hair_f': proxy('hair_ponytail01', D, p), 'brow_m': proxy('eyebrows_eyebrow010', D, p), 'brow_f': proxy('eyebrows_eyebrow001', D, p), 'lash': proxy('eyelashes_eyelashes01', D, p)}
    textures(D, p, cards)
    for k, c in cards.items():
        o, F2 = first_use(c['F'], len(c['uv'])); i, w = top4(c['W'][o]); K.add(k + '.tri', F2, pred='step'); K.add(k + '.uv', np.clip(c['uv'][o], 0, 1), 1 / 16383, 'step'); K.add(k + '.bone', i); K.add(k + '.weight', w)
        for d, s, q in zip(D, 'mf', c['pos']):
            if k[-2:] in ('_m', '_f') and k[-1] != s: continue
            K.add(k + '.pos.' + s, q[o] - org, Q, 'step')
        count[k] = morph(k + '.morph', lambda n: c['morphs'][n], o) if k[:4] in ('brow', 'lash') else []
    # anatomy: simplified once, placed twice
    A = {n: q for n, q in anatomy().items() if n != 'skin'}; A = {n: vol.weld(*A[n], 2e-5) if n[:4] in ('hand', 'foot') else A[n] for n in A}; meta, blob, o = [], [], 0
    for n in ORDER:
        V, T = A[n]; meta.append({'nv': len(V), 'nt': len(T), 'p': o, 'i': o + V.size * 4, 'keep': TABLE[n][1]}); blob += [V.astype(np.float32).tobytes(), T.astype(np.uint32).tobytes()]; o += V.size * 4 + T.size * 4
    json.dump(meta, open(WORK + '/s.json', 'w')); open(WORK + '/s.bin', 'wb').write(b''.join(blob)); subprocess.check_call(['node', HERE + '/simplify.mjs', WORK + '/s.json', WORK + '/s.bin', WORK + '/o.bin']); r = np.fromfile(WORK + '/o.bin', np.uint32); o = 0
    raw = anatomy(); part, pos, tris, bones, wts, fib, base = [], [[], []], [], [], [], [], 0
    for n in ORDER:
        c = int(r[o]); T = r[o + 1:o + 1 + c].reshape(-1, 3).astype(int); o += 1 + c; ordr, T = first_use(T, len(A[n][0])); V0 = A[n][0]
        if n[:4] in ('hand', 'foot'):       # these were fitted unwelded
            j = cKDTree(raw[n][0]).query(V0)[1]
        else: j = np.arange(len(V0))
        P = [d['G'][n][j][ordr] for d in D]; W = carry(n, P[0], T, D[0]['v'][:nb], p['weights'][:nb], (D[0]['head'], D[0]['tail'])); i, w = top4(W); k, l = pieces(P[0], T); ax = np.zeros((len(P[0]), 3)); ax[:, 1] = 1
        for g in range(k):
            q = P[0][l == g]
            if len(q) > 5: ax[l == g] = np.linalg.svd(q - q.mean(0), full_matrices=False)[2][0]
        ax *= np.where(ax[:, 1:2] < 0, -1, 1); part.append([n, KLASS[n], len(P[0]), len(T)]); tris.append(T); bones.append(i); wts.append(w); fib.append(octa(ax)); [pos[s].append(P[s]) for s in (0, 1)]
    K.add('in.tri', np.concatenate([np.r_[t] for t in tris]), pred='step'); K.add('in.bone', np.concatenate(bones)); K.add('in.weight', np.concatenate(wts)); K.add('in.fibre', np.concatenate(fib), pred='step')
    for s, q in zip('mf', pos): K.add('in.pos.' + s, np.concatenate(q) - org, Q, 'step')
    # voxel interior
    info = {}
    for d, s in zip(D, 'mf'):
        dim = d['dim']; K.add('vox.id.' + s, d['ids'].transpose(2, 1, 0), pred='row'); dep = np.clip(np.round((d['sdf'].transpose(2, 1, 0) + 0.02) / 0.0008), 0, 63); K.add('vox.depth.' + s, dep.astype(int), pred='plane')
        for k, n in enumerate(('bone', 'organ', 'muscle')): K.add(f'vox.{n}.{s}', np.round(d['occ'][k].transpose(2, 1, 0) * 15).astype(int), pred='row')
        ves = d['vessels']; K.add('vessel.' + s, np.maximum(np.c_[ves[:, :3] - org, ves[:, 3]], 0), 1e-4, 'step'); K.add('vessel.id.' + s, ves[:, 4].astype(int)); info[s] = {'lo': d['lo'].round(5).tolist(), 'dim': list(dim), 'head': d['head'].round(5).tolist(), 'tail': d['tail'].round(5).tolist()}
        eye = proxy('eyes_high-poly', [d], p); e = eye['pos'][0]; info[s]['eye'] = [[*((e[e[:, 0] * x > 0].max(0) + e[e[:, 0] * x > 0].min(0)) / 2).round(5).tolist(), round(float(np.ptp(e[e[:, 0] * x > 0][:, 0]) / 2), 5)] for x in (1, -1)]
    K.save(OUT + '/body.bin', {'bones': PP.BONES, 'parent': p['parent'], 'morphs': names, 'count': count, 'parts': part, 'org': org.tolist(), 'vox': vol.VOX, 'body': info})


if __name__ == '__main__': main()
