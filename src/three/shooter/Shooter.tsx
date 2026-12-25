import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Kit } from '../../keepers';
import type { ShooterApi, ShooterFrame } from '../types';
import { createShooterBody, createShooterHandle } from './body';
import { loadCharacter } from '../character/load';
import type { CharacterRig } from '../character/rig';
import mojaUrl from '../../assets/keeper/maja.glb?url';
import type { ShooterBrain } from './brain';
import type { HandGrip } from '../character/handgrip';
import { ClipLayer, clipLibrary, type ClipLibrary } from '../character/clips';
import { ShooterClips } from './clipdir';

/** The home team's red #7 (the visiting keeper wears something else). */
export const HOME_KIT: Kit = { jersey: '#d62839', sleeve: '#d62839', stripe: null, shorts: '#ffffff', number: '#ffffff', edge: null, hair: '#55453f', socks: '#d62839', trim: '#d62839' };

/**
 * The player's character in the third-person view (Maja, right-handed). Driven only by the game loop through the ref:
 * update(dt, frame) each frame, hand() to park the ball, throw(shot) on release, outcome(r) after the result.
 */

export interface ShooterHandle extends ShooterApi { brain(): ShooterBrain | null; reset(): void; rig(): CharacterRig | null; ready(): boolean; clips(): ClipLayer | null }

export const Shooter = forwardRef<ShooterHandle, { kit?: Kit }>(function Shooter({ kit = HOME_KIT }, ref) {
  const [gltf, setGltf] = useState<GLTF | null>(null);
  useEffect(() => { loadCharacter(mojaUrl).then(setGltf).catch((e) => console.warn('Shooter failed to load', e)); }, []);
  const kitRef = useRef(kit); kitRef.current = kit;

  const br = useRef<ShooterBrain | null>(null);
  const body = useMemo(() => {
    if (!gltf) return null;
    const made = createShooterBody(gltf.scene, kitRef.current);
    br.current = made.brain;
    return made;
  }, [gltf]);
  const [lib, setLib] = useState<ClipLibrary | null>(null);
  useEffect(() => { let on = true; clipLibrary().then((l) => on && setLib(l)); return () => { on = false; }; }, []);
  const dir = useMemo(() => (body && lib ? new ShooterClips(new ClipLayer(body.rig, lib)) : null), [body, lib]);
  useEffect(() => () => body?.rig.dispose(), [body]);
  useLayoutEffect(() => { body?.rig.setKit(kit); }, [kit, body]);

  // the ball's place this frame: the fingers are fitted to it before they move the hand a little, and the game launches / parks the ball there
  const ballFrame = useRef<THREE.Vector3 | null>(null); const ballValid = useRef(false);
  useImperativeHandle(ref, () => createShooterHandle({ body, dir, brain: br, ballFrame, ballValid }), [body, dir]);

  if (import.meta.env.DEV) (window as unknown as { __shooterGrip?: () => HandGrip | null }).__shooterGrip = () => body?.grip ?? null;
  return body ? <><primitive object={body.sk.root} /><primitive object={body.rig.group} /></> : null;
});
export default Shooter;
