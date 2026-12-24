import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import { Keeper, type KeeperHandle } from '../keeper/Keeper';
import { kitFor } from '../../keepers';
import type { KeeperFrame, Mood, ShotPrediction } from '../types';
import { addTestChains } from '../character/springs';
import { BALL_R, BALL_READY, GRAVITY, KEEPER_HOME } from '../constants';

// Lab for the physics layer: spring bones (a synthetic test chain is added when the model has no spring_* bones) and hit reactions.
// window.__lab.scrub('idle'|'dive'|'cheer'|'chest'|'hand'|'head', t, dt?) replays a scenario deterministically; view('close'|'back'|'side'|'home').
const VIEWS: Record<string, [number[], number[], number]> = {
  home: [[0, 1.5, 6], [0, 1, 0.6], 38], close: [[0.9, 1.6, 3.2], [0, 1.25, 0.6], 38], back: [[-1.2, 1.6, -1.4], [0, 1.15, 0.6], 38],
  side: [[3.6, 1.35, 0.7], [0, 1.1, 0.6], 36], front: [[0, 1.4, 3.6], [0, 1.1, 0.6], 36], backhi: [[0.9, 1.7, -1.8], [0, 1.2, 0.6], 36],
};
const sim = { t: 0, mood: 'idle' as Mood, ball: { phase: 'ready' as 'ready' | 'flying' | 'done', pos: new THREE.Vector3().copy(BALL_READY), vel: new THREE.Vector3() }, paused: false, hits: [] as { t: number; p: THREE.Vector3; v: THREE.Vector3; part: any }[], test: new URLSearchParams(location.search).get('test') !== '0' };

function predict(pos: THREE.Vector3, vel: THREE.Vector3): ShotPrediction {
  const p = pos.clone(), v = vel.clone(), path: THREE.Vector3[] = [], dt = 1 / 60; let cross: THREE.Vector3 | null = null, tc = 0;
  for (let i = 0; i < 240; i++) { path.push(p.clone()); if (!cross && p.z <= KEEPER_HOME.z) { cross = p.clone(); tc = i * dt; } v.y -= GRAVITY * dt; p.addScaledVector(v, dt); if (p.z < -0.2) break; }
  return { cross: cross ?? p.clone(), t: tc, onTarget: true, speed: vel.length(), path };
}

function Scene() {
  const api = useRef<KeeperHandle>(null);
  const { camera } = useThree();
  const ball = useRef<THREE.Mesh>(null);
  const kit = kitFor('klassisk');
  const base = useRef({ p: new THREE.Vector3(), l: new THREE.Vector3() });
  const setView = (n: string) => { const [p, l, fov] = VIEWS[n] ?? VIEWS.home; base.current.p.set(p[0], p[1], p[2]); base.current.l.set(l[0], l[1], l[2]); camera.position.set(p[0], p[1], p[2]); camera.lookAt(l[0], l[1], l[2]); (camera as THREE.PerspectiveCamera).fov = fov; camera.updateProjectionMatrix(); };
  useEffect(() => { setView(new URLSearchParams(location.search).get('view') ?? 'close'); }, []); // eslint-disable-line
  const added = useRef(false);
  const ensureTest = () => {
    const A = api.current; const rig = A?.rig(); const ph = A?.phys();
    if (!rig || !ph) return false;
    if (!added.current) { added.current = true; if (sim.test && ph.springs.count === 0) { addTestChains(rig.group, rig.scale); ph.springs.rebuild(); ph.sync(); } }
    return true;
  };
  const frame = (): KeeperFrame => ({ level: 'medel', goals: 0, mood: sim.mood, ball: { phase: sim.ball.phase === 'flying' ? 'flying' : 'ready', pos: sim.ball.pos, vel: sim.ball.vel }, aim: null, time: sim.t });
  const step = (dt: number) => {
    sim.t += dt;
    const b = sim.ball; if (b.phase === 'flying') { b.vel.y -= GRAVITY * dt; b.pos.addScaledVector(b.vel, dt); if (b.pos.z < -1) b.phase = 'done'; }
    api.current!.update(dt, frame());
    const bx = api.current!.brain().x; camera.position.set(base.current.p.x + bx, base.current.p.y, base.current.p.z); camera.lookAt(base.current.l.x + bx, base.current.l.y, base.current.l.z);
    for (const h of sim.hits) if (h.t >= 0 && sim.t >= h.t) { h.t = -1; api.current!.touched({ point: h.p, part: h.part }); api.current!.phys()!.hit(h.p, h.v, h.part); }
  };
  useFrame((_, dt) => { if (!ensureTest()) return; if (!sim.paused) step(Math.min(dt, 1 / 20)); const m = ball.current; if (m) { m.visible = sim.ball.phase !== 'done'; m.position.copy(sim.ball.pos); } });
  useEffect(() => {
    const A = () => api.current!;
    const fire = (x: number, y: number, speed: number) => { const b = sim.ball; b.pos.copy(BALL_READY); b.phase = 'flying'; const dx = x - b.pos.x, dz = -b.pos.z, d = Math.hypot(dx, dz), t = d / speed; b.vel.set(dx / t, (y - b.pos.y + 0.5 * GRAVITY * t * t) / t, dz / t); A().shot(predict(b.pos, b.vel)); };
    (window as any).__lab = {
      sim, ctl: () => api.current, view: setView, ready: () => ensureTest(),
      pause: (p: boolean) => { sim.paused = p; },
      /** scenario replay from t=0 to t (s) at a fixed dt */
      scrub: (name: string, t: number, dt = 1 / 60) => {
        sim.paused = true; ensureTest(); A().reset(); sim.t = 0; sim.mood = 'idle'; sim.ball.phase = 'ready'; sim.hits.length = 0;
        const rig = A().rig()!; const hp = rig.bone('spine_03').getWorldPosition(new THREE.Vector3());
        if (name === 'dive') fire(1.3, 0.2, 12); else if (name === 'cheer') sim.mood = 'cheer'; else if (name === 'laugh') sim.mood = 'laugh';
        const hit = (p: THREE.Vector3, part: string, speed: number, at = 1) => sim.hits.push({ t: at, p, v: new THREE.Vector3(0, 0, -speed), part });
        const spd = Number((window as any).__lab.speed ?? 18);
        if (name === 'chest') hit(hp.clone().add(new THREE.Vector3(0.02, 0.08, 0.17)), 'torso', spd);
        if (name === 'hand') hit(rig.bone('hand_l').getWorldPosition(new THREE.Vector3()), 'hand', spd);
        if (name === 'head') hit(rig.bone('head').getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.08, 0.1)), 'head', spd);
        for (let s = 0; s < Math.round(t / dt); s++) step(dt);
      },
      /** max displacement stats of the chains while running a scenario (for tuning) */
      speed: 18,
      /** world position of every spring bone (to check stability) */
      springs: () => { const o: Record<string, number[]> = {}; A().rig()!.group.traverse((b) => { if (b.name.startsWith('spring_')) { const v = b.getWorldPosition(new THREE.Vector3()); o[b.name] = [v.x, v.y, v.z].map((n) => +n.toFixed(3)); } }); return o; },
    };
    return () => { delete (window as any).__lab; };
  }, []); // eslint-disable-line
  return (
    <>
      <Stage />
      <mesh rotation-x={-Math.PI / 2} receiveShadow><planeGeometry args={[40, 40]} /><meshStandardMaterial color="#2a6db3" roughness={0.4} /></mesh>
      <Keeper ref={api} kit={kit} />
      <mesh ref={ball} castShadow><sphereGeometry args={[BALL_R, 24, 16]} /><meshStandardMaterial color="#ffd23f" roughness={0.5} /></mesh>
    </>
  );
}

export default function SpringLab() {
  return <Canvas shadows camera={{ position: [0.9, 1.6, 3.2], fov: 38, near: 0.1, far: 80 }} dpr={1} gl={{ antialias: true, preserveDrawingBuffer: true }}><Scene /></Canvas>;
}
