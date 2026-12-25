// The endpoint sets aim, speed sets power, and a bend in the path adds spin.
// Screen distances are normalised by canvas height, in CSS pixels.
import * as THREE from 'three';
import { BALL_R, SHOT_SPEED_MIN, SHOT_SPEED_MAX } from './constants';

export interface Sample { x: number; y: number; t: number } // CSS px relative to the canvas, ms

// ---- tuning knobs ----
export const FLICK = {
  MIN_LEN: 0.05, // swipes shorter than this (x H) are taps
  MIN_SPEED: 0.5, // x H per second: slower is not a throw
  MIN_UP: 0.015, // x H. A low corner can be almost level with Maja's hand.
  SPEED_LO: 1.0, SPEED_HI: 3.6, // x H/s mapped onto SHOT_SPEED_MIN..SHOT_SPEED_MAX
  WINDOW_MS: 70, // fastest short window over the drag
  CURVE_DEAD_DEG: 8, CURVE_FULL_DEG: 45, CURVE_MIN_LEN: 0.12, // heading change of the path that gives sidespin
  FINGER_LIFT: 0.1, // x H: on touch screens the target sits this far above the fingertip, so the finger does not cover it
  AIM_Y_MIN: BALL_R + 0.01, AIM_Y_MAX: 3.4, AIM_X_MAX: 5,
};

type Size = { width: number; height: number };
export interface Shot { aim: THREE.Vector3; speed: number; curve: number }

const _o = new THREE.Vector3(), _d = new THREE.Vector3();

function pathLen(s: Sample[], a = 0, b = s.length - 1) {
  let l = 0;
  for (let i = a + 1; i <= b; i++) l += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
  return l;
}

function windowSpeed(s: Sample[], end: number, H: number) {
  let i = end - 1;
  while (i > 0 && s[end].t - s[i].t < FLICK.WINDOW_MS) i--;
  const dt = s[end].t - s[i].t;
  if (dt < 20) return 0;
  return Math.hypot(s[end].x - s[i].x, s[end].y - s[i].y) * 1000 / (dt * H);
}

/** Point `frac` of the way along the path (by length). */
function along(s: Sample[], frac: number, out: { x: number; y: number }) {
  const total = pathLen(s);
  let want = total * frac, acc = 0;
  for (let i = 1; i < s.length; i++) {
    const l = Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
    if (acc + l >= want && l > 0) { const f = (want - acc) / l; out.x = s[i - 1].x + (s[i].x - s[i - 1].x) * f; out.y = s[i - 1].y + (s[i].y - s[i - 1].y) * f; return; }
    acc += l;
  }
  out.x = s[s.length - 1].x; out.y = s[s.length - 1].y;
}

/** Screen point -> point on the plane z = 0 (clamped to something sensible). */
export function screenToGoalPlane(camera: THREE.Camera, size: Size, x: number, y: number, out = new THREE.Vector3()): THREE.Vector3 {
  _o.setFromMatrixPosition(camera.matrixWorld);
  _d.set((x / size.width) * 2 - 1, -(y / size.height) * 2 + 1, 0.5).unproject(camera).sub(_o).normalize();
  const t = _d.z < -1e-4 ? -_o.z / _d.z : 60;
  out.copy(_o).addScaledVector(_d, t);
  out.z = 0;
  out.x = Math.max(-FLICK.AIM_X_MAX, Math.min(FLICK.AIM_X_MAX, out.x));
  out.y = Math.max(FLICK.AIM_Y_MIN, Math.min(FLICK.AIM_Y_MAX, out.y));
  return out;
}

/** Heading change between the first and last part of the path -> sidespin (+ = curves to the right). */
function curveOf(s: Sample[], H: number): number {
  if (s.length < 6 || pathLen(s) < FLICK.CURVE_MIN_LEN * H) return 0;
  const p0 = s[0], p1 = { x: 0, y: 0 }, p2 = { x: 0, y: 0 }, p3 = s[s.length - 1];
  along(s, 0.4, p1); along(s, 0.6, p2);
  const ax = p1.x - p0.x, ay = p1.y - p0.y, bx = p3.x - p2.x, by = p3.y - p2.y;
  if (Math.hypot(ax, ay) < 3 || Math.hypot(bx, by) < 3) return 0;
  const turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180 / Math.PI; // + = clockwise on screen
  const m = Math.max(0, Math.abs(turn) - FLICK.CURVE_DEAD_DEG) / (FLICK.CURVE_FULL_DEG - FLICK.CURVE_DEAD_DEG);
  return Math.sign(turn) * Math.min(1, m);
}

/** Keep the start and peak speed through holds and fine adjustments. Only
 * thin the older path samples, leaving the recent speed window intact. */
export class FlickGesture {
  private samples: Sample[] = [];
  private peak = 0;
  get start() { return this.samples[0]; }
  get tip() { return this.samples[this.samples.length - 1]; }

  add(p: Sample, height: number) {
    const s = this.samples;
    if (s.length && p.x === this.tip.x && p.y === this.tip.y) return;
    if (s.length >= 192) s.splice(0, 128, ...s.slice(0, 128).filter((_, i) => i % 2 === 0));
    s.push(p);
    if (s.length > 1) this.peak = Math.max(this.peak, windowSpeed(s, s.length - 1, height));
  }

  /** lift: how far above the last point to aim (x H) */
  shot(camera: THREE.Camera, size: Size, lift = 0): Shot | null {
    if (this.samples.length < 2) return null;
    const a = this.start, z = this.tip;
    const up = a.y - z.y, len = Math.hypot(z.x - a.x, up);
    if (len < FLICK.MIN_LEN * size.height || up < FLICK.MIN_UP * size.height) return null;
    if (this.peak < FLICK.MIN_SPEED) return null;
    const k = THREE.MathUtils.clamp((this.peak - FLICK.SPEED_LO) / (FLICK.SPEED_HI - FLICK.SPEED_LO), 0, 1);
    const speed = THREE.MathUtils.lerp(SHOT_SPEED_MIN, SHOT_SPEED_MAX, k * k * (3 - 2 * k));
    return { aim: screenToGoalPlane(camera, size, z.x, z.y - lift * size.height), speed, curve: curveOf(this.samples, size.height) };
  }
}

/** Batch version for recorded drags and the aim lab. */
export function flickToShot(samples: Sample[], camera: THREE.Camera, size: Size) {
  const drag = new FlickGesture();
  for (const p of samples) drag.add(p, size.height);
  return drag.shot(camera, size);
}
