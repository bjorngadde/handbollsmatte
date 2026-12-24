import * as THREE from 'three';
import { CH, type Pose } from '../keeper/poses';
import { D } from '../keeper/skeleton';

const _e1 = new THREE.Euler(0, 0, 0, 'YXZ'), _e2 = new THREE.Euler(0, 0, 0, 'YXZ');
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3();

/** The torso as a chest frame inside the pelvis frame (same split as applyRig: spine 40%, chest 60% of the torso channels). */
export function chestFrame(p: Pose) {
  _q1.setFromEuler(_e1.set(p[CH.tor] * 0.4, p[CH.tor + 1] * 0.4, p[CH.tor + 2] * 0.4));
  _q2.setFromEuler(_e2.set(p[CH.tor] * 0.6, p[CH.tor + 1] * 0.6, p[CH.tor + 2] * 0.6));
  return { qs: _q1, qc: _q2 };
}
/** a direction authored in the chest frame -> pelvis frame */
export function chestDir(p: Pose, v: number[], out: number[]) {
  const { qs, qc } = chestFrame(p); _v.set(v[0], v[1], v[2]).applyQuaternion(qc).applyQuaternion(qs);
  out[0] = _v.x; out[1] = _v.y; out[2] = _v.z; return out;
}
/** shoulder position in the pelvis frame (side 0 = her right = local -x) */
export function shoulderP(p: Pose, side: number, out: number[]) {
  const { qs, qc } = chestFrame(p);
  _v.set(side ? D.shX : -D.shX, D.shY, 0).applyQuaternion(qc); _v.y += D.chest; _v.applyQuaternion(qs);
  out[0] = _v.x; out[1] = _v.y + D.spine; out[2] = _v.z; return out;
}
