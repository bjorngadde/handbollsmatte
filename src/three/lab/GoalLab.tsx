// Sandbox for the ball, goal, net, physics and flick. http://127.0.0.1:5199/lab.html?scene=goal
// window.__lab: shoot(aimX, aimY, speed?, curve?), reset(), view('home'|'behind'|'side'|'close'|'ball'|'net'), scrub(t), result(), keeper(on, x?)
import { useEffect, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import Goal, { type GoalHandle } from '../Goal';
import Ball from '../Ball';
import { CAM_HOME, BALL_READY } from '../constants';
import { PHYS_DT, ShotJudge, launch, stepBall, resetBallState } from '../physics';
import { flickToShot, dragAim, type Sample } from '../flick';
import type { BallPhase, BallSim, BallViewApi, BallEvent, Capsule, ShotResult } from '../types';

const VIEWS: Record<string, { pos: [number, number, number]; look: [number, number, number]; fov?: number }> = {
  home: { pos: [CAM_HOME.pos.x, CAM_HOME.pos.y, CAM_HOME.pos.z], look: [0, 0.95, 0] },
  behind: { pos: [1.3, 1.25, -3.6], look: [0, 0.85, -0.4], fov: 45 },
  net: { pos: [0.6, 1.0, -2.4], look: [0, 0.9, -0.6], fov: 50 },
  side: { pos: [6.5, 1.4, 1.2], look: [0, 0.95, -0.2], fov: 35 },
  close: { pos: [2.1, 1.35, 2.2], look: [1.3, 1.1, -0.2], fov: 40 },
  back34: { pos: [-3.2, 1.7, -3.0], look: [0.2, 0.9, -0.6], fov: 40 },
  ball: { pos: [0.55, 1.15, 8.3], look: [0, 1, 7.35], fov: 30 },
};

interface Rec { n: number; data: Float32Array; events: { t: number; e: BallEvent }[]; result: ShotResult | null; resultT: number }

function Lab() {
  const { camera, gl, size } = useThree();
  const goal = useRef<GoalHandle>(null), ball = useRef<BallViewApi>(null);
  const keeperMesh = useRef<THREE.Mesh>(null), aimMark = useRef<THREE.Mesh>(null);
  const S = useRef({
    rec: null as Rec | null, t: 0, playing: false, phase: 'ready' as BallPhase, keeper: false, kx: 0.3,
    sim: { pos: BALL_READY.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3() } as BallSim,
    shown: null as ShotResult | null, samples: [] as Sample[], rung: 0,
  });
  const [text, setText] = useState('');
  const tmp = useRef({ sim: { pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3() } as BallSim });

  const colliders = (): Capsule[] => S.current.keeper
    ? [{ a: new THREE.Vector3(S.current.kx, 0.3, 0.6), b: new THREE.Vector3(S.current.kx, 1.65, 0.6), r: 0.26, part: 'torso' }]
    : [];

  /** Simulate a whole shot up front (deterministic), so playback and scrub are identical. */
  const simulate = (b: BallSim): Rec => {
    const judge = new ShotJudge(); judge.reset();
    const caps = colliders(), ev: BallEvent[] = [];
    const max = 240 * 5, data = new Float32Array(max * 9), events: Rec['events'] = [];
    let n = 0, result: ShotResult | null = null, resultT = 0, endAt = max;
    resetBallState(b);
    for (; n < endAt; n++) {
      data.set([b.pos.x, b.pos.y, b.pos.z, b.vel.x, b.vel.y, b.vel.z, b.spin.x, b.spin.y, b.spin.z], n * 9);
      ev.length = 0;
      stepBall(b, PHYS_DT, caps, ev);
      for (const e of ev) events.push({ t: n * PHYS_DT, e });
      if (!result) { const r = judge.feed(ev, b, PHYS_DT); if (r) { result = r; resultT = n * PHYS_DT; endAt = Math.min(max, n + 240 * 2); } }
    }
    return { n, data, events, result, resultT };
  };

  const ballAt = (t: number) => {
    const rec = S.current.rec!, f = Math.min(rec.n - 1, Math.max(0, t / PHYS_DT)), i = Math.floor(f), j = Math.min(rec.n - 1, i + 1), k = f - i;
    const s = tmp.current.sim, d = rec.data;
    for (let c = 0; c < 3; c++) { s.pos.setComponent(c, d[i * 9 + c] * (1 - k) + d[j * 9 + c] * k); s.vel.setComponent(c, d[i * 9 + 3 + c]); s.spin.setComponent(c, d[i * 9 + 6 + c]); }
    return s;
  };

  const advance = (dt: number, silent = false) => {
    const st = S.current, rec = st.rec;
    if (!rec) return;
    const t0 = st.t; st.t = Math.min(st.t + dt, rec.n * PHYS_DT);
    const s = ballAt(st.t);
    goal.current?.update(dt, s);
    for (const { t, e } of rec.events) if (t > t0 && t <= st.t && (e.type === 'post' || e.type === 'bar')) goal.current?.ring(e.point, e.speed);
    st.phase = st.t >= rec.n * PHYS_DT - 0.01 ? 'done' : 'flying';
    if (st.shown === null && rec.result && st.t >= rec.resultT) { st.shown = rec.result; if (!silent) setText(rec.result.toUpperCase()); }
    st.sim = s;
  };

  const start = (b: BallSim) => {
    const st = S.current;
    goal.current?.reset();
    st.rec = simulate(b); st.t = 0; st.playing = true; st.shown = null; st.phase = 'flying';
    setText('');
  };
  const reset = () => {
    const st = S.current;
    st.rec = null; st.playing = false; st.phase = 'ready'; st.shown = null; st.t = 0;
    st.sim = { pos: BALL_READY.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3() };
    goal.current?.reset(); setText('');
  };
  const setView = (name: string) => {
    const v = VIEWS[name]; if (!v) return;
    const cam = camera as THREE.PerspectiveCamera;
    cam.position.set(...v.pos); cam.fov = v.fov ?? 40; cam.lookAt(...v.look); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  };

  useEffect(() => { setView('home'); }, []); // eslint-disable-line
  useEffect(() => {
    const st = S.current;
    (window as unknown as { __lab: unknown }).__lab = {
      shoot: (x: number, y: number, speed = 13, curve = 0) => { reset(); start(launch(BALL_READY.clone(), new THREE.Vector3(x, y, 0), speed, curve)); return st.rec!.result; },
      reset, view: setView,
      scrub: (t: number) => {
        if (!st.rec) return;
        goal.current?.reset(); st.t = 0; st.shown = null; st.playing = false;
        for (let s = 0; s + 1e-9 < t; s += 1 / 60) advance(Math.min(1 / 60, t - s), true);
        st.t = Math.min(t, st.rec.n * PHYS_DT);
        if (st.rec.result && st.t >= st.rec.resultT) setText(st.rec.result.toUpperCase());
        st.sim = ballAt(st.t); st.phase = 'flying';
        return { t: st.t, pos: st.sim.pos.toArray() };
      },
      samples: () => st.samples,
      result: () => st.rec && { result: st.rec.result, t: st.rec.resultT, events: st.rec.events.map((e) => `${e.t.toFixed(3)} ${e.e.type}`) },
      keeper: (on: boolean, x?: number) => { st.keeper = on; if (x !== undefined) st.kx = x; },
    };
    // pointer flicking
    const el = gl.domElement;
    const pt = (e: PointerEvent): Sample => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp }; };
    const dims = () => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height }; };
    const down = (e: PointerEvent) => { if (st.phase !== 'ready') { reset(); return; } st.samples = [pt(e)]; st.phase = 'drag'; el.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (st.phase !== 'drag') return;
      st.samples.push(pt(e));
      const a = dragAim(st.samples, camera, dims(), BALL_READY);
      if (aimMark.current) { aimMark.current.visible = !!a; if (a) aimMark.current.position.copy(a); }
    };
    const fire = (samples: Sample[]) => {
      const r = flickToShot(samples, camera, dims(), BALL_READY);
      if (!r) { st.phase = 'ready'; setText('Inte ett kast (för långsamt / inte uppåt)'); return null; }
      start(launch(BALL_READY.clone(), r.aim, r.speed, r.curve));
      setText(`aim ${r.aim.x.toFixed(2)}, ${r.aim.y.toFixed(2)}  speed ${r.speed.toFixed(1)}  curve ${r.curve.toFixed(2)}`);
      return r;
    };
    (window as unknown as { __lab: Record<string, unknown> }).__lab.flick = (x0: number, y0: number, x1: number, y1: number, ms = 150, bend = 0) => {
      reset();
      const n = Math.max(6, Math.round(ms / 8)), d = dims(), out: Sample[] = [];
      for (let i = 0; i <= n; i++) { const f = i / n, o = bend * Math.sin(Math.PI * f); out.push({ x: x0 + (x1 - x0) * f - (y1 - y0) * o, y: y0 + (y1 - y0) * f + (x1 - x0) * o, t: 1000 + ms * f }); }
      const r = fire(out); return r && { aim: r.aim.toArray(), speed: r.speed, curve: r.curve, size: d, result: st.rec?.result };
    };
    const up = (e: PointerEvent) => {
      if (st.phase !== 'drag') return;
      st.samples.push(pt(e));
      if (aimMark.current) aimMark.current.visible = false;
      fire(st.samples);
    };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    return () => { el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  }, [camera, gl, size]); // eslint-disable-line

  useFrame((_, dt) => {
    const st = S.current;
    if (st.playing) advance(Math.min(dt, 0.05));
    else if (st.phase === 'ready' || st.phase === 'drag') goal.current?.update(dt, null);
    else goal.current?.update(dt, null);
    ball.current?.sync(st.playing ? Math.min(dt, 0.05) : st.phase === 'flying' ? 0 : dt, st.sim, st.phase);
    if (keeperMesh.current) { keeperMesh.current.visible = st.keeper; keeperMesh.current.position.set(st.kx, 0.98, 0.6); }
    if (!st.playing && text === '' && st.rec?.result && st.shown) setText(st.shown.toUpperCase());
  });

  return (
    <>
      <Stage />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[40, 40]} />
        <meshStandardMaterial color="#2a6db3" roughness={0.55} metalness={0.05} />
      </mesh>
      <Goal ref={goal} />
      <Ball ref={ball} />
      <mesh ref={keeperMesh} visible={false} castShadow>
        <capsuleGeometry args={[0.26, 1.35 - 0.0, 8, 24]} />
        <meshStandardMaterial color="#c3322b" roughness={0.6} />
      </mesh>
      <mesh ref={aimMark} visible={false}>
        <ringGeometry args={[0.07, 0.1, 24]} /><meshBasicMaterial color="#ff4d4d" side={THREE.DoubleSide} depthTest={false} />
      </mesh>
      <Html text={text} />
    </>
  );
}

// tiny DOM overlay without drei (portal-free): rendered through the canvas parent
function Html({ text }: { text: string }) {
  useEffect(() => {
    let el = document.getElementById('lab-text');
    if (!el) { el = document.createElement('div'); el.id = 'lab-text'; el.style.cssText = 'position:fixed;left:8px;top:6px;font:600 16px Fredoka,system-ui;color:#ffe27a;text-shadow:0 1px 3px #000;pointer-events:none;white-space:pre'; document.body.appendChild(el); }
    el.textContent = text;
  }, [text]);
  return null;
}

export default function GoalLab() {
  return (
    <div style={{ position: 'fixed', inset: 0, touchAction: 'none' }}>
      <Canvas shadows dpr={[1, 2]} camera={{ position: CAM_HOME.pos.toArray(), fov: 40, near: 0.1, far: 120 }}>
        <Lab />
      </Canvas>
    </div>
  );
}
