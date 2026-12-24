import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Level } from '../questions';
import type { Kit } from '../keepers';
import { arenaSfx, crowd, sfx } from '../sound';
import { BALL_READY, KEEPER_HOME } from './constants';
import type { ArenaApi, BallEvent, BallPhase, BallSim, BallViewApi, Mood, ShotResult } from './types';
import { PHYS_DT, ShotJudge, launch, predict, resetBallState, stepBall } from './physics';
import { dragAim, flickToShot, type Sample } from './flick';
import { Director } from './director';
import { useQuality } from './quality';
import Stage from './Stage';
import Effects from './Effects';
import Arena from './Arena';
import Goal, { type GoalHandle } from './Goal';
import Ball from './Ball';
import { Keeper, type KeeperHandle } from './keeper/Keeper';
import Confetti, { type ConfettiApi } from './Confetti';

interface Props {
  armed: boolean; // a ball is ready to be flicked
  level: Level;
  goals: number; // used to make the keeper a bit better over time
  taunt: number; // bumps when the player answers wrong -> keeper laughs
  thinking: boolean; // a question is waiting for an answer
  activity: number; // bumps on every key press / new question
  paused: boolean; // timeout: freeze everything
  kit: Kit; // the keeper's colours
  onResult: (r: ShotResult) => void;
}

// dev: ?dt=0.033 makes every rendered frame advance a fixed time step (deterministic screenshots on slow renderers)
const FIXED_DT = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('dt')) || 0 : 0;
const TEASE_AFTER = 8; // seconds of thinking before the keeper gets cheeky
const LINES: Record<Exclude<Mood, 'idle'>, string[]> = {
  laugh: ['Ha ha!', 'Nästan!', 'Inte riktigt!', 'Hoppsan!', 'Försök igen!'],
  cheer: ['Tagen!', 'Inte idag!', 'Muren!', 'Ingen kommer förbi!', 'Japp, min!', 'Nej, nej, nej!'],
  tease: ['Tick tack!', 'Hallå, jag somnar!', 'Kommer det nåt?', 'Zzzz…', 'Snabba på!'],
  sad: ['Neeej!', 'Åh nej!', 'Hur gick det till?', 'Ojdå!', 'Den såg jag inte!'],
};
const pickLine = (m: Exclude<Mood, 'idle'>) => LINES[m][Math.floor(Math.random() * LINES[m].length)];

const BANNER: Record<ShotResult, [string, string]> = {
  goal: ['MÅL!', 'gold'],
  corner: ['KRYSSET!', 'gold'],
  save: ['Räddning!', 'white'],
  post: ['Stolpe!', 'white'],
  miss: ['Utanför!', 'white'],
  weak: ['För löst!', 'white'],
};
// how long each result holds the screen before the next question (s, real time)
const HOLD: Record<ShotResult, number> = { goal: 2.1, corner: 2.4, save: 1.7, post: 1.4, miss: 1.2, weak: 1.1 };

interface Overlay { banner: { text: string; tone: string; id: number } | null; hint: boolean; say: { text: string; id: number } | null }

/** The 3D court: same props and behaviour contract as the 2D <Court/>. */
export default function Court3D(props: Props) {
  const q = useQuality();
  const [ov, setOv] = useState<Overlay>({ banner: null, hint: false, say: null });
  const bubble = useRef<HTMLDivElement>(null);
  return (
    <div className="court court3d">
      <Canvas
        shadows
        dpr={q === 'high' ? [1, 2] : q === 'medium' ? [1, 1.5] : [1, 1]}
        frameloop={props.paused ? 'demand' : 'always'}
        gl={{ antialias: false, powerPreference: 'high-performance', stencil: false }}
        camera={{ fov: 40, near: 0.05, far: 140, position: [0, 1.55, 9.4] }}
      >
        <Stage />
        <Scene {...props} setOv={setOv} bubble={bubble} />
        <Effects />
      </Canvas>
      {ov.say && <div ref={bubble} key={ov.say.id} className="say3d">{ov.say.text}</div>}
      {ov.banner && <div key={ov.banner.id} className={`banner3d ${ov.banner.tone}`}>{ov.banner.text}</div>}
      {ov.hint && <div className="hint3d"><span className="swipe" aria-hidden="true" />Svep snabbt uppåt mot målet!</div>}
    </div>
  );
}

function Scene({ armed, level, goals, taunt, thinking, activity, paused, kit, onResult, setOv, bubble }: Props & { setOv: React.Dispatch<React.SetStateAction<Overlay>>; bubble: React.RefObject<HTMLDivElement> }) {
  const { gl, camera, size } = useThree();
  const keeper = useRef<KeeperHandle>(null);
  const goal = useRef<GoalHandle>(null);
  const arena = useRef<ArenaApi>(null);
  const ballView = useRef<BallViewApi>(null);
  const confetti = useRef<ConfettiApi>(null);
  const props = useRef({ armed, level, goals, taunt, thinking, activity, paused, onResult });
  props.current = { armed, level, goals, taunt, thinking, activity, paused, onResult };

  // all per-frame game state lives here, outside React
  const g = useMemo(() => ({
    phase: 'hidden' as BallPhase,
    sim: { pos: BALL_READY.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3() } as BallSim,
    samples: [] as Sample[],
    judge: new ShotJudge(),
    events: [] as BallEvent[],
    acc: 0,
    pending: null as ShotResult | null,
    hold: 0,
    held: 0,
    mood: 'idle' as Mood,
    moodT: 0,
    lastTaunt: taunt,
    lastActivity: activity,
    quietFor: 0,
    wasArmed: false,
    time: 0,
    scale: 1, // time scale (slow motion)
    slowUntil: 0,
    cutAt: 0, // real time at which a scheduled cut happens
    cutTo: null as null | (() => void),
    readyT: 0,
    hint: false,
    aim: null as THREE.Vector3 | null,
    director: new Director(),
    tmp: { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), d: new THREE.Vector3() },
    swished: false,
    crowdT: 0,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const say = (text: string) => setOv((o) => ({ ...o, say: { text, id: Date.now() } }));
  const setMood = (m: Exclude<Mood, 'idle'>, secs: number) => { g.mood = m; g.moodT = secs; say(pickLine(m)); };
  const showHint = (on: boolean) => { if (g.hint !== on) { g.hint = on; setOv((o) => ({ ...o, hint: on })); } };

  function placeBall() {
    g.sim.pos.copy(BALL_READY); g.sim.vel.set(0, 0, 0); g.sim.spin.set(0, 0, 0);
  }

  function finish(r: ShotResult) {
    if (g.pending) return;
    g.pending = r; g.held = 0; g.hold = HOLD[r];
    const [text, tone] = BANNER[r];
    setOv((o) => ({ ...o, banner: { text, tone, id: Date.now() } }));
    keeper.current?.outcome(r);
    arena.current?.react(r);
    const d = g.director, side = g.sim.pos.x >= 0 ? 1 : -1;
    if (r === 'goal' || r === 'corner') {
      sfx.goal(); arenaSfx.roar(r === 'corner' ? 1.3 : 1); setMood('sad', 2.2);
      // slow motion as the ball hits the net, then cut behind the goal to watch the net settle
      g.slowUntil = g.time + (r === 'corner' ? 0.85 : 0.6);
      g.cutAt = g.slowUntil; g.cutTo = () => d.set('netcam', true, side);
      confetti.current?.burst(g.tmp.a.set(g.sim.pos.x, Math.min(1.8, g.sim.pos.y), -0.4), r === 'corner' ? 1.3 : 1);
      d.bump(0.35);
    } else if (r === 'save') {
      sfx.save(); setTimeout(sfx.cheer, 250); arenaSfx.roar(0.5); setMood('cheer', 2.2);
      g.slowUntil = g.time + 0.3;
      g.cutAt = g.time + 0.45; g.cutTo = () => d.set('keeper', true, side);
    } else { if (r !== 'post') sfx.miss(); arenaSfx.ooh(); } // the post already rang on impact
  }

  useEffect(() => { if (paused) crowd(-1); }, [paused]);

  function fire(aim: THREE.Vector3, speed: number, curve: number) {
    const s = launch(g.sim.pos.clone(), aim, speed, curve);
    g.sim.pos.copy(s.pos); g.sim.vel.copy(s.vel); g.sim.spin.copy(s.spin);
    resetBallState(g.sim); // physics keeps per-shot contact state keyed by the sim object
    goal.current?.reset();
    g.judge.reset(); g.events.length = 0; g.acc = 0; g.swished = false;
    g.phase = 'flying';
    keeper.current?.shot(predict(g.sim, KEEPER_HOME.z));
    g.director.set('flight');
    sfx.shoot();
  }

  // --- input: flick the ball
  useEffect(() => {
    const el = gl.domElement;
    el.style.touchAction = 'none';
    const pos = (e: PointerEvent): Sample => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp }; };
    const down = (e: PointerEvent) => {
      if (props.current.paused) return;
      if (g.pending && g.held > 0.5) { g.held = g.hold; return; } // tap to skip the replay
      if (g.phase !== 'ready') return;
      el.setPointerCapture?.(e.pointerId);
      g.samples = [pos(e)]; g.phase = 'drag'; showHint(false);
      g.director.set('drag');
    };
    const move = (e: PointerEvent) => {
      if (g.phase !== 'drag') return;
      const p = pos(e);
      g.samples.push(p); if (g.samples.length > 40) g.samples.shift();
      // the ball follows the finger a little
      const s0 = g.samples[0];
      const k = 2.2 / Math.max(300, el.clientHeight);
      g.sim.pos.set(
        BALL_READY.x + THREE.MathUtils.clamp((p.x - s0.x) * k, -0.4, 0.4),
        BALL_READY.y + THREE.MathUtils.clamp(-(p.y - s0.y) * k * 0.5, -0.15, 0.25),
        BALL_READY.z + THREE.MathUtils.clamp((p.y - s0.y) * k * 0.3, -0.25, 0.1),
      );
      g.aim = dragAim(g.samples, camera, { width: el.clientWidth, height: el.clientHeight }, g.sim.pos);
    };
    const up = (e: PointerEvent) => {
      if (g.phase !== 'drag') return;
      g.samples.push(pos(e));
      const shot = flickToShot(g.samples, camera, { width: el.clientWidth, height: el.clientHeight }, g.sim.pos);
      g.aim = null;
      if (!shot) { g.phase = 'ready'; placeBall(); showHint(true); g.readyT = -2; g.director.set('home'); return; }
      fire(shot.aim, shot.speed, shot.curve);
    };
    // dev hook for the lab / screenshots: fire a shot without a finger
    if (import.meta.env.DEV) (window as unknown as { __court: unknown }).__court = {
      shoot(x: number, y: number, speed = 12, curve = 0) {
        if (g.phase !== 'ready') return 'not ready: ' + g.phase;
        fire(new THREE.Vector3(x, y, 0), speed, curve); showHint(false);
        return 'ok';
      },
      state: () => ({ keeperX: +(keeper.current?.root(new THREE.Vector3()).x ?? 0).toFixed(2), time: g.time, phase: g.phase, pending: g.pending, mood: g.mood, shot: g.director.shot, pos: g.sim.pos.toArray().map((v) => +v.toFixed(2)) }),
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      crowd(-1);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, camera]);

  useFrame((_, delta) => {
    const P = props.current;
    const dt = FIXED_DT || Math.min(delta, 1 / 20);
    const d = g.director, t = g.tmp;
    if (P.paused) { d.apply(camera as THREE.PerspectiveCamera, g.time); return; }
    g.time += dt;

    // slow motion and scheduled cuts run on real time
    const targetScale = g.time < g.slowUntil ? 0.28 : 1;
    g.scale += (targetScale - g.scale) * Math.min(1, dt * (targetScale < g.scale ? 30 : 8));
    if (g.cutTo && g.time >= g.cutAt) { g.cutTo(); g.cutTo = null; }
    const sdt = dt * g.scale;

    // arm / disarm the ball
    if (P.armed && !g.wasArmed) { placeBall(); g.phase = 'ready'; g.readyT = 0; g.pending = null; g.judge.reset(); d.set('home'); }
    if (!P.armed && g.wasArmed && g.phase !== 'flying') g.phase = 'hidden';
    g.wasArmed = P.armed;
    if (g.phase === 'ready') { g.readyT += dt; if (g.readyT > 2.2) showHint(true); }

    // keeper mood (same rules as the 2D game)
    if (P.taunt > g.lastTaunt) { setMood('laugh', 2.4); sfx.laugh(); arena.current?.react('laugh'); }
    g.lastTaunt = P.taunt;
    if (P.activity !== g.lastActivity || !P.thinking) {
      g.quietFor = 0; g.lastActivity = P.activity;
      if (g.mood === 'tease') g.moodT = Math.min(g.moodT, 0.25);
    } else g.quietFor += dt;
    if (g.quietFor > TEASE_AFTER && g.mood === 'idle') { setMood('tease', 3); sfx.ticktock(); arena.current?.react('tease'); g.quietFor = -2; }
    if (g.moodT > 0) { g.moodT -= dt; if (g.moodT <= 0) { g.mood = 'idle'; setOv((o) => ({ ...o, say: null })); } }

    // keeper first, so its colliders are current for this frame's physics
    const kp = keeper.current;
    kp?.update(sdt, {
      level: P.level, goals: P.goals, mood: g.mood, time: g.time, aim: g.aim,
      ball: g.phase === 'hidden' ? null : { phase: g.phase, pos: g.sim.pos, vel: g.sim.vel },
    });

    // ball physics in fixed substeps; keeps running after the result so it settles in the net
    if (g.phase === 'flying') {
      g.acc += sdt;
      const cols = kp ? kp.colliders() : [];
      while (g.acc >= PHYS_DT) {
        g.acc -= PHYS_DT;
        g.events.length = 0;
        stepBall(g.sim, PHYS_DT, cols, g.events);
        for (const e of g.events) {
          if (e.type === 'post' || e.type === 'bar') { goal.current?.ring(e.point, e.speed); if (e.speed > 1.5) sfx.post(); d.bump(Math.min(0.5, e.speed / 30)); }
          else if (e.type === 'keeper') { kp?.touched({ point: e.point, part: e.part }); arenaSfx.thud(e.speed); }
          else if (e.type === 'floor' && e.speed > 1) arenaSfx.thud(e.speed * 0.6);
          else if (e.type === 'net' && !g.swished) { g.swished = true; arenaSfx.swish(); }
        }
        if (!g.pending) { const r = g.judge.feed(g.events, g.sim, PHYS_DT); if (r) finish(r); }
      }
    }

    // result on screen: hold, then hand it to the game
    if (g.pending) {
      g.held += dt;
      if (g.held >= g.hold) {
        const r = g.pending; g.pending = null; g.phase = 'hidden'; g.slowUntil = 0; g.cutTo = null;
        setOv((o) => ({ ...o, banner: null }));
        d.set('home', true);
        P.onResult(r);
      }
    }

    // camera: follow mood push-ins while the player is thinking
    if (!g.pending && g.phase !== 'flying' && g.phase !== 'drag') {
      if ((g.mood === 'laugh' || g.mood === 'tease') && d.shot === 'home') d.set('push');
      else if (g.mood !== 'laugh' && g.mood !== 'tease' && d.shot === 'push') d.set('home');
    }

    const near = g.phase !== 'hidden' && g.sim.pos.z < 2.5;
    goal.current?.update(sdt, near ? { pos: g.sim.pos, vel: g.sim.vel } : null);
    ballView.current?.sync(sdt, g.sim, g.phase);
    const tension = g.phase === 'drag' ? 0.7 : g.phase === 'ready' ? 0.35 : 0.15;
    arena.current?.setTension(tension);
    if ((g.crowdT -= dt) <= 0) { g.crowdT = 0.5; crowd(tension); }

    if (kp) { kp.root(t.b); kp.headTop(t.c); } else { t.b.copy(KEEPER_HOME); t.c.set(0, 2, 0.6); }
    d.update(dt, { ball: g.sim.pos, keeper: t.b, head: t.c, time: g.time }, size.width / Math.max(1, size.height));
    d.apply(camera as THREE.PerspectiveCamera, g.time);

    // speech bubble follows the keeper's head on screen
    const el = bubble.current;
    if (el) {
      t.d.copy(t.c).project(camera);
      const x = (t.d.x * 0.5 + 0.5) * size.width, y = (-t.d.y * 0.5 + 0.5) * size.height;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      el.style.opacity = t.d.z < 1 ? '1' : '0';
    }
  });

  return (
    <>
      <Arena ref={arena} />
      <Goal ref={goal} />
      <Keeper ref={keeper} kit={kit} />
      <Ball ref={ballView} />
      <Confetti ref={confetti} />
    </>
  );
}
