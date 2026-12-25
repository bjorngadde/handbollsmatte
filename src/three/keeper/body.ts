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
import { contactIK, openHands } from './save';

export interface KeeperParts {
  sk: Skeleton; mode: Character; rig: CharacterRig | null; layer: ClipLayer | null; dir: KeeperClips | null;
  limits: KeeperLimits | null; phys: CharacterPhysics | null; grip: HandGrip | null;
  brain: { current: KeeperBrain }; vis: { current: Visuals | null };
  gather: { on: boolean; t: number; one: number; off: THREE.Vector3 }; // one: the hand that caught it alone, or -1 // where her hands were at the catch, relative to her chest
  ballVel: THREE.Vector3; // ball velocity at the start of the frame = just before a contact in this frame
}

const SETTLE_IN = 0.15; // s for a caught ball to settle between her palms

export function createKeeperHandle({ sk, mode, rig, layer, dir, limits, phys, grip, brain, vis, gather: g, ballVel }: KeeperParts): KeeperHandle {
  const slip = new THREE.Vector3(), _at = new THREE.Vector3(), _to = new THREE.Vector3(), _palm = new THREE.Vector3();
  return {
    update(dt: number, f: KeeperFrame) {
      const b = brain.current; b.update(dt, f); if (f.ball?.vel) ballVel.copy(f.ball.vel);
      if (rig) {
        if (dir) { dir.b = b; dir.pre(); }
        rig.stable = FX.ik;
        rig.update(b.out[CH.fist0], b.out[CH.fist1], b.out[CH.pt0], b.out[CH.pt1], dt);
        layer?.update(dt);
        const saving = b.act ? b.plan : null, s = b.t - b.shotT;
        if (saving && !b.heldBall) contactIK(rig, saving, s);
        if (FX.phys) phys?.update(dt);
        if (grip && FX.grip) {
          const hb = b.heldBall;
          if (hb && g.on) {
            if (g.t === 0) for (const h of grip.hands) h.w = 1; // no fade-in: the contact reach has just let go
            g.t += dt;
            // her hands bring it in to her chest; hold() then puts the ball where they got to
            grip.chest(_to).addScaledVector(g.off, 1 - THREE.MathUtils.smoothstep(g.t, 0, GRIP.pullIn)); _to.y = Math.max(_to.y, BALL_R);
            grip.clutch(_to, 1);
          }
          if (saving && !hb) openHands(grip, saving, s);
          grip.apply(dt);
        }
        // last, so the catch and the contact reach are speed-limited like everything else
        if (FX.ik && FX.limits) limits?.apply(dt); else limits?.reset();
        fitColliders(b, rig, dt);
        rig.setFace(b.face, b.eyeYaw, b.eyePitch);
      } else { b.updateColliders(dt); vis.current?.setFace(b.face, b.eyeYaw, b.eyePitch); vis.current?.setFists(b.out[CH.fist0], b.out[CH.fist1]); }
    },
    colliders: () => brain.current.caps,
    shot: (p) => brain.current.shot(p),
    touched: (e) => { brain.current.touched(e); phys?.hit(e.point, ballVel, e.part); },
    grip: (ball, speed, touches) => !!rig && canGrip(rig, ball, speed, touches),
    // Called after update, so the pose is final: the ball is placed from her palms and cannot leave them.
    // `prev` and `out` may be the same vector.
    hold: (prev, out) => {
      if (!grip) return out.copy(prev);
      const caughtAt = _at.copy(prev);
      grip.palm(0, out); grip.palm(1, _palm);
      if (!g.on) {
        g.one = out.distanceTo(_palm) <= GRIP.apart ? -1 : out.distanceTo(caughtAt) < _palm.distanceTo(caughtAt) ? 0 : 1;
      }
      // caught in one hand: the ball stays with that hand while the other comes to it
      const k = g.one < 0 ? 0.5 : THREE.MathUtils.lerp(g.one, 0.5, g.on ? THREE.MathUtils.smoothstep(g.t, 0, GRIP.pullIn) : 0);
      out.lerp(_palm, k);
      if (!g.on) { g.on = true; g.t = 0; g.off.subVectors(g.one < 0 ? out : caughtAt, grip.chest(_palm)); slip.subVectors(caughtAt, out); }
      out.addScaledVector(slip, 1 - THREE.MathUtils.smoothstep(g.t, 0, SETTLE_IN)); out.y = Math.max(out.y, BALL_R);
      return out;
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
