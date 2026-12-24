import type { KeeperFrame } from '../types';
import { CH, FACE_IDX, READY } from './poses';
import { put } from './moods';
import { clamp, smooth } from './math';
import type { KeeperBrain } from './brain';

/** Where he wants to stand, how he holds himself: ready stance, tension, feints. */
export function stanceGoal(b: KeeperBrain, _f: KeeperFrame) {
  const g = b.goal, T = b.tenseW;
  put(g, {
    pel: [0, READY[CH.pel + 1] - 0.05 * T, READY[CH.pel + 2] + 0.02 * T], tor: [READY[CH.tor] + 0.14 * T, 0, 0],
    hp0: [-0.5 - 0.1 * T, 0.84 + 0.08 * T, 0.28], hp1: [0.5 + 0.1 * T, 0.84 + 0.08 * T, 0.28],
  }, {
    browL: -0.3 * T, browR: -0.3 * T, tiltL: -0.25 - 0.55 * T, tiltR: -0.25 - 0.55 * T, smile: 0.25 - 0.6 * T, lidL: 0.88 + 0.05 * T, lidR: 0.88 + 0.05 * T, squint: 0.2 * T,
  });
  b.ex.stanceW = 0.26 + 0.05 * T;
  // a feint: lean one way with the shoulders, then come back
  if (b.t < b.feintUntil) { const k = Math.sin(Math.PI * (1 - (b.feintUntil - b.t) / 0.55)); g[CH.pelR + 2] = -b.feintDir * 0.18 * k; g[CH.tor + 2] = -b.feintDir * 0.12 * k; g[CH.pel] = b.feintDir * 0.12 * k; }
}

/** No ball around (player is thinking): a lively, relaxed-but-alert keeper, not one standing at attention. */
export function fidget(b: KeeperBrain) {
  const F = b.fid, g = b.goal, a = b.add, t = b.t;
  if (F.k < 0 && t > F.next) { F.k = Math.floor(b.rng() * 5); F.t0 = t; F.dur = [1.4, 1.8, 2.6, 1.5, 2.0][F.k]; }
  if (F.k >= 0 && t > F.t0 + F.dur) { F.k = -1; F.next = t + 1.5 + b.rng() * 2.5; }
  if (F.k < 0) return;
  const u = t - F.t0, inside = u > 0.12 && u < F.dur - 0.12, S = (h: number) => Math.sin(u * Math.PI * 2 * h);
  switch (F.k) {
    case 0: // shake out the arms
      if (inside) put(g, { hp0: [-0.3, 0.12, 0.18], hp1: [0.3, 0.12, 0.18], hl0: [-0.8, -0.5, -0.3], hl1: [0.8, -0.5, -0.3], tor: [0.28, 0, 0] }, { smile: 0.6, lidL: 0.7, lidR: 0.7 });
      a[CH.hp0 + 1] += S(7) * 0.05; a[CH.hp1 + 1] -= S(7) * 0.05; a[CH.pel + 1] += S(3.5) * 0.015;
      break;
    case 1: // stretch up, big yawn
      if (inside) put(g, { pel: [0, 0.96, -0.02], hp0: [-0.2, 1.2, -0.02], hp1: [0.2, 1.2, -0.02], hq0: [0.8, 0, 0], hq1: [-0.8, 0, 0], tor: [-0.22, 0, 0], head: [-0.4, 0, 0] }, { open: 0.9, lidL: 0.15, lidR: 0.15, smile: 0, browL: 0.7, browR: 0.7 });
      break;
    case 2: // glance around
      a[CH.head + 1] += Math.sin((u / F.dur) * Math.PI * 2) * 0.9; a[CH.tor + 1] += Math.sin((u / F.dur) * Math.PI * 2 - 0.4) * 0.3; a[CH.head] += 0.05;
      break;
    case 3: // little bounces on the spot, fists up
      a[CH.pel + 1] += Math.max(0, S(2.4)) * 0.06; a[CH.hp0 + 1] += S(2.4) * 0.05; a[CH.hp1 + 1] += S(2.4) * 0.05;
      if (inside) put(g, { hp0: [-0.38, 0.6, 0.3], hp1: [0.38, 0.6, 0.3], fist0: 1, fist1: 1 }, { smile: 0.7 });
      break;
    default: // shoulder roll / arm swings
      a[CH.hp0] += S(0.9) * 0.1; a[CH.hp1] += S(0.9) * 0.1; a[CH.hp0 + 1] += Math.cos(u * 5.6) * 0.07; a[CH.hp1 + 1] += Math.cos(u * 5.6 + 3) * 0.07;
      a[CH.tor + 2] += S(0.9) * 0.07; a[CH.pelR + 2] += S(0.9) * 0.05;
      if (inside) put(g, { hp0: [-0.4, 0.45, 0.2], hp1: [0.4, 0.45, 0.2] }, { smile: 0.6 });
  }
}

/** Reading the shot: gets lower and sets himself, leaning towards where it is going. */
export function alertGoal(b: KeeperBrain, k: number) {
  const g = b.goal, a = smooth(k);
  g[CH.pel + 1] -= 0.06 * a; g[CH.tor] += 0.1 * a; g[CH.head] -= 0.05 * a;
  const p = b.pending; if (p) { const d = clamp((p.cross.x - b.x) / 1.5, -1, 1) * a; g[CH.pelR + 2] = -d * 0.1; g[CH.pel] = d * 0.06; }
  g[FACE_IDX.tiltL] = -0.8; g[FACE_IDX.tiltR] = -0.8; g[FACE_IDX.lidL] = 1; g[FACE_IDX.lidR] = 1; g[FACE_IDX.smile] = -0.1;
}

/** Procedural layers on top of the sprung pose: breathing, bounce, weight shift, hand sway, inertia. Fills `out`. */
export function breathe(b: KeeperBrain, dt: number, moodOn: boolean) {
  const o = b.out, p = b.pos, a = b.add, t = b.t;
  for (let i = 0; i < o.length; i++) o[i] = p[i] + a[i];
  const iw = b.idleW += ((b.phase === 'ready' && !moodOn ? 1 : b.phase === 'react' ? 0.8 : 0) - b.idleW) * (1 - Math.exp(-dt * 8));
  const T = b.tenseW, bounce = Math.sin(t * Math.PI * 2 * (2.2 + 0.8 * T));
  o[CH.pel + 1] += iw * (0.016 + 0.01 * T) * bounce;
  o[CH.tor] += iw * (0.012 * Math.sin(t * 2.5) - 0.01 * bounce);
  o[CH.pel] += iw * 0.035 * Math.sin(t * 1.9); o[CH.pelR + 2] += iw * 0.04 * Math.sin(t * 1.9 + 0.6);
  for (let i = 0; i < 2; i++) {
    const h = i ? CH.hp1 : CH.hp0;
    o[h + 1] += iw * (0.03 * Math.sin(t * 5.1 + i * 1.7) + 0.012 * bounce);
    o[h] += iw * 0.015 * Math.sin(t * 3.3 + i);
    o[h] -= b.vx * 0.05 * (1 - Math.abs(p[CH.yaw]) / 3.2);
  }
  o[CH.pelR + 2] -= b.vx * 0.045; o[CH.tor + 2] -= b.vx * 0.02;
  o[CH.head] += 0.04 * Math.sin(t * 1.3);
}
