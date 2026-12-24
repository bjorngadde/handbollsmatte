import * as THREE from 'three';
import { clamp } from '../keeper/math';

/** Ponytail follow-through: a lagged, under-damped spring driven by the head's motion, fed to the hair shader as uSway. */
export class HairSway {
  private s = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }; private last = new THREE.Vector3(); private p = new THREE.Vector3();
  constructor(private head: THREE.Object3D, readonly uniform: { value: THREE.Vector3 }, private scale = 1) {}
  update(dt: number) {
    if (dt <= 0) return;
    const p = this.head.getWorldPosition(this.p), s = this.s;
    const vx = (p.x - this.last.x) / dt, vy = (p.y - this.last.y) / dt, vz = (p.z - this.last.z) / dt; this.last.copy(p);
    const k = 0.02 / this.scale, w = 16, z = 0.32, h = Math.min(dt, 1 / 30);
    for (const [a, v, t] of [['x', 'vx', -vx * k], ['y', 'vy', -vy * k * 0.6], ['z', 'vz', -vz * k]] as const) {
      const acc = w * w * (clamp(t, -0.05, 0.05) - s[a]) - 2 * z * w * s[v]; s[v] += acc * h; s[a] += s[v] * h;
    }
    this.uniform.value.set(s.x, s.y, s.z);
  }
}
