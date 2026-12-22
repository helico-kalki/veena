// Integration tests for the compiled WebAssembly core (run after `npm run build:core`).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createCore } from '../extension/core_glue.js';

const wasm = fs.readFileSync(new URL('../extension/core.wasm', import.meta.url));
const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`../rust/core/tests/fixtures/${name}`, import.meta.url), 'utf8'));

test('wasm core: playlists, imports, queue and shuffle', async () => {
  const core = await createCore(wasm);
  let res = core.call('init', { seed: 987654321, now: 1 });
  assert.deepEqual(res.state.playlists, []);

  res = core.call('playlist:create', { name: 'Favorites', now: 10 });
  const favorites = res.playlistId;
  assert.equal(favorites, 'pl_1');

  // Add a YouTube video by URL only (classification happens in Rust).
  res = core.call('items:add', {
    playlistId: favorites,
    items: [{ title: 'Video One', url: 'https://www.youtube.com/watch?v=abc123', now: 20 }],
    now: 20,
  });
  assert.equal(res.added, 1);
  assert.equal(res.state.playlists[0].items[0].source, 'youtube');
  assert.equal(res.state.playlists[0].items[0].sourceId, 'abc123');

  // Import a full YouTube Music playlist into a new playlist.
  const ytm = fixture('ytmusic_playlist_initial.json');
  res = core.call('import:youtube', {
    raw: ytm,
    expectedListId: 'PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI',
    url: 'https://music.youtube.com/playlist?list=PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI',
    now: 30,
  });
  assert.equal(res.created, true);
  assert.equal(res.added, 100);
  const ytmPlaylist = res.playlistId;
  assert.equal(res.state.playlists.find((p) => p.id === ytmPlaylist).items.length, 100);

  // Import a SoundCloud set.
  const sc = fixture('soundcloud_set_api.json');
  res = core.call('import:soundcloud', { raw: sc, now: 40 });
  assert.equal(res.created, true);
  assert.equal(res.added, 5);

  // Play the YTM playlist, shuffle, repeat and advance.
  res = core.call('queue:set', { playlistId: ytmPlaylist, now: 50 });
  assert.equal(res.state.queue.itemIds.length, 100);
  assert.equal(res.state.queue.current, 0);
  const before = res.state.queue.itemIds[0];

  res = core.call('queue:toggleShuffle', { now: 60 });
  assert.equal(res.state.queue.shuffle, true);
  assert.equal(res.state.queue.itemIds[0], before);
  const shuffled = [...res.state.queue.itemIds];
  assert.equal(new Set(shuffled).size, 100);

  res = core.call('queue:cycleRepeat', { now: 70 });
  assert.equal(res.state.queue.repeat, 'all');
  res = core.call('queue:next', { manual: true, now: 80 });
  assert.equal(res.state.queue.current, 1);
  assert.equal(res.ended, false);

  // Search runs in Rust.
  res = core.call('search', { query: 'mariah carey' });
  assert.ok(res.items.length >= 1);
  assert.equal(res.items[0].item.sourceId, 'aAkMkVFwAoo');

  // URL classification op.
  res = core.call('url:classify', { url: 'https://soundcloud.com/lofi_chill/sets/lofi-chill' });
  assert.equal(res.kind, 'soundcloudSet');
  assert.equal(res.source, 'soundcloud');

  // Errors come back as thrown JS errors.
  assert.throws(() => core.call('playlist:delete', { id: 'missing' }), /not found/);
});

test('wasm core: re-init restores persisted state', async () => {
  const core = await createCore(wasm);
  core.call('init', { seed: 1, now: 1 });
  core.call('playlist:create', { name: 'Persisted', now: 2 });
  const items = [{ title: 'One', source: 'youtube', sourceId: 'a' }, { title: 'Two', source: 'youtube', sourceId: 'b' }];
  let snap = core.call('snapshot');
  core.call('items:add', { playlistId: snap.state.activePlaylistId, items, now: 3 });
  snap = core.call('snapshot');
  const saved = JSON.parse(JSON.stringify(snap.state));

  // Simulate a service worker restart with the persisted state.
  core.call('init', { state: saved, seed: 2, now: 4 });
  snap = core.call('snapshot');
  assert.equal(snap.state.playlists.length, 1);
  assert.equal(snap.state.playlists[0].name, 'Persisted');
  assert.equal(snap.state.playlists[0].items.length, 2);
  assert.equal(snap.state.settings.volume, 0.8);

  // New ids continue after the restored ones (no collisions).
  const res = core.call('playlist:create', { name: 'Next', now: 5 });
  assert.equal(res.playlistId, 'pl_4');
});

test('wasm core: hidden sidebars persist across reloads', async () => {
  const core = await createCore(wasm);
  core.call('init', { seed: 3, now: 1 });
  let res = core.call('settings:setLayout', { sidebarHidden: true, queueHidden: true });
  assert.equal(res.state.settings.sidebarHidden, true);
  assert.equal(res.state.settings.queueHidden, true);

  core.call('init', { state: JSON.parse(JSON.stringify(res.state)), seed: 4, now: 2 });
  res = core.call('snapshot');
  assert.equal(res.state.settings.sidebarHidden, true);
  assert.equal(res.state.settings.queueHidden, true);

  res = core.call('settings:setLayout', { sidebarHidden: false, queueHidden: false });
  assert.equal(res.state.settings.sidebarHidden, false);
  assert.equal(res.state.settings.queueHidden, false);
});
