export type Op = '+' | '-' | '×' | '÷';
export type Level = 'latt' | 'medel' | 'svar';

export interface Question {
  a: number;
  b: number;
  op: Op;
  answer: number;
  key: string;
}

export const OPS: { op: Op; label: string }[] = [
  { op: '+', label: 'Addition' },
  { op: '-', label: 'Subtraktion' },
  { op: '×', label: 'Multiplikation' },
  { op: '÷', label: 'Division' },
];

export const LEVELS: { id: Level; label: string; hint: string }[] = [
  { id: 'latt', label: 'Lätt', hint: 'Tal upp till 20, tabell 1–5 och 10' },
  { id: 'medel', label: 'Medel', hint: 'Tal upp till 100, tabell 1–10' },
  { id: 'svar', label: 'Svår', hint: 'Tal upp till 1000, tabell 1–12' },
];

const rnd = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = <T,>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];

function tables(level: Level): number[] {
  if (level === 'latt') return [1, 2, 3, 4, 5, 10];
  if (level === 'medel') return [2, 3, 4, 5, 6, 7, 8, 9, 10];
  return [3, 4, 5, 6, 7, 8, 9, 11, 12];
}

function make(a: number, b: number, op: Op): Question {
  const answer = op === '+' ? a + b : op === '-' ? a - b : op === '×' ? a * b : a / b;
  return { a, b, op, answer, key: `${a}${op}${b}` };
}

export function generate(op: Op, level: Level): Question {
  switch (op) {
    case '+': {
      if (level === 'latt') { const a = rnd(1, 15); return make(a, rnd(1, 20 - a), op); }
      if (level === 'medel') { const a = rnd(8, 80); return make(a, rnd(5, 100 - a), op); }
      const a = rnd(40, 800); return make(a, rnd(20, 1000 - a), op);
    }
    case '-': {
      if (level === 'latt') { const a = rnd(5, 20); return make(a, rnd(1, a), op); }
      if (level === 'medel') { const a = rnd(20, 100); return make(a, rnd(5, a - 3), op); }
      const a = rnd(150, 1000); return make(a, rnd(20, a - 10), op);
    }
    case '×': {
      const t = pick(tables(level));
      const max = level === 'svar' ? 12 : 10;
      const n = rnd(level === 'latt' ? 1 : 2, max);
      return Math.random() < 0.5 ? make(t, n, op) : make(n, t, op);
    }
    case '÷': {
      const t = pick(tables(level));
      const max = level === 'svar' ? 12 : 10;
      const n = rnd(level === 'latt' ? 1 : 2, max);
      return make(t * n, t, op);
    }
  }
}

/** Keeps a session-level memory of missed questions and asks them again soon. */
export class QuestionBank {
  private retry: { q: Question; due: number }[] = [];
  private count = 0;
  private lastKey = '';
  constructor(private ops: Op[], private level: Level) {}

  next(): Question {
    this.count++;
    const dueIdx = this.retry.findIndex((r) => r.due <= this.count && r.q.key !== this.lastKey);
    let q: Question;
    if (dueIdx >= 0) {
      q = this.retry.splice(dueIdx, 1)[0].q;
    } else {
      let tries = 0;
      do { q = generate(pick(this.ops), this.level); } while (q.key === this.lastKey && tries++ < 10);
    }
    this.lastKey = q.key;
    return q;
  }

  missed(q: Question) {
    if (!this.retry.some((r) => r.q.key === q.key)) this.retry.push({ q, due: this.count + rnd(2, 4) });
  }
}
