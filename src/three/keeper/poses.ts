import { FACE_KEYS } from '../character/face';

/*
 * A pose is a flat number[] of "channels". Hand/foot targets are in the pelvis frame (so they follow rolls and bends of the body); root = floor point under the pelvis,
 * facing +z. Hands/feet are IK targets (so a skinned glTF can replace the meshes later: only joint rotations come out).
 */
export const CH = {
  pel: 0, pelR: 3, tor: 6, head: 9, yaw: 12,
  hp0: 13, hp1: 16, hq0: 19, hq1: 22, hl0: 25, hl1: 28, // hand pos, palm normal, elbow pole
  fp0: 31, fp1: 34, fr0: 37, fr1: 40, kp0: 43, kp1: 46, // ankle pos, foot rot (pitch,yaw,roll), knee pole
  fol: 49, fist0: 50, fist1: 51, pt0: 52, pt1: 53, face: 54,
} as const;
export const N_CH = CH.face + FACE_KEYS.length;
export type Pose = number[];
type Patch = Partial<Record<keyof typeof CH, number | number[]>>;

export const FACE_IDX = Object.fromEntries(FACE_KEYS.map((k, i) => [k, CH.face + i])) as Record<(typeof FACE_KEYS)[number], number>;

export function mk(base: Pose, patch: Patch, face: Partial<Record<(typeof FACE_KEYS)[number], number>> = {}): Pose {
  const p = base.slice();
  for (const k in patch) { const v = patch[k as keyof Patch]!; const o = CH[k as keyof typeof CH]; if (Array.isArray(v)) v.forEach((x, i) => { p[o + i] = x; }); else p[o] = v; }
  for (const k in face) p[FACE_IDX[k as keyof typeof FACE_IDX]] = face[k as keyof typeof face]!;
  return p;
}

const V = (x: number, y: number, z: number) => [x, y, z];
const FACE0 = (): number[] => FACE_KEYS.map((k) => ({ lidL: 0.88, lidR: 0.88, squint: 0, browL: 0, browR: 0, tiltL: -0.25, tiltR: -0.25, open: 0, smile: 0.45, round: 0, tongue: 0, blush: 0.1, sneer: 0 } as Record<string, number>)[k]);

/** Handball keeper's set position: knees bent, feet shoulder width, arms up and out, palms forward. */
export const READY: Pose = (() => {
  const p = new Array(N_CH).fill(0);
  return mk(p, {
    pel: V(0, 0.885, -0.02), pelR: V(0.05, 0, 0), tor: V(0.2, 0, 0), head: V(-0.2, 0, 0), yaw: 0,
    hp0: V(-0.5, 0.84, 0.28), hp1: V(0.5, 0.84, 0.28), hq0: V(0.15, 0.1, 1), hq1: V(-0.15, 0.1, 1), hl0: V(-0.6, -0.5, -0.3), hl1: V(0.6, -0.5, -0.3),
    fp0: V(-0.27, -0.795, 0.07), fp1: V(0.27, -0.795, 0.07), fr0: V(0, -0.14, 0), fr1: V(0, 0.14, 0), kp0: V(-0.1, 0, 1), kp1: V(0.1, 0, 1),
    fol: 0.7,
  }, Object.fromEntries(FACE_KEYS.map((k, i) => [k, FACE0()[i]])));
})();

/** Mirror a pose left<->right (x -> -x, sides swapped). */
export function mirror(p: Pose): Pose {
  const o = p.slice();
  const neg = (i: number) => { o[i] = -p[i]; };
  neg(CH.pel); neg(CH.pelR + 1); neg(CH.pelR + 2); neg(CH.tor + 1); neg(CH.tor + 2); neg(CH.head + 1); neg(CH.head + 2); neg(CH.yaw);
  for (const k of ['hp', 'hq', 'hl', 'fp', 'kp'] as const) for (let j = 0; j < 3; j++) {
    const a = CH[`${k}0` as const] + j, b = CH[`${k}1` as const] + j;
    o[a] = j === 0 ? -p[b] : p[b]; o[b] = j === 0 ? -p[a] : p[a];
  }
  for (let j = 0; j < 3; j++) {
    const a = CH.fr0 + j, b = CH.fr1 + j; const sg = j === 0 ? 1 : -1;
    o[a] = sg * p[b]; o[b] = sg * p[a];
  }
  o[CH.fist0] = p[CH.fist1]; o[CH.fist1] = p[CH.fist0]; o[CH.pt0] = p[CH.pt1]; o[CH.pt1] = p[CH.pt0];
  const sw = (a: keyof typeof FACE_IDX, b: keyof typeof FACE_IDX) => { o[FACE_IDX[a]] = p[FACE_IDX[b]]; o[FACE_IDX[b]] = p[FACE_IDX[a]]; };
  sw('lidL', 'lidR'); sw('browL', 'browR'); sw('tiltL', 'tiltR');
  return o;
}

/** [omega, zeta] per channel group: stiffness and damping ratio (<1 gives follow-through overshoot). */
export const SPRING: [number, number][] = (() => {
  const s: [number, number][] = new Array(N_CH).fill([16, 0.85]);
  const set = (o: number, n: number, w: number, z: number) => { for (let i = 0; i < n; i++) s[o + i] = [w, z]; };
  set(CH.pel, 3, 17, 0.8); set(CH.pelR, 3, 15, 0.75); set(CH.tor, 3, 13, 0.7); set(CH.head, 3, 16, 0.65); set(CH.yaw, 1, 12, 0.9);
  for (const k of ['hp0', 'hp1'] as const) set(CH[k], 3, 22, 0.62);
  for (const k of ['hq0', 'hq1', 'hl0', 'hl1'] as const) set(CH[k], 3, 14, 0.9);
  for (const k of ['fp0', 'fp1'] as const) set(CH[k], 3, 24, 0.9);
  for (const k of ['fr0', 'fr1', 'kp0', 'kp1'] as const) set(CH[k], 3, 20, 0.9);
  set(CH.fol, 1, 8, 1); set(CH.fist0, 4, 28, 0.7);
  set(CH.face, FACE_KEYS.length, 30, 0.6);
  return s;
})();
