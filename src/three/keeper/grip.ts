import * as THREE from 'three';
import type { CharacterRig } from '../character/rig';

/**
 * Catching: when the ball meets her with both palms around it, she holds it instead of parrying it.
 * A palm is the midpoint of the wrist and the middle-finger knuckle.
 */
export const GRIP = {
  reach: 0.29, // each palm (behind the fingers) within this of the ball centre (m) counts as a hand on the ball
  tight: 0.21, // ... this close and a hard shot is still caught
  hard: 15, // m/s: faster shots are parried unless both palms are tight on it
  apart: 0.34, // palms farther apart than this cannot both be on the ball
  gather: 0.26, // a ball already bobbling on her (second touch) with one palm this close: she smothers it
  gatherSpeed: 10, // ... as long as it is slower than this (m/s)
  pullIn: 0.55, // s: a caught ball is gathered in to her chest
};

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _l = new THREE.Vector3(), _r = new THREE.Vector3();

function palm(rig: CharacterRig, side: 'l' | 'r', out: THREE.Vector3) {
  const h = rig.bones.get(`hand_${side}`), m = rig.bones.get(`middle_01_${side}`);
  if (!h || !m) return null;
  h.getWorldPosition(_a); m.getWorldPosition(_b);
  return out.addVectors(_a, _b).multiplyScalar(0.5);
}

/** Can she hold this ball? Both hands on a ball arriving at `speed`, or (from the second touch, `touches` >= 2) a
 *  ball bobbling on her that one hand can gather in, instead of her arms sweeping it on into her own net. */
export function canGrip(rig: CharacterRig, ball: THREE.Vector3, speed: number, touches = 1) {
  if (!palm(rig, 'l', _l) || !palm(rig, 'r', _r)) return false;
  const dl = _l.distanceTo(ball), dr = _r.distanceTo(ball);
  const lim = speed > GRIP.hard ? GRIP.tight : GRIP.reach;
  if (dl < lim && dr < lim && _l.distanceTo(_r) < GRIP.apart + 0.1) return true;
  return touches >= 2 && speed < GRIP.gatherSpeed && Math.min(dl, dr) < GRIP.gather;
}
