// Veena website adapter. The player and recap pages are shared with the browser
// extension; this module maps their extension messaging calls to the website server.

// Install as a PWA when the website is served over HTTP(S).
if (typeof window !== 'undefined' && 'serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, { once: true });
}

export {
  LOGO_SVG,
  icon,
  esc,
  fmtTime,
  fmtTotal,
  sourceLabel,
  sourceClass,
  debounce,
  DEFAULT_APPEARANCE,
  UI_FONTS,
  normalizeAppearance,
  applyAppearance,
} from '/shared-ui.js';

const AUTH_TOKEN_KEY = 'veena_server_token_v1';

// Kept in localStorage so reloads and native WebViews stay signed in.
export function mediaAuthToken() {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function storeAuthToken(token) {
  const value = String(token || '');
  try {
    if (value) localStorage.setItem(AUTH_TOKEN_KEY, value);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // Storage can be disabled; the session still works for this page.
  }
  try {
    window.VeenaNative?.setAuthToken?.(value);
  } catch {
    // Native bridges are optional.
  }
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  const token = mediaAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function requestJson(url, body, options = {}) {
  const method = options.method || (body === undefined ? 'GET' : 'POST');
  const headers = authHeaders({ Accept: 'application/json' });
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error('The Veena server is not reachable. Check that it is running.');
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || (payload && typeof payload.error === 'string')) {
    const err = new Error((payload && payload.error) || `The Veena server returned ${res.status}.`);
    err.status = res.status;
    if (payload?.code) err.code = payload.code;
    throw err;
  }
  return payload;
}

export async function coreCall(op, data = {}) {
  return requestJson('/api/core', { op, data });
}

// Uploads a local audio or video file to the Veena server that serves this page.
export async function uploadMediaFile(file) {
  let res;
  try {
    res = await fetch(`/api/media?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' }),
      body: file,
    });
  } catch {
    throw new Error('The Veena server is not reachable. Check that it is running.');
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.url) {
    const err = new Error(payload?.error || `Upload failed (${res.status}).`);
    err.status = res.status;
    if (payload?.code) err.code = payload.code;
    throw err;
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Server users and sign-in (website, PWA and native WebViews)
// ---------------------------------------------------------------------------

export async function getAuthState() {
  const res = await requestJson('/api/auth/me', undefined, { method: 'GET' });
  return {
    authenticated: Boolean(res?.authenticated),
    user: res?.user || null,
    authRequired: Boolean(res?.authRequired),
  };
}

export async function loginServer(username, password) {
  const res = await requestJson('/api/auth/login', { username, password });
  if (res?.token) storeAuthToken(res.token);
  return res;
}

export async function logoutServer() {
  try {
    await requestJson('/api/auth/logout', {}, { method: 'POST' });
  } catch {
    // Signing out locally is enough when the server is unreachable.
  }
  storeAuthToken('');
  return { ok: true };
}

export async function changeServerPassword(currentPassword, newPassword) {
  const res = await requestJson('/api/auth/password', { currentPassword, newPassword });
  if (res?.token) storeAuthToken(res.token);
  return res;
}

export async function listServerUsers() {
  const res = await requestJson('/api/auth/users', undefined, { method: 'GET' });
  return Array.isArray(res?.users) ? res.users : [];
}

export async function addServerUser(username, password) {
  return requestJson('/api/auth/users', { username, password });
}

export async function removeServerUser(username) {
  return requestJson(`/api/auth/users/${encodeURIComponent(username)}`, undefined, { method: 'DELETE' });
}

export async function send(msg) {
  if (msg?.type === 'search:external') {
    return requestJson('/api/search', {
      query: msg.query,
      source: msg.source,
      pages: msg.pages,
      cursors: msg.cursors,
    });
  }
  throw new Error(`This action is not available in the Veena website: ${msg?.type || 'unknown'}.`);
}

export function openRecap() {
  const win = window.open('/recap.html', 'veena-recap');
  if (!win) window.location.assign('/recap.html');
}

function parseBridgeJson(value) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' ? value : null;
}

// This page is served by a Veena server. Native apps (desktop, Android, iOS)
// expose a small bridge so the shared Settings dialog can show the same server
// picker everywhere. A plain browser page gets a read-only status.
export async function getServerInfo() {
  const desktop = typeof window !== 'undefined' ? window.VeenaDesktop : null;
  if (desktop?.getServerInfo) {
    try {
      const info = parseBridgeJson(await desktop.getServerInfo());
      if (info) return info;
    } catch {
      // Fall through to the read-only info below.
    }
  }
  const native = typeof window !== 'undefined' ? window.VeenaNative : null;
  if (native?.getServerInfo) {
    try {
      const info = parseBridgeJson(await native.getServerInfo());
      if (info) return info;
    } catch {
      // Fall through to the injected info below.
    }
  }
  const injected = typeof window !== 'undefined' ? window.__VEENA_BRIDGE__?.serverInfo : null;
  if (injected && typeof injected === 'object') return injected;
  return {
    platform: 'website',
    canChange: false,
    localAvailable: true,
    enabled: true,
    url: window.location.origin,
  };
}

export async function testServer(url) {
  const desktop = typeof window !== 'undefined' ? window.VeenaDesktop : null;
  if (desktop?.testServer) {
    const res = parseBridgeJson(await desktop.testServer(String(url || '').trim()));
    if (res?.error) throw new Error(res.error);
    if (res?.ok) return res;
  }
  const native = typeof window !== 'undefined' ? window.VeenaNative : null;
  if (native?.testServer) {
    const res = parseBridgeJson(await native.testServer(String(url || '').trim()));
    if (res?.error) throw new Error(res.error);
    if (res?.ok) return res;
  }
  return { ok: true, url: String(url || window.location.origin).replace(/\/+$/, '') };
}

export async function saveServerConfig(config = {}) {
  const desktop = typeof window !== 'undefined' ? window.VeenaDesktop : null;
  if (desktop?.saveServerConfig) {
    const res = parseBridgeJson(await desktop.saveServerConfig(config));
    if (res?.error) throw new Error(res.error);
    if (res) return res;
  }
  const native = typeof window !== 'undefined' ? window.VeenaNative : null;
  if (native?.saveServerConfig) {
    const res = parseBridgeJson(await native.saveServerConfig(JSON.stringify(config)));
    if (res?.error) throw new Error(res.error);
    if (res) return res;
  }
  throw new Error('Server settings are managed by the app that opened this page.');
}

export function openPlayer() {
  if (window.name === 'veena-recap') {
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.focus();
        window.close();
        return;
      }
    } catch {
      // The opener can be cross-origin or already closed. Fall back to navigation.
    }
  }
  window.location.assign('/');
}

// The server sends `state` events over Server-Sent Events when another tab,
// device or this tab changes the shared library.
export function onStateChanged(callback) {
  if (typeof EventSource === 'undefined') return () => {};
  let source = null;
  let reconnecting = false;

  const connect = () => {
    const token = mediaAuthToken();
    source = new EventSource(token ? `/api/events?token=${encodeURIComponent(token)}` : '/api/events');
    source.addEventListener('state', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg && msg.state) callback(msg.state);
      } catch {
        // Ignore malformed events.
      }
    });
    source.addEventListener('open', () => {
      if (!reconnecting) return;
      reconnecting = false;
      coreCall('snapshot')
        .then((res) => {
          if (res && res.state) callback(res.state);
        })
        .catch(() => {});
    });
    source.addEventListener('error', () => {
      reconnecting = true;
    });
  };

  connect();
  return () => {
    if (source) source.close();
  };
}
