"""
Boeing 747-300 (stretched upper deck, no winglets, JT9D) - procedural model, smooth shaded.

Run:  blender -b -P blender_scripts/generate_b747.py
Out:  public/models/b747.glb

Blender frame: +Y nose, +X right wing, +Z up, origin = centre of mass.
Real dimensions: length 70.66 m, span 59.64 m, height 19.33 m.
Livery: fictional (white, grey belly, dark green cheat line and tail with a gold band).
"""

import os
import sys

try:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
except NameError:
    pass

import math  # noqa: E402
from mathutils import Vector  # noqa: E402
import common as C  # noqa: E402

GROUND_Z = -5.60  # wheel contact plane with gear extended


def mats():
    return dict(
        white=C.material("B747_White", "#EEF0F1", roughness=0.35, metallic=0.05),
        belly=C.material("B747_Belly", "#B8BEC4", roughness=0.40, metallic=0.20),
        navy=C.material("B747_Navy", "#0E4A33", roughness=0.40, metallic=0.10),
        gold=C.material("B747_Gold", "#C9A24A", roughness=0.35, metallic=0.40),
        door=C.material("B747_Door", "#D3D7DA", roughness=0.40, metallic=0.05),
        wing=C.material("B747_Wing", "#A7ADB3", roughness=0.50, metallic=0.30),
        flap=C.material("B747_Flap", "#9CA3AA", roughness=0.50, metallic=0.30),
        engine=C.material("B747_Engine", "#D9DCDF", roughness=0.30, metallic=0.25),
        lip=C.material("B747_Lip", "#CBD0D5", roughness=0.18, metallic=0.90),
        dark=C.material("B747_EngineDark", "#1B1D1F", roughness=0.80),
        exhaust=C.material("B747_Exhaust", "#4A4744", roughness=0.50, metallic=0.60),
        fan=C.material("B747_Fan", "#767D84", roughness=0.35, metallic=0.70),
        spinner=C.material("B747_Spinner", "#C4C9CE", roughness=0.30, metallic=0.60),
        glass=C.material("B747_Glass", "#1A222A", roughness=0.15, metallic=0.40),
        gear=C.material("Gear_Strut", "#B9BEC4", roughness=0.32, metallic=0.75),
        tire=C.material("Gear_Tire", "#141516", roughness=0.97),
        nav_r=C.material("Nav_Red", "#EF4444", emission="#EF4444", emission_strength=3.0),
        nav_g=C.material("Nav_Green", "#22C55E", emission="#22C55E", emission_strength=3.0),
        nav_w=C.material("Nav_White", "#E8ECEF", emission="#E8ECEF", emission_strength=3.0),
    )


# ------------------------------------------------------------------ wing geometry
TAN_LE = math.tan(math.radians(40.0))
DIHEDRAL = math.tan(math.radians(7.0))
ROOT_X, KINK_X, TIP_X = 2.0, 21.5, 29.82
ROOT_LE_Y = 9.5


def wing_le_y(x):
    return ROOT_LE_Y - (x - ROOT_X) * TAN_LE


def wing_z(x):
    return -2.2 + (x - ROOT_X) * DIHEDRAL


TAN_TE_IN = math.tan(math.radians(19.0))
TE_ROOT = -7.0
TE_KINK = TE_ROOT - (KINK_X - ROOT_X) * TAN_TE_IN
TE_TIP = -18.05


def wing_te_y(x):
    if x <= KINK_X:
        return TE_ROOT - (x - ROOT_X) * TAN_TE_IN
    f = (x - KINK_X) / (TIP_X - KINK_X)
    return TE_KINK + (TE_TIP - TE_KINK) * f


def wing_station(x):
    le_y = wing_le_y(x)
    chord = le_y - wing_te_y(x)
    # thickness: 13 % at root -> 9 % at kink -> 8 % at tip
    if x <= KINK_X:
        tc = 0.13 + (0.09 - 0.13) * (x - ROOT_X) / (KINK_X - ROOT_X)
    else:
        tc = 0.09 + (0.08 - 0.09) * (x - KINK_X) / (TIP_X - KINK_X)
    tdir = Vector((-DIHEDRAL, 0, 1)).normalized()
    return C.Station((x, le_y, wing_z(x)), (0, -chord, 0), tdir, chord * tc * 0.5)


def mirror(st, left):
    return C.mirror_station(st) if left else st


def build():
    C.reset_scene()
    M = mats()
    body = C.MeshBuilder()
    deco = C.MeshBuilder()  # thin decals (windows, cheat line), explicit winding

    # ================================================================ fuselage
    # main deck: a near-circular tube (6.5 m wide); upper deck: a narrower hump on top of
    # the front 45 %, which is what makes a 747 look like a 747
    n = 36
    R = 3.25
    spec = [  # y, zc, hw, ht, hb  (main tube only)
        (32.70, -0.75, 0.80, 0.80, 0.75),
        (31.80, -0.55, 1.55, 1.55, 1.45),
        (30.60, -0.35, 2.25, 2.20, 2.15),
        (29.00, -0.15, 2.80, 2.75, 2.75),
        (27.00, -0.05, 3.15, 3.10, 3.15),
        (24.60, 0.00, R, R, 3.35),
        (16.00, 0.00, R, R, 3.40),
        (8.00, 0.00, R, R, 3.40),
        (4.00, 0.00, R, R, 3.40),
        (1.50, 0.00, R, R, 3.40),
        (-1.00, 0.00, R, R, 3.40),
        (-12.0, 0.00, R, R, 3.35),
        (-20.0, 0.00, R, R, R),
        (-24.5, 0.25, 3.15, 3.05, 2.95),
        (-29.0, 0.90, 2.60, 2.40, 1.90),
        (-33.0, 1.55, 1.75, 1.60, 1.00),
        (-36.2, 2.05, 0.85, 0.75, 0.45),
        (-37.6, 2.20, 0.35, 0.30, 0.25),
    ]
    # upper deck crown height and half width along the fuselage (747-300 stretched deck)
    HUMP = [  # y, crown z, half width
        (32.40, -0.05, 0.40),
        (32.00, 0.90, 0.90),
        (31.30, 2.10, 1.45),
        (30.30, 3.30, 1.90),
        (29.00, 4.30, 2.20),
        (27.60, 4.95, 2.32),
        (26.00, 5.25, 2.36),
        (24.00, 5.35, 2.36),
        (8.00, 5.35, 2.36),
        (5.00, 5.20, 2.30),
        (3.00, 4.80, 2.15),
        (1.40, 4.20, 1.95),
        (0.00, 3.65, 1.65),
        (-1.20, 3.25, 1.20),
    ]

    def interp(table, y, col):
        if y >= table[0][0]:
            return table[0][col] if y <= table[0][0] + 0.01 else None
        for a, b in zip(table, table[1:]):
            if b[0] <= y <= a[0]:
                f = (a[0] - y) / (a[0] - b[0])
                return a[col] + (b[col] - a[col]) * f
        return None

    def hump_at(y):
        crown = interp(HUMP, y, 1)
        if crown is None:
            return None
        return crown, interp(HUMP, y, 2)

    def main_at(y):
        for a, b in zip(spec, spec[1:]):
            if b[0] <= y <= a[0]:
                f = (a[0] - y) / (a[0] - b[0])
                return tuple(a[k] + (b[k] - a[k]) * f for k in range(1, 5))
        return spec[-1][1:]

    def top_z(y, x):
        """Height of the upper fuselage surface at (x, y), main tube and hump combined."""
        zc, hw, ht, _hb = main_at(y)
        z = zc + ht * math.sqrt(max(0.0, 1 - (x / hw) ** 2)) if abs(x) < hw else zc
        h = hump_at(y)
        if h:
            crown, wu = h
            zcu = zc + ht * 0.35
            htu = crown - zcu
            if htu > 0 and abs(x) < wu:
                z = max(z, zcu + htu * math.sqrt(max(0.0, 1 - (x / wu) ** 2)) ** 0.85)
        return z

    def fuse_ring(y, zc, hw, ht, hb):
        pts = []
        for k in range(n):
            a = 2 * math.pi * k / n + math.pi / n
            c, s_ = math.cos(a), math.sin(a)
            x = hw * c
            if s_ >= 0:
                z = top_z(y, x)
                # keep the side points on the tube outline where the hump does not reach
                z = max(z, zc + ht * s_) if abs(x) > hw * 0.98 else z
            else:
                z = zc + hb * s_
            pts.append(Vector((x, y, z)))
        return pts

    rings = [fuse_ring(*row) for row in spec]
    # extra rings along the hump so its front and back slopes are smooth
    extra = [32.2, 31.4, 30.6, 30.0, 28.6, 27.7, 25.8, 6.0, 4.0, 2.4, 0.6, -0.4]
    allrows = sorted([r[0] for r in spec] + extra, reverse=True)
    rings = [fuse_ring(y, *main_at(y)) for y in allrows]
    spec_y = allrows
    f_start = len(body.faces)
    body.loft([Vector((0, 33.25, -0.75))] + rings, M["white"])
    belly_i = body._mi(M["belly"])
    for fi in range(f_start, len(body.faces)):
        zc = sum(body.verts[v].z for v in body.faces[fi]) / len(body.faces[fi])
        yc = sum(body.verts[v].y for v in body.faces[fi]) / len(body.faces[fi])
        ring_z = 0.0 if yc > -24 else (yc + 24) * -0.14
        if zc < ring_z - 1.25:
            body.face_mat[fi] = belly_i

    def side_x(y, z):
        """Outermost x of the fuselage surface at height z (bisection on the top profile)."""
        zc, hw, ht, hb = main_at(y)
        if z <= zc:
            return hw * math.sqrt(max(0.0, 1 - ((z - zc) / hb) ** 2))
        lo, hi = 0.0, hw
        if top_z(y, 0.0) < z:
            return 0.0
        for _ in range(30):
            mid = (lo + hi) / 2
            if top_z(y, mid) >= z:
                lo = mid
            else:
                hi = mid
        return lo

    def side_quad(y0, y1, z0, z1, mat, side, off=0.02):
        pts = []
        for (y, z) in ((y0, z0), (y1, z0), (y1, z1), (y0, z1)):
            x = side_x(y, z)
            # outward normal from the local slope of the outline
            x2 = side_x(y, z + 0.05)
            nrm = Vector((1.0, 0, (x - x2) / 0.05)).normalized()
            p = Vector((x, y, z)) + nrm * off
            pts.append(Vector((p.x * side, p.y, p.z)))
        # corners run clockwise seen from outside on the right side: flip there (the mirror
        # already flips the left side)
        if side > 0:
            pts.reverse()
        deco.poly(pts, mat)

    doors = [(23.4, 22.3), (13.2, 12.1), (1.6, 0.5), (-10.6, -11.7), (-21.2, -22.3)]
    for side in (1, -1):
        # main deck windows
        y = 24.6
        while y > -25.5:
            if not any(b2 + 0.2 >= y >= a2 - 0.35 for (b2, a2) in doors):
                side_quad(y, y - 0.26, 0.78, 1.18, M["glass"], side)
            y -= 0.51
        for (b2, a2) in doors:
            side_quad(b2, a2, -0.35, 1.75, M["door"], side, 0.015)
            side_quad(b2 - 0.3, a2 + 0.3, 1.0, 1.4, M["glass"], side, 0.024)
        # stretched upper deck windows
        y = 24.0
        while y > 5.6:
            side_quad(y, y - 0.24, 4.05, 4.40, M["glass"], side)
            y -= 0.53
        # cockpit side windows on the nose slope
        side_quad(31.25, 30.65, 1.75, 2.35, M["glass"], side, 0.03)
        side_quad(30.55, 29.85, 2.35, 3.05, M["glass"], side, 0.03)
        side_quad(29.70, 29.05, 2.95, 3.55, M["glass"], side, 0.03)
        # dark green cheat line with gold pinstripe
        # in short pieces so they follow the fuselage where it tapers
        yy = 27.0
        while yy > -27.0:
            y2 = max(-27.0, yy - 2.0)
            side_quad(yy, y2, -0.25, 0.35, M["navy"], side, 0.03)
            side_quad(yy, y2, -0.42, -0.32, M["gold"], side, 0.03)
            yy = y2

    # cockpit windscreen on the upper nose
    def face_quads(k, i0, i1):
        for i in range(i0, i1):
            a2, b2 = rings[i], rings[i + 1]
            yield a2[k], a2[(k + 1) % n], b2[(k + 1) % n], b2[k]

    # cockpit windows on the front of the upper deck (between the rings at y 30.0 and 28.6)
    i0 = spec_y.index(30.6)
    for k in range(6, 12):
        for A, B, Cc, D in face_quads(k, i0, i0 + 1):
            C.quad_overlay(deco, A, B, Cc, D, 0.08, 0.92, 0.1, 0.8, 0.03, M["glass"])

    # ================================================================ wings
    flap_x = (3.4, 21.3)
    ail_x = (22.5, 28.6)
    HC = 0.72
    for left in (False, True):
        sx = -1 if left else 1
        root, kink, tip = (mirror(wing_station(x), left) for x in (ROOT_X, KINK_X, TIP_X))
        C.panel(body, [root, kink, tip], 0.0, HC, M["wing"])
        for xa, xb in ((ROOT_X, flap_x[0]), (flap_x[1], KINK_X), (KINK_X, ail_x[0]), (ail_x[1], TIP_X)):
            C.panel(body, [mirror(wing_station(xa), left), mirror(wing_station(xb), left)], HC, 1.0, M["wing"])

        # flap-track fairings (canoes)
        for fx in (8.0, 15.0, 25.0):
            x = sx * fx
            te = wing_te_y(fx)
            z = wing_z(fx) - wing_station(fx).t * 0.6
            can = [
                Vector((x, te + 4.2, z + 0.05)),
                C.ring(te + 1.8, z - 0.30, 0.28, 0.32, 0.38, 6, xc=x),
                C.ring(te - 0.6, z - 0.25, 0.24, 0.28, 0.32, 6, xc=x),
                Vector((x, te - 2.6, z - 0.05)),
            ]
            body.loft(can, M["wing"])

        # nav lights
        body.box((sx * (TIP_X + 0.05), wing_le_y(TIP_X) - 1.2, wing_z(TIP_X)), (0.16, 0.35, 0.14),
                 M["nav_g"] if sx > 0 else M["nav_r"])

    # ================================================================ engines
    engines = []  # (index, x, y_front, z_centre)
    for idx, x in ((1, -21.0), (2, -11.8), (3, 11.8), (4, 21.0)):
        ax = abs(x)
        y_le = wing_le_y(ax)
        zc = wing_z(ax) - (2.0 if ax < 15 else 1.95)
        y_f = y_le + (4.6 if ax < 15 else 4.3)
        engines.append((idx, x, y_f, zc))
        o = Vector((x, y_f, zc))
        prof = [
            (0.0, -0.95), (1.10, -0.95), (1.12, -0.12), (1.28, 0.0), (1.40, -0.50),
            (1.42, -2.60), (1.32, -5.00), (1.08, -6.60), (0.80, -6.65), (0.62, -8.20), (0.0, -9.20),
        ]
        prof = [(r, -d) for (r, d) in prof]  # offsets measured backwards along -Y
        segs = [M["dark"], M["dark"], M["lip"], M["engine"], M["engine"], M["engine"], M["engine"],
                M["dark"], M["exhaust"], M["exhaust"]]
        C.lathe(body, o, Vector((0, -1, 0)), prof, 28, segs)
        # pylon
        top_z = wing_z(ax) - wing_station(ax).t * 0.4
        pyl_b = [Vector((x + dx, y, zc + 1.15)) for dx, y in
                 ((-0.28, y_f - 1.4), (0.28, y_f - 1.4), (0.28, y_f - 6.6), (-0.28, y_f - 6.6))]
        pyl_t = [Vector((x + dx, y, top_z)) for dx, y in
                 ((-0.24, y_le - 0.2), (0.24, y_le - 0.2), (0.24, y_le - 7.8), (-0.24, y_le - 7.8))]
        body.loft([pyl_b, pyl_t], M["engine"])

    # ================================================================ tail
    def fin_station(z):
        root = C.Station((0, -23.2, 2.6), (0, -11.5, 0), (1, 0, 0), 0.58)
        tip = C.Station((0, -34.4, 13.8), (0, -3.6, 0), (1, 0, 0), 0.18)
        return root.lerp(tip, (z - 2.6) / (13.8 - 2.6))

    rud_z = (3.6, 13.2)
    fin_mats = M["navy"]
    C.panel(body, [fin_station(2.6), fin_station(13.8)], 0.0, 0.70, fin_mats)
    for za, zb in ((2.6, rud_z[0]), (rud_z[1], 13.8)):
        C.panel(body, [fin_station(za), fin_station(zb)], 0.70, 1.0, fin_mats)
    body.box((0, -37.8, 2.25), (0.16, 0.3, 0.16), M["nav_w"])
    for side in (1, -1):
        st0, st1 = fin_station(5.6), fin_station(8.4)
        q = [st0.point(0.0, side), st0.point(0.70, side), st1.point(0.70, side), st1.point(0.0, side)]
        q = [p + Vector((0.025 * side, 0, 0)) for p in q]
        if side < 0:
            q.reverse()
        deco.poly(q, M["gold"])

    def stab_station(x, left):
        root = C.Station((1.0, -27.2, 1.30), (0, -9.8, 0), Vector((-DIHEDRAL, 0, 1)).normalized(), 0.45)
        tip = C.Station((11.0, -27.2 - 10.0 * TAN_LE, 1.30 + 10.0 * DIHEDRAL), (0, -2.8, 0),
                        Vector((-DIHEDRAL, 0, 1)).normalized(), 0.13)
        st = root.lerp(tip, (x - 1.0) / 10.0)
        return C.mirror_station(st) if left else st

    elev_x = (2.3, 10.6)
    EHC = 0.70
    for left in (False, True):
        C.panel(body, [stab_station(1.0, left), stab_station(11.0, left)], 0.0, EHC, M["white"])
        for xa, xb in ((1.0, elev_x[0]), (elev_x[1], 11.0)):
            C.panel(body, [stab_station(xa, left), stab_station(xb, left)], EHC, 1.0, M["white"])

    body.build("body", smooth=True, sharp_deg=34.0)
    deco.build("body_decals", recalc=False)

    # ================================================================ moving surfaces
    for left, sfx in ((True, "l"), (False, "r")):
        for name, (xa, xb), mat in (("aileron", ail_x, M["flap"]), ("flap", flap_x, M["flap"])):
            sa, sb = mirror(wing_station(xa), left), mirror(wing_station(xb), left)
            up = Vector((0, 0, 1))
            frame = C.hinge_frame(sa, sb, HC, up_hint=up)
            b = C.MeshBuilder()
            C.panel(b, [sa, sb], HC, 1.0, mat)
            b.build(f"{name}_{sfx}", frame, smooth=True)
        sa, sb = stab_station(elev_x[0], left), stab_station(elev_x[1], left)
        frame = C.hinge_frame(sa, sb, EHC, up_hint=Vector((0, 0, 1)))
        b = C.MeshBuilder()
        C.panel(b, [sa, sb], EHC, 1.0, M["white"])
        b.build(f"elevator_{sfx}", frame)

    sa, sb = fin_station(rud_z[0]), fin_station(rud_z[1])
    frame = C.hinge_frame(sa, sb, 0.70, up_hint=Vector((1, 0, 0)), axis_sign_ref=Vector((0, 0, 1)))
    b = C.MeshBuilder()
    C.panel(b, [sa, sb], 0.70, 1.0, M["navy"])
    b.build("rudder", frame)

    # ================================================================ fans
    for idx, x, y_f, zc in engines:
        centre = Vector((x, y_f - 0.80, zc))
        b = C.MeshBuilder()
        # spinner cone pointing forward
        C.lathe(b, centre, Vector((0, 1, 0)), [(0.0, -0.10), (0.36, -0.10), (0.30, 0.20), (0.0, 0.52)], 10,
                [M["spinner"], M["spinner"], M["spinner"]])
        blades = 14
        for k in range(blades):
            a = 2 * math.pi * k / blades
            radial = Vector((math.cos(a), 0, math.sin(a)))
            tangent = Vector((-math.sin(a), 0, math.cos(a)))
            fwd = Vector((0, 1, 0))
            twist = math.radians(38.0)
            chord_dir = (fwd * math.cos(twist) + tangent * math.sin(twist)).normalized()
            thick_dir = chord_dir.cross(radial).normalized()
            r0, r1, ch, th = 0.30, 1.07, 0.34, 0.035
            pts = []
            for r in (r0, r1):
                c = centre + radial * r
                pts.append([c + chord_dir * (ch / 2) + thick_dir * th, c - chord_dir * (ch / 2) + thick_dir * th,
                            c - chord_dir * (ch / 2) - thick_dir * th, c + chord_dir * (ch / 2) - thick_dir * th])
            b.loft(pts, M["fan"])
        frame = C.frame_from_axes(centre, Vector((0, 1, 0)), Vector((0, 0, 1)))
        b.build(f"fan_{idx}", frame)

    # ================================================================ landing gear
    def bogie(b, x, y, axle_z, wheel_r, wheel_w, rows, track):
        b.box((x, y, axle_z + 0.05), (0.30, (rows - 1) * 1.56 + 0.5 if rows > 1 else 0.4, 0.26), M["gear"])
        for row in range(rows):
            yy = y + (row - (rows - 1) / 2) * 1.56
            for dx in (-track, track):
                C.wheel(b, (x + dx, yy, axle_z), wheel_r, wheel_w, M["tire"], M["gear"], sides=10)
            b.box((x, yy, axle_z), (track * 2 - wheel_w, 0.16, 0.16), M["gear"])

    wheel_r = 0.62
    axle_z = GROUND_Z + wheel_r
    # nose gear: twin wheels, folds forward
    b = C.MeshBuilder()
    pivot = Vector((0, 25.8, -2.6))
    b.cylinder(pivot, (0, 25.8, axle_z + 0.3), 0.16, 0.13, 8, M["gear"])
    bogie(b, 0.0, 25.8, axle_z, wheel_r, 0.45, 1, 0.36)
    b.build("gear_front", C.frame_from_axes(pivot, Vector((1, 0, 0)), Vector((0, 0, 1))))

    # main gear: body + wing bogie per side, both hinged on the same lateral axis
    y_g = -3.6
    for side, sfx in ((-1, "l"), (1, "r")):
        b = C.MeshBuilder()
        pivot = Vector((3.45 * side, y_g, -2.45))
        for gx in (1.9, 5.0):
            x = gx * side
            b.cylinder((x, y_g, -2.45), (x, y_g, axle_z + 0.15), 0.22, 0.18, 8, M["gear"])
            bogie(b, x, y_g, axle_z, wheel_r, 0.49, 2, 0.62)
        b.build(f"gear_main_{sfx}", C.frame_from_axes(pivot, Vector((1, 0, 0)), Vector((0, 0, 1))))

    C.empty("cam_cockpit", (-0.55, 28.9, 4.0))

    path = C.export_glb("b747.glb")
    print(f"[b747] tris={C.count_tris()} -> {path}")
    return path


if __name__ == "__main__":
    build()
