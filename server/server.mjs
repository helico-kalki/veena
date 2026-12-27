// Veena website server: serves the shared player/recap UI, owns the Rust/WASM
// core, persists the library and proxies external music search.
import http from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createStore } from './core-store.mjs';
import { createSearch } from './search.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'extension');
const webDir = path.join(root, 'web');
const port = process.env.VEENA_PORT !== undefined && process.env.VEENA_PORT !== '' ? Number(process.env.VEENA_PORT) : 8787;
const host = process.env.VEENA_HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.VEENA_DATA_DIR || path.join(root, 'data'));
const mediaDir = path.join(dataDir, 'media');
const MAX_MEDIA_BYTES = 1024 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'opus', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'weba']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'm4v', 'mov']);
const MEDIA_TYPES = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  weba: 'audio/webm',
  mp4: 'video/mp4',
  webm: 'video/webm',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

// Files the shared extension UI loads from the website root.
const EXACT_FILES = new Map([
  ['/', 'player.html'],
  ['/index.html', 'player.html'],
  ['/player.html', 'player.html'],
  ['/player.js', 'player.js'],
  ['/theme.css', 'theme.css'],
  ['/player.css', 'player.css'],
  ['/player-bar.js', 'player-bar.js'],
  ['/player-bar.css', 'player-bar.css'],
  ['/recap.html', 'recap.html'],
  ['/recap.js', 'recap.js'],
  ['/recap.css', 'recap.css'],
  ['/core.wasm', 'core.wasm'],
  ['/core_glue.js', 'core_glue.js'],
  ['/manifest.webmanifest', 'manifest.webmanifest'],
  // The extension's shared helpers (icons, formatting), without the chrome.* calls.
  ['/shared-ui.js', 'ui-shared.js'],
]);

const MIME_DIRS = [
  ['/fonts/', path.join(extDir, 'fonts')],
  ['/icons/', path.join(extDir, 'icons')],
];

const store = await createStore({ dataDir, wasmPath: path.join(extDir, 'core.wasm') });
const search = createSearch(store.call);

// ---------------------------------------------------------------------------
// Server-Sent Events: push state changes to open pages
// ---------------------------------------------------------------------------

const sseClients = new Set();
// Latest playback position reported by an open player page. This is kept in
// memory only so the CLI and other clients can show the current song time.
let playbackReport = null;

function broadcastState(state, reason) {
  const payload = JSON.stringify({ state, reason });
  for (const res of sseClients) {
    try {
      res.write(`event: state\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

store.onStateChanged = broadcastState;

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000).unref();

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!size) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 }));
      }
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function mediaError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

async function handleMediaUpload(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*' );
  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const originalName = path.basename(String(parsedUrl.searchParams.get('name') || 'audio').replace(/\\/g, '/')).slice(0, 240);
  const ext = path.extname(originalName).slice(1).toLowerCase();
  const kind = AUDIO_EXTENSIONS.has(ext) ? 'audio' : VIDEO_EXTENSIONS.has(ext) ? 'video' : '';
  if (!kind) {
    throw mediaError('Unsupported file type. Use MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM or MP4.', 400);
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) {
    throw mediaError('The file is too large. The maximum size is 1 GB.', 413);
  }
  const id = `${randomBytes(8).toString('hex')}.${ext}`;
  await fsp.mkdir(mediaDir, { recursive: true });
  const finalPath = path.join(mediaDir, id);
  const tempPath = `${finalPath}.part`;
  let size = 0;
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > MAX_MEDIA_BYTES) {
        callback(mediaError('The file is too large. The maximum size is 1 GB.', 413));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(req, limiter, createWriteStream(tempPath, { flags: 'wx' }));
    await fsp.rename(tempPath, finalPath);
  } catch (err) {
    await fsp.rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
  sendJson(res, 200, {
    ok: true,
    id,
    name: originalName,
    url: `/api/media/${id}`,
    size,
    type: MEDIA_TYPES[ext] || req.headers['content-type'] || 'application/octet-stream',
    kind,
  });
}

async function serveMedia(req, res, pathname) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  let name = '';
  try {
    name = decodeURIComponent(pathname.slice('/api/media/'.length));
  } catch {
    mediaError('Not found.', 404);
  }
  if (!/^[a-f0-9]{16}\.[a-z0-9]{2,5}$/.test(name)) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  const filePath = path.join(mediaDir, name);
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  if (!stat.isFile()) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const headers = {
    'Content-Type': MEDIA_TYPES[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Access-Control-Allow-Origin': '*',
  };
  let start = 0;
  let end = Math.max(0, stat.size - 1);
  let status = 200;
  const range = req.headers.range;
  if (typeof range === 'string' && range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    if (match[1] === '' && match[2] !== '') {
      start = Math.max(0, stat.size - Number(match[2]));
    } else {
      start = Number(match[1]);
      if (match[2] !== '') end = Math.min(stat.size - 1, Number(match[2]));
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['Content-Length'] = stat.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  const stream = createReadStream(filePath, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function serveFile(req, res, filePath) {
  let data;
  try {
    data = await fsp.readFile(filePath);
  } catch {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(data);
}

async function serveStatic(req, res, pathname) {
  if (pathname === '/ui-shared.js') {
    await serveFile(req, res, path.join(webDir, 'ui-shared.js'));
    return;
  }
  if (pathname === '/sw.js') {
    await serveFile(req, res, path.join(webDir, 'sw.js'));
    return;
  }
  if (pathname === '/favicon.ico') {
    await serveFile(req, res, path.join(extDir, 'icons', 'icon32.png'));
    return;
  }
  if (EXACT_FILES.has(pathname)) {
    await serveFile(req, res, path.join(extDir, EXACT_FILES.get(pathname)));
    return;
  }
  for (const [prefix, dir] of MIME_DIRS) {
    if (!pathname.startsWith(prefix)) continue;
    let name;
    try {
      name = decodeURIComponent(pathname.slice(prefix.length));
    } catch {
      break;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) break;
    await serveFile(req, res, path.join(dir, name));
    return;
  }
  await serveFile(req, res, path.join(root, 'does-not-exist'));
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function handleApi(req, res, pathname) {
  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, app: 'veena' });
    return;
  }

  if (pathname === '/api/playback') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { playback: playbackReport });
      return;
    }
    if (req.method === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const itemId = String(body?.itemId || '').slice(0, 240);
      const num = (value, max) => {
        const n = Number(value);
        return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0;
      };
      playbackReport = itemId
        ? {
            itemId,
            position: num(body?.position, 86400),
            duration: num(body?.duration, 86400),
            playing: Boolean(body?.playing),
            updatedAt: Date.now(),
          }
        : null;
      sendJson(res, 200, { ok: true, playback: playbackReport });
      return;
    }
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  if (pathname === '/api/media' && req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (pathname === '/api/media' && req.method === 'POST') {
    await handleMediaUpload(req, res);
    return;
  }

  if (pathname.startsWith('/api/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
    await serveMedia(req, res, pathname);
    return;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  if (pathname === '/api/core') {
    const body = await readJson(req);
    const op = String(body?.op || '');
    if (!op || op.length > 80) {
      sendJson(res, 400, { error: 'Missing core operation.' });
      return;
    }
    if (op === 'init') {
      sendJson(res, 400, { error: 'The core cannot be re-initialized over the API.' });
      return;
    }
    const data = body?.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {};
    const result = await store.runOp(op, data);
    sendJson(res, 200, result);
    return;
  }

  if (pathname === '/api/search') {
    const body = await readJson(req, 1024 * 1024);
    const query = String(body?.query || '').trim();
    if (!query) {
      sendJson(res, 200, { results: [] });
      return;
    }
    const opts = {
      source: body?.source,
      pages: body?.pages,
      cursors: body?.cursors,
    };
    const result = await search.searchExternal(query.slice(0, 200), opts);
    sendJson(res, 200, result);
    return;
  }

  sendJson(res, 404, { error: 'Unknown API route.' });
}

const server = http.createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    sendJson(res, 400, { error: 'Bad request.' });
    return;
  }

  try {
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }
    await serveStatic(req, res, pathname);
  } catch (err) {
    const status = Number(err?.status) || 400;
    if (!res.headersSent) {
      sendJson(res, status, { error: err?.message || 'Request failed.' });
    } else {
      res.end();
    }
  }
});

server.listen(port, host, () => {
  const actualPort = server.address()?.port ?? port;
  console.log(`Veena website is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}`);
  console.log(`Data folder: ${dataDir}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
