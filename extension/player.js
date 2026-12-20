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
} from './ui-shared.js';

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

let state = null;
let searchQuery = '';
let searchResults = null;
let externalSearch = null; // { query, loading, loadingMore, results: [{ source, items, error, hasMore, cursor, page }], error }
let externalFilter = 'youtube';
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

let ytFrame = null;
let scFrame = null;
let scReady = false;
let scListenersSent = false;
let scPendingSeek = null;
let spFrame = null;
let spReady = false;
let playSession = null; // { itemId, playIdPromise, lastPos, listened, lastSent }

// Next-track preload (one item ahead). Frames live in their final hosts so
// adopting them never moves/reloads an iframe.
let preload = { key: null, engine: null, itemId: null, frame: null, audio: null, ready: false };
let preloadTimer = null;

let ctxMenu = null; // { items, info }
let layoutDrag = null; // { which, startX, startW, current, handle, app }
let pickerItems = null; // tracks waiting for an "Add to playlist" target
let groupPickerPlaylistId = null;
let collapsedGroups = loadCollapsedGroups();
let picturePlaylistId = null;
let pictureDraft = null;
let pictureLoadFailed = false;

const SOURCE_FILTERS = [
  { value: 'youtube', label: 'YouTube Music' },
  { value: 'all', label: 'All sources' },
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

function offlineKey(item) {
  return `${item.source}:${item.id}`;
}

function offlineSourceUrl(item) {
  const url = item?.playUrl || item?.url || '';
  return /^https?:\/\//i.test(String(url)) ? String(url) : '';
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

async function setOfflineCopy(item, offline) {
  const pl = getActivePlaylist();
  if (!pl || !item) return;
  if (offline && !offlineEligible(item)) {
    showToast('Offline copies are only available for direct audio and video links.', 'error');
    return;
  }
  const key = offlineKey(item);
  if (!offline) {
    const res = await doOp('items:setOffline', { playlistId: pl.id, itemId: item.id, offline: false });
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
    const op = await doOp('items:setOffline', { playlistId: pl.id, itemId: item.id, offline: true });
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
  $('btn-new-group').innerHTML = icon('folder');
  $('btn-new-playlist').innerHTML = icon('plus');
  $('recap-cta-icon').innerHTML = icon('rewind');
  $('search-icon').innerHTML = icon('search');
  $('global-search-icon').innerHTML = icon('search');
  $('btn-global-search').innerHTML = icon('search');
  $('btn-undo-sort').innerHTML = `${icon('undo')}<span>Undo sort</span>`;
  $('sort-btn-icon').innerHTML = icon('sort');
  $('sort-menu-icon').innerHTML = icon('sort');
  $('sort-caret-icon').innerHTML = icon('chevron');
  $('source-btn-icon').innerHTML = icon('music');
  $('source-menu-icon').innerHTML = icon('music');
  $('source-caret-icon').innerHTML = icon('chevron');
  updateSourceUi();
  $('btn-external-close').innerHTML = icon('x');
  $('queue-empty-icon').innerHTML = icon('queue');
  $('btn-shuffle').innerHTML = icon('shuffle');
  $('btn-prev').innerHTML = icon('prev');
  $('btn-next').innerHTML = icon('next');
  $('btn-toggle').innerHTML = icon('play');
  $('btn-repeat').innerHTML = icon('repeat');
  $('btn-mute').innerHTML = icon('volume');
  $('btn-play-all').innerHTML = `${icon('play')}<span>Play all</span>`;
  $('btn-shuffle-play').innerHTML = `${icon('shuffle')}<span>Shuffle play</span>`;
  $('btn-clear-queue').innerHTML = `${icon('trash')}<span>Clear queue</span>`;
  $('btn-preload').innerHTML = icon('bolt');
  $('btn-playlist-picture').innerHTML = `${icon('image')}<span>Edit picture</span>`;
  $('btn-export-data').innerHTML = `${icon('download')}<span>Export data</span>`;
  $('btn-import-data').innerHTML = `${icon('upload')}<span>Import data</span>`;
  $('picture-choose').innerHTML = `${icon('image')}<span>Choose image…</span>`;
  $('picture-remove').innerHTML = `${icon('trash')}<span>Remove picture</span>`;
}

function sideItemHtml(pl, i) {
  const activeId = state.activePlaylistId;
  const cover = pl.thumbnail
    ? `<img src="${esc(pl.thumbnail)}" alt="" draggable="false">`
    : icon('music');
  return `<div class="side-item${pl.id === activeId ? ' active' : ''}" data-id="${esc(pl.id)}" data-index="${i}" draggable="true" title="Drag to reorder">
    <span class="side-grip" aria-hidden="true">${icon('grip')}</span>
    <button class="side-cover" type="button" data-action="select" style="${coverStyle(i)}" title="${esc(pl.name)}">${cover}</button>
    <button class="side-text" type="button" data-action="select">
      <span class="side-name">${esc(pl.name)}</span>
      <span class="side-count">${pl.items.length} track${pl.items.length === 1 ? '' : 's'}</span>
    </button>
    <div class="side-hover">
      <button class="iconbtn" type="button" data-action="rename" title="Rename playlist" aria-label="Rename playlist">${icon('edit')}</button>
      <button class="iconbtn del" type="button" data-action="delete" title="Delete playlist" aria-label="Delete playlist">${icon('trash')}</button>
    </div>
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
    const parts = [];
    for (const group of groups) {
      const members = byIndex.filter(({ pl }) => pl.groupId === group.id);
      const collapsed = collapsedGroups.has(group.id);
      parts.push(`<div class="side-group${collapsed ? ' collapsed' : ''}" data-group-id="${esc(group.id)}">
        <div class="side-group-head" data-group-id="${esc(group.id)}" title="Drag a playlist here">
          <button class="side-group-toggle" type="button" data-action="group-toggle" aria-expanded="${collapsed ? 'false' : 'true'}" title="${collapsed ? 'Expand group' : 'Collapse group'}" aria-label="${collapsed ? 'Expand group' : 'Collapse group'}">${icon('chevron')}</button>
          <span class="side-group-icon">${icon('folder')}</span>
          <span class="side-group-name">${esc(group.name)}</span>
          <div class="side-hover">
            <button class="iconbtn" type="button" data-action="group-rename" title="Rename group" aria-label="Rename group">${icon('edit')}</button>
            <button class="iconbtn del" type="button" data-action="group-delete" title="Delete group" aria-label="Delete group">${icon('trash')}</button>
          </div>
        </div>
        <div class="side-group-items">${members.length ? members.map(({ pl, i }) => sideItemHtml(pl, i)).join('') : `<div class="side-group-empty">Drop playlists here</div>`}</div>
      </div>`);
    }
    const loose = byIndex.filter(({ pl }) => !grouped.has(pl.id));
    if (loose.length) parts.push(loose.map(({ pl, i }) => sideItemHtml(pl, i)).join(''));
    list.innerHTML = parts.join('');
  }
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
  const chip = $('now-source');

  const toggleBtn = $('btn-video-toggle');
  const fsBtn = $('btn-fullscreen');

  if (!cur) {
    $('now-title').textContent = 'Nothing playing';
    $('now-artist').textContent = 'Pick a track from your playlist or press Shuffle play.';
    chip.hidden = true;
    link.hidden = true;
    toggleBtn.hidden = true;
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

  const item = cur.item;
  const engine = engineFor(item);
  const showVideo = shouldShowVideo(item);
  $('now-title').textContent = item.title || 'Untitled';
  $('now-artist').textContent = item.artist || sourceLabel(item);

  chip.hidden = false;
  chip.className = `chip ${sourceClass(item)}`;
  chip.textContent = sourceLabel(item);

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
  const sourceWrap = $('source-wrap');
  const closeExtBtn = $('btn-external-close');
  const playlistSearchBox = $('playlist-search-box');

  const extActive = Boolean(externalSearch);
  sourceWrap.hidden = !extActive;
  closeExtBtn.hidden = !extActive;
  eyebrow.hidden = extActive;
  playAll.hidden = extActive;
  shufflePlay.hidden = extActive;
  sortWrap.hidden = extActive;
  playlistSearchBox.hidden = extActive;
  if (extActive) {
    closeSortMenu();
    updateSourceUi();
    undoBtn.hidden = true;
    if (pictureBtn) pictureBtn.hidden = true;
    renderExternalSearch();
    return;
  }
  closeSourceMenu();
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
      <div class="empty-text">Create a playlist, then use the Veena icon in the toolbar to add songs and videos from YouTube Music, YouTube, SoundCloud, or any page with media. You can also search music from the search bar on the left and play results without adding them to a playlist.</div>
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
    undoBtn.innerHTML = `${icon('undo')}<span>${esc(playlistUndo.label || 'Undo sort')}</span>`;
    undoBtn.title = playlistUndo.label || 'Undo sort';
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
          <div class="row-artist">${esc(item.artist || sourceLabel(item))}</div>
        </div>
        <span class="chip row-source ${sourceClass(item)}">${esc(sourceLabel(item))}</span>
        <span class="row-duration">${item.duration ? fmtTime(item.duration) : '—'}</span>
        <div class="row-actions">
          ${offlineEligible(item) ? `<button class="iconbtn offline${item.offline ? ' active' : ''}" type="button" data-action="offline" title="${item.offline ? 'Remove offline copy' : 'Make available offline'}" aria-label="${item.offline ? 'Remove offline copy' : 'Make available offline'}" aria-pressed="${item.offline ? 'true' : 'false'}">${icon(item.offline ? 'check' : 'download')}</button>` : ''}
          <button class="iconbtn remove" type="button" data-action="remove" title="Remove from playlist" aria-label="Remove from playlist">${icon('trash')}</button>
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
          <div class="q-artist">${esc(item.artist || sourceLabel(item))}</div>
        </div>
        <span class="q-dur">${item.duration ? fmtTime(item.duration) : '—'}</span>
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
  if (ytFrame) {
    const frame = ytFrame;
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
function ytSendTo(frame, func, args = []) {
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), YT_ORIGIN);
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
      JSON.stringify({ event: 'listening', id: 'veena-yt', channel: 'widget' }),
      YT_ORIGIN
    );
  } catch {
    // ignore
  }
}

function ytListen() {
  ytListenTo(ytFrame);
}

function buildYouTubeFrame(item, isPreload) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
  iframe.setAttribute('allowfullscreen', '');
  iframe.setAttribute('frameborder', '0');
  iframe.title = item.title || 'YouTube player';
  const params = new URLSearchParams({
    enablejsapi: '1',
    autoplay: '0',
    controls: '0',
    rel: '0',
    playsinline: '1',
    modestbranding: '1',
    iv_load_policy: '3',
    disablekb: '1',
    fs: '0',
    origin: location.origin,
  });
  if (isPreload) {
    iframe.className = 'preload';
    params.set('mute', '1');
  }
  iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(item.sourceId)}?${params.toString()}`;
  iframe.addEventListener('load', () => {
    const isCurrent = ytFrame === iframe;
    const isPre = preload.engine === 'youtube' && preload.frame === iframe;
    if (!isCurrent && !isPre) return;
    ytListenTo(iframe);
    if (isCurrent) {
      ytSendTo(iframe, 'setVolume', [Math.round(effectiveVolume() * 100)]);
      ytSendTo(iframe, effectiveVolume() <= 0 ? 'mute' : 'unMute');
      if (state?.queue?.isPlaying) ytSendTo(iframe, 'playVideo');
    }
  });
  return iframe;
}

function createYouTube(item, autoplay) {
  destroyYouTube();
  currentEngine = 'youtube';
  const iframe = buildYouTubeFrame(item, false);
  ytFrame = iframe;
  $('video-holder').appendChild(iframe);
}

function adoptYouTube(item, p) {
  currentEngine = 'youtube';
  ytFrame = p.frame;
  ytFrame.classList.remove('preload');
  if (p.ready) {
    ytListenTo(ytFrame);
    ytSendTo(ytFrame, 'setVolume', [Math.round(effectiveVolume() * 100)]);
    ytSendTo(ytFrame, effectiveVolume() <= 0 ? 'mute' : 'unMute');
    if (state?.queue?.isPlaying) ytSendTo(ytFrame, 'playVideo');
  }
}

function handleYtPlayerState(info) {
  const st = typeof info === 'number' ? info : info && typeof info === 'object' ? info.playerState ?? info.state : null;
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
    case 'onReady':
      ytListen();
      ytSendCommand('setVolume', [Math.round(effectiveVolume() * 100)]);
      ytSendCommand(effectiveVolume() <= 0 ? 'mute' : 'unMute');
      if (state?.queue?.isPlaying) ytSendCommand('playVideo');
      break;
    case 'onStateChange':
      handleYtPlayerState(data.info);
      break;
    case 'infoDelivery':
      if (data.info && typeof data.info === 'object') {
        if (typeof data.info.playerState === 'number' && data.info.playerState === 0) {
          handleTrackEnded();
        }
        if (typeof data.info.currentTime === 'number') {
          position = data.info.currentTime;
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
  if (state?.queue?.isPlaying) scSend('play');
  else scSend('pause');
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
  scPendingSeek = null;
  const iframe = buildSoundCloudFrame(item, autoplay, false);
  scFrame = iframe;
  hiddenHost().appendChild(iframe);
  // Commands are sent when the widget sends its `ready` event (see onSoundCloudMessage).
}

function adoptSoundCloud(item, p) {
  currentEngine = 'soundcloud';
  scFrame = p.frame;
  scFrame.classList.remove('preload');
  scReady = Boolean(p.ready);
  scListenersSent = Boolean(p.ready);
  scPendingSeek = null;
  if (scReady) {
    scSend('setVolume', Math.round(effectiveVolume() * 100));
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
  const iframe = buildSpotifyFrame(item, false);
  spFrame = iframe;
  $('spotify-holder').appendChild(iframe);
}

function adoptSpotify(item, p) {
  currentEngine = 'spotify';
  spFrame = p.frame;
  spFrame.classList.remove('preload');
  spReady = Boolean(p.ready);
  if (spReady && state?.queue?.isPlaying) spSend('play');
}

function handleSpotifyReady(role) {
  if (role === 'preload') {
    if (preload.engine === 'spotify') preload.ready = true;
    renderHeroControls();
    return;
  }
  spReady = true;
  if (state?.queue?.isPlaying && !advancing) spSend('play');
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
    const url = item.playUrl || item.url;
    if (!/^https?:\/\//.test(url || '')) return;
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

// ---- Direct media element ----
function createDirect(item, autoplay) {
  destroyYouTube();
  destroySoundCloud();
  destroySpotify();
  currentEngine = 'direct';
  const media = directEl();
  $('video-holder').appendChild(media);
  media.controls = false;
  media.volume = Math.max(0, Math.min(1, volume));
  media.muted = muted;
  const token = item.id;
  const start = (src) => {
    if (loadedKey !== token || !src) return;
    media.src = src;
    media.load();
    if (autoplay) {
      media.play().catch(() => {
        // Autoplay can be blocked when the page was opened without a gesture.
        if (state?.queue?.isPlaying) doOp('queue:setPlaying', { playing: false });
      });
    }
  };
  const fallback = item.playUrl || item.url;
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
  position = 0;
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
      updateProgressUi();
    }
  } catch (err) {
    endedKey = null;
    showToast(err?.message || 'Could not advance the queue.', 'error');
  } finally {
    advancing = false;
  }
}

function syncPlayback() {
  const cur = getCurrentItem();
  if (!cur) {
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
    updateDocumentTitle();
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
  scheduleAutoPreload(50);
  updateDocumentTitle();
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

function applyLayout() {
  if (!state) return;
  const app = document.querySelector('.app');
  if (!app) return;
  const sw = Number(state.settings?.sidebarWidth) || 236;
  const qw = Number(state.settings?.queueWidth) || 304;
  app.style.setProperty('--sidebar-w', `${sw}px`);
  app.style.setProperty('--queue-w', `${qw}px`);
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
      showToast('This playlist is empty. Add tracks with the Veena toolbar icon.', 'error');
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

async function createGroupFlow(assignPlaylistId = null) {
  const name = await promptText({
    title: 'New group',
    text: 'Give your new playlist group a name.',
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
  const res = await doOp('group:create', { name: clean });
  if (!res?.groupId) return null;
  if (assignPlaylistId) {
    await doOp('playlist:setGroup', { id: assignPlaylistId, groupId: res.groupId });
  }
  showToast(`Created group “${res.name || clean}”`);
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
  const ok = await confirmAction({
    title: `Delete group “${group.name}”?`,
    text: 'Playlists inside this group stay in your library.',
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
}

function openGroupPicker(playlistId) {
  const pl = state?.playlists?.find((p) => p.id === playlistId);
  if (!pl) return;
  groupPickerPlaylistId = playlistId;
  $('group-picker-text').textContent = `Choose a group for “${pl.name}”.`;
  const groups = state.playlistGroups || [];
  const opt = (gid, name, sub, idx) => `<button class="picker-item" type="button" data-group-id="${esc(gid)}">
    <span class="picker-cover" style="${coverStyle(idx)}">${icon('folder')}</span>
    <span class="picker-text-wrap">
      <span class="picker-name">${esc(name)}</span>
      <span class="picker-count">${esc(sub)}</span>
    </span>
    ${(pl.groupId || null) === (gid || null) ? `<span class="picker-check">${icon('check')}</span>` : ''}
  </button>`;
  const rows = [opt('', 'No group', 'Show with ungrouped playlists', 0)];
  groups.forEach((g, i) => {
    const n = state.playlists.filter((p) => p.groupId === g.id).length;
    rows.push(opt(g.id, g.name, `${n} playlist${n === 1 ? '' : 's'}`, i + 1));
  });
  $('group-picker-list').innerHTML = rows.join('');
  const dlg = $('group-picker-dialog');
  if (!dlg.open) dlg.showModal();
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

function initSidebarDnD() {
  const list = $('side-playlists');
  list.addEventListener('dragstart', (ev) => {
    const el = ev.target.closest('.side-item');
    if (!el || !state) return;
    drag = { type: 'side', from: Number(el.dataset.index), id: el.dataset.id };
    el.classList.add('dragging');
    try {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', el.dataset.id || '');
    } catch {
      // ignore
    }
  });
  list.addEventListener('dragover', (ev) => {
    if (!drag || drag.type !== 'side') return;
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
    if (!el) return;
    ev.preventDefault();
    try {
      ev.dataTransfer.dropEffect = 'move';
    } catch {
      // ignore
    }
    const after = isAfterMidpoint(el, ev);
    clearDropIndicators(list);
    el.classList.add(after ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('drop', async (ev) => {
    if (!drag || drag.type !== 'side') return;
    ev.preventDefault();
    const dragId = drag.id;
    const dragFrom = drag.from;
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      const groupId = groupHead.dataset.groupId || null;
      cleanupDrag(list);
      await doOp('playlist:setGroup', { id: dragId, groupId });
      return;
    }
    const el = ev.target.closest('.side-item');
    if (!el) return;
    const total = state.playlists.length;
    const overIndex = Number(el.dataset.index);
    let to = overIndex + (isAfterMidpoint(el, ev) ? 1 : 0);
    if (dragFrom < to) to -= 1;
    to = Math.max(0, Math.min(total - 1, to));
    const targetPl = state.playlists.find((p) => p.id === el.dataset.id);
    const sourcePl = state.playlists.find((p) => p.id === dragId);
    const targetGroup = targetPl?.groupId || null;
    cleanupDrag(list);
    if (to !== dragFrom) await doOp('playlist:move', { from: dragFrom, to });
    if ((sourcePl?.groupId || null) !== targetGroup) {
      await doOp('playlist:setGroup', { id: dragId, groupId: targetGroup });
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


function exportFilename(prefix = 'veena-data', ext = 'json') {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.${ext}`;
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
        items: (pl.items || []).map(exportItemData),
      },
    };
    downloadJsonFile(payload, `veena-playlist-${slugifyFilename(pl.name)}.json`);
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
    downloadJsonFile(payload, `veena-song-${slugifyFilename(item.title)}.json`);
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
// Context menu
// ---------------------------------------------------------------------------

function closeContextMenu() {
  const menu = $('context-menu');
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  menu.innerHTML = '';
  ctxMenu = null;
}

function openContextMenu(ev, info, entries) {
  const menu = $('context-menu');
  closeContextMenu();
  const items = entries.filter(Boolean);
  if (!items.length) return;
  ev.preventDefault();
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
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, ev.clientX));
  const y = Math.max(8, Math.min(window.innerHeight - rect.height - 8, ev.clientY));
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.style.visibility = '';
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
    if (ctxMenu && !ev.target.closest('#context-menu')) closeContextMenu();
  }, true);
  window.addEventListener('blur', closeContextMenu);
  window.addEventListener('resize', closeContextMenu);
  document.addEventListener('scroll', () => {
    if (ctxMenu) closeContextMenu();
  }, true);

  $('track-list').addEventListener('contextmenu', (ev) => {
    const resultRow = ev.target.closest('.result-row');
    if (resultRow) {
      const source = resultRow.dataset.resultSource;
      const index = Number(resultRow.dataset.resultIndex);
      const item = findExternalResult(source, index);
      if (!item) return;
      const playable = isExternalPlayable(item);
      const label = sourceNameFor(item.source);
      const menu = [];
      if (playable) {
        menu.push({ label: 'Play now', icon: 'play', action: () => playExternalResult(source, index) });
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
      openContextMenu(ev, { title: item.title || '' }, menu);
      return;
    }
    const row = ev.target.closest('.track-row');
    if (!row) return;
    const pl = getActivePlaylist();
    if (!pl) return;
    const itemId = row.dataset.id;
    const item = pl.items.find((i) => i.id === itemId);
    if (!item) return;
    const menu = [
      { label: 'Play', icon: 'play', action: () => playTrackItem(itemId) },
      { label: 'Play next', icon: 'next', action: () => queuePlayNext(pl.id, itemId) },
      { label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(pl.id, itemId) },
      { label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist([item], item.title) },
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
    openContextMenu(ev, { title: item.title || '' }, menu);
  });

  $('side-playlists').addEventListener('contextmenu', (ev) => {
    const groupHead = ev.target.closest('.side-group-head');
    if (groupHead) {
      const gid = groupHead.dataset.groupId;
      const group = (state?.playlistGroups || []).find((g) => g.id === gid);
      if (!group) return;
      openContextMenu(ev, { title: group.name }, [
        { label: 'Rename group', icon: 'edit', action: () => renameGroupFlow(gid) },
        { label: 'Delete group', icon: 'trash', danger: true, action: () => deleteGroupFlow(gid) },
      ]);
      return;
    }
    const el = ev.target.closest('.side-item');
    if (!el) return;
    const id = el.dataset.id;
    const pl = state?.playlists?.find((p) => p.id === id);
    if (!pl) return;
    openContextMenu(ev, { title: pl.name }, [
      { label: 'Play playlist', icon: 'play', action: () => playPlaylistFrom(id) },
      { label: 'Play next', icon: 'next', action: () => queuePlayNext(id, null) },
      { label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(id, null) },
      { label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist(pl.items.slice(), pl.name) },
      { label: 'Move to group', icon: 'folder', action: () => openGroupPicker(id) },
      { label: 'Export playlist', icon: 'download', action: () => exportPlaylist(pl) },
      { label: 'Change picture', icon: 'image', sep: true, action: () => openPictureEditor(id) },
      { label: 'Rename', icon: 'edit', action: () => renamePlaylistFlow(id) },
      { label: 'Delete', icon: 'trash', danger: true, action: () => deletePlaylistFlow(id) },
    ]);
  });

  $('queue-list').addEventListener('contextmenu', (ev) => {
    const row = ev.target.closest('.q-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    const entry = getQueueEntries()[index];
    if (!entry) return;
    const menu = [{ label: 'Play now', icon: 'play', action: () => doOp('queue:jump', { index }) }];
    if (entry.playlistId) {
      menu.push({ label: 'Play next', icon: 'next', action: () => queuePlayNext(entry.playlistId, entry.itemId) });
      menu.push({ label: 'Add to queue', icon: 'queue', action: () => queueAddFrom(entry.playlistId, entry.itemId) });
    }
    menu.push({ label: 'Add to playlist', icon: 'plus', action: () => openAddToPlaylist([entry.item], entry.item.title) });
    openContextMenu(ev, { title: entry.item.title }, menu);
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
  const label = SOURCE_FILTERS.find((s) => s.value === externalFilter)?.label || 'YouTube Music';
  const btnLabel = $('source-btn-label');
  if (btnLabel) btnLabel.textContent = label;
  const menu = $('source-menu');
  if (menu) {
    for (const opt of menu.querySelectorAll('[data-source]')) {
      opt.setAttribute('aria-checked', opt.dataset.source === externalFilter ? 'true' : 'false');
    }
  }
}

function closeSourceMenu() {
  const menu = $('source-menu');
  const btn = $('btn-source');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleSourceMenu() {
  const btn = $('btn-source');
  const menu = $('source-menu');
  if (!btn || !menu || btn.disabled) return;
  closeSortMenu();
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setExternalFilter(value) {
  externalFilter = SOURCE_FILTERS.some((s) => s.value === value) ? value : 'youtube';
  closeSourceMenu();
  updateSourceUi();
  if (state) renderLibrary();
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
  if ($('app-dialog').open) return;
  if (ev.key === 'Escape' && ctxMenu) {
    closeContextMenu();
    return;
  }
  if (ev.key === 'Escape' && !$('source-menu').hidden) {
    closeSourceMenu();
    return;
  }
  if (ev.key === 'Escape' && !$('sort-menu').hidden) {
    closeSortMenu();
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
  window.addEventListener('pagehide', () => endPlaySession(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') progressPlaySession();
  });
  setInterval(() => {
    if (playSession) progressPlaySession();
  }, 8000);

  $('side-playlists').addEventListener('click', (ev) => {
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
  $('btn-sort').addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleSortMenu();
  });
  $('sort-menu').addEventListener('click', (ev) => {
    const option = ev.target.closest('[data-sort]');
    if (option) sortActivePlaylistBy(option.dataset.sort);
  });
  $('btn-source').addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleSourceMenu();
  });
  $('source-menu').addEventListener('click', (ev) => {
    const option = ev.target.closest('[data-source]');
    if (option) setExternalFilter(option.dataset.source);
  });
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#sort-wrap')) closeSortMenu();
    if (!ev.target.closest('#source-wrap')) closeSourceMenu();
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
    runGlobalSearch();
  });
  $('global-search-input').addEventListener('search', () => {
    const input = $('global-search-input');
    if (externalSearch && !input.value.trim()) closeExternalSearch(true);
  });
  $('btn-external-close').addEventListener('click', () => closeExternalSearch(true));

  $('track-list').addEventListener('click', (ev) => {
    const more = ev.target.closest('[data-action="more-results"]');
    if (more) {
      ev.stopPropagation();
      if (!more.disabled) loadMoreExternalResults();
      return;
    }
    const resultRow = ev.target.closest('.result-row');
    if (resultRow) {
      const source = resultRow.dataset.resultSource;
      const index = Number(resultRow.dataset.resultIndex);
      if (ev.target.closest('[data-action="add-result"]')) {
        ev.stopPropagation();
        addExternalResult(source, index);
      } else {
        playExternalResult(source, index);
      }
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
    doOp('queue:jump', { index: Number(row.dataset.index) });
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
  $('btn-fullscreen').addEventListener('click', toggleFullscreen);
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
    if (!btn || !groupPickerPlaylistId) return;
    const playlistId = groupPickerPlaylistId;
    const groupId = btn.dataset.groupId || null;
    closeGroupPicker();
    await doOp('playlist:setGroup', { id: playlistId, groupId });
  });
  $('group-picker-new').addEventListener('click', () => {
    const playlistId = groupPickerPlaylistId;
    closeGroupPicker();
    if (playlistId) createGroupFlow(playlistId);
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

  // Export and import data
  $('btn-export-data').addEventListener('click', exportData);
  $('btn-import-data').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    await importDataFile(file);
  });

  initSeek();
  initTrackDnD();
  initQueueDnD();
  initSidebarDnD();
  initContextMenu();
  initResize();
  startEndedWatchdog();
  bindMediaEvents();
}

async function main() {
  setupStaticIcons();
  bindEvents();

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'state:changed' && msg.state) applyState(msg.state);
  });

  try {
    const snap = await coreCall('snapshot');
    applyState(snap.state);
  } catch (err) {
    showToast(err?.message || 'Veena could not start.', 'error');
  }
}

main();
