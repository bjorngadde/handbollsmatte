import * as THREE from 'three';
import { loadCharacter } from './load';
import { clamp, smooth } from './math';
import type { CharacterRig } from './rig';

/*
 * Clip layer: captured motion for the body, on top of / under the procedural pose.
 *
 * Design: the clips live on the same 53-bone `game_engine` skeleton as the characters, so a clip pose is just a set of local bone
 * quaternions plus a pelvis position. CharacterRig.update() first writes the procedural pose onto the bones (brain -> IK -> bone rotations);
 * ClipLayer.update() then blends the clip over it per bone group (slerp by a weight per group). This keeps every procedural layer
 * (IK, look, secondary motion, face, fingers) alive where the weight is < 1, and lets a weight of 1 hand a body part to the clip completely.
 * (Converting clips into the procedural pose channels instead would lose twist, spine detail and anything the 2-bone IK cannot express.)
 * A clip never starts with a pop: the pose it replaces is captured and decays away as a local-rotation offset (inertialisation),
 * so any handover is continuous over `blend` seconds. After the blend: ground clamp (nothing sinks into the floor) and foot locking
 * (feet that are planted in the clip stay put in the world while the root moves).
 */

export type ClipCategory = 'throw' | 'land' | 'getup' | 'idle' | 'react' | 'save' | 'celebrate' | 'fall' | 'step';
export interface ClipInfo { reach?: [number, number, number]; category: ClipCategory; side: 'l' | 'r' | 'c'; frames: number; fps: number; contact?: number; loop: boolean; rootMotion: boolean; source: string }
export type Manifest = Record<string, ClipInfo>;
export type Group = 'pelvis' | 'spine' | 'head' | 'armL' | 'armR' | 'legL' | 'legR';
export const GROUPS: Group[] = ['pelvis', 'spine', 'head', 'armL', 'armR', 'legL', 'legR'];

export function groupOf(n: string): Group | null {
  if (n === 'pelvis') return 'pelvis';
  if (n.startsWith('spine_')) return 'spine';
  if (n === 'neck_01' || n === 'head') return 'head';
  const m = /^(clavicle|upperarm|lowerarm|hand|thigh|calf|foot|ball)_([lr])$/.exec(n);
  if (!m) return null;
  const arm = m[1] === 'clavicle' || m[1] === 'upperarm' || m[1] === 'lowerarm' || m[1] === 'hand';
  return (arm ? (m[2] === 'l' ? 'armL' : 'armR') : m[2] === 'l' ? 'legL' : 'legR') as Group;
}
const swapSide = (n: string) => (n.endsWith('_l') ? n.slice(0, -2) + '_r' : n.endsWith('_r') ? n.slice(0, -2) + '_l' : n);

const V3 = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();

/** Rest hierarchy of a skeleton (parents first), used by the library for mirroring and contact analysis, and by a layer for retargeting. */
export class RestPose {
  names: string[] = []; parent: number[] = []; q: THREE.Quaternion[] = []; p: THREE.Vector3[] = []; wq: THREE.Quaternion[] = [];
  idx = new Map<string, number>();
  rootQ = Q();
  constructor(rootBone: THREE.Object3D) {
    const walk = (o: THREE.Object3D, par: number) => {
      if (!(o as THREE.Bone).isBone) return;
      const i = this.names.length; this.names.push(o.name); this.parent.push(par); this.q.push(o.quaternion.clone()); this.p.push(o.position.clone()); this.idx.set(o.name, i);
      this.wq.push(par < 0 ? o.quaternion.clone() : this.wq[par].clone().multiply(o.quaternion));
      o.children.forEach((c) => walk(c, i));
    };
    walk(rootBone, -1);
    this.rootQ.copy(this.wq[0]);
  }
}

/** One captured clip, resampled to fixed fps: local quaternions of the driven bones + pelvis position in the Root frame. */
export class Clip {
  readonly dur: number;
  /** per frame, per foot (0 = left, 1 = right): 1 where the foot is planted in the clip */
  plant: Uint8Array = new Uint8Array(0);
  /** heading (world yaw, rad, 0 = +z) of the body at the first / last frame: torso direction when lying, facing when upright */
  yawStart = 0; yawEnd = 0;
  /** first time (s) the pelvis is above `riseH` of the standing height after starting low (get-ups), else 0 */
  riseT = 0;
  /** frame (and hand: 0 = left, 1 = right) of the peak hand speed: the release of a throw */
  peakFrame = 0; peakHand = 1;
  /** how the body lies at the first / last frame, pelvis height there (m), and the pelvis' world travel (x = her left, z = forward) from frame 0 to the contact frame / the end */
  /** world hand positions at the contact frame (x = her left, relative to the pelvis at frame 0 in x / z; y absolute): left, right */
  handC = [V3(), V3()];
  lieStart: 'up' | 'prone' | 'supine' | 'side' = 'up'; lieEnd: 'up' | 'prone' | 'supine' | 'side' = 'up'; h0 = 0; hEnd = 0; dContact = { x: 0, z: 0 }; dEnd = { x: 0, z: 0 };
  constructor(readonly name: string, readonly info: ClipInfo, readonly bones: string[], readonly n: number, readonly q: Float32Array, readonly pos: Float32Array) { this.dur = (n - 1) / info.fps; }
  private meanQ: Float32Array | null = null;
  /** mean local pose over the clip (normalised sum around frame 0): the rest the additive layer measures against */
  get mean() {
    if (this.meanQ) return this.meanQ; const nb = this.bones.length, m = new Float32Array(nb * 4), a = Q(), r = Q(), s = new THREE.Vector4();
    for (let b = 0; b < nb; b++) { r.fromArray(this.q, b * 4); s.set(0, 0, 0, 0); for (let f = 0; f < this.n; f++) { a.fromArray(this.q, (f * nb + b) * 4); if (a.dot(r) < 0) a.set(-a.x, -a.y, -a.z, -a.w); s.x += a.x; s.y += a.y; s.z += a.z; s.w += a.w; } a.set(s.x, s.y, s.z, s.w).normalize().toArray(m, b * 4); }
    return (this.meanQ = m);
  }
  get contactT() { return this.info.contact !== undefined ? this.info.contact / this.info.fps : undefined; }

  private qa = Q(); private qb = Q();
  /** pose at clip time t (seconds): fills out (nb*4) and pos */
  sample(t: number, out: Float32Array, pos: THREE.Vector3) {
    const f = clamp(t, 0, this.dur) * this.info.fps, i = Math.min(this.n - 2, Math.floor(f)), u = f - i, nb = this.bones.length;
    for (let b = 0; b < nb; b++) {
      const o = (i * nb + b) * 4, o2 = ((i + 1) * nb + b) * 4;
      this.qa.fromArray(this.q, o); this.qb.fromArray(this.q, o2);
      this.qa.slerp(this.qb, u).toArray(out, b * 4);
    }
    const p = this.pos, a = i * 3, c = (i + 1) * 3;
    pos.set(p[a] + (p[c] - p[a]) * u, p[a + 1] + (p[c + 1] - p[a + 1]) * u, p[a + 2] + (p[c + 2] - p[a + 2]) * u);
  }
  plantAt(t: number, foot: number) { const i = Math.min(this.n - 1, Math.max(0, Math.round(t * this.info.fps))); return this.plant[i * 2 + foot]; }
}

export class ClipLibrary {
  readonly clips = new Map<string, Clip>();
  constructor(readonly rest: RestPose, readonly bones: string[]) {}
  has(n: string) { return this.clips.has(n); }
  get(n: string) { return this.clips.get(n); }
  names(cat?: ClipCategory) { return [...this.clips.values()].filter((c) => !cat || c.info.category === cat).map((c) => c.name); }
  /** the clip, or its mirror (name -> same clip flipped left/right, built once) */
  pick(name: string, mirror: boolean): Clip | undefined {
    const c = this.clips.get(name); if (!c || !mirror) return c;
    const k = name + '~m'; let m = this.clips.get(k);
    if (!m) { m = this.mirrorClip(c); this.clips.set(k, m); }
    return m;
  }
  /** `foo_l` <-> `foo_r` if the pair exists (mirror-built otherwise): the clip for a side (+1 = dive to +x = the character's left) */
  forSide(base: string, side: 1 | -1): Clip | undefined {
    const want = side > 0 ? 'l' : 'r', other = side > 0 ? 'r' : 'l';
    return this.clips.get(`${base}_${want}`) ?? this.pick(`${base}_${other}`, true) ?? this.clips.get(base);
  }

  /** mirror a clip across the sagittal plane (rotations are mirrored in world space, so it does not depend on the bones' local axes) */
  mirrorClip(c: Clip): Clip {
    const R = this.rest, N = R.names.length, nb = c.bones.length, out = new Float32Array(c.q.length), pos = new Float32Array(c.pos.length);
    const slot = new Int16Array(N).fill(-1); c.bones.forEach((b, j) => { slot[R.idx.get(b)!] = j; });
    const Wc: THREE.Quaternion[] = R.names.map(Q), Wm: THREE.Quaternion[] = R.names.map(Q), d = Q();
    const ml = R.names.map((n) => R.idx.get(swapSide(n))!);
    for (let f = 0; f < c.n; f++) {
      for (let i = 0; i < N; i++) { // world rotations of the original clip pose
        const s = slot[i]; const l = s >= 0 ? d.fromArray(c.q, (f * nb + s) * 4) : R.q[i];
        if (R.parent[i] < 0) Wc[i].copy(l); else Wc[i].copy(Wc[R.parent[i]]).multiply(l);
      }
      for (let i = 0; i < N; i++) { // mirrored world rotation of bone i = mirrored delta of its opposite number
        const o = ml[i]; d.copy(Wc[o]).multiply(R.wq[o].clone().invert()); d.set(d.x, -d.y, -d.z, d.w);
        Wm[i].copy(d).multiply(R.wq[i]);
      }
      for (let j = 0; j < nb; j++) {
        const i = R.idx.get(c.bones[j])!, par = R.parent[i];
        d.copy(par < 0 ? Q() : Wm[par]).invert().multiply(Wm[i]); d.toArray(out, (f * nb + j) * 4);
      }
      pos[f * 3] = -c.pos[f * 3]; pos[f * 3 + 1] = c.pos[f * 3 + 1]; pos[f * 3 + 2] = c.pos[f * 3 + 2];
    }
    const side = c.info.side === 'l' ? 'r' : c.info.side === 'r' ? 'l' : 'c';
    const m = new Clip(c.name + '~m', { ...c.info, side, reach: c.info.reach && [-c.info.reach[0], c.info.reach[1], c.info.reach[2]] }, c.bones, c.n, out, pos); this.analyse(m); return m;
  }

  /** foot plant flags: ankle low and slow */
  analyse(c: Clip) {
    const R = this.rest, N = R.names.length, nb = c.bones.length, slot = new Int16Array(N).fill(-1); c.bones.forEach((b, j) => { slot[R.idx.get(b)!] = j; });
    const W = R.names.map(Q), P = R.names.map(V3), tmp = Q(), ft = [R.idx.get('foot_l')!, R.idx.get('foot_r')!], pel = R.idx.get('pelvis')!;
    const ankle0 = (() => { const w = R.names.map(V3); for (let i = 0; i < N; i++) { w[i].copy(R.p[i]); if (R.parent[i] >= 0) w[i].applyQuaternion(R.wq[R.parent[i]]).add(w[R.parent[i]]); else w[i].set(0, 0, 0); } return w[ft[0]].y; })();
    const h = new Float32Array(c.n * 2), x = new Float32Array(c.n * 4), pelY = new Float32Array(c.n); let px0 = 0, pz0 = 0; const hl = R.idx.get('hand_l')!, hr = R.idx.get('hand_r')!, hp = new Float32Array(c.n * 6);
    for (let f = 0; f < c.n; f++) {
      for (let i = 0; i < N; i++) {
        const s = slot[i]; const l = s >= 0 ? tmp.fromArray(c.q, (f * nb + s) * 4) : R.q[i];
        const par = R.parent[i];
        if (par < 0) { W[i].copy(l); P[i].set(0, 0, 0); continue; }
        W[i].copy(W[par]).multiply(l);
        if (i === pel) P[i].set(c.pos[f * 3], c.pos[f * 3 + 1], c.pos[f * 3 + 2]).applyQuaternion(W[par]).add(P[par]);
        else P[i].copy(R.p[i]).applyQuaternion(W[par]).add(P[par]);
      }
      if (f === 0 || f === c.n - 1) {
        const hd = P[R.idx.get('head')!].clone().sub(P[pel]), hl = P[R.idx.get('thigh_l')!].clone().sub(P[R.idx.get('thigh_r')!]);
        const fwd = Math.hypot(hd.x, hd.z) > 0.45 * hd.length() ? hd : _v.crossVectors(hl.setY(0), _ax.set(0, 1, 0));
        const yaw = Math.atan2(fwd.x, fwd.z); if (f === 0) c.yawStart = yaw; else c.yawEnd = yaw;
      }
      c.riseT = c.riseT || 0; pelY[f] = P[pel].y;
      hp[f * 6] = P[hl].x; hp[f * 6 + 1] = P[hl].y; hp[f * 6 + 2] = P[hl].z; hp[f * 6 + 3] = P[hr].x; hp[f * 6 + 4] = P[hr].y; hp[f * 6 + 5] = P[hr].z;
      if (f === 0) { px0 = P[pel].x; pz0 = P[pel].z; }
      if (f === c.info.contact) { c.dContact.x = P[pel].x - px0; c.dContact.z = P[pel].z - pz0; ['hand_l', 'hand_r'].forEach((n, k) => { c.handC[k].copy(P[R.idx.get(n)!]); c.handC[k].x -= px0; c.handC[k].z -= pz0; }); }
      if (f === 0 || f === c.n - 1) {
        const fr = _v.set(0, 0, 1).applyQuaternion(_q1.copy(W[pel]).multiply(_q2.copy(R.wq[pel]).invert()));
        const lie = Math.abs(P[R.idx.get('head')!].y - P[pel].y) > 0.35 ? 'up' : fr.y < -0.45 ? 'prone' : fr.y > 0.45 ? 'supine' : 'side';
        if (f === 0) { c.lieStart = lie; c.h0 = P[pel].y; } else { c.lieEnd = lie; c.hEnd = P[pel].y; c.dEnd.x = P[pel].x - px0; c.dEnd.z = P[pel].z - pz0; }
      }
      for (let k = 0; k < 2; k++) { h[f * 2 + k] = P[ft[k]].y; x[f * 4 + k * 2] = P[ft[k]].x; x[f * 4 + k * 2 + 1] = P[ft[k]].z; }
    }
    const raw = new Uint8Array(c.n * 2);
    for (let f = 0; f < c.n; f++) for (let k = 0; k < 2; k++) {
      const g = Math.min(c.n - 1, f + 1), e = Math.max(0, f - 1), dt = Math.max(1, g - e) / c.info.fps;
      const v = Math.hypot(x[g * 4 + k * 2] - x[e * 4 + k * 2], x[g * 4 + k * 2 + 1] - x[e * 4 + k * 2 + 1]) / dt;
      raw[f * 2 + k] = h[f * 2 + k] < ankle0 + 0.045 && v < 0.3 ? 1 : 0;
    }
    // drop planted runs shorter than 4 frames
    for (let k = 0; k < 2; k++) for (let f = 0; f < c.n;) {
      if (!raw[f * 2 + k]) { f++; continue; } let e = f; while (e < c.n && raw[e * 2 + k]) e++;
      if (e - f < 8) for (let j = f; j < e; j++) raw[j * 2 + k] = 0;
      else { for (let j = f; j < Math.min(e, f + 2); j++) raw[j * 2 + k] = 0; for (let j = Math.max(f, e - 4); j < e; j++) raw[j * 2 + k] = 0; } // plant a beat after the foot lands, release before it lifts
      f = e;
    }
    c.plant = raw;
    { let best = 0; for (let f = 1; f < c.n; f++) for (let k = 0; k < 2; k++) { const v = Math.hypot(hp[f * 6 + k * 3] - hp[(f - 1) * 6 + k * 3], hp[f * 6 + k * 3 + 1] - hp[(f - 1) * 6 + k * 3 + 1], hp[f * 6 + k * 3 + 2] - hp[(f - 1) * 6 + k * 3 + 2]) * c.info.fps; if (v > best) { best = v; c.peakFrame = f; c.peakHand = k; } }
      if (c.info.category === 'throw' && c.info.contact === undefined) c.info.contact = c.peakFrame; }
    const top = pelY[c.n - 1]; c.riseT = 0; if (pelY[0] < top * 0.5) for (let f = 0; f < c.n; f++) if (pelY[f] > top * 0.75) { c.riseT = f / c.info.fps; break; }
  }

  /** build from glTF animations (clips.glb) + manifest; `scene` holds the armature the clips were authored on */
  static from(scene: THREE.Object3D, anims: THREE.AnimationClip[], manifest: Manifest) {
    let root: THREE.Object3D | undefined; scene.traverse((o) => { if (!root && o.name === 'Root') root = o; });
    if (!root) throw new Error('clips: no Root bone');
    // clips.glb carries no skinned mesh, so GLTFLoader makes plain nodes rather than bones: treat its joints as bones
    root.traverse((o) => { if (!(o as THREE.Mesh).isMesh) (o as { isBone?: boolean }).isBone = true; });
    root.updateWorldMatrix(true, true);
    const rest = new RestPose(root); rest.rootQ.copy(root.getWorldQuaternion(Q())); rest.wq.forEach((w, i) => { if (rest.parent[i] < 0) w.copy(rest.rootQ); else w.copy(rest.wq[rest.parent[i]]).multiply(rest.q[i]); });
    const driven = new Set<string>(); anims.forEach((a) => a.tracks.forEach((t) => { const n = t.name.split('.')[0]; if (t.name.endsWith('.quaternion') && rest.idx.has(n) && groupOf(n)) driven.add(n); }));
    const bones = rest.names.filter((n) => driven.has(n));
    const lib = new ClipLibrary(rest, bones), nb = bones.length;
    for (const a of anims) {
      const info = manifest[a.name]; if (!info) continue;
      const fps = info.fps || 30, n = Math.max(2, Math.round(a.duration * fps) + 1);
      const q = new Float32Array(n * nb * 4), pos = new Float32Array(n * 3), tq = new Map<string, THREE.KeyframeTrack>();
      let tp: THREE.KeyframeTrack | undefined;
      a.tracks.forEach((t) => { if (t.name.endsWith('.quaternion')) tq.set(t.name.split('.')[0], t); else if (t.name === 'pelvis.position') tp = t; });
      const mk = (t?: THREE.KeyframeTrack) => (t as unknown as { createInterpolant(): THREE.Interpolant } | undefined)?.createInterpolant();
      const ip = bones.map((b) => mk(tq.get(b))), ipp = mk(tp), pr = rest.p[rest.idx.get('pelvis')!], qq = Q();
      for (let f = 0; f < n; f++) {
        const t = Math.min(a.duration, f / fps);
        for (let b = 0; b < nb; b++) { const it = ip[b]; if (it) { it.evaluate(t); qq.fromArray(it.resultBuffer as ArrayLike<number> as number[]); } else qq.copy(rest.q[rest.idx.get(bones[b])!]); qq.normalize().toArray(q, (f * nb + b) * 4); }
        if (ipp) { ipp.evaluate(t); pos.set(ipp.resultBuffer as ArrayLike<number> as number[], f * 3); } else pos.set([pr.x, pr.y, pr.z], f * 3);
      }
      despike(q, n, nb); deglitch(q, n, nb);
      const c = new Clip(a.name, { ...info, frames: n, fps }, bones, n, q, pos); lib.analyse(c); lib.clips.set(a.name, c);
    }
    return lib;
  }
}

/**
 * Single-frame noise in the captured data (the Mixamo idles carry ~1 degree spikes every few frames: a 7 Hz tremor on the spine when the idle
 * plays on top of the pose). A 3-tap median per component removes isolated spikes and leaves ramps and real peaks alone: only small
 * deviations (< 0.08 rad) from the neighbours' median are replaced.
 */
function deglitch(q: Float32Array, n: number, nb: number, passes = 2) {
  const a = Q(), b = Q(), m = Q(), c = Q(), med = (x: number, y: number, z: number) => Math.max(Math.min(x, y), Math.min(Math.max(x, y), z));
  for (let p = 0; p < passes; p++) for (let j = 0; j < nb; j++) for (let f = 1; f < n - 1; f++) {
    a.fromArray(q, ((f - 1) * nb + j) * 4); b.fromArray(q, (f * nb + j) * 4); c.fromArray(q, ((f + 1) * nb + j) * 4);
    if (a.dot(b) < 0) a.set(-a.x, -a.y, -a.z, -a.w); if (c.dot(b) < 0) c.set(-c.x, -c.y, -c.z, -c.w);
    m.set(med(a.x, b.x, c.x), med(a.y, b.y, c.y), med(a.z, b.z, c.z), med(a.w, b.w, c.w)).normalize();
    const dev = 2 * Math.acos(Math.min(1, Math.abs(m.dot(b))));
    if (dev > 0.003 && dev < 0.08) m.toArray(q, (f * nb + j) * 4);
  }
}

/** Some captured joints flip by ~3 rad for a couple of frames and come back (twist glitches in the source): bridge those runs with a slerp */
function despike(q: Float32Array, n: number, nb: number) {
  const a = Q(), b = Q(), m = Q(), ang = (x: THREE.Quaternion, y: THREE.Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(x.dot(y))));
  for (let j = 0; j < nb; j++) for (let f = 1; f < n - 1; f++) {
    a.fromArray(q, ((f - 1) * nb + j) * 4); b.fromArray(q, (f * nb + j) * 4);
    if (ang(a, b) < 0.8) continue;
    for (let k = 1; k <= 4 && f + k < n; k++) {
      m.fromArray(q, ((f + k) * nb + j) * 4);
      // The arm may still be swinging on both sides of an isolated bad sample.
      const flip = k === 1 && ang(a, b) > 2 && ang(b, m) > 2 && ang(a, m) < 1.1;
      if (flip || ang(a, m) < 0.5 + 0.25 * k) { for (let g = f; g < f + k; g++) { b.copy(a).slerp(m, (g - f + 1) / (k + 1)).toArray(q, (g * nb + j) * 4); } f += k; break; }
    }
  }
}

// ---- loading ----
const glbs = import.meta.glob('../../assets/anim/clips.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const mans = import.meta.glob('../../assets/anim/clips.json', { import: 'default', eager: true }) as Record<string, Manifest>;
let libP: Promise<ClipLibrary | null> | null = null;
/** the shared clip library (once). null when clips.glb is not shipped: everything stays procedural. */
export function clipLibrary(): Promise<ClipLibrary | null> {
  if (!libP) {
    const url = Object.values(glbs)[0], man = Object.values(mans)[0];
    libP = url && man ? loadCharacter(url).then((g) => ClipLibrary.from(g.scene, g.animations, man)).catch((e) => { console.warn('clips failed to load, staying procedural', e); return null; }) : Promise.resolve(null);
  }
  return libP;
}
/** labs: replace the library (e.g. the BVH stopgap) */
export function setClipLibrary(p: Promise<ClipLibrary | null>) { libP = p; }

export interface PlayOpts {
  mirror?: boolean;
  /** start at this clip time (s) */
  from?: number;
  /** time-warp: the clip's contact frame lands at this layer time (s). Playback rate is clamped to [0.6, 1.8] and `from` shifts to keep the alignment. */
  contactAt?: number;
  rate?: number;
  /** pose-matching blend (s): the captured pose it replaces decays over this long */
  blend?: number;
  /** group weights to move to (default all 1) */
  weights?: Partial<Record<Group, number>>;
  loop?: boolean;
  /** weights fade to 0 over this long before the end (not for loops / hold) */
  fadeOut?: number;
  /** keep the last pose after the end (the caller stops it) */
  hold?: boolean;
  /** fraction of the clip's own horizontal root travel that is applied (the brain owns the rest) */
  rootGain?: number;
  /** snap weights (no ease in) */
  snap?: boolean;
  lockFeet?: boolean;
  /** play the clip as offsets from its own mean pose, on top of the procedural pose (idles: weight shifts without changing the stance) */
  additive?: boolean;
  /** root travel scaling (x = lateral, z = forward) up to the contact frame, and `post` for the travel after it */
  rootScale?: { x: number; z: number; post: number };
  /** playback rate after the contact frame (the landing / get-up part) */
  rate2?: number;
  /** rate clamp of the contact time-warp */
  rateMin?: number; rateMax?: number;
  /** loops go forward then backward (clips that were not captured as loops) */
  pingpong?: boolean;
}

const BIG_R: [string, number][] = [['pelvis', 0.1], ['spine_01', 0.1], ['spine_03', 0.11], ['head', 0.1], ['lowerarm_l', 0.04], ['lowerarm_r', 0.04], ['hand_l', 0.04], ['hand_r', 0.04], ['calf_l', 0.06], ['calf_r', 0.06], ['foot_l', 0.05], ['foot_r', 0.05], ['ball_l', 0.03], ['ball_r', 0.03], ['thigh_l', 0.08], ['thigh_r', 0.08]];
const _goal = V3(), _goal2 = V3(), _v = V3(), _w = V3(), _hip = V3(), _knee = V3(), _ank = V3(), _tgt = V3(), _kn2 = V3(), _ax = V3(), _pole = V3();
const _q1 = Q(), _q2 = Q(), _q3 = Q(), _q4 = Q(), _q5 = Q(), _qi = Q(), _s1 = Q(), _s2 = Q(), _wth = Q(), _wca = Q(), _wft = Q(), _pq = Q(), _u = V3();

/** Plays one clip at a time on a rig (a new clip inertialises from whatever is on screen: that is the cross-fade). */
export class ClipLayer {
  /** world placement of the clip origin (the character's root): set each frame by the owner */
  readonly anchor = { x: 0, z: 0, yaw: 0 };
  time = 0;
  /** current / target weight per group */
  readonly wc: Record<Group, number> = { pelvis: 0, spine: 0, head: 0, armL: 0, armR: 0, legL: 0, legR: 0 };
  readonly wt: Record<Group, number> = { pelvis: 0, spine: 0, head: 0, armL: 0, armR: 0, legL: 0, legR: 0 };
  cur: Clip | null = null;
  opts: PlayOpts = {};
  private t0 = 0; private clipT0 = 0; private rate = 1; private ended = false;
  private rest: RestPose; private bound: { bone: THREE.Bone; j: number; g: Group; fix: THREE.Quaternion }[] = [];
  private pelvisB: THREE.Bone; private rootQ = Q(); private rootInv = Q(); private ratio = 1; private nb = 0;
  private buf = new Float32Array(0); private from = new Float32Array(0); private off = new Float32Array(0); private blendT = 0; private blendD = 0.2;
  private offP = V3(); private p0 = V3(); private pc = V3(); private pw = V3();
  private clipBones: string[] = [];
  /** foot locks (ankle world target); lw = lock weight */
  private lock = [0, 1].map(() => ({ on: false, t: V3(), w: 0 }));
  private floorLift = 0;
  /** World ankles in brain order (right, left). Clip.plant uses the opposite order. */
  readonly footW = [V3(), V3()];
  /** lock on all the time while this layer has any leg weight (set false to disable) */
  feetLock = true; ground = true;
  /** extra head look (rad) added on top of the clip's head (scaled by its head weight) */
  lookYaw = 0; lookPitch = 0;
  private lookBones: THREE.Bone[];
  private tail: THREE.Bone[]; // bones to blend, in hierarchy order

  constructor(readonly rig: CharacterRig, readonly lib: ClipLibrary) {
    this.pelvisB = rig.bone('pelvis');
    rig.group.updateMatrixWorld(true);
    const root = rig.bone('Root'); root.getWorldQuaternion(this.rootQ); this.rootInv.copy(this.rootQ).invert();
    this.rest = new RestPose(rig.bindRoot); this.rest.rootQ.copy(this.rootQ);
    this.ratio = this.restPelvisY(this.rest) / Math.max(1e-6, this.restPelvisY(lib.rest));
    this.lookBones = [rig.bone('neck_01'), rig.bone('head')];
    this.tail = [];
  }
  private yq = Q();
  /** a world yaw expressed as a rotation of the pelvis bone's local frame (the Root bone is rotated) */
  private yawLocal(yaw: number) { return this.yq.setFromAxisAngle(_ax.set(0, 1, 0), yaw).premultiply(this.rootInv).multiply(this.rootQ); }
  private restPelvisY(r: RestPose) { const p = r.p[r.idx.get('pelvis')!]; return _v.copy(p).applyQuaternion(r.rootQ).y; }

  /** is the layer currently changing the pose */
  get active() { return !!this.cur && (GROUPS.some((g) => this.wc[g] > 0.002) || GROUPS.some((g) => this.wt[g] > 0)); }
  private ct = 0;
  get clipTime() { return this.cur ? this.ct : 0; }
  get done() { return !this.cur || this.ended; }
  /** time left until the clip ends (s of layer time) */
  get remaining() { return this.cur ? (this.cur.dur - this.ct) / (this.opts.rate2 ?? this.rate) : 0; }

  private bind(c: Clip) {
    if (this.clipBones === c.bones) return;
    this.clipBones = c.bones; this.nb = c.bones.length; this.bound = [];
    c.bones.forEach((n, j) => {
      const bone = this.rig.bones.get(n), g = groupOf(n); if (!bone || !g) return;
      const rc = this.rest.q[this.rest.idx.get(n)!], rl = this.lib.rest.q[this.lib.rest.idx.get(n)!];
      this.bound.push({ bone, j, g, fix: rc.clone().multiply(rl.clone().invert()) });
    });
    this.buf = new Float32Array(this.nb * 4); this.from = new Float32Array(this.nb * 4); this.off = new Float32Array(this.nb * 4);
  }

  play(name: string, o: PlayOpts = {}): Clip | null {
    const c = this.lib.pick(name, !!o.mirror); if (!c) return null;
    this.bind(c);
    // capture what is on screen (the bones still hold last frame's final pose)
    for (const b of this.bound) b.bone.quaternion.toArray(this.from, b.j * 4);
    this.worldPelvis(this.offP); // from-pose world pelvis
    this.cur = c; this.opts = o; this.ended = false; this.blendT = 0; this.blendD = o.blend ?? 0.2;
    this.t0 = this.time; this.rate = o.rate ?? 1; this.clipT0 = o.from ?? 0;
    const tc = c.contactT;
    if (o.contactAt !== undefined && tc !== undefined) {
      const lead = o.contactAt - this.time, f0 = this.clipT0;
      if (lead > 0.02) { this.rate = clamp((tc - f0) / lead, o.rateMin ?? 0.6, o.rateMax ?? 1.5); this.clipT0 = tc - this.rate * lead; } else { this.rate = o.rate ?? 1; this.clipT0 = tc - this.rate * lead; }
      this.clipT0 = Math.max(0, this.clipT0);
    }
    this.ct = this.clipT0;
    const w = o.weights; this.fadeRate = 0; GROUPS.forEach((g) => { const v = w ? (w[g] ?? 0) : 1; this.wt[g] = v; if (o.snap) this.wc[g] = v; });
    // offsets: from-pose relative to the clip's first sampled pose
    this.p0.copy(this.offP);
    c.sample(this.clipClamped(), this.buf, this.pc);
    const yl = this.yawLocal(this.anchor.yaw).clone();
    for (const b of this.bound) { _q1.fromArray(this.buf, b.j * 4).premultiply(b.fix); if (b.bone === this.pelvisB) _q1.premultiply(yl); _q2.fromArray(this.from, b.j * 4); _q1.invert().multiply(_q2).toArray(this.off, b.j * 4); }
    this.clipWorldPelvis(c, this.pc, this.pw, true); this.offP.copy(this.p0).sub(this.pw); // world offset (anchor-relative): from - clip
    this.p0.copy(this.pc);
    this.resetIK();
    return c;
  }
  /** scrub: hold the clip at time t (rate 0 clips) */
  seek(t: number) { this.ct = t; }
  /** let a held / scrubbed clip run again */
  resume(rate: number, o: Partial<PlayOpts> = {}) { this.rate = rate; this.opts = { ...this.opts, hold: false, ...o }; this.ended = false; this.fadeRate = 0; }
  /** drop the clip at once (resets) */
  clear() { this.cur = null; this.fadeRate = 0; GROUPS.forEach((g) => { this.wc[g] = 0; this.wt[g] = 0; }); this.resetIK(); this.floorLift = 0; }
  private resetIK() {
    this.lock.forEach((l) => { l.on = false; l.w = 0; });
    this.reach.forEach((r) => { r.w = 0; r.corr.setScalar(0); });
    this.poles.clear();
  }
  /** a stop() fade is under way */
  get fading() { return this.fadeRate > 0 && GROUPS.every((g) => this.wt[g] === 0); }
  footLocked(i: number) { return this.lock[i].w > 0.5; }
  /** fade everything back to the procedural pose */
  stop(fade = 0.25) { GROUPS.forEach((g) => { this.wt[g] = 0; }); this.fadeRate = 3 / Math.max(0.02, fade); this.cur && (this.opts = { ...this.opts, hold: true }); }
  private fadeRate = 0;
  setWeights(w: Partial<Record<Group, number>>, snap = false) { for (const g of GROUPS) if (w[g] !== undefined) { this.wt[g] = w[g]!; if (snap) this.wc[g] = w[g]!; } }
  private clipClamped() {
    const c = this.cur!; const t = this.clipTime;
    if (!(c.info.loop || this.opts.loop)) return clamp(t, 0, c.dur);
    if (this.opts.pingpong) { const p = ((t % (2 * c.dur)) + 2 * c.dur) % (2 * c.dur); return p > c.dur ? 2 * c.dur - p : p; }
    return ((t % c.dur) + c.dur) % c.dur;
  }

  /** the clip's pelvis in world (xz relative to the clip start, rotated to the anchor's facing; y absolute), for sample pc */
  private clipWorldPelvis(c: Clip, pc: THREE.Vector3, out: THREE.Vector3, initial = false) {
    _w.copy(pc).applyQuaternion(this.rootQ).multiplyScalar(this.ratio); // clip pelvis in world axes (clip facing +z)
    this.wRaw.copy(_w);
    if (initial) { if (this.opts.rootScale) this.w0.set(c.pos[0], c.pos[1], c.pos[2]).applyQuaternion(this.rootQ).multiplyScalar(this.ratio); else this.w0.copy(_w); } // scaled travel is measured from the clip's first frame (dContact is)
    const gain = this.opts.rootGain ?? (c.info.rootMotion ? 1 : 0);
    let dx = (_w.x - this.w0.x) * gain, dz = (_w.z - this.w0.z) * gain;
    const rs = this.opts.rootScale;
    if (rs) {
      const tc = c.contactT, past = tc !== undefined && this.ct > tc, cx = c.dContact.x * this.ratio, cz = c.dContact.z * this.ratio;
      dx = past ? rs.x * cx + rs.post * (dx - cx) : rs.x * dx; dz = past ? rs.z * cz + rs.post * (dz - cz) : rs.z * dz;
    }
    const cy = Math.cos(this.anchor.yaw), sy = Math.sin(this.anchor.yaw);
    return out.set(this.anchor.x + dx * cy + dz * sy, _w.y, this.anchor.z - dx * sy + dz * cy);
  }
  private w0 = V3(); private wRaw = V3();
  /** the owner moved its root by the clip's travel so far: restart the clip's horizontal delta from here (no double counting) */
  commitRoot() { this.w0.copy(this.wRaw); if (this.opts.rootScale) this.opts = { ...this.opts, rootScale: undefined }; }
  /** the clip's world pelvis of the last update */
  get pelvisWorld() { return this.pw; }
  /** world position of the pelvis bone right now */
  private worldPelvis(out: THREE.Vector3) { return out.copy(this.pelvisB.position).applyQuaternion(this.rootQ).multiplyScalar(this.rig.scale); }

  /** call after rig.update(): blends the clip over the procedural pose */
  update(dt: number) {
    this.time += dt;
    const c = this.cur; if (!c) return;
    // Split a frame straddling contact between the approach and follow-through rates.
    const tc = c.contactT, after = this.opts.rate2;
    if (tc !== undefined && after !== undefined && this.rate > 0) {
      const before = clamp((tc - this.ct) / this.rate, 0, dt);
      this.ct += before * this.rate + (dt - before) * after;
    } else this.ct += dt * this.rate;
    // weights ease toward their targets
    const k = 1 - Math.exp(-dt * (this.fadeRate || 14));
    for (const g of GROUPS) this.wc[g] += (this.wt[g] - this.wc[g]) * k;
    const t = this.clipTime, loop = c.info.loop || this.opts.loop;
    if (!loop && t >= c.dur && !this.opts.hold) {
      if (!this.ended) { this.ended = true; }
      GROUPS.forEach((g) => { this.wt[g] = 0; }); if (!this.fadeRate) this.fadeRate = 15;
    } else if (!loop && !this.opts.hold && (this.opts.fadeOut ?? 0.25) > 0 && c.dur - t < (this.opts.fadeOut ?? 0.25)) {
      GROUPS.forEach((g) => { this.wt[g] = 0; }); this.fadeRate = 3 / Math.max(0.05, this.opts.fadeOut ?? 0.25);
    }
    if (GROUPS.every((g) => this.wc[g] < 0.002 && this.wt[g] === 0)) { this.cur = null; this.fadeRate = 0; this.lock.forEach((l) => { l.on = false; l.w = 0; }); return; }
    this.blendT += dt;
    const dec = 1 - smooth(this.blendT / this.blendD);
    c.sample(this.clipClamped(), this.buf, this.pc);
    // ---- rotations ----
    const yl = this.yawLocal(this.anchor.yaw);
    for (const b of this.bound) {
      const w = this.wc[b.g]; if (w < 0.002) continue;
      if (this.opts.additive) { // offset from the clip's mean pose, applied on the procedural pose
        _q2.fromArray(c.mean, b.j * 4).invert().multiply(_q1.fromArray(this.buf, b.j * 4)); _qi.identity().slerp(_q2, w); b.bone.quaternion.multiply(_qi); continue;
      }
      _q1.fromArray(this.buf, b.j * 4).premultiply(b.fix);
      if (b.bone === this.pelvisB) _q1.premultiply(yl);
      if (dec > 0.001) { _q2.fromArray(this.off, b.j * 4); _qi.identity().slerp(_q2, dec); _q1.multiply(_qi); }
      b.bone.quaternion.slerp(_q1, w);
    }
    // ---- pelvis position ----
    const wp = this.opts.additive ? 0 : this.wc.pelvis;
    if (wp > 0.002) {
      this.clipWorldPelvis(c, this.pc, this.pw);
      this.pw.addScaledVector(this.offP, dec);
      _v.copy(this.pw).divideScalar(this.rig.scale).applyQuaternion(this.rootInv); // clip pelvis, Root frame
      this.pelvisB.position.lerp(_v, wp);
    }
    // ---- additive head look ----
    const wh = this.wc.head;
    if ((this.lookYaw || this.lookPitch) && wh > 0.002) this.applyLook(wh);
    // ---- ground + feet ----
    this.rig.group.updateMatrixWorld(true);
    if (this.ground && wp > 0.002) this.groundClamp(dt, wp);
    this.armIK(dt);
    this.footLock(dt, c);
  }

  private applyLook(w: number) {
    const [neck, head] = this.lookBones; neck.parent!.updateWorldMatrix(true, false);
    neck.parent!.getWorldQuaternion(_q3);
    // yaw about world up, pitch about the head's right axis, split 40/60 over neck / head
    for (const [bone, k] of [[neck, 0.4], [head, 0.6]] as [THREE.Bone, number][]) {
      bone.updateWorldMatrix(false, false);
      bone.parent!.getWorldQuaternion(_q3); bone.getWorldQuaternion(_q4);
      _q5.setFromAxisAngle(_ax.set(0, 1, 0), this.lookYaw * k * w); _q4.premultiply(_q5);
      _q5.setFromAxisAngle(_ax.set(1, 0, 0).applyQuaternion(_q4), -this.lookPitch * k * w); _q4.premultiply(_q5);
      bone.quaternion.copy(_q3.invert().multiply(_q4));
    }
  }

  /** lowest bones may not sink into the floor: the pelvis is lifted by whatever is missing (fast up, slow down) */
  private groundClamp(dt: number, w: number) {
    let low = 0; const s = this.rig.scale;
    for (const [n, r] of BIG_R) { const b = this.rig.bones.get(n); if (!b) continue; b.getWorldPosition(_v); low = Math.min(low, _v.y - r * s); }
    const want = -low * w, up = want > this.floorLift;
    this.floorLift += (want - this.floorLift) * (up ? 1 : 1 - Math.exp(-dt * 12));
    if (this.floorLift > 1e-4) {
      this.pelvisB.position.add(_v.set(0, this.floorLift / s, 0).applyQuaternion(this.rootInv));
      this.rig.group.updateMatrixWorld(true);
    }
  }

  /** hand targets (world) the owner wants the arms to reach: blended in by `w`, the correction is clamped to `maxDist` so a clip never teleports a hand */
  readonly reach = [0, 1].map(() => ({ w: 0, t: V3(), max: 0.35, corr: V3() }));
  private armIK(dt = 1 / 60) {
    for (let i = 0; i < 2; i++) {
      const r = this.reach[i], sd = i ? 'l' : 'r', hand = this.rig.bone(`hand_${sd}`);
      if (r.w < 0.01 && r.corr.lengthSq() < 1e-5) continue;
      hand.getWorldPosition(_goal);
      if (r.w >= 0.01) { _goal2.subVectors(r.t, _goal); const d = _goal2.length(); if (d > r.max) _goal2.multiplyScalar(r.max / d); _goal2.multiplyScalar(r.w); } else _goal2.set(0, 0, 0);
      r.corr.lerp(_goal2, 1 - Math.exp(-dt * 38));
      const bones = [this.rig.bone(`upperarm_${sd}`), this.rig.bone(`lowerarm_${sd}`), hand];
      if (r.corr.lengthSq() > 2.5e-5) this.solve2(bones[0], bones[1], hand, _goal2.copy(r.corr).add(_goal), this.wc[i ? 'armL' : 'armR'], false);
    }
  }
  private footLock(dt: number, c: Clip) {
    const t = this.clipClamped();
    for (let i = 0; i < 2; i++) {
      const sd = i ? 'l' : 'r', L = this.lock[i], gw = this.wc[i ? 'legL' : 'legR'];
      const foot = this.rig.bone(`foot_${sd}`); foot.getWorldPosition(this.footW[i]);
      const want = this.feetLock && gw > 0.5 && c.plantAt(t, 1 - i) === 1;
      if (want && !L.on) { L.on = true; L.t.copy(this.footW[i]); L.t.y = Math.max(L.t.y, this.rig.scale * 0.07); }
      if (!want) L.on = false;
      L.w = clamp(L.w + (L.on ? dt / 0.13 : -dt / 0.1), 0, 1); // blended in / out over ~0.1 s from wherever the foot is
      if (L.w < 0.01) continue;
      this.solveLeg(sd, L.t, L.w * gw);
      foot.getWorldPosition(this.footW[i]);
    }
  }

  /** world-space two-bone IK for thigh/calf/foot toward `target` (keeps the knee's bend side; the foot keeps its world rotation) */
  private solveLeg(sd: string, target: THREE.Vector3, w: number) { this.solve2(this.rig.bone(`thigh_${sd}`), this.rig.bone(`calf_${sd}`), this.rig.bone(`foot_${sd}`), target, w); }
  private poles = new Map<THREE.Bone, THREE.Vector3>();
  solve2(th: THREE.Bone, ca: THREE.Bone, ft: THREE.Bone, target: THREE.Vector3, w: number, lockOrientation = true) {
    th.getWorldPosition(_hip); ca.getWorldPosition(_knee); ft.getWorldPosition(_ank);
    const La = _hip.distanceTo(_knee), Lb = _knee.distanceTo(_ank);
    _tgt.copy(_ank).lerp(target, w).sub(_hip);
    const d0 = _tgt.length(); if (d0 < 1e-4) return;
    // Limit flexion to about 145 degrees. A target near the shoulder must not fold the arm in half.
    const d = clamp(d0, Math.max(Math.abs(La - Lb) + 0.02, (La + Lb) * 0.3), (La + Lb) * 0.999);
    _u.copy(_tgt).multiplyScalar(1 / d0);
    // Swing the captured bend plane with the limb. Projecting the old elbow straight
    // onto the new plane can reverse the hinge when a straight arm changes direction.
    _v.subVectors(_ank, _hip).normalize();
    _pole.subVectors(_knee, _hip); _pole.addScaledVector(_v, -_pole.dot(_v));
    _pole.applyQuaternion(_s1.setFromUnitVectors(_v, _u));
    const hint = this.poles.get(th) ?? this.poles.set(th, V3().set(0, 0, 1)).get(th)!;
    hint.addScaledVector(_u, -hint.dot(_u));
    if (hint.lengthSq() < 1e-8) hint.set(1, 0, 0).addScaledVector(_u, -_u.x);
    hint.normalize();
    const pl = _pole.length(), k = clamp((pl / La - 0.05) / 0.2, 0, 1); // a nearly straight limb has no reliable bend side: keep the last one and ease to the new
    if (pl > 1e-6) _pole.multiplyScalar(1 / pl); else _pole.copy(hint);
    _pole.multiplyScalar(k).addScaledVector(hint, 1 - k); if (_pole.lengthSq() < 1e-8) _pole.copy(hint); _pole.normalize(); hint.copy(_pole);
    const a = (La * La - Lb * Lb + d * d) / (2 * d), h = Math.sqrt(Math.max(0, La * La - a * a));
    _kn2.copy(_hip).addScaledVector(_u, a).addScaledVector(_pole, h);
    th.getWorldQuaternion(_wth); ca.getWorldQuaternion(_wca); ft.getWorldQuaternion(_wft);
    _s1.setFromUnitVectors(_v.subVectors(_knee, _hip).normalize(), _w.subVectors(_kn2, _hip).normalize());
    _v.subVectors(_ank, _knee).applyQuaternion(_s1).normalize();
    _w.copy(_hip).addScaledVector(_u, d).sub(_kn2).normalize();
    _s2.setFromUnitVectors(_v, _w);
    _wth.premultiply(_s1); _wca.premultiply(_s1).premultiply(_s2);
    th.parent!.getWorldQuaternion(_pq); th.quaternion.copy(_pq.invert().multiply(_wth));
    ca.quaternion.copy(_pq.copy(_wth).invert().multiply(_wca));
    // Soles stay level. Wrists follow the corrected forearm with their captured local bend.
    if (lockOrientation) ft.quaternion.copy(_pq.copy(_wca).invert().multiply(_wft));
  }
}

/** dev / labs: a library from `AnimationClip.toJSON()` clips + manifest (the BVH stopgap), authored on `scene`'s armature */
export function libraryFromJson(scene: THREE.Object3D, clips: Record<string, { clip: object } & Partial<ClipInfo>>) {
  const anims = Object.values(clips).map((c) => THREE.AnimationClip.parse(c.clip as Parameters<typeof THREE.AnimationClip.parse>[0]));
  const man: Manifest = {};
  for (const [k, c] of Object.entries(clips)) man[k] = { category: 'react', side: 'c', frames: 0, fps: 30, loop: false, rootMotion: true, source: 'stopgap', ...c } as ClipInfo;
  return ClipLibrary.from(scene, anims, man);
}

let limb: ClipLayer | null = null;
/** two-bone IK on any limb of a rig, without a clip layer (hands closing on the ball): thigh/upperarm, calf/forearm, foot/hand toward `target` */
export function solveLimb(th: THREE.Bone, ca: THREE.Bone, ft: THREE.Bone, target: THREE.Vector3, w: number, lockOrientation = true) {
  if (!limb) { limb = Object.create(ClipLayer.prototype) as ClipLayer; (limb as unknown as { poles: Map<THREE.Bone, THREE.Vector3> }).poles = new Map(); }
  limb.solve2(th, ca, ft, target, w, lockOrientation);
}
