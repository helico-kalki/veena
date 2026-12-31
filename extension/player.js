import {
  LOGO_SVG,
  icon,
  esc,
  fmtTime,
  fmtTotal,
  sourceLabel,
  sourceClass,
  coreCall,
  debounce,
  openRecap,
  send,
  onStateChanged,
  DEFAULT_APPEARANCE,
  UI_FONTS,
  applyAppearance,
  getServerInfo,
  testServer,
  saveServerConfig,
  uploadMediaFile,
  mediaAuthToken,
  getAuthState,
  loginServer,
  logoutServer,
  changeServerPassword,
  listServerUsers,
  addServerUser,
  removeServerUser,
} from './ui-shared.js';

if (globalThis.browser && !globalThis.chrome) globalThis.chrome = globalThis.browser;

const $ = (id) => document.getElementById(id);

const COVER_GRADIENTS = [
  'linear-gradient(135deg,#ff9a3d,#ff3d8b)',
  'linear-gradient(135deg,#7b5cff,#3ab7ff)',
  'linear-gradient(135deg,#ff3d8b,#7b5cff)',
  'linear-gradient(135deg,#22c55e,#3ab7ff)',
  'linear-gradient(135deg,#f59e0b,#ef4444)',
  'linear-gradient(135deg,#a855f7,#ec4899)',
];
const coverStyle = (i) => `background:${COVER_GRADIENTS[i % COVER_GRADIENTS.length]}`;

function priorityValue(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 1;
}

function priorityLabel(value) {
  return String(priorityValue(value));
}

function priorityTagHtml(value) {
  const n = priorityValue(value);
  return n === 1 ? '' : ` <span class="priority-tag" title="Priority factor ${esc(priorityLabel(n))}">*${esc(priorityLabel(n))}</span>`;
}

let state = null;
let searchQuery = '';
let searchResults = null;
let externalSearch = null; // { query, loading, loadingMore, results: [{ source, items, error, hasMore, cursor, page }], error }
let externalFilter = 'youtube';
let dialogSearch = { query: '', seq: 0, loading: false, loadingMore: false, local: [], results: [], error: null };
let dialogSearchTimer = null;
let recommendBusy = false;
let recommendSeedCursor = 0;
let playlistUndo = null; // { playlistId, itemIds, label } — last sort or manual reorder in a playlist
let loadedKey = null;
let currentEngine = null; // 'youtube' | 'soundcloud' | 'direct' | null
let duration = 0;
let position = 0;
let lastRelative = null;
let seeking = false;
let seekPreview = null;
let muted = false;
let volume = 0.8;
let volumeSaveTimer = null;
let toastTimer = null;
let dialogResolver = null;
let drag = null; // { type: 'track' | 'queue', from: number }
let advancing = false;
let endedKey = null;
let videoOverride = null; // { itemId, show } — per-track video/artwork choice
let nearEndCount = 0;
let lastProgressReportAt = 0;
let playRetryTimers = [];

// Playback position saved across page reloads/app restarts. It is resumed once
// for the same item so a reload does not restart the track from zero.
const PLAYBACK_STORE_KEY = 'veena_playback_v1';
const PLAYBACK_RESUME_MAX_AGE = 15 * 60 * 1000;
let resumeCandidate = null;
let pendingResumeSeek = 0;
let lastPlaybackSave = 0;
let endTimer = null;
let endTimerAt = 0;
let endTimerItem = null;

let ytFrame = null;
let ytPlayerState = null; // last YouTube player state: 1 = playing, 3 = buffering, 5 = cued
let ytWidgetSeq = 0;
const ytListenTimers = new Map();
const ytFrameActivity = new WeakMap();
let ytHealthTimer = null;
let ytRebuildKey = '';
let ytRebuildCount = 0;
let ytPip = null; // { win, frame, mainFrame, itemId, relay, onHide } while a YouTube video plays in PiP
let scFrame = null;
let scReady = false;
let scListenersSent = false;
let scPendingSeek = null;
let ytLastProgressAt = 0;
let scLastProgressAt = 0;
let spFrame = null;
let spReady = false;
let spLastProgressAt = 0;
let spPlaybackPaused = null;
let playStallTicks = 0;
let playBlockedHintKey = '';
let playSession = null; // { itemId, playIdPromise, lastPos, listened, lastSent }

// Next-track preload (one item ahead). Frames live in their final hosts so
// adopting them never moves/reloads an iframe.
let preload = { key: null, engine: null, itemId: null, frame: null, audio: null, ready: false };
let preloadTimer = null;

function readStoredPlayback() {
  try {
    const raw = JSON.parse(localStorage.getItem(PLAYBACK_STORE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.itemId !== 'string' || !raw.itemId) return null;
    if (!Number.isFinite(raw.position) || raw.position <= 1) return null;
    if (!Number.isFinite(raw.savedAt) || Date.now() - raw.savedAt > PLAYBACK_RESUME_MAX_AGE) return null;
    return raw;
  } catch {
    return null;
  }
}

function savePlaybackPosition(force = false) {
  if (!loadedKey || !state || advancing || seeking) return;
  if (!Number.isFinite(position) || position <= 1) return;
  if (duration > 0 && position >= duration - 0.5) return;
  const now = Date.now();
  if (!force && now - lastPlaybackSave < 1000) return;
  lastPlaybackSave = now;
  try {
    localStorage.setItem(
      PLAYBACK_STORE_KEY,
      JSON.stringify({ itemId: loadedKey, position, duration, savedAt: now })
    );
  } catch {
    // Storage can be unavailable or full; playback must still work.
  }
}

function clearStoredPlayback() {
  try {
    localStorage.removeItem(PLAYBACK_STORE_KEY);
  } catch {
    // ignore
  }
}

function takePendingResumeSeek() {
  const value = pendingResumeSeek > 0 ? pendingResumeSeek : 0;
  pendingResumeSeek = 0;
  return value;
}

function clearEndTimer() {
  if (endTimer) clearTimeout(endTimer);
  endTimer = null;
  endTimerAt = 0;
  endTimerItem = null;
}

// For iframe engines, position updates arrive over postMessage. When the app is
// in the background those messages (and timers) can stop. A timer set for the
// remaining time of the track still advances the queue even without updates.
function scheduleEndTimer() {
  if (!state?.queue?.isPlaying || !loadedKey || advancing) {
    clearEndTimer();
    return;
  }
  if (currentEngine !== 'youtube' && currentEngine !== 'soundcloud' && currentEngine !== 'spotify') {
    clearEndTimer();
    return;
  }
  if (!(duration > 0) || !(position > 0)) return;
  if (endedKey === loadedKey) return;
  const margin = currentEngine === 'spotify' ? 600 : currentEngine === 'youtube' ? 900 : 800;
  const at = Date.now() + Math.max(0, duration - position) * 1000 + margin;
  if (endTimer && endTimerItem === loadedKey && Math.abs(at - endTimerAt) < 1200) return;
  clearTimeout(endTimer);
  endTimerAt = at;
  endTimerItem = loadedKey;
  const itemId = loadedKey;
  const engine = currentEngine;
  endTimer = setTimeout(() => {
    endTimer = null;
    endTimerAt = 0;
    endTimerItem = null;
    if (!state?.queue?.isPlaying || advancing || !loadedKey) return;
    if (loadedKey !== itemId || currentEngine !== engine || endedKey === itemId) return;
    const cur = getCurrentItem();
    if (!cur || cur.item.id !== itemId) return;
    handleTrackEnded();
  }, Math.max(250, at - Date.now()));
}

let ctxMenu = null; // { items, info }
let layoutDrag = null; // { which, startX, startW, current, handle, app }
let pickerItems = null; // tracks waiting for an "Add to playlist" target
let groupPickerPlaylistId = null;
let groupPickerGroupId = null;
let serverInfo = null;
let serverAuthState = null;
let settingsServerMode = 'local';
let mediaBaseUrl = /^https?:$/.test(location.protocol) ? location.origin : '';

// Picture-in-picture is a per-browser preference. It is on by default.
const PIP_STORE_KEY = 'veena_pip_enabled';
function loadPipEnabled() {
  try {
    return localStorage.getItem(PIP_STORE_KEY) !== '0';
  } catch {
    return true;
  }
}
let pipEnabled = loadPipEnabled();
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  const btn = $('more-install');
  if (btn) btn.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  const btn = $('more-install');
  if (btn) btn.hidden = true;
});
let collapsedGroups = loadCollapsedGroups();
let picturePlaylistId = null;
let pictureDraft = null;
let pictureLoadFailed = false;

const SOURCE_FILTERS = [
  { value: 'youtube', label: 'YouTube Music' },
  { value: 'all', label: 'All sources' },
  { value: 'library', label: 'In library' },
  { value: 'spotify', label: 'Spotify' },
  { value: 'soundcloud', label: 'SoundCloud' },
  { value: 'deezer', label: 'Deezer' },
  { value: 'ard', label: 'ARD Mediathek' },
  { value: 'zdf', label: 'ZDF Mediathek' },
];

function loadCollapsedGroups() {
  try {
    const raw = JSON.parse(localStorage.getItem('veena_collapsed_groups') || '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveCollapsedGroups() {
  try {
    localStorage.setItem('veena_collapsed_groups', JSON.stringify([...collapsedGroups]));
  } catch {
    // ignore storage errors
  }
}

function showToast(text, kind = 'ok') {
  const el = $('player-toast');
  clearTimeout(toastTimer);
  el.className = `player-toast${kind === 'error' ? ' error' : ''}`;
  el.innerHTML = `${icon(kind === 'error' ? 'warning' : 'check')}<span>${esc(text)}</span>`;
  el.hidden = false;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

// ---- Offline copies (direct audio/video links only) ----
const OFFLINE_DB = 'veena_offline_v1';
const OFFLINE_STORE = 'media';
const offlineUrlCache = new Map(); // key -> blob object URL
let offlineDbPromise = null;
// Local-only extension files use this placeholder origin. Their data lives in
// IndexedDB, and the track is marked offline so playback uses the blob URL.
const LOCAL_MEDIA_PREFIX = 'https://local-media.veena/';

function offlineKey(item) {
  return `${item.source}:${item.id}`;
}

function isLocalMediaItem(item) {
  const raw = String(item?.playUrl || item?.url || '');
  return raw.startsWith(LOCAL_MEDIA_PREFIX);
}

// Turn a server media path such as /api/media/<id> into a full URL. Extension
// pages run on chrome-extension://, so they use the connected server URL.
function currentMediaToken() {
  if (serverInfo?.platform === 'extension') return serverInfo?.mediaToken || '';
  try {
    return mediaAuthToken() || '';
  } catch {
    return '';
  }
}

function mediaAbsoluteUrl(value) {
  const raw = String(value || '');
  if (/^https?:\/\//i.test(raw)) return raw;
  if (!raw.startsWith('/api/media/')) return '';
  let base = mediaBaseUrl;
  if (!base && serverInfo?.enabled && serverInfo?.url) base = String(serverInfo.url);
  base = String(base || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return '';
  let full = `${base}${raw}`;
  const token = currentMediaToken();
  if (token) full += `${full.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
  return full;
}

function offlineSourceUrl(item) {
  if (isLocalMediaItem(item)) return '';
  return mediaAbsoluteUrl(item?.playUrl || item?.url || '');
}

function offlineEligible(item) {
  return Boolean(item && item.source === 'direct' && offlineSourceUrl(item));
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Offline storage error.'));
  });
}

function openOfflineDb() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('Offline storage is not available.'));
  if (!offlineDbPromise) {
    offlineDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(OFFLINE_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OFFLINE_STORE)) db.createObjectStore(OFFLINE_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Could not open offline storage.'));
    });
  }
  return offlineDbPromise;
}

async function offlineGet(key) {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(OFFLINE_STORE, 'readonly');
    return await idbRequest(tx.objectStore(OFFLINE_STORE).get(key));
  } catch {
    return null;
  }
}

async function offlinePut(key, record) {
  const db = await openOfflineDb();
  const tx = db.transaction(OFFLINE_STORE, 'readwrite');
  await idbRequest(tx.objectStore(OFFLINE_STORE).put(record, key));
}

async function offlineDelete(key) {
  const cached = offlineUrlCache.get(key);
  if (cached) {
    offlineUrlCache.delete(key);
    try {
      URL.revokeObjectURL(cached);
    } catch {
      // ignore
    }
  }
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(OFFLINE_STORE, 'readwrite');
    await idbRequest(tx.objectStore(OFFLINE_STORE).delete(key));
  } catch {
    // ignore
  }
}

async function offlineObjectUrl(item) {
  const key = offlineKey(item);
  if (offlineUrlCache.has(key)) return offlineUrlCache.get(key);
  const record = await offlineGet(key);
  if (!record || !record.blob) return '';
  const url = URL.createObjectURL(record.blob);
  offlineUrlCache.set(key, url);
  return url;
}

async function offlineClearAll() {
  for (const cached of offlineUrlCache.values()) {
    try {
      URL.revokeObjectURL(cached);
    } catch {
      // ignore
    }
  }
  offlineUrlCache.clear();
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(OFFLINE_STORE, 'readwrite');
    await idbRequest(tx.objectStore(OFFLINE_STORE).clear());
  } catch {
    // ignore
  }
}

async function removeTrackFromPlaylist(playlistId, itemId) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  const item = pl?.items.find((i) => i.id === itemId);
  const res = await doOp('items:remove', { playlistId, itemId });
  if (res && item && item.offline) await offlineDelete(offlineKey(item));
  return res;
}

async function setOfflineCopy(item, offline, playlistId = null) {
  const plId = playlistId || getActivePlaylist()?.id;
  if (!plId || !item) return;
  if (offline && !offlineEligible(item)) {
    showToast('Offline copies are only available for direct audio and video links.', 'error');
    return;
  }
  const key = offlineKey(item);
  if (!offline) {
    const res = await doOp('items:setOffline', { playlistId: plId, itemId: item.id, offline: false });
    if (!res) return;
    await offlineDelete(key);
    showToast('Offline copy removed');
    return;
  }
  showToast('Saving offline copy…');
  try {
    const url = offlineSourceUrl(item);
    const res = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error(`Download failed (${res.status}).`);
    const blob = await res.blob();
    if (!blob.size) throw new Error('The file is empty.');
    await offlinePut(key, { blob, savedAt: Date.now(), url, type: blob.type || '' });
    const op = await doOp('items:setOffline', { playlistId: plId, itemId: item.id, offline: true });
    if (!op) {
      await offlineDelete(key);
      return;
    }
    showToast(`“${item.title}” is available offline`);
  } catch (err) {
    showToast(err?.message || 'Could not save the offline copy.', 'error');
  }
}

function getActivePlaylist() {
  if (!state) return null;
  const found = state.playlists.find((p) => p.id === state.activePlaylistId);
  return found || state.playlists[0] || null;
}

function getCurrentQueueEntry() {
  const q = state?.queue;
  if (!q) return null;
  if (q.currentExtra != null) {
    const entry = q.extra?.[q.currentExtra];
    if (!entry) return null;
    const playlist = state.playlists.find((p) => p.id === entry.playlistId) || null;
    if (entry.item) {
      return {
        item: entry.item,
        playlist: null,
        playlistId: entry.playlistId || null,
        itemId: entry.itemId,
        isExtra: true,
        extraIndex: q.currentExtra,
      };
    }
    const item = playlist?.items.find((i) => i.id === entry.itemId);
    if (!playlist || !item) return null;
    return { item, playlist, playlistId: entry.playlistId, itemId: entry.itemId, isExtra: true, extraIndex: q.currentExtra };
  }
  if (q.current == null || !q.playlistId) return null;
  const playlist = state.playlists.find((p) => p.id === q.playlistId);
  if (!playlist) return null;
  const itemId = q.itemIds?.[q.current];
  const item = playlist.items.find((i) => i.id === itemId);
  if (!item) return null;
  return { item, playlist, playlistId: q.playlistId, itemId, isExtra: false, baseIndex: q.current };
}

function getCurrentItem() {
  const entry = getCurrentQueueEntry();
  return entry ? { item: entry.item, playlist: entry.playlist } : null;
}

// Queue rows: the base playlist order first, then tracks added with "Add to queue".
function getQueueEntries() {
  const q = state?.queue;
  if (!q) return [];
  const rows = [];
  const basePl = q.playlistId ? state.playlists.find((p) => p.id === q.playlistId) : null;
  if (q.playlistId && basePl) {
    (q.itemIds || []).forEach((id, index) => {
      const item = basePl.items.find((i) => i.id === id);
      if (item) rows.push({ item, playlist: basePl, playlistId: basePl.id, itemId: id, kind: 'base', index, rowIndex: index });
    });
  }
  const baseLen = (q.itemIds || []).length;
  (q.extra || []).forEach((entry, extraIndex) => {
    const pl = state.playlists.find((p) => p.id === entry.playlistId) || null;
    const item = pl?.items.find((i) => i.id === entry.itemId) || entry.item || null;
    if (item) {
      rows.push({
        item,
        playlist: pl,
        playlistId: pl?.id || entry.playlistId || null,
        itemId: item.id,
        kind: 'extra',
        extraIndex,
        rowIndex: baseLen + extraIndex,
        recommended: Boolean(entry.recommended),
      });
    }
  });
  return rows;
}

function eqHtml(playing) {
  return `<span class="eq${playing ? '' : ' paused'}"><span></span><span></span><span></span></span>`;
}

// ---------------------------------------------------------------------------
// Static rendering
// ---------------------------------------------------------------------------

function setupStaticIcons() {
  $('brand-logo').innerHTML = LOGO_SVG;
  $('btn-open-settings').innerHTML = `${icon('settings')}<span>Settings</span>`;
  $('btn-hide-sidebar').innerHTML = icon('panelLeft');
  $('btn-hide-queue').innerHTML = icon('panelRight');
  $('btn-show-sidebar').innerHTML = icon('panelLeft');
  $('btn-show-queue').innerHTML = icon('panelRight');
  $('btn-new-group').innerHTML = icon('folder');
  $('btn-new-playlist').innerHTML = icon('plus');
  $('recap-cta-icon').innerHTML = icon('rewind');
  $('search-icon').innerHTML = icon('search');
  $('global-search-icon').innerHTML = icon('search');
  $('radio-btn-icon').innerHTML = icon('radio');
  $('mnav-search-icon').innerHTML = icon('search');
  $('mnav-playlists-icon').innerHTML = icon('list');
  $('mnav-now-icon').innerHTML = icon('music');
  $('mnav-playback-icon').innerHTML = icon('queue');
  $('mnav-more-icon').innerHTML = icon('more');
  $('more-close').innerHTML = icon('x');
  $('more-radio-icon').innerHTML = icon('radio');
  $('more-recap-icon').innerHTML = icon('rewind');
  $('more-export-icon').innerHTML = icon('download');
  $('more-import-icon').innerHTML = icon('upload');
  $('more-add-files-icon').innerHTML = icon('upload');
  $('btn-add-files').innerHTML = `${icon('upload')}<span>Add files</span>`;
  $('btn-pip').innerHTML = icon('pip');
  $('more-install-icon').innerHTML = icon('download');
  $('more-server-icon').innerHTML = icon('server');
  $('more-settings-icon').innerHTML = icon('settings');
  if (window.VeenaNative) {
    if ($('more-install')) $('more-install').hidden = true;
  }
  $('settings-close').innerHTML = icon('x');
  $('settings-head-icon').innerHTML = icon('settings');
  $('settings-font-caret').innerHTML = icon('chevron');
  $('search-dialog-icon').innerHTML = icon('search');
  $('btn-search-dialog-clear').innerHTML = icon('x');
  $('btn-search-dialog-close').innerHTML = icon('x');
  $('btn-undo-sort').innerHTML = icon('undo');
  $('sort-btn-icon').innerHTML = icon('sort');
  $('sort-menu-icon').innerHTML = icon('sort');
  $('sort-caret-icon').innerHTML = icon('chevron');
  updateSourceUi();
  $('queue-empty-icon').innerHTML = icon('queue');
  $('btn-shuffle').innerHTML = icon('shuffle');
  $('btn-prev').innerHTML = icon('prev');
  $('btn-next').innerHTML = icon('next');
  $('btn-toggle').innerHTML = icon('play');
  $('btn-repeat').innerHTML = icon('repeat');
  $('btn-mute').innerHTML = icon('volume');
  $('btn-play-all').innerHTML = icon('play');
  $('btn-shuffle-play').innerHTML = icon('shuffle');
  $('btn-clear-queue').innerHTML = `${icon('trash')}<span>Clear queue</span>`;
  $('btn-preload').innerHTML = icon('bolt');
  $('btn-playlist-picture').innerHTML = icon('image');
  $('btn-export-data').innerHTML = `${icon('download')}<span>Export</span>`;
  $('btn-import-data').innerHTML = `${icon('upload')}<span>Import</span>`;
  $('picture-choose').innerHTML = `${icon('image')}<span>Choose image…</span>`;
  $('picture-remove').innerHTML = `${icon('trash')}<span>Remove picture</span>`;
}

function sideItemHtml(pl, i) {
  const activeId = state.activePlaylistId;
  const cover = pl.thumbnail
    ? `<img src="${esc(pl.thumbnail)}" alt="" draggable="false">`
    : icon('music');
  const plPriority = priorityValue(pl.priorityFactor);
  return `<div class="side-item${pl.id === activeId ? ' active' : ''}" data-id="${esc(pl.id)}" data-index="${i}" data-token="playlist:${esc(pl.id)}" draggable="true" title="Drag to reorder">
    <span class="side-grip" aria-hidden="true">${icon('grip')}</span>
    <button class="side-cover" type="button" data-action="select" style="${coverStyle(i)}" title="${esc(pl.name)}">${cover}</button>
    <button class="side-text" type="button" data-action="select">
      <span class="side-name">${esc(pl.name)}</span>
      <span class="side-count">${pl.items.length} track${pl.items.length === 1 ? '' : 's'}${plPriority !== 1 ? ` · *${esc(priorityLabel(plPriority))}` : ''}</span>
    </button>
    <div class="side-hover">
      <button class="iconbtn" type="button" data-action="rename" title="Rename playlist" aria-label="Rename playlist">${icon('edit')}</button>
      <button class="iconbtn del" type="button" data-action="delete" title="Delete playlist" aria-label="Delete playlist">${icon('trash')}</button>
    </div>
    <button class="iconbtn side-more" type="button" data-action="more" title="More actions" aria-label="More actions">${icon('more')}</button>
  </div>`;
}

function topLevelGroupIds(groups) {
  const ids = new Set(groups.map((g) => g.id));
  return new Set(
    groups
      .filter((g) => !g.parentId || g.parentId === g.id || !ids.has(g.parentId))
      .map((g) => g.id)
  );
}

function groupHasDescendant(groups, groupId, candidateId) {
  let cur = candidateId;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    if (cur === groupId) return true;
    seen.add(cur);
    const g = groups.find((x) => x.id === cur);
    cur = g?.parentId || null;
  }
  return false;
}

function groupOptionList(groups) {
  const ids = new Set(groups.map((g) => g.id));
  const children = new Map();
  for (const g of groups) {
    const key = g.parentId && g.parentId !== g.id && ids.has(g.parentId) ? g.parentId : '';
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(g);
  }
  const out = [];
  const seen = new Set();
  const walk = (parentId, depth) => {
    for (const g of children.get(parentId) || []) {
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      out.push({ group: g, depth });
      walk(g.id, depth + 1);
    }
  };
  walk('', 0);
  for (const g of groups) {
    if (!seen.has(g.id)) out.push({ group: g, depth: 0 });
  }
  return out;
}

function groupHtml(group, byIndex, groupById, playlists, topIds) {
  const groups = [...groupById.values()];
  const childGroups = groups.filter((g) => g.parentId === group.id && g.id !== group.id);
  const members = byIndex.filter(({ pl }) => pl.groupId === group.id);
  const collapsed = collapsedGroups.has(group.id);
  const inner = [
    ...childGroups.map((g) => groupHtml(g, byIndex, groupById, playlists, topIds)),
    ...members.map(({ pl, i }) => sideItemHtml(pl, i)),
  ].join('');
  const nested = !topIds.has(group.id);
  const count = members.length;
  return `<div class="side-group${collapsed ? ' collapsed' : ''}${nested ? ' nested' : ''}" data-group-id="${esc(group.id)}" data-token="group:${esc(group.id)}">
    <div class="side-group-head" data-group-id="${esc(group.id)}" draggable="true" title="Drag to reorder · drop playlists or groups here to move them inside">
      <span class="side-group-grip" aria-hidden="true">${icon('grip')}</span>
      <button class="side-group-toggle" type="button" data-action="group-toggle" aria-expanded="${collapsed ? 'false' : 'true'}" title="${collapsed ? 'Expand group' : 'Collapse group'}" aria-label="${collapsed ? 'Expand group' : 'Collapse group'}">${icon('chevron')}</button>
      <span class="side-group-icon">${icon('folder')}</span>
      <span class="side-group-name">${esc(group.name)}</span>
      <div class="side-hover">
        <button class="iconbtn" type="button" data-action="group-rename" title="Rename group" aria-label="Rename group">${icon('edit')}</button>
        <button class="iconbtn del" type="button" data-action="group-delete" title="Delete group" aria-label="Delete group">${icon('trash')}</button>
      </div>
      <button class="iconbtn side-more" type="button" data-action="group-more" title="More actions" aria-label="More actions">${icon('more')}</button>
    </div>
    <div class="side-group-items">${inner || `<div class="side-group-empty">Drop playlists or groups here</div>`}</div>
  </div>`;
}

function renderSidebar() {
  const list = $('side-playlists');
  const playlists = state.playlists || [];
  const groups = state.playlistGroups || [];
  if (!playlists.length && !groups.length) {
    list.innerHTML = `<div class="rows-empty">No playlists yet.<br>Use + above to create one.</div>`;
  } else {
    const groupIds = new Set(groups.map((g) => g.id));
    const byIndex = playlists.map((pl, i) => ({ pl, i }));
    const grouped = new Set(playlists.filter((pl) => pl.groupId && groupIds.has(pl.groupId)).map((pl) => pl.id));
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const playlistById = new Map(playlists.map((pl, i) => [pl.id, { pl, i }]));
    const topIds = topLevelGroupIds(groups);
    const valid = new Set();
    for (const pl of playlists) if (!grouped.has(pl.id)) valid.add(`playlist:${pl.id}`);
    for (const groupId of topIds) valid.add(`group:${groupId}`);
    const ordered = [];
    const seen = new Set();
    for (const raw of state.settings?.sidebarOrder || []) {
      const token = String(raw || '');
      if (!valid.has(token) || seen.has(token)) continue;
      seen.add(token);
      ordered.push(token);
    }
    for (const pl of playlists) {
      const token = `playlist:${pl.id}`;
      if (grouped.has(pl.id) || seen.has(token)) continue;
      seen.add(token);
      ordered.push(token);
    }
    for (const group of groups) {
      if (!topIds.has(group.id)) continue;
      const token = `group:${group.id}`;
      if (seen.has(token)) continue;
      seen.add(token);
      ordered.push(token);
    }
    const parts = [];
    for (const token of ordered) {
      if (token.startsWith('playlist:')) {
        const entry = playlistById.get(token.slice('playlist:'.length));
        if (entry) parts.push(sideItemHtml(entry.pl, entry.i));
        continue;
      }
      const group = groupById.get(token.slice('group:'.length));
      if (!group) continue;
      parts.push(groupHtml(group, byIndex, groupById, playlists, topIds));
    }
    list.innerHTML = parts.join('');
  }
  updateAutoplayUi();
  const total = playlists.reduce((n, p) => n + p.items.length, 0);
  $('side-stat').textContent = `${playlists.length} playlist${playlists.length === 1 ? '' : 's'} · ${total} track${total === 1 ? '' : 's'}`;
}

function renderHeroInfo() {
  const cur = getCurrentItem();
  const img = $('art-img');
  const placeholder = $('art-placeholder');
  const stage = $('art-stage');
  const bg = $('hero-bg');
  const note = $('playback-note');
  const link = $('open-original');

  const toggleBtn = $('btn-video-toggle');
  const pipBtn = $('btn-pip');
  const fsBtn = $('btn-fullscreen');
  const hero = $('hero');

  if (!cur) {
    hero.hidden = true;
    $('now-title').textContent = 'Nothing playing';
    $('now-artist').textContent = 'Pick a track from your playlist or press Shuffle play.';
    link.hidden = true;
    toggleBtn.hidden = true;
    pipBtn.hidden = true;
    pipBtn.innerHTML = '';
    fsBtn.hidden = true;
    fsBtn.innerHTML = '';
    img.hidden = true;
    img.removeAttribute('src');
    placeholder.hidden = false;
    placeholder.innerHTML = icon('music');
    stage.classList.remove('video-mode', 'spotify-mode');
    bg.style.backgroundImage = 'none';
    return;
  }

  hero.hidden = false;
  const item = cur.item;
  const engine = engineFor(item);
  const showVideo = shouldShowVideo(item);
  $('now-title').textContent = item.title || 'Untitled';
  $('now-artist').textContent = item.artist || sourceLabel(item);

  const artIcon = item.source === 'youtube' || item.kind === 'video' || item.kind === 'album' ? 'video' : 'music';
  placeholder.innerHTML = icon(artIcon);
  if (item.thumbnail && String(item.thumbnail).startsWith('http')) {
    img.src = item.thumbnail;
    img.hidden = false;
    placeholder.hidden = true;
    img.onerror = () => {
      img.hidden = true;
      placeholder.hidden = false;
    };
    bg.style.backgroundImage = `url("${String(item.thumbnail).replace(/"/g, '%22')}")`;
  } else {
    img.hidden = true;
    img.removeAttribute('src');
    placeholder.hidden = false;
    bg.style.backgroundImage = 'none';
  }

  const isLoaded = loadedKey === item.id && currentEngine === engine;
  stage.classList.toggle('video-mode', showVideo && isLoaded && (engine === 'youtube' || engine === 'direct'));
  stage.classList.toggle('spotify-mode', isLoaded && engine === 'spotify');

  if (canToggleVideo(item)) {
    toggleBtn.hidden = false;
    toggleBtn.innerHTML = icon(showVideo ? 'music' : 'video');
    toggleBtn.title = showVideo ? 'Artwork' : 'Video';
    toggleBtn.setAttribute('aria-label', showVideo ? 'Artwork' : 'Video');
    toggleBtn.setAttribute('aria-pressed', showVideo ? 'true' : 'false');
  } else {
    toggleBtn.hidden = true;
    toggleBtn.innerHTML = '';
  }

  const canFullscreen = showVideo && isLoaded && (engine === 'youtube' || engine === 'direct');
  if (canFullscreen) {
    const inFs = document.fullscreenElement === stage;
    fsBtn.hidden = false;
    fsBtn.innerHTML = icon(inFs ? 'fullscreenExit' : 'fullscreen');
    fsBtn.title = inFs ? 'Exit fullscreen' : 'Fullscreen';
    fsBtn.setAttribute('aria-label', inFs ? 'Exit fullscreen' : 'Fullscreen');
    fsBtn.setAttribute('aria-pressed', inFs ? 'true' : 'false');
  } else {
    fsBtn.hidden = true;
    fsBtn.innerHTML = '';
  }

  const canPip = Boolean(
    pipEnabled && isLoaded && (
      (engine === 'direct' && item.kind === 'video' && pipSupported()) ||
      (engine === 'youtube' && youtubePipSupported())
    )
  );
  if (canPip) {
    const inPip = engine === 'youtube'
      ? Boolean(ytPip && ytPip.itemId === item.id)
      : document.pictureInPictureElement === directEl();
    pipBtn.hidden = false;
    pipBtn.innerHTML = icon('pip');
    pipBtn.title = inPip ? 'Exit picture-in-picture' : 'Picture-in-picture';
    pipBtn.setAttribute('aria-label', pipBtn.title);
    pipBtn.setAttribute('aria-pressed', inPip ? 'true' : 'false');
  } else {
    pipBtn.hidden = true;
    pipBtn.innerHTML = '';
  }

  const openLabel = openOnLabel(item);
  if (openLabel && /^https?:\/\//.test(item.url || '')) {
    link.href = item.url;
    link.hidden = false;
    link.innerHTML = `${icon('external')}<span>Open on ${openLabel}</span>`;
  } else {
    link.hidden = true;
  }
  if (note.dataset.itemId !== item.id) {
    note.hidden = true;
    delete note.dataset.itemId;
  }
}

function updateVolumeUi() {
  const shown = muted ? 0 : volume;
  const pct = Math.round(shown * 100);
  const slider = $('volume');
  if (document.activeElement !== slider) slider.value = String(pct);
  slider.style.setProperty('--vol', `${pct}%`);
  slider.setAttribute('aria-valuetext', `${pct}%`);
  $('btn-mute').innerHTML = icon(muted || pct === 0 ? 'mute' : 'volume');
  $('btn-mute').title = muted ? 'Unmute (M)' : 'Mute (M)';
}

function renderHeroControls() {
  const q = state.queue;
  $('btn-toggle').innerHTML = icon(q.isPlaying ? 'pause' : 'play');
  $('btn-toggle').title = q.isPlaying ? 'Pause (Space)' : 'Play (Space)';

  $('btn-shuffle').classList.toggle('active', Boolean(q.shuffle));
  $('btn-shuffle').setAttribute('aria-pressed', q.shuffle ? 'true' : 'false');

  const rep = $('btn-repeat');
  rep.classList.toggle('active', q.repeat !== 'off');
  rep.innerHTML =
    icon('repeat') +
    (q.repeat === 'one' ? '<span class="repeat-badge">1</span>' : q.repeat === 'all' ? '<span class="repeat-dot"></span>' : '');
  rep.title = q.repeat === 'one' ? 'Repeat: one track (R)' : q.repeat === 'all' ? 'Repeat: all (R)' : 'Repeat: off (R)';

  const pre = $('btn-preload');
  const target = computeNextTarget();
  const hasTarget = Boolean(target) && target.item.id !== loadedKey;
  pre.disabled = !hasTarget && !preload.itemId;
  pre.classList.toggle('active', Boolean(preload.itemId) && preload.ready);
  pre.classList.toggle('loading', Boolean(preload.itemId) && !preload.ready);
  pre.title = preload.itemId
    ? preload.ready
      ? 'Next track is preloaded (P)'
      : 'Preloading next track… (P)'
    : hasTarget
      ? 'Preload next track (P)'
      : 'Nothing to preload';
  pre.setAttribute('aria-pressed', preload.itemId ? 'true' : 'false');
  updateVolumeUi();
}

function sourceNameFor(source) {
  if (source === 'spotify') return 'Spotify';
  if (source === 'youtube') return 'YouTube Music';
  if (source === 'soundcloud') return 'SoundCloud';
  if (source === 'deezer') return 'Deezer';
  if (source === 'ard') return 'ARD Mediathek';
  if (source === 'zdf') return 'ZDF Mediathek';
  return source || '';
}

function isExternalPlayable(item) {
  if (!item) return false;
  if (item.source === 'youtube' || item.source === 'soundcloud' || item.source === 'spotify') return true;
  if (item.source === 'deezer') return Boolean(item.playUrl);
  if (item.source === 'ard' || item.source === 'zdf') return Boolean(item.playUrl);
  if (item.source === 'direct') return Boolean(item.playUrl || item.url);
  return false;
}

function resultKey(item) {
  return `${item.source}|${String(item.sourceId || item.url || '').toLowerCase()}|${String(item.title || '').toLowerCase()}`;
}

function visibleExternalItems() {
  if (!externalSearch || externalSearch.loading) return [];
  const groups = (externalSearch.results || []).filter((g) => externalFilter === 'all' || g.source === externalFilter);
  const out = [];
  for (const g of groups) {
    for (const item of g.items || []) out.push(item);
  }
  return out;
}

function renderExternalSearch() {
  const es = externalSearch;
  const titleEl = $('library-title');
  const metaEl = $('library-meta');
  const listEl = $('track-list');
  const emptyEl = $('empty-library');
  const sortBtn = $('btn-sort');
  const searchInput = $('search-input');
  const countEl = $('track-count');

  titleEl.textContent = 'Search results';
  sortBtn.disabled = true;
  searchInput.disabled = true;

  if (es.loading) {
    metaEl.textContent = `Searching for “${es.query}”…`;
    countEl.textContent = '';
    emptyEl.hidden = true;
    listEl.innerHTML = `<div class="rows-empty"><span class="result-spinner"></span> Searching music sources…</div>`;
    return;
  }

  metaEl.textContent = `Results for “${es.query}”${es.loadingMore ? ' · Loading more…' : ''}`;
  if (es.error) {
    countEl.textContent = '';
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<div class="empty-icon">${icon('warning')}</div>
      <div class="empty-title">Search failed</div>
      <div class="empty-text">${esc(es.error)}</div>`;
    return;
  }

  const groups = Array.isArray(es.results) ? es.results : [];
  const visible = groups.filter((g) => externalFilter === 'all' || g.source === externalFilter);
  const totalItems = visible.reduce((n, g) => n + (Array.isArray(g.items) ? g.items.length : 0), 0);
  countEl.textContent = `${totalItems} result${totalItems === 1 ? '' : 's'}`;
  const showMore = visible.some((g) => g.hasMore) || es.loadingMore;

  if (!visible.length || (!totalItems && visible.every((g) => !g.error))) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<div class="empty-icon">${icon('search')}</div>
      <div class="empty-title">No results for “${esc(es.query)}”</div>
      <div class="empty-text">Try a different song, artist, or album name.</div>`;
    return;
  }

  emptyEl.hidden = true;
  const cur = getCurrentItem();
  const curItem = cur?.item;
  let html = '';
  visible.forEach((g) => {
    const label = sourceNameFor(g.source);
    const items = Array.isArray(g.items) ? g.items : [];
    if (externalFilter === 'all') {
      html += `<div class="result-group-head"><span class="chip ${sourceClass({ source: g.source })}">${esc(label)}</span><span class="result-group-count">${items.length}</span></div>`;
    }
    if (g.error) {
      html += `<div class="result-error">${esc(label)}: ${esc(g.error)}</div>`;
    }
    items.forEach((item, idx) => {
      const isCur = Boolean(
        curItem &&
          item.source === curItem.source &&
          String(item.sourceId || '').toLowerCase() === String(curItem.sourceId || '').toLowerCase()
      );
      const playable = isExternalPlayable(item);
      const rowAction = playable
        ? 'Play now in the independent queue (does not change your playlists)'
        : `Open on ${sourceNameFor(item.source)}`;
      const artIcon = item.kind === 'video' || item.kind === 'album' || item.source === 'youtube' ? 'video' : 'music';
      const cover = item.thumbnail
        ? `<img class="row-art" src="${esc(item.thumbnail)}" alt="" loading="lazy">`
        : `<div class="row-art-fallback">${icon(artIcon)}</div>`;
      html += `<div class="track-row result-row${isCur ? ' playing' : ''}${playable ? '' : ' unplayable'}" data-result-source="${esc(g.source)}" data-result-index="${idx}" draggable="false" title="${esc(rowAction)}">
        <span class="row-index">${idx + 1}</span>
        ${cover}
        <div class="row-main">
          <div class="row-title">${esc(item.title || 'Untitled')}</div>
          <div class="row-artist">${esc(item.artist || sourceLabel(item))}</div>
        </div>
        <span class="chip row-source ${sourceClass(item)}">${esc(sourceLabel(item))}</span>
        <span class="row-duration">${item.duration ? fmtTime(item.duration) : '—'}</span>
        <div class="row-actions">
          ${playable ? `<button class="iconbtn add-result" type="button" data-action="add-result" title="Add to playlist" aria-label="Add to playlist">${icon('plus')}</button>` : `<span class="result-open-hint" aria-hidden="true">${icon('external')}</span>`}
          <button class="iconbtn more-btn" type="button" data-action="more" title="More actions" aria-label="More actions">${icon('more')}</button>
        </div>
      </div>`;
    });
    if (!items.length && !g.error && externalFilter !== 'all') {
      html += `<div class="rows-empty">No ${esc(label)} results.</div>`;
    }
  });
  if (showMore) {
    html += `<div class="search-more-wrap"><button class="btn glass search-more-btn" id="btn-search-more" type="button" data-action="more-results"${es.loadingMore ? ' disabled' : ''}>${es.loadingMore ? 'Loading…' : 'More results'}</button></div>`;
  }
  listEl.innerHTML = html;
}

function renderLibrary() {
  const pl = getActivePlaylist();
  const titleEl = $('library-title');
  const metaEl = $('library-meta');
  const listEl = $('track-list');
  const emptyEl = $('empty-library');
  const playAll = $('btn-play-all');
  const shufflePlay = $('btn-shuffle-play');
  const sortBtn = $('btn-sort');
  const sortWrap = $('sort-wrap');
  const eyebrow = $('library-eyebrow');
  const searchInput = $('search-input');
  const countEl = $('track-count');
  const undoBtn = $('btn-undo-sort');
  const pictureBtn = $('btn-playlist-picture');
  const playlistSearchBox = $('playlist-search-box');

  eyebrow.hidden = false;
  playAll.hidden = false;
  shufflePlay.hidden = false;
  sortWrap.hidden = false;
  playlistSearchBox.hidden = false;
  if (pictureBtn) pictureBtn.hidden = false;

  if (!state.playlists.length) {
    titleEl.textContent = 'Welcome to Veena';
    metaEl.textContent = 'Create your first playlist to get started.';
    playAll.disabled = true;
    shufflePlay.disabled = true;
    sortBtn.disabled = true;
    searchInput.disabled = true;
    undoBtn.hidden = true;
    if (pictureBtn) pictureBtn.hidden = true;
    searchInput.value = '';
    searchQuery = '';
    searchResults = null;
    countEl.textContent = '';
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<div class="empty-icon">${icon('sparkle')}</div>
      <div class="empty-title">Your library is empty</div>
      <div class="empty-text">Create a playlist, then use Search to add songs and videos, or play results without adding them to a playlist. In the browser extension, you can also use the Veena toolbar icon on YouTube Music, YouTube, SoundCloud, or any page with media.</div>
      <button class="btn primary" type="button" data-empty-action="create">${icon('plus')}<span>Create playlist</span></button>`;
    return;
  }

  const searching = Boolean(searchQuery) && Array.isArray(searchResults);
  const items = searching ? searchResults.map((r) => r.item) : pl.items;
  const totalDur = pl.items.reduce((n, i) => n + (Number(i.duration) || 0), 0);
  titleEl.textContent = pl.name;
  const sourceName = pl.source === 'youtube' ? 'YouTube' : pl.source === 'soundcloud' ? 'SoundCloud' : pl.source === 'spotify' ? 'Spotify' : '';
  metaEl.textContent = `${pl.items.length} track${pl.items.length === 1 ? '' : 's'}${totalDur > 0 ? ` · ${fmtTotal(totalDur)}` : ''}${sourceName ? ` · ${sourceName}` : ''}`;

  const isEmpty = pl.items.length === 0;
  playAll.disabled = isEmpty;
  shufflePlay.disabled = isEmpty;
  sortBtn.disabled = isEmpty;
  searchInput.disabled = isEmpty;
  if (isEmpty && searchInput.value) searchInput.value = '';
  countEl.textContent = searching
    ? `${items.length} result${items.length === 1 ? '' : 's'}`
    : `${pl.items.length} track${pl.items.length === 1 ? '' : 's'}`;

  const canUndo = Boolean(playlistUndo && playlistUndo.playlistId === pl.id && !searching);
  undoBtn.hidden = !canUndo;
  if (canUndo) {
    undoBtn.innerHTML = icon('undo');
    undoBtn.title = playlistUndo.label || 'Undo sort';
    undoBtn.setAttribute('aria-label', playlistUndo.label || 'Undo sort');
  }

  if (!items.length) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    if (searching) {
      emptyEl.innerHTML = `<div class="empty-icon">${icon('search')}</div>
        <div class="empty-title">No matches for “${esc(searchQuery)}”</div>
        <div class="empty-text">Try a different title, artist, or album name.</div>`;
    } else {
      emptyEl.innerHTML = `<div class="empty-icon">${icon('music')}</div>
        <div class="empty-title">“${esc(pl.name)}” is empty</div>`;
    }
    return;
  }

  emptyEl.hidden = true;
  const cur = getCurrentItem();
  const curId = cur?.item.id;
  const playing = Boolean(state.queue?.isPlaying);
  const dragEnabled = !searching;

  listEl.innerHTML = items
    .map((item, idx) => {
      const isCur = item.id === curId;
      const indexCell = isCur ? eqHtml(playing) : String(idx + 1);
      const cover = item.thumbnail
        ? `<img class="row-art" src="${esc(item.thumbnail)}" alt="" loading="lazy">`
        : `<div class="row-art-fallback">${icon(item.source === 'youtube' ? 'video' : 'music')}</div>`;
      return `<div class="track-row${isCur ? ' playing' : ''}" data-id="${esc(item.id)}" data-index="${idx}" draggable="${dragEnabled}">
        <span class="drag-handle" title="${dragEnabled ? 'Drag to reorder' : 'Clear the search to reorder'}">${icon('grip')}</span>
        <span class="row-index">${indexCell}</span>
        ${cover}
        <div class="row-main">
          <div class="row-title">${esc(item.title)}</div>
          <div class="row-artist">${esc(item.artist || sourceLabel(item))}${priorityTagHtml(item.priorityFactor)}</div>
        </div>
        <span class="chip row-source ${sourceClass(item)}">${esc(sourceLabel(item))}</span>
        <span class="row-duration">${item.duration ? fmtTime(item.duration) : '—'}</span>
        <div class="row-actions">
          ${offlineEligible(item) ? `<button class="iconbtn offline${item.offline ? ' active' : ''}" type="button" data-action="offline" title="${item.offline ? 'Remove offline copy' : 'Make available offline'}" aria-label="${item.offline ? 'Remove offline copy' : 'Make available offline'}" aria-pressed="${item.offline ? 'true' : 'false'}">${icon(item.offline ? 'check' : 'download')}</button>` : ''}
          <button class="iconbtn remove" type="button" data-action="remove" title="Remove from playlist" aria-label="Remove from playlist">${icon('trash')}</button>
          <button class="iconbtn more-btn" type="button" data-action="more" title="More actions" aria-label="More actions">${icon('more')}</button>
        </div>
      </div>`;
    })
    .join('');
}

function renderQueue() {
  const q = state.queue;
  const rows = getQueueEntries();
  const listEl = $('queue-list');
  const emptyEl = $('queue-empty');
  $('queue-count').textContent = rows.length ? `${rows.length} track${rows.length === 1 ? '' : 's'}` : '';
  $('btn-clear-queue').disabled = rows.length === 0;

  // "Play next" target queued while another track is playing.
  const nextEl = $('queue-next');
  const pending = q?.nextUp;
  let nextHtml = '';
  if (pending) {
    const pPl = state.playlists.find((p) => p.id === pending.playlistId);
    if (pPl) {
      const pItem = pending.startItemId ? pPl.items.find((i) => i.id === pending.startItemId) : null;
      const label = pItem ? `${pItem.title} · ${pPl.name}` : pPl.name;
      nextHtml = `<span class="qn-label">Play next</span><span class="qn-title">${esc(label)}</span>`;
    }
  }
  nextEl.innerHTML = nextHtml;
  nextEl.hidden = !nextHtml;

  if (!rows.length) {
    listEl.innerHTML = '';
    listEl.hidden = true;
    emptyEl.hidden = false;
    return;
  }
  listEl.hidden = false;
  emptyEl.hidden = true;
  const curEntry = getCurrentQueueEntry();
  const playing = Boolean(q.isPlaying);
  listEl.innerHTML = rows
    .map((entry, idx) => {
      const { item } = entry;
      const isCur = curEntry
        ? curEntry.isExtra
          ? entry.kind === 'extra' && entry.extraIndex === curEntry.extraIndex
          : entry.kind === 'base' && entry.index === curEntry.baseIndex
        : false;
      const cover = item.thumbnail
        ? `<img class="q-art" src="${esc(item.thumbnail)}" alt="" loading="lazy">`
        : `<div class="q-art-fallback">${icon('music')}</div>`;
      const draggable = entry.kind === 'base' && q.itemIds.length > 1;
      return `<div class="q-row${isCur ? ' current' : ''}" data-index="${idx}" data-kind="${entry.kind}" draggable="${draggable}">
        <span class="q-grip" title="${entry.kind === 'base' ? 'Drag to reorder' : 'Added to queue'}">${icon('grip')}</span>
        <span class="q-index">${isCur ? eqHtml(playing) : idx + 1}</span>
        ${cover}
        <div class="q-main">
          <div class="q-title">${esc(item.title)}</div>
          <div class="q-artist">${esc(item.artist || sourceLabel(item))}${entry.recommended ? '<span class="q-rec">Recommended</span>' : ''}</div>
        </div>
        <span class="q-dur">${item.duration ? fmtTime(item.duration) : '—'}</span>
        <button class="iconbtn q-more" type="button" data-action="q-more" title="More actions" aria-label="More actions">${icon('more')}</button>
      </div>`;
    })
    .join('');
}

function updateProgressUi() {
  const fill = $('seek-fill');
  const thumb = $('seek-thumb');
  const seek = $('seek');
  let ratio;
  if (seeking && seekPreview != null) {
    ratio = seekPreview;
  } else if (duration > 0) {
    ratio = Math.min(1, Math.max(0, position / duration));
  } else if (lastRelative != null) {
    ratio = Math.min(1, Math.max(0, lastRelative));
  } else {
    ratio = 0;
  }
  const pct = ratio * 100;
  fill.style.width = `${pct}%`;
  thumb.style.left = `${pct}%`;
  seek.setAttribute('aria-valuenow', String(Math.round(pct)));
  if (seeking && seekPreview != null && duration > 0) {
    $('time-current').textContent = fmtTime(seekPreview * duration);
  } else {
    $('time-current').textContent = fmtTime(position);
  }
  $('time-duration').textContent = duration > 0 ? fmtTime(duration) : '--:--';
  window.dispatchEvent(
    new CustomEvent('veena:progress', {
      detail: {
        itemId: loadedKey,
        position,
        duration,
        playing: Boolean(state?.queue?.isPlaying),
      },
    })
  );
  savePlaybackPosition();
  scheduleEndTimer();
  reportPlaybackProgress();
}

function renderAll() {
  if (!state) return;
  renderSidebar();
  renderHeroInfo();
  renderHeroControls();
  renderLibrary();
  renderQueue();
  updateProgressUi();
}

// ---------------------------------------------------------------------------
// Dialog helpers
// ---------------------------------------------------------------------------

function showDialog({ title, text = '', input = null, select = null, okText = 'Save', danger = false }) {
  return new Promise((resolve) => {
    dialogResolver = resolve;
    const dlg = $('app-dialog');
    $('dialog-title').textContent = title;
    $('dialog-text').textContent = text;
    $('dialog-text').hidden = !text;
    const sel = $('dialog-select');
    if (select && Array.isArray(select.options)) {
      sel.innerHTML = select.options
        .map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`)
        .join('');
      sel.value = select.value || select.options[0]?.value || '';
      sel.hidden = false;
    } else {
      sel.hidden = true;
      sel.innerHTML = '';
    }
    const inp = $('dialog-input');
    if (input) {
      inp.hidden = false;
      inp.value = input.value || '';
      inp.placeholder = input.placeholder || '';
    } else {
      inp.hidden = true;
      inp.value = '';
    }
    const ok = $('dialog-ok');
    ok.textContent = okText;
    const dangerValues = Array.isArray(select?.dangerValues) ? select.dangerValues : [];
    const syncOkState = () => {
      const isDanger = select ? dangerValues.includes(sel.value) : danger;
      ok.className = `btn ${isDanger ? 'danger' : 'primary'}`;
    };
    sel.onchange = syncOkState;
    syncOkState();
    dlg.returnValue = '';
    dlg.showModal();
    if (input) {
      inp.focus();
      inp.select();
    } else if (select) {
      sel.focus();
    } else {
      ok.focus();
    }
  });
}

function closeDialog(result) {
  const dlg = $('app-dialog');
  if (dlg.open) dlg.close();
  const resolve = dialogResolver;
  dialogResolver = null;
  if (resolve) resolve(result);
}

async function promptText({ title, text = '', value = '', placeholder = '', okText = 'Save' }) {
  const res = await showDialog({ title, text, input: { value, placeholder }, okText });
  if (!res || !res.ok) return null;
  return String(res.value || '').trim();
}

async function confirmAction({ title, text = '', okText = 'Delete', danger = true }) {
  const res = await showDialog({ title, text, okText, danger });
  return Boolean(res && res.ok);
}

// ---------------------------------------------------------------------------
// State application & playback engines
// ---------------------------------------------------------------------------

const YT_ORIGIN = 'https://www.youtube.com';
const SC_ORIGIN = 'https://w.soundcloud.com';
const SPOTIFY_ORIGIN = 'https://open.spotify.com';

const hiddenHost = () => $('media-host');
const directEl = () => $('direct-media');
const effectiveVolume = () => (muted ? 0 : Math.max(0, Math.min(1, volume)));
const engineFor = (item) =>
  item.source === 'youtube'
    ? 'youtube'
    : item.source === 'soundcloud'
      ? 'soundcloud'
      : item.source === 'spotify'
        ? 'spotify'
        : 'direct';

function spotifyTrackId(item) {
  if (item.sourceId && /^[A-Za-z0-9]+$/.test(item.sourceId)) return item.sourceId;
  const m = String(item.url || '').match(/open\.spotify\.com\/(?:embed\/)?track\/([A-Za-z0-9]+)/);
  return m ? m[1] : '';
}

// Video items (YouTube, direct videos and Mediathek videos) can show video or artwork.
function canToggleVideo(item) {
  return Boolean(
    item &&
      (item.source === 'youtube' ||
        ((item.source === 'direct' || item.source === 'ard' || item.source === 'zdf') && item.kind === 'video'))
  );
}

function openOnLabel(item) {
  if (item.source === 'youtube') return 'YouTube';
  if (item.source === 'soundcloud') return 'SoundCloud';
  if (item.source === 'spotify') return 'Spotify';
  if (item.source === 'deezer') return 'Deezer';
  if (item.source === 'ard') return 'ARD Mediathek';
  if (item.source === 'zdf') return 'ZDF Mediathek';
  return '';
}

// Artwork is the default view for every track; the user can switch to video.
function shouldShowVideo(item) {
  if (!item || !canToggleVideo(item)) return false;
  if (videoOverride && videoOverride.itemId === item.id) return Boolean(videoOverride.show);
  return false;
}

function destroyYouTube() {
  teardownYtPip();
  clearTimeout(ytHealthTimer);
  ytHealthTimer = null;
  ytPlayerState = null;
  ytLastProgressAt = 0;
  if (ytFrame) {
    const frame = ytFrame;
    stopYtListening(frame);
    ytFrame = null;
    frame.onload = null;
    try {
      frame.src = 'about:blank';
    } catch {
      // ignore
    }
    frame.remove();
  }
}

function destroySoundCloud() {
  scLastProgressAt = 0;
  if (scFrame) {
    const frame = scFrame;
    scFrame = null;
    frame.onload = null;
    try {
      frame.src = 'about:blank';
    } catch {
      // ignore
    }
    frame.remove();
  }
  scReady = false;
  scListenersSent = false;
  scPendingSeek = null;
}

// ---- YouTube embed (postMessage API, no remote script) ----
function ytWidgetIdOf(frame) {
  return (frame && frame.dataset && frame.dataset.veenaYtWidget) || 'veena-yt';
}

function ytSendTo(frame, func, args = []) {
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage(
      JSON.stringify({ event: 'command', func, args, id: ytWidgetIdOf(frame), channel: 'widget' }),
      YT_ORIGIN
    );
  } catch {
    // ignore
  }
}

function ytSendCommand(func, args = []) {
  ytSendTo(ytFrame, func, args);
}

function ytListenTo(frame) {
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage(
      JSON.stringify({ event: 'listening', id: ytWidgetIdOf(frame), channel: 'widget' }),
      YT_ORIGIN
    );
  } catch {
    // ignore
  }
}

function stopYtListening(frame) {
  const timer = ytListenTimers.get(frame);
  if (timer) {
    clearInterval(timer);
    ytListenTimers.delete(frame);
  }
}

// The embed only answers after a listening handshake arrives. Send it again
// until the frame answers, like the official IFrame API does.
function startYtListening(frame) {
  if (!frame) return;
  stopYtListening(frame);
  ytListenTo(frame);
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (!frame.isConnected || tries > 120) {
      stopYtListening(frame);
      return;
    }
    const isCurrent = frame === ytFrame;
    const isPreload = preload.engine === 'youtube' && preload.frame === frame;
    if (!isCurrent && !isPreload) {
      stopYtListening(frame);
      return;
    }
    ytListenTo(frame);
  }, 250);
  ytListenTimers.set(frame, timer);
}

function ytListen() {
  ytListenTo(ytFrame);
}

function buildYouTubeFrame(item, isPreload, opts = {}) {
  const iframe = document.createElement('iframe');
  ytFrameActivity.set(iframe, { createdAt: Date.now(), count: 0 });
  iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
  iframe.setAttribute('allowfullscreen', '');
  iframe.setAttribute('frameborder', '0');
  iframe.title = item.title || 'YouTube player';
  const widgetId = `veena-${++ytWidgetSeq}`;
  iframe.dataset.veenaYtWidget = widgetId;
  const params = new URLSearchParams({
    enablejsapi: '1',
    autoplay: '0',
    controls: opts.controls ? '1' : '0',
    rel: '0',
    playsinline: '1',
    modestbranding: '1',
    iv_load_policy: '3',
    disablekb: opts.controls ? '0' : '1',
    fs: '0',
    origin: location.origin,
    // Match the official IFrame API URL. YouTube ignores play commands from
    // plain enablejsapi embeds more often without these widget parameters.
    widgetid: widgetId,
    forigin: `${location.origin}/`,
    aoriginsup: '1',
    vf: '6',
  });
  if (opts.start > 0) params.set('start', String(Math.max(0, Math.floor(opts.start))));
  if (isPreload) {
    iframe.className = 'preload';
    params.set('mute', '1');
  }
  iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(item.sourceId)}?${params.toString()}`;
  iframe.addEventListener('load', () => {
    const isCurrent = ytFrame === iframe;
    const isPre = preload.engine === 'youtube' && preload.frame === iframe;
    if (!isCurrent && !isPre) return;
    startYtListening(iframe);
    if (isCurrent) {
      ytSendTo(iframe, 'setVolume', [Math.round(effectiveVolume() * 100)]);
      ytSendTo(iframe, effectiveVolume() <= 0 ? 'mute' : 'unMute');
      // A pending resume seek is applied in onReady, when the API can take commands.
      if (state?.queue?.isPlaying && !(pendingResumeSeek > 0)) ytSendTo(iframe, 'playVideo');
    }
  });
  return iframe;
}

function createYouTube(item, autoplay) {
  destroyYouTube();
  currentEngine = 'youtube';
  ytPlayerState = null;
  ytLastProgressAt = 0;
  const iframe = buildYouTubeFrame(item, false);
  ytFrame = iframe;
  $('video-holder').appendChild(iframe);
  startYtListening(iframe);
  clearTimeout(ytHealthTimer);
  ytHealthTimer = setTimeout(() => {
    ytHealthTimer = null;
    const cur = getCurrentItem();
    if (!cur || loadedKey !== cur.item.id || !ytFrame) return;
    if (maybeRebuildYouTube(cur)) return;
  }, 3200);
}

function adoptYouTube(item, p) {
  currentEngine = 'youtube';
  ytFrame = p.frame;
  ytPlayerState = null;
  ytLastProgressAt = 0;
  ytFrame.classList.remove('preload');
  if (!p.ready) startYtListening(ytFrame);
  if (p.ready) {
    ytListenTo(ytFrame);
    ytSendTo(ytFrame, 'setVolume', [Math.round(effectiveVolume() * 100)]);
    ytSendTo(ytFrame, effectiveVolume() <= 0 ? 'mute' : 'unMute');
    const resumeAt = takePendingResumeSeek();
    if (resumeAt > 0) ytSendTo(ytFrame, 'seekTo', [resumeAt, true]);
    if (state?.queue?.isPlaying) {
      ytSendTo(ytFrame, 'playVideo');
      schedulePlayRetries();
    }
  }
}

function notifyPlayBlocked(itemId) {
  if (!itemId || playBlockedHintKey === itemId) return;
  playBlockedHintKey = itemId;
  showToast('Playback did not start. Click Play or click the page to allow audio.', 'error');
}

function handleYtPlayerState(info) {
  const st = typeof info === 'number' ? info : info && typeof info === 'object' ? info.playerState ?? info.state : null;
  if (typeof st === 'number') {
    ytPlayerState = st;
    if (st === 1 || st === 3) {
      playStallTicks = 0;
      playBlockedHintKey = '';
    }
  }
  if (st === 0) handleTrackEnded();
}

function onYouTubeMessage(ev) {
  const fromCurrent = ytFrame && ev.source === ytFrame.contentWindow;
  const fromPreload = !fromCurrent && preload.engine === 'youtube' && preload.frame && ev.source === preload.frame.contentWindow;
  if (!fromCurrent && !fromPreload) return;
  if (ev.origin !== YT_ORIGIN) return;
  let data;
  try {
    data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
  } catch {
    return;
  }
  if (!data || typeof data !== 'object') return;
  if (fromPreload || fromCurrent) {
    const sourceFrame = fromPreload ? preload.frame : ytFrame;
    const activity = sourceFrame && ytFrameActivity.get(sourceFrame);
    if (activity) activity.count += 1;
    if (fromPreload && data.event === 'readyToListen') {
      ytListenTo(preload.frame);
    }
    if (data.event === 'initialDelivery' || data.event === 'onReady' || data.event === 'alreadyInitialized') {
      stopYtListening(sourceFrame);
    }
  }
  if (fromPreload) {
    if (data.event === 'onReady') {
      if (preload.frame && preload.frame.contentWindow === ev.source) {
        preload.ready = true;
        ytSendTo(preload.frame, 'setVolume', [0]);
        ytSendTo(preload.frame, 'mute');
        renderHeroControls();
      }
    } else if (data.event === 'onError') {
      clearPreload();
      renderHeroControls();
    }
    return;
  }
  switch (data.event) {
    case 'readyToListen':
      ytListen();
      break;
    case 'onReady':
      ytPlayerState = -1;
      playStallTicks = 0;
      ytListen();
      ytSendCommand('setVolume', [Math.round(effectiveVolume() * 100)]);
      ytSendCommand(effectiveVolume() <= 0 ? 'mute' : 'unMute');
      {
        const resumeAt = takePendingResumeSeek();
        if (resumeAt > 0) ytSendCommand('seekTo', [resumeAt, true]);
      }
      if (state?.queue?.isPlaying) {
        ytSendCommand('playVideo');
        // Start retries from the ready event; the iframe may load after the
        // state event that asked it to play (remote CLI play).
        schedulePlayRetries();
      }
      break;
    case 'onStateChange':
      handleYtPlayerState(data.info);
      break;
    case 'infoDelivery':
      if (data.info && typeof data.info === 'object') {
        if (typeof data.info.playerState === 'number') handleYtPlayerState(data.info);
        if (typeof data.info.currentTime === 'number') {
          const prevPosition = position;
          position = data.info.currentTime;
          if (state?.queue?.isPlaying && position > prevPosition + 0.05) ytLastProgressAt = Date.now();
          notePlaybackPosition(position);
        }
        if (typeof data.info.duration === 'number' && data.info.duration > 0) duration = data.info.duration;
        updateProgressUi();
      }
      break;
    case 'onError':
      handlePlaybackError('YouTube could not play this item here. Try “Open on YouTube” instead.');
      break;
    default:
      break;
  }
}

// ---- SoundCloud widget embed (postMessage protocol) ----
function scSendTo(frame, method, value) {
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage(JSON.stringify(value === undefined ? { method } : { method, value }), SC_ORIGIN);
  } catch {
    // ignore
  }
}

function scSend(method, value) {
  if (!scFrame || !scReady) return;
  scSendTo(scFrame, method, value);
}

function scAttachListenersTo(frame) {
  for (const evt of ['playProgress', 'finish', 'play', 'pause', 'seek', 'error']) {
    scSendTo(frame, 'addEventListener', evt);
  }
}

function scAttachListeners() {
  if (scListenersSent) return;
  scListenersSent = true;
  scAttachListenersTo(scFrame);
}

function scOnReady() {
  scReady = true;
  scAttachListeners();
  scSend('setVolume', Math.round(effectiveVolume() * 100));
  if (scPendingSeek != null) {
    scSend('seekTo', Math.round(scPendingSeek * 1000));
    scPendingSeek = null;
  }
  if (state?.queue?.isPlaying) {
    scSend('play');
    schedulePlayRetries();
  } else scSend('pause');
}

function buildSoundCloudFrame(item, autoplay, isPreload) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('allow', 'autoplay');
  iframe.setAttribute('frameborder', '0');
  iframe.title = item.title || 'SoundCloud player';
  if (isPreload) iframe.className = 'preload';
  const params = new URLSearchParams({
    url: item.url,
    color: '#ff3d8b',
    auto_play: autoplay ? 'true' : 'false',
    hide_related: 'true',
    show_comments: 'false',
    show_user: 'true',
    show_reposts: 'false',
    show_teaser: 'false',
    visual: 'false',
    downloading: 'false',
    sharing: 'false',
    buying: 'false',
  });
  iframe.src = `https://w.soundcloud.com/player/?${params.toString()}`;
  return iframe;
}

function createSoundCloud(item, autoplay) {
  destroySoundCloud();
  currentEngine = 'soundcloud';
  scReady = false;
  scListenersSent = false;
  scLastProgressAt = 0;
  const resumeAt = takePendingResumeSeek();
  scPendingSeek = resumeAt > 0 ? resumeAt : null;
  const iframe = buildSoundCloudFrame(item, autoplay, false);
  scFrame = iframe;
  hiddenHost().appendChild(iframe);
  // Commands are sent when the widget sends its `ready` event (see onSoundCloudMessage).
}

function adoptSoundCloud(item, p) {
  currentEngine = 'soundcloud';
  scFrame = p.frame;
  scLastProgressAt = 0;
  scFrame.classList.remove('preload');
  scReady = Boolean(p.ready);
  scListenersSent = Boolean(p.ready);
  const resumeAt = takePendingResumeSeek();
  scPendingSeek = resumeAt > 0 ? resumeAt : null;
  if (scReady) {
    scSend('setVolume', Math.round(effectiveVolume() * 100));
    if (scPendingSeek != null) {
      scSend('seekTo', Math.round(scPendingSeek * 1000));
      scPendingSeek = null;
    }
    if (state?.queue?.isPlaying) scSend('play');
    else scSend('pause');
  }
}

function onSoundCloudMessage(ev) {
  const fromCurrent = scFrame && ev.source === scFrame.contentWindow;
  const fromPreload = !fromCurrent && preload.engine === 'soundcloud' && preload.frame && ev.source === preload.frame.contentWindow;
  if (!fromCurrent && !fromPreload) return;
  if (ev.origin !== SC_ORIGIN) return;
  let data;
  try {
    data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
  } catch {
    return;
  }
  if (!data || typeof data.method !== 'string') return;
  if (fromPreload) {
    if (data.method === 'ready') {
      if (preload.frame && preload.frame.contentWindow === ev.source) {
        preload.ready = true;
        scAttachListenersTo(preload.frame);
        scSendTo(preload.frame, 'setVolume', 0);
        renderHeroControls();
      }
    } else if (data.method === 'error') {
      clearPreload();
      renderHeroControls();
    }
    return;
  }
  switch (data.method) {
    case 'ready':
      scOnReady();
      break;
    case 'playProgress': {
      scLastProgressAt = Date.now();
      playStallTicks = 0;
      playBlockedHintKey = '';
      const v = data.value || {};
      if (typeof v.currentPosition === 'number') {
        position = v.currentPosition / 1000;
        notePlaybackPosition(position);
      }
      if (typeof v.relativePosition === 'number') lastRelative = v.relativePosition;
      if (typeof v.duration === 'number' && v.duration > 0) duration = v.duration / 1000;
      updateProgressUi();
      break;
    }
    case 'finish':
      handleTrackEnded();
      break;
    case 'error':
      handlePlaybackError('SoundCloud could not play this track. It may be unavailable or region-locked.');
      break;
    default:
      break;
  }
}

// ---- Spotify embed (public embed iframe + postMessage) ----
function destroySpotify() {
  spLastProgressAt = 0;
  spPlaybackPaused = null;
  if (spFrame) {
    const frame = spFrame;
    spFrame = null;
    try {
      frame.src = 'about:blank';
    } catch {
      // ignore
    }
    frame.remove();
  }
  spReady = false;
}

function spSend(command, extra) {
  if (!spFrame || !spFrame.contentWindow) return;
  try {
    spFrame.contentWindow.postMessage({ command, ...(extra || {}) }, SPOTIFY_ORIGIN);
  } catch {
    // ignore
  }
}

function buildSpotifyFrame(item, isPreload) {
  const iframe = document.createElement('iframe');
  iframe.title = item.title || 'Spotify player';
  iframe.setAttribute('allow', 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture');
  iframe.setAttribute('frameborder', '0');
  if (isPreload) iframe.className = 'preload';
  const id = spotifyTrackId(item);
  iframe.src = `https://open.spotify.com/embed/track/${encodeURIComponent(id)}?utm_source=generator&theme=0`;
  return iframe;
}

function createSpotify(item, autoplay) {
  destroySpotify();
  currentEngine = 'spotify';
  spReady = false;
  spLastProgressAt = 0;
  spPlaybackPaused = null;
  const iframe = buildSpotifyFrame(item, false);
  spFrame = iframe;
  $('spotify-holder').appendChild(iframe);
}

function applySpotifyResume() {
  const resumeAt = takePendingResumeSeek();
  if (resumeAt > 0) spSend('seek', { value: resumeAt });
}

function adoptSpotify(item, p) {
  currentEngine = 'spotify';
  spFrame = p.frame;
  spLastProgressAt = 0;
  spPlaybackPaused = null;
  spFrame.classList.remove('preload');
  spReady = Boolean(p.ready);
  if (spReady) applySpotifyResume();
  if (spReady && state?.queue?.isPlaying) {
    spSend('play');
    schedulePlayRetries();
  }
}

function handleSpotifyReady(role) {
  if (role === 'preload') {
    if (preload.engine === 'spotify') preload.ready = true;
    renderHeroControls();
    return;
  }
  spReady = true;
  spLastProgressAt = 0;
  spPlaybackPaused = null;
  applySpotifyResume();
  if (state?.queue?.isPlaying && !advancing) {
    spSend('play');
    schedulePlayRetries();
  }
}

function onSpotifyMessage(ev) {
  const fromCurrent = spFrame && ev.source === spFrame.contentWindow;
  const fromPreload = !fromCurrent && preload.engine === 'spotify' && preload.frame && ev.source === preload.frame.contentWindow;
  if (!fromCurrent && !fromPreload) return;
  if (ev.origin !== SPOTIFY_ORIGIN) return;
  let data = ev.data;
  try {
    if (typeof data === 'string' && data.trim().startsWith('{')) data = JSON.parse(data);
  } catch {
    // keep raw value
  }
  if (data === 'ready') {
    handleSpotifyReady(fromCurrent ? 'current' : 'preload');
    return;
  }
  if (!data || typeof data !== 'object') return;
  const type = data.type || data.event || '';
  if (type === 'ready') {
    handleSpotifyReady(fromCurrent ? 'current' : 'preload');
    return;
  }
  if (fromPreload) return;
  if (type === 'playback_update' && data.payload && typeof data.payload === 'object') {
    const p = data.payload;
    spLastProgressAt = Date.now();
    if (typeof p.isPaused === 'boolean') {
      spPlaybackPaused = p.isPaused;
      if (!p.isPaused) {
        playStallTicks = 0;
        playBlockedHintKey = '';
      }
    }
    if (typeof p.position === 'number' && Number.isFinite(p.position)) {
      position = Math.max(0, p.position / 1000);
    }
    if (typeof p.duration === 'number' && p.duration > 0) duration = p.duration / 1000;
    lastRelative = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : null;
    notePlaybackPosition(position);
    updateProgressUi();
    if (!advancing && state?.queue?.isPlaying && duration > 0 && position >= duration - 0.4) {
      if (p.isPaused === true || position >= duration - 0.05) handleTrackEnded();
    }
  }
}

// ---- Next-track preload helpers ----
function computeNextTarget() {
  if (!state?.queue) return null;
  const q = state.queue;
  if (q.nextUp) {
    const pl = state.playlists.find((p) => p.id === q.nextUp.playlistId);
    if (!pl) return null;
    const item = q.nextUp.startItemId ? pl.items.find((i) => i.id === q.nextUp.startItemId) : pl.items[0];
    return item ? { item, playlist: pl } : null;
  }
  if (q.repeat === 'one') return null;
  const basePl = q.playlistId ? state.playlists.find((p) => p.id === q.playlistId) : null;
  const baseLen = q.itemIds?.length || 0;
  const extra = q.extra || [];
  const fromBase = (index) => {
    if (!basePl) return null;
    const item = basePl.items.find((i) => i.id === q.itemIds[index]);
    return item ? { item, playlist: basePl } : null;
  };
  const fromExtra = (index) => {
    const e = extra[index];
    if (!e) return null;
    const pl = state.playlists.find((p) => p.id === e.playlistId) || null;
    const item = pl?.items.find((i) => i.id === e.itemId) || e.item || null;
    return item ? { item, playlist: pl } : null;
  };
  if (q.currentExtra != null) {
    if (q.currentExtra + 1 < extra.length) return fromExtra(q.currentExtra + 1);
    if (q.repeat === 'all') {
      if (baseLen > 0) return fromBase(0);
      if (extra.length) return fromExtra(0);
    }
    return null;
  }
  if (q.current == null) return null;
  const next = q.current + 1;
  if (next < baseLen) return fromBase(next);
  if (extra.length) return fromExtra(0);
  if (q.repeat === 'all' && baseLen > 0) return fromBase(0);
  return null;
}

function preloadKeyOf(item, engine) {
  if (engine === 'direct') return `${item.id}:${item.playUrl || item.url}`;
  if (engine === 'spotify') return `${item.id}:${spotifyTrackId(item)}`;
  return `${item.id}:${item.sourceId || item.url}`;
}

function clearPreload() {
  clearTimeout(preloadTimer);
  const p = preload;
  preload = { key: null, engine: null, itemId: null, frame: null, audio: null, ready: false };
  if (p.frame) {
    stopYtListening(p.frame);
    try {
      p.frame.src = 'about:blank';
    } catch {
      // ignore
    }
    p.frame.remove();
  }
  if (p.audio) {
    try {
      p.audio.pause();
      p.audio.removeAttribute('src');
      p.audio.load();
    } catch {
      // ignore
    }
    p.audio.remove();
  }
}

function takePreload(item, engine) {
  const p = preload;
  if (!p.itemId || p.itemId !== item.id || p.engine !== engine) return null;
  if (engine !== 'youtube' && engine !== 'soundcloud' && engine !== 'spotify') return null;
  if (!p.frame || p.key !== preloadKeyOf(item, engine)) return null;
  clearTimeout(preloadTimer);
  preload = { key: null, engine: null, itemId: null, frame: null, audio: null, ready: false };
  return p;
}

function preloadNextTarget(target) {
  if (!target || !target.item) return;
  const { item } = target;
  const engine = engineFor(item);
  const key = preloadKeyOf(item, engine);
  if (preload.key === key) {
    renderHeroControls();
    return;
  }
  clearPreload();
  if (engine === 'direct' && item.offline) {
    renderHeroControls();
    return;
  }
  if (engine === 'youtube') {
    if (!item.sourceId) return;
    const frame = buildYouTubeFrame(item, true);
    $('video-holder').appendChild(frame);
    preload = { key, engine, itemId: item.id, frame, audio: null, ready: false };
    startYtListening(frame);
  } else if (engine === 'soundcloud') {
    if (!/^https?:\/\//.test(item.url || '')) return;
    const frame = buildSoundCloudFrame(item, false, true);
    hiddenHost().appendChild(frame);
    preload = { key, engine, itemId: item.id, frame, audio: null, ready: false };
  } else if (engine === 'spotify') {
    if (!spotifyTrackId(item)) return;
    const frame = buildSpotifyFrame(item, true);
    $('spotify-holder').appendChild(frame);
    preload = { key, engine, itemId: item.id, frame, audio: null, ready: false };
  } else {
    const url = mediaAbsoluteUrl(item.playUrl || item.url);
    if (!url) return;
    const audio = document.createElement('audio');
    audio.preload = 'auto';
    audio.className = 'preload';
    audio.src = url;
    audio.addEventListener('canplay', () => {
      if (preload.audio === audio) {
        preload.ready = true;
        renderHeroControls();
      }
    });
    audio.addEventListener('error', () => {
      if (preload.audio === audio) {
        clearPreload();
        renderHeroControls();
      }
    });
    hiddenHost().appendChild(audio);
    preload = { key, engine, itemId: item.id, frame: null, audio, ready: false };
    try {
      audio.load();
    } catch {
      // ignore
    }
  }
  renderHeroControls();
}

function scheduleAutoPreload(delay = 350) {
  clearTimeout(preloadTimer);
  preloadTimer = setTimeout(() => {
    if (!state) return;
    const target = computeNextTarget();
    if (!target || target.item.id === loadedKey) {
      if (preload.itemId) {
        clearPreload();
        renderHeroControls();
      }
      return;
    }
    const key = preloadKeyOf(target.item, engineFor(target.item));
    if (preload.key && preload.key !== key) clearPreload();
    if (preload.key !== key) preloadNextTarget(target);
  }, delay);
}

function manualPreload() {
  const target = computeNextTarget();
  if (!target || target.item.id === loadedKey) {
    showToast('Nothing to preload next.');
    return;
  }
  const key = preloadKeyOf(target.item, engineFor(target.item));
  if (preload.key === key && preload.ready) {
    showToast('Next track is already preloaded.');
    return;
  }
  clearTimeout(preloadTimer);
  if (preload.key !== key) {
    clearPreload();
    preloadNextTarget(target);
  }
  showToast('Preloading next track…');
}

function toggleVideoView() {
  const cur = getCurrentItem();
  if (!cur || !canToggleVideo(cur.item)) return;
  const currently = shouldShowVideo(cur.item);
  if (currently && document.fullscreenElement === $('art-stage')) {
    document.exitFullscreen().catch(() => {});
  }
  videoOverride = { itemId: cur.item.id, show: !currently };
  renderHeroInfo();
}

let fsIdleTimer = null;
const FS_IDLE_MS = 2500;

function clearFullscreenIdleTimer() {
  clearTimeout(fsIdleTimer);
  fsIdleTimer = null;
  $('art-stage').classList.remove('fs-idle');
}

function scheduleFullscreenIdle() {
  clearTimeout(fsIdleTimer);
  if (document.fullscreenElement !== $('art-stage')) return;
  fsIdleTimer = setTimeout(() => {
    if (document.fullscreenElement === $('art-stage')) $('art-stage').classList.add('fs-idle');
  }, FS_IDLE_MS);
}

function wakeFullscreenControls() {
  if (document.fullscreenElement !== $('art-stage')) return;
  $('art-stage').classList.remove('fs-idle');
  scheduleFullscreenIdle();
}

function handleFullscreenChange() {
  if (state) renderHeroInfo();
  if (document.fullscreenElement === $('art-stage')) {
    wakeFullscreenControls();
  } else {
    clearFullscreenIdleTimer();
  }
}

function toggleFullscreen() {
  const stage = $('art-stage');
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
    return;
  }
  if (!stage.classList.contains('video-mode')) return;
  if (typeof stage.requestFullscreen === 'function') {
    stage.requestFullscreen({ navigationUI: 'hide' }).catch(() => {
      showToast('Fullscreen is not available here.', 'error');
    });
  } else {
    showToast('Fullscreen is not available here.', 'error');
  }
}

function pipSupported() {
  return Boolean(
    typeof document !== 'undefined' &&
      document.pictureInPictureEnabled &&
      typeof HTMLVideoElement !== 'undefined' &&
      'requestPictureInPicture' in HTMLVideoElement.prototype
  );
}

function documentPipSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.documentPictureInPicture &&
      typeof window.documentPictureInPicture.requestWindow === 'function'
  );
}

// The Electron app opens a small always-on-top window for YouTube PiP.
function youtubePipSupported() {
  return Boolean(window.VeenaDesktop) || documentPipSupported();
}

async function requestYouTubePipWindow(width, height) {
  if (window.VeenaDesktop) {
    const win = window.open('', 'veena-youtube-pip', `popup=yes,width=${width},height=${height}`);
    if (!win) throw new Error('The picture-in-picture window could not open.');
    return win;
  }
  if (!documentPipSupported()) throw new Error('Picture-in-picture is not supported.');
  return window.documentPictureInPicture.requestWindow({ width, height });
}

// Remove the YouTube PiP window without changing the main player.
function teardownYtPip() {
  const pip = ytPip;
  if (!pip) return null;
  ytPip = null;
  try {
    pip.win.removeEventListener('message', pip.relay);
    pip.win.removeEventListener('pagehide', pip.onHide);
  } catch {
    // The window was already closed.
  }
  try {
    pip.frame?.remove();
  } catch {
    // The frame was already removed.
  }
  try {
    if (!pip.win.closed) pip.win.close();
  } catch {
    // The window was already closed.
  }
  if (ytFrame === pip.frame) {
    ytFrame = pip.mainFrame || null;
    ytPlayerState = null;
  }
  return pip;
}

// Close the YouTube PiP window and continue in the main player.
function closeYtPip() {
  const pip = ytPip;
  if (!pip) return;
  const sameTrack = loadedKey === pip.itemId && currentEngine === 'youtube' && pip.mainFrame?.isConnected;
  teardownYtPip();
  if (sameTrack) {
    ytListenTo(pip.mainFrame);
    const pos = Math.max(0, Number(position) || 0);
    if (pos > 0.5) ytSendCommand('seekTo', [pos, true]);
    ytSendCommand(state?.queue?.isPlaying ? 'playVideo' : 'pauseVideo');
  }
  if (state) renderHeroInfo();
}

async function openYouTubePip() {
  const item = getCurrentItem()?.item;
  if (!item || currentEngine !== 'youtube' || !ytFrame || loadedKey !== item.id) {
    throw new Error('No YouTube video is loaded.');
  }
  if (!youtubePipSupported()) throw new Error('Picture-in-picture is not supported.');
  if (ytPip) return;
  const mainFrame = ytFrame;
  const win = await requestYouTubePipWindow(480, 270);
  if (!ytFrame || ytFrame !== mainFrame || currentEngine !== 'youtube' || loadedKey !== item.id) {
    try {
      win.close();
    } catch {
      // ignore
    }
    return;
  }
  const doc = win.document;
  try {
    doc.title = `Veena — ${item.title || 'Picture-in-picture'}`;
  } catch {
    // ignore
  }
  doc.documentElement.style.cssText = 'margin:0;width:100%;height:100%;background:#000;overflow:hidden';
  doc.body.style.cssText = 'margin:0;width:100%;height:100%;background:#000;overflow:hidden';
  const style = doc.createElement('style');
  style.textContent = 'html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:#000}';
  doc.head.appendChild(style);
  const pipFrame = buildYouTubeFrame(item, false, { controls: true, start: position });
  const relay = (ev) => {
    if (!ytPip || ytPip.win !== win || ev.source !== ytPip.frame.contentWindow) return;
    onYouTubeMessage({ source: ev.source, origin: ev.origin, data: ev.data });
  };
  const pip = { win, frame: pipFrame, mainFrame, itemId: item.id, relay, onHide: null };
  pip.onHide = () => {
    if (ytPip === pip) closeYtPip();
  };
  win.addEventListener('message', relay);
  win.addEventListener('pagehide', pip.onHide);
  ytPip = pip;
  ytFrame = pipFrame;
  doc.body.appendChild(pipFrame);
  startYtListening(pipFrame);
  try {
    ytSendTo(mainFrame, 'pauseVideo');
  } catch {
    // ignore
  }
  if (state) renderHeroInfo();
}

function setPipEnabled(enabled) {
  pipEnabled = Boolean(enabled);
  try {
    localStorage.setItem(PIP_STORE_KEY, pipEnabled ? '1' : '0');
  } catch {
    // Ignore storage errors; the setting still applies to this page.
  }
  const media = directEl();
  if (media) media.disablePictureInPicture = !pipEnabled;
  if (!pipEnabled) {
    if (ytPip) closeYtPip();
    if (document.pictureInPictureElement && document.pictureInPictureElement === media) {
      document.exitPictureInPicture().catch(() => {});
    }
  }
  const sw = $('settings-pip');
  if (sw) sw.setAttribute('aria-checked', pipEnabled ? 'true' : 'false');
  if (state) renderHeroInfo();
}

async function togglePictureInPicture() {
  if (!pipEnabled) {
    showToast('Picture-in-picture is off in Settings.', 'error');
    return;
  }
  if (currentEngine === 'youtube') {
    if (ytPip) {
      closeYtPip();
      return;
    }
    if (!youtubePipSupported()) {
      showToast('Picture-in-picture is not available in this browser.', 'error');
      return;
    }
    if (!ytFrame || loadedKey == null) {
      showToast('Start a YouTube video to use picture-in-picture.', 'error');
      return;
    }
    try {
      await openYouTubePip();
    } catch {
      showToast('Picture-in-picture is not available for this video.', 'error');
    }
    return;
  }
  if (!pipSupported()) {
    showToast('Picture-in-picture is not available in this browser.', 'error');
    return;
  }
  const media = directEl();
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
      return;
    }
    if (currentEngine !== 'direct' || loadedKey == null) {
      showToast('Start a video track to use picture-in-picture.', 'error');
      return;
    }
    const cur = getCurrentItem();
    if (cur && !shouldShowVideo(cur.item)) {
      videoOverride = { itemId: cur.item.id, show: true };
      renderHeroInfo();
    }
    await media.requestPictureInPicture();
  } catch {
    showToast('Picture-in-picture is not available for this video.', 'error');
  }
}

// ---- Direct media element ----
function createDirect(item, autoplay) {
  destroyYouTube();
  destroySoundCloud();
  destroySpotify();
  currentEngine = 'direct';
  const media = directEl();
  $('video-holder').appendChild(media);
  media.controls = false;
  media.disablePictureInPicture = !pipEnabled;
  media.volume = Math.max(0, Math.min(1, volume));
  media.muted = muted;
  const token = item.id;
  const start = (src) => {
    if (loadedKey !== token || !src) return;
    media.src = src;
    media.load();
    const playNow = () => {
      if (!autoplay) return;
      media.play().catch(() => {
        // Autoplay can be blocked when the page was opened without a gesture.
        // Keep the queue playing and retry after a click, key press or timer.
        if (state?.queue?.isPlaying) notifyPlayBlocked(token);
      });
    };
    const resumeAt = takePendingResumeSeek();
    if (resumeAt > 0) {
      media.addEventListener(
        'loadedmetadata',
        () => {
          if (loadedKey !== token) return;
          const max = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
          try {
            media.currentTime = max > 0 ? Math.min(resumeAt, Math.max(0, max - 0.5)) : resumeAt;
          } catch {
            // ignore
          }
          position = media.currentTime || resumeAt;
          updateProgressUi();
          playNow();
        },
        { once: true }
      );
    } else {
      playNow();
    }
  };
  const fallback = isLocalMediaItem(item) ? '' : mediaAbsoluteUrl(item.playUrl || item.url);
  if (item.offline) {
    offlineObjectUrl(item)
      .then((cached) => start(cached || fallback))
      .catch(() => start(fallback));
  } else {
    start(fallback);
  }
}

function loadItem(item, autoPlay) {
  endPlaySession(false);
  const engine = engineFor(item);
  currentEngine = engine;
  loadedKey = item.id;
  endedKey = null;
  nearEndCount = 0;
  playStallTicks = 0;
  playBlockedHintKey = '';
  clearEndTimer();
  let startAt = 0;
  if (resumeCandidate) {
    const candidate = resumeCandidate;
    resumeCandidate = null;
    const max = Number(item.duration) || 0;
    if (candidate.itemId === item.id && candidate.position > 1 && (!max || candidate.position < max - 1.5)) {
      startAt = candidate.position;
    }
  }
  pendingResumeSeek = startAt;
  position = startAt;
  lastRelative = null;
  duration = Number(item.duration) || 0;
  const note = $('playback-note');
  note.hidden = true;
  delete note.dataset.itemId;

  const adopted = takePreload(item, engine);
  destroyYouTube();
  destroySoundCloud();
  destroySpotify();
  if (!adopted) clearPreload();
  const dm = directEl();
  try {
    dm.pause();
  } catch {
    // ignore
  }
  if (engine === 'youtube') {
    if (adopted) adoptYouTube(item, adopted);
    else createYouTube(item, autoPlay);
  } else if (engine === 'soundcloud') {
    if (adopted) adoptSoundCloud(item, adopted);
    else createSoundCloud(item, autoPlay);
  } else if (engine === 'spotify') {
    if (adopted) adoptSpotify(item, adopted);
    else createSpotify(item, autoPlay);
  } else {
    createDirect(item, autoPlay);
  }

  applyVolumeToEngine();
  updateProgressUi();
  renderHeroInfo();
  scheduleAutoPreload();
}

function playEngine() {
  if (!loadedKey) return;
  // A resume seek is still pending for the fresh engine; its ready handler
  // seeks and then starts playback, so do not start from zero now.
  if (pendingResumeSeek > 0) return;
  endedKey = null;
  nearEndCount = 0;
  const restart = duration > 0 && position >= duration - 0.75;
  if (currentEngine === 'youtube') {
    if (restart) ytSendCommand('seekTo', [0, true]);
    ytSendCommand('playVideo');
  } else if (currentEngine === 'soundcloud') {
    if (restart) scSend('seekTo', 0);
    scSend('play');
  } else if (currentEngine === 'spotify') {
    if (restart) spSend('seek', { value: 0 });
    spSend('play');
  } else if (currentEngine === 'direct') {
    const m = directEl();
    if (restart) {
      try {
        m.currentTime = 0;
      } catch {
        // ignore
      }
    }
    m.play().catch(() => {});
  }
}

function pauseEngine() {
  if (currentEngine === 'youtube') ytSendCommand('pauseVideo');
  else if (currentEngine === 'soundcloud') scSend('pause');
  else if (currentEngine === 'spotify') spSend('pause');
  else if (currentEngine === 'direct') {
    try {
      directEl().pause();
    } catch {
      // ignore
    }
  }
}

function applyVolumeToEngine() {
  const pct = Math.round(effectiveVolume() * 100);
  if (currentEngine === 'youtube' && ytFrame) {
    ytSendCommand('setVolume', [pct]);
    ytSendCommand(pct === 0 ? 'mute' : 'unMute');
  } else if (currentEngine === 'soundcloud' && scFrame) {
    scSend('setVolume', pct);
  } else if (currentEngine === 'direct') {
    const m = directEl();
    m.volume = Math.max(0, Math.min(1, volume));
    m.muted = muted;
  }
}

async function seekTo(seconds) {
  const target = Math.max(0, Number(seconds) || 0);
  position = target;
  lastRelative = null;
  endedKey = null;
  nearEndCount = 0;
  pendingResumeSeek = 0;
  updateProgressUi();
  if (currentEngine === 'youtube') ytSendCommand('seekTo', [target, true]);
  else if (currentEngine === 'soundcloud') {
    if (scReady) scSend('seekTo', Math.round(target * 1000));
    else scPendingSeek = target;
  } else if (currentEngine === 'spotify') {
    spSend('seek', { value: target });
  } else if (currentEngine === 'direct') {
    try {
      directEl().currentTime = target;
    } catch {
      // ignore
    }
  }
}

function handlePlaybackError(message) {
  const note = $('playback-note');
  const cur = getCurrentItem();
  note.dataset.itemId = cur?.item.id || '';
  note.hidden = false;
  note.innerHTML = `${icon('warning')}<span>${esc(message)}</span>`;
}

async function handleTrackEnded() {
  if (advancing || !state) return;
  const cur = getCurrentItem();
  if (!cur) return;
  if (endedKey === cur.item.id) return;
  endedKey = cur.item.id;
  endPlaySession(true);
  if (state.queue.repeat === 'one' && !state.queue.nextUp) {
    endedKey = null;
    nearEndCount = 0;
    if (currentEngine === 'youtube') {
      ytSendCommand('seekTo', [0, true]);
      ytSendCommand('playVideo');
    } else if (currentEngine === 'soundcloud') {
      scSend('seekTo', 0);
      scSend('play');
    } else if (currentEngine === 'spotify') {
      spSend('seek', { value: 0 });
      spSend('play');
    } else if (currentEngine === 'direct') {
      const m = directEl();
      try {
        m.currentTime = 0;
      } catch {
        // ignore
      }
      m.play().catch(() => {});
    }
    position = 0;
    lastRelative = null;
    updateProgressUi();
    return;
  }
  advancing = true;
  try {
    const res = await coreCall('queue:next', { manual: false });
    if (res?.state) applyState(res.state);
    if (res?.ended) {
      endedKey = null;
      position = 0;
      lastRelative = null;
      clearStoredPlayback();
      updateProgressUi();
      const q = state?.queue;
      let added = 0;
      if (q?.radio) added = await refillRecommendations('radio', { limit: 8, advance: true });
      else if (q?.playlistId && recommendAutoplayEnabled()) {
        added = await refillRecommendations('playlist', { playlistId: q.playlistId, limit: 8, advance: true });
      }
      if (added > 0) endedKey = null;
    }
  } catch (err) {
    endedKey = null;
    showToast(err?.message || 'Could not advance the queue.', 'error');
  } finally {
    advancing = false;
  }
}

function clearPlayRetries() {
  for (const timer of playRetryTimers) clearTimeout(timer);
  playRetryTimers = [];
}

// Remote controls (CLI, second tab) can set the queue to playing before an
// iframe engine has finished loading and is ready for commands. Retry the
// start a few times so playback begins without another state change.
function schedulePlayRetries() {
  clearPlayRetries();
  if (!state?.queue?.isPlaying || !loadedKey) return;
  const key = loadedKey;
  for (const delay of [300, 700, 1400, 2400, 4000, 6500]) {
    const timer = setTimeout(() => {
      if (!state?.queue?.isPlaying || loadedKey !== key || advancing) return;
      if (currentEngine === 'direct') {
        const media = directEl();
        if (media && !media.paused) return;
      }
      playEngine();
    }, delay);
    playRetryTimers.push(timer);
  }
}

function reportPlaybackProgress(force = false) {
  if (!mediaBaseUrl || !/^https?:\/\//i.test(mediaBaseUrl)) return;
  if (seeking) return;
  const cur = getCurrentItem();
  const itemId = cur?.item?.id || '';
  const now = Date.now();
  if (!force && now - lastProgressReportAt < 900) return;
  lastProgressReportAt = now;
  const payload = {
    itemId,
    position: itemId ? Math.max(0, Number(position) || 0) : 0,
    duration: itemId ? Math.max(0, Number(duration) || Number(cur.item.duration) || 0) : 0,
    playing: Boolean(itemId && state?.queue?.isPlaying),
  };
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = currentMediaToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    fetch(`${mediaBaseUrl}/api/playback`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Progress reporting is optional.
  }
}

function syncPlayback() {
  playStallTicks = 0;
  const cur = getCurrentItem();
  if (!cur) {
    clearPlayRetries();
    if (loadedKey || currentEngine || preload.itemId) {
      endPlaySession(false);
      clearPreload();
      destroyYouTube();
      destroySoundCloud();
      destroySpotify();
      const dm = directEl();
      try {
        dm.pause();
        dm.removeAttribute('src');
        dm.load();
      } catch {
        // ignore
      }
      hiddenHost().appendChild(dm);
      $('video-holder').textContent = '';
      $('spotify-holder').textContent = '';
      $('art-stage').classList.remove('video-mode', 'spotify-mode');
      currentEngine = null;
      loadedKey = null;
      endedKey = null;
      duration = 0;
      position = 0;
      lastRelative = null;
      updateProgressUi();
      renderHeroControls();
    }
    clearPlayRetries();
    updateDocumentTitle();
    reportPlaybackProgress(true);
    return;
  }
  const item = cur.item;
  const engine = engineFor(item);
  const playing = Boolean(state.queue?.isPlaying);
  if (loadedKey !== item.id || currentEngine !== engine) {
    loadItem(item, playing);
  } else if (playing) {
    playEngine();
  } else {
    pauseEngine();
    progressPlaySession();
  }
  if (playing) schedulePlayRetries();
  else clearPlayRetries();
  scheduleEndTimer();
  scheduleAutoPreload(50);
  updateDocumentTitle();
  reportPlaybackProgress(true);
}

function updateDocumentTitle() {
  const cur = getCurrentItem();
  document.title = cur ? `${state.queue.isPlaying ? '▶ ' : ''}${cur.item.title} — Veena` : 'Veena — Player';
}

// ---------------------------------------------------------------------------
// Listening history for Veena Recap (best effort, never blocks playback)
// ---------------------------------------------------------------------------

function localDateStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function beginPlaySession(item) {
  const now = new Date();
  const curEntry = getCurrentQueueEntry();
  const playIdPromise = coreCall('history:start', {
    itemId: item.id,
    playlistId: curEntry?.playlistId || state?.queue?.playlistId || null,
    hour: now.getHours(),
    weekday: now.getDay(),
    localDate: localDateStr(now),
  })
    .then((res) => res?.playId || null)
    .catch(() => null);
  playSession = { itemId: item.id, playIdPromise, lastPos: null, listened: 0, lastSent: 0, finished: false };
}

async function sendPlayUpdate(session, op, completed) {
  try {
    const playId = await session.playIdPromise;
    if (!playId) return;
    const listened = Math.max(0, Number(session.listened) || 0);
    if (op === 'finish') {
      if (session.finished) return;
      session.finished = true;
      await coreCall('history:finish', { playId, listenedSeconds: listened, completed: Boolean(completed) });
    } else if (listened - session.lastSent >= 0.75) {
      session.lastSent = listened;
      await coreCall('history:progress', { playId, listenedSeconds: listened });
    }
  } catch {
    // Listening stats are best effort and must never disturb playback.
  }
}

function progressPlaySession() {
  if (!playSession) return Promise.resolve();
  return sendPlayUpdate(playSession, 'progress', false);
}

function endPlaySession(completed = false) {
  const session = playSession;
  playSession = null;
  if (session) sendPlayUpdate(session, 'finish', completed);
}

function notePlaybackPosition(posSeconds) {
  if (advancing || !state?.queue?.isPlaying || !loadedKey) return;
  if (!Number.isFinite(posSeconds) || posSeconds < 0) return;
  const cur = getCurrentItem();
  if (!cur) return;
  if (!playSession || playSession.itemId !== cur.item.id) {
    endPlaySession(false);
    beginPlaySession(cur.item);
    playSession.lastPos = posSeconds;
    return;
  }
  if (playSession.lastPos == null) {
    playSession.lastPos = posSeconds;
    return;
  }
  const delta = posSeconds - playSession.lastPos;
  playSession.lastPos = posSeconds;
  // Count real forward playback only; ignore seeks and loops.
  if (delta > 0.01 && delta <= 5) playSession.listened += delta;
}

const MOBILE_TABS = ['now', 'playlists', 'playback'];

function isMobileView() {
  return window.matchMedia('(max-width: 820px)').matches;
}

function setMobileTab(tab) {
  const app = document.querySelector('.app');
  if (!app || !MOBILE_TABS.includes(tab)) return;
  for (const name of MOBILE_TABS) app.classList.toggle(`mtab-${name}`, name === tab);
  for (const btn of document.querySelectorAll('.mnav-btn[data-mtab]')) {
    const active = btn.dataset.mtab === tab;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
}

function openMoreSheet() {
  const dlg = $('more-dialog');
  if (!dlg || dlg.open) return;
  // On mobile, keep the bottom navigation visible and usable.
  if (isMobileView()) dlg.show();
  else dlg.showModal();
}

function closeMoreSheet() {
  const dlg = $('more-dialog');
  if (dlg?.open) dlg.close();
}

const COLOR_TARGET_LABELS = {
  'settings-color1': 'Color 1',
  'settings-colorMid': 'Color 2',
  'settings-color2': 'Color 3',
};
const COLOR_PRESETS = ['#ff9a3d', '#ff3d8b', '#7b5cff', '#ffd166', '#ff6b6b', '#34d399', '#3ab7ff', '#f5f3ff'];
let colorPicker = null; // { targetId, label, h, s, v, original }

function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}

function normalizeHexInput(value) {
  const raw = String(value || '').trim();
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
  if (!m) return null;
  let hex = m[1].toLowerCase();
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return `#${hex}`;
}

function hexToRgb(hex) {
  const clean = normalizeHexInput(hex);
  if (!clean) return null;
  const n = parseInt(clean.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r, g, b) {
  const to = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

function rgbToHsv(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToRgb(h, s, v) {
  const hh = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function pickerHex() {
  if (!colorPicker) return '#000000';
  const rgb = hsvToRgb(colorPicker.h, colorPicker.s, colorPicker.v);
  return rgbToHex(rgb.r, rgb.g, rgb.b);
}

function updateColorControl(targetId, hex) {
  const input = $(targetId);
  if (input) input.value = hex;
  const chip = document.querySelector(`[data-color-chip="${targetId}"]`);
  if (chip) chip.style.background = hex;
  const label = document.querySelector(`[data-color-hex="${targetId}"]`);
  if (label) label.textContent = hex;
}

function paintColorPicker(updateHex = true) {
  if (!colorPicker) return;
  const hex = pickerHex();
  const sv = $('color-picker-sv');
  const hue = $('color-picker-hue');
  const svThumb = $('color-picker-sv-thumb');
  const hueThumb = $('color-picker-hue-thumb');
  if (sv) {
    sv.style.setProperty('--cp-hue', String(Math.round(colorPicker.h)));
    sv.setAttribute('aria-valuenow', String(Math.round(colorPicker.s * 100)));
    sv.setAttribute('aria-valuetext', `Saturation ${Math.round(colorPicker.s * 100)}%, brightness ${Math.round(colorPicker.v * 100)}%`);
  }
  if (svThumb) {
    svThumb.style.left = `${colorPicker.s * 100}%`;
    svThumb.style.top = `${(1 - colorPicker.v) * 100}%`;
    svThumb.style.background = hex;
  }
  if (hue) {
    hue.setAttribute('aria-valuenow', String(Math.round(colorPicker.h)));
    hue.setAttribute('aria-valuetext', `${Math.round(colorPicker.h)} degrees`);
  }
  if (hueThumb) hueThumb.style.left = `${(colorPicker.h / 360) * 100}%`;
  const cur = $('color-picker-cur');
  if (cur) cur.style.background = hex;
  const prev = $('color-picker-prev');
  if (prev) prev.style.background = colorPicker.original;
  const title = $('color-picker-title');
  if (title) title.textContent = colorPicker.label;
  const hexInput = $('color-picker-hex');
  if (hexInput && updateHex) hexInput.value = hex;
}

function applyPickerColor(updateHex = true) {
  if (!colorPicker) return;
  const hex = pickerHex();
  paintColorPicker(updateHex);
  updateColorControl(colorPicker.targetId, hex);
  applySettingsDraft();
  saveAppearance();
}

function setPickerColor(hex, updateHex = true) {
  if (!colorPicker) return;
  const rgb = hexToRgb(hex);
  if (!rgb) return;
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
  colorPicker.h = hsv.h;
  colorPicker.s = hsv.s;
  colorPicker.v = hsv.v;
  applyPickerColor(updateHex);
}

function positionColorPicker(anchor) {
  const pop = $('color-picker');
  if (!pop || !anchor) return;
  const ar = anchor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  const margin = 10;
  const left = Math.min(window.innerWidth - pr.width - margin, Math.max(margin, ar.left));
  let top = ar.bottom + 8;
  if (top + pr.height > window.innerHeight - margin) top = Math.max(margin, ar.top - pr.height - 8);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function closeColorPicker() {
  const pop = $('color-picker');
  if (!pop || pop.hidden) return false;
  pop.hidden = true;
  if (colorPicker) {
    const trigger = document.querySelector(`.settings-color-btn[data-color-target="${colorPicker.targetId}"]`);
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
  colorPicker = null;
  return true;
}

function openColorPicker(targetId, anchor) {
  const input = $(targetId);
  if (!input) return;
  const startHex = normalizeHexInput(input.value) || '#000000';
  const rgb = hexToRgb(startHex);
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
  closeColorPicker();
  closeFontMenu();
  colorPicker = {
    targetId,
    label: COLOR_TARGET_LABELS[targetId] || 'Color',
    h: hsv.h,
    s: hsv.s,
    v: hsv.v,
    original: startHex,
  };
  const pop = $('color-picker');
  pop.hidden = false;
  if (anchor) anchor.setAttribute('aria-expanded', 'true');
  paintColorPicker(true);
  positionColorPicker(anchor);
}

function bindColorDrag(el, onMove) {
  if (!el) return;
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button != null && ev.button !== 0) return;
    ev.preventDefault();
    try {
      el.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    const move = (e) => onMove(e.clientX, e.clientY);
    move(ev.clientX, ev.clientY);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}

function initColorPickerControls() {
  const presets = $('color-picker-presets');
  if (presets) {
    presets.innerHTML = COLOR_PRESETS.map(
      (hex) => `<button type="button" class="cp-preset" data-preset="${hex}" title="${hex}" aria-label="Use color ${hex}" style="background:${hex}"></button>`
    ).join('');
    presets.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-preset]');
      if (btn && colorPicker) setPickerColor(btn.dataset.preset, true);
    });
  }
  bindColorDrag($('color-picker-sv'), (x, y) => {
    if (!colorPicker) return;
    const r = $('color-picker-sv').getBoundingClientRect();
    colorPicker.s = clamp01((x - r.left) / r.width);
    colorPicker.v = 1 - clamp01((y - r.top) / r.height);
    applyPickerColor(true);
  });
  bindColorDrag($('color-picker-hue'), (x) => {
    if (!colorPicker) return;
    const r = $('color-picker-hue').getBoundingClientRect();
    colorPicker.h = clamp01((x - r.left) / r.width) * 360;
    applyPickerColor(true);
  });
  const hexInput = $('color-picker-hex');
  if (hexInput) {
    hexInput.addEventListener('input', () => {
      if (!colorPicker) return;
      const hex = normalizeHexInput(hexInput.value);
      if (hex) setPickerColor(hex, false);
    });
    hexInput.addEventListener('change', () => {
      if (!colorPicker) return;
      const hex = normalizeHexInput(hexInput.value);
      if (hex) setPickerColor(hex, true);
      else hexInput.value = pickerHex();
    });
    hexInput.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      hexInput.blur();
    });
  }
  $('color-picker-done')?.addEventListener('click', closeColorPicker);
  const sv = $('color-picker-sv');
  if (sv) {
    sv.addEventListener('keydown', (ev) => {
      if (!colorPicker) return;
      const step = ev.shiftKey ? 0.1 : 0.04;
      if (ev.key === 'ArrowLeft') colorPicker.s = clamp01(colorPicker.s - step);
      else if (ev.key === 'ArrowRight') colorPicker.s = clamp01(colorPicker.s + step);
      else if (ev.key === 'ArrowUp') colorPicker.v = clamp01(colorPicker.v + step);
      else if (ev.key === 'ArrowDown') colorPicker.v = clamp01(colorPicker.v - step);
      else return;
      ev.preventDefault();
      applyPickerColor(true);
    });
  }
  const hue = $('color-picker-hue');
  if (hue) {
    hue.addEventListener('keydown', (ev) => {
      if (!colorPicker) return;
      const step = ev.shiftKey ? 20 : 5;
      if (ev.key === 'ArrowLeft') colorPicker.h = (((colorPicker.h - step) % 360) + 360) % 360;
      else if (ev.key === 'ArrowRight') colorPicker.h = (colorPicker.h + step) % 360;
      else return;
      ev.preventDefault();
      applyPickerColor(true);
    });
  }
}

function closeFontMenu() {
  const menu = $('settings-font-menu');
  if (!menu || menu.hidden) return false;
  menu.hidden = true;
  $('settings-font-btn')?.setAttribute('aria-expanded', 'false');
  return true;
}

function openFontMenu() {
  const menu = $('settings-font-menu');
  if (!menu) return;
  closeColorPicker();
  menu.hidden = false;
  $('settings-font-btn')?.setAttribute('aria-expanded', 'true');
}

function syncFontControl(font) {
  const key = Object.prototype.hasOwnProperty.call(UI_FONTS, font) ? font : DEFAULT_APPEARANCE.font;
  const hidden = $('settings-font');
  if (hidden) hidden.value = key;
  const value = $('settings-font-value');
  if (value) {
    value.textContent = UI_FONTS[key].label;
    value.style.fontFamily = UI_FONTS[key].family;
  }
  const menu = $('settings-font-menu');
  if (menu) {
    for (const opt of menu.querySelectorAll('[data-font]')) {
      const on = opt.dataset.font === key;
      opt.setAttribute('aria-selected', on ? 'true' : 'false');
      opt.classList.toggle('selected', on);
    }
  }
}

function syncSizeSlider(value) {
  const slider = $('settings-ui-size');
  if (!slider) return;
  const min = Number(slider.min) || 85;
  const max = Number(slider.max) || 125;
  const pct = max > min ? ((Number(value) - min) / (max - min)) * 100 : 0;
  slider.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
}

function readAppearanceControls() {
  return {
    gradientColor1: $('settings-color1').value,
    gradientColorMid: $('settings-colorMid').value,
    gradientColor2: $('settings-color2').value,
    uiSize: Number($('settings-ui-size').value) || DEFAULT_APPEARANCE.uiSize,
    font: $('settings-font').value,
  };
}

function syncSettingsControls(appearance) {
  const a = appearance || applyAppearance(state?.settings || {});
  updateColorControl('settings-color1', a.gradientColor1);
  updateColorControl('settings-colorMid', a.gradientColorMid);
  updateColorControl('settings-color2', a.gradientColor2);
  $('settings-ui-size').value = String(a.uiSize);
  $('settings-ui-size-value').textContent = `${a.uiSize}%`;
  syncSizeSlider(a.uiSize);
  syncFontControl(a.font);
  const pipSwitch = $('settings-pip');
  if (pipSwitch) pipSwitch.setAttribute('aria-checked', pipEnabled ? 'true' : 'false');
  closeColorPicker();
  closeFontMenu();
}

function applySettingsDraft() {
  const applied = applyAppearance(readAppearanceControls());
  $('settings-ui-size-value').textContent = `${applied.uiSize}%`;
  syncSizeSlider(applied.uiSize);
}

const saveAppearance = debounce(async () => {
  try {
    const res = await coreCall('settings:setAppearance', readAppearanceControls());
    if (res?.state) state = res.state;
  } catch (err) {
    showToast(err?.message || 'Could not save settings.', 'error');
  }
}, 180);

function updateMediaBase() {
  if (serverInfo?.platform === 'extension') {
    mediaBaseUrl = serverInfo.enabled && serverInfo.url ? String(serverInfo.url).replace(/\/+$/, '') : '';
  } else {
    mediaBaseUrl = /^https?:$/.test(location.protocol) ? location.origin : '';
  }
}

function savedServerList() {
  const list = serverInfo?.servers;
  return Array.isArray(list) ? list.filter((u) => typeof u === 'string' && u) : [];
}

function renderServerSaved() {
  const savedEl = $('server-saved-list');
  if (!savedEl) return;
  const servers = savedServerList();
  const current = serverInfo?.enabled ? String(serverInfo.url || '').replace(/\/+$/, '') : '';
  if (!servers.length) {
    savedEl.hidden = true;
    savedEl.innerHTML = '';
    return;
  }
  savedEl.hidden = false;
  savedEl.innerHTML =
    '<span class="server-saved-label">Saved servers</span>' +
    servers
      .map((url) => {
        const active = Boolean(current) && url.replace(/\/+$/, '') === current;
        return `<button type="button" class="server-saved-btn${active ? ' active' : ''}" data-server-url="${esc(url)}" title="${esc(url)}">${icon('server')}<span class="server-saved-url">${esc(url)}</span>${active ? '<span class="server-saved-check">Active</span>' : ''}</button>`;
      })
      .join('');
}

function setServerModeUi(mode, focus = false) {
  settingsServerMode = mode === 'server' ? 'server' : 'local';
  const localAvailable = serverInfo?.localAvailable !== false;
  for (const btn of document.querySelectorAll('#server-mode [data-server-mode]')) {
    btn.setAttribute('aria-pressed', btn.dataset.serverMode === settingsServerMode ? 'true' : 'false');
  }
  const row = $('server-url-row');
  if (row) row.hidden = !localAvailable || settingsServerMode !== 'server';
  if (focus && settingsServerMode === 'server') {
    const input = $('settings-server-url');
    input?.focus({ preventScroll: true });
    input?.select?.();
  }
}

async function refreshServerControls() {
  const modeWrap = $('server-mode');
  const urlRow = $('server-url-row');
  const hint = $('settings-server-hint');
  const status = $('settings-server-status');
  const input = $('settings-server-url');
  const savedEl = $('server-saved-list');
  if (!urlRow || !status) return;
  try {
    serverInfo = await getServerInfo();
  } catch (err) {
    serverInfo = { platform: 'extension', canChange: true, localAvailable: true, enabled: false, url: '', servers: [] };
  }
  updateMediaBase();
  status.classList.remove('error', 'ok');
  if (!serverInfo.canChange) {
    if (modeWrap) modeWrap.hidden = true;
    urlRow.hidden = true;
    if (savedEl) {
      savedEl.hidden = true;
      savedEl.innerHTML = '';
    }
    if (hint) hint.textContent = 'Using this Veena server';
    status.textContent = `This page runs on your Veena server${serverInfo.url ? ` (${serverInfo.url})` : ''}. No cloud server is needed. You can also use Veena locally in the browser extension without a server.`;
    renderServerSaved();
    refreshServerAuth();
    return;
  }
  const platform = serverInfo.platform || 'extension';
  const localAvailable = serverInfo.localAvailable !== false;
  if (modeWrap) modeWrap.hidden = !localAvailable;
  if (input) input.value = serverInfo.url || '';
  setServerModeUi(serverInfo.enabled ? 'server' : 'local');
  if (!localAvailable) urlRow.hidden = false;
  if (hint) {
    if (platform === 'extension') hint.textContent = serverInfo.enabled ? 'Connected' : 'Optional — no server needed';
    else if (!localAvailable) hint.textContent = 'Connected';
    else hint.textContent = serverInfo.enabled ? 'Connected' : 'Using local server';
  }
  if (!localAvailable) {
    status.textContent = `Connected to ${serverInfo.url}. Your playlists come from this server. Enter another server address to change it.`;
    status.classList.add('ok');
  } else if (serverInfo.enabled) {
    status.textContent = `Connected to ${serverInfo.url}. Your playlists come from this server.`;
    status.classList.add('ok');
  } else if (platform === 'extension') {
    status.textContent = 'You do not need a server. Veena runs locally in this browser. Connect a server to share your library between devices.';
  } else {
    const localUrl = serverInfo.localUrl || window.location.origin;
    status.textContent = `Using the local Veena server (${localUrl}). Connect a server to share your library between devices.`;
    status.classList.add('ok');
  }
  renderServerSaved();
  refreshServerAuth();
}

function setServerAccountStatus(text, kind = '') {
  const el = $('server-account-status');
  if (!el) return;
  el.textContent = text || '';
  el.classList.remove('error', 'ok');
  if (kind === 'error') el.classList.add('error');
  else if (kind === 'ok') el.classList.add('ok');
}

function renderServerUsers(users) {
  const listEl = $('server-users-list');
  if (!listEl) return;
  const list = (Array.isArray(users) ? users : []).filter((u) => u && typeof u.name === 'string');
  if (!list.length) {
    listEl.innerHTML = '<span class="server-note">No users yet.</span>';
    return;
  }
  listEl.innerHTML = list
    .map((u) => {
      const tag = u.isAdmin ? '<span class="server-user-tag">Admin</span>' : '';
      const remove = u.isAdmin
        ? ''
        : `<button type="button" class="btn ghost small" data-remove-user="${esc(u.name)}">Remove</button>`;
      return `<div class="server-user-row"><span class="server-user-name">${esc(u.name)}${tag}</span>${remove}</div>`;
    })
    .join('');
}

async function refreshServerAuth() {
  const wrap = $('server-account');
  if (!wrap) return;
  const connected = Boolean(serverInfo && (serverInfo.platform !== 'extension' || serverInfo.enabled));
  if (!connected) {
    wrap.hidden = true;
    serverAuthState = null;
    return;
  }
  wrap.hidden = false;
  const loginEl = $('server-login');
  const signedEl = $('server-signed-in');
  const head = $('server-account-head');
  const adminBlock = $('server-admin-block');
  setServerAccountStatus('');
  let authState = null;
  try {
    authState = await getAuthState();
  } catch (err) {
    authState = { authenticated: false, user: null, authRequired: true };
    setServerAccountStatus(err?.message || 'Could not check the server account.', 'error');
  }
  serverAuthState = authState;
  if (!authState?.authenticated || !authState.user) {
    if (head) head.textContent = 'Sign in';
    if (loginEl) loginEl.hidden = false;
    if (signedEl) signedEl.hidden = true;
    if (adminBlock) adminBlock.hidden = true;
    return;
  }
  const user = authState.user;
  if (loginEl) loginEl.hidden = true;
  if (signedEl) signedEl.hidden = false;
  if (head) head.textContent = user.isAdmin ? 'Admin account' : 'Your account';
  const label = $('server-account-user-label');
  if (label) label.textContent = `Signed in as ${user.name}${user.isAdmin ? ' (admin)' : ''}`;
  const passLabel = $('server-pass-label');
  if (passLabel) passLabel.textContent = user.hasPassword ? 'Change password' : 'Set password';
  const current = $('server-pass-current');
  if (current) {
    current.hidden = !user.hasPassword;
    current.value = '';
  }
  const next = $('server-pass-new');
  if (next) next.value = '';
  if (adminBlock) adminBlock.hidden = !user.isAdmin;
  if (user.isAdmin) {
    try {
      const users = await listServerUsers();
      renderServerUsers(users);
    } catch (err) {
      setServerAccountStatus(err?.message || 'Could not load users.', 'error');
    }
  }
}

async function serverLoginFromSettings() {
  const userInput = $('server-login-user');
  const passInput = $('server-login-pass');
  const username = userInput?.value.trim() || '';
  const password = passInput?.value || '';
  if (!username) {
    setServerAccountStatus('Enter your user name.', 'error');
    userInput?.focus();
    return;
  }
  setServerAccountStatus('Signing in…');
  try {
    await loginServer(username, password);
    setServerAccountStatus('Signed in.', 'ok');
    window.location.reload();
  } catch (err) {
    setServerAccountStatus(err?.message || 'Could not sign in.', 'error');
  }
}

async function serverLogoutFromSettings() {
  try {
    await logoutServer();
    window.location.reload();
  } catch (err) {
    setServerAccountStatus(err?.message || 'Could not sign out.', 'error');
  }
}

async function serverChangePasswordFromSettings() {
  const current = $('server-pass-current');
  const next = $('server-pass-new');
  const newPassword = next?.value || '';
  if (!newPassword) {
    setServerAccountStatus('Enter a new password.', 'error');
    next?.focus();
    return;
  }
  setServerAccountStatus('Saving password…');
  try {
    const res = await changeServerPassword(!current?.hidden ? current?.value || '' : '', newPassword);
    if (res?.token) {
      setServerAccountStatus('Password set.', 'ok');
      window.location.reload();
      return;
    }
    setServerAccountStatus('Password changed.', 'ok');
    refreshServerAuth();
  } catch (err) {
    setServerAccountStatus(err?.message || 'Could not change the password.', 'error');
  }
}

async function serverAddUserFromSettings() {
  const userInput = $('server-new-user');
  const passInput = $('server-new-pass');
  const username = userInput?.value.trim() || '';
  const password = passInput?.value || '';
  if (!username || !password) {
    setServerAccountStatus('Enter a user name and a password.', 'error');
    (username ? passInput : userInput)?.focus();
    return;
  }
  setServerAccountStatus('Adding user…');
  try {
    const res = await addServerUser(username, password);
    if (userInput) userInput.value = '';
    if (passInput) passInput.value = '';
    renderServerUsers(res?.users || (await listServerUsers()));
    setServerAccountStatus('User added.', 'ok');
  } catch (err) {
    setServerAccountStatus(err?.message || 'Could not add the user.', 'error');
  }
}

async function serverRemoveUserFromSettings(name) {
  const ok = await confirmAction({
    title: 'Remove user',
    text: `Remove the user “${name}” and their library? This cannot be undone.`,
    okText: 'Remove',
  });
  if (!ok) return;
  try {
    const res = await removeServerUser(name);
    renderServerUsers(res?.users || (await listServerUsers()));
    setServerAccountStatus('User removed.', 'ok');
  } catch (err) {
    setServerAccountStatus(err?.message || 'Could not remove the user.', 'error');
  }
}

async function connectServerFromSettings() {
  const input = $('settings-server-url');
  const status = $('settings-server-status');
  const btn = $('settings-server-connect');
  if (!input || !status) return;
  const rawUrl = input.value.trim();
  if (!rawUrl) {
    status.textContent = 'Enter the server URL, for example https://veena.example.ts.net.';
    status.classList.add('error');
    status.classList.remove('ok');
    input.focus();
    return;
  }
  const oldLabel = btn?.textContent || 'Connect';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Connecting…';
  }
  status.textContent = 'Checking the server…';
  status.classList.remove('error', 'ok');
  try {
    const tested = await testServer(rawUrl);
    const res = await saveServerConfig({ enabled: true, url: tested?.url || rawUrl });
    const url = res?.url || tested?.url || rawUrl;
    serverInfo = {
      ...(serverInfo || { canChange: true, localAvailable: true }),
      enabled: true,
      url,
      servers: Array.isArray(res?.servers) ? res.servers : serverInfo?.servers || [],
    };
    updateMediaBase();
    input.value = url;
    const hint = $('settings-server-hint');
    if (hint) hint.textContent = 'Connected';
    status.textContent = `Connected to ${url}. Your playlists come from this server.`;
    status.classList.add('ok');
    renderServerSaved();
    refreshServerAuth();
    try {
      const snap = await coreCall('snapshot');
      if (snap?.state) applyState(snap.state);
    } catch {
      // The background also sends the connected state.
    }
    showToast(`Connected to ${url}`);
  } catch (err) {
    status.textContent = err?.message || 'Could not connect to the server.';
    status.classList.add('error');
    status.classList.remove('ok');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = oldLabel;
    }
  }
}

async function useLocalServerFromSettings() {
  const status = $('settings-server-status');
  const oldUrl = serverInfo?.url || $('settings-server-url')?.value.trim() || '';
  try {
    const res = await saveServerConfig({ enabled: false, url: oldUrl });
    serverInfo = {
      ...(serverInfo || { canChange: true, localAvailable: true }),
      enabled: false,
      url: res?.url ?? oldUrl,
      servers: Array.isArray(res?.servers) ? res.servers : serverInfo?.servers || [],
    };
    updateMediaBase();
    const hint = $('settings-server-hint');
    if (serverInfo.platform === 'extension') {
      if (hint) hint.textContent = 'Optional — no server needed';
      if (status) {
        status.textContent = 'You do not need a server. Veena runs locally in this browser. Connect a server to share your library between devices.';
        status.classList.remove('error', 'ok');
      }
    } else {
      if (hint) hint.textContent = 'Using local server';
      if (status) {
        const localUrl = serverInfo.localUrl || window.location.origin;
        status.textContent = `Using the local Veena server (${localUrl}). Connect a server to share your library between devices.`;
        status.classList.remove('error');
        status.classList.add('ok');
      }
    }
    renderServerSaved();
    refreshServerAuth();
    try {
      const snap = await coreCall('snapshot');
      if (snap?.state) applyState(snap.state);
    } catch {
      // The background also sends the local state.
    }
    showToast(serverInfo.platform === 'extension' ? 'Using Veena locally on this device' : 'Using the local Veena server');
  } catch (err) {
    if (serverInfo?.enabled) setServerModeUi('server');
    if (status) {
      status.textContent = err?.message || 'Could not switch to local mode.';
      status.classList.add('error');
      status.classList.remove('ok');
    }
  }
}

function openSettingsDialog() {
  closeMoreSheet();
  syncSettingsControls(applyAppearance(state?.settings || {}));
  refreshServerControls();
  const dlg = $('settings-dialog');
  if (dlg && !dlg.open) dlg.showModal();
}

function closeSettingsDialog() {
  closeColorPicker();
  closeFontMenu();
  const dlg = $('settings-dialog');
  if (dlg?.open) dlg.close();
}

function applyLayout() {
  if (!state) return;
  applyAppearance(state.settings || {});
  const app = document.querySelector('.app');
  if (!app) return;
  const sw = Number(state.settings?.sidebarWidth) || 236;
  const qw = Number(state.settings?.queueWidth) || 304;
  app.style.setProperty('--sidebar-w', `${sw}px`);
  app.style.setProperty('--queue-w', `${qw}px`);
  const sidebarHidden = Boolean(state.settings?.sidebarHidden);
  const queueHidden = Boolean(state.settings?.queueHidden);
  app.classList.toggle('sidebar-hidden', sidebarHidden);
  app.classList.toggle('queue-hidden', queueHidden);
  const showSidebar = $('btn-show-sidebar');
  if (showSidebar) showSidebar.hidden = !sidebarHidden;
  const showQueue = $('btn-show-queue');
  if (showQueue) showQueue.hidden = !queueHidden;
}

function applyState(next) {
  if (!next) return;
  state = next;
  if (typeof state.settings?.volume === 'number' && document.activeElement !== $('volume')) {
    volume = state.settings.volume;
  }
  applyLayout();
  renderAll();
  syncPlayback();
  maybePrefetchRecommendations();
}

async function doOp(op, data = {}) {
  try {
    const res = await coreCall(op, data);
    if (res?.state) applyState(res.state);
    return res;
  } catch (err) {
    showToast(err?.message || 'Action failed.', 'error');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Player actions
// ---------------------------------------------------------------------------

const saveVolume = debounce(() => {
  coreCall('settings:setVolume', { volume })
    .then((res) => {
      if (res?.state && state) state = res.state;
    })
    .catch(() => {});
}, 200);

function setVolumeFromSlider(pct) {
  volume = Math.max(0, Math.min(1, pct / 100));
  if (volume > 0) muted = false;
  if (state) state.settings.volume = volume;
  applyVolumeToEngine();
  updateVolumeUi();
  saveVolume();
}

function toggleMute() {
  muted = !muted;
  applyVolumeToEngine();
  updateVolumeUi();
}

async function togglePlay() {
  if (!state) return;
  const cur = getCurrentItem();
  if (!cur) {
    if ((state.queue.itemIds?.length || state.queue.extra?.length) && !state.queue.isPlaying) {
      await doOp('queue:setPlaying', { playing: true });
      return;
    }
    const pl = getActivePlaylist();
    if (!pl) {
      showToast('Create a playlist and add tracks first.', 'error');
      return;
    }
    if (!pl.items.length) {
      showToast('This playlist is empty. Add tracks from search or with the Veena toolbar icon.', 'error');
      return;
    }
    if (state.queue.shuffle) await doOp('queue:shufflePlay', { playlistId: pl.id });
    else await doOp('queue:set', { playlistId: pl.id });
    return;
  }
  await doOp('queue:setPlaying', { playing: !state.queue.isPlaying });
}

async function handlePrev() {
  const cur = getCurrentItem();
  if (cur && position > 3) {
    await seekTo(0);
    if (state.queue.isPlaying) playEngine();
    return;
  }
  await doOp('queue:prev');
}

async function playAll() {
  const pl = getActivePlaylist();
  if (!pl) return;
  if (!pl.items.length) {
    showToast('This playlist is empty.', 'error');
    return;
  }
  await doOp('queue:set', { playlistId: pl.id });
}

async function shufflePlay() {
  const pl = getActivePlaylist();
  if (!pl) return;
  if (!pl.items.length) {
    showToast('This playlist is empty.', 'error');
    return;
  }
  await doOp('queue:shufflePlay', { playlistId: pl.id });
}

async function playTrackItem(itemId) {
  const pl = getActivePlaylist();
  if (!pl) return;
  await doOp('queue:playItem', { playlistId: pl.id, itemId });
}

async function playPlaylistFrom(playlistId, itemId = null) {
  closeContextMenu();
  if (state?.activePlaylistId !== playlistId) await doOp('playlist:setActive', { id: playlistId });
  if (itemId) await doOp('queue:playItem', { playlistId, itemId });
  else await doOp('queue:set', { playlistId });
}

async function queuePlayNext(playlistId, itemId = null) {
  closeContextMenu();
  const data = { playlistId };
  if (itemId) data.itemId = itemId;
  const res = await doOp('queue:playNext', data);
  if (!res?.state) return;
  const pl = state.playlists.find((p) => p.id === playlistId);
  const item = itemId ? pl?.items.find((i) => i.id === itemId) : null;
  const label = item ? `“${item.title}”` : `“${pl?.name || 'Playlist'}”`;
  if (res.state.queue?.nextUp) showToast(`${label} will play next`);
  else showToast(`Playing ${label} now`);
}

async function playPlaylistGroup(groupId, shuffle = false) {
  closeContextMenu();
  const group = (state?.playlistGroups || []).find((g) => g.id === groupId);
  const res = await doOp('group:play', { groupId, shuffle: Boolean(shuffle) });
  if (!res?.state) return;
  const count = Number(res.count) || 0;
  showToast(
    `${shuffle ? 'Shuffling' : 'Playing'} group “${group?.name || 'Group'}” · ${count} track${count === 1 ? '' : 's'}`
  );
}

// ---------------------------------------------------------------------------
// Recommendations & My radio
// ---------------------------------------------------------------------------

function recKey(item) {
  if (!item) return '';
  const src = String(item.source || '').trim().toLowerCase();
  const sid = String(item.sourceId || '').trim().toLowerCase();
  if (sid) return `${src}|${sid}`;
  const url = String(item.url || '').trim().toLowerCase();
  if (url) return `url|${url}`;
  return `ta|${String(item.title || '').trim().toLowerCase()}|${String(item.artist || '').trim().toLowerCase()}`;
}

function recExcludeEntry(item) {
  return {
    source: item.source || '',
    sourceId: item.sourceId || '',
    url: item.url || '',
    title: item.title || '',
    artist: item.artist || '',
  };
}

const REC_STOP_TOKENS = new Set([
  'the', 'and', 'feat', 'from', 'with', 'remaster', 'remastered', 'version', 'official', 'video', 'audio',
  'lyric', 'lyrics', 'live', 'mix', 'original', 'edit', 'extended', 'radio', 'song', 'songs', 'music',
  'track', 'album', 'single',
]);

function recNorm(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function recTitleTokens(title, album = '') {
  const out = new Set();
  for (const token of recNorm(`${title || ''} ${album || ''}`).split(' ')) {
    if (token.length < 3 || REC_STOP_TOKENS.has(token)) continue;
    out.add(token);
  }
  return out;
}

function recProfileFromItems(items) {
  const artists = new Set();
  const tokens = new Set();
  const titles = new Set();
  for (const item of items || []) {
    const artist = recNorm(item?.artist);
    if (artist) artists.add(artist);
    const title = recNorm(item?.title);
    if (title) titles.add(title);
    for (const token of recTitleTokens(item?.title, item?.album)) tokens.add(token);
  }
  return { artists, tokens, titles };
}

function recArtistMatches(candidateArtist, profile) {
  const artist = recNorm(candidateArtist);
  if (!artist) return false;
  if (profile.artists.has(artist)) return true;
  for (const seed of profile.artists) {
    if (seed.length >= 3 && (` ${artist} `.includes(` ${seed} `) || ` ${seed} `.includes(` ${artist} `))) return true;
  }
  return false;
}

function recMatchesProfile(item, profile) {
  if (recArtistMatches(item?.artist, profile)) return true;
  const candTokens = recTitleTokens(item?.title, item?.album);
  let shared = 0;
  for (const token of candTokens) if (profile.tokens.has(token)) shared += 1;
  if (shared >= 2) return true;
  if (!shared) return false;
  const title = recNorm(item?.title);
  if (!title) return false;
  if (profile.titles.has(title)) return true;
  for (const seed of profile.titles) {
    if (seed.length >= 8 && (title.includes(seed) || seed.includes(title))) return true;
  }
  return false;
}

function queueHasNext(q) {
  if (!q) return false;
  if (q.currentExtra != null) return q.currentExtra + 1 < (q.extra?.length || 0);
  if (q.current != null) {
    return q.current + 1 < (q.itemIds?.length || 0) || (q.extra?.length || 0) > 0;
  }
  return (q.extra?.length || 0) > 0 || (q.itemIds?.length || 0) > 0;
}

async function withTimeout(promise, ms) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchExternalRecommendations({ seedItems, excludeKeys, limit, preferSource = '' }) {
  if (!state || limit <= 0) return [];
  const profile = recProfileFromItems(seedItems);
  const queries = [];
  const seenQ = new Set();
  for (const item of seedItems || []) {
    const artist = String(item.artist || '').trim();
    const title = String(item.title || '').trim();
    const q = artist || title;
    if (!q) continue;
    const k = recNorm(q);
    if (!k || seenQ.has(k)) continue;
    seenQ.add(k);
    const provider = item.source === 'soundcloud' ? 'soundcloud' : item.source === 'spotify' ? 'spotify' : 'youtube';
    queries.push({ q, provider });
  }
  if (!queries.length) return [];
  const preferred = preferSource === 'soundcloud' || preferSource === 'spotify' ? preferSource : 'youtube';
  queries.sort((a, b) => (a.provider === preferred ? 0 : 1) - (b.provider === preferred ? 0 : 1));
  const exclude = new Set(excludeKeys || []);
  const out = [];
  const start = recommendSeedCursor % queries.length;
  recommendSeedCursor += 1;
  const attempts = Math.min(6, queries.length);
  const perQueryCap = Math.max(1, Math.ceil(limit / Math.min(attempts, queries.length)));
  for (let i = 0; i < attempts && out.length < limit; i++) {
    const { q, provider } = queries[(start + i) % queries.length];
    const res = await withTimeout(
      send({ type: 'search:external', query: q, source: provider }).catch(() => null),
      1800
    );
    const groups = Array.isArray(res?.results) ? res.results : [];
    if (!groups.length) continue;
    const group = groups.find((g) => g.source === provider) || groups.find((g) => Array.isArray(g.items) && g.items.length);
    let accepted = 0;
    for (const item of group?.items || []) {
      if (out.length >= limit || accepted >= perQueryCap) break;
      if (!isExternalPlayable(item)) continue;
      if (!recMatchesProfile(item, profile)) continue;
      const k = recKey(item);
      if (!k || exclude.has(k)) continue;
      exclude.add(k);
      out.push(item);
      accepted += 1;
    }
  }
  return out;
}

function fallbackRecommendations({ playlistId = null, radio = false, limit, currentItem = null }) {
  if (limit <= 0) return [];
  const pool = [];
  const seenKeys = new Set();
  const curKey = recKey(currentItem);
  const excludedGroups = new Set(
    (state.playlistGroups || []).filter((g) => g.excludeFromRadio).map((g) => g.id)
  );
  const radioExcluded = (pl, it) =>
    radio &&
    (Boolean(pl?.excludeFromRadio) ||
      Boolean(pl?.groupId && excludedGroups.has(pl.groupId)) ||
      Boolean(it?.excludeFromRadio));
  const refEntry = (pl, it) => ({
    playlistId: pl.id,
    itemId: it.id,
    title: it.title,
    artist: it.artist,
    album: it.album,
    duration: it.duration,
    thumbnail: it.thumbnail,
    source: it.source,
    sourceId: it.sourceId,
    url: it.url,
    playUrl: it.playUrl,
    kind: it.kind,
    priorityFactor: it.priorityFactor,
  });
  const push = (pl, it) => {
    if (!pl || !it || radioExcluded(pl, it)) return;
    const k = recKey(it);
    if (!k || k === curKey || seenKeys.has(k)) return;
    seenKeys.add(k);
    pool.push(refEntry(pl, it));
  };
  if (playlistId) {
    const pl = (state.playlists || []).find((p) => p.id === playlistId);
    if (pl?.items?.length) {
      const profile = recProfileFromItems(pl.items);
      for (const other of state.playlists || []) {
        if (other.id === pl.id) continue;
        for (const it of other.items || []) {
          if (recMatchesProfile(it, profile)) push(other, it);
        }
      }
      for (const it of pl.items) push(pl, it);
    }
  }
  if (radio || (!playlistId && !pool.length)) {
    for (const pl of state.playlists || []) {
      for (const it of pl.items || []) push(pl, it);
    }
  }
  if (radio && !pool.length) {
    for (const row of getQueueEntries()) {
      if (!row.item) continue;
      const pl = row.playlist || null;
      if (pl) push(pl, row.item);
    }
  }
  if (!pool.length) return [];
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const out = [];
  for (let i = 0; i < limit; i++) out.push(shuffled[i % shuffled.length]);
  return out;
}

async function collectRecommendations({ playlistId = null, radio = false, limit = 8 }) {
  if (!state) return [];
  const excludeKeys = new Set();
  const excludeList = [];
  const addExclude = (item) => {
    if (!item) return;
    const k = recKey(item);
    if (!k || excludeKeys.has(k)) return;
    excludeKeys.add(k);
    excludeList.push(recExcludeEntry(item));
  };
  const playlist = playlistId ? (state.playlists || []).find((p) => p.id === playlistId) : null;
  if (playlist) for (const it of playlist.items || []) addExclude(it);
  for (const row of getQueueEntries()) addExclude(row.item);
  const currentItem = getCurrentItem()?.item || null;
  const limitN = Math.max(1, limit);

  let localItems = [];
  try {
    const res = await coreCall('recommend', {
      playlistId: playlist ? playlistId : undefined,
      radio,
      limit: Math.max(3, Math.ceil(limitN * 0.65)),
      exclude: excludeList,
    });
    localItems = Array.isArray(res?.items) ? res.items : [];
  } catch {
    localItems = [];
  }

  let seedItems = [];
  if (playlist) seedItems = playlist.items || [];
  else {
    const rows = getQueueEntries().map((r) => r.item);
    const history = Array.isArray(state.history)
      ? [...state.history].sort((a, b) => (Number(b.playedAt) || 0) - (Number(a.playedAt) || 0))
      : [];
    seedItems = [
      ...rows.slice(0, 8),
      ...history.slice(0, 24).map((r) => ({ title: r.title, artist: r.artist, source: r.source })),
    ];
    if (!seedItems.length) {
      for (const pl of state.playlists || []) seedItems.push(...(pl.items || []));
    }
  }

  const libraryKeys = new Set();
  for (const pl of state.playlists || []) {
    for (const it of pl.items || []) {
      const k = recKey(it);
      if (k) libraryKeys.add(k);
    }
  }
  const excludedForExternal = new Set([...excludeKeys, ...libraryKeys]);
  for (const it of localItems) {
    const k = recKey(it);
    if (k) excludedForExternal.add(k);
  }

  const externalItems = await fetchExternalRecommendations({
    seedItems,
    excludeKeys: excludedForExternal,
    limit: limitN,
    preferSource: playlist?.source || '',
  });

  const combined = [];
  const seen = new Set(excludeKeys);
  const pushUnique = (it) => {
    const k = recKey(it);
    if (!k || seen.has(k)) return;
    seen.add(k);
    combined.push(it);
  };
  externalItems.forEach(pushUnique);
  localItems.forEach(pushUnique);
  if (combined.length < limitN) {
    const fb = fallbackRecommendations({ playlistId: playlist ? playlistId : null, radio, limit: limitN - combined.length, currentItem });
    combined.push(...fb);
  }
  return combined.slice(0, limitN);
}

let recommendTask = null;

async function refillRecommendations(kind, opts = {}) {
  const { playlistId = null, limit = 8, advance = false } = opts;
  if (!state) return 0;
  if (recommendBusy) {
    if (recommendTask) {
      try {
        await recommendTask;
      } catch {
        // ignore
      }
    }
    if (advance && queueHasNext(state.queue)) {
      try {
        const res = await coreCall('queue:next', { manual: false });
        if (res?.state) applyState(res.state);
        return 1;
      } catch {
        return 0;
      }
    }
    return 0;
  }
  recommendBusy = true;
  recommendTask = (async () => {
    const items = await collectRecommendations({ playlistId, radio: kind === 'radio', limit });
    if (!items.length) return 0;
    const res = await coreCall('queue:appendItems', { items, recommended: true });
    if (res?.state) applyState(res.state);
    return Number(res?.added) || items.length;
  })();
  try {
    const added = await recommendTask;
    if (advance && added > 0) {
      const res = await coreCall('queue:next', { manual: false });
      if (res?.state) applyState(res.state);
    }
    return added;
  } catch (err) {
    console.warn('Veena recommendations:', err?.message || err);
    return 0;
  } finally {
    recommendBusy = false;
    recommendTask = null;
    if (!advance) setTimeout(() => maybePrefetchRecommendations(), 0);
  }
}

function maybePrefetchRecommendations() {
  if (!state?.queue || recommendBusy) return;
  const q = state.queue;
  if (!q.isPlaying) return;
  if (q.radio) {
    const cur = q.currentExtra != null ? q.currentExtra : -1;
    const upcoming = (q.extra?.length || 0) - cur - 1;
    if (upcoming <= 2) refillRecommendations('radio', { limit: 8 });
    return;
  }
  if (!recommendAutoplayEnabled()) return;
  if (
    q.playlistId &&
    Array.isArray(q.itemIds) &&
    q.itemIds.length &&
    q.currentExtra == null &&
    q.current === q.itemIds.length - 1 &&
    !q.nextUp
  ) {
    const hasRecommended = (q.extra || []).some((e) => e.recommended);
    if (!hasRecommended) refillRecommendations('playlist', { playlistId: q.playlistId, limit: 8 });
  }
}

function recommendAutoplayEnabled() {
  return state?.settings?.recommendAutoplay !== false;
}

function updateAutoplayUi() {
  const btn = $('btn-recommend-autoplay');
  if (!btn) return;
  const on = recommendAutoplayEnabled();
  btn.setAttribute('aria-checked', on ? 'true' : 'false');
  btn.title = on
    ? 'Recommendations turn on after a playlist ends. Click to turn off.'
    : 'Recommendations do not start after a playlist ends. Click to turn on.';
}

async function toggleRecommendAutoplay() {
  const enabled = !recommendAutoplayEnabled();
  const res = await doOp('settings:setRecommendAutoplay', { enabled });
  if (!res?.state) return;
  if (!enabled) {
    const cleaned = await coreCall('queue:removeRecommended').catch(() => null);
    if (cleaned?.state) applyState(cleaned.state);
  }
  showToast(enabled ? 'Recommendation autoplay on' : 'Recommendation autoplay off');
}

async function startYourRadio() {
  closeContextMenu();
  if (externalSearch) closeExternalSearch(true);
  const res = await doOp('radio:start', { limit: 15 });
  if (!res?.state) return;
  const count = Number(res.count) || 0;
  showToast(`My radio · ${count} track${count === 1 ? '' : 's'}`);
  refillRecommendations('radio', { limit: 4 });
}

function resetSearch() {
  searchQuery = '';
  searchResults = null;
  const input = $('search-input');
  if (input) input.value = '';
}

function closeExternalSearch(clearInput = true) {
  if (!externalSearch) return;
  externalSearch = null;
  externalFilter = 'youtube';
  updateSourceUi();
  if (clearInput) {
    const input = $('global-search-input');
    if (input) input.value = '';
  }
  if (state) renderLibrary();
}

function findExternalResult(source, index) {
  const group = externalSearch?.results?.find((g) => g.source === source);
  const item = group?.items?.[index];
  return item || null;
}

async function addExternalResult(source, index) {
  const item = findExternalResult(source, index);
  if (!item) return;
  if (!isExternalPlayable(item)) {
    showToast(`${sourceNameFor(item.source)} results open on the original site and cannot be added for playback.`, 'error');
    return;
  }
  const pl = getActivePlaylist();
  if (!pl) {
    showToast('Create a playlist first, then add search results.', 'error');
    return;
  }
  const res = await doOp('items:add', { playlistId: pl.id, items: [item] });
  if (!res) return;
  const active = state.playlists.find((p) => p.id === pl.id);
  if (res.added > 0) showToast(`Added “${item.title}” to “${active?.name || pl.name}”`);
  else showToast(`Already in “${active?.name || pl.name}”`);
}

async function playExternalResult(source, index) {
  const item = findExternalResult(source, index);
  if (!item) return;
  if (!isExternalPlayable(item)) {
    if (/^https?:\/\//.test(item.url || '')) {
      window.open(item.url, '_blank', 'noopener');
      showToast(`Opened on ${sourceNameFor(item.source)}`);
    } else {
      showToast('This result cannot be played in Veena.', 'error');
    }
    return;
  }
  const visible = visibleExternalItems();
  const key = resultKey(item);
  const start = Math.max(0, visible.findIndex((x) => resultKey(x) === key));
  const playable = visible.filter(isExternalPlayable);
  const playableStart = visible.slice(0, start).filter(isExternalPlayable).length;
  if (!visible.length) {
    const single = await doOp('queue:playIndependent', { items: [item], startIndex: 0 });
    if (single?.state) showToast(`Playing “${item.title}” in the independent player`);
    return;
  }
  const res = await doOp('queue:playIndependent', { items: playable, startIndex: playableStart });
  if (res?.state) showToast(`Playing “${item.title}” in the independent player`);
}

async function loadMoreExternalResults() {
  const es = externalSearch;
  if (!es || es.loading || es.loadingMore) return;
  const pages = {};
  const cursors = {};
  let any = false;
  for (const g of es.results || []) {
    if (externalFilter !== 'all' && g.source !== externalFilter) continue;
    if (!g.hasMore) continue;
    pages[g.source] = (Number(g.page) || 0) + 1;
    if (g.cursor) cursors[g.source] = g.cursor;
    any = true;
  }
  if (!any) return;
  es.loadingMore = true;
  renderLibrary();
  try {
    const res = await send({ type: 'search:external', query: es.query, source: externalFilter === 'all' ? undefined : externalFilter, pages, cursors });
    if (externalSearch !== es) return;
    if (res?.error) throw new Error(res.error);
    const incoming = Array.isArray(res?.results) ? res.results : [];
    for (const g of incoming) {
      let existing = es.results.find((x) => x.source === g.source);
      if (!existing) {
        existing = { source: g.source, items: [], error: null, hasMore: false, cursor: '', page: 0 };
        es.results.push(existing);
      }
      const seen = new Set(existing.items.map(resultKey));
      const fresh = [];
      for (const item of g.items || []) {
        const k = resultKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        fresh.push(item);
      }
      existing.items.push(...fresh);
      existing.error = g.error || null;
      existing.hasMore = Boolean(g.hasMore);
      existing.cursor = g.cursor || '';
      existing.page = Number.isFinite(Number(g.page)) ? Number(g.page) : (Number(existing.page) || 0) + 1;
    }
  } catch (err) {
    if (externalSearch !== es) return;
    showToast(err?.message || 'Could not load more results.', 'error');
  } finally {
    es.loadingMore = false;
    if (externalSearch === es && state) renderLibrary();
  }
}

async function runGlobalSearch() {
  const input = $('global-search-input');
  const query = input.value.trim();
  if (!query) {
    closeExternalSearch(true);
    return;
  }
  resetSearch();
  externalFilter = 'youtube';
  updateSourceUi();
  externalSearch = { query, loading: true, loadingMore: false, results: [], error: null };
  renderLibrary();
  try {
    const res = await send({ type: 'search:external', query });
    if (!externalSearch || externalSearch.query !== query) return;
    if (res?.error) throw new Error(res.error);
    const results = (res?.results || []).map((g) => ({
      ...g,
      items: Array.isArray(g.items) ? g.items : [],
      hasMore: Boolean(g.hasMore),
      cursor: g.cursor || '',
      page: Number.isFinite(Number(g.page)) ? Number(g.page) : 0,
    }));
    externalSearch = { query, loading: false, loadingMore: false, results, error: null };
  } catch (err) {
    if (!externalSearch || externalSearch.query !== query) return;
    externalSearch = { query, loading: false, loadingMore: false, results: [], error: err?.message || 'Search failed.' };
  }
  if (state) renderLibrary();
}

// ---------------------------------------------------------------------------
// Search dialog (live results while typing)
// ---------------------------------------------------------------------------

function updateSearchClearButton() {
  const input = $('global-search-input');
  const btn = $('btn-search-dialog-clear');
  if (btn) btn.hidden = !(input && input.value);
}

function openSearchDialog() {
  const dlg = $('search-dialog');
  if (!dlg.open) dlg.showModal();
  updateSourceUi();
  const input = $('global-search-input');
  input.focus();
  input.select();
  updateSearchClearButton();
  const q = input.value.trim();
  if (q) runDialogSearch(q, true);
  else {
    dialogSearch = { query: '', seq: dialogSearch.seq + 1, loading: false, loadingMore: false, local: [], results: [], error: null };
    renderSearchDialog();
  }
}

function closeSearchDialog() {
  clearTimeout(dialogSearchTimer);
  const dlg = $('search-dialog');
  if (dlg.open) dlg.close();
}

function renderSearchDialog() {
  const dlg = $('search-dialog');
  if (!dlg || !dlg.open) return;
  const statusEl = $('search-dialog-status');
  const resultsEl = $('search-dialog-results');
  const moreBtn = $('btn-search-dialog-more');
  updateSourceUi();
  const st = dialogSearch;
  const query = st.query;
  const libraryOnly = externalFilter === 'library';
  if (!query) {
    statusEl.textContent = libraryOnly ? 'Type to search your library.' : 'Type to search tracks across sources.';
    resultsEl.innerHTML = '';
    if (moreBtn) moreBtn.hidden = true;
    return;
  }
  const groups = libraryOnly
    ? []
    : (st.results || []).filter(
        (g) => (externalFilter === 'all' || g.source === externalFilter) && ((Array.isArray(g.items) && g.items.length) || g.error)
      );
  const externalCount = groups.reduce((n, g) => n + (Array.isArray(g.items) ? g.items.length : 0), 0);
  const localCount = st.local.length;
  let status = '';
  if (st.loading && !localCount && !externalCount) status = libraryOnly ? `Searching your library for “${query}”…` : `Searching for “${query}”…`;
  else if (st.error && !localCount && !externalCount) status = st.error;
  else {
    const bits = [];
    if (localCount) bits.push(`${localCount} in your library`);
    if (externalCount) bits.push(`${externalCount} online`);
    if (st.loading) bits.push('Searching…');
    if (st.loadingMore) bits.push('Loading more…');
    status = bits.length ? bits.join(' · ') : 'No results found.';
  }
  statusEl.textContent = status;
  const showMore = !libraryOnly && (groups.some((g) => g.hasMore) || st.loadingMore);
  if (moreBtn) {
    moreBtn.hidden = !showMore;
    moreBtn.disabled = Boolean(st.loadingMore || st.loading);
    moreBtn.textContent = st.loadingMore ? 'Loading…' : 'More results';
  }
  const parts = [];
  const thumb = (item) =>
    item.thumbnail && /^https?:\/\//i.test(item.thumbnail)
      ? `<img src="${esc(item.thumbnail)}" alt="" loading="lazy">`
      : icon(item.source === 'youtube' || item.kind === 'video' ? 'video' : 'music');
  if (localCount) {
    parts.push('<div class="sd-group-head"><span>In your library</span><span class="sd-group-count">' + localCount + '</span></div>');
    parts.push(
      st.local
        .map((entry, i) => {
          const item = entry.item || {};
          return `<div class="sd-row" role="option" tabindex="0" data-sd-kind="local" data-sd-index="${i}">
            <span class="sd-cover">${thumb(item)}</span>
            <span class="sd-main"><span class="sd-title">${esc(item.title || 'Untitled')}</span><span class="sd-artist">${esc(item.artist || sourceLabel(item))}${entry.playlistName ? ` · ${esc(entry.playlistName)}` : ''}</span></span>
            <span class="sd-dur">${item.duration ? fmtTime(item.duration) : ''}</span>
            <button class="iconbtn sd-more" type="button" data-action="sd-more" title="More actions" aria-label="More actions" aria-haspopup="menu">${icon('more')}</button>
          </div>`;
        })
        .join('')
    );
  }
  for (const group of groups) {
    const label = sourceNameFor(group.source) || sourceLabel({ source: group.source });
    const items = Array.isArray(group.items) ? group.items : [];
    if (!items.length && !group.error) continue;
    parts.push(`<div class="sd-group-head"><span class="chip ${sourceClass({ source: group.source })}">${esc(label)}</span><span class="sd-group-count">${items.length}</span></div>`);
    if (group.error) parts.push(`<div class="result-error">${esc(label)}: ${esc(group.error)}</div>`);
    parts.push(
      items
        .map((item, i) => {
          const playable = isExternalPlayable(item);
          return `<div class="sd-row" role="option" tabindex="0" data-sd-kind="external" data-sd-source="${esc(group.source)}" data-sd-index="${i}">
            <span class="sd-cover">${thumb(item)}</span>
            <span class="sd-main"><span class="sd-title">${esc(item.title || 'Untitled')}</span><span class="sd-artist">${esc(item.artist || sourceLabel(item))}</span></span>
            <span class="sd-dur">${item.duration ? fmtTime(item.duration) : ''}</span>
            ${playable ? `<button class="iconbtn sd-add" type="button" data-action="sd-add" title="Add to active playlist" aria-label="Add to active playlist">${icon('plus')}</button>` : `<span class="result-open-hint" aria-hidden="true">${icon('external')}</span>`}
            <button class="iconbtn sd-more" type="button" data-action="sd-more" title="More actions" aria-label="More actions" aria-haspopup="menu">${icon('more')}</button>
          </div>`;
        })
        .join('')
    );
  }
  if (!parts.length && !st.loading && !st.error) {
    parts.push(`<div class="rows-empty">No results found for “${esc(query)}”.</div>`);
  }
  resultsEl.innerHTML = parts.join('');
}

async function loadMoreDialogResults() {
  const st = dialogSearch;
  if (!st || !st.query || st.loading || st.loadingMore || externalFilter === 'library') return;
  const pages = {};
  const cursors = {};
  let any = false;
  for (const g of st.results || []) {
    if (externalFilter !== 'all' && g.source !== externalFilter) continue;
    if (!g.hasMore) continue;
    pages[g.source] = (Number(g.page) || 0) + 1;
    if (g.cursor) cursors[g.source] = g.cursor;
    any = true;
  }
  if (!any) return;
  const seq = st.seq;
  st.loadingMore = true;
  renderSearchDialog();
  try {
    const res = await send({
      type: 'search:external',
      query: st.query,
      source: externalFilter === 'all' ? undefined : externalFilter,
      pages,
      cursors,
    });
    if (dialogSearch.seq !== seq) return;
    if (res?.error) throw new Error(res.error);
    const incoming = Array.isArray(res?.results) ? res.results : [];
    for (const g of incoming) {
      let existing = st.results.find((x) => x.source === g.source);
      if (!existing) {
        existing = { source: g.source, items: [], error: null, hasMore: false, cursor: '', page: 0 };
        st.results.push(existing);
      }
      const seen = new Set(existing.items.map(resultKey));
      for (const item of g.items || []) {
        const k = resultKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        existing.items.push(item);
      }
      existing.error = g.error || null;
      existing.hasMore = Boolean(g.hasMore);
      existing.cursor = g.cursor || '';
      existing.page = Number.isFinite(Number(g.page)) ? Number(g.page) : (Number(existing.page) || 0) + 1;
    }
  } catch (err) {
    if (dialogSearch.seq !== seq) return;
    showToast(err?.message || 'Could not load more results.', 'error');
  } finally {
    if (dialogSearch.seq === seq) {
      dialogSearch.loadingMore = false;
      renderSearchDialog();
    }
  }
}

async function runDialogSearch(query, force = false) {
  const dlg = $('search-dialog');
  if (!dlg || !dlg.open) return;
  if (
    !force &&
    dialogSearch.query === query &&
    (dialogSearch.loading || dialogSearch.loadingMore || dialogSearch.results.length || dialogSearch.local.length || dialogSearch.error)
  ) return;
  const libraryOnly = externalFilter === 'library';
  const seq = dialogSearch.seq + 1;
  dialogSearch = { query, seq, loading: Boolean(query), loadingMore: false, local: [], results: [], error: null };
  renderSearchDialog();
  if (!query) return;
  coreCall('search', { query })
    .then((res) => {
      if (dialogSearch.seq !== seq) return;
      const limit = libraryOnly ? 100 : 8;
      dialogSearch.local = Array.isArray(res?.items) ? res.items.slice(0, limit) : [];
      if (libraryOnly) dialogSearch.loading = false;
      renderSearchDialog();
    })
    .catch(() => {
      if (dialogSearch.seq !== seq || !libraryOnly) return;
      dialogSearch.loading = false;
      dialogSearch.error = 'Library search failed.';
      renderSearchDialog();
    });
  if (libraryOnly) return;
  try {
    const res = await send({
      type: 'search:external',
      query,
      source: externalFilter === 'all' ? undefined : externalFilter,
    });
    if (dialogSearch.seq !== seq) return;
    if (res?.error) throw new Error(res.error);
    dialogSearch.loading = false;
    dialogSearch.error = null;
    dialogSearch.results = Array.isArray(res?.results)
      ? res.results.map((g) => ({
          ...g,
          items: Array.isArray(g.items) ? g.items : [],
          hasMore: Boolean(g.hasMore),
          cursor: g.cursor || '',
          page: Number.isFinite(Number(g.page)) ? Number(g.page) : 0,
        }))
      : [];
    renderSearchDialog();
  } catch (err) {
    if (dialogSearch.seq !== seq) return;
    dialogSearch.loading = false;
    dialogSearch.error = err?.message || 'Search failed.';
    renderSearchDialog();
  }
}

function onDialogSearchInput() {
  const input = $('global-search-input');
  const q = input.value.trim();
  updateSearchClearButton();
  clearTimeout(dialogSearchTimer);
  if (!q) {
    dialogSearch = { query: '', seq: dialogSearch.seq + 1, loading: false, loadingMore: false, local: [], results: [], error: null };
    renderSearchDialog();
    return;
  }
  dialogSearch = { query: q, seq: dialogSearch.seq + 1, loading: true, loadingMore: false, local: [], results: [], error: null };
  renderSearchDialog();
  dialogSearchTimer = setTimeout(() => {
    if ($('global-search-input').value.trim() === q) runDialogSearch(q, true);
  }, 180);
}

async function playDialogLocal(index) {
  const entry = dialogSearch.local[index];
  const item = entry?.item;
  if (!item) return;
  const playlistId = entry.playlistId || state?.activePlaylistId;
  if (!playlistId) return;
  closeSearchDialog();
  if (state?.activePlaylistId !== playlistId) await doOp('playlist:setActive', { id: playlistId });
  await doOp('queue:playItem', { playlistId, itemId: item.id });
}

async function playDialogExternal(source, index) {
  const group = (dialogSearch.results || []).find((g) => g.source === source);
  const items = group?.items || [];
  const item = items[index];
  if (!item) return;
  if (!isExternalPlayable(item)) {
    closeSearchDialog();
    if (/^https?:\/\//.test(item.url || '')) {
      window.open(item.url, '_blank', 'noopener');
      showToast(`Opened on ${sourceNameFor(item.source)}`);
    } else {
      showToast('This result cannot be played in Veena.', 'error');
    }
    return;
  }
  const playable = items.filter(isExternalPlayable);
  const start = items.slice(0, index).filter(isExternalPlayable).length;
  closeSearchDialog();
  const res = await doOp('queue:playIndependent', { items: playable, startIndex: Math.max(0, start) });
  if (res?.state) showToast(`Playing “${item.title}”`);
}

async function addDialogExternal(source, index) {
  const group = (dialogSearch.results || []).find((g) => g.source === source);
  const item = group?.items?.[index];
  if (!item) return;
  if (!isExternalPlayable(item)) {
    showToast(`${sourceNameFor(item.source)} results open on the original site and cannot be added for playback.`, 'error');
    return;
  }
  const pl = getActivePlaylist();
  if (!pl) {
    showToast('Create a playlist first, then add search results.', 'error');
    return;
  }
  const res = await doOp('items:add', { playlistId: pl.id, items: [item] });
  if (!res) return;
  const active = state.playlists.find((p) => p.id === pl.id);
  showToast(res.added > 0 ? `Added “${item.title}” to “${active?.name || pl.name}”` : `Already in “${active?.name || pl.name}”`);
}

const runSearch = debounce(async () => {
  const pl = getActivePlaylist();
  if (!pl) return;
  const q = $('search-input').value.trim();
  searchQuery = q;
  if (!q) {
    searchResults = null;
    renderLibrary();
    return;
  }
  try {
    const res = await coreCall('search', { query: q, playlistId: pl.id });
    if ($('search-input').value.trim() !== q) return; // stale response
    searchResults = res.items || [];
  } catch {
    searchResults = [];
  }
  renderLibrary();
}, 90);

// ---------------------------------------------------------------------------
// Playlist dialogs
// ---------------------------------------------------------------------------

async function createPlaylistFlow() {
  const name = await promptText({
    title: 'New playlist',
    text: 'Give your new playlist a name.',
    value: '',
    placeholder: 'e.g. Late night drive',
    okText: 'Create',
  });
  if (name === null) return;
  closeExternalSearch(true);
  resetSearch();
  await doOp('playlist:create', { name: name || 'New Playlist' });
}

async function renamePlaylistFlow(id) {
  const pl = state.playlists.find((p) => p.id === id);
  if (!pl) return;
  const name = await promptText({
    title: 'Rename playlist',
    text: '',
    value: pl.name,
    placeholder: 'Playlist name',
    okText: 'Save',
  });
  if (name === null) return;
  if (!name) {
    showToast('Playlist name cannot be empty.', 'error');
    return;
  }
  await doOp('playlist:rename', { id, name });
}

async function deletePlaylistFlow(id) {
  const pl = state.playlists.find((p) => p.id === id);
  if (!pl) return;
  const ok = await confirmAction({
    title: `Delete “${pl.name}”?`,
    text: `${pl.items.length} track${pl.items.length === 1 ? '' : 's'} will be removed. This cannot be undone.`,
    okText: 'Delete playlist',
  });
  if (!ok) return;
  closeExternalSearch(true);
  resetSearch();
  if (playlistUndo && playlistUndo.playlistId === id) playlistUndo = null;
  const res = await doOp('playlist:delete', { id });
  if (res) {
    for (const it of pl.items) {
      if (it.offline) await offlineDelete(offlineKey(it));
    }
    showToast(`Deleted “${pl.name}”`);
  }
}

function toggleGroupCollapsed(id) {
  if (collapsedGroups.has(id)) collapsedGroups.delete(id);
  else collapsedGroups.add(id);
  saveCollapsedGroups();
  if (state) renderSidebar();
}

async function createGroupFlow(assignPlaylistId = null, parentGroupId = null) {
  const parent = parentGroupId ? (state.playlistGroups || []).find((g) => g.id === parentGroupId) : null;
  const name = await promptText({
    title: parentGroupId ? 'New subgroup' : 'New group',
    text: parent
      ? `Add a group inside “${parent.name}”.`
      : 'Give your new playlist group a name.',
    value: '',
    placeholder: 'e.g. Workout',
    okText: 'Create',
  });
  if (name === null) return null;
  const clean = name.trim();
  if (!clean) {
    showToast('Group name cannot be empty.', 'error');
    return null;
  }
  if (parentGroupId) {
    collapsedGroups.delete(parentGroupId);
    saveCollapsedGroups();
  }
  const res = await doOp('group:create', { name: clean, parentId: parentGroupId || undefined });
  if (!res?.groupId) return null;
  if (assignPlaylistId) {
    await doOp('playlist:setGroup', { id: assignPlaylistId, groupId: res.groupId });
  }
  showToast(`Created ${parentGroupId ? 'subgroup' : 'group'} “${res.name || clean}”`);
  return res.groupId;
}

async function renameGroupFlow(id) {
  const group = (state.playlistGroups || []).find((g) => g.id === id);
  if (!group) return;
  const name = await promptText({
    title: 'Rename group',
    text: '',
    value: group.name,
    placeholder: 'Group name',
    okText: 'Save',
  });
  if (name === null) return;
  if (!name.trim()) {
    showToast('Group name cannot be empty.', 'error');
    return;
  }
  await doOp('group:rename', { id, name: name.trim() });
}

async function deleteGroupFlow(id) {
  const group = (state.playlistGroups || []).find((g) => g.id === id);
  if (!group) return;
  const subgroups = (state.playlistGroups || []).filter((g) => g.parentId === id);
  const ok = await confirmAction({
    title: `Delete group “${group.name}”?`,
    text: subgroups.length
      ? 'Subgroups move up one level. Playlists inside this group stay in your library.'
      : 'Playlists inside this group stay in your library.',
    okText: 'Delete group',
  });
  if (!ok) return;
  collapsedGroups.delete(id);
  saveCollapsedGroups();
  const res = await doOp('group:delete', { id });
  if (res) showToast(`Deleted group “${group.name}”`);
}

function closeGroupPicker() {
  const dlg = $('group-picker-dialog');
  if (dlg?.open) dlg.close();
  groupPickerPlaylistId = null;
  groupPickerGroupId = null;
}

function groupPickerOption(gid, name, sub, idx, depth, selected) {
  return `<button class="picker-item" type="button" data-group-id="${esc(gid)}" style="padding-left:${10 + Math.max(0, depth) * 15}px">
    <span class="picker-cover" style="${coverStyle(idx)}">${icon('folder')}</span>
    <span class="picker-text-wrap">
      <span class="picker-name">${esc(name)}</span>
      <span class="picker-count">${esc(sub)}</span>
    </span>
    ${selected ? `<span class="picker-check">${icon('check')}</span>` : ''}
  </button>`;
}

function groupPickerSub(group, playlists) {
  const direct = playlists.filter((p) => p.groupId === group.id).length;
  const children = (state.playlistGroups || []).filter((g) => g.parentId === group.id && g.id !== group.id).length;
  let sub = `${direct} playlist${direct === 1 ? '' : 's'}`;
  if (children) sub += ` · ${children} subgroup${children === 1 ? '' : 's'}`;
  return sub;
}

function openGroupPicker(playlistId) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  if (!pl) return;
  groupPickerPlaylistId = playlistId;
  groupPickerGroupId = null;
  $('group-picker-title').textContent = 'Move to group';
  $('group-picker-text').textContent = `Choose a group for “${pl.name}”.`;
  const groups = state.playlistGroups || [];
  const playlists = state.playlists || [];
  const rows = [groupPickerOption('', 'No group', 'Show with ungrouped playlists', 0, 0, !pl.groupId)];
  groupOptionList(groups).forEach(({ group: g, depth }, i) => {
    rows.push(groupPickerOption(g.id, g.name, groupPickerSub(g, playlists), i + 1, depth, pl.groupId === g.id));
  });
  $('group-picker-list').innerHTML = rows.join('');
  $('group-picker-new').hidden = false;
  const dlg = $('group-picker-dialog');
  if (!dlg.open) dlg.showModal();
}

function openGroupPickerForGroup(groupId) {
  const group = (state?.playlistGroups || []).find((g) => g.id === groupId);
  if (!group) return;
  groupPickerPlaylistId = null;
  groupPickerGroupId = groupId;
  $('group-picker-title').textContent = 'Move group to';
  $('group-picker-text').textContent = `Choose a parent group for “${group.name}”.`;
  const groups = state.playlistGroups || [];
  const playlists = state.playlists || [];
  const validParent = group.parentId && groups.some((g) => g.id === group.parentId && g.id !== group.id);
  const rows = [
    groupPickerOption('', 'Top level', 'Show with the main sidebar items', 0, 0, !validParent),
  ];
  groupOptionList(groups).forEach(({ group: g, depth }, i) => {
    if (g.id === groupId || groupHasDescendant(groups, groupId, g.id)) return;
    rows.push(
      groupPickerOption(g.id, g.name, groupPickerSub(g, playlists), i + 1, depth, group.parentId === g.id)
    );
  });
  $('group-picker-list').innerHTML = rows.join('');
  $('group-picker-new').hidden = true;
  const dlg = $('group-picker-dialog');
  if (!dlg.open) dlg.showModal();
}

async function duplicatePlaylistFlow(id) {
  const pl = state?.playlists?.find((p) => p.id === id);
  if (!pl) return;
  const res = await doOp('playlist:duplicate', { id });
  if (!res?.playlistId) return;
  const copy = (res.state?.playlists || []).find((p) => p.id === res.playlistId);
  showToast(`Created “${copy?.name || `${pl.name} (copy)`}”`);
}

function playlistAsText(pl) {
  const lines = [`${pl.name} (${pl.items.length} track${pl.items.length === 1 ? '' : 's'})`];
  pl.items.forEach((item, i) => {
    const artist = item.artist ? ` — ${item.artist}` : '';
    const url = item.url ? `\n   ${item.url}` : '';
    lines.push(`${i + 1}. ${item.title || 'Untitled'}${artist}${url}`);
  });
  return lines.join('\n');
}

async function copyPlaylistFlow(id) {
  const pl = state?.playlists?.find((p) => p.id === id);
  if (!pl) return;
  const text = playlistAsText(pl);
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    } catch {
      copied = false;
    }
  }
  if (copied) showToast(`Copied “${pl.name}” to clipboard`);
  else showToast('Could not copy the playlist to the clipboard.', 'error');
}

// ---------------------------------------------------------------------------
// Drag & drop reordering
// ---------------------------------------------------------------------------

function isAfterMidpoint(el, ev) {
  const rect = el.getBoundingClientRect();
  return ev.clientY > rect.top + rect.height / 2;
}

function clearDropIndicators(container) {
  container.querySelectorAll('.drop-before, .drop-after, .drop-target').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-target'));
  container.classList.remove('drop-end');
}

function cleanupDrag(container) {
  container.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging'));
  clearDropIndicators(container);
  drag = null;
}

function initTrackDnD() {
  const list = $('track-list');
  list.addEventListener('dragstart', (ev) => {
    if (externalSearch || (searchQuery && Array.isArray(searchResults))) {
      ev.preventDefault();
      return;
    }
    const row = ev.target.closest('.track-row');
    if (!row) return;
    drag = { type: 'track', from: Number(row.dataset.index) };
    row.classList.add('dragging');
    try {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', row.dataset.id || '');
    } catch {
      // ignore
    }
  });
  list.addEventListener('dragover', (ev) => {
    if (!drag || drag.type !== 'track') return;
    const row = ev.target.closest('.track-row');
    if (!row) return;
    ev.preventDefault();
    try {
      ev.dataTransfer.dropEffect = 'move';
    } catch {
      // ignore
    }
    const after = isAfterMidpoint(row, ev);
    clearDropIndicators(list);
    row.classList.add(after ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('drop', async (ev) => {
    if (!drag || drag.type !== 'track') return;
    ev.preventDefault();
    const row = ev.target.closest('.track-row');
    if (!row) return;
    const pl = getActivePlaylist();
    const total = pl?.items.length || 0;
    const overIndex = Number(row.dataset.index);
    let to = overIndex + (isAfterMidpoint(row, ev) ? 1 : 0);
    if (drag.from < to) to -= 1;
    to = Math.max(0, Math.min(total - 1, to));
    const from = drag.from;
    cleanupDrag(list);
    if (to !== from && pl) {
      const before = pl.items.map((i) => i.id);
      const res = await doOp('items:move', { playlistId: pl.id, from, to });
      if (res?.state) {
        playlistUndo = { playlistId: pl.id, itemIds: before, label: 'Undo reorder' };
        renderLibrary();
      }
    }
  });
  list.addEventListener('dragend', () => cleanupDrag(list));
}

function initQueueDnD() {
  const list = $('queue-list');
  list.addEventListener('dragstart', (ev) => {
    const row = ev.target.closest('.q-row');
    if (!row) return;
    if (row.dataset.kind === 'extra') {
      ev.preventDefault();
      return;
    }
    drag = { type: 'queue', from: Number(row.dataset.index) };
    row.classList.add('dragging');
    try {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', row.dataset.index || '');
    } catch {
      // ignore
    }
  });
  list.addEventListener('dragover', (ev) => {
    if (!drag || drag.type !== 'queue') return;
    const row = ev.target.closest('.q-row');
    if (!row || row.dataset.kind === 'extra') return;
    ev.preventDefault();
    const after = isAfterMidpoint(row, ev);
    clearDropIndicators(list);
    row.classList.add(after ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('drop', async (ev) => {
    if (!drag || drag.type !== 'queue') return;
    ev.preventDefault();
    const row = ev.target.closest('.q-row');
    if (!row || row.dataset.kind === 'extra') return;
    const len = state.queue.itemIds.length;
    const overIndex = Number(row.dataset.index);
    let to = overIndex + (isAfterMidpoint(row, ev) ? 1 : 0);
    if (drag.from < to) to -= 1;
    to = Math.max(0, Math.min(len - 1, to));
    const from = drag.from;
    cleanupDrag(list);
    if (to !== from) await doOp('queue:move', { from, to });
  });
  list.addEventListener('dragend', () => cleanupDrag(list));
}

function sidebarTopLevelToken(el) {
  if (!el) return '';
  const groupEl = el.closest('.side-group');
  if (groupEl) return groupEl.dataset.token || `group:${groupEl.dataset.groupId || ''}`;
  const itemEl = el.closest('.side-item');
  if (itemEl) return itemEl.dataset.token || `playlist:${itemEl.dataset.id || ''}`;
  return '';
}

function sidebarTopLevelTokens(list) {
  return [...list.children]
    .map((el) => {
      if (el.classList.contains('side-group')) return el.dataset.token || `group:${el.dataset.groupId || ''}`;
      if (el.classList.contains('side-item')) return el.dataset.token || `playlist:${el.dataset.id || ''}`;
      return '';
    })
    .filter(Boolean);
}

function sidebarTopLevelElement(list, el) {
  let cur = el;
  while (cur && cur !== list) {
    if (cur.parentElement === list) {
      return cur.classList.contains('side-item') || cur.classList.contains('side-group') ? cur : null;
    }
    cur = cur.parentElement;
  }
  return null;
}

// Work out what a dragged group should do at the pointer position: nest inside
// a group, reorder at the top level, or move to the end of the sidebar.
function sidebarGroupDropTarget(list, ev, dragId) {
  const groups = state?.playlistGroups || [];
  const groupHead = ev.target.closest('.side-group-head');
  if (groupHead) {
    const targetGid = groupHead.dataset.groupId;
    if (!targetGid || targetGid === dragId) return null;
    if (groupHasDescendant(groups, dragId, targetGid)) return null;
    return { kind: 'inside', targetGid, targetEl: groupHead };
  }
  const groupEl = ev.target.closest('.side-group');
  if (groupEl) {
    const targetGid = groupEl.dataset.groupId;
    const topEl = sidebarTopLevelElement(list, groupEl);
    if (!topEl) return null;
    if (topEl === groupEl && targetGid !== dragId && !groupHasDescendant(groups, dragId, targetGid)) {
      const itemsEl = groupEl.querySelector(':scope > .side-group-items');
      const rect = (itemsEl || groupEl).getBoundingClientRect();
      const band = rect.height >= 40 ? Math.min(16, rect.height * 0.18) : 0;
      if (band > 0 && (ev.clientY <= rect.top + band || ev.clientY >= rect.bottom - band)) {
        return {
          kind: 'reorder',
          targetEl: topEl,
          after: ev.clientY > rect.top + rect.height / 2,
        };
      }
    }
    if (!targetGid || targetGid === dragId) return null;
    if (groupHasDescendant(groups, dragId, targetGid)) return null;
    if (groupHasDescendant(groups, targetGid, dragId)) return null;
    return {
      kind: 'inside',
      targetGid,
      targetEl: groupEl.querySelector(':scope > .side-group-head') || groupEl,
    };
  }
  const topEl = sidebarTopLevelElement(list, ev.target);
  if (topEl?.classList.contains('side-item')) {
    return { kind: 'reorder', targetEl: topEl, after: isAfterMidpoint(topEl, ev) };
  }
  return { kind: 'end' };
}

function sidebarReorderedTokens(list, dragToken, targetEl, after) {
  if (!dragToken || !targetEl) return null;
  const targetToken = sidebarTopLevelToken(targetEl);
  if (!targetToken || targetToken === dragToken) return null;
  const tokens = sidebarTopLevelTokens(list).filter((t) => t !== dragToken);
  let idx = tokens.indexOf(targetToken);
  if (idx < 0) return null;
  if (after) idx += 1;
  tokens.splice(idx, 0, dragToken);
  return tokens;
}

function initSidebarDnD() {
  const list = $('side-playlists');
  list.addEventListener('dragstart', (ev) => {
    if (!state) return;
    const el = ev.target.closest('.side-item');
    if (el) {
      drag = { type: 'side', from: Number(el.dataset.index), id: el.dataset.id };
      el.classList.add('dragging');
      try {
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', el.dataset.id || '');
      } catch {
        // ignore
      }
      return;
    }
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      if (ev.target.closest('button')) {
        ev.preventDefault();
        return;
      }
      const gid = groupHead.dataset.groupId;
      const from = (state.playlistGroups || []).findIndex((g) => g.id === gid);
      if (from < 0) return;
      drag = { type: 'side-group', from, id: gid };
      groupHead.classList.add('dragging');
      try {
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', gid || '');
      } catch {
        // ignore
      }
    }
  });
  list.addEventListener('dragover', (ev) => {
    if (!drag) return;
    if (drag.type === 'side-group') {
      const decision = sidebarGroupDropTarget(list, ev, drag.id);
      if (!decision) return;
      ev.preventDefault();
      try {
        ev.dataTransfer.dropEffect = 'move';
      } catch {
        // ignore
      }
      clearDropIndicators(list);
      if (decision.kind === 'inside') {
        decision.targetEl.classList.add('drop-target');
      } else if (decision.kind === 'reorder') {
        decision.targetEl.classList.add(decision.after ? 'drop-after' : 'drop-before');
      } else {
        list.classList.add('drop-end');
      }
      return;
    }
    if (drag.type !== 'side') return;
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      ev.preventDefault();
      try {
        ev.dataTransfer.dropEffect = 'move';
      } catch {
        // ignore
      }
      clearDropIndicators(list);
      groupHead.classList.add('drop-target');
      return;
    }
    const el = ev.target.closest('.side-item');
    const groupEl = !el ? ev.target.closest('.side-group') : null;
    if (!el && !groupEl) return;
    const targetEl = el || groupEl;
    const targetToken = sidebarTopLevelToken(targetEl);
    if (!targetToken || targetToken === `playlist:${drag.id}`) return;
    ev.preventDefault();
    try {
      ev.dataTransfer.dropEffect = 'move';
    } catch {
      // ignore
    }
    const after = isAfterMidpoint(el || groupEl, ev);
    clearDropIndicators(list);
    targetEl.classList.add(after ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('drop', async (ev) => {
    if (!drag) return;
    if (drag.type === 'side-group') {
      const dragId = drag.id;
      const decision = sidebarGroupDropTarget(list, ev, drag.id);
      if (!decision) {
        cleanupDrag(list);
        return;
      }
      ev.preventDefault();
      cleanupDrag(list);
      if (decision.kind === 'inside') {
        const target = (state?.playlistGroups || []).find((g) => g.id === decision.targetGid);
        const res = await doOp('group:setParent', { id: dragId, parentId: decision.targetGid });
        if (res) showToast(`Moved group into “${target?.name || 'group'}”`);
        return;
      }
      if (decision.kind === 'end') {
        const nested = !topLevelGroupIds(state?.playlistGroups || []).has(dragId);
        const order = sidebarTopLevelTokens(list).filter((t) => t !== `group:${dragId}`);
        order.push(`group:${dragId}`);
        if (nested) {
          const res = await doOp('group:setParent', { id: dragId, parentId: null });
          if (!res) return;
        }
        await doOp('sidebar:setOrder', { order });
        if (nested) showToast('Moved group to the top level');
        return;
      }
      const targetEl = decision.targetEl;
      const targetGid = targetEl.dataset.groupId || '';
      const order = sidebarReorderedTokens(list, `group:${dragId}`, targetEl, decision.after);
      if (!order) return;
      const wasNested = !topLevelGroupIds(state?.playlistGroups || []).has(dragId);
      if (wasNested) {
        const res = await doOp('group:setParent', { id: dragId, parentId: null });
        if (!res) return;
      }
      await doOp('sidebar:setOrder', { order });
      if (wasNested) showToast('Moved group to the top level');
      if (targetGid) {
        const groups = state?.playlistGroups || [];
        const from = groups.findIndex((g) => g.id === dragId);
        const targetIndex = groups.findIndex((g) => g.id === targetGid);
        if (from >= 0 && targetIndex >= 0) {
          let to = targetIndex + (decision.after ? 1 : 0);
          if (from < to) to -= 1;
          to = Math.max(0, Math.min(groups.length - 1, to));
          if (to !== from) await doOp('group:move', { from, to });
        }
      }
      return;
    }
    if (drag.type !== 'side') return;
    ev.preventDefault();
    const dragId = drag.id;
    const dragFrom = drag.from;
    const sourcePl = state.playlists.find((p) => p.id === dragId);
    const sourceGrouped = Boolean(sourcePl?.groupId);
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      const groupId = groupHead.dataset.groupId || null;
      cleanupDrag(list);
      await doOp('playlist:setGroup', { id: dragId, groupId });
      return;
    }
    const el = ev.target.closest('.side-item');
    if (el) {
      const itemGroup = el.closest('.side-group');
      const after = isAfterMidpoint(el, ev);
      if (itemGroup) {
        const targetPl = state.playlists.find((p) => p.id === el.dataset.id);
        const total = state.playlists.length;
        const overIndex = Number(el.dataset.index);
        let to = overIndex + (after ? 1 : 0);
        if (dragFrom < to) to -= 1;
        to = Math.max(0, Math.min(total - 1, to));
        const targetGroup = targetPl?.groupId || null;
        cleanupDrag(list);
        if (to !== dragFrom) await doOp('playlist:move', { from: dragFrom, to });
        if ((sourcePl?.groupId || null) !== targetGroup) {
          await doOp('playlist:setGroup', { id: dragId, groupId: targetGroup });
        }
        return;
      }
      const order = sidebarReorderedTokens(list, `playlist:${dragId}`, el, after);
      const total = state.playlists.length;
      const overIndex = Number(el.dataset.index);
      let to = overIndex + (after ? 1 : 0);
      if (dragFrom < to) to -= 1;
      to = Math.max(0, Math.min(total - 1, to));
      cleanupDrag(list);
      if (to !== dragFrom) await doOp('playlist:move', { from: dragFrom, to });
      if (sourceGrouped) await doOp('playlist:setGroup', { id: dragId, groupId: null });
      else if (order) await doOp('sidebar:setOrder', { order });
      return;
    }
    const groupEl = ev.target.closest('.side-group');
    if (groupEl) {
      const after = isAfterMidpoint(groupEl, ev);
      const order = sidebarReorderedTokens(list, `playlist:${dragId}`, groupEl, after);
      cleanupDrag(list);
      if (sourceGrouped) {
        const targetGroupId = groupEl.dataset.groupId || null;
        if ((sourcePl?.groupId || null) !== targetGroupId) {
          await doOp('playlist:setGroup', { id: dragId, groupId: targetGroupId });
        }
      } else if (order) {
        await doOp('sidebar:setOrder', { order });
      }
    }
  });
  list.addEventListener('dragend', () => cleanupDrag(list));
}

// ---------------------------------------------------------------------------
// Add to playlist / queue, picture editor, data backup
// ---------------------------------------------------------------------------

async function queueAddFrom(playlistId, itemId = null) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  if (!pl) return;
  const item = itemId ? pl.items.find((i) => i.id === itemId) : null;
  if (itemId && !item) return;
  const data = { playlistId };
  if (itemId) data.itemId = itemId;
  const res = await doOp('queue:add', data);
  if (!res?.state) return;
  if (res.started) {
    showToast(item ? `Playing “${item.title}” now` : `Playing “${pl.name}” now`);
  } else if (res.queued > 1) {
    showToast(`Added ${res.queued} tracks to the queue`);
  } else {
    showToast(`Added ${item ? `“${item.title}”` : `“${pl.name}”`} to the queue`);
  }
}

function closePicker() {
  const dlg = $('playlist-picker-dialog');
  if (dlg?.open) dlg.close();
  pickerItems = null;
}

async function addItemsToPlaylist(targetId, items) {
  const target = state?.playlists?.find((p) => p.id === targetId);
  if (!target || !items?.length) return;
  const res = await doOp('items:add', { playlistId: targetId, items });
  if (!res?.state) return;
  if (res.added > 0) {
    const skipped = res.skipped > 0 ? ` (${res.skipped} already there)` : '';
    showToast(`Added ${res.added} track${res.added === 1 ? '' : 's'} to “${target.name}”${skipped}`);
  } else {
    showToast(`Already in “${target.name}”`);
  }
}

async function createPlaylistAndAdd(items) {
  const name = await promptText({
    title: 'New playlist',
    text: 'Give your new playlist a name.',
    value: '',
    placeholder: 'e.g. Late night drive',
    okText: 'Create & add',
  });
  if (name === null) return;
  const res = await doOp('playlist:create', { name: name || 'New Playlist', activate: false });
  if (!res?.playlistId) return;
  await addItemsToPlaylist(res.playlistId, items);
}

function openAddToPlaylist(items, title = '') {
  const clean = (items || []).filter(Boolean);
  if (!clean.length) {
    showToast('There are no tracks to add.', 'error');
    return;
  }
  if (!state?.playlists?.length) {
    createPlaylistAndAdd(clean);
    return;
  }
  pickerItems = clean;
  const dlg = $('playlist-picker-dialog');
  $('picker-title').textContent = 'Add to playlist';
  $('picker-text').textContent =
    clean.length === 1
      ? `Add “${clean[0].title}” to:`
      : `Add ${clean.length} tracks${title ? ` from “${title}”` : ''} to:`;
  $('picker-list').innerHTML = state.playlists
    .map((pl, i) => {
      const cover = pl.thumbnail ? `<img src="${esc(pl.thumbnail)}" alt="">` : icon('music');
      return `<button class="picker-item" type="button" data-pick-id="${esc(pl.id)}">
        <span class="picker-cover" style="background:${COVER_GRADIENTS[i % COVER_GRADIENTS.length]}">${cover}</span>
        <span class="picker-text-wrap">
          <span class="picker-name">${esc(pl.name)}</span>
          <span class="picker-count">${pl.items.length} track${pl.items.length === 1 ? '' : 's'}</span>
        </span>
      </button>`;
    })
    .join('');
  if (!dlg.open) dlg.showModal();
}

function setPictureError(message) {
  const el = $('picture-error');
  el.textContent = message || '';
  el.hidden = !message;
}

function renderPicturePreview() {
  const preview = $('picture-preview');
  const pl = state?.playlists?.find((p) => p.id === picturePlaylistId);
  $('picture-title').textContent = pl ? `Picture for “${pl.name}”` : 'Playlist picture';
  if (pictureDraft) {
    preview.innerHTML = `<img src="${esc(pictureDraft)}" alt="Playlist picture preview">`;
    const img = preview.querySelector('img');
    img.onload = () => {
      pictureLoadFailed = false;
      setPictureError('');
    };
    img.onerror = () => {
      pictureLoadFailed = true;
      setPictureError('This image could not be loaded. Check the link or choose another file.');
    };
  } else {
    pictureLoadFailed = false;
    preview.innerHTML = `<span class="picture-preview-fallback">${icon('image')}</span>`;
  }
}

function openPictureEditor(playlistId) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  if (!pl) return;
  picturePlaylistId = playlistId;
  pictureDraft = pl.thumbnail || null;
  pictureLoadFailed = false;
  $('picture-url').value = '';
  $('picture-file').value = '';
  setPictureError('');
  renderPicturePreview();
  const dlg = $('picture-dialog');
  if (!dlg.open) dlg.showModal();
}

function closePictureEditor() {
  const dlg = $('picture-dialog');
  if (dlg?.open) dlg.close();
  picturePlaylistId = null;
  pictureDraft = null;
  pictureLoadFailed = false;
  $('picture-file').value = '';
  $('picture-url').value = '';
  setPictureError('');
}

function fileToSquareDataUrl(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 512;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#17132a';
        ctx.fillRect(0, 0, size, size);
        const w = img.naturalWidth || size;
        const h = img.naturalHeight || size;
        const scale = Math.max(size / w, size / h);
        const dw = w * scale;
        const dh = h * scale;
        ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
        URL.revokeObjectURL(url);
        resolve(dataUrl);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image'));
    };
    img.src = url;
  });
}


function exportStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function exportFilename(prefix = 'veena-data', ext = 'json') {
  return `${prefix}-${exportStamp()}.${ext}`;
}

function slugifyFilename(text) {
  const slug = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'items';
}

function downloadJsonFile(payload, filename) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportItemData(item) {
  return {
    title: item.title || '',
    artist: item.artist || '',
    album: item.album ?? null,
    duration: item.duration ?? null,
    thumbnail: item.thumbnail ?? null,
    source: item.source || '',
    sourceId: item.sourceId || '',
    url: item.url || '',
    playUrl: item.playUrl ?? null,
    kind: item.kind || 'track',
    addedAt: item.addedAt ?? null,
    priorityFactor: item.priorityFactor ?? 1,
  };
}

async function exportData() {
  try {
    const snap = await coreCall('snapshot');
    const payload = {
      app: 'veena',
      kind: 'veena-data',
      version: 1,
      exportedAt: new Date().toISOString(),
      state: snap.state,
    };
    downloadJsonFile(payload, exportFilename());
    showToast('Playlists and songs exported');
  } catch (err) {
    showToast(err?.message || 'Export failed.', 'error');
  }
}

function exportPlaylist(pl) {
  if (!pl) return;
  try {
    const payload = {
      app: 'veena',
      kind: 'veena-playlist',
      version: 1,
      exportedAt: new Date().toISOString(),
      playlist: {
        name: pl.name || 'Playlist',
        description: pl.description || '',
        thumbnail: pl.thumbnail ?? null,
        source: pl.source ?? null,
        sourceUrl: pl.sourceUrl ?? null,
        priorityFactor: pl.priorityFactor ?? 1,
        createdAt: pl.createdAt ?? null,
        updatedAt: pl.updatedAt ?? null,
        items: (pl.items || []).map(exportItemData),
      },
    };
    downloadJsonFile(payload, `veena-playlist-${slugifyFilename(pl.name)}-${exportStamp()}.json`);
    showToast(`Exported “${pl.name}”`);
  } catch (err) {
    showToast(err?.message || 'Export failed.', 'error');
  }
}

function exportSong(item) {
  if (!item) return;
  try {
    const payload = {
      app: 'veena',
      kind: 'veena-song',
      version: 1,
      exportedAt: new Date().toISOString(),
      song: exportItemData(item),
    };
    downloadJsonFile(payload, `veena-song-${slugifyFilename(item.title)}-${exportStamp()}.json`);
    showToast(`Exported “${item.title || 'song'}”`);
  } catch (err) {
    showToast(err?.message || 'Export failed.', 'error');
  }
}

function looksLikePlaylist(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.items));
}

function looksLikeSong(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof value.title === 'string' &&
      (typeof value.source === 'string' || typeof value.url === 'string')
  );
}

// Accept full Veena exports, raw library state, single playlist/song exports,
// playlist lists, song lists and plain single playlist/song objects.
function parseImportPayload(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  let raw = parsed;
  if (raw.state && typeof raw.state === 'object' && !Array.isArray(raw.state)) {
    raw = raw.state;
  } else if (raw.playlist && typeof raw.playlist === 'object' && !Array.isArray(raw.playlist)) {
    raw = looksLikePlaylist(raw.playlist) ? { playlists: [raw.playlist] } : null;
  } else if (raw.song && typeof raw.song === 'object' && !Array.isArray(raw.song)) {
    raw = looksLikeSong(raw.song) ? { playlists: [{ name: 'Imported Songs', items: [raw.song] }] } : null;
  } else if (Array.isArray(raw)) {
    if (!raw.length) return null;
    if (raw.every(looksLikePlaylist)) raw = { playlists: raw };
    else if (raw.every(looksLikeSong)) raw = { playlists: [{ name: 'Imported Songs', items: raw }] };
    else return null;
  } else if (looksLikePlaylist(raw)) {
    raw = { playlists: [raw] };
  } else if (looksLikeSong(raw)) {
    raw = { playlists: [{ name: 'Imported Songs', items: [raw] }] };
  } else if (!Array.isArray(raw.playlists)) {
    return null;
  }
  if (!raw || !Array.isArray(raw.playlists)) return null;
  return raw;
}

async function importDataFile(file) {
  if (!file) return;
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    showToast('This file is not valid JSON.', 'error');
    return;
  }
  const imported = parseImportPayload(parsed);
  if (!imported) {
    showToast('This file is not a Veena export of playlists or songs.', 'error');
    return;
  }
  const playlists = Array.isArray(imported.playlists) ? imported.playlists.length : 0;
  const tracks = Array.isArray(imported.playlists)
    ? imported.playlists.reduce((n, p) => n + (Array.isArray(p?.items) ? p.items.length : 0), 0)
    : 0;
  const result = await showDialog({
    title: 'Import playlists and songs?',
    text: `Found ${playlists} playlist${playlists === 1 ? '' : 's'} and ${tracks} song${tracks === 1 ? '' : 's'}. Merge keeps your current playlists, settings and history and adds missing items. Replace removes your current data first.`,
    okText: 'Import',
    select: {
      value: 'merge',
      options: [
        { value: 'merge', label: 'Merge with my library (keep current data)' },
        { value: 'replace', label: 'Replace all data (overwrite current library)' },
      ],
      dangerValues: ['replace'],
    },
  });
  if (!result || !result.ok) return;
  const mode = result.choice === 'replace' ? 'replace' : 'merge';
  try {
    const res = await coreCall('data:import', { state: imported, mode, now: Date.now() });
    if (!res?.state) return;
    playlistUndo = null;
    if (mode === 'replace') {
      externalSearch = null;
      externalFilter = 'youtube';
      updateSourceUi();
      const globalInput = $('global-search-input');
      if (globalInput) globalInput.value = '';
      resetSearch();
      await offlineClearAll();
      applyState(res.state);
      showToast(
        `Imported ${res.playlists} playlist${res.playlists === 1 ? '' : 's'} and ${res.tracks} song${res.tracks === 1 ? '' : 's'}`
      );
    } else {
      applyState(res.state);
      const bits = [];
      if (res.addedPlaylists) bits.push(`added ${res.addedPlaylists} playlist${res.addedPlaylists === 1 ? '' : 's'}`);
      if (res.mergedPlaylists) bits.push(`merged ${res.mergedPlaylists} playlist${res.mergedPlaylists === 1 ? '' : 's'}`);
      if (res.addedTracks) bits.push(`added ${res.addedTracks} song${res.addedTracks === 1 ? '' : 's'}`);
      if (res.skippedTracks) bits.push(`${res.skippedTracks} already there`);
      showToast(`Import merged: ${bits.length ? bits.join(', ') : 'no new songs'}`);
    }
  } catch (err) {
    showToast(err?.message || 'Import failed.', 'error');
  }
}

// ---------------------------------------------------------------------------
// Local audio and video files (MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM, MP4)
// ---------------------------------------------------------------------------

const LOCAL_FILE_KINDS = {
  mp3: 'audio', wav: 'audio', opus: 'audio', ogg: 'audio', oga: 'audio', flac: 'audio',
  m4a: 'audio', aac: 'audio', weba: 'audio', mp4: 'video', webm: 'video', m4v: 'video', mov: 'video',
};

function localFileExtension(name) {
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

async function addLocalFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (!serverInfo) {
    try {
      serverInfo = await getServerInfo();
      updateMediaBase();
    } catch {
      // Upload still tries the current server origin.
    }
  }
  let playlist = getActivePlaylist();
  if (!playlist) {
    const created = await doOp('playlist:create', { name: 'Favorites' });
    playlist = created?.state?.playlists?.find((p) => p.id === created.playlistId) || getActivePlaylist();
  }
  if (!playlist) {
    showToast('Create a playlist first, then add files.', 'error');
    return;
  }
  const targetId = playlist.id;
  const targetName = playlist.name;
  let added = 0;
  const errors = [];
  showToast(files.length === 1 ? `Adding “${files[0].name}”…` : `Adding ${files.length} files…`);
  for (const file of files) {
    const ext = localFileExtension(file.name);
    const kind = LOCAL_FILE_KINDS[ext];
    if (!kind) {
      errors.push(`${file.name}: this file type is not supported. Use MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM or MP4.`);
      continue;
    }
    const baseTitle = String(file.name || 'Audio').replace(/\.[^.]+$/, '').trim() || file.name || 'Audio';
    try {
      let uploaded = null;
      try {
        uploaded = await uploadMediaFile(file);
      } catch (err) {
        errors.push(`${file.name}: ${err?.message || 'could not upload the file.'}`);
        continue;
      }
      if (uploaded?.url) {
        const item = {
          title: baseTitle,
          artist: 'Local file',
          source: 'direct',
          sourceId: uploaded.url,
          url: uploaded.url,
          playUrl: uploaded.url,
          kind: uploaded.kind || kind,
        };
        const res = await doOp('items:add', { playlistId: targetId, items: [item] });
        if (res?.added > 0) added += 1;
        else if (!res) errors.push(`${file.name}: could not add the file to the playlist.`);
        continue;
      }
      // Local-only extension mode: store the file in IndexedDB and mark the
      // track offline so playback uses a blob URL that survives reloads.
      const uuid = typeof crypto?.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const localUrl = `${LOCAL_MEDIA_PREFIX}${uuid}.${ext}`;
      const item = {
        title: baseTitle,
        artist: 'Local file',
        source: 'direct',
        sourceId: localUrl,
        url: localUrl,
        playUrl: localUrl,
        kind,
      };
      const res = await doOp('items:add', { playlistId: targetId, items: [item] });
      const itemId = res?.itemIds?.[0];
      if (!res || !itemId) {
        errors.push(`${file.name}: could not add the file to the playlist.`);
        continue;
      }
      const key = offlineKey({ source: 'direct', id: itemId });
      try {
        await offlinePut(key, { blob: file, savedAt: Date.now(), url: localUrl, type: file.type || '', local: true });
        const marked = await doOp('items:setOffline', { playlistId: targetId, itemId, offline: true });
        if (!marked) {
          await offlineDelete(key);
          errors.push(`${file.name}: could not save the file on this device.`);
          continue;
        }
        added += 1;
      } catch (err) {
        await offlineDelete(key).catch(() => {});
        errors.push(`${file.name}: ${err?.message || 'could not save the file on this device.'}`);
      }
    } catch (err) {
      errors.push(`${file.name}: ${err?.message || 'could not add the file.'}`);
    }
  }
  if (added > 0) showToast(`Added ${added} file${added === 1 ? '' : 's'} to “${targetName}”`);
  if (errors.length) setTimeout(() => showToast(errors[0], 'error'), added > 0 ? 1200 : 0);
}

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------

function closeContextMenu() {
  const menu = $('context-menu');
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  menu.innerHTML = '';
  ctxMenu = null;
}

function renderContextMenu(x, y, info, entries) {
  const menu = $('context-menu');
  closeContextMenu();
  const items = entries.filter(Boolean);
  if (!items.length) return;
  // A modal <dialog> puts everything outside it behind the backdrop and makes
  // it inert, so the menu must live inside the open dialog to be visible and clickable.
  const host = document.querySelector('dialog[open]') || document.body;
  if (menu.parentElement !== host) host.appendChild(menu);
  menu.innerHTML =
    (info.title ? `<div class="ctx-head">${esc(info.title)}</div>` : '') +
    items
      .map(
        (it, i) =>
          `${it.sep ? '<div class="ctx-sep"></div>' : ''}<button type="button" class="ctx-item${it.danger ? ' danger' : ''}" role="menuitem" data-ctx-index="${i}">${icon(it.icon)}<span>${esc(it.label)}</span></button>`
      )
      .join('');
  ctxMenu = { items };
  menu.style.visibility = 'hidden';
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.hidden = false;
  // UI size uses CSS zoom on <html>. getBoundingClientRect and mouse events use
  // viewport pixels, but left/top inside the zoomed page are scaled again, so
  // clamp in viewport pixels and divide by the effective zoom.
  const cssZoom = Number(menu.currentCSSZoom);
  const computedZoom = parseFloat(getComputedStyle(document.documentElement).zoom);
  const zoom = cssZoom > 0 ? cssZoom : Number.isFinite(computedZoom) && computedZoom > 0 ? computedZoom : 1;
  const rect = menu.getBoundingClientRect();
  const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
  const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
  const cx = Math.max(8, Math.min(maxLeft, x));
  const cy = Math.max(8, Math.min(maxTop, y));
  menu.style.left = `${cx / zoom}px`;
  menu.style.top = `${cy / zoom}px`;
  menu.style.visibility = '';
}

function openContextMenu(ev, info, entries) {
  ev.preventDefault();
  renderContextMenu(ev.clientX, ev.clientY, info, entries);
}

function openContextMenuFor(el, info, entries) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  renderContextMenu(r.left, r.bottom + 6, info, entries);
}

async function editItemPriority(playlistId, itemId) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  const item = pl?.items.find((i) => i.id === itemId);
  if (!item) return;
  const raw = await promptText({
    title: 'Priority factor',
    text: '1 is normal. In shuffle, higher numbers play this track more often (0.1 to 10).',
    value: priorityLabel(item.priorityFactor),
    placeholder: '1',
    okText: 'Save',
  });
  if (raw === null) return;
  const value = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(value) || value < 0.1 || value > 10) {
    showToast('Enter a number from 0.1 to 10.', 'error');
    return;
  }
  const res = await doOp('items:setPriority', { playlistId, itemId, priorityFactor: value });
  if (res) showToast(`Priority factor: ${priorityLabel(value)}`);
}

async function editPlaylistPriority(playlistId) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  if (!pl) return;
  const raw = await promptText({
    title: 'Playlist priority factor',
    text: 'Used when shuffling a playlist group. 1 is normal; higher numbers pick this playlist more often (0.1 to 10).',
    value: priorityLabel(pl.priorityFactor),
    placeholder: '1',
    okText: 'Save',
  });
  if (raw === null) return;
  const value = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(value) || value < 0.1 || value > 10) {
    showToast('Enter a number from 0.1 to 10.', 'error');
    return;
  }
  const res = await doOp('playlist:setPriority', { id: playlistId, priorityFactor: value });
  if (res) showToast(`Playlist priority factor: ${priorityLabel(value)}`);
}

async function setRadioExcluded(kind, data, excluded) {
  let res = null;
  if (kind === 'playlist') res = await doOp('playlist:setExcludeFromRadio', { ...data, excluded });
  else if (kind === 'group') res = await doOp('group:setExcludeFromRadio', { ...data, excluded });
  else res = await doOp('items:setExcludeFromRadio', { ...data, excluded });
  if (!res?.state) return;
  const label = kind === 'playlist' ? 'playlist' : kind === 'group' ? 'group' : 'track';
  showToast(excluded ? `${label[0].toUpperCase()}${label.slice(1)} excluded from My radio` : `${label[0].toUpperCase()}${label.slice(1)} included in My radio`);
}

function trackMenuEntries(pl, item) {
  const itemId = item.id;
  const radioLabel = item.excludeFromRadio ? 'Include in My radio' : 'Exclude from My radio';
  const menu = [
    { label: 'Play', icon: 'play', action: () => playTrackItem(itemId) },
    { label: 'Play next', icon: 'next', action: () => queuePlayNext(pl.id, itemId) },
    { label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(pl.id, itemId) },
    { label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist([item], item.title) },
    { label: radioLabel, icon: 'radio', action: () => setRadioExcluded('item', { playlistId: pl.id, itemId }, !item.excludeFromRadio) },
    { label: 'Priority factor…', icon: 'asterisk', action: () => editItemPriority(pl.id, itemId) },
  ];
  if (offlineEligible(item)) {
    menu.push({
      label: item.offline ? 'Remove offline copy' : 'Make available offline',
      icon: item.offline ? 'check' : 'download',
      action: () => setOfflineCopy(item, !item.offline),
    });
  }
  menu.push({ label: 'Export song', icon: 'download', action: () => exportSong(item) });
  menu.push({
    label: 'Remove from playlist',
    icon: 'trash',
    danger: true,
    sep: true,
    action: () => removeTrackFromPlaylist(pl.id, itemId),
  });
  return menu;
}

function dialogExternalMenuEntries(item, source, index) {
  const playable = isExternalPlayable(item);
  const label = sourceNameFor(item.source);
  const menu = [];
  if (playable) {
    menu.push({ label: 'Play now', icon: 'play', action: () => playDialogExternal(source, index) });
    menu.push({ label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist([item], item.title) });
    menu.push({ label: 'Export song', icon: 'download', action: () => exportSong(item) });
  }
  if (/^https?:\/\//.test(item.url || '')) {
    menu.push({
      label: `Open on ${label}`,
      icon: 'external',
      sep: playable,
      action: () => window.open(item.url, '_blank', 'noopener'),
    });
  }
  return menu;
}

function dialogLocalMenuEntries(entry) {
  const item = entry?.item;
  const playlistId = entry?.playlistId || state?.activePlaylistId;
  if (!item || !playlistId) return [];
  const livePl = state?.playlists?.find((p) => p.id === playlistId);
  const liveItem = livePl?.items?.find((i) => i.id === item.id) || item;
  const menu = [
    {
      label: 'Play',
      icon: 'play',
      action: async () => {
        closeSearchDialog();
        if (state?.activePlaylistId !== playlistId) await doOp('playlist:setActive', { id: playlistId });
        await doOp('queue:playItem', { playlistId, itemId: liveItem.id });
      },
    },
    { label: 'Play next', icon: 'next', action: () => queuePlayNext(playlistId, liveItem.id) },
    { label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(playlistId, liveItem.id) },
    { label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist([liveItem], liveItem.title) },
    {
      label: liveItem.excludeFromRadio ? 'Include in My radio' : 'Exclude from My radio',
      icon: 'radio',
      action: () => setRadioExcluded('item', { playlistId, itemId: liveItem.id }, !liveItem.excludeFromRadio),
    },
    { label: 'Priority factor…', icon: 'asterisk', action: () => editItemPriority(playlistId, liveItem.id) },
  ];
  if (offlineEligible(liveItem)) {
    menu.push({
      label: liveItem.offline ? 'Remove offline copy' : 'Make available offline',
      icon: liveItem.offline ? 'check' : 'download',
      action: () => setOfflineCopy(liveItem, !liveItem.offline, playlistId),
    });
  }
  menu.push({ label: 'Export song', icon: 'download', action: () => exportSong(liveItem) });
  menu.push({
    label: 'Remove from playlist',
    icon: 'trash',
    danger: true,
    sep: true,
    action: async () => {
      await removeTrackFromPlaylist(playlistId, liveItem.id);
      if ($('search-dialog')?.open && dialogSearch.query) runDialogSearch(dialogSearch.query, true);
    },
  });
  return menu;
}

function searchRowMenu(row) {
  if (!row) return null;
  if (row.dataset.sdKind === 'local') {
    const entry = dialogSearch.local[Number(row.dataset.sdIndex)];
    const item = entry?.item;
    if (!item) return null;
    return { title: item.title || '', entries: dialogLocalMenuEntries(entry) };
  }
  if (row.dataset.sdKind === 'external') {
    const source = row.dataset.sdSource;
    const index = Number(row.dataset.sdIndex);
    const group = (dialogSearch.results || []).find((g) => g.source === source);
    const item = group?.items?.[index];
    if (!item) return null;
    return { title: item.title || '', entries: dialogExternalMenuEntries(item, source, index) };
  }
  return null;
}

function openSearchRowMenu(row, anchor = null, ev = null) {
  const menu = searchRowMenu(row);
  if (!menu) return;
  if (ev) openContextMenu(ev, { title: menu.title }, menu.entries);
  else if (anchor) openContextMenuFor(anchor, { title: menu.title }, menu.entries);
}

function playlistMenuEntries(pl) {
  const id = pl.id;
  const radioLabel = pl.excludeFromRadio ? 'Include playlist in My radio' : 'Exclude playlist from My radio';
  return [
    { label: 'Play playlist', icon: 'play', action: () => playPlaylistFrom(id) },
    { label: 'Play next', icon: 'next', action: () => queuePlayNext(id, null) },
    { label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(id, null) },
    { label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist(pl.items.slice(), pl.name) },
    { label: 'Duplicate playlist', icon: 'copy', action: () => duplicatePlaylistFlow(id) },
    { label: 'Copy playlist', icon: 'copy', action: () => copyPlaylistFlow(id) },
    { label: 'Move to group', icon: 'folder', action: () => openGroupPicker(id) },
    { label: radioLabel, icon: 'radio', action: () => setRadioExcluded('playlist', { id }, !pl.excludeFromRadio) },
    { label: 'Priority factor…', icon: 'asterisk', action: () => editPlaylistPriority(id) },
    { label: 'Export playlist', icon: 'download', action: () => exportPlaylist(pl) },
    { label: 'Change picture', icon: 'image', sep: true, action: () => openPictureEditor(id) },
    { label: 'Rename', icon: 'edit', action: () => renamePlaylistFlow(id) },
    { label: 'Delete', icon: 'trash', danger: true, action: () => deletePlaylistFlow(id) },
  ];
}

function groupMenuEntries(group) {
  const gid = group.id;
  const radioLabel = group.excludeFromRadio ? 'Include group in My radio' : 'Exclude group from My radio';
  return [
    { label: 'Play group', icon: 'play', action: () => playPlaylistGroup(gid, false) },
    { label: 'Shuffle group', icon: 'shuffle', action: () => playPlaylistGroup(gid, true) },
    { label: 'New subgroup…', icon: 'plus', action: () => createGroupFlow(null, gid) },
    { label: 'Move group to…', icon: 'folder', action: () => openGroupPickerForGroup(gid) },
    { label: radioLabel, icon: 'radio', action: () => setRadioExcluded('group', { id: gid }, !group.excludeFromRadio) },
    { label: 'Rename group', icon: 'edit', sep: true, action: () => renameGroupFlow(gid) },
    { label: 'Delete group', icon: 'trash', danger: true, action: () => deleteGroupFlow(gid) },
  ];
}

function queueMenuEntries(entry, index) {
  const menu = [{ label: 'Play now', icon: 'play', action: () => doOp('queue:jump', { index }) }];
  if (entry.playlistId) {
    menu.push({ label: 'Play next', icon: 'next', action: () => queuePlayNext(entry.playlistId, entry.itemId) });
    menu.push({ label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(entry.playlistId, entry.itemId) });
  }
  menu.push({ label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist([entry.item], entry.item.title) });
  if (entry.playlistId && entry.itemId) {
    const pl = state?.playlists?.find((p) => p.id === entry.playlistId);
    const it = pl?.items?.find((i) => i.id === entry.itemId);
    if (pl && it) {
      menu.push({
        label: it.excludeFromRadio ? 'Include in My radio' : 'Exclude from My radio',
        icon: 'radio',
        action: () => setRadioExcluded('item', { playlistId: pl.id, itemId: it.id }, !it.excludeFromRadio),
      });
    }
  }
  return menu;
}

function openMoreMenuForTrackRow(moreBtn) {
  const row = moreBtn.closest('.track-row');
  if (!row) return;
  const pl = getActivePlaylist();
  const item = pl?.items.find((i) => i.id === row.dataset.id);
  if (pl && item) openContextMenuFor(moreBtn, { title: item.title || '' }, trackMenuEntries(pl, item));
}

function initContextMenu() {
  const menu = $('context-menu');
  menu.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ctx-index]');
    if (!btn || !ctxMenu) return;
    const action = ctxMenu.items[Number(btn.dataset.ctxIndex)]?.action;
    closeContextMenu();
    if (action) action();
  });
  menu.addEventListener('contextmenu', (ev) => ev.preventDefault());
  document.addEventListener('pointerdown', (ev) => {
    if (ctxMenu && !ev.target?.closest?.('#context-menu')) closeContextMenu();
  }, true);
  window.addEventListener('blur', closeContextMenu);
  window.addEventListener('resize', closeContextMenu);
  document.addEventListener('scroll', () => {
    if (ctxMenu) closeContextMenu();
  }, true);

  $('track-list').addEventListener('contextmenu', (ev) => {
    const row = ev.target.closest('.track-row');
    if (!row) return;
    const pl = getActivePlaylist();
    if (!pl) return;
    const item = pl.items.find((i) => i.id === row.dataset.id);
    if (!item) return;
    openContextMenu(ev, { title: item.title || '' }, trackMenuEntries(pl, item));
  });

  $('side-playlists').addEventListener('contextmenu', (ev) => {
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      const gid = groupHead.dataset.groupId;
      const group = (state?.playlistGroups || []).find((g) => g.id === gid);
      if (!group) return;
      openContextMenu(ev, { title: group.name }, groupMenuEntries(group));
      return;
    }
    const el = ev.target.closest('.side-item');
    if (!el) return;
    const id = el.dataset.id;
    const pl = state?.playlists?.find((p) => p.id === id);
    if (!pl) return;
    openContextMenu(ev, { title: pl.name }, playlistMenuEntries(pl));
  });

  $('queue-list').addEventListener('contextmenu', (ev) => {
    const row = ev.target.closest('.q-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    const entry = getQueueEntries()[index];
    if (!entry) return;
    openContextMenu(ev, { title: entry.item.title }, queueMenuEntries(entry, index));
  });
}

// ---------------------------------------------------------------------------
// Resizable panels
// ---------------------------------------------------------------------------

function initResize() {
  const app = document.querySelector('.app');
  const attach = (which) => {
    const handle = $(which === 'sidebar' ? 'resize-sidebar' : 'resize-queue');
    if (!handle) return;
    handle.addEventListener('pointerdown', (ev) => {
      if (ev.button != null && ev.button !== 0) return;
      ev.preventDefault();
      const startX = ev.clientX;
      const sideRect = document.querySelector('.sidebar').getBoundingClientRect();
      const queueRect = document.querySelector('.queue-panel').getBoundingClientRect();
      const startW = which === 'sidebar' ? sideRect.width : queueRect.width;
      const min = which === 'sidebar' ? 180 : 200;
      const max = which === 'sidebar' ? 460 : 520;
      let current = Math.round(startW);
      handle.classList.add('dragging');
      document.body.classList.add('resizing');
      try {
        handle.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      layoutDrag = { which, startX, startW, current, min, max, handle, app };
      const onMove = (e) => {
        if (!layoutDrag) return;
        const dx = e.clientX - layoutDrag.startX;
        let w = which === 'sidebar' ? layoutDrag.startW + dx : layoutDrag.startW - dx;
        w = Math.max(min, Math.min(max, Math.round(w)));
        layoutDrag.current = w;
        app.style.setProperty(which === 'sidebar' ? '--sidebar-w' : '--queue-w', `${w}px`);
      };
      const onEnd = () => {
        if (!layoutDrag) return;
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onEnd);
        handle.removeEventListener('pointercancel', onEnd);
        handle.classList.remove('dragging');
        document.body.classList.remove('resizing');
        const final = layoutDrag.current;
        layoutDrag = null;
        if (state) {
          if (which === 'sidebar') state.settings.sidebarWidth = final;
          else state.settings.queueWidth = final;
        }
        coreCall('settings:setLayout', which === 'sidebar' ? { sidebarWidth: final } : { queueWidth: final })
          .then((res) => {
            if (res?.state) applyState(res.state);
          })
          .catch(() => {});
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onEnd);
      handle.addEventListener('pointercancel', onEnd);
    });
  };
  attach('sidebar');
  attach('queue');
}

// ---------------------------------------------------------------------------
// End-of-track watchdog (YouTube / SoundCloud / Spotify)
// ---------------------------------------------------------------------------

function startEndedWatchdog() {
  setInterval(() => {
    if (!state || advancing || !currentEngine || !loadedKey) return;
    if (!state.queue?.isPlaying) return;
    const cur = getCurrentItem();
    if (!cur || endedKey === cur.item.id) return;
    if (currentEngine !== 'youtube' && currentEngine !== 'soundcloud' && currentEngine !== 'spotify') return;
    if (!(duration > 0) || !(position > 0)) return;
    const tol = currentEngine === 'spotify' ? 0.6 : currentEngine === 'youtube' ? 0.8 : 0.5;
    if (position >= duration - tol) {
      nearEndCount += 1;
      if (nearEndCount >= 2) {
        nearEndCount = 0;
        handleTrackEnded();
      }
    } else {
      nearEndCount = 0;
    }
  }, 700);
}

// YouTube sometimes leaves an iframe silent: the embed loads but never answers
// the listening handshake. Recreate that frame once or twice after a short wait.
function maybeRebuildYouTube(cur) {
  if (!cur || currentEngine !== 'youtube' || !state?.queue?.isPlaying || !ytFrame) return false;
  if (ytRebuildKey !== loadedKey) {
    ytRebuildKey = loadedKey;
    ytRebuildCount = 0;
  }
  const activity = ytFrameActivity.get(ytFrame);
  if (!activity || activity.count > 0) return false;
  if (Date.now() - activity.createdAt < 3000) return false;
  if (ytRebuildCount >= 2) return false;
  ytRebuildCount += 1;
  const resumeAt = position > 1 && (!duration || position < duration - 1.5) ? position : 0;
  loadItem(cur.item, true);
  if (resumeAt > 0) {
    pendingResumeSeek = resumeAt;
    position = resumeAt;
  }
  schedulePlayRetries();
  return true;
}

// Remote controls (CLI or another tab) can set the queue to playing before an
// iframe engine is ready, or a play command can be lost during a slow load.
// Re-send play while the queue says playing and the engine is not playing.
function startPlaybackWatchdog() {
  setInterval(() => {
    if (!state?.queue?.isPlaying || !loadedKey || advancing || pendingResumeSeek > 0) {
      playStallTicks = 0;
      return;
    }
    const cur = getCurrentItem();
    if (!cur || cur.item.id !== loadedKey || endedKey === loadedKey) return;
    let stalled = false;
    if (currentEngine === 'youtube') {
      if (maybeRebuildYouTube(cur)) return;
      const progressing = ytLastProgressAt > 0 && Date.now() - ytLastProgressAt < 3000;
      stalled = Boolean(ytFrame) && ytPlayerState !== 1 && ytPlayerState !== 3 && !progressing;
    } else if (currentEngine === 'soundcloud') {
      stalled = scReady && Date.now() - scLastProgressAt > 2500;
    } else if (currentEngine === 'spotify') {
      stalled = spReady && (spPlaybackPaused === true || Date.now() - spLastProgressAt > 3000);
    } else if (currentEngine === 'direct') {
      const media = directEl();
      stalled = Boolean(media && media.paused);
    }
    if (!stalled) {
      playStallTicks = 0;
      return;
    }
    playStallTicks += 1;
    if (playStallTicks <= 5) playEngine();
    else notifyPlayBlocked(cur.item.id);
  }, 2000);
}

// A click or key press unlocks browser audio after an autoplay block.
function bindPlaybackGestureUnlock() {
  const unlock = () => {
    if (!state?.queue?.isPlaying || !loadedKey || advancing || pendingResumeSeek > 0) return;
    playStallTicks = 0;
    if (currentEngine === 'direct') {
      const media = directEl();
      if (media && media.paused) playEngine();
    } else if (currentEngine === 'youtube') {
      const progressing = ytLastProgressAt > 0 && Date.now() - ytLastProgressAt < 2000;
      if (ytPlayerState !== 1 && ytPlayerState !== 3 && !progressing) playEngine();
    } else if (currentEngine === 'soundcloud') {
      if (scReady && Date.now() - scLastProgressAt > 1200) playEngine();
    } else if (currentEngine === 'spotify') {
      if (spReady && spPlaybackPaused !== false) playEngine();
    }
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
}

// ---------------------------------------------------------------------------
// Seeking, media events, keyboard
// ---------------------------------------------------------------------------

function initSeek() {
  const seek = $('seek');
  const ratioFrom = (ev) => {
    const rect = seek.getBoundingClientRect();
    return Math.min(1, Math.max(0, (ev.clientX - rect.left) / Math.max(1, rect.width)));
  };
  seek.addEventListener('pointerdown', (ev) => {
    if (!(duration > 0)) return;
    seeking = true;
    seekPreview = ratioFrom(ev);
    try {
      seek.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    updateProgressUi();
  });
  seek.addEventListener('pointermove', (ev) => {
    if (!seeking) return;
    seekPreview = ratioFrom(ev);
    updateProgressUi();
  });
  const finish = async (ev) => {
    if (!seeking) return;
    seeking = false;
    const ratio = seekPreview != null ? seekPreview : ratioFrom(ev);
    seekPreview = null;
    if (duration > 0) await seekTo(ratio * duration);
    else updateProgressUi();
  };
  seek.addEventListener('pointerup', finish);
  seek.addEventListener('pointercancel', () => {
    seeking = false;
    seekPreview = null;
    updateProgressUi();
  });
  seek.addEventListener('keydown', async (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!(duration > 0)) return;
    const base = seeking && seekPreview != null ? seekPreview * duration : position;
    const delta = ev.key === 'ArrowRight' ? 5 : -5;
    await seekTo(Math.max(0, Math.min(duration, base + delta)));
  });
}

function bindMediaEvents() {
  window.addEventListener('message', (ev) => {
    onYouTubeMessage(ev);
    onSoundCloudMessage(ev);
    onSpotifyMessage(ev);
  });
  const media = directEl();
  media.addEventListener('timeupdate', () => {
    if (currentEngine !== 'direct') return;
    position = media.currentTime || 0;
    notePlaybackPosition(position);
    if (Number.isFinite(media.duration) && media.duration > 0) duration = media.duration;
    updateProgressUi();
  });
  media.addEventListener('play', () => {
    playStallTicks = 0;
    playBlockedHintKey = '';
    reportPlaybackProgress(true);
  });
  media.addEventListener('pause', () => reportPlaybackProgress(true));
  media.addEventListener('loadedmetadata', () => {
    if (currentEngine !== 'direct') return;
    if (Number.isFinite(media.duration) && media.duration > 0) {
      duration = media.duration;
      updateProgressUi();
    }
  });
  media.addEventListener('ended', () => {
    if (currentEngine === 'direct') handleTrackEnded();
  });
  media.addEventListener('error', () => {
    if (currentEngine === 'direct' && loadedKey) handlePlaybackError('This media could not be played. Check the URL or try the original page.');
  });
}

function closeSortMenu() {
  const menu = $('sort-menu');
  const btn = $('btn-sort');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleSortMenu() {
  const btn = $('btn-sort');
  const menu = $('sort-menu');
  if (!btn || !menu || btn.disabled) return;
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function updateSourceUi() {
  const wrap = $('search-dialog-filters');
  if (!wrap) return;
  for (const btn of wrap.querySelectorAll('[data-search-source]')) {
    btn.setAttribute('aria-pressed', btn.dataset.searchSource === externalFilter ? 'true' : 'false');
  }
}

function setSearchSourceFilter(value) {
  externalFilter = SOURCE_FILTERS.some((s) => s.value === value) ? value : 'youtube';
  updateSourceUi();
  const dlg = $('search-dialog');
  const q = $('global-search-input')?.value.trim() || '';
  if (dlg?.open && q) runDialogSearch(q, true);
  else if (dlg?.open) renderSearchDialog();
}

async function sortActivePlaylistBy(by) {
  closeSortMenu();
  const pl = getActivePlaylist();
  if (!by || !pl) return;
  const before = pl.items.map((i) => i.id);
  const res = await doOp('playlist:sort', { id: pl.id, by });
  if (res?.state) {
    playlistUndo = { playlistId: pl.id, itemIds: before, label: 'Undo sort' };
    renderLibrary();
  }
}

function onKeyDown(ev) {
  if (ev.defaultPrevented) return;
  if ($('app-dialog').open) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    openSearchDialog();
    return;
  }
  if (ev.key === 'Escape' && ctxMenu) {
    ev.preventDefault();
    closeContextMenu();
    return;
  }
  if (ev.key === 'Escape' && !$('sort-menu').hidden) {
    ev.preventDefault();
    closeSortMenu();
    return;
  }
  if (ev.key === 'Escape' && $('more-dialog')?.open) {
    ev.preventDefault();
    closeMoreSheet();
    return;
  }
  const tag = (ev.target?.tagName || '').toLowerCase();
  const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target?.isContentEditable;
  if (ev.code === 'Space') {
    if (isTyping || tag === 'button' || tag === 'a') return;
    ev.preventDefault();
    togglePlay();
    return;
  }
  if (isTyping) return;
  if (ev.key === 'ArrowRight' && ev.shiftKey) {
    ev.preventDefault();
    doOp('queue:next', { manual: true });
  } else if (ev.key === 'ArrowLeft' && ev.shiftKey) {
    ev.preventDefault();
    handlePrev();
  } else if (ev.key === 'ArrowRight') {
    ev.preventDefault();
    if (duration > 0) seekTo(Math.min(duration, position + 5));
  } else if (ev.key === 'ArrowLeft') {
    ev.preventDefault();
    if (duration > 0) seekTo(Math.max(0, position - 5));
  } else if (ev.key === 's' || ev.key === 'S') {
    doOp('queue:toggleShuffle');
  } else if (ev.key === 'r' || ev.key === 'R') {
    doOp('queue:cycleRepeat');
  } else if (ev.key === 'm' || ev.key === 'M') {
    toggleMute();
  } else if (ev.key === 'p' || ev.key === 'P') {
    manualPreload();
  }
}

// ---------------------------------------------------------------------------
// Event bindings & startup
// ---------------------------------------------------------------------------

function bindEvents() {
  $('btn-new-group').addEventListener('click', () => createGroupFlow());
  $('btn-new-playlist').addEventListener('click', createPlaylistFlow);
  $('btn-recap').addEventListener('click', () => openRecap());
  window.addEventListener('pagehide', () => {
    savePlaybackPosition(true);
    endPlaySession(false);
  });
  window.addEventListener('beforeunload', () => savePlaybackPosition(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      savePlaybackPosition(true);
      progressPlaySession();
    } else if (state?.queue?.isPlaying) {
      scheduleEndTimer();
    }
  });
  setInterval(() => {
    if (playSession) progressPlaySession();
  }, 8000);

  $('side-playlists').addEventListener('click', (ev) => {
    const moreBtn = ev.target.closest('[data-action="more"], [data-action="group-more"]');
    if (moreBtn) {
      ev.stopPropagation();
      const groupHead = moreBtn.closest('.side-group-head');
      if (groupHead) {
        const group = (state?.playlistGroups || []).find((g) => g.id === groupHead.dataset.groupId);
        if (group) openContextMenuFor(moreBtn, { title: group.name }, groupMenuEntries(group));
        return;
      }
      const sideItem = moreBtn.closest('.side-item');
      if (sideItem) {
        const pl = state?.playlists?.find((p) => p.id === sideItem.dataset.id);
        if (pl) openContextMenuFor(moreBtn, { title: pl.name }, playlistMenuEntries(pl));
      }
      return;
    }
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      ev.stopPropagation();
      const gid = groupHead.dataset.groupId;
      const actionBtn = ev.target.closest('[data-action]');
      const action = actionBtn ? actionBtn.dataset.action : 'group-toggle';
      if (action === 'group-toggle') toggleGroupCollapsed(gid);
      else if (action === 'group-rename') renameGroupFlow(gid);
      else if (action === 'group-delete') deleteGroupFlow(gid);
      return;
    }
    const item = ev.target.closest('.side-item');
    if (!item) return;
    const id = item.dataset.id;
    const actionBtn = ev.target.closest('[data-action]');
    const action = actionBtn ? actionBtn.dataset.action : 'select';
    if (action === 'select') {
      if (state.activePlaylistId !== id) resetSearch();
      closeExternalSearch(true);
      doOp('playlist:setActive', { id });
      if (isMobileView()) setMobileTab('now');
    } else if (action === 'rename') {
      ev.stopPropagation();
      renamePlaylistFlow(id);
    } else if (action === 'delete') {
      ev.stopPropagation();
      deletePlaylistFlow(id);
    }
  });

  $('empty-library').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-empty-action="create"]')) createPlaylistFlow();
  });

  $('btn-play-all').addEventListener('click', playAll);
  $('btn-shuffle-play').addEventListener('click', shufflePlay);
  $('btn-open-search').addEventListener('click', openSearchDialog);
  $('btn-your-radio').addEventListener('click', startYourRadio);

  // Mobile bottom navigation
  $('mnav-search').addEventListener('click', () => {
    closeMoreSheet();
    openSearchDialog();
  });
  $('mnav-playlists').addEventListener('click', () => {
    closeMoreSheet();
    setMobileTab('playlists');
  });
  $('mnav-now').addEventListener('click', () => {
    closeMoreSheet();
    setMobileTab('now');
  });
  $('mnav-playback').addEventListener('click', () => {
    closeMoreSheet();
    setMobileTab('playback');
  });
  $('mnav-more').addEventListener('click', () => {
    const dlg = $('more-dialog');
    if (dlg?.open) closeMoreSheet();
    else openMoreSheet();
  });
  $('more-close').addEventListener('click', closeMoreSheet);
  $('more-radio').addEventListener('click', () => {
    closeMoreSheet();
    startYourRadio();
  });
  $('more-recap').addEventListener('click', () => {
    closeMoreSheet();
    openRecap();
  });
  $('more-export').addEventListener('click', () => {
    closeMoreSheet();
    exportData();
  });
  $('more-import').addEventListener('click', () => {
    closeMoreSheet();
    $('import-file').click();
  });
  $('more-add-files').addEventListener('click', () => {
    closeMoreSheet();
    $('add-files-input').click();
  });
  $('more-install').addEventListener('click', async () => {
    closeMoreSheet();
    if (!installPrompt) {
      showToast('Install Veena from your browser menu.', 'error');
      return;
    }
    const prompt = installPrompt;
    installPrompt = null;
    try {
      prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') showToast('Veena installed');
    } catch {
      showToast('Could not install Veena.', 'error');
    }
    const btn = $('more-install');
    if (btn) btn.hidden = true;
  });
  $('more-server').addEventListener('click', () => {
    closeMoreSheet();
    openSettingsDialog();
    setTimeout(() => $('settings-server-section')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  });
  $('more-settings').addEventListener('click', () => {
    closeMoreSheet();
    openSettingsDialog();
  });
  const moreDialog = $('more-dialog');
  moreDialog.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closeMoreSheet();
  });
  moreDialog.addEventListener('click', (ev) => {
    if (ev.target === moreDialog) closeMoreSheet();
  });
  document.addEventListener('click', (ev) => {
    const dlg = $('more-dialog');
    if (!dlg?.open) return;
    if (ev.target.closest?.('#more-dialog') || ev.target.closest?.('#mnav-more')) return;
    closeMoreSheet();
  });

  // Appearance settings
  $('btn-open-settings').addEventListener('click', openSettingsDialog);
  $('settings-close').addEventListener('click', closeSettingsDialog);
  $('settings-done').addEventListener('click', closeSettingsDialog);
  $('settings-reset').addEventListener('click', () => {
    syncSettingsControls(DEFAULT_APPEARANCE);
    applyAppearance(DEFAULT_APPEARANCE);
    setPipEnabled(true);
    saveAppearance();
  });
  $('settings-pip')?.addEventListener('click', () => {
    setPipEnabled(!pipEnabled);
  });
  for (const id of ['settings-color1', 'settings-colorMid', 'settings-color2', 'settings-ui-size', 'settings-font']) {
    $(id).addEventListener('input', () => {
      applySettingsDraft();
      saveAppearance();
    });
    $(id).addEventListener('change', () => {
      applySettingsDraft();
      saveAppearance();
    });
  }
  initColorPickerControls();
  for (const btn of document.querySelectorAll('.settings-color-btn')) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const targetId = btn.dataset.colorTarget;
      if (colorPicker && colorPicker.targetId === targetId) {
        closeColorPicker();
        return;
      }
      openColorPicker(targetId, btn);
    });
  }
  $('settings-font-btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if ($('settings-font-menu').hidden) openFontMenu();
    else closeFontMenu();
  });
  $('settings-font-menu')?.addEventListener('click', (ev) => {
    const opt = ev.target.closest('[data-font]');
    if (!opt) return;
    syncFontControl(opt.dataset.font);
    closeFontMenu();
    applySettingsDraft();
    saveAppearance();
  });
  for (const btn of document.querySelectorAll('#server-mode [data-server-mode]')) {
    btn.addEventListener('click', async () => {
      if (btn.dataset.serverMode === 'server') {
        setServerModeUi('server', true);
        return;
      }
      setServerModeUi('local');
      if (serverInfo?.enabled) await useLocalServerFromSettings();
    });
  }
  $('settings-server-connect')?.addEventListener('click', connectServerFromSettings);
  $('settings-server-url')?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    connectServerFromSettings();
  });
  $('server-saved-list')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-server-url]');
    if (!btn) return;
    const input = $('settings-server-url');
    if (input) input.value = btn.dataset.serverUrl || '';
    connectServerFromSettings();
  });
  $('server-login-btn')?.addEventListener('click', serverLoginFromSettings);
  for (const id of ['server-login-user', 'server-login-pass']) {
    $(id)?.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      serverLoginFromSettings();
    });
  }
  $('server-logout-btn')?.addEventListener('click', serverLogoutFromSettings);
  $('server-pass-btn')?.addEventListener('click', serverChangePasswordFromSettings);
  $('server-add-user-btn')?.addEventListener('click', serverAddUserFromSettings);
  $('server-new-pass')?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    serverAddUserFromSettings();
  });
  $('server-users-list')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-remove-user]');
    if (!btn) return;
    serverRemoveUserFromSettings(btn.dataset.removeUser || '');
  });
  document.addEventListener('pointerdown', (ev) => {
    if (!colorPicker) return;
    if (ev.target?.closest?.('#color-picker') || ev.target?.closest?.('.settings-color-btn')) return;
    closeColorPicker();
  }, true);
  document.addEventListener('click', (ev) => {
    if ($('settings-font-menu')?.hidden) return;
    if (ev.target?.closest?.('#font-select')) return;
    closeFontMenu();
  });
  const settingsDialog = $('settings-dialog');
  settingsDialog.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    if (closeColorPicker()) return;
    if (closeFontMenu()) return;
    closeSettingsDialog();
  });
  settingsDialog.addEventListener('click', (ev) => {
    if (ev.target === settingsDialog) closeSettingsDialog();
  });
  $('btn-recommend-autoplay').addEventListener('click', toggleRecommendAutoplay);
  $('btn-sort').addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleSortMenu();
  });
  $('sort-menu').addEventListener('click', (ev) => {
    const option = ev.target.closest('[data-sort]');
    if (option) sortActivePlaylistBy(option.dataset.sort);
  });
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#sort-wrap')) closeSortMenu();
  });
  $('btn-undo-sort').addEventListener('click', async () => {
    if (!playlistUndo) return;
    const undo = playlistUndo;
    playlistUndo = null;
    const res = await doOp('playlist:restoreOrder', { id: undo.playlistId, itemIds: undo.itemIds });
    if (res?.state) showToast(undo.label === 'Undo reorder' ? 'Reorder undone' : 'Sort undone');
    if (state) renderLibrary();
  });
  $('search-input').addEventListener('input', runSearch);

  $('global-search-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const query = $('global-search-input').value.trim();
    if (query) runDialogSearch(query, true);
  });
  $('global-search-input').addEventListener('input', onDialogSearchInput);
  $('global-search-input').addEventListener('search', () => {
    const input = $('global-search-input');
    if (!input.value.trim()) onDialogSearchInput();
  });
  $('btn-search-dialog-clear').addEventListener('click', () => {
    const input = $('global-search-input');
    input.value = '';
    onDialogSearchInput();
    input.focus();
  });
  $('btn-search-dialog-close').addEventListener('click', closeSearchDialog);
  $('search-dialog-filters').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-search-source]');
    if (btn) setSearchSourceFilter(btn.dataset.searchSource);
  });
  $('btn-search-dialog-more').addEventListener('click', loadMoreDialogResults);
  $('search-dialog-results').addEventListener('click', (ev) => {
    const moreBtn = ev.target.closest('[data-action="sd-more"]');
    const addBtn = ev.target.closest('[data-action="sd-add"]');
    const row = ev.target.closest('.sd-row');
    if (!row) return;
    if (moreBtn) {
      ev.stopPropagation();
      openSearchRowMenu(row, moreBtn);
      return;
    }
    if (row.dataset.sdKind === 'local') {
      if (!addBtn) playDialogLocal(Number(row.dataset.sdIndex));
      return;
    }
    if (row.dataset.sdKind === 'external') {
      const source = row.dataset.sdSource;
      const index = Number(row.dataset.sdIndex);
      if (addBtn) addDialogExternal(source, index);
      else playDialogExternal(source, index);
    }
  });
  $('search-dialog-results').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const row = ev.target.closest('.sd-row');
    if (!row || ev.target.closest('button')) return;
    ev.preventDefault();
    row.click();
  });
  $('search-dialog-results').addEventListener('contextmenu', (ev) => {
    const row = ev.target.closest('.sd-row');
    if (!row) return;
    openSearchRowMenu(row, null, ev);
  });

  $('track-list').addEventListener('click', (ev) => {
    const moreBtn = ev.target.closest('[data-action="more"]');
    if (moreBtn) {
      ev.stopPropagation();
      openMoreMenuForTrackRow(moreBtn);
      return;
    }
    const row = ev.target.closest('.track-row');
    if (!row) return;
    const pl = getActivePlaylist();
    if (!pl) return;
    const itemId = row.dataset.id;
    if (ev.target.closest('[data-action="offline"]')) {
      ev.stopPropagation();
      const item = pl.items.find((i) => i.id === itemId);
      if (item) setOfflineCopy(item, !item.offline);
      return;
    }
    if (ev.target.closest('[data-action="remove"]')) {
      ev.stopPropagation();
      removeTrackFromPlaylist(pl.id, itemId);
      return;
    }
    playTrackItem(itemId);
  });

  $('queue-list').addEventListener('click', (ev) => {
    const row = ev.target.closest('.q-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    if (ev.target.closest('[data-action="q-more"]')) {
      ev.stopPropagation();
      const entry = getQueueEntries()[index];
      if (entry) openContextMenuFor(ev.target.closest('[data-action="q-more"]'), { title: entry.item.title || '' }, queueMenuEntries(entry, index));
      return;
    }
    doOp('queue:jump', { index });
  });
  $('btn-clear-queue').addEventListener('click', () => doOp('queue:clear'));

  $('btn-shuffle').addEventListener('click', () => doOp('queue:toggleShuffle'));
  $('btn-shuffle').setAttribute('aria-pressed', 'false');
  $('btn-repeat').addEventListener('click', () => doOp('queue:cycleRepeat'));
  $('btn-toggle').addEventListener('click', togglePlay);
  $('btn-next').addEventListener('click', () => doOp('queue:next', { manual: true }));
  $('btn-prev').addEventListener('click', handlePrev);
  $('btn-preload').addEventListener('click', manualPreload);
  $('btn-video-toggle').addEventListener('click', toggleVideoView);
  $('btn-pip').addEventListener('click', togglePictureInPicture);
  $('btn-fullscreen').addEventListener('click', toggleFullscreen);
  directEl().addEventListener('enterpictureinpicture', () => {
    if (state) renderHeroInfo();
  });
  directEl().addEventListener('leavepictureinpicture', () => {
    if (state) renderHeroInfo();
  });
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  $('art-stage').addEventListener('mousemove', wakeFullscreenControls);
  $('art-stage').addEventListener('pointermove', wakeFullscreenControls);
  $('art-stage').addEventListener('pointerdown', wakeFullscreenControls);
  $('btn-mute').addEventListener('click', toggleMute);
  $('volume').addEventListener('input', (ev) => setVolumeFromSlider(Number(ev.target.value)));
  document.addEventListener('keydown', onKeyDown);

  // Dialog
  $('dialog-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const inp = $('dialog-input');
    const sel = $('dialog-select');
    closeDialog({ ok: true, value: inp.hidden ? '' : inp.value, choice: sel.hidden ? '' : sel.value });
  });
  $('dialog-cancel').addEventListener('click', () => closeDialog({ ok: false }));
  const dlg = $('app-dialog');
  dlg.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closeDialog({ ok: false });
  });
  dlg.addEventListener('click', (ev) => {
    if (ev.target === dlg) closeDialog({ ok: false });
  });

  // Playlist picture editor
  $('btn-playlist-picture').addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (pl) openPictureEditor(pl.id);
  });
  $('picture-choose').addEventListener('click', () => $('picture-file').click());
  $('picture-file').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) {
      setPictureError('Choose an image file.');
      return;
    }
    try {
      pictureDraft = await fileToSquareDataUrl(file);
      pictureLoadFailed = false;
      setPictureError('');
      renderPicturePreview();
    } catch {
      setPictureError('This image could not be read.');
    }
  });
  $('picture-use-url').addEventListener('click', () => {
    const url = $('picture-url').value.trim();
    if (!url) {
      setPictureError('Paste an image link first.');
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      setPictureError('Picture links must start with http:// or https://.');
      return;
    }
    pictureDraft = url;
    pictureLoadFailed = false;
    setPictureError('');
    renderPicturePreview();
  });
  $('picture-url').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      $('picture-use-url').click();
    }
  });
  $('picture-remove').addEventListener('click', () => {
    pictureDraft = null;
    pictureLoadFailed = false;
    $('picture-url').value = '';
    $('picture-file').value = '';
    setPictureError('');
    renderPicturePreview();
  });
  $('picture-save').addEventListener('click', async () => {
    if (!picturePlaylistId) return;
    if (pictureLoadFailed) {
      setPictureError('This image could not be loaded. Check the link or choose another file.');
      return;
    }
    const id = picturePlaylistId;
    const value = pictureDraft;
    const res = await doOp('playlist:setThumbnail', { id, thumbnail: value });
    if (!res?.state) return;
    closePictureEditor();
    showToast(value ? 'Playlist picture updated' : 'Playlist picture removed');
  });
  $('picture-cancel').addEventListener('click', closePictureEditor);
  const pictureDlg = $('picture-dialog');
  pictureDlg.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closePictureEditor();
  });
  pictureDlg.addEventListener('click', (ev) => {
    if (ev.target === pictureDlg) closePictureEditor();
  });

  // Add-to-playlist picker
  $('picker-list').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-pick-id]');
    if (!btn || !pickerItems) return;
    const targetId = btn.dataset.pickId;
    const items = pickerItems;
    closePicker();
    addItemsToPlaylist(targetId, items);
  });
  $('picker-new').addEventListener('click', () => {
    const items = pickerItems;
    closePicker();
    if (items) createPlaylistAndAdd(items);
  });
  $('picker-cancel').addEventListener('click', closePicker);
  const pickerDlg = $('playlist-picker-dialog');
  pickerDlg.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closePicker();
  });
  pickerDlg.addEventListener('click', (ev) => {
    if (ev.target === pickerDlg) closePicker();
  });

  // Move-to-group picker
  $('group-picker-list').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-group-id]');
    if (!btn) return;
    if (groupPickerGroupId) {
      const groupId = groupPickerGroupId;
      const parentId = btn.dataset.groupId || null;
      closeGroupPicker();
      const res = await doOp('group:setParent', { id: groupId, parentId });
      if (res) showToast(parentId ? 'Group moved into another group' : 'Group moved to top level');
      return;
    }
    if (!groupPickerPlaylistId) return;
    const playlistId = groupPickerPlaylistId;
    const groupId = btn.dataset.groupId || null;
    closeGroupPicker();
    await doOp('playlist:setGroup', { id: playlistId, groupId });
  });
  $('group-picker-new').addEventListener('click', () => {
    const playlistId = groupPickerPlaylistId;
    if (!playlistId) return;
    closeGroupPicker();
    createGroupFlow(playlistId);
  });
  $('group-picker-cancel').addEventListener('click', closeGroupPicker);
  const groupPickerDlg = $('group-picker-dialog');
  groupPickerDlg.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    closeGroupPicker();
  });
  groupPickerDlg.addEventListener('click', (ev) => {
    if (ev.target === groupPickerDlg) closeGroupPicker();
  });

  // Hide and restore the sidebars.
  $('btn-hide-sidebar').addEventListener('click', () => doOp('settings:setLayout', { sidebarHidden: true }));
  $('btn-hide-queue').addEventListener('click', () => doOp('settings:setLayout', { queueHidden: true }));
  $('btn-show-sidebar').addEventListener('click', () => doOp('settings:setLayout', { sidebarHidden: false }));
  $('btn-show-queue').addEventListener('click', () => doOp('settings:setLayout', { queueHidden: false }));

  // Add local audio and video files.
  $('btn-add-files').addEventListener('click', () => $('add-files-input').click());
  $('add-files-input').addEventListener('change', async (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    await addLocalFiles(files);
  });

  // Export and import data
  $('btn-export-data').addEventListener('click', exportData);
  $('btn-import-data').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    await importDataFile(file);
  });
  initFileDropImport();

  initSeek();
  initTrackDnD();
  initQueueDnD();
  initSidebarDnD();
  initContextMenu();
  initResize();
  startEndedWatchdog();
  startPlaybackWatchdog();
  bindPlaybackGestureUnlock();
  bindMediaEvents();
}

async function importDroppedFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const isJson = (file) => /\.json$/i.test(file.name || '') || file.type === 'application/json';
  const isMedia = (file) => Boolean(LOCAL_FILE_KINDS[localFileExtension(file.name)]);
  const jsonFiles = list.filter(isJson);
  const mediaFiles = list.filter((f) => !isJson(f) && isMedia(f));
  const other = list.filter((f) => !isJson(f) && !isMedia(f));
  if (mediaFiles.length) await addLocalFiles(mediaFiles);
  for (const file of jsonFiles) await importDataFile(file);
  if (other.length) {
    showToast(
      `${other[0].name}: drop a Veena JSON export or an MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM or MP4 file.`,
      'error'
    );
  }
}

function initFileDropImport() {
  if (!document.body || document.getElementById('file-drop-overlay')) return;
  const overlay = document.createElement('div');
  overlay.id = 'file-drop-overlay';
  overlay.className = 'file-drop-overlay';
  overlay.hidden = true;
  overlay.innerHTML = `<div class="file-drop-card">${icon('upload')}<strong>Drop files to import</strong><span>Veena JSON exports, or audio and video files for the open playlist.</span></div>`;
  document.body.appendChild(overlay);
  let depth = 0;
  let lastDropSignature = '';
  let lastDropAt = 0;
  const hasFiles = (ev) => Array.from(ev.dataTransfer?.types || []).includes('Files');
  const shouldSkipDrop = (files) => {
    const signature = files.map((f) => `${f.name || ''}:${f.size || 0}`).sort().join('|');
    const now = Date.now();
    const duplicate = signature === lastDropSignature && now - lastDropAt < 5000;
    lastDropSignature = signature;
    lastDropAt = now;
    return duplicate;
  };
  const show = () => {
    overlay.hidden = false;
    document.body.classList.add('file-drop-active');
  };
  const hide = () => {
    depth = 0;
    overlay.hidden = true;
    document.body.classList.remove('file-drop-active');
  };
  window.addEventListener('dragenter', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    depth += 1;
    show();
  });
  window.addEventListener('dragover', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    try {
      ev.dataTransfer.dropEffect = 'copy';
    } catch {
      // ignore
    }
    show();
  });
  window.addEventListener('dragleave', (ev) => {
    if (!hasFiles(ev)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) hide();
  });
  window.addEventListener('drop', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const files = Array.from(ev.dataTransfer?.files || []);
    hide();
    if (shouldSkipDrop(files)) return;
    importDroppedFiles(files).catch((err) => showToast(err?.message || 'Import failed.', 'error'));
  });
  // Native app bridges (Android and iOS) send dropped files as base64 objects.
  window.__veenaNativeDrag = (active) => {
    if (active) show();
    else hide();
  };
  window.__veenaNativeDropFiles = (items) => {
    hide();
    const files = [];
    for (const item of Array.from(items || [])) {
      try {
        const bin = atob(String(item.data || ''));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        files.push(new File([bytes], item.name || 'dropped-file', { type: item.type || '' }));
      } catch {
        // Ignore an item that could not be decoded.
      }
    }
    if (!files.length) {
      showToast('No importable files were dropped.', 'error');
      return;
    }
    if (shouldSkipDrop(files)) return;
    importDroppedFiles(files).catch((err) => showToast(err?.message || 'Import failed.', 'error'));
  };
}

function applyExternalSeek(detail) {
  const cur = getCurrentItem();
  if (!cur || !detail) return;
  if (detail.itemId && cur.item.id !== detail.itemId) return;
  if (!(duration > 0)) return;
  const target = Math.max(0, Math.min(duration, Number(detail.seconds) || 0));
  seekTo(target);
}

window.addEventListener('veena:seek', (ev) => applyExternalSeek(ev.detail));
try {
  const barChannel = new BroadcastChannel('veena-player-bar');
  barChannel.addEventListener('message', (ev) => {
    if (ev.data?.type === 'seek') applyExternalSeek(ev.data);
  });
} catch {
  // BroadcastChannel is optional (older browsers).
}

async function main() {
  setupStaticIcons();
  setMobileTab('now');
  bindEvents();
  resumeCandidate = readStoredPlayback();
  try {
    serverInfo = await getServerInfo();
    updateMediaBase();
  } catch {
    // Server info is optional for local mode.
  }

  onStateChanged((next) => applyState(next));

  try {
    const snap = await coreCall('snapshot');
    applyState(snap.state);
  } catch (err) {
    showToast(err?.message || 'Veena could not start.', 'error');
    if (err?.code === 'auth:required' || err?.status === 401) {
      openSettingsDialog();
      setTimeout(() => $('settings-server-section')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 80);
      setTimeout(() => $('server-login-user')?.focus?.(), 180);
    }
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const serverError = params.get('serverError');
    if (serverError) {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      showToast(`Could not reach ${serverError}. Using the local Veena server instead.`, 'error');
      openSettingsDialog();
      setTimeout(() => $('settings-server-section')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 120);
    }
  } catch {
    // URL parsing is optional.
  }
}

main();
