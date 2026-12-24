// Ball flight, collisions, net catch and shot judging. Pure TS (only three's Vector3), no React.
import * as THREE from 'three';
import { BALL_R, BALL_MASS, GRAVITY, GOAL_HALF, GOAL_H, POST, NET_DEPTH_TOP, NET_DEPTH_FLOOR, CORNER_EDGE } from './constants';
import type { BallSim, BallEvent, Capsule, ShotPrediction, ShotResult } from './types';

export const PHYS_DT = 1 / 240;

// ---- tuning knobs ----
const RHO = 1.2, CD = 0.47;
const K_DRAG = (0.5 * RHO * CD * Math.PI * BALL_R * BALL_R) / BALL_MASS; // a = K_DRAG |v| v
const K_MAGNUS = 0.0085; // a = K_MAGNUS * (spin x v); a full curve (SPIN_FULL) bends a 12 m/s shot ~0.7 m over 7 m
export const SPIN_FULL = 40; // rad/s of sidespin at curve = +-1
const SPIN_DECAY = 0.12; // 1/s
const E_FLOOR = 0.72, MU_FLOOR = 0.45;
const E_POST = 0.6, MU_POST = 0.25;
const POST_ROUND = 0.012; // edge radius of the posts
const INERTIA = 2 / 3; // hollow sphere: I = INERTIA m r^2
const K_NET = 60, C_NET = 7; // net spring (N/m) and damping (N s/m)

const V = () => new THREE.Vector3();

interface Internal {
  side: 0 | 1 | 2; // 0 not decided, 1 ball is inside the goal volume, 2 outside it
  crossedIn: boolean; goalDone: boolean; wideDone: boolean;
  cross: THREE.Vector3;
  prevZ: number;
  touching: Set<number>;
}
const states = new WeakMap<BallSim, Internal>();
function stateOf(b: BallSim): Internal {
  let s = states.get(b);
  if (!s) { s = { side: 0, crossedIn: false, goalDone: false, wideDone: false, cross: V(), prevZ: b.pos.z, touching: new Set() }; states.set(b, s); }
  return s;
}
/** Forget contact bookkeeping (call when you reuse a BallSim object for a new shot; launch() already returns a fresh one). */
export function resetBallState(b: BallSim) { states.delete(b); }

// ---- scratch ----
const _n = V(), _q = V(), _d = V(), _vr = V(), _vt = V(), _w = V(), _t = V(), _sv = V();

/** Free flight: gravity, quadratic drag, Magnus, spin decay. Semi-implicit Euler. */
function integrate(b: BallSim, dt: number) {
  const v = b.vel, w = b.spin;
  const sp = v.length();
  _w.crossVectors(w, v).multiplyScalar(K_MAGNUS);
  v.x += (_w.x - K_DRAG * sp * v.x) * dt;
  v.y += (_w.y - K_DRAG * sp * v.y - GRAVITY) * dt;
  v.z += (_w.z - K_DRAG * sp * v.z) * dt;
  b.pos.addScaledVector(v, dt);
  w.multiplyScalar(Math.exp(-SPIN_DECAY * dt));
}

/**
 * Impulse response against a surface with unit normal n (pointing at the ball) moving with sv.
 * Handles restitution, Coulomb friction coupled to spin (so studsskott and post spin look right).
 * Returns the approach speed (>0 when it was approaching).
 */
function resolve(b: BallSim, n: THREE.Vector3, e: number, mu: number, sv: THREE.Vector3 | null, rest = 0.9): number {
  _vr.copy(b.vel); if (sv) _vr.sub(sv);
  const vn = _vr.dot(n);
  let jn = 0;
  if (vn < 0) { jn = -(1 + (-vn > rest ? e : 0)) * vn; b.vel.addScaledVector(n, jn); }
  // friction at the contact point: slip = tangential rel. velocity + (w x r), r = -R n
  _vt.copy(_vr).addScaledVector(n, -vn);
  _t.crossVectors(b.spin, n).multiplyScalar(-BALL_R);
  _vt.add(_t);
  _vt.addScaledVector(n, -_vt.dot(n));
  const slip = _vt.length();
  if (slip > 1e-5) {
    const jmax = mu * Math.max(jn, GRAVITY / 240);
    const jt = Math.min(jmax, slip / (1 + 1 / INERTIA));
    _vt.multiplyScalar(-jt / slip); // impulse per unit mass
    b.vel.add(_vt);
    _t.crossVectors(n, _vt).multiplyScalar(-1 / (INERTIA * BALL_R));
    b.spin.add(_t);
  }
  return -vn;
}

// ---- static geometry: posts and bar as rounded boxes ----
const BOXES = [
  { min: new THREE.Vector3(-GOAL_HALF - POST, 0, -POST), max: new THREE.Vector3(-GOAL_HALF, GOAL_H + POST, 0), kind: 'post' as const },
  { min: new THREE.Vector3(GOAL_HALF, 0, -POST), max: new THREE.Vector3(GOAL_HALF + POST, GOAL_H + POST, 0), kind: 'post' as const },
  { min: new THREE.Vector3(-GOAL_HALF - POST, GOAL_H, -POST), max: new THREE.Vector3(GOAL_HALF + POST, GOAL_H + POST, 0), kind: 'bar' as const },
];

// net: back plane goes from z = -NET_DEPTH_FLOOR (floor) to -NET_DEPTH_TOP (bar)
const BACK_S = (NET_DEPTH_FLOOR - NET_DEPTH_TOP) / GOAL_H;
const BACK_N = new THREE.Vector3(0, -BACK_S, 1).normalize();
export const netBackZ = (y: number) => -NET_DEPTH_FLOOR + BACK_S * y;

function netSpring(b: BallSim, st: Internal, id: number, n: THREE.Vector3, pen: number, dt: number, out: BallEvent[], k = K_NET, c = C_NET) {
  if (pen <= 0) { st.touching.delete(id); return; }
  const vn = b.vel.dot(n);
  const f = Math.max(0, k * pen - (vn > 0 ? 5 * c : c) * vn); // stiffer damping on the way out: the net swallows the ball
  b.vel.addScaledVector(n, (f / BALL_MASS) * dt);
  // the cord grips: scrub tangential speed and spin
  _t.copy(b.vel).addScaledVector(n, -b.vel.dot(n));
  b.vel.addScaledVector(_t, -(1 - Math.exp(-2.5 * dt)));
  b.spin.multiplyScalar(Math.exp(-3 * dt));
  if (!st.touching.has(id)) {
    st.touching.add(id);
    if (-vn > 1.5) out.push({ type: 'net', point: b.pos.clone().addScaledVector(n, -BALL_R), speed: -vn });
  }
}

/** Advance one fixed substep (use PHYS_DT). Events are appended to `out`. */
export function stepBall(b: BallSim, dt: number, colliders: Capsule[], out: BallEvent[]): void {
  const st = stateOf(b);
  if (b.pos.z - st.prevZ > 1) { states.delete(b); return stepBall(b, dt, colliders, out); } // teleported: new shot
  const p = b.pos;
  integrate(b, dt);

  // floor
  if (p.y < BALL_R) {
    _n.set(0, 1, 0);
    const impact = -b.vel.y;
    p.y = BALL_R;
    resolve(b, _n, E_FLOOR, MU_FLOOR, null, 1.0);
    if (impact > 1.0) out.push({ type: 'floor', point: _q.set(p.x, 0, p.z).clone(), speed: impact });
    if (Math.abs(b.vel.y) < 0.05 && impact < 1.0) { b.vel.y = 0; const g = Math.exp(-0.2 * dt); b.vel.x *= g; b.vel.z *= g; } // rolling resistance
  }

  // posts and crossbar
  BOXES.forEach((bx, i) => {
    const r = POST_ROUND;
    _q.set(
      Math.min(Math.max(p.x, bx.min.x + r), bx.max.x - r),
      Math.min(Math.max(p.y, bx.min.y + r), bx.max.y - r),
      Math.min(Math.max(p.z, bx.min.z + r), bx.max.z - r),
    );
    _d.subVectors(p, _q);
    const dist = _d.length();
    if (dist < BALL_R + r) {
      if (dist > 1e-6) _n.copy(_d).divideScalar(dist);
      else _n.set(0, 0, 1);
      p.copy(_q).addScaledVector(_n, BALL_R + r);
      const sp = resolve(b, _n, E_POST, MU_POST, null);
      if (!st.touching.has(i) && sp > 0.4) out.push({ type: bx.kind, point: _q.clone().addScaledVector(_n, r), speed: sp });
      st.touching.add(i);
    } else st.touching.delete(i);
  });

  // keeper
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i], id = 10 + i;
    _d.subVectors(c.b, c.a);
    const l2 = _d.lengthSq();
    const u = l2 > 1e-9 ? Math.min(1, Math.max(0, _t.subVectors(p, c.a).dot(_d) / l2)) : 0;
    _q.copy(c.a).addScaledVector(_d, u);
    _d.subVectors(p, _q);
    const dist = _d.length(), reach = BALL_R + c.r;
    if (dist < reach) {
      if (dist > 1e-6) _n.copy(_d).divideScalar(dist); else _n.set(0, 0, 1);
      p.copy(_q).addScaledVector(_n, reach);
      const e = c.part === 'hand' || c.part === 'foot' ? 0.5 : 0.35;
      const sp = resolve(b, _n, e, 0.35, c.vel ?? null, 0.3);
      if (!st.touching.has(id)) out.push({ type: 'keeper', point: _q.clone().addScaledVector(_n, c.r), part: c.part, speed: Math.max(0, sp) });
      st.touching.add(id);
    } else st.touching.delete(id);
  }

  // goal line crossing + net
  if (st.prevZ >= 0 && p.z < 0) {
    const f = st.prevZ / (st.prevZ - p.z);
    const cx = p.x - b.vel.x * dt * (1 - f), cy = p.y - b.vel.y * dt * (1 - f);
    st.cross.set(cx, cy, 0);
    if (Math.abs(cx) < GOAL_HALF && cy < GOAL_H) { st.crossedIn = true; st.side = 1; }
    else if (!st.wideDone) { st.wideDone = true; st.side = 2; out.push({ type: 'wide', point: st.cross.clone() }); }
  } else if (st.prevZ < 0 && p.z >= 0) { st.crossedIn = false; st.side = 0; }
  if (st.side === 0 && p.z < 0) st.side = Math.abs(p.x) < GOAL_HALF && p.y < GOAL_H ? 1 : 2;
  if (st.crossedIn && !st.goalDone && p.z < -BALL_R) { st.goalDone = true; out.push({ type: 'goal', point: st.cross.clone() }); }

  if (p.z < 0) {
    if (st.side === 1) {
      const gh = Math.exp(-(p.y < 0.3 ? 4 : 1.2) * dt); // net on the floor: a ball in the cords does not roll back out
      b.vel.x *= gh; b.vel.z *= gh;
      // inside the goal volume: sides, roof and sloping back hold the ball in
      netSpring(b, st, 20, _n.set(1, 0, 0), BALL_R - (p.x + GOAL_HALF), dt, out);
      netSpring(b, st, 21, _n.set(-1, 0, 0), BALL_R - (GOAL_HALF - p.x), dt, out);
      netSpring(b, st, 22, _n.set(0, -1, 0), BALL_R - (GOAL_H - p.y), dt, out);
      netSpring(b, st, 23, BACK_N, BALL_R - (p.z - netBackZ(p.y)) / Math.hypot(1, BACK_S), dt, out);
    } else if (st.side === 2 && p.z > netBackZ(p.y)) {
      // outside: the side nets and roof just deflect softly
      if (p.y < GOAL_H + BALL_R) {
        const ax = Math.abs(p.x);
        if (ax > GOAL_HALF && ax < GOAL_HALF + BALL_R && p.z < -POST) netSpring(b, st, 24, _n.set(Math.sign(p.x), 0, 0), BALL_R - (ax - GOAL_HALF), dt, out, 400, 30);
        else st.touching.delete(24);
        if (ax < GOAL_HALF && p.y > GOAL_H) netSpring(b, st, 25, _n.set(0, 1, 0), BALL_R - (p.y - GOAL_H), dt, out, 400, 30);
        else st.touching.delete(25);
      }
    }
  }
  st.prevZ = p.z;
}

const clone = (b: BallSim): BallSim => ({ pos: b.pos.clone(), vel: b.vel.clone(), spin: b.spin.clone() });

/** Simulate ahead with no keeper: where the ball crosses the keeper's plane, when, and whether it would score. */
export function predict(ball: BallSim, keeperZ: number): ShotPrediction {
  const b = clone(ball), ev: BallEvent[] = [];
  const path: THREE.Vector3[] = [b.pos.clone()];
  let t = 0, cross: THREE.Vector3 | null = null, tc = 0, onTarget = false, bounces = 0, next = 1 / 60;
  const prev = b.pos.clone();
  for (let i = 0; i < 240 * 4; i++) {
    prev.copy(b.pos);
    stepBall(b, PHYS_DT, [], ev);
    t += PHYS_DT;
    if (!cross && prev.z >= keeperZ && b.pos.z < keeperZ) {
      const f = (prev.z - keeperZ) / (prev.z - b.pos.z);
      cross = prev.clone().lerp(b.pos, f); tc = t - PHYS_DT * (1 - f);
    }
    if (t >= next) { path.push(b.pos.clone()); next += 1 / 60; }
    let stop = false;
    for (const e of ev) {
      if (e.type === 'goal') { onTarget = true; stop = true; }
      else if (e.type === 'wide') stop = true;
      else if (e.type === 'floor' && ++bounces >= 2) stop = true;
    }
    ev.length = 0;
    if (stop && cross) break; // after the keeper's plane is known, stop at the verdict
    if (b.pos.z < -0.2 || (b.vel.lengthSq() < 0.04 && b.pos.y < BALL_R + 0.01)) break;
  }
  return { cross: cross ?? b.pos.clone(), t: cross ? tc : t, onTarget, speed: ball.vel.length(), path };
}

// ---- judging ----
const WEAK_ROLL = 1.2; // m/s: slower than this on the floor and it is dead
export class ShotJudge {
  private t = 0; private keeperT = -1; private postT = -1; private bounces = 0; private slowT = 0; private done = false;
  reset() { this.t = 0; this.keeperT = this.postT = -1; this.bounces = 0; this.slowT = 0; this.done = false; }
  /** Feed the events of one substep (and the ball after it). Returns the verdict once, as early as it is certain. */
  feed(events: BallEvent[], ball: BallSim, dt: number): ShotResult | null {
    if (this.done) return null;
    this.t += dt;
    const fin = (r: ShotResult) => { this.done = true; return r; };
    for (const e of events) {
      if (e.type === 'goal') return fin(Math.abs(e.point.x) > GOAL_HALF - CORNER_EDGE ? 'corner' : 'goal');
      if (e.type === 'keeper' && this.keeperT < 0) this.keeperT = this.t;
      else if ((e.type === 'post' || e.type === 'bar') && this.postT < 0) this.postT = this.t;
      else if (e.type === 'floor' && ball.pos.z > 0 && this.keeperT < 0 && this.postT < 0) this.bounces++;
      else if (e.type === 'wide') return fin(this.keeperT >= 0 ? 'save' : this.postT >= 0 ? 'post' : 'miss'); // a parry onto the post is still a save
    }
    const v = ball.vel, p = ball.pos;
    const sinceP = this.postT >= 0 ? this.t - this.postT : 0, sinceK = this.keeperT >= 0 ? this.t - this.keeperT : 0;
    if (this.postT >= 0) {
      // rattling in is only possible while it still moves towards the goal
      if (sinceP > 0.5 || (sinceP > 0.12 && v.z > 0.3 && p.z > 0.1)) return fin(this.keeperT >= 0 ? 'save' : 'post');
      return null;
    }
    if (this.keeperT >= 0) {
      if ((sinceK > 0.08 && v.z > 0.5) || sinceK > 1.2 || (sinceK > 0.2 && v.lengthSq() < 1)) return fin('save');
      return null;
    }
    // no contact so far
    const onFloor = p.y < BALL_R + 0.02;
    if (p.z > 0.2 && this.bounces >= 2) return fin('weak');
    if (this.t > 0.15 && p.z > 0.3 && v.z > 0.5) return fin('weak'); // drifting away from the goal
    this.slowT = (onFloor && Math.hypot(v.x, v.z) < WEAK_ROLL) || v.lengthSq() < 1 ? this.slowT + dt : 0;
    if (this.slowT > 0.25) return fin('weak');
    if (this.t > 3) return fin(p.z > 0 ? 'weak' : 'miss');
    return null;
  }
}

/** Fly this far (plane z = zPlane) with the free-flight model; returns the crossing point or null. */
function flyTo(b: BallSim, zPlane: number, out: THREE.Vector3): boolean {
  for (let i = 0; i < 400; i++) {
    const z0 = b.pos.z, x0 = b.pos.x, y0 = b.pos.y;
    integrate(b, PHYS_DT);
    if (b.pos.y < BALL_R) return false; // only direct (no bounce) arcs count
    if (b.pos.z <= zPlane) {
      const f = (z0 - zPlane) / (z0 - b.pos.z);
      out.set(x0 + (b.pos.x - x0) * f, y0 + (b.pos.y - y0) * f, zPlane);
      return true;
    }
  }
  return false;
}

/** Spin vector for a given sideways curve (-1 left .. +1 right as seen by the shooter). */
export function spinFor(curve: number): THREE.Vector3 { return new THREE.Vector3(12, -curve * SPIN_FULL, 0); }

/**
 * Release the ball from `from` with `speed` so it reaches `aim` (flatter of the two arcs), bending with sidespin `curve`.
 * If the speed cannot reach the target at all, it is raised to the minimum that can (about 9 m/s for a 7 m throw).
 */
export function launch(from: THREE.Vector3, aim: THREE.Vector3, speed: number, curve: number): BallSim {
  const spin = spinFor(curve);
  const hit = new THREE.Vector3(), tmp: BallSim = { pos: V(), vel: V(), spin: V() };
  const dx = aim.x - from.x, dz = aim.z - from.z;
  let yaw = Math.atan2(dx, -dz), pitch = 0.1, sp = speed;
  const fire = (yw: number, pt: number): boolean => {
    tmp.pos.copy(from); tmp.spin.copy(spin);
    const c = Math.cos(pt);
    tmp.vel.set(Math.sin(yw) * c * sp, Math.sin(pt) * sp, -Math.cos(yw) * c * sp);
    return flyTo(tmp, aim.z, hit);
  };
  // y at the plane as a function of pitch: scan up from flat for the first arc that gets high enough, then bisect
  const solvePitch = (yw: number): number | null => {
    let lo = -0.3, ylo = -Infinity, best = -1, bestY = -Infinity;
    for (let pt = -0.3; pt < 1.45; pt += 0.025) {
      const y = fire(yw, pt) ? hit.y : -Infinity;
      if (y > bestY) { bestY = y; best = pt; }
      if (y >= aim.y) {
        if (ylo === -Infinity && pt === -0.3) return pt;
        let a = lo, bq = pt;
        for (let k = 0; k < 14; k++) { const m = (a + bq) / 2; (fire(yw, m) && hit.y >= aim.y ? (bq = m) : (a = m)); }
        return bq;
      }
      lo = pt; ylo = y;
    }
    return bestY > -Infinity && bestY > aim.y - 0.05 ? best : null;
  };
  for (let tries = 0; tries < 30; tries++) {
    let ok = true;
    for (let it = 0; it < 5; it++) {
      const pt = solvePitch(yaw);
      if (pt === null) { ok = false; break; }
      pitch = pt;
      fire(yaw, pitch);
      const dist = from.z - aim.z;
      const err = hit.x - aim.x;
      // lateral error at the plane -> yaw correction (horizontal miss measured perpendicular to the flight)
      yaw -= err / dist * Math.cos(yaw) ** 2;
      if (Math.abs(err) < 0.004) break;
    }
    if (ok) break;
    sp *= 1.04;
  }
  const c = Math.cos(pitch);
  return { pos: from.clone(), vel: new THREE.Vector3(Math.sin(yaw) * c * sp, Math.sin(pitch) * sp, -Math.cos(yaw) * c * sp), spin };
}

/**
 * Cheap path for the aim guide: launch() then free flight (no collisions) down to the goal plane.
 * Returns points every `step` s up to z = 0, whether it would cross the goal mouth, and if it is a corner.
 */
export function guidePath(from: THREE.Vector3, shot: { aim: THREE.Vector3; speed: number; curve: number }, step = 1 / 30) {
  const b = launch(from, shot.aim, shot.speed, shot.curve);
  const path: THREE.Vector3[] = [b.pos.clone()], prev = V(), cross = V();
  let t = 0, next = step, crossed = false;
  for (let i = 0; i < 240 * 3; i++) {
    prev.copy(b.pos);
    integrate(b, PHYS_DT); t += PHYS_DT;
    if (b.pos.y < BALL_R) break;
    if (t >= next) { path.push(b.pos.clone()); next += step; }
    if (b.pos.z <= 0) { const f = prev.z / (prev.z - b.pos.z); cross.lerpVectors(prev, b.pos, f); path.push(cross.clone()); crossed = true; break; }
  }
  const m = BALL_R * 0.5;
  const onTarget = crossed && Math.abs(cross.x) < GOAL_HALF - m && cross.y > m && cross.y < GOAL_H - m;
  return { path, target: crossed ? cross.clone() : path[path.length - 1].clone(), onTarget, corner: onTarget && Math.abs(cross.x) > GOAL_HALF - CORNER_EDGE };
}
