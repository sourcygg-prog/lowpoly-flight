"""Derives forest masks for the 3D trees from the rendered ground textures.

The ground textures (ground_near.jpg / ground_far.jpg, written by osm_extract.py) paint
OSM forests in a dark green. This picks those pixels and writes small 1-channel PNGs that
Trees.ts loads at runtime:

    public/models/forest_near.png  2048 px over the near texture area (about 12 m per px)
    public/models/forest_far.png   1024 px over the whole map            (about 70 m per px)

Run with plain Python (needs Pillow and numpy):  python blender_scripts/make_forest_mask.py
"""
import os

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "..", "public", "models")


def forest(path, size):
    a = np.asarray(Image.open(path).convert("RGB")).astype(np.int16)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    lum = (r + g + b) / 3
    m = ((lum < 88) & (g - r > 8) & (g - b > 18)).astype(np.float32)
    # area-average down to the output size, then keep cells that are mostly forest
    k = m.shape[0] // size
    m = m[: size * k, : size * k].reshape(size, k, size, k).mean(axis=(1, 3))
    return (np.clip((m - 0.35) / 0.4, 0, 1) * 255).astype(np.uint8)


def main():
    near = forest(os.path.join(MODELS, "ground_near.jpg"), 2048)
    far = forest(os.path.join(MODELS, "ground_far.jpg"), 1024)
    Image.fromarray(near).save(os.path.join(MODELS, "forest_near.png"), optimize=True)
    Image.fromarray(far).save(os.path.join(MODELS, "forest_far.png"), optimize=True)
    print("forest share near %.3f far %.3f" % ((near > 127).mean(), (far > 127).mean()))


if __name__ == "__main__":
    main()
