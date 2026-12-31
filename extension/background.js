// Veena service worker: owns the Rust/WASM core, persistence and messaging.
import { createCore } from './core_glue.js';

// Firefox and Safari expose the Promise-based browser namespace.
if (globalThis.browser && !globalThis.chrome) globalThis.chrome = globalThis.browser;

const STORAGE_KEY = 'veena_state_v1';
const SERVER_KEY = 'veena_server_v1';
const PLAYER_PAGE = 'player.html';
const READ_ONLY_OPS = new Set(['snapshot', 'search', 'search:ytm', 'search:soundcloud', 'search:spotify', 'search:deezer', 'search:mediathek', 'url:classify', 'stats:recap']);
// History updates are persisted but not broadcast, so they never re-render open views.
const SILENT_OPS = new Set(['history:start', 'history:progress', 'history:finish', 'history:clear']);

let corePromise = null;
let coreChain = Promise.resolve();
let serverConfigCache = null;
let remoteStreamAbort = null;
let remoteStreamRetry = null;
let remoteStreamRunning = false;
let remoteStreamGeneration = 0;
let cachedState = null;
let lastBadgeSig = null;
let badgeTimer = null;
let badgeSeq = 0;
let badgeKey = '';

// YouTube refuses embedded playback (error 153) when the request has no Referer.
// Chrome does not send one for iframes on chrome-extension:// pages, so add it
// for YouTube embed frames started by this extension only.
async function ensureYoutubeRefererRule() {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [9001],
      addRules: [
        {
          id: 9001,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'referer', value: 'https://veena.example/', operation: 'set' }],
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            requestDomains: ['www.youtube.com'],
            resourceTypes: ['sub_frame'],
          },
        },
      ],
    });
  } catch (err) {
    console.warn('Veena: could not set the YouTube referer rule', err);
  }
}

ensureYoutubeRefererRule();

function randomSeed() {
  return ((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0 || 1;
}

function badgeStateSig(state) {
  const pls = state?.playlists || [];
  let sig = `${pls.length}:`;
  for (const p of pls) {
    sig += `${p.id}|${p.source || ''}|${p.sourceUrl || ''}|${p.items?.length || 0};`;
  }
  return sig;
}

async function persist(state) {
  if (!state) return;
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
  cachedState = state;
  const sig = badgeStateSig(state);
  if (sig !== lastBadgeSig) {
    lastBadgeSig = sig;
    scheduleBadgeRefresh(120);
  }
}

function scheduleBadgeRefresh(delay = 120) {
  if (badgeTimer) clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    badgeTimer = null;
    refreshBadgeStatus();
  }, delay);
}

// Kept as a named helper so startup paths can request a status refresh.
function updateBadge(state) {
  if (state) {
    cachedState = state;
    const sig = badgeStateSig(state);
    if (sig !== lastBadgeSig) {
      lastBadgeSig = sig;
      badgeKey = '';
    }
  }
  scheduleBadgeRefresh(120);
}

function normBadgeSource(value) {
  return String(value || '').trim().toLowerCase();
}

function itemMatchesState(a, b) {
  if (!a || !b) return false;
  const srcA = normBadgeSource(a.source);
  const srcB = normBadgeSource(b.source);
  if (srcA && srcB && srcA !== srcB) return false;
  const sidA = String(a.sourceId || '').trim().toLowerCase();
  const sidB = String(b.sourceId || '').trim().toLowerCase();
  if (sidA && sidB) return sidA === sidB;
  const urlA = String(a.url || '').trim().toLowerCase();
  const urlB = String(b.url || '').trim().toLowerCase();
  return Boolean(urlA && urlB && urlA === urlB);
}

function isItemInState(state, item) {
  if (!state || !item) return false;
  return (state.playlists || []).some((pl) => (pl.items || []).some((it) => itemMatchesState(it, item)));
}

function playlistUrlMatchesState(a, b) {
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const la = ua.searchParams.get('list');
    const lb = ub.searchParams.get('list');
    if (la && lb && la.toLowerCase() === lb.toLowerCase()) return true;
    const normHost = (u) => u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    if (normHost(ua) !== normHost(ub)) return false;
    const pa = ua.pathname.replace(/\/+$/, '').toLowerCase();
    const pb = ub.pathname.replace(/\/+$/, '').toLowerCase();
    if (!pa || pa !== pb) return false;
    if (normHost(ua) === 'youtube.com') {
      return (ua.searchParams.get('v') || '') === (ub.searchParams.get('v') || '');
    }
    return true;
  } catch {
    return String(a) === String(b);
  }
}

function isPlaylistInState(state, pagePlaylist, tabUrl) {
  if (!state || !pagePlaylist) return false;
  const source = normBadgeSource(pagePlaylist.source);
  const listId = normBadgeSource(pagePlaylist.listId);
  return (state.playlists || []).some((pl) => {
    const plSource = normBadgeSource(pl.source);
    if (source && plSource && source !== plSource) return false;
    const sourceUrl = pl.sourceUrl;
    if (!sourceUrl) return false;
    if (listId) {
      try {
        const u = new URL(sourceUrl, tabUrl || undefined);
        const savedList = normBadgeSource(u.searchParams.get('list'));
        if (savedList && savedList === listId) return true;
      } catch {
        // fall through to URL comparison
      }
    }
    return playlistUrlMatchesState(sourceUrl, tabUrl || '');
  });
}

async function setActionStatus(text, color, title) {
  try {
    await chrome.action.setBadgeText({ text: text || '' });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setTitle({ title });
  } catch {
    // Badge updates are best effort.
  }
}

async function refreshBadgeStatus() {
  const seq = ++badgeSeq;
  try {
    if (!cachedState) {
      let remoteState = null;
      try {
        const cfg = await ensureServerConfig();
        if (cfg.enabled) {
          const snap = await remoteCoreCall(cfg, 'snapshot', {});
          remoteState = snap?.state || null;
        }
      } catch {
        remoteState = null;
      }
      if (remoteState) {
        cachedState = remoteState;
      } else {
        const stored = await chrome.storage.local.get(STORAGE_KEY);
        cachedState = stored?.[STORAGE_KEY] || null;
      }
      if (cachedState) lastBadgeSig = badgeStateSig(cachedState);
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const sig = badgeStateSig(cachedState);
    const key = `${tab?.id || ''}|${tab?.url || ''}|${sig}`;
    if (key === badgeKey) return;
    badgeKey = key;
    if (!tab || tab.id == null || !/^https?:/i.test(tab.url || '') || !cachedState) {
      await setActionStatus('', null, 'Veena — add to playlist');
      return;
    }
    let res = null;
    try {
      res = await chrome.tabs.sendMessage(tab.id, { type: 'veena:getPageMedia' });
    } catch {
      res = null;
    }
    if (seq !== badgeSeq) return;
    if (!res || res.ok === false) {
      await setActionStatus('', null, 'Veena — add to playlist');
      return;
    }
    const items = Array.isArray(res.items) ? res.items.filter(Boolean) : [];
    const item = items[0] || null;
    const pagePlaylist = res.pagePlaylist || null;
    let added = null;
    if (item) added = isItemInState(cachedState, item);
    else if (pagePlaylist) added = isPlaylistInState(cachedState, pagePlaylist, tab.url || '');
    if (added === true) {
      await setActionStatus('✓', '#22c55e', 'Veena — already added to Veena');
    } else if (added === false) {
      await setActionStatus('+', '#ff3d8b', 'Veena — not added to Veena');
    } else {
      await setActionStatus('', null, 'Veena — add to playlist');
    }
  } catch {
    // Badge updates are best effort.
  }
}

function broadcastState(state, reason) {
  chrome.runtime
    .sendMessage({ type: 'state:changed', state, reason })
    .catch(() => {});
}

// ---------------------------------------------------------------------------
// Optional server connection. By default Veena runs fully locally in the
// extension. A server only shares the library between devices.
// ---------------------------------------------------------------------------

function normalizeServerUrl(value) {
  let url = String(value || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(url);
    url = `${local ? 'http' : 'https'}://${url}`;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
  } catch {
    return '';
  }
  return url.replace(/\/+$/, '');
}

function normalizeServerConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const url = normalizeServerUrl(cfg.url);
  const servers = Array.isArray(cfg.servers) ? cfg.servers.map(normalizeServerUrl).filter(Boolean) : [];
  const token = typeof cfg.token === 'string' ? cfg.token : '';
  return { enabled: Boolean(cfg.enabled && url), url, servers: [...new Set(servers)].slice(0, 8), token };
}

async function ensureServerConfig() {
  if (!serverConfigCache) {
    const stored = await chrome.storage.local.get(SERVER_KEY);
    serverConfigCache = normalizeServerConfig(stored?.[SERVER_KEY]);
  }
  if (serverConfigCache.enabled && !remoteStreamRunning) {
    startRemoteEvents(serverConfigCache);
  }
  return serverConfigCache;
}

async function remoteFetch(cfg, pathname, options = {}) {
  const method = options.method || 'GET';
  const hasBody = options.body !== undefined;
  const headers = { Accept: 'application/json' };
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  let res;
  try {
    res = await fetch(`${cfg.url}${pathname}`, {
      method,
      headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(options.timeout || 30000),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new Error(
      timedOut
        ? `The Veena server at ${cfg.url} did not answer in time.`
        : `Could not reach the Veena server at ${cfg.url}. Check the address and that the server is running.`
    );
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || (payload && typeof payload.error === 'string')) {
    const err = new Error(payload?.error || `The Veena server returned ${res.status}.`);
    err.status = res.status;
    if (payload?.code) err.code = payload.code;
    throw err;
  }
  return payload;
}

async function remoteCoreCall(cfg, op, data = {}) {
  return remoteFetch(cfg, '/api/core', { method: 'POST', body: { op, data: { ...data, now: Date.now() } } });
}

async function testServer(rawUrl) {
  const url = normalizeServerUrl(rawUrl);
  if (!url) throw new Error('Enter a valid server URL, for example https://veena.example.ts.net.');
  let res;
  try {
    res = await fetch(`${url}/api/health`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new Error(
      timedOut
        ? `The Veena server at ${url} did not answer in time.`
        : `Could not reach the Veena server at ${url}. Check the address and that the server is running.`
    );
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.ok || payload?.app !== 'veena') {
    throw new Error('That address does not answer as a Veena server.');
  }
  return { ok: true, url };
}

function startRemoteEvents(cfg) {
  const generation = ++remoteStreamGeneration;
  remoteStreamRunning = true;
  const connect = async () => {
    if (generation !== remoteStreamGeneration || !serverConfigCache?.enabled) return;
    const controller = new AbortController();
    remoteStreamAbort = controller;
    try {
      const headers = { Accept: 'text/event-stream' };
      if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
      const res = await fetch(`${cfg.url}/api/events`, {
        headers,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let eventName = '';
      let dataLines = [];
      const flush = () => {
        if (!dataLines.length) {
          eventName = '';
          return;
        }
        const name = eventName;
        const data = dataLines.join('\n');
        eventName = '';
        dataLines = [];
        if (name !== 'state') return;
        try {
          const msg = JSON.parse(data);
          if (msg?.state) {
            cachedState = msg.state;
            updateBadge(msg.state);
            broadcastState(msg.state, 'server');
          }
        } catch {
          // Ignore malformed events.
        }
      };
      const handleLine = (line) => {
        if (line === '') {
          flush();
          return;
        }
        if (line.startsWith(':')) return;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
          return;
        }
        if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (generation !== remoteStreamGeneration) return;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          let line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          handleLine(line);
        }
      }
    } catch {
      if (generation !== remoteStreamGeneration) return;
    }
    if (generation !== remoteStreamGeneration) return;
    remoteStreamAbort = null;
    remoteStreamRetry = setTimeout(() => {
      remoteStreamRetry = null;
      connect();
    }, 4000);
  };
  connect();
}

function stopRemoteEvents() {
  remoteStreamGeneration += 1;
  remoteStreamRunning = false;
  if (remoteStreamAbort) {
    try {
      remoteStreamAbort.abort();
    } catch {
      // ignore
    }
    remoteStreamAbort = null;
  }
  if (remoteStreamRetry) {
    clearTimeout(remoteStreamRetry);
    remoteStreamRetry = null;
  }
}

async function applyServerConfig(next, options = {}) {
  stopRemoteEvents();
  serverConfigCache = normalizeServerConfig(next);
  if (serverConfigCache.enabled) {
    startRemoteEvents(serverConfigCache);
    try {
      const snap = await remoteCoreCall(serverConfigCache, 'snapshot', {});
      if (snap?.state) {
        cachedState = snap.state;
        lastBadgeSig = badgeStateSig(snap.state);
        broadcastState(snap.state, 'server:connect');
        updateBadge(snap.state);
      }
    } catch (err) {
      console.warn('Veena: could not read the server library', err);
    }
  } else if (options.broadcastLocal !== false) {
    try {
      const core = await getCore();
      const snap = core.call('snapshot', {});
      if (snap?.state) {
        cachedState = snap.state;
        lastBadgeSig = badgeStateSig(snap.state);
        broadcastState(snap.state, 'server:local');
        updateBadge(snap.state);
      }
    } catch {
      // Local core is still starting.
    }
  }
}

async function setServerConfig({ enabled, url } = {}) {
  const current = await ensureServerConfig();
  const cleanUrl = normalizeServerUrl(url) || current.url || '';
  const servers = [...new Set([cleanUrl, ...(current.servers || [])].filter(Boolean))].slice(0, 8);
  const token = cleanUrl && cleanUrl === current.url ? current.token || '' : '';
  const next = { enabled: Boolean(enabled && cleanUrl), url: cleanUrl, servers, token };
  if (enabled) {
    if (!cleanUrl) throw new Error('Enter the server URL, for example https://veena.example.ts.net.');
    await testServer(cleanUrl);
  }
  serverConfigCache = next;
  await chrome.storage.local.set({ [SERVER_KEY]: next });
  await applyServerConfig(next);
  return next;
}

async function saveServerConfigCache(next) {
  serverConfigCache = normalizeServerConfig(next);
  await chrome.storage.local.set({ [SERVER_KEY]: serverConfigCache });
  return serverConfigCache;
}

async function handleServerAuth(msg) {
  const cfg = await ensureServerConfig();
  const action = String(msg.action || '');
  if (action === 'me') {
    if (!cfg.url) return { authenticated: false, user: null, authRequired: false };
    return remoteFetch(cfg, '/api/auth/me', { method: 'GET' });
  }
  if (!cfg.url) throw new Error('Connect to a Veena server first.');
  if (action === 'login') {
    const res = await remoteFetch({ ...cfg, token: '' }, '/api/auth/login', {
      method: 'POST',
      body: { username: msg.username, password: msg.password },
    });
    if (res?.token) {
      const next = await saveServerConfigCache({ ...cfg, token: res.token });
      await applyServerConfig(next);
    }
    return res;
  }
  if (action === 'logout') {
    if (cfg.token) {
      try {
        await remoteFetch(cfg, '/api/auth/logout', { method: 'POST', body: {} });
      } catch {
        // Signing out locally is enough.
      }
    }
    const next = await saveServerConfigCache({ ...cfg, token: '' });
    stopRemoteEvents();
    if (!next.enabled) return { ok: true };
    return { ok: true };
  }
  if (action === 'changePassword') {
    const res = await remoteFetch(cfg, '/api/auth/password', {
      method: 'POST',
      body: { currentPassword: msg.currentPassword, newPassword: msg.newPassword },
    });
    if (res?.token) {
      const next = await saveServerConfigCache({ ...cfg, token: res.token });
      stopRemoteEvents();
      startRemoteEvents(next);
    }
    return res;
  }
  if (action === 'users:list') {
    return remoteFetch(cfg, '/api/auth/users', { method: 'GET' });
  }
  if (action === 'users:add') {
    return remoteFetch(cfg, '/api/auth/users', {
      method: 'POST',
      body: { username: msg.username, password: msg.password },
    });
  }
  if (action === 'users:remove') {
    return remoteFetch(cfg, `/api/auth/users/${encodeURIComponent(String(msg.username || ''))}`, {
      method: 'DELETE',
    });
  }
  throw new Error('Unknown user action.');
}

async function runRemoteCoreOp(cfg, op, data = {}) {
  const result = await remoteCoreCall(cfg, op, data);
  if (!READ_ONLY_OPS.has(op) && !SILENT_OPS.has(op) && result?.state) {
    cachedState = result.state;
    updateBadge(result.state);
    broadcastState(result.state, op);
  }
  return result;
}

async function getCore() {
  if (!corePromise) {
    corePromise = (async () => {
      const bytes = await (await fetch(chrome.runtime.getURL('core.wasm'))).arrayBuffer();
      const core = await createCore(bytes);
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      const saved = stored[STORAGE_KEY] ?? null;
      const init = core.call('init', { state: saved, seed: randomSeed(), now: Date.now() });
      let state = init.state;
      if (!saved) {
        // First run: give the user a playlist to target right away.
        const created = core.call('playlist:create', { name: 'Favorites', now: Date.now() });
        state = created.state;
        await persist(state);
      } else {
        updateBadge(state);
      }
      return core;
    })().catch((err) => {
      corePromise = null;
      throw err;
    });
  }
  return corePromise;
}

/** Serialize core mutations so persist + broadcast always match the core state. */
function enqueue(task) {
  const run = coreChain.then(task, task);
  coreChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function runCoreOp(op, data = {}) {
  const serverCfg = await ensureServerConfig();
  if (serverCfg.enabled) return runRemoteCoreOp(serverCfg, op, data);
  const core = await getCore();
  const result = core.call(op, { ...data, now: Date.now() });
  if (!READ_ONLY_OPS.has(op)) {
    if (SILENT_OPS.has(op)) {
      const snap = core.call('snapshot', {});
      if (snap?.state) await persist(snap.state);
    } else if (result?.state) {
      await persist(result.state);
      broadcastState(result.state, op);
    }
  }
  return result;
}

async function resolveTabId(tabId) {
  if (Number.isInteger(tabId)) return tabId;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? null;
}

async function collectTab(tabId) {
  const id = await resolveTabId(tabId);
  if (id == null) {
    return { ok: false, items: [], pagePlaylist: null, unavailable: true };
  }
  try {
    const res = await chrome.tabs.sendMessage(id, { type: 'veena:getPageMedia' });
    return res || { ok: false, items: [], pagePlaylist: null, unavailable: true };
  } catch {
    return {
      ok: false,
      items: [],
      pagePlaylist: null,
      unavailable: true,
      error: 'Media detection is not available on this page.',
    };
  }
}

async function importPagePlaylist(msg) {
  const id = await resolveTabId(msg.tabId);
  if (id == null) throw new Error('No active tab found.');
  let payload;
  try {
    payload = await chrome.tabs.sendMessage(id, { type: 'veena:getPlaylistPayload' });
  } catch {
    throw new Error('Could not reach the page. Reload it and try again.');
  }
  if (!payload) throw new Error('Could not read the playlist from this page.');
  if (payload.error) throw new Error(payload.error);

  const common = {
    targetPlaylistId: msg.targetPlaylistId || undefined,
    name: msg.name || undefined,
    url: payload.url || undefined,
    title: payload.title || undefined,
  };

  if (payload.kind === 'youtube') {
    return enqueue(() =>
      runCoreOp('import:youtube', {
        ...common,
        raw: payload.raw ?? null,
        expectedListId: payload.expectedListId || undefined,
        domTracks: payload.domTracks || undefined,
      })
    );
  }
  if (payload.kind === 'soundcloud') {
    return enqueue(() =>
      runCoreOp('import:soundcloud', {
        ...common,
        raw: payload.raw ?? null,
      })
    );
  }
  if (payload.kind === 'spotify') {
    return enqueue(() =>
      runCoreOp('import:spotify', {
        ...common,
        tracks: payload.tracks || [],
      })
    );
  }
  throw new Error('This page has no importable playlist.');
}

async function openExtensionPage(page) {
  const pageUrl = chrome.runtime.getURL(page);
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((t) => t.url && t.url.startsWith(pageUrl));
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    try {
      await chrome.windows.update(existing.windowId, { focused: true });
    } catch {
      // ignore
    }
    return { tabId: existing.id, existed: true };
  }
  const tab = await chrome.tabs.create({ url: pageUrl });
  return { tabId: tab.id, existed: false };
}

async function openPlayer() {
  return openExtensionPage(PLAYER_PAGE);
}

async function openRecap() {
  return openExtensionPage('recap.html');
}

async function fetchSoundCloudTracks(ids, clientId) {
  const cleanIds = (Array.isArray(ids) ? ids : [])
    .map((id) => String(id))
    .filter((id) => id && id !== 'undefined');
  if (!cleanIds.length || !clientId) return { ok: true, tracks: {} };
  const tracks = {};
  const chunkSize = 20;
  for (let i = 0; i < cleanIds.length; i += chunkSize) {
    const idChunk = cleanIds.slice(i, i + chunkSize);
    const url = `https://api-v2.soundcloud.com/tracks?ids=${idChunk
      .map(encodeURIComponent)
      .join(',')}&client_id=${encodeURIComponent(clientId)}`;
    try {
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) continue;
      const list = await res.json();
      if (Array.isArray(list)) {
        for (const t of list) {
          if (t && t.id != null) tracks[String(t.id)] = t;
        }
      }
    } catch {
      // try the next chunk
    }
  }
  return { ok: true, tracks };
}

// ---------------------------------------------------------------------------
// External search: Spotify, YouTube Music and SoundCloud
// ---------------------------------------------------------------------------

// The Spotify web player signs its anonymous token request with a rotating TOTP.
// Spotify changes this secret and version when the web player is updated.
const SPOTIFY_TOTP = { version: 61, secret: ',7/*F("rLJ2oxaKL^f+E1xvP@N' };
const SPOTIFY_SEARCH_HASH = 'dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc';
const YTM_API_KEY = 'AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30';
const YTM_CLIENT_VERSION = '1.20261213.16.00';
const YTM_SONGS_FILTER = 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV';
const SEARCH_LIMIT = 12;

let spotifyTokenCache = { token: '', expiresAt: 0, promise: null };
let soundcloudClientCache = { id: '', at: 0 };

function spotifyTotpKey(secret) {
  const joined = [...secret].map((ch, i) => ch.charCodeAt(0) ^ ((i % 33) + 9)).join('');
  return new TextEncoder().encode(joined);
}

async function makeSpotifyTotp() {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey(
    'raw',
    spotifyTotpKey(SPOTIFY_TOTP.secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
  const offset = sig[sig.length - 1] & 0x0f;
  const code =
    ((sig[offset] & 0x7f) << 24 | sig[offset + 1] << 16 | sig[offset + 2] << 8 | sig[offset + 3]) % 1000000;
  return String(code).padStart(6, '0');
}

async function getSpotifyToken(force = false) {
  if (!force && spotifyTokenCache.token && Date.now() < spotifyTokenCache.expiresAt - 60000) {
    return spotifyTokenCache.token;
  }
  if (spotifyTokenCache.promise && !force) return spotifyTokenCache.promise;
  const promise = (async () => {
    const code = await makeSpotifyTotp();
    const url = `https://open.spotify.com/api/token?reason=init&productType=web-player&totp=${code}&totpServer=${code}&totpVer=${SPOTIFY_TOTP.version}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
    if (!res.ok) throw new Error(`Spotify sign-in failed (${res.status}).`);
    const data = await res.json();
    if (!data || !data.accessToken) throw new Error('Spotify did not return a search token.');
    spotifyTokenCache.token = data.accessToken;
    spotifyTokenCache.expiresAt =
      Number(data.accessTokenExpirationTimestampMs) || Date.now() + 30 * 60 * 1000;
    return data.accessToken;
  })();
  spotifyTokenCache.promise = promise;
  try {
    return await promise;
  } finally {
    if (spotifyTokenCache.promise === promise) spotifyTokenCache.promise = null;
  }
}

async function searchSpotify(query, opts = {}) {
  const core = await getCore();
  const page = Math.max(0, Number(opts.page) || 0);
  const offset = page * SEARCH_LIMIT;
  const body = JSON.stringify({
    variables: {
      searchTerm: query,
      offset,
      limit: SEARCH_LIMIT,
      numberOfTopResults: page === 0 ? 5 : 0,
      includeAudiobooks: false,
      includeArtistHasConcertsField: false,
      includePreReleases: false,
      includeAlbumPreReleases: false,
      includeAuthors: false,
      includeEpisodeContentRatingsV2: true,
      isPrefix: null,
      sectionFilters: ['GENERIC'],
    },
    operationName: 'searchDesktop',
    extensions: { persistedQuery: { version: 1, sha256Hash: SPOTIFY_SEARCH_HASH } },
  });
  const run = (token) =>
    fetch('https://api-partner.spotify.com/pathfinder/v2/query', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'omit',
      body,
    });
  let token = await getSpotifyToken();
  let res = await run(token);
  if (res.status === 401 || res.status === 400) {
    token = await getSpotifyToken(true);
    res = await run(token);
  }
  if (!res.ok) throw new Error(`Spotify search failed (${res.status}).`);
  const data = await res.json();
  const parsed = core.call('search:spotify', { data });
  const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
  return { items, hasMore: items.length >= SEARCH_LIMIT, cursor: '' };
}

function findYtmContinuation(value) {
  if (!value || typeof value !== 'object') return '';
  if (value.nextContinuationData && value.nextContinuationData.continuation) {
    return String(value.nextContinuationData.continuation);
  }
  if (value.continuationCommand && value.continuationCommand.token) {
    return String(value.continuationCommand.token);
  }
  for (const key of Object.keys(value)) {
    const found = findYtmContinuation(value[key]);
    if (found) return found;
  }
  return '';
}

async function searchYouTubeMusic(query, opts = {}) {
  const url = `https://music.youtube.com/youtubei/v1/search?key=${YTM_API_KEY}&prettyPrint=false`;
  const cursor = String(opts.cursor || '');
  const context = {
    client: {
      clientName: 'WEB_REMIX',
      clientVersion: YTM_CLIENT_VERSION,
      hl: 'en',
      gl: 'US',
    },
  };
  const payload = cursor ? { context, continuation: cursor } : { context, query, params: YTM_SONGS_FILTER };
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://music.youtube.com',
      Referer: 'https://music.youtube.com/',
    },
    credentials: 'omit',
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`YouTube Music search failed (${res.status}).`);
  const data = await res.json();
  const core = await getCore();
  const parsed = core.call('search:ytm', { raw: data });
  const items = (parsed.items || []).slice(0, 20);
  const next = findYtmContinuation(data);
  return { items, hasMore: Boolean(next) && items.length > 0, cursor: next };
}

async function getSoundCloudClientId(force = false) {
  if (!force && soundcloudClientCache.id && Date.now() - soundcloudClientCache.at < 10 * 60 * 1000) {
    return soundcloudClientCache.id;
  }
  const res = await fetch(`https://soundcloud.com/search?q=${encodeURIComponent('music')}`, {
    headers: { Accept: 'text/html,application/xhtml+xml' },
    credentials: 'omit',
  });
  if (!res.ok) throw new Error(`SoundCloud returned ${res.status}.`);
  const html = await res.text();
  const m = html.match(/window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);?\s*<\/script>/);
  if (!m) throw new Error('Could not read SoundCloud search setup.');
  let hydration;
  try {
    hydration = JSON.parse(m[1]);
  } catch {
    throw new Error('Could not read SoundCloud search setup.');
  }
  const client = Array.isArray(hydration)
    ? hydration.find((h) => h && h.hydratable === 'apiClient')
    : null;
  const id = client && client.data && client.data.id;
  if (!id) throw new Error('Could not read the SoundCloud client id.');
  soundcloudClientCache = { id: String(id), at: Date.now() };
  return soundcloudClientCache.id;
}

function withSoundCloudClientId(rawUrl, clientId) {
  const url = new URL(rawUrl);
  url.searchParams.set('client_id', clientId);
  return url.toString();
}

async function searchSoundCloud(query, opts = {}) {
  const core = await getCore();
  const page = Math.max(0, Number(opts.page) || 0);
  const cursor = String(opts.cursor || '');
  const buildBase = () => {
    if (cursor && cursor.startsWith('https://api-v2.soundcloud.com/')) return cursor;
    return `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}&offset=${page * SEARCH_LIMIT}&linked_partitioning=1`;
  };
  const run = async (clientId) => {
    const url = withSoundCloudClientId(buildBase(), clientId);
    return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
  };
  let clientId = await getSoundCloudClientId();
  let res = await run(clientId);
  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(true);
    res = await run(clientId);
  }
  if (!res.ok) throw new Error(`SoundCloud search failed (${res.status}).`);
  const data = await res.json();
  const parsed = core.call('search:soundcloud', { data });
  const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
  const next = typeof data.next_href === 'string' ? data.next_href : '';
  return { items, hasMore: Boolean(next) && items.length > 0, cursor: next };
}

async function searchDeezer(query, opts = {}) {
  const core = await getCore();
  const page = Math.max(0, Number(opts.page) || 0);
  const offset = page * SEARCH_LIMIT;
  const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}&index=${offset}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
  if (!res.ok) throw new Error(`Deezer search failed (${res.status}).`);
  const data = await res.json();
  if (data && data.error) {
    throw new Error(`Deezer search failed: ${(data.error && data.error.message) || 'service error'}.`);
  }
  const parsed = core.call('search:deezer', { data });
  const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
  const raw = Array.isArray(data && data.data) ? data.data.length : 0;
  const total = Number(data && data.total);
  const hasMore = raw >= SEARCH_LIMIT && (!Number.isFinite(total) || offset + raw < total);
  return { items, hasMore, cursor: '' };
}

async function searchMediathek(source, query, opts = {}) {
  const core = await getCore();
  const page = Math.max(0, Number(opts.page) || 0);
  const offset = page * SEARCH_LIMIT;
  const channel = source === 'zdf' ? 'zdf' : 'ard';
  const label = channel === 'zdf' ? 'ZDF' : 'ARD';
  const body = JSON.stringify({
    queries: [
      { fields: ['title', 'topic', 'description'], query },
      { fields: ['channel'], query: channel },
    ],
    sortBy: 'timestamp',
    sortOrder: 'desc',
    future: false,
    offset,
    size: SEARCH_LIMIT,
  });
  const res = await fetch('https://mediathekviewweb.de/api/query', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
    credentials: 'omit',
    body,
  });
  if (!res.ok) throw new Error(`${label} Mediathek search failed (${res.status}).`);
  const data = await res.json();
  const parsed = core.call('search:mediathek', { data, source: channel });
  const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
  const raw = Array.isArray(data && data.result && data.result.results) ? data.result.results.length : 0;
  const total = Number(data && data.result && data.result.queryInfo && data.result.queryInfo.totalResults);
  const hasMore = raw >= SEARCH_LIMIT && (!Number.isFinite(total) || offset + raw < total);
  return { items, hasMore, cursor: '' };
}

function mediathekKey(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function mediathekUrlScore(pageUrl, itemUrl) {
  const norm = (raw) => {
    try {
      const u = new URL(raw);
      return `${u.hostname.replace(/^www\./, '')}${u.pathname}`.replace(/\/+$/, '').toLowerCase();
    } catch {
      return String(raw || '').trim().toLowerCase();
    }
  };
  const a = norm(pageUrl);
  const b = norm(itemUrl);
  if (!a || !b) return 0;
  if (a === b) return 100;
  const seg = (v) => (v.split('/').filter(Boolean).pop() || '').replace(/\.html?$/, '');
  const sa = seg(a);
  const sb = seg(b);
  if (sa && sa === sb) return 85;
  if (a.endsWith(b) || b.endsWith(a)) return 70;
  const ta = mediathekKey(decodeURIComponent(a.split('/').pop() || ''));
  const tb = mediathekKey(decodeURIComponent(b.split('/').pop() || ''));
  if (ta && tb && (ta.includes(tb) || tb.includes(ta))) return 55;
  return 0;
}

function mediathekTitleScore(title, itemTitle) {
  const a = mediathekKey(title);
  const b = mediathekKey(itemTitle);
  if (!a || !b) return 0;
  if (a === b) return 60;
  if (a.includes(b) || b.includes(a)) return 40;
  const aw = new Set(a.split(' ').filter((w) => w.length > 2));
  const bw = b.split(' ').filter((w) => w.length > 2);
  if (!aw.size || !bw.length) return 0;
  const overlap = bw.filter((w) => aw.has(w)).length / bw.length;
  return overlap >= 0.7 ? Math.round(overlap * 30) : 0;
}

async function queryMediathekView(source, queryText, size = 30) {
  const channel = source === 'zdf' ? 'zdf' : 'ard';
  const queries = [];
  if (queryText) queries.push({ fields: ['title', 'topic', 'description'], query: queryText });
  queries.push({ fields: ['channel'], query: channel });
  const res = await fetch('https://mediathekviewweb.de/api/query', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
    credentials: 'omit',
    body: JSON.stringify({ queries, sortBy: 'timestamp', sortOrder: 'desc', future: false, offset: 0, size }),
  });
  if (!res.ok) throw new Error(`Mediathek search failed (${res.status}).`);
  return res.json();
}

// Find the public broadcast item (with direct MP4 URL) that belongs to a Mediathek page.
async function resolveMediathekVideo(msg) {
  const source = msg.source === 'zdf' ? 'zdf' : 'ard';
  const pageUrl = String(msg.url || '').trim();
  const title = String(msg.title || '').trim();
  const core = await getCore();
  const queries = [];
  if (title) queries.push(title.slice(0, 100));
  if (title) {
    const trimmed = title.replace(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g, ' ').replace(/\s+/g, ' ').trim();
    const words = trimmed.split(' ').filter(Boolean).slice(0, 6).join(' ');
    if (words && words !== queries[0]) queries.push(words);
  }
  let best = null;
  for (const q of queries) {
    let data;
    try {
      data = await queryMediathekView(source, q);
    } catch {
      continue;
    }
    const parsed = core.call('search:mediathek', { data, source });
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    for (const item of items) {
      if (!item.playUrl) continue;
      const score = mediathekUrlScore(pageUrl, item.url) + mediathekTitleScore(title, item.title);
      if (score >= 45 && (!best || score > best.score)) best = { score, item };
    }
    if (best && best.score >= 80) break;
  }
  return best ? { ok: true, item: best.item } : { ok: false, item: null };
}

async function searchExternal(query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return { results: [] };
  const serverCfg = await ensureServerConfig();
  if (serverCfg.enabled) {
    return remoteFetch(serverCfg, '/api/search', {
      method: 'POST',
      body: { query: q, source: opts.source, pages: opts.pages, cursors: opts.cursors },
    });
  }
  const providers = [
    { source: 'youtube', run: searchYouTubeMusic },
    { source: 'spotify', run: searchSpotify },
    { source: 'soundcloud', run: searchSoundCloud },
    { source: 'deezer', run: searchDeezer },
    { source: 'ard', run: (query, o) => searchMediathek('ard', query, o) },
    { source: 'zdf', run: (query, o) => searchMediathek('zdf', query, o) },
  ];
  const pages = opts.pages && typeof opts.pages === 'object' ? opts.pages : {};
  const cursors = opts.cursors && typeof opts.cursors === 'object' ? opts.cursors : {};
  const selected = providers.filter((p) => !opts.source || p.source === opts.source);
  const settled = await Promise.allSettled(
    selected.map((p) => p.run(q, { page: Math.max(0, Number(pages[p.source]) || 0), cursor: String(cursors[p.source] || '') }))
  );
  return {
    results: settled.map((outcome, i) => {
      const p = selected[i];
      const page = Math.max(0, Number(pages[p.source]) || 0);
      if (outcome.status === 'fulfilled') {
        const value = outcome.value || {};
        return {
          source: p.source,
          items: value.items || [],
          error: null,
          hasMore: Boolean(value.hasMore),
          cursor: value.cursor || '',
          page,
        };
      }
      return {
        source: p.source,
        items: [],
        error: outcome.reason && outcome.reason.message ? outcome.reason.message : 'Search failed.',
        hasMore: false,
        cursor: '',
        page,
      };
    }),
  };
}

async function handleMessage(msg) {
  switch (msg.type) {
    case 'search:external':
      return searchExternal(msg.query, { source: msg.source, pages: msg.pages, cursors: msg.cursors });
    case 'core:call':
      return enqueue(() => runCoreOp(String(msg.op || ''), msg.data || {}));
    case 'tab:collect':
      return collectTab(msg.tabId);
    case 'importPagePlaylist':
      return importPagePlaylist(msg);
    case 'player:open':
      return openPlayer();
    case 'recap:open':
      return openRecap();
    case 'soundcloud:tracks':
      return fetchSoundCloudTracks(msg.ids, msg.clientId);
    case 'mediathek:resolve':
      return resolveMediathekVideo(msg);
    case 'server:get': {
      const cfg = await ensureServerConfig();
      return { enabled: cfg.enabled, url: cfg.url, servers: cfg.servers || [], localAvailable: true, token: cfg.token || '' };
    }
    case 'server:test':
      return testServer(msg.url);
    case 'server:set':
      return setServerConfig({ enabled: msg.enabled, url: msg.url });
    case 'server:auth':
      return handleServerAuth(msg);
    case 'ping':
      return { ok: true };
    default:
      return { error: `Unknown message type: ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;
  handleMessage(msg)
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ error: err?.message || String(err), ...(err?.code ? { code: err.code } : {}) }));
  return true;
});

async function pauseAfterBrowserStart() {
  try {
    const core = await getCore();
    const snap = core.call('snapshot', {});
    if (snap.state?.queue?.isPlaying) {
      const res = core.call('queue:setPlaying', { playing: false, now: Date.now() });
      await persist(res.state);
      broadcastState(res.state, 'startup');
    }
  } catch {
    // ignore
  }
}

chrome.tabs.onActivated.addListener(() => {
  badgeKey = '';
  scheduleBadgeRefresh(80);
});
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.status === 'complete' || changeInfo.url || changeInfo.title) {
    badgeKey = '';
    scheduleBadgeRefresh(180);
  }
});
chrome.tabs.onRemoved.addListener(() => {
  badgeKey = '';
  scheduleBadgeRefresh(100);
});
chrome.windows.onFocusChanged.addListener(() => {
  badgeKey = '';
  scheduleBadgeRefresh(100);
});

chrome.runtime.onStartup.addListener(() => {
  ensureYoutubeRefererRule();
  ensureServerConfig().catch(() => {});
  pauseAfterBrowserStart();
});

ensureServerConfig().catch(() => {});
chrome.runtime.onInstalled.addListener(() => {
  ensureYoutubeRefererRule();
  getCore()
    .then(() => pauseAfterBrowserStart())
    .catch(() => {});
});
