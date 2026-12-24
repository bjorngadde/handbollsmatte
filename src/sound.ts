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
  ticktock: () => { for (let i = 0; i < 4; i++) tone(i % 2 ? 1250 : 1650, 0.05, 'square', 0.05, i * 0.42); },
  whistle: () => { tone(2100, 0.5, 'sine', 0.1); tone(2160, 0.5, 'sine', 0.06); },
};

/* ---- arena sounds for the 3D court: filtered noise, no samples ---- */
let noiseBuf: AudioBuffer | null = null;
function noise() {
  if (!ctx) return null;
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < d.length; i++) { b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = b * 3.5 + (Math.random() * 2 - 1) * 0.15; } // brownish
  }
  return noiseBuf;
}

/** A burst of filtered noise with an attack/decay envelope. */
function hiss(dur: number, freq: number, q: number, vol: number, attack = 0.01, delay = 0, type: BiquadFilterType = 'bandpass') {
  const buf = noise();
  if (!ctx || !buf || muted) return;
  try {
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(ctx.destination);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  } catch { /* ignore */ }
}

let bed: { g: GainNode; f: BiquadFilterNode } | null = null;
/** Background crowd murmur; level 0..1 (call every so often, it glides), negative = silence. */
export function crowd(level: number) {
  const buf = noise();
  if (!ctx || !buf) return;
  try {
    if (!bed) {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 700; f.Q.value = 0.7;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(f).connect(g).connect(ctx.destination); src.start();
      bed = { g, f };
    }
    const t = ctx.currentTime, v = muted || level < 0 ? 0 : 0.015 + level * 0.05;
    bed.g.gain.setTargetAtTime(v, t, 0.6);
    bed.f.frequency.setTargetAtTime(600 + level * 500, t, 0.6);
  } catch { /* ignore */ }
}

export const arenaSfx = {
  roar: (big = 1) => { hiss(2.6 * big, 900, 0.6, 0.22 * big, 0.12); hiss(2.0 * big, 1800, 1.2, 0.08 * big, 0.2, 0.05); },
  ooh: () => { hiss(1.2, 500, 2.5, 0.1, 0.25); },
  swish: () => { hiss(0.35, 3800, 0.8, 0.12, 0.01, 0, 'highpass'); },
  thud: (speed: number) => { tone(95, 0.12, 'sine', Math.min(0.25, 0.04 + speed * 0.02), 0, 55); hiss(0.08, 1200, 1, Math.min(0.08, speed * 0.008)); },
};
