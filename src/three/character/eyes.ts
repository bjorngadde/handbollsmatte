import * as THREE from 'three';
import { clamp } from '../keeper/math';

/** Eyes are rigid meshes (eye_l / eye_r) under the head bone: rotate them to look somewhere (yaw/pitch in the aligned head frame). */
export class EyeLook {
  private eyes: { o: THREE.Object3D; rest: THREE.Quaternion }[] = [];
  private qa = new THREE.Quaternion(); private qb = new THREE.Quaternion(); private eu = new THREE.Euler();
  /** head bone world rotation at rest: converts the aligned head frame to bone-local axes */
  constructor(root: THREE.Object3D, private headRest: THREE.Quaternion) {
    for (const n of ['eye_l', 'eye_r']) { const o = root.getObjectByName(n); if (o) this.eyes.push({ o, rest: o.quaternion.clone() }); }
  }
  set(yaw: number, pitch: number) {
    this.qa.setFromEuler(this.eu.set(clamp(-pitch * 0.55, -0.26, 0.26), clamp(yaw * 0.8, -0.44, 0.44), 0, 'YXZ'));
    this.qb.copy(this.headRest).invert().multiply(this.qa).multiply(this.headRest);
    for (const e of this.eyes) e.o.quaternion.copy(this.qb).multiply(e.rest);
  }
}
