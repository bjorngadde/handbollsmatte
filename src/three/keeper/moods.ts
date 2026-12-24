import type { Mood } from '../types';
import { CH, FACE_IDX, type Pose } from './poses';
import { FACE_KEYS } from '../character/face';

/** Things a mood script drives besides the pose channels. */
export interface Extra {
  plant: number; // 1 feet planted (stance logic), 0 free (hops, turns)
  hop: number; // root height (m)
  stanceW: number; // half stance width
  kick: [number, number]; // world-space foot offset forwards (m) per foot, for floor kicks
  kickLift: [number, number];
  look: 'ball' | 'camera' | 'net' | 'down'; // where the eyes go
}
export const newExtra = (): Extra => ({ plant: 1, hop: 0, stanceW: 0.26, kick: [0, 0], kickLift: [0, 0], look: 'ball' });
export function resetExtra(e: Extra) { e.plant = 1; e.hop = 0; e.stanceW = 0.26; e.kick[0] = e.kick[1] = e.kickLift[0] = e.kickLift[1] = 0; e.look = 'ball'; }

type Patch = Partial<Record<keyof typeof CH, number | number[]>>;
type Face = Partial<Record<(typeof FACE_KEYS)[number], number>>;
export function put(g: Pose, patch: Patch, face: Face = {}) {
  for (const k in patch) { const v = patch[k as keyof Patch]!; const o = CH[k as keyof typeof CH]; if (Array.isArray(v)) for (let i = 0; i < v.length; i++) g[o + i] = v[i]; else g[o] = v; }
  for (const k in face) g[FACE_IDX[k as keyof typeof FACE_IDX]] = face[k as keyof Face]!;
}
const S = (x: number) => Math.sin(x * Math.PI * 2);
const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const HAPPY: Face = { lidL: 0.3, lidR: 0.3, squint: 0.9, browL: 0.7, browR: 0.7, tiltL: 0.1, tiltR: 0.1, smile: 1, open: 0.8, blush: 0.9 };

/** Write the goal pose + additive layer for a mood at mood-time m (seconds). Returns true when it owns the whole body. */
export function moodPose(mood: Mood, m: number, g: Pose, add: Pose, ex: Extra) {
  const A = (k: keyof typeof CH, i: number, v: number) => { add[CH[k] + i] += v; };
  const AF = (k: (typeof FACE_KEYS)[number], v: number) => { add[FACE_IDX[k]] += v; };
  if (mood === 'laugh') {
    ex.look = 'camera';
    const lau = S(m * 5.2);
    if (m < 0.3) { // wind-up: lean back, deep breath
      put(g, { pel: [0, 0.86, -0.03], tor: [-0.28, 0, 0], head: [-0.5, 0, 0], hp0: [-0.3, 0.2, 0.15], hp1: [0.3, 0.2, 0.15], hl0: [-0.5, -0.4, -0.4], hl1: [0.5, -0.4, -0.4] }, { lidL: 1, lidR: 1, browL: 0.8, browR: 0.8, tiltL: 0.3, tiltR: 0.3, open: 0.4, smile: 0.8 });
    } else if (m < 1.1) { // point at the player, other hand on the belly
      put(g, { pel: [0, 0.88, -0.02], pelR: [0, 0, 0.05], tor: [-0.12, 0.25, 0], head: [-0.38, -0.15, 0.1], hp1: [0.3, 0.64, 0.64], hq1: [-1, 0.2, 0.1], hl1: [0.5, -0.6, -0.2], hp0: [-0.12, 0.26, 0.27], hq0: [0.2, 0, 1], hl0: [-0.9, -0.3, -0.5] }, HAPPY);
      A('hp1', 1, S(m * 3.5) * 0.02);
    } else if (m < 1.95) { // doubled over: slap the knee
      put(g, { pel: [0, 0.82, -0.08], pelR: [0.25, 0, 0], tor: [0.55, 0, 0], head: [-0.5, 0, 0], hp1: [0.17, -0.34, 0.2], hq1: [0, 1, 0.1], hl1: [0.8, -0.2, -0.4], hp0: [-0.1, 0.12, 0.34], hq0: [0, 0.3, 1], hl0: [-0.9, -0.2, -0.5] }, HAPPY);
      A('hp1', 1, Math.max(0, S(m * 3)) * 0.1 - 0.02);
    } else { // keeps giggling, hand on belly, shoulders bouncing
      put(g, { pel: [0, 0.86, -0.04], pelR: [0.1, 0, 0], tor: [0.3, 0, 0], head: [-0.4, 0, 0.12], hp1: [0.12, 0.2, 0.3], hq1: [0, 0.3, 1], hl1: [0.8, -0.3, -0.5], hp0: [-0.12, 0.2, 0.3], hq0: [0, 0.3, 1], hl0: [-0.8, -0.3, -0.5] }, HAPPY);
    }
    // the ha-ha-ha: jaw, shoulders and belly all bounce at ~5 Hz
    A('pel', 1, lau * 0.012); A('tor', 0, lau * 0.05); A('head', 0, -lau * 0.07); A('pel', 0, S(m * 2.1) * 0.015);
    AF('open', 0.3 * (0.5 + 0.5 * lau)); AF('lidL', 0.04 * lau); AF('lidR', 0.04 * lau);
    ex.stanceW = 0.3;
  } else if (mood === 'cheer') {
    ex.look = 'camera';
    const roar = { lidL: 0.45, lidR: 0.45, squint: 0.7, browL: 0.3, browR: 0.3, tiltL: -0.7, tiltR: -0.7, open: 1, smile: 0.2, blush: 0.7 };
    if (m < 0.24) { // coil
      put(g, { pel: [0, 0.68, -0.03], tor: [0.45, 0, 0], head: [-0.35, 0, 0], hp0: [-0.3, 0.1, 0.2], hp1: [0.3, 0.1, 0.2], hl0: [-0.6, -0.4, -0.6], hl1: [0.6, -0.4, -0.6], fist0: 0.9, fist1: 0.9 }, { ...roar, open: 0.3, tiltL: -0.9, tiltR: -0.9, smile: 0.5 });
      ex.stanceW = 0.3;
    } else if (m < 0.8) { // jump with both fists up, roar
      const u = (m - 0.24) / 0.52; ex.hop = 0.5 * 4 * u * (1 - u); ex.plant = m < 0.28 || m > 0.78 ? 1 : 0;
      put(g, { pel: [0, 0.94, 0], tor: [-0.15, 0, 0], head: [-0.45, 0, 0], hp0: [-0.45, 1.0, 0.1], hp1: [0.45, 1.0, 0.1], hl0: [-0.5, -0.3, -0.8], hl1: [0.5, -0.3, -0.8], hq0: [0.3, 0, 1], hq1: [-0.3, 0, 1], fist0: 1, fist1: 1, fp0: [-0.2, -0.62, -0.28], fp1: [0.2, -0.62, -0.28], fr0: [0.5, 0, 0], fr1: [0.5, 0, 0] }, roar);
    } else if (m < 1.25) { // land into a chest bump
      put(g, { pel: [0, 0.8, -0.03], tor: [0.15, 0, 0], head: [-0.25, 0, 0], hp0: [-0.13, 0.5, 0.3], hp1: [0.13, 0.5, 0.3], hl0: [-0.9, 0, -0.2], hl1: [0.9, 0, -0.2], fist0: 1, fist1: 1 }, roar);
      A('hp0', 0, Math.max(0, S((m - 0.8) * 2.2)) * 0.15); A('hp1', 0, -Math.max(0, S((m - 0.8) * 2.2)) * 0.15);
      ex.stanceW = 0.32;
    } else if (m < 1.9) { // fist pump
      put(g, { pel: [0.02, 0.84, -0.03], pelR: [0, 0, 0.06], tor: [0.05, 0.15, 0], head: [-0.3, 0, 0], hp1: [0.34, 0.95, 0.3], hl1: [0.7, -0.4, -0.5], hq1: [-0.5, 0, 1], fist1: 1, hp0: [-0.3, 0.1, 0.22], hl0: [-0.6, -0.4, -0.6], fist0: 1 }, { ...roar, open: 0.9 });
      A('hp1', 1, S(m * 2.8) * 0.13); A('pel', 1, Math.abs(S(m * 2.8)) * 0.03); ex.stanceW = 0.32;
    } else { // arms wide: soaking it in
      put(g, { pel: [0, 0.86, -0.03], tor: [-0.18, 0, 0], head: [-0.3, 0, 0], hp0: [-0.72, 0.6, 0.12], hp1: [0.72, 0.6, 0.12], hl0: [-0.5, -0.8, -0.4], hl1: [0.5, -0.8, -0.4], hq0: [0.2, 0, 1], hq1: [-0.2, 0, 1] }, { ...HAPPY, open: 0.6, lidL: 0.55, lidR: 0.55 });
      A('pel', 1, Math.abs(S(m * 2)) * 0.02); ex.stanceW = 0.32;
    }
  } else if (mood === 'sad') {
    ex.look = m > 0.4 && m < 1.7 ? 'net' : 'down';
    const sad = { lidL: 0.7, lidR: 0.7, browL: 0.5, browR: 0.5, tiltL: 0.95, tiltR: 0.95, smile: -0.85, open: 0.1, squint: 0 };
    if (m < 0.35) { // hands on head
      put(g, { pel: [0, 0.86, -0.02], tor: [0.1, 0, 0], head: [-0.05, 0, 0], hp0: [-0.19, 0.84, 0.03], hp1: [0.19, 0.84, 0.03], hq0: [1, 0, 0.2], hq1: [-1, 0, 0.2], hl0: [-0.7, -0.2, -0.8], hl1: [0.7, -0.2, -0.8] }, { ...sad, lidL: 1.05, lidR: 1.05, open: 0.45, round: 0.6, smile: 0 });
    } else if (m < 1.05) { // turns to look at the net, shaking his head
      put(g, { pel: [0, 0.85, -0.02], tor: [0.15, 0, 0], head: [0.08, 0, 0], yaw: 2.5, hp0: [-0.19, 0.84, 0.03], hp1: [0.19, 0.84, 0.03], hq0: [1, 0, 0.2], hq1: [-1, 0, 0.2], hl0: [-0.7, -0.2, -0.8], hl1: [0.7, -0.2, -0.8] }, sad);
      A('head', 1, S(m * 2.2) * 0.28);
      ex.plant = m < 0.5 ? 0 : 1;
    } else if (m < 1.65) { // kicks the floor
      put(g, { pel: [0, 0.86, -0.02], tor: [0.2, 0, 0], head: [0.2, 0, 0], yaw: 2.5, hp0: [-0.3, 0.2, 0.15], hp1: [0.3, 0.2, 0.15], hl0: [-0.7, -0.4, -0.6], hl1: [0.7, -0.4, -0.6], fist0: 0.6, fist1: 0.6 }, { ...sad, lidL: 0.6, lidR: 0.6, tiltL: 0.6, tiltR: 0.6 });
      const k = Math.sin(Math.PI * sm(1.1, 1.5, m)) ; ex.kick[1] = k * 0.34; ex.kickLift[1] = k * 0.16;
      A('pel', 2, -k * 0.04); A('tor', 0, k * 0.12);
    } else { // slumps, sighs, turns back
      put(g, { pel: [0, 0.83, -0.03], tor: [0.38, 0, 0], head: [0.25, 0, 0], yaw: 0, hp0: [-0.26, 0.05, 0.1], hp1: [0.26, 0.05, 0.1], hl0: [-0.7, -0.4, -0.6], hl1: [0.7, -0.4, -0.6] }, { ...sad, lidL: 0.5, lidR: 0.5 });
      A('tor', 0, S(m * 0.5) * 0.05);
    }
  } else if (mood === 'tease') {
    ex.look = 'camera';
    const wig = S(m * 3.1);
    const grin = { lidL: 1.1, lidR: 0.95, squint: 0, browL: 0.9, browR: 0.1, tiltL: 0.1, tiltR: -0.2, smile: 0.9, open: 0.2, tongue: 1, blush: 0.8 };
    if (m < 0.2) { put(g, { pel: [0, 0.74, -0.03], tor: [0.3, 0, 0], head: [-0.2, 0, 0], hp0: [-0.35, 0.3, 0.25], hp1: [0.35, 0.3, 0.25], hl0: [-0.6, -0.4, -0.5], hl1: [0.6, -0.4, -0.5] }, { ...grin, tongue: 0, open: 0 }); }
    else if (m < 0.75) { // hop-turn 180
      const u = (m - 0.2) / 0.55; ex.hop = 0.32 * 4 * u * (1 - u); ex.plant = 0;
      put(g, { pel: [0, 0.9, 0], tor: [0.1, 0, 0], head: [-0.2, 0, 0], yaw: Math.PI, hp0: [-0.45, 0.6, 0.15], hp1: [0.45, 0.6, 0.15], hl0: [-0.6, -0.4, -0.5], hl1: [0.6, -0.4, -0.5], fp0: [-0.2, -0.72, -0.1], fp1: [0.2, -0.72, -0.1], fr0: [0.3, 0, 0], fr1: [0.3, 0, 0] }, { ...grin, tongue: 0, open: 0.5, lidL: 0.9, lidR: 0.9 });
    } else { // bent over, hands on knees, wiggling the bum, looking back through the legs
      ex.stanceW = 0.34 + 0.06 * sm(0.75, 1.1, m);
      const b = sm(0.75, 1.15, m);
      put(g, { pel: [0, 0.8 - 0.06 * b, -0.2 * b], pelR: [0.35 * b, 0, 0], tor: [0.65 * b, 1.0 * b, 0], head: [0.2 - 0.25 * b, 1.95 * b, 0.2 * b], yaw: Math.PI,
        hp0: [-0.3, -0.18 - 0.32 * b + 0.34 * (1 - b), 0.2 + 0.08 * b], hp1: [0.3, -0.18 - 0.32 * b + 0.34 * (1 - b), 0.2 + 0.08 * b], hq0: [1, 0, 0], hq1: [-1, 0, 0], hl0: [-1, -0.2, -0.6], hl1: [1, -0.2, -0.6] }, grin);
      A('pel', 0, wig * 0.075); A('pelR', 1, wig * 0.28); A('pelR', 2, -wig * 0.17); A('pel', 1, Math.abs(S(m * 3.1)) * 0.012);
      A('tor', 1, -wig * 0.12);
      AF('browL', 0.25 * S(m * 1.3)); AF('tongue', 0.12 * S(m * 2.2));
    }
  }
}
