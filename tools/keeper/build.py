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


def weights(obj):
    """Per-vertex dict of bone-group weights."""
    names = {g.index: g.name for g in obj.vertex_groups}
    out = []
    for v in obj.data.vertices:
        out.append({names[g.group]: g.weight for g in v.groups if g.weight > 0.01})
    return out


def bone_t(rig, bone, co):
    """Parameter of point co along a bone (0 at head, 1 at tail)."""
    b = rig.data.bones[bone]
    a, t = b.head_local, b.tail_local
    ab = t - a
    return (co - a).dot(ab) / ab.length_squared


def drape(bm, skin, iterations, gap, nipple_groups=()):
    """Make cloth hang instead of hugging the body: Laplacian-smooth the surface so hollows fill in and small
    bumps (bust, nipples, navel) soften, while never letting it sink closer than `gap` to the skin under it."""
    verts = bm.verts[:]
    nbrs = [[e.other_vert(v).index for e in v.link_edges] for v in verts]
    # collide against a smoothed body (Taubin smoothing keeps the volume), not the exact skin: small features
    # like nipples then never show through. The skin under the cloth is removed, so nothing can poke out.
    base = [skin[v.index][0].copy() for v in verts]
    for k in range(iterations):
        lam = 0.5 if k % 2 == 0 else -0.53
        base = [b + (sum((base[j] for j in nbrs[i]), Vector()) / len(nbrs[i]) - b) * lam if nbrs[i] else b for i, b in enumerate(base)]
    # nipples are mid-sized features that survive Taubin smoothing: flatten that area of the collision surface
    dl = bm.verts.layers.deform.active
    if dl is not None and nipple_groups:
        area = {i for i, v in enumerate(verts) if any(v[dl].get(g, 0) > 0.01 for g in nipple_groups)}
        for _ in range(3): area |= {j for i in area for j in nbrs[i]}
        for k in range(240):  # Taubin again, but only there: removes the nipple, keeps the dome of the bust
            lam = 0.6 if k % 2 == 0 else -0.62
            base = [b + (sum((base[j] for j in nbrs[i]), Vector()) / len(nbrs[i]) - b) * lam if i in area and nbrs[i] else b for i, b in enumerate(base)]
    skin = {v.index: (base[i], skin[v.index][1]) for i, v in enumerate(verts)}
    co = [v.co.copy() for v in verts]
    for k in range(iterations):
        lam = 0.5 if k % 2 == 0 else -0.53  # Taubin: smooth without shrinking onto the body
        new = []
        for i, v in enumerate(verts):
            if not nbrs[i]: new.append(co[i]); continue
            avg = sum((co[j] for j in nbrs[i]), Vector()) / len(nbrs[i])
            if v.is_boundary:  # hems: smooth along the edge only, keep their height
                avg = sum((co[j] for j in nbrs[i] if verts[j].is_boundary), Vector()) / max(1, sum(1 for j in nbrs[i] if verts[j].is_boundary))
            p = co[i] + (avg - co[i]) * (lam if not v.is_boundary else lam * 0.4)
            base, n = skin[v.index]
            d = (p - base).dot(n)
            if d < gap: p += n * (gap - d)
            new.append(p)
        co = new
    # fabric bridges hollows (navel, under the bust): smooth only where that moves the cloth outwards
    for _ in range(iterations // 3):
        new = []
        for i, v in enumerate(verts):
            if not nbrs[i] or v.is_boundary: new.append(co[i]); continue
            avg = sum((co[j] for j in nbrs[i]), Vector()) / len(nbrs[i])
            n = skin[v.index][1]
            out = (avg - co[i]).dot(n)
            new.append(co[i] + n * out * 0.6 if out > 0 else co[i])
        co = new
    for v, p in zip(verts, co): v.co = p


def collision_proxy(h):
    """A copy of the whole body with the chest smoothed (no nipples), for the shirt to collide with."""
    px = h.copy(); px.data = h.data.copy(); px.name = 'kit_collider'
    bpy.context.collection.objects.link(px)
    px.shape_key_clear()
    for m in list(px.modifiers): px.modifiers.remove(m)
    gi = {g.index for g in px.vertex_groups if g.name in ('nipple', 'nippleTip')}
    bm = bmesh.new(); bm.from_mesh(px.data); bm.verts.ensure_lookup_table()
    dl = bm.verts.layers.deform.active
    area = {v.index for v in bm.verts if any(v[dl].get(g, 0) > 0.01 for g in gi)}
    for _ in range(4): area |= {e.other_vert(bm.verts[i]).index for i in list(area) for e in bm.verts[i].link_edges}
    co = {i: bm.verts[i].co.copy() for i in area}
    for k in range(240):
        lam = 0.6 if k % 2 == 0 else -0.62
        co = {i: co[i] + (sum(((co.get(j) or bm.verts[j].co) for j in (e.other_vert(bm.verts[i]).index for e in bm.verts[i].link_edges)), Vector())
                          / len(bm.verts[i].link_edges) - co[i]) * lam for i in area}
    for i, p in co.items(): bm.verts[i].co = p
    bm.to_mesh(px.data); bm.free()
    return px


def cloth_sim(ob, collider, pin_z, chest_z, hem_z, frames=50):
    """Let the shirt hang for real: Blender cloth, pinned along the collar and the tops of the shoulders, falling
    under gravity around the body. A sewn tee is a looser tube than the body, so the fabric is told to be up to a
    quarter larger towards the hem; it then hangs from the bust instead of following the waist. The settled shape
    is baked into the mesh."""
    sc = bpy.context.scene
    pin = ob.vertex_groups.new(name='pin'); grow = ob.vertex_groups.new(name='grow')
    for v in ob.data.vertices:
        pin.add([v.index], min(1.0, max(0.0, (v.co.z - pin_z) / 0.03)), 'REPLACE')
        t = min(1.0, max(0.0, (chest_z - v.co.z) / max(0.05, chest_z - hem_z)))
        grow.add([v.index], 1 - t * t * (3 - 2 * t), 'REPLACE')  # weight 1 = keep size (chest), 0 = grow (hem)
    coll = collider.modifiers.new('kit_collision', 'COLLISION')
    collider.collision.thickness_outer = 0.005
    collider.collision.cloth_friction = 2
    cm = ob.modifiers.new('cloth', 'CLOTH')
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_move_to_index(modifier='cloth', index=0)
    st = cm.settings
    st.quality = 8; st.mass = 0.2; st.air_damping = 2.0
    st.tension_stiffness = st.compression_stiffness = 15; st.shear_stiffness = 5; st.bending_stiffness = 0.25
    st.vertex_group_mass = 'pin'; st.pin_stiffness = 1.0
    st.vertex_group_shrink = 'grow'; st.shrink_min = -0.2; st.shrink_max = 0.0  # shrink_max can't go negative
    cs = cm.collision_settings; cs.collision_quality = 4; cs.distance_min = 0.005; cs.use_self_collision = False
    cm.point_cache.frame_start, cm.point_cache.frame_end = 1, frames
    for f in range(1, frames + 1): sc.frame_set(f)
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_apply(modifier='cloth')
    collider.modifiers.remove(coll)
    for n in ('pin', 'grow'):
        if ob.vertex_groups.get(n): ob.vertex_groups.remove(ob.vertex_groups[n])
    sc.frame_set(1)


def make_kit(h, c):
    """Cut jersey, shorts and socks out of the body with clean plane cuts, push them out a little,
    give them kit masks + number UVs, and remove the skin they cover."""
    rig = h.parent
    B = rig.data.bones
    W = weights(h)
    pelvis_z = B['pelvis'].head_local.z
    neck = B['neck_01'].head_local
    hem_z = pelvis_z + 0.01                           # jersey ends at the hips, over the top of the shorts
    waist_z = hem_z + 0.045                           # shorts reach just far enough up under the jersey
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
        'jersey': lambda w, co: co.z < neck.z + 0.12 and co.z > hem_z - 0.05 and max(legw(w, 'l'), legw(w, 'r')) < 0.5
                  and wsum(w, *[k for k in w if k.startswith(('hand', 'index', 'middle', 'ring', 'pinky', 'thumb', 'lowerarm'))]) < 0.3,
        'shorts': lambda w, co: co.z < waist_z + 0.05 and wsum(w, 'spine_02', 'spine_03') < 0.5 and max(wsum(w, 'calf_l'), wsum(w, 'calf_r')) < 0.3
                  and max(armw(w, 'l'), armw(w, 'r')) < 0.2,
        'socks': lambda w, co: max(wsum(w, 'calf_l', 'foot_l'), wsum(w, 'calf_r', 'foot_r')) > 0.4,
    }
    push = {'jersey': 0.016, 'shorts': 0.015, 'socks': 0.004}
    DRAPE = {'jersey': (160, 0.012), 'shorts': (40, 0.010), 'socks': (4, 0.003)}  # (iterations, min gap to skin)

    pieces = {}
    for name in ('jersey', 'shorts', 'socks'):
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
        bm.verts.index_update(); bm.normal_update()
        skin = {v.index: (v.co.copy(), v.normal.copy()) for v in bm.verts}  # body surface under the cloth
        bottom = min((v.co.z for v in bm.verts), default=0)
        for v in bm.verts:
            d = push[name]
            if name == 'shorts':
                d += 0.02 * max(0.0, 1 - (v.co.z - bottom) / 0.2) ** 2      # flare towards the hem
                if v.co.z > hem_z - 0.04: d = 0.002                         # tight waistband, well inside the jersey
            if name == 'jersey' and v.co.z < pelvis_z + 0.25: d += 0.012 * min(1, (pelvis_z + 0.25 - v.co.z) / 0.2)  # looser at the waist
            v.co += v.normal * d
        drape(bm, skin, *DRAPE[name], nipple_groups=[g.index for g in ob.vertex_groups if g.name in ('nipple', 'nippleTip')])
        bm.to_mesh(ob.data); bm.free()
        ob.data.materials.clear()
        mat = bpy.data.materials.get(f'kit_{name}') or bpy.data.materials.new(f'kit_{name}')
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF'); bsdf.inputs['Base Color'].default_value = (1, 1, 1, 1); bsdf.inputs['Roughness'].default_value = 0.7
        ob.data.materials.append(mat)
        if name == 'jersey':
            px = collision_proxy(h)
            cloth_sim(ob, px, B['upperarm_l'].head_local.z + 0.025, B['spine_03'].head_local.z + 0.08, hem_z)
            bpy.data.objects.remove(px, do_unlink=True)
        sol = ob.modifiers.new('thickness', 'SOLIDIFY'); sol.thickness = 0.003; sol.offset = 1; sol.use_rim = True
        bpy.context.view_layer.objects.active = ob
        with bpy.context.temp_override(object=ob, active_object=ob):
            bpy.ops.object.modifier_move_to_index(modifier='thickness', index=0)
            bpy.ops.object.modifier_apply(modifier='thickness')
        pieces[name] = ob

    # kit mask (vertex colour): R = main colour, G = sleeve colour, B = trim at the hems
    j = pieces['jersey']
    attr = j.data.color_attributes.new('kitmask', 'BYTE_COLOR', 'POINT')
    JW = weights(j)
    bm = bmesh.new(); bm.from_mesh(j.data); bm.verts.ensure_lookup_table()
    dist = {v.index: 0.0 for v in bm.verts if v.is_boundary}
    frontier = list(dist)
    while frontier:  # rough geodesic distance from the hems
        nxt = []
        for i in frontier:
            for e in bm.verts[i].link_edges:
                o = e.other_vert(bm.verts[i]).index
                dd = dist[i] + e.calc_length()
                if dd < 0.03 and dd < dist.get(o, 9): dist[o] = dd; nxt.append(o)
        frontier = nxt
    bm.free()
    for i, v in enumerate(j.data.vertices):
        arm = min(1, max(armw(JW[i], 'l'), armw(JW[i], 'r')) * 1.6)
        trim = 1.0 if dist.get(i, 9) < 0.016 else 0.0
        attr.data[i].color = ((1 - arm) * (1 - trim), arm * (1 - trim), trim, 1)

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

    # remove skin the kit covers (with a margin so nothing peeks through at the hems while moving)
    def covered(w, co):
        torso = wsum(w, 'head', 'neck_01') < 0.05 and co.z > hem_z + 0.04 and (co - neck_co).dot(neck_no) < -0.035 \
            and all(not (armw(w, s) > 0.3) or (co - axis(f'upperarm_{s}', sleeve_t)[0]).dot(axis(f'upperarm_{s}', sleeve_t)[1]) < -0.05 for s in 'lr') \
            and max(legw(w, 'l'), legw(w, 'r')) < 0.3 and all(armw(w, s) < 0.05 or wsum(w, f'upperarm_{s}') > 0.5 for s in 'lr')
        hips = co.z < waist_z - 0.03 and wsum(w, 'spine_02', 'spine_03') < 0.3 and all(
            legw(w, s) < 0.3 or (co - axis(f'thigh_{s}', shorts_t)[0]).dot(axis(f'thigh_{s}', shorts_t)[1]) < -0.05 for s in 'lr') \
            and max(wsum(w, 'calf_l'), wsum(w, 'calf_r')) < 0.1
        return torso or hips
    gone = {i for i, v in enumerate(h.data.vertices) if covered(W[i], v.co)}
    bm = bmesh.new(); bm.from_mesh(h.data); bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(v.index in gone for v in f.verts)], context='FACES_ONLY')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(h.data); bm.free()
    return pieces


# ---------------------------------------------------------------- spring bones
# Extra deform bones the game simulates with spring physics (names start with spring_): a ponytail chain, the jersey
# hem and the shorts flare. They are added to the rest pose without moving anything, and the cloth/hair vertices are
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
    # --- jersey hem: four bones (front, back, left, right) hanging from the pelvis
    jer = pieces['jersey']
    jv = [v.co.copy() for v in jer.data.vertices]
    hem = min(p.z for p in jv)
    ring = [p for p in jv if p.z < hem + 0.03]
    cx = sum(p.x for p in ring) / len(ring); cy = sum(p.y for p in ring) / len(ring)
    dirs = {'f': Vector((0, -1, 0)), 'b': Vector((0, 1, 0)), 'l': Vector((1, 0, 0)), 'r': Vector((-1, 0, 0))}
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
                share = {f'spring_hem_{k}': max(0.0, d.dot(dv)) ** 2 for k, dv in dirs_.items()}
                share = {k: w for k, w in share.items() if w > 0.02}
                share = dict(sorted(share.items(), key=lambda kv: -kv[1])[:2])
                spring[v.index] = (smoothstep(f) * 0.9, share)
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
