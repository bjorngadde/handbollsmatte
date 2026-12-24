import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { BALL_READY } from '../constants';
import { dragAim, dragShot, flickToShot, type Sample, type Shot } from '../flick';
import { guidePath } from '../physics';
import type { AimGuideApi } from '../AimGuide';
import { placeBall, type GameState } from './state';

export interface FlickHooks {
  paused(): boolean;
  aimStrength(): number; // how much of the aim guide to show (0 = only a faint reticle)
  fire(aim: THREE.Vector3, speed: number, curve: number): void;
  hint(on: boolean): void;
  devState(): Record<string, unknown>;
}

/** Pointer input on the canvas: drag the ball, show the aim guide, flick to shoot. Tapping skips a replay. */
export function useFlickInput(g: GameState, guide: React.RefObject<AimGuideApi>, hooks: FlickHooks) {
  const { gl, camera } = useThree();
  const on = useRef(hooks);
  on.current = hooks;

  useEffect(() => {
    const el = gl.domElement;
    el.style.touchAction = 'none';
    let shot: Shot | null = null; // smoothed shot-so-far while dragging
    const size = () => ({ width: el.clientWidth, height: el.clientHeight });
    const pos = (e: PointerEvent): Sample => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp }; };
    const endDrag = () => { guide.current?.hide(); shot = null; g.aim = null; };

    const down = (e: PointerEvent) => {
      if (on.current.paused()) return;
      if (g.pending && g.held > 0.5) { g.held = g.hold; return; } // tap to skip the replay
      if (g.director.shot === 'intro') g.director.set('home'); // ... or the opening crane shot
      if (g.phase !== 'ready') return;
      el.setPointerCapture?.(e.pointerId);
      g.samples = [pos(e)]; g.phase = 'drag'; g.dragT = 0; shot = null; on.current.hint(false);
      g.director.set('drag');
    };
    const move = (e: PointerEvent) => {
      if (g.phase !== 'drag') return;
      const p = pos(e);
      g.samples.push(p); if (g.samples.length > 40) g.samples.shift();
      if (g.view === 'fp') { // first person: the ball follows the finger a little (third person: it stays in her hand)
        const s0 = g.samples[0];
        const k = 2.2 / Math.max(300, el.clientHeight);
        g.sim.pos.set(
          BALL_READY.x + THREE.MathUtils.clamp((p.x - s0.x) * k, -0.4, 0.4),
          BALL_READY.y + THREE.MathUtils.clamp(-(p.y - s0.y) * k * 0.5, -0.15, 0.25),
          BALL_READY.z + THREE.MathUtils.clamp((p.y - s0.y) * k * 0.3, -0.25, 0.1),
        );
      }
      g.aim = dragAim(g.samples, camera, size(), g.sim.pos);
      shot = dragShot(g.samples, camera, size(), g.sim.pos, shot);
      if (!shot) guide.current?.hide();
      else { const r = guidePath(g.sim.pos, shot); guide.current?.show(r.path, r.target, r, on.current.aimStrength()); }
    };
    const up = (e: PointerEvent) => {
      if (g.phase !== 'drag') return;
      g.samples.push(pos(e));
      const s = flickToShot(g.samples, camera, size(), g.sim.pos);
      endDrag();
      if (!s) { g.phase = 'ready'; placeBall(g); on.current.hint(true); g.readyT = -2; g.director.set('home'); return; }
      on.current.fire(s.aim, s.speed, s.curve);
    };

    // dev hook for the lab / screenshots: fire a shot without a finger
    if (import.meta.env.DEV) (window as unknown as { __court: unknown }).__court = {
      shoot(x: number, y: number, speed = 12, curve = 0) {
        if (g.phase !== 'ready') return 'not ready: ' + g.phase;
        on.current.fire(new THREE.Vector3(x, y, 0), speed, curve); on.current.hint(false);
        return 'ok';
      },
      state: () => on.current.devState(),
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [gl, camera, g, guide]);
}
