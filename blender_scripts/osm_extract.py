"""Turn an OpenStreetMap extract of the Ruhr area into game data.

Map data (c) OpenStreetMap contributors, ODbL 1.0. Plain Python 3 with
pyosmium, shapely, numpy and Pillow:

    python3 blender_scripts/osm_extract.py ruhr.osm.pbf

The extract must cover lon 6.66..7.72, lat 51.135..51.805 (see README).
Writes:
  public/models/ground_near.jpg   4096^2 ground colour, fine box around Gelsenkirchen
  public/models/ground_far.jpg    2048^2 ground colour, whole 72 km map
  public/models/water_mask.png    1024^2, 255 = water (ditching)
  public/models/buildings.bin     building footprints in 1 km tiles (see City.ts)
  public/models/buildings.json    tile index
  blender_scripts/data/ruhr/airports.json  real runways for generate_map.py
"""
import json
import math
import os
import struct
import sys

import numpy as np
import osmium
from PIL import Image, ImageDraw
from shapely import prepared
from shapely.geometry import Polygon

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geo  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "public", "models")
DATA = os.path.join(ROOT, "blender_scripts", "data", "ruhr")

# Airports used in the game (ICAO, display name, kind). Runways come from OSM.
AIRPORTS = [
    ("EDDL", "Duesseldorf International", "hub"),
    ("EDLW", "Dortmund", "regional"),
    ("EDLE", "Essen/Muelheim", "regional"),
    ("EDLD", "Schwarze Heide", "field"),
]

# --------------------------------------------------------------------------- palette (sRGB)
C = {
    "base": (142, 152, 106),
    "farm": [(167, 163, 116), (150, 158, 106), (178, 168, 126), (143, 154, 102), (160, 150, 110)],
    "meadow": (139, 156, 101),
    "forest": (79, 98, 64),
    "scrub": (107, 120, 78),
    "park": (124, 145, 94),
    "cemetery": (112, 132, 90),
    "allot": (128, 140, 96),
    "residential": (164, 158, 145),
    "industrial": (146, 142, 136),
    "commercial": (156, 152, 146),
    "railway_area": (138, 132, 124),
    "brown": (152, 142, 118),
    "sand": (184, 174, 142),
    "water": (94, 117, 130),
    "paved": (136, 136, 133),
    "pitch": (118, 140, 92),
    "road_major": (104, 102, 99),
    "road": (118, 116, 112),
    "rail": (100, 95, 90),
    "roofs": [(133, 120, 112), (112, 106, 104), (140, 132, 120), (121, 105, 96)],
}

LANDUSE = {
    "farmland": "farm", "farmyard": "brown", "meadow": "meadow", "grass": "meadow", "orchard": "park",
    "vineyard": "park", "forest": "forest", "residential": "residential", "industrial": "industrial",
    "commercial": "commercial", "retail": "commercial", "railway": "railway_area", "cemetery": "cemetery",
    "allotments": "allot", "brownfield": "brown", "construction": "brown", "quarry": "sand",
    "landfill": "brown", "military": "industrial", "recreation_ground": "park", "village_green": "park",
    "greenfield": "meadow", "basin": "water", "reservoir": "water", "plant_nursery": "park",
}
NATURAL = {"wood": "forest", "scrub": "scrub", "heath": "scrub", "grassland": "meadow", "wetland": "meadow",
           "water": "water", "sand": "sand", "bare_rock": "sand", "beach": "sand"}
LEISURE = {"park": "park", "garden": "park", "golf_course": "meadow", "pitch": "pitch", "playground": "park",
           "stadium": "paved", "track": "brown", "nature_reserve": None, "sports_centre": "paved"}
# draw order: big land cover first, small detail last
ORDER = ["farm", "meadow", "brown", "sand", "residential", "commercial", "industrial", "railway_area",
         "forest", "scrub", "allot", "cemetery", "park", "pitch", "paved", "water"]

ROADS = {  # highway -> (width m, major, draw in far texture)
    "motorway": (24, True, True), "trunk": (18, True, True), "primary": (14, True, True),
    "motorway_link": (8, True, False), "trunk_link": (8, True, False), "primary_link": (8, True, False),
    "secondary": (11, True, True), "secondary_link": (7, False, False), "tertiary": (9, False, False),
    "tertiary_link": (6, False, False), "unclassified": (6, False, False), "residential": (6, False, False),
    "living_street": (5, False, False), "pedestrian": (5, False, False),
}
WATERWAYS = {"river": 28, "canal": 36, "stream": 3}

SKIP_BUILDINGS = {"garage", "garages", "shed", "roof", "allotment_house", "carport", "hut", "kiosk",
                  "construction", "ruins", "container", "bunker", "service", "transformer_tower"}

# building kinds (shared with City.ts)
K_GENERIC, K_HOUSE, K_APART, K_INDUSTRIAL, K_COMMERCIAL, K_CIVIC, K_CHURCH, K_TALL, K_STADIUM = range(9)
KIND_OF = {
    "house": K_HOUSE, "detached": K_HOUSE, "semidetached_house": K_HOUSE, "terrace": K_HOUSE,
    "bungalow": K_HOUSE, "farm": K_HOUSE, "cabin": K_HOUSE,
    "apartments": K_APART, "residential": K_APART, "dormitory": K_APART,
    "industrial": K_INDUSTRIAL, "warehouse": K_INDUSTRIAL, "manufacture": K_INDUSTRIAL,
    "factory": K_INDUSTRIAL, "hangar": K_INDUSTRIAL, "storage_tank": K_INDUSTRIAL, "silo": K_INDUSTRIAL,
    "barn": K_INDUSTRIAL, "farm_auxiliary": K_INDUSTRIAL, "greenhouse": K_INDUSTRIAL,
    "commercial": K_COMMERCIAL, "retail": K_COMMERCIAL, "office": K_COMMERCIAL, "supermarket": K_COMMERCIAL,
    "hotel": K_COMMERCIAL, "train_station": K_COMMERCIAL, "transportation": K_COMMERCIAL,
    "school": K_CIVIC, "public": K_CIVIC, "civic": K_CIVIC, "hospital": K_CIVIC, "university": K_CIVIC,
    "kindergarten": K_CIVIC, "government": K_CIVIC, "college": K_CIVIC, "sports_hall": K_CIVIC,
    "church": K_CHURCH, "cathedral": K_CHURCH, "chapel": K_CHURCH, "mosque": K_CHURCH,
    "stadium": K_STADIUM, "grandstand": K_STADIUM,
    "tower": K_TALL, "chimney": K_TALL, "cooling_tower": K_TALL, "water_tower": K_TALL,
}
DEFAULT_H = {K_GENERIC: 9.0, K_HOUSE: 6.5, K_APART: 12.5, K_INDUSTRIAL: 10.0, K_COMMERCIAL: 9.5,
             K_CIVIC: 11.0, K_CHURCH: 16.0, K_TALL: 40.0, K_STADIUM: 30.0}
TALL_NODES = {"chimney": (8.0, 60.0), "tower": (7.0, 45.0), "water_tower": (14.0, 35.0),
              "cooling_tower": (60.0, 90.0), "mast": (3.0, 80.0)}


def number(s):
    if not s:
        return None
    try:
        return float(s.replace(",", ".").split()[0].rstrip("m"))
    except ValueError:
        return None


# --------------------------------------------------------------------------- projection
def project(ring):
    lat = np.fromiter((p.lat for p in ring), np.float64)
    lon = np.fromiter((p.lon for p in ring), np.float64)
    x = (lon - geo.LON0) * np.cos(np.radians(lat)) * 111320.0
    y = (lat - geo.LAT0) * geo.KY
    return np.stack([x, y], 1)


def inside_map(pts, margin=500.0):
    return (pts[:, 0].max() > -geo.HALF - margin and pts[:, 0].min() < geo.HALF + margin
            and pts[:, 1].max() > -geo.HALF - margin and pts[:, 1].min() < geo.HALF + margin)


def ring_area(p):
    x, y = p[:, 0], p[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


# --------------------------------------------------------------------------- collection
class Collected:
    def __init__(self):
        self.areas = {k: [] for k in ORDER}  # class -> [(outer, [inners], tint)]
        self.roads = []         # (pts, width, major, far)
        self.rails = []
        self.waterways = []     # (pts, width)
        self.buildings = []     # (osm id, pts, tags-dict)
        self.footprints = []    # every building outer ring (texture only)
        self.tall_nodes = []    # (x, y, diameter, height)
        self.runways = []       # (ref, pts, width, surface)
        self.aerodromes = {}    # icao -> (x, y, name)
        self.ge = None


def collect(path):
    c = Collected()
    seen = set()
    keys = ("building", "landuse", "natural", "leisure", "water", "waterway", "highway", "railway",
            "aeroway", "boundary", "man_made", "amenity")
    fp = (osmium.FileProcessor(path).with_locations().with_areas()
          .with_filter(osmium.filter.KeyFilter(*keys)))
    for o in fp:
        t = o.tags
        if o.is_node():
            mm = t.get("man_made")
            if mm in TALL_NODES:
                h = number(t.get("height"))
                if h is None or h < 25:
                    continue
                d = number(t.get("diameter")) or TALL_NODES[mm][0]
                x, y = geo.to_xy(o.location.lat, o.location.lon)
                if abs(x) < geo.HALF and abs(y) < geo.HALF:
                    c.tall_nodes.append((x, y, d, h))
            elif t.get("aeroway") == "aerodrome" and t.get("icao"):
                x, y = geo.to_xy(o.location.lat, o.location.lon)
                c.aerodromes[t["icao"]] = (x, y, t.get("name", ""))
            continue

        if o.is_way():
            hw, rw, ww, aw = t.get("highway"), t.get("railway"), t.get("waterway"), t.get("aeroway")
            if not (hw in ROADS or rw == "rail" or ww in WATERWAYS or aw == "runway"):
                continue
            try:
                pts = project([n.location for n in o.nodes])
            except osmium.InvalidLocationError:
                continue
            if len(pts) < 2 or not inside_map(pts):
                continue
            if hw in ROADS:
                if t.get("tunnel") in ("yes", "building_passage"):
                    continue
                w, major, far = ROADS[hw]
                c.roads.append((pts, w, major, far))
            elif rw == "rail":
                if t.get("tunnel") == "yes" or t.get("service") in ("yard", "siding", "spur"):
                    continue
                c.rails.append(pts)
            elif ww in WATERWAYS:
                if t.get("tunnel") or t.get("culvert"):
                    continue
                c.waterways.append((pts, number(t.get("width")) or WATERWAYS[ww]))
            elif aw == "runway":
                c.runways.append((t.get("ref"), pts, number(t.get("width")) or 45.0, t.get("surface", "")))
            continue

        if not o.is_area():
            continue
        if t.get("boundary") == "administrative" and t.get("admin_level") == "6" \
                and t.get("name") == "Gelsenkirchen":
            c.ge = max((project(r) for r in o.outer_rings()), key=len)
            continue
        if t.get("aeroway") == "aerodrome" and t.get("icao"):
            r = project(next(iter(o.outer_rings())))
            c.aerodromes.setdefault(t["icao"], (float(r[:, 0].mean()), float(r[:, 1].mean()), t.get("name", "")))

        b = t.get("building")
        mm = t.get("man_made")
        if b and b != "no" or mm in ("chimney", "cooling_tower", "tower", "water_tower", "silo", "storage_tank"):
            key = (o.orig_id(), o.from_way())
            if key in seen:
                continue
            seen.add(key)
            rings = list(o.outer_rings())
            if not rings:
                continue
            pts = project(rings[0])
            if len(pts) < 4 or not inside_map(pts, 0):
                continue
            c.footprints.append(pts)
            tags = {k: t.get(k) for k in ("building", "height", "building:levels", "roof:levels",
                                           "roof:shape", "man_made", "amenity", "name")}
            if not b or b == "yes":
                tags["building"] = mm if mm else tags.get("building")
            c.buildings.append((o.orig_id() * 2 + (0 if o.from_way() else 1), pts, tags))
            continue

        cls = None
        if t.get("landuse") in LANDUSE:
            cls = LANDUSE[t["landuse"]]
        elif t.get("natural") in NATURAL:
            cls = NATURAL[t["natural"]]
        elif t.get("leisure") in LEISURE:
            cls = LEISURE[t["leisure"]]
        elif t.get("water") or t.get("waterway") == "riverbank":
            cls = "water"
        elif t.get("amenity") == "parking" or t.get("aeroway") in ("apron", "taxiway"):
            cls = "paved"
        if not cls:
            continue
        for outer in o.outer_rings():
            op = project(outer)
            if len(op) < 3 or not inside_map(op):
                continue
            inners = [project(r) for r in o.inner_rings(outer)]
            c.areas[cls].append((op, [ip for ip in inners if len(ip) >= 3], o.orig_id()))
    return c


# --------------------------------------------------------------------------- raster
class Canvas:
    def __init__(self, x0, y0, size, px, ss=2):
        self.x0, self.y0, self.size, self.px, self.ss = x0, y0, size, px, ss
        self.n = px * ss
        self.k = self.n / size
        self.img = Image.new("RGB", (self.n, self.n), C["base"])
        self.draw = ImageDraw.Draw(self.img)

    def tf(self, pts):
        u = (pts[:, 0] - self.x0) * self.k
        v = (self.y0 + self.size - pts[:, 1]) * self.k
        return list(zip(u.tolist(), v.tolist()))

    def visible(self, pts, pad=0.0):
        return (pts[:, 0].max() >= self.x0 - pad and pts[:, 0].min() <= self.x0 + self.size + pad
                and pts[:, 1].max() >= self.y0 - pad and pts[:, 1].min() <= self.y0 + self.size + pad)

    def polygon(self, outer, inners, color):
        if not self.visible(outer):
            return
        if not inners:
            self.draw.polygon(self.tf(outer), fill=color)
            return
        o = self.tf(outer)
        xs = [p[0] for p in o]
        ys = [p[1] for p in o]
        bx0, by0 = max(int(min(xs)) - 1, 0), max(int(min(ys)) - 1, 0)
        bx1, by1 = min(int(max(xs)) + 2, self.n), min(int(max(ys)) + 2, self.n)
        if bx1 <= bx0 or by1 <= by0:
            return
        mask = Image.new("L", (bx1 - bx0, by1 - by0), 0)
        md = ImageDraw.Draw(mask)
        md.polygon([(x - bx0, y - by0) for x, y in o], fill=255)
        for ip in inners:
            md.polygon([(x - bx0, y - by0) for x, y in self.tf(ip)], fill=0)
        self.img.paste(color, (bx0, by0, bx1, by1), mask)

    def line(self, pts, width_m, color, min_px=0.0):
        if not self.visible(pts, width_m):
            return
        w = max(width_m * self.k, min_px * self.ss)
        if w < 0.6:
            return
        self.draw.line(self.tf(pts), fill=color, width=max(1, int(round(w))), joint="curve")

    def save(self, path, quality=88):
        img = self.img.resize((self.px, self.px), Image.LANCZOS)
        a = np.asarray(img).astype(np.int16)
        rng = np.random.default_rng(5)
        a = a + rng.integers(-3, 4, size=a.shape[:2])[..., None]  # faint grain, no flat CG look
        Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(path, quality=quality, optimize=True)


def tint(base, seed, amount=8):
    r = (seed * 2654435761) & 0xFFFF
    d = (r % (2 * amount + 1)) - amount
    return tuple(max(0, min(255, v + d)) for v in base)


def paint(canvas, c, far):
    for cls in ORDER:
        for outer, inners, oid in c.areas[cls]:
            if cls == "farm":
                col = C["farm"][oid % len(C["farm"])]
            else:
                col = tint(C[cls], oid, 5)
            canvas.polygon(outer, inners, col)
    for pts, w in c.waterways:
        canvas.line(pts, w, C["water"], 0.8 if w > 20 else 0)
    for pts in c.rails:
        canvas.line(pts, 7, C["rail"], 0.6 if not far else 0)
    for pts, w, major, show_far in sorted(c.roads, key=lambda r: r[1]):
        if far and not show_far:
            continue
        canvas.line(pts, w, C["road_major"] if major else C["road"], 0.9 if major else 0)
    roofs = C["roofs"]
    for i, pts in enumerate(c.footprints):
        if canvas.visible(pts):
            canvas.draw.polygon(canvas.tf(pts), fill=roofs[i % len(roofs)])


def water_mask(c, n=1024):
    cv = Canvas(-geo.HALF, -geo.HALF, 2 * geo.HALF, n, 1)
    cv.img = Image.new("L", (n, n), 0)
    cv.draw = ImageDraw.Draw(cv.img)
    for outer, inners, _ in c.areas["water"]:
        if abs(ring_area(outer)) < 20000:
            continue  # ponds and pools are too small to ditch in
        cv.polygon(outer, inners, 255)
    for pts, w in c.waterways:
        if w >= 25:
            cv.line(pts, w, 255)
    return cv.img


# --------------------------------------------------------------------------- runways
def merge_runways(c):
    """OSM splits runways at displaced thresholds; merge collinear pieces."""
    pieces = []
    for ref, pts, width, surface in c.runways:
        if surface in ("grass", "dirt", "ground", "earth"):
            continue
        a, b = pts[0], pts[-1]
        d = b - a
        L = float(np.hypot(*d))
        if L < 100:
            continue
        pieces.append({"ref": ref, "a": a, "b": b, "dir": d / L, "w": width})
    groups = []
    for p in pieces:
        for g in groups:
            q = g[0]
            if abs(abs(float(np.dot(p["dir"], q["dir"]))) - 1) > 2e-4:
                continue
            off = p["a"] - q["a"]
            if abs(off[0] * q["dir"][1] - off[1] * q["dir"][0]) < 8:
                g.append(p)
                break
        else:
            groups.append([p])
    runways = []
    for g in groups:
        d = g[0]["dir"]
        o = g[0]["a"]
        ts = [float(np.dot(p[k] - o, d)) for p in g for k in ("a", "b")]
        t0, t1 = min(ts), max(ts)
        a, b = o + d * t0, o + d * t1
        ref = next((p["ref"] for p in g if p["ref"] and "/" in p["ref"]), None)
        if not ref:
            continue
        hdg = math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) % 360
        first = int("".join(ch for ch in ref.split("/")[0] if ch.isdigit()) or 0)
        # orient along the lower designator (e.g. 05R => ~050 deg)
        if abs(((hdg - first * 10) + 180) % 360 - 180) > 90:
            a, b, hdg = b, a, (hdg + 180) % 360
        cx, cy = (a + b) / 2
        runways.append({"ref": ref, "center": [float(cx), float(cy)], "headingDeg": round(hdg, 2),
                        "length": round(t1 - t0, 1), "width": max(g[0]["w"], 30.0)})
    return runways


def airports(c):
    rws = merge_runways(c)
    out = []
    for icao, name, kind in AIRPORTS:
        if icao not in c.aerodromes:
            print(f"[osm] WARNING aerodrome {icao} not found")
            continue
        ax, ay, _ = c.aerodromes[icao]
        mine = [r for r in rws if math.hypot(r["center"][0] - ax, r["center"][1] - ay) < 3500]
        mine.sort(key=lambda r: -r["length"])
        if not mine:
            print(f"[osm] WARNING no paved runway for {icao}")
            continue
        out.append({"id": icao, "name": name, "kind": kind, "runways": mine})
        print(f"[osm] {icao}: " + ", ".join(f"{r['ref']} {r['length']:.0f}m hdg {r['headingDeg']:.0f}" for r in mine))
    return out


# --------------------------------------------------------------------------- buildings
def simplify(pts, max_verts):
    poly = Polygon(pts[:-1] if np.allclose(pts[0], pts[-1]) else pts)
    if not poly.is_valid:
        poly = poly.buffer(0)
        if poly.geom_type != "Polygon":
            return None
    tol = 0.6
    s = poly.simplify(tol, preserve_topology=True)
    while len(s.exterior.coords) - 1 > max_verts and tol < 40:
        tol *= 1.8
        s = poly.simplify(tol, preserve_topology=True)
    if s.is_empty or s.geom_type != "Polygon" or len(s.exterior.coords) < 4:
        s = poly.minimum_rotated_rectangle
        if s.geom_type != "Polygon":
            return None
    if len(s.exterior.coords) - 1 > max_verts:
        s = poly.minimum_rotated_rectangle
    ring = np.asarray(s.exterior.coords)[:-1]
    if ring_area(ring) < 0:
        ring = ring[::-1]  # counter-clockwise (x east, y north)
    return ring


def building_record(bid, pts, tags):
    b = tags.get("building") or "yes"
    kind = KIND_OF.get(b, K_GENERIC)
    mm = tags.get("man_made")
    if mm in ("chimney", "tower", "water_tower", "cooling_tower"):
        kind = K_TALL
    area = abs(ring_area(pts))
    h = number(tags.get("height"))
    if h is None:
        lv = number(tags.get("building:levels"))
        if lv is not None:
            h = lv * 3.0 + (number(tags.get("roof:levels")) or 0) * 2.5 + 0.5
    if h is None:
        if kind == K_GENERIC:
            kind = K_HOUSE if area < 140 else (K_APART if area < 450 else K_INDUSTRIAL)
        h = DEFAULT_H[kind] * (0.9 + 0.2 * ((bid * 2654435761 >> 7) & 255) / 255)
    h = float(min(max(h, 2.5), 400.0))
    shape = tags.get("roof:shape")
    gable = (kind == K_HOUSE and area < 320 and shape in (None, "gabled", "hipped", "pitched")) \
        or (shape in ("gabled", "hipped") and area < 600)
    return kind, gable, h, area


def pack_buildings(c):
    ge = Polygon(c.ge) if c.ge is not None else None
    ge_p = prepared.prep(ge) if ge else None
    ge_ring = prepared.prep(ge.buffer(2500)) if ge else None
    from shapely.geometry import Point
    ap_pts = [(x, y) for x, y, _ in c.aerodromes.values()]
    tiles = {}
    counts = {"detail": 0, "ring": 0, "airport": 0, "big": 0, "tall": 0}
    ts = 1000.0
    for bid, pts, tags in c.buildings:
        area = abs(ring_area(pts))
        b = tags.get("building")
        cx, cy = float(pts[:, 0].mean()), float(pts[:, 1].mean())
        p = Point(cx, cy)
        tall = (number(tags.get("height")) or 0) >= 30
        if ge_p and ge_p.contains(p):
            if b in SKIP_BUILDINGS or area < 30:
                continue
            zone = "detail"
            maxv = 14
        elif ge_ring and ge_ring.contains(p) and area >= 150 and b not in SKIP_BUILDINGS:
            zone, maxv = "ring", 8
        elif any(math.hypot(cx - ax, cy - ay) < 2500 for ax, ay in ap_pts) and area >= 100 \
                and b not in SKIP_BUILDINGS:
            zone, maxv = "airport", 8
        elif area >= 700 or tall:
            zone, maxv = ("tall" if tall else "big"), 8
        else:
            continue
        ring = simplify(pts, maxv)
        if ring is None:
            continue
        kind, gable, h, _ = building_record(bid, pts, tags)
        if gable:
            mr = Polygon(ring).minimum_rotated_rectangle
            if mr.geom_type == "Polygon":
                ring = np.asarray(mr.exterior.coords)[:-1]
                if ring_area(ring) < 0:
                    ring = ring[::-1]
        counts[zone] += 1
        key = (int(math.floor((cx + geo.HALF) / ts)), int(math.floor((cy + geo.HALF) / ts)))
        tiles.setdefault(key, []).append((ring, kind, gable, h, zone == "detail"))
    for x, y, d, h in c.tall_nodes:
        n = 8 if d < 20 else 12
        ring = np.array([[x + d / 2 * math.cos(2 * math.pi * i / n), y + d / 2 * math.sin(2 * math.pi * i / n)]
                         for i in range(n)])
        key = (int(math.floor((x + geo.HALF) / ts)), int(math.floor((y + geo.HALF) / ts)))
        tiles.setdefault(key, []).append((ring, K_TALL, False, h, True))
        counts["tall"] += 1

    blob = bytearray()
    index = {}
    for (ix, iy), items in sorted(tiles.items()):
        ox, oy = -geo.HALF + ix * ts, -geo.HALF + iy * ts
        start = len(blob)
        maxh = 0.0
        for ring, kind, gable, h, detail in items:
            flags = kind | (32 if gable else 0) | (64 if detail else 0)
            blob += struct.pack("<BBH", len(ring), flags, int(round(h * 10)))
            for vx, vy in ring:
                blob += struct.pack("<hh", int(round((vx - ox) * 10)), int(round((vy - oy) * 10)))
            maxh = max(maxh, h)
        index[f"{ix},{iy}"] = [start, len(items), round(maxh, 1)]
    with open(os.path.join(MODELS, "buildings.bin"), "wb") as f:
        f.write(bytes(blob))
    meta = {"tileSize": ts, "origin": [-geo.HALF, -geo.HALF], "tiles": index,
            "format": "per building: u8 nVerts, u8 flags (kind | 32 gable | 64 detail), u16 height dm, "
                      "nVerts x (i16 x, i16 y) dm relative to tile origin (x east, y north), CCW",
            "license": "Map data (c) OpenStreetMap contributors, ODbL 1.0"}
    with open(os.path.join(MODELS, "buildings.json"), "w") as f:
        json.dump(meta, f, separators=(",", ":"))
    total = sum(counts.values())
    print(f"[osm] buildings packed: {total} {counts} -> {len(blob) / 1e6:.2f} MB, {len(index)} tiles")


# --------------------------------------------------------------------------- main
def main():
    src = sys.argv[1]
    os.makedirs(MODELS, exist_ok=True)
    os.makedirs(DATA, exist_ok=True)
    c = collect(src)
    print(f"[osm] areas {sum(len(v) for v in c.areas.values())}, roads {len(c.roads)}, rails {len(c.rails)}, "
          f"waterways {len(c.waterways)}, buildings {len(c.buildings)}, tall nodes {len(c.tall_nodes)}, "
          f"runways {len(c.runways)}, GE boundary {'yes' if c.ge is not None else 'MISSING'}")

    aps = airports(c)
    with open(os.path.join(DATA, "airports.json"), "w") as f:
        json.dump(aps, f, indent=1)

    pack_buildings(c)

    water_mask(c).save(os.path.join(MODELS, "water_mask.png"), optimize=True)

    near = Canvas(geo.FINE_X0, geo.FINE_Y0, geo.FINE_SIZE, 4096, 2)
    paint(near, c, False)
    near.save(os.path.join(MODELS, "ground_near.jpg"))
    far = Canvas(-geo.HALF, -geo.HALF, 2 * geo.HALF, 2048, 2)
    paint(far, c, True)
    far.save(os.path.join(MODELS, "ground_far.jpg"))
    if c.ge is not None:
        with open(os.path.join(DATA, "gelsenkirchen.json"), "w") as f:
            ge = Polygon(c.ge).simplify(25)
            json.dump({"name": "Gelsenkirchen", "ring": [[round(x), round(y)] for x, y in ge.exterior.coords],
                       "centroid": [round(ge.centroid.x), round(ge.centroid.y)]}, f)
    print("[osm] done")


if __name__ == "__main__":
    main()
