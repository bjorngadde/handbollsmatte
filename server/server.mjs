// Handbollsmatte server: serves the built game and keeps the global high-score
// list. Node's standard library only, no dependencies.
//
//   GET  /api/scores?level=medel&minutes=2   top 10 for that board
//   POST /api/scores                          {name, points, goals, ops, level, minutes}
//   GET  /api/health                          "ok"
//
// One board per level and match length (points from a 3-minute match aren't
// comparable with a 1-minute one). The scores live in one JSON file in
// DATA_DIR; only the top 10 of each board are kept, like an old pinball
// machine. No accounts: plausibility checks and a per-client rate limit keep
// the worst nonsense out, and the file can be edited by hand.
import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const STATIC_DIR = resolve(process.env.STATIC_DIR || join(here, '..', 'dist'));
const DATA_DIR = resolve(process.env.DATA_DIR || join(here, '..', 'data'));
const SCORES_FILE = join(DATA_DIR, 'scores.json');

const TOP = 10;
const LEVELS = ['latt', 'medel', 'svar'];
const OPS = ['+', '-', '×', '÷'];
const MAX_POINTS_PER_GOAL = 45; // (10 + 5 corner bonus) × 3 combo
const MIN_SECONDS_PER_GOAL = 2;
const POST_INTERVAL_MS = 15_000; // per client
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,11}$/u;

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- scores ----------
let boards = {};
try {
  boards = JSON.parse(await readFile(SCORES_FILE, 'utf8')).boards ?? {};
  log(`loaded ${Object.keys(boards).length} boards from ${SCORES_FILE}`);
} catch (e) {
  if (e.code !== 'ENOENT') log(`could not read ${SCORES_FILE}, starting empty:`, e.message);
}

let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${SCORES_FILE}.tmp`;
    await writeFile(tmp, JSON.stringify({ boards }, null, 1));
    await rename(tmp, SCORES_FILE);
  }).catch((e) => log('save failed:', e.message));
  return saving;
}

const boardKey = (level, minutes) => `${level}-${minutes}`;

function validate(body) {
  if (!body || typeof body !== 'object') return 'bad body';
  const name = typeof body.name === 'string' ? body.name.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
  if (!NAME_RE.test(name)) return 'bad name';
  const { points, goals, level, minutes } = body;
  if (!LEVELS.includes(level)) return 'bad level';
  if (![1, 2, 3].includes(minutes)) return 'bad minutes';
  if (!Number.isInteger(goals) || goals < 0 || goals > (minutes * 60) / MIN_SECONDS_PER_GOAL) return 'bad goals';
  if (!Number.isInteger(points) || points < 1 || points % 5 !== 0 || points > goals * MAX_POINTS_PER_GOAL) return 'bad points';
  const ops = Array.isArray(body.ops) ? [...new Set(body.ops)] : [];
  if (!ops.length || !ops.every((o) => OPS.includes(o))) return 'bad ops';
  return { name, points, goals, level, minutes, ops: OPS.filter((o) => ops.includes(o)).join(''), date: new Date().toISOString().slice(0, 10) };
}

// ---------- http helpers ----------
const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

function json(res, status, data) {
  res.writeHead(status, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 2048) {
  return new Promise((ok, fail) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { fail(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

// The proxy in front (NGINX or Caddy) appends the real client address last.
function clientOf(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',').pop().trim();
  return req.socket.remoteAddress || '?';
}

const lastPost = new Map();
setInterval(() => { const cut = Date.now() - POST_INTERVAL_MS; for (const [k, t] of lastPost) if (t < cut) lastPost.delete(k); }, 60_000).unref();

// ---------- static files ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.glb': 'model/gltf-binary' };
const cache = new Map(); // path -> { body, gz, type }

async function staticFile(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = resolve(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR + sep)) return json(res, 404, { error: 'not found' });
  let entry = cache.get(file);
  if (!entry) {
    let body;
    try { body = await readFile(file); } catch { return json(res, 404, { error: 'not found' }); }
    entry = { body, gz: gzipSync(body), type: TYPES[extname(file)] || 'application/octet-stream' };
    cache.set(file, entry);
  }
  const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  // built models carry a content hash in their name (anna-3fA9c1.glb): cache them for good
  const cacheControl = /-[\w-]{8}\.glb$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, { ...SECURITY, 'Content-Type': entry.type, 'Cache-Control': cacheControl, Vary: 'Accept-Encoding', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : gzip ? entry.gz : entry.body);
}

// ---------- routes ----------
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/health') return json(res, 200, { ok: true });

    if (url.pathname === '/api/scores' && req.method === 'GET') {
      const level = url.searchParams.get('level'), minutes = Number(url.searchParams.get('minutes'));
      if (!LEVELS.includes(level) || ![1, 2, 3].includes(minutes)) return json(res, 400, { error: 'bad board' });
      return json(res, 200, { entries: boards[boardKey(level, minutes)] ?? [] });
    }

    if (url.pathname === '/api/scores' && req.method === 'POST') {
      const who = clientOf(req), now = Date.now();
      if (now - (lastPost.get(who) ?? 0) < POST_INTERVAL_MS) return json(res, 429, { error: 'slow down' });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad body' }); }
      const entry = validate(body);
      if (typeof entry === 'string') return json(res, 400, { error: entry });
      lastPost.set(who, now);
      const key = boardKey(entry.level, entry.minutes);
      const { level: _l, minutes: _m, ...stored } = entry;
      const list = [...(boards[key] ?? []), stored].sort((a, b) => b.points - a.points || a.date.localeCompare(b.date)).slice(0, TOP);
      const rank = list.indexOf(stored);
      if (rank >= 0) { boards[key] = list; await save(); log(`score ${stored.points} on ${key} at #${rank + 1}`); }
      return json(res, 200, { rank, entries: boards[key] ?? [] });
    }

    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    return await staticFile(req, res, url.pathname);
  } catch (e) {
    log('error:', e.message);
    if (!res.headersSent) json(res, 500, { error: 'server error' });
  }
});

server.listen(PORT, () => log(`Handbollsmatte on :${PORT}, static ${STATIC_DIR}, data ${DATA_DIR}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { log(`${sig}, stopping`); server.close(() => saving.then(() => process.exit(0))); });
