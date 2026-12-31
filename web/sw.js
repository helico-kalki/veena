// Veena PWA service worker: keeps the app shell available offline.
// API calls and live state events always go to the network.
const CACHE = 'veena-shell-v2';
const ASSETS = [
  '/',
  '/index.html',
  '/theme.css',
  '/player.css',
  '/player-bar.css',
  '/player.js',
  '/player-bar.js',
  '/ui-shared.js',
  '/shared-ui.js',
  '/core.wasm',
  '/core_glue.js',
  '/recap.html',
  '/recap.js',
  '/recap.css',
  '/manifest.webmanifest',
  '/icons/icon32.png',
  '/icons/icon180.png',
  '/icons/icon192.png',
  '/icons/icon512.png',
  '/fonts/Geist-Variable.woff2',
  '/fonts/Roboto-Variable.woff2',
  '/fonts/MartianMono-Variable.woff2',
  '/fonts/HostGrotesk-Variable.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.allSettled(ASSETS.map((url) => cache.add(new Request(url, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.headers.has('range')) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch (err) {
        const cached = await cache.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallback = await cache.match('/');
          if (fallback) return fallback;
        }
        throw err;
      }
    })()
  );
});
