import { useSyncExternalStore } from 'react';

export type Quality = 'low' | 'medium' | 'high';

// Starting tier: ?q=low|medium|high wins (and pins it: no auto-downgrade), otherwise a rough guess from the device.
const forced = new URLSearchParams(location.search).get('q');
function guess(): Quality {
  if (forced === 'low' || forced === 'medium' || forced === 'high') return forced;
  const coarse = matchMedia('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 4;
  return coarse ? (cores >= 6 ? 'medium' : 'low') : 'high';
}

let current: Quality = guess();
let auto = !forced && new URLSearchParams(location.search).get('auto') !== '0';
const subs = new Set<() => void>();
export const getQuality = () => current;
function apply(q: Quality) { if (q !== current) { current = q; subs.forEach((f) => f()); } }
/** Manual choice (settings, labs). Also switches the auto-downgrade off. */
export function setQuality(q: Quality) { auto = false; apply(q); }
export const useQuality = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), getQuality);
export const setAutoQuality = (on: boolean) => { auto = on; };

/** What each tier switches on. Everything expensive reads its knob from here. */
export interface QualityConfig {
  dprMax: number;
  shadowMap: number; // 0 = no shadows
  reflector: number; // planar reflection resolution, 0 = env-only gloss
  reflectorBlur: [number, number];
  crowd: number; // 0..1 share of the seats that are filled
  crowdArms: boolean; // raised arms (second set of instanced limbs)
  post: boolean; // EffectComposer at all
  msaa: number;
  bloom: boolean;
  ao: boolean;
  haze: boolean; // additive light shafts
  floorTex: number; // court texture width in px
  flashes: number; // crowd camera-flash sprites
  flares: boolean; // lens flare on the ceiling rigs
  dof: boolean; // depth of field available for cut-aways
  beams: number; // moving spot beams from the rigs (count, 0 = off)
  impostors: number; // share of seats filled by atlas billboards (when crowd.glb loads)
  people: { rows: number; halfWidth: number; fill: number } | null; // detailed low-poly spectators in the first rows behind the goal (needs crowd.glb)
}
const CONFIG: Record<Quality, QualityConfig> = {
  high: { dprMax: 2, shadowMap: 2048, reflector: 512, reflectorBlur: [200, 60], crowd: 0.35, crowdArms: true, post: true, msaa: 4, bloom: true, ao: false, haze: true, floorTex: 4096, flashes: 320, flares: true, dof: true, beams: 4, impostors: 1.0, people: { rows: 5, halfWidth: 9, fill: 0.75 } },
  medium: { dprMax: 1.5, shadowMap: 1536, reflector: 384, reflectorBlur: [140, 40], crowd: 0.3, crowdArms: true, post: true, msaa: 2, bloom: true, ao: false, haze: true, floorTex: 2048, flashes: 200, flares: false, dof: true, beams: 3, impostors: 0.8, people: { rows: 3, halfWidth: 8, fill: 0.7 } },
  low: { dprMax: 1.25, shadowMap: 1024, reflector: 0, reflectorBlur: [0, 0], crowd: 0.2, crowdArms: false, post: false, msaa: 0, bloom: false, ao: false, haze: false, floorTex: 2048, flashes: 90, flares: false, dof: false, beams: 0, impostors: 0.3, people: null },
};
// dev A/B for profiling: ?off=refl,shadow,post,bloom,flashes switches those features off in any tier
const OFF = (new URLSearchParams(location.search).get('off') ?? '').split(',');
if (OFF[0]) for (const c of Object.values(CONFIG)) {
  if (OFF.includes('refl')) c.reflector = 0;
  if (OFF.includes('shadow')) c.shadowMap = 0;
  if (OFF.includes('post')) c.post = false;
  if (OFF.includes('bloom')) c.bloom = false;
  if (OFF.includes('flashes')) c.flashes = 0;
}
export const qualityConfig = (q: Quality) => CONFIG[q];
export const useQualityConfig = () => CONFIG[useQuality()];

// Auto-downgrade: average the frame time over a window, drop one tier when it stays slow (never climbs back: no flapping).
const WINDOW = 90, SLOW_MS = 24, STRIKES = 2;
const ORDER: Quality[] = ['high', 'medium', 'low'];
let acc = 0, n = 0, strikes = 0, warm = 0;
/** Feed one frame's delta (seconds). Called by <Stage/>. */
export function sampleFrame(dt: number) {
  if (!auto) { acc = n = strikes = 0; return; }
  if (dt > 0.25) return; // hidden tab / hiccup
  if (warm < 120) { warm++; return; } // shader compiles, texture uploads
  acc += dt; n++;
  if (n < WINDOW) return;
  strikes = acc / n * 1000 > SLOW_MS ? strikes + 1 : 0;
  acc = n = 0;
  if (strikes >= STRIKES) {
    strikes = 0; warm = 60;
    const i = ORDER.indexOf(current);
    if (i < ORDER.length - 1) apply(ORDER[i + 1]);
  }
}
