"""
Procedural low-poly continent with 5 airports.

Run:  blender -b -P blender_scripts/generate_map.py
Out:  public/models/world_map.glb
      public/models/airports.json       (airport list, three.js coordinates)
      public/models/terrain.json        (height-field metadata, lakes, rivers)
      public/models/terrain_height.bin  (Float32 height grid used by the game physics)

Blender frame: +X east, +Y north, +Z up.  three.js after export: (x, y, z)_three = (x, z, -y)_blender.
Heading convention: degrees clockwise from north (+Y blender / -Z three).

The terrain is a regular grid whose cells are split along the (i,j)->(i+1,j+1) diagonal.
The game samples terrain_height.bin with exactly the same triangulation, so the physics
ground matches the rendered mesh to the millimetre (runway plateaus are exactly flat).
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import json  # noqa: E402
import math  # noqa: E402
import random  # noqa: E402
import struct  # noqa: E402
import bpy  # noqa: E402
from mathutils import Vector, noise  # noqa: E402
import common as C  # noqa: E402

# ----------------------------------------------------------------------------- constants
SIZE = 60000.0
HALF = SIZE / 2.0
N = 160                      # cells per side
CELL = SIZE / N              # 375 m
DIAG = CELL * math.sqrt(2.0)
SEABED = -40.0
SEED = 1947

# ---------------------------------------------------------------------------- palette
PAL = {
    "seabed_shallow": "#A99F7C", "seabed_deep": "#2C4350",
    "sand": "#CDBD93", "riverbank": "#9A9078",
    "grass": "#748A4B", "grass_dry": "#8B9258", "meadow": "#6E8447",
    "field": ["#869755", "#99965E", "#7E9150", "#8F8A5D", "#748C4D", "#94995F"],
    "urban": "#8C8A7C",
    "forest": "#46613A", "forest_dark": "#3C5534",
    "hill": "#62723F", "alpine": "#6D7650",
    "rock": "#6E6F6C", "rock_warm": "#7C766D", "scree": "#8A8780",
    "snow": "#E4E8EA",
    "airfield": "#7F9258",
}


def lin(h):
    return C.hex_linear(h)


def jitter(rgb, amount, key):
    f = 1.0 + amount * (hash_f(key) * 2.0 - 1.0)
    return (rgb[0] * f, rgb[1] * f, rgb[2] * f)


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def hash_f(k):
    """Deterministic 0..1 hash of an int/tuple."""
    x = hash(k) & 0xFFFFFFFF if not isinstance(k, int) else k & 0xFFFFFFFF
    x = (x ^ 61) ^ (x >> 16)
    x = (x + (x << 3)) & 0xFFFFFFFF
    x = x ^ (x >> 4)
    x = (x * 0x27D4EB2D) & 0xFFFFFFFF
    x = x ^ (x >> 15)
    return (x & 0xFFFFFF) / float(0xFFFFFF)


def hash2(i, j):
    return hash_f((i * 73856093) ^ (j * 19349663))


def smoothstep(e0, e1, x):
    t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


# ------------------------------------------------------------------------------ noise
def n3(x, y, z):
    return max(-1.0, min(1.0, 2.0 * noise.noise(Vector((x, y, z)), noise_basis="PERLIN_ORIGINAL")))


def fbm(x, y, octaves=5, z=0.0, gain=0.5):
    a, f, s, norm = 1.0, 1.0, 0.0, 0.0
    for i in range(octaves):
        s += a * n3(x * f, y * f, z + i * 17.13)
        norm += a
        a *= gain
        f *= 2.03
    return s / norm


def ridged(x, y, octaves=5, z=0.0):
    a, f, s, norm = 1.0, 1.0, 0.0, 0.0
    for i in range(octaves):
        r = 1.0 - abs(n3(x * f, y * f, z + i * 9.71))
        s += a * r * r
        norm += a
        a *= 0.5
        f *= 2.1
    return s / norm


# --------------------------------------------------------------------- continent design
# Normalised coordinates u = x / HALF (east), v = y / HALF (north)
BLOBS = [  # cx, cy, rx, ry, rot_deg
    (0.05, -0.10, 0.80, 0.55, 0.0),     # mainland
    (-0.60, -0.35, 0.28, 0.25, 0.0),    # western lobe
    (0.32, -0.66, 0.10, 0.26, -28.0),   # southern peninsula
    (0.60, 0.15, 0.35, 0.40, 0.0),      # eastern lobe
    (-0.20, 0.76, 0.36, 0.15, 15.0),    # northern island
    (0.56, 0.74, 0.09, 0.07, 0.0),      # islet NE
    (-0.80, 0.22, 0.07, 0.06, 0.0),     # islet W
]
CUTS = [(-0.33, -0.63, 0.15, 0.11, 0.0)]  # southern bay

ALPS = [(-0.55, -0.30), (-0.25, -0.40), (0.05, -0.38), (0.35, -0.30), (0.60, -0.18), (0.78, -0.02)]
NORTH_RIDGE = [(-0.52, 0.79), (-0.32, 0.86), (-0.12, 0.85)]
PLAINS = (-0.08, 0.22, 0.30, 0.22)   # cx, cy, rx, ry: flattened central lowland


def ellipse_field(u, v, cx, cy, rx, ry, rot):
    a = math.radians(rot)
    dx, dy = u - cx, v - cy
    x = dx * math.cos(a) + dy * math.sin(a)
    y = -dx * math.sin(a) + dy * math.cos(a)
    return 1.0 - math.sqrt((x / rx) ** 2 + (y / ry) ** 2)


def seg_dist(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    wx, wy = px - ax, py - ay
    L = vx * vx + vy * vy
    t = 0.0 if L == 0 else max(0.0, min(1.0, (wx * vx + wy * vy) / L))
    dx, dy = px - (ax + vx * t), py - (ay + vy * t)
    return math.sqrt(dx * dx + dy * dy)


def poly_dist(px, py, pts):
    return min(seg_dist(px, py, *pts[i], *pts[i + 1]) for i in range(len(pts) - 1))


def land_field(u, v):
    wu = u + 0.07 * fbm(u * 2.3 + 11.0, v * 2.3, 3, z=1.0)
    wv = v + 0.07 * fbm(u * 2.3, v * 2.3 + 7.0, 3, z=2.0)
    k = 10.0
    acc = sum(math.exp(k * ellipse_field(wu, wv, *b)) for b in BLOBS)
    s = math.log(acc) / k
    for c in CUTS:
        s = min(s, -ellipse_field(wu, wv, *c))
    s += 0.045 * fbm(u * 7.0, v * 7.0, 4, z=3.0)
    m = max(abs(u), abs(v))
    s -= 1.5 * smoothstep(0.80, 0.97, m)
    return s


def raw_height(u, v):
    s = land_field(u, v)
    if s < 0.0:
        return max(SEABED, -2.0 + s * 420.0), s
    base = -2.0 + 150.0 * smoothstep(0.0, 0.5, s)
    pe = ((u - PLAINS[0]) / PLAINS[2]) ** 2 + ((v - PLAINS[1]) / PLAINS[3]) ** 2
    hill_mask = 1.0 - 0.75 * math.exp(-pe)
    hills = (0.5 + 0.5 * fbm(u * 5.5, v * 5.5, 5, z=4.0)) * 150.0 * smoothstep(0.02, 0.3, s) * hill_mask
    d = poly_dist(u, v, ALPS)
    band = math.exp(-(d / 0.115) ** 2)
    foot = math.exp(-(d / 0.24) ** 2)
    r = ridged(u * 4.2, v * 4.2, 5, z=5.0)
    alps = band * (700.0 + 2300.0 * r ** 1.3) + foot * 220.0 * (0.5 + 0.5 * fbm(u * 3.0, v * 3.0, 3, z=6.0))
    d2 = poly_dist(u, v, NORTH_RIDGE)
    nb = math.exp(-(d2 / 0.07) ** 2)
    north = nb * (250.0 + 650.0 * ridged(u * 6.0, v * 6.0, 4, z=7.0))
    coast_fade = smoothstep(0.02, 0.25, s)
    return base + hills + (alps + north) * coast_fade, s


# ------------------------------------------------------------------------------ features
AIRPORTS = [
    dict(id="EVLM", name="Valmont International", u=-0.12, v=0.22, heading=63.0, length=3600.0,
         width=60.0, kind="hub"),
    dict(id="EPAU", name="Port Aurel Coastal", u=-0.665, v=-0.566, heading=95.0, length=2500.0,
         width=45.0, kind="coastal"),
    dict(id="EHFN", name="Hochfirn Alpine", u=0.13, v=-0.27, heading=75.0, length=1500.0,
         width=30.0, kind="mountain"),
    dict(id="ENHM", name="Nordholm Island", u=-0.05, v=0.735, heading=72.0, length=1900.0,
         width=40.0, kind="island"),
    dict(id="EKAB", name="Kastell Air Base", u=0.56, v=0.12, heading=160.0, length=3000.0,
         width=50.0, kind="military"),
]

LAKES = [  # u, v, radius (m)
    (-0.08, -0.17, 1400.0),
    (0.44, -0.07, 1000.0),
    (-0.28, 0.72, 650.0),
]

RIVERS = [  # list of (u, v); first point at a lake centre
    [(-0.08, -0.17), (-0.11, -0.06), (-0.04, 0.04), (0.08, 0.12), (0.12, 0.26), (0.06, 0.40),
     (0.03, 0.52), (0.02, 0.64)],
    [(0.44, -0.07), (0.40, 0.06), (0.36, 0.20), (0.34, 0.33), (0.37, 0.45), (0.40, 0.56), (0.42, 0.68)],
]

CITIES = [  # name, u, v, radius m, count, max height
    ("Valmont", -0.19, 0.35, 1400.0, 95, 110.0),
    ("Port Aurel", -0.55, -0.49, 900.0, 50, 45.0),
    ("Seehafen", -0.015, -0.12, 520.0, 24, 22.0),
    ("Hochfirn", 0.113, -0.206, 380.0, 14, 12.0),
    ("Nordholm", 0.045, 0.70, 500.0, 22, 18.0),
    ("Kastell", 0.665, 0.17, 450.0, 18, 16.0),
    ("Riverton", 0.30, 0.30, 450.0, 20, 18.0),
]

RUNWAY_Y = 0.03    # runway surface above plateau
TAXI_Y = 0.02
MARK_Y = 0.06


# ------------------------------------------------------------------------- grid helpers
def gx(i):
    return -HALF + i * CELL


def sample_grid(H, x, y):
    fx = (x + HALF) / CELL
    fy = (y + HALF) / CELL
    i = min(max(int(math.floor(fx)), 0), N - 1)
    j = min(max(int(math.floor(fy)), 0), N - 1)
    tx, ty = fx - i, fy - j
    h00, h10 = H[j][i], H[j][i + 1]
    h01, h11 = H[j + 1][i], H[j + 1][i + 1]
    if tx >= ty:
        return h00 + tx * (h10 - h00) + ty * (h11 - h10)
    return h00 + ty * (h01 - h00) + tx * (h11 - h01)


def chaikin(pts, it=3):
    for _ in range(it):
        out = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            out.append((a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25))
            out.append((a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75))
        out.append(pts[-1])
        pts = out
    return pts


def resample(pts, step):
    out = [pts[0]]
    acc = 0.0
    for a, b in zip(pts, pts[1:]):
        seg = math.dist(a, b)
        t = step - acc
        while t <= seg:
            f = t / seg
            out.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
            t += step
        acc = seg - (t - step)
    if math.dist(out[-1], pts[-1]) > step * 0.3:
        out.append(pts[-1])
    return out


# --------------------------------------------------------------------------- runway frame
class RunwayFrame:
    def __init__(self, ap):
        self.cx, self.cy = ap["x"], ap["y"]
        h = math.radians(ap["heading"])
        self.f = (math.sin(h), math.cos(h))
        self.r = (math.cos(h), -math.sin(h))

    def world(self, a, c):
        return (self.cx + a * self.f[0] + c * self.r[0], self.cy + a * self.f[1] + c * self.r[1])

    def local(self, x, y):
        dx, dy = x - self.cx, y - self.cy
        return dx * self.f[0] + dy * self.f[1], dx * self.r[0] + dy * self.r[1]


def airport_layout(ap):
    W, L = ap["width"], ap["length"]
    kind = ap["kind"]
    taxi_c = W / 2 + (150.0 if kind in ("hub", "military") else 95.0)
    apron_depth = {"hub": 150.0, "military": 120.0, "coastal": 100.0}.get(kind, 70.0)
    apron_len = {"hub": 700.0, "military": 650.0, "coastal": 420.0}.get(kind, 260.0)
    apron_c0 = taxi_c + 30.0
    apron_c1 = apron_c0 + apron_depth
    bld_c0 = apron_c1 + 15.0
    across = bld_c0 + 110.0
    along = L / 2 + 520.0
    return dict(taxi_c=taxi_c, apron=(apron_c0, apron_c1, apron_len), bld_c0=bld_c0,
                plateau=(along + DIAG + 20.0, across + DIAG + 20.0), blend=1300.0)


# ============================================================================ main build
def build():
    C.reset_scene()
    rng = random.Random(SEED)
    for ap in AIRPORTS:
        ap["x"], ap["y"] = ap["u"] * HALF, ap["v"] * HALF

    # ---------------------------------------------------------------- 1. raw height grid
    H = [[0.0] * (N + 1) for _ in range(N + 1)]
    S = [[0.0] * (N + 1) for _ in range(N + 1)]
    for j in range(N + 1):
        for i in range(N + 1):
            h, s = raw_height(gx(i) / HALF, gx(j) / HALF)
            H[j][i], S[j][i] = h, s

    # ---------------------------------------------------------------- 2. lakes
    lakes_out = []
    for (lu, lv, R) in LAKES:
        lx, ly = lu * HALF, lv * HALF
        ring_h = []
        for k in range(24):
            a = 2 * math.pi * k / 24
            ring_h.append(sample_grid(H, lx + math.cos(a) * R * 1.4, ly + math.sin(a) * R * 1.4))
        level = round(max(20.0, min(ring_h) - 6.0), 1)
        for j in range(N + 1):
            for i in range(N + 1):
                d = math.hypot(gx(i) - lx, gx(j) - ly)
                if d < R:
                    H[j][i] = level - 4.0 - 14.0 * (1.0 - (d / R) ** 2)
                elif d < R * 2.4:
                    w = 1.0 - smoothstep(R, R * 2.4, d)
                    H[j][i] = H[j][i] + ((level + 5.0 + (d - R) * 0.01) - H[j][i]) * w
        lakes_out.append(dict(x=lx, y=ly, radius=R + 250.0, level=level))

    # ---------------------------------------------------------------- 3. rivers
    rivers_out = []
    for ri, rpts in enumerate(RIVERS):
        pts = [(u * HALF, v * HALF) for (u, v) in rpts]
        pts = resample(chaikin(pts, 3), 110.0)
        lake = lakes_out[ri]
        W = []
        prev = lake["level"]
        for k, (x, y) in enumerate(pts):
            h = sample_grid(H, x, y)
            if math.hypot(x - lake["x"], y - lake["y"]) < lake["radius"]:
                wl = lake["level"]
            else:
                wl = min(prev, h - 4.0)
            wl = max(wl, -1.0)
            W.append(wl)
            prev = wl
        # carve the valley (nearest sample point per vertex)
        best = {}
        reach = 1400.0
        rc = int(reach / CELL) + 1
        for k, (x, y) in enumerate(pts):
            ci, cj = int((x + HALF) / CELL), int((y + HALF) / CELL)
            for j in range(max(0, cj - rc), min(N, cj + rc) + 1):
                for i in range(max(0, ci - rc), min(N, ci + rc) + 1):
                    d = math.hypot(gx(i) - x, gx(j) - y)
                    if d < reach and (d < best.get((i, j), (1e9,))[0]):
                        best[(i, j)] = (d, k)
        for (i, j), (d, k) in best.items():
            target = W[k] - 2.5 + max(0.0, d - 120.0) * 0.04
            in_lake = math.hypot(gx(i) - lake["x"], gx(j) - lake["y"]) < lake["radius"] - 250.0
            if not in_lake:
                H[j][i] = min(H[j][i], target)
        rivers_out.append(dict(points=[(x, y, w) for (x, y), w in zip(pts, W)], half_width=180.0))

    # ---------------------------------------------------------------- 4. airport plateaus
    for ap in AIRPORTS:
        fr = RunwayFrame(ap)
        lay = airport_layout(ap)
        ap["frame"], ap["layout"] = fr, lay
        samples = []
        L, Wd = ap["length"], ap["width"]
        for ka in range(-10, 11):
            for kc in range(-2, 3):
                x, y = fr.world(ka * L / 20.0, kc * (lay["bld_c0"] / 2.0))
                samples.append(sample_grid(H, x, y))
        samples.sort()
        elev = samples[len(samples) // 2]
        elev = max(elev, 8.0)
        if ap["kind"] == "coastal":
            elev = min(elev, 22.0)
        ap["elevation"] = round(elev, 1)
        pa, pc = lay["plateau"]
        bl = lay["blend"]
        for j in range(N + 1):
            for i in range(N + 1):
                a, c = fr.local(gx(i), gx(j))
                da = max(0.0, abs(a) - pa)
                dc = max(0.0, abs(c) - pc)
                d = math.hypot(da, dc)
                if d >= bl:
                    continue
                w = 1.0 if d == 0.0 else 1.0 - smoothstep(0.0, bl, d)
                H[j][i] = H[j][i] + (ap["elevation"] - H[j][i]) * w

    for j in range(N + 1):
        for i in range(N + 1):
            H[j][i] = max(SEABED, H[j][i])

    # sanity report
    for ap in AIRPORTS:
        fr = ap["frame"]
        hs = [sample_grid(H, *fr.world(a, c)) for a in (-ap["length"] / 2, 0, ap["length"] / 2)
              for c in (-ap["width"] / 2, ap["width"] / 2)]
        raw_s = land_field(ap["u"], ap["v"])
        print(f"[map] {ap['id']} elev={ap['elevation']} runway_h_range=({min(hs):.3f},{max(hs):.3f}) land={raw_s:.2f}")
    for lk in lakes_out:
        print(f"[map] lake level={lk['level']} r={lk['radius']}")

    # ---------------------------------------------------------------- 5. terrain mesh + colours
    def is_airfield(x, y):
        for ap in AIRPORTS:
            a, c = ap["frame"].local(x, y)
            pa, pc = ap["layout"]["plateau"]
            if abs(a) < pa + 150 and abs(c) < pc + 150:
                return True
        return False

    RIVER_INDEX.build(rivers_out)

    def near_river(x, y, maxd=320.0):
        return RIVER_INDEX.near(x, y, maxd)

    def terrain_color(x, y, h, slope, key):
        u, v = x / HALF, y / HALF
        if h < -0.3:
            return jitter(mix(lin(PAL["seabed_shallow"]), lin(PAL["seabed_deep"]), -h / 28.0), 0.03, key)
        if is_airfield(x, y) and slope < 0.05:
            return jitter(lin(PAL["airfield"]), 0.035, key)
        for (_, cu, cv, R, _, _) in CITIES:
            dcity = math.hypot(x - cu * HALF, y - cv * HALF)
            if dcity < R * 0.9 and slope < 0.2:
                return jitter(mix(lin(PAL["urban"]), lin(PAL["grass"]), dcity / R), 0.04, key)
        wl = near_river(x, y)
        if wl is not None and h < wl + 1.5:
            return jitter(lin(PAL["riverbank"]), 0.04, key)
        n_snow = 2050.0 + 260.0 * fbm(u * 9.0, v * 9.0, 2, z=21.0)
        if h > n_snow and slope < 0.62:
            return jitter(lin(PAL["snow"]), 0.02, key)
        if slope > 0.48 or h > 1750.0:
            rock = PAL["rock"] if hash_f(key) < 0.55 else PAL["rock_warm"]
            if h > n_snow - 200 and slope < 0.8:
                rock = PAL["scree"]
            return jitter(lin(rock), 0.05, key)
        if h < 7.0 and slope < 0.12:
            return jitter(lin(PAL["sand"]), 0.04, key)
        forest = fbm(u * 4.2, v * 4.2, 3, z=9.0)
        if h > 1150.0:
            return jitter(lin(PAL["alpine"]), 0.05, key)
        if forest > 0.18 and slope < 0.4:
            fc = PAL["forest"] if (forest + 0.12 * fbm(u * 30.0, v * 30.0, 2, z=13.0)) < 0.34 else PAL["forest_dark"]
            return jitter(lin(fc), 0.07, key)
        if h > 480.0 or slope > 0.25:
            return jitter(lin(PAL["hill"]), 0.05, key)
        if slope < 0.09 and h < 420.0:
            # farmland: rotated cell pattern
            ang = 0.45
            fx = (x * math.cos(ang) - y * math.sin(ang)) / 1150.0
            fy = (x * math.sin(ang) + y * math.cos(ang)) / 820.0
            cell = hash2(int(math.floor(fx)), int(math.floor(fy)))
            fields = PAL["field"]
            col = fields[int(cell * len(fields)) % len(fields)]
            return jitter(lin(col), 0.025, key)
        return jitter(lin(PAL["grass"] if hash_f(key) < 0.6 else PAL["meadow"]), 0.04, key)

    verts = []
    for j in range(N + 1):
        for i in range(N + 1):
            verts.append((gx(i), gx(j), H[j][i]))
    faces, cols = [], []

    def vid(i, j):
        return j * (N + 1) + i

    for j in range(N):
        for i in range(N):
            for tri in (((i, j), (i + 1, j), (i + 1, j + 1)), ((i, j), (i + 1, j + 1), (i, j + 1))):
                hs = [H[b][a] for (a, b) in tri]
                if max(hs) <= SEABED + 0.01:
                    continue
                p = [Vector(verts[vid(a, b)]) for (a, b) in tri]
                nrm = (p[1] - p[0]).cross(p[2] - p[0]).normalized()
                slope = 1.0 - nrm.z
                cx = sum(q.x for q in p) / 3.0
                cy = sum(q.y for q in p) / 3.0
                ch = sum(hs) / 3.0
                key = (i * 7919 + j * 104729 + (0 if tri[1] == (i + 1, j) else 1)) & 0xFFFFFFF
                faces.append([vid(a, b) for (a, b) in tri])
                cols.append(terrain_color(cx, cy, ch, slope * 1.6, key))
    # seabed plane under the culled deep-water cells
    base = len(verts)
    E = 120000.0
    verts += [(-E, -E, SEABED - 0.05), (E, -E, SEABED - 0.05), (E, E, SEABED - 0.05), (-E, E, SEABED - 0.05)]
    faces.append([base, base + 1, base + 2, base + 3])
    cols.append(lin(PAL["seabed_deep"]))

    mat_vc = C.material("Map_VC", "#FFFFFF", roughness=0.95, vertex_color=True)
    terrain = mesh_from(verts, faces, cols, "Terrain", mat_vc)
    print(f"[map] terrain tris={C.count_tris([terrain])}")

    # ---------------------------------------------------------------- 6. water
    water = C.MeshBuilder()
    mat_water = C.material("Water", "#2B4C66", roughness=0.22, metallic=0.0)
    W2 = 120000.0
    water.poly([(-W2, -W2, 0.0), (W2, -W2, 0.0), (W2, W2, 0.0), (-W2, W2, 0.0)], mat_water)
    for lk in lakes_out:
        segs = 28
        ctr = water.v((lk["x"], lk["y"], lk["level"]))
        ring = [water.v((lk["x"] + math.cos(2 * math.pi * k / segs) * lk["radius"],
                         lk["y"] + math.sin(2 * math.pi * k / segs) * lk["radius"], lk["level"]))
                for k in range(segs)]
        for k in range(segs):
            water.face([ctr, ring[k], ring[(k + 1) % segs]], mat_water)
    for rv in rivers_out:
        P = rv["points"]
        hw = rv["half_width"]
        left, right = [], []
        for k, (x, y, w) in enumerate(P):
            a = P[max(0, k - 1)]
            b = P[min(len(P) - 1, k + 1)]
            dx, dy = b[0] - a[0], b[1] - a[1]
            L = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / L, dx / L
            left.append(water.v((x + nx * hw, y + ny * hw, w)))
            right.append(water.v((x - nx * hw, y - ny * hw, w)))
        for k in range(len(P) - 1):
            water.face([right[k], right[k + 1], left[k + 1], left[k]], mat_water)
    fix_up(water)
    water.build("Water", recalc=False)

    # ---------------------------------------------------------------- 7. airports
    pave = C.MeshBuilder()
    mark = C.MeshBuilder()
    lights = C.MeshBuilder()
    blds = C.MeshBuilder()
    mat_pave = C.material("Pavement", "#FFFFFF", roughness=0.9, vertex_color=True)
    mat_mark = C.material("Marking", "#FFFFFF", roughness=0.7, vertex_color=True)
    mat_lw = C.material("Light_White", "#FFF4DE", emission="#FFF4DE", emission_strength=4.0)
    mat_lg = C.material("Light_Green", "#22C55E", emission="#22C55E", emission_strength=4.0)
    mat_lr = C.material("Light_Red", "#EF4444", emission="#EF4444", emission_strength=4.0)
    mat_la = C.material("Light_Amber", "#F59E0B", emission="#F59E0B", emission_strength=3.0)

    airports_json = []
    for ap in AIRPORTS:
        build_airport(ap, pave, mark, lights, blds, mat_pave, mat_mark, (mat_lw, mat_lg, mat_lr, mat_la), mat_vc, rng)
        h = math.radians(ap["heading"])
        d1 = int(round(ap["heading"] / 10.0)) % 36 or 36
        d2 = (d1 + 18 - 1) % 36 + 1
        airports_json.append({
            "id": ap["id"],
            "name": ap["name"],
            "position": [round(ap["x"], 2), round(ap["elevation"], 2), round(-ap["y"], 2)],
            "headingDeg": ap["heading"],
            "runwayLength": ap["length"],
            "runwayWidth": ap["width"],
            "elevation": ap["elevation"],
            "designator": f"{d1:02d}/{d2:02d}",
            "kind": ap["kind"],
            "forward": [round(math.sin(h), 6), 0.0, round(-math.cos(h), 6)],
        })

    # ---------------------------------------------------------------- 8. cities
    occupied = []
    for ap in AIRPORTS:
        pa, pc = ap["layout"]["plateau"]
        occupied.append(("rect", ap, pa + 200, pc + 200))
    city_count = 0
    for (name, cu, cv, R, count, hmax) in CITIES:
        city_count += build_city(blds, mat_vc, H, rng, cu * HALF, cv * HALF, R, count, hmax, occupied,
                                 rivers_out, lakes_out)
    print(f"[map] city buildings={city_count}")

    # ---------------------------------------------------------------- 9. trees
    trees = C.MeshBuilder()
    n_trees = build_trees(trees, mat_vc, H, rng, rivers_out, lakes_out)
    print(f"[map] trees={n_trees}")

    fix_up(pave)
    fix_up(mark)
    pave.build("Pavement", recalc=False, color_attr=True)
    mark.build("Markings", recalc=False, color_attr=True)
    lights.build("RunwayLights", recalc=False)
    blds.build("Buildings", recalc=False, color_attr=True)
    trees.build("Trees", recalc=False, color_attr=True)

    # ---------------------------------------------------------------- 10. export
    # Normals are omitted: the game renders the map with flatShading (derivative normals),
    # which keeps the download ~30 % smaller.
    path = C.export_glb("world_map.glb", normals=False)
    with open(os.path.join(C.MODELS_DIR, "airports.json"), "w") as f:
        json.dump(airports_json, f, indent=2)

    flat = []
    for j in range(N + 1):
        flat.extend(H[j])
    with open(os.path.join(C.MODELS_DIR, "terrain_height.bin"), "wb") as f:
        f.write(struct.pack("<%df" % len(flat), *flat))
    meta = {
        "size": SIZE,
        "cells": N,
        "resolution": N + 1,
        "cellSize": CELL,
        "originBlender": [-HALF, -HALF],
        "heightFile": "terrain_height.bin",
        "layout": "float32 little-endian, row j (blender y = -size/2 + j*cellSize, three z = -that), "
                  "column i (x = -size/2 + i*cellSize); cell split along (i,j)-(i+1,j+1)",
        "seaLevel": 0.0,
        "seabed": SEABED,
        "lakes": [{"x": round(l["x"], 1), "z": round(-l["y"], 1), "radius": l["radius"], "level": l["level"]}
                  for l in lakes_out],
        "rivers": [{"halfWidth": r["half_width"],
                    "points": [[round(x, 1), round(w, 2), round(-y, 1)] for (x, y, w) in r["points"]]}
                   for r in rivers_out],
    }
    with open(os.path.join(C.MODELS_DIR, "terrain.json"), "w") as f:
        json.dump(meta, f)
    print(f"[map] total tris={C.count_tris()} -> {path}")


# =========================================================================== mesh utils
def mesh_from(verts, faces, cols, name, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = False
    attr = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    flat = []
    for p, col in zip(me.polygons, cols):
        for _ in range(p.loop_total):
            flat.extend((col[0], col[1], col[2], 1.0))
    attr.data.foreach_set("color", flat)
    me.color_attributes.active_color = attr
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def fix_up(b):
    """Orient every face of a flat/decal builder so its normal points up (+Z)."""
    for fi, f in enumerate(b.faces):
        p = [b.verts[v] for v in f]
        n = Vector((0, 0, 0))
        for k in range(len(p)):
            a, c = p[k], p[(k + 1) % len(p)]
            n.z += (a.x - c.x) * (a.y + c.y)
        if n.z < 0:  # Newell z < 0 -> clockwise from above -> flip to face up
            b.faces[fi] = list(reversed(f))


def convex_face(b, pts, centre, mat, col):
    """Add a polygon of a convex shell oriented away from `centre`."""
    pts = [Vector(p) for p in pts]
    n = Vector((0, 0, 0))
    for k in range(len(pts)):
        a, c = pts[k], pts[(k + 1) % len(pts)]
        n.x += (a.y - c.y) * (a.z + c.z)
        n.y += (a.z - c.z) * (a.x + c.x)
        n.z += (a.x - c.x) * (a.y + c.y)
    fc = sum(pts, Vector((0, 0, 0))) / len(pts)
    if n.dot(fc - Vector(centre)) < 0:
        pts = list(reversed(pts))
    b.poly(pts, mat, col)


def prism(b, footprint, z0, z1, mat, col_wall, col_top=None, top=True):
    """Vertical prism over a convex footprint (list of (x,y))."""
    cx = sum(p[0] for p in footprint) / len(footprint)
    cy = sum(p[1] for p in footprint) / len(footprint)
    centre = (cx, cy, (z0 + z1) / 2)
    n = len(footprint)
    for k in range(n):
        a, c = footprint[k], footprint[(k + 1) % n]
        convex_face(b, [(a[0], a[1], z0), (c[0], c[1], z0), (c[0], c[1], z1), (a[0], a[1], z1)], centre, mat, col_wall)
    if top:
        convex_face(b, [(p[0], p[1], z1) for p in footprint], centre, mat, col_top or col_wall)


def rect_pts(cx, cy, w, d, ang):
    """Rectangle centred at (cx,cy), width w along local x, depth d along local y, rotated ang (rad)."""
    ca, sa = math.cos(ang), math.sin(ang)
    out = []
    for (lx, ly) in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)):
        out.append((cx + lx * ca - ly * sa, cy + lx * sa + ly * ca))
    return out


def gabled_house(b, cx, cy, w, d, z0, wall_h, roof_h, ang, mat, col_wall, col_roof):
    fp = rect_pts(cx, cy, w, d, ang)
    prism(b, fp, z0, z0 + wall_h, mat, col_wall, top=False)
    ca, sa = math.cos(ang), math.sin(ang)
    zt = z0 + wall_h
    # ridge along local x
    r0 = (cx - w / 2 * ca, cy - w / 2 * sa, zt + roof_h)
    r1 = (cx + w / 2 * ca, cy + w / 2 * sa, zt + roof_h)
    p = [(q[0], q[1], zt) for q in fp]
    centre = (cx, cy, zt + roof_h * 0.3)
    convex_face(b, [p[0], p[1], r1, r0], centre, mat, col_roof)
    convex_face(b, [p[2], p[3], r0, r1], centre, mat, col_roof)
    convex_face(b, [p[1], p[2], r1], centre, mat, col_wall)
    convex_face(b, [p[3], p[0], r0], centre, mat, col_wall)


def arch_shelter(b, cx, cy, length, span, height, z0, ang, mat, col):
    """Half-octagon arched hangar/shelter, axis along local y (length)."""
    ca, sa = math.cos(ang), math.sin(ang)
    prof = []
    for k in range(5):
        t = math.pi * k / 4
        prof.append((math.cos(t) * span / 2, math.sin(t) * height))
    centre = (cx, cy, z0 + height * 0.4)

    def P(lx, ly, z):
        return (cx + lx * ca - ly * sa, cy + lx * sa + ly * ca, z0 + z)

    for k in range(4):
        (x0, z0_), (x1, z1_) = prof[k], prof[k + 1]
        convex_face(b, [P(x0, -length / 2, z0_), P(x1, -length / 2, z1_), P(x1, length / 2, z1_),
                        P(x0, length / 2, z0_)], centre, mat, col)
    for ly in (-length / 2, length / 2):
        convex_face(b, [P(x, ly, z) for (x, z) in prof], centre, mat, col)


def cone(b, cx, cy, z0, radius, height, sides, mat, col, phase=0.0):
    apex = (cx, cy, z0 + height)
    base = [(cx + math.cos(phase + 2 * math.pi * k / sides) * radius,
             cy + math.sin(phase + 2 * math.pi * k / sides) * radius, z0) for k in range(sides)]
    centre = (cx, cy, z0 + height * 0.3)
    for k in range(sides):
        convex_face(b, [base[k], base[(k + 1) % sides], apex], centre, mat, col)


def flat_quad(b, fr, a0, a1, c0, c1, z, mat, col):
    pts = [fr.world(a0, c0), fr.world(a1, c0), fr.world(a1, c1), fr.world(a0, c1)]
    b.poly([(p[0], p[1], z) for p in pts], mat, col)


# ============================================================================ airports
SEG7 = {
    "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc",
    "5": "afgcd", "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg",
}


def draw_digit(b, fr, ch, a_base, c_left, h, w, t, up, z, mat, col):
    """7-segment digit. `up` = +1 -> digit reads toward +a, -1 reads toward -a (mirrored frame)."""
    segs = {
        "a": ((0, h), (w, h)), "b": ((w, h / 2), (w, h)), "c": ((w, 0), (w, h / 2)),
        "d": ((0, 0), (w, 0)), "e": ((0, 0), (0, h / 2)), "f": ((0, h / 2), (0, h)),
        "g": ((0, h / 2), (w, h / 2)),
    }
    for s in SEG7[ch]:
        (x0, y0), (x1, y1) = segs[s]
        if x0 == x1:  # vertical
            lx0, lx1, ly0, ly1 = x0 - t / 2, x0 + t / 2, y0 + t * 0.15, y1 - t * 0.15
        else:
            lx0, lx1, ly0, ly1 = x0 - t / 2, x1 + t / 2, y0 - t / 2, y0 + t / 2
        a0, a1 = a_base + up * ly0, a_base + up * ly1
        c0, c1 = c_left + up * lx0, c_left + up * lx1
        flat_quad(b, fr, min(a0, a1), max(a0, a1), min(c0, c1), max(c0, c1), z, mat, col)


def build_airport(ap, pave, mark, lights, blds, mat_pave, mat_mark, lmats, mat_vc, rng):
    fr, lay = ap["frame"], ap["layout"]
    E = ap["elevation"]
    L, W = ap["length"], ap["width"]
    kind = ap["kind"]
    mat_lw, mat_lg, mat_lr, mat_la = lmats
    asphalt = lin("#3A3D40")
    asphalt_taxi = lin("#46494C")
    concrete = lin("#8C8F91")
    white = lin("#D9DCDE")
    yellow = lin("#C9A43A")

    # --- runway / taxiways / apron
    flat_quad(pave, fr, -L / 2, L / 2, -W / 2, W / 2, E + RUNWAY_Y, mat_pave, asphalt)
    # blast pads (slightly lighter)
    for s in (-1, 1):
        a0, a1 = sorted((s * L / 2, s * (L / 2 + 60.0)))
        flat_quad(pave, fr, a0, a1, -W / 2 * 0.9, W / 2 * 0.9, E + TAXI_Y, mat_pave, asphalt_taxi)
    tc = lay["taxi_c"]
    tw = 23.0 if kind in ("hub", "military") else 16.0
    t_a0, t_a1 = -L / 2 + 60.0, L / 2 - 60.0
    flat_quad(pave, fr, t_a0, t_a1, tc - tw / 2, tc + tw / 2, E + TAXI_Y, mat_pave, asphalt_taxi)
    conns = [t_a0 + tw / 2, 0.0, t_a1 - tw / 2] if L > 2000 else [t_a0 + tw / 2, t_a1 - tw / 2]
    for ca in conns:
        flat_quad(pave, fr, ca - tw / 2, ca + tw / 2, W / 2, tc - tw / 2, E + TAXI_Y, mat_pave, asphalt_taxi)
    ac0, ac1, alen = lay["apron"]
    flat_quad(pave, fr, -alen / 2, alen / 2, ac0, ac1, E + TAXI_Y, mat_pave, concrete)
    flat_quad(pave, fr, -40, 40, tc + tw / 2, ac0, E + TAXI_Y, mat_pave, asphalt_taxi)
    # taxiway centre line
    flat_quad(mark, fr, t_a0, t_a1, tc - 0.3, tc + 0.3, E + MARK_Y, mat_mark, yellow)
    for ca in conns:
        flat_quad(mark, fr, ca - 0.3, ca + 0.3, W / 2 + 4, tc - 0.3, E + MARK_Y, mat_mark, yellow)

    # --- runway markings
    stripe_n = 8 if W >= 60 else 6 if W >= 45 else 4 if W >= 30 else 3
    edge_w = 0.9
    for side in (-1, 1):
        flat_quad(mark, fr, -L / 2 + 2, L / 2 - 2, side * (W / 2 - 0.6) - edge_w / 2,
                  side * (W / 2 - 0.6) + edge_w / 2, E + MARK_Y, mat_mark, white)
    d1 = int(round(ap["heading"] / 10.0)) % 36 or 36
    d2 = (d1 + 18 - 1) % 36 + 1
    digit_h = max(9.0, min(18.0, W * 0.3))
    digit_w = digit_h * 0.5
    digit_t = digit_h * 0.13
    for end, desig in ((-1, d1), (1, d2)):
        up = -end  # approaching the -L/2 end means travelling +a
        thr = end * L / 2
        # threshold piano keys
        a_s0 = thr - end * 6.0
        a_s1 = a_s0 - end * 30.0
        usable = W / 2 - 3.0
        step = (usable - 3.0) / max(1, stripe_n - 1)
        for side in (-1, 1):
            for k in range(stripe_n):
                c = side * (3.0 + k * step)
                flat_quad(mark, fr, min(a_s0, a_s1), max(a_s0, a_s1), c - 0.9, c + 0.9, E + MARK_Y, mat_mark, white)
        # designator
        txt = f"{desig:02d}"
        a_base = a_s1 - end * 12.0
        gap = digit_h * 0.28
        total_w = 2 * digit_w + gap
        c_left = -up * total_w / 2
        for k, ch in enumerate(txt):
            draw_digit(mark, fr, ch, a_base, c_left + up * k * (digit_w + gap), digit_h, digit_w, digit_t, up,
                       E + MARK_Y, mat_mark, white)
        # aiming point
        if L >= 1800:
            a0 = thr - end * 300.0
            a1 = a0 - end * 45.0
            for side in (-1, 1):
                c = side * (W / 4 + 1.0)
                flat_quad(mark, fr, min(a0, a1), max(a0, a1), c - W / 16, c + W / 16, E + MARK_Y, mat_mark, white)
        # threshold & end lights
        for k in range(int(W / 4) + 1):
            c = -W / 2 + k * 4.0
            light(lights, fr.world(thr + end * 3.0, c), E, mat_lg)
    # centre line
    a = -L / 2 + 36.0 + 12.0 + digit_h + 20.0
    while a + 30.0 < L / 2 - (36.0 + 12.0 + digit_h + 20.0):
        flat_quad(mark, fr, a, a + 30.0, -0.45, 0.45, E + MARK_Y, mat_mark, white)
        a += 50.0
    # edge lights
    n = int(L / 60.0)
    for k in range(n + 1):
        aa = -L / 2 + k * L / n
        for side in (-1, 1):
            light(lights, fr.world(aa, side * (W / 2 + 1.5)), E, mat_lw)
    # approach lights (primary end)
    for k in range(1, 8):
        aa = -L / 2 - 60.0 * k
        for c in (-8.0, -4.0, 0.0, 4.0, 8.0) if k % 2 else (-2.0, 0.0, 2.0):
            light(lights, fr.world(aa, c), E, mat_lw, size=1.4)
    # taxiway edge lights (blue would be real; amber keeps the palette restrained)
    a = t_a0
    while a <= t_a1:
        for s in (-1, 1):
            light(lights, fr.world(a, tc + s * (tw / 2 + 1.0)), E, mat_la, size=0.7)
        a += 120.0

    # --- buildings
    bc = lay["bld_c0"]
    ang = math.atan2(fr.r[1], fr.r[0])  # local x axis of buildings = runway 'right' direction
    wall = lin("#C9C6BE")
    wall2 = lin("#B8B5AC")
    roof = lin("#5C6064")
    glass = lin("#2A333B")
    hangar = lin("#9DA2A6")
    mil = lin("#6F7564")

    def box_at(a, c, w_across, d_along, h, col, top=None):
        x, y = fr.world(a, c)
        prism(blds, rect_pts(x, y, w_across, d_along, ang), E - 1.0, E + h, mat_vc, col, top or col)

    def tower(a, c, h):
        x, y = fr.world(a, c)
        shaft = [(x + math.cos(2 * math.pi * k / 8) * 4.0, y + math.sin(2 * math.pi * k / 8) * 4.0) for k in range(8)]
        prism(blds, shaft, E - 1.0, E + h, mat_vc, wall, wall)
        cab = [(x + math.cos(2 * math.pi * k / 10 + 0.3) * 7.5, y + math.sin(2 * math.pi * k / 10 + 0.3) * 7.5)
               for k in range(10)]
        prism(blds, cab, E + h, E + h + 5.0, mat_vc, glass, glass)
        roofp = [(x + math.cos(2 * math.pi * k / 10 + 0.3) * 8.3, y + math.sin(2 * math.pi * k / 10 + 0.3) * 8.3)
                 for k in range(10)]
        prism(blds, roofp, E + h + 5.0, E + h + 6.2, mat_vc, roof, roof)

    if kind == "hub":
        box_at(0.0, bc + 25.0, 45.0, 360.0, 14.0, wall, roof)              # terminal
        box_at(0.0, bc + 2.0, 6.0, 340.0, 9.0, glass, glass)               # glass facade band
        for k, a in enumerate((-330.0, 330.0)):
            box_at(a, bc + 15.0, 30.0, 40.0, 7.0, wall2, roof)               # piers
        for a in (-560.0, -470.0, 470.0):
            x, y = fr.world(a, bc + 45.0)
            arch_shelter(blds, x, y, 70.0, 64.0, 24.0, E - 1.0, ang + math.pi / 2, mat_vc, hangar)
        tower(-230.0, bc + 70.0, 46.0)
        for k in range(6):
            box_at(620.0 + k * 0.0, bc + 20.0 + k * 22.0, 18.0, 60.0, 6.0, wall2, roof)  # cargo sheds
    elif kind == "military":
        for k in range(6):
            a = -300.0 + k * 75.0
            x, y = fr.world(a, bc + 30.0)
            arch_shelter(blds, x, y, 36.0, 26.0, 10.5, E - 1.0, ang + math.pi / 2, mat_vc, mil)
        for a in (260.0, 360.0):
            x, y = fr.world(a, bc + 40.0)
            arch_shelter(blds, x, y, 60.0, 56.0, 21.0, E - 1.0, ang + math.pi / 2, mat_vc, hangar)
        tower(-420.0, bc + 50.0, 26.0)
        for k in range(5):
            box_at(-560.0 + k * 0.0, bc + 10.0 + k * 20.0, 12.0, 50.0, 5.0, mil, roof)
    elif kind == "coastal":
        box_at(0.0, bc + 18.0, 30.0, 150.0, 10.0, wall, roof)
        box_at(0.0, bc + 1.5, 4.0, 140.0, 6.0, glass, glass)
        for a in (-190.0, 180.0):
            x, y = fr.world(a, bc + 35.0)
            arch_shelter(blds, x, y, 50.0, 46.0, 17.0, E - 1.0, ang + math.pi / 2, mat_vc, hangar)
        tower(110.0, bc + 45.0, 24.0)
    else:  # mountain / island
        box_at(0.0, bc + 14.0, 20.0, 60.0, 7.0, wall, roof)
        x, y = fr.world(-90.0, bc + 25.0)
        arch_shelter(blds, x, y, 36.0, 34.0, 12.0, E - 1.0, ang + math.pi / 2, mat_vc, hangar)
        tower(70.0, bc + 25.0, 13.0 if kind == "mountain" else 16.0)

    # windsock
    wx, wy = fr.world(-L / 2 + 280.0, -(W / 2 + 70.0))
    prism(blds, [(wx + math.cos(2 * math.pi * k / 4) * 0.4, wy + math.sin(2 * math.pi * k / 4) * 0.4) for k in range(4)],
          E - 0.5, E + 9.0, mat_vc, lin("#C9CDD1"))
    sock_dir = (fr.f[0], fr.f[1])
    sx, sy = wx + sock_dir[0] * 3.0, wy + sock_dir[1] * 3.0
    _sock(blds, (wx, wy, E + 8.4), (sx, sy, E + 8.0), mat_vc, lin("#D9862B"))


def _sock(b, p0, p1, mat, col):
    p0, p1 = Vector(p0), Vector(p1)
    axis = (p1 - p0).normalized()
    u = axis.cross(Vector((0, 0, 1))).normalized()
    w = axis.cross(u).normalized()
    ring = [p0 + (u * math.cos(2 * math.pi * k / 6) + w * math.sin(2 * math.pi * k / 6)) * 0.6 for k in range(6)]
    centre = (p0 + p1) / 2
    for k in range(6):
        convex_face(b, [ring[k], ring[(k + 1) % 6], p1], centre, mat, col)
    convex_face(b, ring, centre, mat, col)


def light(b, xy, E, mat, size=1.0):
    x, y = xy
    s = size * 0.5
    base = [(x - s, y - s, E), (x + s, y - s, E), (x + s, y + s, E), (x - s, y + s, E)]
    apex = (x, y, E + size * 0.9)
    centre = (x, y, E + size * 0.25)
    for k in range(4):
        convex_face(b, [base[k], base[(k + 1) % 4], apex], centre, mat, None)


# ============================================================================ cities
def build_city(b, mat, H, rng, cx, cy, R, count, hmax, occupied, rivers, lakes):
    walls = [lin(c) for c in ("#D8D2C4", "#CFC6B4", "#BDB3A1", "#A9A9A3", "#C4B9A6", "#B9AE9C")]
    roofs = [lin(c) for c in ("#5E6266", "#8E5A46", "#6B5B4E", "#4F5356", "#7E5244")]
    tower_cols = [lin(c) for c in ("#5C6670", "#6E7882", "#8E9496")]
    ang = rng.uniform(0, math.pi)
    grid = 62.0 if hmax > 40 else 46.0
    placed = 0
    used = set()
    tries = 0
    while placed < count and tries < count * 30:
        tries += 1
        r = R * math.sqrt(rng.random())
        t = rng.uniform(0, 2 * math.pi)
        lx, ly = r * math.cos(t), r * math.sin(t)
        gi, gj = round(lx / grid), round(ly / grid)
        if (gi, gj) in used:
            continue
        lx, ly = gi * grid + rng.uniform(-6, 6), gj * grid + rng.uniform(-6, 6)
        x = cx + lx * math.cos(ang) - ly * math.sin(ang)
        y = cy + lx * math.sin(ang) + ly * math.cos(ang)
        if blocked(x, y, occupied, rivers, lakes):
            continue
        fp_w = rng.uniform(16, 30)
        fp_d = rng.uniform(14, 24)
        corners = rect_pts(x, y, fp_w, fp_d, ang)
        hs = [sample_grid(H, px, py) for (px, py) in corners]
        if min(hs) < 1.0 or max(hs) - min(hs) > 9.0:
            continue
        used.add((gi, gj))
        z0 = min(hs) - 1.5
        centre_f = 1.0 - r / R
        key = int(x * 13 + y * 7)
        if hmax > 40 and centre_f > 0.55 and rng.random() < 0.45:
            h = rng.uniform(0.45, 1.0) * hmax * centre_f
            prism(b, rect_pts(x, y, fp_w * 1.2, fp_w * 1.2, ang), z0, z0 + max(h, 30.0), mat,
                  tower_cols[key % 3], lin("#4C5054"))
        elif hmax > 20 and centre_f > 0.3 and rng.random() < 0.6:
            h = rng.uniform(10.0, 24.0) * (0.6 + centre_f)
            prism(b, corners, z0, z0 + h, mat, walls[key % len(walls)], roofs[(key // 7) % len(roofs)])
        else:
            gabled_house(b, x, y, fp_w * 0.8, fp_d * 0.7, z0, rng.uniform(5.0, 8.0), rng.uniform(3.0, 5.5),
                         ang, mat, walls[key % len(walls)], roofs[(key // 5) % len(roofs)])
        placed += 1
    return placed


def blocked(x, y, occupied, rivers, lakes):
    for kind, ap, pa, pc in occupied:
        a, c = ap["frame"].local(x, y)
        if abs(a) < pa and abs(c) < pc:
            return True
    for lk in lakes:
        if math.hypot(x - lk["x"], y - lk["y"]) < lk["radius"] + 120.0:
            return True
    return RIVER_INDEX.near(x, y, 330.0) is not None


class _RiverIndex:
    """Bucketed river sample points for fast proximity queries."""
    B = 500.0

    def __init__(self):
        self.cells = {}

    def build(self, rivers):
        self.cells = {}
        for rv in rivers:
            for (x, y, w) in rv["points"]:
                self.cells.setdefault((int(x // self.B), int(y // self.B)), []).append((x, y, w))

    def near(self, x, y, maxd):
        ci, cj = int(x // self.B), int(y // self.B)
        r = int(maxd // self.B) + 1
        for i in range(ci - r, ci + r + 1):
            for j in range(cj - r, cj + r + 1):
                for (px, py, w) in self.cells.get((i, j), ()):
                    if math.hypot(px - x, py - y) < maxd:
                        return w
        return None


RIVER_INDEX = _RiverIndex()


# ============================================================================== trees
def build_trees(b, mat, H, rng, rivers, lakes):
    conifer = [lin(c) for c in ("#3E5A3B", "#365234", "#46623F")]
    leaf = [lin(c) for c in ("#5A7440", "#4F6A3A", "#66804A", "#6D7A3E")]
    trunk = lin("#5B4A3A")
    occupied = [("rect", ap, ap["layout"]["plateau"][0] + 60, ap["layout"]["plateau"][1] + 60) for ap in AIRPORTS]
    city_zone = [(cu * HALF, cv * HALF, R + 150) for (_, cu, cv, R, _, _) in CITIES]
    clusters = 0
    trees = 0
    tries = 0
    while clusters < 110 and tries < 6000:
        tries += 1
        x = rng.uniform(-HALF * 0.85, HALF * 0.85)
        y = rng.uniform(-HALF * 0.85, HALF * 0.85)
        u, v = x / HALF, y / HALF
        h = sample_grid(H, x, y)
        if h < 12.0 or h > 1550.0:
            continue
        forest = fbm(u * 4.2, v * 4.2, 3, z=9.0)
        near_ap = any(abs(ap["frame"].local(x, y)[1]) < ap["layout"]["plateau"][1] + 1500 and
                      abs(ap["frame"].local(x, y)[0]) < ap["layout"]["plateau"][0] + 600 for ap in AIRPORTS)
        if forest < 0.12 and not (near_ap and rng.random() < 0.5):
            continue
        if any(math.hypot(x - c[0], y - c[1]) < c[2] for c in city_zone):
            continue
        if blocked(x, y, occupied, rivers, lakes):
            continue
        clusters += 1
        n = rng.randint(6, 12)
        for _ in range(n):
            r = 260.0 * math.sqrt(rng.random())
            t = rng.uniform(0, 2 * math.pi)
            tx, ty = x + r * math.cos(t), y + r * math.sin(t)
            if blocked(tx, ty, occupied, rivers, lakes):
                continue
            hz = [sample_grid(H, tx + dx, ty + dy) for dx, dy in ((-4, -4), (4, -4), (0, 5))]
            if min(hz) < 3.0 or max(hz) - min(hz) > 5.0:
                continue
            z0 = min(hz) - 0.5
            k = int(tx * 3 + ty * 5)
            scale = rng.uniform(0.75, 1.3)
            if h > 650.0 or (forest > 0.3 and rng.random() < 0.5):
                th, tr = 26.0 * scale, 6.0 * scale
                cone(b, tx, ty, z0 + 3.5 * scale, tr, th, 6, mat, conifer[k % 3], phase=rng.uniform(0, 1))
                prism(b, [(tx + math.cos(2 * math.pi * q / 3) * 0.9, ty + math.sin(2 * math.pi * q / 3) * 0.9) for q in range(3)],
                      z0, z0 + 4.0 * scale, mat, trunk, top=False)
            else:
                cr = 7.5 * scale
                zc = z0 + 6.0 * scale + cr
                octa(b, tx, ty, zc, cr, cr * 1.15, mat, leaf[k % len(leaf)], rng.uniform(0, 1))
                prism(b, [(tx + math.cos(2 * math.pi * q / 3) * 0.9, ty + math.sin(2 * math.pi * q / 3) * 0.9) for q in range(3)],
                      z0, z0 + 6.5 * scale, mat, trunk, top=False)
            trees += 1
    return trees


def octa(b, x, y, z, r, rz, mat, col, phase):
    ring = [(x + math.cos(phase + 2 * math.pi * k / 5) * r, y + math.sin(phase + 2 * math.pi * k / 5) * r, z)
            for k in range(5)]
    top, bot = (x, y, z + rz), (x, y, z - rz * 0.8)
    centre = (x, y, z)
    for k in range(5):
        convex_face(b, [ring[k], ring[(k + 1) % 5], top], centre, mat, col)
        convex_face(b, [ring[(k + 1) % 5], ring[k], bot], centre, mat, col)


if __name__ == "__main__":
    build()
