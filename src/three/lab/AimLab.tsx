import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import Arena from '../Arena';
import Goal from '../Goal';
import Effects from '../Effects';
import AimGuide, { type AimGuideApi } from '../AimGuide';
import { CAM_HOME, BALL_READY, BALL_R } from '../constants';
import { dragShot, type Sample, type Shot } from '../flick';
import { guidePath } from '../physics';
import { setQuality, type Quality } from '../quality';

/** ?scene=aim. window.__lab.drag(dxPx, dyPx, ms, bend?, strength?) simulates a drag from the ball; .hide(); .quality(q). */
function Rig() {
  const guide = useRef<AimGuideApi>(null);
  const { camera, gl, size } = useThree();
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.position.copy(CAM_HOME.pos); cam.lookAt(CAM_HOME.look); cam.fov = 40; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    (window as any).__lab = {
      drag(dx: number, dy: number, ms = 150, bend = 0, strength = 1) {
        const p = BALL_READY.clone().project(cam);
        const bx = (p.x * 0.5 + 0.5) * size.width, by = (-p.y * 0.5 + 0.5) * size.height;
        const n = 12, s: Sample[] = [];
        for (let i = 0; i <= n; i++) { const f = i / n, off = bend * Math.sin(Math.PI * f) * Math.hypot(dx, dy); s.push({ x: bx + dx * f - dy / Math.hypot(dx, dy) * off, y: by + dy * f + dx / Math.hypot(dx, dy) * off, t: 1000 + ms * f }); }
        let shot: Shot | null = null;
        for (let k = 0; k < 8; k++) shot = dragShot(s, cam, size, BALL_READY, shot);
        if (!shot) { guide.current?.hide(); return 'null'; }
        const t0 = performance.now();
        const g = guidePath(BALL_READY, shot);
        guide.current?.show(g.path, g.target, g, strength);
        return `${g.onTarget ? (g.corner ? 'corner' : 'goal') : 'miss'} aim ${shot.aim.x.toFixed(2)},${shot.aim.y.toFixed(2)} v${shot.speed.toFixed(1)} curve ${shot.curve.toFixed(2)} ${(performance.now() - t0).toFixed(1)}ms`;
      },
      hide: () => guide.current?.hide(),
      quality: (q: Quality) => setQuality(q),
    };
  }, [camera, size]);
  useFrame(() => { camera.position.copy(CAM_HOME.pos); camera.lookAt(CAM_HOME.look); });
  void gl;
  return (
    <>
      <Arena />
      <Goal />
      <mesh position={BALL_READY}><sphereGeometry args={[BALL_R, 32, 16]} /><meshStandardMaterial color="#ffd23f" roughness={0.4} /></mesh>
      <AimGuide ref={guide} />
    </>
  );
}

export default function AimLab() {
  return (
    <Canvas shadows dpr={1} camera={{ fov: 40, near: 0.1, far: 140, position: CAM_HOME.pos.toArray() }} gl={{ antialias: true }}>
      <Stage />
      <Rig />
      <Effects />
    </Canvas>
  );
}
