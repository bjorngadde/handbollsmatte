import * as THREE from 'three';
import { BALL_READY, CAM_HOME, SHOOTER_SPOT } from './constants';

/*
 * The camera director: a TV-style camera operator. The game tells it what is happening (set a shot),
 * it moves the camera with critically damped springs, or cuts. Everything is in world metres.
 */

export type Shot =
  | 'home' // behind the shooter at the 7 m mark, breathing handheld drift
  | 'drag' // player is lining up: push in a touch, tense
  | 'flight' // ball released: follow it partway
  | 'netcam' // cut: behind the goal, looking out through the net (goals)
  | 'keeper' // cut: close-up of the keeper's reaction (saves)
  | 'push' // slow push in on the keeper (laugh / tease while the player thinks)
  | 'intro' // match start: crane down from high over the court in an arc, landing on the home shot
  | 'orbit'; // corner goal: sweep from behind the goal round to the front, circling the ball in the net

interface Ctx { ball: THREE.Vector3; keeper: THREE.Vector3; head: THREE.Vector3; time: number }

const v = () => new THREE.Vector3();
const smoother = (t: number) => { t = THREE.MathUtils.clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
export const INTRO_SECONDS = 4.2;

/** Implicit critically damped spring, stable at any dt. */
function spring(x: THREE.Vector3, vel: THREE.Vector3, target: THREE.Vector3, w: number, dt: number) {
  const f = 1 + 2 * dt * w, w2 = w * w, det = f + dt * dt * w2;
  for (const k of ['x', 'y', 'z'] as const) {
    const nx = (f * x[k] + dt * vel[k] + dt * dt * w2 * target[k]) / det;
    vel[k] = (vel[k] + dt * w2 * (target[k] - x[k])) / det;
    x[k] = nx;
  }
}

export type View = 'fp' | 'tp'; // first person (the shooter's eyes) or third person (over the shooter's shoulder)

/** Home camera per view. Third person: behind and right of the shooter, over her throwing shoulder. */
export const HOME: Record<View, { pos: THREE.Vector3; look: THREE.Vector3 }> = {
  fp: CAM_HOME,
  tp: { pos: SHOOTER_SPOT.clone().add(new THREE.Vector3(0.5, 2.35, 3.3)), look: new THREE.Vector3(0.0, 0.8, 0) },
};

export class Director {
  shot: Shot = 'home';
  private home = CAM_HOME;
  shotT = 0;
  side = 1; // which side cut-aways favour
  private pos = CAM_HOME.pos.clone();
  private look = CAM_HOME.look.clone();

  constructor(view: View = 'fp') {
    this.home = HOME[view];
    this.pos.copy(this.home.pos); this.look.copy(this.home.look);
  }
  private pv = v();
  private lv = v();
  private fov = 40;
  private fv = 0;
  private tPos = v();
  private tLook = v();
  private shake = 0;
  private aspect = 0.75;

  set(shot: Shot, cut = false, side?: number) {
    if (shot === this.shot && !cut) return;
    this.shot = shot; this.shotT = 0;
    if (side !== undefined) this.side = side;
    this.cut = cut;
  }
  private cut = false;
  private track = false; // path shots place the camera exactly instead of springing towards it
  private introPath = new THREE.CubicBezierCurve3(new THREE.Vector3(-7, 9, 25), new THREE.Vector3(7, 6.5, 18), new THREE.Vector3(3.5, 3.4, 13.5), v());

  bump(amount: number) { this.shake = Math.min(1, this.shake + amount); }

  /** Vertical fov that keeps the goal plus some margin across the frame in narrow portrait views. */
  private homeFov() {
    const half = Math.atan(2.25 / this.home.pos.z);
    const vf = 2 * Math.atan(Math.tan(half) / this.aspect) * THREE.MathUtils.RAD2DEG;
    return THREE.MathUtils.clamp(vf, 34, 58);
  }

  private target(c: Ctx) {
    const t = this.shotT, s = this.side;
    let w = 3, fov = this.homeFov();
    this.track = false;
    switch (this.shot) {
      case 'intro': {
        // a crane: high over the centre line, down and round in an arc, landing exactly on the home shot
        const k = smoother(t / INTRO_SECONDS), h = this.home;
        this.introPath.v3.copy(h.pos);
        this.introPath.getPoint(k, this.tPos);
        this.tLook.set(0, 1.6, 9).lerp(h.look, smoother(t / (INTRO_SECONDS * 0.8)));
        fov = THREE.MathUtils.lerp(62, fov, k);
        this.track = true;
        if (t >= INTRO_SECONDS) this.set('home');
        break;
      }
      case 'orbit': {
        // round the goal from behind-the-net on the ball's side to a low front three-quarter on the other side
        const k = smoother(t / 1.9);
        const a = s * THREE.MathUtils.lerp(2.35, -0.75, k); // angle about the goal, 0 = straight out at the shooter
        const r = THREE.MathUtils.lerp(3.6, 4.4, k);
        const cx = c.ball.x * 0.4, cz = -0.25;
        this.tPos.set(cx + Math.sin(a) * r, THREE.MathUtils.lerp(1.3, 1.75, k), cz + Math.cos(a) * r);
        this.tLook.set(cx, 0.95, cz);
        fov = 50; this.track = true;
        break;
      }
      case 'home':
      case 'drag': {
        const tall = THREE.MathUtils.clamp((0.75 - this.aspect) / 0.3, 0, 1); // 0 at 3:4, 1 at ~1:2
        this.tPos.copy(this.home.pos);
        this.tLook.copy(this.home.look);
        // tall screens: look a little lower so the goal sits in the upper half and the ball stays in view
        this.tLook.y -= 0.2 * tall;
        if (this.shot === 'drag') { this.tPos.z -= 0.4; this.tPos.y -= 0.06; fov -= 2.5; w = 2.2; }
        // handheld breathing
        this.tPos.x += Math.sin(c.time * 0.63) * 0.035 + Math.sin(c.time * 1.71) * 0.012;
        this.tPos.y += Math.sin(c.time * 0.82) * 0.02;
        this.tLook.x += Math.sin(c.time * 0.47 + 1) * 0.04;
        break;
      }
      case 'flight': {
        // dolly forward after the ball and turn towards it, but never lose the goal
        const k = THREE.MathUtils.clamp((BALL_READY.z - c.ball.z) / BALL_READY.z, 0, 1);
        const h = this.home;
        this.tPos.set(h.pos.x * (1 - 0.5 * k) + c.ball.x * 0.18, h.pos.y - 0.1 * k, h.pos.z - 2.0 * k);
        this.tLook.copy(h.look).lerp(c.ball, 0.3);
        fov -= 4 * k; w = 4.5;
        break;
      }
      case 'netcam': {
        // behind the goal on the ball's side, looking back out through the net at the ball and the keeper; slow drift
        const d = Math.min(1, t / 2.5);
        this.tPos.set(s * (1.9 - 0.3 * d), 1.15 - 0.1 * d, -2.9 + 0.35 * d);
        this.tLook.set(c.ball.x * 0.5, 0.85, 1.5);
        fov = 52; w = 1.6;
        break;
      }
      case 'keeper': {
        // front three-quarter close-up of the keeper's face, arcing slowly round her while it pushes in
        const d = smoother(t / 2.2), a = s * (0.5 - 0.42 * d), r = 3.15 - 0.6 * d;
        this.tPos.set(c.keeper.x + Math.sin(a) * r, 1.6 + 0.1 * d, c.keeper.z + Math.cos(a) * r);
        this.tLook.set(c.keeper.x, c.head.y - 0.62, c.keeper.z); // face in the upper third, clear of the result banner
        fov = 40; w = 2.2;
        break;
      }
      case 'push': {
        this.tPos.set(c.keeper.x * 0.4, 1.5, 6.2);
        this.tLook.set(c.keeper.x, Math.max(0.9, c.head.y - 0.6), c.keeper.z);
        fov = Math.min(fov, 40); w = 1.4;
        break;
      }
    }
    return { w, fov };
  }

  update(dt: number, c: Ctx, aspect: number) {
    this.aspect = aspect;
    this.shotT += dt;
    const { w, fov } = this.target(c);
    if (this.cut || this.track) {
      this.pos.copy(this.tPos); this.look.copy(this.tLook); this.fov = fov;
      this.pv.set(0, 0, 0); this.lv.set(0, 0, 0); this.fv = 0; this.cut = false;
    } else {
      spring(this.pos, this.pv, this.tPos, w, dt);
      spring(this.look, this.lv, this.tLook, w * 1.2, dt);
      const f = 1 + 2 * dt * w, det = f + dt * dt * w * w;
      const nf = (f * this.fov + dt * this.fv + dt * dt * w * w * fov) / det;
      this.fv = (this.fv + dt * w * w * (fov - this.fov)) / det; this.fov = nf;
    }
    this.shake = Math.max(0, this.shake - dt * 2.2);
  }

  apply(cam: THREE.PerspectiveCamera, time: number) {
    const s = this.shake * this.shake * 0.06;
    cam.position.set(
      this.pos.x + s * Math.sin(time * 71),
      this.pos.y + s * Math.sin(time * 53 + 1),
      this.pos.z,
    );
    cam.lookAt(this.look);
    if (Math.abs(cam.fov - this.fov) > 1e-3) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
  }
}
