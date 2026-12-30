"""Modeling helpers for the prop builders (Blender 5.3, data API + bmesh, no selection state).

Authoring space is Blender world: +X right, -Y = Three.js +Z (the prop's front), +Z up.
`T(x, y, z)` takes Three.js coordinates so a builder can use the engine's numbers directly.

Every helper returns an object with real (applied) geometry. `finish()` adds the bevel and
weighted normals that catch light; `merge_by_material()` then collapses the parts into one
mesh per material so an instanced prop costs few draw calls. Objects whose names the engine
looks up are passed as `keep` and stay separate, single-material, at the scene root.
"""
import math
import os

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

from . import common


def T(x, y, z):
    """Three.js point (x, y up, z front) -> Blender world vector."""
    return Vector((x, -z, y))


# ----------------------------------------------------------------------------- materials
def mat(name, color, rough=0.5, metal=0.0, emission=None, strength=0.0, alpha=1.0,
        transmission=0.0, ior=1.45, coat=0.0, sheen=0.0):
    """Principled material using only values the glTF exporter carries (no procedural nodes).

    `color` is linear RGB. `transmission` > 0 exports KHR_materials_transmission (glass)."""
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emission is not None and strength > 0:
        b.inputs["Emission Color"].default_value = (*emission, 1.0)
        b.inputs["Emission Strength"].default_value = strength
    if transmission > 0:
        b.inputs["Transmission Weight"].default_value = transmission
        b.inputs["IOR"].default_value = ior
    if coat > 0:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.08
    if sheen > 0 and "Sheen Weight" in b.inputs:
        b.inputs["Sheen Weight"].default_value = sheen
        b.inputs["Sheen Roughness"].default_value = 0.65
    if alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
        m.surface_render_method = "BLENDED"
    return m


def _load_pbr_tex(path, colorspace, max_size=256):
    if not path or not os.path.exists(path):
        return None
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    w, h = img.size
    if max(w, h) > max_size:
        k = max_size / max(w, h)
        img.scale(max(1, int(w * k)), max(1, int(h * k)))
    img.pack()
    return img


def pbr_mat(name, tex_folder, tint=None, rough=0.5, metal=0.0, coat=0.0, sheen=0.0,
            normal_strength=0.35, max_size=256, rough_bias=0.0):
    """Principled material backed by real scanned PBR maps in web/public/textures/<tex_folder>/.

    `tint` is linear RGB (e.g. from srgb(0xRRGGBB)). Automatically handles folders without
    albedo (like `fabric/`). Maps are downscaled and packed for compact WebP GLB embedding.
    """
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Metallic"].default_value = metal
    if coat > 0:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.08
    if sheen > 0 and "Sheen Weight" in b.inputs:
        b.inputs["Sheen Weight"].default_value = sheen
        b.inputs["Sheen Roughness"].default_value = 0.65

    tex_dir = os.path.join(common.ROOT, "web", "public", "textures", tex_folder)
    albedo_img = _load_pbr_tex(os.path.join(tex_dir, "albedo.jpg"), "sRGB", max_size)
    normal_img = _load_pbr_tex(os.path.join(tex_dir, "normal.jpg"), "Non-Color", max_size)
    rough_img = _load_pbr_tex(os.path.join(tex_dir, "roughness.jpg"), "Non-Color", max_size)

    if albedo_img:
        tex_a = nt.nodes.new("ShaderNodeTexImage")
        tex_a.image = albedo_img
        if tint is not None:
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            mix.inputs["B"].default_value = (*tint, 1.0)
            nt.links.new(tex_a.outputs["Color"], mix.inputs["A"])
            nt.links.new(mix.outputs["Result"], b.inputs["Base Color"])
        else:
            nt.links.new(tex_a.outputs["Color"], b.inputs["Base Color"])
    elif tint is not None:
        b.inputs["Base Color"].default_value = (*tint, 1.0)

    if rough_img:
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = rough_img
        # Scale map slightly around target roughness without complex shader nodes glTF drops
        mr = nt.nodes.new("ShaderNodeMapRange")
        lo = max(0.05, min(0.95, rough - 0.16 + rough_bias))
        hi = max(lo + 0.05, min(1.0, rough + 0.16 + rough_bias))
        mr.inputs["To Min"].default_value = lo
        mr.inputs["To Max"].default_value = hi
        nt.links.new(tex_r.outputs["Color"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], b.inputs["Roughness"])
    else:
        b.inputs["Roughness"].default_value = rough

    if normal_img and normal_strength > 0:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = normal_img
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], b.inputs["Normal"])

    return m


def srgb(hex_rgb):
    """0xRRGGBB (as written in the Three.js code) -> linear RGB tuple."""

    def lin(c):
        c /= 255.0
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (lin((hex_rgb >> 16) & 255), lin((hex_rgb >> 8) & 255), lin(hex_rgb & 255))


# ----------------------------------------------------------------------------- objects
def obj_from_bmesh(name, bm, material=None, smooth=True):
    me = bpy.data.meshes.new(name)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if material:
        me.materials.append(material)
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    return ob


def place(ob, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    """Bake a transform into the mesh data; the object stays at the origin (flat hierarchy)."""
    m = Matrix.Translation(Vector(loc)) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((*scale, 1.0))
    ob.data.transform(m)
    ob.data.update()
    return ob


def finish(ob, bevel=0.003, segments=2, angle=32.0, weighted=True, sharp=40.0):
    """Angle-limited bevel + weighted normals, applied. Use a real edge radius in meters."""
    if bevel > 0:
        mod = ob.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = segments
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(angle)
        mod.harden_normals = False
        mod.miter_outer = "MITER_ARC"
    ob.data.set_sharp_from_angle(angle=math.radians(sharp))
    if weighted:
        wn = ob.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
        wn.keep_sharp = True
        wn.weight = 60
    apply_modifiers(ob)
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def apply_modifiers(ob):
    if not ob.modifiers:
        return ob
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(deps), preserve_all_data_layers=True, depsgraph=deps)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    me.name = old.name
    bpy.data.meshes.remove(old)
    return ob


# ----------------------------------------------------------------------------- primitives
def box(name, size, loc, material, bevel=0.003, segments=2, rot=(0, 0, 0)):
    """Axis-aligned box of full `size` (x, y, z) centred at `loc` (Blender coords)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    ob = obj_from_bmesh(name, bm, material)
    place(ob, loc, rot)
    return finish(ob, bevel, segments) if bevel > 0 else ob


def cylinder(name, radius, depth, loc, material, axis="Z", verts=32, radius2=None, bevel=0.0015,
             segments=2, caps=True):
    """Cylinder or cone frustum (radius at -axis end, radius2 at +axis end)."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, segments=verts, radius1=radius,
                          radius2=radius if radius2 is None else radius2, depth=depth)
    ob = obj_from_bmesh(name, bm, material)
    rot = {"Z": (0, 0, 0), "X": (0, math.pi / 2, 0), "Y": (-math.pi / 2, 0, 0)}[axis]
    place(ob, loc, rot)
    return finish(ob, bevel, segments, angle=40.0) if bevel > 0 else finish(ob, 0)


def sphere(name, radius, loc, material, u=32, v=16, scale=(1, 1, 1)):
    """UV sphere with its poles on Z. Built as a lathe: bmesh.ops.create_uvsphere gives a
    different vertex order from run to run, which breaks byte-identical rebuilds."""
    profile = [(radius * math.sin(math.pi * i / v), -radius * math.cos(math.pi * i / v)) for i in range(v + 1)]
    profile[0] = (0.0, -radius)
    profile[-1] = (0.0, radius)
    ob = lathe(name, profile, material, segments=u, sharp=80.0)
    return place(ob, loc, scale=scale)


def lathe(name, profile, material, segments=48, loc=(0, 0, 0), axis="Z", sharp=35.0, facet=False):
    """Revolve a (radius, height) profile about the axis. Points at radius 0 close the ends.

    Corners sharper than `sharp` degrees stay crisp; give a profile small chamfer points
    where an edge should catch light. `facet=True` keeps flat faces (cut-gem look)."""
    bm = bmesh.new()
    rings = []
    for r, h in profile:
        if r <= 1e-7:
            rings.append([bm.verts.new((0.0, 0.0, h))])
        else:
            rings.append([bm.verts.new((r * math.cos(math.tau * i / segments), r * math.sin(math.tau * i / segments), h))
                          for i in range(segments)])
    for a, b in zip(rings, rings[1:]):
        if len(a) == 1 and len(b) == 1:
            continue
        for i in range(segments):
            j = (i + 1) % segments
            if len(a) == 1:
                bm.faces.new((a[0], b[i], b[j]))
            elif len(b) == 1:
                bm.faces.new((a[i], a[j], b[0]))
            else:
                bm.faces.new((a[i], a[j], b[j], b[i]))
    ob = obj_from_bmesh(name, bm, material, smooth=not facet)
    rot = {"Z": (0, 0, 0), "X": (0, math.pi / 2, 0), "Y": (-math.pi / 2, 0, 0)}[axis]
    place(ob, loc, rot)
    if facet:
        for p in ob.data.polygons:
            p.use_smooth = False
        return ob
    ob.data.set_sharp_from_angle(angle=math.radians(sharp))
    return ob


def prism(name, outline, depth, material, plane="XZ", loc=(0, 0, 0), bevel=0.002, segments=2, angle=32.0):
    """Extrude a closed 2D outline (counter-clockwise list of (a, b)) to a centred thickness.

    plane "XZ": outline in X (a) / Z (b), thickness along Y. "XY": thickness along Z. "YZ": along X."""
    bm = bmesh.new()
    half = depth * 0.5
    conv = {
        "XZ": lambda a, b, d: (a, d, b),
        "XY": lambda a, b, d: (a, b, d),
        "YZ": lambda a, b, d: (d, a, b),
    }[plane]
    front = [bm.verts.new(conv(a, b, -half)) for a, b in outline]
    back = [bm.verts.new(conv(a, b, half)) for a, b in outline]
    n = len(outline)
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((front[i], back[i], back[j], front[j]))
    # New faces have zero normals until updated; triangulate needs them to keep the
    # triangles inside a concave outline (U sections, stepped profiles).
    bm.normal_update()
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], ngon_method="BEAUTY")
    ob = obj_from_bmesh(name, bm, material)
    place(ob, loc)
    return finish(ob, bevel, segments, angle=angle)


def rounded_rect(w, h, r, steps=6):
    """Counter-clockwise outline of a w x h rectangle with corner radius r (centred)."""
    r = min(r, w * 0.5 - 1e-5, h * 0.5 - 1e-5)
    pts = []
    for cx, cy, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(steps + 1):
            a = math.radians(a0 + 90 * i / steps)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def tube(name, path, radius, material, resolution=8, ring=16, cyclic=False, caps=True, radii=None):
    """Round tube swept along 3D points (smooth NURBS-like poly path via a bezier curve)."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = radius
    cu.bevel_resolution = max(1, ring // 4 - 1)
    cu.resolution_u = resolution
    cu.use_fill_caps = caps
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(len(path) - 1)
    for i, (bp, p) in enumerate(zip(sp.bezier_points, path)):
        bp.co = p
        bp.handle_left_type = bp.handle_right_type = "AUTO"
        if radii:
            bp.radius = radii[i] / radius
    sp.use_cyclic_u = cyclic
    tmp = bpy.data.objects.new(name + "_curve", cu)
    bpy.context.scene.collection.objects.link(tmp)
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(deps), depsgraph=deps)
    bpy.data.objects.remove(tmp, do_unlink=True)
    bpy.data.curves.remove(cu)
    me.name = name
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    me.materials.append(material)
    for p in me.polygons:
        p.use_smooth = True
    return ob


def subdivide_smooth(ob, levels=1):
    """Catmull-Clark subdivision, applied (for cushions and other soft forms)."""
    mod = ob.modifiers.new("Subsurf", "SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    apply_modifiers(ob)
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def deform(ob, fn):
    """Move every vertex with fn(Vector) -> Vector (sculpt-style shaping in code)."""
    for v in ob.data.vertices:
        v.co = fn(v.co.copy())
    ob.data.update()
    return ob


def boolean_cut(ob, cutter, delete_cutter=True):
    """Subtract `cutter` from `ob` (exact solver). Bevel after cutting, not before."""
    mod = ob.modifiers.new("Cut", "BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.solver = "EXACT"
    mod.object = cutter
    apply_modifiers(ob)
    if delete_cutter:
        me = cutter.data
        bpy.data.objects.remove(cutter, do_unlink=True)
        bpy.data.meshes.remove(me)
    return ob


def copy(ob, name, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    """Duplicate with new mesh data moved by a transform."""
    me = ob.data.copy()
    me.name = name
    dup = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(dup)
    return place(dup, loc, rot, scale)


def mirror_x(ob, name):
    dup = copy(ob, name, scale=(-1, 1, 1))
    bm = bmesh.new()
    bm.from_mesh(dup.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(dup.data)
    bm.free()
    return dup


def join(objs, name):
    """Join objects into one mesh (material slots are merged by material)."""
    objs = [o for o in objs if o is not None]
    target = objs[0]
    if len(objs) > 1:
        with bpy.context.temp_override(active_object=target, object=target, selected_editable_objects=objs,
                                       selected_objects=objs):
            bpy.ops.object.join()
    target.name = name
    target.data.name = name
    return target


def uv_box(ob, scale=1.0, rotate=False):
    """Box-projected UVs at `scale` UV units per meter (for engine-applied tiling textures).

    `rotate=True` swaps U and V so wood grain runs along the other axis."""
    me = ob.data
    uv = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    for poly in me.polygons:
        n = poly.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        ia, ib = [(1, 2), (0, 2), (0, 1)][ax]
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            a, b = co[ia] * scale, co[ib] * scale
            uv.data[li].uv = (b, a) if rotate else (a, b)
    return ob


def uv_planar_01(ob, axis_u, axis_v):
    """UVs spanning exactly 0..1 over the object's extent along two world axes (0=X, 1=Y, 2=Z).

    A negative axis index (use -1 for -X written as ~0, i.e. pass (0, True)) is not supported;
    pass tuples (axis, flip) instead: uv_planar_01(ob, (0, False), (2, False))."""
    me = ob.data
    uv = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    (au, fu), (av, fv) = axis_u, axis_v
    us = [v.co[au] for v in me.vertices]
    vs = [v.co[av] for v in me.vertices]
    u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
    for loop in me.loops:
        co = me.vertices[loop.vertex_index].co
        u = (co[au] - u0) / (u1 - u0)
        v = (co[av] - v0) / (v1 - v0)
        uv.data[loop.index].uv = (1.0 - u if fu else u, 1.0 - v if fv else v)
    return ob


# ----------------------------------------------------------------------------- scene / export
def merge_by_material(prefix, keep=()):
    """Join every mesh object into one per material, except names starting with a `keep` prefix.

    Kept objects stay separate at the root (the engine finds them by name). Returns the
    resulting object list."""
    groups = {}
    kept = []
    for ob in [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]:
        if any(ob.name.startswith(k) for k in keep):
            kept.append(ob)
            continue
        key = ob.data.materials[0].name if ob.data.materials else "None"
        groups.setdefault(key, []).append(ob)
    merged = [join(objs, f"{prefix}_{key}") for key, objs in sorted(groups.items())]
    return merged + kept


def bounds_three():
    """Scene bounds in Three.js space as ((minx, miny, minz), (maxx, maxy, maxz))."""
    pts = [o.matrix_world @ v.co for o in bpy.context.scene.objects if o.type == "MESH" for v in o.data.vertices]
    xs, ys, zs = [p.x for p in pts], [p.z for p in pts], [-p.y for p in pts]
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))


def report(filename):
    tris = 0
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            tris += len(o.data.loop_triangles)
    lo, hi = bounds_three()
    names = sorted(o.name for o in bpy.context.scene.objects if o.type == "MESH")
    print(f"[prop] {filename}: {len(names)} meshes, {tris} tris, "
          f"min=({lo[0]:.3f}, {lo[1]:.3f}, {lo[2]:.3f}) max=({hi[0]:.3f}, {hi[1]:.3f}, {hi[2]:.3f})")
    print(f"[prop]   nodes: {', '.join(names)}")


def export(filename):
    """Validate the flat single-material layout, print the report, write the Draco GLB."""
    for o in bpy.context.scene.objects:
        if o.type != "MESH":
            raise RuntimeError(f"{filename}: non-mesh object {o.name!r} left in the scene")
        if o.parent is not None or o.matrix_world != Matrix.Identity(4):
            raise RuntimeError(f"{filename}: {o.name!r} must sit at the root with an identity transform")
        if len(o.data.materials) != 1:
            raise RuntimeError(f"{filename}: {o.name!r} needs exactly one material (has {len(o.data.materials)})")
        if not o.data.uv_layers:
            # Ensure PBR texture maps project cleanly on every prop without touching authored UVs (e.g. CRT_Screen)
            uv_box(o, 1.5)
    report(filename)
    return common.export_prop_glb(filename)
