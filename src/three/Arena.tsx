import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { MeshReflectorMaterial } from '@react-three/drei';
import * as THREE from 'three';
import type { ArenaApi } from './types';
import { useQualityConfig, type QualityConfig } from './quality';
import { floorTexture, floorGeometry, FLOOR_CENTER_Z } from './arena/floor';
import { ledTextures, LED_PERIOD, LED_H, type LedSet } from './arena/led';
import { Crowd, makeCrowdU } from './arena/Crowd';
import { Stands, Roof, Shafts, Scoreboard, FarGoal, RIG_X, RIG_Z, RIG_Y } from './arena/Structure';
import { Flashes, RigFlares, LedSpill, ContactBlobs, SpotPool, makeFxU } from './arena/ArenaEffects';
import { Beams } from './arena/Beams';
import { gradePunch, moment } from './arena/fx';

const RIG_POS = RIG_X.flatMap((x) => RIG_Z.map((z) => [x, RIG_Y - 0.1, z] as [number, number, number]));

/** Tuning knobs for the floor reflection. */
export const FLOOR = { strength: 1.0, roughness: 0.24, mixBlur: 1.6 };

/** Adds the planar reflection as Fresnel-weighted light (drei's own blend multiplies the blue floor colour, which tints it). */
function patchReflector(m: THREE.MeshStandardMaterial) {
  const orig = Object.getPrototypeOf(m).onBeforeCompile as (s: THREE.WebGLProgramParametersWithUniforms, r: THREE.WebGLRenderer) => void;
  m.onBeforeCompile = function (this: THREE.Material, shader, r) {
    orig.call(this, shader, r);
    shader.uniforms.uRefl = { value: FLOOR.strength };
    shader.fragmentShader = shader.fragmentShader
      .replace('uniform float cameraNear;', 'uniform float cameraNear; uniform float uRefl;')
      .replace(/diffuseColor\.rgb = diffuseColor\.rgb \* \(\(1\.0 - min\(1\.0, mirror\)\) \+ newMerge\.rgb \* mixStrength\);/,
        `float rf = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 4.0);
         totalEmissiveRadiance += max(newMerge.rgb, 0.0) * mixStrength * uRefl * (0.06 + 0.94 * rf);`);
  };
  m.customProgramCacheKey = () => 'arenaFloor';
}

function Floor({ cfg }: { cfg: QualityConfig }) {
  const gl = useThree((s) => s.gl);
  const map = useMemo(() => floorTexture(cfg.floorTex, gl.capabilities.getMaxAnisotropy()), [cfg.floorTex, gl]);
  const geo = useMemo(floorGeometry, []);
  return (
    <mesh geometry={geo} rotation-x={-Math.PI / 2} position={[0, 0, FLOOR_CENTER_Z]} receiveShadow>
      {cfg.reflector ? (
        <MeshReflectorMaterial
          key={cfg.reflector} ref={(m: THREE.MeshStandardMaterial | null) => { if (m) patchReflector(m); }}
          map={map} color="#ffffff" resolution={cfg.reflector} blur={cfg.reflectorBlur} mixBlur={FLOOR.mixBlur} mixStrength={1} mirror={0}
          roughness={FLOOR.roughness} metalness={0} envMapIntensity={0.2} depthScale={0}
        />
      ) : (
        <meshPhysicalMaterial map={map} roughness={0.5} metalness={0} clearcoat={0.7} clearcoatRoughness={0.28} envMapIntensity={1} />
      )}
    </mesh>
  );
}

/** Advertising boards: back + both sides, one shared LED material (texture swap + scroll, nothing redrawn). */
function Boards({ led, mat }: { led: LedSet; mat: THREE.MeshBasicMaterial }) {
  const mk = (w: number) => {
    const g = new THREE.PlaneGeometry(w, LED_H);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * (w / LED_PERIOD));
    return g;
  };
  const back = useMemo(() => mk(27.6), []), side = useMemo(() => mk(47.4), []);
  void led;
  const housing = <meshStandardMaterial color="#0a111f" roughness={0.6} metalness={0.4} />;
  return (
    <>
      <mesh geometry={back} material={mat} position={[0, 0.62, -3]} />
      <mesh position={[0, 0.58, -3.07]}><boxGeometry args={[28, 1.25, 0.12]} />{housing}</mesh>
      <mesh geometry={side} material={mat} position={[-13.6, 0.62, 20.7]} rotation-y={Math.PI / 2} />
      <mesh position={[-13.67, 0.58, 20.7]}><boxGeometry args={[0.12, 1.25, 47.6]} />{housing}</mesh>
      <mesh geometry={back} material={mat} position={[0, 0.62, 43.4]} rotation-y={Math.PI} />
      <mesh geometry={side} material={mat} position={[13.6, 0.62, 20.7]} rotation-y={-Math.PI / 2} />
      <mesh position={[13.67, 0.58, 20.7]}><boxGeometry args={[0.12, 1.25, 47.6]} />{housing}</mesh>
    </>
  );
}

// dev: ?dt=0.033 steps the arena clock per rendered frame, in lock-step with Court3D's fixed-step game time
const FIXED_DT = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('dt')) || 0 : 0;
const ledMode = { idle: 0, goal: 1, save: 2 } as const;

const Arena = forwardRef<ArenaApi>(function Arena(_, ref) {
  const cfg = useQualityConfig();
  const camera = useThree((s) => s.camera);
  const led = useMemo(ledTextures, []);
  const u = useMemo(makeCrowdU, []);
  const fu = useMemo(makeFxU, []);
  const spill = useRef(new THREE.Color(0.1, 0.2, 0.5)), spillT = useMemo(() => new THREE.Color(), []);
  const chase = useMemo(() => ({ uChase: { value: 0 }, uT: fu.uTime }), [fu]);
  const ledMat = useMemo(() => {
    const m = new THREE.MeshBasicMaterial({ map: led.idle, color: new THREE.Color(1.5, 1.5, 1.5) });
    // goal chase: a bright band running along the boards
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, chase);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uChase, uT;')
        .replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb *= 1.0 + uChase * 2.2 * smoothstep(0.55, 1.0, 0.5 + 0.5 * sin(vMapUv.x * 1.6 - uT * 11.0));');
    };
    m.customProgramCacheKey = () => 'ledChase';
    return m;
  }, [led, chase]);
  const st = useRef({ tension: 0, target: 0, mode: 0 as number, modeT: 0, modeDur: 0 });

  // The crowd lives on layer 1 so the floor reflection (layer 0 only) skips thousands of people; the main camera sees both.
  useEffect(() => { camera.layers.enable(1); }, [camera]);

  const clock = useRef(0);
  const api = useRef<ArenaApi | null>(null);
  useImperativeHandle(ref, () => (api.current = {
    react(kind) {
      const t = u.uTime.value, s = st.current;
      if (kind === 'goal' || kind === 'corner') {
        u.uJump.value.set(t, 3.2, kind === 'corner' ? 0.46 : 0.38, 0);
        s.mode = ledMode.goal; s.modeT = 0; s.modeDur = 3.4;
        fu.uBurst.value.set(t, kind === 'corner' ? 5.0 : 3.6, kind === 'corner' ? 1.6 : 1.1); fu.uBeam.value.set(t, kind === 'corner' ? 5.0 : 3.8, fu.uBeam.value.z, fu.uBeam.value.w); gradePunch('goal', kind === 'corner' ? 0.8 : 1);
      } else if (kind === 'save') {
        u.uSave.value.set(t, 2.0, 0.2, Math.random() < 0.5 ? -1 : 1);
        s.mode = ledMode.save; s.modeT = 0; s.modeDur = 2.4;
        fu.uBurst.value.set(t, 2.6, 0.8); fu.uBeam.value.set(fu.uBeam.value.x, fu.uBeam.value.y, t, 3.2); gradePunch('save');
      } else if (kind === 'tease' || kind === 'laugh') {
        u.uJump.value.set(t, 1.8, 0.1, 0); fu.uBurst.value.set(t, 1.6, 0.35);
      } else u.uOoh.value.set(t, 1.5, 0.38); // miss / post / weak: "ooh"
    },
    setTension(v) { st.current.target = Math.min(1, Math.max(0, v)); },
  }), [u, fu]);

  // dev hook: window.__arena.react('goal') / .setTension(1)
  useEffect(() => { (window as unknown as { __arena: unknown }).__arena = { react: (k: Parameters<ArenaApi['react']>[0]) => api.current?.react(k), setTension: (v: number) => api.current?.setTension(v) }; });

  useFrame((state, dtRaw) => {
    const dt = FIXED_DT || Math.min(dtRaw, 0.1), s = st.current;
    clock.current += FIXED_DT || dtRaw; u.uTime.value = fu.uTime.value = clock.current;
    s.tension += (s.target - s.tension) * Math.min(1, dt * 2.2);
    u.uTension.value = fu.uTension.value = s.tension;
    // moment lighting: dim + spot pool while dragging (setTension >= ~0.5), strobe from the rigs on a goal
    const dragT = Math.min(1, Math.max(0, (s.target - 0.4) / 0.3));
    moment.dim += (dragT - moment.dim) * Math.min(1, dt * (dragT > moment.dim ? 3 : 2));
    fu.uDim.value = moment.dim;
    const tt = clock.current, gt = tt - fu.uBeam.value.x, gd = Math.min(1.3, fu.uBeam.value.y * 0.3);
    moment.strobe = gt > 0 && gt < gd ? (gt * 9 % 1 < 0.5 ? 1 : 0) * (1 - gt / gd) : 0;
    chase.uChase.value = gt > 0 && gt < fu.uBeam.value.y ? Math.min(1, gt * 6) * (1 - Math.max(0, gt - (fu.uBeam.value.y - 1.2)) / 1.2) : 0;
    // LED boards: scroll the idle strip; flash mode swaps the map and pulses
    if (s.mode) {
      s.modeT += dt;
      if (s.modeT > s.modeDur) { s.mode = 0; ledMat.map = led.idle; ledMat.color.setScalar(1.5); }
      else {
        const tex = s.mode === ledMode.goal ? led.goal : led.save;
        ledMat.map = tex;
        tex.offset.x = (tex.offset.x + dt * (s.mode === ledMode.goal ? 0.18 : 0.1)) % 1;
        const pulse = 1.6 + 0.9 * Math.max(0, Math.sin(s.modeT * 16)) * (s.mode === ledMode.goal ? 1 : 0.5);
        ledMat.color.setScalar(pulse);
      }
    }
    // floor spill follows the board mood: cool blue idle, hot orange on a goal, cyan on a save
    if (s.mode === ledMode.goal) spillT.setRGB(1.0, 0.45, 0.12).multiplyScalar(0.5 + 0.3 * Math.max(0, Math.sin(s.modeT * 16)));
    else if (s.mode === ledMode.save) spillT.setRGB(0.15, 0.7, 1.0).multiplyScalar(0.5);
    else spillT.setRGB(0.14, 0.3, 0.8).multiplyScalar(0.3 + 0.15 * s.tension);
    spill.current.lerp(spillT, Math.min(1, dt * 8));
    if (!s.mode) led.idle.offset.x = (led.idle.offset.x + dt * 0.04) % 1;
  });

  return (
    <group>
      <Floor cfg={cfg} />
      <Boards led={led} mat={ledMat} />
      <LedSpill colorRef={spill} />
      <ContactBlobs />
      <Flashes u={fu} count={cfg.flashes} />
      <SpotPool u={fu} />
      {cfg.beams > 0 && <Beams u={fu} count={cfg.beams} />}
      {cfg.flares && <RigFlares pos={RIG_POS} />}
      <Stands />
      <Crowd u={u} cfg={cfg} />
      <Roof />
      {cfg.haze && <Shafts />}
      <Scoreboard />
      <FarGoal />
    </group>
  );
});
export default Arena;
