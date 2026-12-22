// Generic page-media detector + provider registry shared by the site content scripts.
(() => {
  if (window.__Veena?.version) return;

  const B = {
    version: 1,
    providers: [],
    register(provider) {
      if (provider && typeof provider.getMedia === 'function') {
        B.providers.push(provider);
      }
    },
    STATE_KEY: 'veena_state_v1',
    async loadState() {
      try {
        const stored = await chrome.storage.local.get(B.STATE_KEY);
        return stored?.[B.STATE_KEY] || null;
      } catch {
        return null;
      }
    },
    normalizeText(value) {
      return String(value || '').trim().toLowerCase();
    },
    itemMatches(a, b) {
      if (!a || !b) return false;
      const srcA = B.normalizeText(a.source);
      const srcB = B.normalizeText(b.source);
      if (srcA && srcB && srcA !== srcB) return false;
      const sidA = B.normalizeText(a.sourceId);
      const sidB = B.normalizeText(b.sourceId);
      if (sidA && sidB) return sidA === sidB;
      const urlA = B.normalizeText(a.url);
      const urlB = B.normalizeText(b.url);
      return Boolean(urlA && urlB && urlA === urlB);
    },
    itemAdded(state, item) {
      if (!state || !item) return false;
      return (state.playlists || []).some((pl) => (pl.items || []).some((it) => B.itemMatches(it, item)));
    },
    itemLocations(state, item) {
      const out = [];
      if (!state || !item) return out;
      for (const pl of state.playlists || []) {
        for (const it of pl.items || []) {
          if (B.itemMatches(it, item)) out.push({ playlistId: pl.id, itemId: it.id, playlistName: pl.name });
        }
      }
      return out;
    },
    sendBackground(msg) {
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
    },
    async removeItemEverywhere(item, existingState = null) {
      let st = existingState;
      if (!st) {
        const snap = await B.sendBackground({ type: 'core:call', op: 'snapshot', data: {} });
        if (!snap || snap.error) throw new Error(snap?.error || 'Veena core is not ready.');
        st = snap.state;
      }
      const locations = B.itemLocations(st, item);
      const names = [];
      for (const loc of locations) {
        const res = await B.sendBackground({
          type: 'core:call',
          op: 'items:remove',
          data: { playlistId: loc.playlistId, itemId: loc.itemId },
        });
        if (res && res.error) throw new Error(res.error);
        names.push(loc.playlistName);
      }
      return { removed: locations.length, names: [...new Set(names)] };
    },
    librarySig(state) {
      const pls = state?.playlists || [];
      let sig = `${pls.length}:`;
      for (const p of pls) sig += `${p.id}|${p.source || ''}|${p.sourceUrl || ''}|${p.items?.length || 0};`;
      return sig;
    },
    playlistUrlMatches(a, b) {
      if (!a || !b) return false;
      try {
        const ua = new URL(a, location.href);
        const ub = new URL(b, location.href);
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
    },
    playlistAdded(state, info) {
      if (!state || !info) return false;
      const source = B.normalizeText(info.source);
      const listId = B.normalizeText(info.listId);
      const pageUrl = info.url || location.href;
      return (state.playlists || []).some((pl) => {
        const plSource = B.normalizeText(pl.source);
        if (source && plSource && source !== plSource) return false;
        const sourceUrl = pl.sourceUrl;
        if (!sourceUrl) return false;
        if (listId) {
          try {
            const u = new URL(sourceUrl, location.href);
            const savedList = B.normalizeText(u.searchParams.get('list'));
            if (savedList && savedList === listId) return true;
          } catch {
            // fall through to URL path comparison
          }
        }
        return B.playlistUrlMatches(sourceUrl, pageUrl);
      });
    },
  };

  function metaContent(selector) {
    return document.querySelector(selector)?.getAttribute('content')?.trim() || '';
  }

  function genericMedia() {
    const candidates = [];
    for (const el of document.querySelectorAll('video, audio')) {
      const src = el.currentSrc || el.src || '';
      if (!/^https?:\/\//i.test(src)) continue; // blob:/data: cannot be played from the extension page
      const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null;
      const playing = !el.paused && !el.ended;
      const score = (playing ? 1e9 : 0) + (duration || 0) + (el.tagName === 'VIDEO' ? 5 : 0);
      candidates.push({ src, duration, tag: el.tagName.toLowerCase(), score });
    }
    if (!candidates.length) {
      const mediaExt = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|mp4|m4v|webm|mov|ogv)(\?|#|$)/i;
      for (const sel of [
        'meta[property="og:audio"]',
        'meta[property="og:audio:url"]',
        'meta[property="og:video:url"]',
        'meta[property="og:video:secure_url"]',
        'meta[name="twitter:player:stream"]',
      ]) {
        const content = metaContent(sel);
        if (content && /^https?:\/\//i.test(content) && mediaExt.test(content)) {
          candidates.push({ src: content, duration: null, tag: sel.includes('video') ? 'video' : 'audio', score: 1 });
          break;
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];

    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const rawTitle = metaContent('meta[property="og:title"]') || metaContent('meta[name="twitter:title"]') || document.title || '';
    const title =
      clean(rawTitle)
        .replace(/\s+[-|–—]\s+(YouTube|SoundCloud|Vimeo|Dailymotion|Twitch).*$/i, '')
        .trim() || 'Untitled media';
    const artist = clean(
      metaContent('meta[property="og:site_name"]') || metaContent('meta[name="author"]') || location.hostname.replace(/^www\./, '')
    );
    let thumbnail = metaContent('meta[property="og:image"]') || metaContent('meta[name="twitter:image"]');
    if (thumbnail) {
      try {
        thumbnail = new URL(thumbnail, location.href).href;
      } catch {
        thumbnail = '';
      }
    }
    return {
      title,
      artist,
      duration: best.duration,
      thumbnail: thumbnail || null,
      source: 'direct',
      sourceId: best.src,
      url: location.href,
      playUrl: best.src,
      kind: best.tag === 'video' ? 'video' : 'audio',
    };
  }

  B.collect = async () => {
    const items = [];
    let pagePlaylist = null;
    let handledBySite = false;

    for (const provider of B.providers.slice()) {
      try {
        if (provider.handles && !provider.handles(location.href)) continue;
        handledBySite = true;
        const res = await provider.getMedia();
        if (!res) continue;
        if (Array.isArray(res.items)) {
          for (const item of res.items) if (item) items.push(item);
        }
        if (res.pagePlaylist && !pagePlaylist) pagePlaylist = res.pagePlaylist;
      } catch (err) {
        console.warn('[Veena] provider error', err);
      }
    }

    const seen = new Set();
    const unique = items.filter((item) => {
      const key = `${item.source}|${item.sourceId || item.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (!handledBySite && unique.length === 0 && !pagePlaylist) {
      const generic = genericMedia();
      if (generic) return { ok: true, items: [generic], pagePlaylist: null };
    }
    return { ok: true, items: unique, pagePlaylist };
  };

  window.__Veena = B;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'veena:getPageMedia') {
      B.collect()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, items: [], pagePlaylist: null, error: String(err?.message || err) }));
      return true;
    }
    if (msg?.type === 'veena:getPlaylistPayload') {
      (async () => {
        for (const provider of B.providers.slice()) {
          if (typeof provider.getPlaylistPayload !== 'function') continue;
          if (provider.handles && !provider.handles(location.href)) continue;
          try {
            const payload = await provider.getPlaylistPayload();
            if (payload) return payload;
          } catch (err) {
            return { error: String(err?.message || err) };
          }
        }
        return { error: 'This page has no importable playlist.' };
      })()
        .then((payload) => sendResponse(payload))
        .catch((err) => sendResponse({ error: String(err?.message || err) }));
      return true;
    }
    return false;
  });
})();
