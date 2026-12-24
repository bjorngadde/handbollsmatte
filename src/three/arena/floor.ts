import * as THREE from 'three';
import { GOAL_HALF, GOAL_AREA_R, FREE_THROW_R, PENALTY_Z, KEEPER_LINE_Z } from '../constants';

/** The playing floor: one canvas for the half court + run-off, mirrored about the centre line. */
export const COURT_HALF_W = 10; // side lines at x = ±10
export const COURT_HALF_L = 20; // centre line at z = 20
export const RUNOFF = 4; // run-off beyond the lines (sides, behind the goal)
export const FLOOR_W = (COURT_HALF_W + RUNOFF) * 2; // 28 m
const Z0 = -RUNOFF, Z1 = COURT_HALF_L; // texture covers z in [-4, 20]
export const FLOOR_Z_SPAN = Z1 - Z0; // 24 m
export const FLOOR_LEN = FLOOR_Z_SPAN * 2; // 48 m after mirroring
export const FLOOR_CENTER_Z = COURT_HALF_L;

export const COLORS = { court: '#2a6db3', runoff: '#16355c', area: '#e98a30', line: '#f7fbff' };

let cached: { w: number; tex: THREE.CanvasTexture } | null = null;

/** D-shaped line round the goal at radius r: quarter circles about each post's inner edge plus a straight bit (canvas y = +z). */
function dPathZ(ctx: CanvasRenderingContext2D, r: number, close = false) {
  const h = GOAL_HALF;
  ctx.moveTo(-h - r, 0);
  ctx.arc(-h, 0, r, Math.PI, Math.PI / 2, true); // sweeps through +y (= +z): left quarter
  ctx.lineTo(h, r);
  ctx.arc(h, 0, r, Math.PI / 2, 0, true);
  if (close) ctx.closePath();
}

export function floorTexture(width: number, maxAniso: number): THREE.CanvasTexture {
  if (cached && cached.w === width) return cached.tex;
  const W = width, H = Math.round((W * FLOOR_Z_SPAN) / FLOOR_W);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d')!;
  const s = W / FLOOR_W;
  ctx.setTransform(s, 0, 0, s, (FLOOR_W / 2) * s, -Z0 * s); // metres: x right, y = +z

  // run-off: darker, slightly desaturated blue
  const ro = ctx.createLinearGradient(0, Z0, 0, 0);
  ro.addColorStop(0, '#102a4c'); ro.addColorStop(1, COLORS.runoff);
  ctx.fillStyle = COLORS.runoff;
  ctx.fillRect(-FLOOR_W / 2, Z0, FLOOR_W, FLOOR_Z_SPAN);
  ctx.fillStyle = ro; ctx.fillRect(-FLOOR_W / 2, Z0, FLOOR_W, RUNOFF);
  // court
  const cg = ctx.createLinearGradient(0, 0, 0, COURT_HALF_L);
  cg.addColorStop(0, '#2b70b8'); cg.addColorStop(0.5, '#2a6db3'); cg.addColorStop(1, '#2864a8');
  ctx.fillStyle = cg;
  ctx.fillRect(-COURT_HALF_W, 0, COURT_HALF_W * 2, COURT_HALF_L);
  // goal area
  ctx.beginPath(); dPathZ(ctx, GOAL_AREA_R); ctx.lineTo(-GOAL_HALF - GOAL_AREA_R, 0); ctx.closePath();
  const og = ctx.createRadialGradient(0, 3.2, 0.5, 0, 3.2, 8);
  og.addColorStop(0, '#f6a24c'); og.addColorStop(0.6, '#ec8a2c'); og.addColorStop(1, '#d9741f');
  ctx.fillStyle = og; ctx.fill();
  // soft light pools under the ceiling rigs
  ctx.save(); ctx.globalCompositeOperation = 'soft-light';
  for (const x of [-7.5, 0, 7.5]) for (const z of [2, 10, 18]) {
    ctx.save(); ctx.translate(x, z); ctx.scale(1, 0.8);
    const pg = ctx.createRadialGradient(0, 0, 0, 0, 0, 6.5);
    pg.addColorStop(0, 'rgba(255,255,255,0.32)'); pg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = pg; ctx.fillRect(-7, -7, 14, 14); ctx.restore();
  }
  ctx.restore();
  // painted emblem + wordmark in the goal area (a few % contrast)
  ctx.save(); ctx.strokeStyle = 'rgba(255,244,225,0.2)'; ctx.fillStyle = 'rgba(255,244,225,0.2)'; ctx.lineWidth = 0.06;
  ctx.beginPath(); ctx.arc(0, 3.7, 0.95, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 3.7, 0.4, 0, Math.PI * 2); ctx.stroke();
  for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2 - 1.57; ctx.beginPath(); ctx.moveTo(Math.cos(a) * 0.4, 3.7 + Math.sin(a) * 0.4); ctx.lineTo(Math.cos(a) * 0.95, 3.7 + Math.sin(a) * 0.95); ctx.stroke(); }
  ctx.font = '800 0.5px Fredoka, "Arial Rounded MT Bold", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('HANDBOLLSMATTE', 0, 5.0);
  ctx.restore();

  // fine surface grain + faint long scuff streaks (PU sports floor)
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const tile = document.createElement('canvas'); tile.width = tile.height = 128;
  const tc = tile.getContext('2d')!, id = tc.createImageData(128, 128);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < id.data.length; i += 4) { const v = rnd() > 0.5 ? 255 : 0; id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 3 + rnd() * 3; }
  tc.putImageData(id, 0, 0);
  ctx.fillStyle = ctx.createPattern(tile, 'repeat')!; ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'soft-light';
  for (let i = 0; i < 260; i++) {
    const x = rnd() * W, y = rnd() * H, l = (0.6 + rnd() * 2.6) * s, a = (rnd() - 0.5) * 0.9;
    ctx.strokeStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'; ctx.lineWidth = (0.04 + rnd() * 0.12) * s;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); ctx.stroke();
  }
  ctx.restore();

  // scuffs and ball marks, thickest near the goal
  ctx.save(); ctx.setTransform(s, 0, 0, s, (FLOOR_W / 2) * s, -Z0 * s);
  for (let i = 0; i < 380; i++) {
    const x = (rnd() - 0.5) * 12, z = Math.abs(rnd() * rnd()) * 11, l = 0.15 + rnd() * 0.7, a = rnd() * 6.28;
    ctx.strokeStyle = rnd() > 0.35 ? 'rgba(20,10,0,0.07)' : 'rgba(255,255,255,0.09)'; ctx.lineWidth = 0.015 + rnd() * 0.03;
    ctx.beginPath(); ctx.moveTo(x, z); ctx.quadraticCurveTo(x + Math.cos(a) * l * 0.6, z + Math.sin(a) * l * 0.3, x + Math.cos(a + 0.5) * l, z + Math.sin(a + 0.5) * l * 0.5); ctx.stroke();
  }
  for (let i = 0; i < 40; i++) { ctx.fillStyle = 'rgba(30,15,0,0.09)'; ctx.beginPath(); ctx.arc((rnd() - 0.5) * 6, 0.5 + rnd() * 6, 0.03 + rnd() * 0.05, 0, 7); ctx.fill(); }
  ctx.restore();

  // markings, 5 cm
  ctx.strokeStyle = COLORS.line; ctx.fillStyle = COLORS.line; ctx.lineWidth = 0.05; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  const L = (x0: number, z0: number, x1: number, z1: number) => { ctx.beginPath(); ctx.moveTo(x0, z0); ctx.lineTo(x1, z1); ctx.stroke(); };
  L(-COURT_HALF_W - 0.025, 0, COURT_HALF_W + 0.025, 0); // goal line
  L(-COURT_HALF_W, 0, -COURT_HALF_W, COURT_HALF_L); L(COURT_HALF_W, 0, COURT_HALF_W, COURT_HALF_L); // side lines
  L(-COURT_HALF_W, COURT_HALF_L, COURT_HALF_W, COURT_HALF_L); // centre line (mirrored half completes it)
  ctx.lineWidth = 0.05; ctx.beginPath(); dPathZ(ctx, GOAL_AREA_R); ctx.stroke(); // 6 m
  ctx.setLineDash([0.15, 0.15]); ctx.beginPath(); dPathZ(ctx, FREE_THROW_R); ctx.stroke(); ctx.setLineDash([]); // 9 m dashed
  L(-0.5, PENALTY_Z, 0.5, PENALTY_Z); // 7 m
  L(-0.075, KEEPER_LINE_Z, 0.075, KEEPER_LINE_Z); // 4 m keeper line

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  cached = { w: width, tex };
  return tex;
}

/** 28 x 48 m plane (z from -4 to 44) whose uv mirrors the half-court texture about z = 20. */
export function floorGeometry(): THREE.PlaneGeometry {
  const g = new THREE.PlaneGeometry(FLOOR_W, FLOOR_LEN, 1, 2);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  // rows run from local +y (world z = -4) to -y (z = 44): v = 1, 0, 1 (canvas top = z -4)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) uv.setY(r * 2 + c, r === 1 ? 0 : 1);
  return g;
}
