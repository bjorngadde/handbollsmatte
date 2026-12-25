import type { Level } from '../../questions';
import * as THREE from 'three';
import { clamp } from './math';
import type { Key } from './save';

/** Per-level keeper skill. These are the main balance knobs (measure with `npm run sim`). */
export interface LevelParams {
  react: number; // s from release until he commits (visual reaction time)
  shuffle: number; // max lateral speed in the ready stance (m/s)
  reach: number; // multiplier on how far a limb gets (arm / leg reach)
  err: number; // sigma (m) of his read of where the ball will arrive
  wrong: number; // chance he first leans the wrong way on a clearly one-sided shot, then corrects late
  readK: number; // how much a long aim lets him read the shot (0..1): easy keeps the corners open even then
  advance: number; // chance she comes off her line to meet you once the ball is in play
  track: number; // on a ball close to her body she keeps watching it: share of the read error gone before she commits (0..1)
}
export const LEVEL: Record<Level, LevelParams> = {
  latt: { react: 0.27, shuffle: 1.7, reach: 0.2, err: 0.95, wrong: 0.18, readK: 0.45, advance: 0.45, track: 0.7 },
  medel: { react: 0.21, shuffle: 2.3, reach: 0.12, err: 0.75, wrong: 0.12, readK: 0.6, advance: 0.6, track: 0.75 },
  svar: { react: 0.17, shuffle: 3.0, reach: 0.14, err: 0.5, wrong: 0.05, readK: 0.75, advance: 0.75, track: 0.75 },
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
  reach: lp.reach + 0.2 * read, track: Math.min(1, lp.track + 0.1 * read),
};

// ---------------------------------------------------------------- choose: what she does about this shot

export type Action = 'body' | 'high' | 'jump' | 'step' | 'leg' | 'dive';
export type Limb = 'handR' | 'handL' | 'footR' | 'footL';

export interface Plan {
  action: Action;
  side: 1 | -1; // towards +x or -x
  near: 0 | 1; // limb index on that side (0 right, 1 left)
  limbs: Limb[]; // what she means to get to the ball
  P: THREE.Vector3; // where she reaches: her read of where the ball will be at contact
  Pt: THREE.Vector3; // where the ball really is then
  tC: number; ts: number; // contact and decision, s since release
  x0: number; z: number; wrong: boolean; // x0, z: where she stands
  lateral: boolean; leg: boolean; // dive / leg block
  keys: Key[]; tEnd: number; tFloor: number; // tFloor: from here she is getting up
}

// ---------------------------------------------------------------- read

const gauss = (rng: () => number) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
/** late tracking is for balls she can get her body behind: full near her, gone by ~1 m out (corners stay honest) */
const nearK = (dx: number) => { const k = clamp((dx - 0.45) / 0.5, 0, 1); return 1 - k * k * (3 - 2 * k); };

/** where and when the predicted path crosses the vertical plane z */
function cross(path: THREE.Vector3[], z: number) {
  const i = path.findIndex((p) => p.z <= z);
  if (i <= 0) return null;
  // interpolate: at 17 m/s a whole prediction sample is 28 cm
  const a = path[i - 1], b = path[i], u = (a.z - z) / (a.z - b.z);
  return { t: (i - 1 + u) / 60, p: new THREE.Vector3().lerpVectors(a, b, u) };
}

/** what she does about a ball at (dx beside her, height y) with `lead` seconds to get there */
export function chooseAction(dx: number, y: number, lead: number): Action {
  const adx = Math.abs(dx);
  if ((adx > 0.95 || (adx > 0.75 && y > 1.45)) && lead >= 0.14) return 'dive';
  if (y > 1.72) return lead >= 0.2 ? 'jump' : 'high';
  if (y > 1.45) return 'high';
  if (adx <= 0.36) return 'body';
  return y < 0.7 ? 'leg' : 'step';
}

/** how far in front of her line each action meets the ball (m) */
const DEPTH: Record<Action, number> = { body: 0.42, high: 0.36, jump: 0.34, step: 0.36, leg: 0.3, dive: 0.3 };

/**
 * Read the shot and pick the save. `ts` = seconds from release to her decision. The read can be off (err) or late (wrong);
 * she then reaches sensibly for the wrong spot. Returns null when the ball is clearly not worth going for.
 */
export function planSave(path: THREE.Vector3[], onTarget: boolean, ts: number, x0: number, keeperZ: number,
  lp: LevelParams, boost: number, rng: () => number): Plan | null {
  const first = cross(path, keeperZ + 0.4);
  if (!first) return null;
  if (!onTarget && (Math.abs(first.p.x) > 1.85 || first.p.y > 2.35 || first.p.y < -0.1)) return null;
  if (first.t < ts) return null;
  const sk = lp.err * (1 - 0.35 * boost), error = Math.min(0.5, 0.8 * sk);
  const ex = clamp(gauss(rng) * sk, -error, error), ey = clamp(gauss(rng) * sk * 0.7, -0.75 * error, 0.75 * error);
  const rReach = 0.75 + 0.9 * lp.reach + (rng() - 0.5) * 0.2, late = rng();

  // she keeps her eyes on a ball near her body, so part of the error is gone by the time she has to commit a limb;
  // the corners stay honest
  const guess = (p: THREE.Vector3, late = false) => {
    const k = 1 - (late ? 0.5 : 1) * lp.track * nearK(Math.abs(p.x - x0));
    return new THREE.Vector3(p.x + ex * k, clamp(p.y + ey * k, 0.12, 2.3), p.z);
  };
  let P = guess(first.p);
  const wrong = Math.abs(P.x - x0) > 0.5 && late < lp.wrong * (1 - 0.5 * boost);
  if (wrong) ts += Math.min(0.13, (first.t - ts) * 0.6);
  const action = chooseAction(P.x - x0, P.y, first.t - ts);
  const at = cross(path, keeperZ + DEPTH[action]) ?? first;
  P = guess(at.p, wrong);
  const side: 1 | -1 = P.x >= x0 ? 1 : -1, near: 0 | 1 = side > 0 ? 1 : 0;
  // how far to the side she gets (the level's reach): beyond it she still goes, and falls short
  P.x = clamp(P.x, x0 - rReach, x0 + rReach);
  const both = action === 'body' || ((action === 'high' || action === 'jump') && Math.abs(P.x - x0) < 0.3);
  const N = near ? 'L' : 'R';
  const limbs: Limb[] = action === 'leg' ? [`foot${N}`] : both ? ['handR', 'handL'] : [`hand${N}`];
  return {
    action, side, near, limbs, P, Pt: at.p, tC: at.t, ts, x0, z: keeperZ, wrong,
    lateral: action === 'dive', leg: action === 'leg', keys: [], tEnd: at.t + 0.6, tFloor: Infinity,
  };
}
