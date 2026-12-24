# Builds a keeper character in Blender with MPFB. Runs *inside* Blender (sent over the MCP add-on socket by
# tools/keeper/bl.py). Character presets live in characters.json next to this file.
#
#   python3 tools/keeper/bl.py tools/keeper/build.py anna              # build (no export)
#   python3 tools/keeper/bl.py tools/keeper/build.py anna EXPORT=1     # build + export src/assets/keeper/anna.glb
#
# Everything is regenerated from scratch each run, so the preset + this script are the source of truth.
import bpy, bmesh, json, math, os
from mathutils import Vector

REPO = os.environ.get('KEEPER_REPO') or r'\\wsl.localhost\Ubuntu-24.04\home\bjorn\repos\handbollsmatte'
HERE = os.path.join(REPO, 'tools', 'keeper')
CHAR = os.environ.get('KEEPER_CHAR', 'anna')

from bl_ext.blender_org.mpfb.services.humanservice import HumanService
from bl_ext.blender_org.mpfb.services.locationservice import LocationService
from bl_ext.blender_org.mpfb.services.targetservice import TargetService
from bl_ext.blender_org.mpfb.services.exportservice import ExportService
from bl_ext.blender_org.mpfb.services.clothesservice import ClothesService
from bl_ext.blender_org.mpfb.entities.clothes.mhclo import Mhclo

USER = LocationService.get_user_data()
UNITS = os.path.join(LocationService.get_mpfb_data(), 'targets', 'expression', 'units', 'caucasian')

def load_garments():
    # this file is sent to Blender as text, so its neighbour is loaded by path (and afresh on every build)
    import types
    m = types.ModuleType('garments'); path = os.path.join(HERE, 'garments.py')
    exec(compile(open(path, encoding='utf-8').read(), path, 'exec'), m.__dict__)
    return m


def asset(kind, name, ext='mhclo'):
    return os.path.join(USER, kind, name, f'{name}.{ext}')

# Face shapes exported as morph targets: name -> MPFB expression units (FACS-like) and weights.
# The game mixes these into moods (laugh = smile + mouthOpen + squint, ...).
EXPRESSIONS = {
    'eyeBlinkL': {'eye-left-closure': 1}, 'eyeBlinkR': {'eye-right-closure': 1},
    'eyeSquint': {'eye-left-slit': 1, 'eye-right-slit': 1},
    'eyeWide': {'eye-left-opened-up': 1, 'eye-right-opened-up': 1},
    'browUp': {'eyebrows-left-up': 1, 'eyebrows-right-up': 1},
    'browDown': {'eyebrows-left-down': 1, 'eyebrows-right-down': 1},
    'browInnerUp': {'eyebrows-left-inner-up': 1, 'eyebrows-right-inner-up': 1},
    'mouthSmile': {'mouth-corner-puller': 1},
    'mouthOpen': {'mouth-open': 1},
    'mouthFrown': {'mouth-depression': 1},
    'mouthPucker': {'mouth-pursing': 1},
    'mouthStretch': {'mouth-retraction': 1},
    'noseSneer': {'nose-left-elevation': 1, 'nose-right-elevation': 1},
}


def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.armatures, bpy.data.materials, bpy.data.images):
        for b in list(coll):
            if b.users == 0: coll.remove(b)


def build_body(c):
    h = HumanService.create_human(macro_detail_dict=c['macro'], feet_on_ground=True, scale=0.1)
    h.name = c['name'] + '.body'
    HumanService.add_builtin_rig(h, 'game_engine')  # rig first, so every asset below gets skin weights
    HumanService.set_character_skin(asset('skins', c['skin'], 'mhmat'), h, skin_type='ENHANCED_SSS')
    eyes = HumanService.add_mhclo_asset(os.path.join(USER, 'eyes', 'high-poly', 'high-poly.mhclo'), h, asset_type='Eyes', subdiv_levels=0)
    iris = bpy.data.images.load(os.path.join(USER, 'eyes', 'materials', f"{c.get('eyes_material', 'brown')}_eye.png"), check_existing=True)
    for n in eyes.data.materials[0].node_tree.nodes:
        if n.type == 'TEX_IMAGE': n.image = iris
    for kind, key, typ in (('eyebrows', 'eyebrows', 'Eyebrows'), ('eyelashes', 'eyelashes', 'Eyelashes'), ('hair', 'hair', 'Hair')):
        HumanService.add_mhclo_asset(asset(kind, c[key]), h, asset_type=typ, subdiv_levels=0)
    HumanService.add_mhclo_asset(asset('teeth', 'teeth_base'), h, asset_type='Teeth', subdiv_levels=0)
    HumanService.add_mhclo_asset(asset('tongue', 'tongue01'), h, asset_type='Tongue', subdiv_levels=0)
    HumanService.add_mhclo_asset(asset('clothes', c['shoes']), h, asset_type='Clothes', subdiv_levels=0)
    return h


def add_expressions(h):
    """Bake the phenotype, then add the expression shape keys and carry them over to brows/lashes/teeth."""
    TargetService.bake_targets(h)
    h.shape_key_add(name='Basis', from_mix=False)
    for name, units in EXPRESSIONS.items():
        for u in units:  # load each unit at 0, then merge into one named key
            TargetService.load_target(h, os.path.join(UNITS, f'{u}.target.gz'), weight=0.0, name='u_' + u)
        kb = h.data.shape_keys.key_blocks
        key = h.shape_key_add(name=name, from_mix=False)
        basis = kb['Basis']
        for i in range(len(key.data)):
            d = Vector()
            for u, w in units.items():
                d += (kb['u_' + u].data[i].co - basis.data[i].co) * w
            key.data[i].co = basis.data[i].co + d
        for u in units:
            h.shape_key_remove(kb['u_' + u])
    # transfer to fitted children (same scheme as MPFB's FaceService.interpolate_targets)
    kb = h.data.shape_keys.key_blocks
    basis = [v.co.copy() for v in kb['Basis'].data]
    for child in h.parent.children_recursive:
        if child == h or child.type != 'MESH': continue
        path = ClothesService.find_clothes_absolute_path(child)
        if not path or any(k in path for k in ('shoes', 'hair', 'ponytail', 'eyes')): continue
        m = Mhclo(); m.load(path)
        if not child.data.shape_keys: child.shape_key_add(name='Basis', from_mix=False)
        for name in EXPRESSIONS:
            src = kb[name]; moved = []
            for ci, mp in m.verts.items():
                if ci >= len(child.data.vertices): continue
                (v0, v1, v2), (w0, w1, w2) = mp['verts'], mp['weights']
                off = (src.data[v0].co - basis[v0]) * w0 + (src.data[v1].co - basis[v1]) * w1 + (src.data[v2].co - basis[v2]) * w2
                if off.length > 2e-4: moved.append((ci, off))
            if not moved: continue
            k = child.shape_key_add(name=name, from_mix=False)
            for ci, off in moved: k.data[ci].co = child.data.vertices[ci].co + off
    # tongue out: slide the tongue forward/down (combine with mouthOpen in the game)
    tongue = next(o for o in h.parent.children_recursive if 'tongue' in o.name)
    if not tongue.data.shape_keys: tongue.shape_key_add(name='Basis', from_mix=False)
    k = tongue.shape_key_add(name='tongueOut', from_mix=False)
    tip_y = min(v.co.y for v in tongue.data.vertices)
    for i, v in enumerate(tongue.data.vertices):
        f = max(0.0, 1 - (v.co.y - tip_y) / 0.06)  # front of the tongue moves most
        k.data[i].co = v.co + Vector((0, -0.045 * f, -0.012 * f))


def bone_t(rig, bone, co):
    """Parameter of point co along a bone (0 at head, 1 at tail)."""
    b = rig.data.bones[bone]
    a, t = b.head_local, b.tail_local
    ab = t - a
    return (co - a).dot(ab) / ab.length_squared


def make_kit(h, c):
    """Cut jersey, shorts and socks out of the body with clean plane cuts, let garments.py turn them into
    draped cloth, add the number UVs, and remove the skin they cover."""
    G = load_garments()
    rig = h.parent
    B = rig.data.bones
    pelvis_z = B['pelvis'].head_local.z
    neck = B['neck_01'].head_local
    hem_z = pelvis_z - 0.035                          # jersey hangs over the hips and the top of the shorts
    waist_z = pelvis_z + 0.055                        # shorts reach well up under the jersey
    sleeve_t, shorts_t, socks_t = c.get('sleeve', 0.55), c.get('shorts_len', 0.45), c.get('socks_top', 0.12)

    def wsum(w, *names): return sum(w.get(n, 0) for n in names)
    def armw(w, s): return sum(v for k, v in w.items() if k.endswith('_' + s) and not k.startswith(('thigh', 'calf', 'foot', 'ball', 'clavicle')))
    def legw(w, s): return wsum(w, f'thigh_{s}', f'calf_{s}', f'foot_{s}', f'ball_{s}')
    def axis(bone, t):
        b = B[bone]; d = (b.tail_local - b.head_local)
        return b.head_local + d * t, d.normalized()

    # cut planes: (point, normal pointing at the part to remove, which verts the cut may remove)
    neck_co, neck_no = Vector((0, neck.y - 0.02, neck.z + 0.015)), Vector((0, -0.6, 1)).normalized()  # crew neck, lower in front (characters face -Y)
    planes = {
        'jersey': [((0, 0, hem_z), Vector((0, 0, -1)), lambda w, co: True),
                   (neck_co, neck_no, lambda w, co: True)] +
                  [(*axis(f'upperarm_{s}', sleeve_t), (lambda s: lambda w, co: armw(w, s) > 0.3)(s)) for s in 'lr'],
        'shorts': [((0, 0, waist_z), Vector((0, 0, 1)), lambda w, co: True)] +
                  [(*axis(f'thigh_{s}', shorts_t), (lambda s: lambda w, co: legw(w, s) > 0.3)(s)) for s in 'lr'],
        'socks': [(axis(f'calf_{s}', socks_t)[0], -axis(f'calf_{s}', socks_t)[1], (lambda s: lambda w, co: legw(w, s) > 0.3)(s)) for s in 'lr'],
    }
    coarse = {  # rough region first (generous), the planes then give the exact edges
        'jersey': lambda w, co: co.z < neck.z + 0.12 and co.z > hem_z - 0.05
                  and wsum(w, *[k for k in w if k.startswith(('hand', 'index', 'middle', 'ring', 'pinky', 'thumb', 'lowerarm'))]) < 0.3,
        'shorts': lambda w, co: co.z < waist_z + 0.05 and wsum(w, 'spine_02', 'spine_03') < 0.5 and max(wsum(w, 'calf_l'), wsum(w, 'calf_r')) < 0.3
                  and max(armw(w, 'l'), armw(w, 'r')) < 0.2,
        'socks': lambda w, co: max(wsum(w, 'calf_l', 'foot_l'), wsum(w, 'calf_r', 'foot_r')) > 0.4,
    }
    pieces = {}
    for name in ('shorts', 'socks', 'jersey'):
        ob = h.copy(); ob.data = h.data.copy(); ob.name = f'{c["name"]}.{name}'
        bpy.context.collection.objects.link(ob)
        ob.shape_key_clear()
        for m in list(ob.modifiers):
            if m.type != 'ARMATURE': ob.modifiers.remove(m)
        bm = bmesh.new(); bm.from_mesh(ob.data)
        dl = bm.verts.layers.deform.verify()
        gname = {g.index: g.name for g in ob.vertex_groups}
        wof = lambda v: {gname[k]: x for k, x in v[dl].items() if x > 0.01}
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not coarse[name](wof(v), v.co)], context='VERTS')
        for co, no, may in planes[name]:
            co = Vector(co)
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no, dist=1e-5)
            gone = [v for v in bm.verts if (v.co - co).dot(no) > 1e-4 and may(wof(v), v.co)]
            bmesh.ops.delete(bm, geom=gone, context='VERTS')
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
        bm.to_mesh(ob.data); bm.free()
        for uv in list(ob.data.uv_layers)[1:]: ob.data.uv_layers.remove(uv)
        ob.data.materials.clear()
        old = bpy.data.materials.get(f'kit_{name}')
        if old: bpy.data.materials.remove(old)
        mat = bpy.data.materials.new(f'kit_{name}'); mat.use_nodes = True
        bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        bsdf.inputs['Base Color'].default_value = (1, 1, 1, 1); bsdf.inputs['Roughness'].default_value = 0.85
        ob.data.materials.append(mat)
        for p in ob.data.polygons: p.material_index = 0
        pieces[name] = ob
        if name == 'socks':
            shoes = next((o for o in rig.children_recursive if 'shoes' in o.name), None)
            stub = G.split_shoe_socks(shoes) if shoes else None
            if stub: G.join_sock_stubs(ob, stub)
            G.make_socks(ob, h, rig, axis('calf_l', socks_t)[0].z)
        elif name == 'shorts': G.make_shorts(ob, rig, waist_z)
        else:
            G.make_jersey(ob, h, rig, hem_z, waist_z)
            G.lay_over(ob, pieces['shorts'], rig, hem_z)

    j = pieces['jersey']
    # number UVs: front (u 0..0.5) and back (u 0.5..1) boxes, in metres around the chest
    chest_z = B['spine_03'].head_local.z
    uv = j.data.uv_layers.new(name='number')
    for poly in j.data.polygons:
        back = poly.normal.y > 0  # MPFB characters face -Y
        for li in poly.loop_indices:
            co = j.data.vertices[j.data.loops[li].vertex_index].co
            if back: u, vv = 0.5 + 0.5 * ((-co.x + 0.13) / 0.26), (co.z - (chest_z - 0.2)) / 0.26
            else: u, vv = 0.5 * ((co.x + 0.06) / 0.12), (co.z - (chest_z + 0.01)) / 0.12
            uv.data[li].uv = (u, vv)

    G.remove_covered_skin(h, pieces.values())
    return pieces


# ---------------------------------------------------------------- spring bones
# Extra deform bones the game simulates with spring physics (names start with spring_): a ponytail chain, the jersey
# hem, the sleeve openings and the shorts flare. They are added to the rest pose without moving anything, and the cloth/hair vertices are
# weighted to them with a smooth fall-off from the attachment, so animation is unchanged until the physics moves them.
def smoothstep(t):
    t = min(1.0, max(0.0, t)); return t * t * (3 - 2 * t)


def add_bones(rig, specs):
    """specs: (name, parent, head, tail, connect_to_parent_tail)."""
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = rig.data.edit_bones
    for name, parent, head, tail, connect in specs:
        b = eb.new(name); b.head = Vector(head); b.tail = Vector(tail); b.roll = 0.0
        b.parent = eb[parent]; b.use_connect = connect; b.use_deform = True
    bpy.ops.object.mode_set(mode='OBJECT')


def apply_spring(obj, spring):
    """spring: {vertex: (fraction S, {spring_bone: share})}. Existing weights are scaled by 1-S, the strongest ones
    are kept so a vertex never exceeds 4 influences (the glTF limit), and the spring bones get S split by share."""
    for name in {n for _, (_, sh) in spring.items() for n in sh}:
        if name not in obj.vertex_groups: obj.vertex_groups.new(name=name)
    names = {g.index: g.name for g in obj.vertex_groups}
    # only real bones compete for the 4 influences: MPFB also keeps helper groups (body, Left, Right, ...) at weight 1,
    # which would otherwise push the bone weights out and leave the vertex to the exporter's 'neutral_bone'
    bones = {b.name for b in obj.parent.data.bones} if obj.parent and obj.parent.type == 'ARMATURE' else set(names.values())
    for vi, (S, share) in spring.items():
        v = obj.data.vertices[vi]
        cur = {names[g.group]: g.weight for g in v.groups if names[g.group] not in share and names[g.group] in bones}
        tot = sum(cur.values()) or 1.0
        keep = dict(sorted(cur.items(), key=lambda kv: -kv[1])[:max(1, 4 - len(share))])
        ktot = sum(keep.values()) or 1.0
        new = {k: w / ktot * (1 - S) for k, w in keep.items()}
        st = sum(share.values())
        for k, w in share.items(): new[k] = new.get(k, 0) + S * w / st
        for g in list(v.groups):
            if names[g.group] in bones and names[g.group] not in new: obj.vertex_groups[g.group].remove([vi])
        for k, w in new.items(): obj.vertex_groups[k].add([vi], w, 'REPLACE')


def add_spring_bones(h, pieces, c):
    rig = h.parent
    B = rig.data.bones
    specs, jobs = [], []
    # --- ponytail: a 4-bone chain from the hair tie down the tail (only for ponytail hairstyles)
    hair = next((o for o in bpy.data.objects if o.type == 'MESH' and 'ponytail' in o.name.lower()), None)
    if hair is not None:
        co = [v.co.copy() for v in hair.data.vertices]
        zs = sorted(p.z for p in co); bottom = zs[0]
        # the tie sits on the back of the head a little above the head joint (characters face -Y, so behind is +Y).
        # (Searching up from the tip for where the hair widens fails: this ponytail is already wide at its tip.)
        head = B['head'].head_local
        tie_z = head.z + 0.06
        sel = lambda lo, hi: [p for p in co if lo <= p.z < hi and p.y > head.y + 0.04 and abs(p.x) < 0.045]
        top_c = sum((p for p in sel(tie_z - 0.03, tie_z + 0.01)), Vector()) / max(1, len(sel(tie_z - 0.03, tie_z + 0.01)))
        tip_c = sum((p for p in sel(bottom, bottom + 0.03)), Vector()) / max(1, len(sel(bottom, bottom + 0.03)))
        top_c.x = tip_c.x = 0.0
        pts = [top_c.lerp(tip_c, i / 4) for i in range(5)]
        tip_ext = pts[4] + (pts[4] - pts[3]) * 0.3
        pts[4] = pts[4]
        for i in range(4):
            specs.append((f'spring_hair_{i + 1:02d}', 'head' if i == 0 else f'spring_hair_{i:02d}', pts[i], pts[i + 1], i > 0))
        jobs.append(('hair', hair, tie_z, top_c, tip_c))
    # --- jersey hem: six bones hanging from the pelvis: one in front of and one behind each thigh, and the two sides.
    # They only add the loose swing: garments.lay_over already makes the hem follow the thighs.
    jer = pieces['jersey']
    jv = [v.co.copy() for v in jer.data.vertices]
    hem = min(p.z for p in jv)
    ring = [p for p in jv if p.z < hem + 0.03]
    cx = sum(p.x for p in ring) / len(ring); cy = sum(p.y for p in ring) / len(ring)
    dirs = {'fl': Vector((0.6, -0.8, 0)), 'fr': Vector((-0.6, -0.8, 0)), 'bl': Vector((0.6, 0.8, 0)), 'br': Vector((-0.6, 0.8, 0)),
            'l': Vector((1, 0, 0)), 'r': Vector((-1, 0, 0))}
    anchors = {}
    for k, d in dirs.items():
        r = max((Vector((p.x - cx, p.y - cy, 0)).dot(d) for p in ring))
        a = Vector((cx, cy, 0)) + d * (r - 0.012)
        anchors[k] = a
        specs.append((f'spring_hem_{k}', 'pelvis', (a.x, a.y, hem + 0.09), (a.x, a.y, hem - 0.03), False))
    jobs.append(('hem', jer, hem, Vector((cx, cy, 0)), dirs))
    # --- shorts flare: one bone per leg at the outer hem of the shorts
    sh = pieces['shorts']
    sv = [v.co.copy() for v in sh.data.vertices]
    sh_hem = min(p.z for p in sv)
    for s_, sign in (('l', 1), ('r', -1)):
        leg = [p for p in sv if p.x * sign > 0.01 and p.z < sh_hem + 0.03]
        lc = sum(leg, Vector()) / len(leg)
        specs.append((f'spring_shorts_{s_}', f'thigh_{s_}', (lc.x, lc.y, sh_hem + 0.10), (lc.x, lc.y, sh_hem - 0.02), False))
        jobs.append(('shorts', sh, sh_hem, s_, sign))
    # --- sleeves: one bone per arm, so the opening sags and swings when the arm moves
    t_hem = c.get('sleeve', 0.55)
    for s_ in 'lr':
        ua = B[f'upperarm_{s_}']; a = ua.head_local.copy(); L = (ua.tail_local - a).length; d = (ua.tail_local - a) / L
        p = a + d * (t_hem * L - 0.07)
        specs.append((f'spring_sleeve_{s_}', f'upperarm_{s_}', p, p + Vector((0, 0, -0.08)), False))
        jobs.append(('sleeve', jer, s_, a, d, t_hem * L))
    add_bones(rig, specs)

    for job in jobs:
        kind, obj = job[0], job[1]
        spring = {}
        if kind == 'hair':
            _, _, tie_z, top_c, tip_c = job
            L = max(1e-4, top_c.z - tip_c.z)
            for v in obj.data.vertices:
                if v.co.y < 0.03 or v.co.z > tie_z + 0.01: continue
                u = min(4.0, max(0.0, (tie_z - v.co.z) / L * 4))  # position along the chain, in bones
                S = smoothstep(u / 0.8) * 0.98
                if S < 0.01: continue
                share = {f'spring_hair_{i + 1:02d}': max(0.0, 1 - abs(u - (i + 0.5))) for i in range(4)}
                share = {k: w for k, w in share.items() if w > 0.01}
                if share: spring[v.index] = (S, share)
        elif kind == 'hem':
            _, _, hem_z, ctr, dirs_ = job
            for v in obj.data.vertices:
                f = 1 - (v.co.z - hem_z) / 0.16
                if f <= 0: continue
                d = Vector((v.co.x - ctr.x, v.co.y - ctr.y, 0))
                if d.length < 1e-5: continue
                d.normalize()
                share = {f'spring_hem_{k}': max(0.0, d.dot(dv)) ** 6 for k, dv in dirs_.items()}
                share = {k: w for k, w in share.items() if w > 0.02}
                share = dict(sorted(share.items(), key=lambda kv: -kv[1])[:2])
                spring[v.index] = (smoothstep(f) * 0.35, share)
        elif kind == 'sleeve':
            _, _, s_, a, d, th = job
            arm = {g.index for g in obj.vertex_groups if g.name == f'upperarm_{s_}'}
            under = (Vector((0, 0, -1)) - d * -d.z).normalized()  # only the underside sags, the top rests on the arm
            for v in obj.data.vertices:
                w = sum(g.weight for g in v.groups if g.group in arm)
                f = 1 - (th - (v.co - a).dot(d)) / 0.09
                r = v.co - a; r -= d * r.dot(d); low = smoothstep((r.normalized().dot(under) + 0.1) / 0.9)
                if f <= 0 or w < 0.3 or low <= 0: continue
                spring[v.index] = (smoothstep(f) * smoothstep((w - 0.3) / 0.5) * low * 0.7, {f'spring_sleeve_{s_}': 1.0})
        else:
            _, _, hem_z, s_, sign = job
            for v in obj.data.vertices:
                f = 1 - (v.co.z - hem_z) / 0.16
                if f <= 0 or v.co.x * sign < -0.005: continue
                spring[v.index] = (smoothstep(f) * 0.85, {f'spring_shorts_{s_}': 1.0})
        apply_spring(obj, spring)
    print('spring bones', [b.name for b in B if b.name.startswith('spring_')])


def main():
    chars = json.load(open(os.path.join(HERE, 'characters.json')))
    c = chars[CHAR]
    clear_scene()
    h = build_body(c)
    add_expressions(h)
    ExportService.bake_modifiers_remove_helpers(h, bake_masks=True)
    pieces = make_kit(h, c)
    add_spring_bones(h, pieces, c)
    for o in bpy.data.objects:  # Blender 5 creates shape keys at 1.0
        if o.type == 'MESH' and o.data.shape_keys:
            for k in o.data.shape_keys.key_blocks: k.value = 0.0
    rig = h.parent
    print('body', len(h.data.vertices), 'verts,', len(h.data.shape_keys.key_blocks) - 1, 'shape keys; kit',
          {k: len(o.data.vertices) for k, o in pieces.items()}, 'rig', len(rig.data.bones), 'bones')


main()
