"""
Ruhr area map centred on Gelsenkirchen, built from real data.

Run:  blender -b -P blender_scripts/generate_map.py
In:   blender_scripts/data/ruhr/elevation.{json,bin}   (fetch_elevation.py, SRTM via Terrain Tiles)
      blender_scripts/data/ruhr/airports.json          (osm_extract.py, runways from OpenStreetMap)
      blender_scripts/data/ruhr/gelsenkirchen.json     (osm_extract.py, city boundary)
Out:  public/models/world_map.glb       terrain (coarse + fine grid), runways, markings, lights
      public/models/airports.json       airport list, three.js coordinates
      public/models/terrain.json        terrain + texture + data layout
      public/models/terrain_height.bin  Float32 heights (coarse grid, then fine grid)

Ground colours come from the OSM ground textures (ground_near.jpg / ground_far.jpg) that the
game projects onto the terrain from above; buildings come from buildings.bin and are built at
runtime in tiles with levels of detail (src/engine/City.ts).

Blender frame: +X east, +Y north, +Z up.  three.js: (x, y, z)_three = (x, z, -y)_blender.
Both grids split every cell along the (i,j)->(i+1,j+1) diagonal; the game samples the same
triangles, so the physics ground matches the rendered mesh exactly.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import json  # noqa: E402
import math  # noqa: E402
import struct  # noqa: E402
import bpy  # noqa: E402,F401
from mathutils import Vector  # noqa: E402
import common as C  # noqa: E402
import geo  # noqa: E402

DATA = os.path.join(C.ROOT, "blender_scripts", "data", "ruhr")
RUNWAY_Y = 0.03    # runway surface above the flattened terrain
MARK_Y = 0.06
FLAT_R = 900.0     # coarse vertices this close to a runway are exactly at field elevation
BLEND_R = 2300.0   # ... blending back to the real terrain by this distance
SEAM_BLEND = 1500.0


def lin(h):
    return C.hex_linear(h)


def smoothstep(e0, e1, x):
    t = min(max((x - e0) / (e1 - e0), 0.0), 1.0)
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------------------ grids
class Grid:
    def __init__(self, x0, y0, size, cells, H):
        self.x0, self.y0, self.size, self.n = x0, y0, size, cells
        self.cs = size / cells
        self.H = H  # H[j][i], j = south -> north

    def x(self, i):
        return self.x0 + i * self.cs

    def y(self, j):
        return self.y0 + j * self.cs

    def contains(self, x, y):
        return self.x0 <= x <= self.x0 + self.size and self.y0 <= y <= self.y0 + self.size

    def sample(self, x, y):
        fx = (x - self.x0) / self.cs
        fy = (y - self.y0) / self.cs
        i = min(max(int(math.floor(fx)), 0), self.n - 1)
        j = min(max(int(math.floor(fy)), 0), self.n - 1)
        tx, ty = fx - i, fy - j
        H = self.H
        h00, h10 = H[j][i], H[j][i + 1]
        h01, h11 = H[j + 1][i], H[j + 1][i + 1]
        if tx >= ty:
            return h00 + tx * (h10 - h00) + ty * (h11 - h10)
        return h00 + ty * (h01 - h00) + tx * (h11 - h01)

    def flat(self):
        out = []
        for row in self.H:
            out.extend(row)
        return out


def load_elevation():
    meta = json.load(open(os.path.join(DATA, "elevation.json")))
    raw = open(os.path.join(DATA, "elevation.bin"), "rb").read()
    nc = meta["coarse"]["cells"] + 1
    nf = meta["fine"]["cells"] + 1
    vals = struct.unpack("<%df" % (nc * nc + nf * nf), raw)
    coarse = [list(vals[j * nc:(j + 1) * nc]) for j in range(nc)]
    off = nc * nc
    fine = [list(vals[off + j * nf:off + (j + 1) * nf]) for j in range(nf)]
    cg = Grid(-geo.HALF, -geo.HALF, 2 * geo.HALF, meta["coarse"]["cells"], coarse)
    fm = meta["fine"]
    fg = Grid(fm["x0"], fm["y0"], fm["size"], fm["cells"], fine)
    return cg, fg


# ------------------------------------------------------------------------------ runways
class RunwayFrame:
    def __init__(self, cx, cy, heading_deg):
        self.cx, self.cy = cx, cy
        h = math.radians(heading_deg)
        self.f = (math.sin(h), math.cos(h))
        self.r = (math.cos(h), -math.sin(h))

    def world(self, a, c):
        return (self.cx + a * self.f[0] + c * self.r[0], self.cy + a * self.f[1] + c * self.r[1])

    def local(self, x, y):
        dx, dy = x - self.cx, y - self.cy
        return dx * self.f[0] + dy * self.f[1], dx * self.r[0] + dy * self.r[1]


def rect_distance(fr, L, W, x, y):
    a, c = fr.local(x, y)
    da = max(abs(a) - L / 2, 0.0)
    dc = max(abs(c) - W / 2, 0.0)
    return math.hypot(da, dc)


def field_elevation(cg, ap):
    hs = []
    for rw in ap["runways"]:
        fr = RunwayFrame(rw["center"][0], rw["center"][1], rw["headingDeg"])
        n = max(4, int(rw["length"] / 100))
        for k in range(n + 1):
            x, y = fr.world(-rw["length"] / 2 + rw["length"] * k / n, 0.0)
            hs.append(cg.sample(x, y))
    hs.sort()
    return round(hs[len(hs) // 2], 2)


def flatten(grid, airports):
    for ap in airports:
        E = ap["elevation"]
        frames = [(RunwayFrame(r["center"][0], r["center"][1], r["headingDeg"]), r) for r in ap["runways"]]
        for j in range(grid.n + 1):
            y = grid.y(j)
            for i in range(grid.n + 1):
                x = grid.x(i)
                d = min(rect_distance(fr, r["length"], r["width"], x, y) for fr, r in frames)
                if d > BLEND_R:
                    continue
                w = 1.0 - smoothstep(FLAT_R, BLEND_R, d)
                grid.H[j][i] = grid.H[j][i] + (E - grid.H[j][i]) * w


def stitch(fine, coarse):
    """Fine-grid border lies on coarse grid lines: follow the coarse surface there exactly."""
    for j in range(fine.n + 1):
        y = fine.y(j)
        for i in range(fine.n + 1):
            x = fine.x(i)
            d = min(i, j, fine.n - i, fine.n - j) * fine.cs
            if d > SEAM_BLEND:
                continue
            t = smoothstep(0.0, SEAM_BLEND, d)
            fine.H[j][i] = coarse.sample(x, y) + (fine.H[j][i] - coarse.sample(x, y)) * t


# ------------------------------------------------------------------------------ meshes
def grid_mesh(grid, name, mat, skip=None):
    b = C.MeshBuilder()
    n = grid.n
    idx = {}

    def vid(i, j):
        k = (i, j)
        if k not in idx:
            idx[k] = b.v((grid.x(i), grid.y(j), grid.H[j][i]))
        return idx[k]

    for j in range(n):
        for i in range(n):
            if skip and skip(i, j):
                continue
            a, bb, c, d = vid(i, j), vid(i + 1, j), vid(i + 1, j + 1), vid(i, j + 1)
            # split along (i,j)-(i+1,j+1), counter-clockwise seen from above
            b.face([a, bb, c], mat)
            b.face([a, c, d], mat)
    b.build(name, recalc=False)


def flat_quad(b, fr, a0, a1, c0, c1, z, mat, col):
    pts = [fr.world(a0, c0), fr.world(a1, c0), fr.world(a1, c1), fr.world(a0, c1)]
    up_poly(b, [(p[0], p[1], z) for p in pts], mat, col)


def stroke(b, fr, p0, p1, t, z, mat, col):
    """Thick line between two (a, c) points in runway coordinates."""
    da, dc = p1[0] - p0[0], p1[1] - p0[1]
    L = math.hypot(da, dc) or 1.0
    na, nc = -dc / L * t / 2, da / L * t / 2
    pts = [(p0[0] + na, p0[1] + nc), (p1[0] + na, p1[1] + nc), (p1[0] - na, p1[1] - nc), (p0[0] - na, p0[1] - nc)]
    up_poly(b, [(*fr.world(a, c), z) for a, c in pts], mat, col)


def up_poly(b, pts, mat, col):
    area = 0.0
    for k in range(len(pts)):
        x0, y0 = pts[k][0], pts[k][1]
        x1, y1 = pts[(k + 1) % len(pts)][0], pts[(k + 1) % len(pts)][1]
        area += x0 * y1 - x1 * y0
    if area < 0:
        pts = list(reversed(pts))
    b.poly(pts, mat, col)


# glyphs on a unit cell (x right 0..1, y up 0..1) as strokes
GLYPHS = {
    "0": [((0, 0), (1, 0)), ((1, 0), (1, 1)), ((1, 1), (0, 1)), ((0, 1), (0, 0))],
    "1": [((1, 0), (1, 1))],
    "2": [((0, 1), (1, 1)), ((1, 1), (1, .5)), ((1, .5), (0, .5)), ((0, .5), (0, 0)), ((0, 0), (1, 0))],
    "3": [((0, 1), (1, 1)), ((1, 1), (1, 0)), ((0, .5), (1, .5)), ((0, 0), (1, 0))],
    "4": [((0, 1), (0, .5)), ((0, .5), (1, .5)), ((1, 1), (1, 0))],
    "5": [((1, 1), (0, 1)), ((0, 1), (0, .5)), ((0, .5), (1, .5)), ((1, .5), (1, 0)), ((1, 0), (0, 0))],
    "6": [((1, 1), (0, 1)), ((0, 1), (0, 0)), ((0, 0), (1, 0)), ((1, 0), (1, .5)), ((1, .5), (0, .5))],
    "7": [((0, 1), (1, 1)), ((1, 1), (1, 0))],
    "8": [((0, 0), (1, 0)), ((1, 0), (1, 1)), ((1, 1), (0, 1)), ((0, 1), (0, 0)), ((0, .5), (1, .5))],
    "9": [((0, .5), (0, 1)), ((0, 1), (1, 1)), ((1, 1), (1, 0)), ((1, 0), (0, 0)), ((0, .5), (1, .5))],
    "L": [((0, 1), (0, 0)), ((0, 0), (1, 0))],
    "R": [((0, 0), (0, 1)), ((0, 1), (1, 1)), ((1, 1), (1, .5)), ((1, .5), (0, .5)), ((.35, .5), (1, 0))],
    "C": [((1, 1), (0, 1)), ((0, 1), (0, 0)), ((0, 0), (1, 0))],
}


def draw_glyph(b, fr, ch, a_base, c_left, h, w, t, up, z, mat, col):
    """`up` = +1: text reads travelling toward +a; -1: toward -a."""
    for (x0, y0), (x1, y1) in GLYPHS.get(ch, []):
        p0 = (a_base + up * (y0 * h), c_left + up * (x0 * w))
        p1 = (a_base + up * (y1 * h), c_left + up * (x1 * w))
        # extend strokes by half the thickness so corners close
        da, dc = p1[0] - p0[0], p1[1] - p0[1]
        L = math.hypot(da, dc) or 1.0
        e = t / 2 / L
        stroke(b, fr, (p0[0] - da * e, p0[1] - dc * e), (p1[0] + da * e, p1[1] + dc * e), t, z, mat, col)


def light(b, xy, E, mat, size=1.0):
    x, y = xy
    s = size * 0.5
    base = [(x - s, y - s, E), (x + s, y - s, E), (x + s, y + s, E), (x - s, y + s, E)]
    apex = (x, y, E + size * 0.9)
    for k in range(4):
        p0, p1 = base[k], base[(k + 1) % 4]
        b.poly([p0, p1, apex], mat, None)


def build_runway(rw, E, pave, mark, lights, mat_pave, mat_mark, lmats):
    fr = RunwayFrame(rw["center"][0], rw["center"][1], rw["headingDeg"])
    L, W = rw["length"], rw["width"]
    mat_lw, mat_lg, mat_lr, mat_la = lmats
    asphalt = lin("#3A3D40")
    white = lin("#D9DCDE")
    flat_quad(pave, fr, -L / 2, L / 2, -W / 2, W / 2, E + RUNWAY_Y, mat_pave, asphalt)

    stripe_n = 8 if W >= 60 else 6 if W >= 45 else 4
    edge_w = 0.9
    for side in (-1, 1):
        flat_quad(mark, fr, -L / 2 + 2, L / 2 - 2, side * (W / 2 - 0.6) - edge_w / 2,
                  side * (W / 2 - 0.6) + edge_w / 2, E + MARK_Y, mat_mark, white)
    ends = rw["ref"].split("/")
    digit_h = max(9.0, min(18.0, W * 0.3))
    digit_w = digit_h * 0.5
    digit_t = digit_h * 0.13
    for end, desig in ((-1, ends[0]), (1, ends[-1])):
        up = -end  # the -L/2 end is landed on travelling +a
        thr = end * L / 2
        a_s0 = thr - end * 6.0
        a_s1 = a_s0 - end * 30.0
        usable = W / 2 - 3.0
        step = (usable - 3.0) / max(1, stripe_n - 1)
        for side in (-1, 1):
            for k in range(stripe_n):
                c = side * (3.0 + k * step)
                flat_quad(mark, fr, min(a_s0, a_s1), max(a_s0, a_s1), c - 0.9, c + 0.9, E + MARK_Y, mat_mark, white)
        num = "".join(ch for ch in desig if ch.isdigit()).zfill(2)
        letter = "".join(ch for ch in desig if ch.isalpha())[:1]
        gap = digit_h * 0.28
        total_w = 2 * digit_w + gap
        # letter first (closest to the threshold), number further down the runway
        a_num = a_s1 - end * 12.0
        if letter:
            lw_ = digit_w
            draw_glyph(mark, fr, letter, a_num, -up * lw_ / 2, digit_h, lw_, digit_t, up, E + MARK_Y, mat_mark, white)
            a_num = a_num - end * (digit_h + 8.0)
        c_left = -up * total_w / 2
        for k, ch in enumerate(num):
            draw_glyph(mark, fr, ch, a_num, c_left + up * k * (digit_w + gap), digit_h, digit_w, digit_t, up,
                       E + MARK_Y, mat_mark, white)
        if L >= 1800:
            a0 = thr - end * 300.0
            a1 = a0 - end * 45.0
            for side in (-1, 1):
                c = side * (W / 4 + 1.0)
                flat_quad(mark, fr, min(a0, a1), max(a0, a1), c - W / 16, c + W / 16, E + MARK_Y, mat_mark, white)
        for k in range(int(W / 4) + 1):
            c = -W / 2 + k * 4.0
            light(lights, fr.world(thr + end * 3.0, c), E, mat_lg)
            light(lights, fr.world(thr - end * 3.0, c), E, mat_lr, 0.8)
        # approach lights on both ends
        for k in range(1, 8):
            aa = thr + end * 60.0 * k
            for c in ((-8.0, -4.0, 0.0, 4.0, 8.0) if k % 2 else (-2.0, 0.0, 2.0)):
                light(lights, fr.world(aa, c), E, mat_lw, size=1.4)
    margin = 36.0 + 12.0 + 2 * digit_h + 28.0
    a = -L / 2 + margin
    while a + 30.0 < L / 2 - margin:
        flat_quad(mark, fr, a, a + 30.0, -0.45, 0.45, E + MARK_Y, mat_mark, white)
        a += 50.0
    n = int(L / 60.0)
    for k in range(n + 1):
        aa = -L / 2 + k * L / n
        for side in (-1, 1):
            light(lights, fr.world(aa, side * (W / 2 + 1.5)), E, mat_lw)


# ============================================================================ main build
def build():
    C.reset_scene()
    coarse, fine = load_elevation()
    src = json.load(open(os.path.join(DATA, "airports.json")))
    for ap in src:
        ap["elevation"] = field_elevation(coarse, ap)
    flatten(coarse, src)
    flatten(fine, src)
    stitch(fine, coarse)

    mat_t = C.material("Terrain", "#8E9A6A", roughness=1.0)
    ci0 = int(round((fine.x0 - coarse.x0) / coarse.cs))
    cj0 = int(round((fine.y0 - coarse.y0) / coarse.cs))
    cn = int(round(fine.size / coarse.cs))
    grid_mesh(coarse, "Terrain_Coarse", mat_t, skip=lambda i, j: ci0 <= i < ci0 + cn and cj0 <= j < cj0 + cn)
    grid_mesh(fine, "Terrain_Fine", mat_t)

    # skirt beyond the map edge, at the level the terrain blends to
    sk = C.MeshBuilder()
    mat_s = C.material("Skirt", "#8E9A6A", roughness=1.0)
    R, h, z = 220000.0, geo.HALF, geo.EDGE_LEVEL - 0.3
    rings = [(-h, -h), (h, -h), (h, h), (-h, h)]
    outer = [(-R, -R), (R, -R), (R, R), (-R, R)]
    for k in range(4):
        a, b2 = rings[k], rings[(k + 1) % 4]
        oa, ob = outer[k], outer[(k + 1) % 4]
        sk.poly([(oa[0], oa[1], z), (ob[0], ob[1], z), (b2[0], b2[1], z), (a[0], a[1], z)], mat_s)
    sk.build("Skirt", recalc=False)

    pave = C.MeshBuilder()
    mark = C.MeshBuilder()
    lights = C.MeshBuilder()
    mat_pave = C.material("Pavement", "#FFFFFF", roughness=0.9, vertex_color=True)
    mat_mark = C.material("Marking", "#FFFFFF", roughness=0.7, vertex_color=True)
    lmats = (C.material("Light_White", "#FFF4DE", emission="#FFF4DE", emission_strength=4.0),
             C.material("Light_Green", "#22C55E", emission="#22C55E", emission_strength=4.0),
             C.material("Light_Red", "#EF4444", emission="#EF4444", emission_strength=4.0),
             C.material("Light_Amber", "#F59E0B", emission="#F59E0B", emission_strength=3.0))

    airports_json = []
    for ap in src:
        E = ap["elevation"]
        for rw in ap["runways"]:
            build_runway(rw, E, pave, mark, lights, mat_pave, mat_mark, lmats)
        p = ap["runways"][0]
        h = math.radians(p["headingDeg"])
        airports_json.append({
            "id": ap["id"],
            "name": ap["name"],
            "position": [round(p["center"][0], 2), E, round(-p["center"][1], 2)],
            "headingDeg": p["headingDeg"],
            "runwayLength": p["length"],
            "runwayWidth": p["width"],
            "elevation": E,
            "designator": p["ref"],
            "kind": ap["kind"],
            "forward": [round(math.sin(h), 6), 0.0, round(-math.cos(h), 6)],
            "runways": [{"designator": r["ref"], "center": [round(r["center"][0], 2), E, round(-r["center"][1], 2)],
                         "headingDeg": r["headingDeg"], "length": r["length"], "width": r["width"]}
                        for r in ap["runways"]],
        })
        print(f"[map] {ap['id']} elev {E:.1f} m, runways " + ", ".join(r["ref"] for r in ap["runways"]))
    pave.build("Pavement", recalc=False, color_attr=True)
    mark.build("Markings", recalc=False, color_attr=True)
    lights.build("RunwayLights", recalc=False)

    path = C.export_glb("world_map.glb", normals=False)
    with open(os.path.join(C.MODELS_DIR, "airports.json"), "w") as f:
        json.dump(airports_json, f, indent=2)
    with open(os.path.join(C.MODELS_DIR, "terrain_height.bin"), "wb") as f:
        hs = coarse.flat() + fine.flat()
        f.write(struct.pack("<%df" % len(hs), *hs))

    ge = json.load(open(os.path.join(DATA, "gelsenkirchen.json")))
    meta = {
        "version": 2,
        "size": 2 * geo.HALF,
        "half": geo.HALF,
        "geo": {"lat0": geo.LAT0, "lon0": geo.LON0},
        "coarse": {"origin": [coarse.x0, coarse.y0], "cells": coarse.n, "cellSize": coarse.cs},
        "fine": {"origin": [fine.x0, fine.y0], "cells": fine.n, "cellSize": fine.cs, "size": fine.size},
        "heightFile": "terrain_height.bin",
        "layout": "float32 LE; coarse grid (cells+1)^2 then fine grid (cells+1)^2; row j = blender y "
                  "(three z = -y) from origin[1], column i = x from origin[0]; cells split (i,j)-(i+1,j+1). "
                  "Origins are blender (x east, y north).",
        "edgeLevel": geo.EDGE_LEVEL,
        "textures": {
            "near": {"file": "ground_near.jpg", "origin": [fine.x0, fine.y0], "size": fine.size},
            "far": {"file": "ground_far.jpg", "origin": [-geo.HALF, -geo.HALF], "size": 2 * geo.HALF},
        },
        "waterMask": {"file": "water_mask.png", "origin": [-geo.HALF, -geo.HALF], "size": 2 * geo.HALF},
        "buildings": {"index": "buildings.json", "data": "buildings.bin"},
        "city": {"name": ge["name"], "centroid": [ge["centroid"][0], -ge["centroid"][1]]},
        "attribution": "Map data (c) OpenStreetMap contributors (ODbL). Elevation: SRTM via Mapzen Terrain Tiles.",
    }
    with open(os.path.join(C.MODELS_DIR, "terrain.json"), "w") as f:
        json.dump(meta, f, indent=1)
    print(f"[map] total tris={C.count_tris()} -> {path}")


if __name__ == "__main__":
    build()
