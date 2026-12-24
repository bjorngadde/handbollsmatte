import * as THREE from 'three';

/*
 * World units are metres. Origin: centre of the goal line, on the floor.
 *   +x  right (as seen by the shooter)
 *   +y  up
 *   +z  out from the goal towards the shooter. The goal mouth is the plane z = 0,
 *       the net hangs behind it (z < 0). The 7 m mark is at z = 7.
 */

export const GOAL_W = 3; // inner width between the posts
export const GOAL_H = 2; // inner height under the crossbar
export const GOAL_HALF = GOAL_W / 2;
export const POST = 0.08; // posts and crossbar are 8 x 8 cm, red/white stripes 20 cm
export const NET_DEPTH_TOP = 0.8; // how far the net reaches back at crossbar height
export const NET_DEPTH_FLOOR = 1.0; // ... and at floor level

export const BALL_R = 0.095; // size-2/3 handball, ~58 cm circumference
export const BALL_MASS = 0.42;
export const GRAVITY = 9.81;

export const PENALTY_Z = 7; // 7 m mark
export const GOAL_AREA_R = 6; // 6 m line (D-shaped: quarter circles round each post + straight bit)
export const FREE_THROW_R = 9; // 9 m dashed line
export const KEEPER_LINE_Z = 4; // 4 m keeper restraining line (short line)

/** Where the ball floats, ready to be flicked: in front of the shooter at the 7 m mark. */
export const BALL_READY = new THREE.Vector3(0, 1.0, 7.35);

/** The keeper's home: standing ~0.6 m out from the goal line, centred. */
export const KEEPER_HOME = new THREE.Vector3(0, 0, 0.6);

/** A goal that crosses the line within this distance of a post's inner edge is "KRYSSET!" (bonus). */
export const CORNER_EDGE = 0.42;

/** Main shooter camera: behind and above the 7 m mark, pitched down so the court reads under the ball. */
export const CAM_HOME = { pos: new THREE.Vector3(0, 2.2, 10.4), look: new THREE.Vector3(0, 0.75, 0) };

/** Typical shot speeds (m/s). Slower than real handball so the keeper's reaction is visible. */
export const SHOT_SPEED_MIN = 9.5; // about the slowest throw that still reaches the goal from 7 m
export const SHOT_SPEED_MAX = 17;

/** Third-person view: where the shooter stands (just behind the 7 m line, a little left so her right hand is central). */
export const SHOOTER_SPOT = new THREE.Vector3(-0.22, 0, 7.75);
