import * as THREE from 'three';
import { BALL_READY } from '../constants';
import type { BallEvent, BallPhase, BallSim, Mood, ShotResult } from '../types';
import { ShotJudge } from '../physics';
import { Director } from '../director';

/** All per-frame game state of the 3D court. It lives outside React and is mutated by the frame loop. */
export function createGameState(taunt: number, activity: number) {
  return {
    phase: 'hidden' as BallPhase,
    sim: { pos: BALL_READY.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3() } as BallSim,
    judge: new ShotJudge(),
    events: [] as BallEvent[],
    acc: 0, // physics time not yet simulated
    pending: null as ShotResult | null, // decided result, still on screen
    hold: 0,
    held: 0,
    mood: 'idle' as Mood,
    moodT: 0,
    lastTaunt: taunt,
    lastActivity: activity,
    quietFor: 0,
    wasArmed: false,
    time: 0,
    scale: 1, // time scale (slow motion)
    slowUntil: 0,
    cutAt: 0, // time at which a scheduled camera cut happens
    cutTo: null as null | (() => void),
    readyT: 0,
    hint: false,
    aim: null as THREE.Vector3 | null, // where the player seems to aim while dragging
    swished: false,
    caught: false, // the keeper caught the ball and holds it
    touches: 0, // keeper contacts this shot
    crowdT: 0,
    focused: false, // depth of field is on (keeper close-up)
    director: new Director(),
    throwing: null as null | { aim: THREE.Vector3; speed: number; curve: number }, // flicked, still in her hand
    pull: 0, // how far the shooter has wound up (0..1)
    dragT: 0,
    readLine: null as null | { id: number; until: number }, // the read line on screen, cleared on game time
    readSaid: false, // the keeper has told the player she is reading this aim
    tmp: { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), d: new THREE.Vector3() },
  };
}

export type GameState = ReturnType<typeof createGameState>;

export function placeBall(g: GameState) {
  g.sim.pos.copy(BALL_READY); g.sim.vel.set(0, 0, 0); g.sim.spin.set(0, 0, 0);
}
