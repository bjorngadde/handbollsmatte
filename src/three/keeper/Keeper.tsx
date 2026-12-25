import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Kit } from '../../keepers';
import type { KeeperApi, KeeperFrame } from '../types';
import { buildSkeleton, setProfile } from './skeleton';
import { buildVisuals, type Visuals } from './visuals';
import { KeeperBrain } from './brain';
import { CH } from './poses';
import { FX } from './fx';
import { useQuality } from '../quality';
import { loadAnna, annaDims, ANNA_SCALE } from './anna';
import { CharacterRig } from '../character/rig';
import { fitColliders } from './colliders';
import { KeeperLimits } from './limits';
import { KeeperClips } from './clipdir';
import { ClipLayer, clipLibrary, type ClipLibrary } from '../character/clips';
import { HandGrip } from '../character/handgrip';
import { CharacterPhysics } from '../physics/characterPhysics'; // physics layer: spring bones + hit reactions
import { canGrip, GRIP } from './grip';
import { BALL_R } from '../constants';

/** KeeperApi plus lab/debug extras. */
export interface KeeperHandle extends KeeperApi {
  /** Can she hold the ball (both palms on it, or gathering it on a later touch)? Then she catches it instead of parrying. */
  grip(ball: THREE.Vector3, speed: number, touches?: number): boolean;
  /** Where the ball she holds sits now (`prev` = where it was). */
  hold(prev: THREE.Vector3, out: THREE.Vector3): THREE.Vector3;
  /** The game tells her each frame whether she holds the ball (and where), or null: for her hands and fingers. */
  holding(ball: THREE.Vector3 | null): void;
  reset(seed?: number): void; brain(): KeeperBrain; rig(): CharacterRig | null; clips(): ClipLayer | null; clipDir(): KeeperClips | null; phys(): CharacterPhysics | null; }
export type Character = 'anna' | 'cartoon';

const urlChar = (): Character | null => { try { const c = new URLSearchParams(location.search).get('char'); return c === 'cartoon' || c === 'anna' ? c : null; } catch { return null; } };

/**
 * The goalkeeper. One procedural joint hierarchy + brain (state machine, springs, IK, colliders) drives either the
 * cartoon meshes or Anna, the skinned glTF model (cartoon is the fallback while she loads or if loading fails).
 * `?char=cartoon|anna` overrides the prop. The game loop drives it via the ref.
 */
export const Keeper = forwardRef<KeeperHandle, { kit: Kit; character?: Character }>(function Keeper({ kit, character }, ref) {
  const want: Character = urlChar() ?? character ?? 'anna';
  const [gltf, setGltf] = useState<GLTF | null>(null);
  useEffect(() => { if (want === 'anna') loadAnna().then(setGltf).catch((e) => console.warn('Anna failed to load, using the cartoon keeper', e)); }, [want]);
  const mode: Character = want === 'anna' && gltf ? 'anna' : 'cartoon';
  const q = useQuality();
  const kitRef = useRef(kit); kitRef.current = kit;

  const body = useMemo(() => {
    setProfile(mode === 'anna' ? annaDims(gltf!.scene) : null);
    const sk = buildSkeleton();
    return { sk, brain: new KeeperBrain(sk, 7, mode) };
  }, [mode, gltf]);
  const brain = useRef<KeeperBrain>(body.brain); const lastBody = useRef(body);
  if (lastBody.current !== body) { lastBody.current = body; brain.current = body.brain; }
  const sk = body.sk;

  const rig = useMemo(() => (mode === 'anna' ? new CharacterRig(gltf!.scene, sk, kitRef.current, ANNA_SCALE) : null), [mode, gltf, sk]);
  useEffect(() => () => rig?.dispose(), [rig]);
  const [lib, setLib] = useState<ClipLibrary | null>(null);
  useEffect(() => { let on = true; clipLibrary().then((l) => on && setLib(l)); return () => { on = false; }; }, []);
  const layer = useMemo(() => (rig && lib ? new ClipLayer(rig, lib) : null), [rig, lib]);
  const dir = useMemo(() => (layer ? new KeeperClips(layer, body.brain) : null), [layer, body]);
  const limits = useMemo(() => rig ? new KeeperLimits(rig) : null, [rig]);
  const phys = useMemo(() => (rig ? new CharacterPhysics(rig) : null), [rig]);
  const grip = useMemo(() => (rig ? new HandGrip(rig) : null), [rig]); // hands that wrap the ball
  const gather = useRef({ on: false, t: 0, off: new THREE.Vector3() }); // a caught ball, relative to her chest
  const ballVel = useMemo(() => new THREE.Vector3(), []); // ball velocity at the start of the frame = just before a contact in this frame
  const vis = useRef<Visuals | null>(null);
  useLayoutEffect(() => {
    if (mode !== 'cartoon') return;
    vis.current = buildVisuals(sk, kitRef.current, q);
    return () => { vis.current?.dispose(); vis.current = null; };
  }, [sk, q, mode]);
  useLayoutEffect(() => { vis.current?.setKit(kit); rig?.setKit(kit); }, [kit, rig]);

  useImperativeHandle(ref, () => ({
    update(dt: number, f: KeeperFrame) {
      const b = brain.current; b.update(dt, f); if (f.ball?.vel) ballVel.copy(f.ball.vel);
      if (rig) {
        if (dir) { dir.b = b; dir.pre(dt); }
        rig.stable = FX.ik;
        rig.update(b.out[CH.fist0], b.out[CH.fist1], b.out[CH.pt0], b.out[CH.pt1], dt);
        layer?.update(dt);
        if (FX.phys) phys?.update(dt);
        if (FX.ik && FX.limits) limits?.apply(dt); else limits?.reset();
        if (grip && FX.grip) { const hb = b.heldBall; if (hb) { gather.current.t += dt; grip.clutch(hb, 1); } dir?.openHands(grip); grip.apply(dt); }
        dir?.post();
        fitColliders(b, rig, dt);
        rig.setFace(b.face, b.eyeYaw, b.eyePitch);
      } else { b.updateColliders(dt); vis.current?.setFace(b.face, b.eyeYaw, b.eyePitch); vis.current?.setFists(b.out[CH.fist0], b.out[CH.fist1]); }
    },
    colliders: () => brain.current.caps,
    shot: (p) => brain.current.shot(p),
    touched: (e) => { brain.current.touched(e); phys?.hit(e.point, ballVel, e.part); },
    grip: (ball, speed, touches) => !!rig && canGrip(rig, ball, speed, touches),
    hold: (prev, out) => {
      if (!grip) return out.copy(prev);
      const g = gather.current, c = grip.chest(out);
      if (!g.on) { g.on = true; g.t = 0; g.off.subVectors(prev, c); }
      c.addScaledVector(g.off, 1 - THREE.MathUtils.smoothstep(g.t, 0, GRIP.pullIn)); c.y = Math.max(c.y, BALL_R);
      return c;
    },
    holding: (ball) => { const b = brain.current; if (ball) (b.heldBall ??= new THREE.Vector3()).copy(ball); else { b.heldBall = null; gather.current.on = false; } },
    outcome: (r) => brain.current.outcome(r),
    headTop: (out: THREE.Vector3) => (rig ? rig.headTop(out) : sk.head.localToWorld(out.set(0, 0.36, 0))),
    root: (out: THREE.Vector3) => out.set(brain.current.x, brain.current.y, brain.current.z),
    reset: (seed = 7) => { dir?.reset(); limits?.reset(); brain.current = new KeeperBrain(sk, seed, mode); if (dir) dir.b = brain.current; phys?.reset(); },
    brain: () => brain.current,
    rig: () => rig,
    phys: () => phys,
    clips: () => layer, clipDir: () => dir,
  }), [sk, rig, mode, phys, layer, limits, dir, grip]);

  if (import.meta.env.DEV) { const w = window as unknown as { __keeperBrain?: () => KeeperBrain; __keeperLayer?: () => ClipLayer | null; __keeperDir?: () => KeeperClips | null }; w.__keeperBrain = () => brain.current; w.__keeperLayer = () => layer; w.__keeperDir = () => dir; (w as unknown as { __keeperGrip?: () => HandGrip | null }).__keeperGrip = () => grip; (w as unknown as { __keeperPhys?: () => unknown }).__keeperPhys = () => phys; }
  return (
    <>
      <primitive object={sk.root} />
      {rig && <primitive object={rig.group} />}
    </>
  );
});
export default Keeper;
