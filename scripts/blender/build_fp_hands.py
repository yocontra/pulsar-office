"""First-person hand, shirt cuff and jacket sleeve -> web/public/models/fp-hands.glb

Hand: MakeHuman base mesh, young male targets, default finger rig and MPFB nail mask (all CC0 1.0).
The skin detail is computed here from the joints of the rig. Skin and shirt end 3-4 cm inside the sleeve.

    blender -b -P scripts/blender/build_fp_hands.py -- <dir with base.obj default.mhskel default_weights.mhw cmy.target uni.target nails.jpg>

Hand space (metres): origin at the wrist, -Z to the fingers, palm -Y, thumb -X (right hand).
"""
import json, os, struct, sys
import bpy
import numpy as np

SRC = sys.argv[sys.argv.index("--") + 1]
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
OUT = os.path.join(ROOT, "web/public/models/fp-hands.glb")
RIG = os.path.join(ROOT, "web/src/engine/player/handRig.generated.ts")
SCALE = 0.1 * 0.95
TEX = 1024
norm = lambda v: v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)
sstep = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))

# ---------------------------------------------------------------- source
V, VT, F, g = [], [], [], None
for l in open(f"{SRC}/base.obj"):
    if l.startswith("v "): V.append([float(x) for x in l.split()[1:4]])
    elif l.startswith("vt "): VT.append([float(x) for x in l.split()[1:3]])
    elif l.startswith("g "): g = l[2:].strip()
    elif l.startswith("f ") and g == "body": F.append([[int(q) - 1 for q in t.split("/")[:2]] for t in l.split()[1:]])
V, VT = np.array(V), np.array(VT)
for f in ("cmy.target", "uni.target"):
    for l in open(f"{SRC}/{f}"):
        a = l.split()
        if a and a[0] != "#": V[int(a[0])] += [float(x) for x in a[1:4]]
SK = json.load(open(f"{SRC}/default.mhskel"))
W = json.load(open(f"{SRC}/default_weights.mhw"))["weights"]
J = lambda b, e: V[SK["joints"][SK["bones"][b][e]]].mean(0)
o = J("wrist.R", "head")
z = norm(o - J("finger3-1.R", "head"))
x = J("finger5-1.R", "head") - J("finger2-1.R", "head"); x = norm(x - z * (x @ z))
M = np.stack([x, np.cross(z, x), z], 1) * SCALE
P0 = (V - o) @ M
joint = lambda b, e: (J(b, e) - o) @ M

BONES = ["Hand", "Forearm"] + [f"{d}{k}" for d in "TIMRP" for k in (1, 2, 3)]
src_of = {"Hand": ["wrist.R", "metacarpal1.R", "metacarpal2.R", "metacarpal3.R", "metacarpal4.R"], "Forearm": ["lowerarm02.R", "lowerarm01.R"]}
for i, d in enumerate("TIMRP"):
    for k in (1, 2, 3): src_of[f"{d}{k}"] = [f"finger{i + 1}-{k}.R"]
heads = {"Hand": np.zeros(3), "Forearm": np.zeros(3)}
tips = {}
for i, d in enumerate("TIMRP"):
    for k in (1, 2, 3): heads[f"{d}{k}"] = joint(f"finger{i + 1}-{k}.R", "head")
    tips[d] = joint(f"finger{i + 1}-3.R", "tail")
w0 = np.zeros((len(V), len(BONES)))
for bi, b in enumerate(BONES):
    for s in src_of[b]:
        for i, w in W[s]: w0[i, bi] += w
faces = [q for q in F if all(w0[i].sum() > 0.5 and P0[i, 2] < 0.085 for i, _ in q)]
used = sorted({i for q in faces for i, _ in q}); remap = {v: i for i, v in enumerate(used)}

# ---------------------------------------------------------------- subdivide with weights and UVs
me = bpy.data.meshes.new("hand")
me.from_pydata(P0[used].tolist(), [], [[remap[i] for i, _ in q] for q in faces])
uvl = me.uv_layers.new(name="uv"); k = 0
for q in faces:
    for _, j in q: uvl.data[k].uv = VT[j]; k += 1
ob = bpy.data.objects.new("hand", me); bpy.context.scene.collection.objects.link(ob)
for bi, b in enumerate(BONES):
    vg = ob.vertex_groups.new(name=b)
    for i, v in enumerate(used):
        if w0[v, bi] > 0.001: vg.add([i], float(w0[v, bi]), "REPLACE")
sub = ob.modifiers.new("s", "SUBSURF"); sub.levels = 1; sub.render_levels = 1
ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()); m = ev.to_mesh(); m.calc_loop_triangles()
P = np.array([v.co[:] for v in m.vertices])
WT = np.zeros((len(P), len(BONES)))
for i, v in enumerate(m.vertices):
    for gr in v.groups: WT[i, gr.group] = gr.weight
WT /= np.maximum(WT.sum(1, keepdims=True), 1e-6)
# What is inside the cuff moves with the forearm only, so a bent wrist cannot push skin through the cloth.
fa = sstep(-.014, .007, P[:, 2])[:, None]; WT = WT * (1 - fa); WT[:, 1:2] += fa
UVL = np.array([d.uv[:] for d in m.uv_layers[0].data])
TV = np.array([t.vertices[:] for t in m.loop_triangles]); TL = np.array([t.loops[:] for t in m.loop_triangles])
keep = P[TV, 2].min(1) < .036; TV, TL = TV[keep], TL[keep]

def normals(p, tri):
    n = np.zeros_like(p); c = np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]])
    for a in range(3): np.add.at(n, tri[:, a], c)
    return norm(n)
N = normals(P, TV)
if (N[:, 1] * np.sign(P[:, 1] - np.median(P[:, 1]))).mean() < 0: TV = TV[:, ::-1]; TL = TL[:, ::-1]; N = -N

# ---------------------------------------------------------------- anatomy as functions of the rest position
def noise(p, f, seed=0):
    q = p * f + seed * 17.31; i = np.floor(q).astype(np.int64); r = q - i; r = r * r * (3 - 2 * r); out = 0
    for c in range(8):
        d = np.array([c & 1, c >> 1 & 1, c >> 2 & 1]); a = i + d
        h = np.sin(a[:, 0] * 127.1 + a[:, 1] * 311.7 + a[:, 2] * 74.7) * 43758.5453
        out = out + (h - np.floor(h)) * np.prod(np.where(d, r, 1 - r), axis=1)
    return out

def seg(p, a, b):
    ab = b - a; t = np.clip((p - a) @ ab / (ab @ ab), 0, 1); return np.linalg.norm(p - a - t[:, None] * ab, axis=1), t

def path(p, pts, flat=1):
    q = p.copy(); q[:, 1] *= flat; best = np.full(len(p), 9.0); along = np.zeros(len(p))
    pts = [np.array([a[0], a[1] * flat, a[2]]) for a in pts]
    for i in range(len(pts) - 1):
        d, t = seg(q, pts[i], pts[i + 1]); c = d < best; best = np.where(c, d, best); along = np.where(c, (i + t) / (len(pts) - 1), along)
    return best, along

FR = {}  # finger frames: along, dorsal
for d in "TIMRP":
    js = [heads[f"{d}{k}"] for k in (1, 2, 3)] + [tips[d]]
    if d == "T": up = norm(np.array([-0.62, 0.72, 0.3]))
    else: up = np.array([0, 1.0, 0])
    FR[d] = [(js[k], js[k + 1], norm(js[k + 1] - js[k]), norm(up - norm(js[k + 1] - js[k]) * (up @ norm(js[k + 1] - js[k])))) for k in range(3)]

def owner(p):
    """Nearest digit for each point; -1 on the palm."""
    best = np.full(len(p), 0.02); own = np.full(len(p), -1)
    for i, d in enumerate("TIMRP"):
        for k in range(0 if d != "T" else 1, 3):
            a, b, _, _ = FR[d][k]; di, _ = seg(p, a + (b - a) * (0.3 if k == 0 else 0), b); c = di < best
            best = np.where(c, di, best); own = np.where(c, i, own)
    return own

def anatomy(p, n):
    """Height in metres, blood 0..1, crease 0..1, vein 0..1."""
    h = np.zeros(len(p)); blood = np.zeros(len(p)); crease = np.zeros(len(p)); own = owner(p)
    back = sstep(-0.15, 0.55, n[:, 1])
    for i, d in enumerate("TIMRP"):
        mine = own == i
        for k in range(1, 3):
            a, b, t, up = FR[d][k]; r = p - a; s = r @ t; dor = n @ up; side = np.cross(t, up); lat = np.abs(r @ side)
            wob = (noise(p, 260, i + k) - 0.5) * 0.0016
            env = np.exp(-(s / (0.0062 if k == 1 else 0.0042)) ** 2) * sstep(0.15, 0.65, dor) * mine
            # Loose skin over the joint: curved cross folds with uneven spacing.
            ph = (s + wob + 9 * lat ** 2 * np.sign(s)) / (0.00165 if k == 1 else 0.0013)
            fold = np.abs((ph + 0.5) % 1 - 0.5) * 2; line = np.exp(-(fold / 0.36) ** 2) * (0.55 + 0.9 * noise(p, 420, 3 + i))
            h -= 0.00022 * line * env; crease = np.maximum(crease, line * env * 0.75)
            h += 0.0005 * np.exp(-(s / 0.0055) ** 2) * sstep(0.3, 0.9, dor) * mine * (k == 1)
            blood = np.maximum(blood, 0.8 * np.exp(-(s / 0.0075) ** 2) * sstep(-0.1, 0.7, dor) * mine)
            # Flexion creases on the palm side.
            for off, dep in ((0, 1.0), (0.0022, 0.55)) if k == 1 else ((0, 0.9),):
                line = np.exp(-((s - off + wob) / 0.00042) ** 2) * sstep(-0.05, -0.5, dor) * mine
                h -= 0.00038 * dep * line; crease = np.maximum(crease, dep * line)
        tip = np.linalg.norm(p - tips[d], axis=1); blood = np.maximum(blood, 0.85 * np.exp(-(tip / 0.014) ** 2) * mine)
    mc = {d: heads[f"{d}1"] for d in "IMRP"}
    for i, d in enumerate("IMRP"):
        c = mc[d]; q = np.linalg.norm((p - c) * [1, 0.6, 1], axis=1)
        h += 0.0009 * np.exp(-(q / 0.0085) ** 2) * back
        blood = np.maximum(blood, 0.6 * np.exp(-(q / 0.011) ** 2) * back)
        dd, t = path(p, [[c[0] * 0.28, 0.02, -0.012], [c[0] * 0.62, 0.02, c[2] * 0.5], [c[0], 0.02, c[2] * 0.96]], 0.02)
        h += 0.00075 * np.exp(-(dd / 0.0024) ** 2) * back * sstep(0, 0.2, t) * sstep(1.0, 0.8, t)
        # Root creases of the fingers.
        r = p - (c + FR[d][0][2] * 0.019); s = r @ FR[d][0][2]
        line = np.exp(-((s + (noise(p, 200, i) - 0.5) * 0.001) / 0.00045) ** 2) * sstep(-0.05, -0.5, n[:, 1]) * (np.linalg.norm(r, axis=1) < 0.019)
        h -= 0.00035 * line; crease = np.maximum(crease, line)
    vein = np.zeros(len(p)); I, R, Q = mc["I"], mc["R"], mc["P"]
    for pts in ([[-.012, 0, .02], [-.004, 0, -.03], [(I[0]) * .45, 0, -.062], [I[0] * .5, 0, -.092]], [[.012, 0, .02], [.016, 0, -.028], [.012, 0, -.055], [R[0] * .5, 0, -.09]],
                [[.016, 0, -.028], [.028, 0, -.052], [(R[0] + Q[0]) / 2, 0, -.083]], [[-.004, 0, -.03], [.012, 0, -.055]]):
        wv = p + np.stack([(noise(p, 70, 5) - .5) * .006, np.zeros(len(p)), (noise(p, 70, 8) - .5) * .004], 1)
        dd, _ = path(wv, pts, 0.0); vein = np.maximum(vein, np.exp(-(dd / 0.0016) ** 2) * back)
    h += 0.00042 * vein
    pal = sstep(-0.2, -0.65, n[:, 1]) * (own < 0)
    for pts, dep in (([[-.036, 0, -.078], [-.016, 0, -.070], [-.003, 0, -.045], [-.006, 0, -.016]], 1), ([[-.034, 0, -.080], [-.004, 0, -.069], [.030, 0, -.050]], .8), ([[-.012, 0, -.098], [.004, 0, -.086], [.040, 0, -.078]], .9), ([[.004, 0, -.02], [.002, 0, -.075]], .35)):
        dd, _ = path(p + (noise(p, 110, 2)[:, None] - .5) * .002, pts, 0.0); line = np.exp(-(dd / 0.0006) ** 2) * pal
        h -= 0.0005 * dep * line; crease = np.maximum(crease, dep * line)
    for zz in (.004, .0075):
        line = np.exp(-((p[:, 2] - zz + (noise(p, 90, 4) - .5) * .002) / .0006) ** 2) * sstep(-.1, -.6, n[:, 1]); h -= .0003 * line; crease = np.maximum(crease, line * .7)
    h += (noise(p, 330, 9) - 0.5) * 0.00006 + (noise(p, 800, 6) - 0.5) * 0.00004
    return h, blood, crease, vein

# Large forms go into the mesh, fine lines into the normal map.
low = anatomy(P, N)[0]
P = P + N * np.clip(low, 0, 1)[:, None]
N = normals(P, TV)

# ---------------------------------------------------------------- UV: crop the island; the wrist patch goes to the free corner
arm = UVL[:, 0] < 0.2
isl = UVL[~arm]; lo, hi = isl.min(0), isl.max(0); size = (hi - lo).max() * 1.02
UV = (UVL - lo) / size + 0.008
if arm.any():
    a = UVL[arm]; al, ah = a.min(0), a.max(0); UV[arm] = 0.01 + (a - al) / (ah - al).max() * 0.2 + [0.0, 0.0]
def raster(tri_uv, attrs, n):
    out = [np.zeros((n, n, a.shape[-1])) for a in attrs]; mask = np.zeros((n, n), bool)
    for t in range(len(tri_uv)):
        q = tri_uv[t] * n - 0.5; a0 = np.maximum(np.floor(q.min(0)).astype(int) - 1, 0); a1 = np.minimum(np.ceil(q.max(0)).astype(int) + 2, n)
        if (a1 <= a0).any(): continue
        X, Y = np.meshgrid(np.arange(a0[0], a1[0]), np.arange(a0[1], a1[1])); A, B, C = q
        den = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1])
        if abs(den) < 1e-9: continue
        u = ((B[1] - C[1]) * (X - C[0]) + (C[0] - B[0]) * (Y - C[1])) / den; v = ((C[1] - A[1]) * (X - C[0]) + (A[0] - C[0]) * (Y - C[1])) / den; w = 1 - u - v
        ok = (u > -0.02) & (v > -0.02) & (w > -0.02)
        if not ok.any(): continue
        for i, at in enumerate(attrs): out[i][Y[ok], X[ok]] = u[ok, None] * at[t, 0] + v[ok, None] * at[t, 1] + w[ok, None] * at[t, 2]
        mask[Y[ok], X[ok]] = True
    return out, mask
TUV = UV[TL]
E1, E2 = P[TV[:, 1]] - P[TV[:, 0]], P[TV[:, 2]] - P[TV[:, 0]]; D1, D2 = TUV[:, 1] - TUV[:, 0], TUV[:, 2] - TUV[:, 0]
det = D1[:, 0] * D2[:, 1] - D2[:, 0] * D1[:, 1]; det = np.where(np.abs(det) < 1e-12, 1e-12, det)
T = np.zeros_like(P); Bt = np.zeros_like(P)
tf = (E1 * D2[:, 1:2] - E2 * D1[:, 1:2]) / det[:, None]; bf = (E2 * D1[:, 0:1] - E1 * D2[:, 0:1]) / det[:, None]
for a in range(3): np.add.at(T, TV[:, a], norm(tf)); np.add.at(Bt, TV[:, a], norm(bf))
(pm, nm, tm, bm_, um), mask = raster(TUV, [P[TV], N[TV], T[TV], Bt[TV], UVL[TL]], TEX)
idx = np.argwhere(mask); p, n, t, b = (norm(a[mask]) if i else a[mask] for i, a in enumerate((pm, nm, tm, bm_)))
h, blood, crease, vein = anatomy(p, n); e = 0.00022
gx = (anatomy(p + t * e, n)[0] - h) / e; gy = (anatomy(p + b * e, n)[0] - h) / e
img = bpy.data.images.load(f"{SRC}/nails.jpg"); iw, ih = img.size; px = np.array(img.pixels[:]).reshape(ih, iw, -1)[..., 0]
uo = um[mask]; nail = sstep(0.35, 0.7, px[np.clip((uo[:, 1] * ih).astype(int), 0, ih - 1), np.clip((uo[:, 0] * iw).astype(int), 0, iw - 1)])
gx *= 1 - nail; gy *= 1 - nail
mott = noise(p, 85, 1) * .6 + noise(p, 230, 2) * .4; pal = sstep(0.0, -0.6, n[:, 1])
col = np.array([0.80, 0.585, 0.475]) * (1 + (mott[:, None] - .5) * [.06, .10, .11])
col = col * (1 - pal[:, None] * [-.02, .03, .03]); bl = np.clip(blood + (mott - .5) * .35, 0, 1)[:, None]; col = col * (1 - bl * [.02, .15, .17])
col = col * (1 - vein[:, None] * [.05, .015, .005]) * (1 - np.clip(crease, 0, 1)[:, None] * [.20, .32, .36])
fre = sstep(.79, .84, noise(p, 300, 12)) * sstep(0, .5, n[:, 1]); col = col * (1 - fre[:, None] * [.018, .03, .035])
ncol = np.array([.85, .635, .56]) * (1 + (mott[:, None] - .5) * .05)
tipd = np.min([(tips[d] - p) @ FR[d][2][2] for d in "TIMRP"], axis=0); far = np.min([np.linalg.norm(p - tips[d], axis=1) for d in "TIMRP"], axis=0)
ncol = np.where((far < 0.0052)[:, None], [.90, .845, .77], ncol); col = col * (1 - nail[:, None]) + ncol * nail[:, None]
rough = np.clip(.50 + (mott - .5) * .16 + crease * .12 - blood * .05 + pal * .04, .3, .8) * (1 - nail) + .27 * nail

def spread(a, m, it=10):
    a, m = a.copy(), m.copy()
    for _ in range(it):
        s = np.zeros_like(a); c = np.zeros(m.shape)
        for dy, dx in ((0, 1), (1, 0), (0, -1), (-1, 0), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            mm = np.roll(m, (dy, dx), (0, 1)); s += np.roll(a, (dy, dx), (0, 1)) * mm[..., None]; c += mm
        f = ~m & (c > 0); a[f] = s[f] / c[f][:, None]; m |= f
    a[~m] = a[m].mean(0); return a
def image(vals, name, q):
    a = np.zeros((TEX, TEX, 3)); a[mask] = vals; a = spread(a, mask)
    im = bpy.data.images.new(name, TEX, TEX); im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(np.concatenate([np.clip(a, 0, 1), np.ones((TEX, TEX, 1))], 2).astype(np.float32).ravel())
    st = bpy.context.scene.render.image_settings; st.file_format = "WEBP"; st.quality = q; st.color_mode = "RGB"
    bpy.context.scene.view_settings.view_transform = "Raw"
    f = os.path.join(SRC, name + ".webp"); im.save_render(f, scene=bpy.context.scene); return open(f, "rb").read()
nrm = norm(np.stack([-gx, -gy, np.ones(len(gx))], 1)) * .5 + .5
IMG = [image(col, "col", 88), image(nrm, "nrm", 90), image(np.stack([np.ones(len(rough)), rough, np.zeros(len(rough))], 1), "orm", 80)]

# ---------------------------------------------------------------- cloth
def sleeve(name, z0, z1, r0, r1, n, rows, folds, thick, sag=0.0):
    """A tailored tube with a turned hem. Folds: (place along the arm, angle, slant, width, height), few and large."""
    th = np.arange(n) / n * 2 * np.pi; s = np.linspace(0, 1, rows); S, TH = np.meshgrid(s, th, indexing="ij"); zz = z0 + (z1 - z0) * S
    k = sstep(0, 1, S * .9 + .05); rx = r0[0] + (r1[0] - r0[0]) * k; ry = r0[1] + (r1[1] - r0[1]) * k; d = np.zeros_like(S)
    for zc, an, slant, width, high in folds:
        da = (TH - an + np.pi) % (2 * np.pi) - np.pi; u = (zz - zc - slant * da - .004 * np.sin(da * 2.1 + zc * 40)) / width
        # A soft ridge with a valley on the wrist side, and it dies out round the arm.
        d += high * (np.exp(-u ** 2) - .55 * np.exp(-(u + 1.5) ** 2 / 1.3)) * np.exp(-(da / 1.25) ** 2)
    d += sag * np.sin(TH * 2 + 1.1) * sstep(.05, .5, S)
    q = np.stack([np.cos(TH) * (rx + d) - .002, np.sin(TH) * (ry + d), zz], 2)
    c = np.array([-.002, 0, 0]); inn = lambda ring, t_, dz: ring - norm((ring - c) * [1, 1, 0]) * t_ + [0, 0, dz]
    q = np.concatenate([inn(q[0], thick, .018)[None], inn(q[0], thick, .0008)[None], inn(q[0], thick * .5, -.0005)[None], q]).reshape(-1, 3)
    m_ = rows + 3; per = 2 * np.pi * r0[0]
    # The seam needs its own column, or the weave would run backwards across it.
    q = np.concatenate([q.reshape(m_, n, 3), q.reshape(m_, n, 3)[:, :1]], 1).reshape(-1, 3); w = n + 1; tri = []
    for j in range(m_ - 1):
        for i in range(n): a = j * w + i; tri += [(a, a + 1, a + 1 + w), (a, a + 1 + w, a + w)]
    tri = np.array(tri); nn = normals(q, tri).reshape(m_, w, 3); e_ = norm(nn[:, 0] + nn[:, -1]); nn[:, 0] = nn[:, -1] = e_
    zrow = np.concatenate([[.018, .0008, -.0005], (z1 - z0) * s])
    uv = np.stack(np.broadcast_arrays((np.arange(w) / n * per / .1)[None], (zrow / .1)[:, None]), 2).reshape(-1, 2)
    print(name, "verts", len(q)); return q, nn.reshape(-1, 3), uv, tri
cuff = sleeve("cuff", .008, .046, (.0338, .0288), (.0345, .0295), 64, 10, [(.022, 1.2, .002, .008, .0005)], .0016, .0003)
suit = sleeve("suit", .021, .42, (.0405, .0355), (.064, .058), 72, 96, [(.088, 1.9, .012, .013, .0022), (.165, .7, -.016, .017, .0034), (.235, 2.4, .018, .019, .0042), (.30, 1.3, -.012, .02, .0045), (.19, 4.4, .014, .017, .003)], .0022, .0011)

# ---------------------------------------------------------------- one vertex per corner that differs in UV
key = {}; pv = []; tri = np.zeros_like(TV)
for a in range(len(TV)):
    for c in range(3):
        k_ = (TV[a, c], round(UV[TL[a, c], 0], 5), round(UV[TL[a, c], 1], 5))
        if k_ not in key: key[k_] = len(pv); pv.append((TV[a, c], TL[a, c]))
        tri[a, c] = key[k_]
pv = np.array(pv); order = np.argsort(-WT, 1)[:, :4]; ww = np.take_along_axis(WT, order, 1); ww /= ww.sum(1, keepdims=True)

bin_, views, accs = b"", [], []
def view(data):
    global bin_
    while len(bin_) % 4: bin_ += b"\0"
    views.append({"buffer": 0, "byteOffset": len(bin_), "byteLength": len(data)}); bin_ += data; return len(views) - 1
def acc(a, ct, ty, nrm_=False, mm=False):
    d = {"bufferView": view(a.tobytes()), "componentType": ct, "count": len(a), "type": ty}
    if nrm_: d["normalized"] = True
    if mm: d["min"], d["max"] = a.min(0).tolist(), a.max(0).tolist()
    accs.append(d); return len(accs) - 1
f32 = lambda a: np.asarray(a, np.float32)
n8 = lambda a: np.concatenate([np.round(a * 127), np.zeros((len(a), 1))], 1).astype(np.int8)
def nacc(a):
    d = n8(a); accs.append({"bufferView": view(d.tobytes()), "componentType": 5120, "normalized": True, "count": len(a), "type": "VEC3"}); views[-1]["byteStride"] = 4; return len(accs) - 1
idxacc = lambda t_: acc(t_.astype(np.uint16).ravel(), 5123, "SCALAR")
w8 = np.round(ww[pv[:, 0]] * 255).astype(int); w8[:, 0] += 255 - w8.sum(1)
UVg = UV[pv[:, 1]].copy(); UVg[:, 1] = 1 - UVg[:, 1]
meshes = [{"name": "Hand", "primitives": [{"material": 0, "indices": idxacc(tri), "attributes": {"POSITION": acc(f32(P[pv[:, 0]]), 5126, "VEC3", mm=True), "NORMAL": nacc(N[pv[:, 0]]), "TEXCOORD_0": acc(f32(UVg), 5126, "VEC2"),
    "JOINTS_0": acc(order[pv[:, 0]].astype(np.uint8), 5121, "VEC4"), "WEIGHTS_0": acc(w8.astype(np.uint8), 5121, "VEC4", True)}}]}]
for i, (nme, c) in enumerate((("Cuff", cuff), ("Sleeve", suit))):
    meshes.append({"name": nme, "primitives": [{"material": i + 1, "indices": idxacc(c[3]), "attributes": {"POSITION": acc(f32(c[0]), 5126, "VEC3", mm=True), "NORMAL": nacc(c[1]), "TEXCOORD_0": acc(f32(c[2]), 5126, "VEC2")}}]})
ibm = np.tile(np.eye(4, dtype=np.float32), (len(BONES), 1, 1))
for i, b_ in enumerate(BONES): ibm[i, 3, :3] = -heads[b_]
nodes = [{"name": "HandSkin", "mesh": 0, "skin": 0}, {"name": "Cuff", "mesh": 1}, {"name": "Sleeve", "mesh": 2}] + [{"name": b_, "translation": [float(v) for v in heads[b_]]} for b_ in BONES]
gl = {"asset": {"version": "2.0", "generator": "build_fp_hands.py", "extras": {"source": "MakeHuman base mesh, CC0 1.0"}}, "extensionsUsed": ["KHR_mesh_quantization", "EXT_texture_webp"], "extensionsRequired": ["KHR_mesh_quantization", "EXT_texture_webp"],
    "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes, "skins": [{"joints": list(range(3, len(nodes))), "inverseBindMatrices": acc(ibm, 5126, "MAT4")}],
    "images": [{"bufferView": view(d), "mimeType": "image/webp"} for d in IMG], "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
    "textures": [{"sampler": 0, "extensions": {"EXT_texture_webp": {"source": i}}} for i in range(3)],
    "materials": [{"name": "FPHandSkin", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicRoughnessTexture": {"index": 2}, "metallicFactor": 0}, "normalTexture": {"index": 1}}, {"name": "FPArmCuff", "pbrMetallicRoughness": {"metallicFactor": 0}}, {"name": "FPArmSuit", "pbrMetallicRoughness": {"metallicFactor": 0}}],
    "accessors": accs, "bufferViews": views, "buffers": [{"byteLength": 0}]}
while len(bin_) % 4: bin_ += b"\0"
gl["buffers"][0]["byteLength"] = len(bin_); js = json.dumps(gl, separators=(",", ":")).encode(); js += b" " * (-len(js) % 4)
open(OUT, "wb").write(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(bin_)) + struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(bin_), 0x004E4942) + bin_)

# ---------------------------------------------------------------- measurements for the grip solver
rig = {}
for i, d in enumerate("TIMRP"):
    js = [heads[f"{d}{k}"] for k in (1, 2, 3)] + [tips[d]]
    # Direction of the back of the digit, from the nail.
    near = np.linalg.norm(p - tips[d], axis=1) < .02; bk = norm((n[near] * nail[near, None]).sum(0))
    own = WT[:, [BONES.index(f"{d}{q}") for q in (1, 2, 3)]].sum(1) > .6; rad = []
    # Depth of the skin below the bones on the side that touches things.
    for k, t0 in ((0, .6), (1, .15), (2, .15), (2, .75)):
        a = js[k]; t_ = norm(js[k + 1] - a); up = bk if d == "T" else np.array([0, 1.0, 0]); up = norm(up - t_ * (up @ t_))
        q = P - a; al = q @ t_; m_ = own & (np.abs(al / np.linalg.norm(js[k + 1] - a) - t0) < .2) & (N @ up < -.75) & (np.linalg.norm(q - np.outer(al, t_), axis=1) < .022)
        rad.append(float(np.median(-(q[m_] @ up))) if m_.sum() > 2 else .0085)
    rig[d] = {"joints": [[round(float(v), 5) for v in j] for j in js], "radii": [round(v, 5) for v in rad], "back": [round(float(v), 4) for v in bk]}
pc = (np.abs(P[:, 0] - .005) < .022) & (P[:, 2] < -.082) & (P[:, 2] > -.1) & (N[:, 1] < -.6)
palm = round(float(-np.median(P[pc, 1])), 5)
open(RIG, "w").write("/** Written by scripts/blender/build_fp_hands.py: joints and skin radii of the hand model, metres, right hand space. */\nexport const HAND_RIG = " + json.dumps({"palm": palm, "digits": rig}, indent="\t") + " as const;\n")
print("verts", len(pv), "tris", len(tri), "tex", [len(d) for d in IMG], "glb", os.path.getsize(OUT), "palm", palm); print(json.dumps(rig))
