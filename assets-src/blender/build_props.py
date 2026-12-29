import math
import os
import bpy
import bmesh
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "web", "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, color, roughness=0.5, metallic=0.0, coat=0.0, alpha=1.0, transmission=0.0, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    if "Transmission Weight" in bsdf.inputs and transmission > 0:
        bsdf.inputs["Transmission Weight"].default_value = transmission
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def bevel_obj(obj, width=0.006, segments=3):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(32)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    for p in obj.data.polygons:
        p.use_smooth = True


def add_box(name, size, loc, mat, rot=(0, 0, 0), bevel=0.006, segments=2):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        bevel_obj(obj, bevel, segments)
    obj.data.materials.append(mat)
    return obj


def add_cyl(name, radius, depth, loc, mat, rot=(0, 0, 0), verts=32, bevel=0.002):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    if bevel > 0:
        bevel_obj(obj, bevel, 2)
    else:
        for p in obj.data.polygons:
            p.use_smooth = True
    obj.data.materials.append(mat)
    return obj


def export_glb(filename):
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
    )
    print(f"Exported {path} ({os.path.getsize(path) / 1024:.1f} KB)")


def build_dasher_terminal():
    """Data General Dasher D2 / Severance MDR Terminal (front faces +Y in Blender -> -Z in glTF)."""
    clear_scene()
    # Front faces -Y in Blender so when exported to glTF (+Y up), front faces +Z (towards sitter!)
    cream_abs = make_mat("CreamABS", (0.76, 0.74, 0.67), roughness=0.42, coat=0.12)
    slate_bezel = make_mat("SlateBezel", (0.10, 0.12, 0.14), roughness=0.38, coat=0.18)
    blue_shell = make_mat("DasherBlue", (0.09, 0.25, 0.42), roughness=0.36, coat=0.25)
    key_ivory = make_mat("KeyIvory", (0.82, 0.80, 0.73), roughness=0.48)
    key_blue = make_mat("KeyBlue", (0.13, 0.36, 0.56), roughness=0.44)
    key_accent = make_mat("KeyAccent", (0.11, 0.24, 0.36), roughness=0.42)
    chrome = make_mat("Chrome", (0.82, 0.84, 0.86), roughness=0.14, metallic=1.0)
    dark_rubber = make_mat("DarkRubber", (0.06, 0.06, 0.07), roughness=0.88)
    trackball = make_mat("Trackball", (0.90, 0.90, 0.86), roughness=0.12, coat=0.7)
    crt_mat = make_mat("CRT_Screen_Mat", (0.02, 0.08, 0.06), roughness=0.06, coat=0.85, emission=(0.15, 0.75, 0.58), emission_strength=0.6)
    drop_mat = make_mat("LumonBadge", (0.08, 0.45, 0.82), roughness=0.15, metallic=0.25, coat=0.8)

    # Low sculpted console base/plinth (rests at z = 0)
    add_box("BasePlinth", (0.52, 0.42, 0.045), (0, 0.02, 0.0225), blue_shell, bevel=0.008, segments=3)
    # Rubber feet
    for sx in (-0.21, 0.21):
        for sy in (-0.14, 0.18):
            add_cyl(f"Foot_{sx}_{sy}", 0.018, 0.01, (sx, sy, 0.005), dark_rubber, verts=16, bevel=0.001)

    # Main CRT upper boxy retro-curved chassis
    add_box("MonitorBody", (0.50, 0.36, 0.34), (0, 0.07, 0.22), cream_abs, bevel=0.022, segments=4)
    # Iconic rear tapered vent bulge
    add_box("MonitorRear", (0.40, 0.16, 0.24), (0, 0.27, 0.22), blue_shell, bevel=0.025, segments=3)
    # Cooling fins on rear
    for i in range(7):
        z = 0.15 + i * 0.024
        add_box(f"VentFin_{i}", (0.34, 0.02, 0.008), (0, 0.35, z), slate_bezel, bevel=0.001, segments=1)

    # Top overhang hood / visor lip
    add_box("MonitorHood", (0.49, 0.09, 0.032), (0, -0.11, 0.375), cream_abs, bevel=0.009, segments=3)
    # Side accent trim strips (Dasher classic blue wrap)
    for sx in (-0.252, 0.252):
        add_box(f"SideStripe_{sx}", (0.012, 0.32, 0.045), (sx, 0.07, 0.11), blue_shell, bevel=0.003, segments=2)

    # Deep recessed dark bezel framing the CRT
    add_box("BezelTop", (0.47, 0.05, 0.045), (0, -0.105, 0.345), slate_bezel, bevel=0.008, segments=2)
    add_box("BezelBot", (0.47, 0.05, 0.045), (0, -0.105, 0.112), slate_bezel, bevel=0.008, segments=2)
    add_box("BezelLeft", (0.05, 0.05, 0.24), (-0.21, -0.105, 0.228), slate_bezel, bevel=0.008, segments=2)
    add_box("BezelRight", (0.05, 0.05, 0.24), (0.21, -0.105, 0.228), slate_bezel, bevel=0.008, segments=2)

    # Dedicated slightly curved CRT_Screen plane with exact [0,1] UVs facing -Y (glTF +Z)
    bm = bmesh.new()
    nx, nz = 12, 10
    w, h = 0.36, 0.22
    verts = []
    for iz in range(nz + 1):
        v = iz / nz
        z = 0.125 + v * h
        row = []
        for ix in range(nx + 1):
            u = ix / nx
            x = -w * 0.5 + u * w
            # Gentle spherical CRT bulge outward toward viewer (-Y)
            dx = (u - 0.5) * 2.0
            dy = (v - 0.5) * 2.0
            bulge = 0.022 * max(0.0, 1.0 - 0.45 * (dx * dx + dy * dy))
            y = -0.095 - bulge
            row.append(bm.verts.new((x, y, z)))
        verts.append(row)
    uv_layer = bm.loops.layers.uv.new("UVMap")
    for iz in range(nz):
        for ix in range(nx):
            # Winding so normal faces -Y (towards viewer in front of desk)
            f = bm.faces.new((
                verts[iz][ix],
                verts[iz][ix + 1],
                verts[iz + 1][ix + 1],
                verts[iz + 1][ix],
            ))
            f.smooth = True
            uvs = [
                (ix / nx, iz / nz),
                ((ix + 1) / nx, iz / nz),
                ((ix + 1) / nx, (iz + 1) / nz),
                (ix / nx, (iz + 1) / nz),
            ]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv
    mesh = bpy.data.meshes.new("CRT_Screen")
    bm.to_mesh(mesh)
    bm.free()
    crt_obj = bpy.data.objects.new("CRT_Screen", mesh)
    bpy.context.collection.objects.link(crt_obj)
    crt_obj.data.materials.append(crt_mat)

    # Small Lumon water-drop badge + power LED on front lower bezel
    add_cyl("PowerLED", 0.005, 0.01, (0.19, -0.13, 0.112), make_mat("PowerGreen", (0.2, 1.0, 0.65), emission=(0.2, 1.0, 0.65), emission_strength=2.5), rot=(math.pi / 2, 0, 0), verts=12, bevel=0)
    add_box("LumonBadge", (0.045, 0.008, 0.018), (0.0, -0.132, 0.112), drop_mat, bevel=0.003, segments=2)

    # Angled integrated keyboard deck (classic Dasher D2 wedge)
    add_box("KeyboardBase", (0.52, 0.24, 0.052), (0, -0.23, 0.032), blue_shell, rot=(math.radians(8), 0, 0), bevel=0.009, segments=3)
    add_box("KeyboardWell", (0.49, 0.19, 0.022), (0, -0.228, 0.052), cream_abs, rot=(math.radians(8), 0, 0), bevel=0.005, segments=2)

    # Sculpted SA/MT3 keycaps (no Escape key — just like Severance!)
    tilt = math.radians(8)
    for row in range(4):
        y_off = -0.165 - row * 0.036
        z_off = 0.072 - row * 0.005
        cols = 11 if row < 3 else 1
        for col in range(cols):
            if row == 3:
                # Spacebar
                add_box("Key_Space", (0.18, 0.024, 0.016), (-0.06, y_off, z_off), key_ivory, rot=(tilt, 0, 0), bevel=0.003, segments=1)
                break
            x_off = -0.21 + col * 0.031
            # Leftmost keycap slightly blue, others classic cerulean/ivory
            kmat = key_blue if (col == 0 or col == 10 or row == 0) else key_ivory
            if row == 0 and col == 0:
                continue  # No Escape key on the severed floor!
            add_box(f"Key_{row}_{col}", (0.024, 0.024, 0.018), (x_off, y_off, z_off), kmat, rot=(tilt, 0, 0), bevel=0.003, segments=1)

    # Right-side recessed Severance trackball housing + gleaming white sphere
    add_cyl("TrackballRing", 0.044, 0.016, (0.185, -0.228, 0.062), slate_bezel, rot=(tilt, 0, 0), verts=28, bevel=0.002)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=28, ring_count=18, radius=0.028, location=(0.185, -0.228, 0.074))
    tb = bpy.context.active_object
    tb.name = "Trackball"
    for p in tb.data.polygons:
        p.use_smooth = True
    tb.data.materials.append(trackball)

    export_glb("dasher-terminal.glb")


def build_diamond_desk():
    """Iconic symmetrical 4-seat Lumon MDR diamond desk pod (top at z = 0.74 m)."""
    clear_scene()
    cream_top = make_mat("DeskCream", (0.83, 0.82, 0.77), roughness=0.40, coat=0.14)
    walnut = make_mat("WalnutEdge", (0.28, 0.16, 0.09), roughness=0.46, coat=0.22)
    divider_mat = make_mat("DividerSage", (0.58, 0.65, 0.61), roughness=0.78)
    divider_cap = make_mat("DividerCap", (0.78, 0.78, 0.75), roughness=0.42)
    steel = make_mat("BrushedSteel", (0.64, 0.66, 0.68), roughness=0.28, metallic=0.92)
    dark_steel = make_mat("DarkSteel", (0.18, 0.20, 0.22), roughness=0.36, metallic=0.85)
    brass = make_mat("BrassTrim", (0.72, 0.58, 0.30), roughness=0.24, metallic=0.95)

    # 4 tabletop quadrants arranged around center (each seat faces inward toward origin)
    desk_h = 0.74
    thick = 0.042
    # Main octagonal/diamond unified table slab (rotated 45 deg feel? Or crisp cruciform cluster 2.8m x 2.8m)
    add_box("TableSlab", (2.68, 2.68, thick), (0, 0, desk_h - thick * 0.5), cream_top, bevel=0.008, segments=3)
    # Walnut chamfered perimeter edge band
    for rot_z in (0, math.pi / 2, math.pi, 3 * math.pi / 2):
        ox = math.sin(rot_z) * 1.35
        oy = -math.cos(rot_z) * 1.35
        sx = 2.72 if abs(math.cos(rot_z)) > 0.5 else 0.032
        sy = 0.032 if abs(math.cos(rot_z)) > 0.5 else 2.72
        add_box(f"EdgeWalnut_{int(math.degrees(rot_z))}", (sx, sy, thick + 0.012), (ox, oy, desk_h - thick * 0.5), walnut, bevel=0.005, segments=2)

    # Central brushed-steel pedestal + 4 angled structural legs (all touching z = 0!)
    add_cyl("CenterPedestal", 0.26, desk_h - thick, (0, 0, (desk_h - thick) * 0.5), dark_steel, verts=32, bevel=0.006)
    add_cyl("PedestalFlange", 0.42, 0.035, (0, 0, 0.0175), steel, verts=32, bevel=0.004)
    for ang_deg in (45, 135, 225, 315):
        a = math.radians(ang_deg)
        lx, ly = math.cos(a) * 1.18, math.sin(a) * 1.18
        add_cyl(f"Leg_{ang_deg}", 0.034, desk_h - thick, (lx, ly, (desk_h - thick) * 0.5), steel, verts=20, bevel=0.003)
        add_cyl(f"LegFoot_{ang_deg}", 0.056, 0.018, (lx, ly, 0.009), dark_steel, verts=20, bevel=0.002)

    # Cruciform low privacy dividers (0.42 m above desktop, iconic Lumon height)
    div_h = 0.42
    div_z = desk_h + div_h * 0.5
    add_box("DividerX", (2.64, 0.048, div_h), (0, 0, div_z), divider_mat, bevel=0.006, segments=2)
    add_box("DividerY", (0.048, 2.64, div_h), (0, 0, div_z), divider_mat, bevel=0.006, segments=2)
    # Brushed aluminum/cream top caps on dividers
    add_box("DividerCapX", (2.66, 0.062, 0.022), (0, 0, desk_h + div_h + 0.011), divider_cap, bevel=0.004, segments=2)
    add_box("DividerCapY", (0.062, 2.66, 0.022), (0, 0, desk_h + div_h + 0.011), divider_cap, bevel=0.004, segments=2)

    # Central brass pneumatic cable hub rising to accept ceiling tube drop
    add_cyl("CenterHub", 0.14, 0.48, (0, 0, desk_h + 0.24), steel, verts=28, bevel=0.006)
    add_cyl("CenterBrassCollar", 0.155, 0.04, (0, 0, desk_h + 0.48), brass, verts=28, bevel=0.004)
    add_cyl("DropReceiver", 0.095, 0.10, (0, 0, desk_h + 0.54), dark_steel, verts=28, bevel=0.003)

    # Corner modesty drawer pedestals (walnut fronts, brass recessed pulls)
    for ang_deg in (45, 135, 225, 315):
        a = math.radians(ang_deg)
        dx, dy = math.cos(a) * 0.72, math.sin(a) * 0.72
        add_box(f"DrawerUnit_{ang_deg}", (0.34, 0.42, 0.34), (dx, dy, desk_h - thick - 0.175), walnut, bevel=0.005, segments=2)

    export_glb("diamond-desk.glb")


def build_office_chair():
    """Mid-century Lumon ergonomic swivel chair (faces -Y in Blender -> +Z in glTF, seat top at z = 0.46 m)."""
    clear_scene()
    chrome = make_mat("ChairChrome", (0.86, 0.88, 0.90), roughness=0.14, metallic=1.0)
    charcoal_fab = make_mat("ChairFabric", (0.14, 0.17, 0.18), roughness=0.88)
    dark_plastic = make_mat("ChairPlastic", (0.08, 0.09, 0.10), roughness=0.52)

    # 5-star caster base touching z = 0
    for i in range(5):
        a = i * (2 * math.pi / 5)
        cx, cy = math.cos(a) * 0.28, math.sin(a) * 0.28
        # Arm radiating from hub
        mid_x, mid_y = math.cos(a) * 0.15, math.sin(a) * 0.15
        add_box(f"BaseArm_{i}", (0.28, 0.032, 0.024), (mid_x, mid_y, 0.085), chrome, rot=(0, 0, a), bevel=0.004, segments=2)
        # Caster stem + wheel touching z = 0
        add_cyl(f"CasterStem_{i}", 0.012, 0.035, (cx, cy, 0.065), chrome, verts=12, bevel=0.001)
        add_cyl(f"CasterWheel_{i}", 0.026, 0.022, (cx, cy, 0.026), dark_plastic, rot=(0, math.pi / 2, a), verts=16, bevel=0.003)

    # Gas lift cylinder
    add_cyl("GasLift", 0.028, 0.34, (0, 0, 0.25), chrome, verts=20, bevel=0.002)
    add_box("TiltMech", (0.18, 0.18, 0.055), (0, 0.02, 0.39), dark_plastic, bevel=0.005, segments=2)

    # Seat cushion (top surface ~ z = 0.46 m)
    add_box("SeatPan", (0.47, 0.45, 0.024), (0, -0.01, 0.415), dark_plastic, bevel=0.008, segments=2)
    add_box("SeatCushion", (0.46, 0.44, 0.065), (0, -0.01, 0.448), charcoal_fab, bevel=0.022, segments=4)

    # Curved spine & upright backrest (behind sitter at +Y)
    add_box("BackSpine", (0.06, 0.028, 0.36), (0, 0.23, 0.56), chrome, rot=(math.radians(-10), 0, 0), bevel=0.005, segments=2)
    add_box("BackSupportBar", (0.18, 0.035, 0.026), (0, 0.14, 0.40), chrome, bevel=0.004, segments=2)
    add_box("BackShell", (0.44, 0.028, 0.44), (0, 0.245, 0.74), dark_plastic, rot=(math.radians(-8), 0, 0), bevel=0.014, segments=3)
    add_box("BackCushion", (0.42, 0.052, 0.42), (0, 0.215, 0.74), charcoal_fab, rot=(math.radians(-8), 0, 0), bevel=0.02, segments=4)

    # Sleek chrome & dark armrest loops
    for sx in (-0.255, 0.255):
        add_cyl(f"ArmPost_{sx}", 0.014, 0.22, (sx, 0.02, 0.52), chrome, verts=16, bevel=0.002)
        add_box(f"ArmPad_{sx}", (0.055, 0.26, 0.026), (sx, -0.02, 0.635), dark_plastic, bevel=0.009, segments=3)

    export_glb("office-chair.glb")


def build_severance_door():
    """Brushed stainless Lumon doorway frame (1.20m wide x 2.35m tall)."""
    clear_scene()
    frame_mat = make_mat("DoorFrameSteel", (0.72, 0.75, 0.77), roughness=0.26, metallic=0.90)
    slab_mat = make_mat("DoorSlabWhite", (0.90, 0.91, 0.89), roughness=0.38, coat=0.18)
    handle_mat = make_mat("HandleChrome", (0.86, 0.88, 0.90), roughness=0.14, metallic=1.0)
    frosted = make_mat("FrostedGlass", (0.78, 0.88, 0.86), roughness=0.45, alpha=0.55, transmission=0.65)
    reader_mat = make_mat("BadgeReader", (0.09, 0.11, 0.12), roughness=0.35, coat=0.3)

    # Jambs + header spanning 1.24m x 2.38m opening
    add_box("JambLeft", (0.08, 0.26, 2.38), (-0.64, 0, 1.19), frame_mat, bevel=0.005, segments=2)
    add_box("JambRight", (0.08, 0.26, 2.38), (0.64, 0, 1.19), frame_mat, bevel=0.005, segments=2)
    add_box("Header", (1.36, 0.26, 0.09), (0, 0, 2.385), frame_mat, bevel=0.005, segments=2)
    add_box("Threshold", (1.28, 0.26, 0.012), (0, 0, 0.006), frame_mat, bevel=0.002, segments=1)

    # Keycard badge reader mounted outside right jamb
    add_box("BadgeReaderBody", (0.09, 0.032, 0.14), (0.76, -0.14, 1.18), reader_mat, bevel=0.006, segments=2)
    add_box("BadgeReaderLED", (0.055, 0.008, 0.014), (0.76, -0.158, 1.22), make_mat("ReaderLED", (0.12, 0.95, 0.65), emission=(0.12, 0.95, 0.65), emission_strength=2.2), bevel=0.001, segments=1)

    # DoorLeaf (pivot at left hinge for smooth animated swing!)
    leaf = add_box("DoorLeaf", (1.18, 0.052, 2.32), (0, 0, 1.16), slab_mat, bevel=0.004, segments=2)
    # Recessed frosted narrow vision panel
    add_box("VisionFrame", (0.20, 0.062, 0.72), (0.34, 0, 1.56), frame_mat, bevel=0.004, segments=2)
    add_box("VisionGlass", (0.16, 0.016, 0.68), (0.34, 0, 1.56), frosted, bevel=0.0, segments=1)
    # Pull handles both sides
    for sy in (-0.075, 0.075):
        add_cyl(f"Handle_{sy}", 0.012, 0.36, (0.46, sy, 1.04), handle_mat, verts=16, bevel=0.002)
        add_cyl(f"HandleStandTop_{sy}", 0.01, 0.05, (0.46, sy * 0.6, 1.16), handle_mat, rot=(math.pi / 2, 0, 0), verts=12, bevel=0.001)
        add_cyl(f"HandleStandBot_{sy}", 0.01, 0.05, (0.46, sy * 0.6, 0.92), handle_mat, rot=(math.pi / 2, 0, 0), verts=12, bevel=0.001)

    export_glb("severance-door.glb")


def build_lumon_drop():
    """Sculptural Lumon sapphire glass water droplet centerpiece on a white plinth."""
    clear_scene()
    plinth_mat = make_mat("PlinthWhite", (0.91, 0.92, 0.90), roughness=0.28, coat=0.25)
    brass = make_mat("DropBrass", (0.76, 0.60, 0.30), roughness=0.20, metallic=0.96)
    sapphire = make_mat("LumonSapphire", (0.04, 0.32, 0.72), roughness=0.05, coat=1.0, transmission=0.88, emission=(0.04, 0.25, 0.65), emission_strength=0.45)

    # Pedestal plinth touching z = 0
    add_cyl("PlinthBase", 0.62, 0.92, (0, 0, 0.46), plinth_mat, verts=48, bevel=0.012)
    add_cyl("BrassCollar", 0.42, 0.05, (0, 0, 0.945), brass, verts=48, bevel=0.005)
    add_cyl("SupportPin", 0.045, 0.14, (0, 0, 1.02), brass, verts=24, bevel=0.003)

    # Lathe smooth teardrop profile
    bm = bmesh.new()
    segs = 48
    rings = 28
    verts = []
    for ir in range(rings + 1):
        t = ir / rings  # 0 bottom, 1 top tip
        z = 1.05 + t * 0.98
        # Classic teardrop curve
        r = 0.34 * math.sin(math.pi * t) ** 0.75 * (1.0 - 0.52 * t)
        if ir == 0 or ir == rings:
            r = 0.002
        ring = []
        for s in range(segs):
            a = s * (2 * math.pi / segs)
            ring.append(bm.verts.new((math.cos(a) * r, math.sin(a) * r, z)))
        verts.append(ring)
    for ir in range(rings):
        for s in range(segs):
            sn = (s + 1) % segs
            f = bm.faces.new((verts[ir][s], verts[ir][sn], verts[ir + 1][sn], verts[ir + 1][s]))
            f.smooth = True
    mesh = bpy.data.meshes.new("LumonDroplet")
    bm.to_mesh(mesh)
    bm.free()
    drop_obj = bpy.data.objects.new("LumonDroplet", mesh)
    bpy.context.collection.objects.link(drop_obj)
    drop_obj.data.materials.append(sapphire)

    export_glb("lumon-drop.glb")


def build_reception_desk():
    """Minimalist mid-century Lumon lobby reception desk."""
    clear_scene()
    white_lacq = make_mat("RecWhite", (0.91, 0.92, 0.90), roughness=0.22, coat=0.45)
    walnut = make_mat("RecWalnut", (0.28, 0.16, 0.09), roughness=0.42, coat=0.22)
    brass = make_mat("RecBrass", (0.76, 0.60, 0.30), roughness=0.22, metallic=0.95)
    glow = make_mat("RecGlow", (0.75, 0.98, 0.90), emission=(0.75, 0.98, 0.90), emission_strength=1.8)

    # Recessed toe-kick + glow strip touching z = 0
    add_box("ToeKick", (2.78, 0.68, 0.11), (0, 0, 0.055), walnut, bevel=0.004, segments=2)
    add_box("UnderGlow", (2.70, 0.72, 0.025), (0, -0.02, 0.115), glow, bevel=0.0, segments=1)
    # Main body
    add_box("MainBody", (2.92, 0.80, 0.92), (0, 0, 0.58), white_lacq, bevel=0.018, segments=4)
    # Walnut cantilevered counter top
    add_box("CounterTop", (3.04, 0.90, 0.052), (0, -0.03, 1.06), walnut, bevel=0.009, segments=3)
    # Vertical brushed brass architectural flutes across front face
    for i in range(13):
        x = -1.26 + i * 0.21
        add_box(f"BrassFlute_{i}", (0.022, 0.018, 0.82), (x, -0.405, 0.58), brass, bevel=0.003, segments=2)

    export_glb("reception-desk.glb")


def main():
    build_dasher_terminal()
    build_diamond_desk()
    build_office_chair()
    build_severance_door()
    build_lumon_drop()
    build_reception_desk()
    print("\nAll Blender hero prop GLBs exported successfully!")


if __name__ == "__main__":
    main()
