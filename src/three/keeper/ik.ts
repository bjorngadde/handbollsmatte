import * as THREE from 'three';
import type { KeeperFrame } from '../types';
import { CH } from './poses';
import { D } from './skeleton';
import { basisYZ, clamp, ikOpts, smooth, smoother, twoBone } from './math';
import { blockFoot, blockHand, contactFoot, contactHand } from './saves';
import { lookTarget } from './look';
import { FX } from './fx';
import type { KeeperBrain } from './brain';

const v = () => new THREE.Vector3();
const _a = v(), _b = v(), _c = v(), _d = v(), _e = v(), _f = v(), _g = v();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion();
const _b2 = v();
const _eu = new THREE.Euler(), _h = { y: 0, p: 0 };

const _ex = v(), _ez = v();
/** Palm normal as a twist angle about the forearm: continuous (shortest-way) and held where the palm normal is parallel to the forearm. */
function palmRef(b: KeeperBrain, i: number, y: THREE.Vector3, z: THREE.Vector3, qf: THREE.Quaternion, dt: number, limit: boolean) {
  const twist = b.palmTwist;
  _ex.set(1, 0, 0).applyQuaternion(qf); _ez.set(0, 0, 1).applyQuaternion(qf);
  _b2.copy(z).addScaledVector(y, -z.dot(y)); const l = _b2.length();
  if (l > 1e-4) {
    const th = Math.atan2(_b2.dot(_ex), _b2.dot(_ez)); let d = th - twist[i]; d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
    const m = dt > 0 ? 16 * dt : 9; twist[i] += clamp(d * smooth((l - 0.05) / 0.3), -m, m);
  }
  // Anna's neutral palm is a quarter turn from the elbow hinge. Limit
  // pronation/supination and put most of the roll on the forearm.
  const neutral = (i ? 1 : -1) * Math.PI / 2;
  if (limit) twist[i] = clamp(twist[i], neutral - 1.55, neutral + 1.55);
  z.copy(_ez).multiplyScalar(Math.cos(twist[i])).addScaledVector(_ex, Math.sin(twist[i]));
  if (limit) b.sk.el[i].rotateY((twist[i] - neutral) * 0.65);
}

/** Pose channels -> procedural joints: spine, head (+ eye look-at), two-bone IK for arms and legs, save-contact overrides. */
export function applyRig(b: KeeperBrain, dt: number, f?: KeeperFrame) {
  const sk = b.sk, o = b.out, ex = b.ex; ikOpts.stable = FX.ik;
  sk.root.position.set(b.x, b.y, b.z);
  sk.root.rotation.set(0, o[CH.yaw], 0);
  sk.pelvis.position.set(o[CH.pel], o[CH.pel + 1], o[CH.pel + 2]);
  sk.pelvis.rotation.set(o[CH.pelR], o[CH.pelR + 1], o[CH.pelR + 2]);
  sk.spine.rotation.set(o[CH.tor] * 0.4, o[CH.tor + 1] * 0.4, o[CH.tor + 2] * 0.4);
  sk.chest.rotation.set(o[CH.tor] * 0.6, o[CH.tor + 1] * 0.6, o[CH.tor + 2] * 0.6);
  // head look-at: eyes first, the head follows part of the way
  lookTarget(b, f, b.lookT);
  sk.root.updateMatrixWorld(true);
  let hy = 0, hp = 0;
  if (FX.look) { b.look.headOffsets(b, dt, f, _h); hy = _h.y; hp = -_h.p; }
  else if (dt > 0 && (b.phase === 'ready' || b.phase === 'react' || b.phase === 'recover' || b.phase === 'crouch') && b.moodCur !== 'tease') {
    _a.copy(b.lookT); sk.head.worldToLocal(_a); _a.y -= 0.15;
    const yaw = Math.atan2(_a.x, _a.z), pitch = Math.atan2(_a.y, Math.hypot(_a.x, _a.z));
    hy = clamp(yaw, -1, 1) * 0.55; hp = clamp(pitch, -0.7, 0.7) * 0.5;
  }
  sk.neck.rotation.set((o[CH.head] - hp) * 0.4, (o[CH.head + 1] + hy) * 0.4, o[CH.head + 2] * 0.4);
  sk.head.rotation.set((o[CH.head] - hp) * 0.6, (o[CH.head + 1] + hy) * 0.6, o[CH.head + 2] * 0.6);
  sk.root.updateMatrixWorld(true);
  // eyes
  if (FX.look) b.look.eyes(b, dt);
  else {
    _a.copy(b.lookT); sk.head.worldToLocal(_a); _a.set(_a.x, _a.y - 0.15, _a.z - 0.1);
    const ey = clamp(Math.atan2(_a.x, _a.z), -0.5, 0.5), ep = clamp(Math.atan2(_a.y, Math.hypot(_a.x, _a.z)), -0.4, 0.4);
    b.eyeYaw += (ey - b.eyeYaw) * (dt > 0 ? 1 - Math.exp(-dt * 30) : 1); b.eyePitch += (ep - b.eyePitch) * (dt > 0 ? 1 - Math.exp(-dt * 30) : 1);
  }

  const pelM = sk.pelvis.matrixWorld;
  sk.pelvis.getWorldQuaternion(_q4); // pelvis world rotation
  const s = b.t - b.shotT, pl = b.plan;
  const inSave = pl && (b.phase === 'air' || b.phase === 'crouch' || b.phase === 'land');
  const blocking = pl && b.phase === 'block' && s >= pl.tPush;
  if (blocking && !b.reachStarted) {
    for (let i = 0; i < 2; i++) sk.wr[i].getWorldPosition(b.handStart[i]);
    b.reachStarted = true;
  }
  // ---- arms ----
  for (let i = 0; i < 2; i++) {
    const h = i ? CH.hp1 : CH.hp0, q = i ? CH.hq1 : CH.hq0, l = i ? CH.hl1 : CH.hl0;
    sk.sh[i].getWorldPosition(_b);
    _c.set(o[h], o[h + 1], o[h + 2]).applyMatrix4(pelM); // hand target
    if (b.armScale !== 1) _c.sub(_b).multiplyScalar(b.armScale).add(_b);
    let wC = 0;
    if (blocking && blockHand(pl, i, _d)) {
      // Even if she reads it late, let the arm complete its swing at human speed.
      const duration = Math.max(pl.tC - pl.tPush - 0.025, 0.13 + 0.09 * b.handStart[i].distanceTo(_d));
      const u = smooth((s - pl.tPush) / duration);
      _e.lerpVectors(b.handStart[i], _d, u);
      _c.lerp(_e, 1 - smooth((s - pl.tPush - duration - 0.05) / 0.23));
    } else if (pl && inSave && contactHand(pl, i, _d)) {
      const t0 = pl.tPush - 0.06, tEnd = pl.tC - 0.02;
      if (s >= t0) {
        if (!b.reachStarted && (i === 0 || FX.ik)) { b.reachStarted = true; b.handStart[0].copy(b.handW[0]); b.handStart[1].copy(b.handW[1]); b.footStart[0].copy(b.footW[0]); b.footStart[1].copy(b.footW[1]); }
        const u = smoother((s - t0) / (tEnd - t0));
        _e.lerpVectors(b.handStart[i], _d, u);
        wC = smooth((s - t0) / 0.04) * (FX.ik ? 1 - smooth((s - pl.tC - 0.05) / 0.22) : 1 - smooth((s - pl.tC - 0.12) / 0.3));
        _c.lerp(_e, wC);
      }
    }
    if (FX.feet) _c.y = Math.max(_c.y, 0.04);
    b.handW[i].copy(_c);
    _e.set(o[l], o[l + 1], o[l + 2]).transformDirection(pelM);
    twoBone(_b, _c, _e, D.upper, D.fore, _q, _q2, _f, b.bendHints[i]);
    // _q: upper bone world rot, _q2: forearm world rot, _f: elbow world pos
    sk.chest.getWorldQuaternion(_q3); _q3.invert();
    sk.sh[i].quaternion.copy(_q3).multiply(_q);
    sk.el[i].quaternion.copy(_q).invert().multiply(_q2);
    // hand orientation: fingers continue the forearm, palm normal from the pose
    if (FX.ik) _g.set(0, 1, 0).applyQuaternion(_q2); else _g.subVectors(_c, _f).normalize().negate();
    _a.set(o[q], o[q + 1], o[q + 2]).transformDirection(pelM);
    const limit = b.style === 'anna' && !!f;
    if (FX.ik) palmRef(b, i, _g, _a, _q2, dt, limit);
    basisYZ(_q3, _g, _a);
    if (FX.ik && limit) _q2.copy(_q).multiply(sk.el[i].quaternion);
    sk.wr[i].quaternion.copy(_q2).invert().multiply(_q3);
  }
  sk.root.updateMatrixWorld(true);
  // ---- legs ----
  const pw = b.plantW.x;
  for (let i = 0; i < 2; i++) {
    const fp = i ? CH.fp1 : CH.fp0, fr = i ? CH.fr1 : CH.fr0, kp = i ? CH.kp1 : CH.kp0, ft = b.feet[i];
    _c.set(o[fp], o[fp + 1], o[fp + 2]).applyMatrix4(pelM); // free target
    if (FX.feet) _c.y = Math.max(_c.y, D.ankle * 0.95); // never below the floor
    // planted target
    const yaw = b.rootYaw(), fx = Math.sin(yaw), fz = Math.cos(yaw);
    _d.set(ft.x + fx * ex.kick[i], D.ankle + ft.lift + ex.kickLift[i], ft.z + fz * ex.kick[i]);
    const w = pw;
    if (pl && inSave && contactFoot(pl, i, _e)) {
      const t0 = pl.tPush - 0.04, tEnd = pl.tC - 0.02;
      if (s >= t0) {
        const u = smoother((s - t0) / (tEnd - t0)); _f.lerpVectors(b.footStart[i], _e, u);
        const wc = smooth((s - t0) / 0.05) * (1 - smooth((s - pl.tC - 0.12) / 0.3)); _c.lerp(_f, wc);
      }
    }
    _c.lerp(_d, clamp(w, 0, 1));
    const lift = blocking ? blockFoot(pl, i, s, _c) : 0;
    if (FX.feet) _c.y = Math.max(_c.y, D.ankle * 0.95);
    b.footW[i].copy(_c);
    sk.hip[i].getWorldPosition(_b);
    _e.set(o[kp], o[kp + 1], o[kp + 2]).transformDirection(pelM);
    twoBone(_b, _c, _e, D.thigh, D.shin, _q, _q2, undefined, b.bendHints[2 + i]);
    sk.pelvis.getWorldQuaternion(_q3); _q3.invert();
    sk.hip[i].quaternion.copy(_q3).multiply(_q);
    sk.kn[i].quaternion.copy(_q).invert().multiply(_q2);
    // foot orientation: free = relative to pelvis, planted = yaw in the world
    _eu.set(o[fr], o[fr + 1], o[fr + 2], 'YXZ'); _q3.setFromEuler(_eu); _q3.premultiply(_q4);
    _eu.set((FX.feet ? ft.pitch : 0) - 0.25 * lift, ft.yaw + o[fr + 1] * 0.2 + (i ? 0.35 : -0.35) * lift, 0, 'YXZ'); _q.setFromEuler(_eu);
    _q3.slerp(_q, clamp(w, 0, 1));
    sk.an[i].quaternion.copy(_q2).invert().multiply(_q3);
  }
  sk.root.updateMatrixWorld(true);
}
