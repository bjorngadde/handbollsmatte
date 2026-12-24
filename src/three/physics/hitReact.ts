import * as THREE from 'three';
import type { CharacterRig } from '../character/rig';
import type { Capsule } from '../types';

/**
 * Additive hit reactions. A ball strike kicks angular velocity into a small set of damped springs (spine, neck, head, arms), expressed as world-space
 * rotation vectors and layered on top of the final pose (the bones' local rotations are post-multiplied, so descendants follow through the hierarchy
 * and nothing accumulates: the rig rewrites the pose every frame). The impulse axis is r x v (lever arm from the joint to the hit point, ball direction),
 * its size grows with ball speed, so a hard chest shot rocks her back (plus a short hip stagger) and a hand hit snaps the arm back.
 */
interface J { name: string; w: number; z: number; lim: number; lag: number; parent: number; par: J | null; bone: THREE.Bone | null; x: THREE.Vector3; v: THREE.Vector3; }
const J = (name: string, w: number, z: number, lim: number, lag = 0, parent = -1): J => ({ name, w, z, lim, lag, parent, par: null, bone: null, x: new THREE.Vector3(), v: new THREE.Vector3() });

/** per hit: gain (rad/s at 15 m/s) for each joint, by part */
type Gains = Partial<Record<string, number>>;
const TORSO: Gains = { spine_01: 3.2, spine_03: 3.8, neck_01: 1.2, head: 2.2, upperarm_l: 1.4, upperarm_r: 1.4, lowerarm_l: 1.2, lowerarm_r: 1.2 };
const HEAD: Gains = { spine_03: 1.2, neck_01: 3.5, head: 5.5 };
const ARM_HIT: Gains = { spine_03: 0.9, spine_01: 0.4, neck_01: 0.5, head: 0.8 }; // plus the hit arm, below
const LEG: Gains = { spine_01: 0.7, spine_03: 0.8 };

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion(), _p = new THREE.Quaternion(), _s = new THREE.Vector3(), _t = new THREE.Vector3();

export class HitReact {
  readonly joints: J[];
  private shift = new THREE.Vector3(); private shiftV = new THREE.Vector3(); // hip stagger (world, m)
  private pelvis: THREE.Bone; private energy = 0;
  /** global strength of the reactions (0 = off) */
  strength = 1;
  constructor(private rig: CharacterRig) {
    const j = [
      J('spine_01', 8.5, 0.36, 0.45), J('spine_03', 9.5, 0.3, 0.5, 0.25, 0), J('neck_01', 11, 0.3, 0.45, 0.3, 1), J('head', 12, 0.27, 0.6, 0.35, 2),
      J('upperarm_l', 11, 0.28, 1.0, 0.1, 1), J('upperarm_r', 11, 0.28, 1.0, 0.1, 1), J('lowerarm_l', 13, 0.3, 0.9, 0.15, 4), J('lowerarm_r', 13, 0.3, 0.9, 0.15, 5),
    ];
    for (const x of j) x.bone = rig.bones.get(x.name) ?? null;
    this.joints = j.filter((x) => x.bone);
    for (const x of this.joints) x.par = this.joints.find((p) => p.name === J_PARENT[x.name]) ?? null;
    this.pelvis = rig.bone('pelvis');
  }

  reset() { for (const j of this.joints) { j.x.set(0, 0, 0); j.v.set(0, 0, 0); } this.shift.set(0, 0, 0); this.shiftV.set(0, 0, 0); this.energy = 0; }

  /** ball hit the body at world `point` with velocity `vel` (m/s, the ball's) */
  hit(point: THREE.Vector3, vel: THREE.Vector3, part: Capsule['part']) {
    const speed = vel.length(); if (speed < 0.5) return;
    const dir = _b.copy(vel).divideScalar(speed), k = Math.min(speed / 15, 1.6) * this.strength;
    this.rig.group.updateMatrixWorld(true);
    let gains: Gains = part === 'head' ? HEAD : part === 'torso' ? TORSO : part === 'arm' || part === 'hand' ? { ...ARM_HIT } : LEG;
    if (part === 'arm' || part === 'hand') {
      // the arm nearest the hit snaps back
      const side = this.dist('upperarm_l', point) < this.dist('upperarm_r', point) ? 'l' : 'r';
      gains = { ...gains, [`upperarm_${side}`]: 8.5, [`lowerarm_${side}`]: 6, [`upperarm_${side === 'l' ? 'r' : 'l'}`]: 0.5 };
    }
    for (const j of this.joints) {
      const g = gains[j.name]; if (!g) continue;
      j.bone!.getWorldPosition(_a); _c.subVectors(point, _a);
      const rl = THREE.MathUtils.clamp(_c.length(), 0.1, 0.7); if (_c.lengthSq() > 1e-8) _c.setLength(rl);
      _a.crossVectors(_c, dir); const lever = _a.length(); if (lever < 1e-4) continue;
      _a.divideScalar(lever); // unit axis: the top of the lever moves along the ball
      j.v.addScaledVector(_a, g * k * THREE.MathUtils.clamp(lever / 0.25, 0.35, 1.4));
    }
    if (part === 'torso' || part === 'head') { _a.copy(dir).setY(0); if (_a.lengthSq() > 1e-6) this.shiftV.addScaledVector(_a.normalize(), 0.55 * k * (part === 'torso' ? 1 : 0.4)); }
    this.energy = 1;
  }
  private dist(n: string, p: THREE.Vector3) { const b = this.rig.bones.get(n); return b ? b.getWorldPosition(_a).distanceTo(p) : 9; }

  /** integrate and layer the reaction onto the current pose (call after rig.update, before the springs) */
  apply(dt: number) {
    if (this.energy <= 0) return;
    const n = Math.max(1, Math.ceil(dt / (1 / 120))), h = Math.min(dt, 0.05) / n;
    let e = 0;
    for (let s = 0; s < n; s++) {
      for (const j of this.joints) {
        const par = j.par;
        // child springs trail the parent's rotation (a relative target against it makes the head whip)
        const tx = par ? -j.lag * par.x.x : 0, ty = par ? -j.lag * par.x.y : 0, tz = par ? -j.lag * par.x.z : 0;
        j.v.x += (j.w * j.w * (tx - j.x.x) - 2 * j.z * j.w * j.v.x) * h; j.v.y += (j.w * j.w * (ty - j.x.y) - 2 * j.z * j.w * j.v.y) * h; j.v.z += (j.w * j.w * (tz - j.x.z) - 2 * j.z * j.w * j.v.z) * h;
        j.x.addScaledVector(j.v, h);
        const l = j.x.length(); if (l > j.lim) j.x.multiplyScalar(j.lim / l);
      }
      const w = 8, z = 0.42; // hip stagger
      this.shiftV.addScaledVector(this.shift, -w * w * h).multiplyScalar(Math.max(0, 1 - 2 * z * w * h)); this.shift.addScaledVector(this.shiftV, h);
    }
    for (const j of this.joints) e += j.x.lengthSq() + 0.02 * j.v.lengthSq();
    e += this.shift.lengthSq() * 50 + this.shiftV.lengthSq();
    if (e < 1e-6) { this.reset(); return; }
    this.energy = 1;
    // layer on: world-space rotation R at bone with parent world rotation P: q' = P^-1 R P q
    this.rig.group.updateMatrixWorld(true);
    for (const j of this.joints) {
      const ang = j.x.length(); if (ang < 1e-5) continue;
      const b = j.bone!; b.parent!.matrixWorld.decompose(_t, _p, _s);
      _q.setFromAxisAngle(_a.copy(j.x).divideScalar(ang), ang);
      b.quaternion.premultiply(_p).premultiply(_q).premultiply(_p.invert()).normalize();
    }
    // the stagger moves the hips (the legs follow the pelvis; small and brief)
    if (this.shift.lengthSq() > 1e-8) {
      this.pelvis.parent!.matrixWorld.decompose(_t, _p, _s);
      this.pelvis.position.add(_a.copy(this.shift).applyQuaternion(_p.invert()).divideScalar(this.rig.scale));
    }
  }
}
const J_PARENT: Record<string, string> = { spine_03: 'spine_01', neck_01: 'spine_03', head: 'neck_01', upperarm_l: 'spine_03', upperarm_r: 'spine_03', lowerarm_l: 'upperarm_l', lowerarm_r: 'upperarm_r' };
