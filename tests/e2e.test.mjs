// End-to-end test: loads the real extension in headless Chrome and exercises
// the player, popup, content scripts, real YouTube Music and SoundCloud pages.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ext = path.resolve('extension');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veena-e2e-'));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YTM_URL = 'https://music.youtube.com/playlist?list=PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI';
const SC_TRACK_URL = 'https://soundcloud.com/forss/flickermood';
const SC_SET_URL = 'https://soundcloud.com/lofi_chill/sets/lofi-chill';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sortPlaylist(page, by) {
  await page.click('#btn-sort');
  await waitFor(() => page.evaluate(() => !document.getElementById('sort-menu').hidden), { label: 'sort menu open' });
  await page.click(`#sort-menu [data-sort="${by}"]`);
  await waitFor(() => page.evaluate(() => document.getElementById('sort-menu').hidden), { label: 'sort menu closed' });
}

async function pickSource(page, value) {
  await page.click('#btn-source');
  await waitFor(() => page.evaluate(() => !document.getElementById('source-menu').hidden), { label: 'source menu open' });
  await page.click(`#source-menu [data-source="${value}"]`);
  await waitFor(() => page.evaluate((v) => document.getElementById('source-btn-label')?.textContent === ({ youtube: 'YouTube Music', all: 'All sources', spotify: 'Spotify', soundcloud: 'SoundCloud', deezer: 'Deezer', ard: 'ARD Mediathek', zdf: 'ZDF Mediathek' })[v] && document.getElementById('source-menu').hidden, value), { label: `source menu picked ${value}` });
}

const actionStatus = (page) => page.evaluate(async () => ({
  text: await chrome.action.getBadgeText({}),
  title: await chrome.action.getTitle({}),
}));

async function waitFor(fn, { timeout = 12000, interval = 150, label = 'condition' } = {}) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout}ms waiting for ${label}${lastErr ? ` (${lastErr.message})` : ''}`);
}

function makeTone(seconds = 5, freq = 440, rate = 8000) {
  const n = Math.floor(seconds * rate);
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) buf[44 + i] = 128 + Math.round(45 * Math.sin((2 * Math.PI * freq * i) / rate));
  return buf;
}

const tones = {
  '/tone-a.wav': makeTone(5, 440),
  '/local-page.wav': makeTone(5, 440),
  '/tone-b.wav': makeTone(5, 550),
  '/tone-c.wav': makeTone(5, 660),
  '/long-a.wav': makeTone(120, 330),
  '/long-b.wav': makeTone(120, 440),
  '/long-c.wav': makeTone(120, 550),
};
const testPageHtml = `<!doctype html><html><head><meta charset="utf-8">
<title>Local Test Page</title>
<meta property="og:title" content="Local Test Page">
<meta property="og:site_name" content="Local Radio">
<link rel="icon" href="data:,">
</head><body><h1>Local Test Page</h1>
<audio id="player" controls preload="auto" src="/local-page.wav"></audio>
</body></html>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (tones[u.pathname]) {
    const buf = tones[u.pathname];
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': buf.length, 'cache-control': 'no-store' });
    res.end(buf);
    return;
  }
  if (u.pathname === '/page.html' || u.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(testPageHtml);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const localPageUrl = `${base}/page.html`;

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (err) {
    results.push({ name, ok: false, err: err.message });
    console.log(`FAIL ${name}: ${err.message.split('\n')[0]}`);
  }
}

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  pipe: true,
  enableExtensions: true,
  userDataDir,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--lang=en-US'],
});

let extId = null;
let player = null;

const stateOf = (page) =>
  page.evaluate(async () => {
    const res = await chrome.runtime.sendMessage({ type: 'core:call', op: 'snapshot', data: {} });
    if (res?.error) throw new Error(res.error);
    return res.state;
  });

try {
  const install = await browser.installExtension(ext);
  extId = typeof install === 'string' ? install : install.id;
  console.log('extension id:', extId);

  player = await browser.newPage();
  await player.setUserAgent(UA);
  await player.setViewport({ width: 1440, height: 900 });
  const pageErrors = [];
  player.on('pageerror', (e) => pageErrors.push(e.message));

  await step('player: boot and create playlist with dialog', async () => {
    await player.goto(`chrome-extension://${extId}/player.html`, { waitUntil: 'domcontentloaded' });
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Favorites'), { label: 'player boot' });
    await player.click('#btn-new-playlist');
    await waitFor(() => player.evaluate(() => document.getElementById('app-dialog').open), { label: 'dialog open' });
    await player.click('#dialog-input');
    await player.type('#dialog-input', 'Test Mix');
    await player.click('#dialog-ok');
    await waitFor(async () => (await stateOf(player)).playlists.some((p) => p.name === 'Test Mix'), { label: 'Test Mix created' });
    const st = await stateOf(player);
    const pl = st.playlists.find((p) => p.name === 'Test Mix');
    assert.equal(st.activePlaylistId, pl.id);
    assert.equal(pl.items.length, 0);
    await waitFor(() => player.evaluate(() => !document.getElementById('empty-library').hidden), { label: 'empty playlist view' });
    const emptyUi = await player.evaluate(() => ({
      hasText: Boolean(document.getElementById('empty-library').querySelector('.empty-text')),
      text: document.getElementById('empty-library').textContent.replace(/\s+/g, ' ').trim(),
    }));
    assert.equal(emptyUi.hasText, false, 'empty playlist must not show the old help text');
    assert.equal(emptyUi.text.includes('Open YouTube Music'), false);
  });

  const seeded = await player.evaluate(
    async ({ base }) => {
      const st = (await chrome.runtime.sendMessage({ type: 'core:call', op: 'snapshot', data: {} })).state;
      const pl = st.playlists.find((p) => p.name === 'Test Mix');
      const mk = (name, file) => {
        const url = `${base}${file}`;
        return { title: name, artist: 'Test Artist', duration: 5, source: 'direct', sourceId: url, url, playUrl: url, kind: 'audio' };
      };
      const res = await chrome.runtime.sendMessage({
        type: 'core:call',
        op: 'items:add',
        data: { playlistId: pl.id, items: [mk('Tone B', '/tone-b.wav'), mk('Tone C', '/tone-c.wav'), mk('Tone A', '/tone-a.wav')] },
      });
      return { plId: pl.id, added: res.added, itemIds: res.itemIds, err: res.error || null };
    },
    { base }
  );

  await step('player: render seeded tracks', async () => {
    assert.equal(seeded.err, null);
    assert.equal(seeded.added, 3);
    await waitFor(
      () => player.evaluate(() => [...document.querySelectorAll('.track-row .row-title')].map((e) => e.textContent).join(',') === 'Tone B,Tone C,Tone A'),
      { label: 'track rows rendered' }
    );
    const meta = await player.evaluate(() => ({
      title: document.getElementById('library-title').textContent,
      rows: document.querySelectorAll('.track-row').length,
      count: document.getElementById('track-count').textContent,
    }));
    assert.equal(meta.title, 'Test Mix');
    assert.equal(meta.rows, 3);
    assert.match(meta.count, /3/);
  });

  await step('player: direct audio plays from a track click', async () => {
    await player.click('.track-row[data-index="0"]');
    await waitFor(
      () =>
        player.evaluate(() => {
          const m = document.getElementById('direct-media');
          return {
            paused: m.paused,
            time: m.currentTime,
            title: document.getElementById('now-title').textContent,
            doc: document.title,
          };
        }).then((i) => !i.paused && i.time > 0.25 && i.title === 'Tone B' && i.doc.startsWith('▶ Tone B')),
      { label: 'Tone B playing', timeout: 8000 }
    );
    const st = await stateOf(player);
    assert.equal(st.queue.current, 0);
    assert.equal(st.queue.isPlaying, true);
    assert.equal(st.queue.itemIds.length, 3);
  });

  await step('player: track end auto-advances to the next track', async () => {
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.current === 1 && st.queue.isPlaying;
    }, { label: 'auto-advance to Tone C', timeout: 12000 });
    await waitFor(
      () =>
        player.evaluate(() => {
          const m = document.getElementById('direct-media');
          return document.getElementById('now-title').textContent === 'Tone C' && !m.paused && (m.src || '').endsWith('/tone-c.wav');
        }),
      { label: 'Tone C playing', timeout: 6000 }
    );
  });

  await step('player: seek by clicking the progress bar', async () => {
    const box = await player.$eval('#seek', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    await player.mouse.click(box.x + box.w * 0.55, box.y + box.h / 2);
    await waitFor(
      () => player.evaluate(() => {
        const m = document.getElementById('direct-media');
        return m.currentTime > 2.0 && m.currentTime < 4.7;
      }),
      { label: 'audio seeked to ~2.7s', timeout: 4000 }
    );
  });

  await step('player: pause button and Space key toggle playback', async () => {
    await player.click('#btn-toggle');
    await waitFor(async () => {
      const st = await stateOf(player);
      const paused = await player.evaluate(() => document.getElementById('direct-media').paused);
      return st.queue.isPlaying === false && paused;
    }, { label: 'paused' });
    const docTitle = await player.evaluate(() => document.title);
    assert.ok(!docTitle.startsWith('▶'), 'document title should drop the play marker');
    const eqPaused = await player.evaluate(() => {
      const eq = document.querySelector('.track-row .eq.paused') || document.querySelector('.q-row .eq.paused');
      const span = eq?.querySelector('span');
      return { exists: Boolean(eq), anim: span ? getComputedStyle(span).animationName : '' };
    });
    assert.equal(eqPaused.exists, true, 'paused current track shows the paused equalizer');
    assert.equal(eqPaused.anim, 'none', 'paused equalizer bars must not animate');
    await player.evaluate(() => document.getElementById('now-title').click());
    await player.keyboard.press('Space');
    await waitFor(async () => {
      const st = await stateOf(player);
      const paused = await player.evaluate(() => document.getElementById('direct-media').paused);
      return st.queue.isPlaying === true && !paused;
    }, { label: 'resumed with Space' });
  });

  await step('player: next and previous buttons', async () => {
    await player.click('#btn-next');
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.current === 2 && (await player.evaluate(() => document.getElementById('now-title').textContent)) === 'Tone A';
    }, { label: 'next -> Tone A' });
    await player.click('#btn-prev');
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.current === 1 && (await player.evaluate(() => document.getElementById('now-title').textContent)) === 'Tone C';
    }, { label: 'prev -> Tone C' });
  });

  await step('player: repeat and shuffle buttons update state and UI', async () => {
    const repeats = [];
    for (let i = 0; i < 3; i++) {
      await player.click('#btn-repeat');
      await sleep(400);
      repeats.push((await stateOf(player)).queue.repeat);
    }
    assert.deepEqual(repeats, ['all', 'one', 'off']);
    await player.click('#btn-repeat'); // back to all to check visuals
    await waitFor(async () => (await stateOf(player)).queue.repeat === 'all');
    const repUi = await player.evaluate(() => ({
      active: document.getElementById('btn-repeat').classList.contains('active'),
      html: document.getElementById('btn-repeat').innerHTML,
    }));
    assert.equal(repUi.active, true);
    assert.ok(repUi.html.includes('repeat-dot'), 'repeat-all dot should show');
    await player.click('#btn-repeat');
    await waitFor(async () => (await stateOf(player)).queue.repeat === 'one');
    const oneUi = await player.evaluate(() => document.getElementById('btn-repeat').innerHTML);
    assert.ok(oneUi.includes('repeat-badge'), 'repeat-one badge should show');
    await player.click('#btn-repeat');
    await waitFor(async () => (await stateOf(player)).queue.repeat === 'off');

    await player.click('#btn-shuffle');
    await waitFor(async () => {
      const st = await stateOf(player);
      const pressed = await player.evaluate(() => document.getElementById('btn-shuffle').getAttribute('aria-pressed'));
      return st.queue.shuffle === true && pressed === 'true';
    }, { label: 'shuffle on' });
    await player.click('#btn-shuffle');
    await waitFor(async () => (await stateOf(player)).queue.shuffle === false, { label: 'shuffle off' });
  });

  await step('player: search filters the playlist, clearing restores it', async () => {
    await player.click('#search-input');
    await player.type('#search-input', 'tone b');
    await waitFor(
      () => player.evaluate(() => {
        const rows = [...document.querySelectorAll('.track-row .row-title')].map((e) => e.textContent);
        return rows.length === 1 && rows[0] === 'Tone B';
      }),
      { label: 'search result Tone B' }
    );
    await player.click('#search-input', { clickCount: 3 });
    await player.keyboard.press('Backspace');
    await waitFor(() => player.evaluate(() => document.querySelectorAll('.track-row').length === 3), { label: 'search cleared' });
  });

  await step('player: sort, remove track, rename and delete playlist', async () => {
    // Custom sort button: right aligned, icon, and a custom (non-select) menu.
    await player.click('#btn-sort');
    await waitFor(() => player.evaluate(() => !document.getElementById('sort-menu').hidden), { label: 'sort menu open' });
    const sortUi = await player.evaluate(() => {
      const lib = document.querySelector('.library').getBoundingClientRect();
      const btn = document.getElementById('btn-sort').getBoundingClientRect();
      const menu = document.getElementById('sort-menu');
      const menuRect = menu.getBoundingClientRect();
      const style = getComputedStyle(menu);
      return {
        hasIcon: Boolean(document.querySelector('#sort-btn-icon svg')),
        rightAligned: Math.abs(lib.right - 20 - btn.right) <= 12,
        menuRightAligned: Math.abs(btn.right - menuRect.right) <= 6,
        menuTag: menu.tagName,
        optionCount: menu.querySelectorAll('[data-sort]').length,
        nativeSelects: document.querySelectorAll('#sort-select').length,
        customLook: style.borderRadius !== '0px' && style.backgroundImage !== 'none',
      };
    });
    assert.equal(sortUi.hasIcon, true, 'sort button has an icon');
    assert.equal(sortUi.rightAligned, true, 'sort button is aligned right');
    assert.equal(sortUi.menuRightAligned, true, 'sort menu aligns with the button on the right');
    assert.equal(sortUi.menuTag, 'DIV', 'sort menu is a custom popup, not a native select');
    assert.equal(sortUi.optionCount, 4);
    assert.equal(sortUi.nativeSelects, 0);
    assert.equal(sortUi.customLook, true, 'sort menu has custom styling');
    await sleep(250);
    await player.screenshot({ path: 'tests/out-e2e-sort.png' });
    await player.click('#sort-menu [data-sort="title"]');
    await waitFor(
      () =>
        player.evaluate(() =>
          [...document.querySelectorAll('.track-row .row-title')].map((e) => e.textContent).join(',') === 'Tone A,Tone B,Tone C'
        ),
      { label: 'sorted by title' }
    );
    await waitFor(
      () => player.evaluate(() => !document.getElementById('btn-undo-sort').hidden),
      { label: 'undo sort button shown' }
    );
    await player.click('#btn-undo-sort');
    await waitFor(
      () =>
        player.evaluate(() =>
          [...document.querySelectorAll('.track-row .row-title')].map((e) => e.textContent).join(',') === 'Tone B,Tone C,Tone A' &&
          document.getElementById('btn-undo-sort').hidden
        ),
      { label: 'sort undone' }
    );
    await sortPlaylist(player, 'title');
    await waitFor(
      () =>
        player.evaluate(() =>
          [...document.querySelectorAll('.track-row .row-title')].map((e) => e.textContent).join(',') === 'Tone A,Tone B,Tone C'
        ),
      { label: 'sorted by title again' }
    );
    const beforeRemove = (await stateOf(player)).playlists.find((p) => p.id === seeded.plId).items.length;
    assert.equal(beforeRemove, 3);
    await player.evaluate(() => document.querySelector('.track-row [data-action="remove"]').click());
    await waitFor(async () => {
      const pl = (await stateOf(player)).playlists.find((p) => p.id === seeded.plId);
      return pl.items.length === 2 && (await player.evaluate(() => document.querySelectorAll('.track-row').length)) === 2;
    }, { label: 'track removed' });

    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"] [data-action="rename"]`).click(), seeded.plId);
    await waitFor(() => player.evaluate(() => document.getElementById('app-dialog').open), { label: 'rename dialog' });
    await player.evaluate(() => {
      const inp = document.getElementById('dialog-input');
      inp.value = '';
      inp.focus();
    });
    await player.type('#dialog-input', 'Test Mix Renamed');
    await player.click('#dialog-ok');
    await waitFor(
      () => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Test Mix Renamed'),
      { label: 'renamed in UI' }
    );

    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"] [data-action="delete"]`).click(), seeded.plId);
    await waitFor(() => player.evaluate(() => document.getElementById('app-dialog').open), { label: 'delete dialog' });
    await player.click('#dialog-ok');
    await waitFor(async () => !(await stateOf(player)).playlists.some((p) => p.id === seeded.plId), { label: 'playlist deleted' });
    assert.equal(await player.evaluate((id) => Boolean(document.querySelector(`.side-item[data-id="${id}"]`)), seeded.plId), false);
  });

  let streamPlId = null;
  await step('player: YouTube and SoundCloud playback (real network)', async () => {
    const seededStream = await player.evaluate(async () => {
      const created = await chrome.runtime.sendMessage({ type: 'core:call', op: 'playlist:create', data: { name: 'Streaming Test' } });
      const added = await chrome.runtime.sendMessage({
        type: 'core:call',
        op: 'items:add',
        data: {
          playlistId: created.playlistId,
          items: [
            { title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 213, source: 'youtube', sourceId: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'video' },
            { title: 'Flickermood', artist: 'Forss', duration: 213.886, source: 'soundcloud', sourceId: '293', url: 'https://soundcloud.com/forss/flickermood', kind: 'track' },
          ],
        },
      });
      return { plId: created.playlistId, added: added.added, err: created.error || added.error || null };
    });
    assert.equal(seededStream.err, null);
    assert.equal(seededStream.added, 2);
    streamPlId = seededStream.plId;

    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"]`)?.click(), streamPlId);
    await waitFor(
      () => player.evaluate(() =>
        document.getElementById('library-title')?.textContent === 'Streaming Test' && document.querySelectorAll('.track-row').length === 2
      ),
      { label: 'Streaming Test active' }
    );
    await sleep(500);

    // YouTube track starts in artwork mode by default (video is opt-in).
    await player.evaluate(() => document.querySelector('.track-row[data-index="0"]').click());
    await waitFor(
      () =>
        player.evaluate(() => {
          const note = document.getElementById('playback-note');
          const frame = document.querySelector('#video-holder iframe');
          return {
            note: note.hidden ? '' : note.textContent,
            time: document.getElementById('time-current').textContent,
            title: document.getElementById('now-title').textContent,
            hasFrame: Boolean(frame && frame.src.includes('youtube.com/embed/dQw4w9WgXcQ')),
            videoMode: document.getElementById('art-stage').classList.contains('video-mode'),
            toggleText: document.getElementById('btn-video-toggle').textContent.trim(),
            toggleTitle: document.getElementById('btn-video-toggle').title,
            toggleAria: document.getElementById('btn-video-toggle').getAttribute('aria-label'),
            fullscreenHidden: document.getElementById('btn-fullscreen').hidden,
          };
        }).then(
          (i) =>
            i.title === 'Never Gonna Give You Up' &&
            i.hasFrame &&
            !i.videoMode &&
            i.toggleText === '' &&
            i.toggleTitle === 'Video' &&
            i.toggleAria === 'Video' &&
            i.fullscreenHidden &&
            i.note === '' &&
            i.time !== '0:00'
        ),
      { label: 'YouTube playing in artwork mode', timeout: 25000 }
    );
    const ytSt = await stateOf(player);
    assert.equal(ytSt.queue.current, 0);
    assert.equal(ytSt.queue.isPlaying, true);
    await sleep(1500);
    const ytTime = await player.evaluate(() => document.getElementById('time-current').textContent);
    assert.notEqual(ytTime, '0:00', 'YouTube playback time should keep advancing');

    // Video/artwork toggle keeps the same YouTube frame and does not reload it.
    await player.evaluate(() => {
      window.__veenaYtFrame = document.querySelector('#video-holder iframe:not(.preload)');
    });
    await player.click('#btn-video-toggle');
    await waitFor(
      () => player.evaluate(() =>
        document.getElementById('art-stage').classList.contains('video-mode') &&
        document.getElementById('btn-video-toggle').textContent.trim() === '' &&
        document.getElementById('btn-video-toggle').title === 'Artwork' &&
        !document.getElementById('btn-fullscreen').hidden
      ),
      { label: 'video view' }
    );
    assert.equal(
      await player.evaluate(() => window.__veenaYtFrame === document.querySelector('#video-holder iframe:not(.preload)')),
      true,
      'toggling video must not reload the YouTube iframe'
    );
    await player.screenshot({ path: 'tests/out-e2e-video.png' });
    // Fullscreen button fills the screen with the stage, then exits.
    await player.click('#btn-fullscreen');
    await waitFor(
      () => player.evaluate(() => document.fullscreenElement && document.fullscreenElement.id === 'art-stage'),
      { label: 'fullscreen video', timeout: 5000 }
    );
    const fsBtnInfo = await waitFor(
      () => player.evaluate(() => {
        const btn = document.getElementById('btn-fullscreen');
        return btn.textContent.trim() === '' && btn.title === 'Exit fullscreen' ? btn.getAttribute('aria-label') : null;
      }),
      { label: 'exit fullscreen icon button' }
    );
    assert.equal(fsBtnInfo, 'Exit fullscreen');
    // In fullscreen the fullscreen/artwork buttons hide after a short idle time.
    const fsVisible = await player.evaluate(() => ({
      idle: document.getElementById('art-stage').classList.contains('fs-idle'),
      opacity: getComputedStyle(document.querySelector('.art-tools')).opacity,
    }));
    assert.equal(fsVisible.idle, false);
    assert.notEqual(fsVisible.opacity, '0');
    const fsHidden = await waitFor(
      () => player.evaluate(() => {
        const stage = document.getElementById('art-stage');
        const opacity = getComputedStyle(document.querySelector('.art-tools')).opacity;
        return stage.classList.contains('fs-idle') && Number(opacity) < 0.01 ? opacity : null;
      }),
      { label: 'fullscreen controls idle', timeout: 6000 }
    );
    assert.ok(Number(fsHidden) < 0.01, 'fullscreen/artwork buttons hidden when idle');
    await player.mouse.move(700, 450);
    await waitFor(
      () => player.evaluate(() => {
        const stage = document.getElementById('art-stage');
        return !stage.classList.contains('fs-idle') && getComputedStyle(document.querySelector('.art-tools')).opacity !== '0';
      }),
      { label: 'fullscreen controls shown on mouse move', timeout: 3000 }
    );
    await player.click('#btn-fullscreen');
    await waitFor(() => player.evaluate(() => !document.fullscreenElement), { label: 'fullscreen exited' });
    await player.click('#btn-video-toggle');
    await waitFor(
      () => player.evaluate(() =>
        !document.getElementById('art-stage').classList.contains('video-mode') &&
        document.getElementById('btn-video-toggle').textContent.trim() === '' &&
        document.getElementById('btn-video-toggle').title === 'Video' &&
        document.getElementById('btn-fullscreen').hidden
      ),
      { label: 'artwork view again' }
    );
    assert.equal(
      await player.evaluate(() => window.__veenaYtFrame === document.querySelector('#video-holder iframe:not(.preload)')),
      true,
      'toggling artwork must not reload the YouTube iframe'
    );
    await player.click('#btn-video-toggle');
    await waitFor(() => player.evaluate(() => document.getElementById('art-stage').classList.contains('video-mode')), { label: 'video view for end test' });

    // Let the real YouTube video end: the queue must auto-advance to the SoundCloud track.
    const ytFrame = await waitFor(
      () => player.frames().find((f) => f.url().includes('youtube.com/embed/dQw4w9WgXcQ') && f !== player.mainFrame()),
      { label: 'YouTube iframe', timeout: 15000 }
    );
    await ytFrame.waitForFunction(
      () => {
        const v = document.querySelector('video');
        return v && Number.isFinite(v.duration) && v.duration > 10;
      },
      { timeout: 20000 }
    );
    await ytFrame.evaluate(() => {
      const v = document.querySelector('video');
      v.currentTime = v.duration - 0.9;
      v.play().catch(() => {});
    });
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.current === 1 && st.queue.isPlaying;
    }, { label: 'auto-advance after YouTube ended', timeout: 20000 });
    const adoptedSc = await player.evaluate(() => ({
      scFrames: document.querySelectorAll('#media-host iframe[src*="w.soundcloud.com/player"]').length,
      title: document.getElementById('now-title').textContent,
    }));
    assert.equal(adoptedSc.title, 'Flickermood');
    assert.equal(adoptedSc.scFrames, 1, 'the preloaded SoundCloud widget should be adopted, not duplicated');

    // SoundCloud track (hidden widget, started automatically after the YouTube video)
    await waitFor(
      () =>
        player.evaluate(() => {
          const note = document.getElementById('playback-note');
          const sc = document.querySelector('#media-host iframe[src*="w.soundcloud.com/player"]');
          const fill = parseFloat(document.getElementById('seek-fill').style.width) || 0;
          return {
            note: note.hidden ? '' : note.textContent,
            time: document.getElementById('time-current').textContent,
            title: document.getElementById('now-title').textContent,
            sc: Boolean(sc),
            fill,
          };
        }).then((i) => i.title === 'Flickermood' && i.sc && i.note === '' && i.time !== '0:00' && i.fill > 0),
      { label: 'SoundCloud track playing', timeout: 25000 }
    );
    const scSt = await stateOf(player);
    assert.equal(scSt.queue.current, 1);
    assert.equal(scSt.queue.isPlaying, true);
    await player.screenshot({ path: 'tests/out-e2e-player.png' });
    assert.deepEqual(pageErrors, [], 'no uncaught errors on the player page');
  });

  await step('player: search (default YouTube Music), more results, independent playback and new sources', async () => {
    const before = await stateOf(player);
    const activeId = before.activePlaylistId;
    const beforeCount = before.playlists.find((p) => p.id === activeId)?.items.length ?? 0;
    assert.ok(activeId, 'an active playlist exists before searching');

    await player.click('#global-search-input');
    await player.type('#global-search-input', 'rick astley');
    await player.keyboard.press('Enter');
    await waitFor(
      () => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Search results'),
      { label: 'search results view' }
    );
    await waitFor(
      () => player.evaluate(() => document.querySelectorAll('.result-row[data-result-source="youtube"]').length > 0),
      { label: 'YouTube Music results', timeout: 60000 }
    );
    const initial = await player.evaluate(() => {
      const list = document.getElementById('track-list');
      const more = document.getElementById('btn-search-more');
      const close = document.getElementById('btn-external-close');
      const lib = document.querySelector('.library').getBoundingClientRect();
      const closeRect = close.getBoundingClientRect();
      const srcMenu = document.getElementById('source-menu');
      const srcWrap = document.getElementById('source-wrap');
      const srcBtn = document.getElementById('btn-source');
      return {
        filter: document.getElementById('source-btn-label').textContent,
        filterSelected: srcMenu.querySelector('[aria-checked="true"]')?.dataset.source,
        sourceWrapVisible: !srcWrap.hidden,
        sourceMenuTag: srcMenu.tagName,
        sourceMenuIsSortPanel: srcMenu.classList.contains('sort-menu'),
        hasNativeSourceSelect: document.querySelectorAll('#external-filter').length,
        sourceBtnText: srcBtn.textContent.replace(/\s+/g, ' ').trim(),
        sources: [...new Set([...document.querySelectorAll('.result-row')].map((r) => r.dataset.resultSource))],
        count: document.querySelectorAll('.result-row').length,
        moreHidden: !more,
        moreAtEnd: Boolean(more && more.parentElement.classList.contains('search-more-wrap') && list.lastElementChild === more.parentElement),
        moreAfterRows: Boolean(more && document.querySelectorAll('.result-row').length && (more.compareDocumentPosition(document.querySelector('.result-row')) & Node.DOCUMENT_POSITION_PRECEDING)),
        eyebrowHidden: document.getElementById('library-eyebrow').hidden,
        playAllHidden: document.getElementById('btn-play-all').hidden,
        shuffleHidden: document.getElementById('btn-shuffle-play').hidden,
        closeVisible: !close.hidden,
        closeIsXOnly: close.textContent.trim() === '' && Boolean(close.querySelector('svg')),
        closeTopRight: Math.abs(lib.right - closeRect.right) <= 32 && closeRect.top - lib.top <= 32,
        actionsText: [...document.querySelectorAll('.library-actions button')]
          .filter((el) => !el.hidden && !el.closest('[hidden]') && el.offsetParent !== null)
          .map((el) => el.textContent.replace(/\s+/g, ' ').trim())
          .join(' | '),
      };
    });
    assert.equal(initial.filter, 'YouTube Music');
    assert.equal(initial.filterSelected, 'youtube');
    assert.equal(initial.sourceWrapVisible, true, 'custom source picker visible in search');
    assert.equal(initial.sourceMenuTag, 'DIV');
    assert.equal(initial.sourceMenuIsSortPanel, true, 'source menu uses the sort menu panel style');
    assert.equal(initial.hasNativeSourceSelect, 0, 'source picker is not a native select');
    assert.equal(initial.sourceBtnText, 'YouTube Music', 'source button keeps its label');
    assert.deepEqual(initial.sources, ['youtube']);
    await player.click('#btn-source');
    const sourceMenuUi = await waitFor(
      () => player.evaluate(() => {
        const menu = document.getElementById('source-menu');
        if (menu.hidden) return null;
        const style = getComputedStyle(menu);
        const btn = document.getElementById('btn-source').getBoundingClientRect();
        const rect = menu.getBoundingClientRect();
        return {
          options: menu.querySelectorAll('[data-source]').length,
          customLook: style.borderRadius !== '0px' && style.backgroundImage !== 'none',
          rightAligned: Math.abs(btn.right - rect.right) <= 6,
          checked: menu.querySelector('[aria-checked="true"]')?.dataset.source,
        };
      }),
      { label: 'source menu open' }
    );
    assert.equal(sourceMenuUi.options, 7);
    assert.equal(sourceMenuUi.customLook, true, 'source menu has custom sort-like styling');
    assert.equal(sourceMenuUi.rightAligned, true, 'source menu aligns right like the sort menu');
    assert.equal(sourceMenuUi.checked, 'youtube');
    await player.keyboard.press('Escape');
    await waitFor(() => player.evaluate(() => document.getElementById('source-menu').hidden), { label: 'source menu closed' });
    assert.ok(initial.count > 0);
    assert.equal(initial.moreHidden, false, 'More results button should show for YouTube Music');
    assert.equal(initial.moreAtEnd, true, 'More results button is at the end of the search results');
    assert.equal(initial.moreAfterRows, true, 'More results button comes after the result rows');
    assert.equal(initial.eyebrowHidden, true, 'search results must not show the Playlist label');
    assert.equal(initial.playAllHidden, true, 'search results must not show Play all');
    assert.equal(initial.shuffleHidden, true, 'search results must not show Shuffle play');
    assert.equal(initial.closeVisible, true);
    assert.equal(initial.closeIsXOnly, true, 'search close is an X icon button');
    assert.equal(initial.closeTopRight, true, 'search close X is in the top right');
    assert.equal(/Play all|Shuffle|Close search|More results/i.test(initial.actionsText), false, `unexpected search header actions: ${initial.actionsText}`);
    const ytCount = initial.count;

    // More results appends more YouTube Music tracks without touching playlists.
    await player.click('#btn-search-more');
    await waitFor(
      () => player.evaluate((expected) => document.querySelectorAll('.result-row[data-result-source="youtube"]').length > expected, ytCount),
      { label: 'more YouTube Music results', timeout: 30000 }
    );
    const afterMore = await stateOf(player);
    assert.equal(afterMore.playlists.find((p) => p.id === activeId).items.length, beforeCount, 'search must not add to playlist');
    await player.evaluate(() => document.querySelector('.library').scrollIntoView({ block: 'start' }));
    await sleep(150);
    await player.screenshot({ path: 'tests/out-e2e-search.png' });

    // All sources: only the supported providers are present and working.
    await pickSource(player, 'all');
    await waitFor(
      () => player.evaluate(() => {
        const sources = new Set([...document.querySelectorAll('.result-row')].map((r) => r.dataset.resultSource));
        const errors = [...document.querySelectorAll('.result-error')].map((e) => e.textContent);
        return sources.has('youtube') && sources.has('spotify') && sources.has('soundcloud') && sources.has('deezer') && errors.length === 0;
      }),
      { label: 'all source groups without removed providers', timeout: 60000 }
    );
    const allUi = await player.evaluate(() => ({
      groups: [...document.querySelectorAll('.result-group-head')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      counts: Object.fromEntries(['spotify', 'youtube', 'soundcloud', 'deezer'].map((s) => [s, document.querySelectorAll(`.result-row[data-result-source="${s}"]`).length])),
      errors: [...document.querySelectorAll('.result-error')].map((e) => e.textContent),
      filters: [...document.querySelectorAll('#source-menu [data-source]')].map((o) => o.dataset.source),
      allText: document.getElementById('track-list').textContent,
    }));
    assert.deepEqual(allUi.filters, ['youtube', 'all', 'spotify', 'soundcloud', 'deezer', 'ard', 'zdf']);
    for (const gone of ['amazon', 'tidal', 'qobuz']) {
      assert.equal(allUi.filters.includes(gone), false, `${gone} filter must be removed`);
      assert.equal(allUi.allText.toLowerCase().includes(gone), false, `${gone} results must be removed`);
    }
    for (const s of ['spotify', 'youtube', 'soundcloud', 'deezer']) {
      assert.ok(allUi.counts[s] > 0, `expected ${s} results: ${JSON.stringify(allUi.counts)}`);
      assert.ok(allUi.groups.some((g) => g.toLowerCase().includes(s)), `missing group for ${s}: ${allUi.groups.join(' | ')}`);
    }
    assert.equal(allUi.errors.length, 0, `unexpected search errors: ${allUi.errors.join(' | ')}`);

    // ARD and ZDF Mediathek return public video results.
    const mediathek = await player.evaluate(async () => {
      const res = await chrome.runtime.sendMessage({ type: 'search:external', query: 'heute', source: 'ard', pages: {}, cursors: {} });
      const resZ = await chrome.runtime.sendMessage({ type: 'search:external', query: 'heute', source: 'zdf', pages: {}, cursors: {} });
      return { ard: res.results?.[0], zdf: resZ.results?.[0] };
    });
    assert.ok(mediathek.ard && !mediathek.ard.error && mediathek.ard.items.length > 0, JSON.stringify(mediathek.ard));
    assert.ok(mediathek.zdf && !mediathek.zdf.error && mediathek.zdf.items.length > 0, JSON.stringify(mediathek.zdf));
    assert.ok(mediathek.ard.items[0].playUrl, 'ARD result must have a playable video URL');

    // Filter to Spotify, add the first result to the active playlist with +.
    await pickSource(player, 'spotify');
    await waitFor(
      () => player.evaluate(() => {
        const rows = [...document.querySelectorAll('.result-row')];
        return rows.length > 0 && rows.every((r) => r.dataset.resultSource === 'spotify');
      }),
      { label: 'Spotify-only results' }
    );
    // Right-click a search result: Play now, Add to playlist, Export song, Open on Spotify.
    await player.evaluate(() => {
      const row = document.querySelector('.result-row[data-result-source="spotify"] .row-main');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 8, button: 2 }));
    });
    const searchMenu = await waitFor(
      () => player.evaluate(() => {
        const menu = document.getElementById('context-menu');
        return !menu.hidden
          ? { head: menu.querySelector('.ctx-head')?.textContent || '', items: [...menu.querySelectorAll('.ctx-item')].map((b) => b.textContent.trim()) }
          : null;
      }),
      { label: 'search result context menu' }
    );
    assert.ok(searchMenu.head.length > 0, 'search context menu has a title');
    assert.deepEqual(searchMenu.items, ['Play now', 'Add to playlist', 'Export song', 'Open on Spotify']);
    await player.keyboard.press('Escape');
    await waitFor(() => player.evaluate(() => document.getElementById('context-menu').hidden), { label: 'search context menu closed' });
    await player.evaluate(() => {
      const row = document.querySelector('.result-row[data-result-source="spotify"] .row-main');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 8, button: 2 }));
    });
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'search context menu reopened' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Add to playlist').click();
    });
    await waitFor(() => player.evaluate(() => document.getElementById('playlist-picker-dialog').open), { label: 'search result picker open' });
    await player.click('#picker-cancel');
    await waitFor(() => player.evaluate(() => !document.getElementById('playlist-picker-dialog').open), { label: 'search result picker closed' });
    assert.equal((await stateOf(player)).playlists.find((p) => p.id === activeId).items.length, beforeCount, 'right-click Add to playlist must wait for a picker choice');

    await player.click('.result-row[data-result-source="spotify"] [data-action="add-result"]');
    await waitFor(
      async () => {
        const st = await stateOf(player);
        const pl = st.playlists.find((p) => p.id === activeId);
        return pl && pl.items.length === beforeCount + 1 && pl.items.some((i) => i.source === 'spotify');
      },
      { label: 'search result added to the playlist' }
    );
    const toastText = await waitFor(
      () => player.evaluate(() => {
        const t = document.getElementById('player-toast');
        return t && !t.hidden ? t.textContent : '';
      }),
      { label: 'added toast' }
    );
    assert.match(toastText, /Added/i);

    // Clicking a result plays it in an independent queue (no playlist needed or changed).
    const clickedTitle = await player.evaluate(() => document.querySelector('.result-row[data-result-source="spotify"] .row-title').textContent);
    await player.click('.result-row[data-result-source="spotify"] .row-main');
    await waitFor(
      async () => {
        const st = await stateOf(player);
        const q = st.queue;
        const title = await player.evaluate(() => document.getElementById('now-title').textContent);
        return q.playlistId == null && Array.isArray(q.extra) && q.extra.length > 0 && q.currentExtra != null &&
          q.extra.every((e) => e.item && e.item.title) && q.isPlaying === true && title === clickedTitle;
      },
      { label: 'independent search queue playing', timeout: 20000 }
    );
    const indep = await stateOf(player);
    assert.equal(indep.playlists.find((p) => p.id === activeId).items.length, beforeCount + 1, 'independent play must not add to playlist');
    assert.equal(indep.queue.extra[indep.queue.currentExtra].item.title, clickedTitle);
    const queueRows = await player.evaluate(() => document.querySelectorAll('.q-row').length);
    assert.ok(queueRows > 0, 'independent queue appears in the queue panel');

    await player.click('#btn-external-close');
    await waitFor(
      () => player.evaluate(
        (expected) =>
          document.getElementById('library-title')?.textContent !== 'Search results' &&
          document.querySelectorAll('.track-row').length === expected,
        beforeCount + 1
      ),
      { label: 'search closed and playlist shown again' }
    );

    // Restore Flickermood playing for the next popup mini-player step.
    const streamId = before.playlists.find((p) => p.name === 'Streaming Test')?.id;
    assert.ok(streamId, 'Streaming Test playlist exists');
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"]`)?.click(), streamId);
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Streaming Test'), { label: 'Streaming Test active again' });
    await player.evaluate(() => document.querySelector('.track-row[data-index="1"]').click());
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.playlistId === streamId && st.queue.current === 1 && st.queue.isPlaying === true;
    }, { label: 'Flickermood playing after search test' });
    await waitFor(() => player.evaluate(() => document.getElementById('now-title').textContent === 'Flickermood'), { label: 'Flickermood title restored' });
    assert.deepEqual(pageErrors, [], 'no uncaught errors on the player page');
  });

  await step('player: make a direct track available offline and play it from the cache', async () => {
    const created = await player.evaluate(async (url) => {
      const pl = await chrome.runtime.sendMessage({ type: 'core:call', op: 'playlist:create', data: { name: 'Offline Test' } });
      if (pl?.error) throw new Error(pl.error);
      const add = await chrome.runtime.sendMessage({
        type: 'core:call',
        op: 'items:add',
        data: {
          playlistId: pl.playlistId,
          items: [
            { title: 'Offline Tone', artist: 'Tester', duration: 5, source: 'direct', sourceId: url, url, playUrl: url, kind: 'audio' },
            { title: 'Online Video', source: 'youtube', sourceId: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'track' },
          ],
        },
      });
      if (add?.error) throw new Error(add.error);
      return { playlistId: pl.playlistId, itemIds: add.itemIds };
    }, `${base}/tone-a.wav`);
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"]`)?.click(), created.playlistId);
    await waitFor(
      () => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Offline Test' && document.querySelectorAll('.track-row').length === 2),
      { label: 'Offline Test active' }
    );
    const buttons = await player.evaluate(() => ({
      direct: Boolean(document.querySelector('.track-row[data-index="0"] [data-action="offline"]')),
      youtube: Boolean(document.querySelector('.track-row[data-index="1"] [data-action="offline"]')),
    }));
    assert.equal(buttons.direct, true);
    assert.equal(buttons.youtube, false);

    await player.click('.track-row[data-index="0"] [data-action="offline"]');
    await waitFor(
      async () => {
        const s = await stateOf(player);
        return s.playlists.find((p) => p.id === created.playlistId)?.items[0]?.offline === true;
      },
      { label: 'offline copy saved', timeout: 15000 }
    );
    const cached = await player.evaluate(async ({ itemId, source }) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('veena_offline_v1', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction('media', 'readonly');
        const r = tx.objectStore('media').get(`${source}:${itemId}`);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      return rec && rec.blob ? { size: rec.blob.size, type: rec.blob.type } : null;
    }, { itemId: created.itemIds[0], source: 'direct' });
    assert.ok(cached && cached.size > 1000, `cached blob missing: ${JSON.stringify(cached)}`);
    const pressed = await player.evaluate(() => document.querySelector('.track-row[data-index="0"] [data-action="offline"]')?.getAttribute('aria-pressed'));
    assert.equal(pressed, 'true');

    // Play the cached copy: the media element must use the blob URL, not the network URL.
    await player.click('.track-row[data-index="0"] .row-main');
    await waitFor(
      async () => {
        const info = await player.evaluate(() => {
          const m = document.getElementById('direct-media');
          return { src: m.currentSrc || m.src || '', paused: m.paused, title: document.getElementById('now-title').textContent };
        });
        return info.title === 'Offline Tone' && info.src.startsWith('blob:') && !info.paused;
      },
      { label: 'offline copy playing from blob URL', timeout: 10000 }
    );

    // Toggle the copy off again and check storage cleanup.
    await player.click('.track-row[data-index="0"] [data-action="offline"]');
    await waitFor(
      async () => {
        const s = await stateOf(player);
        const item = s.playlists.find((p) => p.id === created.playlistId)?.items[0];
        const rec = await player.evaluate(async ({ itemId, source }) => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('veena_offline_v1', 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          return new Promise((resolve, reject) => {
            const tx = db.transaction('media', 'readonly');
            const r = tx.objectStore('media').get(`${source}:${itemId}`);
            r.onsuccess = () => resolve(r.result || null);
            r.onerror = () => reject(r.error);
          });
        }, { itemId: created.itemIds[0], source: 'direct' });
        return item?.offline === false && rec === null;
      },
      { label: 'offline copy removed', timeout: 15000 }
    );

    // Restore Flickermood for the popup mini-player step.
    const streamId = (await stateOf(player)).playlists.find((p) => p.name === 'Streaming Test')?.id;
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"]`)?.click(), streamId);
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Streaming Test'), { label: 'Streaming Test active for popup step' });
    await player.evaluate(() => document.querySelector('.track-row[data-index="1"]').click());
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.playlistId === streamId && st.queue.current === 1 && st.queue.isPlaying === true;
    }, { label: 'Flickermood playing before popup step' });
    await waitFor(() => player.evaluate(() => document.getElementById('now-title').textContent === 'Flickermood'), { label: 'Flickermood title restored' });
    assert.deepEqual(pageErrors, [], 'no uncaught errors on the player page');
  });

  // ---- Popup: generic page media, add to playlist, new playlist, mini player ----
  const localPage = await browser.newPage();
  await localPage.setUserAgent(UA);
  const popup = await browser.newPage();
  await popup.setUserAgent(UA);
  await popup.setViewport({ width: 380, height: 640, deviceScaleFactor: 1 });
  const popupErrors = [];
  popup.on('pageerror', (e) => popupErrors.push(e.message));

  async function openPopupFor(targetUrl) {
    await popup.evaluateOnNewDocument((target) => {
      const orig = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (queryInfo = {}) => {
        if (queryInfo && (queryInfo.active || queryInfo.currentWindow)) {
          const tabs = await orig({});
          const t = tabs.find((x) => x.url && x.url.startsWith(target));
          if (t) return [t];
        }
        return orig(queryInfo);
      };
    }, targetUrl);
    await popup.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
  }

  let popupListId = null;
  await step('popup: detects page media and adds a track to a playlist', async () => {
    await localPage.goto(localPageUrl, { waitUntil: 'load' });
    await sleep(900);
    await openPopupFor(base);
    await waitFor(
      () => popup.evaluate(() => {
        const t = document.getElementById('page-title')?.textContent || '';
        const empty = document.getElementById('page-empty');
        return { t, emptyHidden: empty?.hidden, rows: document.querySelectorAll('.pl-row').length };
      }).then((r) => r.t === 'Local Test Page' && r.emptyHidden && r.rows >= 2),
      { label: 'popup shows detected page', timeout: 8000 }
    );
    const card = await popup.evaluate(() => ({
      sub: document.getElementById('page-sub').textContent.replace(/\s+/g, ' ').trim(),
      pageStatus: document.getElementById('page-status').textContent.trim(),
      brandText: document.querySelector('.brand-tag')?.textContent || '',
      rowsMaxHeight: getComputedStyle(document.querySelector('.playlist-rows')).maxHeight,
      titles: [...document.querySelectorAll('.pl-row .pl-name')].map((e) => e.textContent),
      rows: [...document.querySelectorAll('.pl-row')].map((r) => ({ id: r.dataset.id, name: r.querySelector('.pl-name').textContent, status: r.querySelector('.pl-count').textContent, action: r.querySelector('.pl-action').textContent.trim() })),
      hasRecapButton: Boolean(document.getElementById('btn-open-recap')),
    }));
    assert.equal(card.hasRecapButton, false, 'popup top bar must not show the Recap button');
    assert.equal(card.brandText, '', 'popup brand tagline removed');
    assert.notEqual(card.rowsMaxHeight, '204px', 'popup playlist list has no 200px height limit');
    assert.equal(card.pageStatus, 'Not added to Veena');
    assert.match(card.sub, /Audio/);
    assert.match(card.sub, /Local Radio/);
    const fav = card.rows.find((r) => r.name === 'Favorites');
    assert.ok(fav, 'Favorites row present');
    assert.equal(fav.status, 'Not added');
    assert.match(fav.action, /Add/);
    const activeBeforePopup = (await stateOf(popup)).activePlaylistId;

    await popup.click(`.pl-row[data-id="${fav.id}"]`);
    await waitFor(async () => {
      const st = await stateOf(popup);
      const f = st.playlists.find((p) => p.id === fav.id);
      return f.items.some((i) => i.title === 'Local Test Page');
    }, { label: 'track added to Favorites', timeout: 6000 });
    const st = await stateOf(popup);
    const item = st.playlists.find((p) => p.id === fav.id).items.find((i) => i.title === 'Local Test Page');
    assert.equal(item.source, 'direct');
    assert.equal(item.kind, 'audio');
    assert.equal(item.playUrl, `${base}/local-page.wav`);
    assert.equal(item.artist, 'Local Radio');
    assert.equal(st.activePlaylistId, activeBeforePopup, 'adding from the popup must not jump the player playlist');
    await waitFor(() => popup.evaluate((id) => {
      const row = document.querySelector(`.pl-row[data-id="${id}"]`);
      const toast = document.getElementById('popup-toast');
      return row && row.classList.contains('added') && !toast.hidden && toast.textContent.includes('Added to “Favorites”');
    }, fav.id), { label: 'popup feedback and toast' });
    await waitFor(() => popup.evaluate(() => document.getElementById('page-status')?.textContent.trim() === 'Already added to Veena'), { label: 'popup page added status' });
    const favAfter = await popup.evaluate((id) => {
      const row = document.querySelector(`.pl-row[data-id="${id}"]`);
      return { status: row?.querySelector('.pl-count')?.textContent, action: row?.querySelector('.pl-action')?.textContent.trim(), present: row?.classList.contains('present') };
    }, fav.id);
    assert.equal(favAfter.status, 'Already added');
    assert.match(favAfter.action, /1 added|Added/);
    assert.equal(favAfter.present, true);
  });

  await step('popup: create a new playlist and add the page media to it', async () => {
    await popup.click('#btn-new-playlist');
    await waitFor(() => popup.evaluate(() => !document.getElementById('new-playlist-form').hidden), { label: 'new playlist form' });
    await popup.click('#new-playlist-name');
    await popup.type('#new-playlist-name', 'Popup List');
    await popup.click('#new-playlist-form button[type="submit"]');
    await waitFor(async () => {
      const st = await stateOf(popup);
      const pl = st.playlists.find((p) => p.name === 'Popup List');
      return pl && pl.items.length === 1 && pl.items[0].title === 'Local Test Page';
    }, { label: 'Popup List created with track', timeout: 6000 });
    popupListId = (await stateOf(popup)).playlists.find((p) => p.name === 'Popup List').id;
    await waitFor(() => popup.evaluate((id) => {
      const row = document.querySelector(`.pl-row[data-id="${id}"]`);
      return row && row.querySelector('.pl-name')?.textContent === 'Popup List' && row.querySelector('.pl-count')?.textContent === 'Already added' && row.classList.contains('present');
    }, popupListId), { label: 'new row in popup' });
    
  });

  await step('popup: mini player shows current item and controls work', async () => {
    const mini = await waitFor(
      () => popup.evaluate(() => {
        const m = document.getElementById('mini');
        return m && !m.hidden ? { title: document.getElementById('mini-title').textContent, sub: document.getElementById('mini-sub').textContent } : null;
      }),
      { label: 'mini player visible' }
    );
    assert.equal(mini.title, 'Flickermood');
    assert.match(mini.sub, /Forss/);
    const before = await stateOf(popup);
    await popup.click('#mini-toggle');
    await waitFor(async () => (await stateOf(popup)).queue.isPlaying === !before.queue.isPlaying, { label: 'mini toggle' });
    await popup.click('#mini-toggle');
    await waitFor(async () => (await stateOf(popup)).queue.isPlaying === before.queue.isPlaying, { label: 'mini toggle back' });
    await popup.click('#mini-shuffle');
    await waitFor(async () => (await stateOf(popup)).queue.shuffle === !before.queue.shuffle, { label: 'mini shuffle' });
    await popup.screenshot({ path: 'tests/out-e2e-popup.png' });
    assert.deepEqual(popupErrors, [], 'no uncaught errors on the popup page');
  });

  // ---- YouTube Music: in-page pill imports the whole playlist ----
  let ytmId = null;
  let ytmPage = null;
  await step('youtube music: in-page button imports the whole playlist (100 tracks)', async () => {
    ytmPage = await browser.newPage();
    await ytmPage.setUserAgent(UA);
    await ytmPage.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
    const cdp = await ytmPage.createCDPSession();
    for (const c of [
      { name: 'SOCS', value: 'CAISNQgQEitib3FfaWRlbnRpdHlmcm9udGVuZHVpc2VydmVyXzIwMjMwODI5LjA3X3AxGgJlbiACGgYIgLC_pwY' },
      { name: 'CONSENT', value: 'YES+cb.20210328-17-p0.en+FX+000' },
    ]) {
      await cdp.send('Network.setCookie', { ...c, domain: '.youtube.com', path: '/' });
    }
    await ytmPage.goto(YTM_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const btnInfo = await waitFor(
      () => ytmPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn ? { text: btn.textContent, title: document.title } : null;
      }),
      { label: 'YT Music in-page button', timeout: 30000 }
    );
    assert.equal(btnInfo.text, 'Add playlist to Veena');
    assert.equal(btnInfo.title, 'Top 100 Songs United States');
    assert.equal(await ytmPage.evaluate(() => document.querySelector('.bp-btn')?.classList.contains('added') || false), false);

    // Provider detection through the content script.
    const collected = await waitFor(async () => {
      const res = await player.evaluate(async () => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url && x.url.startsWith('https://music.youtube.com/playlist'));
        if (!t) return null;
        return chrome.tabs.sendMessage(t.id, { type: 'veena:getPageMedia' });
      });
      return res && res.pagePlaylist && res.pagePlaylist.title === 'Top 100 Songs United States' ? res : null;
    }, { label: 'YT Music provider detection', timeout: 10000 });
    assert.equal(collected.pagePlaylist.source, 'youtube');
    assert.equal(collected.pagePlaylist.style, 'ytmusic');

    await ytmPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const toast = await waitFor(
      () => ytmPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'YT Music import toast', timeout: 30000 }
    );
    assert.equal(toast.error, false, `unexpected import error: ${toast.text}`);
    assert.match(toast.text, /^Saved “Top 100 Songs United States” · 100 tracks$/);
    await waitFor(
      () => ytmPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn && btn.textContent === 'Playlist already added' && btn.classList.contains('added');
      }),
      { label: 'YT Music button already-added state', timeout: 10000 }
    );

    await waitFor(async () => {
      const st = await stateOf(player);
      const pl = st.playlists.find((p) => p.name === 'Top 100 Songs United States');
      return pl && pl.items.length === 100;
    }, { label: 'imported playlist in state', timeout: 10000 });
    const st = await stateOf(player);
    const ytPl = st.playlists.find((p) => p.name === 'Top 100 Songs United States');
    ytmId = ytPl.id;
    assert.equal(ytPl.source, 'youtube');
    assert.ok(ytPl.sourceUrl.includes('PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI'));
    assert.equal(ytPl.items.length, 100);
    assert.ok(ytPl.items.every((i) => i.title && i.sourceId && i.source === 'youtube' && i.url.startsWith('https://music.youtube.com/watch?v=')));
    const first = ytPl.items[0];
    assert.equal(first.title, 'All I Want for Christmas Is You (Make My Wish Come True Edition)');
    assert.equal(first.sourceId, 'aAkMkVFwAoo');
    assert.equal(first.artist, 'Mariah Carey');
    assert.equal(first.duration, 243);
    assert.equal(first.kind, 'track');
    await ytmPage.screenshot({ path: 'tests/out-e2e-ytm.png' });
  });

  // ---- Popup on YouTube Music: "Whole playlist" mode ----
  let popupYtm = null;
  await step('popup: YouTube Music playlist tab offers "Whole playlist" mode', async () => {
    assert.ok(ytmId, 'needs the YT Music playlist from the previous step');
    popupYtm = await browser.newPage();
    await popupYtm.setUserAgent(UA);
    await popupYtm.setViewport({ width: 380, height: 640, deviceScaleFactor: 1 });
    await popupYtm.evaluateOnNewDocument((target) => {
      const orig = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (queryInfo = {}) => {
        if (queryInfo && (queryInfo.active || queryInfo.currentWindow)) {
          const tabs = await orig({});
          const t = tabs.find((x) => x.url && x.url.startsWith(target));
          if (t) return [t];
        }
        return orig(queryInfo);
      };
    }, 'https://music.youtube.com/playlist');
    await popupYtm.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
    await waitFor(
      () => popupYtm.evaluate(() => {
        const title = document.getElementById('page-title')?.textContent;
        const card = document.getElementById('add-card');
        return title === 'Top 100 Songs United States' && card && !card.hidden;
      }),
      { label: 'popup shows YT Music playlist', timeout: 10000 }
    );
    const card = await popupYtm.evaluate(() => ({
      addLabel: document.getElementById('add-label')?.textContent,
      buttons: [...document.querySelectorAll('#mode-seg .seg-btn')].map((b) => ({ mode: b.dataset.mode, text: b.textContent, disabled: b.disabled })),
      segHidden: document.getElementById('mode-seg').hidden,
      rows: [...document.querySelectorAll('.pl-row')].map((r) => ({
        id: r.dataset.id,
        name: r.querySelector('.pl-name').textContent,
        status: r.querySelector('.pl-count').textContent,
        action: r.querySelector('.pl-action').textContent.replace(/\s+/g, ' ').trim(),
      })),
    }));
    // With no track playing on the page, the popup defaults to playlist mode.
    assert.equal(card.addLabel, 'Add playlist to');
    if (!card.segHidden) {
      const plBtn = card.buttons.find((b) => b.mode === 'playlist');
      assert.ok(plBtn && !plBtn.disabled, 'Whole playlist button enabled');
      assert.match(plBtn.text, /^Whole playlist/);
    }
    const ytRow = card.rows.find((r) => r.name === 'Top 100 Songs United States');
    assert.ok(ytRow && ytRow.status === 'Already added', `YT Music playlist row status: ${ytRow?.status}`);
    assert.match(ytRow.action, /Added/);
    assert.equal(await popupYtm.evaluate(() => document.getElementById('page-status')?.textContent.trim()), 'Already added to Veena');
    await popupYtm.click(`.pl-row[data-id="${ytRow.id}"]`);
    const toastText = await waitFor(
      () => popupYtm.evaluate(() => {
        const t = document.getElementById('popup-toast');
        return t && !t.hidden ? t.textContent : '';
      }),
      { label: 'popup import toast', timeout: 20000 }
    );
    assert.match(toastText, /All tracks are already in “Top 100 Songs United States”/);
    await waitFor(() => popupYtm.evaluate((id) => {
      const row = document.querySelector(`.pl-row[data-id="${id}"]`);
      return row && row.classList.contains('added') && row.querySelector('.pl-action')?.textContent.includes('Already there');
    }, ytRow.id), { label: 'popup already-there feedback' });
    const after = await stateOf(player);
    const ytPl = after.playlists.find((p) => p.id === ytmId);
    assert.equal(ytPl.items.length, 100, 're-import must not duplicate tracks');
  });

  // ---- SoundCloud: track page and full set (real network) ----
  let scTrackPage = null;
  let scSetPage = null;
  await step('soundcloud: track page button adds the track', async () => {
    scTrackPage = await browser.newPage();
    await scTrackPage.setUserAgent(UA);
    await scTrackPage.goto(SC_TRACK_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const btnText = await waitFor(
      () => scTrackPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn ? btn.textContent : null;
      }),
      { label: 'SoundCloud track button', timeout: 25000 }
    );
    // The seeded Streaming Test playlist already has Flickermood (sourceId 293).
    assert.equal(btnText, 'Already added to Veena');
    assert.equal(await scTrackPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').classList.contains('added')), true);
    const media = await player.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.find((x) => x.url && x.url.startsWith('https://soundcloud.com/forss/flickermood'));
      if (!t) return null;
      return chrome.tabs.sendMessage(t.id, { type: 'veena:getPageMedia' });
    });
    assert.ok(media && media.items.length === 1);
    assert.equal(media.items[0].title, 'Flickermood');
    assert.equal(media.items[0].artist, 'Forss');
    assert.equal(media.items[0].source, 'soundcloud');
    assert.equal(media.items[0].sourceId, '293');
    assert.ok(Math.abs(media.items[0].duration - 213.886) < 1);

    await scTrackPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const toast = await waitFor(
      () => scTrackPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'SoundCloud track toast', timeout: 15000 }
    );
    assert.equal(toast.error, false, toast.text);
    assert.match(toast.text, /^(Added to|Already in) “.+?”$/);
    await waitFor(
      () => scTrackPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn && btn.textContent === 'Already added to Veena' && btn.classList.contains('added');
      }),
      { label: 'SoundCloud track button already-added state', timeout: 10000 }
    );
  });

  await step('soundcloud: set page button imports the whole hydrated set', async () => {
    scSetPage = await browser.newPage();
    await scSetPage.setUserAgent(UA);
    await scSetPage.goto(SC_SET_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const btnText = await waitFor(
      () => scSetPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn ? btn.textContent : null;
      }),
      { label: 'SoundCloud set button', timeout: 25000 }
    );
    assert.equal(btnText, 'Add playlist to Veena');
    await scSetPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const toast = await waitFor(
      () => scSetPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'SoundCloud set toast', timeout: 30000 }
    );
    assert.equal(toast.error, false, `unexpected set import error: ${toast.text}`);
    const m = toast.text.match(/(\d+) tracks/);
    assert.ok(m, `toast should report the track count: ${toast.text}`);
    const reported = Number(m[1]);
    assert.ok(reported >= 400, `expected a full set import, got ${reported}`);
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.playlists.some((p) => p.sourceUrl && p.sourceUrl.includes('/lofi_chill/sets/lofi-chill') && p.items.length === reported);
    }, { label: 'SoundCloud set saved', timeout: 10000 });
    const st = await stateOf(player);
    const scPl = st.playlists.find((p) => p.sourceUrl && p.sourceUrl.includes('/lofi_chill/sets/lofi-chill'));
    assert.equal(scPl.source, 'soundcloud');
    assert.equal(scPl.items.length, reported);
    assert.equal(new Set(scPl.items.map((i) => i.sourceId)).size, scPl.items.length, 'imported tracks should be unique');
    const sample = [...scPl.items.slice(0, 25), ...scPl.items.slice(-25)];
    assert.ok(sample.every((i) => i.title && i.sourceId && i.source === 'soundcloud' && /^https:\/\/soundcloud\.com\//.test(i.url)), 'every sampled track is fully hydrated');
    assert.ok(sample.every((i) => i.artist && i.duration > 0), 'sampled tracks have artist and duration');
    await scSetPage.screenshot({ path: 'tests/out-e2e-soundcloud.png' });
  });

  // ---- Page button setting: hide/show the in-page add button ----
  await step('pages: the add-button setting hides and shows the in-page button', async () => {
    assert.ok(scTrackPage, 'needs the SoundCloud track page from the previous step');
    const hostDisplay = () => scTrackPage.evaluate(() => document.getElementById('veena-action-root')?.style.display || '');
    assert.notEqual(await hostDisplay(), 'none', 'page button visible by default');
    const popupPref = await browser.newPage();
    await popupPref.setViewport({ width: 380, height: 640, deviceScaleFactor: 1 });
    await popupPref.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
    await waitFor(() => popupPref.evaluate(() => document.getElementById('pref-page-btn')?.checked === true), { label: 'pref toggle checked' });
    await popupPref.click('#pref-page-btn');
    await waitFor(async () => (await stateOf(popupPref)).settings.showPageButton === false, { label: 'showPageButton off' });
    await waitFor(async () => (await hostDisplay()) === 'none', { label: 'in-page button hidden' });
    await popupPref.click('#pref-page-btn');
    await waitFor(async () => (await stateOf(popupPref)).settings.showPageButton === true, { label: 'showPageButton on' });
    await waitFor(async () => (await hostDisplay()) !== 'none', { label: 'in-page button shown again' });
    await popupPref.close();
  });

  // ---- Spotify: track page, playlist page, playlist import, embed in the player ----
  let spotifyPlId = null;
  await step('spotify: track and playlist pages add to the library; player embeds the track', async () => {
    const spTrackUrl = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
    const spPlUrl = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';
    const spTrackPage = await browser.newPage();
    await spTrackPage.setUserAgent(UA);
    await spTrackPage.goto(spTrackUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const trackBtn = await waitFor(
      () => spTrackPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn ? btn.textContent : null;
      }),
      { label: 'Spotify track page button', timeout: 30000 }
    );
    assert.equal(trackBtn, 'Add track to Veena');
    const media = await waitFor(async () => {
      const res = await player.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url && x.url.startsWith(url));
        if (!t) return null;
        return chrome.tabs.sendMessage(t.id, { type: 'veena:getPageMedia' });
      }, spTrackUrl);
      return res && res.items && res.items.length === 1 ? res : null;
    }, { label: 'Spotify provider detection', timeout: 15000 });
    const spItem = media.items[0];
    assert.equal(spItem.source, 'spotify');
    assert.equal(spItem.sourceId, '4cOdK2wGLETKBW3PvgPWqT');
    assert.match(spItem.title, /Never Gonna Give You Up/i);
    assert.match(spItem.artist, /Rick Astley/i);
    assert.ok(Math.abs(spItem.duration - 213.5) < 2, `spotify duration ${spItem.duration}`);
    assert.match(spItem.thumbnail || '', /^https:\/\//);
    await spTrackPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const trackToast = await waitFor(
      () => spTrackPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'Spotify track toast', timeout: 15000 }
    );
    assert.equal(trackToast.error, false, trackToast.text);
    assert.match(trackToast.text, /^(Added to|Already in) “.+?”$/);
    await waitFor(
      () => spTrackPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn && btn.textContent === 'Already added to Veena' && btn.classList.contains('added');
      }),
      { label: 'Spotify track button already-added state', timeout: 10000 }
    );

    const spPlPage = await browser.newPage();
    await spPlPage.setUserAgent(UA);
    await spPlPage.goto(spPlUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const plBtn = await waitFor(
      () => spPlPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn ? btn.textContent : null;
      }),
      { label: 'Spotify playlist page button', timeout: 30000 }
    );
    assert.equal(plBtn, 'Add playlist to Veena');
    await spPlPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const plToast = await waitFor(
      () => spPlPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'Spotify playlist toast', timeout: 30000 }
    );
    assert.equal(plToast.error, false, `unexpected Spotify import error: ${plToast.text}`);
    assert.match(plToast.text, /^(Saved|Added|All)/);
    await waitFor(
      () => spPlPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn && btn.textContent === 'Playlist already added' && btn.classList.contains('added');
      }),
      { label: 'Spotify playlist button already-added state', timeout: 10000 }
    );
    const st = await stateOf(player);
    const spPl = st.playlists.find((p) => p.source === 'spotify' && p.sourceUrl && p.sourceUrl.includes('37i9dQZF1DXcBWIGoYBM5M'));
    assert.ok(spPl, 'Spotify playlist saved');
    assert.ok(spPl.items.length >= 10, `Spotify playlist tracks: ${spPl.items.length}`);
    assert.ok(spPl.items.every((i) => i.source === 'spotify' && i.kind === 'track' && i.url === `https://open.spotify.com/track/${i.sourceId}`));
    assert.ok(spPl.items.every((i) => i.title && i.artist && i.duration > 0));
    spotifyPlId = spPl.id;

    // Player: selecting a Spotify item shows Spotify's embed inside the art stage.
    await player.bringToFront();
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"]`)?.click(), spotifyPlId);
    await waitFor(
      () => player.evaluate((id) =>
        document.querySelector(`.side-item[data-id="${id}"]`)?.classList.contains('active') && document.querySelectorAll('.track-row').length > 0,
        spotifyPlId
      ),
      { label: 'Spotify playlist active' }
    );
    await player.evaluate(() => document.querySelector('.track-row[data-index="0"]').click());
    await waitFor(
      () => player.evaluate(() => {
        const stage = document.getElementById('art-stage');
        const frame = document.querySelector('#spotify-holder iframe:not(.preload)');
        return {
          spotifyMode: stage.classList.contains('spotify-mode'),
          frame: Boolean(frame && frame.src.includes('open.spotify.com/embed/track/')),
          chip: document.getElementById('now-source').textContent,
        };
      }).then((i) => i.spotifyMode && i.frame && i.chip === 'Spotify'),
      { label: 'Spotify embed shown', timeout: 15000 }
    );
    const spState = await stateOf(player);
    assert.equal(spState.queue.playlistId, spotifyPlId);
    assert.equal(spState.queue.isPlaying, true);
    await sleep(1200);
    await player.screenshot({ path: 'tests/out-e2e-spotify.png' });
    await spTrackPage.close();
    await spPlPage.close();
  });

  // ---- ARD Mediathek and ZDF Mediathek: in-page add button for the current video ----
  await step('mediathek: ARD and ZDF page buttons add the current video', async () => {
    const escHtml = (v) => String(v || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const mockPage = async (url, html) => {
      const pg = await browser.newPage();
      await pg.setUserAgent(UA);
      await pg.setRequestInterception(true);
      pg.on('request', (req) => {
        if (req.isNavigationRequest() && req.url() === url) {
          req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
        } else {
          req.abort().catch(() => {});
        }
      });
      await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      return pg;
    };

    // ARD page exposes progressive MP4 URLs directly.
    const ardUrl = 'https://www.ardmediathek.de/video/test/ard-test-video';
    const ardMp4 = 'https://media.ard.example/video/ard-test.webxxl.h264.mp4';
    const ardHtml = `<!doctype html><html><head><meta charset="utf-8"><title>ARD Test Video</title>
      <meta property="og:title" content="ARD Test Video">
      <meta property="og:type" content="video.other">
      <meta property="og:url" content="${ardUrl}">
      <meta property="og:image" content="https://media.ard.example/thumb.jpg">
      <meta itemprop="duration" content="PT00H01M30S">
      <meta property="og:video" content="${ardMp4}">
      <link rel="icon" href="data:,">
      </head><body><h1>ARD Test Video</h1><script>window.__data={video:"${ardMp4}"};</script></body></html>`;
    const ardPage = await mockPage(ardUrl, ardHtml);
    const ardBtn = await waitFor(
      () => ardPage.evaluate(() => document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn')?.textContent || null),
      { label: 'ARD page button', timeout: 12000 }
    );
    assert.equal(ardBtn, 'Add to Veena');
    await waitFor(async () => {
      const s = await actionStatus(player);
      return s.text === '+' && s.title.includes('not added to Veena');
    }, { label: 'toolbar badge not-added state', timeout: 8000 });
    const ardMedia = await waitFor(async () => {
      const res = await player.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url && x.url.startsWith(url));
        if (!t) return null;
        return chrome.tabs.sendMessage(t.id, { type: 'veena:getPageMedia' });
      }, ardUrl);
      return res && res.items && res.items.length === 1 ? res : null;
    }, { label: 'ARD media detection', timeout: 12000 });
    assert.equal(ardMedia.items[0].source, 'ard');
    assert.equal(ardMedia.items[0].title, 'ARD Test Video');
    assert.equal(ardMedia.items[0].playUrl, ardMp4);
    assert.equal(ardMedia.items[0].duration, 90);
    assert.equal(ardMedia.items[0].kind, 'video');
    assert.equal(ardMedia.items[0].thumbnail, 'https://media.ard.example/thumb.jpg');
    await ardPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const ardToast = await waitFor(
      () => ardPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'ARD add toast', timeout: 12000 }
    );
    assert.equal(ardToast.error, false, ardToast.text);
    assert.match(ardToast.text, /^(Added to|Already in) “.+?”$/);
    await waitFor(async () => {
      const s = await actionStatus(player);
      return s.text === '✓' && s.title.includes('already added to Veena');
    }, { label: 'toolbar badge already-added state', timeout: 10000 });
    await waitFor(
      () => ardPage.evaluate(() => {
        const btn = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn');
        return btn && btn.textContent === 'Already added to Veena' && btn.classList.contains('added');
      }),
      { label: 'ARD button already-added state', timeout: 10000 }
    );
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.playlists.some((p) => p.items.some((i) => i.source === 'ard' && i.title === 'ARD Test Video' && i.playUrl === ardMp4 && i.kind === 'video'));
    }, { label: 'ARD video added to library', timeout: 8000 });
    await ardPage.close();

    // ZDF page only exposes HLS; the service worker resolves the public MP4 item.
    const zdfSearch = await player.evaluate(async () => {
      const res = await chrome.runtime.sendMessage({ type: 'search:external', query: 'heute', source: 'zdf', pages: {}, cursors: {} });
      return res.results?.[0] || null;
    });
    assert.ok(zdfSearch && !zdfSearch.error && zdfSearch.items.length > 0, 'ZDF search gives a target page');
    const zdf = zdfSearch.items[0];
    assert.ok(/^https:\/\/(www\.)?(zdf\.de|zdfheute\.de|zdfmediathek\.de)\//.test(zdf.url), `ZDF target URL: ${zdf.url}`);
    const zdfHtml = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(zdf.title)}</title>
      <meta property="og:title" content="${escHtml(zdf.title)}">
      <meta property="og:url" content="${escHtml(zdf.url)}">
      <meta property="og:site_name" content="ZDF">
      <meta property="og:image" content="https://media.zdf.example/thumb.jpg">
      <link rel="icon" href="data:,">
      </head><body><h1>${escHtml(zdf.title)}</h1>
      <script>window.__hls="https://zdfvod.akamaized.net/i/mp4/none/zdf/test/master.m3u8";</script></body></html>`;
    const zdfPage = await mockPage(zdf.url, zdfHtml);
    const zdfBtn = await waitFor(
      () => zdfPage.evaluate(() => document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-btn')?.textContent || null),
      { label: 'ZDF page button', timeout: 12000 }
    );
    assert.equal(zdfBtn, 'Add to Veena');
    const zdfMedia = await waitFor(async () => {
      const res = await player.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({});
        const t = tabs.find((x) => x.url && x.url.startsWith(url));
        if (!t) return null;
        return chrome.tabs.sendMessage(t.id, { type: 'veena:getPageMedia' });
      }, zdf.url);
      return res && res.items && res.items.length === 1 ? res : null;
    }, { label: 'ZDF media detection and stream lookup', timeout: 25000 });
    assert.equal(zdfMedia.items[0].source, 'zdf');
    assert.equal(zdfMedia.items[0].title, zdf.title);
    assert.match(zdfMedia.items[0].playUrl || '', /\.mp4(\?|$)/i, `ZDF should resolve a direct MP4, got ${zdfMedia.items[0].playUrl}`);
    assert.equal(zdfMedia.items[0].kind, 'video');
    await zdfPage.evaluate(() => document.getElementById('veena-action-root').shadowRoot.querySelector('.bp-btn').click());
    const zdfToast = await waitFor(
      () => zdfPage.evaluate(() => {
        const t = document.getElementById('veena-action-root')?.shadowRoot?.querySelector('.bp-toast');
        return t && t.classList.contains('show') ? { text: t.textContent, error: t.classList.contains('error') } : null;
      }),
      { label: 'ZDF add toast', timeout: 15000 }
    );
    assert.equal(zdfToast.error, false, zdfToast.text);
    assert.match(zdfToast.text, /^(Added to|Already in) “.+?”$/);
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.playlists.some((p) => p.items.some((i) => i.source === 'zdf' && i.title === zdf.title && /\.mp4(\?|$)/i.test(i.playUrl || '') && i.kind === 'video'));
    }, { label: 'ZDF video added to library', timeout: 8000 });
    await zdfPage.close();
    await player.bringToFront();
  });

  // ---- Player features: preload, play next, context menu, sidebar DnD, resize ----
  await step('player: preload, play next, context menu, sidebar drag sort and resizing', async () => {
    assert.equal(
      await player.evaluate(() => document.querySelector('.side-hint') === null && !document.body.textContent.includes('Add media with')),
      true,
      'old sidebar hint label removed'
    );
    const seededF = await player.evaluate(async ({ base }) => {
      const call = (op, d = {}) => chrome.runtime.sendMessage({ type: 'core:call', op, data: d });
      const mk = (name, file) => {
        const url = `${base}${file}`;
        return { title: name, artist: 'Test Artist', duration: 120, source: 'direct', sourceId: url, url, playUrl: url, kind: 'audio' };
      };
      const a = await call('playlist:create', { name: 'Features A' });
      const b = await call('playlist:create', { name: 'Features B' });
      const itemsA = (await call('items:add', {
        playlistId: a.playlistId,
        items: [mk('Long A', '/long-a.wav'), mk('Long B', '/long-b.wav'), mk('Long C', '/long-c.wav')],
      })).itemIds;
      const itemsB = (await call('items:add', {
        playlistId: b.playlistId,
        items: [mk('Long B2', '/long-b.wav'), mk('Long C2', '/long-c.wav')],
      })).itemIds;
      await call('playlist:setActive', { id: a.playlistId });
      return { a: a.playlistId, b: b.playlistId, itemsA, itemsB };
    }, { base });
    const fa = seededF.a;
    const fb = seededF.b;
    await waitFor(
      () => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Features A' && document.querySelectorAll('.track-row').length === 3),
      { label: 'Features A active', timeout: 8000 }
    );

    // Play first track: the next track preloads automatically and the button reports it.
    await player.evaluate(() => document.querySelector('.track-row[data-index="0"]').click());
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.playlistId === fa && st.queue.current === 0 && st.queue.isPlaying;
    }, { label: 'Long A playing' });
    await waitFor(
      () => player.evaluate(() => {
        const b = document.getElementById('btn-preload');
        return !b.disabled && b.classList.contains('active') && b.title.includes('preloaded');
      }),
      { label: 'next track preloaded', timeout: 10000 }
    );
    await player.click('#btn-preload');
    const preloadToast = await waitFor(
      () => player.evaluate(() => {
        const t = document.getElementById('player-toast');
        return t && !t.hidden ? t.textContent : '';
      }),
      { label: 'preload toast' }
    );
    assert.match(preloadToast, /preload/i);
    assert.equal(await player.evaluate(() => Boolean(document.querySelector('.media-host audio.preload'))), true, 'preloaded audio element exists');

    // Right-click a track row -> Play next -> Next jumps to that track.
    await player.evaluate(() => {
      const row = document.querySelector('.track-row[data-index="2"]');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10, button: 2 }));
    });
    const trackMenu = await waitFor(
      () => player.evaluate(() => {
        const menu = document.getElementById('context-menu');
        return !menu.hidden ? [...menu.querySelectorAll('.ctx-item')].map((b) => b.textContent.trim()) : null;
      }),
      { label: 'track context menu' }
    );
    assert.deepEqual(trackMenu, ['Play', 'Play next', 'Add to queue', 'Add to playlist', 'Make available offline', 'Export song', 'Remove from playlist']);
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Play next').click();
    });
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.nextUp && st.queue.nextUp.startItemId === seededF.itemsA[2];
    }, { label: 'play next queued (track)' });
    await waitFor(
      () => player.evaluate(() => {
        const el = document.getElementById('queue-next');
        return !el.hidden && el.textContent.includes('Long C');
      }),
      { label: 'queue next indicator' }
    );
    await player.click('#btn-next');
    await waitFor(async () => {
      const st = await stateOf(player);
      const title = await player.evaluate(() => document.getElementById('now-title').textContent);
      return st.queue.current != null && st.queue.nextUp == null && title === 'Long C';
    }, { label: 'next plays the queued track' });

    // Right-click a sidebar playlist -> Play next (whole playlist) -> Next switches to it.
    await player.evaluate((id) => {
      const el = document.querySelector(`.side-item[data-id="${id}"]`);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    }, fb);
    const plMenu = await waitFor(
      () => player.evaluate(() => {
        const menu = document.getElementById('context-menu');
        return !menu.hidden ? [...menu.querySelectorAll('.ctx-item')].map((b) => b.textContent.trim()) : null;
      }),
      { label: 'playlist context menu' }
    );
    assert.deepEqual(plMenu, ['Play playlist', 'Play next', 'Add to queue', 'Add to playlist', 'Move to group', 'Export playlist', 'Change picture', 'Rename', 'Delete']);
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Play next').click();
    });
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.nextUp && st.queue.nextUp.playlistId === fb && st.queue.nextUp.startItemId == null;
    }, { label: 'play next queued (playlist)' });
    await player.click('#btn-next');
    await waitFor(async () => {
      const st = await stateOf(player);
      const title = await player.evaluate(() => document.getElementById('now-title').textContent);
      return st.queue.playlistId === fb && st.queue.current === 0 && st.queue.nextUp == null && title === 'Long B2' && st.queue.isPlaying;
    }, { label: 'queued playlist started' });

    // Right-click a queue row -> Play now.
    await player.evaluate(() => {
      const row = document.querySelector('.q-row[data-index="1"]');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    });
    const qMenu = await waitFor(
      () => player.evaluate(() => {
        const menu = document.getElementById('context-menu');
        return !menu.hidden ? [...menu.querySelectorAll('.ctx-item')].map((b) => b.textContent.trim()) : null;
      }),
      { label: 'queue context menu' }
    );
    assert.deepEqual(qMenu, ['Play now', 'Play next', 'Add to queue', 'Add to playlist']);
    await player.keyboard.press('Escape');
    await waitFor(() => player.evaluate(() => document.getElementById('context-menu').hidden), { label: 'context menu closed with Escape' });

    // Sidebar drag-and-drop reorders playlists.
    const orderBefore = (await stateOf(player)).playlists.map((p) => p.name);
    await player.evaluate(() => {
      const list = document.getElementById('side-playlists');
      const items = [...list.querySelectorAll('.side-item')];
      const fromEl = items.find((el) => el.dataset.index === '0');
      const toEl = items[1];
      const dt = new DataTransfer();
      const rect = toEl.getBoundingClientRect();
      const fire = (el, type, y) =>
        el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.left + 10, clientY: y }));
      fire(fromEl, 'dragstart', fromEl.getBoundingClientRect().top + 5);
      fire(toEl, 'dragover', rect.bottom - 2);
      fire(toEl, 'drop', rect.bottom - 2);
      fire(fromEl, 'dragend', rect.bottom - 2);
    });
    await waitFor(async () => {
      const names = (await stateOf(player)).playlists.map((p) => p.name);
      return names[0] === orderBefore[1] && names[1] === orderBefore[0];
    }, { label: 'sidebar playlists reordered' });
    await waitFor(
      () => player.evaluate(() => {
        const items = [...document.querySelectorAll('#side-playlists .side-item')];
        return items[0]?.dataset.index === '0' && items[1]?.dataset.index === '1';
      }),
      { label: 'sidebar re-rendered' }
    );

    // Resizable panels: drag the sidebar and queue handles; widths persist.
    const beforeLayout = (await stateOf(player)).settings;
    const sidebarVar = await player.evaluate(() => {
      const handle = document.getElementById('resize-sidebar');
      const r = handle.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const fire = (type, x) =>
        handle.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
      fire('pointerdown', r.left + 4);
      fire('pointermove', r.left + 4 + 60);
      fire('pointerup', r.left + 4 + 60);
      return getComputedStyle(document.querySelector('.app')).getPropertyValue('--sidebar-w').trim();
    });
    await waitFor(async () => (await stateOf(player)).settings.sidebarWidth === beforeLayout.sidebarWidth + 60, { label: 'sidebar width saved' });
    assert.equal(sidebarVar, `${beforeLayout.sidebarWidth + 60}px`);
    const qBefore = (await stateOf(player)).settings.queueWidth;
    await player.evaluate(() => {
      const handle = document.getElementById('resize-queue');
      const r = handle.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const fire = (type, x) =>
        handle.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 2, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
      fire('pointerdown', r.left + 4);
      fire('pointermove', r.left + 4 - 40);
      fire('pointerup', r.left + 4 - 40);
    });
    await waitFor(async () => (await stateOf(player)).settings.queueWidth === qBefore + 40, { label: 'queue width saved' });
    await player.evaluate(async () => {
      await chrome.runtime.sendMessage({ type: 'core:call', op: 'settings:setLayout', data: { sidebarWidth: 236, queueWidth: 304 } });
    });
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.settings.sidebarWidth === 236 && st.settings.queueWidth === 304;
    }, { label: 'layout reset' });

    // Leave the SoundCloud track playing again so the recap step has a known history record.
    const streamName = 'Streaming Test';
    const streamId = (await stateOf(player)).playlists.find((p) => p.name === streamName)?.id;
    assert.ok(streamId, 'Streaming Test playlist exists');
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"]`)?.click(), streamId);
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Streaming Test'), { label: 'Streaming Test active again' });
    await player.evaluate(() => document.querySelector('.track-row[data-index="1"]').click());
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.playlistId === streamId && st.queue.current != null && st.queue.isPlaying;
    }, { label: 'Flickermood playing again' });
    await waitFor(() => player.evaluate(() => document.getElementById('now-title').textContent === 'Flickermood'), { label: 'Flickermood is the current title' });
    await player.screenshot({ path: 'tests/out-e2e-features.png' });
    assert.deepEqual(pageErrors, [], 'no uncaught errors on the player page');
  });

  await step('player: context add to queue/playlist, picture editor, export/import', async () => {
    const st0 = await stateOf(player);
    const fa = st0.playlists.find((p) => p.name === 'Features A');
    const fb = st0.playlists.find((p) => p.name === 'Features B');
    assert.ok(fa && fb, 'Features playlists exist');
    const beforeQueue = await stateOf(player);
    const baseLen = beforeQueue.queue.itemIds.length;
    const beforeExtra = (beforeQueue.queue.extra || []).length;

    // Activate Features A and add its first track to the end of the current queue.
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"] .side-text`)?.click(), fa.id);
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Features A'), { label: 'Features A active' });
    await player.evaluate(() => {
      const row = document.querySelector('.track-row[data-index="0"]');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10, button: 2 }));
    });
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'track context menu open' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Add to queue').click();
    });
    await waitFor(async () => {
      const st = await stateOf(player);
      return (st.queue.extra || []).length === beforeExtra + 1;
    }, { label: 'track added to queue' });
    await waitFor(
      () => player.evaluate((n) => document.querySelectorAll('.q-row').length === n, baseLen + beforeExtra + 1),
      { label: 'queue row for added track' }
    );
    const addedRow = await player.evaluate(() => {
      const rows = [...document.querySelectorAll('.q-row')];
      const last = rows[rows.length - 1];
      return { title: last?.querySelector('.q-title')?.textContent, kind: last?.dataset.kind };
    });
    assert.equal(addedRow.title, 'Long A');
    assert.equal(addedRow.kind, 'extra');

    // Add Long A to Features B using the context menu picker.
    await player.evaluate(() => {
      const row = document.querySelector('.track-row[data-index="0"]');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10, button: 2 }));
    });
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'track context menu open 2' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Add to playlist').click();
    });
    await waitFor(() => player.evaluate(() => document.getElementById('playlist-picker-dialog').open), { label: 'playlist picker open' });
    const pickerNames = await player.evaluate(() => [...document.querySelectorAll('#picker-list .picker-name')].map((e) => e.textContent));
    assert.ok(pickerNames.includes('Features A') && pickerNames.includes('Features B'));
    await player.evaluate((id) => document.querySelector(`#picker-list [data-pick-id="${id}"]`)?.click(), fb.id);
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.playlists.find((p) => p.id === fb.id)?.items.some((i) => i.title === 'Long A');
    }, { label: 'Long A added to Features B via picker' });
    await waitFor(() => player.evaluate(() => document.getElementById('playlist-picker-dialog').open === false), { label: 'picker closed' });

    // Sidebar playlist menu: Add to queue adds all tracks; queue menu has the new actions.
    const extraBeforePl = await stateOf(player);
    const extraCount = (extraBeforePl.queue.extra || []).length;
    await player.evaluate((id) => {
      const el = document.querySelector(`.side-item[data-id="${id}"]`);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    }, fa.id);
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'playlist context menu open' });
    const sideMenu = await player.evaluate(() => [...document.querySelectorAll('#context-menu .ctx-item')].map((b) => b.textContent.trim()));
    assert.deepEqual(sideMenu, ['Play playlist', 'Play next', 'Add to queue', 'Add to playlist', 'Move to group', 'Export playlist', 'Change picture', 'Rename', 'Delete']);
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Add to queue').click();
    });
    await waitFor(async () => {
      const st = await stateOf(player);
      return (st.queue.extra || []).length === extraCount + 3;
    }, { label: 'whole playlist added to queue' });
    const queueMenu = await player.evaluate(() => {
      const rows = [...document.querySelectorAll('.q-row')];
      const row = rows[rows.length - 1];
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
      const menu = document.getElementById('context-menu');
      return !menu.hidden ? [...menu.querySelectorAll('.ctx-item')].map((b) => b.textContent.trim()) : null;
    });
    assert.deepEqual(queueMenu, ['Play now', 'Play next', 'Add to queue', 'Add to playlist']);
    await player.keyboard.press('Escape');
    await waitFor(() => player.evaluate(() => document.getElementById('context-menu').hidden), { label: 'queue context menu closed' });

    // Picture editor: upload a small PNG, save as a square data URL, remove, then re-add.
    const pngPath = path.join(os.tmpdir(), `veena-e2e-pic-${Date.now()}.png`);
    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8Dwn4GBgYGJAQoAHgQCAf2Xq9sAAAAASUVORK5CYII=';
    fs.writeFileSync(pngPath, Buffer.from(tinyPng, 'base64'));
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"] .side-cover`)?.click(), fb.id);
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Features B'), { label: 'Features B active' });
    await waitFor(() => player.evaluate(() => !document.getElementById('btn-playlist-picture').hidden), { label: 'Edit picture button visible' });
    await player.click('#btn-playlist-picture');
    await waitFor(() => player.evaluate(() => document.getElementById('picture-dialog').open), { label: 'picture dialog open' });
    await (await player.$('#picture-file')).uploadFile(pngPath);
    await waitFor(async () => (await player.evaluate(() => document.querySelector('#picture-preview img')?.getAttribute('src') || '')).startsWith('data:image/'), { label: 'picture preview ready' });
    await player.click('#picture-save');
    await waitFor(() => player.evaluate(() => document.getElementById('picture-dialog').open === false), { label: 'picture dialog closed' });
    await waitFor(async () => (await stateOf(player)).playlists.find((p) => p.id === fb.id)?.thumbnail?.startsWith('data:image/'), { label: 'picture saved' });
    await waitFor(
      () =>
        player.evaluate((id) => {
          const img = document.querySelector(`.side-item[data-id="${id}"] .side-cover img`);
          return Boolean(img && img.getAttribute('src')?.startsWith('data:image/'));
        }, fb.id),
      { label: 'sidebar cover updated' }
    );
    await player.click('#btn-playlist-picture');
    await waitFor(() => player.evaluate(() => document.getElementById('picture-dialog').open), { label: 'picture dialog reopen' });
    await player.click('#picture-remove');
    await waitFor(() => player.evaluate(() => !document.querySelector('#picture-preview img')), { label: 'preview cleared' });
    await player.click('#picture-save');
    await waitFor(async () => {
      const b = (await stateOf(player)).playlists.find((p) => p.id === fb.id);
      return Boolean(b && b.thumbnail == null);
    }, { label: 'picture removed' });
    await player.click('#btn-playlist-picture');
    await waitFor(() => player.evaluate(() => document.getElementById('picture-dialog').open), { label: 'picture dialog reopen 2' });
    await (await player.$('#picture-file')).uploadFile(pngPath);
    await waitFor(async () => (await player.evaluate(() => document.querySelector('#picture-preview img')?.getAttribute('src') || '')).startsWith('data:image/'), { label: 'picture preview ready 2' });
    await player.click('#picture-save');
    await waitFor(async () => (await stateOf(player)).playlists.find((p) => p.id === fb.id)?.thumbnail?.startsWith('data:image/'), { label: 'picture saved 2' });

    // Export data downloads a JSON backup of all playlists and songs.
    const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veena-dl-'));
    const cdp = await player.createCDPSession();
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });
    await player.click('#btn-export-data');
    const exportPath = await waitFor(
      () => {
        const f = fs.readdirSync(dlDir).find((name) => /^veena-data-.*\.json$/.test(name));
        if (!f) return null;
        const full = path.join(dlDir, f);
        try {
          const txt = fs.readFileSync(full, 'utf8');
          if (!txt.trim()) return null;
          const parsed = JSON.parse(txt);
          return parsed?.state?.playlists ? full : null;
        } catch {
          return null;
        }
      },
      { label: 'export file downloaded', timeout: 15000 }
    );
    const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    assert.equal(exported.app, 'veena');
    assert.ok(exported.state.playlists.some((p) => p.name === 'Features A'));
    assert.ok(exported.state.playlists.find((p) => p.id === fb.id).thumbnail.startsWith('data:image/'));
    assert.ok((exported.state.history || []).length >= 1, 'export includes history');

    // Single playlist export from the sidebar context menu.
    await player.evaluate((id) => {
      const el = document.querySelector(`.side-item[data-id="${id}"]`);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    }, fa.id);
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'playlist export menu open' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Export playlist').click();
    });
    const playlistExportPath = await waitFor(
      () => {
        const f = fs.readdirSync(dlDir).find((name) => /^veena-playlist-.*\.json$/.test(name));
        if (!f) return null;
        const full = path.join(dlDir, f);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          return parsed?.kind === 'veena-playlist' && parsed?.playlist ? full : null;
        } catch {
          return null;
        }
      },
      { label: 'single playlist export downloaded', timeout: 15000 }
    );
    const playlistExport = JSON.parse(fs.readFileSync(playlistExportPath, 'utf8'));
    assert.equal(playlistExport.kind, 'veena-playlist');
    assert.equal(playlistExport.playlist.name, 'Features A');
    assert.ok(playlistExport.playlist.items.length >= 1);
    assert.equal('offline' in playlistExport.playlist.items[0], false, 'offline flags are not exported');

    // Single song export from the track context menu (Features B is active).
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Features B'), { label: 'Features B active for song export' });
    await player.evaluate(() => {
      const row = document.querySelector('.track-row[data-index="0"]');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10, button: 2 }));
    });
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'song export menu open' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Export song').click();
    });
    const songExportPath = await waitFor(
      () => {
        const f = fs.readdirSync(dlDir).find((name) => /^veena-song-.*\.json$/.test(name));
        if (!f) return null;
        const full = path.join(dlDir, f);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          return parsed?.kind === 'veena-song' && parsed?.song?.title ? full : null;
        } catch {
          return null;
        }
      },
      { label: 'single song export downloaded', timeout: 15000 }
    );
    const songExport = JSON.parse(fs.readFileSync(songExportPath, 'utf8'));
    assert.equal(songExport.kind, 'veena-song');
    assert.ok(songExport.song.title.length > 0);
    assert.equal('offline' in songExport.song, false, 'offline flags are not exported');

    // Import data: default is MERGE (keep current playlists/settings/history).
    const imported = JSON.parse(JSON.stringify(exported));
    const srcItem = imported.state.playlists.find((p) => p.id === fa.id).items[0];
    imported.state.playlists.push({
      id: 'pl_imported_1',
      name: 'Imported Mix',
      description: '',
      thumbnail: null,
      source: null,
      sourceUrl: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      items: [{ ...srcItem, id: 'it_imported_1', title: 'Imported Tone' }],
    });
    imported.state.nextId = Math.max(Number(imported.state.nextId) || 0, 900000);
    imported.state.activePlaylistId = 'pl_imported_1';
    const importPath = path.join(dlDir, 'veena-import.json');
    fs.writeFileSync(importPath, JSON.stringify(imported));
    const beforeMerge = await stateOf(player);
    await (await player.$('#import-file')).uploadFile(importPath);
    const mergeDialog = await waitFor(
      () =>
        player.evaluate(() => {
          const dlg = document.getElementById('app-dialog');
          const sel = document.getElementById('dialog-select');
          if (!dlg.open || document.getElementById('dialog-title').textContent !== 'Import playlists and songs?') return null;
          return {
            selectVisible: !sel.hidden,
            value: sel.value,
            options: [...sel.options].map((o) => o.value),
            text: document.getElementById('dialog-text').textContent,
          };
        }),
      { label: 'import merge dialog' }
    );
    assert.equal(mergeDialog.selectVisible, true);
    assert.equal(mergeDialog.value, 'merge', 'merge must be the default import action');
    assert.deepEqual(mergeDialog.options, ['merge', 'replace']);
    assert.match(mergeDialog.text, /Merge keeps your current/i);
    await player.click('#dialog-ok');
    await waitFor(
      async () => {
        const st = await stateOf(player);
        return (
          st.playlists.length === beforeMerge.playlists.length + 1 &&
          st.playlists.some((p) => p.name === 'Imported Mix' && p.items.some((i) => i.title === 'Imported Tone'))
        );
      },
      { label: 'merged playlist in state', timeout: 10000 }
    );
    const afterMerge = await stateOf(player);
    assert.ok(afterMerge.playlists.find((p) => p.id === fb.id).thumbnail.startsWith('data:image/'), 'merge keeps existing playlist pictures');
    assert.ok((afterMerge.history || []).length >= 1, 'merge keeps listening history');
    assert.equal(afterMerge.activePlaylistId, beforeMerge.activePlaylistId, 'merge keeps the active playlist');
    assert.ok(afterMerge.playlists.some((p) => p.name === 'Features A'), 'merge keeps existing playlists');
    const mergeToast = await waitFor(
      () =>
        player.evaluate(() => {
          const t = document.getElementById('player-toast');
          return t && !t.hidden && /Import merged/i.test(t.textContent) ? t.textContent : '';
        }),
      { label: 'merge toast' }
    );
    assert.match(mergeToast, /Import merged/i);

    // Import a single song export (merge): it creates/updates "Imported Songs".
    await (await player.$('#import-file')).uploadFile(songExportPath);
    await waitFor(
      () => player.evaluate(() => document.getElementById('app-dialog').open && document.getElementById('dialog-select').value === 'merge'),
      { label: 'song import dialog' }
    );
    await player.click('#dialog-ok');
    await waitFor(
      async () => {
        const st = await stateOf(player);
        return st.playlists.some((p) => p.name === 'Imported Songs' && p.items.some((i) => i.title === songExport.song.title));
      },
      { label: 'imported song merged', timeout: 10000 }
    );

    // Import a single playlist export (merge): existing "Features A" gets no duplicates.
    const faBeforePlaylistImport = (await stateOf(player)).playlists.find((p) => p.id === fa.id)?.items.length ?? 0;
    const playlistCountBefore = (await stateOf(player)).playlists.length;
    await (await player.$('#import-file')).uploadFile(playlistExportPath);
    await waitFor(
      () => player.evaluate(() => document.getElementById('app-dialog').open && document.getElementById('dialog-select').value === 'merge'),
      { label: 'single playlist import dialog' }
    );
    await player.click('#dialog-ok');
    await waitFor(
      async () => {
        const st = await stateOf(player);
        return (
          st.playlists.length === playlistCountBefore &&
          (st.playlists.find((p) => p.id === fa.id)?.items.length ?? -1) === faBeforePlaylistImport
        );
      },
      { label: 'single playlist merge skips duplicates', timeout: 10000 }
    );

    // Import with the explicit Replace option selected: old playlists are removed.
    const replacePayload = { app: 'veena', kind: 'veena-data', version: 1, exportedAt: new Date().toISOString(), state: JSON.parse(JSON.stringify(exported.state)) };
    const streamingPl = replacePayload.state.playlists.find((p) => p.name === 'Streaming Test');
    const importedMixPl = imported.state.playlists.find((p) => p.id === 'pl_imported_1');
    replacePayload.state.playlists = [JSON.parse(JSON.stringify(streamingPl)), JSON.parse(JSON.stringify(importedMixPl))];
    replacePayload.state.activePlaylistId = 'pl_imported_1';
    replacePayload.state.nextId = Math.max(Number(replacePayload.state.nextId) || 0, 900000);
    const replacePath = path.join(dlDir, 'veena-import-replace.json');
    fs.writeFileSync(replacePath, JSON.stringify(replacePayload));
    await (await player.$('#import-file')).uploadFile(replacePath);
    await waitFor(
      () => player.evaluate(() => document.getElementById('app-dialog').open && document.getElementById('dialog-select').value === 'merge'),
      { label: 'replace import dialog' }
    );
    await player.select('#dialog-select', 'replace');
    await waitFor(() => player.evaluate(() => document.getElementById('dialog-ok').classList.contains('danger')), { label: 'replace button danger style' });
    await player.click('#dialog-ok');
    await waitFor(
      async () => {
        const st = await stateOf(player);
        return st.playlists.length === 2 && !st.playlists.some((p) => p.name === 'Features A') && st.playlists.some((p) => p.id === 'pl_imported_1');
      },
      { label: 'replace import applied', timeout: 10000 }
    );
    const afterReplace = await stateOf(player);
    assert.equal(afterReplace.playlists.length, 2, 'replace removes old playlists');
    assert.ok(!afterReplace.playlists.some((p) => p.name === 'Features A'), 'old Features A playlist is gone after replace');
    assert.ok((afterReplace.history || []).length >= 1, 'replace keeps history from the imported file');
    assert.equal(afterReplace.queue.isPlaying, false, 'replace does not auto-play');
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Imported Mix'), { label: 'imported playlist active after replace' });
    await waitFor(
      () => player.evaluate(() => [...document.querySelectorAll('.track-row .row-title')].some((e) => e.textContent === 'Imported Tone')),
      { label: 'imported track rendered after replace' }
    );
    await player.screenshot({ path: 'tests/out-e2e-new.png' });

    // Restore the SoundCloud track playing so the recap step has a known history record.
    const streamId = (await stateOf(player)).playlists.find((p) => p.name === 'Streaming Test')?.id;
    assert.ok(streamId, 'Streaming Test playlist exists');
    await player.evaluate((id) => document.querySelector(`.side-item[data-id="${id}"] .side-text`)?.click(), streamId);
    await waitFor(() => player.evaluate(() => document.getElementById('library-title')?.textContent === 'Streaming Test'), { label: 'Streaming Test active again' });
    await player.evaluate(() => document.querySelector('.track-row[data-index="1"]').click());
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.queue.playlistId === streamId && st.queue.current != null && st.queue.isPlaying;
    }, { label: 'Flickermood playing again after import' });
    await waitFor(() => player.evaluate(() => document.getElementById('now-title').textContent === 'Flickermood'), { label: 'Flickermood is the current title again' });
  });

  await step('player: playlist groups and adding does not jump playlists', async () => {
    assert.equal(
      await player.evaluate(() => document.querySelector('.brand-tag') === null && document.querySelector('.side-brand')?.textContent.replace(/\s+/g, ' ').trim() === 'Veena'),
      true,
      'player brand tagline removed'
    );
    const before = await stateOf(player);
    const activeId = before.activePlaylistId;
    const activeTitle = await player.evaluate(() => document.getElementById('library-title')?.textContent);
    const targetPl = before.playlists.find((p) => p.id !== activeId);
    assert.ok(targetPl, 'a second playlist exists');

    // Add the current track to another playlist: active playlist must stay put.
    const countBefore = targetPl.items.length;
    await player.evaluate(() => {
      const row = document.querySelector('.track-row');
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 12, button: 2 }));
    });
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'track context menu for add' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Add to playlist').click();
    });
    await waitFor(() => player.evaluate(() => document.getElementById('playlist-picker-dialog').open), { label: 'add picker open' });
    await player.click(`.picker-item[data-pick-id="${targetPl.id}"]`);
    await waitFor(async () => {
      const st = await stateOf(player);
      return (st.playlists.find((p) => p.id === targetPl.id)?.items.length ?? 0) > countBefore;
    }, { label: 'track added to other playlist' });
    const afterAdd = await stateOf(player);
    assert.equal(afterAdd.activePlaylistId, activeId, 'adding must not switch the active playlist');
    assert.equal(await player.evaluate(() => document.getElementById('library-title')?.textContent), activeTitle, 'player must not jump to the target playlist');

    // Create a group, move a playlist into it, collapse/expand, rename and delete it.
    await player.click('#btn-new-group');
    await waitFor(() => player.evaluate(() => document.getElementById('app-dialog').open), { label: 'new group dialog' });
    await player.type('#dialog-input', 'Road Trip');
    await player.click('#dialog-ok');
    const groupId = await waitFor(async () => {
      const st = await stateOf(player);
      return st.playlistGroups?.find((g) => g.name === 'Road Trip')?.id || null;
    }, { label: 'group created' });
    await waitFor(
      () => player.evaluate((gid) => {
        const el = document.querySelector(`.side-group[data-group-id="${gid}"] .side-group-name`);
        return el && el.textContent === 'Road Trip';
      }, groupId),
      { label: 'group header shown' }
    );

    await player.evaluate((id) => {
      const el = document.querySelector(`.side-item[data-id="${id}"]`);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    }, targetPl.id);
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'playlist menu for group' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Move to group').click();
    });
    await waitFor(() => player.evaluate(() => document.getElementById('group-picker-dialog').open), { label: 'group picker open' });
    await player.click(`#group-picker-list .picker-item[data-group-id="${groupId}"]`);
    await waitFor(async () => {
      const st = await stateOf(player);
      return st.playlists.find((p) => p.id === targetPl.id)?.groupId === groupId;
    }, { label: 'playlist assigned to group' });
    assert.equal((await stateOf(player)).activePlaylistId, activeId, 'grouping must not switch playlists');
    await waitFor(
      () => player.evaluate(({ gid, pid }) => Boolean(document.querySelector(`.side-group[data-group-id="${gid}"] .side-item[data-id="${pid}"]`)), { gid: groupId, pid: targetPl.id }),
      { label: 'grouped playlist rendered under group' }
    );
    await player.screenshot({ path: 'tests/out-e2e-groups.png' });

    await player.evaluate((gid) => document.querySelector(`.side-group[data-group-id="${gid}"] .side-group-toggle`).click(), groupId);
    await waitFor(
      () => player.evaluate((gid) => {
        const group = document.querySelector(`.side-group[data-group-id="${gid}"]`);
        const items = group?.querySelector('.side-group-items');
        return group?.classList.contains('collapsed') && items && getComputedStyle(items).display === 'none';
      }, groupId),
      { label: 'group collapsed' }
    );
    await player.evaluate((gid) => document.querySelector(`.side-group[data-group-id="${gid}"] .side-group-toggle`).click(), groupId);
    await waitFor(
      () => player.evaluate((gid) => {
        const group = document.querySelector(`.side-group[data-group-id="${gid}"]`);
        const items = group?.querySelector('.side-group-items');
        return group && !group.classList.contains('collapsed') && items && getComputedStyle(items).display !== 'none';
      }, groupId),
      { label: 'group expanded' }
    );

    await player.evaluate((gid) => {
      const el = document.querySelector(`.side-group-head[data-group-id="${gid}"]`);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    }, groupId);
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'group menu open' });
    const groupMenu = await player.evaluate(() => [...document.querySelectorAll('#context-menu .ctx-item')].map((b) => b.textContent.trim()));
    assert.deepEqual(groupMenu, ['Rename group', 'Delete group']);
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Rename group').click();
    });
    await waitFor(() => player.evaluate(() => document.getElementById('app-dialog').open), { label: 'rename group dialog' });
    await player.evaluate(() => { document.getElementById('dialog-input').value = ''; });
    await player.type('#dialog-input', 'Fitness');
    await player.click('#dialog-ok');
    await waitFor(async () => (await stateOf(player)).playlistGroups.some((g) => g.id === groupId && g.name === 'Fitness'), { label: 'group renamed' });

    await player.evaluate((gid) => {
      const el = document.querySelector(`.side-group-head[data-group-id="${gid}"]`);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10, button: 2 }));
    }, groupId);
    await waitFor(() => player.evaluate(() => !document.getElementById('context-menu').hidden), { label: 'group menu for delete' });
    await player.evaluate(() => {
      [...document.querySelectorAll('#context-menu .ctx-item')].find((b) => b.textContent.trim() === 'Delete group').click();
    });
    await waitFor(() => player.evaluate(() => document.getElementById('app-dialog').open), { label: 'delete group confirm' });
    await player.click('#dialog-ok');
    await waitFor(async () => {
      const st = await stateOf(player);
      return !st.playlistGroups.some((g) => g.id === groupId) && st.playlists.find((p) => p.id === targetPl.id)?.groupId == null;
    }, { label: 'group deleted and playlist kept' });
    assert.ok((await stateOf(player)).playlists.some((p) => p.id === targetPl.id), 'deleting a group keeps its playlists');
    await waitFor(() => player.evaluate((gid) => !document.querySelector(`.side-group[data-group-id="${gid}"]`), groupId), { label: 'group header removed' });
  });

  // ---- Veena Recap: history tracking, recap deck, period switch, copy, reset ----
  let recapPage = null;
  let recapErrors = [];
  let recapStats = null;
  await step('recap: player records history and the recap deck shows real stats', async () => {
    // The current SoundCloud play should flush a progress update with real listened time.
    const listened = await waitFor(async () => {
      const st = await stateOf(player);
      const rec = (st.history || []).find((r) => r.title === 'Flickermood');
      return rec && rec.listenedSeconds > 0 ? rec : null;
    }, { label: 'history session for Flickermood', timeout: 15000 });
    assert.equal(listened.source, 'soundcloud');
    assert.equal(listened.artist, 'Forss');
    assert.ok(listened.hour >= 0 && listened.hour < 24);
    assert.match(listened.localDate, /^\d{4}-\d{2}-\d{2}$/);

    recapStats = await player.evaluate(async () => {
      const res = await chrome.runtime.sendMessage({ type: 'core:call', op: 'stats:recap', data: { period: 'year' } });
      if (res?.error) throw new Error(res.error);
      return res;
    });
    assert.equal(recapStats.hasPlays, true);
    assert.ok(recapStats.totals.plays >= 5, `expected at least 5 plays, got ${recapStats.totals.plays}`);
    assert.ok(recapStats.totals.seconds > 0);
    const titles = recapStats.topTracks.map((t) => t.title);
    assert.ok(titles.includes('Flickermood'), `top tracks should include Flickermood: ${titles}`);
    assert.ok(titles.includes('Never Gonna Give You Up'), `top tracks should include the YouTube video: ${titles}`);
    const sourceKeys = recapStats.sources.map((s) => s.key);
    assert.ok(sourceKeys.includes('soundcloud') && sourceKeys.includes('youtube'), `sources: ${sourceKeys}`);
    assert.ok(recapStats.topArtists.some((a) => a.name === 'Forss'), 'top artists should include Forss');
    assert.equal(recapStats.hourly.length, 24);
    assert.ok(recapStats.topTracks.length >= 3 && recapStats.topTracks.length <= 5, `top tracks: ${recapStats.topTracks.length}`);

    // Open Veena Recap from the player sidebar CTA.
    await player.bringToFront();
    await player.click('#btn-recap');
    recapPage = await waitFor(async () => {
      const p = (await browser.pages()).find((x) => x.url().endsWith('/recap.html'));
      if (!p) return null;
      const ready = await p.evaluate(() => Boolean(document.querySelector('#story-stage .slide'))).catch(() => false);
      return ready ? p : null;
    }, { label: 'recap page opened from the player', timeout: 10000 });
    await recapPage.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    recapPage.on('pageerror', (e) => recapErrors.push(e.message));

    const shell = await waitFor(
      () =>
        recapPage.evaluate(() => {
          const slide = document.querySelector('#story-stage .slide');
          if (!slide) return null;
          return {
            id: slide.dataset.slide,
            segs: document.querySelectorAll('#story-progress .seg').length,
            counter: document.getElementById('story-counter').textContent,
            title: document.querySelector('.cover-title')?.textContent || '',
            badge: document.querySelector('.cover-badge')?.textContent || '',
            font: getComputedStyle(document.querySelector('.cover-title')).fontFamily,
            switchLabel: document.querySelector('#period-switch [data-period="year"]')?.textContent,
          };
        }),
      { label: 'recap cover rendered' }
    );
    assert.equal(shell.id, 'cover');
    assert.equal(shell.segs, 8);
    assert.equal(shell.counter, '01 / 08');
    assert.match(shell.title, /Veena\s*Recap/);
    assert.match(shell.badge, /Veena Recap/);
    assert.ok(shell.font.startsWith('Geist'), `Recap should use Geist, got ${shell.font}`);
    assert.equal(shell.switchLabel, String(recapStats.year));
    await sleep(1300);
    await recapPage.screenshot({ path: 'tests/out-e2e-recap.png' });

    // Walk through every slide with the next arrow.
    const seen = [];
    for (let i = 0; i < 8; i += 1) {
      seen.push(await recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide));
      if (i < 7) {
        await recapPage.evaluate(() => document.getElementById('nav-next').click());
        await waitFor(
          () => recapPage.evaluate((n) => document.getElementById('story-counter').textContent === `${String(n).padStart(2, '0')} / 08`, i + 2), { label: `slide ${i + 2}` }
        );
      }
    }
    assert.deepEqual(seen, ['cover', 'minutes', 'tracks', 'artists', 'sources', 'playlist', 'clock', 'recap']);
    const recap = await recapPage.evaluate(() => ({
      topTitle: document.querySelector('.recap-title')?.textContent || '',
      actions: [...document.querySelectorAll('.recap-actions [data-action]')].map((b) => b.dataset.action),
      counter: document.getElementById('story-counter').textContent,
      nextDisabled: document.getElementById('nav-next').disabled,
    }));
    assert.equal(recap.topTitle, recapStats.topTracks[0].title);
    assert.deepEqual(recap.actions, ['player', 'copy', 'replay']);
    assert.equal(recap.counter, '08 / 08');
    assert.equal(recap.nextDisabled, true);

    // Progress segments jump between slides; the track slide matches the core stats.
    await recapPage.evaluate(() => document.querySelectorAll('#story-progress .seg')[2].click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'tracks'), { label: 'tracks slide' });
    await waitFor(() => recapPage.evaluate(() => Number.parseFloat(document.querySelector('.t-bar > span')?.style.width || '0') > 0), { label: 'track bar width set' });
    const tracks = await recapPage.evaluate(() => ({
      rows: [...document.querySelectorAll('.t-row')].map((r) => ({
        title: r.querySelector('.t-title')?.textContent || '',
        plays: r.querySelector('.t-plays')?.textContent || '',
        top: r.classList.contains('top'),
      })),
      font: getComputedStyle(document.querySelector('.t-title')).fontFamily,
    }));
    assert.deepEqual(tracks.rows.map((r) => r.title), recapStats.topTracks.map((t) => t.title));
    assert.equal(tracks.rows[0].top, true);
    assert.match(tracks.rows[0].plays, new RegExp(`^${recapStats.topTracks[0].plays} play`));
    assert.ok(tracks.font.startsWith('Geist'));

    // Artists slide.
    await recapPage.evaluate(() => document.querySelectorAll('#story-progress .seg')[3].click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'artists'), { label: 'artists slide' });
    const artists = await waitFor(
      () =>
        recapPage.evaluate(() => {
          const rows = [...document.querySelectorAll('.a-row .a-name')].map((e) => e.textContent);
          const bars = [...document.querySelectorAll('.a-bar > span')].map((e) => Number.parseFloat(e.style.width || '0'));
          if (!rows.length || bars.length < rows.length || !bars.every((w) => w > 0)) return null;
          return { hero: document.querySelector('.artist-hero-name')?.textContent || '', rows, bars };
        }),
      { label: 'artist bars animated in' }
    );
    assert.equal(artists.hero, recapStats.topArtists[0].name);
    assert.deepEqual(artists.rows, recapStats.topArtists.slice(1).map((a) => a.name));

    // Sources donut slide.
    await recapPage.evaluate(() => document.querySelectorAll('#story-progress .seg')[4].click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'sources'), { label: 'sources slide' });
    const sources = await recapPage.evaluate(() => ({
      donut: document.querySelector('.donut')?.style.background || '',
      labels: [...document.querySelectorAll('.src-row .src-name')].map((e) => e.textContent),
      pcts: [...document.querySelectorAll('.src-row .src-pct')].map((e) => e.textContent),
    }));
    assert.match(sources.donut, /conic-gradient\(/);
    assert.deepEqual(sources.labels, recapStats.sources.slice(0, 5).map((s) => s.label));
    assert.ok(sources.pcts.every((p) => /^(<1|\d+)%$/.test(p)), `source percentages: ${sources.pcts}`);

    // Playlist slide.
    await recapPage.evaluate(() => document.querySelectorAll('#story-progress .seg')[5].click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'playlist'), { label: 'playlist slide' });
    const playlist = await recapPage.evaluate(() => ({
      name: document.querySelector('.playlist-name')?.textContent || '',
      mosaic: document.querySelectorAll('.mosaic .cover-art').length,
      stats: [...document.querySelectorAll('.playlist-stat span')].map((e) => e.textContent),
    }));
    assert.equal(playlist.name, recapStats.topPlaylists[0].name);
    assert.equal(playlist.mosaic, 4);
    assert.deepEqual(playlist.stats, ['plays', 'listened', 'tracks']);

    // Listening clock slide.
    await recapPage.evaluate(() => document.querySelectorAll('#story-progress .seg')[6].click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'clock'), { label: 'clock slide' });
    await waitFor(() => recapPage.evaluate(() => document.querySelectorAll('.hour-bar').length === 24 && Number.parseFloat(document.querySelector('.hour-col.peak .hour-bar')?.style.height || '0') > 3), { label: 'hour bars animated' });
    const clock = await recapPage.evaluate(() => ({
      title: document.querySelector('.slide-title')?.textContent || '',
      peakCols: document.querySelectorAll('.hour-col.peak').length,
      facts: [...document.querySelectorAll('.clock-facts .fact b')].map((e) => e.textContent),
    }));
    assert.ok(clock.title.includes(recapStats.persona.title), `persona title: ${clock.title}`);
    assert.equal(clock.peakCols, 1);
    assert.equal(clock.facts[0], recapStats.peakHourLabel);

    // Minutes slide count-up and keyboard navigation.
    await recapPage.keyboard.press('ArrowLeft');
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'playlist'), { label: 'ArrowLeft goes to playlist' });
    await recapPage.keyboard.press('Home');
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'cover'), { label: 'Home goes to cover' });
    await recapPage.keyboard.press('ArrowRight');
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'minutes'), { label: 'ArrowRight goes to minutes' });
    const big = await waitFor(() => recapPage.evaluate(() => {
      const el = document.querySelector('.big-number');
      const target = Number(el?.dataset.count || 0);
      const shown = Number((el?.textContent || '').replace(/,/g, ''));
      return target > 0 && shown > 0 ? { target, shown, unit: document.querySelector('.big-unit')?.textContent || '' } : null;
    }), { label: 'minutes count-up started' });
    assert.ok(big.target > 0);
    assert.ok(['seconds', 'minutes'].includes(big.unit));

    // Period switch re-renders the deck and resets to the cover.
    await recapPage.evaluate(() => document.querySelector('#period-switch [data-period="month"]').click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('.cover-badge')?.textContent.includes('Last 30 days') && document.querySelector('#story-stage .slide')?.dataset.slide === 'cover'), { label: 'month period' });
    await recapPage.evaluate(() => document.querySelector('#period-switch [data-period="all"]').click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('.cover-badge')?.textContent.includes('All time') && document.querySelector('#story-stage .slide')?.dataset.slide === 'cover'), { label: 'all-time period' });
    await recapPage.evaluate(() => document.querySelector('#period-switch [data-period="year"]').click());
    await waitFor(() => recapPage.evaluate((year) => document.querySelector('.cover-badge')?.textContent.includes(String(year)) && document.querySelector('#period-switch .period-btn.active')?.dataset.period === 'year', recapStats.year), { label: 'year period restored' });

    // Copy recap from the last slide.
    await recapPage.evaluate(() => document.querySelector('#story-progress .seg:last-child').click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'recap'), { label: 'recap slide again' });
    await sleep(500);
    await recapPage.click('[data-action="copy"]');
    const toast = await waitFor(() => recapPage.evaluate(() => {
      const t = document.getElementById('toast');
      return t && !t.hidden ? t.textContent : '';
    }), { label: 'copy toast' });
    assert.match(toast, /copied to clipboard/i);
  });

  await step('recap: reset history asks first, then clears stats and shows the empty state', async () => {
    assert.ok(recapPage, 'needs the recap page from the previous step');
    // Pause playback so no new history lands while we reset.
    if ((await stateOf(player)).queue.isPlaying) {
      await player.evaluate(() => document.getElementById('btn-toggle').click());
      await waitFor(async () => !(await stateOf(player)).queue.isPlaying, { label: 'player paused before reset' });
    }
    await recapPage.bringToFront();
    const before = (await stateOf(player)).history.length;
    assert.ok(before > 0, 'history should have records before reset');

    await recapPage.click('#btn-reset');
    await waitFor(() => recapPage.evaluate(() => document.getElementById('reset-dialog').open), { label: 'reset dialog open' });
    await recapPage.evaluate(() => document.querySelector('#reset-dialog button[value="cancel"]').click());
    await waitFor(() => recapPage.evaluate(() => !document.getElementById('reset-dialog').open), { label: 'reset dialog cancelled' });
    assert.equal((await stateOf(player)).history.length, before, 'Cancel must keep history');

    await recapPage.click('#btn-reset');
    await waitFor(() => recapPage.evaluate(() => document.getElementById('reset-dialog').open), { label: 'reset dialog reopened' });
    await recapPage.evaluate(() => document.querySelector('#reset-dialog button[value="confirm"]').click());
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'library'), { label: 'empty state after reset', timeout: 8000 });
    const after = await recapPage.evaluate(async () => {
      const snap = await chrome.runtime.sendMessage({ type: 'core:call', op: 'snapshot', data: {} });
      const st = await chrome.runtime.sendMessage({ type: 'core:call', op: 'stats:recap', data: { period: 'year' } });
      return {
        history: snap.state.history.length,
        hasPlays: st.hasPlays,
        playlists: snap.state.playlists.length,
        segs: document.querySelectorAll('#story-progress .seg').length,
        title: document.querySelector('.slide-title')?.textContent || '',
        sub: document.querySelector('.slide-sub')?.textContent || '',
        stats: [...document.querySelectorAll('.lib-stat b')].map((e) => e.textContent),
      };
    });
    assert.equal(after.history, 0);
    assert.equal(after.hasPlays, false);
    assert.equal(after.segs, 2);
    assert.match(after.title, /Recap is/i);
    assert.match(after.sub, /No plays/i);
    assert.ok(after.playlists > 0, 'playlists must survive a history reset');
    assert.ok(Number(after.stats[0].replace(/,/g, '')) > 0, 'library track count stays after reset');

    await recapPage.click('#nav-next');
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'how'), { label: 'how-it-works slide' });
    await recapPage.click('#nav-prev');
    await waitFor(() => recapPage.evaluate(() => document.querySelector('#story-stage .slide')?.dataset.slide === 'library'), { label: 'back to the empty state slide' });
    await sleep(300);
    await recapPage.screenshot({ path: 'tests/out-e2e-recap-empty.png' });
    assert.deepEqual(recapErrors, [], 'no uncaught errors on the recap page');
  });
} catch (err) {
  results.push({ name: 'fatal', ok: false, err: err.message });
  console.log('FATAL', err.stack || err.message);
} finally {
  try {
    await browser.close();
  } catch {
    // ignore
  }
  server.close();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) {
  for (const f of failed) console.log(` - ${f.name}: ${f.err}`);
  process.exitCode = 1;
}
