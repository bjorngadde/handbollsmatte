import { useSyncExternalStore } from 'react';

/** Shared, module-level state for the broadcast effects. The lead can call these from the camera director / game loop:
 *    setFocus(4.2)            depth of field focused 4.2 m from the camera (null = off, medium/high tier only)
 *    setFocus(4.2, { range: 1.5, blur: 3 })
 *    gradePunch('goal' | 'save' | 'warm' | 'cool' | 'none', strength?)   brief colour-grade moment (Arena.react() already calls it) */
export interface FocusOpts { range?: number; blur?: number }
interface FocusState { on: boolean; dist: number; range: number; blur: number }
let focus: FocusState = { on: false, dist: 6, range: 2, blur: 2.5 };
const subs = new Set<() => void>();
export function setFocus(distance: number | null, o: FocusOpts = {}) {
  const was = focus.on;
  focus = distance == null ? { ...focus, on: false } : { on: true, dist: distance, range: o.range ?? focus.range, blur: o.blur ?? focus.blur };
  if (was !== focus.on) subs.forEach((f) => f());
}
export const getFocus = () => focus;
export const useFocusOn = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => focus.on);

/** Grade moment: warm/contrast envelope that eases in fast and out slowly. */
export const grade = { warm: 0, contrast: 0, tw: 0, tc: 0, t: 99, dur: 1.6 };
const KINDS = { goal: [1, 0.1], warm: [1, 0.07], save: [-1, 0.06], cool: [-1, 0.05], none: [0, 0] } as const;
export function gradePunch(kind: keyof typeof KINDS, strength = 1) {
  const [w, c] = KINDS[kind]; grade.tw = w * strength; grade.tc = c * strength; grade.t = 0; grade.dur = kind === 'goal' ? 2.4 : 1.8;
}
/** Advance the envelope (called by the post pass each frame). */
export function tickGrade(dt: number) {
  grade.t += dt;
  const k = grade.t < 0.12 ? grade.t / 0.12 : Math.max(0, 1 - (grade.t - 0.12) / grade.dur);
  const e = k * k * (3 - 2 * k);
  grade.warm = grade.tw * e; grade.contrast = grade.tc * e;
}

/** Moment lighting, eased by <Arena/> and read by Stage / Effects / Roof: dim = penalty-moment dim while the player drags (0..1), strobe = goal strobe (0..1). */
export const moment = { dim: 0, strobe: 0 };

/** Where the soft contact shadow under the keeper sits (world x, z). The game loop may move it with the keeper root. */
export const contactTarget = { x: 0, z: 0.55, active: true };

// lab/debug handle: window.__fx.setFocus(5), window.__fx.gradePunch('goal')
if (typeof window !== 'undefined') (window as unknown as { __fx: unknown }).__fx = { setFocus, gradePunch };
