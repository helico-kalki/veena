// Veena website server: serves the shared player/recap UI, owns the Rust/WASM
// core, persists the library and proxies external music search.
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './core-store.mjs';
import { createSearch } from './search.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'extension');
const webDir = path.join(root, 'web');
const port = process.env.VEENA_PORT !== undefined && process.env.VEENA_PORT !== '' ? Number(process.env.VEENA_PORT) : 8787;
const host = process.env.VEENA_HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.VEENA_DATA_DIR || path.join(root, 'data'));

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
