import * as THREE from 'three';

/** Damped spring toward a goal: omega (rad/s) = stiffness, zeta 1 = critical, <1 overshoots. Sub-stepped, stable. */
export function springStep(s: { x: number; v: number }, goal: number, omega: number, zeta: number, dt: number) {
  const n = Math.max(1, Math.ceil((dt * omega) / 0.35));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    const a = omega * omega * (goal - s.x) - 2 * zeta * omega * s.v;
    s.v += a * h;
    s.x += s.v * h;
  }
}

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const smoother = (t: number) => { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
export const easeOut = (t: number) => { t = clamp(t, 0, 1); return 1 - (1 - t) * (1 - t) * (1 - t); };

/** Small deterministic PRNG (so Node sweeps are reproducible). */
export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
/** Quaternion with local +Y = y, local +Z ~ z (orthogonalised). */
export function basisYZ(out: THREE.Quaternion, y: THREE.Vector3, z: THREE.Vector3) {
  _y.copy(y).normalize();
  _z.copy(z).addScaledVector(_y, -z.dot(_y));
  if (_z.lengthSq() < 1e-8) _z.set(0, 0, 1).addScaledVector(_y, -_y.z);
  if (_z.lengthSq() < 1e-8) _z.set(1, 0, 0);
  _z.normalize();
  _x.crossVectors(_y, _z);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}
/** Quaternion with local +Y = y and local +X = x (hinge axis). */
export function basisYX(out: THREE.Quaternion, y: THREE.Vector3, x: THREE.Vector3) {
  _y.copy(y).normalize();
  _x.copy(x).addScaledVector(_y, -x.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}

export const ikOpts = { stable: true };
const _u = new THREE.Vector3(), _e = new THREE.Vector3(), _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3(), _ax = new THREE.Vector3();
/**
 * Analytic two-bone IK. Bones hang along local -Y of their joint. Writes world quaternions for the upper and
 * lower bone joints. Returns the achieved tip reach (0..1 of full extension) so callers can see "stretched".
 */
export function twoBone(S: THREE.Vector3, T: THREE.Vector3, pole: THREE.Vector3, La: number, Lb: number,
  qUpper: THREE.Quaternion, qLower: THREE.Quaternion, elbowOut?: THREE.Vector3, hint?: THREE.Vector3) {
  _u.subVectors(T, S);
  let d = _u.length();
  const max = (La + Lb) * 0.999, min = Math.abs(La - Lb) * 1.05 + 0.02;
  if (d < 1e-5) { _u.set(0, -1, 0); d = 1e-5; } else _u.divideScalar(d);
  const dd = clamp(d, min, max);
  _e.copy(pole).addScaledVector(_u, -pole.dot(_u));
  if (_e.lengthSq() < 1e-6) _e.set(0, 0, -1).addScaledVector(_u, _u.z);
  if (hint && ikOpts.stable) {
    // when the limb points along its pole the bend plane is ill defined: hold the previous bend direction and ease into the new one
    const k = clamp((_e.length() / Math.max(1e-6, pole.length()) - 0.12) / 0.5, 0, 1), w = k * k * (3 - 2 * k);
    hint.addScaledVector(_u, -hint.dot(_u)); if (hint.lengthSq() < 1e-6) hint.copy(_e);
    _e.normalize(); hint.normalize(); _e.multiplyScalar(w).addScaledVector(hint, 1 - w);
    if (_e.lengthSq() < 1e-6) _e.copy(hint);
    hint.copy(_e);
  }
  _e.normalize();
  const a = (La * La - Lb * Lb + dd * dd) / (2 * dd);
  const h = Math.sqrt(Math.max(0, La * La - a * a));
  // elbow position relative to S
  _d1.copy(_u).multiplyScalar(a).addScaledVector(_e, h);
  if (elbowOut) elbowOut.copy(_d1).add(S);
  _d2.copy(_u).multiplyScalar(dd).sub(_d1); // elbow -> tip
  _d1.divideScalar(La); _d2.divideScalar(Lb);
  // hinge axis = bend plane normal; bones hang along -Y so local +Y = -dir
  // (d1 x d2 is -(u x e) scaled: use the pole form, which stays well defined when the limb is almost straight)
  if (ikOpts.stable) _ax.crossVectors(_e, _u); else { _ax.crossVectors(_d1, _d2); if (_ax.lengthSq() < 1e-8) _ax.crossVectors(_u, _e); }
  _ax.normalize();
  _d1.negate(); _d2.negate();
  basisYX(qUpper, _d1, _ax);
  basisYX(qLower, _d2, _ax);
  return dd / (La + Lb);
}
