import { READY, mk, type Pose } from './poses';
import { put } from './moods';
import type { Plan } from './plan';
import { lerp, smooth } from './math';
import { FX } from './fx';

/** Ground dives end lying down; she then rolls up, gets to her knees, pushes off a knee and stands (not a spring back up). */
export const ground = (pl: Plan) => (pl.type === 'sideHigh' && pl.lateral) || pl.type === 'lowSide';
export const staged = (pl: Plan) => FX.recover && ground(pl);
/** seconds: how long the landing pose is held, when the feet plant again, when she is back in the ready stance */
export const recTimes = (pl: Plan) => (staged(pl) ? { hold: 0.3, plant: 0.82, end: 1.12 } : { hold: pl.type === 'lowSide' || pl.type === 'sideHigh' ? 0.42 : 0.2, plant: 0.45, end: 0.62 });

const face = { lidL: 0.8, lidR: 0.8, open: 0.3, smile: 0 };
// authored for a dive to +x (near = x+); savePose mirrors for -x
const KEYS: { t: number; p: Pose }[] = [
  // rolled up on to the elbows / hip, hands going down beside the chest
  { t: 0.34, p: mk(READY, { pel: [0.05, 0.36, -0.02], pelR: [0.35, 0, -0.35], tor: [0.6, 0, 0.18], head: [-0.55, 0, 0.1], hp0: [-0.3, 0.1, 0.4], hp1: [0.34, -0.1, 0.34], hq0: [0.3, 0, 1], hq1: [-0.3, 0, 1], hl0: [-0.9, 0, -0.4], hl1: [0.9, 0, -0.4],
    fp0: [-0.16, -0.3, -0.4], fp1: [0.14, -0.3, -0.34], kp0: [-0.2, 0.2, 1], kp1: [0.2, 0.2, 1] }, face) },
  // on the knees, one foot coming through, a hand on the knee
  { t: 0.62, p: mk(READY, { pel: [0, 0.54, 0.05], pelR: [0.15, 0, -0.08], tor: [0.52, 0, 0.06], head: [-0.4, 0, 0], hp0: [-0.3, 0.3, 0.38], hp1: [0.26, 0.12, 0.42], hl0: [-0.8, -0.2, -0.4], hl1: [0.8, -0.1, -0.5],
    fp0: [-0.2, -0.46, 0.3], fp1: [0.16, -0.45, -0.3], kp0: [-0.1, 0, 1], kp1: [0.1, 0.1, 1] }, face) },
  // pushing up, nearly the ready stance
  { t: 0.9, p: mk(READY, { pel: [0, 0.75, 0.02], pelR: [0.1, 0, 0], tor: [0.36, 0, 0], head: [-0.28, 0, 0], hp0: [-0.4, 0.5, 0.3], hp1: [0.4, 0.5, 0.3], fp0: [-0.24, -0.66, 0.16], fp1: [0.24, -0.66, -0.04] }, { lidL: 0.88, lidR: 0.88 }) },
  { t: 1.12, p: READY },
];
const k0: Pose = READY.slice();

/** p holds the landing pose on entry; overwrites it with the staged get-up pose at time tl (seconds into the recovery). */
export function recoverPose(tl: number, p: Pose) {
  for (let i = 0; i < p.length; i++) k0[i] = p[i];
  let a = k0, ta = 0;
  for (const k of KEYS) {
    if (tl < k.t) { const u = smooth((tl - ta) / (k.t - ta)); for (let i = 0; i < p.length; i++) p[i] = lerp(a[i], k.p[i], u); return; }
    a = k.p; ta = k.t;
  }
  for (let i = 0; i < p.length; i++) p[i] = READY[i];
  void put;
}
