// Spotify integration: track and playlist metadata from the public embed page
// (`__NEXT_DATA__`), in-page add buttons, and full playlist import.
// Playback happens in the player page through Spotify's embed iframe.
(() => {
  const B = window.__Veena;
  if (!B || B.spotifyLoaded) return;
  B.spotifyLoaded = true;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const SETTINGS_KEY = 'veena_state_v1';

  function getPageInfo() {
    const segs = location.pathname.split('/').filter(Boolean);
    let base = 0;
    if (segs[0] === 'embed') base = 1;
    const kind = segs[base] || '';
    const id = segs[base + 1] || '';
    if ((kind === 'track' || kind === 'playlist') && /^[A-Za-z0-9]+$/.test(id)) {
      return { kind, id };
    }
    return { kind: '', id: '' };
  }

  function pickImage(obj) {
    const urls = [];
    const push = (url, w) => {
      if (typeof url === 'string' && /^https?:\/\//.test(url)) urls.push({ url, w: Number(w) || 0 });
    };
    const vi = obj && obj.visualIdentity && obj.visualIdentity.image;
    if (Array.isArray(vi)) for (const im of vi) push(im && im.url, (im && (im.maxWidth || im.width)) || 0);
    const cover = obj && obj.coverArt && obj.coverArt.sources;
    if (Array.isArray(cover)) for (const src of cover) push(src && src.url, (src && src.width) || 0);
    if (Array.isArray(obj && obj.images)) for (const im of obj.images) push(im && im.url, (im && (im.width || im.maxWidth)) || 0);
    if (!urls.length) return null;
    if (urls.some((u) => u.w > 0)) {
      urls.sort((a, b) => a.w - b.w);
      const bigEnough = urls.find((u) => u.w >= 300);
      return (bigEnough || urls[urls.length - 1]).url;
    }
    return urls[0].url;
  }

  function msToSeconds(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 1000 ? n / 1000 : n;
  }

  function normalizeTrack(t, fallbackImage) {
    if (!t) return null;
    let id = '';
    const uri = String(t.uri || '');
    if (uri.startsWith('spotify:track:')) id = uri.slice('spotify:track:'.length);
    else if (t.id) id = String(t.id);
    if (!id) return null;
    let artist = clean(t.artist);
    if (!artist && Array.isArray(t.artists)) artist = clean(t.artists.map((a) => (a && (a.name || a)) || '').join(', '));
    if (!artist) artist = clean(t.subtitle) || 'Spotify';
    return {
      title: clean(t.title || t.name) || 'Spotify track',
      artist,
      duration: msToSeconds(t.duration),
      thumbnail: pickImage(t) || fallbackImage || null,
      source: 'spotify',
      sourceId: id,
      url: `https://open.spotify.com/track/${id}`,
      kind: 'track',
    };
  }

  // ---- Embed metadata (cached per URL) ---------------------------------------

  let embedCache = { href: '', at: 0, promise: null };

  function getEntity(kind, id) {
    const key = `${kind}/${id}`;
    if (embedCache.href === key && embedCache.promise && Date.now() - embedCache.at < 60000) {
      return embedCache.promise;
    }
    const promise = (async () => {
      const res = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, { credentials: 'include' });
      if (!res.ok) throw new Error(`Spotify returned ${res.status}.`);
      const html = await res.text();
      const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) throw new Error('Could not read Spotify page data.');
      const data = JSON.parse(m[1]);
      const entity = data?.props?.pageProps?.state?.data?.entity;
      if (!entity) throw new Error('Could not read Spotify page data.');
      return entity;
    })();
    embedCache = { href: key, at: Date.now(), promise };
    promise.catch(() => {
      if (embedCache.promise === promise) embedCache = { href: '', at: 0, promise: null };
    });
    return promise;
  }

  async function getMedia() {
    const info = getPageInfo();
    if (!info.kind) return { items: [], pagePlaylist: null };
    let entity;
    try {
      entity = await getEntity(info.kind, info.id);
    } catch {
      return { items: [], pagePlaylist: null };
    }
    if (info.kind === 'track') {
      const item = normalizeTrack(entity, pickImage(entity));
      return { items: item ? [item] : [], pagePlaylist: null };
    }
    const cover = pickImage(entity);
    const trackList = Array.isArray(entity.trackList) ? entity.trackList : [];
    return {
      items: [],
      pagePlaylist: {
        source: 'spotify',
        title: clean(entity.name) || 'Spotify playlist',
        count: trackList.length || null,
        style: 'spotify',
        image: cover,
      },
    };
  }

  async function getPlaylistPayload() {
    const info = getPageInfo();
    if (info.kind !== 'playlist') return { error: 'Open a Spotify playlist page to add a whole playlist.' };
    let entity;
    try {
      entity = await getEntity('playlist', info.id);
    } catch (err) {
      return { error: err?.message || 'Could not read this Spotify playlist.' };
    }
    const cover = pickImage(entity);
    const trackList = Array.isArray(entity.trackList) ? entity.trackList : [];
    const tracks = [];
    for (const t of trackList) {
      const item = normalizeTrack(t, cover);
      if (!item) continue;
      tracks.push({
        id: item.sourceId,
        title: item.title,
        artist: item.artist,
        duration: item.duration,
        thumbnail: item.thumbnail,
      });
    }
    if (!tracks.length) return { error: 'No tracks found in this Spotify playlist.' };
    return {
      kind: 'spotify',
      tracks,
      url: location.href,
      title: clean(entity.name) || 'Spotify playlist',
    };
  }

  B.register({
    handles: (href) => /^https:\/\/open\.spotify\.com\//.test(href),
    getMedia,
    getPlaylistPayload,
  });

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
      position: fixed; right: 20px; bottom: 96px; z-index: 2147483646;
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
      position: fixed; right: 20px; bottom: 154px; z-index: 2147483647;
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
  let pageButtonVisible = true;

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

  function applyPageButtonSetting(visible) {
    pageButtonVisible = visible !== false;
    if (ui) ui.host.style.display = pageButtonVisible && ui.actions.children.length ? 'block' : 'none';
  }

  let libraryState = null;
  let renderSeq = 0;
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
    // keep the button visible when storage is unavailable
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
    const targetId = st.settings?.lastTargetPlaylistId || st.activePlaylistId || st.playlists?.[0]?.id || null;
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
    const res = await callCore('import:spotify', {
      tracks: payload.tracks,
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
    if (info.kind === 'track') {
      const added = Boolean(item && B.itemAdded(libraryState, item));
      actions.appendChild(makeButton(added ? 'Already added to Veena' : 'Add track to Veena', toggleCurrentTrack, added));
    } else if (info.kind === 'playlist') {
      const playlistInfo = media?.pagePlaylist ? { source: 'spotify', url: location.href } : null;
      const added = Boolean(playlistInfo && B.playlistAdded(libraryState, playlistInfo));
      actions.appendChild(makeButton(added ? 'Playlist already added' : 'Add playlist to Veena', addPlaylist, added));
    }
    host.style.display = pageButtonVisible && actions.children.length ? 'block' : 'none';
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
