import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Kit } from '../../keepers';
import type { Capsule } from '../types';
import type { Skeleton } from './skeleton';
import type { FaceParams } from './visuals';
import { buildAnnaMaterials, type AnnaMats } from './annaKit';
import { clamp } from './math';

/** Anna is scaled a touch so the cartoon's pose library, goal-relative timing and reach all stay valid. */
export const ANNA_SCALE = 1.05;

type Vec = THREE.Vector3;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** Bone lengths of the GLB (scaled), in the shape of the procedural skeleton's proportions. */
export function annaDims(scene: THREE.Object3D) {
  const c = cloneSkinned(scene); c.updateMatrixWorld(true);
  const P = (n: string) => c.getObjectByName(n)!.getWorldPosition(V());
  const d = (a: string, b: string) => P(a).distanceTo(P(b)) * ANNA_SCALE;
  const dy = (a: string, b: string) => (P(b).y - P(a).y) * ANNA_SCALE;
  const pel = P('pelvis'), th = P('thigh_l'), fo = P('foot_l'), ua = P('upperarm_l'), s3 = P('spine_03');
  return {
    hipX: th.x * ANNA_SCALE, hipY: (th.y - pel.y) * ANNA_SCALE, thigh: d('thigh_l', 'calf_l'), shin: d('calf_l', 'foot_l'), ankle: fo.y * ANNA_SCALE,
    spine: dy('pelvis', 'spine_01'), chest: dy('spine_01', 'spine_03'), neck: dy('spine_03', 'neck_01'), head: dy('neck_01', 'head'),
    shX: ua.x * ANNA_SCALE, shY: (ua.y - s3.y) * ANNA_SCALE, upper: d('upperarm_l', 'lowerarm_l'), fore: d('lowerarm_l', 'hand_l'), hand: 0.12,
  };
}

interface Map1 { bone: THREE.Bone; joint: THREE.Object3D; off: THREE.Quaternion; grp: 'pelvis' | 's1' | 's3' | 'head' | 'limb'; }
interface Finger { bone: THREE.Bone; rest: THREE.Quaternion; axis: Vec; max: number; hand: number; kind: 'index' | 'thumb' | 'other' }

/**
 * Drives Anna's skinned skeleton from the procedural joint hierarchy: every mapped bone gets
 * world = procWorld * offset (offset calibrated once from the rest poses), so all animation logic stays in procedural terms.
 */
export class AnnaRig {
  readonly group = new THREE.Group();
  private bones = new Map<string, THREE.Bone>();
  private maps: Map1[] = [];
  private wq = new Map<THREE.Object3D, THREE.Quaternion>();
  private fingers: Finger[] = [];
  private morphs: THREE.SkinnedMesh[] = [];
  private mats: AnnaMats;
  private pelvisB: THREE.Bone; private s01: THREE.Bone; private s02: THREE.Bone; private s03: THREE.Bone;
  private clav: { bone: THREE.Bone; side: number; rel: THREE.Quaternion }[] = [];
  private rootQ = new THREE.Quaternion(); private rootInv = new THREE.Quaternion();
  private eyes: { o: THREE.Object3D; rest: THREE.Quaternion }[] = [];
  private headInvConj = new THREE.Quaternion();
  private hairSway = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }; private lastHead = V(); private swayU: { value: THREE.Vector3 } | null = null;
  twist = { arm: 0, leg: 0 };

  constructor(scene: THREE.Object3D, private sk: Skeleton, kit: Kit) {
    const root = cloneSkinned(scene);
    this.group.add(root); root.updateMatrixWorld(true);
    root.traverse((o) => { if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone); const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh && m.morphTargetDictionary) this.morphs.push(m); });
    const B = (n: string) => this.bones.get(n)!;
    const wpos = (n: string) => B(n).getWorldPosition(V());
    const wquat = (n: string) => B(n).getWorldQuaternion(new THREE.Quaternion());
    const rootBone = B('Root'); rootBone.getWorldQuaternion(this.rootQ); this.rootInv.copy(this.rootQ).invert();
    this.pelvisB = B('pelvis'); this.s01 = B('spine_01'); this.s02 = B('spine_02'); this.s03 = B('spine_03');

    /** offset for a bone whose proc counterpart hangs along local -Y with a secondary axis (hinge = local X, palm = local Z) */
    const basisOff = (name: string, dir: Vec, second: Vec, mode: 'hinge' | 'palm') => {
      const qr = wquat(name), inv = qr.clone().invert();
      const ey = dir.clone().normalize().negate();
      const s = second.clone().addScaledVector(ey, -second.dot(ey)).normalize();
      let ex: Vec, ez: Vec;
      if (mode === 'hinge') { ex = s; ez = new THREE.Vector3().crossVectors(ex, ey); } else { ez = s; ex = new THREE.Vector3().crossVectors(ey, ez); }
      const m = new THREE.Matrix4().makeBasis(ex.applyQuaternion(inv), ey.clone().applyQuaternion(inv), ez.applyQuaternion(inv));
      return new THREE.Quaternion().setFromRotationMatrix(m).invert();
    };
    const add = (name: string, joint: THREE.Object3D, off: THREE.Quaternion, grp: Map1['grp'] = 'limb') => this.maps.push({ bone: B(name), joint, off, grp });
    add('pelvis', sk.pelvis, wquat('pelvis'), 'pelvis');
    add('spine_01', sk.spine, wquat('spine_01'), 's1');
    add('spine_03', sk.chest, wquat('spine_03'), 's3');
    add('neck_01', sk.neck, wquat('neck_01'), 'head');
    add('head', sk.head, wquat('head'), 'head');
    for (const [i, sd] of [[0, 'r'], [1, 'l']] as const) {
      const dU = wpos(`lowerarm_${sd}`).sub(wpos(`upperarm_${sd}`)), dF = wpos(`hand_${sd}`).sub(wpos(`lowerarm_${sd}`));
      const H = new THREE.Vector3().crossVectors(dU, dF).normalize();
      add(`upperarm_${sd}`, sk.sh[i], basisOff(`upperarm_${sd}`, dU, H, 'hinge'));
      add(`lowerarm_${sd}`, sk.el[i], basisOff(`lowerarm_${sd}`, dF, H, 'hinge'));
      const F = wpos(`middle_01_${sd}`).sub(wpos(`hand_${sd}`)), I = wpos(`index_01_${sd}`).sub(wpos(`pinky_01_${sd}`));
      const N = new THREE.Vector3().crossVectors(F, I).normalize().multiplyScalar(sd === 'l' ? 1 : -1);
      add(`hand_${sd}`, sk.wr[i], basisOff(`hand_${sd}`, F, N, 'palm'));
      const Hl = new THREE.Vector3(1, 0, 0);
      add(`thigh_${sd}`, sk.hip[i], basisOff(`thigh_${sd}`, wpos(`calf_${sd}`).sub(wpos(`thigh_${sd}`)), Hl, 'hinge'));
      add(`calf_${sd}`, sk.kn[i], basisOff(`calf_${sd}`, wpos(`foot_${sd}`).sub(wpos(`calf_${sd}`)), Hl, 'hinge'));
      add(`foot_${sd}`, sk.an[i], wquat(`foot_${sd}`));
      this.clav.push({ bone: B(`clavicle_${sd}`), side: i, rel: wquat('spine_03').invert().multiply(wquat(`clavicle_${sd}`)) });
      // fingers: curl about the axis perpendicular to finger and palm normal, towards the palm
      for (const f of ['index', 'middle', 'ring', 'pinky', 'thumb']) for (let k = 1; k <= 3; k++) {
        const nm = `${f}_0${k}_${sd}`, b = B(nm); if (!b) continue;
        const next = this.bones.get(`${f}_0${k + 1}_${sd}`) ?? null;
        const fd = (next ? wpos(next.name) : wpos(nm).add(wpos(nm).sub(wpos(b.parent!.name)))).sub(wpos(nm)).normalize();
        const axisW = new THREE.Vector3().crossVectors(N, fd).normalize(); // curl hinge (sign tuned in screenshots)
        const axis = axisW.applyQuaternion(wquat(nm).invert());
        this.fingers.push({ bone: b, rest: b.quaternion.clone(), axis, max: f === 'thumb' ? [0.5, 0.7, 0.8][k - 1] : [1.3, 1.6, 1.2][k - 1], hand: i, kind: f === 'index' ? 'index' : f === 'thumb' ? 'thumb' : 'other' });
      }
    }
    // eyes are rigid meshes under the head bone: rotate them to look at the ball / aim
    const qh = wquat('head');
    for (const n of ['eye_l', 'eye_r']) { const o = this.group.getObjectByName(n); if (o) this.eyes.push({ o, rest: o.quaternion.clone() }); }
    this.headInvConj = qh;
    this.group.scale.setScalar(ANNA_SCALE);
    this.mats = buildAnnaMaterials(this.group);
    this.mats.setKit(kit);
    this.swayU = this.mats.sway;
  }

  setKit(kit: Kit) { this.mats.setKit(kit); }

  private qa = new THREE.Quaternion(); private qb = new THREE.Quaternion(); private qc = new THREE.Quaternion(); private qd = new THREE.Quaternion(); private qe = new THREE.Quaternion();
  private eu = new THREE.Euler(); private va = V(); private vb = V(); private vc = V();
  private parentQ(b: THREE.Object3D) { return (b.parent && this.wq.get(b.parent)) || this.rootQ; }
  private setWorld(b: THREE.Bone, q: THREE.Quaternion) {
    this.wq.set(b, (this.wq.get(b) ?? new THREE.Quaternion()).copy(q));
    b.quaternion.copy(this.parentQ(b)).invert().multiply(q);
  }

  /** pose the GLB from the procedural skeleton (call after the brain updated + sk.root.updateMatrixWorld) */
  update(fist0: number, fist1: number, pt0 = 0, pt1 = 0, dt = 1 / 60) {
    const sk = this.sk, qa = this.qa, qb = this.qb, qc = this.qc;
    sk.pelvis.getWorldPosition(this.va); this.pelvisB.position.copy(this.va).divideScalar(ANNA_SCALE).applyQuaternion(this.rootInv);
    const drive = (m: Map1) => { m.joint.getWorldQuaternion(qa); qa.multiply(m.off); this.setWorld(m.bone, qa); };
    const grp = (g: Map1['grp']) => { for (const m of this.maps) if (m.grp === g) drive(m); };
    grp('pelvis'); grp('s1');
    const m3 = this.maps.find((m) => m.grp === 's3')!;
    m3.joint.getWorldQuaternion(qb).multiply(m3.off); const w3 = this.qd.copy(qb);
    qa.copy(this.wq.get(this.s01)!).slerp(w3, 0.5); this.setWorld(this.s02, qa);
    this.setWorld(this.s03, w3);
    grp('head');
    // clavicles follow ~28% of the arm swing (before the arms: they are the arms' parents)
    sk.chest.getWorldQuaternion(qc);
    for (const c of this.clav) {
      this.va.copy(sk.el[c.side].getWorldPosition(this.vb)).sub(sk.sh[c.side].getWorldPosition(this.vc)).normalize().applyQuaternion(qa.copy(qc).invert());
      qa.setFromUnitVectors(this.vb.set(0, -1, 0), this.va); qb.identity().slerp(qa, 0.28);
      qa.copy(qc).multiply(qb).multiply(this.qe.copy(qc).invert()); // swing30 in world
      this.setWorld(c.bone, qb.copy(qa).multiply(w3).multiply(c.rel));
    }
    grp('limb');
    this.updateSway(dt);
    for (const f of this.fingers) {
      const c = clamp(f.hand ? fist1 : fist0, 0, 1), p = clamp(f.hand ? pt1 : pt0, 0, 1);
      const fist = f.kind === 'index' ? c * (1 - p) : Math.max(c, p * 0.95), nat = f.kind === 'index' ? 0.2 * (1 - p * 0.8) : 0.2;
      const a = f.max * (nat + (1 - nat) * fist);
      f.bone.quaternion.copy(f.rest).multiply(qa.setFromAxisAngle(f.axis, a));
    }
  }

  /** ponytail follow-through: a lagged, under-damped spring driven by the head's motion */
  private updateSway(dt: number) {
    if (!this.swayU || dt <= 0) return;
    const p = this.bones.get('head')!.getWorldPosition(this.vb), s = this.hairSway;
    const vx = (p.x - this.lastHead.x) / dt, vy = (p.y - this.lastHead.y) / dt, vz = (p.z - this.lastHead.z) / dt; this.lastHead.copy(p);
    const k = 0.02 / ANNA_SCALE, w = 16, z = 0.32, h = Math.min(dt, 1 / 30);
    for (const [a, v, t] of [['x', 'vx', -vx * k], ['y', 'vy', -vy * k * 0.6], ['z', 'vz', -vz * k]] as const) {
      const acc = w * w * (clamp(t, -0.05, 0.05) - s[a]) - 2 * z * w * s[v]; s[v] += acc * h; s[a] += s[v] * h;
    }
    this.swayU.value.set(s.x, s.y, s.z);
  }

  setFace(f: FaceParams, eyeYaw: number, eyePitch: number) {
    const open = (u: number) => clamp(u / 0.9, 0, 1.1);
    const brows = (f.browL + f.browR) / 2, tilt = (f.tiltL + f.tiltR) / 2, wide = Math.max(0, (f.lidL + f.lidR) / 2 - 0.95);
    const set: Record<string, number> = {
      eyeBlinkL: clamp(1 - open(f.lidR), 0, 1), eyeBlinkR: clamp(1 - open(f.lidL), 0, 1), eyeSquint: clamp(f.squint + Math.max(0, f.smile) * 0.25 * f.open, 0, 1), eyeWide: clamp(wide * 4, 0, 1),
      browUp: clamp(Math.max(0, brows), 0, 1), browDown: clamp(Math.max(0, -brows) + Math.max(0, -tilt) * 0.5, 0, 1), browInnerUp: clamp(Math.max(0, tilt), 0, 1),
      mouthSmile: clamp(Math.max(0, f.smile), 0, 1), mouthFrown: clamp(Math.max(0, -f.smile), 0, 1), mouthOpen: clamp(f.open, 0, 1), mouthPucker: clamp(f.round, 0, 1),
      mouthStretch: clamp(f.open * Math.max(0, f.smile) * 0.6, 0, 1), noseSneer: clamp(Math.max(0, -tilt) * 0.3 + f.sneer, 0, 1), tongueOut: clamp(f.tongue, 0, 1),
    };
    set.mouthOpen = clamp(f.open + f.round * 0.4 + f.tongue * 0.5, 0, 1);
    for (const m of this.morphs) {
      const d = m.morphTargetDictionary!, inf = m.morphTargetInfluences!;
      for (const k in d) { const v = set[k]; if (v !== undefined) inf[d[k]] = v; }
    }
    // gaze in the aligned head frame, expressed in the head bone's local axes
    this.qa.setFromEuler(this.eu.set(clamp(-eyePitch * 0.55, -0.26, 0.26), clamp(eyeYaw * 0.8, -0.44, 0.44), 0, 'YXZ'));
    this.qb.copy(this.headInvConj).invert().multiply(this.qa).multiply(this.headInvConj);
    for (const e of this.eyes) e.o.quaternion.copy(this.qb).multiply(e.rest);
  }

  /** Capsules fitted to Anna's real bone positions (world space). */
  fitColliders(caps: Capsule[], prevMid: THREE.Vector3[], dt: number) {
    this.group.updateMatrixWorld(true);
    const P = (n: string, o: Vec) => this.bones.get(n)!.getWorldPosition(o);
    const A = V(), B = V(), C = V(), s = ANNA_SCALE;
    const set = (k: number, a: Vec, b: Vec, r: number) => {
      const cp = caps[k]; cp.a.copy(a); cp.b.copy(b); cp.r = r * s;
      C.addVectors(a, b).multiplyScalar(0.5);
      if (dt > 0) cp.vel!.subVectors(C, prevMid[k]).divideScalar(dt); else cp.vel!.set(0, 0, 0);
      prevMid[k].copy(C);
    };
    P('head', A); B.copy(A).add(this.va.set(0, 0.095 * s, 0.025 * s)); set(0, B, B, 0.105);
    P('pelvis', A); P('spine_03', B); B.lerp(P('neck_01', C), 0.55); set(1, A, B, 0.15);
    for (const [i, sd] of [[0, 'r'], [1, 'l']] as const) {
      const k = 2 + i * 3, j = 8 + i * 3;
      P(`upperarm_${sd}`, A); P(`lowerarm_${sd}`, B); set(k, A, B, 0.05);
      P(`lowerarm_${sd}`, A); P(`hand_${sd}`, B); set(k + 1, A, B, 0.042);
      P(`hand_${sd}`, A); P(`middle_02_${sd}`, B); set(k + 2, A, B, 0.06);
      P(`thigh_${sd}`, A); P(`calf_${sd}`, B); set(j, A, B, 0.085);
      P(`calf_${sd}`, A); P(`foot_${sd}`, B); set(j + 1, A, B, 0.058);
      P(`foot_${sd}`, A); P(`ball_${sd}`, B); B.y += 0.025 * s; B.add(this.va.set(0, 0, 0.05 * s).applyQuaternion(this.sk.root.quaternion)); set(j + 2, A, B, 0.058);
    }
  }
  headTop(out: Vec) { return this.bones.get('head')!.getWorldPosition(out).add(this.va.set(0, 0.27 * ANNA_SCALE, 0)); }

  dispose() { this.mats.dispose(); this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
}
