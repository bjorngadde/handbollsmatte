// The shooter's per-frame body pipeline, free of React: the game (Shooter.tsx) and the headless sim drive the same code.
import * as THREE from 'three';
import type { ShooterHandle } from './Shooter';
import type { ShooterFrame } from '../types';
import { SHOOTER_SPOT } from '../constants';
import { CH } from '../keeper/poses';
import { FX } from '../keeper/fx';
import type { Skeleton } from '../keeper/skeleton';
import type { Kit } from '../../keepers';
import { buildSkeleton, D, setProfile } from '../keeper/skeleton';
import { CharacterRig, characterDims } from '../character/rig';
import { SpringBones } from '../character/springs';
import { HandGrip } from '../character/handgrip';
import { ShooterBrain } from './brain';
import { untwist } from './untwist';
import type { ShooterClips } from './clipdir';

const SCALE = 1.05;

export function createShooterBody(scene: THREE.Object3D, kit: Kit) {
  const saved = { ...D }; // D is shared with the keeper: build with her proportions, then restore
  const dims = characterDims(scene, SCALE);
  setProfile(dims);
  const sk = buildSkeleton(), brain = new ShooterBrain(sk);
  setProfile(saved);
  const fresh = () => { const sv = { ...D }; setProfile(dims); const b = new ShooterBrain(sk); setProfile(sv); return b; };
  const rig = new CharacterRig(scene, sk, kit, SCALE, '7'), springs = new SpringBones(rig.group, SCALE); rig.setHairBones(springs.has('spring_hair'));
  return { sk, brain, fresh, rig, springs, grip: new HandGrip(rig) };
}

export interface ShooterParts {
  body: { sk: Skeleton; fresh(): ShooterBrain; rig: CharacterRig; springs: SpringBones; grip: HandGrip } | null;
  dir: ShooterClips | null;
  brain: { current: ShooterBrain | null };
  // the ball's place this frame: the fingers are fitted to it before they move the hand a little, and the game launches / parks the ball there
  ballFrame: { current: THREE.Vector3 | null };
  ballValid: { current: boolean };
}

const _cr = new THREE.Vector3(), _n = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
/** where her carrying palm faces: up and at the goal, so the hand sits behind and under the ball */
const PALM_UP_GOAL = new THREE.Vector3(0.3, 0.5, -0.8).normalize();
/**
 * From the catch to the release her throwing hand carries the ball: `ball` is moved into the palm of the real hand.
 * In the catch both hands take it first, then it travels into the right.
 */
function gripBall(g: HandGrip, b: ShooterBrain, ball: THREE.Vector3, dt: number) {
  const thrown = b.mode === 'throw';
  const k = b.mode === 'ready' || b.mode === 'drag' || (thrown && b.mt <= b.releaseAt) ? 1 : b.mode === 'catch' ? THREE.MathUtils.smoothstep(b.mt, 0.32, 0.77) : 0;
  const n = thrown ? _n.copy(b.palm).applyAxisAngle(UP, b.out[CH.yaw]) : PALM_UP_GOAL;
  if (k > 0) { g.cradle(0, n, k, _cr); ball.lerp(_cr, k); g.hold(0, ball, k, 0, 0); b.ball.copy(ball); }
  else if (thrown) g.cradle(0, n, 1 - THREE.MathUtils.smoothstep(b.mt, b.releaseAt, b.releaseAt + 0.15), _cr); // the wrist carries on; the ball is gone
  if (b.mode === 'catch' && k < 0.5 && b.mt > 0.25) g.holdBall(ball, 1 - 2 * k);
  else if (b.mode === 'throw' && b.mt < b.releaseAt + 0.28) g.open(0, 1 - THREE.MathUtils.smoothstep(b.mt, b.releaseAt + 0.05, b.releaseAt + 0.28) * 0.6); // the fingers extend at the release
  g.apply(dt);
}

export function createShooterHandle({ body, dir, brain, ballFrame, ballValid }: ShooterParts): ShooterHandle {
  return {
    update(dt: number, f: ShooterFrame) {
      if (!body || !brain.current) return; const b = brain.current, rig = body.rig;
      b.tick(dt, f);
      rig.stable = FX.ik; dir?.pre(b); rig.update(b.out[CH.fist0], b.out[CH.fist1], 0, 0, dt); dir?.layer.update(dt); body.springs.update(dt); ballFrame.current ??= new THREE.Vector3(); b.ballPoint(ballFrame.current); ballValid.current = true; gripBall(body.grip, b, ballFrame.current, dt); untwist(rig); rig.setFace(b.face, b.eyeYaw, b.eyePitch);
    },
    hand: (out: THREE.Vector3) => { if (!(body && brain.current)) return out.set(SHOOTER_SPOT.x + 0.2, 1.5, SHOOTER_SPOT.z - 0.1); if (ballValid.current && ballFrame.current) return out.copy(ballFrame.current); brain.current.ballPoint(out); return out; },
    throw: (shot) => brain.current?.release(shot),
    released: () => !brain.current || brain.current.mt >= brain.current.releaseAt,
    outcome: (r) => brain.current?.result_(r),
    root: (out: THREE.Vector3) => out.copy(SHOOTER_SPOT),
    headTop: (out: THREE.Vector3) => (body ? body.rig.headTop(out) : out.set(SHOOTER_SPOT.x, 1.9, SHOOTER_SPOT.z)),
    brain: () => brain.current, reset: () => { if (body) brain.current = body.fresh(); dir?.reset(); ballValid.current = false; }, rig: () => body?.rig ?? null, ready: () => !!body, clips: () => dir?.layer ?? null,
  };
}
