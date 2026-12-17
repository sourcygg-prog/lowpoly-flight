"""
F-15E Strike Eagle - procedural model, smooth shaded, USAF "Gunship Gray" (FS 36118).

Run:  blender -b -P blender_scripts/generate_f15e.py
Out:  public/models/f15e.glb

Blender frame: +Y nose, +X right wing, +Z up, origin = centre of mass.
Approx. real dimensions: length 19.4 m, span 13.0 m, height 5.6 m.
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


def mats():
    return dict(
        body=C.material("F15_Body", "#4E5357", roughness=0.58, metallic=0.14),
        radome=C.material("F15_Radome", "#43484C", roughness=0.66, metallic=0.05),
        panel=C.material("F15_Panel", "#474C50", roughness=0.56, metallic=0.14),
        canopy=C.material("F15_Canopy", "#2F3A40", roughness=0.05, metallic=0.75),
        frame=C.material("F15_CanopyFrame", "#3A3F43", roughness=0.5, metallic=0.2),
        nozzle=C.material("F15_Nozzle", "#7A7268", roughness=0.40, metallic=0.80),
        petal=C.material("F15_NozzlePetal", "#5C5650", roughness=0.45, metallic=0.70),
        missile=C.material("F15_Missile", "#DADDDF", roughness=0.45, metallic=0.1),
        seeker=C.material("F15_Seeker", "#20272C", roughness=0.1, metallic=0.6),
        marking=C.material("F15_Marking", "#2E3235", roughness=0.6, metallic=0.1),
        dark=C.material("F15_Intake", "#121416", roughness=0.9),
        gear=C.material("Gear_Strut", "#C9CDD1", roughness=0.45, metallic=0.25),
        tire=C.material("Gear_Tire", "#1D1E20", roughness=0.92),
        ab=C.material("Afterburner", "#FFB347", emission="#FFB347", emission_strength=4.0),
        ab_core=C.material("Afterburner_Core", "#FFE7C2", emission="#FFE7C2", emission_strength=6.0),
        nav_r=C.material("Nav_Red", "#EF4444", emission="#EF4444", emission_strength=3.0),
        nav_g=C.material("Nav_Green", "#22C55E", emission="#22C55E", emission_strength=3.0),
        nav_w=C.material("Nav_White", "#E8ECEF", emission="#E8ECEF", emission_strength=3.0),
        store=C.material("F15_Store", "#585D4F", roughness=0.7, metallic=0.1),
    )


# --------------------------------------------------------------------------- wing data
WING_ROOT = C.Station((1.60, 2.30, 0.05), (0, -7.10, 0), (0, 0, 1), 0.24)
WING_TIP = C.Station((6.52, -2.45, -0.03), (0, -2.10, 0), (0, 0, 1), 0.06)
WING_X0, WING_X1 = 1.60, 6.52
HINGE_C = 0.78


def wing_station(x, left=False):
    f = (x - WING_X0) / (WING_X1 - WING_X0)
    st = WING_ROOT.lerp(WING_TIP, f)
    return C.mirror_station(st) if left else st


FIN_ROOT_Z, FIN_TIP_Z = 0.45, 3.38


def fin_station(z, side):
    root = C.Station((1.62 * side, -4.25, FIN_ROOT_Z), (0, -3.45, 0), (side, 0, 0), 0.12)
    tip = C.Station((1.62 * side, -6.62, FIN_TIP_Z), (0, -1.32, 0), (side, 0, 0), 0.04)
    f = (z - FIN_ROOT_Z) / (FIN_TIP_Z - FIN_ROOT_Z)
    return root.lerp(tip, f)


def build():
    C.reset_scene()
    M = mats()
    body = C.MeshBuilder()

    # ---------------------------------------------------------------- forward fuselage
    n = 28
    secs = [
        Vector((0, 10.60, 0.04)),
        C.ring(10.05, 0.07, 0.22, 0.21, 0.20, n),
        C.ring(9.10, 0.12, 0.42, 0.41, 0.38, n),
        C.ring(7.90, 0.18, 0.58, 0.56, 0.52, n, p=2.1),
        C.ring(6.60, 0.22, 0.68, 0.66, 0.62, n, p=2.3),
        C.ring(5.00, 0.24, 0.76, 0.72, 0.70, n, p=2.5),
        C.ring(3.60, 0.22, 0.80, 0.74, 0.74, n, p=2.7),
        C.ring(1.50, 0.18, 0.80, 0.70, 0.75, n, p=2.9),
        C.ring(-1.00, 0.15, 0.76, 0.60, 0.72, n, p=3.0),
    ]
    seg_mats = [M["radome"], M["radome"], M["radome"]] + [M["body"]] * 6
    body.loft(secs, M["body"], mats=seg_mats)

    # ---------------------------------------------------------------- canopy (tandem)
    can = [
        Vector((0, 6.75, 0.86)),
        C.ring(6.10, 0.80, 0.40, 0.34, 0.12, 20),
        C.ring(5.05, 0.82, 0.54, 0.66, 0.12, 20),
        C.ring(3.80, 0.82, 0.56, 0.74, 0.12, 20),
        C.ring(2.55, 0.82, 0.52, 0.62, 0.12, 20),
        C.ring(1.55, 0.80, 0.40, 0.36, 0.12, 20),
        Vector((0, 0.70, 0.86)),
    ]
    body.loft(can, M["canopy"])
    # canopy frames: windscreen bow and the bar between the two cockpits
    for (yb, wb) in ((5.70, 0.47), (3.15, 0.56)):
        bow = [Vector((xx, yb, 0.82 + hh)) for xx, hh in
               ((-wb, 0.0), (-wb * 0.75, 0.42), (-wb * 0.38, 0.64), (0.0, 0.72), (wb * 0.38, 0.64),
                (wb * 0.75, 0.42), (wb, 0.0))]
        for a, b2 in zip(bow, bow[1:]):
            body.cylinder(a, b2, 0.035, 0.035, 6, M["frame"])
    # dorsal spine behind the canopy
    spine = [
        C.ring(1.90, 0.74, 0.46, 0.24, 0.25, 10),
        C.ring(-1.50, 0.66, 0.50, 0.16, 0.25, 10),
        C.ring(-4.60, 0.56, 0.46, 0.10, 0.20, 10),
        Vector((0, -6.20, 0.50)),
    ]
    body.loft(spine, M["body"])

    # ---------------------------------------------------------------- centre body (+CFTs)
    nb = 24
    bsecs = [
        C.ring(4.00, -0.06, 1.70, 0.48, 0.70, nb, p=4.0),
        C.ring(2.80, -0.03, 1.96, 0.56, 0.72, nb, p=4.0),
        C.ring(0.00, 0.00, 2.06, 0.58, 0.72, nb, p=4.0),
        C.ring(-3.00, 0.00, 2.00, 0.55, 0.70, nb, p=4.0),
        C.ring(-5.00, 0.02, 1.72, 0.50, 0.64, nb, p=3.6),
        C.ring(-6.30, 0.04, 1.36, 0.44, 0.56, nb, p=3.2),
    ]
    body.loft(bsecs, M["body"])

    # ---------------------------------------------------------------- intakes (raked)
    for side in (-1, 1):
        xi, w = 1.42 * side, 0.50
        z0, z1 = -0.72, 0.44
        prof = [(-w, z0 + 0.12), (-w + 0.12, z0), (w - 0.12, z0), (w, z0 + 0.12),
                (w, z1 - 0.10), (w - 0.10, z1), (-w + 0.10, z1), (-w, z1 - 0.10)]

        def iring(y_top, y_bot):
            pts = []
            for dx, z in prof:
                t = (z - z0) / (z1 - z0)
                pts.append(Vector((xi + dx, y_bot + (y_top - y_bot) * t, z)))
            return pts

        front = iring(5.35, 4.62)
        mid = iring(3.70, 3.40)
        back = iring(1.80, 1.80)
        ids_f = [body.v(p) for p in front]
        ids_m = [body.v(p) for p in mid]
        ids_b = [body.v(p) for p in back]
        k = len(prof)
        for a, b in ((ids_f, ids_m), (ids_m, ids_b)):
            for i in range(k):
                body.face([a[i], a[(i + 1) % k], b[(i + 1) % k], b[i]], M["body"])
        body.face(list(reversed(ids_f)), M["dark"])
        body.face(ids_b, M["body"])

    # ---------------------------------------------------------------- engines / nozzles
    for side in (-1, 1):
        x = 0.68 * side
        body.cylinder((x, -3.80, -0.05), (x, -8.15, -0.05), 0.66, 0.60, 24, M["body"], cap0=False, cap1=False)
        body.cylinder((x, -8.15, -0.05), (x, -8.45, -0.05), 0.60, 0.58, 24, M["nozzle"], cap0=False, cap1=False)
        # convergent-divergent nozzle petals ("turkey feathers")
        petals = 16
        for k in range(petals):
            a0 = 2 * math.pi * k / petals
            a1 = 2 * math.pi * (k + 0.82) / petals
            ring_a = [Vector((x + math.cos(a) * r, y, -0.05 + math.sin(a) * r)) for a, r, y in
                      ((a0, 0.585, -8.45), (a1, 0.585, -8.45))]
            ring_b = [Vector((x + math.cos(a) * r, y, -0.05 + math.sin(a) * r)) for a, r, y in
                      ((a0, 0.53, -9.05), (a1, 0.53, -9.05))]
            body.poly([ring_a[0], ring_a[1], ring_b[1], ring_b[0]], M["petal"])
            body.poly([ring_b[0], ring_b[1], ring_a[1], ring_a[0]], M["petal"])
        body.cylinder((x, -8.45, -0.05), (x, -8.90, -0.05), 0.50, 0.42, 20, M["dark"], cap0=False, cap1=True)
        # tail booms carrying fins and stabilators
        boom = [
            C.ring(-3.60, 0.10, 0.24, 0.30, 0.30, 8, xc=1.62 * side, p=3.0),
            C.ring(-7.40, 0.08, 0.22, 0.26, 0.26, 8, xc=1.62 * side, p=3.0),
            Vector((1.62 * side, -8.40, 0.08)),
        ]
        body.loft(boom, M["body"])

    # ---------------------------------------------------------------- wings (fixed part)
    flap_x = (1.95, 3.95)
    ail_x = (4.10, 6.20)
    for left in (False, True):
        root = wing_station(WING_X0, left)
        tip = wing_station(WING_X1, left)
        C.panel(body, [root, tip], 0.0, HINGE_C, M["body"])
        # fixed trailing-edge strips between moving surfaces
        for xa, xb in ((WING_X0, flap_x[0]), (flap_x[1], ail_x[0]), (ail_x[1], WING_X1)):
            C.panel(body, [wing_station(xa, left), wing_station(xb, left)], HINGE_C, 1.0, M["body"])

    # ---------------------------------------------------------------- vertical tails (fixed)
    rud_z = (0.80, 2.25)
    for side in (-1, 1):
        r0, r1 = fin_station(FIN_ROOT_Z, side), fin_station(FIN_TIP_Z, side)
        C.panel(body, [r0, r1], 0.0, 0.70, M["body"])
        for za, zb in ((FIN_ROOT_Z, rud_z[0]), (rud_z[1], FIN_TIP_Z)):
            C.panel(body, [fin_station(za, side), fin_station(zb, side)], 0.70, 1.0, M["body"])

    # ---------------------------------------------------------------- nav lights
    body.box((-6.55, -2.95, -0.05), (0.10, 0.22, 0.08), M["nav_r"])
    body.box((6.55, -2.95, -0.05), (0.10, 0.22, 0.08), M["nav_g"])
    body.box((-1.62, -7.95, 3.40), (0.08, 0.20, 0.08), M["nav_w"])
    body.box((1.62, -7.95, 3.40), (0.08, 0.20, 0.08), M["nav_w"])

    # ---------------------------------------------------------------- external stores
    tank = [(0.0, 0.0), (0.18, 0.25), (0.34, 0.9), (0.36, 2.2), (0.34, 3.8), (0.22, 4.7), (0.0, 5.2)]
    tank_m = [M["body"]] * (len(tank) - 1)
    for side in (-1, 1):
        x = 3.40 * side
        C.lathe(body, (x, -3.70, -0.86), (0, 1, 0), tank, 12, tank_m)
        body.loft([
            [Vector((x - 0.07, 0.30, -0.52)), Vector((x + 0.07, 0.30, -0.52)),
             Vector((x + 0.07, -2.70, -0.52)), Vector((x - 0.07, -2.70, -0.52))],
            [Vector((x - 0.06, 0.10, -0.08)), Vector((x + 0.06, 0.10, -0.08)),
             Vector((x + 0.06, -2.50, -0.08)), Vector((x - 0.06, -2.50, -0.08))],
        ], M["body"])
        # conformal-tank bombs (3 per side)
        bomb = [(0.0, 0.0), (0.10, 0.15), (0.15, 0.6), (0.14, 1.3), (0.0, 1.75)]
        for y0 in (1.30, -0.50, -2.30):
            C.lathe(body, (1.86 * side, y0 - 0.9, -0.84), (0, 1, 0), bomb, 8, [M["store"]] * (len(bomb) - 1))
    C.lathe(body, (0.0, -2.55, -1.16), (0, 1, 0), tank, 12, tank_m)

    # AIM-9 Sidewinders on the wing pylon rails, AIM-120 on the CFT corners
    def missile(origin, length, radius, fins):
        o = Vector(origin)
        prof = [(0.0, 0.0), (radius * 0.8, 0.12), (radius, 0.35), (radius, length - 0.1), (radius * 0.7, length)]
        mats_m = [M["seeker"], M["missile"], M["missile"], M["missile"]]
        C.lathe(body, o, (0, -1, 0), prof, 12, mats_m)
        for k in range(4):
            a = math.pi / 4 + k * math.pi / 2
            d = Vector((math.cos(a), 0, math.sin(a)))
            for (y0, span) in ((0.55, fins[0]), (length - 0.55, fins[1])):
                p0 = o + Vector((0, -y0, 0)) + d * radius
                body.poly([p0, p0 + Vector((0, -0.35, 0)), p0 + Vector((0, -0.42, 0)) + d * span,
                           p0 + Vector((0, -0.12, 0)) + d * span], M["missile"])
                body.poly([p0 + Vector((0, -0.12, 0)) + d * span, p0 + Vector((0, -0.42, 0)) + d * span,
                           p0 + Vector((0, -0.35, 0)), p0], M["missile"])

    for side in (-1, 1):
        missile((3.05 * side, 0.85, -0.78), 2.9, 0.065, (0.22, 0.24))
        missile((3.75 * side, 0.85, -0.78), 2.9, 0.065, (0.22, 0.24))
        missile((2.10 * side, 2.55, -0.62), 3.65, 0.09, (0.14, 0.22))

    # tail markings: dark band across both fin tips
    for side in (-1, 1):
        st0, st1 = fin_station(2.75, side), fin_station(3.15, side)
        for sgn in (1, -1):
            q = [st0.point(0.02, sgn), st0.point(0.68, sgn), st1.point(0.68, sgn), st1.point(0.02, sgn)]
            off = Vector((0.012 * sgn * side, 0, 0))
            q = [p + off for p in q]
            if sgn * side < 0:
                q.reverse()
            body.poly(q, M["marking"])

    body.build("body", smooth=True, sharp_deg=38.0)

    # ================================================================ moving parts
    # ailerons + flaps
    for left, sfx in ((True, "l"), (False, "r")):
        for name, (xa, xb) in (("aileron", ail_x), ("flap", flap_x)):
            sa, sb = wing_station(xa, left), wing_station(xb, left)
            frame = C.hinge_frame(sa, sb, HINGE_C, up_hint=Vector((0, 0, 1)))
            b = C.MeshBuilder()
            C.panel(b, [sa, sb], HINGE_C, 1.0, M["panel"])
            b.build(f"{name}_{sfx}", frame, smooth=True)

    # rudders
    for side, sfx in ((-1, "l"), (1, "r")):
        sa, sb = fin_station(rud_z[0], side), fin_station(rud_z[1], side)
        frame = C.hinge_frame(sa, sb, 0.70, up_hint=Vector((1, 0, 0)), axis_sign_ref=Vector((0, 0, 1)))
        b = C.MeshBuilder()
        C.panel(b, [sa, sb], 0.70, 1.0, M["panel"])
        b.build(f"rudder_{sfx}", frame)

    # all-moving stabilators (elevator_l / elevator_r), pivot at 38 % root chord
    for side, sfx in ((-1, "l"), (1, "r")):
        root = C.Station((1.86 * side, -5.55, -0.02), (0, -2.85, 0), (0, 0, 1), 0.10)
        tip = C.Station((5.00 * side, -8.05, -0.02), (0, -1.10, 0), (0, 0, 1), 0.035)
        pivot = Vector((3.0 * side, -5.55 - 2.85 * 0.38, -0.02))
        frame = C.frame_from_axes(pivot, Vector((1, 0, 0)), Vector((0, 0, 1)))
        b = C.MeshBuilder()
        C.panel(b, [root, tip], 0.0, 1.0, M["panel"])
        b.build(f"elevator_{sfx}", frame)

    # ---------------------------------------------------------------- landing gear
    # Ground plane sits at z = -2.25 (wheel bottoms) with the gear extended.
    def gear(name, pivot, axle_z, wheel_r, wheel_w, wheel_dx, strut_r):
        b = C.MeshBuilder()
        px, py, pz = pivot
        b.cylinder((px, py, pz), (px, py, axle_z + wheel_r * 0.35), strut_r, strut_r * 0.85, 8, M["gear"])
        b.box((px, py - 0.05, axle_z + 0.05), (abs(wheel_dx) * 2 + 0.08 if wheel_dx else 0.10, 0.10, 0.22), M["gear"])
        if wheel_dx == 0:
            C.wheel(b, (px, py, axle_z), wheel_r, wheel_w, M["tire"], M["gear"])
        else:
            C.wheel(b, (px + wheel_dx, py, axle_z), wheel_r, wheel_w, M["tire"], M["gear"])
        frame = C.frame_from_axes(Vector(pivot), Vector((1, 0, 0)), Vector((0, 0, 1)))
        b.build(name, frame)

    gear("gear_front", (0.0, 6.05, -0.42), -1.92, 0.33, 0.18, 0.0, 0.065)
    gear("gear_main_l", (-1.30, -0.95, -0.62), -1.83, 0.42, 0.26, -0.18, 0.08)
    gear("gear_main_r", (1.30, -0.95, -0.62), -1.83, 0.42, 0.26, 0.18, 0.08)

    # ---------------------------------------------------------------- afterburner plumes
    for side, sfx in ((-1, "l"), (1, "r")):
        x = 0.68 * side
        origin = Vector((x, -8.85, -0.05))
        b = C.MeshBuilder()
        b.cylinder(origin, origin + Vector((0, -3.6, 0)), 0.46, 0.05, 12, M["ab"], cap0=False, cap1=False)
        b.cylinder(origin + Vector((0, -0.02, 0)), origin + Vector((0, -2.1, 0)), 0.30, 0.02, 10,
                   M["ab_core"], cap0=False, cap1=False)
        frame = C.frame_from_axes(origin, Vector((1, 0, 0)), Vector((0, 0, 1)))
        b.build(f"afterburner_{sfx}", frame, recalc=False)

    # camera anchors
    C.empty("cam_cockpit", (0.0, 4.75, 1.22))

    path = C.export_glb("f15e.glb")
    print(f"[f15e] tris={C.count_tris()} -> {path}")
    return path


if __name__ == "__main__":
    build()
