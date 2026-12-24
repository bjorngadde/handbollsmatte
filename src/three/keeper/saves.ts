import type * as THREE from 'three';
import { CH, READY, mirror, type Pose } from './poses';
import { D } from './skeleton';
import { put } from './moods';
import type { Plan } from './plan';
import { recoverPose, staged } from './recover';
import { clamp, lerp, smooth } from './math';

export type SavePhase = 'crouch' | 'air' | 'land' | 'recover';
const tmp: Pose = READY.slice();

/** Standing block. Keep the legs under the hips and the elbows out as the
 * shoulders turn into the shot. The final wrist path is solved in world space. */
export function blockPose(pl: Plan, s: number, g: Pose) {
  const low = pl.leg ? 0.22 : smooth((1.28 - pl.P.y) / 0.95), high = smooth((pl.P.y - 1.35) / 0.55);
  const lean = clamp((pl.P.x - pl.x0) * 0.48, -0.38, 0.38);
  const w = smooth((s - pl.tPush) / 0.09) * (1 - smooth((s - pl.tC - 0.09) / 0.3));
  put(g, {
    pel: [(pl.leg ? -0.24 : 0.14) * lean, 0.8 - 0.25 * low + 0.12 * high, -0.04],
    pelR: [0.08 + 0.22 * low, 0.2 * lean, -0.34 * lean],
    tor: [0.2 + 0.42 * low - 0.22 * high, 0.2 * lean, -0.66 * lean],
    head: [-0.22 - 0.3 * low, 0, 0.5 * lean],
    hp0: [-0.34, 0.55 - 0.45 * low + 0.48 * high, 0.45],
    hp1: [0.34, 0.55 - 0.45 * low + 0.48 * high, 0.45],
    hq0: [0.28 + 0.65 * low, low, 1], hq1: [-0.28 - 0.65 * low, low, 1],
    hl0: [-0.85, -0.45, -0.45], hl1: [0.85, -0.45, -0.45],
    kp0: [-0.2 - 0.28 * low, 0, 1], kp1: [0.2 + 0.28 * low, 0, 1],
  }, { browL: -0.3, browR: -0.3, smile: -0.1, open: 0.25 });
  for (let i = 0; i < g.length; i++) g[i] = lerp(READY[i], g[i], w);
}

/** Goal pose for a save phase (authored for a dive to +x, mirrored for -x). Hand/foot targets in the pelvis frame. */
export function savePose(plan: Plan, phase: SavePhase, tl: number, g: Pose) {
  const p = tmp; for (let i = 0; i < p.length; i++) p[i] = READY[i];
  const r = plan.roll, lat = plan.lateral;
  const strain = { lidL: 1.05, lidR: 1.05, squint: 0, browL: -0.2, browR: -0.2, tiltL: -0.9, tiltR: -0.9, smile: -0.1, open: 0.35, blush: 0.2 };
  if (plan.type === 'flinch' && phase !== 'recover') {
    // scrunch up: face turned away, knees in, arms over the head
    const d = 1;
    put(p, { pel: [0, 0.66, -0.06], pelR: [0.2, 0, d * 0.12], tor: [0.75, d * 0.3, 0], head: [0.35, -d * 0.9, -d * 0.25], hp0: [-0.17, 0.95, 0.12], hp1: [0.17, 0.95, 0.12], hq0: [0.8, 0, 0.3], hq1: [-0.8, 0, 0.3], hl0: [-0.9, 0.1, -0.2], hl1: [0.9, 0.1, -0.2], kp0: [0.4, 0, 1], kp1: [-0.4, 0, 1] }, { lidL: 0.05, lidR: 0.05, browL: 0.5, browR: 0.5, tiltL: 0.9, tiltR: 0.9, open: 0.6, round: 0.4, smile: -0.7, squint: 1 });
  } else if (phase === 'crouch') {
    put(p, { pel: [0, 0.72, -0.02], pelR: [0.12, 0, lat ? -0.18 : 0], tor: [0.42, 0, lat ? 0.1 : 0], head: [-0.3, 0, 0], hp0: [-0.42, 0.3, 0.3], hp1: [0.42, 0.3, 0.3], hl0: [-0.6, -0.5, -0.4], hl1: [0.6, -0.5, -0.4] }, strain);
    if (plan.wrong) put(p, { pel: [-0.1, 0.76, 0], pelR: [0.1, 0, 0.16] }, {});
  } else if (phase === 'air') {
    switch (plan.type) {
      case 'high':
        put(p, { pel: [0, 0.93, 0.02], pelR: [-0.05, 0, 0], tor: [-0.15, 0, 0], head: [-0.3, 0, 0], hp0: [-0.17, 1.2, 0.2], hp1: [0.17, 1.2, 0.2], hl0: [-0.8, -0.2, -0.6], hl1: [0.8, -0.2, -0.6], fp0: [-0.13, -0.8, -0.16], fp1: [0.13, -0.8, -0.16], fr0: [0.7, 0, 0], fr1: [0.7, 0, 0], kp0: [-0.1, 0, 1], kp1: [0.1, 0, 1] }, strain);
        break;
      case 'sideHigh': {
        const k = clamp(r / 1.2, 0, 1);
        put(p, { pel: [0.0, lerp(0.88, 0.5, k), 0], pelR: [-0.05, 0, -r], tor: [0, 0, 0.12 * k], head: [-0.15, 0, 0.4 * k], hp1: [0.38, 1.18, 0.18], hp0: [-0.3, 0.95, -0.05], hq1: [0.3, 0, 1], hl0: [-0.9, 0.2, -0.3], hl1: [0.8, 0, -0.5],
          fp1: [0.14, -0.82, -0.2], fp0: [-0.18, -0.62, -0.48], fr1: [0.6, 0, 0], fr0: [0.9, 0, 0], kp1: [0.1, 0, 1], kp0: [-0.1, 0.2, 1] }, strain);
        break;
      }
      case 'mid':
        put(p, { pel: [0, 0.8, 0.05], pelR: [0.18, 0, 0], tor: [0.25, 0, 0], head: [-0.4, 0, 0], hp0: [-0.66, 0.6, 0.34], hp1: [0.66, 0.6, 0.34], hl0: [-0.8, -0.2, -0.6], hl1: [0.8, -0.2, -0.6], fp0: [-0.42, -0.7, 0.05], fp1: [0.42, -0.7, 0.05], fr0: [0.2, -0.2, 0], fr1: [0.2, 0.2, 0] }, strain);
        break;
      case 'lowSide':
        put(p, { pel: [0.05, lat ? 0.34 : 0.5, 0], pelR: [0.15, 0, lat ? -0.35 : -0.1], tor: [0.25, 0, 0.1], head: [-0.3, 0, 0.2], hp1: [0.5, 0.0, 0.4], hp0: [-0.4, 0.55, 0.25], hq1: [0.2, 0.5, 1], hl1: [0.7, -0.7, -0.3], hl0: [-0.8, 0, -0.5],
          fp1: [0.8, -0.28, 0.1], fp0: [-0.22, -0.24, -0.36], fr1: [0, 1.3, 0.4], fr0: [-0.4, -0.5, 0], kp1: [0.2, 0.3, 1], kp0: [-0.4, 0, 1] }, strain);
        break;
      case 'lowMid':
        put(p, { pel: [0, 0.5, 0.1], pelR: [0.35, 0, 0], tor: [0.55, 0, 0], head: [-0.6, 0, 0], hp0: [-0.2, -0.05, 0.5], hp1: [0.2, -0.05, 0.5], hl0: [-0.9, -0.1, -0.4], hl1: [0.9, -0.1, -0.4], fp0: [-0.11, -0.42, 0.15], fp1: [0.11, -0.42, 0.15], fr0: [0, 0, 0], fr1: [0, 0, 0], kp0: [-0.5, 0, 1], kp1: [0.5, 0, 1] }, strain);
        break;
      case 'star':
        put(p, { pel: [0, 0.98, 0], pelR: [-0.04, 0, 0], tor: [-0.1, 0, 0], head: [-0.2, 0, 0], hp0: [-0.76, 0.98, 0.05], hp1: [0.76, 0.98, 0.05], hq0: [0, 0, 1], hq1: [0, 0, 1], hl0: [-0.8, -0.5, -0.3], hl1: [0.8, -0.5, -0.3], fp0: [-0.68, -0.64, 0], fp1: [0.68, -0.64, 0], fr0: [0.2, -0.5, 0.2], fr1: [0.2, 0.5, -0.2], kp0: [-0.2, 0, 1], kp1: [0.2, 0, 1] }, { ...strain, open: 0.9, lidL: 1.1, lidR: 1.1 });
        break;
    }
  } else { // land / recover start from a landing pose
    const sl = plan.type === 'sideHigh' && lat, split = plan.type === 'lowSide';
    if (sl) put(p, { pel: [0.1, 0.2, 0], pelR: [0, 0, -1.3], tor: [0.12, 0, 0.2], head: [-0.1, 0, 0.7], hp1: [0.2, 1.0, 0.25], hp0: [-0.2, 0.6, 0.35], hl0: [-0.8, 0, -0.5], hl1: [0.8, 0, -0.5], hq1: [0, 0, 1], fp0: [-0.15, -0.8, -0.2], fp1: [0.15, -0.8, -0.35], kp0: [-0.1, 0, 1], kp1: [0.1, 0, 1] }, { ...strain, lidL: 0.6, lidR: 0.6, open: 0.3 });
    else if (split) put(p, { pel: [0.05, 0.27, 0], pelR: [0.1, 0, lat ? -0.3 : -0.1], tor: [0.4, 0, 0.1], head: [-0.2, 0, 0.1], hp1: [0.5, -0.05, 0.4], hp0: [-0.35, 0.3, 0.35], fp1: [0.8, -0.2, 0.1], fp0: [-0.22, -0.17, -0.34], fr1: [0, 1.3, 0.4], fr0: [-0.4, -0.5, 0], kp1: [0.2, 0.3, 1], kp0: [-0.4, 0, 1] }, { ...strain, lidL: 0.7, lidR: 0.7, open: 0.3 });
    else put(p, { pel: [0, 0.68, -0.03], pelR: [0.12, 0, 0], tor: [0.4, 0, 0], head: [-0.3, 0, 0], hp0: [-0.45, 0.25, 0.3], hp1: [0.45, 0.25, 0.3], hl0: [-0.6, -0.5, -0.4], hl1: [0.6, -0.5, -0.4], fp0: [-0.3, -0.62, 0.1], fp1: [0.3, -0.62, 0.1] }, strain);
    if (phase === 'recover' && staged(plan)) recoverPose(tl, p);
    else if (phase === 'recover') {
      const u = smooth(tl / 0.6);
      const base = READY;
      for (let i = 0; i < p.length; i++) p[i] = lerp(p[i], base[i], u);
    }
  }
  if (plan.side < 0) { const m = mirror(p); for (let i = 0; i < g.length; i++) g[i] = m[i]; } else for (let i = 0; i < g.length; i++) g[i] = p[i];
  void CH;
}

/** Which world point should hand `i` reach for in this save (false = not a contact hand). */
export function contactHand(pl: Plan, i: number, out: THREE.Vector3): boolean {
  const near = (pl.side > 0 ? 1 : 0) === i, P = pl.P, sg = i ? 1 : -1;
  switch (pl.type) {
    case 'high': out.set(P.x + sg * 0.12, P.y + 0.02, P.z); return true;
    case 'mid': out.set(P.x + sg * 0.2, P.y, P.z); return true;
    case 'lowMid': out.set(P.x + sg * 0.16, Math.max(P.y, 0.08), P.z); return true;
    case 'sideHigh': if (near) { out.copy(P); return true; } return false;
    case 'lowSide': if (near) { out.set(P.x, Math.max(P.y + 0.08, 0.1), P.z); return true; } return false;
    default: return false;
  }
}

/** Enclose a central shot. At full stretch only the leading arm goes to the ball. */
export function blockHand(pl: Plan, i: number, out: THREE.Vector3) {
  const wide = pl.leg || Math.abs(pl.P.x - pl.x0) > 0.55;
  if (wide && (pl.side > 0 ? 1 : 0) !== i) return false;
  out.copy(pl.P);
  if (!wide) out.x += (i ? 1 : -1) * 0.13;
  out.z -= 0.055;
  out.y += pl.leg ? 0.55 : clamp((1.2 - pl.P.y) * 0.08, -0.07, 0.08);
  return true;
}

/** Lift the near foot, toe first, then return it to its original plant. */
export function blockFoot(pl: Plan, i: number, s: number, ankle: THREE.Vector3) {
  if (!pl.leg || (pl.side > 0 ? 1 : 0) !== i) return 0;
  const duration = Math.max(0.19, pl.tC - pl.tPush - 0.02);
  const elapsed = s - pl.tPush;
  const w = smooth(elapsed / duration) * (1 - smooth((elapsed - duration - 0.06) / 0.23));
  ankle.x = lerp(ankle.x, pl.P.x - pl.side * 0.05, w);
  ankle.y = lerp(ankle.y, clamp(pl.P.y, D.ankle, 0.56), w);
  ankle.z = lerp(ankle.z, pl.P.z - 0.14, w);
  return w;
}

export function contactFoot(pl: Plan, i: number, out: THREE.Vector3): boolean {
  if (pl.type !== 'lowSide' || (pl.side > 0 ? 1 : 0) !== i) return false;
  out.set(pl.P.x - pl.side * 0.1, Math.max(D.ankle, pl.P.y - 0.02), pl.P.z - 0.05); return true;
}
