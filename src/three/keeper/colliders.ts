import * as THREE from 'three';
import type { Capsule } from '../types';
import type { CharacterRig } from '../character/rig';
import type { KeeperBrain } from './brain';
import { HEAD_C } from './geo';

const V = () => new THREE.Vector3();
const A = V(), B = V(), C = V(), W = V();

/** Capsule layout: head, torso, then per side (arm, forearm, hand), then per side (thigh, shin, foot). Radii are the cartoon's. */
export const CAP_PARTS: Capsule['part'][] = ['head', 'torso', 'arm', 'arm', 'hand', 'arm', 'arm', 'hand', 'leg', 'leg', 'foot', 'leg', 'leg', 'foot'];
export const CAP_RADII = [0.125, 0.165, 0.056, 0.048, 0.078, 0.056, 0.048, 0.078, 0.09, 0.064, 0.066, 0.09, 0.064, 0.066];

function setCap(b: KeeperBrain, k: number, a: THREE.Vector3, c: THREE.Vector3, dt: number, r?: number) {
  const cp = b.caps[k]; cp.a.copy(a); cp.b.copy(c); if (r !== undefined) cp.r = r;
  C.addVectors(a, c).multiplyScalar(0.5);
  if (dt > 0) cp.vel!.subVectors(C, b.prevMid[k]).divideScalar(dt); else cp.vel!.set(0, 0, 0);
  b.prevMid[k].copy(C);
}

/** Capsules from the procedural joints (cartoon body, and the Node reach test). */
export function updateColliders(b: KeeperBrain, dt: number) {
  const sk = b.sk, set = (k: number, a: THREE.Vector3, c: THREE.Vector3) => setCap(b, k, a, c, dt);
  sk.head.localToWorld(A.copy(HEAD_C)); set(0, A, A);
  sk.pelvis.getWorldPosition(A); sk.chest.localToWorld(B.set(0, 0.22, 0)); set(1, A, B);
  for (let i = 0; i < 2; i++) {
    const k = 2 + i * 3;
    sk.sh[i].getWorldPosition(A); sk.el[i].getWorldPosition(B); set(k, A, B);
    sk.wr[i].getWorldPosition(B); sk.el[i].getWorldPosition(A); set(k + 1, A, B);
    sk.wr[i].getWorldPosition(A); sk.wr[i].localToWorld(B.set(0, -0.09, 0)); set(k + 2, A, B);
    const j = 8 + i * 3;
    sk.hip[i].getWorldPosition(A); sk.kn[i].getWorldPosition(B); set(j, A, B);
    sk.an[i].getWorldPosition(B); sk.kn[i].getWorldPosition(A); set(j + 1, A, B);
    sk.an[i].getWorldPosition(A); sk.an[i].localToWorld(B.set(0, -0.045, 0.17)); set(j + 2, A, B);
  }
}

/** Capsules fitted to the GLB's real bone positions (world space). */
export function fitColliders(b: KeeperBrain, rig: CharacterRig, dt: number) {
  rig.group.updateMatrixWorld(true);
  const P = (n: string, o: THREE.Vector3) => rig.bone(n).getWorldPosition(o), s = rig.scale;
  const set = (k: number, a: THREE.Vector3, c: THREE.Vector3, r: number) => setCap(b, k, a, c, dt, r * s);
  P('head', A); B.copy(A).add(W.set(0, 0.095 * s, 0.025 * s)); set(0, B, B, 0.105);
  P('pelvis', A); P('spine_03', B); B.lerp(P('neck_01', C), 0.55); set(1, A, B, 0.15);
  for (const [i, sd] of [[0, 'r'], [1, 'l']] as const) {
    const k = 2 + i * 3, j = 8 + i * 3;
    P(`upperarm_${sd}`, A); P(`lowerarm_${sd}`, B); set(k, A, B, 0.05);
    P(`lowerarm_${sd}`, A); P(`hand_${sd}`, B); set(k + 1, A, B, 0.042);
    P(`hand_${sd}`, A); P(`middle_02_${sd}`, B); set(k + 2, A, B, 0.06);
    P(`thigh_${sd}`, A); P(`calf_${sd}`, B); set(j, A, B, 0.085);
    P(`calf_${sd}`, A); P(`foot_${sd}`, B); set(j + 1, A, B, 0.058);
    P(`foot_${sd}`, A); P(`ball_${sd}`, B); B.y += 0.025 * s; B.add(W.set(0, 0, 0.05 * s).applyQuaternion(b.sk.root.quaternion)); set(j + 2, A, B, 0.058);
  }
}
