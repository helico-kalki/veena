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
import { createCore } from '../extension/core_glue.js';
import { createStore } from './core-store.mjs';
import { createSearch } from './search.mjs';
import { createAuth } from './auth.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'extension');
const webDir = path.join(root, 'web');
const port = process.env.VEENA_PORT !== undefined && process.env.VEENA_PORT !== '' ? Number(process.env.VEENA_PORT) : 8787;
const host = process.env.VEENA_HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.VEENA_DATA_DIR || path.join(root, 'data'));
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

const auth = await createAuth({ dataDir });
const wasmPath = path.join(extDir, 'core.wasm');
const searchCore = await createCore(await fsp.readFile(wasmPath));
searchCore.call('init', { seed: 1, now: Date.now() });
const search = createSearch((op, data) => searchCore.call(op, data));

// One library store per user, created on first use.
const userStores = new Map();
function userKey(user) {
  return String(user?.name || '').trim().toLowerCase();
}
async function getUserStore(user) {
  const key = userKey(user);
  if (!userStores.has(key)) {
    const promise = createStore({ dataDir: auth.userDir(user), wasmPath }).then((userStore) => {
      userStore.onStateChanged = (state, reason) => broadcastState(key, state, reason);
      return userStore;
    });
    promise.catch(() => userStores.delete(key));
    userStores.set(key, promise);
  }
  return userStores.get(key);
}

// ---------------------------------------------------------------------------
// Server-Sent Events: push state changes to open pages
// ---------------------------------------------------------------------------

// Event streams and playback reports are per user.
const sseClients = new Map();
const playbackReports = new Map();

function broadcastState(targetUser, state, reason) {
  const payload = JSON.stringify({ state, reason });
  for (const [res, clientUser] of sseClients) {
    if (clientUser !== targetUser) continue;
    try {
      res.write(`event: state\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

function dropUserStreams(targetUser) {
  for (const [res, clientUser] of sseClients) {
    if (clientUser !== targetUser) continue;
    sseClients.delete(res);
    try {
      res.end();
    } catch {
      // ignore
    }
  }
}

setInterval(() => {
  for (const res of sseClients.keys()) {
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

async function handleMediaUpload(req, res, user) {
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
  const mediaDir = path.join(auth.userDir(user), 'media');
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

async function serveMedia(req, res, pathname, user) {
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
  const filePath = path.join(auth.userDir(user), 'media', name);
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

function requestToken(req, parsedUrl) {
  const header = req.headers.authorization;
  if (typeof header === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1].trim();
  }
  const queryToken = parsedUrl.searchParams.get('token');
  return queryToken ? queryToken.trim() : '';
}

function resolveRequestUser(req, parsedUrl) {
  const token = requestToken(req, parsedUrl);
  if (token) {
    const user = auth.authenticateToken(token);
    if (user) return { user, token, implicit: false };
    if (!auth.adminHasPassword()) {
      const admin = auth.adminUser();
      if (admin) return { user: admin, token: '', implicit: true };
    }
    throw Object.assign(new Error('Your session has expired. Sign in again.'), {
      status: 401,
      code: 'auth:required',
    });
  }
  // Until the admin sets a password, the server stays open like before.
  if (!auth.adminHasPassword()) {
    const admin = auth.adminUser();
    if (admin) return { user: admin, token: '', implicit: true };
  }
  throw Object.assign(new Error('Sign in required.'), { status: 401, code: 'auth:required' });
}

async function handleApi(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, app: 'veena', authRequired: auth.adminHasPassword() });
    return;
  }

  if (pathname === '/api/auth/login') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }
    const body = await readJson(req, 64 * 1024);
    const user = auth.verifyLogin(body?.username, body?.password ?? '');
    if (!user) {
      throw Object.assign(new Error('Wrong user name or password.'), { status: 401 });
    }
    const token = await auth.createSession(user);
    sendJson(res, 200, { ok: true, token, user: auth.publicUser(user) });
    return;
  }

  if (pathname === '/api/auth/logout') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }
    const token = requestToken(req, parsedUrl);
    if (token) await auth.logoutToken(token);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/auth/me') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }
    const token = requestToken(req, parsedUrl);
    let user = token ? auth.authenticateToken(token) : null;
    if (!user && !auth.adminHasPassword()) user = auth.adminUser();
    sendJson(res, 200, {
      ok: true,
      authenticated: Boolean(user),
      user: user ? auth.publicUser(user) : null,
      authRequired: auth.adminHasPassword(),
    });
    return;
  }

  const resolved = resolveRequestUser(req, parsedUrl);
  const user = resolved.user;

  if (pathname === '/api/auth/password') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }
    const body = await readJson(req, 64 * 1024);
    await auth.changePassword(user, String(body?.currentPassword ?? ''), String(body?.newPassword ?? ''));
    await auth.invalidateSessions(user, resolved.token);
    let newToken = '';
    if (!resolved.token) newToken = await auth.createSession(user);
    sendJson(res, 200, {
      ok: true,
      user: auth.publicUser(user),
      ...(newToken ? { token: newToken } : {}),
    });
    return;
  }

  if (pathname === '/api/auth/users') {
    if (!user.isAdmin) {
      throw Object.assign(new Error('Only the admin can manage users.'), { status: 403 });
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, users: auth.listUsers() });
      return;
    }
    if (req.method === 'POST') {
      if (!auth.adminHasPassword()) {
        throw Object.assign(new Error('Set the admin password first.'), { status: 400 });
      }
      const body = await readJson(req, 64 * 1024);
      const created = await auth.addUser(body?.username, body?.password);
      sendJson(res, 200, { ok: true, user: auth.publicUser(created), users: auth.listUsers() });
      return;
    }
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  if (pathname.startsWith('/api/auth/users/')) {
    if (!user.isAdmin) {
      throw Object.assign(new Error('Only the admin can manage users.'), { status: 403 });
    }
    if (req.method !== 'DELETE') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }
    let name = '';
    try {
      name = decodeURIComponent(pathname.slice('/api/auth/users/'.length));
    } catch {
      throw Object.assign(new Error('Invalid user name.'), { status: 400 });
    }
    const removed = await auth.removeUser(name, user);
    const key = userKey(removed);
    userStores.delete(key);
    playbackReports.delete(key);
    dropUserStreams(key);
    sendJson(res, 200, { ok: true, users: auth.listUsers() });
    return;
  }

  if (pathname === '/api/playback') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    const key = userKey(user);
    if (req.method === 'GET') {
      sendJson(res, 200, { playback: playbackReports.get(key) || null });
      return;
    }
    if (req.method === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const itemId = String(body?.itemId || '').slice(0, 240);
      const num = (value, max) => {
        const n = Number(value);
        return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0;
      };
      const report = itemId
        ? {
            itemId,
            position: num(body?.position, 86400),
            duration: num(body?.duration, 86400),
            playing: Boolean(body?.playing),
            updatedAt: Date.now(),
          }
        : null;
      if (report) playbackReports.set(key, report);
      else playbackReports.delete(key);
      sendJson(res, 200, { ok: true, playback: report });
      return;
    }
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  if (pathname === '/api/media' && req.method === 'POST') {
    await handleMediaUpload(req, res, user);
    return;
  }

  if (pathname.startsWith('/api/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
    await serveMedia(req, res, pathname, user);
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
    const key = userKey(user);
    sseClients.set(res, key);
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
    const userStore = await getUserStore(user);
    const result = await userStore.runOp(op, data);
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
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'Bad request.' });
    return;
  }
  const pathname = parsedUrl.pathname;

  try {
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, parsedUrl);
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
      const payload = { error: err?.message || 'Request failed.' };
      if (err?.code) payload.code = err.code;
      sendJson(res, status, payload);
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
