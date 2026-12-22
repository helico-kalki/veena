// SoundCloud integration: track/set detection from page hydration data, in-page
// add buttons and full-set import (stub track ids are hydrated through the API).
(() => {
  const B = window.__Veena;
  if (!B || B.soundcloudLoaded) return;
  B.soundcloudLoaded = true;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  const RESERVED_FIRST = new Set([
    'discover', 'search', 'stream', 'you', 'upload', 'charts', 'tags', 'people', 'settings', 'messages',
    'notifications', 'mobile', 'terms-of-use', 'pages', 'imprint', 'jobs', 'artists', 'stations', 'imprints',
    'community', 'signin', 'signup', 'logout', 'oauth', 'connect', 'tracks', 'sets', 'popular', 'new',
    'playlists', 'feed', 'library', 'history', 'likes', 'following', 'followers', 'downloads', 'purchases',
    'terms', 'privacy', 'about', 'blog', 'developers', 'help', 'soundcloud',
  ]);
  const RESERVED_SECOND = new Set([
    'sets', 'likes', 'tracks', 'followers', 'following', 'comments', 'reposts', 'popular-tracks', 'albums',
    'spotlight', 'playlists', 'tabs', 'stats', 'recommended', 'related', 'sounds',
  ]);

  function getPageInfo() {
    const segs = location.pathname.split('/').filter(Boolean);
    const isSet = segs.length >= 3 && segs[1] === 'sets';
    const isTrack =
      !isSet && segs.length >= 2 && !RESERVED_FIRST.has(segs[0]) && !RESERVED_SECOND.has(segs[1]);
    return { segs, isSet, isTrack };
  }

  function upgradeArtwork(url) {
    if (!url || !/^https?:\/\//.test(url)) return null;
    return url.replace('-large.', '-t500x500.');
  }

  function normalizeTrack(t) {
    if (!t || t.id == null) return null;
    const user = t.user || {};
    const pm = t.publisher_metadata || {};
    const artist = clean(pm.artist) || clean(user.username) || 'SoundCloud';
    let duration = Number(t.duration || t.full_duration || 0) / 1000;
    if (!(duration > 0)) duration = null;
    return {
      title: clean(t.title) || 'SoundCloud track',
      artist,
      duration,
      thumbnail: upgradeArtwork(t.artwork_url) || upgradeArtwork(user.avatar_url) || null,
      source: 'soundcloud',
      sourceId: String(t.id),
      url: t.permalink_url || t.uri || '',
      kind: 'track',
    };
  }

  // ---- Hydration data (cached per URL) ---------------------------------------

  let hydrationCache = { href: '', at: 0, promise: null };

  function getHydration() {
    const href = location.href;
    if (hydrationCache.href === href && hydrationCache.promise && Date.now() - hydrationCache.at < 60000) {
      return hydrationCache.promise;
    }
    const promise = (async () => {
      const res = await fetch(href, { credentials: 'include' });
      if (!res.ok) throw new Error(`SoundCloud returned ${res.status}.`);
      const html = await res.text();
      const m = html.match(/window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);?\s*<\/script>/);
      if (!m) throw new Error('Could not read SoundCloud page data.');
      return JSON.parse(m[1]);
    })();
    hydrationCache = { href, at: Date.now(), promise };
    promise.catch(() => {
      if (hydrationCache.promise === promise) hydrationCache = { href: '', at: 0, promise: null };
    });
    return promise;
  }

  function hydratable(hydration, name) {
    if (!Array.isArray(hydration)) return null;
    const entry = hydration.find((h) => h && h.hydratable === name);
    return entry ? entry.data : null;
  }

  async function getMedia() {
    const info = getPageInfo();
    if (!info.isTrack && !info.isSet) return { items: [], pagePlaylist: null };
    let hydration;
    try {
      hydration = await getHydration();
    } catch {
      return { items: [], pagePlaylist: null };
    }
    const items = [];
    const sound = hydratable(hydration, 'sound');
    if ((info.isTrack || info.isSet) && sound) {
      const item = normalizeTrack(sound);
      if (item) items.push(item);
    }
    let pagePlaylist = null;
    if (info.isSet) {
      const pl = hydratable(hydration, 'playlist');
      if (pl && Array.isArray(pl.tracks)) {
        pagePlaylist = {
          source: 'soundcloud',
          title: clean(pl.title) || 'SoundCloud playlist',
          count: Number(pl.track_count) || pl.tracks.length || null,
          style: 'soundcloud',
        };
      }
    }
    return { items, pagePlaylist };
  }

  function sendBg(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message));
          else resolve(res);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * SoundCloud's hydration only ships full metadata for a handful of tracks in a
   * set; the remaining entries are `{id, kind, ...}` stubs. Hydrate those ids via
   * the public api-v2 endpoint using the page's client id.
   */
  async function hydrateFullPlaylist(playlist, hydration) {
    const tracks = Array.isArray(playlist.tracks) ? playlist.tracks.slice() : [];
    const stubIds = tracks
      .filter((t) => t && (!t.title || !t.permalink_url) && t.id != null)
      .map((t) => String(t.id));
    if (!stubIds.length) return playlist;
    const clientId = hydratable(hydration, 'apiClient')?.id;
    if (!clientId) return playlist;

    const fetched = new Map();
    const fetchBatch = async (ids) => {
      const url = `https://api-v2.soundcloud.com/tracks?ids=${ids.map(encodeURIComponent).join(',')}&client_id=${encodeURIComponent(clientId)}`;
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      if (!Array.isArray(list)) throw new Error('Unexpected SoundCloud response');
      for (const t of list) if (t && t.id != null) fetched.set(String(t.id), t);
    };

    const chunkSize = 30;
    const chunks = [];
    for (let i = 0; i < stubIds.length; i += chunkSize) chunks.push(stubIds.slice(i, i + chunkSize));
    await Promise.allSettled(chunks.map(fetchBatch));

    // Fallback: the service worker can fetch with host permissions if the page fetch was blocked.
    const missing = stubIds.filter((id) => !fetched.has(id));
    if (missing.length) {
      try {
        const res = await sendBg({ type: 'soundcloud:tracks', ids: missing, clientId });
        if (res && res.tracks) {
          for (const [id, track] of Object.entries(res.tracks)) fetched.set(String(id), track);
        }
      } catch {
        // keep the partial data
      }
    }

    const merged = [];
    for (const t of tracks) {
      if (t.title && t.permalink_url) {
        merged.push(t);
      } else {
        const full = fetched.get(String(t.id));
        if (full && full.title && full.permalink_url) merged.push(full);
      }
    }
    return { ...playlist, tracks: merged };
  }

  async function getPlaylistPayload() {
    const info = getPageInfo();
    if (!info.isSet) return { error: 'Open a SoundCloud set page to add a whole playlist.' };
    const hydration = await getHydration();
    const pl = hydratable(hydration, 'playlist');
    if (!pl) return { error: 'No SoundCloud playlist found on this page.' };
    const full = await hydrateFullPlaylist(pl, hydration);
    return {
      kind: 'soundcloud',
      raw: [{ hydratable: 'playlist', data: full }],
      url: location.href,
      title: clean(full.title),
    };
  }

  const provider = {
    handles: (href) => /^https:\/\/(m\.)?soundcloud\.com\//.test(href),
    getMedia,
    getPlaylistPayload,
  };
  B.register(provider);

  // ---- In-page action pill ----------------------------------------------------

  const FONT_URL = chrome.runtime.getURL('fonts/Geist-Variable.woff2');
  const UI_CSS = `
    @font-face {
      font-family: "Geist";
      src: url("${FONT_URL}") format("woff2");
      font-weight: 100 900; font-style: normal; font-display: swap;
    }
    :host { all: initial; }
    .bp-actions {
      position: fixed; right: 20px; bottom: 84px; z-index: 2147483646;
      display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      font-family: "Geist", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, "Inter", Arial, sans-serif;
    }
    .bp-btn {
      display: inline-flex; align-items: center; gap: 8px; cursor: pointer;
      border: none; border-radius: 999px; padding: 9px 16px 9px 12px;
      font-size: 13px; font-weight: 700; line-height: 1.2; color: #fff;
      background: linear-gradient(135deg,#ff9a3d 0%,#ff3d8b 52%,#7b5cff 100%);
      box-shadow: 0 10px 26px rgba(255,61,139,.45), 0 2px 6px rgba(0,0,0,.35);
      transition: transform .15s ease, filter .15s ease;
      font-family: inherit;
    }
    .bp-btn:hover { transform: translateY(-1px); filter: brightness(1.06); }
    .bp-btn:active { transform: translateY(0) scale(.98); }
    .bp-btn:disabled { opacity: .75; cursor: progress; transform: none; filter: none; }
    .bp-btn.added { background: linear-gradient(135deg,#16a34a,#0d9488); box-shadow: 0 10px 26px rgba(22,163,74,.38), 0 2px 6px rgba(0,0,0,.35); }
    .bp-btn img { width: 20px; height: 20px; border-radius: 6px; display: block; }
    .bp-toast {
      position: fixed; right: 20px; bottom: 142px; z-index: 2147483647;
      max-width: 320px; padding: 9px 13px; border-radius: 12px;
      background: rgba(18, 16, 28, .96); color: #f5f3ff;
      border: 1px solid rgba(255,255,255,.16);
      box-shadow: 0 12px 30px rgba(0,0,0,.5);
      font-family: "Geist", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif;
      font-size: 12.5px; font-weight: 550; line-height: 1.35;
      opacity: 0; transform: translateY(6px); pointer-events: none;
      transition: opacity .18s ease, transform .18s ease;
    }
    .bp-toast.show { opacity: 1; transform: translateY(0); }
    .bp-toast.error { border-color: rgba(255, 107, 107, .55); color: #ffc7c7; }
  `;

  let ui = null;
  let toastTimer = null;

  function ensureUi() {
    if (ui && ui.host.isConnected) return ui;
    const host = document.createElement('div');
    host.id = 'veena-action-root';
    host.style.cssText = 'all: initial; position: static;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = UI_CSS;
    const actions = document.createElement('div');
    actions.className = 'bp-actions';
    const toast = document.createElement('div');
    toast.className = 'bp-toast';
    shadow.append(style, actions, toast);
    (document.body || document.documentElement).appendChild(host);
    ui = { host, shadow, actions, toast };
    return ui;
  }

  function showToast(text, kind = 'ok') {
    const { toast } = ensureUi();
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.className = `bp-toast show${kind === 'error' ? ' error' : ''}`;
    toastTimer = setTimeout(() => {
      toast.className = 'bp-toast';
    }, 3400);
  }

  async function callCore(op, data = {}) {
    const res = await sendBg({ type: 'core:call', op, data });
    if (res && res.error) throw new Error(res.error);
    return res;
  }

  async function resolveTargetPlaylist(existingState = null) {
    let st = existingState;
    if (!st) {
      const snap = await sendBg({ type: 'core:call', op: 'snapshot', data: {} });
      if (!snap || snap.error) throw new Error(snap?.error || 'Veena core is not ready.');
      st = snap.state;
    }
    let targetId = st.settings?.lastTargetPlaylistId || st.activePlaylistId || st.playlists?.[0]?.id || null;
    if (!targetId) {
      const created = await callCore('playlist:create', { name: 'Favorites', activate: false });
      return { id: created.playlistId, name: 'Favorites' };
    }
    const pl = st.playlists.find((p) => p.id === targetId);
    return { id: targetId, name: pl?.name || 'playlist' };
  }

  async function toggleCurrentTrack() {
    const res = await getMedia();
    const item = res.items && res.items[0];
    if (!item) throw new Error('No track found on this page.');
    const snap = await sendBg({ type: 'core:call', op: 'snapshot', data: {} });
    if (!snap || snap.error) throw new Error(snap?.error || 'Veena core is not ready.');
    if (B.itemAdded(snap.state, item)) {
      const removed = await B.removeItemEverywhere(item, snap.state);
      if (!removed.removed) throw new Error('This track is no longer in your library.');
      showToast(
        removed.names.length === 1
          ? `Removed from “${removed.names[0]}”`
          : `Removed from ${removed.removed} playlist${removed.removed === 1 ? '' : 's'}`
      );
      return;
    }
    const target = await resolveTargetPlaylist(snap.state);
    const added = await callCore('items:add', { playlistId: target.id, items: [item] });
    showToast(added.added > 0 ? `Added to “${target.name}”` : `Already in “${target.name}”`);
  }

  async function addPlaylist() {
    const payload = await getPlaylistPayload();
    if (payload.error) throw new Error(payload.error);
    const res = await callCore('import:soundcloud', {
      raw: payload.raw,
      url: payload.url,
      title: payload.title,
    });
    const name = res.title || 'playlist';
    if (res.created) {
      showToast(`Saved “${name}” · ${res.added} track${res.added === 1 ? '' : 's'}`);
    } else if (res.added > 0) {
      showToast(`Added ${res.added} new track${res.added === 1 ? '' : 's'} to “${name}”`);
    } else {
      showToast(`All ${res.total} tracks are already in “${name}”`);
    }
  }

  let libraryState = null;
  let renderSeq = 0;

  function makeButton(label, handler, added = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bp-btn${added ? ' added' : ''}`;
    const img = document.createElement('img');
    img.src = chrome.runtime.getURL('icons/icon48.png');
    img.alt = '';
    const span = document.createElement('span');
    span.textContent = label;
    btn.append(img, span);
    btn.addEventListener('click', async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (btn.disabled) return;
      btn.disabled = true;
      span.textContent = added ? 'Removing…' : 'Adding…';
      try {
        await handler();
      } catch (err) {
        showToast(err?.message || 'Something went wrong.', 'error');
      } finally {
        btn.disabled = false;
        if (btn.isConnected) span.textContent = label;
      }
    });
    return btn;
  }

  async function renderActions() {
    const { host, actions } = ensureUi();
    const seq = ++renderSeq;
    const info = getPageInfo();
    let media = null;
    try {
      media = await getMedia();
    } catch {
      media = null;
    }
    if (seq !== renderSeq) return;
    actions.textContent = '';
    const item = media?.items?.[0] || null;
    if (info.isTrack) {
      const added = Boolean(item && B.itemAdded(libraryState, item));
      actions.appendChild(makeButton(added ? 'Already added to Veena' : 'Add track to Veena', toggleCurrentTrack, added));
    } else if (info.isSet) {
      const playlistInfo = media?.pagePlaylist
        ? { source: 'soundcloud', url: location.href }
        : null;
      const added = Boolean(playlistInfo && B.playlistAdded(libraryState, playlistInfo));
      actions.appendChild(makeButton(added ? 'Playlist already added' : 'Add playlist to Veena', addPlaylist, added));
    }
    host.style.display = pageButtonVisible && actions.children.length ? 'block' : 'none';
  }

  // The "Add ... to Veena" page button can be hidden from the popup.
  const SETTINGS_KEY = 'veena_state_v1';
  let pageButtonVisible = true;
  function applyPageButtonSetting(visible) {
    pageButtonVisible = visible !== false;
    if (ui) ui.host.style.display = pageButtonVisible && ui.actions.children.length ? 'block' : 'none';
  }
  try {
    chrome.storage.local.get(SETTINGS_KEY).then((stored) => {
      libraryState = stored?.[SETTINGS_KEY] || null;
      applyPageButtonSetting(stored?.[SETTINGS_KEY]?.settings?.showPageButton);
      renderActions();
    }).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[SETTINGS_KEY]) {
        const prevSig = B.librarySig(libraryState);
        libraryState = changes[SETTINGS_KEY].newValue || null;
        applyPageButtonSetting(changes[SETTINGS_KEY].newValue?.settings?.showPageButton);
        if (B.librarySig(libraryState) !== prevSig) renderActions();
      }
    });
  } catch {
    // storage is unavailable on some pages; keep the button visible
  }

  let lastHref = location.href;
  function checkLocation() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      renderActions();
    }
  }
  window.addEventListener('popstate', renderActions);
  setInterval(checkLocation, 600);
  renderActions();
})();
