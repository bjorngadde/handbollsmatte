import type * as THREE from 'three';
import type { CharacterRig } from '../character/rig';
import type { Capsule } from '../types';
import { SpringBones } from '../character/springs';
import { HitReact } from './hitReact';

/** Everything physical that runs on top of a character's final pose: hit reactions, then the spring bones (hair, hem, shorts). */
export class CharacterPhysics {
  readonly springs: SpringBones; readonly react: HitReact;
  constructor(private rig: CharacterRig) {
    this.springs = new SpringBones(rig.group, rig.scale); this.react = new HitReact(rig);
    this.sync();
  }
  /** switch the shader ponytail sway off when real hair bones exist (call again after springs.rebuild()) */
  sync() { this.rig.setHairBones(this.springs.has('spring_hair')); }
  /** call once per frame right after rig.update() */
  update(dt: number) { this.react.apply(dt); this.springs.update(dt); }
  hit(point: THREE.Vector3, vel: THREE.Vector3, part: Capsule['part']) { this.react.hit(point, vel, part); }
  reset() { this.react.reset(); this.springs.reset(); }
}
