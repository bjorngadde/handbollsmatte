import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Kit } from '../../keepers';
import type { Skeleton } from '../keeper/skeleton';
import { buildCharacterMaterials, type CharacterMats } from './materials';
import { FaceMorphs, type FaceParams } from './face';
import { EyeLook } from './eyes';
import { HairSway } from './hair';
import { clamp } from './math';

type Vec = THREE.Vector3;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** Bone lengths of an MPFB game_engine GLB (scaled), in the shape of the procedural skeleton's proportions. */
export function characterDims(scene: THREE.Object3D, scale: number) {
  const c = cloneSkinned(scene); c.updateMatrixWorld(true);
  const P = (n: string) => c.getObjectByName(n)!.getWorldPosition(V());
  const d = (a: string, b: string) => P(a).distanceTo(P(b)) * scale;
  const dy = (a: string, b: string) => (P(b).y - P(a).y) * scale;
  const pel = P('pelvis'), th = P('thigh_l'), fo = P('foot_l'), ua = P('upperarm_l'), s3 = P('spine_03');
  return {
    hipX: th.x * scale, hipY: (th.y - pel.y) * scale, thigh: d('thigh_l', 'calf_l'), shin: d('calf_l', 'foot_l'), ankle: fo.y * scale,
    spine: dy('pelvis', 'spine_01'), chest: dy('spine_01', 'spine_03'), neck: dy('spine_03', 'neck_01'), head: dy('neck_01', 'head'),
    shX: ua.x * scale, shY: (ua.y - s3.y) * scale, upper: d('upperarm_l', 'lowerarm_l'), fore: d('lowerarm_l', 'hand_l'), hand: 0.12,
  };
}

interface Map1 { bone: THREE.Bone; joint: THREE.Object3D; off: THREE.Quaternion; grp: 'pelvis' | 's1' | 's3' | 'head' | 'limb'; }
export interface Finger { bone: THREE.Bone; rest: THREE.Quaternion; axis: Vec; max: number; hand: number; kind: 'index' | 'thumb' | 'other' }

/**
 * Drives a skinned MPFB character from the procedural joint hierarchy: every mapped bone gets
 * world = procWorld * offset (offset calibrated once from the rest poses), so all animation logic stays in procedural terms.
 * Also owns the cosmetic layers: materials/kit, face morphs, eye look-at, hair sway, finger curl.
 */
export class CharacterRig {
  readonly group = new THREE.Group();
  /** Unanimated source skeleton. Clips can finish loading after the first pose. */
  readonly bindRoot: THREE.Object3D;
  readonly bones = new Map<string, THREE.Bone>();
  private maps: Map1[] = [];
  private wq = new Map<THREE.Object3D, THREE.Quaternion>();
  readonly fingers: Finger[] = [];
  private mats: CharacterMats;
  private face: FaceMorphs; private eyes: EyeLook; private hair: HairSway;
  private pelvisB: THREE.Bone; private s01: THREE.Bone; private s02: THREE.Bone; private s03: THREE.Bone;
  private clav: { bone: THREE.Bone; side: number; rel: THREE.Quaternion }[] = [];
  private rootQ = new THREE.Quaternion(); private rootInv = new THREE.Quaternion();
  /** continuous clavicle swing (no flip when an arm points straight up) */
  stable = true;

  constructor(scene: THREE.Object3D, private sk: Skeleton, kit: Kit, readonly scale = 1.05, label = '1') {
    this.bindRoot = scene.getObjectByName('Root')!;
    const root = cloneSkinned(scene);
    this.group.add(root); root.updateMatrixWorld(true);
    root.traverse((o) => { if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone); });
    const B = (n: string) => this.bones.get(n)!;
    const wpos = (n: string) => B(n).getWorldPosition(V());
    const wquat = (n: string) => B(n).getWorldQuaternion(new THREE.Quaternion());
    B('Root').getWorldQuaternion(this.rootQ); this.rootInv.copy(this.rootQ).invert();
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
        const nm = `${f}_0${k}_${sd}`, b = this.bones.get(nm); if (!b) continue;
        const next = this.bones.get(`${f}_0${k + 1}_${sd}`) ?? null;
        const fd = (next ? wpos(next.name) : wpos(nm).add(wpos(nm).sub(wpos(b.parent!.name)))).sub(wpos(nm)).normalize();
        const axisW = new THREE.Vector3().crossVectors(N, fd).normalize(); // curl hinge (sign tuned in screenshots)
        const axis = axisW.applyQuaternion(wquat(nm).invert());
        this.fingers.push({ bone: b, rest: b.quaternion.clone(), axis, max: f === 'thumb' ? [0.5, 0.7, 0.8][k - 1] : [1.3, 1.6, 1.2][k - 1], hand: i, kind: f === 'index' ? 'index' : f === 'thumb' ? 'thumb' : 'other' });
      }
    }
    this.eyes = new EyeLook(this.group, wquat('head'));
    this.face = new FaceMorphs(this.group);
    this.group.scale.setScalar(scale);
    this.mats = buildCharacterMaterials(this.group, label);
    this.mats.setKit(kit);
    this.hair = new HairSway(B('head'), this.mats.sway, scale);
  }

  /** real spring_hair bones drive the ponytail: the shader sway steps aside */
  hairBones = false;
  setHairBones(on: boolean) { this.hairBones = on; if (on) this.mats.sway.value.set(0, 0, 0); }
  setKit(kit: Kit) { this.mats.setKit(kit); }
  bone(n: string) { return this.bones.get(n)!; }
  private eu = new THREE.Euler();

  /** Clavicle follows the arm with smooth, singularity-free functions of the arm direction d (chest frame): shoulder lifts as the arm goes up, protracts as it goes forward. */
  private clavSwing(side: number, q: THREE.Quaternion) {
    const d = this.va, sg = side ? 1 : -1;
    this.eu.set(0, -sg * 0.3 * clamp(d.z, -1, 1), sg * 0.5 * clamp(d.y + 0.1, 0, 1), 'YXZ');
    return q.setFromEuler(this.eu);
  }

  private qa = new THREE.Quaternion(); private qb = new THREE.Quaternion(); private qc = new THREE.Quaternion(); private qd = new THREE.Quaternion(); private qe = new THREE.Quaternion();
  private va = V(); private vb = V(); private vc = V();
  private parentQ(b: THREE.Object3D) { return (b.parent && this.wq.get(b.parent)) || this.rootQ; }
  private setWorld(b: THREE.Bone, q: THREE.Quaternion) {
    this.wq.set(b, (this.wq.get(b) ?? new THREE.Quaternion()).copy(q));
    b.quaternion.copy(this.parentQ(b)).invert().multiply(q);
  }

  /** pose the GLB from the procedural skeleton (call after the brain updated + sk.root.updateMatrixWorld) */
  update(fist0: number, fist1: number, pt0 = 0, pt1 = 0, dt = 1 / 60) {
    const sk = this.sk, qa = this.qa, qb = this.qb, qc = this.qc;
    sk.pelvis.getWorldPosition(this.va); this.pelvisB.position.copy(this.va).divideScalar(this.scale).applyQuaternion(this.rootInv);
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
      if (this.stable) this.clavSwing(c.side, qb); else { qa.setFromUnitVectors(this.vb.set(0, -1, 0), this.va); qb.identity().slerp(qa, 0.28); }
      qa.copy(qc).multiply(qb).multiply(this.qe.copy(qc).invert()); // swing30 in world
      this.setWorld(c.bone, qb.copy(qa).multiply(w3).multiply(c.rel));
    }
    grp('limb');
    if (!this.hairBones) this.hair.update(dt);
    for (const f of this.fingers) {
      const c = clamp(f.hand ? fist1 : fist0, 0, 1), p = clamp(f.hand ? pt1 : pt0, 0, 1);
      const fist = f.kind === 'index' ? c * (1 - p) : Math.max(c, p * 0.95), nat = f.kind === 'index' ? 0.2 * (1 - p * 0.8) : 0.2;
      const a = f.max * (nat + (1 - nat) * fist);
      f.bone.quaternion.copy(f.rest).multiply(qa.setFromAxisAngle(f.axis, a));
    }
  }

  setFace(f: FaceParams, eyeYaw: number, eyePitch: number) { this.face.set(f); this.eyes.set(eyeYaw, eyePitch); }
  headTop(out: Vec) { return this.bone('head').getWorldPosition(out).add(this.va.set(0, 0.27 * this.scale, 0)); }
  dispose() { this.mats.dispose(); this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
}
