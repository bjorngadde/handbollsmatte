import type { Level, Op } from './questions';

/** The global high-score list, kept by the game's own server (server/server.mjs). */
export interface Entry { name: string; points: number; goals: number; ops: string; date: string; }
export interface Board { level: Level; minutes: number; }

export const TOP = 10;
export const NAME_MAX = 12;
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]*$/u;

/** Same rule as the server: starts with a letter or digit; letters, digits, space . ' _ - after. */
export const validName = (n: string) => n.trim().length <= NAME_MAX && NAME_RE.test(n.trim());

async function call<T>(path: string, init?: RequestInit): Promise<T | null> {
  // Pages without the server (the Claude page, a file opened locally) just get null.
  if (!/^https?:$/.test(location.protocol)) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetch(path, { ...init, signal: ctl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBoard(b: Board): Promise<Entry[] | null> {
  const r = await call<{ entries: Entry[] }>(`api/scores?level=${b.level}&minutes=${b.minutes}`);
  return r && Array.isArray(r.entries) ? r.entries : null;
}

export async function submitScore(b: Board, s: { name: string; points: number; goals: number; ops: Op[] }) {
  return call<{ rank: number; entries: Entry[] }>('api/scores', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...s, name: s.name.trim(), level: b.level, minutes: b.minutes }),
  });
}

/** Whether a score would make the board's top list. */
export const qualifies = (points: number, entries: Entry[]) =>
  points > 0 && (entries.length < TOP || points > entries[entries.length - 1].points);
