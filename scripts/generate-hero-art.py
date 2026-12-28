"""Renders the landing page hero artwork: one mountain lake, at night (dark theme) and at dawn (light theme).

Usage: python scripts/generate-hero-art.py [night] [dawn]   (needs numpy and Pillow; renders both by default)
"""

import sys
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

W, H = 2560, 1440
SS = 2  # supersampling, so ridge lines and trees stay smooth
SHORE = 0.80  # waterline, as a fraction of the height
OUT = Path(__file__).resolve().parent.parent / "apps/web/public/images"

THEMES = {
    "night": {
        "sky": [(0, "#070a18"), (0.28, "#141637"), (0.5, "#3b2658"), (0.66, "#8d3f62"), (0.76, "#e2714f"), (0.82, "#ffb46b")],
        "far": "#8a4a6b",
        "near": "#07080f",
        "haze": "#d8705a",
        "sun": "#ffd9a0",
        "glow": "#ff8a4c",
        "glow_strength": 0.60,
        "water_tint": "#0a0c1a",
        "water_mix": 0.34,
        "mist": 0.16,
        "stars": 900,
    },
    "dawn": {
        "sky": [(0, "#dfe9f3"), (0.28, "#f0ecec"), (0.5, "#fbe6d6"), (0.66, "#fdd3b4"), (0.76, "#fdbd92"), (0.82, "#ffd9ac")],
        "far": "#e9b9a6",
        "near": "#4a4761",
        "haze": "#ffe1c8",
        "sun": "#fffaf0",
        "glow": "#ffc38a",
        "glow_strength": 0.55,
        "water_tint": "#e9dfe4",
        "water_mix": 0.22,
        "mist": 0.32,
        "stars": 0,
    },
}


def rgb(hex_color):
    return np.array([int(hex_color[i : i + 2], 16) for i in (1, 3, 5)], dtype=np.float32) / 255


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def fbm(x, rng, octaves, gain=0.5):
    """1D fractal noise in about [-1, 1]; pointed crests read as mountains rather than hills."""
    total, amp, freq, norm = np.zeros_like(x), 1.0, 1.0, 0.0
    for _ in range(octaves):
        knots = rng.uniform(-1, 1, int(np.ceil(x.max() * freq)) + 3)
        total += amp * np.interp(x * freq, np.arange(len(knots)), knots)
        norm += amp
        amp *= gain
        freq *= 2.03
    return total / norm


def add_trees(top, rng, w, h, count, size):
    """Raises a ridge line with a fringe of pine silhouettes."""
    out = top.copy()
    xs = np.arange(w)
    for cx in rng.uniform(0, w, count):
        # Trees thin out toward the centre, which keeps the view open.
        edge = abs(cx / w - 0.5) * 2
        if rng.random() > 0.25 + edge:
            continue
        height = rng.uniform(0.45, 1) * size * h * (0.55 + 0.75 * edge)
        half = height * 0.19
        lo, hi = max(0, int(cx - half)), min(w, int(cx + half) + 1)
        if hi <= lo:
            continue
        d = np.abs(xs[lo:hi] - cx) / half
        body = 1 - d
        # Sawtooth boughs
        body = np.clip(body + 0.07 * (((d * 6) % 1) - 0.5) * (d > 0.05), 0, 1)
        base = top[min(w - 1, int(cx))] + 0.004 * h
        out[lo:hi] = np.minimum(out[lo:hi], base - body * height)
    return out


def render(theme):
    rng = np.random.default_rng(34)
    w, h = W * SS, H * SS
    shore = int(SHORE * h)
    y = np.linspace(0, 1, h, dtype=np.float32)[:shore, None]
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]

    stops = theme["sky"]
    sky = np.stack(
        [np.interp(y[:, 0], [s[0] for s in stops], [rgb(s[1])[c] for s in stops]) for c in range(3)], axis=-1
    ).astype(np.float32)
    img = np.repeat(sky[:, None, :], w, axis=1)

    # Sun and glow
    sx, sy = 0.5, 0.635
    aspect = w / h
    dist = np.sqrt(((x - sx) * aspect) ** 2 + (y - sy) ** 2)
    glow = (np.exp(-((dist / 0.36) ** 2)) * theme["glow_strength"])[..., None]
    img += (rgb(theme["glow"]) - img) * glow
    disc = smoothstep(0.0585, 0.0565, dist)[..., None]
    img += (rgb(theme["sun"]) - img) * disc
    del dist, glow, disc

    star_rng = np.random.default_rng(7)  # separate, so both themes get the same trees
    for _ in range(theme["stars"]):
        px, py = int(star_rng.uniform(0, w)), int(star_rng.uniform(0, 1) ** 1.5 * 0.5 * h)
        r = 1 if star_rng.random() < 0.8 else 2
        img[py : py + r + 1, px : px + r + 1] += star_rng.uniform(0.12, 0.75) * (1 - py / (0.55 * h))

    # Ridges, far to near
    layers = 6
    xs = x[0]
    far, near, haze = rgb(theme["far"]), rgb(theme["near"]), rgb(theme["haze"])
    for i in range(layers):
        t = i / (layers - 1)
        base = 0.655 + 0.125 * t
        amp = 0.115 - 0.055 * t
        line = fbm(xs * (3.2 + 2.2 * t) + i * 7.3, np.random.default_rng(100 + i), 9, 0.47)
        # A valley in the middle frames the sun, with peaks rising to the sides.
        valley = np.abs(xs - sx) * 2
        lift = 0.13 * (1 - 0.35 * t) * valley**1.25
        top = (base - amp * line * (0.45 + 0.75 * valley) - lift) * h
        top = np.minimum(top, (SHORE - 0.004) * h)
        if i >= layers - 2:
            top = add_trees(top, rng, w, h, 420 if i == layers - 1 else 520, 0.085 if i == layers - 1 else 0.04)
        rows = np.arange(shore, dtype=np.float32)[:, None]
        mask = np.clip(rows - top[None, :] + 0.5, 0, 1)[..., None]
        color = far + (near - far) * t**0.8
        # Mist pools at the foot of every ridge except the nearest.
        depth = np.clip((rows - top[None, :]) / (0.17 * h), 0, 1)[..., None]
        shade = color + (haze - color) * depth * 0.62 * (1 - t) ** 0.7
        img += (shade - img) * mask

    img = np.clip(img, 0, 1)

    # Lake: a compressed, rippled reflection
    wh = h - shore
    d = np.arange(wh, dtype=np.float32) / wh
    src = np.clip(shore - 1 - (np.arange(wh) * 1.9).astype(int), 0, shore - 1)
    water = np.empty((wh, w, 3), dtype=np.float32)
    cols = np.arange(w)
    for r in range(wh):
        k = d[r]
        wave = np.sin(r / (3.2 + 22 * k) + 2.2 * np.sin(cols / (w * 0.045) + r * 0.021))
        shift = (wave * (2 + 20 * k)).astype(int)
        rows = np.clip(src[r] + (wave * (1 + 16 * k)).astype(int), 0, shore - 1)
        water[r] = img[rows, np.clip(cols + shift, 0, w - 1)]
    tint = rgb(theme["water_tint"])
    water += (tint - water) * (theme["water_mix"] + 0.38 * d[:, None, None])
    # Sun path on the water
    ripple = np.sin(np.arange(wh) / (2.6 + 14 * d))[:, None] * 0.5 + 0.5
    path = np.exp(-(((x - sx) / (0.018 + 0.05 * d[:, None])) ** 2)) * ripple * 0.5 * (1 - 0.6 * d[:, None])
    water += (rgb(theme["sun"]) - water) * path[..., None]

    full = np.concatenate([img, water])
    # Soft band of mist over the waterline
    yy = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    band = np.exp(-(((yy - SHORE) / 0.016) ** 2)) * theme["mist"]
    full += (haze - full) * band

    out = Image.fromarray((np.clip(full, 0, 1) * 255).astype(np.uint8)).resize((W, H), Image.LANCZOS)
    # Bloom, then fine grain to stop the gradients from banding
    arr = np.asarray(out, dtype=np.float32) / 255
    bloom = np.asarray(out.filter(ImageFilter.GaussianBlur(26)), dtype=np.float32) / 255
    arr = 1 - (1 - arr) * (1 - 0.14 * np.clip(bloom - 0.35, 0, 1))
    arr += rng.normal(0, 0.008, (H, W, 1))
    return Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8))


def save(name):
    path = OUT / f"hero-{name}.webp"
    render(THEMES[name]).save(path, quality=84, method=6)
    print(path.name, path.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    names = sys.argv[1:] or list(THEMES)
    with Pool(len(names)) as pool:
        pool.map(save, names)
