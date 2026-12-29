"""Print node names, world bounds, origins, materials and rig facts for GLB files.

Usage: blender -b --factory-startup --python-exit-code 1 -P scripts/blender/inspect_glb.py -- a.glb [b.glb ...]
Bounds are reported in glTF space (+Y up, -Z = Blender +Y) so they match Three.js directly.
"""
import sys

import bpy
from mathutils import Vector


def gltf(v):
    """Blender (x, y, z) -> glTF/Three.js (x, z, -y)."""
    return (round(v.x, 4), round(v.z, 4), round(-v.y, 4))


def inspect(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    print(f"\n=== {path}")
    gmin = Vector((1e9,) * 3)
    gmax = Vector((-1e9,) * 3)
    for ob in sorted(bpy.data.objects, key=lambda o: o.name):
        line = f"  [{ob.type}] {ob.name!r} parent={ob.parent.name if ob.parent else None}"
        if ob.type == "MESH":
            ev = ob.evaluated_get(deps)
            me = ev.to_mesh()
            me.calc_loop_triangles()
            pts = [ob.matrix_world @ v.co for v in me.vertices]
            lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
            hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
            for i in range(3):
                gmin[i] = min(gmin[i], lo[i])
                gmax[i] = max(gmax[i], hi[i])
            a, b = gltf(lo), gltf(hi)
            mn = tuple(min(a[i], b[i]) for i in range(3))
            mx = tuple(max(a[i], b[i]) for i in range(3))
            mats = [s.material.name if s.material else None for s in ob.material_slots]
            line += f" v={len(me.vertices)} t={len(me.loop_triangles)} origin={gltf(ob.matrix_world.translation)} min={mn} max={mx} mats={mats}"
            if ob.vertex_groups:
                mx_inf = max((len([g for g in v.groups if g.weight > 0]) for v in ob.data.vertices), default=0)
                line += f" vgroups={len(ob.vertex_groups)} maxInfluences={mx_inf} shapekeys={bool(ob.data.shape_keys)}"
            ev.to_mesh_clear()
        elif ob.type == "ARMATURE":
            line += f" bones={len(ob.data.bones)} loc={gltf(ob.matrix_world.translation)} rot={tuple(round(a, 3) for a in ob.matrix_world.to_euler())} scale={tuple(round(s, 4) for s in ob.matrix_world.to_scale())}"
        else:
            line += f" loc={gltf(ob.matrix_world.translation)}"
        print(line)
    a, b = gltf(gmin), gltf(gmax)
    print("  TOTAL glTF min", tuple(min(a[i], b[i]) for i in range(3)), "max", tuple(max(a[i], b[i]) for i in range(3)))
    for m in bpy.data.materials:
        bsdf = m.node_tree.nodes.get("Principled BSDF") if m.node_tree else None
        if bsdf:
            tex = [n.image.name for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image]
            print(f"  mat {m.name!r} base={tuple(round(c, 3) for c in bsdf.inputs['Base Color'].default_value)} rough={bsdf.inputs['Roughness'].default_value:.2f} metal={bsdf.inputs['Metallic'].default_value:.2f} tex={tex}")
    print("  actions:", [(a.name, tuple(a.frame_range)) for a in bpy.data.actions])
    for arm in [o for o in bpy.data.objects if o.type == "ARMATURE"]:
        print("  BONES (name parent head_gltf length):")
        for bn in arm.data.bones:
            h = arm.matrix_world @ bn.head_local
            print(f"    {bn.name!r} <- {bn.parent.name if bn.parent else None} head={gltf(h)} len={bn.length:.3f}")


for p in sys.argv[sys.argv.index("--") + 1:]:
    inspect(p)
