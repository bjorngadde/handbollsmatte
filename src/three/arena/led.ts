import * as THREE from 'three';

/** LED advertising boards: three 16 m x 1 m strips (idle, goal, save), drawn once; motion is just texture offset. */
export const LED_PERIOD = 16; // metres per texture repeat
export const LED_H = 1;
const PX_M = 256; // pixels per metre
const FONT = '"Fredoka", "Arial Rounded MT Bold", "Trebuchet MS", system-ui, sans-serif';

export interface LedSet { idle: THREE.CanvasTexture; goal: THREE.CanvasTexture; save: THREE.CanvasTexture }
let set: LedSet | null = null;

function mk(draw: (c: CanvasRenderingContext2D, W: number, H: number) => void): { tex: THREE.CanvasTexture; redraw: () => void } {
  const cv = document.createElement('canvas');
  cv.width = LED_PERIOD * PX_M; cv.height = LED_H * PX_M;
  const ctx = cv.getContext('2d')!;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping; tex.anisotropy = 8;
  const redraw = () => {
    draw(ctx, cv.width, cv.height);
    // LED dot grid: 8 px pitch (3 cm), the gaps are dark
    ctx.fillStyle = 'rgba(2,5,12,0.55)';
    for (let x = 0; x < cv.width; x += 8) ctx.fillRect(x, 0, 2, cv.height);
    for (let y = 0; y < cv.height; y += 8) ctx.fillRect(0, y, cv.width, 2);
    tex.needsUpdate = true;
  };
  redraw();
  return { tex, redraw };
}

function outlined(c: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, stroke = '#06101f', lw = 14) {
  c.lineJoin = 'round'; c.lineWidth = lw; c.strokeStyle = stroke; c.strokeText(text, x, y); c.fillStyle = fill; c.fillText(text, x, y);
}

export function ledTextures(): LedSet {
  if (set) return set;
  const idle = mk((c, W, H) => {
    const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0a2a56'); g.addColorStop(1, '#061a38');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.font = `800 ${H * 0.62}px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'left';
    const items: [string, string][] = [['HANDBOLLSMATTE', '#ffffff'], ['★', '#ffd23f'], ['RÄKNA RÄTT', '#ffd23f'], ['★', '#ffffff'], ['7-METERS', '#4cc9f0'], ['★', '#ffd23f'], ['HEJA HEJA', '#ff8a8a'], ['★', '#ffffff']];
    const widths = items.map(([t]) => c.measureText(t).width + H * 0.4);
    const k = W / widths.reduce((a, b) => a + b, 0); // fit the tile exactly so the loop is seamless
    let x = 0;
    items.forEach(([t, col], i) => {
      c.save(); c.translate(x, H * 0.52); c.scale(k, 1);
      outlined(c, t, H * 0.2, 0, col, '#041022', 6); c.restore(); x += widths[i] * k;
    });
    c.fillStyle = '#e63946'; c.fillRect(0, 0, W, H * 0.05); c.fillRect(0, H * 0.95, W, H * 0.05);
  });
  const goal = mk((c, W, H) => {
    c.fillStyle = '#7a1018'; c.fillRect(0, 0, W, H);
    c.save(); // diagonal hazard stripes in the back
    c.translate(0, 0); c.fillStyle = '#c4161f';
    for (let x = -H; x < W + H; x += H * 0.7) { c.beginPath(); c.moveTo(x, H); c.lineTo(x + H * 0.35, H); c.lineTo(x + H * 0.35 + H, 0); c.lineTo(x + H, 0); c.fill(); }
    c.restore();
    c.font = `900 ${H * 0.82}px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'center';
    for (let i = 0; i < 4; i++) outlined(c, 'MÅL!', W * (i + 0.5) / 4, H * 0.54, '#ffd23f', '#3a0a10', 18);
  });
  const save = mk((c, W, H) => {
    c.fillStyle = '#0a2a7a'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#1a55d0';
    for (let x = -H; x < W + H; x += H * 0.7) { c.beginPath(); c.moveTo(x, H); c.lineTo(x + H * 0.35, H); c.lineTo(x + H * 0.35 + H, 0); c.lineTo(x + H, 0); c.fill(); }
    c.font = `900 ${H * 0.62}px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'center';
    for (let i = 0; i < 4; i++) outlined(c, 'RÄDDNING!', W * (i + 0.5) / 4, H * 0.54, '#ffffff', '#06173d', 14);
  });
  set = { idle: idle.tex, goal: goal.tex, save: save.tex };
  // Fredoka arrives asynchronously: redraw once it is there
  document.fonts?.load(`800 100px Fredoka`).then(() => { idle.redraw(); goal.redraw(); save.redraw(); }).catch(() => {});
  return set;
}

/** Small scoreboard face. */
export function scoreboardTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256;
  const c = cv.getContext('2d')!;
  c.fillStyle = '#050b16'; c.fillRect(0, 0, 512, 256);
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillStyle = '#ffd23f'; c.font = `800 150px ${FONT}`; c.fillText('12 – 11', 256, 100);
  c.fillStyle = '#ffffff'; c.font = `700 48px ${FONT}`; c.fillText('HEMMA        GÄST', 256, 200);
  c.fillStyle = 'rgba(2,5,12,0.5)';
  for (let x = 0; x < 512; x += 4) c.fillRect(x, 0, 1, 256);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
