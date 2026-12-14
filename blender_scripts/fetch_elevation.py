"""Download terrain heights for the map and write the two terrain grids.

Source: Tilezen/Mapzen "Terrain Tiles" (terrarium PNG encoding) on AWS Open Data,
which for Germany are derived from SRTM. Plain Python 3 with Pillow + numpy:

    python3 blender_scripts/fetch_elevation.py [cache_dir]

Writes blender_scripts/data/ruhr/elevation.json and elevation.bin
(float32: coarse grid rows south->north, then fine grid rows south->north).
"""
import io
import json
import math
import os
import sys
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geo  # noqa: E402

URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "ruhr")


def tile_xy(lat, lon, z):
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


class Mosaic:
    def __init__(self, z, lat_min, lat_max, lon_min, lon_max, cache):
        self.z = z
        x0, y1 = tile_xy(lat_min, lon_min, z)
        x1, y0 = tile_xy(lat_max, lon_max, z)
        self.tx0, self.ty0 = int(x0), int(y0)
        tx1, ty1 = int(x1), int(y1)
        nx, ny = tx1 - self.tx0 + 1, ty1 - self.ty0 + 1
        self.h = np.zeros((ny * 256, nx * 256), np.float32)
        os.makedirs(cache, exist_ok=True)
        for j in range(ny):
            for i in range(nx):
                tx, ty = self.tx0 + i, self.ty0 + j
                path = os.path.join(cache, f"{z}_{tx}_{ty}.png")
                if not os.path.exists(path):
                    req = urllib.request.Request(URL.format(z=z, x=tx, y=ty),
                                                 headers={"User-Agent": "lowpoly-flight-build/1.0"})
                    with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
                        f.write(r.read())
                a = np.asarray(Image.open(path).convert("RGB"), np.float32)
                hh = a[..., 0] * 256.0 + a[..., 1] + a[..., 2] / 256.0 - 32768.0
                self.h[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256] = hh
        print(f"[elev] z{z}: {nx}x{ny} tiles")

    def sample(self, lat, lon):
        x, y = tile_xy(lat, lon, self.z)
        px = (x - self.tx0) * 256 - 0.5
        py = (y - self.ty0) * 256 - 0.5
        i, j = int(math.floor(px)), int(math.floor(py))
        fx, fy = px - i, py - j
        h = self.h
        return ((h[j, i] * (1 - fx) + h[j, i + 1] * fx) * (1 - fy)
                + (h[j + 1, i] * (1 - fx) + h[j + 1, i + 1] * fx) * fy)

    def box(self, x, y, r, n=4):
        """Mean height over a (2r)^2 box around local point (x, y)."""
        s = 0.0
        for a in range(n):
            for b in range(n):
                lat, lon = geo.to_latlon(x + (a + 0.5) / n * 2 * r - r, y + (b + 0.5) / n * 2 * r - r)
                s += self.sample(lat, lon)
        return s / (n * n)


def edge_blend(x, y, h):
    d = geo.HALF - max(abs(x), abs(y))
    t = min(max(d / geo.EDGE_BLEND, 0.0), 1.0)
    t = t * t * (3 - 2 * t)
    return geo.EDGE_LEVEL + (h - geo.EDGE_LEVEL) * t


def main():
    cache = sys.argv[1] if len(sys.argv) > 1 else os.path.join(OUT, "..", "_cache_terrarium")
    m = 0.02
    lat_a, lon_a = geo.to_latlon(-geo.HALF, -geo.HALF)
    lat_b, lon_b = geo.to_latlon(geo.HALF, geo.HALF)
    coarse_src = Mosaic(11, lat_a - m, lat_b + m, min(lon_a, geo.to_latlon(-geo.HALF, geo.HALF)[1]) - m,
                        max(lon_b, geo.to_latlon(geo.HALF, -geo.HALF)[1]) + m, cache)
    fa = geo.to_latlon(geo.FINE_X0, geo.FINE_Y0)
    fb = geo.to_latlon(geo.FINE_X0 + geo.FINE_SIZE, geo.FINE_Y0 + geo.FINE_SIZE)
    fine_src = Mosaic(13, fa[0] - m, fb[0] + m, fa[1] - m, fb[1] + m, cache)

    nc = geo.COARSE_CELLS
    cs = 2 * geo.HALF / nc
    coarse = np.zeros((nc + 1, nc + 1), np.float32)
    for j in range(nc + 1):
        for i in range(nc + 1):
            x, y = -geo.HALF + i * cs, -geo.HALF + j * cs
            coarse[j, i] = edge_blend(x, y, coarse_src.box(x, y, cs * 0.5))

    nf = geo.FINE_CELLS
    fs = geo.FINE_SIZE / nf
    fine = np.zeros((nf + 1, nf + 1), np.float32)
    for j in range(nf + 1):
        for i in range(nf + 1):
            x, y = geo.FINE_X0 + i * fs, geo.FINE_Y0 + j * fs
            fine[j, i] = fine_src.box(x, y, fs * 0.5, 3)

    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "elevation.bin"), "wb") as f:
        f.write(coarse.astype("<f4").tobytes())
        f.write(fine.astype("<f4").tobytes())
    meta = {
        "source": "Mapzen/Tilezen Terrain Tiles (terrarium) on AWS Open Data; SRTM (NASA) in this region",
        "lat0": geo.LAT0, "lon0": geo.LON0, "half": geo.HALF,
        "coarse": {"cells": nc, "cellSize": cs},
        "fine": {"x0": geo.FINE_X0, "y0": geo.FINE_Y0, "size": geo.FINE_SIZE, "cells": nf, "cellSize": fs},
        "layout": "float32 LE; coarse (cells+1)^2 rows south->north, then fine (cells+1)^2",
    }
    with open(os.path.join(OUT, "elevation.json"), "w") as f:
        json.dump(meta, f, indent=1)
    print(f"[elev] coarse {coarse.min():.0f}..{coarse.max():.0f} m, fine {fine.min():.0f}..{fine.max():.0f} m")


if __name__ == "__main__":
    main()
