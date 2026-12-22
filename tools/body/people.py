"""Builds the two adult bodies from MakeHuman's CC0 base mesh, morph targets and rig."""
import json, os
import numpy as np

RACES = ('african', 'asian', 'caucasian')
SEXES = ('male', 'female')
KEEP = ['root', 'spine05', 'spine04', 'spine03', 'spine02', 'spine01', 'neck01', 'neck02', 'neck03', 'head', 'jaw', 'eye.L', 'eye.R']
SIDE = ['clavicle', 'shoulder01', 'upperarm01', 'upperarm02', 'lowerarm01', 'lowerarm02', 'wrist'] + \
       [f'finger{f}-{k}' for f in range(1, 6) for k in range(1, 4)] + ['upperleg01', 'upperleg02', 'lowerleg01', 'lowerleg02', 'foot', 'toes']
BONES = KEEP + [f'{b}.{s}' for s in 'LR' for b in SIDE]


def load_obj(path):
    v, vt, groups, cur = [], [], {}, None
    for line in open(path):
        p = line.split()
        if not p: continue
        if p[0] == 'v': v.append([float(x) for x in p[1:4]])
        elif p[0] == 'vt': vt.append([float(x) for x in p[1:3]])
        elif p[0] == 'g': cur = groups.setdefault(p[1], [])
        elif p[0] == 'f': cur.append([[int(k) - 1 for k in q.split('/')[:2]] for q in p[1:]])
    return np.array(v), np.array(vt), {k: np.array(f) for k, f in groups.items() if f}


def target(root, name, n):
    d = np.zeros((n, 3))
    for line in open(os.path.join(root, 'targets', name + '.target')):
        if line[0] == '#' or not line.strip(): continue
        p = line.split(); d[int(p[0])] += [float(x) for x in p[1:4]]
    return d


def shape(root, base, sex):
    """An athletic adult of about forty, blended evenly from MakeHuman's three face sets so that nobody in particular is meant."""
    n, v = len(base), base.copy()
    T = lambda name, w: target(root, name, n) * w
    muscle = {'male': 0.62, 'female': 0.45}[sex]
    for age, wa in (('young', 0.68), ('old', 0.32)):
        for r in RACES: v += T(f'macrodetails/{r}-{sex}-{age}', wa / 3)
        for m, wm in (('averagemuscle', 1 - muscle), ('maxmuscle', muscle)):
            w, tail = wa * wm, f'{sex}-{age}-{m}-averageweight'
            fat = {'male': 0.04, 'female': 0.16}[sex]; v += T(f'macrodetails/universal-{tail}', w * (1 - fat)) + T(f'macrodetails/universal-{tail.replace("averageweight", "maxweight")}', w * fat)
            v += T(f'macrodetails/proportions/{tail}-idealproportions', w * 0.35)
            v += T(f'macrodetails/height/{tail}-maxheight', w * {'male': 0.12, 'female': 0.05}[sex])
    return v


def turn(a, b):
    """Smallest rotation from direction a to direction b."""
    a = a / np.linalg.norm(a); b = b / np.linalg.norm(b); v = np.cross(a, b); c = a @ b
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]]); return np.eye(3) + K + K @ K / (1 + c)


def about(axis, deg):
    a = np.asarray(axis, float) / np.linalg.norm(axis); t = np.radians(deg); K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + np.sin(t) * K + (1 - np.cos(t)) * K @ K


def pose(v, W, head, tail, parent, R):
    """Linear blend skinning; R[b] turns bone b about its head, on top of what its parent does."""
    G, H = [], []
    for b in range(len(parent)):
        p = parent[b]; r = R.get(BONES[b], np.eye(3))
        if p < 0: G.append(r); H.append(head[b]); continue
        G.append(G[p] @ r if BONES[b] not in R else r @ G[p]); H.append(H[p] + G[p] @ (head[b] - head[p]))
    G, H = np.array(G), np.array(H)
    out = np.einsum('nb,bij,nj->ni', W, G, v) + W @ (H - np.einsum('bij,bj->bi', G, head))
    return out, H, H + np.einsum('bij,bj->bi', G, tail - head)


def relax(q, W, parent):
    """MakeHuman's stock pose reaches forward; the rest pose here lets the arms hang a little away from the body."""
    B = BONES.index; head, tail = q['head'], q['tail']; R = {}
    for s, x in (('L', 1), ('R', -1)):
        up = lambda d: np.array([x * np.sin(np.radians(d[0])) * np.cos(np.radians(d[1])), -np.cos(np.radians(d[0])) * np.cos(np.radians(d[1])), np.sin(np.radians(d[1]))])
        sh, el, wr = head[B('upperarm01.' + s)], head[B('lowerarm01.' + s)], head[B('wrist.' + s)]
        clav = about([0, 0, 1], -4 * x); arm = turn(clav @ (el - sh), up((21, -2))) ; fore = turn(arm @ clav @ (wr - el), up((17, 9)))
        R['clavicle.' + s] = clav; R['upperarm01.' + s] = arm; R['lowerarm01.' + s] = fore
    v, h, t = pose(q['v'], W, head, tail, parent, R)
    return v, h, t


def people(root):
    base, uv, groups = load_obj(os.path.join(root, '3dobjs/base.obj'))
    rig = json.load(open(os.path.join(root, 'rigs/default.mhskel'))); mhw = json.load(open(os.path.join(root, 'rigs/default_weights.mhw')))['weights']
    par = {k: b['parent'] for k, b in rig['bones'].items()}

    def home(b):
        """The kept bone that carries a bone which is not animated by itself."""
        while b:
            if b.startswith('toe'): return 'toes.' + b[-1]
            if b in BONES: return b
            b = par[b]
        return 'root'
    n = len(base); base = base.copy(); W = np.zeros((n, len(BONES)))
    for b, ws in mhw.items():
        for i, w in ws: W[int(i), BONES.index(home(b))] += w
    W /= np.maximum(W.sum(1, keepdims=True), 1e-9)
    faces = groups['body']; out = {'uv': uv, 'faces': faces, 'weights': W, 'groups': groups, 'bones': BONES, 'nbody': int(faces[:, :, 0].max()) + 1}
    out['parent'] = [-1 if b == 'root' else BONES.index(home(par[{'toes.L': 'toe2-1.L', 'toes.R': 'toe2-1.R'}.get(b, b)]) if not b.startswith('toes') else 'foot.' + b[-1]) for b in BONES]
    for sex in SEXES:
        v = shape(root, base, sex) * 0.1
        body = v[:out['nbody']]; v = v - [0, body[:, 1].min(), 0]
        J = lambda name: v[rig['joints'][name]].mean(0)
        src = lambda b: {'toes.L': 'toe2-1.L', 'toes.R': 'toe2-1.R'}.get(b, b)
        head = np.array([J(rig['bones'][src(b)]['head']) for b in BONES]); tail = np.array([J(rig['bones'][src(b)]['tail']) for b in BONES])
        v, head, tail = relax({'v': v, 'head': head, 'tail': tail}, W, out['parent'])
        out[sex] = {'v': v, 'head': head, 'tail': tail}
    # expressions, as offsets for both bodies alike
    ex = {}
    for name, parts in {
        'blinkL': [('eye-left-closure', 1)], 'blinkR': [('eye-right-closure', 1)], 'open': [('mouth-open', 1)],
        'browUp': [('eyebrows-left-inner-up', 1), ('eyebrows-right-inner-up', 1)], 'browDown': [('eyebrows-left-down', 1), ('eyebrows-right-down', 1)],
        'squint': [('eye-left-slit', 1), ('eye-right-slit', 1)], 'wide': [('eye-left-opened-up', 1), ('eye-right-opened-up', 1)],
        'grimace': [('mouth-retraction', 0.8), ('mouth-depression-retraction', 0.5), ('nose-compression', 0.7), ('neck-platysma', 0.8)], 'smile': [('mouth-corner-puller', 0.8)],
        'flare': [('nose-left-dilatation', 1), ('nose-right-dilatation', 1)],
    }.items():
        ex[name] = sum(target(root, f'expression/units/{r}/{t}', n) * w / 3 for r in RACES for t, w in parts) * 0.1
    out['morphs'] = ex
    return out


if __name__ == '__main__':
    import sys
    p = people(sys.argv[1])
    for s in SEXES:
        b = p[s]['v'][:p['nbody']]; print(s, 'height %.3f' % np.ptp(b[:, 1]), b.min(0).round(3), b.max(0).round(3))
        for b in ('head', 'neck01', 'spine03', 'upperarm01.L', 'lowerarm01.L', 'wrist.L', 'upperleg01.L', 'lowerleg01.L', 'foot.L', 'toes.L', 'eye.L'): print('  ', b, p[s]['head'][BONES.index(b)].round(3))
    print({k: (np.abs(d).max(1) > 1e-5).sum() for k, d in p['morphs'].items()}, (p['weights'] > 1e-3).sum(1).max())
    print(list(zip(BONES, p['parent'])))
