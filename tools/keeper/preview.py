# Preview renders of the current keeper scene (runs inside Blender). Writes PNGs to PREVIEW_DIR.
#   python3 tools/keeper/bl.py tools/keeper/preview.py PREVIEW_DIR=... VIEWS=front,side,face
import bpy, math, os
from mathutils import Vector

OUT = os.environ.get('PREVIEW_DIR', r'C:\temp')
VIEWS = os.environ.get('VIEWS', 'front,threeq,side,face').split(',')
POSE = os.environ.get('POSE', '')

sc = bpy.context.scene
sc.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
sc.render.resolution_x, sc.render.resolution_y = 640, 960
sc.render.film_transparent = False
sc.view_settings.view_transform = 'AgX'
world = sc.world or bpy.data.worlds.new('World'); sc.world = world
world.use_nodes = True
bg = world.node_tree.nodes.get('Background'); bg.inputs[0].default_value = (0.05, 0.08, 0.14, 1); bg.inputs[1].default_value = 0.6

def light(name, kind, loc, energy, color=(1, 1, 1), size=1.0):
    l = bpy.data.objects.get(name)
    if not l:
        l = bpy.data.objects.new(name, bpy.data.lights.new(name, kind)); sc.collection.objects.link(l)
    l.data.energy = energy; l.data.color = color; l.location = loc
    if kind == 'AREA': l.data.size = size
    d = Vector((0, 0, 1.2)) - l.location; l.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    return l

for o in [o for o in sc.objects if o.type == 'LIGHT' and not o.name.startswith('pv_')]: o.hide_render = True
light('pv_key', 'AREA', (2.5, -3.5, 3.2), 900, (1, 0.95, 0.88), 2.5)
light('pv_fill', 'AREA', (-3.5, -2.5, 1.8), 250, (0.8, 0.88, 1), 3)
light('pv_rim', 'AREA', (-1.5, 3.5, 3), 700, (0.75, 0.85, 1), 2)

# preview kit colours, roughly as the game does it (kit.ts): team colour x baked fold shading, trim within 16 mm of the jersey's hems
TRIM = 0.016 / 0.06  # kitmask G is the distance to the hem, 1 = 60 mm (MASK_RANGE in garments.py)
for n, col in (('kit_jersey', (0.03, 0.45, 0.18, 1)), ('kit_shorts', (0.02, 0.03, 0.05, 1)), ('kit_socks', (0.03, 0.45, 0.18, 1))):
    m = bpy.data.materials.get(n)
    if not m or 'pv_tint' in m.node_tree.nodes: continue
    nt = m.node_tree; base = next(x for x in nt.nodes if x.type == 'BSDF_PRINCIPLED').inputs['Base Color']
    mul = nt.nodes.new('ShaderNodeVectorMath'); mul.name = 'pv_tint'; mul.operation = 'MULTIPLY'; mul.inputs[0].default_value = (1, 1, 1); mul.inputs[1].default_value = col[:3]
    if base.is_linked: nt.links.new(base.links[0].from_socket, mul.inputs[0])
    nt.links.new(mul.outputs[0], base)
    if n == 'kit_jersey':
        a = nt.nodes.new('ShaderNodeVertexColor'); a.layer_name = 'kitmask'; sep = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(a.outputs['Color'], sep.inputs[0])
        lt = nt.nodes.new('ShaderNodeMath'); lt.operation = 'LESS_THAN'; lt.inputs[1].default_value = TRIM; nt.links.new(sep.outputs[1], lt.inputs[0])
        mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'VECTOR'; nt.links.new(lt.outputs[0], next(s for s in mix.inputs if s.enabled and s.type == 'VALUE'))
        v = [s for s in mix.inputs if s.type == 'VECTOR' and s.enabled]; v[0].default_value = col[:3]; v[1].default_value = (0.9, 0.9, 0.9)
        nt.links.new(next(s for s in mix.outputs if s.enabled), mul.inputs[1])

cam = bpy.data.objects.get('pv_cam')
if not cam:
    cam = bpy.data.objects.new('pv_cam', bpy.data.cameras.new('pv_cam')); sc.collection.objects.link(cam)
sc.camera = cam

rig = next((o for o in sc.objects if o.type == 'ARMATURE'), None)
H = (rig.matrix_world @ rig.data.bones['head'].head_local) if rig else Vector((0, 0, 1.65))
SHOTS = {  # (camera position, look-at, lens mm)
    'front': ((0, -6.2, 1.0), (0, 0, 0.95), 50),
    'threeq': ((3.6, -4.8, 1.3), (0, 0, 0.95), 50),
    'side': ((6.2, 0, 1.0), (0, 0, 0.95), 50),
    'back': ((0, 6.2, 1.0), (0, 0, 0.95), 50),
    'face': ((0.3, H.y - 1.3, H.z + 0.1), (0, H.y, H.z + 0.07), 85),
    'chest': ((0.9, H.y - 1.9, H.z - 0.3), (0, H.y, H.z - 0.38), 70),
    'chestside': ((2.0, H.y - 0.2, H.z - 0.3), (0, H.y, H.z - 0.38), 70),
}
for v in VIEWS:
    pos, look, lens = SHOTS[v]
    cam.location = pos; cam.data.lens = lens
    cam.rotation_euler = (Vector(look) - Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(OUT, f'{v}.png')
    bpy.ops.render.render(write_still=True)
print('rendered', VIEWS, 'to', OUT)
