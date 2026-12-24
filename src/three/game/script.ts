import type { Mood, ShotResult } from '../types';

/** What the keeper says, what the banner shows, and how long each result holds the screen. */

export const KEEPER_NAME = 'Anna';
export const TEASE_AFTER = 8; // seconds of thinking before the keeper gets cheeky

export const LINES: Record<Exclude<Mood, 'idle'>, string[]> = {
  laugh: ['Ha ha!', 'Nästan!', 'Inte riktigt!', 'Hoppsan!', 'Försök igen!'],
  cheer: ['Tagen!', 'Inte idag!', 'Muren!', 'Ingen kommer förbi!', 'Japp, min!', 'Nej, nej, nej!'],
  tease: ['Tick tack!', 'Hallå, jag somnar!', 'Kommer det nåt?', 'Zzzz…', 'Snabba på!'],
  sad: ['Neeej!', 'Åh nej!', 'Hur gick det till?', 'Ojdå!', 'Den såg jag inte!'],
};
export const pickLine = (m: Exclude<Mood, 'idle'>) => LINES[m][Math.floor(Math.random() * LINES[m].length)];

export const BANNER: Record<ShotResult, [string, string]> = {
  goal: ['MÅL!', 'gold'],
  corner: ['KRYSSET!', 'gold'],
  save: ['Räddning!', 'white'],
  post: ['Stolpe!', 'white'],
  miss: ['Utanför!', 'white'],
  weak: ['För löst!', 'white'],
};

// seconds (real time) each result stays on screen before the next question
export const HOLD: Record<ShotResult, number> = { goal: 2.1, corner: 2.4, save: 1.7, post: 1.4, miss: 1.2, weak: 1.1 };

// said when a long aim lets the keeper read the shot (see readAfter in keeper/plan.ts)
export const READ_LINES = ['Jag ser vart du siktar!', 'Jag vet vart den ska!', 'Skjut nu då!', 'Jag läser dig!'];
