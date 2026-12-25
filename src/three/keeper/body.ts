// The keeper's per-frame body pipeline, free of React: the game (Keeper.tsx) and the headless sim drive the same code.
import * as THREE from 'three';
import type { KeeperHandle, Character } from './Keeper';
import type { KeeperFrame } from '../types';
import { KeeperBrain } from './brain';
import type { Skeleton } from './skeleton';
import type { Visuals } from './visuals';
import { CH } from './poses';
import { FX } from './fx';
import type { CharacterRig } from '../character/rig';
import { fitColliders } from './colliders';
import type { KeeperLimits } from './limits';
import type { KeeperClips } from './clipdir';
import type { ClipLayer } from '../character/clips';
import type { HandGrip } from '../character/handgrip';
import type { CharacterPhysics } from '../physics/characterPhysics';
import { canGrip, GRIP } from './grip';
import { BALL_R } from '../constants';

export interface KeeperParts {
  sk: Skeleton; mode: Character; rig: CharacterRig | null; layer: ClipLayer | null; dir: KeeperClips | null;
  limits: KeeperLimits | null; phys: CharacterPhysics | null; grip: HandGrip | null;
  brain: { current: KeeperBrain }; vis: { current: Visuals | null };
  gather: { on: boolean; t: number; off: THREE.Vector3 }; // a caught ball, relative to her chest
  ballVel: THREE.Vector3; // ball velocity at the start of the frame = just before a contact in this frame
}

export function createKeeperHandle({ sk, mode, rig, layer, dir, limits, phys, grip, brain, vis, gather: g, ballVel }: KeeperParts): KeeperHandle {
  return {
    update(dt: number, f: KeeperFrame) {
      const b = brain.current; b.update(dt, f); if (f.ball?.vel) ballVel.copy(f.ball.vel);
      if (rig) {
        if (dir) { dir.b = b; dir.pre(dt); }
        rig.stable = FX.ik;
        rig.update(b.out[CH.fist0], b.out[CH.fist1], b.out[CH.pt0], b.out[CH.pt1], dt);
        layer?.update(dt);
        if (FX.phys) phys?.update(dt);
        if (FX.ik && FX.limits) limits?.apply(dt); else limits?.reset();
        if (grip && FX.grip) { const hb = b.heldBall; if (hb) { g.t += dt; grip.clutch(hb, 1); } dir?.openHands(grip); grip.apply(dt); }
        dir?.post();
        fitColliders(b, rig, dt);
        rig.setFace(b.face, b.eyeYaw, b.eyePitch);
      } else { b.updateColliders(dt); vis.current?.setFace(b.face, b.eyeYaw, b.eyePitch); vis.current?.setFists(b.out[CH.fist0], b.out[CH.fist1]); }
    },
    colliders: () => brain.current.caps,
    shot: (p) => brain.current.shot(p),
    touched: (e) => { brain.current.touched(e); phys?.hit(e.point, ballVel, e.part); },
    grip: (ball, speed, touches) => !!rig && canGrip(rig, ball, speed, touches),
    hold: (prev, out) => {
      if (!grip) return out.copy(prev);
      const c = grip.chest(out);
      if (!g.on) { g.on = true; g.t = 0; g.off.subVectors(prev, c); }
      c.addScaledVector(g.off, 1 - THREE.MathUtils.smoothstep(g.t, 0, GRIP.pullIn)); c.y = Math.max(c.y, BALL_R);
      return c;
    },
    holding: (ball) => { const b = brain.current; if (ball) (b.heldBall ??= new THREE.Vector3()).copy(ball); else { b.heldBall = null; g.on = false; } },
    outcome: (r) => brain.current.outcome(r),
    headTop: (out: THREE.Vector3) => (rig ? rig.headTop(out) : sk.head.localToWorld(out.set(0, 0.36, 0))),
    root: (out: THREE.Vector3) => out.set(brain.current.x, brain.current.y, brain.current.z),
    reset: (seed = 7) => { dir?.reset(); limits?.reset(); brain.current = new KeeperBrain(sk, seed, mode); if (dir) dir.b = brain.current; phys?.reset(); },
    brain: () => brain.current,
    rig: () => rig,
    phys: () => phys,
    clips: () => layer, clipDir: () => dir,
  };
}
