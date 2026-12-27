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

async function requestJson(url, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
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
    throw new Error((payload && payload.error) || `The Veena server returned ${res.status}.`);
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
      headers: { 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' },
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
    throw new Error(payload?.error || `Upload failed (${res.status}).`);
  }
  return payload;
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
    source = new EventSource('/api/events');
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
