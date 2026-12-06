import { useEffect, useRef } from 'react';
import type { Level } from './questions';
import { sfx } from './sound';
import type { Kit } from './keepers';

export type ShotResult = 'goal' | 'corner' | 'save' | 'post' | 'miss' | 'weak';

interface Props {
  armed: boolean; // a ball is ready to be flicked
  level: Level;
  goals: number; // used to make the keeper a bit better over time
  taunt: number; // bumps when the player answers wrong -> keeper laughs
  thinking: boolean; // a question is waiting for an answer
  activity: number; // bumps on every key press / new question
  paused: boolean; // timeout: freeze everything
  kit: Kit; // the keeper's colours
  onResult: (r: ShotResult) => void;
}

interface Particle { x: number; y: number; vx: number; vy: number; c: string; life: number; }

const KEEPER_SIZE: Record<Level, number> = { latt: 0.22, medel: 0.27, svar: 0.31 };
const KEEPER_SPEED: Record<Level, number> = { latt: 0.35, medel: 0.55, svar: 0.75 };
type Mood = 'idle' | 'laugh' | 'cheer' | 'sad' | 'tease';
const TEASE_AFTER = 8; // seconds of thinking before the keeper gets cheeky
const LINES: Record<Exclude<Mood, 'idle'>, string[]> = {
  laugh: ['Ha ha ha!', 'Hihi, nästan!', 'Nä nä nä!', 'Hoppsan!', 'Ha! Försök igen!'],
  cheer: ['Tagen!', 'Inte idag!', 'Muren!', 'Ingen kommer förbi!', 'Japp, min!'],
  tease: ['Tick tack!', 'Hallå, jag somnar!', 'Kommer det nåt?', 'Zzzz…', 'Snabba på!'],
  sad: ['Neeej!', 'Åh nej!', 'Hur gick det till?', 'Ojdå!', 'Den såg jag inte!'],
};
const pickLine = (m: Exclude<Mood, 'idle'>) => LINES[m][Math.floor(Math.random() * LINES[m].length)];

const BANNER: Record<ShotResult, [string, string]> = {
  goal: ['MÅL!', '#ffd23f'],
  corner: ['KRYSSET!', '#ffd23f'],
  save: ['Räddning!', '#ffffff'],
  post: ['Stolpe!', '#ffffff'],
  miss: ['Utanför!', '#ffffff'],
  weak: ['För löst!', '#ffffff'],
};

export default function Court({ armed, level, goals, taunt, thinking, activity, paused, kit, onResult }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const props = useRef({ armed, level, goals, taunt, thinking, activity, paused, kit, onResult });
  props.current = { armed, level, goals, taunt, thinking, activity, paused, kit, onResult };

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let W = 0, H = 0, dpr = 1, raf = 0, last = performance.now();

    // --- state
    const ball = { x: 0, y: 0, vx: 0, vy: 0, state: 'hidden' as 'hidden' | 'ready' | 'drag' | 'flying' | 'done', pop: 0, inNet: false };
    const keeper = { x: 0.5, target: 0.5, arm: 0, lunge: 0, lungeDir: 0, mood: 'idle' as Mood, moodT: 0, say: '' };
    let lastTaunt = props.current.taunt;
    let lastActivity = props.current.activity;
    let quietFor = 0;
    const setMood = (m: Exclude<Mood, 'idle'>, secs: number) => { keeper.mood = m; keeper.moodT = secs; keeper.say = pickLine(m); };
    let samples: { x: number; y: number; t: number }[] = [];
    let banner: { text: string; color: string; t: number } | null = null;
    let resultTimer = 0;
    let pendingResult: ShotResult | null = null;
    let netShake = 0;
    let hint = 0;
    let particles: Particle[] = [];
    let wasArmed = false;

    const geo = () => {
      const gw = Math.min(W * 0.64, 380);
      const gy = H * 0.36;
      const gh = Math.min(gw * 0.42, gy - 14);
      const startY = H - Math.max(46, H * 0.13);
      const r0 = Math.max(18, Math.min(W, H) * 0.065);
      return { gw, gx0: (W - gw) / 2, gx1: (W + gw) / 2, gy, gh, startY, r0, ky: gy + 4 };
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      W = rect.width; H = rect.height;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      if (ball.state === 'ready' || ball.state === 'hidden') placeBall();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    function placeBall() { const g = geo(); ball.x = W / 2; ball.y = g.startY; ball.vx = ball.vy = 0; ball.inNet = false; }

    function finish(r: ShotResult) {
      if (pendingResult) return;
      pendingResult = r;
      const [text, color] = BANNER[r];
      banner = { text, color, t: 0 };
      resultTimer = 1.15;
      if (r === 'goal' || r === 'corner') { sfx.goal(); netShake = 1; burst(); setMood('sad', 1.6); }
      else if (r === 'save') { sfx.save(); setTimeout(sfx.cheer, 250); setMood('cheer', 2.2); }
      else if (r === 'post') sfx.post();
      else sfx.miss();
    }

    function burst() {
      const cols = ['#ffd23f', '#ffffff', '#e63946', '#3bd16f', '#4cc9f0'];
      for (let i = 0; i < 70; i++) {
        const a = Math.random() * Math.PI * 2, s = 120 + Math.random() * 320;
        particles.push({ x: ball.x, y: ball.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 160, c: cols[i % cols.length], life: 1.2 + Math.random() * 0.6 });
      }
    }

    // --- input
    const pos = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() }; };
    const down = (e: PointerEvent) => {
      if (ball.state !== 'ready' || props.current.paused) return;
      canvas.setPointerCapture?.(e.pointerId);
      const p = pos(e);
      samples = [p];
      ball.state = 'drag';
    };
    const move = (e: PointerEvent) => {
      if (ball.state !== 'drag') return;
      const p = pos(e);
      samples.push(p);
      if (samples.length > 30) samples.shift();
      const g = geo();
      // ball follows the finger a little inside the shooting zone
      const minY = g.gy + (g.startY - g.gy) * 0.6;
      ball.x = Math.max(g.r0, Math.min(W - g.r0, W / 2 + (p.x - samples[0].x) * 0.6));
      ball.y = Math.max(minY, Math.min(g.startY + 10, g.startY + (p.y - samples[0].y) * 0.6));
    };
    const up = (e: PointerEvent) => {
      if (ball.state !== 'drag') return;
      const p = pos(e);
      samples.push(p);
      const now = p.t;
      const recent = samples.filter((s) => now - s.t < 110);
      const first = recent.length > 1 ? recent[0] : samples[Math.max(0, samples.length - 2)];
      const dt = Math.max(16, now - first.t);
      let vx = ((p.x - first.x) / dt) * 1000;
      let vy = ((p.y - first.y) / dt) * 1000;
      if (vy > -250) { ball.state = 'ready'; placeBall(); hint = 1.8; return; }
      const sp = Math.hypot(vx, vy), max = 2600;
      if (sp > max) { vx *= max / sp; vy *= max / sp; }
      ball.vx = vx; ball.vy = vy; ball.state = 'flying';
      sfx.shoot();
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);

    // --- simulation
    function update(dt: number) {
      const g = geo();
      const { armed: isArmed, level: lvl, goals: gCount } = props.current;

      if (isArmed && !wasArmed) { placeBall(); ball.state = 'ready'; ball.pop = 0; pendingResult = null; banner = null; }
      if (!isArmed && wasArmed && ball.state !== 'flying') ball.state = 'hidden';
      wasArmed = isArmed;
      ball.pop = Math.min(1, ball.pop + dt * 4);

      // keeper mood
      if (props.current.taunt > lastTaunt) { setMood('laugh', 2.4); sfx.laugh(); }
      lastTaunt = props.current.taunt;
      if (props.current.activity !== lastActivity || !props.current.thinking) { quietFor = 0; lastActivity = props.current.activity; if (keeper.mood === 'tease') keeper.moodT = Math.min(keeper.moodT, 0.25); }
      else quietFor += dt;
      if (quietFor > TEASE_AFTER && keeper.mood === 'idle') { setMood('tease', 3); sfx.raspberry(); quietFor = -2; }
      if (keeper.moodT > 0) { keeper.moodT -= dt; if (keeper.moodT <= 0) keeper.mood = 'idle'; }

      // keeper
      const speed = KEEPER_SPEED[lvl] * (1 + Math.min(gCount, 10) * 0.04);
      const kd = keeper.target - keeper.x;
      if (Math.abs(kd) < 0.02) keeper.target = 0.15 + Math.random() * 0.7;
      const moving = keeper.mood === 'idle' || ball.state === 'flying' || ball.state === 'drag';
      if (moving) keeper.x += Math.sign(kd) * Math.min(Math.abs(kd), speed * dt);
      keeper.arm += dt * 6;
      keeper.lunge = Math.max(0, keeper.lunge - dt * 2.5);

      // ball
      if (ball.state === 'flying') {
        const prevY = ball.y;
        const f = Math.exp(-0.55 * dt);
        ball.vx *= f; ball.vy *= f;
        ball.x += ball.vx * dt; ball.y += ball.vy * dt;
        const kw = g.gw * (KEEPER_SIZE[lvl] + Math.min(gCount, 10) * 0.004);
        const kx = g.gx0 + g.gw * keeper.x;
        const r = ballRadius(g);

        if (!pendingResult) {
          // crossing the keeper line
          if (prevY > g.ky && ball.y <= g.ky && !ball.inNet) {
            if (Math.abs(ball.x - kx) < kw / 2 + r * 0.4) {
              keeper.lunge = 1; keeper.lungeDir = Math.sign(ball.x - kx);
              ball.vy = Math.abs(ball.vy) * 0.3; ball.vx = (Math.random() - 0.5) * 500; ball.y = g.ky + 1;
              finish('save');
            } else if (ball.x > g.gx0 + r * 0.5 && ball.x < g.gx1 - r * 0.5) {
              ball.inNet = true;
              const edge = Math.min(ball.x - g.gx0, g.gx1 - ball.x) / g.gw;
              finish(edge < 0.14 ? 'corner' : 'goal');
            } else if (Math.abs(ball.x - g.gx0) < r * 0.9 || Math.abs(ball.x - g.gx1) < r * 0.9) {
              ball.vy = Math.abs(ball.vy) * 0.45; ball.vx = -ball.vx * 0.6 + (ball.x < W / 2 ? -200 : 200); ball.y = g.ky + 1;
              finish('post');
            } else {
              finish('miss');
            }
          } else if (ball.x < -40 || ball.x > W + 40) finish('miss');
          else if (Math.hypot(ball.vx, ball.vy) < 140) finish('weak');
        }
        if (ball.inNet && ball.y < g.gy - g.gh * 0.45) { ball.y = g.gy - g.gh * 0.45; ball.vx *= 0.3; ball.vy = 0; }
        if (Math.hypot(ball.vx, ball.vy) < 30) { ball.vx = ball.vy = 0; }
      }

      if (pendingResult) {
        resultTimer -= dt;
        if (resultTimer <= 0) {
          const r = pendingResult; pendingResult = null; ball.state = 'hidden'; banner = null;
          props.current.onResult(r);
        }
      }
      if (banner) banner.t += dt;
      netShake = Math.max(0, netShake - dt * 2);
      hint = Math.max(0, hint - dt);
      particles = particles.filter((p) => (p.life -= dt) > 0);
      for (const p of particles) { p.vy += 500 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    }

    function ballRadius(g: ReturnType<typeof geo>) {
      const t = Math.max(0, Math.min(1.2, (ball.y - g.gy) / (g.startY - g.gy)));
      return g.r0 * (0.42 + 0.58 * t);
    }

    // --- drawing
    function draw() {
      const g = geo();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // wall
      const wall = ctx.createLinearGradient(0, 0, 0, g.gy);
      wall.addColorStop(0, '#14365e'); wall.addColorStop(1, '#1d4c80');
      ctx.fillStyle = wall; ctx.fillRect(0, 0, W, g.gy);
      // crowd dots
      ctx.globalAlpha = 0.22;
      for (let row = 0; row < 3; row++) for (let i = 0; i < W / 14; i++) {
        ctx.fillStyle = ['#ffd23f', '#e63946', '#ffffff', '#4cc9f0'][(i * 7 + row * 3) % 4];
        ctx.beginPath(); ctx.arc(i * 14 + (row % 2) * 7 + 4, 10 + row * 11, 3.4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      // ad board
      const boardY = g.gy - g.gh * 0.55;
      ctx.fillStyle = '#e63946'; ctx.fillRect(0, boardY, W, g.gh * 0.55);
      ctx.fillStyle = 'rgba(255,255,255,.18)';
      for (let x = -20; x < W; x += 46) { ctx.beginPath(); ctx.moveTo(x, boardY + g.gh * 0.55); ctx.lineTo(x + 18, boardY); ctx.lineTo(x + 32, boardY); ctx.lineTo(x + 14, boardY + g.gh * 0.55); ctx.fill(); }

      // floor
      const floor = ctx.createLinearGradient(0, g.gy, 0, H);
      floor.addColorStop(0, '#2a6db3'); floor.addColorStop(1, '#3584d6');
      ctx.fillStyle = floor; ctx.fillRect(0, g.gy, W, H - g.gy);
      // goal area (6 m) — orange D
      const cx = W / 2;
      ctx.fillStyle = '#f29a3f';
      ctx.beginPath(); ctx.ellipse(cx, g.gy, g.gw * 0.95, (H - g.gy) * 0.36, 0, 0, Math.PI); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(cx, g.gy, g.gw * 0.95, (H - g.gy) * 0.36, 0, 0, Math.PI); ctx.stroke();
      // 9 m dashed
      ctx.setLineDash([10, 9]); ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.ellipse(cx, g.gy, g.gw * 1.45, (H - g.gy) * 0.6, 0, 0, Math.PI); ctx.stroke();
      ctx.setLineDash([]);
      // goal line
      ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(0, g.gy); ctx.lineTo(W, g.gy); ctx.stroke();

      drawGoal(g);
      drawKeeper(g);
      if (ball.state !== 'hidden') drawBall(g);
      // particles
      for (const p of particles) { ctx.globalAlpha = Math.min(1, p.life); ctx.fillStyle = p.c; ctx.fillRect(p.x - 3, p.y - 3, 6, 6); }
      ctx.globalAlpha = 1;

      if (ball.state === 'ready' || hint > 0) drawHint(g);
      if (banner) drawBanner();
    }

    function drawGoal(g: ReturnType<typeof geo>) {
      const top = g.gy - g.gh, shake = Math.sin(performance.now() / 30) * netShake * 4;
      // net
      ctx.fillStyle = 'rgba(10,30,55,.55)'; ctx.fillRect(g.gx0, top, g.gw, g.gh);
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
      const step = g.gw / 16;
      for (let x = g.gx0 + step; x < g.gx1; x += step) { ctx.beginPath(); ctx.moveTo(x, top); ctx.quadraticCurveTo(x + shake, top + g.gh / 2, x, g.gy); ctx.stroke(); }
      for (let y = top + step; y < g.gy; y += step) { ctx.beginPath(); ctx.moveTo(g.gx0, y); ctx.quadraticCurveTo(g.gx0 + g.gw / 2, y + shake, g.gx1, y); ctx.stroke(); }
      // red/white striped frame
      const pw = Math.max(5, g.gw * 0.028);
      const seg = (x0: number, y0: number, x1: number, y1: number) => {
        const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(4, Math.round(len / (pw * 3.2)));
        ctx.lineWidth = pw; ctx.lineCap = 'butt';
        for (let i = 0; i < n; i++) {
          ctx.strokeStyle = i % 2 ? '#ffffff' : '#e63946';
          ctx.beginPath();
          ctx.moveTo(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
          ctx.lineTo(x0 + ((x1 - x0) * (i + 1)) / n, y0 + ((y1 - y0) * (i + 1)) / n);
          ctx.stroke();
        }
      };
      seg(g.gx0, g.gy, g.gx0, top - pw / 2);
      seg(g.gx1, g.gy, g.gx1, top - pw / 2);
      seg(g.gx0 - pw / 2, top, g.gx1 + pw / 2, top);
    }

    /** Strokes the current path in a kit colour, with a light edge under it for dark kits. */
    function limb(color: string, width: number) {
      const edge = props.current.kit.edge;
      if (edge) { ctx.strokeStyle = edge; ctx.lineWidth = width + 3; ctx.stroke(); }
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
    }

    /** The jersey body: fill, optional stripes, optional edge, and the number. */
    function jersey(x: number, y: number, w: number, hh: number, r: number, numY: number, numSize: number) {
      const k = props.current.kit;
      ctx.save();
      ctx.beginPath(); ctx.roundRect(x, y, w, hh, r);
      ctx.fillStyle = k.jersey; ctx.fill();
      if (k.edge) { ctx.strokeStyle = k.edge; ctx.lineWidth = 1.5; ctx.stroke(); }
      if (k.stripe) {
        ctx.clip();
        ctx.fillStyle = k.stripe;
        const sw = w / 7;
        for (let i = 1; i < 7; i += 2) ctx.fillRect(x + i * sw, y, sw, hh);
      }
      ctx.restore();
      ctx.font = `700 ${numSize}px Fredoka, system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      if (k.stripe) { ctx.lineWidth = Math.max(2, numSize * 0.22); ctx.strokeStyle = k.jersey; ctx.lineJoin = 'round'; ctx.strokeText('1', x + w / 2, numY); }
      ctx.fillStyle = k.number; ctx.fillText('1', x + w / 2, numY);
    }

    function drawKeeper(g: ReturnType<typeof geo>) {
      const { level: lvl, goals: gCount } = props.current;
      const kw = g.gw * (KEEPER_SIZE[lvl] + Math.min(gCount, 10) * 0.004);
      const kx = g.gx0 + g.gw * keeper.x + keeper.lungeDir * keeper.lunge * kw * 0.25;
      const h = g.gh * 0.92, base = g.ky;
      const t = performance.now() / 1000;
      const mood = keeper.mood;
      const wave = Math.sin(keeper.arm) * 0.08;
      if (mood === 'tease') { drawTease(kx, base, kw, h, t, g); return; }
      // body motion per mood
      let lift = 0, shakeX = 0, lean = 0;
      if (mood === 'cheer') lift = Math.abs(Math.sin(t * 9)) * h * 0.16;
      if (mood === 'laugh') { shakeX = Math.sin(t * 38) * kw * 0.025; lean = -0.12 + Math.sin(t * 19) * 0.04; }
      if (mood === 'sad') lean = 0.1;

      ctx.save(); ctx.translate(kx, base);
      // shadow stays on the floor
      ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(0, 2, kw * (0.45 - lift / h), 5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.translate(shakeX, -lift);
      // legs
      const kit = props.current.kit;
      ctx.lineCap = 'round';
      const spread = mood === 'cheer' ? 0.14 : 0.24;
      ctx.beginPath(); ctx.moveTo(-kw * 0.1, -h * 0.42); ctx.lineTo(-kw * spread, 0); ctx.moveTo(kw * 0.1, -h * 0.42); ctx.lineTo(kw * spread, 0);
      limb(kit.shorts, kw * 0.11);
      // upper body rotates around the hips
      ctx.translate(0, -h * 0.42); ctx.rotate(lean); ctx.translate(0, h * 0.42);

      // arms: [shoulderX, handX, handY] per side, in units of kw / h
      let hands: [number, number][];
      if (mood === 'cheer') { const p = Math.sin(t * 9); hands = [[-0.2, -1.12 - p * 0.08], [0.2, -1.12 + p * 0.08]]; }
      else if (mood === 'laugh') hands = [[-0.14, -0.5], [0.14, -0.5]]; // holding the belly
      else if (mood === 'sad') hands = [[-0.12, -0.98], [0.12, -0.98]]; // hands on head
      else hands = [[-0.5, -(0.98 + wave)], [0.5, -(0.98 - wave)]];
      ctx.beginPath();
      for (const [i, [hx, hy]] of hands.entries()) {
        const sx = i === 0 ? -kw * 0.12 : kw * 0.12;
        const elbowX = mood === 'laugh' || mood === 'sad' ? sx * 2.6 : (sx + hx * kw) / 2;
        const elbowY = mood === 'laugh' ? -h * 0.62 : mood === 'sad' ? -h * 0.86 : (-h * 0.74 + hy * h) / 2;
        ctx.moveTo(sx, -h * 0.74); ctx.lineTo(elbowX, elbowY); ctx.lineTo(hx * kw, hy * h);
      }
      limb(kit.sleeve, kw * 0.1);
      // body and shorts
      jersey(-kw * 0.17, -h * 0.8, kw * 0.34, h * 0.42, kw * 0.06, -h * 0.62, kw * 0.16);
      ctx.fillStyle = kit.shorts; ctx.fillRect(-kw * 0.17, -h * 0.44, kw * 0.34, h * 0.08);
      // head
      const hr = kw * 0.11, hy0 = -h * 0.88 - (mood === 'laugh' ? hr * 0.15 : 0);
      ctx.fillStyle = '#f1c27d'; ctx.beginPath(); ctx.arc(0, hy0, hr, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = kit.hair; ctx.beginPath(); ctx.arc(0, hy0 - hr * 0.15, hr, Math.PI * 1.05, Math.PI * 1.95); ctx.fill();
      // hands (drawn over the head when sad)
      ctx.fillStyle = '#f1c27d';
      for (const [hx, hy] of hands) { ctx.beginPath(); ctx.arc(hx * kw, hy * h, kw * 0.06, 0, Math.PI * 2); ctx.fill(); }
      drawFace(hr, hy0, mood, t);
      ctx.restore();

      // speech bubble
      if (mood !== 'idle' && keeper.say) {
        const fade = Math.min(1, keeper.moodT * 3);
        drawBubble(kx, base - h * 1.12 - lift - 6, base - h * 0.88 - lift, kw, keeper.say, fade, g);
      }
    }

    function drawTease(kx: number, base: number, kw: number, h: number, t: number, g: ReturnType<typeof geo>) {
      const wig = Math.sin(t * 14) * kw * 0.05;
      ctx.save(); ctx.translate(kx, base);
      ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(0, 2, kw * 0.45, 5, 0, 0, Math.PI * 2); ctx.fill();
      const kit = props.current.kit;
      // legs, wide stance
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-kw * 0.1 + wig * 0.5, -h * 0.42); ctx.lineTo(-kw * 0.28, 0); ctx.moveTo(kw * 0.1 + wig * 0.5, -h * 0.42); ctx.lineTo(kw * 0.28, 0);
      limb(kit.shorts, kw * 0.11);
      // upside-down head peeking between the legs, tongue out
      const hr = kw * 0.11, hy = -h * 0.17;
      ctx.fillStyle = '#f1c27d'; ctx.beginPath(); ctx.arc(0, hy, hr, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = kit.hair; ctx.beginPath(); ctx.arc(0, hy + hr * 0.15, hr, Math.PI * 0.05, Math.PI * 0.95); ctx.fill();
      ctx.fillStyle = '#3a2412';
      for (const sx of [-1, 1]) { ctx.beginPath(); ctx.arc(sx * hr * 0.38, hy + hr * 0.08, Math.max(1.2, hr * 0.12), 0, Math.PI * 2); ctx.fill(); }
      const tongue = hr * (0.35 + 0.1 * Math.abs(Math.sin(t * 10)));
      ctx.fillStyle = '#e86a7a'; ctx.beginPath(); ctx.roundRect(-hr * 0.17, hy - hr * 0.42 - tongue, hr * 0.34, tongue + hr * 0.1, hr * 0.17); ctx.fill();
      ctx.strokeStyle = '#3a2412'; ctx.lineWidth = Math.max(1.2, hr * 0.12);
      ctx.beginPath(); ctx.moveTo(-hr * 0.3, hy - hr * 0.42); ctx.lineTo(hr * 0.3, hy - hr * 0.42); ctx.stroke();
      // arms: hands on knees
      ctx.beginPath(); ctx.moveTo(-kw * 0.14 + wig, -h * 0.62); ctx.lineTo(-kw * 0.21, -h * 0.24); ctx.moveTo(kw * 0.14 + wig, -h * 0.62); ctx.lineTo(kw * 0.21, -h * 0.24);
      limb(kit.sleeve, kw * 0.1);
      ctx.fillStyle = '#f1c27d';
      for (const sx of [-1, 1]) { ctx.beginPath(); ctx.arc(sx * kw * 0.21, -h * 0.24, kw * 0.06, 0, Math.PI * 2); ctx.fill(); }
      // back of the jersey, bent forward (foreshortened)
      jersey(-kw * 0.18 + wig, -h * 0.72, kw * 0.36, h * 0.22, kw * 0.07, -h * 0.61, kw * 0.15);
      // the wiggling bum (shorts on!): one wide pair of shorts with a seam down
      // the middle and two rounded cheeks, drawn over the hips and the jersey.
      ctx.save(); ctx.translate(wig, -h * 0.5); ctx.rotate(Math.sin(t * 14) * 0.08);
      const bw = kw * 0.48, bh = h * 0.2;
      ctx.fillStyle = kit.shorts;
      ctx.beginPath();
      ctx.moveTo(-bw / 2, -bh / 2);
      ctx.lineTo(bw / 2, -bh / 2);
      ctx.lineTo(bw / 2, bh * 0.05);
      ctx.quadraticCurveTo(bw / 2, bh / 2, bw / 4, bh / 2);
      ctx.quadraticCurveTo(bw * 0.04, bh / 2, 0, bh * 0.28);
      ctx.quadraticCurveTo(-bw * 0.04, bh / 2, -bw / 4, bh / 2);
      ctx.quadraticCurveTo(-bw / 2, bh / 2, -bw / 2, bh * 0.05);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = kit.edge ?? 'rgba(255,255,255,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(-bw / 2 + 2, -bh / 2 + 3); ctx.lineTo(bw / 2 - 2, -bh / 2 + 3); ctx.stroke(); // waistband
      ctx.beginPath(); ctx.moveTo(0, -bh / 2 + 4); ctx.lineTo(0, bh * 0.28); ctx.stroke(); // seam
      ctx.restore();
      ctx.restore();
      if (keeper.say) drawBubble(kx, base - h * 0.85, base - h * 0.55, kw, keeper.say, Math.min(1, keeper.moodT * 3), g);
    }

    function drawFace(hr: number, cy: number, mood: Mood, t: number) {
      ctx.strokeStyle = '#3a2412'; ctx.fillStyle = '#3a2412'; ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.2, hr * 0.14);
      const ex = hr * 0.38, ey = cy - hr * 0.05, er = Math.max(1.2, hr * 0.12);
      if (mood === 'laugh' || mood === 'cheer') {
        // happy squinting eyes ^ ^
        for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(s * ex, ey + er, er * 1.4, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke(); }
      } else if (mood === 'sad') {
        for (const s of [-1, 1]) {
          ctx.beginPath(); ctx.arc(s * ex, ey + er * 0.6, er, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.moveTo(s * ex * 1.5, ey - er * 2.2); ctx.lineTo(s * ex * 0.5, ey - er * 3); ctx.stroke(); // worried brows
        }
      } else {
        const blink = (t % 3.2) < 0.12;
        for (const s of [-1, 1]) {
          if (blink) { ctx.beginPath(); ctx.moveTo(s * ex - er, ey); ctx.lineTo(s * ex + er, ey); ctx.stroke(); }
          else { ctx.beginPath(); ctx.arc(s * ex, ey, er, 0, Math.PI * 2); ctx.fill(); }
        }
      }
      const my = cy + hr * 0.42;
      if (mood === 'laugh') {
        const open = 0.7 + 0.3 * Math.abs(Math.sin(t * 19));
        ctx.fillStyle = '#7a1f1f';
        ctx.beginPath(); ctx.ellipse(0, my, hr * 0.34, hr * 0.3 * open, 0, 0, Math.PI * 2); ctx.fill();
      } else if (mood === 'cheer') {
        ctx.fillStyle = '#7a1f1f';
        ctx.beginPath(); ctx.arc(0, my - hr * 0.08, hr * 0.32, 0, Math.PI); ctx.closePath(); ctx.fill();
      } else if (mood === 'sad') {
        ctx.beginPath(); ctx.arc(0, my + hr * 0.2, hr * 0.26, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
      } else {
        ctx.beginPath(); ctx.arc(0, my - hr * 0.15, hr * 0.26, Math.PI * 0.2, Math.PI * 0.8); ctx.stroke();
      }
    }

    function drawBubble(x: number, y: number, headY: number, kw: number, text: string, alpha: number, g: ReturnType<typeof geo>) {
      const fs = Math.max(14, Math.min(18, g.gw * 0.055));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `600 ${fs}px Fredoka, system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + fs * 1.2, hgt = fs * 1.9;
      const above = y - hgt >= 4;
      let bx: number, by: number;
      ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#0f2a4a'; ctx.lineWidth = 2.5;
      if (above) {
        bx = Math.max(6, Math.min(W - w - 6, x - w / 2)); by = y - hgt;
        const tailX = Math.max(bx + 14, Math.min(bx + w - 14, x));
        ctx.beginPath(); ctx.roundRect(bx, by, w, hgt, hgt / 2);
        ctx.moveTo(tailX - 7, by + hgt); ctx.lineTo(tailX, by + hgt + 9); ctx.lineTo(tailX + 7, by + hgt);
        ctx.fill(); ctx.stroke();
        ctx.fillRect(tailX - 6, by + hgt - 2, 12, 3);
      } else {
        // not enough room above the keeper: put the bubble beside his head
        const right = x < W / 2;
        bx = right ? x + kw * 0.22 + 8 : x - kw * 0.22 - 8 - w;
        bx = Math.max(6, Math.min(W - w - 6, bx));
        by = Math.max(4, headY - hgt / 2);
        const tx = right ? bx : bx + w, ty = by + hgt / 2;
        ctx.beginPath(); ctx.roundRect(bx, by, w, hgt, hgt / 2);
        ctx.moveTo(tx, ty - 6); ctx.lineTo(tx + (right ? -9 : 9), ty); ctx.lineTo(tx, ty + 6);
        ctx.fill(); ctx.stroke();
        ctx.fillRect(right ? tx - 1 : tx - 2, ty - 5, 3, 10);
      }
      ctx.fillStyle = '#0f2a4a'; ctx.fillText(text, bx + w / 2, by + hgt / 2 + 1);
      ctx.restore();
    }

    function drawBall(g: ReturnType<typeof geo>) {
      const r = ballRadius(g) * (0.6 + 0.4 * easeOut(ball.pop));
      ctx.fillStyle = 'rgba(0,0,0,.25)';
      ctx.beginPath(); ctx.ellipse(ball.x, ball.y + r * 0.95, r * 0.9, r * 0.28, 0, 0, Math.PI * 2); ctx.fill();
      const grad = ctx.createRadialGradient(ball.x - r * 0.35, ball.y - r * 0.4, r * 0.1, ball.x, ball.y, r);
      grad.addColorStop(0, '#fff3b0'); grad.addColorStop(0.5, '#ffd23f'); grad.addColorStop(1, '#e0a400');
      ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.save(); ctx.beginPath(); ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2); ctx.clip();
      ctx.strokeStyle = '#1d5fa6'; ctx.lineWidth = Math.max(1.5, r * 0.13);
      const rot = ball.state === 'flying' ? performance.now() / 90 : 0.4;
      ctx.beginPath(); ctx.ellipse(ball.x, ball.y, r * 0.45, r * 1.1, rot, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(ball.x, ball.y, r * 1.1, r * 0.42, rot, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }

    function drawHint(g: ReturnType<typeof geo>) {
      const t = performance.now() / 1000;
      const a = hint > 0 ? 1 : 0.55 + 0.45 * Math.sin(t * 4);
      ctx.globalAlpha = a;
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      const x = W / 2, y0 = g.startY - g.r0 * 1.6, y1 = y0 - Math.min(70, (g.startY - g.gy) * 0.3);
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.moveTo(x - 12, y1 + 12); ctx.lineTo(x, y1); ctx.lineTo(x + 12, y1 + 12); ctx.stroke();
      ctx.globalAlpha = 1;
      if (hint > 0) {
        ctx.font = '600 17px Fredoka, system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(10,30,55,.8)'; ctx.strokeText('Svep snabbt uppåt mot målet!', W / 2, y1 - 20);
        ctx.fillStyle = '#fff'; ctx.fillText('Svep snabbt uppåt mot målet!', W / 2, y1 - 20);
      }
    }

    function drawBanner() {
      if (!banner) return;
      const s = Math.min(1, banner.t * 5), scale = 0.6 + 0.4 * easeOut(s) + (banner.text.includes('!') && banner.color !== '#ffffff' ? Math.sin(banner.t * 10) * 0.03 : 0);
      const size = Math.min(W * 0.16, 64);
      ctx.save(); ctx.translate(W / 2, H * 0.6); ctx.scale(scale, scale);
      ctx.font = `700 ${size}px Fredoka, system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = size * 0.16; ctx.strokeStyle = '#0f2a4a'; ctx.lineJoin = 'round'; ctx.strokeText(banner.text, 0, 0);
      ctx.fillStyle = banner.color; ctx.fillText(banner.text, 0, 0);
      ctx.restore();
    }

    const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (W > 0) { if (!props.current.paused) update(dt); draw(); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
  }, []);

  return <canvas ref={canvasRef} className="court" aria-label="Handbollsplan – svep bollen mot målet" />;
}
