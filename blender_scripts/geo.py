"""Shared map projection for the Ruhr / Gelsenkirchen map.

Local metric plane centred on (LAT0, LON0): x = east, y = north (metres).
Plain Python, usable both inside Blender and in the data-preparation scripts.
"""
import math

LAT0 = 51.47
LON0 = 7.19
HALF = 36000.0              # map covers [-HALF, HALF] in x and y (72 km)
KY = 110574.0               # metres per degree latitude (approx. at 51.5 N)

# coarse terrain grid over the whole map
COARSE_CELLS = 120          # 600 m cells
# fine terrain grid around Gelsenkirchen (aligned to the coarse grid)
FINE_X0, FINE_Y0, FINE_SIZE = -19800.0, -2400.0, 24000.0
FINE_CELLS = 160            # 150 m cells
EDGE_LEVEL = 60.0           # terrain blends to this height at the map edge
EDGE_BLEND = 3000.0


def kx(lat):
    return math.cos(math.radians(lat)) * 111320.0


def to_xy(lat, lon):
    return (lon - LON0) * kx(lat), (lat - LAT0) * KY


def to_latlon(x, y):
    lat = LAT0 + y / KY
    return lat, LON0 + x / kx(lat)
