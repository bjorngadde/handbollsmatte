// The court without React, renderer, camera or sound: real bodies, real shot step, a fixed frame time.
import * as THREE from 'three';
import type { Level } from '../../src/questions';
import { KEEPERS } from '../../src/keepers';
import { loadCharacter } from '../../src/three/character/load';
import { CharacterRig } from '../../src/three/character/rig';
import { ClipLayer, clipLibrary } from '../../src/three/character/clips';
import { HandGrip } from '../../src/three/character/handgrip';
import { CharacterPhysics } from '../../src/three/physics/characterPhysics';
import { buildSkeleton, setProfile } from '../../src/three/keeper/skeleton';
import { KeeperBrain } from '../../src/three/keeper/brain';
import { KeeperClips } from '../../src/three/keeper/clipdir';
import { KeeperLimits } from '../../src/three/keeper/limits';
import { ANNA_SCALE, annaDims, loadAnna } from '../../src/three/keeper/anna';
import { createKeeperHandle } from '../../src/three/keeper/body';
import { createShooterBody, createShooterHandle } from '../../src/three/shooter/body';
import { ShooterClips } from '../../src/three/shooter/clipdir';
import { HOME_KIT } from '../../src/three/shooter/Shooter';
import mojaUrl from '../../src/assets/keeper/maja.glb?url';
import { createGameState, placeBall, type GameState } from '../../src/three/game/state';
import { fireShot, stepKeeperAndBall, stepThrow, type ShotHooks } from '../../src/three/game/step';
import { presentResult } from '../../src/three/game/results';
import { updateMood } from '../../src/three/game/moods';
import type { ShotResult } from '../../src/three/types';

export async function createWorld() {
  // kit.ts paints shirt numbers on a canvas
  const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => ({ width: 0 })), set: (t, k: string, v) => ((t[k] = v), true) });
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };

  const [anna, maja, lib] = await Promise.all([loadAnna(), loadCharacter(mojaUrl), clipLibrary()]);
  if (!lib) throw new Error('clips.glb failed to load');
  const scene = new THREE.Scene();

  setProfile(annaDims(anna.scene));
  const sk = buildSkeleton(), brain = { current: new KeeperBrain(sk, 7, 'anna') };
  const rig = new CharacterRig(anna.scene, sk, KEEPERS[0].kit, ANNA_SCALE);
  const layer = new ClipLayer(rig, lib);
  const keeper = createKeeperHandle({
    sk, mode: 'anna', rig, layer, dir: new KeeperClips(layer, brain.current), limits: new KeeperLimits(rig), phys: new CharacterPhysics(rig), grip: new HandGrip(rig),
    brain, vis: { current: null }, gather: { on: false, t: 0, one: -1, off: new THREE.Vector3() }, ballVel: new THREE.Vector3(),
  });

  const body = createShooterBody(maja.scene, HOME_KIT);
  const shooter = createShooterHandle({
    body, dir: new ShooterClips(new ClipLayer(body.rig, lib)), brain: { current: body.brain }, ballFrame: { current: null }, ballValid: { current: false },
  });
  scene.add(sk.root, rig.group, body.sk.root, body.rig.group);
  return { scene, keeper, keeperRig: rig, shooter, shooterRig: body.rig };
}
export type World = Awaited<ReturnType<typeof createWorld>>;

export interface Shot { after?: number /* s to keep running after the result */;  aim: THREE.Vector3; speed: number; level: Level; fps: number; seed: number; drag?: number /* s of wind-up before the flick */ }
export type Stage = 'idle' | 'ready' | 'drag' | 'flight';
export interface Frame { g: GameState; dt: number; stage: Stage; released: boolean; releasePos: THREE.Vector3 | null; contacts: number; result: ShotResult | null }

const IDLE = 0.4, READY = 1.8, DRAG = 0.5, AFTER = 0.8;

/** One shot as the player would take it: ball armed, a drag (wind-up), a flick. `each` runs after every frame's pose is final. */
export function playShot(w: World, s: Shot, each: (f: Frame) => void) {
  w.keeper.reset(s.seed); w.shooter.reset();
  const g = createGameState(0, 0), dt = 1 / s.fps, P = { level: s.level, goals: 0 };
  const moodIn = { ...P, armed: true, thinking: false, taunt: 0, activity: 0, paused: false, onResult: () => {} };
  const setMood = (m: GameState['mood'], secs: number) => { g.mood = m; g.moodT = secs; };
  const cast = { keeper: w.keeper, shooter: w.shooter };
  let releasePos: THREE.Vector3 | null = null, released = false, result: ShotResult | null = null;
  const hooks: ShotHooks = {
    finish: (r) => { if (g.pending) return; result = r; presentResult(g, r, { ...cast, arena: null, confetti: null, setMood }); },
    released: () => { released = true; releasePos = g.sim.pos.clone(); },
  };
  const step = (stage: Stage) => {
    g.time += dt;
    g.scale += ((g.time < g.slowUntil ? 0.28 : 1) - g.scale) * Math.min(1, dt * (g.time < g.slowUntil ? 30 : 8));
    const sdt = dt * g.scale;
    if (g.phase === 'drag' && !g.throwing) g.dragT += dt;
    updateMood(g, moodIn as never, dt, { start: setMood, end: () => {}, laugh: () => {}, tease: () => {} });
    released = false;
    stepThrow(g, sdt, cast, hooks);
    stepKeeperAndBall(g, sdt, P, cast, hooks);
    w.scene.updateMatrixWorld(); // what the renderer does in the game
    each({ g, dt, stage: g.phase === 'flying' ? 'flight' : stage, released, releasePos, contacts: g.touches, result });
  };
  const run = (stage: Stage, secs: number) => { for (let i = 0, n = Math.round(secs * s.fps); i < n; i++) step(stage); };
  run('idle', IDLE);
  placeBall(g); g.phase = 'ready';
  run('ready', READY);
  g.phase = 'drag'; g.aim = s.aim.clone();
  run('drag', s.drag ?? DRAG);
  fireShot(g, w.shooter, s.aim.clone(), s.speed, 0);
  for (let t = 0, after = 0; t < 3 && after < (s.after ?? AFTER); t += dt) { step('drag'); if (result) after += dt; }
  return result as ShotResult | null;
}
