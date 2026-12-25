import * as THREE from 'three';
import { BALL_R } from '../constants';
import type { CharacterRig } from './rig';
import { solveLimb } from './clips';
import { clamp, smooth } from './math';

/*
 * Hands that wrap a ball. After the whole pose is final (procedural, clips, IK) the grip moves the palms onto the ball's surface
 * and curls every finger chain until its tip just touches the sphere (a few bisection steps of forward kinematics per finger), with the
 * fingers fanned a little around it and the thumb opposing. Fitting goes from the ball to the hand, never the other way: the ball stays
 * where the game puts it. All of it is weighted, so it blends in on contact and out on release.
 */

const FING = ['index', 'middle', 'ring', 'pinky', 'thumb'] as const;
/** fan of each finger around the palm normal when it wraps a ball / opens wide (rad, towards the thumb positive) */
const SPREAD = { index: 0.16, middle: 0.03, ring: -0.1, pinky: -0.22, thumb: 0 };
const PAD = 0.011; // the bone line stops this far outside the surface: the finger's own radius (~1 cm) then lies on it
const GAP = 0.012; // palm skin sits a little under the palm bone line

interface Chain { name: (typeof FING)[number]; bones: THREE.Bone[]; rest: THREE.Quaternion[]; axis: THREE.Vector3[]; max: number[]; tipK: number }
interface Hand {
  i: number; side: 'r' | 'l'; hand: THREE.Bone; arm: THREE.Bone; fore: THREE.Bone;
  chains: Chain[]; palmOff: THREE.Vector3; fl: THREE.Vector3; nl: THREE.Vector3; spreadSign: number;
  w: number; o: number; // smoothed grip / open weights
  rest: THREE.Quaternion; // neutral wrist (local)
  fingers: THREE.Vector3 | null; // where the fingers should point (world); else they keep their direction
  req: { w: number; open: number; ball: THREE.Vector3; ik: number; orient: number; n: THREE.Vector3 | null };
}

const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const _a = V(), _b = V(), _c = V(), _d = V(), _e = V(), _f = V(), _t2 = V(), _t3 = V(), _fa = V(), _fb = V(), _fz = V();
const _q1 = Q(), _q2 = Q(), _q3 = Q(), _q4 = Q(), _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4();

export class HandGrip {
  readonly hands: Hand[] = [];
  private chestBone: THREE.Bone; private fwdL = V(); private sideL = V(); // her chest's forward and right-to-left, in its own frame
  /** ball radius to wrap */
  radius = BALL_R;
  /** dev: always the two-handed grip */
  twoHand = false;

  constructor(private rig: CharacterRig) {
    rig.group.updateMatrixWorld(true);
    this.chestBone = rig.bone('spine_03');
    this.chestBone.getWorldQuaternion(_q1).invert();
    this.fwdL.set(0, 0, 1).applyQuaternion(_q1);
    this.sideL.copy(rig.bone('hand_l').getWorldPosition(_a)).sub(rig.bone('hand_r').getWorldPosition(_b)).normalize().applyQuaternion(_q1);
    ([[0, 'r'], [1, 'l']] as const).forEach(([i, sd]) => {
      const hand = rig.bone(`hand_${sd}`), chains: Chain[] = [];
      for (const f of FING) {
        const bones = [1, 2, 3].map((k) => rig.bones.get(`${f}_0${k}_${sd}`)).filter(Boolean) as THREE.Bone[];
        if (bones.length < 3) continue;
        const info = bones.map((b) => rig.fingers.find((x) => x.bone === b)!);
        if (info.some((x) => !x)) continue;
        chains.push({ name: f, bones, rest: info.map((x) => x.rest.clone()), axis: info.map((x) => x.axis.clone()), max: info.map((x) => x.max), tipK: 0.85 });
      }
      const H: Hand = {
        rest: hand.quaternion.clone(), fingers: null, i, side: sd, hand, arm: rig.bone(`upperarm_${sd}`), fore: rig.bone(`lowerarm_${sd}`), chains, palmOff: V(), fl: V(), nl: V(), spreadSign: 1, w: 0, o: 0,
        req: { w: 0, open: 0, ball: V(), ik: 0, orient: 1, n: null },
      };
      this.hands.push(H);
      // palm frame in the hand bone's local frame, measured at rest
      hand.getWorldQuaternion(_q1); _q2.copy(_q1).invert();
      const mid = rig.bone(`middle_01_${sd}`);
      _a.copy(mid.getWorldPosition(_b)).sub(hand.getWorldPosition(_c));
      H.fl.copy(_a).normalize().applyQuaternion(_q2);
      H.palmOff.copy(_a).multiplyScalar(0.5).applyQuaternion(_q2);
      const mc = chains.find((c) => c.name === 'middle')!;
      this.pose(mc, 0, 0, H); this.tip(mc, _d); const t0 = _d.clone(); this.pose(mc, 1, 0, H); this.tip(mc, _e);
      H.nl.copy(_e).sub(t0).applyQuaternion(_q2); H.nl.addScaledVector(H.fl, -H.nl.dot(H.fl)).normalize(); // palm side = the way fingers curl
      this.pose(mc, 0, 0, H);
      // which way of rotating about the palm normal fans the index finger towards the thumb?
      const ic = chains.find((c) => c.name === 'index')!, th = chains.find((c) => c.name === 'thumb');
      if (th) { this.pose(ic, 0, 0, H); this.tip(ic, _d); const d0 = _d.distanceTo(th.bones[0].getWorldPosition(_f)); this.pose(ic, 0, 0.2, H); this.tip(ic, _d); H.spreadSign = _d.distanceTo(th.bones[0].getWorldPosition(_f)) < d0 ? 1 : -1; this.pose(ic, 0, 0, H); }
    });
  }

  /** the hand wants to hold a ball at `ball` (world); ik: 0..1 how far the arm may move to put the palm on it; orient: 0..1 how far the palm turns to face it; n: unit vector from the ball to this palm (default: where the palm is now) */
  hold(i: number, ball: THREE.Vector3, w: number, ik = 0, orient = 1, n: THREE.Vector3 | null = null, fingers: THREE.Vector3 | null = null) {
    const H = this.hands[i], r = H.req; if (w <= r.w) return;
    H.fingers = fingers ? (H.fingers ?? V()).copy(fingers) : null;
    r.w = w; r.ball.copy(ball); r.ik = ik; r.orient = orient; r.n = n ? (r.n ?? V()).copy(n) : null;
  }
  /** fingers wide open (the moment before a catch) */
  open(i: number, w: number) { const r = this.hands[i].req; r.open = Math.max(r.open, w); }
  palm(i: number, out: THREE.Vector3) { const H = this.hands[i]; H.hand.updateWorldMatrix(true, false); return out.copy(H.palmOff).applyMatrix4(H.hand.matrixWorld); }

  /** set the hand's world rotation (fingers along `f`, palm along `nD`), giving most of the twist to the forearm: a wrist cannot twist */
  private wrist(H: Hand, f: THREE.Vector3, nD: THREE.Vector3, w: number) {
    const L = frame(H.fl, H.nl, _m1), W = frame2(f, nD, _m2);
    _q2.setFromRotationMatrix(W.multiply(L.invert()));
    H.hand.updateWorldMatrix(true, false); H.hand.getWorldQuaternion(_q1); _q1.slerp(_q2, w);
    H.fore.getWorldQuaternion(_q3); _q4.copy(_q3).invert().multiply(_q1).multiply(_q2.copy(H.rest).invert());
    const axis = _ck.copy(H.hand.position).normalize(), d = _q4.x * axis.x + _q4.y * axis.y + _q4.z * axis.z;
    let tw = 2 * Math.atan2(d, _q4.w); if (tw > Math.PI) tw -= 2 * Math.PI; else if (tw < -Math.PI) tw += 2 * Math.PI;
    H.fore.quaternion.multiply(_q2.setFromAxisAngle(axis, tw * 0.75)); // about its own axis: the wrist stays put
    H.fore.updateWorldMatrix(false, false); H.fore.getWorldQuaternion(_q3);
    H.hand.quaternion.copy(_q3.invert().multiply(_q1));
    H.hand.updateMatrixWorld(true);
  }

  /**
   * Carry a ball in one hand: pose the wrist (fingers carry on from the forearm, palm towards `n`) and write where the ball
   * then sits to `out`. The ball comes from the hand, so it can never float beside it. Call before hold()/apply().
   */
  cradle(i: number, n: THREE.Vector3, w: number, out: THREE.Vector3) {
    const H = this.hands[i]; H.hand.updateWorldMatrix(true, false);
    // fingers: along the forearm, tipped towards straight up; palm: as close to n as that allows
    const f = _ci.subVectors(H.hand.getWorldPosition(_cg), H.fore.getWorldPosition(_ch)).normalize().multiplyScalar(0.6); f.y += 0.4; f.normalize();
    this.wrist(H, f, _cj.copy(n).addScaledVector(f, -n.dot(f)).normalize(), w);
    H.hand.getWorldQuaternion(_q1);
    return this.palm(i, out).addScaledVector(_cl.copy(H.nl).applyQuaternion(_q1), this.radius + GAP);
  }

  /** where a caught ball is gathered to: just in front of her chest */
  chest(out: THREE.Vector3) {
    this.chestBone.updateWorldMatrix(true, false); this.chestBone.getWorldQuaternion(_q1);
    return this.chestBone.getWorldPosition(out).addScaledVector(_cl.copy(this.fwdL).applyQuaternion(_q1), 0.27).setY(out.y + 0.06);
  }
  /** both arms to the ball, palms on its two sides, fingers up and forward */
  clutch(ball: THREE.Vector3, w: number) {
    this.chestBone.getWorldQuaternion(_q1);
    const fwd = _cg.copy(this.fwdL).applyQuaternion(_q1), side = _ch.copy(this.sideL).applyQuaternion(_q1);
    const f = _ci.copy(fwd); f.y += 0.7; f.normalize();
    for (const i of [0, 1]) {
      const n = _cj.copy(side).multiplyScalar(i ? 1 : -1).addScaledVector(fwd, 0.15); n.y -= 0.35;
      this.hold(i, ball, w, 1, 1, n.normalize(), f);
    }
  }

  /** both palms around a ball between them; with the palms parted, the nearer one cups it */
  holdBall(ball: THREE.Vector3, w: number) {
    this.palm(0, _a); this.palm(1, _b);
    const apart = _a.distanceTo(_b);
    if (apart < 0.36 || this.twoHand) {
      _c.subVectors(_b, _a); if (_c.lengthSq() < 1e-6) _c.set(1, 0, 0); _c.normalize(); // right palm -> left palm
      this.hold(0, ball, w, 1, 1, _d.copy(_c).negate()); this.hold(1, ball, w, 1, 1, _c);
    } else {
      const k = _a.distanceTo(ball) < _b.distanceTo(ball) ? 0 : 1;
      this.hold(k, ball, w, 0, 0.8); // one hand: it stays where it is (the game places the ball from it); the palm turns to the ball, the fingers wrap
    }
  }

  // ---- finger chains
  private pose(c: Chain, f: number, spread: number, H: Hand) {
    c.bones.forEach((b, k) => {
      b.quaternion.copy(c.rest[k]).multiply(_q4.setFromAxisAngle(c.axis[k], c.max[k] * f));
      if (k === 0 && spread) b.quaternion.premultiply(_q3.setFromAxisAngle(H.nl, H.spreadSign * spread));
    });
    c.bones[0].updateMatrixWorld(true);
  }
  private tip(c: Chain, out: THREE.Vector3) {
    const [, b2, b3] = c.bones; b2.getWorldPosition(_t2); b3.getWorldPosition(out); return out.addScaledVector(_t3.subVectors(out, _t2), c.tipK);
  }

  /** advance the smoothed weights and fit the hands (call last: after rig.update, the clip layer, IK and physics) */
  apply(dt: number) {
    for (const H of this.hands) {
      const r = H.req;
      H.w += (r.w - H.w) * (1 - Math.exp(-dt * (r.w > H.w ? 16 : 11)));
      H.o += (r.open - H.o) * (1 - Math.exp(-dt * 22));
      const w = H.w, o = H.o, ball = r.ball, ik = r.ik, orient = r.orient, nIn = r.n;
      r.w = 0; r.open = 0;
      if (o > 0.01 && w < 0.5) this.openHand(H, o * (1 - w));
      if (w < 0.01) continue;
      const R = this.radius;
      // palm position and the direction from the ball to it
      H.hand.updateWorldMatrix(true, false);
      const palm = _a.copy(H.palmOff).applyMatrix4(H.hand.matrixWorld);
      const nOut = _b.copy(nIn ?? _e.subVectors(palm, ball));
      if (nOut.lengthSq() < 1e-8) nOut.set(0, 1, 0); nOut.normalize();
      // orientation: palm normal -> towards the ball, fingers where asked or as they are (projected)
      H.hand.getWorldQuaternion(_q1);
      const nD = _c.copy(nOut).negate(), fCur = H.fingers ? _d.copy(H.fingers) : _d.copy(H.fl).applyQuaternion(_q1);
      fCur.addScaledVector(nD, -fCur.dot(nD)); if (fCur.lengthSq() < 1e-6) fCur.set(0, 1, 0).addScaledVector(nD, -nD.y); fCur.normalize();
      const L = frame(H.fl, H.nl, _m1), W = frame2(fCur, nD, _m2);
      _q2.setFromRotationMatrix(W.multiply(L.invert())); // desired hand world rotation
      // arm: put the palm on the surface (R + the palm skin) along nOut
      if (ik > 0.01) {
        const palmT = _e.copy(ball).addScaledVector(nOut, R + GAP);
        const bonePos = palmT.sub(_f.copy(H.palmOff).applyQuaternion(_q2));
        solveLimb(H.arm, H.fore, H.hand, bonePos, w * ik);
      }
      this.wrist(H, fCur, nD, w * orient);
      // fingers: curl each chain until its tip touches the ball
      for (const c of H.chains) {
        const sp = SPREAD[c.name];
        for (let k = 0; k < 3; k++) _qs[k].copy(c.bones[k].quaternion);
        let lo = 0, hi = 1.15, f = hi;
        this.pose(c, 0, sp, H); this.tip(c, _a);
        if (_a.distanceTo(ball) <= R + PAD) f = 0;
        else {
          this.pose(c, hi, sp, H); this.tip(c, _a);
          if (_a.distanceTo(ball) > R + PAD) f = hi; // cannot reach it
          else { for (let it = 0; it < 9; it++) { const m = (lo + hi) / 2; this.pose(c, m, sp, H); this.tip(c, _a); if (_a.distanceTo(ball) > R + PAD) lo = m; else hi = m; } f = hi; }
        }
        (c as Chain & { dbg?: string }).dbg = `f=${f.toFixed(2)}`;
        // blend from the pose the rig gave the finger to the fitted one
        this.pose(c, f, sp, H);
        c.bones.forEach((b, k) => { const cur = _qs[k]; _q4.copy(b.quaternion); b.quaternion.copy(cur).slerp(_q4, w); });
        c.bones[0].updateMatrixWorld(true);
      }
    }
  }
  private openHand(H: Hand, o: number) {
    for (const c of H.chains) {
      for (let k = 0; k < 3; k++) _qs[k].copy(c.bones[k].quaternion);
      this.pose(c, -0.08, SPREAD[c.name] * 1.7 + (c.name === 'thumb' ? 0.15 : 0), H);
      c.bones.forEach((b, k) => { _q4.copy(b.quaternion); b.quaternion.copy(_qs[k]).slerp(_q4, o); });
      c.bones[0].updateMatrixWorld(true);
    }
  }
}
const _qs = [Q(), Q(), Q()];
const _cf = V(), _cg = V(), _ch = V(), _ci = V(), _cj = V(), _ck = V(), _cl = V();
/** orthonormal frame (x = f, y = n made perpendicular, z = x cross y) as a rotation matrix */
function frame(f: THREE.Vector3, n: THREE.Vector3, out: THREE.Matrix4) { return frame2(_fa.copy(f).normalize(), _fb.copy(n).addScaledVector(f, -n.dot(f)).normalize(), out); }
function frame2(x: THREE.Vector3, y: THREE.Vector3, out: THREE.Matrix4) { return out.makeBasis(x, y, _fz.crossVectors(x, y)); }
void clamp; void smooth;
