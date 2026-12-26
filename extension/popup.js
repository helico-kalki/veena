import { LOGO_SVG, icon, esc, fmtTime, sourceLabel, sourceClass, coreCall, send, openPlayer, applyAppearance } from './ui-shared.js';

if (globalThis.browser && !globalThis.chrome) globalThis.chrome = globalThis.browser;

const $ = (id) => document.getElementById(id);

let state = null;
let tab = null;
let page = { items: [], pagePlaylist: null, unavailable: false, veenaPage: false, error: null };
let mode = 'track';
let feedback = null; // { playlistId, kind: 'ok'|'err', text }
let feedbackTimer = null;
let busyKey = null;
let toastTimer = null;

const COVER_GRADIENTS = [
  'linear-gradient(135deg,#ff9a3d,#ff3d8b)',
  'linear-gradient(135deg,#7b5cff,#3ab7ff)',
  'linear-gradient(135deg,#ff3d8b,#7b5cff)',
  'linear-gradient(135deg,#22c55e,#3ab7ff)',
  'linear-gradient(135deg,#f59e0b,#ef4444)',
  'linear-gradient(135deg,#a855f7,#ec4899)',
];

function coverStyle(index) {
  return `background:${COVER_GRADIENTS[index % COVER_GRADIENTS.length]}`;
}

function playlistName(id) {
  return state?.playlists?.find((p) => p.id === id)?.name || 'playlist';
}

function normSource(value) {
  return String(value || '').trim().toLowerCase();
}

function itemMatches(a, b) {
  if (!a || !b) return false;
  const srcA = normSource(a.source);
  const srcB = normSource(b.source);
  if (srcA && srcB && srcA !== srcB) return false;
  const sidA = String(a.sourceId || '').trim().toLowerCase();
  const sidB = String(b.sourceId || '').trim().toLowerCase();
  if (sidA && sidB) return sidA === sidB;
  const urlA = String(a.url || '').trim().toLowerCase();
  const urlB = String(b.url || '').trim().toLowerCase();
  return Boolean(urlA && urlB && urlA === urlB);
}

function itemAddedToLibrary(item) {
  if (!item || !state) return false;
  return (state.playlists || []).some((pl) => (pl.items || []).some((it) => itemMatches(it, item)));
}

function playlistUrlMatches(a, b) {
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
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
}

function pagePlaylistInfo() {
  const pl = page.pagePlaylist;
  if (!pl) return null;
  return { source: pl.source, url: pl.url || tab?.url || '' };
}

function playlistAddedToLibrary(pl, info) {
  if (!pl || !info) return false;
  if (!pl.sourceUrl) return false;
  const src = normSource(info.source);
  if (src && pl.source && normSource(pl.source) !== src) return false;
  return playlistUrlMatches(pl.sourceUrl, info.url);
}

function pageAddedState() {
  const item = page.items?.[0];
  if (item) return itemAddedToLibrary(item);
  const info = pagePlaylistInfo();
  if (info) {
    return (state?.playlists || []).some((pl) => playlistAddedToLibrary(pl, info));
  }
  return null;
}

function currentQueueItem() {
  const q = state?.queue;
  if (!q || q.current == null || !q.playlistId) return null;
  const playlist = state.playlists.find((p) => p.id === q.playlistId);
  if (!playlist) return null;
  const itemId = q.itemIds?.[q.current];
  const item = playlist.items.find((i) => i.id === itemId);
  if (!item) return null;
  return { item, playlist };
}

function showToast(text, kind = 'ok') {
  const el = $('popup-toast');
  clearTimeout(toastTimer);
  el.className = `popup-toast${kind === 'error' ? ' error' : ''}`;
  el.innerHTML = `${icon(kind === 'error' ? 'warning' : 'check')}<span>${esc(text)}</span>`;
  el.style.bottom = $('mini').hidden ? '16px' : '88px';
  el.hidden = false;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

function setFeedback(fb) {
  clearTimeout(feedbackTimer);
  feedback = fb;
  renderRows();
  if (fb) {
    feedbackTimer = setTimeout(() => {
      if (feedback === fb) {
        feedback = null;
        renderRows();
      }
    }, 3800);
  }
}

function chooseDefaultMode() {
  if (page.items.length > 0) mode = 'track';
  else if (page.pagePlaylist) mode = 'playlist';
  else mode = 'track';
}

function setThumb(imgEl, fallbackEl, url, fallbackIcon) {
  fallbackEl.innerHTML = icon(fallbackIcon);
  if (url) {
    imgEl.src = url;
    imgEl.hidden = false;
    fallbackEl.hidden = true;
    imgEl.onerror = () => {
      imgEl.hidden = true;
      fallbackEl.hidden = false;
    };
  } else {
    imgEl.removeAttribute('src');
    imgEl.hidden = true;
    fallbackEl.hidden = false;
  }
}

function isVeenaPageUrl(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'chrome-extension:' && u.hostname === chrome.runtime.id && /(?:^|\/)(?:player|recap)\.html$/i.test(u.pathname);
  } catch {
    return false;
  }
}

function renderPageCard() {
  const body = $('page-card-body');
  const empty = $('page-empty');
  const item = page.items?.[0];
  const playlist = page.pagePlaylist;

  if (page.veenaPage) {
    $('page-card').hidden = true;
    $('page-status').hidden = true;
    $('add-card').hidden = true;
    return;
  }
  $('page-card').hidden = false;

  if (!item && !playlist) {
    body.hidden = true;
    $('page-status').hidden = true;
    empty.hidden = false;
    const title = page.unavailable ? "Media detection isn't available here" : 'No media found on this page';
    const text = page.unavailable
      ? 'Open YouTube Music, YouTube, SoundCloud, Spotify, or any page with audio or video, then open Veena again.'
      : 'Start playing a track or video, or open a playlist page, then open Veena again.';
    empty.innerHTML = `<div class="pe-icon">${icon(page.unavailable ? 'warning' : 'search')}</div>
      <div><div class="pe-title">${esc(title)}</div><div class="pe-text">${esc(text)}</div></div>`;
    $('add-card').hidden = true;
    return;
  }

  body.hidden = false;
  empty.hidden = true;
  $('add-card').hidden = false;

  if (item) {
    $('page-eyebrow').textContent = 'On this page';
    $('page-title').textContent = item.title || 'Untitled';
    const subParts = [];
    subParts.push(`<span class="chip ${sourceClass(item)}">${esc(sourceLabel(item))}</span>`);
    if (item.artist) subParts.push(`<span class="artist">${esc(item.artist)}</span>`);
    if (item.duration) subParts.push(`<span class="dot">•</span><span>${fmtTime(item.duration)}</span>`);
    $('page-sub').innerHTML = subParts.join(' ');
    setThumb($('page-thumb'), $('page-thumb-fallback'), item.thumbnail || '', item.source === 'youtube' ? 'video' : 'music');
  } else {
    $('page-eyebrow').textContent = 'Playlist on this page';
    $('page-title').textContent = playlist.title || 'Playlist on this page';
    const pseudo = { source: playlist.source, kind: 'track' };
    const parts = [`<span class="chip ${sourceClass(pseudo)}">${esc(sourceLabel(pseudo) === 'YouTube Music' ? 'YouTube' : sourceLabel(pseudo))}</span>`];
    if (playlist.count) parts.push(`<span>${playlist.count} tracks</span>`);
    parts.push(`<span class="dot">•</span><span>Ready to import</span>`);
    $('page-sub').innerHTML = parts.join(' ');
    setThumb($('page-thumb'), $('page-thumb-fallback'), playlist.image || '', 'list');
  }

  const statusEl = $('page-status');
  const added = pageAddedState();
  if (statusEl) {
    statusEl.hidden = added === null;
    if (added !== null) {
      statusEl.className = `page-status ${added ? 'added' : 'not-added'}`;
      statusEl.innerHTML = `${icon(added ? 'check' : 'plus')}<span>${added ? 'Already added to Veena' : 'Not added to Veena'}</span>`;
    }
  }
}

function renderSeg() {
  const seg = $('mode-seg');
  const hasTrack = page.items.length > 0;
  const hasPlaylist = Boolean(page.pagePlaylist);
  seg.hidden = !(hasTrack && hasPlaylist);
  $('add-label').textContent = mode === 'playlist' ? 'Add playlist to' : 'Add to playlist';
  for (const btn of seg.querySelectorAll('.seg-btn')) {
    const m = btn.dataset.mode;
    btn.classList.toggle('active', m === mode);
    btn.disabled = m === 'track' ? !hasTrack : !hasPlaylist;
    if (m === 'playlist') {
      const count = page.pagePlaylist?.count;
      btn.textContent = count ? `Whole playlist (${count})` : 'Whole playlist';
    }
  }
}

function renderRows() {
  const container = $('playlist-rows');
  const playlists = state?.playlists || [];
  if (!playlists.length) {
    container.innerHTML = `<div class="rows-empty">No playlists yet. Create one below to start adding media.</div>`;
    return;
  }
  const target = state.settings?.lastTargetPlaylistId;
  const fbNow = feedback && Date.now() < (feedback.until || 0) ? feedback : null;
  container.innerHTML = playlists
    .map((pl, i) => {
      const isBusy = busyKey === pl.id;
      const fb = fbNow && fbNow.playlistId === pl.id ? fbNow : null;
      const classes = ['pl-row'];
      if (target === pl.id) classes.push('last');
      if (fb) classes.push(fb.kind === 'err' ? 'failed' : 'added');
      if (isBusy) classes.push('busy');
      const cover = pl.thumbnail
        ? `<img src="${esc(pl.thumbnail)}" alt="">`
        : icon('music');
      const info = pagePlaylistInfo();
      const present =
        mode === 'playlist'
          ? playlistAddedToLibrary(pl, info)
          : page.items?.[0]
            ? (pl.items || []).some((it) => itemMatches(it, page.items[0]))
            : false;
      if (present) classes.push('present');
      const statusText = present ? 'Already added' : 'Not added';
      let action;
      if (isBusy) action = 'Adding…';
      else if (fb) action = `${icon(fb.kind === 'err' ? 'x' : 'check')} ${esc(fb.text)}`;
      else if (present) action = `${icon('check')} Added`;
      else action = `${icon('plus')} ${mode === 'playlist' ? 'Add all' : 'Add'}`;
      const rowTitle = present ? 'Click to remove from this playlist' : mode === 'playlist' ? 'Add all tracks to this playlist' : 'Add to this playlist';
      return `<button type="button" class="${classes.join(' ')}" data-id="${esc(pl.id)}" role="listitem" title="${esc(rowTitle)}">
        <span class="pl-cover" style="${coverStyle(i)}">${cover}</span>
        <span class="pl-text"><span class="pl-name">${esc(pl.name)}</span><span class="pl-count">${statusText}</span></span>
        <span class="pl-action">${action}</span>
      </button>`;
    })
    .join('');
}

function renderMini() {
  const mini = $('mini');
  const cur = currentQueueItem();
  if (!cur) {
    mini.hidden = true;
    return;
  }
  mini.hidden = false;
  const { item } = cur;
  $('mini-title').textContent = item.title;
  const subBits = [];
  if (item.artist) subBits.push(item.artist);
  subBits.push(sourceLabel(item));
  $('mini-sub').textContent = subBits.join(' · ');
  const art = $('mini-art');
  const artFallback = $('mini-art-fallback');
  artFallback.innerHTML = icon('music');
  if (item.thumbnail) {
    art.src = item.thumbnail;
    art.hidden = false;
    artFallback.hidden = true;
    art.onerror = () => {
      art.hidden = true;
      artFallback.hidden = false;
    };
  } else {
    art.hidden = true;
    artFallback.hidden = false;
  }

  const q = state.queue;
  $('mini-toggle').innerHTML = icon(q.isPlaying ? 'pause' : 'play');
  $('mini-shuffle').classList.toggle('active', Boolean(q.shuffle));
  const repeatBtn = $('mini-repeat');
  repeatBtn.classList.toggle('active', q.repeat !== 'off');
  let extra = '';
  if (q.repeat === 'one') extra = '<span class="repeat-badge">1</span>';
  else if (q.repeat === 'all') extra = '<span class="repeat-dot"></span>';
  repeatBtn.innerHTML = icon('repeat') + extra;
  repeatBtn.title = q.repeat === 'one' ? 'Repeat: one track' : q.repeat === 'all' ? 'Repeat: all' : 'Repeat: off';
}

function renderAll() {
  if (!state) return;
  applyAppearance(state.settings || {});
  const pref = $('pref-page-btn');
  if (pref) pref.checked = state.settings?.showPageButton !== false;
  renderPageCard();
  renderSeg();
  renderRows();
  renderMini();
}

async function addTrackTo(playlistId) {
  const item = page.items?.[0];
  if (!item) throw new Error('No track found on this page.');
  const res = await coreCall('items:add', { playlistId, items: [item] });
  state = res.state;
  return res;
}

async function addPlaylistTo(playlistId, extra = {}) {
  const res = await send({ type: 'importPagePlaylist', tabId: tab?.id, targetPlaylistId: playlistId, ...extra });
  if (res?.error) throw new Error(res.error);
  state = res.state;
  return res;
}

function feedbackForAdd(res, playlistId) {
  if (res.added > 0) {
    return { playlistId, kind: 'ok', text: `+${res.added} added` };
  }
  return { playlistId, kind: 'ok', text: 'Already there' };
}

async function handleRowClick(playlistId) {
  if (busyKey) return;
  busyKey = playlistId;
  feedback = null;
  renderRows();
  try {
    if (mode === 'playlist') {
      const res = await addPlaylistTo(playlistId);
      const name = playlistName(playlistId);
      setFeedback({ playlistId, kind: 'ok', text: res.added > 0 ? `+${res.added} added` : 'Already there', until: Date.now() + 3800 });
      showToast(
        res.added > 0
          ? `Added ${res.added} track${res.added === 1 ? '' : 's'} to “${name}”`
          : `All tracks are already in “${name}”`
      );
    } else {
      const item = page.items?.[0];
      const target = state?.playlists?.find((p) => p.id === playlistId);
      const matches = item && target ? (target.items || []).filter((it) => itemMatches(it, item)) : [];
      if (matches.length) {
        for (const m of matches) {
          const res = await coreCall('items:remove', { playlistId, itemId: m.id });
          if (res?.state) state = res.state;
        }
        const name = playlistName(playlistId);
        setFeedback({ playlistId, kind: 'ok', text: matches.length > 1 ? `Removed ${matches.length}` : 'Removed', until: Date.now() + 3800 });
        showToast(`Removed from “${name}”`);
      } else {
        const res = await addTrackTo(playlistId);
        const name = playlistName(playlistId);
        setFeedback({ ...feedbackForAdd(res, playlistId), until: Date.now() + 3800 });
        showToast(res.added > 0 ? `Added to “${name}”` : `Already in “${name}”`);
      }
    }
  } catch (err) {
    setFeedback({ playlistId, kind: 'err', text: 'Failed', until: Date.now() + 3800 });
    showToast(err?.message || 'Could not add to this playlist.', 'error');
  } finally {
    busyKey = null;
    renderAll();
  }
}

async function handleNewPlaylistSubmit(ev) {
  ev.preventDefault();
  if (busyKey) return;
  const input = $('new-playlist-name');
  let name = input.value.trim();
  if (!name) {
    name = mode === 'playlist' ? page.pagePlaylist?.title || 'Imported Playlist' : 'New Playlist';
  }
  const submitBtn = ev.target.querySelector('button[type="submit"]');
  busyKey = 'new';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Adding…';
  }
  try {
    const created = await coreCall('playlist:create', { name, activate: false });
    state = created.state;
    const newId = created.playlistId;
    let res;
    if (mode === 'playlist') {
      res = await addPlaylistTo(newId);
      setFeedback({ playlistId: newId, kind: 'ok', text: `+${res.added} added`, until: Date.now() + 3800 });
      showToast(
        res.added > 0
          ? `Saved ${res.added} track${res.added === 1 ? '' : 's'} to “${playlistName(newId)}”`
          : 'All tracks are already in the new playlist'
      );
    } else {
      res = await addTrackTo(newId);
      setFeedback({ playlistId: newId, kind: 'ok', text: 'Added', until: Date.now() + 3800 });
      showToast(`Added to “${playlistName(newId)}”`);
    }
    hideNewForm();
  } catch (err) {
    showToast(err?.message || 'Could not create the playlist.', 'error');
    try {
      const snap = await coreCall('snapshot');
      state = snap.state;
    } catch {
      // ignore
    }
  } finally {
    busyKey = null;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create & add';
    }
    renderAll();
  }
}

function showNewForm() {
  $('new-playlist-form').hidden = false;
  $('btn-new-playlist').hidden = true;
  const input = $('new-playlist-name');
  input.placeholder = mode === 'playlist' ? page.pagePlaylist?.title || 'Playlist name' : 'Playlist name';
  input.focus();
}

function hideNewForm() {
  $('new-playlist-form').hidden = true;
  $('btn-new-playlist').hidden = false;
  $('new-playlist-name').value = '';
}

async function miniOp(op, data = {}) {
  try {
    const res = await coreCall(op, data);
    if (res?.state) {
      state = res.state;
      renderAll();
    }
  } catch (err) {
    showToast(err?.message || 'Player action failed.', 'error');
  }
}

function bindEvents() {
  $('btn-open-player').addEventListener('click', async () => {
    await openPlayer();
    window.close();
  });

  $('mini-info').addEventListener('click', async () => {
    await openPlayer();
    window.close();
  });

  $('mode-seg').addEventListener('click', (ev) => {
    const btn = ev.target.closest('.seg-btn');
    if (!btn || btn.disabled) return;
    mode = btn.dataset.mode;
    feedback = null;
    if (mode === 'playlist') hideNewForm();
    renderAll();
  });

  $('playlist-rows').addEventListener('click', (ev) => {
    const row = ev.target.closest('.pl-row');
    if (!row) return;
    handleRowClick(row.dataset.id);
  });

  $('btn-new-playlist').addEventListener('click', showNewForm);
  $('btn-new-cancel').addEventListener('click', hideNewForm);
  $('new-playlist-form').addEventListener('submit', handleNewPlaylistSubmit);

  $('pref-page-btn').addEventListener('change', async (ev) => {
    const visible = ev.target.checked;
    try {
      const res = await coreCall('settings:setShowPageButton', { visible });
      if (res?.state) state = res.state;
      showToast(visible ? 'Add button on pages: shown' : 'Add button on pages: hidden');
    } catch (err) {
      ev.target.checked = !visible;
      showToast(err?.message || 'Could not save the setting.', 'error');
    }
  });

  $('mini-shuffle').addEventListener('click', () => miniOp('queue:toggleShuffle'));
  $('mini-prev').addEventListener('click', () => miniOp('queue:prev'));
  $('mini-next').addEventListener('click', () => miniOp('queue:next', { manual: true }));
  $('mini-repeat').addEventListener('click', () => miniOp('queue:cycleRepeat'));
  $('mini-toggle').addEventListener('click', () => {
    if (!state?.queue) return;
    miniOp('queue:setPlaying', { playing: !state.queue.isPlaying });
  });
}

function setupIcons() {
  $('brand-logo').innerHTML = LOGO_SVG;
  $('btn-open-player').innerHTML = icon('queue');
  $('mini-prev').innerHTML = icon('prev');
  $('mini-next').innerHTML = icon('next');
  $('mini-shuffle').innerHTML = icon('shuffle');
  $('mini-repeat').innerHTML = icon('repeat');
  $('btn-open-player').title = 'Open player';
  $('mini-toggle').innerHTML = icon('play');
}

async function main() {
  setupIcons();
  bindEvents();

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'state:changed' && msg.state) {
      state = msg.state;
      renderAll();
    }
  });

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = activeTab || null;
    const veenaPage = isVeenaPageUrl(tab?.url);
    const [snap, pageMedia] = await Promise.all([
      coreCall('snapshot'),
      veenaPage
        ? Promise.resolve({ ok: false, items: [], pagePlaylist: null, unavailable: false })
        : tab
          ? send({ type: 'tab:collect', tabId: tab.id }).catch(() => ({
              ok: false,
              items: [],
              pagePlaylist: null,
              unavailable: true,
            }))
          : Promise.resolve({ ok: false, items: [], pagePlaylist: null, unavailable: true }),
    ]);
    state = snap.state;
    page = {
      items: Array.isArray(pageMedia?.items) ? pageMedia.items.filter(Boolean) : [],
      pagePlaylist: pageMedia?.pagePlaylist || null,
      unavailable: Boolean(pageMedia?.unavailable),
      veenaPage,
      error: pageMedia?.error || null,
    };
    chooseDefaultMode();
    renderAll();
  } catch (err) {
    page = { items: [], pagePlaylist: null, unavailable: false, veenaPage: false, error: String(err) };
    renderAll();
    showToast(err?.message || 'Veena could not load.', 'error');
  }
}

main();
