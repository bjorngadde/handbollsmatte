import * as THREE from 'three';
import type { Level } from '../../questions';
import { clamp } from './math';

/** Per-level keeper skill. These are the main balance knobs (see reach.test.ts for the measured save rates). */
export interface LevelParams {
  react: number; // s from release until he commits (visual reaction time)
  shuffle: number; // max lateral speed in the ready stance (m/s)
  dive: number; // max lateral take-off speed of a dive (m/s)
  jump: number; // max vertical take-off speed (m/s)
  reach: number; // multiplier on how far a limb gets (arm / leg reach)
  err: number; // sigma (m) of his read of where the ball will arrive
  wrong: number; // chance he first leans the wrong way on a clearly one-sided shot, then corrects late
  flinch: number; // chance of a comedic flinch on a shot near his body
  readK: number; // how much a long aim lets him read the shot (0..1): easy keeps the corners open even then
  track: number; // in the last instant his hands home in on the real ball: share of his read error he corrects (0..1)
}
export const LEVEL: Record<Level, LevelParams> = {
  latt: { react: 0.27, shuffle: 1.7, dive: 1.0, jump: 3.0, reach: 0.2, err: 0.95, wrong: 0.18, flinch: 0.06, readK: 0.45, track: 0.7 },
  medel: { react: 0.21, shuffle: 2.3, dive: 1.1, jump: 3.5, reach: 0.12, err: 0.75, wrong: 0.12, flinch: 0.04, readK: 0.6, track: 0.75 },
  svar: { react: 0.17, shuffle: 3.0, dive: 1.3, jump: 4.0, reach: 0.14, err: 0.5, wrong: 0.05, flinch: 0, readK: 0.75, track: 0.75 },
};
/** he gets a touch better with each goal (capped at 10) */
export const skillBoost = (goals: number) => Math.min(10, Math.max(0, goals)) / 10;

/** Reading the shooter: the longer the player lines up a shot, the better she predicts it, like a real keeper
 *  watching the thrower's arm and body. Nothing for the first READ_START s of aiming, fully read after READ_FULL s. */
export const READ_START = 0.9, READ_FULL = 3.0;
export const readAfter = (seconds: number) => { const k = clamp((seconds - READ_START) / (READ_FULL - READ_START), 0, 1); return k * k * (3 - 2 * k); };
/** Skill once she has (partly) read the shot: quicker, a sharper read, no wrong-way lean or flinch, a bit more stretch. */
export const withRead = (lp: LevelParams, read: number): LevelParams => read <= 0 ? lp : {
  ...lp, react: lp.react * (1 - 0.35 * read), err: lp.err * (1 - 0.65 * read), wrong: lp.wrong * (1 - read),
  flinch: lp.flinch * (1 - read), reach: lp.reach + 0.2 * read, dive: lp.dive * (1 + 0.25 * read), track: Math.min(1, lp.track + 0.1 * read),
};

export type SaveType = 'flinch' | 'high' | 'sideHigh' | 'mid' | 'lowSide' | 'lowMid' | 'star';
export interface Plan {
  type: SaveType;
  side: 1 | -1; // direction of the dive/reach (+x or -x)
  P: THREE.Vector3; // where he thinks the ball will be at contact (his aim)
  tC: number; tPush: number; tLand: number; // seconds since the shot was released
  x0: number; vx: number; vy: number; roll: number; // root motion + body tilt
  wrong: boolean; // started leaning the wrong way, arrives late
  clip?: boolean; // a captured save clip drives the body (the brain's own dive physics is off)
  leg?: boolean; // open the near leg and cover the space above it with the same-side arm
  lateral: boolean; // a real dive (body goes horizontal) vs reaching in place
  P0?: THREE.Vector3; // his first guess of the contact point (P drifts from this towards Pt as the ball arrives)
  Pt?: THREE.Vector3; // where the ball really is at contact
  track?: number; // share of the guess error he corrects in the last instant (LevelParams.track)
}

export const G = 9.81;
const RAMP = 0.12; // push-off acceleration time (max accel = vx / RAMP)
export const rampG = (tau: number) => (tau <= 0 ? 0 : tau < RAMP ? (tau * tau) / (2 * RAMP) : tau - RAMP / 2);

/** lateral reach of the limb that makes contact, from the root, at full stretch (m) */
const REACH: Record<SaveType, number> = { flinch: 0, high: 0.25, mid: 0.42, sideHigh: 1.1, lowSide: 1.0, lowMid: 0.3, star: 0.8 };

/** Late tracking is for balls she can get her body behind: full near her, gone by ~1 m out (corners stay honest). */
const nearK = (dx: number) => { const k = clamp((dx - 0.45) / 0.5, 0, 1); return 1 - k * k * (3 - 2 * k); };
const gauss = (rng: () => number) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

/**
 * Decide what to do about a shot. `tNow` = seconds since release (after his reaction delay). Returns null when it is
 * not worth reacting (ball not on target / too late).
 */
export function planSave(path: THREE.Vector3[], onTarget: boolean, tNow: number, x0: number, vx0: number, keeperZ: number,
  lp: LevelParams, boost: number, rng: () => number, style: 'cartoon' | 'anna' = 'cartoon'): Plan | null {
  if (!path.length) return null;
  // contact: when the ball is ~0.55 m in front of him
  const plane = keeperZ + 0.55;
  const iC = path.findIndex((p) => p.z <= plane);
  if (iC <= 0) return null;
  // At 17 m/s a whole prediction sample can put the wrist 28 cm too far back.
  const a = path[iC - 1], b = path[iC];
  const u = (a.z - plane) / (a.z - b.z);
  const tC = (iC - 1 + u) / 60;
  const Pt = new THREE.Vector3().lerpVectors(a, b, u);
  if (!onTarget && Math.abs(Pt.x) > 1.5 + 0.35) return null;
  if (!onTarget && (Pt.y > 2.35 || Pt.y < -0.1)) return null;
  if (tC - tNow < (style === 'anna' ? 0 : 0.06)) return null;
  const sk = lp.err * (1 - 0.35 * boost);
  const ex = gauss(rng) * sk, ey = gauss(rng) * sk * 0.7;
  if (style === 'anna') {
    // Keep the read separate from physical reach. A clear shot to one side can
    // fool her on distance and timing without sending her diving the other way.
    const error = Math.min(0.5, 0.8 * sk);
    const P = new THREE.Vector3(
      Pt.x + clamp(ex, -error, error),
      clamp(Pt.y + clamp(ey, -0.75 * error, 0.75 * error), 0.1, 2.3),
      plane,
    );
    const dx = P.x - x0, side = dx >= 0 ? 1 : -1, distance = Math.abs(dx);
    const wrong = distance > 0.5 && rng() < lp.wrong * (1 - 0.5 * boost);
    const delay = wrong ? Math.min(0.13, (tC - tNow) * 0.6) : 0;
    const tPush = Math.max(tNow + delay, tC - 0.42);
    const lead = tC - tPush;
    // At short range stay square. Reserve the football dives for shots
    // outside a standing block, with time and lateral speed for a push-off.
    const lateral = distance > 0.92 && P.y < 1.68 && lead >= 0.3 && lp.dive * lead >= 0.28;
    const leg = !lateral && P.y < 0.68 && distance > 0.32;
    const type = P.y >= 1.68 ? 'high' : distance > 0.55 ? (P.y < 0.8 ? 'lowSide' : 'sideHigh') : P.y < 0.8 ? 'lowMid' : 'mid';
    const vx = side * Math.min(lp.dive, Math.max(0, distance - 0.18) * 2);
    // how far to the side her hands can get from where she stands (the level's reach): she still goes for a ball
    // beyond it (the dive is decided above), but her hands aim at the reachable point, so she falls short
    const rMax = 0.75 + 0.9 * lp.reach + (rng() - 0.5) * 0.2; // ±10 cm from shot to shot, like a real keeper
    P.x = clamp(P.x, x0 - rMax, x0 + rMax);
    return { type, side, P, tC, tPush, tLand: tC + 0.4, x0, vx, vy: 0, roll: 0, lateral, leg, wrong, P0: P.clone(), Pt: new THREE.Vector3(Pt.x, Pt.y, plane), track: (wrong ? 0.5 : 1) * lp.track * nearK(Math.abs(Pt.x - x0)) };
  }
  const P = new THREE.Vector3(Pt.x + ex, clamp(Pt.y + ey, 0.05, 2.4), Pt.z);
  const dx = P.x - x0, side: 1 | -1 = dx >= 0 ? 1 : -1, adx = Math.abs(dx);
  const reachK = lp.reach * (1 + 0.03 * boost * 10 / 10);
  const tAvail = tC - tNow;

  // pick the save
  let type: SaveType;
  if (tAvail < 0.2 && adx < 0.9 && P.y > 0.15 && rng() < 0.8) type = 'star';
  else if (P.y > 1.95 && adx < 0.5 + 0.2) type = 'high';
  else if (P.y > 1.0 && adx > 0.5) type = 'sideHigh';
  else if (P.y > 0.55 && adx <= 0.55) type = 'mid';
  else if (P.y > 0.9) type = 'high';
  else if (adx > 0.5) type = 'lowSide';
  else type = 'lowMid';
  if (type === 'mid' && P.y > 1.55 && rng() < 0.5) type = 'high';
  // far from his body: always a committed one-sided reach, never a centred block
  if (adx > 0.55 && type !== 'star') type = P.y > 0.9 ? 'sideHigh' : 'lowSide';

  const wrong = adx > 0.5 && type !== 'star' && rng() < lp.wrong * (1 - 0.5 * boost);
  if (type !== 'star' && adx < 0.5 && P.y > 0.15 && P.y < 1.75 && rng() < lp.flinch) type = 'flinch';
  const tPush = type === 'flinch' ? tC + 0.1 : Math.max(tNow + 0.12 + (wrong ? 0.13 : 0), tC - 0.34);
  const tauC = Math.max(0.05, tC - tPush);
  const R = REACH[type] * reachK;
  const need = Math.max(0, adx - R * 0.82);
  const lateral = (type === 'sideHigh' || type === 'lowSide') && need > 0.28;
  let vx = need > 0 ? clamp(need / Math.max(0.05, rampG(tauC)), 0, lp.dive) * side : 0;
  // already shuffling that way: the push-off adds to it
  vx = clamp(vx + vx0 * 0.4, -lp.dive, lp.dive);
  // he can only get his limb as far as the body gets him: aim at the reachable point, so he visibly falls short
  const xEnd = x0 + vx * rampG(tauC);
  P.x = clamp(P.x, xEnd - R, xEnd + R);
  const roll = type === 'sideHigh' || type === 'lowSide' ? clamp(0.25 + need / 1.2, 0.25, 0.6) : 0;
  // height: how high must the root be at contact?
  let yJ = 0;
  if (type === 'high') yJ = Math.max(0, P.y - 2.18);
  else if (type === 'sideHigh') yJ = Math.max(0, P.y - (0.5 + 1.2 * Math.cos(roll) + 0.1));
  else if (type === 'star') yJ = 0.2;
  let vy = yJ > 0 ? clamp((yJ + 0.5 * G * tauC * tauC) / Math.max(0.05, tauC), 0, lp.jump) : 0;
  if (type === 'star') vy = clamp(vy, 2.6, lp.jump);
  const air = vy > 0 ? (2 * vy) / G : 0;
  const tLand = tPush + Math.max(air, tauC + 0.14);
  if (type === 'flinch') { vx = 0; vy = 0; return { type, side, P, tC, tPush, tLand: tC + 0.4, x0, vx, vy, roll: 0, lateral: false, wrong: false }; }
  return { type, side, P, tC, tPush, tLand, x0, vx, vy, roll, lateral, wrong };
}
