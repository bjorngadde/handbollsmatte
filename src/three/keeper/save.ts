import * as THREE from 'three';
import { BALL_R } from '../constants';
import type { CharacterRig } from '../character/rig';
import { solveLimb } from '../character/clips';
import type { Plan } from './plan';
import { CH, READY } from './poses';
import { D, D0 } from './skeleton';
import { clamp, lerp, smooth } from './math';
import type { KeeperBrain } from './brain';

/*
 * A save is: read (where and when the ball crosses), choose an action, act. The act is a handful of whole-body keyframes
 * (start, load, contact, hold, landing, get-up) sampled purely by time since release, so it looks the same at any frame rate.
 * One last IK pass on the real bones (contactIK) puts the chosen hand or foot on the ball.
 */

// ---------------------------------------------------------------- act: keyframes

// one keyframe = everything about the body, in world space
const PEL = 0, ROT = 3, TOR = 6, HEAD = 9, HAND = 12, ELB = 18, PALM = 24, FOOT = 30, FROT = 36, KNEE = 42, FIST = 48, FREE = 50, N = 52;
export const F = { PEL, ROT, TOR, HEAD, HAND, ELB, PALM, FOOT, FROT, KNEE, FIST, FREE, N };
/** `drop`: the segment ending here is a fall, so heights accelerate like gravity and stop at the floor */
export interface Key { t: number; v: number[]; drop?: boolean }

const set = (v: number[], o: number, x: number, y: number, z: number) => { v[o] = x; v[o + 1] = y; v[o + 2] = z; };
const hand = (v: number[], i: number, x: number, y: number, z: number) => set(v, HAND + 3 * i, x, y, z);
const foot = (v: number[], i: number, x: number, y: number, z: number) => set(v, FOOT + 3 * i, x, y, z);
const elbow = (v: number[], i: number, x: number, y: number, z: number) => set(v, ELB + 3 * i, x, y, z);
const sg = (i: number) => (i ? 1 : -1);

const _e = new THREE.Euler(), _v = new THREE.Vector3();
/** shoulder i of a key, approximately (the spine is treated as straight) */
function shoulder(v: number[], i: number, out: THREE.Vector3) {
  _e.set(v[ROT] + v[TOR], v[ROT + 1] + v[TOR + 1], v[ROT + 2] + v[TOR + 2], 'YXZ');
  out.set(sg(i) * D.shX, D.spine + D.chest + D.shY, 0).applyEuler(_e);
  return out.set(out.x + v[PEL], out.y + v[PEL + 1], out.z + v[PEL + 2]);
}
/** put palm i on a point: the wrist stays a little short of it, along the arm */
function palmTo(v: number[], i: number, p: THREE.Vector3) {
  const s = shoulder(v, i, _v), d = p.clone().sub(s), len = d.length();
  d.multiplyScalar(Math.max(0, len - 0.055) / Math.max(1e-6, len)).add(s);
  hand(v, i, d.x, Math.max(0.05, d.y), d.z);
}
const legLen = () => (D.thigh + D.shin) * 0.985;
/** lower the hips until both planted feet are within reach of the legs */
function fit(v: number[]) {
  for (let i = 0; i < 2; i++) {
    if (v[FREE + i] > 0.5) continue;
    const o = FOOT + 3 * i, h = Math.hypot(v[o] - v[PEL] - sg(i) * D.hipX, v[o + 2] - v[PEL + 2]);
    v[PEL + 1] = Math.min(v[PEL + 1], v[o + 1] - D.hipY + Math.sqrt(Math.max(0.01, legLen() ** 2 - h * h)));
  }
  return v;
}

/** the set position at x (what the springs rest in), as a keyframe */
function readyKey(x: number, z: number) {
  const v = new Array(N).fill(0), py = READY[CH.pel + 1];
  set(v, PEL, x, py, z - 0.02); v[ROT] = 0.05; v[TOR] = 0.2; v[HEAD] = -0.2;
  const armScale = (D.upper + D.fore) / (D0.upper + D0.fore);
  for (let i = 0; i < 2; i++) {
    const s = shoulder(v, i, new THREE.Vector3()), o = i ? CH.hp1 : CH.hp0;
    const h = new THREE.Vector3(READY[o], READY[o + 1], READY[o + 2]).applyEuler(new THREE.Euler(0.05, 0, 0)).add(_v.set(x, py, z - 0.02));
    h.sub(s).multiplyScalar(armScale).add(s);
    hand(v, i, h.x, h.y, h.z);
    elbow(v, i, sg(i) * 0.6, -0.5, -0.3);
    set(v, PALM + 3 * i, -sg(i) * 0.15, 0.1, 1);
    foot(v, i, x + sg(i) * 0.26, D.ankle, z + 0.05); set(v, FROT + 3 * i, 0, sg(i) * 0.14, 0);
    set(v, KNEE + 3 * i, sg(i) * 0.1, 0, 1);
  }
  return v;
}

/** the pose she is in right now */
function startKey(b: KeeperBrain) {
  const v = new Array(N).fill(0), o = b.out, sk = b.sk;
  sk.pelvis.getWorldPosition(_v); set(v, PEL, _v.x, _v.y, _v.z);
  set(v, ROT, o[CH.pelR], o[CH.pelR + 1] + o[CH.yaw], o[CH.pelR + 2]);
  set(v, TOR, o[CH.tor], o[CH.tor + 1], o[CH.tor + 2]); set(v, HEAD, o[CH.head], o[CH.head + 1], o[CH.head + 2]);
  const M = sk.pelvis.matrixWorld;
  for (let i = 0; i < 2; i++) {
    hand(v, i, b.handW[i].x, b.handW[i].y, b.handW[i].z);
    foot(v, i, b.footW[i].x, Math.max(D.ankle, b.footW[i].y), b.footW[i].z);
    set(v, FROT + 3 * i, 0, b.feet[i].yaw, 0);
    for (const [to, from] of [[ELB, i ? CH.hl1 : CH.hl0], [PALM, i ? CH.hq1 : CH.hq0], [KNEE, i ? CH.kp1 : CH.kp0]] as const) {
      _v.set(o[from], o[from + 1], o[from + 2]).transformDirection(M); set(v, to + 3 * i, _v.x, _v.y, _v.z);
    }
    v[FIST + i] = o[CH.fist0 + i];
  }
  return v;
}

const HIP_SPEED = 3.8; // m/s, average over the move

/** hands low and out of the way / guarding, relative to the shoulder */
function guard(v: number[], i: number, dx: number, dy: number, dz: number) {
  const s = shoulder(v, i, new THREE.Vector3()); hand(v, i, s.x + dx, Math.max(0.08, s.y + dy), s.z + dz);
}

/** Build the keyframes for the chosen action, starting from the pose she is in (`b.sk` must be current). */
export function buildSave(pl: Plan, b: KeeperBrain) {
  const { action, side, near, P, ts, tC, x0 } = pl, far = (1 - near) as 0 | 1;
  const z = pl.z, dx = P.x - x0, adx = Math.abs(dx);
  const k0 = startKey(b), base = readyKey(x0, z);
  // arrive a little before the ball and hold there; a very late decision arrives late
  const ta = Math.max(tC - 0.04, ts + 0.17);
  const c = base.slice(), m: number[] = [];
  for (let i = 0; i < 2; i++) { set(c, PALM + 3 * i, 0, 0, 1); c[FIST + i] = 0.05; foot(c, i, k0[FOOT + 3 * i], D.ankle, k0[FOOT + 3 * i + 2]); }
  const keys: Key[] = [{ t: ts, v: k0 }];
  const feetAt = (v: number[], i: number) => new THREE.Vector3(v[FOOT + 3 * i], v[FOOT + 3 * i + 1], v[FOOT + 3 * i + 2]);
  /** the middle key: halfway there, any foot that moves is off the floor */
  const mid = (hips = 0) => {
    const v = k0.map((a, i) => lerp(a, c[i], 0.5));
    v[PEL + 1] -= hips;
    for (let i = 0; i < 2; i++) if (feetAt(c, i).distanceTo(feetAt(k0, i)) > 0.06) v[FOOT + 3 * i + 1] += 0.09;
    return v;
  };

  if (action === 'body') {
    const low = P.y < 0.55, wide = clamp(dx * 0.9, -0.3, 0.3);
    set(c, PEL, x0 + wide, low ? 0.48 : P.y < 1.0 ? 0.72 : 0.86, z);
    c[ROT] = low ? 0.25 : 0.08; c[TOR] = low ? 0.55 : P.y < 1.0 ? 0.42 : 0.14; c[HEAD] = low ? -0.3 : -0.1;
    for (let i = 0; i < 2; i++) {
      // behind the ball: heels under the hips when it is low
      if (Math.abs(wide) > 0.1 || low) { foot(c, i, x0 + wide + sg(i) * (low ? 0.17 : 0.24), D.ankle, z + 0.05); }
      set(c, KNEE + 3 * i, sg(i) * (low ? 0.35 : 0.1), 0, 1);
      elbow(c, i, sg(i) * 0.7, -0.7, -0.2);
    }
    fit(c);
    for (let i = 0; i < 2; i++) palmTo(c, i, new THREE.Vector3(P.x + sg(i) * 0.11, P.y, P.z));
    m.push(...mid());
  } else if (action === 'high' || action === 'jump') {
    const jump = action === 'jump', over = clamp(dx - side * 0.18, -0.4, 0.4), both = pl.limbs.length === 2;
    // hips as high as the ball asks: up on her toes, or off the floor
    const hips = clamp(P.y - (D.spine + D.chest + D.shY + D.upper + D.fore), 0.86, jump ? 1.22 : 0.95), air = Math.max(0, hips - 0.93);
    set(c, PEL, x0 + over, hips, z);
    c[ROT + 2] = -side * clamp(adx * 0.25, 0, 0.18); c[TOR + 2] = -side * clamp(adx * 0.3, 0, 0.2); c[TOR] = -0.02; c[HEAD] = -0.35;
    for (let i = 0; i < 2; i++) {
      const tuck = jump && i === near ? 0.12 : 0;
      foot(c, i, x0 + over + sg(i) * 0.18, D.ankle + air + tuck * (air > 0 ? 1 : 0), z + 0.03);
      if (air > 0) { c[FREE + i] = 1; set(c, FROT + 3 * i, 0.5, 0, 0); }
      elbow(c, i, sg(i), -0.15, -0.35);
    }
    if (air === 0) fit(c);
    if (both) for (let i = 0; i < 2; i++) palmTo(c, i, new THREE.Vector3(P.x + sg(i) * 0.11, P.y, P.z));
    else { palmTo(c, near, P); guard(c, far, -side * 0.34, -0.08, 0.16); }
    if (jump) {
      // sink, then up: hands come up past the chest while the legs load
      const v = mid(); v[PEL + 1] = 0.7; v[TOR] = 0.3; v[ROT] = 0.12;
      for (let i = 0; i < 2; i++) { foot(v, i, x0 + over * 0.5 + sg(i) * 0.24, D.ankle, z + 0.05); v[FREE + i] = 0; }
      m.push(...fit(v));
    } else m.push(...mid(0.03));
  } else if (action === 'step') {
    const go = clamp(adx - 0.62, 0.06, 0.5);
    set(c, PEL, x0 + side * go, P.y < 1.05 ? 0.72 : 0.85, z);
    c[ROT + 2] = -side * 0.16; c[TOR + 2] = -side * 0.2; c[TOR] = P.y < 1.05 ? 0.35 : 0.14; c[ROT + 1] = side * 0.12;
    foot(c, near, x0 + side * (0.26 + go + clamp(adx - 0.55, 0, 0.3)), D.ankle, z + 0.12);
    set(c, FROT + 3 * near, 0, side * 0.5, 0); set(c, KNEE + 3 * near, side * 0.4, 0, 1);
    // the trailing foot closes up a bit when the step is long
    if (go > 0.3) foot(c, far, x0 - side * 0.26 + side * (go - 0.3), D.ankle, z + 0.05);
    fit(c);
    palmTo(c, near, P);
    elbow(c, near, side * 0.3, -0.9, -0.3);
    // the far hand stays up on its own side instead of crossing her chest
    guard(c, far, -side * 0.3, -0.12, 0.22);
    elbow(c, far, -side * 0.7, -0.7, -0.2);
    m.push(...mid(0.02));
  } else if (action === 'leg') {
    const go = clamp(adx - 0.62, 0, 0.42), px = x0 + side * go;
    const out = side * Math.min(0.82, Math.abs(P.x - px));
    set(c, PEL, px + side * 0.06, clamp(0.5 + 0.3 * P.y, 0.5, 0.68), z);
    c[ROT + 2] = -side * 0.08; c[TOR + 2] = -side * 0.3; c[TOR] = 0.3; c[HEAD] = -0.2;
    foot(c, near, px + out, Math.max(D.ankle, P.y - 0.04), P.z - 0.12);
    set(c, FROT + 3 * near, -0.25, side * 0.9, 0); set(c, KNEE + 3 * near, side * 0.2, 0.6, 1);
    foot(c, far, px - side * 0.2, D.ankle, z);
    set(c, KNEE + 3 * far, -side * 0.3, 0, 1);
    fit(c);
    // the near hand covers the space above the leg
    palmTo(c, near, new THREE.Vector3(P.x, Math.max(P.y + 0.45, 0.75), P.z));
    elbow(c, near, side * 0.2, -0.9, -0.4);
    guard(c, far, -side * 0.36, -0.1, 0.18); elbow(c, far, -side * 0.6, -0.7, -0.3);
    m.push(...mid(0.04));
  } else { // dive
    const L = D.spine + D.chest + D.shY + D.upper + D.fore - 0.03;
    // push-off carries the hips part of the way; the rest is the body tipping over
    const push = 0.25 + 1.6 * clamp(ta - ts, 0.15, 0.5);
    let go = clamp(adx - 0.8, 0.12, push), roll = Math.asin(clamp((adx - go) / L, 0.45, 0.97));
    const hips = clamp(P.y - L * Math.cos(roll), 0.42, 1.12);
    if (P.y - hips < L * Math.cos(roll) - 0.1) roll = clamp(Math.acos(clamp((P.y - hips) / L, -0.2, 1)), roll, 1.45);
    go = clamp(adx - L * Math.sin(roll), 0.1, push);
    const px = x0 + side * go;
    set(c, PEL, px, hips, z + 0.02);
    c[ROT + 2] = -side * roll * 0.85; c[TOR + 2] = -side * roll * 0.15; c[TOR] = 0.08; c[HEAD + 2] = side * 0.2; c[HEAD] = -0.15;
    const ux = side * Math.sin(roll), uy = Math.cos(roll); // hips to shoulders
    for (let i = 0; i < 2; i++) {
      const len = i === near ? 0.62 : 0.84; // leading knee drawn up, pushing leg long
      foot(c, i, px - ux * len, Math.max(D.ankle + 0.1, hips - uy * len), z + (i === near ? 0.12 : -0.02));
      c[FREE + i] = 1; set(c, FROT + 3 * i, 0.55, 0, 0); set(c, KNEE + 3 * i, sg(i) * 0.15, 0, 1);
      elbow(c, i, 0, -0.5, -0.85);
    }
    palmTo(c, near, P);
    { const s = shoulder(c, far, new THREE.Vector3()); palmTo(c, far, s.clone().lerp(P, 0.8).add(_v.set(-side * 0.08, -0.06, 0.05))); }
    // load: sink onto the push leg, the other one already on its way
    const v = k0.map((a, i) => lerp(a, c[i], 0.35));
    set(v, PEL, x0 + side * go * 0.25, 0.72, z);
    foot(v, far, k0[FOOT + 3 * far], D.ankle, k0[FOOT + 3 * far + 2]); v[FREE + far] = 0;
    foot(v, near, x0 + side * 0.38, D.ankle + 0.1, z + 0.08); v[FREE + near] = 0;
    m.push(...fit(v));
  }

  // her hips only travel so fast: with too little time she arrives late
  const leg = (p: number[], q: number[]) => Math.hypot(q[PEL] - p[PEL], q[PEL + 1] - p[PEL + 1]);
  const tr = Math.max(ta, ts + Math.max(leg(k0, m) / 0.45, leg(m, c) / 0.55) / HIP_SPEED);
  keys.push({ t: lerp(ts, tr, 0.45), v: m }, { t: tr, v: c }, { t: Math.max(tC + 0.07, tr + 0.05), v: c.slice() });
  pl.keys = keys;
  recover(pl, keys[keys.length - 1]);
}

/** from the held contact pose back to the set position: a couple of steps, or down on the floor and up again */
function recover(pl: Plan, from: Key) {
  const { action, side, near, keys } = pl, far = (1 - near) as 0 | 1, z = pl.z, c = from.v;
  let t = from.t;
  const add = (dt: number, v: number[]) => { t += dt; keys.push({ t, v }); };
  if (action === 'dive') {
    const hips = c[PEL + 1], fall = Math.max(0.22, Math.sqrt((2 * Math.max(0, hips - 0.2)) / 9.81));
    const lx = c[PEL] + side * 0.2;
    // flat on her side, arms still stretched
    const land = c.slice();
    set(land, PEL, lx, 0.2, z);
    land[ROT + 2] = -side * 1.35; land[TOR + 2] = -side * 0.1;
    for (let i = 0; i < 2; i++) {
      hand(land, i, lx + side * (i === near ? 0.98 : 0.8), i === near ? 0.14 : 0.3, z + (i === near ? 0.25 : 0.38));
      elbow(land, i, 0, -0.2, -1);
      foot(land, i, lx - side * (i === near ? 0.62 : 0.8), D.ankle + (i === near ? 0.14 : 0.08), z + (i === near ? 0.2 : -0.04));
    }
    add(fall, land);
    keys[keys.length - 1].drop = true;
    pl.tFloor = t;
    add(0.12, land.slice());
    // push up on the hands, knees drawn in
    const sit = land.slice(), sx = lx - side * 0.1;
    set(sit, PEL, sx, 0.36, z - 0.04);
    sit[ROT + 2] = -side * 0.65; sit[ROT] = 0.25; sit[TOR] = 0.35; sit[TOR + 2] = side * 0.1; sit[HEAD + 2] = side * 0.1;
    for (let i = 0; i < 2; i++) {
      hand(sit, i, sx + side * (i === near ? 0.52 : 0.2), i === near ? 0.1 : 0.45, z + 0.34);
      elbow(sit, i, sg(i) * 0.3, -0.2, -1);
      set(sit, PALM + 3 * i, 0, -1, 0.2);
      foot(sit, i, sx - side * (i === near ? 0.28 : 0.55), D.ankle + 0.12, z + (i === near ? 0.24 : 0.04));
    }
    add(0.34, sit);
    // trailing foot under her first, then the other
    const fx = sx - side * 0.12;
    const knee = readyKey(fx, z);
    set(knee, PEL, fx, 0.55, z - 0.02); knee[ROT] = 0.3; knee[TOR] = 0.45; knee[ROT + 2] = -side * 0.15;
    foot(knee, far, fx - side * 0.26, D.ankle, z + 0.05);
    foot(knee, near, fx + side * 0.3, D.ankle + 0.1, z + 0.12);
    hand(knee, near, fx + side * 0.36, 0.42, z + 0.4); hand(knee, far, fx - side * 0.3, 0.6, z + 0.35);
    add(0.32, fit(knee));
    const crouch = readyKey(fx, z); crouch[PEL + 1] = 0.74; crouch[TOR] = 0.3;
    add(0.24, fit(crouch));
    add(0.3, readyKey(fx, z));
  } else {
    // stand up where the save left her
    const x = clamp(c[PEL], -1.1, 1.1), home = readyKey(x, z);
    if (action === 'jump' || (action === 'high' && c[FREE] > 0.5)) {
      // the apex is at the contact; come down and absorb it
      const down = c.slice();
      set(down, PEL, c[PEL], 0.74, z); down[ROT + 2] *= 0.3; down[TOR + 2] *= 0.3; down[TOR] = 0.3;
      for (let i = 0; i < 2; i++) {
        foot(down, i, c[PEL] + sg(i) * 0.26, D.ankle, z + 0.05); down[FREE + i] = 0; set(down, FROT + 3 * i, 0, sg(i) * 0.14, 0);
        const s = shoulder(down, i, new THREE.Vector3()); hand(down, i, s.x + sg(i) * 0.3, s.y - 0.1, s.z + 0.3);
      }
      add(Math.max(0.24, Math.sqrt((2 * Math.max(0, c[PEL + 1] - 0.9)) / 9.81) + 0.1), fit(down));
      add(0.34, readyKey(c[PEL], z));
    } else {
      // one foot at a time back into the stance
      const moved = [0, 1].map((i) => Math.hypot(c[FOOT + 3 * i] - home[FOOT + 3 * i], c[FOOT + 3 * i + 2] - home[FOOT + 3 * i + 2]) > 0.08 || c[FOOT + 3 * i + 1] > D.ankle + 0.02);
      let cur = c.slice();
      for (const i of [near, far]) {
        if (!moved[i]) continue;
        const up = cur.map((a, j) => lerp(a, home[j], 0.45)), end = cur.map((a, j) => lerp(a, home[j], 0.8));
        const other = 1 - i;
        for (let j = 0; j < 3; j++) { up[FOOT + 3 * other + j] = cur[FOOT + 3 * other + j]; end[FOOT + 3 * other + j] = cur[FOOT + 3 * other + j]; }
        for (let j = 0; j < 3; j++) { end[FOOT + 3 * i + j] = home[FOOT + 3 * i + j]; up[FOOT + 3 * i + j] = lerp(cur[FOOT + 3 * i + j], home[FOOT + 3 * i + j], 0.5); }
        up[FOOT + 3 * i + 1] += 0.09;
        add(0.15, fit(up)); add(0.15, fit(end));
        cur = end;
      }
      add(0.3, home);
    }
  }
  pl.tEnd = t;
}

const HEIGHTS = [PEL + 1, HAND + 1, HAND + 4, FOOT + 1, FOOT + 4];

/** monotone cubic through the keys: smooth, never overshoots, and holds still between two equal keys */
export function sample(keys: Key[], s: number, out: number[]) {
  const n = keys.length;
  let i = 0; while (i < n - 2 && s > keys[i + 1].t) i++;
  const a = keys[i], b = keys[i + 1], h = b.t - a.t, u = clamp((s - a.t) / h, 0, 1), u2 = u * u, u3 = u2 * u;
  const slope = (j: number, c: number) => {
    if (j <= 0 || j >= n - 1) return 0;
    const h0 = keys[j].t - keys[j - 1].t, h1 = keys[j + 1].t - keys[j].t, d0 = (keys[j].v[c] - keys[j - 1].v[c]) / h0, d1 = (keys[j + 1].v[c] - keys[j].v[c]) / h1;
    if (d0 * d1 <= 0) return 0;
    const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
    return (w0 + w1) / (w0 / d0 + w1 / d1);
  };
  for (let c = 0; c < N; c++) {
    out[c] = a.v[c] * (2 * u3 - 3 * u2 + 1) + h * slope(i, c) * (u3 - 2 * u2 + u) + b.v[c] * (-2 * u3 + 3 * u2) + h * slope(i + 1, c) * (u3 - u2);
  }
  for (let i = 0; i < 2; i++) stepFoot(a, b, u, i, out);
  if (b.drop) for (const c of HEIGHTS) out[c] = lerp(a.v[c], b.v[c], u2);
  return out;
}

/** a foot never travels along the floor: it lifts, goes, and is set down */
function stepFoot(a: Key, b: Key, u: number, i: number, out: number[]) {
  const o = FOOT + 3 * i, d = Math.hypot(b.v[o] - a.v[o], b.v[o + 2] - a.v[o + 2]);
  if (d < 0.03) return;
  const low = (v: number[]) => v[o + 1] < D.ankle + 0.03;
  const from = low(a.v) ? 0.15 : 0, to = low(b.v) ? 0.85 : 1;
  const w = smooth((u - from) / (to - from));
  out[o] = lerp(a.v[o], b.v[o], w); out[o + 2] = lerp(a.v[o + 2], b.v[o + 2], w);
  const lift = Math.min(0.08, 0.04 + d * 0.3) * Math.sin(Math.PI * u) ** 0.5;
  out[o + 1] = lerp(a.v[o + 1], b.v[o + 1], smooth(u)) + (low(a.v) || low(b.v) ? lift : 0);
}

/** how much the contact limbs are on the ball at time s */
export const reachWeight = (pl: Plan, s: number) => {
  const ta = pl.keys[2].t;
  return smooth((s - ta + 0.15) / 0.13) * (1 - smooth((s - pl.tC - 0.08) / 0.2));
};

// ---------------------------------------------------------------- the last few centimetres, on the real bones

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _t = new THREE.Vector3();

/** Move the chosen hand(s) / foot onto the ball. Call after the body is posed, before joint limits. */
export function contactIK(rig: CharacterRig, pl: Plan, s: number) {
  const w = reachWeight(pl, s);
  if (w < 0.001) return;
  const both = pl.limbs.length === 2;
  for (const limb of pl.limbs) {
    const sd = limb.endsWith('L') ? 'l' : 'r';
    if (limb.startsWith('hand')) {
      const up = rig.bone(`upperarm_${sd}`), fo = rig.bone(`lowerarm_${sd}`), ha = rig.bone(`hand_${sd}`), mi = rig.bone(`middle_01_${sd}`);
      up.updateWorldMatrix(true, true);
      ha.getWorldPosition(_a); mi.getWorldPosition(_b);
      _t.copy(pl.P); if (both) _t.x += (sd === 'l' ? 1 : -1) * (BALL_R + 0.015);
      _c.addVectors(_a, _b).multiplyScalar(0.5); // palm
      solveLimb(up, fo, ha, _t.sub(_c).add(_a), w);
    } else {
      const th = rig.bone(`thigh_${sd}`), ca = rig.bone(`calf_${sd}`), ft = rig.bone(`foot_${sd}`), toe = rig.bone(`ball_${sd}`);
      th.updateWorldMatrix(true, true);
      ft.getWorldPosition(_a); toe.getWorldPosition(_b);
      _t.copy(pl.P).sub(_b).add(_a); _t.y = Math.max(_t.y, D.ankle);
      solveLimb(th, ca, ft, _t, w);
    }
  }
}

/** fingers spread wide behind where the ball will arrive; the grip closes them on contact */
export function openHands(g: { open(i: number, w: number): void }, pl: Plan, s: number) {
  const w = smooth((s - (pl.tC - 0.3)) / 0.12) * (1 - smooth((s - pl.tC - 0.03) / 0.07));
  if (w < 0.01) return;
  for (let i = 0; i < 2; i++) if (pl.limbs.length === 2 || i === pl.near || pl.action === 'leg') g.open(i, w);
}
