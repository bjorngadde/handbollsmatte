# Turns the pieces build.py cuts out of the body into garments that look and move like cloth. Loaded by build.py.
#
# A piece cut from the skin is painted-on clothing, however far it is pushed out: it follows the bust, the navel and
# the buttocks. A sewn garment is a tube that only touches the body where it hangs from it. So, per garment:
#   shape   move the surface onto the convex outline of the body (cloth spans hollows, it never dips into them),
#           plus ease, and let it fall almost straight from the widest place above
#   drape   run Blender's cloth on a fine mesh with a little more fabric than needed, so that real folds form
#   bake    the game mesh takes the broad folds; the fine ones go into a normal map plus a fold-shading map
#   finish  smooth skin weights, turned-in hems, and the 'kitmask' distances the game's shader draws seams with
import bpy, bmesh, math
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

NTH = 144
TH = np.linspace(-np.pi, np.pi, NTH, endpoint=False)
MASK_RANGE = 0.06  # metres covered by the kitmask distance ramps (keep in step with kit.ts)


def bone_axis(b):
    """Head and unit direction in the rig's space (Bone.vector is relative to the parent, so not usable here)."""
    a = np.array(b.head_local); d = np.array(b.tail_local) - a
    return a, d / np.linalg.norm(d)


def sstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------- mesh <-> numpy
def get_co(me):
    a = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', a); return a.reshape(-1, 3)


def set_co(me, co):
    me.vertices.foreach_set('co', np.asarray(co, dtype=np.float32).ravel()); me.update()


def get_no(me):
    a = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('normal', a); return a.reshape(-1, 3)


class Lap:
    """Neighbour averaging on a mesh. Boundary vertices only average along the boundary, so hems keep their line."""
    def __init__(self, me):
        n = self.n = len(me.vertices)
        e = np.empty(len(me.edges) * 2, dtype=np.int64); me.edges.foreach_get('vertices', e); e = e.reshape(-1, 2)
        count = np.zeros(len(me.edges), dtype=int)
        le = np.empty(len(me.loops), dtype=np.int64); me.loops.foreach_get('edge_index', le); np.add.at(count, le, 1)
        be = e[count == 1]
        self.boundary = np.zeros(n, bool); self.boundary[be.ravel()] = True
        inner = e[count != 1]
        i = np.concatenate([inner[:, 0], inner[:, 1]]); j = np.concatenate([inner[:, 1], inner[:, 0]])
        keep = ~self.boundary[i]
        self.i = np.concatenate([i[keep], be[:, 0], be[:, 1]]); self.j = np.concatenate([j[keep], be[:, 1], be[:, 0]])
        self.deg = np.maximum(1, np.bincount(self.i, minlength=n)).astype(float)
        self.edges = e

    def avg(self, x):
        if x.ndim == 1: return np.bincount(self.i, x[self.j], self.n) / self.deg
        return np.stack([np.bincount(self.i, x[self.j, k], self.n) for k in range(x.shape[1])], 1) / self.deg[:, None]

    def smooth(self, x, n, lam=0.5):
        for _ in range(n): x = x + (self.avg(x) - x) * lam
        return x

    def taubin(self, x, n):
        for k in range(n * 2): x = x + (self.avg(x) - x) * (0.5 if k % 2 == 0 else -0.52)
        return x


def even_out(me, co, where):
    """The body mesh is very dense at the nipples and the navel, and cloth puckers there. Spread those vertices out."""
    L = Lap(me); a, b = L.edges[:, 0], L.edges[:, 1]; w = np.linalg.norm(co[a] - co[b], axis=1)
    m = (np.bincount(a, w, L.n) + np.bincount(b, w, L.n)) / np.maximum(1, np.bincount(a, minlength=L.n) + np.bincount(b, minlength=L.n))
    k = sstep(0.75, 0.5, m / np.median(m)) * where; k[L.boundary] = 0
    for _ in range(3): k = np.maximum(k, L.avg(k)) * where
    # along the surface only: smoothing alone would sink the cloth into the body there
    surf = BVHTree.FromPolygons([Vector(c) for c in co], [tuple(p.vertices) for p in me.polygons]); area = np.nonzero(k > 0.01)[0]
    for i in range(120):
        co = co + (L.avg(co) - co) * 0.5 * k[:, None]
        if i % 10 == 9:
            for v in area: co[v] = surf.find_nearest(Vector(co[v]))[0]
    return co, k


def iron_spots(co, dense, body, L, r=0.05, gap=0.004):
    """What still puckers where the body mesh was dense (nipples, navel) gets a smooth surface instead: depth as a
    quadratic function of x and z, fitted to the cloth around the spot and moved forward until it clears the skin."""
    bvh = BVHTree.FromPolygons([v.co for v in body.data.vertices], [tuple(p.vertices) for p in body.data.polygons])
    co = co.copy(); left = dense > 0.4; edge = np.zeros(len(co))
    while left.any():
        c = co[np.argmax(dense * left)]; near = left & (np.linalg.norm(co - c, axis=1) < r); c = co[near].mean(0); left &= np.linalg.norm(co - c, axis=1) >= r
        dist = np.hypot(co[:, 0] - c[0], co[:, 2] - c[2]); mine = np.abs(co[:, 1] - c[1]) < 0.08  # the front, not the back
        ring = mine & (dist > r * 0.7) & (dist < r * 1.5)
        q = lambda m: np.stack([np.ones(m.sum()), *(u := (co[m][:, [0, 2]] - c[[0, 2]]).T), u[0] ** 2, u[0] * u[1], u[1] ** 2], 1)
        fit = np.linalg.lstsq(q(ring), co[ring, 1], rcond=None)[0]; m = mine & (dist < r * 1.3)
        k = sstep(r * 1.3, r * 0.6, dist[m]); y = q(m) @ fit; lift = 0.0
        for p, yi, ki in zip(co[m], y, k):
            hit = bvh.ray_cast(Vector((p[0], c[1] - 0.1, p[2])), Vector((0, 1, 0)), 0.2)[0] if ki > 0.3 else None
            if hit is not None: lift = max(lift, yi - (hit.y - gap))
        co[m, 1] = co[m, 1] * (1 - k) + (y - lift) * k
        edge = np.maximum(edge, mine * sstep(r * 1.8, r * 1.4, dist))
        print('ironed spot at', c.round(3), f'moved forward {lift * 1000:.1f} mm')
    for _ in range(12): co = co + (L.avg(co) - co) * 0.5 * edge[:, None]  # no slivers along the edge of the patch
    return co


def bone_weights(ob, bones, unit=True):
    gi = {g.index: bones.index(g.name) for g in ob.vertex_groups if g.name in bones}
    W = np.zeros((len(ob.data.vertices), len(bones)))
    for v in ob.data.vertices:
        for g in v.groups:
            if g.group in gi: W[v.index, gi[g.group]] = g.weight
    return W / np.maximum(W.sum(1, keepdims=True), 1e-6) if unit else W


def set_bone_weights(ob, bones, W, limit=4):
    """Write weights back: real bones only, the strongest `limit` per vertex (the glTF maximum), normalised."""
    ob.vertex_groups.clear()
    order = np.argsort(-W, 1)[:, :limit]
    top = np.take_along_axis(W, order, 1); top[top < 0.01] = 0; top /= np.maximum(top.sum(1, keepdims=True), 1e-6)
    used = {int(b): ob.vertex_groups.new(name=bones[b]) for b in np.unique(order[top > 0])}
    for vi in range(len(W)):
        for b, w in zip(order[vi], top[vi]):
            if w > 0: used[int(b)].add([vi], float(w), 'REPLACE')


# ---------------------------------------------------------------- shape: tubes around the convex outline of the body
def hull_radius(p):
    """Radius of the convex hull of the 2D points p (centred) in the directions TH, from the support function."""
    phi = np.linspace(-np.pi, np.pi, 180, endpoint=False)
    h = (p @ np.stack([np.sin(phi), -np.cos(phi)])).max(0)  # angle 0 = -Y, the way the characters face
    c = np.cos(TH[:, None] - phi[None])
    return np.where(c > 0.05, h[None] / np.maximum(c, 0.05), 9).min(1)


def tube(p2, s, s_grid, band=0.016):
    """Convex outline of the points per slice: centres (n, 2) and radii (n, NTH). s = position along the tube."""
    C, R = [], []
    for s0 in s_grid:
        b = band
        while True:
            q = p2[np.abs(s - s0) < b]
            if len(q) >= 8 or b > 0.2: break
            b *= 1.5
        c = (q.min(0) + q.max(0)) / 2; C.append(c); R.append(hull_radius(q - c))
    return np.array(C), np.array(R)


def blur(R, n, wrap=True):
    for _ in range(n):
        R = (np.roll(R, 1, 1) + 2 * R + np.roll(R, -1, 1)) / 4
        P = np.pad(R, ((1, 1), (0, 0)), 'edge'); R = (P[:-2] + 2 * P[1:-1] + P[2:]) / 4
    return R


def blur1(c, n):
    for _ in range(n):
        P = np.pad(c, ((1, 1), (0, 0)), 'edge'); c = (P[:-2] + 2 * P[1:-1] + P[2:]) / 4
    return c


def on_tube(p2, s, s_grid, C, R):
    """Move the 2D points radially onto the tube."""
    f = np.clip((s - s_grid[0]) / (s_grid[1] - s_grid[0]), 0, len(s_grid) - 1.001); i = f.astype(int); f = (f - i)[:, None]
    c = C[i] * (1 - f) + C[i + 1] * f
    d = p2 - c; th = np.arctan2(d[:, 0], -d[:, 1])
    g = (th + np.pi) / (2 * np.pi) * NTH; k = np.floor(g).astype(int); g = g - k; k0, k1 = k % NTH, (k + 1) % NTH
    r = (R[i, k0] * (1 - g) + R[i, k1] * g) * (1 - f[:, 0]) + (R[i + 1, k0] * (1 - g) + R[i + 1, k1] * g) * f[:, 0]
    return c + np.stack([np.sin(th), -np.cos(th)], 1) * r[:, None]


def hang(R, ds, slope):
    """From the top down: cloth falls from the widest place above it, moving in by at most `slope` per metre."""
    R = R.copy()
    for i in range(1, len(R)): R[i] = np.maximum(R[i], R[i - 1] - slope * ds)
    return R


def shape_jersey(co, no, arm, B, hem_z, waist_z, form=False):
    """form=True: the dress form under it, i.e. the convex body itself without ease."""
    e = 0.0 if form else 1.0
    top = B['upperarm_l'].head_local.z
    torso = arm < 0.12
    zg = np.arange(top + 0.02, hem_z - 0.02, -0.01)
    C, R = tube(co[torso][:, :2], co[torso][:, 2], zg)
    C[:, 0] = 0; C = blur1(C, 8)
    R = R + 0.020 * sstep(waist_z + 0.07, waist_z - 0.03, zg)[:, None]  # room for the shorts underneath
    ease = 0.019 + 0.006 * sstep(top - 0.10, top - 0.30, zg)[:, None]
    R = blur(R, 6) + 0.006 if form else blur(hang(blur(R, 3) + ease, 0.01, 0.30), 6)
    p = on_tube(co[:, :2], co[:, 2], zg, C, R)
    k = (sstep(top - 0.02, top - 0.13, co[:, 2]) * (1 - sstep(0.08, 0.45, arm)))[:, None]
    out = co + no * 0.010 * e
    # sleeves: a cone around the upper arm that opens towards the hem
    for s in 'lr':
        a, d = bone_axis(B[f'upperarm_{s}'])
        side = (co[:, 0] > 0) == (s == 'l')
        X = np.cross(d, [0, 1.0, 0]); X /= np.linalg.norm(X); Y = np.cross(d, X)
        rel = co - a; t = rel @ d; p2 = np.stack([rel @ X, rel @ Y], 1)
        sel = side & (arm > 0.5)  # the bone does not run through the middle of the arm, so centre on the arm itself
        tg = np.arange(0.03, t[sel].max() + 0.02, 0.01)
        C, R = tube(p2[sel], t[sel], tg)
        if not form: R = np.maximum(R + 0.012 + 0.014 * sstep(0.02, 0.14, tg)[:, None], 0.052 + 0.006 * sstep(0.02, 0.14, tg)[:, None])
        r2 = on_tube(p2, t, tg, blur1(C, 2), blur(R, 3))
        q = a + t[:, None] * d + r2[:, :1] * X + r2[:, 1:] * Y
        w = (sstep(0.3, 0.8, arm) * side)[:, None]
        out = out * (1 - w) + q * w
    new = out.copy(); new[:, :2] = out[:, :2] * (1 - k) + p * k
    return new


def shape_shorts(co, no, B, waist_z, form=False):
    e = 0.0 if form else 1.0
    crotch = co[np.abs(co[:, 0]) < 0.012][:, 2].min()
    out = co + no * 0.010 * e
    zg = np.arange(waist_z + 0.02, crotch - 0.03, -0.01)
    C, R = tube(co[:, :2], co[:, 2], zg)
    C[:, 0] = 0; C = blur1(C, 6)
    ease = 0.004 + 0.012 * sstep(waist_z - 0.02, waist_z - 0.10, zg)[:, None]
    R = blur(R, 4) + 0.003 if form else blur(hang(blur(R, 3) + ease, 0.01, 0.35), 4)
    k = sstep(crotch + 0.015, crotch + 0.07, co[:, 2])[:, None]
    hips = out.copy(); hips[:, :2] = on_tube(co[:, :2], co[:, 2], zg, C, R)
    legs = out.copy()
    for s, sg in (('l', 1), ('r', -1)):
        a, d = bone_axis(B[f'thigh_{s}'])
        X = np.array([1.0, 0, 0]); X -= d * X.dot(d); X /= np.linalg.norm(X); Y = np.cross(X, d) * -1
        if Y[1] < 0: Y = -Y
        m = co[:, 0] * sg > -1e-4
        rel = co - a; t = rel @ d; p2 = np.stack([rel @ X, rel @ Y], 1)
        tg = np.arange(0.04, t[m].max() + 0.03, 0.01)
        sel = m & (co[:, 2] < crotch + 0.10)
        C, R = tube(p2[sel], t[sel], tg)
        ease = 0.014 + 0.018 * sstep(0.08, t[m].max(), tg)[:, None]
        R = blur(R, 3) if form else blur(hang(blur(R, 2) + ease, 0.01, 0.10), 4)
        q = on_tube(p2, t, tg, blur1(C, 4), R)
        full = a + t[:, None] * d + q[:, :1] * X + q[:, 1:] * Y
        full[:, 0] = sg * np.maximum(full[:, 0] * sg, 0.004)  # the legs never cross each other
        legs = np.where(m[:, None], full, legs)
    new = legs * (1 - k) + hips * k
    if not form:  # a loose seat: the crotch seam hangs a little below the body
        near = sstep(0.07, 0.0, np.abs(co[:, 0])) * sstep(crotch + 0.07, crotch + 0.01, co[:, 2])
        new[:, 2] -= 0.022 * near
    return new


# ---------------------------------------------------------------- drape
def add_levels(ob, levels, kind):
    m = ob.modifiers.new('sub', 'SUBSURF'); m.subdivision_type = kind; m.levels = m.render_levels = levels
    m.boundary_smooth = 'ALL'; m.uv_smooth = 'NONE'
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_move_to_index(modifier='sub', index=0); bpy.ops.object.modifier_apply(modifier='sub')


def dress_form(ob, co, name='kit_form'):
    """A smooth, convex stand-in for the body to drape over. On the real body cloth catches in the navel, on the
    bust and between the buttocks, and it is a much denser mesh."""
    f = ob.copy(); f.data = ob.data.copy(); f.name = name; f.modifiers.clear()
    bpy.context.collection.objects.link(f)
    set_co(f.data, Lap(f.data).taubin(co, 12))
    bm = bmesh.new(); bm.from_mesh(f.data)  # go on past the hems, or the cloth hangs over the edge and gets nicked
    todo = {e for e in bm.edges if e.is_boundary}; step = {}
    edges = list(todo)
    while todo:  # one opening at a time: straight on along its own axis, not flaring with the cloth
        st = [todo.pop()]; loop = set()
        while st:
            e = st.pop(); loop.update(e.verts)
            for n in [n for v in e.verts for n in v.link_edges if n in todo]: todo.discard(n); st.append(n)
        d = sum(((v.co - e.other_vert(v).co).normalized() for v in loop for e in v.link_edges if not e.is_boundary), Vector()).normalized()
        for v in loop: step[tuple(v.co)] = d * 0.07
    new = bmesh.ops.extrude_edge_only(bm, edges=edges)['geom']
    for v in new:
        if isinstance(v, bmesh.types.BMVert): v.co += step[tuple(v.co)]
    bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if e.calc_length() > 0.05], cuts=2, use_grid_fill=True)
    bm.to_mesh(f.data); bm.free()
    return f


def simulate(ob, colliders, pin, extra=0.05, frames=45, bending=0.12, self_collide=False):
    """Blender cloth: hold the vertices by `pin` (0..1), let the rest settle on the colliders under gravity.
    `extra` = how much larger the fabric is than its shape; the surplus is what makes the folds."""
    sc = bpy.context.scene; sc.frame_set(1)
    g = ob.vertex_groups.new(name='pin')
    for i in np.nonzero(pin > 0)[0]: g.add([int(i)], float(pin[i]), 'REPLACE')
    stiff = sstep(0.022, 0.012, hem_distance(ob.data, Lap(ob.data)))  # a sewn hem is double cloth: it bends less
    s = ob.vertex_groups.new(name='stiff')
    for i in np.nonzero(stiff > 0)[0]: s.add([int(i)], float(stiff[i]), 'REPLACE')
    mods = []
    for c in colliders:
        mods.append((c, c.modifiers.new('kit_collision', 'COLLISION')))
        c.collision.thickness_outer = 0.003; c.collision.cloth_friction = 6
    cm = ob.modifiers.new('cloth', 'CLOTH')
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_move_to_index(modifier='cloth', index=0)
    st = cm.settings
    st.quality = 5; st.mass = 0.12; st.air_damping = 2.5
    st.tension_stiffness = st.compression_stiffness = 18; st.shear_stiffness = 6; st.bending_stiffness = bending
    st.tension_damping = st.compression_damping = 8
    st.vertex_group_mass = 'pin'; st.pin_stiffness = 1.0; st.shrink_min = -extra
    st.vertex_group_bending = 'stiff'; st.bending_stiffness_max = bending * 12
    cs = cm.collision_settings; cs.collision_quality = 2; cs.distance_min = 0.003
    cs.use_self_collision = self_collide; cs.self_distance_min = 0.002
    cm.point_cache.frame_start, cm.point_cache.frame_end = 1, frames
    for f in range(1, frames + 1): sc.frame_set(f)
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_apply(modifier='cloth')
    for c, m in mods: c.modifiers.remove(m)
    for n in ('pin', 'stiff'): ob.vertex_groups.remove(ob.vertex_groups[n])
    sc.frame_set(1)


# ---------------------------------------------------------------- UVs and baking
def unwrap(ob, label):
    """Fresh UVs, cut like a sewing pattern: seams wherever the per-face label changes. Every pattern piece stands
    upright (up the garment = +v) at one common scale, so a tiling weave runs the same way all over."""
    me = ob.data
    while len(me.uv_layers) > 1: me.uv_layers.remove(me.uv_layers[-1])
    if not me.uv_layers: me.uv_layers.new(name='UVMap')
    me.uv_layers[0].name = 'UVMap'
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
    for e in bm.edges: e.seam = len({int(label[f.index]) for f in e.link_faces}) > 1
    for f in bm.faces: f.select = True
    bm.to_mesh(me); bm.free()
    bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True); bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='ANGLE_BASED', margin=0.01); bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale(); bpy.ops.object.mode_set(mode='OBJECT')
    bm = bmesh.new(); bm.from_mesh(me); uvl = bm.loops.layers.uv[0]; seen = set()
    for f0 in bm.faces:
        if f0 in seen: continue
        isl, st = [], [f0]; seen.add(f0)
        while st:
            f = st.pop(); isl.append(f)
            for e in f.edges:
                if e.seam: continue
                for g in e.link_faces:
                    if g not in seen: seen.add(g); st.append(g)
        L = [l for f in isl for l in f.loops]
        uv = np.array([l[uvl].uv for l in L]); z = np.array([l.vert.co.z for l in L]); c = uv.mean(0)
        g = np.linalg.lstsq(uv - c, z - z.mean(), rcond=None)[0]; a = math.pi / 2 - math.atan2(g[1], g[0])
        uv = (uv - c) @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
        for l, p in zip(L, uv): l[uvl].uv = p
    bm.to_mesh(me); bm.free()
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=False, margin=0.012); bpy.ops.object.mode_set(mode='OBJECT')


def fold_shade(me, L):
    """1 on open cloth, darker down in the folds: how far a vertex lies below the smoothed surface, at two scales."""
    co, no = get_co(me), get_no(me)
    fine = ((L.smooth(co, 12) - co) * no).sum(1); broad = ((L.smooth(co, 90) - co) * no).sum(1)
    v = np.clip(fine / 0.0016, -0.6, 1) * 0.5 + np.clip(broad / 0.007, -0.6, 1) * 0.5
    v[L.boundary] = 0
    return np.clip(0.93 - 0.34 * L.smooth(v, 2), 0.5, 1)


def bake(low, hi, mat, size):
    """Bake hi -> low: tangent-space normals and the fold shading. They end up as ordinary textures on `mat`.
    No ray casting: under the arms and in deep folds a ray finds the wrong layer of cloth. `hi` is `low` subdivided,
    vertex for vertex, so the values are worked out per vertex and only painted into the UV layout."""
    sc = bpy.context.scene; me = low.data
    flat = low.copy(); flat.data = me.copy(); bpy.context.collection.objects.link(flat)
    a = flat.data.color_attributes.new('ln', 'FLOAT_COLOR', 'POINT')  # the normals the game will interpolate
    a.data.foreach_set('color', np.c_[get_no(me), np.ones(len(me.vertices))].astype(np.float32).ravel())
    add_levels(flat, 1, 'SIMPLE')
    fm = flat.data; assert len(fm.vertices) == len(hi.data.vertices)
    N = np.empty(len(fm.vertices) * 4); fm.color_attributes['ln'].data.foreach_get('color', N); N = N.reshape(-1, 4)[:, :3]
    N /= np.linalg.norm(N, axis=1, keepdims=True)
    P, n = get_co(fm), get_no(hi.data)
    lv = np.empty(len(fm.loops), dtype=np.int64); fm.loops.foreach_get('vertex_index', lv)
    uv = np.empty(len(fm.loops) * 2); fm.uv_layers[0].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    q = lv.reshape(-1, 4); p, u = P[q], uv.reshape(-1, 4, 2)  # a subdivided mesh is all quads
    e1, e2 = p[:, 2] - p[:, 0], p[:, 3] - p[:, 1]; d1, d2 = u[:, 2] - u[:, 0], u[:, 3] - u[:, 1]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]; det = np.where(np.abs(det) < 1e-12, 1e-12, det)[:, None]
    T = np.repeat((e1 * d2[:, 1:] - e2 * d1[:, 1:]) / det, 4, 0); Bt = np.repeat((e2 * d1[:, :1] - e1 * d2[:, :1]) / det, 4, 0)
    Nl, nl = N[lv], n[lv]
    unit = lambda x: x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-12)
    T = unit(T - Nl * (T * Nl).sum(1, keepdims=True)); Bt = unit(Bt - Nl * (Bt * Nl).sum(1, keepdims=True))
    ts = np.stack([(nl * T).sum(1), (nl * Bt).sum(1), np.maximum((nl * Nl).sum(1), 0.25)], 1); ts = unit(ts) * 0.5 + 0.5
    s = fold_shade(hi.data, Lap(hi.data))[lv]
    data = {'normal': (ts, 'Non-Color'), 'folds': (np.stack([s, s, s], 1), 'sRGB')}

    em = bpy.data.materials.new('bake_flat'); em.use_nodes = True; et = em.node_tree; et.nodes.clear()
    at = et.nodes.new('ShaderNodeAttribute'); at.attribute_name = 'val'; e = et.nodes.new('ShaderNodeEmission'); o = et.nodes.new('ShaderNodeOutputMaterial')
    et.links.new(at.outputs['Color'], e.inputs['Color']); et.links.new(e.outputs[0], o.inputs['Surface'])
    fm.materials.clear(); fm.materials.append(em); val = fm.color_attributes.new('val', 'FLOAT_COLOR', 'CORNER')
    nt = mat.node_tree; bsdf = next(x for x in nt.nodes if x.type == 'BSDF_PRINCIPLED'); tex = {}
    eng = sc.render.engine; sc.render.engine = 'CYCLES'; sc.cycles.samples = 4; sc.cycles.use_denoising = False
    bpy.ops.object.select_all(action='DESELECT'); flat.select_set(True); bpy.context.view_layer.objects.active = flat
    flat.hide_render = False
    for kind, (x, cs) in data.items():
        old = bpy.data.images.get(f'{mat.name}_{kind}')
        if old: bpy.data.images.remove(old)
        img = bpy.data.images.new(f'{mat.name}_{kind}', size, size, alpha=False); img.colorspace_settings.name = cs
        val.data.foreach_set('color', np.c_[x, np.ones(len(x))].astype(np.float32).ravel()); fm.update()
        target = et.nodes.new('ShaderNodeTexImage'); target.image = img; et.nodes.active = target
        bpy.ops.object.bake(type='EMIT', margin=12, use_clear=True, target='IMAGE_TEXTURES')
        img.pack(); tex[kind] = nt.nodes.new('ShaderNodeTexImage'); tex[kind].image = img
    sc.render.engine = eng
    nm = nt.nodes.new('ShaderNodeNormalMap'); nm.uv_map = 'UVMap'
    nt.links.new(tex['normal'].outputs['Color'], nm.inputs['Color']); nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    nt.links.new(tex['folds'].outputs['Color'], bsdf.inputs['Base Color'])
    bpy.data.objects.remove(flat, do_unlink=True); bpy.data.materials.remove(em)


# ---------------------------------------------------------------- finish
def hem_distance(me, L):
    """Distance along the surface to the nearest open edge, up to MASK_RANGE."""
    co = get_co(me); a, b = L.edges[:, 0], L.edges[:, 1]; w = np.linalg.norm(co[a] - co[b], axis=1)
    d = np.where(L.boundary, 0.0, 9.0)
    for _ in range(40):
        n = d.copy(); np.minimum.at(n, a, d[b] + w); np.minimum.at(n, b, d[a] + w)
        if np.allclose(n, d): break
        d = n
    return L.smooth(np.minimum(d, MASK_RANGE * 1.5), 2)


def seam_distance(me, L, field, level):
    """Signed distance to where a smooth per-vertex field crosses `level` (positive above it)."""
    co = get_co(me); f = L.smooth(field, 6)
    a, b = L.edges[:, 0], L.edges[:, 1]; g = np.abs(f[a] - f[b]) / np.maximum(1e-5, np.linalg.norm(co[a] - co[b], axis=1))
    m = np.zeros(L.n); np.maximum.at(m, a, g); np.maximum.at(m, b, g)
    return (f - level) / np.maximum(L.smooth(m, 6), 0.8)


def write_mask(me, seam, hem, pit=None):
    """Vertex colour for the game's shader. R: signed distance to the armhole seam (0.5 = on it, more = sleeve),
    G: distance to the nearest hem, B: how deep in the armpit (0..1). Distances, not colours, so the shader gets crisp edges and stitches from few vertices."""
    a = me.color_attributes.get('kitmask') or me.color_attributes.new('kitmask', 'FLOAT_COLOR', 'POINT')
    c = np.stack([np.clip(0.5 + seam / (2 * MASK_RANGE), 0, 1), np.clip(hem / MASK_RANGE, 0, 1), np.zeros(len(hem)) if pit is None else pit, np.ones(len(hem))], 1)
    a.data.foreach_set('color', c.astype(np.float32).ravel()); me.color_attributes.active_color = a
    me.color_attributes.render_color_index = me.color_attributes.active_color_index  # the one the glTF exporter takes


def turn_hems(ob, width=0.018, thick=0.0025):
    """Fold the open edges inwards, like a sewn hem: gives the cloth visible thickness without a second full layer."""
    bm = bmesh.new(); bm.from_mesh(ob.data); bm.normal_update()
    kl = bm.verts.layers.int.new('ring')  # before any vertex is looked up: adding a layer invalidates them
    cl = bm.verts.layers.float_color.get('kitmask')
    edges = [e for e in bm.edges if e.is_boundary]
    ring = {v for e in edges for v in e.verts}
    info = {}
    for v in ring:
        inner = [e.other_vert(v) for e in v.link_edges if not e.is_boundary]
        d = sum((o.co - v.co for o in inner), Vector())
        d = d - v.normal * d.dot(v.normal)
        info[v] = (v.normal.copy(), d.normalized() if d.length > 1e-6 else Vector())
    key = {v: k for k, v in enumerate(ring)}; vals = [info[v] for v in ring]
    for v, k in key.items(): v[kl] = k + 1
    for step in (0, 1):
        ret = bmesh.ops.extrude_edge_only(bm, edges=edges)['geom']
        for v in (g for g in ret if isinstance(g, bmesh.types.BMVert)):
            n, d = vals[v[kl] - 1]
            v.co += -n * thick + d * 0.001 if step == 0 else d * width - n * 0.001
            if cl is not None: v[cl] = (v[cl][0], 0.0, v[cl][2], 1.0)
        edges = [g for g in ret if isinstance(g, bmesh.types.BMEdge) and g.is_boundary]
    bm.verts.layers.int.remove(kl)
    for f in bm.faces: f.smooth = True
    bm.to_mesh(ob.data); bm.free(); ob.data.update()


def face_centres(me):
    a = np.empty(len(me.polygons) * 3); me.polygons.foreach_get('center', a); return a.reshape(-1, 3)


def vert_to_face(me, x):
    return np.array([x[list(p.vertices)].mean() for p in me.polygons])


def fine_copy(low):
    hi = low.copy(); hi.data = low.data.copy(); hi.name = low.name + '_hi'
    bpy.context.collection.objects.link(hi)
    add_levels(hi, 1, 'SIMPLE')
    return hi


def drape(low, colliders, pin, extra, bending, frames=(40, 14), self_collide=False):
    """Two passes: the broad drape on the game mesh, then a short run on a mesh twice as fine for the small folds."""
    simulate(low, colliders, pin(get_co(low.data)), extra=extra, frames=frames[0], bending=bending, self_collide=self_collide)
    hi = low.copy(); hi.data = low.data.copy(); hi.name = low.name + '_hi'
    bpy.context.collection.objects.link(hi); add_levels(hi, 1, 'CATMULL_CLARK')
    simulate(hi, colliders, pin(get_co(hi.data)), extra=extra * 0.5, frames=frames[1], bending=bending * 0.4)
    return hi


def clear_body(ob, body, where, gap=0.004):
    """Lift cloth that ended up inside the body back out of it, softly, where `where` (0..1) allows."""
    bvh = BVHTree.FromPolygons([v.co for v in body.data.vertices], [tuple(p.vertices) for p in body.data.polygons])
    co = get_co(ob.data); L = Lap(ob.data)
    for _ in range(6):
        push = np.zeros_like(co); n_in = 0
        for i in np.nonzero(where > 0.05)[0]:
            p, n, _, dist = bvh.find_nearest(Vector(co[i]), 0.06)
            if p is None: continue
            s = (Vector(co[i]) - p).dot(n)
            if s < gap: push[i] = np.array(p + n * gap) - co[i]; n_in += s < gap * 0.5
        if not n_in: break
        soft = L.smooth(push, 3); keep = np.linalg.norm(push, axis=1) > 0
        co = co + np.where(keep[:, None], push, soft)
    set_co(ob.data, co)


def settle(low, hi, k=0.5):
    """The game mesh takes the draped shape, slightly low-passed so the folds it can't resolve are left to the bake."""
    co = get_co(hi.data); L = Lap(hi.data)
    w = sstep(0.022, 0.004, hem_distance(hi.data, L))[:, None]  # iron the hems
    co = co * (1 - w) + L.smooth(co, 14) * w; set_co(hi.data, co)
    s = L.smooth(co, 2)
    s = np.where(L.boundary[:, None], co, co * (1 - k) + s * k)
    set_co(low.data, s[:len(low.data.vertices)])


def finish(ob, hi, bones, label, seam=None, smooth=10, size=1024, pit=None):
    me = ob.data; L = Lap(me)
    for p in me.polygons: p.use_smooth = True
    for p in hi.data.polygons: p.use_smooth = True
    unwrap(ob, label)
    bake(ob, hi, me.materials[0], size)
    W = bone_weights(ob, bones); W = L.smooth(W, smooth); set_bone_weights(ob, bones, W)
    write_mask(me, seam if seam is not None else np.full(L.n, -1.0), hem_distance(me, L), pit)
    bpy.data.objects.remove(hi, do_unlink=True)
    turn_hems(ob)


def under_cloth(body, pieces, margin):
    """Body vertices under a garment, at least `margin` in from its hems."""
    for ob in pieces:
        me = ob.data; col = me.color_attributes['kitmask'].data
        kd = KDTree(len(me.vertices))
        for v in me.vertices: kd.insert(v.co, v.index)
        kd.balance()
        bvh = BVHTree.FromPolygons([v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
        for v in body.data.vertices:
            p, n, _, d = bvh.find_nearest(v.co, 0.09)
            if p is None or col[kd.find(p)[1]].color[1] * MASK_RANGE <= margin: continue
            out = d if (v.co - p).dot(n) > 0 else -d
            if out < 0.03: yield v.index  # farther out it is another body part, e.g. the arm beside the jersey


def visible_share(body, pieces, verts, rays=128):
    """Per vertex: the share of all directions from which it can be seen, past both the clothes and the body."""
    V, F = [], []
    for ob in pieces + [body]:
        n = len(V); V += [v.co.copy() for v in ob.data.vertices]; F += [tuple(i + n for i in p.vertices) for p in ob.data.polygons]
    bvh = BVHTree.FromPolygons(V, F)
    k = np.arange(rays) + 0.5; a, b = np.arccos(1 - 2 * k / rays), np.pi * (1 + 5 ** 0.5) * k
    D = [Vector(x) for x in np.stack([np.cos(b) * np.sin(a), np.sin(b) * np.sin(a), np.cos(a)], 1)]
    out = {}
    for i in verts:
        v = body.data.vertices[i]
        out[i] = sum(bvh.ray_cast(v.co + v.normal * 0.001, d, 3)[0] is None for d in D if d.dot(v.normal) > 0.05) / rays
    return out


def remove_covered_skin(body, pieces, margin=0.035):
    """Delete the skin nobody should ever see, so that it can't poke through when the cloth moves differently from
    the body. Stops the build if a garment doesn't cover the body: these characters are for a children's game."""
    pieces = list(pieces); found = set(under_cloth(body, pieces, margin))
    seen = visible_share(body, pieces, found); bare = [i for i, s in seen.items() if s > 0.20]  # looking up a sleeve gives about 0.1, a hole 0.45
    print('skin under the kit:', len(found), 'vertices, most visible', f'{max(seen.values()):.0%}')
    if bare: raise RuntimeError(f'{len(bare)} skin vertices show through the kit, e.g. at {tuple(round(x, 3) for x in body.data.vertices[bare[0]].co)}')
    # just inside the openings, what can be seen up a sleeve or a leg stays, with a border of one vertex around it
    deep = set(under_cloth(body, pieces, 0.058)); keep = {i for i, s in seen.items() if s > 0.02}
    keep |= {b for a, b in (e.vertices for e in body.data.edges) if a in keep} | {a for a, b in (e.vertices for e in body.data.edges) if b in keep}
    gone = found - (keep - deep)
    bm = bmesh.new(); bm.from_mesh(body.data); bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(v.index in gone for v in f.verts)], context='FACES_ONLY')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(body.data); bm.free()
    private = {g.index for g in body.vertex_groups if g.name in ('nipple', 'nippleTip', 'genitals')}
    left = [v.index for v in body.data.vertices if any(g.group in private and g.weight > 0.01 for g in v.groups)]
    if left: raise RuntimeError(f'{len(left)} vertices that must be under the kit are still there')
    if len(private) < 2: raise RuntimeError('the body has lost the vertex groups this check needs')


ARM = ('upperarm_', 'lowerarm_', 'hand_', 'thumb_', 'index_', 'middle_', 'ring_', 'pinky_')


def make_jersey(ob, body, rig, hem_z, waist_z):
    B = rig.data.bones; bones = [b.name for b in B if b.use_deform]
    me = ob.data
    armw = lambda o: bone_weights(o, bones)[:, [i for i, b in enumerate(bones) if b.startswith(ARM)]].sum(1)
    co, no, arm = get_co(me), get_no(me), armw(ob)
    front = sstep(0.0, -0.4, no[:, 1]) * sstep(0.03, 0.0, arm)
    form = dress_form(ob, even_out(me, shape_jersey(co, no, arm, B, hem_z, waist_z, form=True), front)[0])
    new, dense = even_out(me, Lap(me).taubin(shape_jersey(co, no, arm, B, hem_z, waist_z), 10), front)
    set_co(me, new); g = ob.vertex_groups.new(name='dense')
    for i in np.nonzero(dense > 0.01)[0]: g.add([int(i)], float(dense[i]), 'REPLACE')
    add_levels(ob, 1, 'CATMULL_CLARK')
    top = B['upperarm_l'].head_local.z; nk = np.array(B['neck_01'].head_local)
    pin = lambda co: np.maximum(sstep(top + 0.03, top + 0.06, co[:, 2]), sstep(0.125, 0.10, np.linalg.norm(co - nk, axis=1)))
    hi = drape(ob, [form], pin, extra=0.04, bending=0.15, self_collide=True)
    bpy.data.objects.remove(form, do_unlink=True)
    LH = Lap(hi.data); set_co(hi.data, iron_spots(get_co(hi.data), bone_weights(hi, ['dense'], unit=False)[:, 0] * (hem_distance(hi.data, LH) > 0.07), body, LH))
    clear_body(hi, body, LH.smooth(armw(hi), 6))
    settle(ob, hi)
    a = armw(ob); L = Lap(me); arm = L.smooth(a, 6)
    c = face_centres(me); fa = vert_to_face(me, arm) > 0.5
    front = vert_to_face(me, get_no(me)[:, 1]) < 0
    label = front * 1 + fa * 2 + (fa & (c[:, 0] > 0)) * 4
    seam = seam_distance(me, L, a, 0.5); co = get_co(me); pit = np.zeros(L.n)
    for s in (1, -1):  # the armpit is the lowest point of the armhole
        on = np.nonzero((np.abs(seam) < 0.01) & (co[:, 0] * s > 0))[0]; p = co[on[co[on, 2].argmin()]]
        pit = np.maximum(pit, sstep(0.17, 0.05, np.linalg.norm(co - p, axis=1)))
    finish(ob, hi, bones, label, seam=seam, smooth=16, pit=pit)


def lay_over(ob, under, rig, hem_z, reach=0.15):
    """Cloth that lies on another garment moves with it: towards its hem the jersey takes over the weights of the shorts
    below, so a raised or spread thigh carries the hem along instead of coming through it."""
    bones = [b.name for b in rig.data.bones if b.use_deform]; me = ob.data; co = get_co(me)
    W, U = bone_weights(ob, bones), bone_weights(under, bones)
    kd = KDTree(len(U))
    for v in under.data.vertices: kd.insert(v.co, v.index)
    kd.balance()
    T = np.empty_like(W)
    for i, c in enumerate(co):
        near = kd.find_n(Vector(c), 6); w = np.array([1 / (d + 0.005) for _, _, d in near]); T[i] = (U[[j for _, j, _ in near]] * w[:, None]).sum(0) / w.sum()
    k = sstep(hem_z + reach, hem_z + 0.03, co[:, 2])[:, None]
    set_bone_weights(ob, bones, Lap(me).smooth(W * (1 - k) + T * k, 4))


def make_shorts(ob, rig, waist_z):
    B = rig.data.bones; bones = [b.name for b in B if b.use_deform]
    me = ob.data
    co, no = get_co(me), get_no(me)
    form = dress_form(ob, shape_shorts(co, no, B, waist_z, form=True))
    set_co(me, Lap(me).taubin(shape_shorts(co, no, B, waist_z), 8))
    add_levels(ob, 1, 'CATMULL_CLARK')
    hi = drape(ob, [form], lambda co: sstep(waist_z - 0.05, waist_z - 0.02, co[:, 2]), extra=0.05, bending=0.25)
    bpy.data.objects.remove(form, do_unlink=True)
    settle(ob, hi)
    c = face_centres(me); front = vert_to_face(me, get_no(me)[:, 1]) < 0
    finish(ob, hi, bones, front * 1 + (c[:, 0] > 0) * 2, smooth=8)


def make_socks(ob, body, rig, top_z):
    """Knee socks: snug knit with a folded cuff and a few soft wrinkles where the fabric gathers above the shoe."""
    B = rig.data.bones; bones = [b.name for b in B if b.use_deform]
    me = ob.data
    co = get_co(me)
    push = 0.006 * sstep(0.105, 0.14, co[:, 2])  # not inside the shoe
    L = Lap(me); set_co(me, L.taubin(co + get_no(me) * push[:, None], 4))
    add_levels(ob, 1, 'CATMULL_CLARK')
    clear_body(ob, body, sstep(0.15, 0.20, get_co(me)[:, 2]))
    no = get_no(me)
    hi = fine_copy(ob); hc = get_co(hi.data); hn = get_no(hi.data)
    LH = Lap(hi.data); z = hc[:, 2]; sgn = np.sign(hc[:, 0])
    ang = np.arctan2(hc[:, 0] - sgn * 0.155, hc[:, 1])
    gather = sstep(0.26, 0.12, z) * sstep(0.05, 0.10, z)
    phase = z * 2 * np.pi / 0.021 + 1.3 * np.sin(ang * 2 + sgn) + 0.8 * np.sin(ang * 3 + z * 40)
    d = 0.0016 * np.sin(phase) * gather * (0.6 + 0.4 * np.sin(ang + sgn * 2))
    d += 0.0012 * sstep(top_z - 0.046, top_z - 0.041, z)  # the folded cuff
    set_co(hi.data, hc + hn * LH.smooth(d, 1)[:, None])
    c = face_centres(me); front = vert_to_face(me, no[:, 1]) < 0
    finish(ob, hi, bones, front * 1 + (c[:, 0] > 0) * 2, smooth=2, size=512)


def split_shoe_socks(shoes):
    """The MPFB sports shoes come with a stub of sock in a fixed colour. Cut it loose so it can join the kit socks.
    It is recognised as the loose parts that reach well above the shoe itself. Returns an object, or None."""
    me = shoes.data; bm = bmesh.new(); bm.from_mesh(me); seen, parts = set(), []
    for v0 in bm.verts:
        if v0 in seen: continue
        comp, st = [], [v0]; seen.add(v0)
        while st:
            v = st.pop(); comp.append(v)
            for e in v.link_edges:
                o = e.other_vert(v)
                if o not in seen: seen.add(o); st.append(o)
        parts.append(comp)
    sole = min(v.co.z for v in bm.verts)
    stub = [p for p in parts if max(v.co.z for v in p) > sole + 0.19 and min(v.co.z for v in p) > sole + 0.02]
    if not stub or len(stub) == len(parts): bm.free(); return None
    keep = {v for p in stub for v in p}
    ob = shoes.copy(); ob.data = me.copy(); bpy.context.collection.objects.link(ob)
    b2 = bmesh.new(); b2.from_mesh(me); b2.verts.ensure_lookup_table()
    idx = {v.index for v in keep}
    bmesh.ops.delete(b2, geom=[v for v in b2.verts if v.index not in idx], context='VERTS'); b2.to_mesh(ob.data); b2.free()
    bmesh.ops.delete(bm, geom=list(keep), context='VERTS'); bm.to_mesh(me); bm.free()
    if ob.data.shape_keys: ob.shape_key_clear()
    return ob


def join_sock_stubs(ob, stub):
    """Weld the stubs from the shoes to the bottom of the socks, so each leg is one continuous sock into the shoe."""
    zc = min(v.co.z for v in ob.data.vertices) + 0.012
    for o, z, no in ((ob, zc, -1), (stub, zc - 0.016, 1)):
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, z), plane_no=(0, 0, no), dist=1e-5, clear_outer=True)
        bm.to_mesh(o.data); bm.free()
    stub.data.materials.clear(); stub.data.materials.append(ob.data.materials[0])
    for p in stub.data.polygons: p.material_index = 0
    stub.data.uv_layers[0].name = ob.data.uv_layers[0].name
    bpy.ops.object.select_all(action='DESELECT'); stub.select_set(True); ob.select_set(True)
    bpy.context.view_layer.objects.active = ob; bpy.ops.object.join()
    bm = bmesh.new(); bm.from_mesh(ob.data)
    for sg in (1, -1):
        ring = [e for e in bm.edges if e.is_boundary and all(v.co.x * sg > 0 and abs(v.co.z - zc + 0.008) < 0.0095 for v in e.verts)]
        bmesh.ops.bridge_loops(bm, edges=ring)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data); bm.free()
