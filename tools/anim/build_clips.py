# Retargets CMU motion capture (BVH) onto the MPFB `game_engine` rig and exports the clip library. Runs *inside*
# Blender (sent over the MCP add-on socket by tools/keeper/bl.py), with a keeper already built in the scene
# (tools/keeper/build.py <char>), because the rig and the skinned meshes are used to ground the clips.
#
#   python3 tools/keeper/bl.py tools/anim/build_clips.py SPEC=clips.spec.json            # retarget only
#   ... PREVIEW=<dir> [ONLY=a,b] [VIEW=front|side]                                      # + frame strips
#   ... EXPORT=1                                                                        # + tools/anim/out/clips.raw.glb + manifest
#
# The retarget is analytic (no constraints): every mapped bone gets the source bone's world-space rotation delta,
# corrected for the different rest poses (CMU is a T-pose, game_engine an A-pose) by first aligning the target bone
# to the source rest direction. The pelvis follows the source hip joints, then each clip is lifted onto the floor
# using Anna's skinned mesh.
import bpy, json, math, os
import numpy as np
from mathutils import Matrix, Vector, Quaternion

REPO = os.environ.get('KEEPER_REPO') or r'\\wsl.localhost\Ubuntu-24.04\home\bjorn\repos\handbollsmatte'
HERE = os.path.join(REPO, 'tools', 'anim')
SPEC_FILE = os.environ.get('SPEC', 'clips.spec.json')
BVH_DIR = os.environ.get('BVH_DIR', r'\\wsl.localhost\Ubuntu-24.04\tmp\claude-1000\-home-bjorn-repos-handbollsmatte\a55f1860-f900-4a90-ad0e-0b8196ea8815\scratchpad\cmu\bvh')
FPS = 30
FBX_DIR = os.environ.get('FBX_DIR', r'\\wsl.localhost\Ubuntu-24.04\tmp\claude-1000\-home-bjorn-repos-handbollsmatte\a55f1860-f900-4a90-ad0e-0b8196ea8815\scratchpad\mixamo\all')

# game_engine bone -> (CMU joint whose world rotation drives it, CMU joint whose offset gives the bone direction)
MAP = {'pelvis': ('Hips', None), 'spine_01': ('LowerBack', 'Spine'), 'spine_02': ('Spine', 'Spine1'),
       'spine_03': ('Spine1', 'Neck1'), 'neck_01': ('Neck1', 'Head'), 'head': ('Head', 'Head!up')}
for s, S in (('l', 'Left'), ('r', 'Right')):
    MAP.update({f'clavicle_{s}': (f'{S}Shoulder', f'{S}Arm'), f'upperarm_{s}': (f'{S}Arm', f'{S}ForeArm'),
                f'lowerarm_{s}': (f'{S}ForeArm', f'{S}Hand'), f'hand_{s}': (f'{S}Hand', f'{S}HandIndex1'),
                f'thigh_{s}': (f'{S}UpLeg', f'{S}Leg'), f'calf_{s}': (f'{S}Leg', f'{S}Foot'),
                f'foot_{s}': (f'{S}Foot', f'{S}ToeBase'), f'ball_{s}': (f'{S}ToeBase', f'{S}ToeBase!site')})
# per-bone twist about the bone axis (degrees) to fix palms etc. after the direction alignment
TWIST = json.loads(os.environ.get('TWIST', '{}')) or {}


# ---------------------------------------------------------------- BVH
class Bvh:
    def __init__(self, path):
        txt = open(path).read()
        head, motion = txt.split('MOTION')
        self.names, self.parent, self.off, self.chan = [], [], [], []
        stack = []
        for line in head.splitlines():
            t = line.split()
            if not t: continue
            if t[0] in ('ROOT', 'JOINT'):
                self.names.append(t[1]); self.parent.append(stack[-1] if stack else -1); stack.append(len(self.names) - 1)
                self.off.append(None); self.chan.append([])
            elif t[0] == 'End':
                stack.append(-2)  # end site: record its offset under "<parent>!site"
            elif t[0] == 'OFFSET':
                o = Vector(map(float, t[1:4]))
                if stack[-1] == -2: self.site = getattr(self, 'site', {}); self.site[self.names[stack[-2]]] = o
                else: self.off[stack[-1]] = o
            elif t[0] == 'CHANNELS': self.chan[stack[-1]] = t[2:]
            elif t[0] == '}': stack.pop()
        lines = motion.strip().splitlines()
        self.nframes = int(lines[0].split()[1]); self.dt = float(lines[1].split()[2])
        self.data = [list(map(float, l.split())) for l in lines[2:2 + self.nframes]]
        self.idx = {n: i for i, n in enumerate(self.names)}

    def offset(self, key):  # CMU joint offset, or "Joint!site" for the end site under a joint
        if key.endswith('!site'): return self.site.get(key[:-5]) or self.off[self.idx[key[:-5]]]
        return self.off[self.idx[key]]

    def pose(self, f):
        vals = self.data[f]; k = 0
        W, P = [None] * len(self.names), [None] * len(self.names)
        for j, ch in enumerate(self.chan):
            pos = Vector()
            R = Matrix.Identity(3)
            for c in ch:
                v = vals[k]; k += 1
                if c.endswith('position'): pos['XYZ'.index(c[0])] = v
                else: R = R @ Matrix.Rotation(math.radians(v), 3, c[0])
            p = self.parent[j]
            if p < 0: W[j], P[j] = R, pos
            else: W[j], P[j] = W[p] @ R, P[p] + W[p] @ self.off[j]
        return W, P


# ---------------------------------------------------------------- target rig
class Target:
    def __init__(self, rig):
        self.rig = rig
        B = rig.data.bones
        self.R = {b.name: (rig.matrix_world @ b.matrix_local).to_3x3() for b in B}
        self.head = {b.name: rig.matrix_world @ b.head_local for b in B}
        self.dir = {b.name: (b.tail_local - b.head_local).normalized() for b in B}
        self.dir['hand_l'] = (self.head['middle_01_l'] - self.head['hand_l']).normalized()
        self.dir['hand_r'] = (self.head['middle_01_r'] - self.head['hand_r']).normalized()
        self.parent = {b.name: (b.parent.name if b.parent else None) for b in B}
        self.order = [b.name for b in B]
        self.leg = (self.head['thigh_l'] - self.head['calf_l']).length + (self.head['calf_l'] - self.head['foot_l']).length
        self.hipmid = (self.head['thigh_l'] + self.head['thigh_r']) / 2


class BvhSrc:
    """CMU BVH: all rest rotations are identity, rest geometry comes from the joint offsets."""
    MAP = MAP

    def __init__(self, bvh):
        self.bvh = bvh
        Pz = []
        for j in range(len(bvh.names)):
            p = bvh.parent[j]; Pz.append(bvh.off[j] if p < 0 else Pz[p] + bvh.off[j])
        pz = {n: Pz[i] for n, i in bvh.idx.items()}
        lat = (pz['LeftUpLeg'] - pz['RightUpLeg']).normalized()
        up = (pz['Head'] - pz['Hips']).normalized()
        fwd = lat.cross(up).normalized(); up = fwd.cross(lat).normalized()
        self.Mm = Matrix(((1, 0, 0), (0, -1, 0), (0, 0, 1))) @ Matrix((lat, fwd, up)).transposed().inverted()
        self.legsrc = (pz['LeftLeg'] - pz['LeftUpLeg']).length + (pz['LeftFoot'] - pz['LeftLeg']).length
        self.dt = bvh.dt

    def sdir(self, key):
        if key == 'Head!up': return Vector((0, 0, 1))
        return (self.Mm @ self.bvh.offset(key)).normalized()

    def frames(self, spec):
        bvh = self.bvh
        step = max(1, round(1 / (bvh.dt * FPS)))
        f0 = int(spec.get('t0', 0.1) / bvh.dt)  # frame 0 of every CMU file is a T-pose
        f1 = min(bvh.nframes - 1, int(spec['t1'] / bvh.dt)) if spec.get('t1') is not None else bvh.nframes - 1
        return list(range(f0, f1 + 1, step))

    def pose(self, f):
        bvh = self.bvh; W, P = bvh.pose(f); Mi = self.Mm.inverted()
        delta = {n: self.Mm @ W[i] @ Mi for n, i in bvh.idx.items()}
        hl, hr = self.Mm @ P[bvh.idx['LeftUpLeg']], self.Mm @ P[bvh.idx['RightUpLeg']]
        return delta, (hl + hr) / 2, hl - hr


MIX_MAP = {'pelvis': ('Hips', None), 'spine_01': ('Spine', 'Spine1'), 'spine_02': ('Spine1', 'Spine2'),
           'spine_03': ('Spine2', 'Neck'), 'neck_01': ('Neck', 'Head'), 'head': ('Head', 'HeadTop_End')}
for s_, S_ in (('l', 'Left'), ('r', 'Right')):
    MIX_MAP.update({f'clavicle_{s_}': (f'{S_}Shoulder', f'{S_}Arm'), f'upperarm_{s_}': (f'{S_}Arm', f'{S_}ForeArm'),
                    f'lowerarm_{s_}': (f'{S_}ForeArm', f'{S_}Hand'), f'hand_{s_}': (f'{S_}Hand', f'{S_}HandMiddle1'),
                    f'thigh_{s_}': (f'{S_}UpLeg', f'{S_}Leg'), f'calf_{s_}': (f'{S_}Leg', f'{S_}Foot'),
                    f'foot_{s_}': (f'{S_}Foot', f'{S_}ToeBase'), f'ball_{s_}': (f'{S_}ToeBase', f'{S_}Toe_End')})


class MixSrc:
    """Mixamo FBX imported into Blender (armature rotated/scaled by the importer): rest rotations are real, the
    pose is read back from the evaluated armature, so the world-space delta is pose * rest^-1."""
    MAP = MIX_MAP

    def __init__(self, arm, action):
        self.arm = arm; self.action = action
        self.bn = {b.name.split(':')[-1]: b for b in arm.data.bones}
        self.pb = {b.name.split(':')[-1]: arm.pose.bones[b.name] for b in arm.data.bones}
        mw = arm.matrix_world
        self.rpos = {n: mw @ b.head_local for n, b in self.bn.items()}
        self.rrot = {n: (mw @ b.matrix_local).to_3x3().normalized() for n, b in self.bn.items()}
        lat = (self.rpos['LeftUpLeg'] - self.rpos['RightUpLeg']).normalized()
        up = (self.rpos['Head'] - self.rpos['Hips']).normalized()
        fwd = lat.cross(up).normalized(); up = fwd.cross(lat).normalized()
        self.Mm = Matrix(((1, 0, 0), (0, -1, 0), (0, 0, 1))) @ Matrix((lat, fwd, up)).transposed().inverted()
        self.legsrc = (self.rpos['LeftLeg'] - self.rpos['LeftUpLeg']).length + (self.rpos['LeftFoot'] - self.rpos['LeftLeg']).length
        self.dt = 1.0 / bpy.context.scene.render.fps

    def sdir(self, key):
        j = next(k for k, v in self.MAP.items() if v[1] == key)  # child key -> its parent joint
        return (self.Mm @ (self.rpos[key] - self.rpos[self.MAP[j][0]])).normalized()

    def frames(self, spec):
        a, b = self.action.frame_range
        f0 = int(a + spec.get('t0', 0.0) * FPS); f1 = int(round(a + spec['t1'] * FPS)) if spec.get('t1') is not None else int(b)
        return list(range(f0, min(f1, int(b)) + 1))

    def pose(self, f):
        bpy.context.scene.frame_set(f)
        mw = self.arm.matrix_world; Mi = self.Mm.inverted()
        delta = {}
        for n, pb in self.pb.items():
            cur = (mw @ pb.matrix).to_3x3().normalized()
            delta[n] = self.Mm @ (cur @ self.rrot[n].inverted()) @ Mi
        hl = self.Mm @ (mw @ self.pb['LeftUpLeg'].head); hr = self.Mm @ (mw @ self.pb['RightUpLeg'].head)
        return delta, (hl + hr) / 2, hl - hr


def solve(tg, spec, src):
    """Return dict: n frames, quats[bone] = [Quaternion], loc = [Vector] (pelvis), pelvis world pos."""
    MAPS = src.MAP
    scale = tg.leg / src.legsrc
    Q = {}
    for b, (j, ch) in MAPS.items():
        if ch is None: Q[b] = Matrix.Identity(3); continue
        q = tg.dir[b].rotation_difference(src.sdir(ch)).to_matrix()
        tw = TWIST.get(b)
        if tw: q = q @ Matrix.Rotation(math.radians(tw), 3, src.sdir(ch))
        Q[b] = q
    frames = src.frames(spec)
    def facing(f):
        _, _, l = src.pose(f); l = l.copy(); l.z = 0
        return math.atan2(-l.x, l.y)
    ref = frames[-1] if spec.get('yaw_ref') == 'last' else frames[0]
    yaw = Matrix.Rotation(-math.pi / 2 - facing(ref), 3, 'Z')
    out = {'n': len(frames), 'quats': {b: [] for b in MAPS}, 'loc': [], 'pelvis': [], 'src_frames': frames}
    pel = 'pelvis'
    Rp = tg.R[pel]; hp = tg.head[pel]
    ct = tg.hipmid - hp
    for f in frames:
        W, hipmid, _ = src.pose(f)
        Pose3 = {}
        for b in tg.order:
            if b not in MAPS: continue
            delta = yaw @ W[MAPS[b][0]]
            Pose3[b] = delta @ Q[b] @ tg.R[b]
            if b == pel: dpel = delta
        for b in MAPS:
            par = tg.parent[b]
            Pp = Pose3.get(par, tg.R[par])
            Rrel = tg.R[par].inverted() @ tg.R[b]
            L = Rrel.inverted() @ Pp.inverted() @ Pose3[b]
            q = L.to_quaternion()
            lst = out['quats'][b]
            if lst and lst[-1].dot(q) < 0: q.negate()
            lst.append(q)
        out['pelvis'].append(yaw @ hipmid * scale - dpel @ ct)
    o = out['pelvis'][0].copy(); o.z = 0
    out['pelvis'] = [h - o for h in out['pelvis']]
    out['loc'] = [Rp.inverted() @ (h - hp) for h in out['pelvis']]
    return out


# ---------------------------------------------------------------- loops, root motion
def qdist(a, b, i, j):
    return sum(abs((a[k][i].rotation_difference(b[k][j])).angle) for k in a)


def trim(data, n):
    data['n'] = n
    for b in data['quats']: data['quats'][b] = data['quats'][b][:n]
    data['pelvis'] = data['pelvis'][:n]; data['loc'] = data['loc'][:n]


def make_loop(data, root):
    """Cut the clip where its pose best matches the first frame, then ease the last frames into it."""
    n = data['n']; q = data['quats']
    lo = max(n // 2, n - int(1.5 * FPS))
    e = min(range(lo, n), key=lambda i: qdist(q, q, i, 0) + 2 * abs(data['pelvis'][i].z - data['pelvis'][0].z))
    trim(data, e)
    if root: return
    n = data['n']; K = min(10, n // 3)
    for i in range(n - K, n):
        w = ((i - (n - K) + 1) / (K + 1)) ** 2 * 0.5 + ((i - (n - K) + 1) / (K + 1)) * 0.5
        for b in q: q[b][i] = q[b][i].slerp(q[b][0], w)
        p0 = data['pelvis'][0]; data['pelvis'][i] = data['pelvis'][i].lerp(p0, w)


def flatten_root(data):
    """Stationary clips: remove the horizontal drift of the pelvis (keep the sway)."""
    n = data['n']; p = data['pelvis']; d = (p[-1] - p[0]); d.z = 0
    data['pelvis'] = [Vector((h.x - d.x * i / max(1, n - 1), h.y - d.y * i / max(1, n - 1), h.z)) for i, h in enumerate(p)]


# ---------------------------------------------------------------- posing, grounding
def set_pose(rig, data, i, dz=0.0):
    for b, qs in data['quats'].items():
        pb = rig.pose.bones[b]; pb.rotation_mode = 'QUATERNION'; pb.rotation_quaternion = qs[i]
    pb = rig.pose.bones['pelvis']
    pb.location = data['loc'][i] + Vector((0, 0, dz))  # approximately: dz is along armature Z (pelvis frame ~ upright)


def mesh_min_z(objs):
    dg = bpy.context.evaluated_depsgraph_get()
    lo = 9.0
    for o in objs:
        e = o.evaluated_get(dg)
        n = len(e.data.vertices)
        a = np.empty(n * 3, dtype=np.float32); e.data.vertices.foreach_get('co', a)
        z = a.reshape(n, 3)[:, 2] if False else a.reshape(n, 3) @ np.array(e.matrix_world.to_3x3().row[2], dtype=np.float32) + e.matrix_world.translation.z
        lo = min(lo, float(z.min()))
    return lo


def ground(rig, data, measure_objs):
    """Lift the whole clip so the lowest point of the body touches z=0, and pull up any frame that sinks into the floor."""
    # pelvis translation is expressed in the pelvis bone's frame: lift in armature space instead
    Rp = rig.data.bones['pelvis'].matrix_local.to_3x3()
    n = data['n']
    base = [h.copy() for h in data['pelvis']]
    mz = []
    for i in range(n):
        set_pose(rig, data, i)
        bpy.context.view_layer.update()
        mz.append(mesh_min_z(measure_objs))
    mz = np.array(mz)
    lift = -np.percentile(mz, 3) if n > 8 else -mz.min()
    # per-frame: no penetration (smoothed so the pelvis does not jitter)
    need = np.maximum(0.0, -(mz + lift))
    k = 3
    need = np.array([need[max(0, i - k):i + k + 1].max() for i in range(n)])
    need = np.convolve(np.pad(need, (2, 2), mode='edge'), np.ones(5) / 5, mode='valid')
    dz = lift + need
    data['pelvis'] = [h + Vector((0, 0, float(d))) for h, d in zip(base, dz)]
    hp = rig.data.bones['pelvis'].head_local
    data['loc'] = [Rp.inverted() @ (h - hp) for h in data['pelvis']]
    data['groundlift'] = float(lift)


# ---------------------------------------------------------------- mirror
def mirror(data):
    m = {'n': data['n'], 'quats': {}, 'src_frames': data['src_frames']}
    def mq(q): return Quaternion((q.w, q.x, -q.y, -q.z))
    for b, qs in data['quats'].items():
        tgt = b[:-1] + ('r' if b.endswith('_l') else 'l') if b.endswith(('_l', '_r')) else b
        m['quats'][tgt] = [mq(q) for q in qs]
    m['pelvis'] = [Vector((-h.x, h.y, h.z)) for h in data['pelvis']]
    return m


def mirror_loc(rig, data):
    Rp = rig.data.bones['pelvis'].matrix_local.to_3x3(); hp = rig.data.bones['pelvis'].head_local
    data['loc'] = [Rp.inverted() @ (h - hp) for h in data['pelvis']]


# ---------------------------------------------------------------- contact and reach
def hand_world(rig, data, i):
    set_pose(rig, data, i); bpy.context.view_layer.update()
    return {h: rig.matrix_world @ rig.pose.bones[h].head for h in ('hand_l', 'hand_r')}, rig.matrix_world @ rig.pose.bones['spine_03'].head


def best_extension(rig, data):
    """Frame where the hands are furthest from the chest (within the first 55% of the clip)."""
    best, fb = -1, 0
    for i in range(data['n'] * 55 // 100):
        hs, ch = hand_world(rig, data, i)
        d = max((p - ch).length for p in hs.values())
        if d > best: best, fb = d, i
    return fb


def reach_at(rig, data, i):
    """Hand position (glTF axes: x left, y up, z forward; metres, relative to the clip's start position) of the hand
    that is furthest from the chest at the contact frame."""
    hs, ch = hand_world(rig, data, i)
    p = max(hs.values(), key=lambda q: (q - ch).length)
    return [round(p.x, 3), round(p.z, 3), round(-p.y, 3)]


# ---------------------------------------------------------------- composed side dive
def pose_axes(rig, data, i):
    """(head direction, left-side direction) of the body in pose i, in world space."""
    set_pose(rig, data, i); bpy.context.view_layer.update()
    H = lambda n: rig.matrix_world @ rig.pose.bones[n].head
    return H('head') - H('pelvis'), H('thigh_l') - H('thigh_r')


def compose_dive(tg, rig, hop, side, left_down=True, travel=1.5, n=40, takeoff=10, blend=16):
    """A sideways dive towards +X (the keeper's left, she keeps facing -Y): the sidestep/hop mocap for the
    take-off, then a blend into a captured lying-on-the-side pose, turned so the head points along the dive.
    The pelvis keeps travelling sideways and slides to a stop."""
    import copy
    S = copy.deepcopy(side)
    hd, lf = pose_axes(rig, S, 0)
    if (lf.z < 0) != left_down: return None  # wrong side down: caller mirrors the source instead
    hd.z = 0; yaw = math.atan2(1, 0) - math.atan2(hd.y, hd.x)  # head -> +X
    Rz = Matrix.Rotation(yaw, 3, 'Z'); Rb = tg.R['pelvis']
    S['quats']['pelvis'] = [(Rb.inverted() @ Rz @ Rb @ q.to_matrix()).to_quaternion() for q in S['quats']['pelvis']]
    out = {'n': n, 'quats': {b: [] for b in hop['quats']}, 'pelvis': [], 'src_frames': hop['src_frames'][:n], 'root': True}
    smooth = lambda t: t * t * (3 - 2 * t)
    for i in range(n):
        k = min(i, hop['n'] - 1)
        w = smooth(min(1.0, max(0.0, (i - takeoff) / blend)))
        for b, qs in hop['quats'].items():
            q = qs[min(k, len(qs) - 1)]
            out['quats'][b].append(q.slerp(S['quats'][b][0], w))
        t = i / (n - 1)
        x = travel * (1 - (1 - t) ** 2) * min(1.0, 0.25 + t * 1.5)  # accelerate in the air, decelerate on the floor
        hp = hop['pelvis'][k]
        out['pelvis'].append(Vector((x, 0.0, hp.z * (1 - w) + S['pelvis'][0].z * w)))
    return out


# ---------------------------------------------------------------- actions
def make_action(rig, name, data, keystep=1):
    for a in list(bpy.data.actions):
        if a.name == name: bpy.data.actions.remove(a)
    act = bpy.data.actions.new(name)
    if rig.animation_data is None: rig.animation_data_create()
    rig.animation_data.action = act
    for b in rig.pose.bones:
        b.rotation_mode = 'QUATERNION'; b.rotation_quaternion = (1, 0, 0, 0); b.location = (0, 0, 0)
    for i in range(data['n']):
        if i % keystep and i != data['n'] - 1: continue  # slow clips: key every 2nd frame, the player interpolates
        fr = i + 1
        for b, qs in data['quats'].items():
            pb = rig.pose.bones[b]; pb.rotation_quaternion = qs[i]
            pb.keyframe_insert('rotation_quaternion', frame=fr, group=b)
        pb = rig.pose.bones['pelvis']; pb.location = data['loc'][i]
        pb.keyframe_insert('location', frame=fr, group='pelvis')
    act.use_fake_user = True
    rig.animation_data.action = None
    return act


# ---------------------------------------------------------------- preview
def setup_preview():
    sc = bpy.context.scene
    eng = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
    sc.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in eng else 'BLENDER_EEVEE'
    sc.view_settings.view_transform = 'AgX'
    world = sc.world or bpy.data.worlds.new('World'); sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background'); bg.inputs[0].default_value = (0.05, 0.08, 0.14, 1); bg.inputs[1].default_value = 0.8
    def light(name, kind, loc, energy, color, size):
        l = bpy.data.objects.get(name)
        if not l:
            l = bpy.data.objects.new(name, bpy.data.lights.new(name, kind)); sc.collection.objects.link(l)
        l.data.energy = energy; l.data.color = color; l.location = loc
        if kind == 'AREA': l.data.size = size
        l.rotation_euler = (Vector((0, 0, 0.8)) - l.location).to_track_quat('-Z', 'Y').to_euler()
    light('pv_key', 'AREA', (2.5, -3.5, 3.5), 1100, (1, 0.95, 0.88), 3)
    light('pv_fill', 'AREA', (-3.5, -2.5, 2.0), 350, (0.8, 0.88, 1), 3)
    light('pv_rim', 'AREA', (-1.5, 3.5, 3), 700, (0.75, 0.85, 1), 2)
    if 'pv_floor' not in bpy.data.objects:
        bpy.ops.mesh.primitive_plane_add(size=30, location=(0, 0, 0)); fl = bpy.context.object; fl.name = 'pv_floor'
        m = bpy.data.materials.new('pv_floor'); m.use_nodes = True; nt = m.node_tree
        ch = nt.nodes.new('ShaderNodeTexChecker'); ch.inputs['Scale'].default_value = 15
        ch.inputs['Color1'].default_value = (0.05, 0.10, 0.20, 1); ch.inputs['Color2'].default_value = (0.03, 0.07, 0.14, 1)
        nt.links.new(ch.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color']); fl.data.materials.append(m)
    for n, col in (('kit_jersey', (0.03, 0.45, 0.18, 1)), ('kit_shorts', (0.02, 0.03, 0.05, 1)), ('kit_socks', (0.03, 0.45, 0.18, 1))):
        m = bpy.data.materials.get(n)
        if m and m.node_tree: m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = col
    cam = bpy.data.objects.get('pv_cam') or bpy.data.objects.new('pv_cam', bpy.data.cameras.new('pv_cam'))
    if 'pv_cam' not in sc.objects: sc.collection.objects.link(cam)
    sc.camera = cam
    return cam


def strip(rig, data, name, outdir, cam, n=10, view='front', size=(int(os.environ.get('TW', 300)), int(os.environ.get('TH', 420)))):
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = size
    idxs = [round(i * (data['n'] - 1) / (n - 1)) for i in range(n)] if data['n'] >= n else list(range(data['n']))
    tiles = []
    for i in idxs:
        set_pose(rig, data, i)
        bpy.context.view_layer.update()
        c = data['pelvis'][i]; tgt = Vector((c.x, c.y, 0.85))
        off = {'front': Vector((2.6, -3.7, 0.6)), 'side': Vector((4.6, 0, 0.5)), 'back': Vector((-2.2, 3.5, 0.6))}[view]
        cam.data.lens = 38
        cam.location = tgt + off
        cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = os.path.join(outdir, '_t.png')
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(sc.render.filepath); img.reload()
        a = np.array(img.pixels[:], dtype=np.float32).reshape(size[1], size[0], 4)
        tiles.append(a); bpy.data.images.remove(img)
    cols = int(os.environ.get('COLS', 5))
    while len(tiles) % cols: tiles.append(np.zeros_like(tiles[0]))
    rows = [np.concatenate(tiles[r:r + cols], axis=1) for r in range(0, len(tiles), cols)]
    big = np.concatenate(rows[::-1], axis=0)  # image rows are bottom-up
    h, w = big.shape[:2]
    out = bpy.data.images.new('strip', w, h, alpha=False)
    out.pixels = big.ravel().tolist(); out.filepath_raw = os.path.join(outdir, f'{name}.png'); out.file_format = 'PNG'; out.save()
    bpy.data.images.remove(out)


# ---------------------------------------------------------------- export
def export(rig, manifest):
    os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
    json.dump(manifest, open(os.path.join(HERE, 'out', 'clips.manifest.json'), 'w'), indent=1)
    for a in list(bpy.data.actions):
        if a.name not in manifest: bpy.data.actions.remove(a)
    rig.animation_data.action = None
    for b in rig.pose.bones: b.rotation_quaternion = (1, 0, 0, 0); b.location = (0, 0, 0)
    rig.name = 'rig'; rig.data.name = 'rig'
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.select_all(action='DESELECT'); rig.select_set(True); bpy.context.view_layer.objects.active = rig
    out = os.path.join(HERE, 'out', 'clips.raw.glb')
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=True, export_animations=True,
        export_animation_mode=os.environ.get('ANIMMODE', 'ACTIONS'), export_skins=True, export_yup=True, export_apply=False,
        export_optimize_animation_size=True, export_force_sampling=False, export_frame_range=False)
    print('exported', out, os.path.getsize(out) // 1024, 'KB')


# ---------------------------------------------------------------- main
def main():
    spec = json.load(open(os.path.join(HERE, SPEC_FILE)))
    only = [s for s in os.environ.get('ONLY', '').split(',') if s]
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o.name != 'pv_cam')
    meshes = [o for o in rig.children_recursive if o.type == 'MESH' and any(k in o.name.lower() for k in ('body', 'shoes'))]
    bpy.context.scene.render.fps = FPS
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='POSE')
    if rig.animation_data:
        for t in list(rig.animation_data.nla_tracks): rig.animation_data.nla_tracks.remove(t)
    tg = Target(rig)
    pdir = os.environ.get('PREVIEW'); cam = setup_preview() if pdir else None
    result = {}; manifest = {}; RAW = {}
    for c in spec['clips']:
        if only and c['name'] not in only: continue
        bvh = Bvh(os.path.join(BVH_DIR, c['src'] + '.bvh')) if c.get('src') else None
        imported = None
        if c.get('fbx'):  # Mixamo: import the FBX next to Anna, read the pose back, delete it again
            bpy.ops.object.mode_set(mode='OBJECT')
            before = set(bpy.data.objects)
            bpy.ops.import_scene.fbx(filepath=os.path.join(FBX_DIR, c['fbx'] + '.fbx'))
            imported = [o for o in bpy.data.objects if o not in before]
            marm = next(o for o in imported if o.type == 'ARMATURE')
            for o in imported:
                if o.type == 'MESH': bpy.data.objects.remove(o, do_unlink=True)
            msrc = MixSrc(marm, marm.animation_data.action)
            bpy.context.view_layer.objects.active = rig; bpy.ops.object.mode_set(mode='POSE')
        if c.get('compose') == 'dive':
            hops = [RAW[k] for k in c['hops'] if k in RAW]; sides = [RAW[k] for k in c['sides'] if k in RAW]
            hop = max(hops, key=lambda d: d['pelvis'][-1].x - d['pelvis'][0].x)
            data = next((d for d in (compose_dive(tg, rig, hop, sd, **c.get('args', {})) for sd in sides) if d), None)
            if data is None: raise RuntimeError('no side-lying source with the left side down')
            for i in range(data['n']): pass
            Rp = tg.R['pelvis']; data['loc'] = [Rp.inverted() @ (h - tg.head['pelvis']) for h in data['pelvis']]
            root = True
        else:
            data = solve(tg, c, msrc if imported else BvhSrc(bvh))
            if c.get('autoside') and data['pelvis'][-1].x < data['pelvis'][0].x:  # authored towards -X: name it for what it does
                c = dict(c, name=c['mirror'], mirror=c['name'])
            if c.get('autoside'): c = dict(c, side='l' if c['name'].endswith('_l') else 'r')
            if imported:
                bpy.ops.object.mode_set(mode='OBJECT')
                act0 = marm.animation_data.action; bpy.data.objects.remove(marm, do_unlink=True); bpy.data.actions.remove(act0)
                bpy.context.view_layer.objects.active = rig; bpy.ops.object.mode_set(mode='POSE')
        if c.get('compose') != 'dive':
            trav = (data['pelvis'][-1] - data['pelvis'][0]); trav.z = 0
            root = c['root'] if 'root' in c else trav.length > 0.4
        import copy
        RAW[c['name']] = copy.deepcopy(data)
        if c.get('mirror'):
            rm = mirror(RAW[c['name']]); mirror_loc(rig, rm); RAW[c['mirror']] = rm
        if c.get('loop'): make_loop(data, root)
        if not root: flatten_root(data)
        data['root'] = bool(root)
        ground(rig, data, meshes)
        if c.get('contact_t') is not None: data['contact'] = max(0, round((c['contact_t'] - c.get('t0', 0.1)) * FPS))
        elif c.get('contact') == 'low':
            data['contact'] = next((i for i, h in enumerate(data['pelvis']) if h.z < 0.45), None)
        if c.get('contact') == 'extend' or c.get('contact_f') is not None:
            data['contact'] = c['contact_f'] if c.get('contact_f') is not None else best_extension(rig, data)
        if c['cat'] == 'save' and data.get('contact') is not None: data['reach'] = reach_at(rig, data, data['contact'])
        def entry(d, side):
            e = {'category': c['cat'], 'side': side, 'frames': d['n'], 'fps': FPS, 'loop': bool(c.get('loop')),
                 'rootMotion': d['root'], 'source': ('cmu ' + c['src']) if c.get('src') else ('mixamo ' + c['fbx'] if c.get('fbx') else c['source'])}
            if d.get('reach') is not None: e['reach'] = d['reach']
            if d.get('contact') is not None: e['contact'] = int(d['contact'])
            if c.get('note'): e['note'] = c['note']
            return e
        manifest[c['name']] = entry(data, c.get('side', 'c'))
        result[c['name']] = {'frames': data['n'], 'lift': round(data['groundlift'], 3), 'contact': data.get('contact'), 'root': data['root']}
        variants = [(c['name'], data)]
        if c.get('mirror'):
            m = mirror(data); mirror_loc(rig, m); m['root'] = data['root']; m['contact'] = data.get('contact')
            if data.get('reach'): m['reach'] = [-data['reach'][0], data['reach'][1], data['reach'][2]]
            variants.append((c['mirror'], m))
            manifest[c['mirror']] = entry(m, {'l': 'r', 'r': 'l'}.get(c.get('side', 'c'), 'c'))
            manifest[c['mirror']]['source'] += ' (mirrored)'
        for nm, d in variants:
            make_action(rig, nm, d, c.get('keystep', 2 if c['cat'] in ('idle', 'react', 'celebrate', 'getup', 'step') else 1))
            if pdir: strip(rig, d, nm, pdir, cam, view=os.environ.get('VIEW', 'front'), n=int(os.environ.get('N', 10)))
    bpy.ops.object.mode_set(mode='OBJECT')
    if os.environ.get('EXPORT'): export(rig, manifest)
    print(json.dumps(result))


main()
