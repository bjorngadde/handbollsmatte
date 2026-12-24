import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import Arena from '../Arena';
import Effects from '../Effects';
import { CAM_HOME, GOAL_H, GOAL_HALF, POST, KEEPER_HOME } from '../constants';
import { setQuality, getQuality, type Quality } from '../quality';
import type { ArenaApi } from '../types';
import { setFocus, gradePunch } from '../arena/fx';

const VIEWS: Record<string, [number[], number[]]> = {
  home: [CAM_HOME.pos.toArray(), CAM_HOME.look.toArray()],
  reverse: [[0, 2.4, -2.6], [0, 1.0, 14]],
  wide: [[0, 7, 15], [0, 1.5, 0]],
  low: [[0.6, 0.4, 6.5], [0, 0.9, 0]],
  side: [[-9, 3, 7], [0, 2, 0]],
  up: [[0, 1.5, 9.4], [0, 8, 14]],
  far: [[0, 1.6, 15], [0, 0.8, 0]],
  far2: [[3, 1.3, 13], [-1, 0.5, 4]],
};

function PlaceholderGoal() {
  const stripes = (h: number, y0: number, vertical: boolean) =>
    Array.from({ length: Math.ceil(h / 0.2) }, (_, i) => <mesh key={i} castShadow position={vertical ? [0, y0 + i * 0.2 + 0.1, 0] : [y0 + i * 0.2 + 0.1, 0, 0]}><boxGeometry args={vertical ? [POST, 0.2, POST] : [0.2, POST, POST]} /><meshStandardMaterial color={i % 2 ? '#fff' : '#e63946'} roughness={0.35} /></mesh>);
  return (
    <group>
      <group position={[-GOAL_HALF - POST / 2, 0, 0]}>{stripes(GOAL_H, 0, true)}</group>
      <group position={[GOAL_HALF + POST / 2, 0, 0]}>{stripes(GOAL_H, 0, true)}</group>
      <group position={[0, GOAL_H + POST / 2, 0]}>{stripes(GOAL_HALF * 2, -GOAL_HALF, false)}</group>
      <mesh position={[0, GOAL_H / 2, -0.9]}><planeGeometry args={[3, GOAL_H]} /><meshStandardMaterial color="#cfd8e6" transparent opacity={0.25} side={THREE.DoubleSide} /></mesh>
    </group>
  );
}

function Rig() {
  const arena = useRef<ArenaApi>(null);
  const { camera, gl } = useThree();
  const want = useRef({ pos: new THREE.Vector3(...VIEWS.home[0]), look: new THREE.Vector3(...VIEWS.home[1]) });
  const frame = useRef({ calls: 0, triangles: 0, geometries: 0, textures: 0, fps: 0 });
  const dts = useRef<number[]>([]);
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.fov = 40; cam.updateProjectionMatrix();
    gl.info.autoReset = false;
    const w = window as any;
    w.__lab = {
      view(v: string) { const [p, l] = VIEWS[v]; want.current.pos.set(p[0], p[1], p[2]); want.current.look.set(l[0], l[1], l[2]); },
      cam(p: number[], l: number[]) { want.current.pos.set(p[0], p[1], p[2]); want.current.look.set(l[0], l[1], l[2]); },
      react: (k: any) => arena.current?.react(k),
      tension: (v: number) => arena.current?.setTension(v),
      focus: (d: number | null, o?: { range?: number; blur?: number }) => setFocus(d, o),
      grade: (k: any, s?: number) => gradePunch(k, s),
      quality: (q: Quality) => setQuality(q),
      stats: () => ({ ...frame.current, quality: getQuality(), dpr: gl.getPixelRatio() }),
    };
  }, [camera, gl]);
  useFrame((_, dt) => {
    const f = frame.current, r = gl.info.render;
    f.calls = r.calls; f.triangles = r.triangles; f.geometries = gl.info.memory.geometries; f.textures = gl.info.memory.textures;
    gl.info.reset();
    dts.current.push(dt); if (dts.current.length > 30) dts.current.shift();
    f.fps = 1 / (dts.current.reduce((a, b) => a + b, 0) / dts.current.length);
    camera.position.copy(want.current.pos); camera.lookAt(want.current.look);
  }, -1);
  return (
    <>
      <Arena ref={arena} />
      <PlaceholderGoal />
      <mesh castShadow position={[KEEPER_HOME.x, 0.95, KEEPER_HOME.z]}>
        <capsuleGeometry args={[0.28, 1.34, 8, 24]} /><meshStandardMaterial color="#f4c20d" roughness={0.5} />
      </mesh>
      <mesh castShadow position={[0.6, 0.095, 3]}><sphereGeometry args={[0.095, 24, 16]} /><meshStandardMaterial color="#ffd23f" roughness={0.4} /></mesh>
    </>
  );
}

export default function ArenaLab() {
  return (
    <Canvas shadows dpr={1} camera={{ fov: 40, near: 0.1, far: 140, position: CAM_HOME.pos.toArray() }} gl={{ antialias: true, powerPreference: 'high-performance' }}>
      <Stage />
      <Rig />
      {new URLSearchParams(location.search).get('fx') !== '0' && <Effects />}
    </Canvas>
  );
}
