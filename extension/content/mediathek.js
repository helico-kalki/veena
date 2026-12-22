// ARD Mediathek and ZDF Mediathek: current video detection and in-page add button.
// Direct MP4 URLs are taken from the page when present. If a page only exposes
// HLS, the service worker looks up the matching public broadcast item.
(() => {
  const B = window.__Veena;
  if (!B || B.mediathekLoaded) return;
  B.mediathekLoaded = true;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const SETTINGS_KEY = 'veena_state_v1';

  function sourceForHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (h === 'ardmediathek.de' || h.endsWith('.ardmediathek.de')) return 'ard';
    if (
      h === 'zdf.de' ||
      h.endsWith('.zdf.de') ||
      h === 'zdfheute.de' ||
      h.endsWith('.zdfheute.de') ||
      h === 'zdfmediathek.de' ||
      h.endsWith('.zdfmediathek.de')
    ) {
      return 'zdf';
    }
    return '';
  }

  function currentSource() {
    return sourceForHost(location.hostname);
  }

  const metaContent = (selector) => document.querySelector(selector)?.getAttribute('content')?.trim() || '';

  function parseIsoDuration(value) {
    const s = String(value || '').trim();
    if (!s) return null;
    if (/^\d+(\.\d+)?$/.test(s)) {
      const n = Number(s);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    const m = s.match(/^P(?:(\d+(?:\.\d+)?)D)?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
    if (!m) return null;
    const total = (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0);
    return total > 0 ? total : null;
  }

  function pageDuration() {
    const fromMeta = parseIsoDuration(
      metaContent('meta[itemprop="duration"]') ||
        metaContent('meta[property="video:duration"]') ||
        metaContent('meta[name="duration"]')
    );
    if (fromMeta) return fromMeta;
    const html = document.documentElement.innerHTML;
    const seconds = html.match(/durationSeconds\\?["']?\s*[:=]\s*(\d+)/);
    if (seconds && Number(seconds[1]) > 0) return Number(seconds[1]);
    const video = document.querySelector('video');
    if (video && Number.isFinite(video.duration) && video.duration > 0) return video.duration;
    return null;
  }

  function pageTitle() {
    const raw =
      metaContent('meta[property="og:title"]') ||
      metaContent('meta[name="twitter:title"]') ||
      clean(document.querySelector('h1')?.textContent) ||
      document.title ||
      '';
    return (
      clean(raw.replace(/\s+[-|–—]\s*(ARD Mediathek|ZDF Mediathek|ZDFheute|ZDF|ARD)\s*$/i, '')) ||
      'Untitled video'
    );
  }

  function canonicalUrl() {
    const og = metaContent('meta[property="og:url"]') || document.querySelector('link[rel="canonical"]')?.href || '';
    try {
      const u = new URL(og || location.href);
      if (/^https?:$/.test(u.protocol)) return `${u.origin}${u.pathname}`;
    } catch {
      // ignore
    }
    try {
      const u = new URL(location.href);
      return `${u.origin}${u.pathname}`;
    } catch {
      return location.href;
    }
  }

  function pageThumbnail() {
    const raw =
      metaContent('meta[property="og:image"]') ||
      metaContent('meta[name="twitter:image"]') ||
      metaContent('meta[itemprop="thumbnailUrl"]') ||
      document.querySelector('video[poster]')?.getAttribute('poster') ||
      '';
    if (!raw) return null;
    try {
      const u = new URL(raw, location.href);
      return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  }

  function isVideoPage(source) {
    const p = location.pathname.toLowerCase();
    if (source === 'ard') {
      if (/^\/(video|livestream|live)(\/|$)/.test(p)) return true;
      return metaContent('meta[property="og:type"]') === 'video.other' && Boolean(document.querySelector('video'));
    }
    if (/^\/(video|live|play)(\/|$)/.test(p)) return true;
    return metaContent('meta[property="og:type"]') === 'video.other' && Boolean(document.querySelector('video'));
  }

  function collectMediaUrls() {
    const urls = [];
    const seen = new Set();
    const add = (raw) => {
      let value = String(raw || '').trim();
      if (!value) return;
      value = value.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/^[\\"'\s]+|[\\"'\s]+$/g, '');
      if (!/^https?:\/\//i.test(value)) return;
      if (!/\.(mp4|webm|m4v|mov|m3u8)(\?|#|$)/i.test(value)) return;
      if (/\.(jpe?g|png|webp|gif|vtt|srt)(\?|#|$)/i.test(value)) return;
      const key = value.split('#')[0];
      if (seen.has(key)) return;
      seen.add(key);
      urls.push(key);
    };
    for (const el of document.querySelectorAll('video, audio, source')) {
      add(el.currentSrc || el.src || el.getAttribute('src') || el.getAttribute('data-src'));
    }
    for (const sel of [
      'meta[property="og:video"]',
      'meta[property="og:video:url"]',
      'meta[property="og:video:secure_url"]',
      'meta[name="twitter:player:stream"]',
    ]) {
      add(metaContent(sel));
    }
    const html = document.documentElement.innerHTML.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
    const re = /https?:\/\/[^\s"'<>\\]+?\.(?:mp4|webm|m4v|mov|m3u8)(?:\?[^\s"'<>\\]*)?/gi;
    let m;
    while ((m = re.exec(html)) !== null) add(m[0]);
    return urls;
  }

  function qualityScore(url) {
    let score = 0;
    if (/\.mp4(\?|#|$)/i.test(url)) score += 20;
    if (/webxxl/i.test(url)) score += 50;
    else if (/webxl/i.test(url)) score += 40;
    else if (/webl/i.test(url)) score += 30;
    else if (/webm/i.test(url)) score += 20;
    else if (/webs/i.test(url)) score += 10;
    const k = url.match(/(\d{3,4})k/i);
    if (k) score += Math.min(35, Math.round(Number(k[1]) / 150));
    const p = url.match(/_p(\d+)v\d+/i);
    if (p) score += Math.min(35, Math.round(Number(p[1]) / 2));
    return score;
  }

  function pickPlayUrl(urls) {
    const progressive = urls.filter((u) => !/\.m3u8(\?|#|$)/i.test(u) && !/\.csmil/i.test(u));
    if (progressive.length) {
      progressive.sort((a, b) => qualityScore(b) - qualityScore(a));
      return progressive[0];
    }
    return urls.find((u) => /\.m3u8(\?|#|$)/i.test(u)) || '';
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

  async function getMedia() {
    const source = currentSource();
    if (!source || !isVideoPage(source)) return { items: [], pagePlaylist: null };
    const title = pageTitle();
    const url = canonicalUrl();
    const thumbnail = pageThumbnail();
    const duration = pageDuration();
    const localPlayUrl = pickPlayUrl(collectMediaUrls());
    let playUrl = localPlayUrl;
    let artist = clean(metaContent('meta[property="og:site_name"]')) || (source === 'zdf' ? 'ZDF' : 'ARD Mediathek');
    let resolvedArtist = '';
    let resolvedDuration = null;

    // A page that only offers HLS still usually has a public MP4 item in MediathekView.
    if (!playUrl || /\.m3u8(\?|#|$)/i.test(playUrl)) {
      try {
        const resolved = await sendBg({ type: 'mediathek:resolve', source, url, title });
        if (resolved?.item?.playUrl) {
          playUrl = resolved.item.playUrl;
          resolvedArtist = clean(resolved.item.artist);
          resolvedDuration = Number(resolved.item.duration) || null;
        }
      } catch {
        // keep the local fallback
      }
    }
    if (resolvedArtist) artist = resolvedArtist;
    if (!playUrl) return { items: [], pagePlaylist: null };

    let sourceId = url;
    try {
      const segs = new URL(url).pathname.split('/').filter(Boolean);
      const last = (segs[segs.length - 1] || '').replace(/\.html?$/i, '');
      if (last) sourceId = last;
    } catch {
      // keep the page URL
    }

    return {
      items: [
        {
          title,
          artist,
          duration: duration || resolvedDuration || null,
          thumbnail,
          source,
          sourceId,
          url,
          playUrl,
          kind: 'video',
        },
      ],
      pagePlaylist: null,
    };
  }

  B.register({
    handles: (href) => {
      try {
        return Boolean(sourceForHost(new URL(href).hostname));
      } catch {
        return false;
      }
    },
    getMedia,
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
      transition: transform .15s ease, filter .15s ease, box-shadow .15s ease;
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
  let libraryState = null;
  let renderSeq = 0;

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

  async function toggleCurrentVideo() {
    const res = await getMedia();
    const item = res.items && res.items[0];
    if (!item) throw new Error('No playable video found on this page.');
    const snap = await sendBg({ type: 'core:call', op: 'snapshot', data: {} });
    if (!snap || snap.error) throw new Error(snap?.error || 'Veena core is not ready.');
    if (B.itemAdded(snap.state, item)) {
      const removed = await B.removeItemEverywhere(item, snap.state);
      if (!removed.removed) throw new Error('This video is no longer in your library.');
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
    const source = currentSource();
    let media = null;
    if (source && isVideoPage(source)) {
      try {
        media = await getMedia();
      } catch {
        media = null;
      }
    }
    if (seq !== renderSeq) return;
    actions.textContent = '';
    if (source && isVideoPage(source)) {
      const item = media?.items?.[0] || null;
      const added = Boolean(item && B.itemAdded(libraryState, item));
      actions.appendChild(makeButton(added ? 'Already added to Veena' : 'Add to Veena', toggleCurrentVideo, added));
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
