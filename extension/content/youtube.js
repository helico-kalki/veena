// YouTube & YouTube Music integration: current media detection, whole-playlist
// import (reads the page's own initial data, parsed in Rust) and in-page buttons.
(() => {
  const B = window.__Veena;
  if (!B || B.youtubeLoaded) return;
  B.youtubeLoaded = true;

  const isYtm = location.hostname === 'music.youtube.com';
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function parseClock(text) {
    const s = String(text || '').trim();
    const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
    if (!m) return null;
    if (m[3] != null) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function pickArtwork(md) {
    const art = md && Array.isArray(md.artwork) ? md.artwork : [];
    for (let i = art.length - 1; i >= 0; i--) {
      const src = art[i] && art[i].src;
      if (src && /^https?:\/\//.test(src)) return src;
    }
    return null;
  }

  function pageTitle() {
    if (isYtm) {
      const el = document.querySelector(
        'ytmusic-responsive-header-renderer .title, ytmusic-responsive-header-renderer h1, ytmusic-detail-header-renderer h1, ytmusic-playlist-shelf-renderer h2'
      );
      const domTitle = clean(el?.textContent);
      if (domTitle) return domTitle;
      return clean(document.title.replace(/\s*-\s*YouTube Music\s*$/i, ''));
    }
    const domTitle = clean(document.querySelector('ytd-playlist-header-renderer #title, ytd-playlist-header-renderer h1')?.textContent || '');
    if (domTitle) return domTitle;
    return clean(document.title.replace(/\s*-\s*YouTube\s*$/i, ''));
  }

  function domTitle() {
    if (isYtm) {
      const el = document.querySelector('ytmusic-player-bar .title, ytmusic-player-bar .song-title');
      if (el && clean(el.textContent)) return clean(el.textContent);
      return clean(document.title.replace(/\s*-\s*YouTube Music\s*$/i, ''));
    }
    const meta = document.querySelector('meta[name="title"]')?.getAttribute('content');
    if (meta) return clean(meta);
    return clean(document.title.replace(/\s*-\s*YouTube\s*$/i, ''));
  }

  function domArtist() {
    if (isYtm) {
      const el = document.querySelector('ytmusic-player-bar .byline, ytmusic-player-bar yt-formatted-string.byline');
      const text = clean(el?.textContent || '');
      if (text) return text.split(' • ')[0].trim();
      return '';
    }
    const sel = ['#owner #channel-name a', 'ytd-video-owner-renderer #channel-name a', '#owner yt-formatted-string a', '#channel-name a'];
    for (const s of sel) {
      const el = document.querySelector(s);
      if (el && clean(el.textContent)) return clean(el.textContent);
    }
    return '';
  }

  function videoDuration() {
    const v = document.querySelector('video');
    if (v && Number.isFinite(v.duration) && v.duration > 0) return v.duration;
    return null;
  }

  function playerBarDuration() {
    if (!isYtm) return null;
    const el = document.querySelector('ytmusic-player-bar .time-info, ytmusic-player-bar #time-info');
    if (!el) return null;
    const text = clean(el.textContent);
    const parts = text.split('/');
    if (parts.length < 2) return null;
    return parseClock(parts[parts.length - 1]);
  }

  function currentPlayerBarVideoId() {
    if (!isYtm) return null;
    const bar = document.querySelector('ytmusic-player-bar');
    if (!bar) return null;
    for (const a of bar.querySelectorAll('a[href*="watch"]')) {
      try {
        const v = new URL(a.href, location.href).searchParams.get('v');
        if (v) return v;
      } catch {
        // ignore
      }
    }
    return null;
  }

  function countDomRows() {
    const n = isYtm
      ? document.querySelectorAll('ytmusic-responsive-list-item-renderer').length
      : document.querySelectorAll('ytd-playlist-video-renderer').length;
    return n > 0 ? n : null;
  }

  async function getMedia() {
    const u = new URL(location.href);
    const v = u.searchParams.get('v');
    const list = u.searchParams.get('list');
    const items = [];

    let videoId = v;
    let fromPlayerBar = false;
    if (!videoId && isYtm) {
      // On YTM the player keeps playing while browsing: offer the current track.
      const barId = currentPlayerBarVideoId();
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      if (barId && md && clean(md.title)) {
        videoId = barId;
        fromPlayerBar = true;
      }
    }
    if (videoId) {
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      const title = clean(md && md.title) || domTitle();
      if (title && (v || fromPlayerBar)) {
        items.push({
          title,
          artist: clean(md && md.artist) || domArtist(),
          duration: videoDuration() || playerBarDuration(),
          thumbnail: pickArtwork(md) || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          source: 'youtube',
          sourceId: videoId,
          url: isYtm ? `https://music.youtube.com/watch?v=${videoId}` : `https://www.youtube.com/watch?v=${videoId}`,
          kind: isYtm ? 'track' : 'video',
        });
      }
    }

    let pagePlaylist = null;
    if (list && (u.pathname === '/playlist' || u.pathname === '/watch')) {
      const onPlaylistPage = u.pathname === '/playlist';
      pagePlaylist = {
        source: 'youtube',
        listId: list,
        title: onPlaylistPage ? pageTitle() : '',
        count: onPlaylistPage ? countDomRows() : null,
        style: isYtm ? 'ytmusic' : 'youtube',
      };
    }
    return { items, pagePlaylist };
  }

  // ---- Reading playlist data straight from the page HTML (current URL) ------

  function decodeJsString(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c !== '\\') {
        out += c;
        continue;
      }
      i++;
      const n = s[i];
      if (n === 'x') {
        out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16));
        i += 2;
      } else if (n === 'u') {
        out += String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16));
        i += 4;
      } else if (n === 'n') out += '\n';
      else if (n === 't') out += '\t';
      else if (n === 'r') out += '\r';
      else if (n === 'b') out += '\b';
      else if (n === 'f') out += '\f';
      else out += n;
    }
    return out;
  }

  function extractYtmInitialData(html) {
    const re = /initialData\.push\(\{path: '([^']*)', params: JSON\.parse\('((?:[^'\\]|\\.)*)'\), data: '((?:[^'\\]|\\.)*)'\}\)/g;
    const out = [];
    let m;
    while ((m = re.exec(html))) {
      try {
        out.push({
          path: decodeJsString(m[1]),
          params: JSON.parse(decodeJsString(m[2])),
          data: JSON.parse(decodeJsString(m[3])),
        });
      } catch {
        // skip malformed entry
      }
    }
    return out.length ? out : null;
  }

  function extractAssignedObject(html, name) {
    const re = new RegExp(`${name}["'\\]]?\\s*=\\s*\\{`);
    const m = re.exec(html);
    if (!m) return null;
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let inStr = false;
    let quote = '';
    let escaped = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) inStr = false;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inStr = true;
        quote = ch;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }

  function scrapeDomTracks() {
    const tracks = [];
    if (isYtm) {
      for (const row of document.querySelectorAll('ytmusic-responsive-list-item-renderer')) {
        const link = row.querySelector('a[href*="watch?v="]');
        if (!link) continue;
        let videoId = '';
        try {
          videoId = new URL(link.href, location.href).searchParams.get('v') || '';
        } catch {
          // ignore
        }
        if (!videoId) continue;
        const title = clean(link.getAttribute('title') || link.textContent);
        if (!title) continue;
        const cols = row.querySelectorAll('.flex-column');
        let artist = '';
        if (cols[1]) {
          artist = clean(cols[1].textContent).split(' • ')[0].trim();
        }
        let duration = null;
        for (const fixed of row.querySelectorAll('.fixed-column')) {
          const d = parseClock(clean(fixed.textContent));
          if (d) {
            duration = d;
            break;
          }
        }
        tracks.push({
          title,
          artist,
          sourceId: videoId,
          duration,
          url: `https://music.youtube.com/watch?v=${videoId}`,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        });
      }
    } else {
      for (const row of document.querySelectorAll('ytd-playlist-video-renderer')) {
        const link = row.querySelector('a#video-title, a#wc-endpoint');
        if (!link) continue;
        let videoId = '';
        try {
          videoId = new URL(link.href, location.href).searchParams.get('v') || '';
        } catch {
          // ignore
        }
        if (!videoId) continue;
        const title = clean(link.getAttribute('title') || link.textContent);
        if (!title) continue;
        const artistEl = row.querySelector('#byline-container yt-formatted-string#text a, #channel-name a, #text.ytd-channel-name a');
        const durEl = row.querySelector('#text.ytd-thumbnail-overlay-time-status-renderer, .badge-shape-wiz__text, span.ytd-thumbnail-overlay-time-status-renderer');
        tracks.push({
          title,
          artist: clean(artistEl && artistEl.textContent),
          sourceId: videoId,
          duration: parseClock(clean(durEl && durEl.textContent)),
          url: `https://www.youtube.com/watch?v=${videoId}`,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        });
      }
    }
    return tracks;
  }

  async function getPlaylistPayload() {
    const u = new URL(location.href);
    const list = u.searchParams.get('list');
    if (!list) return { error: 'No playlist found on this page.' };
    const title = pageTitle();
    const domTracks = scrapeDomTracks();
    let raw = null;
    let fetchFailed = false;
    try {
      const res = await fetch(location.href, { credentials: 'include' });
      if (res.ok) {
        const html = await res.text();
        raw = isYtm ? extractYtmInitialData(html) || extractAssignedObject(html, 'ytInitialData') : extractAssignedObject(html, 'ytInitialData');
      } else {
        fetchFailed = true;
      }
    } catch {
      fetchFailed = true;
    }
    if (!raw && !domTracks.length) {
      return {
        error: fetchFailed
          ? 'Could not download the playlist data. Reload the page and try again.'
          : 'Could not read the playlist from this page. Reload the page and try again.',
      };
    }
    return {
      kind: 'youtube',
      raw,
      expectedListId: list,
      url: location.href,
      title,
      domTracks,
      style: isYtm ? 'ytmusic' : 'youtube',
    };
  }

  const provider = {
    handles: (href) => /^https:\/\/(music|www)\.youtube\.com\//.test(href),
    getMedia,
    getPlaylistPayload,
  };
  B.register(provider);

  // ---- In-page action pill (Shadow DOM keeps site CSS out) -------------------

  const FONT_URL = chrome.runtime.getURL('fonts/Geist-Variable.woff2');
  const UI_CSS = `
    @font-face {
      font-family: "Geist";
      src: url("${FONT_URL}") format("woff2");
      font-weight: 100 900; font-style: normal; font-display: swap;
    }
    :host { all: initial; }
    .bp-actions {
      position: fixed; right: 20px; bottom: __BOTTOM__px; z-index: 2147483646;
      display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      font-family: "Geist", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, "Inter", Arial, sans-serif;
    }
    .bp-btn {
      display: inline-flex; align-items: center; gap: 8px; cursor: pointer;
      border: none; border-radius: 999px; padding: 9px 16px 9px 12px;
      font-size: 13px; font-weight: 700; line-height: 1.2; color: #fff;
      background: linear-gradient(135deg,#ff9a3d 0%,#ff3d8b 52%,#7b5cff 100%);
      box-shadow: 0 10px 26px rgba(255,61,139,.45), 0 2px 6px rgba(0,0,0,.35);
      transition: transform .15s ease, filter .15s ease, box-shadow .15s ease;
      font-family: inherit;
    }
    .bp-btn:hover { transform: translateY(-1px); filter: brightness(1.06); }
    .bp-btn:active { transform: translateY(0) scale(.98); }
    .bp-btn:disabled { opacity: .75; cursor: progress; transform: none; filter: none; }
    .bp-btn.added { background: linear-gradient(135deg,#16a34a,#0d9488); box-shadow: 0 10px 26px rgba(22,163,74,.38), 0 2px 6px rgba(0,0,0,.35); }
    .bp-btn.secondary {
      background: rgba(18, 16, 28, .82); border: 1px solid rgba(255,255,255,.18);
      box-shadow: 0 6px 18px rgba(0,0,0,.35); backdrop-filter: blur(10px);
      padding: 8px 14px; font-weight: 600;
    }
    .bp-btn.secondary:hover { background: rgba(34, 30, 52, .92); }
    .bp-btn.secondary.added { background: rgba(18, 40, 30, .86); border-color: rgba(52, 211, 153, .5); color: #b7ffe1; }
    .bp-btn img { width: 20px; height: 20px; border-radius: 6px; display: block; }
    .bp-toast {
      position: fixed; right: 20px; bottom: calc(__BOTTOM__px + 58px); z-index: 2147483647;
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
    const bottom = isYtm ? 84 : 24;
    const style = document.createElement('style');
    style.textContent = UI_CSS.replace(/__BOTTOM__/g, String(bottom));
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
    const res = await callCore('import:youtube', {
      raw: payload.raw,
      expectedListId: payload.expectedListId,
      url: payload.url,
      title: payload.title,
      domTracks: payload.domTracks,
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

  function makeButton(label, kind, handler, primary, added = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bp-btn${primary ? '' : ' secondary'}${added ? ' added' : ''}`;
    if (primary) {
      const img = document.createElement('img');
      img.src = chrome.runtime.getURL('icons/icon48.png');
      img.alt = '';
      btn.appendChild(img);
    }
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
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
    let u;
    try {
      u = new URL(location.href);
    } catch {
      return;
    }
    let media = null;
    try {
      media = await getMedia();
    } catch {
      media = null;
    }
    if (seq !== renderSeq) return;
    actions.textContent = '';
    const v = u.searchParams.get('v');
    const list = u.searchParams.get('list');
    const item = media?.items?.[0] || null;
    const itemAdded = Boolean(item && B.itemAdded(libraryState, item));
    const playlistInfo = media?.pagePlaylist
      ? { source: 'youtube', listId: media.pagePlaylist.listId || list, url: location.href }
      : null;
    const playlistAdded = Boolean(playlistInfo && B.playlistAdded(libraryState, playlistInfo));
    if (u.pathname === '/playlist' && list) {
      actions.appendChild(
        makeButton(playlistAdded ? 'Playlist already added' : 'Add playlist to Veena', 'primary', addPlaylist, true, playlistAdded)
      );
    } else if (v) {
      actions.appendChild(
        makeButton(itemAdded ? 'Already added to Veena' : 'Add to Veena', 'primary', toggleCurrentTrack, true, itemAdded)
      );
      if (list) {
        actions.appendChild(
          makeButton(playlistAdded ? 'Playlist already added' : 'Add whole playlist', 'secondary', addPlaylist, false, playlistAdded)
        );
      }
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
  window.addEventListener('yt-navigate-finish', renderActions);
  document.addEventListener('yt-page-data-updated', renderActions);
  setInterval(checkLocation, 600);
  renderActions();
})();
