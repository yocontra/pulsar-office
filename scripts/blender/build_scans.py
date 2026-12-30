"""Turn the Poly Haven models (CC0) into small GLBs for the game.

    python3 -I assets-src/scripts/fetch_scans.py
    blender --background --factory-startup --python-exit-code 1 --python scripts/blender/build_scans.py [-- raw_dir]
"""
import os, sys
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT = os.path.join(ROOT, "web", "public", "models")
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
RAW = ARGS[0] if ARGS else os.path.join(ROOT, "assets-src", "raw", "scans")


def load(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(RAW, name, f"{name}_1k.gltf"))
    return {o.name: o for o in bpy.data.objects if o.type == "MESH"}


def only(o):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o


def reduce(o, ratio):
    only(o)
    m = o.modifiers.new("d", "DECIMATE")
    m.ratio = ratio
    bpy.ops.object.modifier_apply(modifier="d")


def join(objects, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = o.data.name = name
    return o


def bounds(o):
    c = [o.matrix_world @ Vector(v) for v in o.bound_box]
    return [min(v[i] for v in c) for i in range(3)], [max(v[i] for v in c) for i in range(3)]


def move(o, x, y, z):
    o.matrix_world = Matrix.Translation((x, y, z)) @ o.matrix_world


def cut_out(diffuse, mask_file, rounds=24):
    """Put the leaf mask in the alpha of the colour map, and grow the leaf colour past the edge.

    Without the grown colour, mipmaps mix the black background into a dark rim.
    """
    import numpy as np
    img = bpy.data.images[diffuse]
    mask = bpy.data.images.load(mask_file)
    mask.colorspace_settings.name = "Non-Color"
    w, h = img.size
    px, al = (np.empty(w * h * 4, np.float32) for _ in range(2))
    img.pixels.foreach_get(px)
    mask.pixels.foreach_get(al)
    px = px.reshape(h, w, 4)
    px[..., 3] = al.reshape(h, w, 4)[..., 0]
    # Two texels inside the mask are clean leaf.
    known = px[..., 3] > 0.9
    for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
        known &= np.roll(known, step, axis)
    print("MASK", round(float(known.mean()), 3))
    for _ in range(rounds):
        total = np.zeros((h, w, 3), np.float32)
        count = np.zeros((h, w), np.float32)
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            near = np.roll(known, step, axis)
            total += np.roll(px[..., :3], step, axis) * near[..., None]
            count += near
        grow = ~known & (count > 0)
        px[grow, :3] = total[grow] / count[grow][:, None]
        known |= grow
    px[~known, :3] = px[known, :3].mean(0)
    # WebP drops the colour of fully clear texels.
    px[..., 3] = np.maximum(px[..., 3], 2 / 255)
    out = bpy.data.images.new("leaves_cut", w, h, alpha=True)
    out.alpha_mode = "CHANNEL_PACKED"
    out.pixels.foreach_set(px.ravel())
    out.pack()
    bpy.data.images.remove(mask)
    for m in bpy.data.materials:
        for n in m.node_tree.nodes if m.node_tree else []:
            if n.type == "TEX_IMAGE" and n.image == img:
                n.image = out
                shader = next(q for q in m.node_tree.nodes if q.type == "BSDF_PRINCIPLED")
                # Rounded alpha is what the exporter reads as a MASK material.
                step = m.node_tree.nodes.new("ShaderNodeMath")
                step.operation = "GREATER_THAN"
                step.inputs[1].default_value = 0.5
                m.node_tree.links.new(n.outputs["Alpha"], step.inputs[0])
                m.node_tree.links.new(step.outputs[0], shader.inputs["Alpha"])


def export(filename, small=("_arm", "_rough", "_metal", "_ao")):
    for img in bpy.data.images:
        if img.size[0] > 512 and any(s in img.name.lower() for s in small):
            img.scale(512, 512)
    path = os.path.join(OUT, filename)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_yup=True, export_apply=True, export_animations=False,
        export_image_format="WEBP", export_image_quality=84, export_tangents=False, export_extras=False,
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
        export_draco_position_quantization=14, export_draco_normal_quantization=10, export_draco_texcoord_quantization=12,
    )
    tris = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects if o.type == "MESH"}
    print("SCAN", filename, os.path.getsize(path) // 1024, "KB", sum(tris.values()), "triangles", tris)


# Philodendron. The soil has 54k triangles that nobody sees below the leaves.
p = load("potted_plant_02")
reduce(p["potted_plant_02_dirt"], 0.018)
reduce(p["potted_plant_02_pot"], 0.42)
reduce(p["potted_plant_02_leaves"], 0.78)
join([p["potted_plant_02_pot"], p["potted_plant_02_dirt"]], "plant_pot")
p["potted_plant_02_leaves"].name = "plant_leaves"
textures = os.path.join(RAW, "potted_plant_02", "textures")
cut_out("potted_plant_02_leaves_diff", os.path.join(textures, next(f for f in sorted(os.listdir(textures)) if "alpha" in f.lower())))
export("scan-plant.glb")

# Coffee brewer, glass pots and tins from the top of the cart. The cart, the lead and the mugs stay out:
# our mugs are physics props.
p = load("CoffeeCart_01")
TOP = 1.0555
for n in ("CoffeeCart_01_cart", "CoffeeCart_01_mugs"):
    bpy.data.objects.remove(p[n])
only(p["CoffeeCart_01_props"])
bpy.ops.mesh.separate(type="LOOSE")
keep = []
for o in [o for o in bpy.data.objects if o.type == "MESH"]:
    lo, hi = bounds(o)
    if lo[2] > TOP - 0.012:
        keep.append(o)
    else:
        bpy.data.objects.remove(o)
o = join(keep, "coffee_brewer")
move(o, 0, 0, -TOP)
print("BOUNDS", bounds(o))
export("scan-coffee.glb")

p = load("mid_century_lounge_chair")
p["mid_century_lounge_chair"].name = "lounge_chair"
export("scan-lounge-chair.glb")
