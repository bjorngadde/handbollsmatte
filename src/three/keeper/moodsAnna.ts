import type { Mood } from '../types';
import { CH, FACE_IDX, type Pose } from './poses';
import { put, type Extra } from './moods';
import type { FACE_KEYS } from '../character/face';

/*
 * Mood scripts for the realistic keeper (Anna): the gestures real elite keepers make. Same Mood keys as the cartoon,
 * a random variant per trigger, and `big` (a spectacular save / a corner goal) makes them more emphatic.
 * Hand targets are in the pelvis frame (see poses.ts); face channels drive Anna's morph targets.
 */
export const VARIANTS: Record<Exclude<Mood, 'idle'>, number> = { tease: 4, cheer: 4, laugh: 3, sad: 3 };

const S = (x: number) => Math.sin(x * Math.PI * 2);
const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
type F = (typeof FACE_KEYS)[number];
type Face = Partial<Record<F, number>>;

const HIPS = { hp0: [-0.21, 0.04, 0.05], hp1: [0.21, 0.04, 0.05], hq0: [1, 0.1, 0.3], hq1: [-1, 0.1, 0.3], hl0: [-1, -0.15, -0.6], hl1: [1, -0.15, -0.6] };
const SMIRK: Face = { smile: 0.4, lidL: 0.9, lidR: 0.62, browL: 0.55, browR: -0.1, tiltL: 0.1, tiltR: -0.25, squint: 0.15 };
const ROAR = (k: number): Face => ({ open: 0.8 * k + 0.2, smile: 0.1, browL: -0.5 * k, browR: -0.5 * k, tiltL: -0.9, tiltR: -0.9, squint: 0.7 * k, lidL: 0.5, lidR: 0.5, sneer: 0.6 * k, blush: 0.5 });

export function annaMood(mood: Mood, m: number, variant: number, big: boolean, g: Pose, add: Pose, ex: Extra) {
  const A = (k: keyof typeof CH, i: number, v: number) => { add[CH[k] + i] += v; };
  const AF = (k: F, v: number) => { add[FACE_IDX[k]] += v; };
  const k = big ? 1.25 : 0.8;
  ex.stanceW = 0.27;
  if (mood === 'tease') {
    ex.look = 'camera';
    const v = variant % 4;
    if (m > 2.6) { // filler: bouncing on the line, hands on hips
      put(g, { pel: [0, 0.87, -0.02], tor: [0.1, 0, 0], head: [-0.12, 0, 0.08], ...HIPS }, { ...SMIRK }); A('pel', 1, Math.abs(S(m * 1.1)) * 0.03); return;
    }
    if (v === 0) { // checking her watch: "tick tack"
      const up = sm(0, 0.35, m);
      put(g, { pel: [0.03, 0.88, -0.02], tor: [0.12, 0, 0], head: [0.05 + 0.2 * up, 0.1, 0.14], hp1: [0.2 - 0.04 * up, 0.12 + 0.16 * up, 0.12 + 0.3 * up], hq1: [0, -1, 0.2], hl1: [0.9, -0.6, -0.3], hp0: [-0.06 + 0.02 * up, 0.15 + 0.27 * up, 0.14 + 0.24 * up], hl0: [-0.9, -0.5, -0.3], hq0: [0.3, -0.7, 0.8], pt0: up }, { lidL: 0.85, lidR: 0.85, browL: 0.7, browR: 0.1, smile: 0.05, round: 0.1, tiltL: 0.1, tiltR: -0.1 });
      if (m > 0.6) { A('hp0', 1, -Math.max(0, S(m * 1.8)) * 0.07); A('hp0', 0, Math.max(0, S(m * 1.8)) * 0.03); A('head', 1, S(m * 0.9) * 0.1); }
      if (m > 1.6) { put(g, { head: [-0.1, 0, 0.15] }, { browL: 0.9, browR: 0.5, smile: 0.2, lidL: 1, lidR: 1 }); }
    } else if (v === 1) { // arms crossed, foot tapping, head tilted
      const up = sm(0, 0.4, m);
      put(g, { pel: [0.04, 0.88, -0.02], pelR: [0, 0, 0.05], tor: [0.06, 0, 0], head: [-0.05, 0.12, 0.2 * up], hp0: [0.04 + 0.17 * up, 0.3 * up + 0.04 * (1 - up), 0.22], hp1: [-0.04 - 0.17 * up, 0.24 * up + 0.04 * (1 - up), 0.3], hq0: [0, 0.3, 1], hq1: [0, 0.3, 1], hl0: [-0.4, -1, 0.2], hl1: [0.4, -1, 0.2], fist0: 0.5 * up, fist1: 0.5 * up }, { ...SMIRK, smile: 0.3 });
      const tap = Math.max(0, S(m * 2.2)); ex.kick[1] = tap * 0.05; ex.kickLift[1] = tap * 0.04; A('pel', 0, S(m * 0.6) * 0.02);
    } else if (v === 2) { // big exaggerated yawn with a stretch
      const a = sm(0.1, 0.7, m) * (1 - sm(1.9, 2.5, m)), y = sm(0.4, 0.9, m) * (1 - sm(1.8, 2.3, m));
      put(g, { pel: [0, 0.9 + 0.03 * a, -0.02], tor: [0.1 - 0.35 * a, 0, 0], head: [-0.5 * a, 0, 0.05 * a], hp0: [-0.3 + 0.1 * a, 0.2 + 0.95 * a, 0.2 - 0.2 * a], hp1: [0.3 - 0.1 * a, 0.2 + 0.95 * a, 0.2 - 0.2 * a], hq0: [0.8, 0, 0.3], hq1: [-0.8, 0, 0.3], hl0: [-0.9, 0, -0.5], hl1: [0.9, 0, -0.5] },
        { open: 1 * y, lidL: 0.9 - 0.8 * y, lidR: 0.9 - 0.8 * y, squint: y, browL: 0.8 * y, browR: 0.8 * y, smile: 0.1 * (1 - y), sneer: 0.2 * y });
    } else { // "come on": beckoning, chin up
      const up = sm(0, 0.35, m);
      put(g, { pel: [-0.03, 0.88, -0.02], tor: [0.02, 0.12, 0], head: [-0.15 * up, -0.1, 0.1], hp0: [-0.2 * up - 0.2 * (1 - up), 0.55 * up + 0.1 * (1 - up), 0.46 * up + 0.1 * (1 - up)], hq0: [0, 1, 0.3], hl0: [-0.8, -0.7, -0.3], ...{ hp1: HIPS.hp1, hq1: HIPS.hq1, hl1: HIPS.hl1 } }, { ...SMIRK, browR: 0.2 });
      const c = 0.5 + 0.5 * S(m * 2.4 - 0.25); g[CH.fist0] = 0.15 + 0.6 * c * up; A('hp0', 1, S(m * 2.4) * 0.02);
    }
    return;
  }
  if (mood === 'cheer') {
    ex.look = 'camera';
    const v = variant % 4;
    if (v === 0) { // double fist pump with a roar to the crowd
      const jump = m > 0.18 && m < 0.7 ? Math.sin(Math.PI * (m - 0.18) / 0.52) : 0; ex.hop = jump * (big ? 0.28 : 0.1); ex.plant = jump > 0.05 ? 0 : 1;
      if (m < 0.2) put(g, { pel: [0, 0.78, -0.03], tor: [0.32, 0, 0], head: [-0.2, 0, 0], hp0: [-0.28, 0.12, 0.2], hp1: [0.28, 0.12, 0.2], hl0: [-0.7, -0.5, -0.6], hl1: [0.7, -0.5, -0.6], fist0: 1, fist1: 1 }, ROAR(0.4));
      else put(g, { pel: [0, 0.9, -0.02], tor: [-0.12, 0, 0], head: [-0.3, 0, 0], hp0: [-0.38 * k - 0.1, 0.78, 0.2], hp1: [0.38 * k + 0.1, 0.78, 0.2], hl0: [-0.8, -0.4, -0.6], hl1: [0.8, -0.4, -0.6], fist0: 1, fist1: 1, fp0: [-0.18, -0.7, -0.1], fp1: [0.18, -0.7, -0.1], fr0: [0.3, 0, 0], fr1: [0.3, 0, 0] }, ROAR(1));
      if (m > 0.2) { A('hp0', 1, S(m * 2.6) * 0.1 * k); A('hp1', 1, -S(m * 2.6) * 0.1 * k); A('pel', 1, Math.abs(S(m * 2.6)) * 0.015); }
    } else if (v === 1) { // finger wag: "no, no, no" at the shooter
      const up = sm(0, 0.3, m);
      put(g, { pel: [0.03, 0.88, -0.02], tor: [0.02, 0.1, 0], head: [-0.1, 0, 0], hp0: [-0.32 * up - 0.2 * (1 - up), 0.78 * up + 0.05 * (1 - up), 0.34], hq0: [0.4, 0, 1], hl0: [-0.9, -0.5, -0.3], pt0: 1, hp1: HIPS.hp1, hq1: HIPS.hq1, hl1: HIPS.hl1, fist1: 0.3 }, { ...SMIRK, smile: 0.65, browR: 0.3, lidR: 0.7 });
      const w = S(m * 3.2) * up; A('hq0', 0, w * 0.9); A('hp0', 0, w * 0.06); A('head', 1, w * 0.18 * k); A('head', 2, w * 0.05);
    } else if (v === 2) { // arms wide like a wall, then a chest thump
      const w = 1 - sm(1.0, 1.25, m);
      put(g, { pel: [0, 0.9, -0.02], tor: [-0.14, 0, 0], head: [-0.25, 0, 0], hp0: [-0.78 + 0.74 * (1 - w), 0.6 - 0.1 * (1 - w), 0.1 + 0.13 * (1 - w)], hp1: [0.78, 0.6, 0.1], hq0: [0.2, 0, 1], hq1: [-0.2, 0, 1], hl0: [-0.5, -0.8, -0.4], hl1: [0.5, -0.8, -0.4], fist0: 1 - w }, { ...ROAR(0.7 * k), open: 0.6, sneer: 0.3 });
      if (m > 1.2) { const t = Math.max(0, S((m - 1.2) * 2.2)); A('hp0', 2, -t * 0.07); A('tor', 0, t * 0.05); ex.hop = 0; }
      if (m < 1.0) A('pel', 1, Math.abs(S(m * 1.5)) * 0.01);
    } else { // point at the crowd, then cup a hand to her ear
      const ear = sm(0.9, 1.3, m);
      put(g, { pel: [0.02, 0.88, -0.02], tor: [0, 0.2 * (1 - ear), 0], head: [-0.15, 0.2 * (1 - ear) - 0.5 * ear, -0.2 * ear], hp0: [-0.5 * (1 - ear) - 0.0 * ear, 0.82 + 0.0 * ear, 0.46 - 0.2 * ear], hq0: [0.5, 0.3, 0.8], hl0: [-0.9, -0.2, -0.5], pt0: 1 - ear, hp1: HIPS.hp1, hq1: HIPS.hq1, hl1: HIPS.hl1 }, { ...ROAR(0.5), open: 0.5, smile: 0.7 });
      if (ear > 0.5) { put(g, { hp0: [-0.2, 0.88, 0.0], hq0: [0.7, 0, 0.6], fist0: 0.25 }, {}); }
      A('pel', 1, Math.abs(S(m * 1.6)) * 0.012);
    }
    return;
  }
  if (mood === 'laugh') {
    ex.look = 'camera';
    const v = variant % 3;
    if (v === 0) { // smirk and a slow head shake
      put(g, { pel: [0.03, 0.88, -0.02], pelR: [0, 0, 0.05], tor: [0.04, 0, 0], head: [-0.06, 0, 0.1], ...HIPS }, { ...SMIRK, smile: 0.5 });
      if (m > 0.3) { A('head', 1, S(m * 0.8) * 0.28); A('head', 2, S(m * 0.8 + 0.25) * 0.05); }
      if (m > 1.2) { AF('open', 0.2 * sm(1.2, 1.5, m) * (0.5 + 0.5 * S(m * 4))); AF('smile', 0.3); }
    } else if (v === 1) { // a real laugh: hand to the mouth, hand on the stomach
      const lau = Math.max(0, S(m * 4.8)), on = sm(0.15, 0.4, m);
      put(g, { pel: [0, 0.87, -0.03], tor: [-0.05 + 0.18 * on, 0, 0], head: [-0.25 * on, 0.1, 0.12], hp1: [0.1 * on + 0.2 * (1 - on), 0.3 + 0.5 * on, 0.3], hq1: [-0.5, 0.2, -0.8], hl1: [0.9, -0.5, -0.3], hp0: [-0.1 * on - 0.2 * (1 - on), 0.16, 0.26], hq0: [0.2, 0.3, -1], hl0: [-0.9, -0.2, -0.5] }, { smile: 1, open: 0.5, squint: 0.95, lidL: 0.3, lidR: 0.3, browL: 0.7, browR: 0.7, blush: 0.9 });
      A('pel', 1, lau * 0.012); A('tor', 0, lau * 0.05); A('head', 0, -lau * 0.05); AF('open', 0.3 * lau);
    } else { // slow sarcastic clap
      const cl = Math.max(0, S(m * 1.5 - 0.05));
      put(g, { pel: [0, 0.89, -0.02], tor: [0.02, 0, 0], head: [-0.15, 0.05, 0.1], hp0: [-0.16 + 0.14 * cl, 0.4, 0.34], hp1: [0.16 - 0.14 * cl, 0.4, 0.34], hq0: [1, 0, 0.1], hq1: [-1, 0, 0.1], hl0: [-1, -0.6, -0.3], hl1: [1, -0.6, -0.3] }, { ...SMIRK, smile: 0.35, browR: 0.5, lidL: 0.75, lidR: 0.7 });
      A('head', 0, cl * 0.04);
    }
    return;
  }
  if (mood === 'sad') {
    const v = variant % 3, net = m > 0.45 && m < 1.5;
    ex.look = net ? 'net' : 'down';
    const sad: Face = { lidL: 0.75, lidR: 0.75, browL: 0.55, browR: 0.55, tiltL: 0.95, tiltR: 0.95, smile: -0.6, open: 0.1 };
    const shout = sm(0.5, 0.65, m) * (1 - sm(0.95, 1.1, m));
    if (v === 2 || big) { // a corner goal: she drops to her knees, slaps the floor, shouts, then gets up
      const d = sm(0.12, 0.5, m) * (1 - sm(1.2, 1.5, m)), kn = d > 0.02;
      ex.plant = m < 0.1 || m > 1.5 ? 1 : 0; ex.stanceW = 0.3;
      put(g, { pel: [0, 0.88 - 0.37 * d, -0.04 * d], tor: [0.1 + 0.45 * d, 0, 0], head: [0.1 + 0.3 * d, 0, 0], hp0: [-0.19 * (1 - d) - 0.26 * d, 0.85 * (1 - d) - 0.45 * d, 0.03 + 0.3 * d], hp1: [0.19 + 0.12 * Math.sin(Math.PI * d), 0.85 * (1 - d) + 0.1 * d, 0.03 + 0.34 * Math.sin(Math.PI * d)], hq0: [0, 1, 0.2], hq1: [-1, 0, 0.2], hl0: [-1, -0.2, -0.6], hl1: [0.8, -0.2, -0.8],
        fp0: [-0.14, -0.795 + 0.355 * d, 0.07 - 0.47 * d], fp1: [0.14 * d + 0.27 * (1 - d), -0.795 + 0.355 * d, 0.07 - 0.47 * d], fr0: [0, -0.14 + 3.28 * d, Math.PI * d], fr1: [0, 0.14 - 3.28 * d, -Math.PI * d] },
        { ...sad, open: 0.1 + 0.8 * shout, browL: 0.5 - 0.9 * shout, browR: 0.5 - 0.9 * shout, tiltL: 0.9 - 1.8 * shout, tiltR: 0.9 - 1.8 * shout, sneer: 0.5 * shout });
      if (kn && m > 0.5) A('hp0', 1, -Math.max(0, S((m - 0.5) * 1.4)) * 0.06);
    } else if (v === 0) { // hands on head, turns to look at the net, shakes her head
      put(g, { pel: [0, 0.87, -0.02], tor: [0.1, 0.2 * sm(0.4, 0.75, m), 0], head: [0.05, 0, 0], yaw: 1.2 * sm(0.4, 0.8, m), hp0: [-0.19, 0.84, 0.03], hp1: [0.19, 0.84, 0.03], hq0: [1, 0, 0.2], hq1: [-1, 0, 0.2], hl0: [-0.7, -0.2, -0.8], hl1: [0.7, -0.2, -0.8] }, { ...sad, open: 0.1 + 0.7 * shout, browL: 0.55 - 1.0 * shout, browR: 0.55 - 1.0 * shout, tiltL: 0.95 - 1.9 * shout, tiltR: 0.95 - 1.9 * shout, sneer: 0.5 * shout });
      ex.plant = m < 0.55 || m > 0.8 ? 1 : 0;
      if (m > 0.55) A('head', 1, S(m * 1.8) * 0.25);
    } else { // hands on hips, head down, kicks the floor, sighs
      put(g, { pel: [0.03, 0.87, -0.03], tor: [0.25, 0, 0], head: [0.3, 0, 0.05], ...HIPS }, sad);
      const kk = Math.sin(Math.PI * sm(0.55, 1.0, m)); ex.kick[1] = kk * 0.3; ex.kickLift[1] = kk * 0.12; A('tor', 0, kk * 0.1); A('head', 1, S(m * 1.2) * 0.12);
      if (m > 1.2) AF('open', 0.2 * Math.sin(Math.PI * sm(1.2, 1.7, m)));
    }
  }
}
