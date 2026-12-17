"""
Builds every asset and validates the results.

Run from the project root:
    blender -b -P blender_scripts/build_all.py

Exits with a non-zero status if an asset is missing or invalid.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import json  # noqa: E402
import struct  # noqa: E402
import time  # noqa: E402
import common as C  # noqa: E402
import generate_f15e  # noqa: E402
import generate_a320  # noqa: E402
import generate_b747  # noqa: E402
import generate_map  # noqa: E402

REQUIRED_NODES = {
    "f15e.glb": ["aileron_l", "aileron_r", "elevator_l", "elevator_r", "rudder_l", "rudder_r",
                 "flap_l", "flap_r", "gear_front", "gear_main_l", "gear_main_r",
                 "afterburner_l", "afterburner_r", "cam_cockpit"],
    "a320.glb": ["aileron_l", "aileron_r", "elevator_l", "elevator_r", "rudder", "flap_l", "flap_r",
                 "gear_front", "gear_main_l", "gear_main_r", "fan_1", "fan_2", "cam_cockpit"],
    "b747.glb": ["aileron_l", "aileron_r", "elevator_l", "elevator_r", "rudder", "flap_l", "flap_r",
                 "gear_front", "gear_main_l", "gear_main_r", "fan_1", "fan_2", "fan_3", "fan_4",
                 "cam_cockpit"],
    "world_map.glb": ["Terrain_Coarse", "Terrain_Fine", "Skirt", "Pavement", "Markings", "RunwayLights"],
}
TRI_BUDGET = {"f15e.glb": 6000, "a320.glb": 6000, "b747.glb": 6500, "world_map.glb": 110000}
# produced by osm_extract.py (needs the OSM extract, not Blender) and committed
DATA_FILES = ["ground_near.jpg", "ground_far.jpg", "water_mask.png", "buildings.bin", "buildings.json"]
AIRPORT_KEYS = ["id", "name", "position", "headingDeg", "runwayLength", "runwayWidth", "elevation"]


def read_glb(path):
    with open(path, "rb") as f:
        data = f.read()
    magic, version, length = struct.unpack("<4sII", data[:12])
    if magic != b"glTF" or version != 2 or length != len(data):
        raise ValueError(f"{path}: bad GLB header ({magic}, v{version}, {length} vs {len(data)})")
    clen, ctype = struct.unpack("<II", data[12:20])
    if ctype != 0x4E4F534A:
        raise ValueError(f"{path}: first chunk is not JSON")
    return json.loads(data[20:20 + clen].decode("utf-8"))


def gltf_tris(doc):
    tris = 0
    for mesh in doc.get("meshes", []):
        for prim in mesh["primitives"]:
            acc = doc["accessors"][prim["indices"]] if "indices" in prim else doc["accessors"][prim["attributes"]["POSITION"]]
            tris += acc["count"] // 3
    return tris


def validate():
    ok = True
    for name, nodes in REQUIRED_NODES.items():
        path = os.path.join(C.MODELS_DIR, name)
        if not os.path.isfile(path):
            print(f"[validate] MISSING {name}")
            ok = False
            continue
        doc = read_glb(path)
        names = {n.get("name") for n in doc.get("nodes", [])}
        missing = [n for n in nodes if n not in names]
        tris = gltf_tris(doc)
        double = [m.get("name") for m in doc.get("materials", []) if m.get("doubleSided")]
        status = "ok" if not missing and not double and tris <= TRI_BUDGET[name] else "FAIL"
        if status != "ok":
            ok = False
        print(f"[validate] {name:15s} {status}  tris={tris:6d}  nodes={len(names):3d}  "
              f"size={os.path.getsize(path) / 1024:.0f} KiB" + (f"  missing={missing}" if missing else "")
              + (f"  doubleSided={double}" if double else ""))

    ap_path = os.path.join(C.MODELS_DIR, "airports.json")
    with open(ap_path) as f:
        airports = json.load(f)
    bad = [a.get("id") for a in airports if any(k not in a for k in AIRPORT_KEYS)]
    good = len(airports) >= 3 and not bad and all(a.get("runways") for a in airports)
    ok = ok and good
    print(f"[validate] airports.json    {'ok' if good else 'FAIL'}  {[a['id'] for a in airports]}")

    with open(os.path.join(C.MODELS_DIR, "terrain.json")) as f:
        meta = json.load(f)
    hpath = os.path.join(C.MODELS_DIR, meta["heightFile"])
    expect = ((meta["coarse"]["cells"] + 1) ** 2 + (meta["fine"]["cells"] + 1) ** 2) * 4
    size = os.path.getsize(hpath) if os.path.isfile(hpath) else -1
    good = size == expect
    ok = ok and good
    print(f"[validate] terrain_height   {'ok' if good else 'FAIL'}  {size} bytes (expected {expect})")
    missing = [n for n in DATA_FILES if not os.path.isfile(os.path.join(C.MODELS_DIR, n))]
    ok = ok and not missing
    print(f"[validate] osm data files   {'ok' if not missing else 'MISSING ' + str(missing)}")
    return ok


def main():
    t0 = time.time()
    generate_f15e.build()
    generate_a320.build()
    generate_b747.build()
    generate_map.build()
    print(f"[build_all] generated in {time.time() - t0:.1f}s")
    if not validate():
        print("[build_all] VALIDATION FAILED")
        sys.exit(1)
    print("[build_all] all assets valid")


if __name__ == "__main__":
    main()
