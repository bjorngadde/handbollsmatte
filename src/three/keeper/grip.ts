import * as THREE from 'three';
import { BALL_R } from '../constants';
import type { CharacterRig } from '../character/rig';

/**
 * Catching: when the ball meets her with both palms around it, she holds it instead of parrying it.
 * A palm is the midpoint of the wrist and the middle-finger knuckle.
 */
export const GRIP = {
  reach: 0.29, // each palm (behind the fingers) within this of the ball centre (m) counts as a hand on the ball
  tight: 0.21, // ... this close and a hard shot is still caught
  hard: 15, // m/s: faster shots are parried unless both palms are tight on it
  apart: 0.34, // palms farther apart than this: she holds it in one hand
  gather: 0.26, // a ball already bobbling on her (second touch) with one palm this close: she smothers it
  gatherSpeed: 10, // ... as long as it is slower than this (m/s)
};

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _l = new THREE.Vector3(), _r = new THREE.Vector3(), _c = new THREE.Vector3();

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

/** Where the held ball sits: between the palms, or out in one hand once they part (`prev` picks the hand it is in). */
export function holdPoint(rig: CharacterRig, prev: THREE.Vector3, out: THREE.Vector3) {
  if (!palm(rig, 'l', _l) || !palm(rig, 'r', _r)) return out.copy(prev);
  const apart = _l.distanceTo(_r);
  const mid = _c.addVectors(_l, _r).multiplyScalar(0.5);
  if (apart < GRIP.apart) return out.copy(mid);
  // one hand: the one nearer the ball, with the ball a radius out from the palm, away from her chest
  const hand = _l.distanceTo(prev) < _r.distanceTo(prev) ? _l : _r;
  rig.bones.get('spine_03')?.getWorldPosition(_a);
  const away = _b.subVectors(hand, _a).normalize();
  const one = _a.copy(hand).addScaledVector(away, BALL_R + 0.012); // palm skin on the ball surface
  // blend from between the palms to one hand as they part, so the ball never jumps
  return out.copy(mid).lerp(one, THREE.MathUtils.smoothstep(apart, GRIP.apart, GRIP.apart + 0.12));
}
