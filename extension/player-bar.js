// Persistent bottom player bar shown on the player and recap pages.
// It shows the current queue item and controls it from any Veena page.
import { icon, esc, fmtTime, sourceLabel, coreCall, onStateChanged, openPlayer, applyAppearance } from './ui-shared.js';

if (globalThis.browser && !globalThis.chrome) globalThis.chrome = globalThis.browser;

const BAR_ID = 'veena-player-bar';

let state = null;
let currentId = null;
let position = 0;
let duration = 0;
let hasProgress = false;
let bar = null;
let dragging = false;
let channel = null;
try {
  channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('veena-player-bar') : null;
} catch {
  channel = null;
}

function currentEntry() {
  const q = state?.queue;
  if (!q) return null;
  if (q.currentExtra != null) {
    const entry = q.extra?.[q.currentExtra];
    if (!entry) return null;
    if (entry.item) return { item: entry.item, playlist: null };
    const pl = state.playlists.find((p) => p.id === entry.playlistId);
    const item = pl?.items.find((i) => i.id === entry.itemId);
    return item ? { item, playlist: pl } : null;
  }
  if (q.current == null || !q.playlistId) return null;
  const pl = state.playlists.find((p) => p.id === q.playlistId);
  const item = pl?.items.find((i) => i.id === q.itemIds?.[q.current]);
  return item ? { item, playlist: pl } : null;
}

function ensureBar() {
  if (bar && bar.isConnected) return bar;
  const el = document.createElement('div');
  el.id = BAR_ID;
  el.className = 'player-bar';
  el.hidden = true;
  el.innerHTML = `
    <div class="pb-progress" id="pb-progress" role="slider" tabindex="0" aria-label="Playback position" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0" title="Drag to seek"><div class="pb-progress-fill" id="pb-progress-fill"></div></div>
    <div class="pb-inner">
      <button class="pb-info" id="pb-info" type="button" title="Open player" aria-label="Open player">
        <span class="pb-art" id="pb-art"></span>
        <span class="pb-text">
          <span class="pb-title" id="pb-title"></span>
          <span class="pb-sub" id="pb-sub"></span>
        </span>
      </button>
      <div class="pb-controls">
        <button class="pb-btn" id="pb-shuffle" type="button" title="Shuffle" aria-label="Shuffle" aria-pressed="false"></button>
        <button class="pb-btn" id="pb-prev" type="button" title="Previous" aria-label="Previous"></button>
        <button class="pb-btn pb-play" id="pb-toggle" type="button" title="Play / Pause" aria-label="Play / Pause"></button>
        <button class="pb-btn" id="pb-next" type="button" title="Next" aria-label="Next"></button>
        <button class="pb-btn pb-repeat" id="pb-repeat" type="button" title="Repeat" aria-label="Repeat"></button>
      </div>
      <div class="pb-time">
        <span id="pb-time-current">--:--</span>
        <span class="pb-time-sep">/</span>
        <span id="pb-time-duration">--:--</span>
      </div>
    </div>`;
  document.body.appendChild(el);
  bar = el;

  const $ = (id) => el.querySelector(`#${id}`);
  $('pb-shuffle').innerHTML = icon('shuffle');
  $('pb-prev').innerHTML = icon('prev');
  $('pb-next').innerHTML = icon('next');
  $('pb-toggle').innerHTML = icon('play');
  $('pb-repeat').innerHTML = icon('repeat');

  $('pb-info').addEventListener('click', () => {
    if (document.getElementById('now-title')) {
      if (window.matchMedia?.('(max-width: 820px)').matches) document.getElementById('mnav-now')?.click();
      document.getElementById('main')?.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      openPlayer();
    }
  });
  $('pb-toggle').addEventListener('click', () => {
    if (!state?.queue) return;
    runOp('queue:setPlaying', { playing: !state.queue.isPlaying });
  });
  $('pb-prev').addEventListener('click', () => runOp('queue:prev'));
  $('pb-next').addEventListener('click', () => runOp('queue:next', { manual: true }));
  $('pb-shuffle').addEventListener('click', () => runOp('queue:toggleShuffle'));
  $('pb-repeat').addEventListener('click', () => runOp('queue:cycleRepeat'));
  wireProgress();
  return bar;
}

function previewSeek(seconds) {
  if (!(duration > 0)) return 0;
  position = Math.max(0, Math.min(duration, Number(seconds) || 0));
  hasProgress = true;
  renderProgress();
  return position;
}

function emitSeek(seconds) {
  if (!(duration > 0)) return;
  const target = Math.max(0, Math.min(duration, Number(seconds) || 0));
  position = target;
  hasProgress = true;
  renderProgress();
  const detail = { itemId: currentId, seconds: target };
  window.dispatchEvent(new CustomEvent('veena:seek', { detail }));
  try {
    channel?.postMessage({ type: 'seek', ...detail });
  } catch {
    // ignore channel errors
  }
}

function wireProgress() {
  const progress = bar.querySelector('#pb-progress');
  if (!progress) return;
  const ratioAt = (clientX) => {
    const rect = progress.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };
  progress.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || !(duration > 0)) return;
    dragging = true;
    progress.classList.add('dragging');
    try {
      progress.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    previewSeek(ratioAt(ev.clientX) * duration);
    ev.preventDefault();
  });
  progress.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    previewSeek(ratioAt(ev.clientX) * duration);
  });
  const finishDrag = (ev) => {
    if (!dragging) return;
    dragging = false;
    progress.classList.remove('dragging');
    try {
      progress.releasePointerCapture?.(ev.pointerId);
    } catch {
      // ignore
    }
    emitSeek(position);
  };
  progress.addEventListener('pointerup', finishDrag);
  progress.addEventListener('pointercancel', (ev) => {
    if (!dragging) return;
    dragging = false;
    progress.classList.remove('dragging');
    try {
      progress.releasePointerCapture?.(ev.pointerId);
    } catch {
      // ignore
    }
    renderProgress();
  });
  progress.addEventListener('keydown', (ev) => {
    if (!(duration > 0)) return;
    const base = hasProgress ? position : 0;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') previewSeek(base - 5);
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') previewSeek(base + 5);
    else if (ev.key === 'Home') previewSeek(0);
    else if (ev.key === 'End') previewSeek(duration);
    else return;
    ev.preventDefault();
    emitSeek(position);
  });
}

async function runOp(op, data = {}) {
  try {
    const res = await coreCall(op, data);
    if (res?.state) applyState(res.state);
  } catch (err) {
    console.warn('Veena player bar:', err?.message || err);
  }
}

function setArt(item) {
  const art = bar.querySelector('#pb-art');
  if (item.thumbnail && /^https?:\/\//i.test(item.thumbnail)) {
    art.innerHTML = `<img src="${esc(item.thumbnail)}" alt="">${icon(item.source === 'youtube' || item.kind === 'video' ? 'video' : 'music')}`;
    const img = art.querySelector('img');
    img.addEventListener('error', () => img.remove(), { once: true });
  } else {
    art.innerHTML = icon(item.source === 'youtube' || item.kind === 'video' ? 'video' : 'music');
  }
}

function renderProgress() {
  if (!bar) return;
  const fill = bar.querySelector('#pb-progress-fill');
  const progress = bar.querySelector('#pb-progress');
  const ratio = duration > 0 && hasProgress ? Math.min(1, Math.max(0, position / duration)) : 0;
  fill.style.width = `${ratio * 100}%`;
  progress?.classList.toggle('dragging', dragging);
  if (progress) {
    progress.setAttribute('aria-valuemax', String(Math.max(0, Math.round(duration || 0))));
    progress.setAttribute('aria-valuenow', String(Math.max(0, Math.round(hasProgress ? position : 0))));
    progress.setAttribute(
      'aria-valuetext',
      hasProgress ? `${fmtTime(position)} / ${duration > 0 ? fmtTime(duration) : '--:--'}` : 'No playback position'
    );
  }
  bar.querySelector('#pb-time-current').textContent = hasProgress ? fmtTime(position) : '--:--';
  bar.querySelector('#pb-time-duration').textContent = duration > 0 ? fmtTime(duration) : '--:--';
}

function updateProgress() {
  renderProgress();
}

function render() {
  const el = ensureBar();
  const cur = currentEntry();
  if (!cur) {
    el.hidden = true;
    document.body.classList.remove('has-player-bar');
    currentId = null;
    return;
  }
  const item = cur.item;
  el.hidden = false;
  document.body.classList.add('has-player-bar');

  if (item.id !== currentId) {
    currentId = item.id;
    position = 0;
    duration = Number(item.duration) || 0;
    hasProgress = false;
    dragging = false;
  }

  const title = el.querySelector('#pb-title');
  const sub = el.querySelector('#pb-sub');
  title.textContent = item.title || 'Untitled';
  sub.textContent = [item.artist || sourceLabel(item), sourceLabel(item)].filter(Boolean).join(' · ');
  el.querySelector('#pb-info').title = document.getElementById('now-title') ? 'Jump to now playing' : 'Open player';
  setArt(item);

  const q = state.queue || {};
  const playing = Boolean(q.isPlaying);
  const toggle = el.querySelector('#pb-toggle');
  toggle.innerHTML = icon(playing ? 'pause' : 'play');
  toggle.title = playing ? 'Pause' : 'Play';
  toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');

  const shuffleBtn = el.querySelector('#pb-shuffle');
  shuffleBtn.classList.toggle('active', Boolean(q.shuffle));
  shuffleBtn.setAttribute('aria-pressed', q.shuffle ? 'true' : 'false');

  const repeatBtn = el.querySelector('#pb-repeat');
  repeatBtn.classList.toggle('active', q.repeat && q.repeat !== 'off');
  repeatBtn.innerHTML =
    icon('repeat') +
    (q.repeat === 'one' ? '<span class="pb-repeat-badge">1</span>' : q.repeat === 'all' ? '<span class="pb-repeat-dot"></span>' : '');
  repeatBtn.title = q.repeat === 'one' ? 'Repeat: one track' : q.repeat === 'all' ? 'Repeat: all' : 'Repeat: off';

  updateProgress();
}

function applyState(next) {
  if (!next) return;
  state = next;
  applyAppearance(state.settings || {});
  render();
}

function init() {
  ensureBar();
  window.addEventListener('veena:progress', (ev) => {
    if (!bar || bar.hidden) return;
    const d = ev.detail || {};
    if (d.itemId && currentId && d.itemId !== currentId) return;
    if (dragging) return;
    hasProgress = true;
    if (typeof d.position === 'number' && Number.isFinite(d.position)) position = Math.max(0, d.position);
    if (typeof d.duration === 'number' && Number.isFinite(d.duration) && d.duration > 0) duration = d.duration;
    if (typeof d.playing === 'boolean' && state?.queue) {
      if (Boolean(state.queue.isPlaying) !== d.playing) {
        state = { ...state, queue: { ...state.queue, isPlaying: d.playing } };
        const playing = Boolean(state.queue.isPlaying);
        const toggle = bar.querySelector('#pb-toggle');
        if (toggle) {
          toggle.innerHTML = icon(playing ? 'pause' : 'play');
          toggle.title = playing ? 'Pause' : 'Play';
          toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
        }
      }
    }
    updateProgress();
  });
  onStateChanged(applyState);
  coreCall('snapshot')
    .then((res) => {
      if (res?.state) applyState(res.state);
    })
    .catch(() => {});
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
