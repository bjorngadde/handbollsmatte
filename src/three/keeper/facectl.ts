import { CH, FACE_IDX } from './poses';
import { FACE_KEYS } from '../character/face';
import { clamp } from './math';
import type { KeeperBrain } from './brain';

/** Blinks, surprise flash and outcome faces on top of the sprung face channels; fills b.face. */
export function updateFace(b: KeeperBrain, dt: number, moodOn: boolean) {
  const o = b.out, fc = b.face as unknown as Record<string, number>;
  if (b.blinkT < 0 && b.t > b.blinkAt) b.blinkT = 0;
  let blink = 0;
  if (b.blinkT >= 0) { b.blinkT += dt; const u = b.blinkT / 0.16; blink = Math.sin(Math.min(1, u) * Math.PI); if (u >= 1) { b.blinkT = -1; b.blinkAt = b.t + 2 + b.rng() * 3.5; } }
  // surprise / impact flash
  if (b.surprise > 0) { const k = Math.min(1, b.surprise * 3); o[FACE_IDX.round] += 0.9 * k; o[FACE_IDX.open] += 0.2 * k; o[FACE_IDX.browL] += 0.8 * k; o[FACE_IDX.browR] += 0.8 * k; o[FACE_IDX.lidL] += 0.2 * k; o[FACE_IDX.lidR] += 0.2 * k; o[FACE_IDX.smile] -= 0.5 * k; }
  // outcome faces while still on the ground
  if (!moodOn && b.lastResult && b.phase !== 'ready') {
    const bad = b.lastResult === 'goal' || b.lastResult === 'corner';
    if (bad) { o[FACE_IDX.round] = 0.8; o[FACE_IDX.browL] = o[FACE_IDX.browR] = 0.7; o[FACE_IDX.tiltL] = o[FACE_IDX.tiltR] = 0.8; o[FACE_IDX.smile] = -0.5; }
    else if (b.lastResult === 'save') { o[FACE_IDX.smile] = 0.9; o[FACE_IDX.open] = 0.7; o[FACE_IDX.squint] = 0.6; o[FACE_IDX.lidL] = o[FACE_IDX.lidR] = 0.5; }
  }
  FACE_KEYS.forEach((k, i) => { fc[k] = o[CH.face + i]; });
  fc.lidL *= 1 - blink; fc.lidR *= 1 - blink;
  fc.open = clamp(fc.open, 0, 1.1); fc.round = clamp(fc.round, 0, 1); fc.tongue = clamp(fc.tongue, 0, 1.1);
}
