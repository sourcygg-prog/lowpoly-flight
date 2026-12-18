"""
Shared helpers for the procedural low-poly asset pipeline.

Coordinate contract (Blender side, Z-up):
    +Y = aircraft nose / north, +X = right wing / east, +Z = up.
The glTF exporter (export_yup=True) maps Blender (x, y, z) -> three.js (x, z, -y),
so +Y (nose) ends up as three.js -Z, which is the forward axis used by the game.

Animated parts get an object frame whose LOCAL X AXIS is the hinge / rotation
axis.  The game always animates them with   q = q_rest * axisAngle(+X, angle).
Positive angle conventions (right-hand rule about local X):
    aileron / elevator / flap : trailing edge DOWN
    rudder                    : trailing edge to the RIGHT (nose yaws right)
    gear                      : leg folds FORWARD (retract = +90 deg)
    fan                       : spins about the engine axis
"""

import bpy
import bmesh
import math
import os
from mathutils import Vector, Matrix

_here = globals().get("__file__")
if _here and os.path.isfile(_here):
    ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(_here)), ".."))
    MODELS_DIR = os.path.join(ROOT, "public", "models")
else:  # pasted into Blender's text editor
    ROOT = os.path.expanduser("~")
    MODELS_DIR = os.path.join(ROOT, "Documents", "LowPolyFlight_Models")
if os.environ.get("LOWPOLY_MODELS_DIR"):
    MODELS_DIR = os.environ["LOWPOLY_MODELS_DIR"]


# --------------------------------------------------------------------------- scene
def reset_scene():
    if bpy.app.background:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    # in the UI (script pasted into the text editor) only the scene content is cleared,
    # so the open editors and the running script survive
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials):
        for block in list(coll):
            coll.remove(block)


def export_glb(filename, normals=True):
    os.makedirs(MODELS_DIR, exist_ok=True)
    path = os.path.join(MODELS_DIR, filename)
    for obj in bpy.context.scene.objects:
        obj.select_set(True)
    kwargs = dict(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        use_selection=False,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
        export_extras=False,
        export_normals=normals,
    )
    # Vertex colours: newer exporters decide via the material node tree.
    props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
    if "export_vertex_color" in props:
        kwargs["export_vertex_color"] = "MATERIAL"
    elif "export_colors" in props:
        kwargs["export_colors"] = True
    bpy.ops.export_scene.gltf(**kwargs)
    return path


def count_tris(objs=None):
    total = 0
    for obj in objs or bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for p in obj.data.polygons:
            total += len(p.vertices) - 2
    return total


# ----------------------------------------------------------------------- materials
def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def hex_linear(h):
    return tuple(srgb_to_linear(c) for c in hex_rgb(h))


def material(name, hex_color="#FFFFFF", roughness=0.6, metallic=0.0,
             emission=None, emission_strength=1.0, vertex_color=False):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    r, g, b = hex_linear(hex_color)
    bsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission:
        er, eg, eb = hex_linear(emission)
        key = "Emission Color" if "Emission Color" in bsdf.inputs else "Emission"
        bsdf.inputs[key].default_value = (er, eg, eb, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if vertex_color:
        node = nt.nodes.new("ShaderNodeVertexColor")
        node.layer_name = "Col"
        nt.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    m.diffuse_color = (r, g, b, 1.0)
    # single-sided in glTF (doubleSided=false): halves fragment work and lets
    # the cockpit camera see out through the closed fuselage shell
    m.use_backface_culling = True
    return m


# --------------------------------------------------------------------- mesh build
class MeshBuilder:
    """Accumulates flat-shaded polygons (with per-face material and optional colour)."""

    def __init__(self):
        self.verts = []
        self.faces = []
        self.face_mat = []
        self.face_col = []
        self.mats = []
        self.closed = True  # recalc normals for closed shells

    def _mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def v(self, p):
        self.verts.append(Vector(p))
        return len(self.verts) - 1

    def face(self, idx, mat, col=None):
        self.faces.append(list(idx))
        self.face_mat.append(self._mi(mat))
        self.face_col.append(col)

    def poly(self, pts, mat, col=None):
        self.face([self.v(p) for p in pts], mat, col)

    # --- primitives --------------------------------------------------------
    def loft(self, rings, mat, cap_start=True, cap_end=True, mats=None):
        """rings: list of vertex lists (same length) or single points (tips)."""
        ids = []
        for r in rings:
            if isinstance(r, Vector) or (len(r) == 3 and not hasattr(r[0], "__len__")):
                ids.append(self.v(r))
            else:
                ids.append([self.v(p) for p in r])
        for i in range(len(ids) - 1):
            a, b = ids[i], ids[i + 1]
            m = mats[i] if mats else mat
            if isinstance(a, int) and isinstance(b, int):
                continue
            if isinstance(a, int):
                n = len(b)
                for k in range(n):
                    self.face([a, b[(k + 1) % n], b[k]], m)
            elif isinstance(b, int):
                n = len(a)
                for k in range(n):
                    self.face([a[k], a[(k + 1) % n], b], m)
            else:
                n = len(a)
                for k in range(n):
                    self.face([a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]], m)
        if cap_start and not isinstance(ids[0], int):
            self.face(list(reversed(ids[0])), mat)
        if cap_end and not isinstance(ids[-1], int):
            self.face(list(ids[-1]), mat)

    def box(self, center, size, mat, rot=None):
        cx, cy, cz = center
        sx, sy, sz = (s / 2 for s in size)
        corners = [Vector((x, y, z)) for z in (-sz, sz) for y in (-sy, sy) for x in (-sx, sx)]
        if rot is not None:
            corners = [rot @ c for c in corners]
        c = [self.v(Vector((cx, cy, cz)) + p) for p in corners]
        # 0:---,1:+--,2:-+-,3:++-,4:--+,5:+-+,6:-++,7:+++
        for f in ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)):
            self.face([c[i] for i in f], mat)

    def cylinder(self, p0, p1, r0, r1, sides, mat, cap0=True, cap1=True, phase=0.0, mat_cap=None):
        p0, p1 = Vector(p0), Vector(p1)
        axis = (p1 - p0).normalized()
        ref = Vector((0, 0, 1)) if abs(axis.z) < 0.9 else Vector((1, 0, 0))
        u = axis.cross(ref).normalized()
        w = axis.cross(u).normalized()
        ring0, ring1 = [], []
        for k in range(sides):
            a = 2 * math.pi * k / sides + phase
            d = u * math.cos(a) + w * math.sin(a)
            ring0.append(p0 + d * r0)
            ring1.append(p1 + d * r1)
        r0i = [self.v(p) for p in ring0]
        r1i = [self.v(p) for p in ring1]
        for k in range(sides):
            self.face([r0i[k], r0i[(k + 1) % sides], r1i[(k + 1) % sides], r1i[k]], mat)
        if cap0:
            self.face(list(reversed(r0i)), mat_cap or mat)
        if cap1:
            self.face(r1i, mat_cap or mat)

    def build(self, name, frame=None, recalc=True, color_attr=False, smooth=False, sharp_deg=32.0):
        """frame: Matrix (object world matrix). Vertices are given in world space.
        smooth: smooth shading with edges sharper than sharp_deg kept hard (realistic look)."""
        me = bpy.data.meshes.new(name)
        inv = frame.inverted() if frame is not None else None
        verts = [tuple(inv @ v) if inv is not None else tuple(v) for v in self.verts]
        me.from_pydata(verts, [], self.faces)
        for m in self.mats:
            me.materials.append(m)
        for i, p in enumerate(me.polygons):
            p.material_index = self.face_mat[i]
            p.use_smooth = smooth
        if color_attr:
            attr = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
            for i, p in enumerate(me.polygons):
                col = self.face_col[i] or (1.0, 1.0, 1.0)
                for li in p.loop_indices:
                    attr.data[li].color = (col[0], col[1], col[2], 1.0)
            me.color_attributes.active_color = attr
        me.validate(clean_customdata=False)
        if recalc:
            bm = bmesh.new()
            bm.from_mesh(me)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(me)
            bm.free()
        if smooth and hasattr(me, "set_sharp_from_angle"):
            me.set_sharp_from_angle(angle=math.radians(sharp_deg))
        me.update()
        obj = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(obj)
        if frame is not None:
            obj.matrix_world = frame
        return obj


def empty(name, location):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.3
    obj.location = location
    bpy.context.scene.collection.objects.link(obj)
    return obj


# ----------------------------------------------------------------- frames / hinges
def frame_from_axes(origin, x_axis, up_hint):
    """Right-handed frame with local X = x_axis and local Z close to up_hint."""
    x = Vector(x_axis).normalized()
    z = Vector(up_hint)
    z = (z - x * z.dot(x)).normalized()
    y = z.cross(x).normalized()
    m = Matrix((
        (x.x, y.x, z.x, origin[0]),
        (x.y, y.y, z.y, origin[1]),
        (x.z, y.z, z.z, origin[2]),
        (0.0, 0.0, 0.0, 1.0),
    ))
    return m


# ------------------------------------------------------------------ sections
def ring(y, zc, hw, ht, hb, n=12, xc=0.0, p=2.0, phase=None):
    """Fuselage cross-section in the XZ plane at station y.
    hw: half width, ht/hb: half height above/below zc, p: superellipse exponent."""
    pts = []
    e = 2.0 / p
    if phase is None:
        phase = math.pi / n  # flat bottom/top faces read better in low-poly
    for k in range(n):
        a = 2 * math.pi * k / n + phase
        c, s = math.cos(a), math.sin(a)
        x = xc + hw * math.copysign(abs(c) ** e, c)
        z = zc + (ht if s >= 0 else hb) * math.copysign(abs(s) ** e, s)
        pts.append(Vector((x, y, z)))
    return pts


# ------------------------------------------------------------------- lifting panels
AIRFOIL_BREAKS = (0.0, 0.12, 0.35, 0.65, 1.0)


def airfoil_t(c):
    """Relative half thickness along the chord (hexagonal low-poly airfoil)."""
    pts = ((0.0, 0.18), (0.12, 0.85), (0.35, 1.0), (0.65, 0.62), (1.0, 0.08))
    for (c0, t0), (c1, t1) in zip(pts, pts[1:]):
        if c <= c1:
            f = (c - c0) / (c1 - c0) if c1 > c0 else 0.0
            return t0 + (t1 - t0) * f
    return pts[-1][1]


class Station:
    """Spanwise station of a lifting surface.
    le: leading-edge point, chord: vector LE->TE (full chord), tdir: thickness direction,
    t: maximum half thickness (metres)."""

    def __init__(self, le, chord, tdir, t):
        self.le = Vector(le)
        self.chord = Vector(chord)
        self.tdir = Vector(tdir).normalized()
        self.t = t

    def point(self, c, side):
        return self.le + self.chord * c + self.tdir * (self.t * airfoil_t(c) * side)

    def lerp(self, other, f):
        return Station(self.le.lerp(other.le, f), self.chord.lerp(other.chord, f),
                       self.tdir.lerp(other.tdir, f), self.t + (other.t - self.t) * f)


def panel(builder, stations, c0, c1, mat):
    """Closed lifting-surface solid between chord fractions c0..c1 across the stations."""
    cs = [c0] + [c for c in AIRFOIL_BREAKS if c0 + 1e-4 < c < c1 - 1e-4] + [c1]
    rings = []
    for st in stations:
        upper = [st.point(c, +1) for c in cs]
        lower = [st.point(c, -1) for c in reversed(cs)]
        rings.append(upper + lower)
    builder.loft(rings, mat)


def hinge_frame(st_a, st_b, c_hinge, up_hint=None, axis_sign_ref=Vector((1, 0, 0))):
    """Frame for a control surface: local X along the hinge line (oriented so that it has a
    positive component along axis_sign_ref), origin at the hinge midpoint."""
    pa = st_a.le + st_a.chord * c_hinge
    pb = st_b.le + st_b.chord * c_hinge
    axis = (pb - pa)
    if axis.dot(axis_sign_ref) < 0:
        axis = -axis
    up = up_hint if up_hint is not None else (st_a.tdir + st_b.tdir) * 0.5
    return frame_from_axes((pa + pb) * 0.5, axis, up)


def mirror_x(p):
    return Vector((-p[0], p[1], p[2]))


def mirror_station(st):
    return Station(mirror_x(st.le), Vector((-st.chord.x, st.chord.y, st.chord.z)),
                   Vector((-st.tdir.x, st.tdir.y, st.tdir.z)), st.t)


def lathe(builder, origin, axis, profile, sides, mats, phase=0.0):
    """Surface of revolution around `axis` through `origin`.
    profile: list of (radius, offset_along_axis); radius 0 -> single point on the axis.
    mats: one material per profile segment (len(profile) - 1)."""
    o, ax = Vector(origin), Vector(axis).normalized()
    ref = Vector((0, 0, 1)) if abs(ax.z) < 0.9 else Vector((1, 0, 0))
    u = ax.cross(ref).normalized()
    w = ax.cross(u).normalized()
    rings = []
    for r, d in profile:
        c = o + ax * d
        if r <= 1e-6:
            rings.append(c)
        else:
            rings.append([c + (u * math.cos(2 * math.pi * k / sides + phase) +
                               w * math.sin(2 * math.pi * k / sides + phase)) * r
                          for k in range(sides)])
    builder.loft(rings, mats[0], cap_start=False, cap_end=False, mats=mats)


def quad_overlay(builder, A, B, Cc, D, s0, s1, t0, t1, offset, mat):
    """Thin decal on the quad A-B-C-D (A->B = s direction, A->D = t direction), pushed
    `offset` metres along the quad normal (outward if the quad is wound outward)."""
    def bil(s, t):
        ab = A.lerp(B, s)
        dc = D.lerp(Cc, s)
        return ab.lerp(dc, t)
    n = (B - A).cross(D - A)
    if n.length < 1e-9:
        return
    n.normalize()
    pts = [bil(s0, t0), bil(s1, t0), bil(s1, t1), bil(s0, t1)]
    builder.poly([p + n * offset for p in pts], mat)


def wheel(builder, center, radius, width, mat_tire, mat_hub, sides=10):
    """Aircraft tyre on a dished metal rim: bulged sidewalls, rounded shoulders and
    circumferential tread grooves, built as one surface of revolution around the axle (x)."""
    r, w = radius, width
    sides = 20
    half = [
        (0.0, -0.30 * w),          # hub cap centre
        (0.22 * r, -0.36 * w),     # hub boss
        (0.50 * r, -0.34 * w),     # rim dish
        (0.60 * r, -0.47 * w),
        (0.63 * r, -0.50 * w),     # rim flange
        (0.66 * r, -0.49 * w),     # bead
        (0.80 * r, -0.54 * w),     # sidewall bulge
        (0.985 * r, -0.40 * w),    # shoulder
        (1.0 * r, -0.30 * w),
        (0.985 * r, -0.22 * w),    # groove
        (1.0 * r, -0.14 * w),
        (0.985 * r, -0.04 * w),    # groove
        (1.0 * r, 0.0),
    ]
    prof = half + [(rr, -d) for rr, d in reversed(half[:-1])]
    n_hub = 4  # segments on the rim/hub (first 4 of the half profile)
    seg = len(prof) - 1
    mats = []
    for i in range(seg):
        k = i if i < len(half) - 1 else seg - 1 - i
        mats.append(mat_hub if k < n_hub else mat_tire)
    lathe(builder, center, (1, 0, 0), prof, sides, mats)


def _ray_tri(o, d, a, b, c):
    e1 = b - a
    e2 = c - a
    p = d.cross(e2)
    det = e1.dot(p)
    if abs(det) < 1e-9:
        return None
    inv = 1.0 / det
    t0 = o - a
    u = t0.dot(p) * inv
    if u < 0 or u > 1:
        return None
    q = t0.cross(e1)
    v = d.dot(q) * inv
    if v < 0 or u + v > 1:
        return None
    t = e2.dot(q) * inv
    return t if t > 1e-6 else None


def conformal_window(deco, body, corners, origin, mat, off=0.03, nu=8, nv=6):
    """Window decal that hugs the fuselage: a grid between four corner points is projected
    from `origin` (a point inside the fuselage, e.g. the pilot's eye) onto the body mesh
    along rays, lifted by `off` along the surface normal. Corners: bottom-inner, top-inner,
    top-outer, bottom-outer (any consistent order). Faces are wound to face outward."""
    O = Vector(origin)
    cs = [Vector(c) for c in corners]
    cen = sum(cs, Vector((0, 0, 0))) / 4
    reach = max((c - O).length for c in cs) + 3.0
    tris = []
    for f in body.faces:
        vs = [body.verts[i] for i in f]
        m = sum(vs, Vector((0, 0, 0))) / len(vs)
        if (m - O).length > reach and (m - cen).length > 3.0:
            continue
        for k in range(1, len(vs) - 1):
            tris.append((vs[0], vs[k], vs[k + 1]))

    def hit(p):
        d = (p - O).normalized()
        best = None
        bn = None
        for a, b, c in tris:
            t = _ray_tri(O, d, a, b, c)
            if t is not None and (best is None or t < best):
                best = t
                bn = (b - a).cross(c - a).normalized()
        if best is None:
            return p, d
        if bn.dot(d) < 0:
            bn = -bn
        return O + d * best + bn * off, d

    grid = []
    dirs = []
    for i in range(nu + 1):
        u = i / nu
        row = []
        for j in range(nv + 1):
            v = j / nv
            p = (cs[0] * (1 - u) * (1 - v) + cs[1] * (1 - u) * v + cs[2] * u * v + cs[3] * u * (1 - v))
            h, d = hit(p)
            row.append(h)
            dirs.append(d)
        grid.append(row)
    dav = sum(dirs, Vector((0, 0, 0))).normalized()
    for i in range(nu):
        for j in range(nv):
            q = [grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]
            n = (q[1] - q[0]).cross(q[3] - q[0])
            if n.dot(dav) < 0:
                q.reverse()
            deco.poly(q, mat)
