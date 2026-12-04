# Tileable leather texture (generated, no photos): a network of creases at two scales,
# domain-warped so the cells look organic, plus fine pebble grain, lit like embossed leather.
# Output is grey around 128 so it can be laid over any color with "overlay".
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

N = 768
rng = np.random.default_rng(23)
yy, xx = np.mgrid[0:N, 0:N].astype(np.float64) / N  # 0..1 torus

def value_noise(freq, seed):
    r = np.random.default_rng(seed)
    g = r.random((freq, freq))
    x = xx * freq; y = yy * freq
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int)
    fx = x - x0; fy = y - y0
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy)
    x1 = (x0 + 1) % freq; y1 = (y0 + 1) % freq; x0 %= freq; y0 %= freq
    a = g[y0, x0] * (1 - fx) + g[y0, x1] * fx
    b = g[y1, x0] * (1 - fx) + g[y1, x1] * fx
    return a * (1 - fy) + b * fy

def fbm(freqs, seed):
    out = np.zeros((N, N)); amp = 1; tot = 0
    for i, f in enumerate(freqs):
        out += amp * value_noise(f, seed + i); tot += amp; amp *= 0.5
    return out / tot

def worley_edges(cells, warp, seed):
    r = np.random.default_rng(seed)
    pts = r.random((cells, 2))
    # tile 3x3 so distances wrap
    tiles = np.concatenate([pts + [dx, dy] for dx in (-1, 0, 1) for dy in (-1, 0, 1)])
    tree = cKDTree(tiles)
    wx = (fbm([4, 8, 16], seed + 10) - 0.5) * warp
    wy = (fbm([4, 8, 16], seed + 20) - 0.5) * warp
    q = np.stack([(xx + wx) % 1, (yy + wy) % 1], -1).reshape(-1, 2)
    d, _ = tree.query(q, k=2)
    e = (d[:, 1] - d[:, 0]).reshape(N, N)
    return e

big = worley_edges(80, 0.3, 1)
mid = worley_edges(300, 0.25, 3)
fine = worley_edges(1100, 0.18, 4)
small = worley_edges(6000, 0.05, 2)
# creases: thin valleys along cell borders; depth varies along each crease so they fade in and out
fade_big = np.clip(fbm([6, 12], 60) * 1.8 - 0.3, 0.3, 1)
fade_mid = np.clip(fbm([8, 16], 70) * 2.2 - 0.3, 0.1, 1)
fade_fine = np.clip(fbm([10, 20], 90) * 2.4 - 0.8, 0, 1)
crease_big = np.exp(-(big / 0.0075) ** 1.2) * fade_big
crease_mid = np.exp(-(mid / 0.0055) ** 1.2) * fade_mid
crease_fine = np.exp(-(fine / 0.0035) ** 1.2) * fade_fine
# pebble grain: tiny rounded bumps
pebble = np.clip(small / 0.008, 0, 1) ** 0.5
grain = fbm([192, 384], 40)
h = -1.0 * crease_big - 0.7 * crease_mid - 0.35 * crease_fine + 0.2 * pebble + 0.06 * grain
h += 0.35 * (fbm([3, 6], 50) - 0.5)
gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
strength = 4.0
nx, ny, nz = -gx * strength, -gy * strength, np.ones_like(h)
norm = np.sqrt(nx ** 2 + ny ** 2 + nz ** 2)
L = np.array([-0.5, -0.55, 0.67]); L /= np.linalg.norm(L)
shade = (nx * L[0] + ny * L[1] + nz * L[2]) / norm
flat = L[2]
sheen = (fbm([2, 4], 80) - 0.5) * 55  # broad soft light and dark areas
img = 128 + (shade - flat) * 170 - crease_big * 22 - crease_mid * 12 - crease_fine * 6 + sheen
img = np.clip(img, 0, 255).astype(np.uint8)
Image.fromarray(img, "L").save("/home/claude/gen/leather.png", optimize=True)
base = np.full((N * 2, N * 2, 3), (34, 26, 22), np.float64) / 255
t = np.tile(img, (2, 2)).astype(np.float64)[..., None] / 255
ov = np.where(base < 0.5, 2 * base * t, 1 - 2 * (1 - base) * (1 - t))
Image.fromarray((np.clip(ov, 0, 1) * 255).astype(np.uint8)).save("/home/claude/gen/preview.png")
