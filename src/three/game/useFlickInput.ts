import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { BALL_READY } from '../constants';
import { FlickGesture, type Sample } from '../flick';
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
  const drag = useRef<FlickGesture | null>(null);
  const el = gl.domElement;
  const shot = () => drag.current?.shot(camera, { width: el.clientWidth, height: el.clientHeight });

  useEffect(() => {
    el.style.touchAction = 'none';
    let pointer: number | null = null;
    const pos = (e: PointerEvent): Sample => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp }; };
    const endDrag = () => { guide.current?.hide(); pointer = null; drag.current = null; g.aim = null; };

    const down = (e: PointerEvent) => {
      if (on.current.paused() || !e.isPrimary || e.button !== 0) return;
      if (g.pending && g.held > 0.5) { g.held = g.hold; return; } // tap to skip the replay
      if (g.director.shot === 'intro') g.director.set('home'); // ... or the opening crane shot
      if (g.phase !== 'ready') return;
      el.setPointerCapture?.(e.pointerId);
      pointer = e.pointerId;
      drag.current = new FlickGesture();
      drag.current.add(pos(e), el.clientHeight);
      g.phase = 'drag'; g.dragT = 0; on.current.hint(false);
      g.director.set('drag');
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer || g.phase !== 'drag' || !drag.current || on.current.paused()) return;
      const p = pos(e);
      drag.current.add(p, el.clientHeight);
      if (g.view === 'fp') { // first person: the ball follows the finger a little (third person: it stays in her hand)
        const s0 = drag.current.start;
        const k = 2.2 / Math.max(300, el.clientHeight);
        g.sim.pos.set(
          BALL_READY.x + THREE.MathUtils.clamp((p.x - s0.x) * k, -0.4, 0.4),
          BALL_READY.y + THREE.MathUtils.clamp(-(p.y - s0.y) * k * 0.5, -0.15, 0.25),
          BALL_READY.z + THREE.MathUtils.clamp((p.y - s0.y) * k * 0.3, -0.25, 0.1),
        );
      }
    };
    const cancel = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      endDrag();
      if (g.phase !== 'drag') return;
      g.phase = 'ready'; placeBall(g); on.current.hint(true); g.readyT = -2; g.director.set('home');
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (g.phase !== 'drag' || on.current.paused()) { cancel(e); return; }
      move(e);
      const s = shot();
      if (!s) { cancel(e); return; }
      endDrag();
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
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('lostpointercapture', cancel);
    };
  }, [el, camera, g, guide]);

  // Both the camera and Maja's throwing hand move between pointer events.
  // Refresh once per frame after both have been placed, even during a hold.
  return function updateGuide() {
    if (!drag.current) return;
    if (g.phase !== 'drag') {
      drag.current = null; g.aim = null; guide.current?.hide(); return;
    }
    camera.updateMatrixWorld();
    const s = shot();
    g.aim = s?.aim ?? null;
    if (!s) { guide.current?.hide(); return; }
    const r = guidePath(g.sim.pos, s);
    guide.current?.show(r.path, r.target, r, on.current.aimStrength());
  };
}
