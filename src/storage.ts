import type { Level, Op } from './questions';
import type { KeeperId } from './keepers';

export interface Settings { name: string; ops: Op[]; level: Level; minutes: number; keeper?: KeeperId; }
export interface Score { name: string; points: number; goals: number; label: string; date: string; }

const get = <T,>(k: string, fallback: T): T => {
  try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
};
const set = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

export const loadSettings = (): Settings => ({ name: '', ops: ['×'], level: 'medel', minutes: 2, ...get<Partial<Settings>>('hm-settings', {}) });
export const saveSettings = (s: Settings) => set('hm-settings', s);

export const loadScores = (): Score[] => get<Score[]>('hm-scores', []);
/** Returns the new list and the 0-based rank of the new score (or -1 if outside top 10). */
export function addScore(s: Score): { list: Score[]; rank: number } {
  const list = [...loadScores(), s].sort((a, b) => b.points - a.points).slice(0, 10);
  set('hm-scores', list);
  return { list, rank: list.indexOf(s) };
}
export const clearScores = () => set('hm-scores', []);
