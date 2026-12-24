import * as THREE from 'three';

/**
 * Spring bones (VRM / "dynamic bones" style) for the `spring_*` bones of the MPFB characters.
 * Each chain is a list of points (the bone heads plus a tail point) integrated with Verlet in world space: the inertia comes for free from the
 * parent's motion, stiffness pulls each segment back to its rest direction (relative to the already-simulated parent segment), drag damps it,
 * gravity sags it, and sphere/capsule colliders keep it out of the head, shoulders, hips and thighs.
 * Runs on a fixed substep, is stable at any dt (implicit-clamped stiffness, length constraints) and resets on teleports.
 * No `spring_*` bones in the model = no-op.
 */

export interface SpringTuning {
  /** angular frequency of the pull back to the rest pose (rad/s); the tip is softer */
  stiffness: number;
  /** velocity damping per second */
  drag: number;
  /** extra downward acceleration (m/s^2, character scale) */
  gravity: number;
  /** max swing of a segment away from its rest direction (rad) */
  maxAngle: number;
  /** tip softness: stiffness is scaled by (1 - soft * i / (n - 1)) */
  soft: number;
  /** tail length of a single-bone chain (m, character scale) */
  tail: number;
  /** collision radius added to the points (m, character scale) */
  radius: number;
}
export const TUNING: Record<'hair' | 'hem' | 'shorts' | 'sleeve', SpringTuning> = {
  hair: { stiffness: 15, drag: 3.2, gravity: 5, maxAngle: 1.25, soft: 0.45, tail: 0.1, radius: 0.015 },
  hem: { stiffness: 20, drag: 5, gravity: 3, maxAngle: 0.9, soft: 0, tail: 0.1, radius: 0.02 },
  // no wider than the gap between cloth and thigh
  shorts: { stiffness: 30, drag: 8, gravity: 1.5, maxAngle: 0.2, soft: 0, tail: 0.08, radius: 0.015 },
  // gravity does most of the work here: the opening sags towards the floor whichever way the arm points
  sleeve: { stiffness: 19, drag: 7, gravity: 8, maxAngle: 0.35, soft: 0, tail: 0.08, radius: 0.01 },
};
const kindOf = (name: string): keyof typeof TUNING => (name.includes('hair') ? 'hair' : name.includes('shorts') ? 'shorts' : name.includes('sleeve') ? 'sleeve' : 'hem');

/** A collider in a bone's rest frame (character axes: x right, y up, z forward; metres at character scale 1). */
export interface SpringCollider { bone: string; a: [number, number, number]; b?: [number, number, number]; r: number; }
/** Default colliders, matching the keeper's capsule fit (head, shoulders, torso, hips, thighs). */
export const DEFAULT_COLLIDERS: SpringCollider[] = [
  { bone: 'head', a: [0, 0.095, 0.02], r: 0.1 },
  { bone: 'neck_01', a: [0, 0, 0], b: [0, 0.07, 0], r: 0.055 },
  { bone: 'clavicle_l', a: [0, 0, 0], b: [0.12, 0, 0], r: 0.065 },
  { bone: 'clavicle_r', a: [0, 0, 0], b: [-0.12, 0, 0], r: 0.065 },
  { bone: 'upperarm_l', a: [0, 0, 0], r: 0.06 },
  { bone: 'upperarm_r', a: [0, 0, 0], r: 0.06 },
  { bone: 'spine_03', a: [0, -0.05, 0], b: [0, 0.14, -0.01], r: 0.15 },
  { bone: 'spine_01', a: [0, -0.02, 0], b: [0, 0.14, 0], r: 0.14 },
  { bone: 'pelvis', a: [-0.1, 0, 0], b: [0.1, 0, 0], r: 0.115 },
  { bone: 'thigh_l', a: [0, 0, 0], r: 0.09 },
  { bone: 'thigh_r', a: [0, 0, 0], r: 0.09 },
];
/** thigh capsules need the knee: resolved by name at init */
const THIGH_END: Record<string, string> = { thigh_l: 'calf_l', thigh_r: 'calf_r' };

interface Col { bone: THREE.Object3D; la: THREE.Vector3; lb: THREE.Vector3 | null; r: number; wa: THREE.Vector3; wb: THREE.Vector3; end: THREE.Object3D | null }
interface Seg { bone: THREE.Bone; restQ: THREE.Quaternion; axis: THREE.Vector3; len: number; rcol: Float32Array }
interface Chain {
  segs: Seg[]; tune: SpringTuning;
  p: THREE.Vector3[]; prev: THREE.Vector3[]; // n+1 world points; p[0] follows the parent
  parent: THREE.Object3D;
  pq: THREE.Quaternion; pqPrev: THREE.Quaternion; p0: THREE.Vector3; p0Prev: THREE.Vector3; // parent frame this frame / last frame
  q: THREE.Quaternion[]; ready: boolean;
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();
const _pq = new THREE.Quaternion(), _p0 = new THREE.Vector3();

export class SpringBones {
  readonly chains: Chain[] = [];
  private cols: Col[] = [];
  /** fixed substep (s) and the cap on substeps per frame */
  step = 1 / 120; maxSteps = 6;
  /** teleport threshold: a spring root moving farther than this (m) in one frame resets the chains */
  teleport = 0.8;
  enabled = true;
  private acc = 0;
  private scale: number;
  constructor(private root: THREE.Object3D, scale = 1, private colliders: SpringCollider[] = DEFAULT_COLLIDERS) {
    this.scale = scale; this.rebuild();
  }
  get count() { return this.chains.length; }
  has(prefix: string) { return this.chains.some((c) => c.segs[0].bone.name.startsWith(prefix)); }

  /** (re)scan the model for spring_* bones. Call again after adding bones at runtime. */
  rebuild() {
    this.chains.length = 0; this.cols.length = 0;
    const bones: THREE.Bone[] = []; const named = new Map<string, THREE.Object3D>();
    this.root.traverse((o) => { named.set(o.name, o); if ((o as THREE.Bone).isBone && o.name.startsWith('spring_')) bones.push(o as THREE.Bone); });
    if (!bones.length) return;
    const isSpring = (o: THREE.Object3D | null): o is THREE.Bone => !!o && (o as THREE.Bone).isBone && o.name.startsWith('spring_');
    this.root.updateMatrixWorld(true);
    // colliders (bone rest frame = rest world orientation of the bone)
    for (const c of this.colliders) {
      const bone = named.get(c.bone); if (!bone) continue;
      const iq = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
      const la = new THREE.Vector3(...c.a).applyQuaternion(iq);
      let lb: THREE.Vector3 | null = c.b ? new THREE.Vector3(...c.b).applyQuaternion(iq) : null;
      const end = THIGH_END[c.bone] ? named.get(THIGH_END[c.bone]) ?? null : null;
      if (end) lb = null;
      this.cols.push({ bone, la, lb, r: c.r, wa: new THREE.Vector3(), wb: new THREE.Vector3(), end });
    }
    for (const root of bones) {
      if (isSpring(root.parent)) continue;
      const segs: Seg[] = []; let b: THREE.Bone | null = root;
      while (b) {
        const next: THREE.Bone | undefined = b.children.find(isSpring);
        const pos = b.getWorldPosition(new THREE.Vector3());
        let len: number; const axis = new THREE.Vector3();
        if (next) { len = next.getWorldPosition(_a).distanceTo(pos); axis.copy(next.position).normalize(); }
        else {
          // leaf: hang straight down in the rest pose (hem, shorts) or continue along the chain (hair)
          const kind = kindOf(root.name); len = TUNING[kind].tail * this.scale;
          const dir = kind === 'hair' && segs.length ? _b.copy(pos).sub(segs[segs.length - 1].bone.getWorldPosition(_c)).normalize() : _b.set(0, -1, 0);
          axis.copy(dir).applyQuaternion(b.getWorldQuaternion(_q).invert());
        }
        segs.push({ bone: b, restQ: b.quaternion.clone(), axis, len: Math.max(len, 1e-4), rcol: new Float32Array(this.cols.length) });
        b = next ?? null;
      }
      const n = segs.length, parent = root.parent!;
      const ch: Chain = { segs, tune: TUNING[kindOf(root.name)], parent, p: [], prev: [], q: [], pq: new THREE.Quaternion(), pqPrev: new THREE.Quaternion(), p0: new THREE.Vector3(), p0Prev: new THREE.Vector3(), ready: false };
      for (let i = 0; i <= n; i++) { ch.p.push(new THREE.Vector3()); ch.prev.push(new THREE.Vector3()); if (i < n) ch.q.push(new THREE.Quaternion()); }
      this.chains.push(ch);
      this.snapToRest(ch);
      // rest-safe collision radius per point/collider: never push a point farther out than where it rests
      for (let i = 0; i < n; i++) { this.updateCols(); for (let k = 0; k < this.cols.length; k++) segs[i].rcol[k] = this.axisDist(ch.p[i + 1], this.cols[k]) - 0.002; }
    }
  }

  /** Forget all motion: the chains snap to their rest pose (after a teleport, a reset or a pose change). */
  reset() { for (const c of this.chains) c.ready = false; this.acc = 0; }

  private snapToRest(ch: Chain) {
    ch.parent.updateWorldMatrix(true, false);
    const pq = ch.parent.getWorldQuaternion(ch.pq);
    ch.p[0].copy(ch.segs[0].bone.getWorldPosition(_a));
    let Q = _q2.copy(pq);
    for (let i = 0; i < ch.segs.length; i++) {
      const s = ch.segs[i]; Q = _q2.multiply(s.restQ);
      ch.p[i + 1].copy(ch.p[i]).addScaledVector(_a.copy(s.axis).applyQuaternion(Q), s.len);
    }
    for (let i = 0; i <= ch.segs.length; i++) ch.prev[i].copy(ch.p[i]);
    ch.pqPrev.copy(ch.pq); ch.p0Prev.copy(ch.p[0]); ch.p0.copy(ch.p[0]); ch.ready = true;
  }

  private updateCols() {
    for (const c of this.cols) {
      c.bone.matrixWorld.decompose(_d, _q, _s);
      c.wa.copy(c.la).applyQuaternion(_q).add(_d);
      if (c.end) c.end.getWorldPosition(c.wb); else if (c.lb) c.wb.copy(c.lb).applyQuaternion(_q).add(_d); else c.wb.copy(c.wa);
    }
  }
  private axisDist(p: THREE.Vector3, c: Col) {
    _a.subVectors(c.wb, c.wa); const l2 = _a.lengthSq(); const t = l2 > 1e-12 ? THREE.MathUtils.clamp(_b.subVectors(p, c.wa).dot(_a) / l2, 0, 1) : 0;
    return _c.copy(c.wa).addScaledVector(_a, t).distanceTo(p);
  }

  /** Run after the character pose is final (rig.update, hit reactions). */
  update(dt: number) {
    if (!this.enabled || !this.chains.length || !(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    // spring bones back to rest, then refresh the world matrices from the final pose
    for (const ch of this.chains) for (const s of ch.segs) s.bone.quaternion.copy(s.restQ);
    this.root.updateMatrixWorld(true);
    this.updateCols();
    // new parent frames; a big jump of the chain root resets it
    for (const ch of this.chains) {
      ch.p0Prev.copy(ch.p0); ch.pqPrev.copy(ch.pq);
      ch.segs[0].bone.getWorldPosition(ch.p0); ch.parent.matrixWorld.decompose(_d, ch.pq, _s);
      if (!ch.ready || ch.p0.distanceTo(ch.p0Prev) > this.teleport * this.scale) { this.snapToRest(ch); }
    }
    this.acc += dt;
    let n = Math.floor(this.acc / this.step); if (n > this.maxSteps) { n = this.maxSteps; this.acc = 0; } else this.acc -= n * this.step;
    for (let s = 1; s <= n; s++) for (const ch of this.chains) this.integrate(ch, this.step, s / n);
    if (n === 0) for (const ch of this.chains) this.integrate(ch, 0, 1);
    for (const ch of this.chains) this.write(ch);
  }

  private integrate(ch: Chain, h: number, alpha: number) {
    const T = ch.tune, segs = ch.segs, n = segs.length, sc = this.scale;
    // the parent's frame interpolated over the frame so a substep sees a smoothly moving root
    ch.p[0].lerpVectors(ch.p0Prev, ch.p0, alpha); _pq.slerpQuaternions(ch.pqPrev, ch.pq, alpha);
    let Q: THREE.Quaternion;
    const g = T.gravity * sc, damp = Math.exp(-T.drag * h);
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      const parentQ = i === 0 ? _pq : ch.q[i - 1];
      Q = ch.q[i].copy(parentQ).multiply(s.restQ); // rest world orientation given the simulated parent
      const rest = _e.copy(s.axis).applyQuaternion(Q); // rest direction
      const head = ch.p[i], tail = ch.p[i + 1], prev = ch.prev[i + 1];
      if (h > 0) {
        const w = T.stiffness * (1 - T.soft * (n > 1 ? i / (n - 1) : 0)), k = Math.min(1, w * w * h * h);
        const vel = _a.subVectors(tail, prev).multiplyScalar(damp);
        prev.copy(tail);
        tail.add(vel);
        _b.copy(head).addScaledVector(rest, s.len); // rest tail position
        tail.addScaledVector(_c.subVectors(_b, tail), k);
        tail.y -= g * h * h;
      }
      // keep the segment length, limit the swing from the rest direction
      _a.subVectors(tail, head); let l = _a.length(); if (l < 1e-6) _a.copy(rest); else _a.divideScalar(l);
      const ang = Math.acos(THREE.MathUtils.clamp(_a.dot(rest), -1, 1));
      if (ang > T.maxAngle) { _c.crossVectors(rest, _a); if (_c.lengthSq() < 1e-12) _c.set(1, 0, 0); _c.normalize(); _a.copy(rest).applyAxisAngle(_c, T.maxAngle); }
      tail.copy(head).addScaledVector(_a, s.len);
      // colliders push the point out along the normal, then the length is restored
      for (let k = 0; k < this.cols.length; k++) {
        const c = this.cols[k], rr = Math.min((c.r + T.radius) * sc, s.rcol[k]); // rest-safe: never farther out than where the point rests
        _b.subVectors(c.wb, c.wa); const l2 = _b.lengthSq();
        const t = l2 > 1e-12 ? THREE.MathUtils.clamp(_c.subVectors(tail, c.wa).dot(_b) / l2, 0, 1) : 0;
        _d.copy(c.wa).addScaledVector(_b, t); _c.subVectors(tail, _d); const d = _c.length();
        if (d < rr) { if (d < 1e-6) _c.set(0, 0, 1); else _c.divideScalar(d); tail.copy(_d).addScaledVector(_c, rr); }
      }
      _a.subVectors(tail, head); l = _a.length(); if (l > 1e-6) tail.copy(head).addScaledVector(_a, s.len / l);
      // orientation of this segment for the next one
      _a.subVectors(tail, head).normalize();
      Q.premultiply(_q.setFromUnitVectors(rest, _a));
    }
  }

  private write(ch: Chain) {
    for (let i = 0; i < ch.segs.length; i++) {
      const s = ch.segs[i], parentQ = i === 0 ? ch.pq : ch.q[i - 1];
      s.bone.quaternion.copy(_q.copy(parentQ).invert().multiply(ch.q[i]));
      s.bone.updateMatrixWorld(false);
    }
  }
}

/**
 * Lab helper: adds synthetic spring chains to a character that has none (hair under the head, hem bones under the spine/pelvis, shorts under the thighs),
 * with a visible marker per bone. Returns a remover.
 */
export function addTestChains(root: THREE.Object3D, scale: number): () => void {
  const added: THREE.Object3D[] = [];
  const find = (n: string) => root.getObjectByName(n) as THREE.Bone | undefined;
  root.updateMatrixWorld(true);
  const bone = (name: string, parent: THREE.Object3D, wpos: THREE.Vector3) => {
    const b = new THREE.Bone(); b.name = name; parent.add(b); parent.updateWorldMatrix(true, false);
    b.position.copy(parent.worldToLocal(wpos.clone())); added.push(b); return b;
  };
  const mark = (b: THREE.Bone, len: number, color: number) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.012 * scale, 0.02 * scale, 1, 8, 1, true), new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
    m.name = 'springMarker'; m.userData.len = len; m.userData.world = true; b.add(m); added.push(m);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03 * scale, 10, 8), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.3 })); tip.userData.tip = true; b.add(tip); added.push(tip);
  };
  const head = find('head'), p = new THREE.Vector3();
  if (head && !root.getObjectByName('spring_hair_01')) {
    head.getWorldPosition(p); p.add(new THREE.Vector3(0, 0.1 * scale, -0.09 * scale));
    let parent: THREE.Object3D = head, pos = p.clone();
    for (let i = 1; i <= 4; i++) { const b = bone(`spring_hair_0${i}`, parent, pos); mark(b, 0.07 * scale, 0xff4fa0); parent = b; pos = pos.clone().add(new THREE.Vector3(0, -0.07 * scale, -0.01 * scale)); }
  }
  const hem: [string, string, number, number][] = [['f', 'spine_01', 0, 0.17], ['b', 'spine_01', 0, -0.15], ['l', 'spine_01', 0.16, 0], ['r', 'spine_01', -0.16, 0]];
  let ownHem = false; root.traverse((o) => { ownHem ||= o.name.startsWith('spring_hem_'); });
  if (!ownHem) for (const [s, par, x, z] of hem) {
    const pb = find(par); if (!pb || root.getObjectByName(`spring_hem_${s}`)) continue;
    pb.getWorldPosition(p); p.add(new THREE.Vector3(x * scale, 0.02 * scale, z * scale)); const b = bone(`spring_hem_${s}`, pb, p); mark(b, 0.1 * scale, 0x4fd0ff);
  }
  for (const s of ['l', 'r']) {
    const pb = find(`thigh_${s}`); if (!pb || root.getObjectByName(`spring_shorts_${s}`)) continue;
    pb.getWorldPosition(p); p.add(new THREE.Vector3((s === 'l' ? 0.07 : -0.07) * scale, -0.18 * scale, 0)); const b = bone(`spring_shorts_${s}`, pb, p); mark(b, 0.08 * scale, 0xffe14f);
  }
  // markers: stretch each cylinder along the bone's rest axis (down for leaves, toward the child otherwise)
  for (const o of added) {
    if (o.name !== 'springMarker') continue; const m = o as THREE.Mesh, b = m.parent as THREE.Bone, len = m.userData.len as number;
    const child = b.children.find((c) => (c as THREE.Bone).isBone) as THREE.Bone | undefined;
    const dir = child ? child.position.clone() : b.worldToLocal(b.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -len, 0)));
    const L = dir.length(); m.scale.set(1, L, 1); m.position.copy(dir).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    // tip sphere at the end
    const tip = added.find((t) => t.userData.tip && t.parent === b); if (tip && !child) tip.position.copy(dir);
    if (tip && child) tip.position.set(0, 0, 0);
  }
  return () => { for (const o of added) o.parent?.remove(o); };
}
