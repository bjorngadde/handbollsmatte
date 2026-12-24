# Exports the keeper built by build.py to a GLB for the game (runs inside Blender).
#   python3 tools/keeper/bl.py tools/keeper/export.py anna
# Then compress in WSL:  npx gltf-transform optimize ... (see tools/keeper/README.md)
#
# Swaps MPFB's Blender-only shaders for plain Principled materials (what glTF understands), renames the parts
# to stable names the game looks up (body, eyes, brows, lashes, hair, teeth, tongue, shoes, jersey, shorts, socks),
# shrinks textures for the web and writes the GLB with skin weights and the expression morph targets.
import bpy, bmesh, os

REPO = os.environ.get('KEEPER_REPO') or r'\\wsl.localhost\Ubuntu-24.04\home\bjorn\repos\handbollsmatte'
CHAR = os.environ.get('KEEPER_CHAR', 'anna')
OUT = os.path.join(REPO, 'tools', 'keeper', 'out', f'{CHAR}.raw.glb')
CHAR_INFO = __import__('json').load(open(os.path.join(REPO, 'tools', 'keeper', 'characters.json')))[CHAR]

PARTS = {'body': 'body', 'high-poly': 'eyes', 'eyebrow': 'brows', 'eyelashes': 'lashes', 'teeth': 'teeth', 'tongue': 'tongue',
         'shoes': 'shoes', 'jersey': 'jersey', 'shorts': 'shorts', 'socks': 'socks'}
TEX_SIZE = {'body': 2048, 'hair': 1024, 'eyes': 512, 'teeth': 512, 'tongue': 256, 'shoes': 512, 'brows': 256, 'lashes': 256}


def part_name(o):
    for k, v in PARTS.items():
        if k in o.name: return v
    return 'hair' if any(k in o.name for k in ('hair', 'ponytail', 'bob', 'braid', 'afro', 'short0', 'long0')) else None


def find_image(m, hint=None):
    found = []
    def walk(nt):
        for n in nt.nodes:
            if n.type == 'GROUP' and n.node_tree: walk(n.node_tree)
            elif n.type == 'TEX_IMAGE' and n.image: found.append(n.image)
    walk(m.node_tree)
    if hint: found = [i for i in found if hint in i.name] or found
    return found[0] if found else None


def simple_material(name, image, *, alpha=False, rough=0.6, color=(1, 1, 1, 1)):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Base Color'].default_value = color
    if image:
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = image
        if tuple(color[:3]) != (1, 1, 1):  # texture x colour: the glTF exporter turns this into baseColorFactor
            mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'
            mix.inputs['Factor'].default_value = 1.0; mix.inputs['B'].default_value = color
            nt.links.new(t.outputs['Color'], mix.inputs['A']); nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
        else:
            nt.links.new(t.outputs['Color'], bsdf.inputs['Base Color'])
        if alpha:
            nt.links.new(t.outputs['Alpha'], bsdf.inputs['Alpha'])
            m.surface_render_method = 'DITHERED'
    return m


def split_eyes(rig):
    """MPFB eyes are one mesh: two eyeballs plus two cornea shells. Drop the shells (opaque in glTF, they hide the
    iris) and make each eyeball its own object, centred on its pivot and parented to the head bone, so the game can
    rotate the eyes to look at the ball."""
    eyes = bpy.data.objects.get('eyes')
    if not eyes: return
    bm = bmesh.new(); bm.from_mesh(eyes.data)
    uvl = bm.loops.layers.uv.active
    cornea = [f for f in bm.faces if all(l[uvl].uv.x > 0.85 and l[uvl].uv.y < 0.15 for l in f.loops)]
    bmesh.ops.delete(bm, geom=cornea, context='FACES')
    bm.to_mesh(eyes.data); bm.free()
    eyes.modifiers.clear(); eyes.vertex_groups.clear()
    bpy.ops.object.select_all(action='DESELECT')
    eyes.select_set(True); bpy.context.view_layer.objects.active = eyes
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.separate(type='LOOSE'); bpy.ops.object.mode_set(mode='OBJECT')
    parts = [o for o in bpy.data.objects if o.name.startswith('eyes')]
    for o in parts:
        bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
        bpy.ops.object.origin_set(type='ORIGIN_GEOMETRY', center='BOUNDS')
        o.name = o.data.name = 'eye_l' if o.location.x > 0 else 'eye_r'  # characters face -Y: +x is their left
        mw = o.matrix_world.copy()
        o.parent = rig; o.parent_type = 'BONE'; o.parent_bone = 'head'
        o.matrix_world = mw


def main():
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    meshes = [o for o in rig.children_recursive if o.type == 'MESH']
    done_images = set()
    for o in meshes:
        part = part_name(o)
        if not part: print('skipping', o.name); continue
        o.name = part; o.data.name = part
        if part in ('jersey', 'shorts', 'socks'):
            continue  # kit_* materials only carry the baked folds (normal map + shading); the game colours them
        src = o.data.materials[0]
        img = find_image(src, 'diffuse') if part != 'eyes' else find_image(src)
        if img and img.name not in done_images:
            s = TEX_SIZE.get(part, 512)
            if img.size[0] > s: img.scale(s, s)
            done_images.add(img.name)
        if part == 'brows' and img:  # MPFB brow textures are near-black: repaint them in the character's brow colour, keep the alpha
            px = list(img.pixels); r, g, b_ = CHAR_INFO.get('brow_color', (0.25, 0.16, 0.1))
            for k in range(0, len(px), 4): px[k], px[k + 1], px[k + 2] = r, g, b_
            img.pixels = px; img.update()
        tint = (*CHAR_INFO.get('hair_color', (1, 1, 1)), 1) if part == 'hair' else (1, 1, 1, 1)  # multiplies the texture
        mat = simple_material(f'm_{part}', img, alpha=part in ('hair', 'brows', 'lashes'), color=tint,
                              rough={'body': 0.55, 'eyes': 0.08, 'teeth': 0.25, 'tongue': 0.35, 'hair': 0.45}.get(part, 0.6))
        # one material per part: fold the body's extra slots (lips, nails, ...) into the skin
        for p in o.data.polygons: p.material_index = 0
        o.data.materials.clear(); o.data.materials.append(mat)
    rig.name = 'rig'; rig.data.name = 'rig'
    split_eyes(rig)

    bpy.ops.object.select_all(action='DESELECT')
    rig.select_set(True)
    for o in rig.children_recursive: o.select_set(True)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format='GLB', use_selection=True,
        export_skins=True, export_morph=True, export_morph_normal=False, export_animations=False,
        export_yup=True, export_apply=False, export_image_format='WEBP', export_texcoords=True,
        export_normals=True, export_attributes=True, export_vertex_color='ACTIVE',
    )
    print('exported', OUT, os.path.getsize(OUT) // 1024, 'KB;', [o.name for o in rig.children_recursive])


main()
