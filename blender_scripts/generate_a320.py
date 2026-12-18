"""
Airbus A320ceo (wingtip fences, CFM56) - procedural model, smooth shaded.

Run:  blender -b -P blender_scripts/generate_a320.py
Out:  public/models/a320.glb

Blender frame: +Y nose, +X right wing, +Z up, origin = centre of mass.
Real dimensions: length 37.57 m, span 34.10 m (fences), height 11.76 m,
fuselage width 3.95 m, track 7.59 m, wheelbase 12.64 m.
Livery: fictional "Ruhr Air" (white, navy belly, red and navy tail ribbons).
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

GROUND_Z = -3.95  # wheel contact plane with gear extended
R = 1.975         # fuselage half width
HT = 2.07         # fuselage half height


def mats():
    return dict(
        white=C.material("A320_White", "#EEF1F3", roughness=0.35, metallic=0.05),
        navy=C.material("A320_Navy", "#1F2D4F", roughness=0.38, metallic=0.10),
        red=C.material("A320_Red", "#C8202F", roughness=0.40, metallic=0.05),
        wing=C.material("A320_Wing", "#B9BFC5", roughness=0.45, metallic=0.30),
        flap=C.material("A320_Flap", "#AAB0B6", roughness=0.45, metallic=0.30),
        engine=C.material("A320_Engine", "#24335A", roughness=0.32, metallic=0.35),
        lip=C.material("A320_Lip", "#D3D8DC", roughness=0.15, metallic=0.90),
        dark=C.material("A320_EngineDark", "#16181A", roughness=0.80),
        exhaust=C.material("A320_Exhaust", "#4E4B48", roughness=0.50, metallic=0.60),
        fan=C.material("A320_Fan", "#7B828A", roughness=0.30, metallic=0.75),
        spinner=C.material("A320_Spinner", "#2A2D31", roughness=0.30, metallic=0.40),
        glass=C.material("A320_Glass", "#141B22", roughness=0.10, metallic=0.50),
        door=C.material("A320_Door", "#C9CED2", roughness=0.40, metallic=0.05),
        gear=C.material("Gear_Strut", "#B9BEC4", roughness=0.32, metallic=0.75),
        tire=C.material("Gear_Tire", "#141516", roughness=0.97),
        nav_r=C.material("Nav_Red", "#EF4444", emission="#EF4444", emission_strength=3.0),
        nav_g=C.material("Nav_Green", "#22C55E", emission="#22C55E", emission_strength=3.0),
        nav_w=C.material("Nav_White", "#E8ECEF", emission="#E8ECEF", emission_strength=3.0),
    )


# ------------------------------------------------------------------ wing geometry
ROOT_X, KINK_X, TIP_X = 1.85, 6.3, 17.0
TAN_LE = math.tan(math.radians(27.0))
DIHEDRAL = math.tan(math.radians(5.1))
ROOT_LE_Y = 3.9
TE_ROOT, TE_KINK, TE_TIP = -2.9, -3.15, -5.45


def wing_le_y(x):
    return ROOT_LE_Y - (x - ROOT_X) * TAN_LE


def wing_te_y(x):
    if x <= KINK_X:
        return TE_ROOT + (TE_KINK - TE_ROOT) * (x - ROOT_X) / (KINK_X - ROOT_X)
    return TE_KINK + (TE_TIP - TE_KINK) * (x - KINK_X) / (TIP_X - KINK_X)


def wing_z(x):
    return -1.25 + (x - ROOT_X) * DIHEDRAL


def wing_station(x):
    le = wing_le_y(x)
    chord = le - wing_te_y(x)
    tc = 0.152 + (0.108 - 0.152) * (x - ROOT_X) / (TIP_X - ROOT_X)
    tdir = Vector((-DIHEDRAL, 0, 1)).normalized()
    return C.Station((x, le, wing_z(x)), (0, -chord, 0), tdir, chord * tc * 0.5)


def mirror(st, left):
    return C.mirror_station(st) if left else st


def fuselage_point(y_unused, z):
    """x on the constant fuselage section for height z (right side)."""
    return R * math.sqrt(max(0.0, 1.0 - (z / HT) ** 2))


def build():
    C.reset_scene()
    M = mats()
    body = C.MeshBuilder()
    deco = C.MeshBuilder()

    # ================================================================ fuselage
    n = 28
    # smooth, slightly droopy A320 nose: the crown drops steeply in front of the windscreen,
    # the belly stays low and flat, the tip is round and sits below the centre line
    TIP_Y, TIP_Z, NOSE_Y0 = 17.68, -0.55, 12.6
    spec = []
    for sn in (0.995, 0.98, 0.955, 0.92, 0.88, 0.83, 0.77, 0.7, 0.62, 0.53, 0.42, 0.3, 0.15, 0.0):
        yy = NOSE_Y0 + (TIP_Y - NOSE_Y0) * sn
        top = TIP_Z + (HT - TIP_Z) * (1 - sn ** 2.4) ** 0.55
        bot = TIP_Z + (-HT - TIP_Z) * (1 - sn ** 3.0) ** 0.42
        hwn = R * max(0.02, 1 - sn ** 2.6) ** 0.47
        spec.append((yy, (top + bot) / 2, hwn, (top - bot) / 2, (top - bot) / 2))
    spec += [
        (12.00, 0.00, R, HT, HT),
        (-8.50, 0.00, R, HT, HT),
        (-10.8, 0.10, 1.95, 2.02, 1.92),
        (-13.2, 0.38, 1.80, 1.84, 1.52),
        (-15.6, 0.70, 1.50, 1.52, 1.06),
        (-17.8, 0.93, 1.06, 1.08, 0.64),
        (-19.3, 1.05, 0.55, 0.56, 0.34),
        (-19.80, 1.08, 0.22, 0.22, 0.16),
    ]
    rings = [C.ring(y, zc, hw, ht, hb, n) for (y, zc, hw, ht, hb) in spec]
    f0 = len(body.faces)
    body.loft([Vector((0, TIP_Y + 0.01, TIP_Z))] + rings + [Vector((0, -19.97, 1.08))], M["white"])
    navy_i = body._mi(M["navy"])
    for fi in range(f0, len(body.faces)):
        vs = [body.verts[v] for v in body.faces[fi]]
        zc = sum(v.z for v in vs) / len(vs)
        yc = sum(v.y for v in vs) / len(vs)
        # cheat line: dips at the nose, rises along the tail cone
        line = -0.55 if yc < 13.5 else -0.55 - (yc - 13.5) * 0.12
        if yc < -8.5:
            line += (-8.5 - yc) * 0.11
        if zc < line:
            body.face_mat[fi] = navy_i

    # wing-body fairing (belly bulge between the wings)
    fair = [
        Vector((0, 6.2, -1.75)),
        C.ring(5.2, -1.70, 1.05, 0.55, 0.45, 16),
        C.ring(3.0, -1.62, 2.05, 0.75, 0.62, 16),
        C.ring(-1.0, -1.58, 2.22, 0.80, 0.66, 16),
        C.ring(-4.5, -1.50, 2.00, 0.72, 0.58, 16),
        C.ring(-6.6, -1.30, 1.20, 0.55, 0.40, 16),
        Vector((0, -7.6, -1.05)),
    ]
    body.loft(fair, M["navy"])

    # cockpit windows: windscreen, sliding side window, rear side window (both sides),
    # projected from the pilots' eye point onto the nose so they hug the surface
    eye = (0.0, 15.0, 0.75)
    cockpit_w = [
        [(0.06, 16.95, 0.62), (0.06, 16.3, 1.3), (0.8, 16.05, 1.22), (0.88, 16.65, 0.56)],
        [(1.0, 16.5, 0.52), (0.92, 16.0, 1.18), (1.35, 15.6, 1.14), (1.5, 15.7, 0.5)],
        [(1.55, 15.5, 0.5), (1.4, 15.42, 1.1), (1.62, 14.85, 1.05), (1.75, 14.9, 0.5)],
    ]
    for side in (1, -1):
        for w in cockpit_w:
            C.conformal_window(deco, body, [(x * side, y, z) for (x, y, z) in w], eye, M["glass"], off=0.02)

    # cabin windows and doors (both sides)
    zw = 0.62
    xw = fuselage_point(0, zw)
    nrm = Vector((xw / R ** 2, 0, zw / HT ** 2)).normalized()

    def side_quad(y0, y1, z0, z1, mat, side, off=0.012):
        pts = []
        for (y, z) in ((y0, z0), (y1, z0), (y1, z1), (y0, z1)):
            x = fuselage_point(0, z)
            nz = Vector((x / R ** 2, 0, z / HT ** 2)).normalized()
            p = Vector((x, y, z)) + nz * off
            pts.append(Vector((p.x * side, p.y, p.z)))
        # corners run clockwise seen from outside on the right side: flip there (the mirror
        # already flips the left side)
        if side > 0:
            pts.reverse()
        deco.poly(pts, mat)

    doors = [(13.1, 12.25), (-9.05, -9.9)]
    exits = [(1.65, 1.05), (0.95, 0.35)]
    for side in (1, -1):
        y = 11.6
        while y > -8.3:
            blocked = any(b >= y >= a - 0.1 for (b, a) in doors + exits)
            if not blocked:
                side_quad(y, y - 0.25, zw - 0.17, zw + 0.17, M["glass"], side)
            y -= 0.535
        for (b, a) in doors:
            side_quad(b, a, -0.85, 1.05, M["door"], side, 0.009)
            side_quad(b - 0.25, a + 0.25, 0.45, 0.78, M["glass"], side, 0.014)
        for (b, a) in exits:
            side_quad(b, a, -0.05, 1.0, M["door"], side, 0.009)
            side_quad(b - 0.15, a + 0.15, zw - 0.17, zw + 0.17, M["glass"], side, 0.014)
        # thin red pinstripe along the cheat line
        side_quad(13.0, -9.0, -0.62, -0.50, M["red"], side, 0.010)
    _ = nrm

    # ================================================================ wings
    flap_x = (2.25, 10.6)
    ail_x = (11.0, 15.9)
    HC = 0.72
    for left in (False, True):
        sx = -1 if left else 1
        root, kink, tip = (mirror(wing_station(x), left) for x in (ROOT_X, KINK_X, TIP_X))
        C.panel(body, [root, kink, tip], 0.0, HC, M["wing"])
        for xa, xb in ((ROOT_X, flap_x[0]), (flap_x[1], ail_x[0]), (ail_x[1], TIP_X)):
            stations = [mirror(wing_station(x), left) for x in (xa, xb)]
            if xa < KINK_X < xb:
                stations.insert(1, mirror(wing_station(KINK_X), left))
            C.panel(body, stations, HC, 1.0, M["wing"])

        # wingtip fence: small plate above and below the tip
        st = wing_station(TIP_X)
        le_y, z = st.le.y, st.le.z
        tdir = Vector((sx, 0, 0))
        lo = C.Station((sx * (TIP_X + 0.03), le_y + 0.35, z - 0.42), (0, -1.75, 0), tdir, 0.035)
        hi = C.Station((sx * (TIP_X + 0.03), le_y - 0.25, z + 0.62), (0, -1.05, 0), tdir, 0.03)
        mid = C.Station((sx * (TIP_X + 0.03), le_y, z), (0, -1.6, 0), tdir, 0.05)
        C.panel(body, [lo, mid, hi], 0.0, 1.0, M["navy"])

        # flap-track fairings
        for fx in (4.4, 7.9, 11.4):
            x = sx * fx
            te = wing_te_y(fx)
            zz = wing_z(fx) - wing_station(fx).t * 0.7
            can = [
                Vector((x, te + 2.4, zz + 0.04)),
                C.ring(te + 0.9, zz - 0.18, 0.17, 0.20, 0.24, 8, xc=x),
                C.ring(te - 0.5, zz - 0.15, 0.14, 0.17, 0.20, 8, xc=x),
                Vector((x, te - 1.5, zz - 0.02)),
            ]
            body.loft(can, M["wing"])

        body.box((sx * (TIP_X + 0.08), wing_le_y(TIP_X) - 0.6, wing_z(TIP_X)), (0.12, 0.28, 0.12),
                 M["nav_g"] if sx > 0 else M["nav_r"])

    # ================================================================ engines (CFM56-5B)
    engines = []
    for idx, x in ((1, -5.75), (2, 5.75)):
        ax = abs(x)
        y_le = wing_le_y(ax)
        zc = wing_z(ax) - 1.30
        y_f = y_le + 2.45
        engines.append((idx, x, y_f, zc))
        o = Vector((x, y_f, zc))
        prof = [(0.0, 0.70), (0.80, 0.70), (0.82, 0.08), (0.93, 0.0), (1.03, 0.30), (1.06, 1.45),
                (1.00, 2.65), (0.84, 3.45), (0.66, 3.50), (0.48, 4.30), (0.0, 4.95)]
        segs = [M["dark"], M["dark"], M["lip"], M["engine"], M["engine"], M["engine"], M["engine"],
                M["dark"], M["exhaust"], M["exhaust"]]
        eb = C.MeshBuilder()
        C.lathe(eb, o, Vector((0, -1, 0)), prof, 28, segs)
        top_z = wing_z(ax) - wing_station(ax).t * 0.5
        pyl_b = [Vector((x + dx, y, zc + 0.92)) for dx, y in
                 ((-0.20, y_f - 0.8), (0.20, y_f - 0.8), (0.20, y_f - 3.9), (-0.20, y_f - 3.9))]
        pyl_t = [Vector((x + dx, y, top_z)) for dx, y in
                 ((-0.17, y_le - 0.1), (0.17, y_le - 0.1), (0.17, y_le - 4.3), (-0.17, y_le - 4.3))]
        eb.loft([pyl_b, pyl_t], M["white"])
        for i in range(len(eb.faces)):
            body.face([body.v(eb.verts[v]) for v in eb.faces[i]], eb.mats[eb.face_mat[i]])

    # ================================================================ tail
    def fin_station(z):
        root = C.Station((0, -11.0, 1.9), (0, -5.9, 0), (1, 0, 0), 0.36)
        tip = C.Station((0, -15.35, 7.75), (0, -2.1, 0), (1, 0, 0), 0.12)
        return root.lerp(tip, (z - 1.9) / (7.75 - 1.9))

    rud_z = (2.4, 7.4)
    RHC = 0.68
    C.panel(body, [fin_station(1.9), fin_station(7.75)], 0.0, RHC, M["navy"])
    for za, zb in ((1.9, rud_z[0]), (rud_z[1], 7.75)):
        C.panel(body, [fin_station(za), fin_station(zb)], RHC, 1.0, M["navy"])
    # dorsal fillet
    body.loft([Vector((0, -8.2, 2.02)),
               [Vector((-0.30, -10.2, 2.05)), Vector((0.30, -10.2, 2.05)), Vector((0, -10.2, 2.55))],
               [Vector((-0.34, -11.4, 1.98)), Vector((0.34, -11.4, 1.98)), Vector((0, -11.4, 2.75))]],
              M["navy"])
    # red and white ribbons sweeping up the fin (both sides)
    for side in (1, -1):
        for (z0, z1, c00, c01, c10, c11, mat) in ((2.6, 4.4, 0.02, 0.70, 0.30, 0.95, M["red"]),
                                                  (4.75, 5.55, 0.18, 0.80, 0.30, 0.95, M["white"])):
            quad = []
            for (fz, c0) in ((z0, c00), (z0, c01), (z1, c11), (z1, c10)):
                st = fin_station(fz)
                quad.append(st.point(c0, side) + Vector((0.02 * side, 0, 0)))
            if side < 0:
                quad.reverse()
            deco.poly(quad, mat)
    body.box((0, -19.95, 1.08), (0.14, 0.18, 0.14), M["nav_w"])

    def stab_station(x, left):
        root = C.Station((0.9, -14.6, 0.55), (0, -3.5, 0), Vector((-0.105, 0, 1)).normalized(), 0.22)
        tip = C.Station((6.2, -14.6 - 5.3 * math.tan(math.radians(30)), 1.10), (0, -1.35, 0),
                        Vector((-0.105, 0, 1)).normalized(), 0.08)
        st = root.lerp(tip, (x - 0.9) / 5.3)
        return C.mirror_station(st) if left else st

    elev_x = (1.25, 5.9)
    EHC = 0.70
    for left in (False, True):
        C.panel(body, [stab_station(0.9, left), stab_station(6.2, left)], 0.0, EHC, M["white"])
        for xa, xb in ((0.9, elev_x[0]), (elev_x[1], 6.2)):
            C.panel(body, [stab_station(xa, left), stab_station(xb, left)], EHC, 1.0, M["white"])

    body.build("body", smooth=True, sharp_deg=34.0)
    deco.build("body_decals", recalc=False)

    # ================================================================ moving surfaces
    for left, sfx in ((True, "l"), (False, "r")):
        for name, (xa, xb), mat in (("aileron", ail_x, M["flap"]), ("flap", flap_x, M["flap"])):
            stations = [mirror(wing_station(x), left) for x in (xa, xb)]
            if name == "flap":
                stations.insert(1, mirror(wing_station(KINK_X), left))
            frame = C.hinge_frame(stations[0], stations[-1], HC, up_hint=Vector((0, 0, 1)))
            b = C.MeshBuilder()
            C.panel(b, stations, HC, 1.0, mat)
            b.build(f"{name}_{sfx}", frame, smooth=True)
        sa, sb = stab_station(elev_x[0], left), stab_station(elev_x[1], left)
        frame = C.hinge_frame(sa, sb, EHC, up_hint=Vector((0, 0, 1)))
        b = C.MeshBuilder()
        C.panel(b, [sa, sb], EHC, 1.0, M["white"])
        b.build(f"elevator_{sfx}", frame, smooth=True)

    sa, sb = fin_station(rud_z[0]), fin_station(rud_z[1])
    frame = C.hinge_frame(sa, sb, RHC, up_hint=Vector((1, 0, 0)), axis_sign_ref=Vector((0, 0, 1)))
    b = C.MeshBuilder()
    C.panel(b, [sa, sb], RHC, 1.0, M["navy"])
    b.build("rudder", frame, smooth=True)

    # ================================================================ fans
    for idx, x, y_f, zc in engines:
        centre = Vector((x, y_f - 0.62, zc))
        b = C.MeshBuilder()
        C.lathe(b, centre, Vector((0, 1, 0)), [(0.0, -0.08), (0.30, -0.08), (0.24, 0.20), (0.0, 0.46)], 16,
                [M["spinner"], M["spinner"], M["spinner"]])
        blades = 24
        for k in range(blades):
            a = 2 * math.pi * k / blades
            radial = Vector((math.cos(a), 0, math.sin(a)))
            tangent = Vector((-math.sin(a), 0, math.cos(a)))
            fwd = Vector((0, 1, 0))
            twist = math.radians(40.0)
            chord_dir = (fwd * math.cos(twist) + tangent * math.sin(twist)).normalized()
            thick_dir = chord_dir.cross(radial).normalized()
            r0, r1, ch, th = 0.26, 0.80, 0.20, 0.018
            pts = []
            for r in (r0, r1):
                c = centre + radial * r
                pts.append([c + chord_dir * (ch / 2) + thick_dir * th, c - chord_dir * (ch / 2) + thick_dir * th,
                            c - chord_dir * (ch / 2) - thick_dir * th, c + chord_dir * (ch / 2) - thick_dir * th])
            b.loft(pts, M["fan"])
        frame = C.frame_from_axes(centre, Vector((0, 1, 0)), Vector((0, 0, 1)))
        b.build(f"fan_{idx}", frame)

    # ================================================================ landing gear
    def wheels(b, x, y, axle_z, r, w, track, sides=14):
        for dx in (-track, track):
            C.wheel(b, (x + dx, y, axle_z), r, w, M["tire"], M["gear"], sides=sides)
        b.box((x, y, axle_z), (track * 2 - w, 0.12, 0.12), M["gear"])

    nr = 0.38
    b = C.MeshBuilder()
    pivot = Vector((0, 11.6, -1.75))
    b.cylinder(pivot, (0, 11.6, GROUND_Z + nr + 0.15), 0.11, 0.09, 10, M["gear"])
    b.cylinder((0, 11.45, -2.4), (0, 11.75, GROUND_Z + nr + 0.1), 0.05, 0.05, 6, M["gear"])
    wheels(b, 0.0, 11.6, GROUND_Z + nr, nr, 0.30, 0.25)
    b.build("gear_front", C.frame_from_axes(pivot, Vector((1, 0, 0)), Vector((0, 0, 1))), smooth=True)

    mr = 0.57
    y_g = -1.1
    for side, sfx in ((-1, "l"), (1, "r")):
        b = C.MeshBuilder()
        x = 3.795 * side
        pivot = Vector((x, y_g, wing_z(3.8) - 0.15))
        b.cylinder(pivot, (x, y_g, GROUND_Z + mr + 0.1), 0.15, 0.13, 10, M["gear"])
        b.cylinder((x - 0.55 * side, y_g + 0.1, pivot.z - 0.1), (x, y_g, GROUND_Z + mr + 0.7), 0.06, 0.06, 6, M["gear"])
        wheels(b, x, y_g, GROUND_Z + mr, mr, 0.43, 0.46)
        b.build(f"gear_main_{sfx}", C.frame_from_axes(pivot, Vector((1, 0, 0)), Vector((0, 0, 1))), smooth=True)

    C.empty("cam_cockpit", (-0.45, 15.3, 0.95))

    path = C.export_glb("a320.glb")
    print(f"[a320] tris={C.count_tris()} -> {path}")
    return path


if __name__ == "__main__":
    build()
