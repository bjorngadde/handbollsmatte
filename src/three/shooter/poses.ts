import { CH } from '../keeper/poses';
import { put } from '../keeper/moods';
import { clamp, lerp, smooth } from '../keeper/math';
import { chestDir, shoulderP } from './frames';
import { track, track3, type Keys, type Keys3 } from './tracks';
import type { ShooterBrain } from './brain';
import type { ShotResult } from '../types';

const S = [0, 0, 0], d = [0, 0, 0], po = [0, 0, 0], pa = [0, 0, 0], a3 = [0, 0, 0];
const L3 = (a: number[], b: number[], t: number) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** Hand `side` (0 right, 1 left) goes to shoulder + delta (authored in the chest frame, so it travels with the torso twist); pole = elbow direction, palm = palm normal. */
export function arm(b: ShooterBrain, side: number, delta: number[], pole: number[], palm: number[]) {
  shoulderP(b.pos, side, S); chestDir(b.pos, delta, d); chestDir(b.pos, pole, po); chestDir(b.pos, palm, pa);
  const h = side ? CH.hp1 : CH.hp0, l = side ? CH.hl1 : CH.hl0, q = side ? CH.hq1 : CH.hq0, g = b.goal;
  for (let i = 0; i < 3; i++) { g[h + i] = S[i] + d[i]; g[l + i] = po[i]; g[q + i] = pa[i]; }
}

// ---- the 7 m stance and the wind-up (p = how far the player has pulled back, 0..1)
// ball cocked above and a little behind the throwing shoulder, elbow bent and out; further back behind the head as she winds up
const R_READY = [-0.4, 0.24, -0.08], R_WIND = [-0.52, 0.38, -0.14], L_READY = [0.14, -0.18, 0.26], L_WIND = [0.02, 0.06, 0.48];
const PR = [-0.9, 0.35, -0.25], PL = [0.8, -0.4, 0.2], PALM_BALL = [0, 0.5, 0.9];

export function stance(b: ShooterBrain, p: number, rock: number) {
  const g = b.goal, t = b.t;
  put(g, {
    pel: [-0.02 * rock, 0.87 - 0.03 * p, 0.04 * rock - 0.15 * p], pelR: [0.04, -0.2 - 0.2 * p, 0], tor: [0.06 - 0.12 * p, -0.25 - 0.35 * p, 0.05 + 0.12 * p], head: [-0.08, 0, 0],
    kp0: [-0.4, 0, 1], kp1: [0.1, 0, 1], fist0: 0.6, fist1: 0.12,
  }, { lidL: 0.9, lidR: 0.9, tiltL: -0.5 - 0.3 * p, tiltR: -0.5 - 0.3 * p, smile: 0.1 - 0.15 * p, browL: -0.3 * p, browR: -0.3 * p, squint: 0.2 * p });
  arm(b, 0, L3(R_READY, R_WIND, p), PR, PALM_BALL);
  arm(b, 1, L3(L_READY, L_WIND, p), PL, [-0.6, -0.7, 0.3]);
  b.add[CH.tor] += 0.012 * Math.sin(t * 2.0); // breath
}

// ---- no ball: relaxed on the toes, shaking out the arms
export function idle(b: ShooterBrain) {
  const g = b.goal, t = b.t, f = b.fid;
  const bounce = Math.sin(t * Math.PI * 2 * 1.9), up = Math.max(0, bounce);
  put(g, { pel: [0, 0.9 - 0.02 * up, 0], tor: [0.05, 0, 0], head: [-0.05, 0, 0], pelR: [0.03, 0, 0], kp0: [-0.1, 0, 1], kp1: [0.1, 0, 1], fist0: 0.15, fist1: 0.15 }, { smile: 0.3, lidL: 0.92, lidR: 0.92 });
  let ra = [-0.08, -0.31, 0.2], la = [0.08, -0.31, 0.2];
  if (f.k >= 0) { // shake out the arms
    const u = t - f.t0, w = Math.sin(u * 40) * 0.05, k = smooth(Math.min(u, f.dur - u) / 0.2);
    ra = [-0.14, -0.1 + w * k, 0.28]; la = [0.14, -0.1 - w * k, 0.28]; g[CH.tor] += 0.12 * k;
  }
  arm(b, 0, ra, [-0.6, -0.4, -0.5], [0.2, 0, 1]); arm(b, 1, la, [0.6, -0.4, -0.5], [-0.2, 0, 1]);
  b.add[CH.pel + 1] += 0.012 * Math.sin(t * 1.7); b.add[CH.tor] += 0.02 * Math.sin(t * 1.6);
  b.toe = up;
}

// ---- receiving the ball with both hands, then bringing it up to the throwing hand
export function receive(b: ShooterBrain, u: number) {
  const k = smooth((u - 0.32) / 0.45), c = smooth(u / 0.3);
  stance(b, 0, 0); // base (feet come later via the stepper)
  const g = b.goal; g[CH.pel + 1] -= 0.03 * Math.sin(Math.PI * clamp(u / 0.5, 0, 1)); g[CH.tor] += 0.08 * (1 - k);
  const cr = [0.07, -0.05, 0.36], cl = [-0.07, -0.05, 0.36];
  const ra = L3(L3([-0.04, -0.32, 0.12], cr, c), R_READY, k), la = L3(L3([0.04, -0.32, 0.12], cl, c), L_READY, k);
  arm(b, 0, ra, L3([-0.8, -0.3, 0.1], PR, k), L3([0.9, 0.1, 0.35], PALM_BALL, k));
  arm(b, 1, la, L3([0.8, -0.3, 0.1], PL, k), L3([-0.9, 0.1, 0.35], [0, 0.3, 0.9], k));
  g[CH.fist0] = lerp(0.35, 0.6, k); g[CH.fist1] = lerp(0.35, 0.12, k);
}

// ---- the throw. t = seconds since release, pw = shot power 0..1
const T_R: Keys3 = [[0, -0.04, 0.22, -0.44], [0.07, -0.06, 0.30, -0.48], [0.12, -0.10, 0.52, 0.05], [0.17, -0.02, 0.36, 0.50], [0.30, 0.28, -0.30, 0.28], [0.55, 0.10, -0.38, 0.12]];
const T_RP: Keys3 = [[0, -0.9, 0.35, -0.25], [0.12, -0.9, 0.5, 0.3], [0.3, 0, -0.5, 0.5]];
const T_RQ: Keys3 = [[0, 0, 0.5, 0.9], [0.1, 0, 0.5, 0.8], [0.17, 0, -0.7, 0.7], [0.32, 0.5, -0.9, 0.3]];
const T_L: Keys3 = [[0, 0.0, 0.12, 0.46], [0.1, 0.05, 0.15, 0.45], [0.22, 0.22, -0.02, -0.1], [0.4, 0.25, -0.30, 0.10], [0.8, 0.10, -0.38, 0.10]];
const K_PELYAW: Keys = [[0, -0.6], [0.06, -0.7], [0.14, 0.35], [0.3, 0.25], [0.6, 0]];
const K_TORYAW: Keys = [[0, -1.05], [0.06, -1.15], [0.2, 0.55], [0.34, 0.35], [0.7, 0]];
const K_TORPITCH: Keys = [[0, -0.06], [0.1, -0.12], [0.24, 0.55], [0.45, 0.4], [0.8, 0.1]];
const K_TORROLL: Keys = [[0, 0.17], [0.2, -0.1], [0.5, 0]];
const K_WZ: Keys = [[0, -0.15], [0.08, -0.17], [0.16, 0.10], [0.4, 0.06], [0.8, 0]];
const K_PELY: Keys = [[0, 0.84], [0.18, 0.82], [0.4, 0.86]];
const K_FIST: Keys = [[0, 0.6], [0.14, 0.6], [0.17, 0.1], [0.4, 0.1]];

export function throwing(b: ShooterBrain, t: number, pw: number) {
  const g = b.goal, tt = t / (1.15 - 0.3 * pw), A = 0.8 + 0.45 * pw;
  put(g, {
    pel: [0, track(tt, K_PELY), track(tt, K_WZ)], pelR: [0.04, track(tt, K_PELYAW) * A, 0], head: [-0.05, 0, 0],
    tor: [track(tt, K_TORPITCH) * A, track(tt, K_TORYAW) * A, track(tt, K_TORROLL)], kp0: [-0.3, 0, 1], kp1: [0.1, 0, 1], fist0: track(tt, K_FIST), fist1: 0.15,
  }, { lidL: 0.85, lidR: 0.85, tiltL: -0.9, tiltR: -0.9, open: tt > 0.1 && tt < 0.3 ? 0.5 : 0.15, squint: 0.5, browL: -0.4, browR: -0.4, smile: -0.1 });
  const r = track3(tt, T_R, a3).map((v, i) => (i === 1 ? v : v * (0.9 + 0.2 * pw)));
  arm(b, 0, r, track3(tt, T_RP, po.slice()), track3(tt, T_RQ, pa.slice()));
  arm(b, 1, track3(tt, T_L, a3.slice()), PL, [0, 0.3, 0.9]);
}

// ---- after the throw, waiting for the result: arms low, watching the ball
export function waiting(b: ShooterBrain) {
  put(b.goal, { pel: [0, 0.88, 0.04], tor: [0.12, 0.15, 0], head: [-0.06, 0, 0], pelR: [0.03, 0.1, 0], kp0: [-0.2, 0, 1], kp1: [0.1, 0, 1], fist0: 0.15, fist1: 0.15 }, { smile: 0, lidL: 1, lidR: 1, tiltL: -0.3, tiltR: -0.3, browL: 0.15, browR: 0.15 });
  arm(b, 0, [0.0, -0.33, 0.1], [-0.6, -0.4, -0.5], [0.2, 0, 1]); arm(b, 1, [0.0, -0.33, 0.1], [0.6, -0.4, -0.5], [-0.2, 0, 1]);
}

// ---- reactions. u = seconds since the result; returns the hop height (m)
export function react(b: ShooterBrain, r: ShotResult, u: number): number {
  const g = b.goal, s = (h: number, ph = 0) => Math.sin(u * Math.PI * 2 * h + ph), ramp = smooth(u / 0.18);
  const base = (o: Parameters<typeof put>[1], face: Parameters<typeof put>[2]) => put(g, o, face);
  let hop = 0;
  switch (r) {
    case 'goal': { // fist pump
      const pump = 0.06 * s(3.2);
      base({ pel: [0, 0.87 - 0.03 * Math.max(0, s(3.2)), 0], tor: [-0.1 * ramp, 0.2, 0.05], head: [-0.2 * ramp, 0, 0], fist0: 1, fist1: 0.7, kp0: [-0.2, 0, 1], kp1: [0.2, 0, 1] }, { smile: 1, open: 0.7, lidL: 0.6, lidR: 0.6, squint: 0.7, browL: 0.5, browR: 0.5, tiltL: 0.2, tiltR: 0.2 });
      arm(b, 0, [-0.12, 0.52 + pump, 0.10], [-0.9, 0.2, -0.3], [0.6, 0, 0.8]); arm(b, 1, [0.20, -0.15, -0.1], [0.8, -0.4, -0.4], [-0.3, 0, 1]);
      break;
    }
    case 'corner': { // big: arms up, jumping
      const ph = (u * 1.7) % 1; hop = u > 0.15 && u < 2.0 ? 0.2 * Math.sin(Math.PI * ph) : 0;
      base({ pel: [0, 0.88 - 0.06 * (1 - Math.sin(Math.PI * ph)) * (u > 0.15 ? 1 : 0), 0], tor: [-0.14 * ramp, 0, 0], head: [-0.25 * ramp, 0, 0], fist0: 1, fist1: 1, kp0: [-0.2, 0, 1], kp1: [0.2, 0, 1], fp0: [-0.2, -0.62, -0.12], fp1: [0.2, -0.66, 0.05] }, { smile: 1, open: 1, lidL: 0.5, lidR: 0.5, squint: 0.8, browL: 0.7, browR: 0.7 });
      arm(b, 0, [-0.26, 0.58, 0.04], [-0.8, 0.2, -0.3], [0.6, 0, 0.8]); arm(b, 1, [0.26, 0.58, 0.04], [0.8, 0.2, -0.3], [-0.6, 0, 0.8]);
      break;
    }
    case 'save': { // frustrated clap, shake of the head
      const clap = Math.max(0, s(2.6)) * (u < 1.4 ? 1 : 0);
      base({ pel: [0, 0.86, 0], tor: [0.18 * ramp, 0, 0], head: [0.1 * ramp, 0.3 * Math.sin(u * 7) * (u < 1.5 ? 1 : 0.3), 0], fist0: 0.1, fist1: 0.1, kp0: [-0.2, 0, 1], kp1: [0.2, 0, 1] }, { smile: -0.6, open: 0.5, lidL: 0.7, lidR: 0.7, squint: 0.6, browL: -0.6, browR: -0.6, tiltL: 0.5, tiltR: 0.5 });
      arm(b, 0, [0.04 + 0.13 * clap, 0.0, 0.34], [-0.9, -0.1, 0.1], [0.9, 0, 0.3]); arm(b, 1, [-0.04 - 0.13 * clap, 0.0, 0.34], [0.9, -0.1, 0.1], [-0.9, 0, 0.3]);
      break;
    }
    case 'post': { // hands on the head, head back
      base({ pel: [0, 0.86, 0.02], tor: [-0.12 * ramp, 0, 0], head: [-0.3 * ramp, 0.15 * s(1.4), 0], fist0: 0.2, fist1: 0.2, kp0: [-0.2, 0, 1], kp1: [0.2, 0, 1] }, { smile: -0.3, open: 0.9, round: 0.2, lidL: 1.05, lidR: 1.05, browL: 0.9, browR: 0.9, tiltL: 0.7, tiltR: 0.7, sneer: 0.3 });
      arm(b, 0, [0.06, 0.27, 0.0], [-1, 0, -0.2], [0.8, -0.3, 0.3]); arm(b, 1, [-0.06, 0.27, 0.0], [1, 0, -0.2], [-0.8, -0.3, 0.3]);
      break;
    }
    default: { // miss / weak: shakes her head, hands on hips
      base({ pel: [0, 0.86, 0], tor: [0.14 * ramp, 0, 0], head: [0.12 * ramp, 0.45 * Math.sin(u * 8) * Math.max(0, 1 - u / 1.4), 0], fist0: 0.3, fist1: 0.3, kp0: [-0.2, 0, 1], kp1: [0.2, 0, 1] }, { smile: -0.4, open: 0.2, lidL: 0.6, lidR: 0.6, browL: 0.2, browR: 0.2, tiltL: 0.5, tiltR: 0.5 });
      g[CH.hp0] = -0.27; g[CH.hp0 + 1] = 0.12; g[CH.hp0 + 2] = 0.02; g[CH.hp1] = 0.27; g[CH.hp1 + 1] = 0.12; g[CH.hp1 + 2] = 0.02;
      for (const [l, x] of [[CH.hl0, -1], [CH.hl1, 1]]) { g[l] = x; g[l + 1] = 0.1; g[l + 2] = -0.5; }
      g[CH.hq0] = 0.3; g[CH.hq0 + 1] = 0.2; g[CH.hq0 + 2] = 1; g[CH.hq1] = -0.3; g[CH.hq1 + 1] = 0.2; g[CH.hq1 + 2] = 1;
    }
  }
  return hop;
}
