// Turns a finger swipe (or mouse drag) into a shot. All screen quantities are normalised by the canvas height H,
// so the same swipe feels the same on a phone, a tablet and a desktop window.
//
// WYSIWYG: the swipe's direction from the ball's screen position is extended to a "reach" point P on screen; the
// camera ray through P hits the goal plane (z = 0) at the aim point. Short lazy swipe -> P is near the ball -> low
// and soft; long fast swipe -> P is far up -> high and hard.
import * as THREE from 'three';
import { SHOT_SPEED_MIN, SHOT_SPEED_MAX } from './constants';

export interface Sample { x: number; y: number; t: number } // CSS px relative to the canvas, ms

// ---- tuning knobs ----
export const FLICK = {
  MIN_LEN: 0.05, // swipes shorter than this (x H) are taps
  MIN_SPEED: 0.5, // x H per second: slower is not a throw
  MIN_UP: 0.3, // -dy/len must exceed this: swipe has to go upward (about +-72 degrees of vertical)
  SPEED_LO: 1.0, SPEED_HI: 3.6, // x H/s mapped onto SHOT_SPEED_MIN..SHOT_SPEED_MAX
  REACH_GAIN: 0.83, REACH_PER_SPEED: 0.15, // reach = length * (GAIN + PER_SPEED * speed[H/s]); finger travels less than the ball
  TAIL: 0.4, // fraction of the path (from the end) whose heading is blended into the aim direction
  TAIL_WEIGHT: 0.4,
  WINDOW_MS: 70, LOOKBACK_MS: 260, // speed = fastest 70 ms window within the last 260 ms before release
  CURVE_DEAD_DEG: 8, CURVE_FULL_DEG: 45, CURVE_MIN_LEN: 0.12, // heading change of the path that gives sidespin
  AIM_Y_MIN: 0.08, AIM_Y_MAX: 3.4, AIM_X_MAX: 5,
};

export const reachGain = (speedHPerS: number) => FLICK.REACH_GAIN + FLICK.REACH_PER_SPEED * speedHPerS;

const _p = new THREE.Vector3(), _o = new THREE.Vector3(), _d = new THREE.Vector3();

function pathLen(s: Sample[], a = 0, b = s.length - 1) {
  let l = 0;
  for (let i = a + 1; i <= b; i++) l += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
  return l;
}

/** Fastest short window near the end of the gesture, in H per second. */
function releaseSpeed(s: Sample[], H: number, lookback = FLICK.LOOKBACK_MS): number {
  const tEnd = s[s.length - 1].t;
  let best = 0;
  for (let j = s.length - 1; j > 0 && tEnd - s[j].t < lookback; j--) {
    let i = j - 1;
    while (i > 0 && s[j].t - s[i].t < FLICK.WINDOW_MS) i--;
    const dt = s[j].t - s[i].t;
    if (dt < 20) continue;
    best = Math.max(best, (pathLen(s, i, j) / dt) * 1000 / H);
  }
  return best;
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
export function screenToGoalPlane(camera: THREE.Camera, size: { width: number; height: number }, x: number, y: number, out = new THREE.Vector3()): THREE.Vector3 {
  _o.setFromMatrixPosition(camera.matrixWorld);
  _d.set((x / size.width) * 2 - 1, -(y / size.height) * 2 + 1, 0.5).unproject(camera).sub(_o).normalize();
  const t = _d.z < -1e-4 ? -_o.z / _d.z : 60;
  out.copy(_o).addScaledVector(_d, t);
  out.z = 0;
  out.x = Math.max(-FLICK.AIM_X_MAX, Math.min(FLICK.AIM_X_MAX, out.x));
  out.y = Math.max(FLICK.AIM_Y_MIN, Math.min(FLICK.AIM_Y_MAX, out.y));
  return out;
}

function aimFrom(s: Sample[], camera: THREE.Camera, size: { width: number; height: number }, ballPos: THREE.Vector3, speedH: number, minLen: number): THREE.Vector3 | null {
  if (s.length < 2) return null;
  const H = size.height;
  _p.copy(ballPos).project(camera);
  const bx = (_p.x * 0.5 + 0.5) * size.width, by = (-_p.y * 0.5 + 0.5) * H;
  const a = s[0], z = s[s.length - 1];
  let dx = z.x - a.x, dy = z.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < minLen * H || -dy / len < FLICK.MIN_UP) return null;
  // blend in the heading of the last part of the path (what the finger was doing as it let go)
  const tail = { x: 0, y: 0 };
  along(s, 1 - FLICK.TAIL, tail);
  const tx = z.x - tail.x, ty = z.y - tail.y, tl = Math.hypot(tx, ty);
  dx /= len; dy /= len;
  if (tl > 4) { dx = dx * (1 - FLICK.TAIL_WEIGHT) + (tx / tl) * FLICK.TAIL_WEIGHT; dy = dy * (1 - FLICK.TAIL_WEIGHT) + (ty / tl) * FLICK.TAIL_WEIGHT; const n = Math.hypot(dx, dy); dx /= n; dy /= n; }
  if (-dy < FLICK.MIN_UP * 0.8) return null;
  const reach = len * reachGain(speedH);
  return screenToGoalPlane(camera, size, bx + dx * reach, by + dy * reach);
}

export function flickToShot(samples: Sample[], camera: THREE.Camera, size: { width: number; height: number }, ballPos: THREE.Vector3): { aim: THREE.Vector3; speed: number; curve: number } | null {
  if (samples.length < 2) return null;
  const H = size.height;
  const u = releaseSpeed(samples, H);
  if (u < FLICK.MIN_SPEED) return null;
  const aim = aimFrom(samples, camera, size, ballPos, u, FLICK.MIN_LEN);
  if (!aim) return null;
  const k = Math.min(1, Math.max(0, (u - FLICK.SPEED_LO) / (FLICK.SPEED_HI - FLICK.SPEED_LO)));
  const speed = SHOT_SPEED_MIN + (SHOT_SPEED_MAX - SHOT_SPEED_MIN) * (k * k * (3 - 2 * k));
  return { aim, speed, curve: curveOf(samples, H) };
}

/** Live estimate while the finger is still down (the keeper's eyes follow it). */
export function dragAim(samples: Sample[], camera: THREE.Camera, size: { width: number; height: number }, ballPos: THREE.Vector3): THREE.Vector3 | null {
  if (samples.length < 2) return null;
  const u = Math.max(1.0, releaseSpeed(samples, size.height));
  return aimFrom(samples, camera, size, ballPos, u, 0.025);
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

export interface Shot { aim: THREE.Vector3; speed: number; curve: number }
const speedOf = (u: number) => { const k = Math.min(1, Math.max(0, (u - FLICK.SPEED_LO) / (FLICK.SPEED_HI - FLICK.SPEED_LO))); return SHOT_SPEED_MIN + (SHOT_SPEED_MAX - SHOT_SPEED_MIN) * (k * k * (3 - 2 * k)); };

/**
 * The shot flickToShot would give if the finger let go now. Stays put while the finger rests: the speed is the
 * fastest the drag has been so far (not the instantaneous one). Pass the previous result as `prev` to smooth it
 * (it is updated in place and returned); null = not a throw yet.
 */
export function dragShot(samples: Sample[], camera: THREE.Camera, size: { width: number; height: number }, ballPos: THREE.Vector3, prev?: Shot | null, smooth = 0.4): Shot | null {
  if (samples.length < 2) return null;
  const H = size.height;
  const u = releaseSpeed(samples, H, Infinity);
  if (u < FLICK.MIN_SPEED) return null;
  const aim = aimFrom(samples, camera, size, ballPos, u, FLICK.MIN_LEN);
  if (!aim) return null;
  const speed = speedOf(u), curve = curveOf(samples, H);
  if (!prev) return { aim: aim.clone(), speed, curve };
  prev.aim.lerp(aim, smooth); prev.speed += (speed - prev.speed) * smooth; prev.curve += (curve - prev.curve) * smooth;
  return prev;
}
