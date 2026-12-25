// One shot, from flick to result: the part of the frame loop that moves bodies and ball. No React, sound or camera,
// so the game (Court3D.tsx) and the headless sim run the same code.
import * as THREE from 'three';
import type { Level } from '../../questions';
import { KEEPER_HOME } from '../constants';
import type { BallEvent, ShooterApi, ShotResult } from '../types';
import type { KeeperHandle } from '../keeper/Keeper';
import { PHYS_DT, launch, predict, resetBallState, stepBall } from '../physics';
import type { GameState } from './state';

export const WINDUP = 0.3; // seconds of dragging until the shooter is fully wound up

export interface Cast { keeper: KeeperHandle | null; shooter: ShooterApi | null }
/** Side effects the game hangs on a shot (sound, camera, crowd, overlay). */
export interface ShotHooks {
  finish(r: ShotResult): void; // must set g.pending
  released?(): void;
  event?(e: BallEvent): void; // post, bar, floor, net
  caught?(speed: number): void;
  parried?(speed: number): void;
}

/** The player's flick: she starts the throw, the ball stays with her until released() turns true. */
export function fireShot(g: GameState, shooter: ShooterApi | null, aim: THREE.Vector3, speed: number, curve: number) {
  g.phase = 'drag'; // she still has it until her arm comes through
  g.throwing = { aim, speed, curve };
  shooter?.throw(g.throwing);
}

function release(g: GameState, c: Cast, on: ShotHooks) {
  const { aim, speed, curve } = g.throwing!;
  g.throwing = null;
  const s = launch(g.sim.pos.clone(), aim, speed, curve);
  g.sim.pos.copy(s.pos); g.sim.vel.copy(s.vel); g.sim.spin.copy(s.spin);
  resetBallState(g.sim); // physics keeps per-shot contact state keyed by the sim object
  g.judge.reset(); g.events.length = 0; g.acc = 0; g.swished = false; g.caught = false; g.touches = 0;
  g.phase = 'flying';
  c.keeper?.shot(predict(g.sim, KEEPER_HOME.z));
  on.released?.();
}

/** the shooter winds up while the player drags, and carries the ball until the throw */
export function stepThrow(g: GameState, sdt: number, c: Cast, on: ShotHooks) {
  const sh = c.shooter;
  if (sh) {
    if (g.phase === 'drag') g.pull = Math.min(1, g.dragT / WINDUP);
    sh.update(sdt, { phase: g.phase, drag: g.phase === 'drag' ? { pull: g.pull, aim: g.aim } : null, ball: g.sim.pos, time: g.time });
    if (g.phase === 'ready' || g.phase === 'drag' || g.phase === 'hidden') sh.hand(g.sim.pos);
  }
  // no physics this frame for a ball just thrown: it is drawn where the hand let go of it
  if (g.throwing && (!sh || sh.released())) { release(g, c, on); g.acc = -sdt; }
}

/** keeper first, so its colliders are current for this frame's physics; then the ball */
export function stepKeeperAndBall(g: GameState, sdt: number, P: { level: Level; goals: number }, c: Cast, on: ShotHooks) {
  const kp = c.keeper;
  kp?.update(sdt, {
    level: P.level, goals: P.goals, mood: g.mood, time: g.time, aim: g.aim,
    ball: g.phase === 'hidden' ? null : { phase: g.phase, pos: g.sim.pos, vel: g.sim.vel },
  });

  // ball physics in fixed substeps; keeps running after the result so it settles in the net
  kp?.holding(g.phase === 'flying' && g.caught ? g.sim.pos : null); // for her hands and fingers
  if (g.phase === 'flying' && g.caught && kp) kp.hold(g.sim.pos, g.sim.pos); // caught: the ball rides in her hands
  else if (g.phase === 'flying') {
    g.acc += sdt;
    const cols = kp ? kp.colliders() : [];
    while (g.acc >= PHYS_DT) {
      g.acc -= PHYS_DT;
      g.events.length = 0;
      stepBall(g.sim, PHYS_DT, cols, g.events);
      for (const e of g.events) {
        if (e.type === 'keeper') {
          // both palms around it: a catch, she holds it; otherwise a parry
          g.touches++;
          if (!g.pending && kp?.grip(g.sim.pos, g.touches > 1 ? g.sim.vel.length() : e.speed, g.touches)) { g.caught = true; g.sim.vel.set(0, 0, 0); g.sim.spin.set(0, 0, 0); on.caught?.(e.speed); on.finish('save'); break; }
          kp?.touched({ point: e.point, part: e.part }); on.parried?.(e.speed);
        } else {
          if (e.type === 'net') { if (g.swished) continue; g.swished = true; }
          on.event?.(e);
        }
      }
      if (g.caught) { g.acc = 0; break; }
      if (!g.pending) { const r = g.judge.feed(g.events, g.sim, PHYS_DT); if (r) on.finish(r); }
    }
  }
}
