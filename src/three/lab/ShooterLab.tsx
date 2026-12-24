import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import { Shooter, type ShooterHandle } from '../shooter/Shooter';
import { motionMetrics } from './motionMetrics';
import type { BallPhase, ShooterFrame, ShotResult } from '../types';
import type { KeeperBrain } from '../keeper/brain';
import { BALL_R, GRAVITY, GOAL_H, GOAL_HALF, SHOOTER_SPOT } from '../constants';

import { libraryFromJson, setClipLibrary } from '../character/clips';
import { loadAnna } from '../keeper/anna';
if (new URLSearchParams(location.search).has('stopgap')) setClipLibrary(Promise.all([loadAnna(), fetch('/__stopgap/clips.json').then((r) => r.json())]).then(([g, j]) => libraryFromJson(g.scene, j)));

const VIEWS: Record<string, [number[], number[], number]> = {
  third: [[0.75, 2.0, 10.3], [0, 0.85, 0], 45],
  hand: [[0.9, 1.75, 8.7], [0.1, 1.6, 7.75], 22],
  handf: [[-0.1, 1.7, 6.6], [0.1, 1.6, 7.75], 22],
  tp: [[1.0, 1.7, 10.1], [-0.15, 1.1, 7.6], 38],
  front: [[0.7, 1.45, 5.6], [-0.2, 1.2, 7.75], 36],
  side: [[3.6, 1.3, 7.75], [-0.2, 1.15, 7.75], 36],
  close: [[0.9, 1.7, 9.0], [-0.2, 1.4, 7.75], 32],
  back: [[-1.4, 1.6, 9.6], [-0.2, 1.3, 7.2], 36],
};
type Ev = { t: number; run: () => void };
const sim = { t: 0, phase: 'hidden' as BallPhase, pull: 0, aim: null as THREE.Vector3 | null, ball: new THREE.Vector3(), vel: new THREE.Vector3(), flying: false, paused: false, follow: null as null | number[], events: [] as Ev[], lastShot: null as null | { x: number; y: number; speed: number } };

function Scene() {
  const api = useRef<ShooterHandle>(null);
  const ballM = useRef<THREE.Mesh>(null);
  const { camera } = useThree();
  const view = (n: string) => { const [p, l, fov] = VIEWS[n] ?? VIEWS.third; camera.position.set(p[0], p[1], p[2]); camera.lookAt(l[0], l[1], l[2]); (camera as THREE.PerspectiveCamera).fov = fov; camera.updateProjectionMatrix(); };
  const frame = (): ShooterFrame => ({ phase: sim.phase, drag: sim.phase === 'drag' ? { pull: sim.pull, aim: sim.aim } : null, ball: sim.ball, time: sim.t });
  const step = (dt: number) => {
    sim.t += dt; const A = api.current!;
    for (const e of sim.events) if (e.t <= sim.t && e.t > sim.t - dt - 1e-9) e.run();
    if (sim.flying) { sim.vel.y -= GRAVITY * dt; sim.ball.addScaledVector(sim.vel, dt); if (sim.ball.z < -1.2) sim.flying = false; }
    A.update(dt, frame());
    if (!sim.flying && sim.phase !== 'flying' && sim.phase !== 'done') A.hand(sim.ball);
    if (sim.follow) { const h = A.hand(new THREE.Vector3()), o = sim.follow; camera.position.set(h.x + o[0], h.y + o[1], h.z + o[2]); camera.lookAt(h); (camera as THREE.PerspectiveCamera).fov = 22; camera.updateProjectionMatrix(); }
  };
  useFrame((_, dt) => { if (!sim.paused && api.current?.ready()) step(Math.min(dt, 1 / 20)); if (ballM.current) { ballM.current.position.copy(sim.ball); ballM.current.visible = sim.phase !== 'hidden'; } });

  useEffect(() => {
    view(new URLSearchParams(location.search).get('view') ?? 'third');
    const A = () => api.current!;
    const reset = () => { A().reset(); sim.t = 0; sim.phase = 'hidden'; sim.pull = 0; sim.aim = null; sim.flying = false; };
    const doThrow = (x: number, y: number, speed: number) => {
      const aim = new THREE.Vector3(x, y, 0), hp = A().hand(new THREE.Vector3()); sim.phase = 'flying'; sim.lastShot = { x, y, speed };
      A().throw({ aim, speed, curve: 0 });
      const dx = aim.x - hp.x, dz = aim.z - hp.z, t = Math.hypot(dx, dz) / speed; sim.ball.copy(hp); sim.vel.set(dx / t, (aim.y - hp.y + 0.5 * GRAVITY * t * t) / t, dz / t); sim.flying = true;
    };
    /** a recorded script, so scrub() can replay it deterministically */
    const script = (name: string): Ev[] => {
      const ev: Ev[] = [], at = (t: number, run: () => void) => ev.push({ t, run });
      const ph = (t: number, p: BallPhase) => at(t, () => { sim.phase = p; });
      const full = (x: number, y: number, sp: number, res?: ShotResult) => {
        ph(1.0, 'ready'); ph(2.4, 'drag');
        for (let i = 0; i <= 12; i++) at(2.4 + i * 0.07, () => { sim.pull = i / 12; sim.aim = new THREE.Vector3(x, y, 0); });
        at(3.4, () => doThrow(x, y, sp)); if (res) at(4.0, () => { A().outcome(res); sim.phase = 'done'; });
      };
      switch (name) {
        case 'hidden': break;
        case 'catch': ph(0.8, 'ready'); break;
        case 'ready': ph(0.2, 'ready'); break;
        case 'throw': full(0.6, 1.4, 14); break;
        case 'soft': full(-0.8, 0.5, 10); break;
        default: full(0.6, 1.4, 14, name as ShotResult);
      }
      return ev;
    };
    const play = (name: string) => { reset(); sim.events = script(name); };
    const L = (window as any).__lab = {
      sim, view, cam: (p: number[], lk: number[], fov = 40) => { camera.position.set(p[0], p[1], p[2]); camera.lookAt(lk[0], lk[1], lk[2]); (camera as THREE.PerspectiveCamera).fov = fov; camera.updateProjectionMatrix(); }, follow: (o: number[] | null) => { sim.follow = o; }, ctl: () => api.current, reset, play,
      phase: (p: BallPhase) => { sim.phase = p; }, pull: (v: number, x?: number, y?: number) => { sim.pull = v; if (x !== undefined) sim.aim = new THREE.Vector3(x, y ?? 1, 0); },
      throw: doThrow, outcome: (r: ShotResult) => { A().outcome(r); sim.phase = 'done'; }, pause: (p: boolean) => { sim.paused = p; },
      /** deterministic replay of a named script to time t, then hold */
      scrub: (name: string, t: number) => { sim.paused = true; play(name); for (let i = 0; i < Math.round(t * 60); i++) step(1 / 60); if (ballM.current) { ballM.current.position.copy(sim.ball); ballM.current.visible = sim.phase !== 'hidden'; } },
      metrics: (names?: string[]) => {
        const out: Record<string, unknown> = {}; sim.paused = true;
        for (const n of names ?? ['hidden', 'catch', 'throw', 'soft', 'goal', 'corner', 'save', 'post', 'miss']) {
          play(n); const m = motionMetrics(A().rig()!, () => A().brain() as unknown as KeeperBrain), T = n === 'hidden' ? 8 : n === 'catch' ? 3 : 7;
          for (let i = 0; i < Math.round(T * 60); i++) { step(1 / 60); m.sample(1 / 60, i > 30); } out[n] = m.result();
        }
        reset(); sim.events = []; return out;
      },
    };
    void L; void BALL_R; void GOAL_H; void GOAL_HALF; void SHOOTER_SPOT;
    return () => { delete (window as any).__lab; };
  }, []); // eslint-disable-line

  return (
    <>
      <Stage />
      <mesh rotation-x={-Math.PI / 2} receiveShadow><planeGeometry args={[40, 40]} /><meshPhysicalMaterial color="#2a6db3" roughness={0.35} clearcoat={0.5} clearcoatRoughness={0.3} /></mesh>
      <mesh position={[0, 0.003, 7]} rotation-x={-Math.PI / 2}><planeGeometry args={[3.5, 0.06]} /><meshBasicMaterial color="#fff" /></mesh>
      <Shooter ref={api} />
      <mesh ref={ballM} castShadow><sphereGeometry args={[BALL_R, 24, 16]} /><meshStandardMaterial color="#ffd23f" roughness={0.5} /></mesh>
    </>
  );
}

export default function ShooterLab() {
  return (
    <Canvas shadows camera={{ position: [0.75, 2, 10.3], fov: 45, near: 0.1, far: 80 }} dpr={1} gl={{ antialias: true, preserveDrawingBuffer: true }}>
      <Scene />
    </Canvas>
  );
}
