import type * as THREE from 'three';
import type { Level } from '../questions';

export type Mood = 'idle' | 'laugh' | 'cheer' | 'sad' | 'tease';
export type ShotResult = 'goal' | 'corner' | 'save' | 'post' | 'miss' | 'weak';
export type BallPhase = 'hidden' | 'ready' | 'drag' | 'flying' | 'done';

/** A capsule collider in world space: segment a–b swept by radius r. */
export interface Capsule {
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
  part: 'head' | 'torso' | 'arm' | 'hand' | 'leg' | 'foot';
  /** world velocity of this body part (m/s), so a save can punch the ball away */
  vel?: THREE.Vector3;
}

/** The ball as the physics sees it. All world space. */
export interface BallSim {
  pos: THREE.Vector3;
  vel: THREE.Vector3; // m/s
  spin: THREE.Vector3; // angular velocity, rad/s (drives Magnus curve and the visual roll)
}

/** Things that happen to the ball during one physics step. */
export type BallEvent =
  | { type: 'post' | 'bar'; point: THREE.Vector3; speed: number }
  | { type: 'keeper'; point: THREE.Vector3; part: Capsule['part']; speed: number }
  | { type: 'floor'; point: THREE.Vector3; speed: number }
  | { type: 'goal'; point: THREE.Vector3 } // ball has completely crossed the goal line inside the mouth
  | { type: 'wide'; point: THREE.Vector3 } // ball passed the goal-line plane outside the mouth
  | { type: 'net'; point: THREE.Vector3; speed: number }; // ball pushing into the net from inside

/** Given to the keeper the instant the ball is released. */
export interface ShotPrediction {
  /** Where the ball would cross the keeper's plane (z = keeper's z) if nothing touched it. */
  cross: THREE.Vector3;
  /** Seconds from release until it gets there. */
  t: number;
  /** Would it go in with no keeper? */
  onTarget: boolean;
  speed: number;
  /** Predicted path, sampled every 1/60 s until it passes z = -0.2 or hits the floor twice. */
  path: THREE.Vector3[];
}

/** What the keeper gets every frame. */
export interface KeeperFrame {
  level: Level;
  goals: number; // goals scored so far this match: keeper gets a touch better over time
  mood: Mood; // current mood, decided by the game (see Court3D)
  ball: { phase: BallPhase; pos: THREE.Vector3; vel: THREE.Vector3 } | null;
  /** While the player drags: the rough point on the goal plane they seem to be aiming at (for eye tracking / feints). */
  aim: THREE.Vector3 | null;
  time: number; // seconds since mount, for idle cycles
}

/** Imperative handle of <Keeper/>. The game loop drives it; it never drives itself. */
export interface KeeperApi {
  update(dt: number, f: KeeperFrame): void;
  /** World-space colliders, valid after update(). */
  colliders(): Capsule[];
  shot(p: ShotPrediction): void;
  touched(e: { point: THREE.Vector3; part: Capsule['part'] }): void;
  outcome(r: ShotResult): void;
  /** Writes the world position just above the keeper's head (speech bubble anchor). */
  headTop(out: THREE.Vector3): THREE.Vector3;
  /** Root world position (for the camera director). */
  root(out: THREE.Vector3): THREE.Vector3;
}

/** Imperative handle of <Goal/> (posts + net). */
export interface GoalApi {
  /** Advance the cloth. ball is null when there is no ball near the goal. */
  update(dt: number, ball: { pos: THREE.Vector3; vel: THREE.Vector3 } | null): void;
  /** A ball strike on a post or bar: rattle it. */
  ring(point: THREE.Vector3, speed: number): void;
}

/** Imperative handle of <Arena/>. */
export interface ArenaApi {
  /** Crowd + LED boards react. */
  react(kind: ShotResult | 'tease' | 'laugh'): void;
  /** Ambient crowd excitement 0..1 (e.g. rises while the player drags). */
  setTension(v: number): void;
}

/** Imperative handle of <Ball/> (visual only; the game loop owns BallSim). */
export interface BallViewApi {
  /** Copy the sim into the mesh, advance roll / trail. */
  sync(dt: number, sim: BallSim, phase: BallPhase): void;
}

/** What the shooter (third-person player) gets every frame. */
export interface ShooterFrame {
  /** hidden: no ball (a question is up), ready: holding the ball, drag: player is lining up, flying: just thrown, done */
  phase: BallPhase;
  /** while dragging: how far the player has pulled (0..1) and where they seem to aim on the goal plane */
  drag: { pull: number; aim: THREE.Vector3 | null } | null;
  ball: THREE.Vector3; // for her eyes
  time: number;
}

/** Imperative handle of <Shooter/>. The game loop drives it. */
export interface ShooterApi {
  update(dt: number, f: ShooterFrame): void;
  /** World position of the ball in her throwing hand (valid after update); the game parks the ball there. */
  hand(out: THREE.Vector3): THREE.Vector3;
  /** She starts the throw: whips the arm through and follows through. The ball leaves her hand when released() turns true. */
  throw(shot: { aim: THREE.Vector3; speed: number; curve: number }): void;
  released(): boolean;
  /** After the result: celebrate a goal, react to a save / miss. */
  outcome(r: ShotResult): void;
  root(out: THREE.Vector3): THREE.Vector3;
  headTop(out: THREE.Vector3): THREE.Vector3;
}
