let ctx: AudioContext | null = null;
let muted = false;
try { muted = localStorage.getItem('hm-muted') === '1'; } catch { /* ignore */ }

export const isMuted = () => muted;
export function setMuted(m: boolean) {
  muted = m;
  try { localStorage.setItem('hm-muted', m ? '1' : '0'); } catch { /* ignore */ }
}

/** Must be called from a user gesture once. */
export function unlockAudio() {
  try {
    if (!ctx) ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
  } catch { ctx = null; }
}

function tone(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.15, delay = 0, slideTo?: number) {
  if (!ctx || muted) return;
  try {
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  } catch { /* ignore */ }
}

export const sfx = {
  correct: () => { tone(660, 0.12, 'triangle', 0.18); tone(990, 0.18, 'triangle', 0.16, 0.08); },
  wrong: () => { tone(220, 0.25, 'square', 0.08, 0, 150); },
  shoot: () => { tone(300, 0.12, 'sine', 0.12, 0, 120); },
  goal: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.35, 'sawtooth', 0.07, i * 0.07)); },
  save: () => { tone(140, 0.18, 'square', 0.12, 0, 70); },
  post: () => { tone(1400, 0.4, 'triangle', 0.12); tone(1870, 0.3, 'triangle', 0.06); },
  miss: () => { tone(400, 0.3, 'sine', 0.1, 0, 200); },
  laugh: () => { [620, 560, 520, 470].forEach((f, i) => tone(f, 0.1, 'square', 0.05, i * 0.14, f * 0.8)); },
  cheer: () => { [392, 523, 659].forEach((f, i) => tone(f, 0.16, 'triangle', 0.1, i * 0.09)); tone(784, 0.35, 'triangle', 0.1, 0.27); },
  raspberry: () => { for (let i = 0; i < 7; i++) tone(95 + (i % 2) * 18, 0.07, 'sawtooth', 0.09, i * 0.055, 70); },
  whistle: () => { tone(2100, 0.5, 'sine', 0.1); tone(2160, 0.5, 'sine', 0.06); },
};
