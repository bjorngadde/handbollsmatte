import type { Mood } from '../types';
import { TEASE_AFTER } from './script';
import type { GameState } from './state';

export interface MoodInput { taunt: number; activity: number; thinking: boolean }
export interface MoodHooks {
  start(m: Exclude<Mood, 'idle'>, secs: number): void; // set the mood and say a line
  end(): void; // mood over: clear the subtitle
  laugh(): void; // side effects (sound, crowd) of a wrong answer
  tease(): void; // ... of the player taking too long
}

/** The keeper's mood rules (same as the 2D game): laugh at wrong answers, tease when the player dawdles. */
export function updateMood(g: GameState, p: MoodInput, dt: number, on: MoodHooks) {
  if (p.taunt > g.lastTaunt) { on.start('laugh', 2.4); on.laugh(); }
  g.lastTaunt = p.taunt;
  if (p.activity !== g.lastActivity || !p.thinking) {
    g.quietFor = 0; g.lastActivity = p.activity;
    if (g.mood === 'tease') g.moodT = Math.min(g.moodT, 0.25);
  } else g.quietFor += dt;
  if (g.quietFor > TEASE_AFTER && g.mood === 'idle') { on.start('tease', 3); on.tease(); g.quietFor = -2; }
  if (g.moodT > 0) { g.moodT -= dt; if (g.moodT <= 0) { g.mood = 'idle'; on.end(); } }
}
