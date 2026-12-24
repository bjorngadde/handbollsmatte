# Builds the low-poly spectators for the arena crowd (runs inside Blender, like tools/keeper):
#   python3 tools/keeper/bl.py tools/crowd/build_crowd.py
# Writes tools/crowd/out/crowd.raw.glb; tools/crowd/make.sh compresses it to src/assets/crowd/crowd.glb.
#
# Each variant is MPFB's 741-vertex proxy body, posed sitting, with a morph target `cheer` (standing up, arms in
# the air) and a vertex-colour mask the game uses to tint every instance: R = shirt, G = skin, B = hair,
# black = trousers and shoes. Seat space: the seat surface is at y = 0 and the spectator faces +z (glTF).
import bpy, math, os
from mathutils import Matrix, Vector

REPO = os.environ.get('KEEPER_REPO') or r'\\wsl.localhost\Ubuntu-24.04\home\bjorn\repos\handbollsmatte'
OUT = os.path.join(REPO, 'tools', 'crowd', 'out', 'crowd.raw.glb')
SEAT_H = 0.45  # seat above the floor of the row

from bl_ext.blender_org.mpfb.services.humanservice import HumanService
from bl_ext.blender_org.mpfb.services.locationservice import LocationService

PROXY = os.path.join(LocationService.get_user_data(), 'proxymeshes', 'proxy741', 'proxy741.proxy')
VARIANTS = {
    'woman':  {'gender': 0.0, 'age': 0.45, 'muscle': 0.5, 'weight': 0.5, 'height': 0.45},
    'man':    {'gender': 1.0, 'age': 0.5, 'muscle': 0.55, 'weight': 0.55, 'height': 0.55},
    'big':    {'gender': 1.0, 'age': 0.7, 'muscle': 0.4, 'weight': 0.9, 'height': 0.5},
    'girl':   {'gender': 0.0, 'age': 0.2, 'muscle': 0.5, 'weight': 0.45, 'height': 0.3},
    'boy':    {'gender': 1.0, 'age': 0.15, 'muscle': 0.5, 'weight': 0.5, 'height': 0.3},
}
BASE = {'proportions': 0.5, 'cupsize': 0.5, 'firmness': 0.5, 'race': {'caucasian': 0.6, 'african': 0.2, 'asian': 0.2}}


def clear():
    for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)


def turn(rig, bone, axis, deg):
    """Rotate a pose bone about a world axis through its head (parents must be posed first)."""
    pb = rig.pose.bones[bone]
    head = pb.head.copy()
    R = Matrix.Rotation(math.radians(deg), 4, axis)
    pb.matrix = Matrix.Translation(head) @ R @ Matrix.Translation(-head) @ pb.matrix
    bpy.context.view_layer.update()


def pose(rig, kind):
    for pb in rig.pose.bones: pb.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()
    if kind == 'sit':
        for s, x in (('l', 1), ('r', -1)):
            turn(rig, f'thigh_{s}', 'X', -88)    # thighs forward (characters face -Y)
            turn(rig, f'calf_{s}', 'X', 92)      # shins down
            turn(rig, f'foot_{s}', 'X', -8)
            turn(rig, f'upperarm_{s}', 'Y', 38 * x)   # arms in to the sides ...
            turn(rig, f'upperarm_{s}', 'X', -30)      # ... and a little forward
            turn(rig, f'lowerarm_{s}', 'X', -40)      # forearms resting on the thighs
        turn(rig, 'spine_02', 'X', 6)
    elif kind == 'cheer':
        for s, x in (('l', 1), ('r', -1)):
            turn(rig, f'upperarm_{s}', 'Y', -125 * x)  # arms up over the head
            turn(rig, f'lowerarm_{s}', 'Y', -20 * x)
        turn(rig, 'spine_03', 'X', -6)
        turn(rig, 'head', 'X', -10)


def evaluated(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    e = ob.evaluated_get(dg)
    m = e.to_mesh()
    co = [ob.matrix_world @ v.co for v in m.vertices]
    e.to_mesh_clear()
    return co


def build(name, macro):
    h = HumanService.create_human(macro_detail_dict={**BASE, **macro}, feet_on_ground=True, scale=0.1)
    HumanService.add_builtin_rig(h, 'game_engine')
    proxy = HumanService.add_mhclo_asset(PROXY, h, asset_type='Proxymeshes', subdiv_levels=0, material_type='NONE')
    rig = h.parent
    bpy.context.view_layer.update()

    pose(rig, 'sit'); sit = evaluated(proxy)
    pose(rig, 'cheer'); up = evaluated(proxy)
    pose(rig, 'rest')

    # seat space: buttocks on the seat (y = 0 in glTF); standing feet on the row floor below
    seat = min(c.z for c in sit if abs(c.x) < 0.15 and c.y > -0.05)
    sit = [c - Vector((0, 0, seat)) for c in sit]
    up_floor = min(c.z for c in up)
    up = [c - Vector((0, -0.12, up_floor + SEAT_H)) for c in up]  # step half a foot forward when standing

    # colour mask from skin weights / position
    names = {g.index: g.name for g in proxy.vertex_groups}
    head_z = rig.data.bones['head'].head_local.z
    mask = []
    for v in proxy.data.vertices:
        w = {names[g.group]: g.weight for g in v.groups}
        shirt = sum(x for k, x in w.items() if k.startswith(('spine', 'clavicle', 'upperarm', 'pelvis')) and not k.startswith('pelvis')) \
            + 0.5 * w.get('pelvis', 0)
        skin = sum(x for k, x in w.items() if k.startswith(('head', 'neck', 'lowerarm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky')))
        hair = 1.0 if w.get('head', 0) > 0.5 and (v.co.z > head_z + 0.1 or (v.co.y > 0.0 and v.co.z > head_z - 0.01)) else 0.0
        if hair: mask.append((0, 0, 1, 1))
        elif skin > shirt and skin > 0.3: mask.append((0, 1, 0, 1))
        elif shirt > 0.3: mask.append((1, 0, 0, 1))
        else: mask.append((0, 0, 0, 1))

    me = proxy.data.copy(); me.name = name
    for v, c in zip(me.vertices, sit): v.co = c
    ob = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(ob)
    ob.vertex_groups.clear()
    col = me.color_attributes.new('color', 'BYTE_COLOR', 'POINT')
    for i, c in enumerate(mask): col.data[i].color = c
    ob.shape_key_add(name='Basis', from_mix=False)
    k = ob.shape_key_add(name='cheer', from_mix=False)
    for i, c in enumerate(up): k.data[i].co = c
    for kb in me.shape_keys.key_blocks: kb.value = 0.0
    mat = bpy.data.materials.get('crowd') or bpy.data.materials.new('crowd')
    me.materials.clear(); me.materials.append(mat)
    # throw away the MPFB human, keep only the baked spectator
    for o in [rig] + list(rig.children_recursive): bpy.data.objects.remove(o, do_unlink=True)
    return ob


def main():
    clear()
    made = [build(n, m) for n, m in VARIANTS.items()]
    for i, o in enumerate(made): o.location.x = i * 0.8  # side by side for previews; the game ignores node offsets
    bpy.ops.object.select_all(action='DESELECT')
    for o in made: o.select_set(True)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_morph=True, export_morph_normal=False,
                              export_skins=False, export_animations=False, export_yup=True, export_vertex_color='ACTIVE',
                              export_attributes=True, export_apply=False)
    print('crowd', [(o.name, len(o.data.vertices), len(o.data.polygons)) for o in made], os.path.getsize(OUT) // 1024, 'KB')


main()
