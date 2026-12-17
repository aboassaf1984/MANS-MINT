"""
Mansour Gold - Hail Branch #5 (Souq Barzan) - parametric 3D model + Cycles renders.
Identity ID-04 (Emerald-Gold), R7.1.

Everything is driven by config.yaml (millimetres). Run with Blender 4.2+ (tested 5.3):

    blender -b -P build_shop.py -- --config config.yaml                 # build + render all views
    blender -b -P build_shop.py -- --config config.yaml --preview       # fast low-res check
    blender -b -P build_shop.py -- --views view1_customer_area,view3_shopfront
    blender -b -P build_shop.py -- --no-render                          # only build + save .blend
    blender    -P build_shop.py -- --no-render                          # build inside the Blender UI

or with the `bpy` module from PyPI:  python build_shop.py --config config.yaml --preview
"""
import argparse
import math
import os
import sys
import time

import bpy  # noqa: E402  (bpy before bmesh when run as a module)
import bmesh
from mathutils import Matrix, Vector

try:
    import yaml
except ImportError:  # Blender's bundled Python has no PyYAML: use the tiny fallback below
    yaml = None

HERE = os.path.dirname(os.path.abspath(__file__))


# ======================================================================= config
def load_config(path):
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    if yaml is not None:
        return yaml.safe_load(text)
    sys.path.insert(0, os.path.join(HERE, "tools"))
    import mini_yaml  # noqa: E402

    return mini_yaml.loads(text)


def M(v):
    """millimetres -> metres"""
    return None if v is None else v / 1000.0


def hex_rgb(h):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, 1.0)


# ===================================================================== scene io
def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)


COLL = {}


def coll(name):
    if name not in COLL:
        c = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(c)
        COLL[name] = c
    return COLL[name]


def link(obj, cname):
    coll(cname).objects.link(obj)
    return obj


# ==================================================================== materials
MATS = {}


def _nodes(mat):
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    return nt


def principled(name, color="#FFFFFF", roughness=0.5, metallic=0.0, coat=0.0, coat_roughness=0.03,
               anisotropic=0.0, sheen=0.0, transmission=0.0, ior=1.5, **_):
    mat = bpy.data.materials.new(name)
    nt = _nodes(mat)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    p = nt.nodes.new("ShaderNodeBsdfPrincipled")
    p.inputs["Base Color"].default_value = hex_rgb(color)
    p.inputs["Roughness"].default_value = roughness
    p.inputs["Metallic"].default_value = metallic
    p.inputs["IOR"].default_value = ior
    p.inputs["Coat Weight"].default_value = coat
    p.inputs["Coat Roughness"].default_value = coat_roughness
    p.inputs["Anisotropic"].default_value = anisotropic
    p.inputs["Sheen Weight"].default_value = sheen
    p.inputs["Sheen Roughness"].default_value = 0.35
    p.inputs["Transmission Weight"].default_value = transmission
    if metallic > 0.5:  # brushed / micro-scratch variation on metals
        tex = nt.nodes.new("ShaderNodeTexNoise")
        tex.inputs["Scale"].default_value = 900.0
        tex.inputs["Detail"].default_value = 2.0
        mp = nt.nodes.new("ShaderNodeMapRange")
        mp.inputs["To Min"].default_value = roughness * 0.85
        mp.inputs["To Max"].default_value = roughness * 1.15
        nt.links.new(tex.outputs["Fac"], mp.inputs["Value"])
        nt.links.new(mp.outputs["Result"], p.inputs["Roughness"])
    nt.links.new(p.outputs["BSDF"], out.inputs["Surface"])
    mat.diffuse_color = hex_rgb(color)
    return mat


def glass_mat(name, color="#F7FBFA", ior=1.52, fast_shadows=True, **_):
    mat = bpy.data.materials.new(name)
    nt = _nodes(mat)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    p = nt.nodes.new("ShaderNodeBsdfPrincipled")
    p.inputs["Base Color"].default_value = hex_rgb(color)
    p.inputs["Roughness"].default_value = 0.0
    p.inputs["IOR"].default_value = ior
    p.inputs["Transmission Weight"].default_value = 1.0
    if fast_shadows:  # architectural glass: let light through for shadow rays (clean, fast)
        lp = nt.nodes.new("ShaderNodeLightPath")
        tr = nt.nodes.new("ShaderNodeBsdfTransparent")
        tr.inputs["Color"].default_value = hex_rgb(color)
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(lp.outputs["Is Shadow Ray"], mix.inputs["Fac"])
        nt.links.new(p.outputs["BSDF"], mix.inputs[1])
        nt.links.new(tr.outputs["BSDF"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    else:
        nt.links.new(p.outputs["BSDF"], out.inputs["Surface"])
    mat.diffuse_color = (0.8, 0.9, 0.9, 0.3)
    return mat


def emission_mat(name, kelvin, strength):
    mat = bpy.data.materials.new(name)
    nt = _nodes(mat)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bb = nt.nodes.new("ShaderNodeBlackbody")
    bb.inputs["Temperature"].default_value = kelvin
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = strength
    nt.links.new(bb.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return mat


def floor_mat(name, color, roughness, tile_x, tile_y, joint, joint_color, **_):
    mat = bpy.data.materials.new(name)
    nt = _nodes(mat)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    p = nt.nodes.new("ShaderNodeBsdfPrincipled")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = 0.0
    br.squash = 1.0
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Brick Width"].default_value = M(tile_x)
    br.inputs["Row Height"].default_value = M(tile_y)
    br.inputs["Mortar Size"].default_value = M(joint)
    br.inputs["Mortar Smooth"].default_value = 0.3
    br.inputs["Bias"].default_value = 0.0
    c = hex_rgb(color)
    br.inputs["Color1"].default_value = c
    br.inputs["Color2"].default_value = (c[0] * 0.985, c[1] * 0.985, c[2] * 0.98, 1)
    br.inputs["Mortar"].default_value = hex_rgb(joint_color)
    nt.links.new(tc.outputs["Object"], br.inputs["Vector"])
    # very soft veining so the polished porcelain is not a flat colour
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 3.0
    nz.inputs["Detail"].default_value = 6.0
    mixc = nt.nodes.new("ShaderNodeMix")
    mixc.data_type = "RGBA"
    mixc.blend_type = "MULTIPLY"
    mixc.inputs["Factor"].default_value = 0.04
    nt.links.new(br.outputs["Color"], mixc.inputs["A"])
    nt.links.new(nz.outputs["Color"], mixc.inputs["B"])
    nt.links.new(mixc.outputs["Result"], p.inputs["Base Color"])
    rr = nt.nodes.new("ShaderNodeMapRange")
    rr.inputs["To Min"].default_value = roughness
    rr.inputs["To Max"].default_value = 0.6
    nt.links.new(br.outputs["Fac"], rr.inputs["Value"])
    nt.links.new(rr.outputs["Result"], p.inputs["Roughness"])
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.15
    bump.inputs["Distance"].default_value = 0.001
    inv = nt.nodes.new("ShaderNodeMath")
    inv.operation = "SUBTRACT"
    inv.inputs[0].default_value = 1.0
    nt.links.new(br.outputs["Fac"], inv.inputs[1])
    nt.links.new(inv.outputs["Value"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], p.inputs["Normal"])
    nt.links.new(p.outputs["BSDF"], out.inputs["Surface"])
    mat.diffuse_color = c
    return mat


def build_materials(cfg):
    m = cfg["materials"]
    kel = cfg["lighting"]["kelvin"]
    L = cfg["lighting"]
    MATS["ivory"] = principled("FN-01 Off-white lacquer", **m["FN-01_offwhite"])
    MATS["emerald"] = principled("FN-02 Emerald satin lacquer", **m["FN-02_emerald"])
    MATS["gold"] = principled("FN-03 Champagne gold PVD", **m["FN-03_gold"])
    MATS["jgold"] = principled("Jewellery yellow gold", **m["jewellery_gold"])
    MATS["wgold"] = principled("Jewellery white gold", **m["white_gold"])
    MATS["pad"] = principled("White leather pad", **m["leather_pad"])
    MATS["velvet"] = principled("Black velvet", **m["black_velvet"])
    MATS["ceiling"] = principled("CL-01 Ceiling paint", **m["ceiling_paint"])
    MATS["plaster"] = principled("WL-01 Wall plaster", **m["wall_plaster"])
    MATS["marble"] = principled("TH-01 Marble threshold", **m["marble_threshold"])
    MATS["black"] = principled("Track black", **m["track_black"])
    MATS["souq_floor"] = principled("Souq floor", **m["souq_floor"])
    MATS["souq_wall"] = principled("Souq wall", **m["souq_wall"])
    MATS["glass"] = glass_mat("GL-01 Low-iron glass", **m["glass"])
    MATS["floor"] = floor_mat("FL-01 White porcelain", **m["floor_porcelain"])
    MATS["shadow"] = principled("Shadow gap", color="#050505", roughness=0.9)
    MATS["led_strip"] = emission_mat("LED strip 3000K", kel, 12.0)
    MATS["led_cove"] = emission_mat("Cove LED", kel, L["cove_led"]["strength"])
    MATS["halo"] = emission_mat("Logo halo LED", kel, L["logo_halo"]["strength"])
    MATS["lamp_face"] = emission_mat("Downlight face", kel, 40.0)
    MATS["diamond"] = principled("Diamond", color="#FFFFFF", roughness=0.0, transmission=1.0, ior=2.42)


# ======================================================================= meshes
_MESH_CACHE = {}


def box_mesh(dx, dy, dz, mat, bevel=0.0):
    key = (round(dx, 5), round(dy, 5), round(dz, 5), round(bevel, 5), mat.name)
    if key in _MESH_CACHE:
        return _MESH_CACHE[key]
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(dx, dy, dz), verts=bm.verts)
    if bevel > 0 and min(dx, dy, dz) > 2.5 * bevel:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, offset_type="OFFSET",
                        segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
    me = bpy.data.meshes.new("box")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    _MESH_CACHE[key] = me
    return me


def obj_from_mesh(name, me, cname, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, me)
    o.location = loc
    o.rotation_euler = rot
    o.scale = scale
    return link(o, cname)


def wbox(name, cname, x0, x1, y0, y1, z0, z1, mat, bevel=0.0):
    """world-aligned box, metres"""
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    z0, z1 = sorted((z0, z1))
    me = box_mesh(x1 - x0, y1 - y0, z1 - z0, mat, bevel)
    return obj_from_mesh(name, me, cname, ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))


def smooth(me):
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))


def torus_mesh(name, R, r, seg=32, rseg=10, mat=None):
    bm = bmesh.new()
    rings = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        ring = []
        for j in range(rseg):
            b = 2 * math.pi * j / rseg
            ring.append(bm.verts.new(((R + r * math.cos(b)) * math.cos(a),
                                      (R + r * math.cos(b)) * math.sin(a), r * math.sin(b))))
        rings.append(ring)
    for i in range(seg):
        for j in range(rseg):
            bm.faces.new((rings[i][j], rings[(i + 1) % seg][j], rings[(i + 1) % seg][(j + 1) % rseg],
                          rings[i][(j + 1) % rseg]))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    smooth(me)
    if mat:
        me.materials.append(mat)
    return me


def cylinder_mesh(name, r, h, seg=24, mat=None, rx=None):
    """cylinder along Z from 0..h; rx = radius on X if elliptical"""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=h)
    bmesh.ops.translate(bm, vec=(0, 0, h / 2), verts=bm.verts)
    if rx is not None:
        bmesh.ops.scale(bm, vec=(rx / r, 1, 1), verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    smooth(me)
    if mat:
        me.materials.append(mat)
    return me


def curve_rod(name, cname, pts, radius, mat, cyclic=False):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = radius
    cu.bevel_resolution = 2
    cu.use_fill_caps = True
    sp = cu.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    for p, c in zip(sp.points, pts):
        p.co = (c[0], c[1], c[2], 1.0)
    sp.use_cyclic_u = cyclic
    cu.materials.append(mat)
    o = bpy.data.objects.new(name, cu)
    return link(o, cname)


def offset_polygon(pts, dist):
    """inward offset of a convex CCW polygon (list of 2D tuples)"""
    n = len(pts)
    lines = []
    for i in range(n):
        a, b = Vector(pts[i]), Vector(pts[(i + 1) % n])
        d = (b - a).normalized()
        nrm = Vector((-d.y, d.x))  # left normal = inward for CCW
        lines.append((a + nrm * dist, d))
    out = []
    for i in range(n):
        p1, d1 = lines[i - 1]
        p2, d2 = lines[i]
        den = d1.x * d2.y - d1.y * d2.x
        if abs(den) < 1e-9:
            out.append(tuple(p2))
            continue
        t = ((p2.x - p1.x) * d2.y - (p2.y - p1.y) * d2.x) / den
        q = p1 + d1 * t
        out.append((q.x, q.y))
    return out


def poly_area(pts):
    return 0.5 * sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
                     for i in range(len(pts)))


def frame_ring_mesh(name, outer, bar, depth, mat):
    """flat ring between polygon `outer` and its inward offset; in local XZ plane, extruded toward -Y"""
    if poly_area(outer) < 0:
        outer = outer[::-1]
    inner = offset_polygon(outer, bar)
    bm = bmesh.new()
    n = len(outer)
    ob = [bm.verts.new((p[0], 0, p[1])) for p in outer]
    of = [bm.verts.new((p[0], -depth, p[1])) for p in outer]
    ib = [bm.verts.new((p[0], 0, p[1])) for p in inner]
    inf = [bm.verts.new((p[0], -depth, p[1])) for p in inner]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((of[i], of[j], inf[j], inf[i]))      # front ring
        bm.faces.new((ob[i], ob[j], of[j], of[i]))        # outer side
        bm.faces.new((ib[j], ib[i], inf[i], inf[j]))      # inner side
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    return me


def prism_mesh(name, poly, depth, mat):
    """solid plate with outline `poly` (local XZ), from y=0 to y=-depth"""
    if poly_area(poly) < 0:
        poly = poly[::-1]
    bm = bmesh.new()
    b = [bm.verts.new((p[0], 0, p[1])) for p in poly]
    f = [bm.verts.new((p[0], -depth, p[1])) for p in poly]
    bm.faces.new(f)
    bm.faces.new(b[::-1])
    n = len(poly)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((b[i], b[j], f[j], f[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    return me


def hexagon(u0, u1, z0, z1, chamfer):
    zc = (z0 + z1) / 2
    return [(u0, zc), (u0 + chamfer, z0), (u1 - chamfer, z0), (u1, zc), (u1 - chamfer, z1), (u0 + chamfer, z1)]


def octagon(u0, u1, z0, z1, c):
    return [(u0, z0 + c), (u0 + c, z0), (u1 - c, z0), (u1, z0 + c), (u1, z1 - c), (u1 - c, z1), (u0 + c, z1),
            (u0, z1 - c)]


# =========================================================================== logo
LOGOS = {}


def load_logo(key, path):
    """Import an SVG once, extrude it, and keep a normalised master mesh:
    unit height, centred on the origin, letters in the XY plane, thickness 1 (z -0.5..0.5)."""
    import addon_utils

    addon_utils.enable("io_curve_svg")
    before = set(bpy.data.objects)
    bpy.ops.import_curve.svg(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    dg = bpy.context.evaluated_depsgraph_get()
    xs, ys = [], []
    for o in new:
        for sp in o.data.splines:
            for p in sp.bezier_points:
                w = o.matrix_world @ p.co
                xs.append(w.x)
                ys.append(w.y)
    h = max(ys) - min(ys)
    w = max(xs) - min(xs)
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    bm = bmesh.new()
    for o in new:
        o.data.dimensions = "2D"
        o.data.fill_mode = "BOTH"
        o.data.extrude = h / 2
        o.data.resolution_u = 12
    dg = bpy.context.evaluated_depsgraph_get()
    for o in new:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        me.transform(o.matrix_world)
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    bmesh.ops.translate(bm, vec=(-cx, -cy, 0), verts=bm.verts)
    bmesh.ops.scale(bm, vec=(1 / h, 1 / h, 1 / h), verts=bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    me = bpy.data.meshes.new("LOGO_" + key)
    bm.to_mesh(me)
    bm.free()
    for o in new:
        cols = list(o.users_collection)
        bpy.data.objects.remove(o)
        for c in cols:
            if c.name != "Scene Collection" and len(c.objects) == 0 and c.name not in COLL:
                bpy.data.collections.remove(c)
    gold = me.copy()
    gold.materials.append(MATS["gold"])
    halo = me.copy()
    halo.materials.append(MATS["halo"])
    LOGOS[key] = {"gold": gold, "halo": halo, "aspect": w / h}
    bpy.data.meshes.remove(me)


class Frame:
    """Local frame on a wall / counter face.
    u = along the face (viewer's left -> right), d = distance from the face toward the viewer, z = up."""

    def __init__(self, ox, oy, ang_deg):
        self.o = Vector((ox, oy))
        self.a = math.radians(ang_deg)
        self.ca, self.sa = math.cos(self.a), math.sin(self.a)

    def xy(self, u, d):
        v = -d
        return (self.o.x + u * self.ca - v * self.sa, self.o.y + u * self.sa + v * self.ca)

    def box(self, name, cname, u0, u1, d0, d1, z0, z1, mat, bevel=0.0):
        u0, u1 = sorted((u0, u1))
        d0, d1 = sorted((d0, d1))
        z0, z1 = sorted((z0, z1))
        me = box_mesh(u1 - u0, d1 - d0, z1 - z0, mat, bevel)
        x, y = self.xy((u0 + u1) / 2, (d0 + d1) / 2)
        return obj_from_mesh(name, me, cname, (x, y, (z0 + z1) / 2), (0, 0, self.a))

    def place(self, name, me, cname, u, d, z, rot_local=(0, 0, 0), scale=(1, 1, 1)):
        """place a mesh whose local X = u, local -Y = toward viewer, Z = up"""
        x, y = self.xy(u, d)
        R = Matrix.Rotation(self.a, 4, "Z") @ Matrix.Rotation(rot_local[2], 4, "Z") @ \
            Matrix.Rotation(rot_local[1], 4, "Y") @ Matrix.Rotation(rot_local[0], 4, "X")
        o = bpy.data.objects.new(name, me)
        o.matrix_world = Matrix.Translation((x, y, z)) @ R @ Matrix.Diagonal((*scale, 1.0))
        return link(o, cname)

    def direction(self, du, dd, dz):
        v = -dd
        return Vector((du * self.ca - v * self.sa, du * self.sa + v * self.ca, dz))


def place_logo(frame, key, cname, u, d_face, z, height, relief, halo_gap=0.0, tag="logo"):
    """raised gold logo centred at (u, z), letters' back at d_face + halo_gap"""
    if key not in LOGOS or key == "none":
        return
    L = LOGOS[key]
    # mesh local: letters in XY (y up), thickness along Z (-0.5..0.5).  Rotate +90deg about X:
    # local Y -> world Z (up), local Z -> toward viewer.
    back = d_face + halo_gap
    frame.place(f"{tag}_gold", L["gold"], cname, u, back + relief / 2, z,
                rot_local=(math.pi / 2, 0, 0), scale=(height, height, relief))
    if halo_gap > 0:
        frame.place(f"{tag}_halo", L["halo"], cname, u, d_face + halo_gap * 0.45, z,
                    rot_local=(math.pi / 2, 0, 0), scale=(height * 0.995, height * 0.995, 0.0006))


# ===================================================================== builders
class Builder:
    def __init__(self, cfg):
        self.c = cfg
        r = cfg["room"]
        self.W, self.D = M(r["width"]), M(r["depth"])
        self.wall_t = M(r["wall_thickness"])
        self.frames = {
            "back": Frame(0.0, self.D, 0.0),
            "left": Frame(0.0, 0.0, 90.0),
            "right": Frame(self.W, self.D, -90.0),
            "front": Frame(self.W, 0.0, 180.0),
        }
        self.wall_len = {"back": self.W, "left": self.D, "right": self.D}
        self._jewel_meshes()

    # ------------------------------------------------------------- shared props
    def _jewel_meshes(self):
        c = self.c["wall_cabinet"]["pads"]
        w, h, t = M(c["width"]), M(c["height"]), M(c["thickness"])
        # leather pad: rounded block, origin at bottom-back-centre
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(w, t, h), verts=bm.verts)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.008, segments=3, affect="EDGES", clamp_overlap=True)
        bmesh.ops.translate(bm, vec=(0, -t / 2, h / 2), verts=bm.verts)
        self.pad_mesh = bpy.data.meshes.new("pad")
        bm.to_mesh(self.pad_mesh)
        bm.free()
        smooth(self.pad_mesh)
        self.pad_mesh.materials.append(MATS["pad"])
        self.velvet_pad_mesh = self.pad_mesh.copy()
        self.velvet_pad_mesh.materials[0] = MATS["velvet"]
        self.neck = {}
        for key, mat in (("gold", MATS["jgold"]), ("white", MATS["wgold"])):
            pts = []
            for i in range(25):
                s = -1 + 2 * i / 24
                pts.append((s * w * 0.34, -0.004, h * 0.86 - (1 - s * s) * h * 0.5))
            cu = bpy.data.curves.new("neck", "CURVE")
            cu.dimensions = "3D"
            cu.bevel_depth = 0.0022
            cu.bevel_resolution = 1
            sp = cu.splines.new("POLY")
            sp.points.add(len(pts) - 1)
            for p, q in zip(sp.points, pts):
                p.co = (*q, 1)
            tmp = bpy.data.objects.new("tmp", cu)
            bpy.context.scene.collection.objects.link(tmp)
            dg = bpy.context.evaluated_depsgraph_get()
            me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
            bpy.data.objects.remove(tmp)
            bpy.data.curves.remove(cu)
            bm = bmesh.new()
            bm.from_mesh(me)
            # pendant
            bmesh.ops.create_icosphere(bm, subdivisions=2, radius=0.009,
                                       matrix=Matrix.Translation((0, -0.006, h * 0.36 - 0.009)) @
                                       Matrix.Diagonal((1, 0.45, 1.25, 1)))
            bm.to_mesh(me)
            bm.free()
            smooth(me)
            me.materials.clear()
            me.materials.append(mat)
            self.neck[key] = me
        self.bangle = torus_mesh("bangle", 0.034, 0.0035, 32, 8, MATS["jgold"])
        self.ring = torus_mesh("ring", 0.011, 0.0022, 24, 6, MATS["jgold"])

    # ------------------------------------------------------------------- shell
    def shell(self):
        r = self.c["room"]
        W, D, t = self.W, self.D, self.wall_t
        slab = M(r["slab"])
        cn = "shell"
        sf = self.c["shopfront"]
        wbox("floor", cn, 0, W, 0, D, -0.05, 0.0, MATS["floor"]).data  # FL-01
        wbox("wall_A_back", cn, -t, W + t, D, D + t, 0, slab, MATS["plaster"])
        wbox("wall_B_left", cn, -t, 0, -t, D, 0, slab, MATS["plaster"])
        wbox("wall_C_right", cn, W, W + t, -t, D, 0, slab, MATS["plaster"])
        wbox("slab", "roof", -t, W + t, -t, D + t, slab, slab + 0.2, MATS["plaster"])
        ox0, ox1 = M(sf["opening_x0"]), M(sf["opening_x1"])
        gh = M(sf["glass_height"])
        wbox("front_pier_left", cn, -t, ox0, -t, 0, 0, gh, MATS["plaster"])
        wbox("front_pier_right", cn, ox1, W + t, -t, 0, 0, gh, MATS["plaster"])
        wbox("front_over_opening", cn, -t, W + t, -t, 0, gh, slab, MATS["plaster"])
        # beam over (VERIFY) - sits above the false ceiling
        bm_ = r["beam"]
        bd = M(bm_["d"])
        wbox("existing_beam", "roof", 0, W, bd - M(bm_["width"]) / 2, bd + M(bm_["width"]) / 2,
             slab - M(bm_["depth"]), slab, MATS["plaster"])

    # ----------------------------------------------------------------- ceiling
    def ceiling(self):
        r = self.c["room"]
        W, D = self.W, self.D
        z = M(r["ceiling"])
        zr = M(r["raised_ceiling"])
        rp = r["raised_panel"]
        x0, x1, d0, d1 = M(rp["x0"]), M(rp["x1"]), M(rp["d0"]), M(rp["d1"])
        g = M(rp["shadow_gap"])
        th = 0.015
        cn = "ceiling"
        m = MATS["ceiling"]
        wbox("CL01_front", cn, 0, W, 0, d0, z, z + th, m)
        wbox("CL01_back", cn, 0, W, d1, D, z, z + th, m)
        wbox("CL01_left", cn, 0, x0, d0, d1, z, z + th, m)
        wbox("CL01_right", cn, x1, W, d0, d1, z, z + th, m)
        s = 0.012
        wbox("CL02_side_l", cn, x0 - s, x0, d0, d1, z, zr, m)
        wbox("CL02_side_r", cn, x1, x1 + s, d0, d1, z, zr, m)
        wbox("CL02_side_f", cn, x0 - s, x1 + s, d0 - s, d0, z, zr, m)
        wbox("CL02_side_b", cn, x0 - s, x1 + s, d1, d1 + s, z, zr, m)
        wbox("CL02_panel", cn, x0 + g, x1 - g, d0 + g, d1 - g, zr - 0.012, zr, m)
        wbox("CL02_gap_back", cn, x0, x1, d0, d1, zr + 0.03, zr + 0.04, MATS["shadow"])
        # cove LED hidden in the shadow gap
        e = MATS["led_cove"]
        wbox("cove_led_l", cn, x0 + 0.002, x0 + 0.012, d0, d1, zr + 0.01, zr + 0.016, e)
        wbox("cove_led_r", cn, x1 - 0.012, x1 - 0.002, d0, d1, zr + 0.01, zr + 0.016, e)
        wbox("cove_led_f", cn, x0, x1, d0 + 0.002, d0 + 0.012, zr + 0.01, zr + 0.016, e)
        wbox("cove_led_b", cn, x0, x1, d1 - 0.012, d1 - 0.002, zr + 0.01, zr + 0.016, e)
        # air curtain AC-03 over the door
        sf = self.c["shopfront"]
        dx0 = M(sf["opening_x0"] + sf["fixed_left"])
        wbox("air_curtain_AC03", cn, dx0, dx0 + M(sf["door_width"]), 0.02, 0.26, z - 0.2, z, MATS["ceiling"], 0.004)

    # -------------------------------------------------------- perimeter joinery
    def walls(self):
        for wall in ("back", "left", "right"):
            u = 0.0
            for seg in self.c["walls"][wall]:
                L = M(seg["len"])
                typ = seg["type"]
                tag = f"{wall}_{typ}_{int(u * 1000)}"
                if typ in ("cabinet", "velvet"):
                    self.cabinet_run(wall, u, u + L, velvet=(typ == "velvet"), units=seg.get("units"), tag=tag)
                elif typ == "column":
                    self.column(self.frames[wall], u, u + L, tag, cname="joinery_walls",
                                z_top=M(seg["top"]) if "top" in seg else None)
                elif typ == "tech":
                    self.tech_cabinet(wall, u, u + L, tag)
                elif typ == "panel":
                    self.wl02_panel(wall, u, u + L, tag)
                u += L
            if abs(u - self.wall_len[wall]) > 0.002:
                print(f"WARNING: wall {wall} segments sum to {u * 1000:.0f} mm, wall is "
                      f"{self.wall_len[wall] * 1000:.0f} mm")

    def cabinet_run(self, wall, u0, u1, velvet=False, units=None, tag="cab"):
        F = self.frames[wall]
        c = self.c["wall_cabinet"]
        cn = "joinery_walls"
        dep = M(c["depth"])
        zp, zd, zl = M(c["plinth"]), M(c["drawers"]), M(c["drawers"] + c["ledge"])
        zt = zl + M(c["display"])
        zh = zt + M(c["header"])
        iv, gold = MATS["ivory"], MATS["gold"]
        back_mat = MATS["velvet"] if velvet else iv
        L = u1 - u0
        n = units or max(1, math.ceil(L / M(c["max_unit"]) - 1e-6))
        uw = L / n
        # plinth
        F.box(f"{tag}_plinth", cn, u0, u1, 0, dep - M(c["plinth_setback"]), 0, zp, MATS["emerald"])
        F.box(f"{tag}_plinth_line", cn, u0, u1, dep - M(c["plinth_setback"]), dep - M(c["plinth_setback"]) + 0.003,
              zp - 0.012, zp, gold)
        # carcass behind fronts
        F.box(f"{tag}_carcass", cn, u0, u1, 0, dep - 0.02, zp, zd, iv)
        gap = 0.003
        for i in range(n):
            a = u0 + i * uw
            for k in range(c["doors_per_unit"]):
                fa = a + k * uw / c["doors_per_unit"]
                fb = fa + uw / c["doors_per_unit"]
                F.box(f"{tag}_front", cn, fa + gap, fb - gap, dep - 0.02, dep, zp + gap, zd - gap, iv, 0.002)
                F.box(f"{tag}_handle", cn, (fa + fb) / 2 - 0.07, (fa + fb) / 2 + 0.07, dep, dep + 0.016,
                      zd - 0.075, zd - 0.063, gold, 0.002)
        # ledge 40 with gold front edge
        F.box(f"{tag}_ledge", cn, u0, u1, 0, dep + 0.008, zd, zl, iv, 0.002)
        F.box(f"{tag}_ledge_edge", cn, u0, u1, dep + 0.008, dep + 0.012, zd, zl, gold)
        # display zone
        F.box(f"{tag}_back", cn, u0, u1, 0, 0.018, zl, zt, back_mat)
        F.box(f"{tag}_end_l", cn, u0, u0 + 0.018, 0, dep, zl, zt, iv)
        F.box(f"{tag}_end_r", cn, u1 - 0.018, u1, 0, dep, zl, zt, iv)
        gi = M(c["glass_front_inset"])
        for i in range(n):
            a, b = u0 + i * uw, u0 + (i + 1) * uw
            F.box(f"{tag}_glass", cn, a + 0.002, b - 0.002, dep - gi - 0.010, dep - gi, zl + 0.002, zt - 0.002,
                  MATS["glass"])
            if i > 0:
                F.box(f"{tag}_joint", cn, a - 0.003, a + 0.003, dep - gi - 0.012, dep - gi + 0.002, zl, zt, gold)
            F.box(f"{tag}_lock", cn, b - 0.06, b - 0.035, dep - gi, dep - gi + 0.006, zl + 0.02, zl + 0.045, gold)
        # pads + necklaces
        pc = self.c["wall_cabinet"]["velvet_pads" if velvet else "pads"]
        rows = pc["rows"]
        pitch_u = M(pc["pitch_u"])
        ph = M(self.c["wall_cabinet"]["pads"]["height"])
        pt = M(self.c["wall_cabinet"]["pads"]["thickness"])
        tilt = math.radians(self.c["wall_cabinet"]["pads"]["tilt_deg"])
        zone = zt - zl - 0.09
        rp = zone / rows
        pad_me = self.velvet_pad_mesh if velvet else self.pad_mesh
        neck_me = self.neck["white" if velvet else "gold"]
        for i in range(n):
            a, b = u0 + i * uw, u0 + (i + 1) * uw
            cols = max(1, int((b - a - 0.04) / pitch_u))
            sp = (b - a) / cols
            for r in range(rows):
                zb = zl + 0.03 + r * rp
                F.box(f"{tag}_shelf", cn, a + 0.02, b - 0.02, 0.018, 0.16, zb - 0.012, zb, back_mat)
                for k in range(cols):
                    uc = a + sp * (k + 0.5)
                    dpad = 0.018 + 0.02 + 0.05
                    F.place(f"{tag}_pad", pad_me, "jewellery", uc, dpad, zb, rot_local=(-tilt, 0, 0))
                    # necklace sits on the pad face
                    o = F.place(f"{tag}_neck", neck_me, "jewellery", uc, dpad, zb, rot_local=(-tilt, 0, 0))
                    o.matrix_world.translation += o.matrix_world.to_3x3() @ Vector((0, -pt, 0))
        # LED L5 under the header, and the light itself
        F.box(f"{tag}_led", cn, u0 + 0.02, u1 - 0.02, dep - 0.075, dep - 0.06, zt - 0.006, zt - 0.001,
              MATS["led_strip"])
        self.area_light(f"{tag}_L5", F, (u0 + u1) / 2, dep - 0.09, zt - 0.012, L - 0.04, 0.03,
                        self.c["lighting"]["cabinet_led"]["power_per_m"] * L, aim=(0, 0, -1), spread=120)
        # header 300 + gold top edge
        F.box(f"{tag}_header", cn, u0, u1, 0, dep, zt, zh, iv, 0.002)
        F.box(f"{tag}_header_edge", cn, u0, u1, dep, dep + 0.004, zh - 0.012, zh, gold)
        F.box(f"{tag}_header_line", cn, u0, u1, dep, dep + 0.003, zt, zt + 0.008, gold)

    def column(self, F, u0, u1, tag, cname, d_back=0.0, depth=None, z0=0.0, z_top=None):
        """fluted pilaster: off-white with gold flute lines below, emerald above `emerald_from`"""
        cc = self.c["column"]
        depth = M(cc["depth"]) if depth is None else depth
        z_top = M(self.c["logo_band"]["top"]) if z_top is None else z_top
        ze = M(cc["emerald_from"])
        iv, em, gold = MATS["ivory"], MATS["emerald"], MATS["gold"]
        W = u1 - u0
        n = max(2, round(W / M(cc["flute_pitch"])))
        p = W / n
        core = depth - 0.012
        F.box(f"{tag}_core_lo", cname, u0, u1, d_back, d_back + core, z0, min(ze, z_top), iv)
        if z_top > ze:
            F.box(f"{tag}_core_hi", cname, u0, u1, d_back, d_back + core, ze, z_top, em)
        key_lo = ("reed", round(p, 4), round(min(ze, z_top) - z0, 4), "iv")
        reed_lo = _MESH_CACHE.get(key_lo) or cylinder_mesh("reed_lo", 0.012, min(ze, z_top) - z0, 16, iv,
                                                           rx=p / 2 - 0.0015)
        _MESH_CACHE[key_lo] = reed_lo
        if z_top > ze:
            key_hi = ("reed", round(p, 4), round(z_top - ze, 4), "em")
            reed_hi = _MESH_CACHE.get(key_hi) or cylinder_mesh("reed_hi", 0.012, z_top - ze, 16, em,
                                                               rx=p / 2 - 0.0015)
            _MESH_CACHE[key_hi] = reed_hi
        for i in range(n):
            uc = u0 + p * (i + 0.5)
            F.place(f"{tag}_reed", reed_lo, cname, uc, d_back + core, z0)
            if z_top > ze:
                F.place(f"{tag}_reed_hi", reed_hi, cname, uc, d_back + core, ze)
            if i > 0:  # fine gold line in each flute valley (lower part only)
                F.box(f"{tag}_flute_gold", cname, u0 + p * i - 0.0012, u0 + p * i + 0.0012, d_back + core,
                      d_back + core + 0.004, z0 + 0.1, min(ze, z_top), gold)
        # side faces + gold base + gold transition line
        F.box(f"{tag}_base", cname, u0 - 0.002, u1 + 0.002, d_back, d_back + depth + 0.004, z0, z0 + 0.1, gold,
              0.002)
        if z_top <= ze:  # stops below the band: gold cap
            F.box(f"{tag}_cap", cname, u0 - 0.002, u1 + 0.002, d_back, d_back + depth + 0.004, z_top - 0.012,
                  z_top, gold, 0.001)
        if z_top > ze:
            gl = M(cc["gold_line"])
            F.box(f"{tag}_gold_line", cname, u0 - 0.003, u1 + 0.003, d_back, d_back + depth + 0.006, ze - gl / 2,
                  ze + gl / 2, gold, 0.001)

    def tech_cabinet(self, wall, u0, u1, tag):
        F = self.frames[wall]
        dep = M(self.c["wall_cabinet"]["depth"])
        h = M(self.c["tech_cabinet"]["height"])
        cn = "joinery_walls"
        F.box(f"{tag}_TC01", cn, u0, u1, 0, dep, 0.1, h, MATS["emerald"], 0.003)
        F.box(f"{tag}_TC01_base", cn, u0, u1, 0, dep + 0.003, 0, 0.1, MATS["gold"], 0.002)
        F.box(f"{tag}_TC01_top", cn, u0, u1, 0, dep + 0.004, h - 0.012, h, MATS["gold"])
        if True:  # door split
            F.box(f"{tag}_TC01_split", cn, u0 + (u1 - u0) * 0.5 - 0.0015, u0 + (u1 - u0) * 0.5 + 0.0015,
                  dep, dep + 0.001, 0.1, h - 0.012, MATS["shadow"])
        F.box(f"{tag}_TC01_pull", cn, u0 + (u1 - u0) * 0.5 - 0.035, u0 + (u1 - u0) * 0.5 - 0.02, dep,
              dep + 0.025, 0.9, 1.7, MATS["gold"], 0.003)
        F.box(f"{tag}_TC01_pull2", cn, u0 + (u1 - u0) * 0.5 + 0.02, u0 + (u1 - u0) * 0.5 + 0.035, dep,
              dep + 0.025, 0.9, 1.7, MATS["gold"], 0.003)

    def wl02_panel(self, wall, u0, u1, tag):
        F = self.frames[wall]
        p = self.c["panel_wl02"]
        cn = "joinery_walls"
        th = M(p["thickness"])
        h = M(p["height"])
        F.box(f"{tag}_WL02", cn, u0, u1, 0, th, 0.1, h, MATS["emerald"], 0.003)
        F.box(f"{tag}_WL02_base", cn, u0, u1, 0, th + 0.003, 0, 0.1, MATS["gold"], 0.002)
        F.box(f"{tag}_WL02_top", cn, u0, u1, 0, th + 0.004, h - 0.012, h, MATS["gold"])
        fw, fh, fz = M(p["frame_w"]), M(p["frame_h"]), M(p["frame_z"])
        uc = (u0 + u1) / 2
        oc = octagon(uc - fw / 2, uc + fw / 2, fz, fz + fh, 0.09)
        me = frame_ring_mesh("wl02_frame", [(a - uc, b) for a, b in oc], 0.022, 0.016, MATS["gold"])
        F.place(f"{tag}_WL02_frame", me, cn, uc, th, 0)
        place_logo(F, "stacked", cn, uc, th, fz + fh * 0.58, M(p["logo_height"]), 0.012, 0.008, f"{tag}_WL02")

    # --------------------------------------------------------------- logo band
    def logo_band(self):
        b = self.c["logo_band"]
        z0, z1 = M(b["bottom"]), M(b["top"])
        off = M(b["offset_from_wall"])
        th = M(b["panel_thickness"])
        face = off + th
        cn = "logo_band"
        el = M(b["edge_line"])
        fr = b["frame"]
        for wall, spec in b["walls"].items():
            if not spec.get("enabled", True):
                continue
            F = self.frames[wall]
            L = self.wall_len[wall]
            F.box(f"LB01_{wall}_panel", cn, 0, L, off, face, z0, z1, MATS["emerald"])
            F.box(f"LB01_{wall}_edge_top", cn, 0, L, face, face + 0.004, z1 - el, z1, MATS["gold"])
            F.box(f"LB01_{wall}_edge_bot", cn, 0, L, face, face + 0.004, z0, z0 + el, MATS["gold"])
            zc = (z0 + z1) / 2
            fh = M(fr["height"])
            for i, f in enumerate(spec.get("frames", [])):
                u0, u1 = M(f["u0"]), M(f["u1"])
                uc = (u0 + u1) / 2
                hx = hexagon(u0 - uc, u1 - uc, zc - fh / 2, zc + fh / 2, M(fr["chamfer"]))
                me = frame_ring_mesh(f"hexframe_{wall}_{i}", hx, M(fr["bar"]), M(fr["relief"]), MATS["gold"])
                F.place(f"LB01_{wall}_frame{i}", me, cn, uc, face, 0)
                key = f.get("logo", "none")
                if key != "none":
                    h = M(f.get("logo_height", 280))
                    maxw = (u1 - u0) - 2 * M(fr["chamfer"]) - 0.1
                    h = min(h, maxw / LOGOS[key]["aspect"], fh - 2 * M(fr["bar"]) - 0.05)
                    place_logo(F, key, cn, uc, face, zc, h, M(b["logo_relief"]), M(b["halo_gap"]),
                               f"LB01_{wall}_logo{i}")

    # ------------------------------------------------------------ sales counter
    def counter(self):
        c = self.c["counter"]
        r = self.c["room"]
        wc = self.c["wall_cabinet"]
        W, D = self.W, self.D
        dep = M(c["depth"])
        cab = M(wc["depth"])
        aisle = M(c["staff_aisle"])
        x_left_staff = cab + aisle                    # 1000
        x_left_cust = x_left_staff + dep              # 1700
        x_right_cust = W - cab - aisle - dep          # 4000
        d_back_cust = D - cab - aisle - dep           # 7700
        d_gate = M(c["left_leg_end_d"])               # 6300
        # frames: customer face at d=0, staff side at d=-depth
        self.counter_runs = {
            "back": (Frame(x_left_staff, d_back_cust, 0.0), 0.0, W - cab - aisle - x_left_staff,
                     {"end_l": False, "end_r": False}),
            "left": (Frame(x_left_cust, d_gate, 90.0), 0.0, d_back_cust - d_gate, {"end_l": True, "end_r": False}),
            "right": (Frame(x_right_cust, d_back_cust, -90.0), 0.0, d_back_cust, {"end_l": False, "end_r": True}),
        }
        print(f"  counter: customer zone {1000 * (x_right_cust - x_left_cust):.0f} mm wide, "
              f"back leg front at D={1000 * d_back_cust:.0f}, right leg x={1000 * x_right_cust:.0f}")
        for name, (F, u0, u1, ends) in self.counter_runs.items():
            self.counter_run(F, u0, u1, ends, name)
        for i, it in enumerate(c["logos"]["items"]):
            F = self.counter_runs[it["run"]][0]
            self.counter_logo(F, M(it["u"]), f"CLLG{i}")
        self.gate(x_left_staff, d_gate)

    def counter_run(self, F, u0, u1, ends, tag):
        c = self.c["counter"]
        cn = "counter"
        iv, em, gold = MATS["ivory"], MATS["emerald"], MATS["gold"]
        dep = M(c["depth"])
        zp, zr, zb = M(c["plinth"]), M(c["lower_rail"]), M(c["band_top"])
        zt = M(c["top"])
        zl = zt + M(c["ledge"])
        H = M(c["height"])
        rec = M(c["band_recess"])
        sb = M(c["plinth_setback"])
        tag = f"SC01_{tag}"
        # recessed emerald plinth
        F.box(f"{tag}_plinth", cn, u0, u1, -dep + sb, -sb, 0, zp, em)
        # ivory body: lower rail, recessed emerald band, upper ivory
        F.box(f"{tag}_rail", cn, u0, u1, -dep, 0, zp, zr, iv, 0.003)
        F.box(f"{tag}_band", cn, u0, u1, -dep + 0.02, -rec, zr, zb, em)
        F.box(f"{tag}_upper", cn, u0, u1, -dep, 0, zb, zt, iv, 0.003)
        F.box(f"{tag}_band_line_t", cn, u0, u1, -rec - 0.004, 0.002, zb - 0.008, zb, gold, 0.001)
        F.box(f"{tag}_band_line_b", cn, u0, u1, -rec - 0.004, 0.002, zr, zr + 0.008, gold, 0.001)
        # gold geometric zig-zag strip in the band
        zz = c["zigzag"]
        pitch = M(zz["pitch"])
        amp = min(M(zz["amplitude"]), zb - zr - 0.06)
        zc = (zr + zb) / 2
        n = max(2, int((u1 - u0 - 0.04) / (pitch / 2)))
        step = (u1 - u0 - 0.04) / n
        pts = []
        for i in range(n + 1):
            u = u0 + 0.02 + i * step
            z = zc + (amp / 2 if i % 2 else -amp / 2)
            x, y = F.xy(u, -rec + 0.004)
            pts.append((x, y, z))
        curve_rod(f"{tag}_zigzag", cn, pts, M(zz["rod"]) / 2, gold)
        # second, stepped "chevron" line above the zig-zag
        pts2 = []
        k = max(1, int((u1 - u0) / 0.9))
        seg = (u1 - u0 - 0.04) / k
        for i in range(k):
            a = u0 + 0.02 + i * seg
            for f, dz in ((0, 0), (0.3, 0), (0.42, 0.03), (0.58, 0.03), (0.7, 0)):
                x, y = F.xy(a + f * seg, -rec + 0.004)
                pts2.append((x, y, zc + amp / 2 + 0.02 + dz))
        x, y = F.xy(u1 - 0.02, -rec + 0.004)
        pts2.append((x, y, zc + amp / 2 + 0.02))
        curve_rod(f"{tag}_chevron", cn, pts2, 0.0015, gold)
        # ledge with gold trims (customer + staff edge)
        F.box(f"{tag}_ledge", cn, u0, u1, -dep - 0.01, 0.015, zt, zl, iv, 0.002)
        F.box(f"{tag}_ledge_gold", cn, u0, u1, 0.015, 0.019, zt, zl, gold)
        F.box(f"{tag}_ledge_gold_s", cn, u0, u1, -dep - 0.014, -dep - 0.01, zt, zl, gold)
        if ends["end_l"]:
            F.box(f"{tag}_ledge_gold_e", cn, u0 - 0.004, u0, -dep - 0.014, 0.019, zt, zl, gold)
        if ends["end_r"]:
            F.box(f"{tag}_ledge_gold_e2", cn, u1, u1 + 0.004, -dep - 0.014, 0.019, zt, zl, gold)
        # low-iron glass showcase with gold clips
        g = M(c["glass_thickness"])
        gl = MATS["glass"]
        F.box(f"{tag}_sc_front", cn, u0 + 0.005, u1 - 0.005, -0.015 - g, -0.015, zl, H - g, gl)
        F.box(f"{tag}_sc_back", cn, u0 + 0.005, u1 - 0.005, -dep + 0.015, -dep + 0.015 + g, zl, H - g, gl)
        F.box(f"{tag}_sc_top", cn, u0 + 0.005, u1 - 0.005, -dep + 0.015, -0.015, H - g, H, gl)
        if ends["end_l"]:
            F.box(f"{tag}_sc_end_l", cn, u0 + 0.005, u0 + 0.005 + g, -dep + 0.015, -0.015, zl, H - g, gl)
        if ends["end_r"]:
            F.box(f"{tag}_sc_end_r", cn, u1 - 0.005 - g, u1 - 0.005, -dep + 0.015, -0.015, zl, H - g, gl)
        F.box(f"{tag}_clip_f", cn, u0 + 0.005, u1 - 0.005, -0.015 - g - 0.002, -0.013, H - 0.012, H + 0.002,
              gold)
        F.box(f"{tag}_clip_b", cn, u0 + 0.005, u1 - 0.005, -dep + 0.013, -dep + 0.017 + g, H - 0.012, H + 0.002,
              gold)
        npost = max(1, round((u1 - u0) / 1.2))
        for i in range(npost + 1):
            u = u0 + 0.008 + (u1 - u0 - 0.016) * i / npost
            F.box(f"{tag}_post", cn, u - 0.004, u + 0.004, -0.017 - g, -0.013, zl, H, gold)
        # gold trays + jewellery
        s = c["showcase"]
        td = M(s["tray_depth"])
        th = M(s["tray_height"])
        d0 = -0.04
        F.box(f"{tag}_tray", cn, u0 + 0.03, u1 - 0.03, d0 - td, d0, zl, zl + th, gold, 0.003)
        F.box(f"{tag}_tray_bed", cn, u0 + 0.04, u1 - 0.04, d0 - td + 0.01, d0 - 0.01, zl + th, zl + th + 0.002,
              MATS["pad"])
        pitch = M(s["pitch"])
        rows = s["rows"]
        nj = int((u1 - u0 - 0.1) / pitch)
        for rr in range(rows):
            dd = d0 - td * (rr + 0.5) / rows
            for i in range(nj):
                u = u0 + 0.05 + pitch * (i + 0.5)
                x, y = F.xy(u, dd)
                zbase = zl + th + 0.002
                if (i + rr) % 3 == 2:
                    o = obj_from_mesh(f"{tag}_ring", self.ring, "jewellery", (x, y, zbase + 0.011),
                                      (math.pi / 2, 0, F.a))
                else:
                    o = obj_from_mesh(f"{tag}_bangle", self.bangle, "jewellery", (x, y, zbase + 0.0035),
                                      (0.0, 0, 0))
                    o2 = obj_from_mesh(f"{tag}_bangle2", self.bangle, "jewellery", (x, y, zbase + 0.0105),
                                       (0.05, 0.04, 0))
        # showcase LED L4
        F.box(f"{tag}_led", cn, u0 + 0.02, u1 - 0.02, -0.06, -0.045, H - g - 0.006, H - g - 0.001,
              MATS["led_strip"])
        self.area_light(f"{tag}_L4", F, (u0 + u1) / 2, -0.12, H - g - 0.015, (u1 - u0) - 0.04, 0.03,
                        self.c["lighting"]["counter_led"]["power_per_m"] * (u1 - u0), aim=(0, 0, -1), spread=120)
        # staff side drawers
        if c.get("drawers_staff_side", True):
            nd = max(1, round((u1 - u0) / 0.6))
            dw = (u1 - u0) / nd
            for i in range(nd):
                a = u0 + i * dw
                F.box(f"{tag}_sdrawer", cn, a + 0.003, a + dw - 0.003, -dep - 0.016, -dep, zt - 0.2, zt - 0.02, iv,
                      0.002)
                F.box(f"{tag}_shandle", cn, a + dw / 2 - 0.06, a + dw / 2 + 0.06, -dep - 0.03, -dep - 0.016,
                      zt - 0.06, zt - 0.05, gold, 0.002)
        if ends["end_l"]:
            F.box(f"{tag}_endpanel", cn, u0 - 0.018, u0, -dep, 0, zp, zt, iv, 0.003)

    def counter_logo(self, F, u, tag):
        c = self.c["counter"]
        lg = c["logos"]
        w, h = M(lg["width"]), M(lg["height"])
        z0 = M(c["plinth"]) + 0.06
        cn = "counter"
        F.box(f"{tag}_panel", cn, u - w / 2, u + w / 2, 0, 0.022, z0, z0 + h, MATS["ivory"], 0.004)
        oc = octagon(-w / 2 + 0.03, w / 2 - 0.03, z0 + 0.03, z0 + h - 0.03, 0.05)
        me = frame_ring_mesh("cllg_frame", oc, 0.012, 0.006, MATS["gold"])
        F.place(f"{tag}_frame", me, cn, u, 0.022, 0)
        place_logo(F, "stacked", cn, u, 0.022, z0 + h * 0.55, h * 0.55, 0.008, 0.0, tag)

    def gate(self, x_staff, d_gate):
        g = self.c["gate"]
        cab = M(self.c["wall_cabinet"]["depth"])
        t = M(g["thickness"])
        H = M(g["height"])
        F = Frame(cab, d_gate - t, 0.0)
        u1 = x_staff - cab
        cn = "counter"
        F.box("GT01_body", cn, 0.002, u1 - 0.002, -t, 0, M(g["gold_base"]), H - M(g["gold_top"]),
              MATS["emerald"], 0.003)
        F.box("GT01_base", cn, 0.002, u1 - 0.002, -t - 0.002, 0.002, 0, M(g["gold_base"]), MATS["gold"], 0.002)
        F.box("GT01_top", cn, 0.0, u1, -t - 0.004, 0.004, H - M(g["gold_top"]), H, MATS["gold"], 0.003)
        # flutes on the customer face (gate seen from the customer side = -Y => d = +)
        Fc = Frame(cab + u1, d_gate - t, 180.0)
        n = max(2, round(u1 / M(self.c["column"]["flute_pitch"])))
        p = u1 / n
        reed = cylinder_mesh("gate_reed", 0.008, H - M(g["gold_top"]) - M(g["gold_base"]), 16, MATS["emerald"],
                             rx=p / 2 - 0.0015)
        for i in range(n):
            Fc.place("GT01_reed", reed, cn, p * (i + 0.5), 0.0, M(g["gold_base"]))
            if i:
                Fc.box("GT01_flute_gold", cn, p * i - 0.0012, p * i + 0.0012, 0.0, 0.006, M(g["gold_base"]),
                       H - M(g["gold_top"]), MATS["gold"])

    # --------------------------------------------------------------- pedestals
    def pedestals(self):
        p = self.c["pedestals"]
        s = M(p["size"])
        H = M(p["height"])
        gc = M(p["glass_cover"])
        gt, gb = M(p["gold_top"]), M(p["gold_base"])
        cn = "pedestals"
        for i, (x, d) in enumerate(p["positions"]):
            x, d = M(x), M(d)
            zb = H - gc
            wbox(f"DP01_{i}_base", cn, x - s / 2, x + s / 2, d - s / 2, d + s / 2, 0, gb, MATS["gold"], 0.003)
            wbox(f"DP01_{i}_body", cn, x - s / 2 + 0.005, x + s / 2 - 0.005, d - s / 2 + 0.005, d + s / 2 - 0.005,
                 gb, zb - gt, MATS["emerald"], 0.004)
            wbox(f"DP01_{i}_top", cn, x - s / 2, x + s / 2, d - s / 2, d + s / 2, zb - gt, zb, MATS["gold"], 0.003)
            wbox(f"DP01_{i}_cover", cn, x - s / 2 + 0.01, x + s / 2 - 0.01, d - s / 2 + 0.01, d + s / 2 - 0.01,
                 zb, H, MATS["glass"])
            # one necklace on a pad, facing the street
            F = Frame(x + 0.1, d - 0.1, 180.0)
            F.place(f"DP01_{i}_pad", self.pad_mesh, "jewellery", 0.1, -0.1, zb + 0.02, rot_local=(-0.25, 0, 0))
            o = F.place(f"DP01_{i}_neck", self.neck["gold"], "jewellery", 0.1, -0.1, zb + 0.02,
                        rot_local=(-0.25, 0, 0))
            o.matrix_world.translation = o.matrix_world.translation + o.matrix_world.to_3x3() @ \
                Vector((0, -M(self.c["wall_cabinet"]["pads"]["thickness"]), 0))
            self.area_light(f"DP01_{i}_led", Frame(x, d, 0), 0, 0, H - 0.02, s - 0.04, s - 0.04, 6, (0, 0, -1),
                            spread=90)

    # --------------------------------------------------------------- shopfront
    def shopfront(self):
        sf = self.c["shopfront"]
        W, t = self.W, self.wall_t
        cn = "shopfront"
        ox0, ox1 = M(sf["opening_x0"]), M(sf["opening_x1"])
        gh = M(sf["glass_height"])
        gt = M(sf["glass_thickness"])
        gy = M(sf["glass_line_d"])
        gl, gold, em, iv = MATS["glass"], MATS["gold"], MATS["emerald"], MATS["ivory"]
        fl, dw, fr = M(sf["fixed_left"]), M(sf["door_width"]), M(sf["fixed_right"])
        dh = M(sf["door_height"])
        x = ox0
        wbox("SF01_fixed_l", cn, x + 0.002, x + fl - 0.002, gy - gt / 2, gy + gt / 2, 0.0, gh, gl)
        x += fl
        dx0 = x
        leaf = dw / 2
        for k in range(2):
            a = dx0 + k * leaf
            wbox(f"SD01_leaf{k}", cn, a + 0.003, a + leaf - 0.003, gy - gt / 2, gy + gt / 2, 0.008, dh, gl)
            for zz in (0.008, dh - 0.09):  # gold patch fittings
                xa = a + 0.003 if k == 0 else a + leaf - 0.163
                wbox(f"SD01_patch{k}", cn, xa, xa + 0.16, gy - gt / 2 - 0.006, gy + gt / 2 + 0.006, zz, zz + 0.082,
                     gold, 0.002)
            # long gold pull handles, both faces
            hx = a + leaf - 0.09 if k == 0 else a + 0.09
            hl = M(sf["handle_length"])
            for side in (-1, 1):
                hy = gy + side * (gt / 2 + 0.055)
                h = cylinder_mesh("pull", 0.016, hl, 24, gold)
                obj_from_mesh(f"SD01_pull{k}", h, cn, (hx, hy, 0.25))
                for zz in (0.35, 0.25 + hl - 0.1):
                    wbox(f"SD01_stand{k}", cn, hx - 0.007, hx + 0.007, min(hy, gy), max(hy, gy), zz - 0.007,
                         zz + 0.007, gold)
        wbox("SF01_transom", cn, dx0 + 0.002, dx0 + dw - 0.002, gy - gt / 2, gy + gt / 2, dh + 0.008, gh, gl)
        wbox("SD01_transom_rail", cn, dx0, dx0 + dw, gy - gt / 2 - 0.008, gy + gt / 2 + 0.008, dh, dh + 0.008,
             gold)
        x += dw
        wbox("SF01_fixed_r", cn, x + 0.002, x + fr - 0.002, gy - gt / 2, gy + gt / 2, 0.0, gh, gl)
        wbox("SF01_head_channel", cn, ox0, ox1, gy - 0.02, gy + 0.02, gh - 0.03, gh, gold)
        wbox("SF01_shoe", cn, ox0, ox0 + fl, gy - 0.02, gy + 0.02, 0, 0.06, gold)
        wbox("SF01_shoe2", cn, ox1 - fr, ox1, gy - 0.02, gy + 0.02, 0, 0.06, gold)
        wbox("TH01_threshold", cn, ox0, ox1, -t - 0.1, 0.0, -0.05, 0.002, MATS["marble"])
        # reveals
        wbox("reveal_l", cn, ox0, ox0 + 0.012, -t, 0, 0, gh, iv)
        wbox("reveal_r", cn, ox1 - 0.012, ox1, -t, 0, 0, gh, iv)
        wbox("reveal_top", cn, ox0, ox1, -t, 0, gh - 0.012, gh, iv)
        # ---- exterior face (y = -t). Seen from the street (looking +Y): u = X + t, d = toward the street
        # fascia
        fa = sf["fascia"]
        pj = M(fa["projection"])
        z0, zs0, zs1, z1 = M(fa["bottom"]), M(fa["sign_bottom"]), M(fa["sign_top"]), M(fa["top"])
        full = W + 2 * t
        wbox("SG01_fascia", cn, -t, W + t, -t - pj, -t, z0, z1, em, 0.004)
        for zz, nm in ((zs0, "lo"), (zs1, "hi"), (z0 + 0.006, "base")):
            wbox(f"SG01_line_{nm}", cn, -t, W + t, -t - pj - 0.004, -t - pj, zz - 0.006, zz + 0.006, gold)
        Fo = Frame(-t, -t - pj, 0.0)
        place_logo(Fo, "horizontal", cn, full / 2, 0.0, (zs0 + zs1) / 2, M(fa["logo_height"]), 0.025, 0.02,
                   "SG01")
        # left pier: off-white fluted pilaster
        Fp = Frame(-t, -t, 0.0)
        self.column(Fp, 0.0, ox0 + t, "SF_pier_left", cn, d_back=0.0, depth=0.05, z0=0.0, z_top=z0)
        # right pier: emerald panel with gold base + LG-02 plaque
        rx0 = ox1
        wbox("SF_pier_right", cn, rx0, W + t, -t - 0.04, -t, 0.1, z0, em, 0.003)
        wbox("SF_pier_right_base", cn, rx0, W + t, -t - 0.043, -t, 0, 0.1, gold, 0.002)
        pq = sf["plaque"]
        pw, ph, pz = M(pq["width"]), M(pq["height"]), M(pq["z0"])
        pc = (rx0 + W + t) / 2
        Fp2 = Frame(0, -t - 0.04, 0.0)
        oc = octagon(-pw / 2, pw / 2, pz, pz + ph, M(pq["chamfer"]))
        me = prism_mesh("LG02_plaque", oc, M(pq["relief"]), em)
        Fp2.place("LG02_plaque", me, cn, pc, 0.0, 0)
        ring = frame_ring_mesh("LG02_frame", oc, 0.03, M(pq["relief"]) + 0.006, gold)
        Fp2.place("LG02_frame", ring, cn, pc, 0.0, 0)
        inner = offset_polygon(oc if poly_area(oc) > 0 else oc[::-1], 0.07)
        ring2 = frame_ring_mesh("LG02_frame2", inner, 0.008, M(pq["relief"]) + 0.004, gold)
        Fp2.place("LG02_frame_inner", ring2, cn, pc, 0.0, 0)
        place_logo(Fp2, "stacked", cn, pc, M(pq["relief"]), pz + ph / 2, M(pq["logo_height"]), 0.014, 0.012,
                   "LG02")
        # interior: plaster bulkhead above the glass is part of the shell

    # ---------------------------------------------------------------- exterior
    def exterior(self):
        e = self.c["exterior"]
        if not e.get("enabled", True):
            return
        W, t = self.W, self.wall_t
        cn = "exterior"
        cd, ch, ex = M(e["corridor_depth"]), M(e["corridor_height"]), M(e["extend_x"])
        y0 = -t - cd
        wbox("souq_floor", cn, -t - ex, W + t + ex, y0, -t, -0.05, 0.0, MATS["souq_floor"])
        wbox("souq_ceiling", cn, -t - ex, W + t + ex, y0, -t, ch + 0.15, ch + 0.2, MATS["souq_wall"])
        wbox("souq_facade_l", cn, -t - ex, -t, -t - 0.05, -t, 0, ch + 0.2, MATS["souq_wall"])
        wbox("souq_facade_r", cn, W + t, W + t + ex, -t - 0.05, -t, 0, ch + 0.2, MATS["souq_wall"])
        wbox("souq_opposite", cn, -t - ex, W + t + ex, y0 - 0.1, y0, 0, ch + 0.2, MATS["souq_wall"])
        kel = self.c["lighting"]["kelvin"]
        for i, x in enumerate((-2.0, W / 2, W + 2.0)):
            for j, yy in enumerate((y0 + 1.5, -2.2)):
                self._light(f"souq_down_{i}{j}", "AREA", (x, yy, ch + 0.14), (0, 0, -1), 160, size=(0.6, 0.6),
                            kelvin=4000)

    # ----------------------------------------------------------------- lighting
    def _light(self, name, typ, loc, aim, power, size=None, spot=None, kelvin=None, spread=None, radius=0.02):
        L = bpy.data.lights.new(name, typ)
        L.energy = power
        kel = kelvin or self.c["lighting"]["kelvin"]
        try:
            L.use_temperature = True
            L.temperature = kel
        except AttributeError:
            pass
        if typ == "SPOT":
            L.spot_size = math.radians(spot)
            L.spot_blend = 0.35
            L.shadow_soft_size = radius
        elif typ == "AREA":
            L.shape = "RECTANGLE"
            L.size, L.size_y = size
            if spread is not None:
                L.spread = math.radians(spread)
        else:
            L.shadow_soft_size = radius
        o = bpy.data.objects.new(name, L)
        o.location = loc
        o.rotation_euler = Vector(aim).to_track_quat("-Z", "Y").to_euler()
        return link(o, "lights")

    def area_light(self, name, F, u, d, z, su, sv, power, aim=(0, 0, -1), spread=None):
        x, y = F.xy(u, d)
        L = bpy.data.lights.new(name, "AREA")
        L.energy = power
        L.shape = "RECTANGLE"
        L.size, L.size_y = max(su, 0.01), max(sv, 0.01)
        try:
            L.use_temperature = True
            L.temperature = self.c["lighting"]["kelvin"]
        except AttributeError:
            pass
        if spread:
            L.spread = math.radians(spread)
        o = bpy.data.objects.new(name, L)
        o.location = (x, y, z)
        o.rotation_euler = (0, 0, F.a)
        if aim != (0, 0, -1):
            o.rotation_euler = Vector(aim).to_track_quat("-Z", "Y").to_euler()
        return link(o, "lights")

    def lighting(self):
        Lc = self.c["lighting"]
        zc = M(self.c["room"]["ceiling"])
        zr = M(self.c["room"]["raised_ceiling"])
        rp = self.c["room"]["raised_panel"]
        cn = "lighting_fixtures_ceiling"
        dl = Lc["downlights"]
        for i, (x, d) in enumerate(dl["positions"]):
            x, d = M(x), M(d)
            inside = M(rp["x0"]) < x < M(rp["x1"]) and M(rp["d0"]) < d < M(rp["d1"])
            z = zr - 0.012 if inside else zc
            wbox(f"L1_{i}_trim", cn, x - 0.13, x + 0.13, d - 0.075, d + 0.075, z - 0.004, z, MATS["ivory"], 0.002)
            for k in (-1, 1):
                wbox(f"L1_{i}_cell", cn, x + k * 0.062 - 0.05, x + k * 0.062 + 0.05, d - 0.05, d + 0.05, z - 0.005,
                     z - 0.0045, MATS["black"])
                wbox(f"L1_{i}_lens", cn, x + k * 0.062 - 0.022, x + k * 0.062 + 0.022, d - 0.022, d + 0.022,
                     z - 0.0055, z - 0.005, MATS["lamp_face"])
            self._light(f"L1_{i}", "SPOT", (x, d, z - 0.03), (0, 0, -1), dl["power"], spot=dl["spot_deg"],
                        radius=0.05)
        tr = Lc["tracks"]
        for li, line in enumerate(tr["lines"]):
            (x0, d0), (x1, d1) = [(M(a), M(b)) for a, b in (line["from"], line["to"])]
            wbox(f"L2_track{li}", cn, min(x0, x1) - 0.018, max(x0, x1) + 0.018, min(d0, d1) - 0.018,
                 max(d0, d1) + 0.018, zc - 0.036, zc, MATS["black"], 0.003)
            n = line["heads"]
            for h in range(n):
                f = (h + 0.5) / n
                x, d = x0 + (x1 - x0) * f, d0 + (d1 - d0) * f
                ax, ad, az = line["aim"]
                tgt = Vector((M(ax) if ax is not None else x, M(ad) if ad is not None else d, M(az)))
                pos = Vector((x, d, zc - 0.1))
                aim = (tgt - pos).normalized()
                # head: stem + cylinder body pointing at the target
                wbox(f"L2_{li}_{h}_stem", cn, x - 0.006, x + 0.006, d - 0.006, d + 0.006, zc - 0.075, zc - 0.036,
                     MATS["black"])
                body = _MESH_CACHE.get("trackhead") or cylinder_mesh("trackhead", 0.034, 0.13, 24, MATS["black"])
                _MESH_CACHE["trackhead"] = body
                o = obj_from_mesh(f"L2_{li}_{h}_head", body, cn, (0, 0, 0))
                q = (-aim).to_track_quat("Z", "Y")
                o.matrix_world = Matrix.Translation(pos - aim * 0.04) @ q.to_matrix().to_4x4()
                face = _MESH_CACHE.get("trackface") or cylinder_mesh("trackface", 0.026, 0.002, 24,
                                                                     MATS["lamp_face"])
                _MESH_CACHE["trackface"] = face
                o2 = obj_from_mesh(f"L2_{li}_{h}_face", face, cn, (0, 0, 0))
                o2.matrix_world = Matrix.Translation(pos + aim * 0.088) @ q.to_matrix().to_4x4()
                self._light(f"L2_{li}_{h}", "SPOT", tuple(pos + aim * 0.095), tuple(aim), tr["power"],
                            spot=tr["spot_deg"], radius=0.02)
        # L3 wall-washer slots grazing the logo band
        ww = Lc["wall_washer"]
        off = M(ww["offset"])
        W, D = self.W, self.D
        cab = M(self.c["wall_cabinet"]["depth"])
        for wall in ("back", "left", "right"):
            F = self.frames[wall]
            L = self.wall_len[wall]
            a, b = 0.15, L - 0.15
            F.box(f"L3_{wall}_slot", cn, a, b, off - 0.025, off + 0.025, zc - 0.002, zc + 0.001, MATS["shadow"])
            F.box(f"L3_{wall}_led", cn, a, b, off - 0.008, off + 0.008, zc - 0.0025, zc - 0.002, MATS["led_strip"])
            aim = F.direction(0, -0.35, -1).normalized()
            x, y = F.xy((a + b) / 2, off)
            Lo = self._light(f"L3_{wall}", "AREA", (x, y, zc - 0.01), tuple(aim), ww["power_per_m"] * (b - a),
                             size=(b - a, 0.03), spread=100)
            # make the long side follow the wall
            Lo.rotation_euler = (Matrix.Rotation(F.a, 3, "Z") @ Matrix.Rotation(math.radians(20), 3, "X")
                                 ).to_euler()
        # soft ambient from the world
        w = bpy.data.worlds.new("World")
        bpy.context.scene.world = w
        nt = w.node_tree if w.node_tree else None
        if nt is None:
            w.use_nodes = True
            nt = w.node_tree
        bg = nt.nodes.get("Background") or nt.nodes.new("ShaderNodeBackground")
        bg.inputs["Color"].default_value = (0.9, 0.85, 0.78, 1)
        bg.inputs["Strength"].default_value = Lc["ambient_world"]
        out = nt.nodes.get("World Output") or nt.nodes.new("ShaderNodeOutputWorld")
        nt.links.new(bg.outputs[0], out.inputs[0])

    # -------------------------------------------------------------------- build
    def build(self):
        t0 = time.time()
        self.shell()
        self.ceiling()
        self.walls()
        self.logo_band()
        self.counter()
        self.pedestals()
        self.shopfront()
        self.exterior()
        self.lighting()
        n = len(bpy.data.objects)
        print(f"  built {n} objects in {time.time() - t0:.1f}s")


# ===================================================================== render
def setup_render(cfg, preview, samples=None, res=None):
    r = cfg["render"]
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    cy = sc.cycles
    if r.get("device", "CPU").upper() == "GPU":
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                prefs.compute_device_type = backend
                prefs.get_devices()
                if any(d.type == backend for d in prefs.devices):
                    for d in prefs.devices:
                        d.use = True
                    cy.device = "GPU"
                    print("  GPU backend:", backend)
                    break
            except TypeError:
                continue
    else:
        cy.device = "CPU"
    cy.samples = samples or (r["preview_samples"] if preview else r["samples"])
    cy.use_adaptive_sampling = True
    cy.use_denoising = bool(r.get("denoise", True))
    try:
        cy.denoiser = "OPENIMAGEDENOISE"
    except TypeError:
        pass
    cy.max_bounces = r["max_bounces"]
    cy.transmission_bounces = r["transmission_bounces"]
    cy.glossy_bounces = 6
    cy.diffuse_bounces = 4
    cy.transparent_max_bounces = 16
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.blur_glossy = 1.0
    cy.sample_clamp_indirect = 8.0
    res = res or (r["preview_resolution"] if preview else r["resolution"])
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.use_persistent_data = True
    sc.view_settings.view_transform = r.get("view_transform", "AgX")
    try:
        sc.view_settings.look = r.get("look", "None")
    except TypeError:
        pass
    sc.view_settings.exposure = r.get("exposure", 0.0)
    if r.get("white_balance_kelvin"):
        try:  # Blender 4.3+: neutralise the warm 3000 K lighting like a camera would
            sc.view_settings.use_white_balance = True
            sc.view_settings.white_balance_temperature = r["white_balance_kelvin"]
        except AttributeError:
            pass
    sc.render.image_settings.file_format = r.get("file_format", "PNG")


def make_cameras(cfg):
    cams = {}
    for name, c in cfg["cameras"].items():
        cd = bpy.data.cameras.new(name)
        cd.lens = c.get("lens", 24)
        cd.sensor_width = 36
        cd.clip_start = 0.05
        cd.clip_end = 200
        o = bpy.data.objects.new(name, cd)
        loc = Vector([M(v) for v in c["location"]])
        tgt = Vector([M(v) for v in c["target"]])
        o.location = loc
        o.rotation_euler = (tgt - loc).to_track_quat("-Z", "Y").to_euler()
        link(o, "cameras")
        cams[name] = (o, c)
    return cams


def render_views(cfg, cams, views, preview, outdir):
    sc = bpy.context.scene
    os.makedirs(outdir, exist_ok=True)
    base_exp = cfg["render"].get("exposure", 0.0)
    for name in views:
        if name not in cams:
            print(f"  ! unknown view {name}")
            continue
        o, c = cams[name]
        hidden = c.get("hide", []) or []
        for h in hidden:
            if h in COLL:
                COLL[h].hide_render = True
        sc.camera = o
        sc.view_settings.exposure = c.get("exposure", base_exp)
        bg = sc.world.node_tree.nodes.get("Background") if sc.world else None
        if bg:
            bg.inputs["Strength"].default_value = c.get("world_strength", cfg["lighting"]["ambient_world"])
        wb = c.get("white_balance_kelvin", cfg["render"].get("white_balance_kelvin"))
        if wb and hasattr(sc.view_settings, "white_balance_temperature"):
            sc.view_settings.white_balance_temperature = wb
        ext = ".png" if cfg["render"].get("file_format", "PNG") == "PNG" else ".jpg"
        sc.render.filepath = os.path.join(outdir, name + ("_preview" if preview else "") + ext)
        t0 = time.time()
        print(f"  rendering {name} ...", flush=True)
        bpy.ops.render.render(write_still=True)
        print(f"  -> {sc.render.filepath}  ({time.time() - t0:.0f}s)", flush=True)
        for h in hidden:
            if h in COLL:
                COLL[h].hide_render = False


# ======================================================================= main
def main():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else argv[1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.path.join(HERE, "config.yaml"))
    ap.add_argument("--views", default="all", help="comma list of camera names, or 'all'")
    ap.add_argument("--preview", action="store_true", help="low resolution / samples")
    ap.add_argument("--no-render", action="store_true")
    ap.add_argument("--samples", type=int)
    ap.add_argument("--res", help="e.g. 1600x900")
    ap.add_argument("--out", help="output folder (default from config)")
    ap.add_argument("--blend", help="path of the .blend to save")
    a = ap.parse_args(argv)

    cfg_path = os.path.abspath(a.config)
    cfg = load_config(cfg_path)
    cfg_dir = os.path.dirname(cfg_path)
    print(f"== {cfg['project']['name']}  [{cfg['project']['revision']}]")
    reset_scene()
    sc = bpy.context.scene
    sc.unit_settings.system = "METRIC"
    sc.unit_settings.length_unit = "MILLIMETERS"
    build_materials(cfg)
    assets = os.path.join(HERE, "assets")
    load_logo("horizontal", os.path.join(assets, "mansour_logo_horizontal.svg"))
    load_logo("stacked", os.path.join(assets, "mansour_logo_stacked.svg"))
    Builder(cfg).build()
    cams = make_cameras(cfg)
    res = tuple(int(v) for v in a.res.lower().split("x")) if a.res else None
    setup_render(cfg, a.preview, a.samples, res)
    sc.camera = next(iter(cams.values()))[0]
    outdir = a.out or os.path.join(cfg_dir, cfg["render"].get("output_dir", "renders"))
    if cfg["render"].get("save_blend", True) or a.blend:
        os.makedirs(outdir, exist_ok=True)
        blend = a.blend or os.path.join(outdir, "mansour_hail_branch5.blend")
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend), compress=True)
        print("  saved", blend)
    if not a.no_render and bpy.app.background:
        views = list(cams) if a.views == "all" else [v.strip() for v in a.views.split(",")]
        render_views(cfg, cams, views, a.preview, outdir)
    print("== done")


if __name__ == "__main__":
    main()
