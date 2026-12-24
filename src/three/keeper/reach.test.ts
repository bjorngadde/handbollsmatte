// Headless save-rate sweep: real brain + skeleton + capsule contact. Run: npm run-free: see bottom of file header.
//   npx esbuild src/three/keeper/reach.test.ts --bundle --platform=node --format=esm --outfile=$TMP/reach.mjs && node $TMP/reach.mjs
import * as THREE from 'three';
declare const process: { env: Record<string, string | undefined> };
import { buildSkeleton } from './skeleton';
import { KeeperBrain } from './brain';
import { setProfile } from './skeleton';
import { BALL_R, BALL_READY, GOAL_H, GOAL_HALF, GRAVITY, KEEPER_HOME } from '../constants';
import type { Level } from '../../questions';
import type { KeeperFrame, ShotPrediction } from '../types';

function predict(pos: THREE.Vector3, vel: THREE.Vector3): ShotPrediction {
  const p = pos.clone(), v = vel.clone(), path: THREE.Vector3[] = [], dt = 1 / 60; let b = 0;
  for (let i = 0; i < 240; i++) { path.push(p.clone()); v.y -= GRAVITY * dt; p.addScaledVector(v, dt); if (p.y < BALL_R) { p.y = BALL_R; v.y *= -0.6; b++; } if (p.z < -0.2 || b > 2) break; }
  const at0 = path.find((q) => q.z <= 0) ?? path[path.length - 1];
  return { cross: at0.clone(), t: 0, onTarget: Math.abs(at0.x) < GOAL_HALF && at0.y > 0 && at0.y < GOAL_H, speed: vel.length(), path };
}
const ANNA = { hipX: 0.1029, hipY: -0.0143, thigh: 0.44, shin: 0.4537, ankle: 0.0757, spine: 0.0769, chest: 0.1635, neck: 0.3342, head: 0.125, shX: 0.175, shY: 0.2382, upper: 0.273, fore: 0.246, hand: 0.12 };
const RAD = [0.11, 0.155, 0.0525, 0.044, 0.063, 0.0525, 0.044, 0.063, 0.089, 0.061, 0.061, 0.089, 0.061, 0.061];
if (process.env.ANNA) setProfile(ANNA);
function trial(level: Level, x: number, y: number, speed: number, seed: number) {
  const b = new KeeperBrain(buildSkeleton(), seed);
  if (process.env.ANNA) b.caps.forEach((c, i) => { c.r = RAD[i]; });
  const pos = BALL_READY.clone(), vel = new THREE.Vector3();
  const dx = x - pos.x, dz = -pos.z, t = Math.hypot(dx, dz) / speed;
  vel.set(dx / t, (y - pos.y + 0.5 * GRAVITY * t * t) / t, dz / t);
  const f: KeeperFrame = { level, goals: 0, mood: 'idle', ball: null, aim: null, time: 0 };
  for (let i = 0; i < 60; i++) { b.update(1 / 60, f); b.updateColliders(1 / 60); } // settle
  // AIM=<s>: the player lines up for that long first (aiming at the target, so the keeper can read it)
  const aimS = Number(process.env.AIM ?? 0);
  if (aimS > 0) {
    // like a finger: the aim starts low in front of the goal and travels to the target over the first 0.4 s
    f.ball = { phase: 'drag', pos: pos.clone(), vel: new THREE.Vector3() }; f.aim = new THREE.Vector3();
    for (let i = 0; i < aimS * 60; i++) {
      const k = Math.min(1, i / 60 / 0.4); f.aim.set(x * k, 0.1 + (y - 0.1) * k, 0);
      b.update(1 / 60, f); b.updateColliders(1 / 60);
    }
    f.aim = null;
  }
  f.ball = { phase: 'flying', pos, vel };
  b.shot(predict(pos, vel));
  const cp = new THREE.Vector3(), ab = new THREE.Vector3(), ap = new THREE.Vector3(), cl = new THREE.Vector3();
  const dt = 1 / 240;
  for (let i = 0; i < 240 * 1.2; i++) {
    if (i % 4 === 0) { b.update(1 / 60, f); b.updateColliders(1 / 60); }
    vel.y -= GRAVITY * dt; pos.addScaledVector(vel, dt);
    if (pos.y < BALL_R && vel.y < 0) { pos.y = BALL_R; vel.y *= -0.6; }
    for (const c of b.caps) {
      ab.subVectors(c.b, c.a); const l2 = ab.lengthSq(); ap.subVectors(pos, c.a);
      cl.copy(c.a).addScaledVector(ab, l2 > 1e-9 ? THREE.MathUtils.clamp(ap.dot(ab) / l2, 0, 1) : 0);
      if (pos.distanceTo(cl) < c.r + BALL_R) { if (process.env.WHO) console.log(level, x.toFixed(1), y.toFixed(1), c.part, (i / 240).toFixed(2), b.plan?.type, pos.toArray().map((n) => n.toFixed(2)).join(','), 'root', b.x.toFixed(2)); return true; }
    }
    if (pos.z < -0.1) return false;
  }
  return false;
}
const rng = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
for (const level of ['latt', 'medel', 'svar'] as Level[]) {
  const st = { n: 0, s: 0, cn: 0, cs: 0, nn: 0, ns: 0 }; const N = Number(process.env.N ?? 250);
  for (let i = 0; i < N; i++) {
    const x = (rng() * 2 - 1) * (GOAL_HALF - 0.05), y = 0.1 + rng() * (GOAL_H - 0.2);
    const ok = trial(level, x, y, 12, i + 1); st.n++; if (ok) st.s++;
    if (GOAL_HALF - Math.abs(x) < 0.4) { st.cn++; if (ok) st.cs++; }
    if (Math.abs(x) < 0.5) { st.nn++; if (ok) st.ns++; }
  }
  const pc = (a: number, b: number) => ((a / Math.max(1, b)) * 100).toFixed(0) + '%';
  console.log(level, 'all', pc(st.s, st.n), 'corners', pc(st.cs, st.cn), 'near-body(|x|<.5)', pc(st.ns, st.nn), `(n=${st.n}, corner n=${st.cn}, near n=${st.nn})`);
}
void KEEPER_HOME;
if (process.env.DBG) {
  for (const [x, y] of [[1.4, 1.8], [1.4, 0.3], [-1.4, 1.0], [1.0, 1.0], [0, 1.0]]) {
    const b = new KeeperBrain(buildSkeleton(), 3);
    const pos = BALL_READY.clone(), vel = new THREE.Vector3(); const t = Math.hypot(x, 7.35) / 12;
    vel.set(x / t, (y - pos.y + 0.5 * GRAVITY * t * t) / t, -7.35 / t);
    const f: KeeperFrame = { level: 'svar', goals: 0, mood: 'idle', ball: null, aim: null, time: 0 };
    for (let i = 0; i < 60; i++) b.update(1 / 60, f);
    b.shot(predict(pos, vel));
    for (let i = 0; i < 70; i++) b.update(1 / 60, f);
    console.log(x, y, b.plan && { type: b.plan.type, vx: b.plan.vx.toFixed(2), vy: b.plan.vy.toFixed(2), P: b.plan.P.toArray().map((n) => n.toFixed(2)), tC: b.plan.tC.toFixed(2) }, 'x=', b.x.toFixed(2));
  }
}
if (process.env.GRID) {
  for (const y of [1.8, 1.2, 0.6, 0.15]) console.log('y', y, [-1.4, -1.0, -0.6, -0.2, 0.2, 0.6, 1.0, 1.4].map((x) => [0, 1, 2].map((k) => (trial(process.env.GRID as Level, x, y, 12, 40 + k) ? 1 : 0)).join('')).join(' '));
}
