// Shared UI helpers and inline SVG icons for the popup and player pages.
// Firefox and Safari expose the Promise-based browser namespace.
if (globalThis.browser && !globalThis.chrome) globalThis.chrome = globalThis.browser;

export const LOGO_SVG = `<svg viewBox="0 0 128 128" aria-hidden="true">
  <defs>
    <linearGradient id="bp-logo-g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ff9a3d"/><stop offset="0.48" stop-color="#ff3d8b"/><stop offset="1" stop-color="#7b5cff"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="120" height="120" rx="34" fill="url(#bp-logo-g)"/>
  <rect x="25" y="56" width="9" height="16" rx="4.5" fill="#fff" opacity="0.9"/>
  <rect x="38" y="46" width="9" height="36" rx="4.5" fill="#fff" opacity="0.95"/>
  <path d="M56 40 L94 64 L56 88 Z" fill="#fff" stroke="#fff" stroke-width="9" stroke-linejoin="round"/>
</svg>`;

const ICON_PATHS = {
  play: '<path d="M8 5.2v13.6a1 1 0 0 0 1.52.85l11-6.8a1 1 0 0 0 0-1.7l-11-6.8A1 1 0 0 0 8 5.2z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4.5" width="4.2" height="15" rx="1.3" fill="currentColor" stroke="none"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.3" fill="currentColor" stroke="none"/>',
  prev: '<path d="M19 5.6v12.8a1 1 0 0 1-1.56.83L8 13.1V18a1 1 0 0 1-2 0V6a1 1 0 0 1 2 0v4.9l9.44-6.13A1 1 0 0 1 19 5.6z" fill="currentColor" stroke="none"/>',
  next: '<path d="M5 5.6v12.8a1 1 0 0 0 1.56.83L16 13.1V18a1 1 0 0 0 2 0V6a1 1 0 0 0-2 0v4.9L6.56 4.77A1 1 0 0 0 5 5.6z" fill="currentColor" stroke="none"/>',
  shuffle: '<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>',
  repeat: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
  mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  edit: '<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r="1" fill="currentColor" stroke="none"/>',
  queue: '<line x1="3" y1="6" x2="16" y2="6"/><line x1="3" y1="12" x2="12" y2="12"/><line x1="3" y1="18" x2="9" y2="18"/><path d="M17 10v9"/><circle cx="15" cy="19" r="2"/><path d="M17 10l4-1.5V16"/>',
  grip: '<circle cx="9" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.3" fill="currentColor" stroke="none"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
  chevron: '<polyline points="6 9 12 15 18 9"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  warning: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  sparkle: '<path d="M12 3l1.9 5.4L19 10l-5.1 1.6L12 17l-1.9-5.4L5 10l5.1-1.6L12 3z" fill="currentColor" stroke="none"/>',
  rewind: '<path d="M11 19L2 12L11 5Z" fill="currentColor" stroke="none"/><path d="M22 19L13 12L22 5Z" fill="currentColor" stroke="none"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  asterisk: '<line x1="12" y1="4" x2="12" y2="20"/><line x1="5.1" y1="8" x2="18.9" y2="16"/><line x1="18.9" y1="8" x2="5.1" y2="16"/>',
  panelLeft: '<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/><polyline points="16 9 13 12 16 15"/>',
  panelRight: '<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="15" y1="4" x2="15" y2="20"/><polyline points="8 9 11 12 8 15"/>',
  sort: '<line x1="4" y1="6" x2="20" y2="6"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="10" y1="18" x2="14" y2="18"/>',
  fullscreen: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  fullscreenExit: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>',
  undo: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  radio: '<circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><path d="M7.76 16.24a6 6 0 0 1 0-8.48"/><path d="M16.24 7.76a6 6 0 0 1 0 8.48"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><line x1="7" y1="7.5" x2="7.01" y2="7.5"/><line x1="7" y1="16.5" x2="7.01" y2="16.5"/>',
  pip: '<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
};

export const DEFAULT_APPEARANCE = Object.freeze({
  gradientColor1: '#ff9a3d',
  gradientColorMid: '#ff3d8b',
  gradientColor2: '#7b5cff',
  uiSize: 100,
  font: 'geist',
});

export const UI_FONTS = Object.freeze({
  geist: {
    label: 'Geist',
    family: '"Geist", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, "Inter", "Helvetica Neue", Arial, sans-serif',
  },
  'martian-mono': {
    label: 'Martian Mono',
    family: '"Martian Mono", "Geist", "Segoe UI", system-ui, sans-serif',
  },
  roboto: {
    label: 'Roboto',
    family: '"Roboto", "Geist", "Segoe UI", system-ui, sans-serif',
  },
  'host-grotesk': {
    label: 'Host Grotesk',
    family: '"Host Grotesk", "Geist", "Segoe UI", system-ui, sans-serif',
  },
});

function normalizeHexColor(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim().toLowerCase() : fallback;
}

export function normalizeAppearance(settings = {}) {
  const rawSize = Number(settings.uiSize);
  const uiSize = Number.isFinite(rawSize) ? Math.round(Math.min(125, Math.max(85, rawSize)) / 5) * 5 : DEFAULT_APPEARANCE.uiSize;
  const font = Object.prototype.hasOwnProperty.call(UI_FONTS, settings.font) ? settings.font : DEFAULT_APPEARANCE.font;
  return {
    gradientColor1: normalizeHexColor(settings.gradientColor1, DEFAULT_APPEARANCE.gradientColor1),
    gradientColorMid: normalizeHexColor(settings.gradientColorMid, DEFAULT_APPEARANCE.gradientColorMid),
    gradientColor2: normalizeHexColor(settings.gradientColor2, DEFAULT_APPEARANCE.gradientColor2),
    uiSize,
    font,
  };
}

export function applyAppearance(settings = {}) {
  const next = normalizeAppearance(settings);
  const root = document.documentElement;
  root.style.setProperty('--grad-1', next.gradientColor1);
  root.style.setProperty('--grad-mid', next.gradientColorMid);
  root.style.setProperty('--grad-2', next.gradientColor2);
  root.style.setProperty('--ui-scale', String(next.uiSize / 100));
  root.style.setProperty('--font', UI_FONTS[next.font].family);
  root.dataset.font = next.font;
  return next;
}

export function icon(name, cls = '') {
  const body = ICON_PATHS[name] || '';
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtTime(seconds) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtTotal(seconds) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.round((total % 3600) / 60);
  if (h > 0) return m > 0 ? `${h} hr ${m} min` : `${h} hr`;
  return `${m} min`;
}

export function sourceLabel(item) {
  if (!item) return '';
  if (item.source === 'youtube') {
    if (item.kind === 'track' || String(item.url || '').includes('music.youtube.com')) return 'YouTube Music';
    return 'YouTube';
  }
  if (item.source === 'soundcloud') return 'SoundCloud';
  if (item.source === 'spotify') return 'Spotify';
  if (item.source === 'deezer') return 'Deezer';
  if (item.source === 'ard') return 'ARD Mediathek';
  if (item.source === 'zdf') return 'ZDF Mediathek';
  if (item.source === 'direct') return item.kind === 'video' ? 'Video' : 'Audio';
  return 'Media';
}

export function sourceClass(item) {
  if (!item) return 'unknown';
  if (item.source === 'youtube') return 'youtube';
  if (item.source === 'soundcloud') return 'soundcloud';
  if (item.source === 'spotify') return 'spotify';
  if (item.source === 'deezer') return 'deezer';
  if (item.source === 'ard') return 'ard';
  if (item.source === 'zdf') return 'zdf';
  return 'direct';
}

export function send(msg) {
  return chrome.runtime.sendMessage(msg);
}

export function onStateChanged(callback) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'state:changed' && msg.state) callback(msg.state);
  });
}

export async function coreCall(op, data = {}) {
  const res = await chrome.runtime.sendMessage({ type: 'core:call', op, data });
  if (res && res.error) {
    const err = new Error(res.error);
    if (res.code) err.code = res.code;
    throw err;
  }
  return res;
}

export function openPlayer() {
  return chrome.runtime.sendMessage({ type: 'player:open' });
}

export function openRecap() {
  return chrome.runtime.sendMessage({ type: 'recap:open' });
}

// Server settings: Veena works locally without a server. A server is optional
// and lets several devices share one library.
export async function getServerInfo() {
  const res = await chrome.runtime.sendMessage({ type: 'server:get' });
  if (res?.error) throw new Error(res.error);
  return {
    platform: 'extension',
    canChange: true,
    localAvailable: true,
    enabled: Boolean(res?.enabled),
    url: res?.url || '',
    servers: Array.isArray(res?.servers) ? res.servers : [],
    mediaToken: res?.token || '',
  };
}

export function mediaAuthToken() {
  return '';
}

async function serverAuth(action, data = {}) {
  const res = await chrome.runtime.sendMessage({ type: 'server:auth', action, ...data });
  if (res?.error) {
    const err = new Error(res.error);
    if (res.code) err.code = res.code;
    throw err;
  }
  return res;
}

export async function getAuthState() {
  const res = await serverAuth('me');
  return {
    authenticated: Boolean(res?.authenticated),
    user: res?.user || null,
    authRequired: Boolean(res?.authRequired),
  };
}

export async function loginServer(username, password) {
  const res = await serverAuth('login', { username, password });
  return res;
}

export async function logoutServer() {
  return serverAuth('logout');
}

export async function changeServerPassword(currentPassword, newPassword) {
  return serverAuth('changePassword', { currentPassword, newPassword });
}

export async function listServerUsers() {
  const res = await serverAuth('users:list');
  return Array.isArray(res?.users) ? res.users : [];
}

export async function addServerUser(username, password) {
  return serverAuth('users:add', { username, password });
}

export async function removeServerUser(username) {
  return serverAuth('users:remove', { username });
}

export async function testServer(url) {
  const res = await chrome.runtime.sendMessage({ type: 'server:test', url });
  if (res?.error) throw new Error(res.error);
  return res;
}

export async function saveServerConfig(config = {}) {
  const res = await chrome.runtime.sendMessage({
    type: 'server:set',
    enabled: Boolean(config.enabled),
    url: config.url || '',
  });
  if (res?.error) throw new Error(res.error);
  return res;
}

// Uploads a local audio or video file to the connected Veena server.
// In local-only mode there is no server; the player stores the file in IndexedDB.
export async function uploadMediaFile(file) {
  const info = await getServerInfo();
  if (!info?.enabled || !info.url) return null;
  const base = String(info.url).replace(/\/+$/, '');
  const headers = { 'Content-Type': file.type || 'application/octet-stream', Accept: 'application/json' };
  if (info.mediaToken) headers.Authorization = `Bearer ${info.mediaToken}`;
  let res;
  try {
    res = await fetch(`${base}/api/media?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers,
      body: file,
    });
  } catch {
    throw new Error('Could not reach the Veena server. Check the connection and try again.');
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

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
