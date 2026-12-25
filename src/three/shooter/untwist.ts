import * as THREE from 'three';
import type { CharacterRig } from '../character/rig';

/*
 * The IK and the wrist fit can roll the upper arm one way and the forearm the other by well over 90 degrees, which wrings the
 * skin (there are no twist bones). Share the net roll out along the arm instead. Each bone only turns about its own axis and
 * its child is counter-turned, so joints, hand orientation and the ball stay exactly where they were.
 */
const UPPER = 0.2, FORE = 0.6;
const _q = new THREE.Quaternion(), _r = new THREE.Quaternion(), _a = new THREE.Vector3();
const wrap = (x: number) => x - Math.round(x / (2 * Math.PI)) * 2 * Math.PI;

/** roll of a bone about `_a` (its own axis) relative to the bind pose */
function roll(rig: CharacterRig, b: THREE.Object3D, child: THREE.Object3D) {
  _a.copy(child.position).normalize();
  _q.copy(rig.bindRoot.getObjectByName(b.name)!.quaternion).invert().multiply(b.quaternion);
  return wrap(2 * Math.atan2(_q.x * _a.x + _q.y * _a.y + _q.z * _a.z, _q.w));
}
/** turn `b` by d about the axis to `child`, leaving the child where and how it was */
function turn(b: THREE.Object3D, child: THREE.Object3D, d: number) {
  _a.copy(child.position).normalize();
  b.quaternion.multiply(_r.setFromAxisAngle(_a, d)); child.quaternion.premultiply(_r.invert());
}

export function untwist(rig: CharacterRig) {
  for (const s of ['r', 'l']) {
    const up = rig.bone(`upperarm_${s}`), fore = rig.bone(`lowerarm_${s}`), hand = rig.bone(`hand_${s}`), mid = rig.bone(`middle_01_${s}`);
    const tu = roll(rig, up, fore), net = wrap(tu + roll(rig, fore, hand) + roll(rig, hand, mid));
    turn(up, fore, net * UPPER - tu);
    turn(fore, hand, wrap(net * FORE - roll(rig, fore, hand)));
    up.updateMatrixWorld(true);
  }
}
