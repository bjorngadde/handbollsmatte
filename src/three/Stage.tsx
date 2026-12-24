import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import * as THREE from 'three';
import { moment } from './arena/fx';
import { qualityConfig, sampleFrame, useQuality } from './quality';

/** Tone mapper: shared with <Effects/> (the composer tone-maps itself). ?tone=agx|neutral|aces for A/B in the lab. */
const t = new URLSearchParams(location.search).get('tone') ?? 'neutral';
export const TONE = {
  three: t === 'agx' ? THREE.AgXToneMapping : t === 'aces' ? THREE.ACESFilmicToneMapping : THREE.NeutralToneMapping,
  pp: t === 'agx' ? 'AGX' : t === 'aces' ? 'ACES_FILMIC' : 'NEUTRAL',
} as const;
export const EXPOSURE = 1.0;
export const HAZE = '#0a1226';

/** One warm key light with a tight shadow frustum round the goal mouth and the keeper (and the last metres of the ball's flight). */
function Key({ size }: { size: number }) {
  const light = useRef<THREE.DirectionalLight>(null!);
  const target = useRef<THREE.Object3D>(null!);
  useEffect(() => { light.current.target = target.current; }, []);
  useFrame(() => { light.current.intensity = 2.7 * (1 + 0.14 * moment.dim + 0.5 * moment.strobe); }); // the drag spotlight pushes the key up
  return (
    <>
      <object3D ref={target} position={[0, 0.9, 1.0]} />
      <directionalLight
        ref={light} key={size} position={[5, 10, 7]} intensity={2.7} color="#ffe9cf" castShadow={size > 0}
        shadow-mapSize={[size || 1, size || 1]} shadow-bias={-0.0003} shadow-normalBias={0.025} shadow-radius={5} shadow-blurSamples={12}
        shadow-camera-left={-4.2} shadow-camera-right={4.2} shadow-camera-top={4.2} shadow-camera-bottom={-3.4} shadow-camera-near={4} shadow-camera-far={20}
      />
    </>
  );
}

/** Lights, fog, environment, renderer settings and the auto-quality sampler. Rendered inside a <Canvas>. */
export default function Stage() {
  const q = useQuality(), cfg = qualityConfig(q);
  const hemi = useRef<THREE.HemisphereLight>(null!), rim = useRef<THREE.DirectionalLight>(null!);
  const gl = useThree((s) => s.gl), scene = useThree((s) => s.scene), setDpr = useThree((s) => s.setDpr);

  useEffect(() => {
    gl.toneMapping = TONE.three; gl.toneMappingExposure = EXPOSURE; gl.outputColorSpace = THREE.SRGBColorSpace;
    gl.shadowMap.type = THREE.PCFSoftShadowMap; // VSM tried: light bleeding through the net; PCFSoft + radius is cleaner
    scene.environmentIntensity = 0.7;
  }, [gl, scene]);
  useEffect(() => { setDpr(Math.min(window.devicePixelRatio || 1, cfg.dprMax)); }, [setDpr, cfg.dprMax]);
  useEffect(() => { gl.info.autoReset = false; }, [gl]);
  // per-frame render stats (all passes) for budgeting: window.__stats = { calls, triangles }
  useFrame((_, dt) => {
    sampleFrame(dt);
    // moment lighting: drag dims the house ~15%, goal strobe flashes it
    const d = moment.dim, st = moment.strobe;
    hemi.current.intensity = 0.85 * (1 - 0.18 * d) + 1.1 * st;
    rim.current.intensity = 3.0 * (1 - 0.1 * d) + 3.0 * st;
    scene.environmentIntensity = 0.7 * (1 - 0.2 * d) + 0.5 * st;
    const r = gl.info.render; (window as unknown as { __stats: unknown }).__stats = { calls: r.calls, triangles: r.triangles }; gl.info.reset();
  }, -1000);

  return (
    <>
      <color attach="background" args={[HAZE]} />
      <fog attach="fog" args={[HAZE, 9, 48]} />
      <hemisphereLight ref={hemi} args={['#c4d8ff', '#26406b', 0.85]} />
      <Key size={cfg.shadowMap} />
      {/* strong cool rim from behind the goal, a warm low fill from the shooter's side */}
      <directionalLight ref={rim} position={[-6, 5, -9]} intensity={3.0} color="#6fa4ff" />
      <directionalLight position={[7, 4, -7]} intensity={1.5} color="#8bb6ff" />
      <directionalLight position={[-6, 2.5, 10]} intensity={0.55} color="#ffd8b4" />
      <Environment resolution={256} frames={1}>
        {/* the ceiling rigs: three rows of long panels */}
        {[-8, 0, 8].map((x) => [-7, 4, 15].map((z) => (
          <Lightformer key={`${x}${z}`} form="rect" intensity={6} color="#f1f5ff" position={[x, 12, z]} rotation-x={Math.PI / 2} scale={[6, 1.5, 1]} />
        )))}
        <Lightformer form="rect" intensity={1.4} color="#4f86d8" position={[0, 3, -15]} scale={[34, 6, 1]} />
        <Lightformer form="rect" intensity={1.0} color="#4f86d8" position={[-16, 3, 4]} rotation-y={Math.PI / 2} scale={[34, 6, 1]} />
        <Lightformer form="rect" intensity={1.0} color="#4f86d8" position={[16, 3, 4]} rotation-y={-Math.PI / 2} scale={[34, 6, 1]} />
        <Lightformer form="rect" intensity={1.6} color="#ffd9a8" position={[0, 2, 16]} rotation-y={Math.PI} scale={[34, 5, 1]} />
        <Lightformer form="rect" intensity={2.4} color="#ffffff" position={[0, 0.7, -9]} scale={[26, 0.8, 1]} />
      </Environment>
    </>
  );
}
