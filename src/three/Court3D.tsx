import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Level } from '../questions';
import type { Kit } from '../keepers';
import { arenaSfx, crowd, sfx } from '../sound';
import { KEEPER_HOME } from './constants';
import type { ArenaApi, BallViewApi, Mood, ShotResult } from './types';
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
import { fireShot, stepKeeperAndBall, stepThrow, type ShotHooks } from './game/step';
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

  const hooks: ShotHooks = {
    finish,
    released: () => { goal.current?.reset(); g.director.set('flight'); sfx.shoot(); },
    event: (e) => {
      if (e.type === 'post' || e.type === 'bar') { goal.current?.ring(e.point, e.speed); if (e.speed > 1.5) sfx.post(); g.director.bump(Math.min(0.5, e.speed / 30)); }
      else if (e.type === 'floor' && e.speed > 1) arenaSfx.thud(e.speed * 0.6);
      else if (e.type === 'net') arenaSfx.swish();
    },
    caught: (speed) => arenaSfx.thud(speed * 0.5),
    parried: (speed) => arenaSfx.thud(speed),
  };
  const cast = () => ({ keeper: keeper.current, shooter: shooter.current });
  const fire = (aim: THREE.Vector3, speed: number, curve: number) => fireShot(g, shooter.current, aim, speed, curve);

  const updateGuide = useFlickInput(g, guide, {
    paused: () => props.current.paused,
    aimStrength: () => AIM[props.current.level],
    fire,
    hint: showHint,
    devState: () => ({
      keeperX: +(keeper.current?.root(new THREE.Vector3()).x ?? 0).toFixed(2), keeperZ: +(keeper.current?.root(new THREE.Vector3()).z ?? 0).toFixed(2), kb: (({ z, tz, armed, shots, phase, seed }: any) => [z, tz, armed, shots, phase, seed])(keeper.current?.brain() ?? {}), time: g.time, phase: g.phase, pending: g.pending,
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

    stepThrow(g, sdt, cast(), hooks);
    stepKeeperAndBall(g, sdt, P, cast(), hooks);
    const kp = keeper.current;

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
