import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Level } from '../questions';
import type { Kit } from '../keepers';
import { arenaSfx, crowd, sfx } from '../sound';
import { KEEPER_HOME } from './constants';
import type { ArenaApi, BallViewApi, Mood, ShotResult } from './types';
import { PHYS_DT, launch, predict, resetBallState, stepBall } from './physics';
import { useQuality } from './quality';
import Stage from './Stage';
import Effects from './Effects';
import Arena from './Arena';
import Goal, { type GoalHandle } from './Goal';
import Ball from './Ball';
import AimGuide, { type AimGuideApi } from './AimGuide';
import { Keeper, type KeeperHandle } from './keeper/Keeper';
import { Shooter, type ShooterHandle } from './shooter/Shooter';
import Confetti, { type ConfettiApi } from './Confetti';
import Overlay, { emptyOverlay, type OverlayState } from './game/Overlay';
import { BANNER, READ_LINES, pickLine } from './game/script';
import { readAfter } from './keeper/plan';
import { createGameState, placeBall } from './game/state';
import { updateMood } from './game/moods';
import { presentResult } from './game/results';
import { useFlickInput } from './game/useFlickInput';
import { contactTarget, setFocus } from './arena/fx';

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
// how much of the aim guide each level shows: the full arc, half of it, or only a faint target ring
const AIM: Record<Level, number> = { latt: 1, medel: 0.5, svar: 0 };
const WINDUP = 0.3; // seconds of dragging until the shooter is fully wound up

type SetOverlay = React.Dispatch<React.SetStateAction<OverlayState>>;

/** The 3D court: same props and behaviour contract as the 2D <Court/>. */
export default function Court3D(props: Props) {
  const q = useQuality();
  const [ov, setOv] = useState<OverlayState>(emptyOverlay);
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
        <Scene {...props} setOv={setOv} />
        <Effects />
      </Canvas>
      <Overlay {...ov} />
    </div>
  );
}

function Scene({ armed, level, goals, taunt, thinking, activity, paused, kit, onResult, setOv }: Props & { setOv: SetOverlay }) {
  const { camera, size } = useThree();
  const keeper = useRef<KeeperHandle>(null);
  const goal = useRef<GoalHandle>(null);
  const arena = useRef<ArenaApi>(null);
  const ballView = useRef<BallViewApi>(null);
  const confetti = useRef<ConfettiApi>(null);
  const guide = useRef<AimGuideApi>(null);
  const shooter = useRef<ShooterHandle>(null);
  const props = useRef({ armed, level, goals, taunt, thinking, activity, paused, onResult });
  props.current = { armed, level, goals, taunt, thinking, activity, paused, onResult };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const g = useMemo(() => createGameState(taunt, activity), []);

  const setMood = (m: Exclude<Mood, 'idle'>, secs: number) => {
    g.mood = m; g.moodT = secs;
    setOv((o) => ({ ...o, line: { text: pickLine(m), id: Date.now() } }));
  };
  const showHint = (on: boolean) => { if (g.hint !== on) { g.hint = on; setOv((o) => ({ ...o, hint: on })); } };

  function finish(r: ShotResult) {
    if (g.pending) return;
    const [text, tone] = BANNER[r];
    setOv((o) => ({ ...o, banner: { text, tone, id: Date.now() } }));
    presentResult(g, r, { keeper: keeper.current, shooter: shooter.current, arena: arena.current, confetti: confetti.current, setMood });
  }

  function fire(aim: THREE.Vector3, speed: number, curve: number) {
    g.phase = 'drag'; // she still has it until her arm comes through
    g.throwing = { aim, speed, curve };
    shooter.current?.throw(g.throwing);
  }

  function release({ aim, speed, curve }: NonNullable<typeof g.throwing>) {
    g.throwing = null;
    const s = launch(g.sim.pos.clone(), aim, speed, curve);
    g.sim.pos.copy(s.pos); g.sim.vel.copy(s.vel); g.sim.spin.copy(s.spin);
    resetBallState(g.sim); // physics keeps per-shot contact state keyed by the sim object
    goal.current?.reset();
    g.judge.reset(); g.events.length = 0; g.acc = 0; g.swished = false; g.caught = false; g.touches = 0;
    g.phase = 'flying';
    keeper.current?.shot(predict(g.sim, KEEPER_HOME.z));
    g.director.set('flight');
    sfx.shoot();
  }

  const updateGuide = useFlickInput(g, guide, {
    paused: () => props.current.paused,
    aimStrength: () => AIM[props.current.level],
    fire,
    hint: showHint,
    devState: () => ({
      keeperX: +(keeper.current?.root(new THREE.Vector3()).x ?? 0).toFixed(2), time: g.time, phase: g.phase, pending: g.pending,
      mood: g.mood, caught: g.caught, shot: g.director.shot, aim: g.aim?.toArray().map((v) => +v.toFixed(2)) ?? null, dragT: +g.dragT.toFixed(2), pos: g.sim.pos.toArray().map((v) => +v.toFixed(2)),
    }),
  });

  useEffect(() => { g.director.set('intro', true); }, [g]); // match start: the opening crane shot
  useEffect(() => { if (paused) crowd(-1); }, [paused]);
  useEffect(() => () => crowd(-1), []);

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
    if (P.armed && !g.wasArmed) { placeBall(g); g.throwing = null; g.phase = 'ready'; g.readyT = 0; g.pending = null; g.judge.reset(); if (d.shot !== 'intro') d.set('home'); }
    if (!P.armed && g.wasArmed && g.phase !== 'flying' && !g.throwing) g.phase = 'hidden';
    g.wasArmed = P.armed;
    if (g.phase === 'ready') { g.readyT += dt; if (g.readyT > 2.2) showHint(true); }

    if (g.phase === 'drag' && !g.throwing) g.dragT += dt;
    // a long aim lets the keeper read the shot (keeper/plan.ts): she says so, once per ball, so the player learns to shoot sooner
    if (g.phase !== 'drag') g.readSaid = false;
    else if (!g.readSaid && g.mood === 'idle' && readAfter(g.dragT) > 0.3) {
      g.readSaid = true;
      const id = Date.now(), text = READ_LINES[Math.floor(Math.random() * READ_LINES.length)];
      g.readLine = { id, until: g.time + 2.2 };
      setOv((o) => ({ ...o, line: { text, id } }));
    }
    if (g.readLine && g.time > g.readLine.until) { const id = g.readLine.id; g.readLine = null; setOv((o) => (o.line?.id === id ? { ...o, line: null } : o)); }

    updateMood(g, P, dt, {
      start: setMood,
      end: () => setOv((o) => ({ ...o, line: null })),
      laugh: () => { sfx.laugh(); arena.current?.react('laugh'); },
      tease: () => { sfx.ticktock(); arena.current?.react('tease'); },
    });

    // the shooter winds up while the player drags, and carries the ball until the throw
    const sh = shooter.current;
    if (sh) {
      if (g.phase === 'drag') g.pull = Math.min(1, g.dragT / WINDUP);
      sh.update(sdt, { phase: g.phase, drag: g.phase === 'drag' ? { pull: g.pull, aim: g.aim } : null, ball: g.sim.pos, time: g.time });
      if (g.phase === 'ready' || g.phase === 'drag' || g.phase === 'hidden') sh.hand(g.sim.pos);
    }
    if (g.throwing && (!sh || sh.released())) release(g.throwing);

    // keeper first, so its colliders are current for this frame's physics
    const kp = keeper.current;
    kp?.update(sdt, {
      level: P.level, goals: P.goals, mood: g.mood, time: g.time, aim: g.aim,
      ball: g.phase === 'hidden' ? null : { phase: g.phase, pos: g.sim.pos, vel: g.sim.vel },
    });

    // ball physics in fixed substeps; keeps running after the result so it settles in the net
    kp?.holding(g.phase === 'flying' && g.caught ? g.sim.pos : null); // for her hands and fingers
    if (g.phase === 'flying' && g.caught && kp) kp.hold(g.sim.pos, g.sim.pos); // caught: the ball rides in her hands
    else if (g.phase === 'flying') {
      g.acc += sdt;
      const cols = kp ? kp.colliders() : [];
      while (g.acc >= PHYS_DT) {
        g.acc -= PHYS_DT;
        g.events.length = 0;
        stepBall(g.sim, PHYS_DT, cols, g.events);
        for (const e of g.events) {
          if (e.type === 'post' || e.type === 'bar') { goal.current?.ring(e.point, e.speed); if (e.speed > 1.5) sfx.post(); d.bump(Math.min(0.5, e.speed / 30)); }
          else if (e.type === 'keeper') {
            // both palms around it: a catch, she holds it; otherwise a parry
            g.touches++;
            if (!g.pending && kp?.grip(g.sim.pos, g.touches > 1 ? g.sim.vel.length() : e.speed, g.touches)) { g.caught = true; g.sim.vel.set(0, 0, 0); g.sim.spin.set(0, 0, 0); arenaSfx.thud(e.speed * 0.5); finish('save'); break; }
            kp?.touched({ point: e.point, part: e.part }); arenaSfx.thud(e.speed);
          }
          else if (e.type === 'floor' && e.speed > 1) arenaSfx.thud(e.speed * 0.6);
          else if (e.type === 'net' && !g.swished) { g.swished = true; arenaSfx.swish(); }
        }
        if (g.caught) { g.acc = 0; break; }
        if (!g.pending) { const r = g.judge.feed(g.events, g.sim, PHYS_DT); if (r) finish(r); }
      }
    }

    // result on screen: hold, then hand it to the game
    if (g.pending) {
      g.held += dt;
      if (g.held >= g.hold) {
        const r = g.pending; g.pending = null; g.phase = 'hidden'; g.caught = false; g.slowUntil = 0; g.cutTo = null;
        setOv((o) => ({ ...o, banner: null }));
        d.set('home', true);
        P.onResult(r);
      }
    }

    // camera: push in on the keeper while she laughs or teases the thinking player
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
    contactTarget.x = t.b.x; contactTarget.z = t.b.z; contactTarget.active = true; // soft contact shadow under her
    d.update(dt, { ball: g.sim.pos, keeper: t.b, head: t.c, time: g.time }, size.width / Math.max(1, size.height));
    d.apply(camera as THREE.PerspectiveCamera, g.time);
    updateGuide();
    // close-up on the keeper: focus on her, blur the net and the stands
    if (d.shot === 'keeper') setFocus(camera.position.distanceTo(t.c), { range: 2.5, blur: 3 });
    else if (g.focused) setFocus(null);
    g.focused = d.shot === 'keeper';
  });

  return (
    <>
      <Arena ref={arena} />
      <Goal ref={goal} />
      <Keeper ref={keeper} kit={kit} />
      <Shooter ref={shooter} />
      <Ball ref={ballView} />
      <AimGuide ref={guide} />
      <Confetti ref={confetti} />
    </>
  );
}
