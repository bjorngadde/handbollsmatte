import { LEVELS, type Level, type Op } from './questions';

/**
 * Public address of the game; challenge links point here.
 * Set VITE_SHARE_BASE at build time (the Claude-page build does), otherwise the page's own address is used
 * (right for GitHub Pages and local dev).
 */
export const SHARE_BASE: string = import.meta.env.VITE_SHARE_BASE || location.origin + location.pathname;

export interface Challenge { name: string; points: number; ops: Op[]; level: Level; minutes: number; }

const OP_CODE: Record<Op, string> = { '+': 'a', '-': 's', '×': 'm', '÷': 'd' };
const CODE_OP: Record<string, Op> = { a: '+', s: '-', m: '×', d: '÷' };
const LEVEL_IDS = LEVELS.map((l) => l.id);

const toHex = (s: string) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('');
function fromHex(h: string): string | null {
  if (!/^([0-9a-f]{2}){1,64}$/.test(h)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)))); } catch { return null; }
}

/** Hash format (ASCII letters, digits and hyphens only): utm-<ops>-<level>-<minutes>-<points>-<hex name> */
export function encode(c: Challenge): string {
  const ops = c.ops.map((o) => OP_CODE[o]).join('');
  return `utm-${ops}-${LEVEL_IDS.indexOf(c.level)}-${c.minutes}-${c.points}-${toHex(c.name.trim().slice(0, 16) || 'Någon')}`;
}

export function decode(hash: string): Challenge | null {
  const m = /^#?utm-([asmd]{1,4})-([0-2])-([1-3])-(\d{1,5})-([0-9a-f]+)$/.exec(hash);
  if (!m) return null;
  const ops = [...new Set(m[1].split(''))].map((c) => CODE_OP[c]);
  const name = fromHex(m[5]);
  if (!name || !name.trim()) return null;
  return { name: name.trim().slice(0, 16), points: Number(m[4]), ops, level: LEVEL_IDS[Number(m[2])], minutes: Number(m[3]) };
}

export const linkFor = (c: Challenge) => `${SHARE_BASE}#${encode(c)}`;

export function readHash(): Challenge | null {
  try { return decode(location.hash); } catch { return null; }
}

export function clearHash() {
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
  try { if (location.hash) location.hash = ''; } catch { /* ignore */ }
}

export function describe(c: Pick<Challenge, 'ops' | 'level' | 'minutes'>) {
  const ops = c.ops.map((o) => (o === '-' ? '−' : o)).join(' ');
  return `${ops} · ${LEVELS.find((l) => l.id === c.level)!.label} · ${c.minutes} min`;
}
