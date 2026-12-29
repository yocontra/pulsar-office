"""Render inspection sheets of GLB files (EEVEE, orthographic, fixed light and camera).

    blender -b --factory-startup --python-exit-code 1 -P scripts/blender/render_preview.py -- \
        --out tmp-captures/blender/chair.png --views three,front,side,top \
        --glb web/public/models/office-chair.glb [--glb other.glb@x,y,z,yawDeg ...] \
        [--anim SeatedTyping --frames 0,30,60] [--center x,y,z] [--scale 1.6] [--gray] [--tile 512]

Positions are in Three.js space (x, y up, z). With --anim, one row is rendered per frame.
"""
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Euler, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import common  # noqa: E402

VIEWS = {
    "front": Vector((0.0, -1.0, 0.12)),
    "back": Vector((0.0, 1.0, 0.12)),
    "side": Vector((1.0, 0.0, 0.08)),
    "right": Vector((-1.0, 0.0, 0.08)),
    "top": Vector((0.0, -0.001, 1.0)),
    "three": Vector((0.72, -1.0, 0.55)),
    "three_back": Vector((-0.8, 1.0, 0.6)),
    "low": Vector((0.6, -1.0, 0.05)),
}


def multi(flag):
    args = common.script_args()
    return [args[i + 1] for i, a in enumerate(args) if a == flag]


def three_to_blender(x, y, z):
    return Vector((x, -z, y))


def import_glb(spec):
    path, _, xf = spec.partition("@")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(common.ROOT, path) if not os.path.isabs(path) else path)
    new = []
    for o in [o for o in bpy.data.objects if o not in before]:
        # The glTF importer adds an icosphere as a bone display shape; it is not part of the asset.
        if o.type == "MESH" and o.name.startswith("Icosphere"):
            bpy.data.objects.remove(o, do_unlink=True)
        else:
            new.append(o)
    if xf:
        x, y, z, yaw_deg = (list(map(float, xf.split(","))) + [0.0])[:4]
        root = bpy.data.objects.new("XF", None)
        bpy.context.scene.collection.objects.link(root)
        root.location = three_to_blender(x, y, z)
        root.rotation_euler = Euler((0, 0, math.radians(yaw_deg)))
        for o in new:
            if o.parent is None:
                o.parent = root
    return new


def main():
    scene = common.reset_scene()
    tile = int(common.arg_value("--tile", "512"))
    out = common.arg_value("--out", os.path.join(common.PREVIEW_DIR, "preview.png"))
    if not os.path.isabs(out):
        out = os.path.join(common.ROOT, out)
    views = common.arg_value("--views", "three,front,side,top").split(",")
    objs = []
    for spec in multi("--glb"):
        objs += import_glb(spec)
    if "--gray" in common.script_args():
        gray = bpy.data.materials.new("Gray")
        gray.use_nodes = True
        gray.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.6, 0.6, 0.6, 1)
        gray.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.55
        for o in objs:
            if o.type == "MESH":
                for s in o.material_slots:
                    s.material = gray

    anim = common.arg_value("--anim")
    frames = [int(f) for f in common.arg_value("--frames", "0").split(",")]
    if anim:
        arm = next(o for o in objs if o.type == "ARMATURE")
        act = next(a for a in bpy.data.actions if a.name.split(".")[0] == anim or a.name.startswith(anim))
        for tr in arm.animation_data.nla_tracks:
            tr.mute = True
        arm.animation_data.action = act
        if act.slots:
            arm.animation_data.action_slot = act.slots[0]

    world = bpy.data.worlds.new("W")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.62, 0.66, 0.68, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.7
    scene.world = world
    for name, rot, power in (("Key", (50, 0, 35), 3.2), ("Fill", (62, 0, -120), 1.1), ("Rim", (60, 0, 170), 1.4)):
        light = bpy.data.lights.new(name, "SUN")
        light.energy = power
        light.angle = math.radians(8)
        lo = bpy.data.objects.new(name, light)
        lo.rotation_euler = Euler(tuple(math.radians(a) for a in rot))
        scene.collection.objects.link(lo)
    floor_mat = bpy.data.materials.new("Floor")
    floor_mat.use_nodes = True
    floor_mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.32, 0.36, 0.36, 1)
    floor_mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    if "--no-floor" not in common.script_args():
        bpy.ops.mesh.primitive_plane_add(size=30, location=(0, 0, -0.0005))
        bpy.context.active_object.data.materials.append(floor_mat)

    bpy.context.view_layer.update()
    center_arg = common.arg_value("--center")
    if center_arg:
        center = three_to_blender(*map(float, center_arg.split(",")))
    else:
        pts = [o.matrix_world @ Vector(c) for o in objs if o.type == "MESH" for c in o.bound_box]
        lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
        hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
        center = (lo + hi) * 0.5
        size = (hi - lo).length
    scale = float(common.arg_value("--scale", "0")) or size * 1.02

    cam_data = bpy.data.cameras.new("Cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = scale
    cam_data.clip_start = 0.01
    cam_data.clip_end = 100
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 24
    scene.render.resolution_x = tile
    scene.render.resolution_y = tile
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"

    rows = []
    tmp = os.path.join(os.path.dirname(out), f"_tile-{os.getpid()}.png")  # unique: several renders may run at once
    os.makedirs(os.path.dirname(out), exist_ok=True)
    for frame in frames:
        scene.frame_set(frame)
        row = []
        for v in views:
            d = VIEWS[v].normalized()
            cam.location = center + d * 12.0
            cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = tmp
            bpy.ops.render.render(write_still=True)
            img = bpy.data.images.load(tmp)
            px = np.array(img.pixels[:], dtype=np.float32).reshape(tile, tile, 4)
            bpy.data.images.remove(img)
            row.append(px)
        rows.append(np.concatenate(row, axis=1))
    sheet = np.concatenate(rows[::-1], axis=0)  # image rows are bottom-up
    h, w, _ = sheet.shape
    res = bpy.data.images.new("Sheet", w, h, alpha=True)
    res.pixels = sheet.ravel()
    res.filepath_raw = out
    res.file_format = "PNG"
    res.save()
    os.remove(tmp)
    print(f"[preview] {out} ({w}x{h})")


main()
