import { GRIP } from '../../src/three/keeper/grip';
// What the visible body does: everything is read off the real skinned rig's bones, after the frame's pose is final.
import * as THREE from 'three';
import type { CharacterRig } from '../../src/three/character/rig';
import type { Level } from '../../src/questions';
import { playShot, type Frame, type Shot, type World } from './world';

const V = () => new THREE.Vector3();
export const bonePos = (rig: CharacterRig, n: string) => rig.bone(n).getWorldPosition(V());
export const palm = (rig: CharacterRig, sd: 'r' | 'l') => bonePos(rig, `hand_${sd}`).add(bonePos(rig, `middle_01_${sd}`)).multiplyScalar(0.5);

/** distance from the origin to segment a-b */
const toSegment = (a: THREE.Vector3, b: THREE.Vector3) => { const d = V().subVectors(b, a), k = d.lengthSq() ? THREE.MathUtils.clamp(-a.dot(d) / d.lengthSq(), 0, 1) : 0; return d.multiplyScalar(k).add(a).length(); };

// ---------------- throw
export interface ThrowRow {
  fps: number; speed: number; drag: number; releaseAfter: number; // s from flick to release
  height: number; aboveShoulder: number; aboveHead: number; forwardOfHips: number; // release point; forward = towards the goal
  palmDist: number; // ball centre to right palm at release
  heldMax: number; heldP95: number; heldWorst: string; // ball centre to right palm over all frames she holds it (ready, wind-up, throw)
  jump: number; // how far the ball moved differently from the hand in the release frame
}

export function measureThrow(w: World, fps: number, speed: number, drag: number): ThrowRow {
  const rig = w.shooterRig, held: { d: number; stage: string }[] = [];
  let t = 0, flickAt = -1, prevBall = V(), prevPalm = V(), row: Partial<ThrowRow> = {};
  playShot(w, { aim: new THREE.Vector3(0.4, 1.2, 0), speed, level: 'medel', fps, seed: 7, drag }, (f: Frame) => {
    t += f.dt;
    if (f.stage === 'drag' && f.g.throwing && flickAt < 0) flickAt = t - f.dt;
    const p = palm(rig, 'r');
    if (f.released && f.releasePos) {
      const b = f.releasePos, head = bonePos(rig, 'head'), sh = bonePos(rig, 'upperarm_r'), hips = bonePos(rig, 'pelvis');
      row = { releaseAfter: t - (flickAt < 0 ? t - f.dt : flickAt), height: b.y, aboveShoulder: b.y - sh.y, aboveHead: b.y - head.y, forwardOfHips: hips.z - b.z, palmDist: b.distanceTo(p),
        jump: V().subVectors(b, prevBall).sub(V().subVectors(p, prevPalm)).length() };
    } else if (f.stage === 'ready' && t > 1.4 || f.stage === 'drag' && f.g.phase === 'drag') held.push({ d: f.g.sim.pos.distanceTo(p), stage: f.g.throwing ? 'throw' : f.stage });
    prevBall.copy(f.g.sim.pos); prevPalm.copy(p);
  });
  const worst = held.reduce((a, b) => (b.d > a.d ? b : a)), sorted = held.map((h) => h.d).sort((a, b) => a - b);
  return { fps, speed, drag, ...(row as Omit<ThrowRow, 'fps' | 'speed' | 'drag' | 'heldMax' | 'heldP95' | 'heldWorst'>), heldMax: worst.d, heldP95: sorted[Math.floor(0.95 * (sorted.length - 1))], heldWorst: worst.stage };
}

// ---------------- keeper
type Limbs = Record<'handR' | 'handL' | 'footR' | 'footL' | 'head' | 'chest' | 'hips', THREE.Vector3>;
const limbs = (rig: CharacterRig): Limbs => ({ handR: palm(rig, 'r'), handL: palm(rig, 'l'), footR: bonePos(rig, 'ball_r'), footL: bonePos(rig, 'ball_l'), head: bonePos(rig, 'head'), chest: bonePos(rig, 'spine_03'), hips: bonePos(rig, 'pelvis') });
const JOINTS = ['pelvis', 'spine_03', 'head', 'upperarm_r', 'upperarm_l', 'lowerarm_r', 'lowerarm_l', 'thigh_r', 'thigh_l', 'calf_r', 'calf_l'];

export interface KeeperRow {
  level: Level; fps: number; speed: number; x: number; y: number; // target on the goal plane
  result: string; touched: boolean; caught: boolean;
  plan: string; action: string; limb: string; // what she decided
  side: number; dx: number; cy: number; // which way she went; where the ball really crossed her, beside her and above the floor
  readErr: number | null; // plan's aim P vs where the ball really is at contact time
  limbToBall: number | null; // intended limb to the ball, at the planned contact time
  limbToAim: number | null; // intended limb to her own aim point, at the planned contact time
  nearest: number; nearestPart: string; // closest any hand / foot / head / chest / hips came to the ball before first contact
  atContact: Record<string, number> | null; // every part's distance to the ball at contact time
  rootSpeed: number; rootSpeedFlight: number; // m/s, fastest pelvis movement (whole shot window / while the ball flies)
  jointSpeed: number; jointWorst: string; // rad/s, fastest local joint rotation
  floorMin: number; // lowest toe / ankle height relative to standing (m, negative = through the floor)
  slide: number; // m, total horizontal travel of feet while on the ground
  // a caught ball (null = no catch): ball centre to nearer palm (worst overall / worst once it has settled), and the most
  // the ball moved in one frame other than along with her hands, from the catch frame on
  heldGap: number | null; heldSettled: number | null; heldJump: number | null;
}

/** game seconds after the catch by which the ball must sit properly in her hands */
export const SETTLE = 0.2;

export function measureKeeper(w: World, s: Shot, x: number, y: number): KeeperRow {
  const rig = w.keeperRig;
  // standing height = the lowest a toe / ankle is while she waits (a single frame can catch a foot mid-step)
  const rest = { ball_r: Infinity, ball_l: Infinity, foot_r: Infinity, foot_l: Infinity } as Record<string, number>;
  let t = 0, prev: Limbs | null = null, prevBall = V(), prevS = -1, prevQ: THREE.Quaternion[] | null = null, prevHips: THREE.Vector3 | null = null, prevFeet: THREE.Vector3[] | null = null;
  let nearest = Infinity, nearestPart = 'none', touched = false, caught = false, rootSpeed = 0, rootSpeedFlight = 0, jointSpeed = 0, jointWorst = '', floorMin = 0, slide = 0;
  let plan = 'none', action = 'none', side = 0, dx = 0, cy = 0, limb = '-', readErr: number | null = null, limbToBall: number | null = null, limbToAim: number | null = null, atContact: Record<string, number> | null = null;

  let heldT = -1, heldGap: number | null = null, heldSettled: number | null = null, heldJump: number | null = null, lastMid: THREE.Vector3 | null = null;
  const lastBall = V(), lastL = V(), lastR = V(), palm = (sd: string) => bonePos(rig, `hand_${sd}`).add(bonePos(rig, `middle_01_${sd}`)).multiplyScalar(0.5);

  const result = playShot(w, s, (f: Frame) => {
    t += f.dt;
    if (f.stage === 'flight') {
      const l = palm('l'), r = palm('r'), mid = l.clone().add(r).multiplyScalar(0.5), ball = f.g.sim.pos;
      if (f.g.caught) {
        // the catch frame itself only stops the ball; her hands take it from the next one
        if (heldT >= 0) {
          heldT += f.dt * f.g.scale; // game time: a save is replayed in slow motion
          // while her palms are too far apart to both be on it (a one-handed catch), the ball may ride with either one
          const moved = ball.clone().sub(lastBall), off = (now: THREE.Vector3, was: THREE.Vector3) => moved.distanceTo(now.clone().sub(was));
          const gap = Math.min(l.distanceTo(ball), r.distanceTo(ball)), jump = lastL.distanceTo(lastR) > GRIP.apart ? Math.min(off(l, lastL), off(r, lastR)) : off(mid, lastMid!);
          heldGap = Math.max(heldGap ?? 0, gap); heldJump = Math.max(heldJump ?? 0, jump);
          if (heldT > SETTLE) heldSettled = Math.max(heldSettled ?? 0, gap);
        } else heldT = 0;
      }
      lastMid = mid; lastL.copy(l); lastR.copy(r); lastBall.copy(ball);
    }
    const feet = ['ball_r', 'ball_l', 'foot_r', 'foot_l'].map((n) => bonePos(rig, n));
    if (f.stage === 'ready' && t < 2.2) { ['ball_r', 'ball_l', 'foot_r', 'foot_l'].forEach((n, i) => { rest[n] = Math.min(rest[n], feet[i].y); }); return; }
    if (f.stage === 'ready' || f.stage === 'idle') return; // idle holds the teleport of the between-shot reset
    const L = limbs(rig), Q = JOINTS.map((n) => rig.bone(n).quaternion.clone());
    if (prevHips) { const v = prevHips.distanceTo(L.hips) / f.dt; rootSpeed = Math.max(rootSpeed, v); if (f.stage === 'flight' && !f.result) rootSpeedFlight = Math.max(rootSpeedFlight, v); }
    if (prevQ) Q.forEach((q, i) => { const v = q.angleTo(prevQ![i]) / f.dt; if (v > jointSpeed) { jointSpeed = v; jointWorst = `${JOINTS[i]} @${t.toFixed(2)}s`; } });
    ['ball_r', 'ball_l', 'foot_r', 'foot_l'].forEach((n, i) => { floorMin = Math.min(floorMin, feet[i].y - rest[n]); });
    // a foot is on the ground when both toe and ankle are near standing height, two frames running
    if (prevFeet) for (const i of [0, 1]) {
      const down = (ft: THREE.Vector3[]) => ft[i].y < rest[i ? 'ball_l' : 'ball_r'] + 0.025 && ft[i + 2].y < rest[i ? 'foot_l' : 'foot_r'] + 0.035;
      const d = Math.hypot(feet[i].x - prevFeet[i].x, feet[i].z - prevFeet[i].z);
      if (down(feet) && down(prevFeet) && d / f.dt > 0.25) slide += d;
    }
    prevHips = L.hips; prevQ = Q; prevFeet = feet;

    const b = w.keeper.brain();
    if (f.stage === 'flight') {
      const ball = f.g.sim.pos, sNow = b.t - b.shotT, pl = b.plan;
      if (!touched && prev) for (const k of Object.keys(L) as (keyof Limbs)[]) {
        const d = toSegment(V().subVectors(prevBall, prev[k]), V().subVectors(ball, L[k]));
        if (d < nearest && ball.z > 0) { nearest = d; nearestPart = k; }
      }
      if (f.contacts > 0) touched = true;
      if (f.g.caught) caught = true;
      if (pl && limbToBall === null && sNow >= pl.tC && prev && prevS >= 0) {
        // interpolate the pose to the planned contact instant, so the number does not depend on where frames happen to fall
        const u = THREE.MathUtils.clamp((pl.tC - prevS) / Math.max(1e-6, sNow - prevS), 0, 1);
        const at = (k: keyof Limbs) => prev![k].clone().lerp(L[k], u);
        const intended: (keyof Limbs)[] = pl.limbs;
        const real = pl.Pt;
        action = pl.action; side = pl.side; dx = real.x - pl.x0; cy = real.y;
        const best = intended.reduce((a, k) => (at(k).distanceTo(real) < at(a).distanceTo(real) ? k : a));
        limb = pl.limbs.length === 2 ? 'hands' : pl.limbs[0];
        plan = `${pl.action}${pl.side > 0 ? '+x' : '-x'}${pl.wrong ? '+wrong' : ''}`;
        readErr = pl.P.distanceTo(real); limbToBall = at(best).distanceTo(real); limbToAim = at(best).distanceTo(pl.P);
        atContact = Object.fromEntries((Object.keys(L) as (keyof Limbs)[]).map((k) => [k, +at(k).distanceTo(real).toFixed(3)]));
      }
      prevS = sNow; prevBall.copy(ball); prev = L;
    }
  });
  return { level: s.level, fps: s.fps, speed: s.speed, x, y, result: result ?? 'none', touched, caught, plan, action, side, dx, cy, limb, readErr, limbToBall, limbToAim, nearest, nearestPart, atContact, rootSpeed, rootSpeedFlight, jointSpeed, jointWorst, floorMin, slide, heldGap, heldSettled, heldJump };
}
