import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Kit } from '../../keepers';
import type { ShooterApi, ShooterFrame } from '../types';
import { SHOOTER_SPOT } from '../constants';
import { buildSkeleton, D, setProfile } from '../keeper/skeleton';
import { CH } from '../keeper/poses';
import { FX } from '../keeper/fx';
import { loadCharacter } from '../character/load';
import { CharacterRig, characterDims } from '../character/rig';
import mojaUrl from '../../assets/keeper/maja.glb?url';
import { ShooterBrain } from './brain';
import { SpringBones } from '../character/springs';
import { HandGrip } from '../character/handgrip';
import { ClipLayer, clipLibrary, type ClipLibrary } from '../character/clips';
import { ShooterClips } from './clipdir';

/** The home team's red #7 (the visiting keeper wears something else). */
export const HOME_KIT: Kit = { jersey: '#d62839', sleeve: '#d62839', stripe: null, shorts: '#ffffff', number: '#ffffff', edge: null, hair: '#55453f', socks: '#d62839', trim: '#d62839' };
const SCALE = 1.05;

export interface ShooterHandle extends ShooterApi { brain(): ShooterBrain | null; reset(): void; rig(): CharacterRig | null; ready(): boolean; clips(): ClipLayer | null }

/**
 * The player's character in the third-person view (Maja, right-handed). Driven only by the game loop through the ref:
 * update(dt, frame) each frame, hand() to park the ball, throw(shot) on release, outcome(r) after the result.
 */
const _cr = new THREE.Vector3();
/** where her carrying palm faces: up and at the goal, so the hand sits behind and under the ball */
const PALM_UP_GOAL = new THREE.Vector3(0.3, 0.5, -0.8).normalize();
/**
 * From the catch to the release her throwing hand carries the ball: `ball` is moved into the palm of the real hand.
 * In the catch both hands take it first, then it travels into the right.
 */
function gripBall(g: HandGrip, b: ShooterBrain, ball: THREE.Vector3, dt: number) {
  const k = b.mode === 'ready' || b.mode === 'drag' || (b.mode === 'throw' && b.mt < b.releaseAt + 0.05) ? 1 : b.mode === 'catch' ? THREE.MathUtils.smoothstep(b.mt, 0.32, 0.77) : 0;
  if (k > 0) { g.cradle(0, PALM_UP_GOAL, k, _cr); ball.lerp(_cr, k); g.hold(0, ball, k, 0, 0); b.ball.copy(ball); }
  if (b.mode === 'catch' && k < 0.5 && b.mt > 0.25) g.holdBall(ball, 1 - 2 * k);
  else if (b.mode === 'throw' && b.mt < b.releaseAt + 0.28) g.open(0, 1 - THREE.MathUtils.smoothstep(b.mt, b.releaseAt + 0.05, b.releaseAt + 0.28) * 0.6); // the fingers extend at the release
  g.apply(dt);
}

export const Shooter = forwardRef<ShooterHandle, { kit?: Kit }>(function Shooter({ kit = HOME_KIT }, ref) {
  const [gltf, setGltf] = useState<GLTF | null>(null);
  useEffect(() => { loadCharacter(mojaUrl).then(setGltf).catch((e) => console.warn('Shooter failed to load', e)); }, []);
  const kitRef = useRef(kit); kitRef.current = kit;

  const br = useRef<ShooterBrain | null>(null);
  const body = useMemo(() => {
    if (!gltf) return null;
    const saved = { ...D }; // D is shared with the keeper: build with her proportions, then restore
    const dims = characterDims(gltf.scene, SCALE);
    setProfile(dims);
    const sk = buildSkeleton(), brain = new ShooterBrain(sk);
    setProfile(saved);
    const fresh = () => { const sv = { ...D }; setProfile(dims); const b = new ShooterBrain(sk); setProfile(sv); return b; };
    br.current = brain;
    const rig = new CharacterRig(gltf.scene, sk, kitRef.current, SCALE, '7'), springs = new SpringBones(rig.group, SCALE); rig.setHairBones(springs.has('spring_hair'));
    return { sk, fresh, rig, springs, grip: new HandGrip(rig) };
  }, [gltf]);
  const [lib, setLib] = useState<ClipLibrary | null>(null);
  useEffect(() => { let on = true; clipLibrary().then((l) => on && setLib(l)); return () => { on = false; }; }, []);
  const dir = useMemo(() => (body && lib ? new ShooterClips(new ClipLayer(body.rig, lib)) : null), [body, lib]);
  useEffect(() => () => body?.rig.dispose(), [body]);
  useLayoutEffect(() => { body?.rig.setKit(kit); }, [kit, body]);

  // the ball's place this frame: the fingers are fitted to it before they move the hand a little, and the game launches / parks the ball there
  const ballFrame = useRef<THREE.Vector3 | null>(null); const ballValid = useRef(false);
  useImperativeHandle(ref, () => ({
    update(dt: number, f: ShooterFrame) {
      if (!body || !br.current) return; const b = br.current, rig = body.rig;
      b.tick(dt, f);
      rig.stable = FX.ik; dir?.pre(b); rig.update(b.out[CH.fist0], b.out[CH.fist1], 0, 0, dt); dir?.layer.update(dt); body.springs.update(dt); ballFrame.current ??= new THREE.Vector3(); b.ballPoint(ballFrame.current); ballValid.current = true; gripBall(body.grip, b, ballFrame.current, dt); rig.setFace(b.face, b.eyeYaw, b.eyePitch);
    },
    hand: (out: THREE.Vector3) => { if (!(body && br.current)) return out.set(SHOOTER_SPOT.x + 0.2, 1.5, SHOOTER_SPOT.z - 0.1); if (ballValid.current && ballFrame.current) return out.copy(ballFrame.current); br.current.ballPoint(out); return out; },
    throw: (shot) => br.current?.release(shot),
    released: () => !br.current || br.current.mt >= br.current.releaseAt,
    outcome: (r) => br.current?.result_(r),
    root: (out: THREE.Vector3) => out.copy(SHOOTER_SPOT),
    headTop: (out: THREE.Vector3) => (body ? body.rig.headTop(out) : out.set(SHOOTER_SPOT.x, 1.9, SHOOTER_SPOT.z)),
    brain: () => br.current, reset: () => { if (body) br.current = body.fresh(); dir?.reset(); ballValid.current = false; }, rig: () => body?.rig ?? null, ready: () => !!body, clips: () => dir?.layer ?? null,
  }), [body, dir]);

  if (import.meta.env.DEV) (window as unknown as { __shooterGrip?: () => HandGrip | null }).__shooterGrip = () => body?.grip ?? null;
  return body ? <><primitive object={body.sk.root} /><primitive object={body.rig.group} /></> : null;
});
export default Shooter;
