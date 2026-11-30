'use strict';
/*
 * 13-24 — serveur de jeu : fichiers statiques + WebSocket temps réel.
 * Aucune dépendance : `node server/index.js` suffit.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { upgrade, keepAlive } = require('./ws');
const { Room, MAX_PLAYERS } = require('./game');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = path.join(__dirname, '..', 'public');
const MAX_ROOMS = 500;
const EMPTY_ROOM_TTL = 15 * 60 * 1000;

const rooms = new Map();
const conns = new Set();

/* ------------------------------ HTTP ------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt']);
const fileCache = new Map(); // chemin → { mtimeMs, raw, gz, etag }

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
    "connect-src 'self' ws: wss:; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'",
};

function serveFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return notFound(res);
    const ext = path.extname(file).toLowerCase();
    let entry = fileCache.get(file);
    if (!entry || entry.mtimeMs !== st.mtimeMs) {
      const raw = fs.readFileSync(file);
      entry = {
        mtimeMs: st.mtimeMs,
        raw,
        gz: COMPRESSIBLE.has(ext) && raw.length > 1024 ? zlib.gzipSync(raw, { level: 9 }) : null,
        etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"',
      };
      fileCache.set(file, entry);
    }
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      ETag: entry.etag,
      // Toujours revalider : une mise à jour du jeu est vue immédiatement.
      'Cache-Control': ext === '.png' || ext === '.svg' ? 'public, max-age=3600' : 'no-cache',
      Vary: 'Accept-Encoding',
    };
    if (req.headers['if-none-match'] === entry.etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const wantsGzip = entry.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const body = wantsGzip ? entry.gz : entry.raw;
    if (wantsGzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    res.end(body);
  });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
  res.end('404');
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch (_) {
    return notFound(res);
  }
  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  if (pathname === '/' || /^\/join\/[0-9]{3,8}\/?$/.test(pathname)) return serveFile(req, res, path.join(PUBLIC, 'index.html'));
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC + path.sep)) return notFound(res);
  serveFile(req, res, file);
});

server.on('upgrade', (req, socket) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://x').pathname; } catch (_) { /* */ }
  if (pathname !== '/ws') return socket.destroy();
  upgrade(req, socket, onConnection);
});

/* ---------------------------- WebSocket ---------------------------- */

function newRoomCode() {
  for (let i = 0; i < 200; i++) {
    const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    if (!rooms.has(code)) return code;
  }
  return null;
}

function sendTo(conn, obj) {
  conn.send(JSON.stringify(obj));
}

function onConnection(conn) {
  conns.add(conn);
  const ctx = { room: null, player: null };
  let tokens = 60;
  let last = Date.now();

  conn.on('close', () => {
    conns.delete(conn);
    if (ctx.room && ctx.player) ctx.room.detach(ctx.player, conn);
  });

  conn.on('message', (text) => {
    try {
      onMessage(text);
    } catch (e) {
      console.error('Erreur de traitement :', e && e.stack ? e.stack : e);
      try { sendTo(conn, { t: 'error', code: 'server_error' }); } catch (_) { /* */ }
    }
  });

  function onMessage(text) {
    const now = Date.now();
    tokens = Math.min(60, tokens + ((now - last) / 1000) * 30);
    last = now;
    if (--tokens < 0) return; // flood : ignoré
    let msg;
    try { msg = JSON.parse(text); } catch (_) { return; }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;

    if (msg.t === 'ping') return sendTo(conn, { t: 'pong' });

    if (msg.t === 'create') {
      if (ctx.room) return;
      if (rooms.size >= MAX_ROOMS) return sendTo(conn, { t: 'error', code: 'server_busy' });
      const code = newRoomCode();
      if (!code) return sendTo(conn, { t: 'error', code: 'server_busy' });
      const room = new Room(code);
      rooms.set(code, room);
      const p = room.addPlayer(msg.name);
      ctx.room = room;
      ctx.player = p;
      sendTo(conn, { t: 'joined', room: code, token: p.token, you: p.id });
      room.attach(p, conn);
      return;
    }

    if (msg.t === 'join' || msg.t === 'resume') {
      if (ctx.room) return;
      const code = String(msg.room || '').trim();
      const room = rooms.get(code);
      if (!room) return sendTo(conn, { t: 'error', code: msg.t === 'resume' ? 'no_session' : 'room_not_found' });
      let p = typeof msg.token === 'string' ? room.byToken(msg.token) : null;
      if (p && p.left) p = null;
      if (!p) {
        if (msg.t === 'resume') return sendTo(conn, { t: 'error', code: 'no_session' });
        if (room.phase !== 'lobby') return sendTo(conn, { t: 'error', code: 'game_started' });
        if (room.players.length >= MAX_PLAYERS) return sendTo(conn, { t: 'error', code: 'room_full' });
        p = room.addPlayer(msg.name);
      }
      ctx.room = room;
      ctx.player = p;
      sendTo(conn, { t: 'joined', room: code, token: p.token, you: p.id });
      room.attach(p, conn);
      return;
    }

    if (!ctx.room || !ctx.player) return sendTo(conn, { t: 'error', code: 'no_session' });

    if (msg.t === 'leave') {
      const room = ctx.room;
      const p = ctx.player;
      ctx.room = null;
      ctx.player = null;
      room.leave(p);
      return;
    }
    ctx.room.handle(ctx.player, msg);
  }
}

keepAlive(() => conns);

// Ménage : salles vides depuis longtemps.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.isEmpty() && now - room.lastActivity > EMPTY_ROOM_TTL) {
      room.destroy();
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

/* ------------------------------ lancement ------------------------------ */

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('\n  13-24 — serveur démarré\n');
    console.log(`  Sur cet ordinateur :   http://localhost:${PORT}`);
    for (const ip of lanAddresses()) console.log(`  Sur le même Wi-Fi :    http://${ip}:${PORT}`);
    console.log('\n  Ctrl+C pour arrêter.\n');
  });
}

module.exports = { server, rooms };
