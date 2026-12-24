/** Feature switches for the fluid-motion layers (dev: window.__fx / ?fx=0 turns them all off, for before/after metrics). */
export const FX = { sec: true, look: true, recover: true, balance: true, anticip: true, life: true, feet: true, ik: true, clips: true, reachIK: true, throwClip: true, limits: true, grip: true, phys: true };
export type FxKey = keyof typeof FX;
export function setFx(on: boolean | Partial<typeof FX>) { if (typeof on === 'boolean') for (const k in FX) FX[k as FxKey] = on; else Object.assign(FX, on); }
try { if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('fx') === '0') setFx(false); } catch { /* node */ }
try { if (typeof window !== 'undefined') (window as unknown as { __FX: typeof FX }).__FX = FX; } catch { /* node */ }
