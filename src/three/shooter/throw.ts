import * as THREE from 'three';
import { put } from '../keeper/moods';
import { CH, type Pose } from '../keeper/poses';
import { shoulderP } from './frames';
import { curve, type Keys } from './tracks';

/*
 * The overarm throw, authored once: plant, hips, shoulders, hand, release, follow-through, as a pure function of the time
 * since the flick. Arm targets are written goal-aligned (x: -to her right, y up, z towards the goal), whatever the trunk does.
 */

/** s from the flick to the release */
export const RELEASE = 0.25;
/** s over which the wind-up pose she had at the flick gives way to the authored motion */
export const BLEND = 0.14;

//                    t     pelvis y, z     pelvis yaw  trunk pitch, yaw, roll
const BODY: Keys = [
  [0.00, 0.86, -0.12, -0.50, -0.10, -0.70, 0.14],
  [0.09, 0.84, -0.04, -0.35, -0.12, -0.78, 0.14],
  [0.17, 0.85, 0.08, 0.08, 0.02, -0.40, -0.04],
  [0.25, 0.87, 0.15, 0.20, 0.20, 0.08, -0.20],
  [0.36, 0.85, 0.21, 0.30, 0.48, 0.45, -0.14],
  [0.52, 0.85, 0.20, 0.25, 0.40, 0.40, -0.06],
  [0.90, 0.88, 0.06, 0.10, 0.12, 0.15, 0.00],
];
//                    t     throwing hand from its shoulder    elbow towards
const ARM: Keys = [
  [0.00, -0.22, 0.20, -0.34, -1.0, -0.3, 0.0],
  [0.09, -0.26, 0.20, -0.35, -1.0, -0.2, 0.0],
  [0.17, -0.25, 0.37, -0.10, -1.0, -0.2, 0.3],
  [0.25, -0.13, 0.36, 0.31, -1.0, -0.1, 0.0],
  [0.32, -0.02, 0.14, 0.46, -1.0, -0.1, -0.2],
  [0.41, 0.18, -0.17, 0.40, -0.9, -0.3, -0.4],
  [0.54, 0.31, -0.37, 0.15, -0.7, -0.3, -0.6],
  [0.90, 0.10, -0.44, 0.08, -0.6, -0.4, -0.5],
];
//                    t     free hand from its shoulder: out in front to aim, pulled into the ribs, swung back for balance
const FREE: Keys = [
  [0.00, 0.02, 0.00, 0.44],
  [0.09, 0.08, 0.02, 0.45],
  [0.17, 0.17, -0.10, 0.30],
  [0.27, 0.17, -0.22, 0.10],
  [0.40, 0.23, -0.27, -0.10],
  [0.55, 0.27, -0.32, -0.14],
  [0.90, 0.11, -0.43, 0.03],
];
//                    t     palm normal of the throwing hand: behind the ball, over the top, turned down and across
const PALM: Keys = [
  [0.00, -0.3, 0.5, 0.8],
  [0.15, -0.1, 0.45, 0.9],
  [0.25, 0.0, -0.05, 1.0],
  [0.38, 0.4, -0.8, 0.5],
  [0.90, 0.9, -0.2, 0.3],
];
const TUCK: Keys = [[0, 0], [0.12, 0], [0.3, 0.9], [0.9, 0.6]]; // the free elbow turns from out to back as the arm is pulled in
// the IK shortens hand targets by her arm / the authoring arm (~0.73): cocked that keeps the elbow bent, but the hit needs the length back
const REACH: Keys = [[0, 1], [0.15, 1], [0.25, 1.25], [0.34, 1.36], [0.54, 1.3], [0.9, 1.05]];
const AIM: Keys = [[0, 1.25], [0.09, 1.25], [0.25, 1], [0.9, 1.05]]; // the same for the free arm pointing at the goal
const FIST: Keys = [[0, 0.6], [0.23, 0.55], [0.3, 0.1], [0.9, 0.15]];

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const b6: number[] = [], a6: number[] = [], f3: number[] = [], S = [0, 0, 0], fist: number[] = [];

/** a goal-aligned vector into the pelvis frame (where the pose channels live), written to g[at..] with an offset */
function toPelvis(g: Pose, at: number, x: number, y: number, z: number, add: number[] | null) {
  _v.set(x, y, z).applyQuaternion(_q);
  g[at] = _v.x + (add?.[0] ?? 0); g[at + 1] = _v.y + (add?.[1] ?? 0); g[at + 2] = _v.z + (add?.[2] ?? 0);
}

/** Write the pose t seconds after the flick into g (which holds the ready pose). `palm` gets the palm normal, goal-aligned. */
export function throwPose(g: Pose, t: number, palm: THREE.Vector3) {
  const [py, pz, pyaw, pitch, yaw, roll] = curve(t, BODY, b6);
  const look = -(pyaw + yaw) * 0.75; // eyes stay on the goal while the trunk turns under them
  put(g, {
    pel: [0, py, pz], pelR: [0.04, pyaw, 0], tor: [pitch, yaw, roll], head: [-0.05 - pitch * 0.6, look, -roll * 0.6],
    kp0: [-0.3, 0, 1], kp1: [0.1, 0, 1], fist0: curve(t, FIST, fist)[0], fist1: 0.15,
  }, { lidL: 0.85, lidR: 0.85, tiltL: -0.9, tiltR: -0.9, open: t > 0.17 && t < 0.4 ? 0.5 : 0.15, squint: 0.5, browL: -0.4, browR: -0.4, smile: -0.1 });
  _q.setFromEuler(_e.set(0.04, pyaw, 0)).invert();
  const a = curve(t, ARM, a6);
  shoulderP(g, 0, S); const reach = curve(t, REACH, fist)[0];
  toPelvis(g, CH.hp0, a[0] * reach, a[1] * reach, a[2] * reach, S); toPelvis(g, CH.hl0, a[3], a[4], a[5], null);
  const n = curve(t, PALM, f3); palm.set(n[0], n[1], n[2]).normalize(); toPelvis(g, CH.hq0, palm.x, palm.y, palm.z, null);
  const f = curve(t, FREE, f3), back = curve(t, TUCK, fist)[0];
  shoulderP(g, 1, S); const aim = curve(t, AIM, fist)[0];
  toPelvis(g, CH.hp1, f[0] * aim, f[1] * aim, f[2] * aim, S); toPelvis(g, CH.hl1, 0.7 - 0.45 * back, -0.5, -back, null); toPelvis(g, CH.hq1, -0.5, -0.5, 0.7, null);
}
