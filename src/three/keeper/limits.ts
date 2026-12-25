import * as THREE from 'three';
import type { CharacterRig } from '../character/rig';

const rad = THREE.MathUtils.degToRad;
const axis = new THREE.Vector3(), dir = new THREE.Vector3(), correction = new THREE.Quaternion();
const bend = new THREE.Vector3();

interface Hinge {
  from: THREE.Vector3;
  to: THREE.Vector3;
  restBend: THREE.Vector3;
  parent: THREE.Quaternion;
  tolerance: number;
}

/** Local limits on Anna's final pose, including clip fades, IK and hit reactions.
 * Capture the bind pose before the first rig.update(). Speeds are in rad/s. */
export class KeeperLimits {
  private joints: {
    q: THREE.Quaternion; prev: THREE.Quaternion; speed: number;
    rest: THREE.Quaternion; range: number;
    hinge?: Hinge;
  }[] = [];
  private hasPrevious = false;

  constructor(rig: Pick<CharacterRig, 'bone'>) {
    for (const side of ['r', 'l']) {
      const add = (name: string, speed: number, degrees = 180, tip?: string, tolerance = 0) => {
        const bone = rig.bone(`${name}_${side}`), q = bone.quaternion;
        // The elbow/knee angle is between the two bone directions. Measuring
        // quaternion distance here would count forearm twist as flexion.
        let hinge: Hinge | undefined;
        if (tip) {
          const from = bone.position.clone().normalize();
          const to = rig.bone(`${tip}_${side}`).position.clone().normalize();
          const restBend = to.clone().applyQuaternion(q).projectOnPlane(from).normalize();
          hinge = { from, to, restBend, parent: bone.parent!.quaternion, tolerance: rad(tolerance) };
        }
        this.joints.push({ q, prev: q.clone(), speed, rest: q.clone(), range: rad(degrees), hinge });
      };
      add('upperarm', 24);
      add('lowerarm', 24, 145, 'hand', 15);
      add('hand', 22, 65);
      add('thigh', 20);
      add('calf', 24, 145, 'foot', 22);
      add('foot', 20, 55);
    }
  }

  reset() { this.hasPrevious = false; }

  apply(dt: number) {
    for (const { q, rest, range, hinge } of this.joints) {
      q.normalize();
      if (hinge) {
        const { from, to, restBend, parent, tolerance } = hinge;
        dir.copy(to).applyQuaternion(q);
        const angle = dir.angleTo(from);
        if (angle > range) {
          correction.setFromUnitVectors(dir, from);
          axis.set(correction.x, correction.y, correction.z).normalize();
          q.premultiply(correction.setFromAxisAngle(axis, angle - range));
        }
        // Take excess sideways bend at the shoulder or hip. Equal and opposite
        // twists leave the wrist/ankle in place. Ignore nearly straight limbs.
        if (angle > 0.2) {
          bend.copy(to).applyQuaternion(q).projectOnPlane(from).normalize();
          const twist = Math.atan2(axis.crossVectors(restBend, bend).dot(from), restBend.dot(bend));
          const excess = twist - THREE.MathUtils.clamp(twist, -tolerance, tolerance);
          correction.setFromAxisAngle(from, excess * THREE.MathUtils.smoothstep(angle, 0.2, 0.6));
          parent.multiply(correction);
          q.premultiply(correction.invert());
        }
      } else if (range < Math.PI && q.angleTo(rest) > range) {
        q.slerp(rest, 1 - range / q.angleTo(rest));
      }
    }
    for (const { q, prev, speed } of this.joints) {
      if (this.hasPrevious) {
        prev.rotateTowards(q, speed * dt);
        q.copy(prev);
      } else prev.copy(q);
    }
    this.hasPrevious = true;
  }
}
