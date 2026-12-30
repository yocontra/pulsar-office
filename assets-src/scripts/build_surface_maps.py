"""Build the packed surface maps in web/public/textures/surfaces from CC0 scans plus procedural height fields.

  uv run --with pillow --with numpy --with scipy python assets-src/scripts/build_surface_maps.py <scan-dir> <out-dir>

<scan-dir> holds the unpacked ambientCG 2K-JPG sets Carpet012 and Terrazzo013 (fetch_textures.ts downloads them).
Detail maps: R,G = tangent normal xy, B = albedo factor in linear light (B / meanB has mean 1).
Prints the linear means that web/src/engine/materials/albedo.ts needs.
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

SCAN, OUT = sys.argv[1], sys.argv[2]
rng = np.random.default_rng(4)
os.makedirs(OUT, exist_ok=True)


def lin(c):
    c = np.asarray(c, np.float64) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055) * 255


def spectrum(n, lo, hi, ax=1.0, ay=1.0):
    """Periodic noise with feature size between lo and hi pixels; ax/ay stretch it. Zero mean, unit deviation."""
    f = np.fft.fft2(rng.standard_normal((n, n)))
    fy, fx = np.meshgrid(np.fft.fftfreq(n), np.fft.fftfreq(n), indexing="ij")
    r = np.hypot(fx * ax, fy * ay)
    band = np.exp(-((r * lo) ** 2) * 2) * (1 - np.exp(-((r * hi) ** 2) * 2))
    v = np.fft.ifft2(f * band).real
    return (v - v.mean()) / v.std()


def fbm(n, base, octaves=5, gain=0.55):
    v = sum(gain ** o * spectrum(n, base / 2 ** (o + 1), base / 2 ** o) for o in range(octaves))
    return (v - v.mean()) / v.std()


def normal_xy(h, strength):
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5 * strength
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5 * strength
    k = 1 / np.sqrt(gx * gx + gy * gy + 1)
    return -gx * k, gy * k  # image rows run down, so +v is -row


def save_detail(name, nx, ny, b, q):
    px = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, np.clip(b, 0, 1)], -1) * 255
    p = f"{OUT}/{name}.jpg"
    Image.fromarray(np.round(px).clip(0, 255).astype(np.uint8)).save(p, quality=q, subsampling=0, optimize=True)
    return float(np.asarray(Image.open(p))[..., 2].mean() / 255), os.path.getsize(p)


info = {}

# --- Mineral-fibre ceiling tile, 0.6 m = 1024 px (0.59 mm per px) ---
n = 1024
fibre = 0.5 * spectrum(n, 2, 7, 1, 2.2) + 0.5 * spectrum(n, 2, 7, 2.2, 1) + 0.6 * spectrum(n, 6, 26)
warp = spectrum(n, 9, 60)
fiss = spectrum(n, 5, 22, 0.55, 1.35) + 0.45 * warp
dens = 0.5 + 0.5 * np.tanh(spectrum(n, 60, 260))
worm = np.clip((fiss - (2.05 - 0.55 * dens)) / 0.5, 0, 1)
pins = np.zeros((n, n))
for rad, cnt in ((0.9, 5200), (1.5, 1500), (2.3, 260)):
    pt = np.zeros((n, n))
    pt[rng.integers(0, n, cnt), rng.integers(0, n, cnt)] = 1
    d = ndi.distance_transform_edt(np.tile(1 - pt, (3, 3)))[n : 2 * n, n : 2 * n]
    pins = np.maximum(pins, np.clip(rad + 0.5 - d, 0, 1))
holes = np.maximum(ndi.gaussian_filter(worm, 0.7, mode="wrap"), ndi.gaussian_filter(pins, 0.45, mode="wrap"))
h = fibre * 0.16 - holes * 3.4
nx, ny = normal_xy(h, 0.62)
b = (0.93 + 0.018 * fibre) * (1 - 0.78 * holes ** 0.8)
info["ceiling"] = save_detail("ceiling", nx, ny, b, 86)

# --- Roller-applied satin paint, 0.5 m = 1024 px (0.49 mm per px) ---
peel = spectrum(n, 5, 15) + 0.55 * spectrum(n, 11, 34) + 0.12 * spectrum(n, 2, 5)
peel = np.tanh(peel * 0.7)
nx, ny = normal_xy(peel, 0.34)
info["paint"] = save_detail("paint", nx, ny, 0.9 + 0.02 * peel + 0.006 * spectrum(n, 2, 4), 84)

# --- Carpet: Carpet012 scan, normals and yarn tone, 0.9 m = 1536 px ---
n = 1536
c = f"{SCAN}/Carpet012/Carpet012_2K-JPG_"
col = lin(Image.open(c + "Color.jpg").convert("RGB")).mean(-1)
ao = np.asarray(Image.open(c + "AmbientOcclusion.jpg").convert("L"), np.float64) / 255
hgt = np.asarray(Image.open(c + "Displacement.jpg").convert("L"), np.float64) / 255
flat = lambda v: v / ndi.gaussian_filter(v, 90, mode="wrap")  # remove the slow gradient that shows as repetition
tone = flat(col + 0.012) ** 0.62 * flat(ao + 0.12) ** 0.55 * (0.72 + 0.55 * np.clip(hgt + 0.5 - ndi.gaussian_filter(hgt, 90, mode="wrap"), 0, 1))
tone = np.clip(tone / tone.mean() * 0.42, 0, 1)
nm = np.asarray(Image.open(c + "NormalGL.jpg").convert("RGB"), np.float64) / 127.5 - 1
rs = lambda v: np.asarray(Image.fromarray(v.astype(np.float32)).resize((n, n), Image.LANCZOS))
nx, ny = (rs(nm[..., k] - ndi.gaussian_filter(nm[..., k], 90, mode="wrap")) for k in (0, 1))
info["carpet"] = save_detail("carpet", nx, ny, rs(tone), 82)

# --- Terrazzo: Terrazzo013 scan, muted to a 1970s marble mix ---
t = lin(Image.open(f"{SCAN}/Terrazzo013/Terrazzo013_2K-JPG_Color.jpg").convert("RGB"))
lum = (t @ np.array([0.2126, 0.7152, 0.0722]))[..., None]
warm = np.clip((t[..., :1] - t[..., 2:]) / (lum + 0.05), 0, 1)  # pink and rust chips lose most of their colour
t = lum + (t - lum) * (0.62 - 0.42 * warm)
t = np.where(lum < 0.06, 0.035 + t * 0.9, t)  # polished basalt is not pure black
t *= np.array([0.80, 0.795, 0.765])
p = f"{OUT}/terrazzo.jpg"
Image.fromarray(np.round(srgb(t)).astype(np.uint8)).save(p, quality=84, optimize=True)
info["terrazzo"] = (lin(Image.open(p)).reshape(-1, 3).mean(0).round(4).tolist(), os.path.getsize(p))

# --- Macro breakup: R slow tone, G scuffs and scratches, B old water stains (tide lines). Tileable ---
n = 512
rng = np.random.default_rng(9)
slow = np.clip(0.5 + fbm(n, 200) * 0.16, 0, 1)
scr = np.zeros((n, n))
for k in range(170):
    # Two families: long straight rubs from furniture and trolleys, short shallow arcs from shoes.
    rub = k % 3 == 0
    x, y, a = rng.uniform(0, n), rng.uniform(0, n), rng.normal(0, 0.07 if rub else 0.3)
    l, bend = (rng.uniform(40, 150), rng.normal(0, 0.0008)) if rub else (rng.uniform(5, 26), rng.normal(0, 0.006))
    s, amp = np.arange(0, l, 0.4), rng.uniform(0.12, 0.5) if rub else rng.uniform(0.2, 1)
    skip = 0.55 + 0.45 * np.sin(s * rng.uniform(0.15, 0.6) + rng.uniform(0, 6))  # the pressure is uneven along the mark
    px = (x + np.cos(a + bend * s) * s).astype(int) % n
    py = (y + np.sin(a + bend * s) * s).astype(int) % n
    for w in range(rng.integers(1, 4)):
        np.maximum.at(scr, ((py + w) % n, px), amp * skip * np.sin(np.pi * s / l) ** 0.5 * rng.uniform(0.4, 1))
scr = np.clip(ndi.gaussian_filter(scr, 0.55, mode="wrap") * 1.5, 0, 1)
f = spectrum(n, 24, 120) + 0.22 * spectrum(n, 6, 24)
rings = sum(w * np.exp(-(((f - k) / s) ** 2)) for k, s, w in ((0.9, 0.05, 1.0), (1.25, 0.04, 0.65), (1.7, 0.05, 0.45)))
stain = np.clip(0.75 * rings + 0.28 * np.clip((f - 0.85) * 2, 0, 1), 0, 1)
p = f"{OUT}/macro.jpg"
Image.fromarray((np.stack([slow, scr, stain], -1) * 255).astype(np.uint8)).save(p, quality=88, subsampling=0, optimize=True)
info["macro"] = ((np.asarray(Image.open(p)).reshape(-1, 3).mean(0) / 255).round(4).tolist(), os.path.getsize(p))
print(json.dumps(info, indent=1))
