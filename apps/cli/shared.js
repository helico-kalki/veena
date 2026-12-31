// Shared helpers for the Veena CLI and its interactive terminal app.
// Zero dependencies: uses the built-in fetch from Node.js 18+.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

export class CliError extends Error {}

export const DEFAULT_SERVER = 'http://localhost:8787';
export const SOURCES = ['youtube', 'spotify', 'soundcloud', 'deezer', 'ard', 'zdf'];

export function configPath() {
  if (process.env.VEENA_CONFIG) return path.resolve(process.env.VEENA_CONFIG);
  return path.join(os.homedir(), '.veena', 'config.json');
}

export function loadConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

export function saveConfig(config) {
  const file = configPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

// Accept a full URL or a host name such as localhost:8787.
export function normalizeServerUrl(value) {
  let raw = String(value || '').trim();
  if (!raw) throw new CliError('Enter a server URL, for example http://localhost:8787.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(`That is not a valid server URL: ${value}`);
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) {
    throw new CliError(`Server URL must start with http:// or https://: ${value}`);
  }
  url.hash = '';
  url.search = '';
  return url.href.replace(/\/+$/, '');
}

export function savedServerUrl() {
  const raw = loadConfig().serverUrl;
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    return normalizeServerUrl(raw);
  } catch {
    return '';
  }
}

export function saveServerUrl(url) {
  const config = loadConfig();
  config.serverUrl = url;
  saveConfig(config);
}

export function clearServerUrl() {
  const config = loadConfig();
  if (!Object.prototype.hasOwnProperty.call(config, 'serverUrl')) return false;
  delete config.serverUrl;
  saveConfig(config);
  return true;
}

export function serverToken(server) {
  const tokens = loadConfig().tokens;
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return '';
  const token = tokens[server];
  return typeof token === 'string' ? token : '';
}

export function saveServerToken(server, token) {
  const config = loadConfig();
  if (!config.tokens || typeof config.tokens !== 'object' || Array.isArray(config.tokens)) config.tokens = {};
  if (token) config.tokens[server] = token;
  else delete config.tokens[server];
  saveConfig(config);
}

function authHeaders(server) {
  const token = serverToken(server);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function loginServer(server, username, password) {
  const res = await requestJson(`${server}/api/auth/login`, { username, password });
  if (res?.token) saveServerToken(server, res.token);
  return res;
}

export async function logoutServer(server) {
  try {
    await requestJson(`${server}/api/auth/logout`, {}, { headers: authHeaders(server) });
  } catch {
    // Removing the local session is enough.
  }
  saveServerToken(server, '');
  return { ok: true };
}

export async function requestJson(url, body, options = {}) {
  const method = options.method || (body === undefined ? 'GET' : 'POST');
  const headers = { ...(options.headers || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'request timed out' : err?.cause?.code || err?.message || 'network error';
    throw new CliError(`Cannot reach the Veena server at ${new URL(url).origin} (${reason}). Check that it is running and that --server is correct. Run “veena” without a command to use the local library.`);
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || (payload && typeof payload.error === 'string' && !payload.state)) {
    const err = new CliError((payload && payload.error) || `The Veena server returned ${res.status}.`);
    err.status = res.status;
    if (payload?.code) err.code = payload.code;
    throw err;
  }
  return payload;
}

export function makeClient(server) {
  return {
    server,
    async core(op, data = {}) {
      const res = await requestJson(`${server}/api/core`, { op, data }, { headers: authHeaders(server) });
      if (res && typeof res.error === 'string' && !res.state) throw new CliError(res.error);
      return res;
    },
    async search(query, source) {
      const body = { query };
      if (source) body.source = source;
      return requestJson(`${server}/api/search`, body, { headers: authHeaders(server) });
    },
    async playback() {
      const res = await requestJson(`${server}/api/playback`, undefined, { headers: authHeaders(server) });
      return res?.playback || null;
    },
  };
}

// True when the address answers like a Veena server.
export async function healthCheck(server, timeoutMs = 1500) {
  try {
    const res = await fetch(`${server}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const payload = await res.json();
    return Boolean(payload?.ok && payload?.app === 'veena');
  } catch {
    return false;
  }
}

export function fmtTime(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function norm(value) {
  return String(value || '').trim().toLowerCase();
}

export function findPlaylist(state, ref) {
  const playlists = state?.playlists || [];
  const exact = playlists.find((p) => p.id === ref);
  if (exact) return exact;
  const n = norm(ref);
  const byName = playlists.find((p) => norm(p.name) === n);
  if (byName) return byName;
  const partial = playlists.filter((p) => norm(p.name).includes(n));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new CliError(`“${ref}” matches more than one playlist: ${partial.map((p) => p.name).join(', ')}. Use the full name or id.`);
  }
  throw new CliError(`Playlist “${ref}” was not found. Run “veena playlists” to see your playlists.`);
}

export function findItem(playlist, ref) {
  const items = playlist?.items || [];
  const asNumber = Number(ref);
  if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= items.length) return items[asNumber - 1];
  const byId = items.find((it) => it.id === ref);
  if (byId) return byId;
  const n = norm(ref);
  const exact = items.find((it) => norm(it.title) === n);
  if (exact) return exact;
  const partial = items.filter((it) => norm(it.title).includes(n) || norm(it.artist).includes(n));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new CliError(`“${ref}” matches more than one track: ${partial.map((it) => it.title).slice(0, 6).join(', ')}. Use the track number or id.`);
  }
  throw new CliError(`Track “${ref}” was not found in “${playlist.name}”.`);
}

export function queueEntries(state) {
  const q = state?.queue || {};
  const basePl = (state?.playlists || []).find((p) => p.id === q.playlistId) || null;
  const baseIds = q.itemIds || [];
  const extra = q.extra || [];
  const entries = [];
  baseIds.forEach((id, index) => {
    const item = basePl?.items?.find((it) => it.id === id) || null;
    entries.push({
      kind: 'base',
      index,
      item,
      playlistId: basePl?.id || null,
      playlistName: basePl?.name || '',
      current: q.currentExtra == null && q.current === index,
    });
  });
  extra.forEach((e, index) => {
    const pl = (state?.playlists || []).find((p) => p.id === e.playlistId) || null;
    const item = e.item || pl?.items?.find((it) => it.id === e.itemId) || null;
    entries.push({
      kind: 'extra',
      extraIndex: index,
      item,
      playlistId: e.playlistId || null,
      playlistName: pl?.name || '',
      current: q.currentExtra === index,
      recommended: Boolean(e.recommended),
    });
  });
  return entries;
}

export function currentEntry(state) {
  return queueEntries(state).find((e) => e.current) || null;
}

export function itemLine(item) {
  if (!item) return { title: 'Unknown track', artist: '' };
  return { title: item.title || 'Untitled', artist: item.artist || item.source || '' };
}

// ---------------------------------------------------------------------------
// Playlist groups and local library search
// ---------------------------------------------------------------------------

export function findGroup(state, ref) {
  const groups = state?.playlistGroups || [];
  const exact = groups.find((g) => g.id === ref);
  if (exact) return exact;
  const n = norm(ref);
  const byName = groups.find((g) => norm(g.name) === n);
  if (byName) return byName;
  const partial = groups.filter((g) => norm(g.name).includes(n));
  const withPath = partial.filter((g) => norm(groupPathLabel(state, g.id)).includes(n));
  const candidates = withPath.length ? withPath : partial;
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    throw new CliError(`“${ref}” matches more than one group: ${candidates.map((g) => groupPathLabel(state, g.id)).join(', ')}. Use the full name or id.`);
  }
  throw new CliError(`Group “${ref}” was not found. Run “veena groups” to see your groups.`);
}

export function groupPath(state, groupId) {
  const groups = state?.playlistGroups || [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const names = [];
  const seen = new Set();
  let cur = groupId;
  while (cur && byId.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    const g = byId.get(cur);
    names.unshift(g.name || 'Group');
    cur = g.parentId && g.parentId !== g.id ? g.parentId : null;
  }
  return names;
}

export function groupPathLabel(state, groupId) {
  return groupPath(state, groupId).join(' / ');
}

export function descendantGroupIds(state, rootId) {
  const groups = state?.playlistGroups || [];
  const ids = new Set([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const g of groups) {
      if (g.parentId && ids.has(g.parentId) && !ids.has(g.id)) {
        ids.add(g.id);
        added = true;
      }
    }
  }
  return ids;
}

// Groups in display order: top-level groups first, then each group's subgroups.
export function groupTree(state) {
  const groups = state?.playlistGroups || [];
  const valid = new Set(groups.map((g) => g.id));
  const children = new Map();
  for (const g of groups) {
    const parent = g.parentId && g.parentId !== g.id && valid.has(g.parentId) ? g.parentId : '';
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(g);
  }
  const out = [];
  const seen = new Set();
  const walk = (parentId, depth) => {
    for (const g of children.get(parentId) || []) {
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      out.push({ group: g, depth });
      walk(g.id, depth + 1);
    }
  };
  walk('', 0);
  for (const g of groups) {
    if (!seen.has(g.id)) out.push({ group: g, depth: 0 });
  }
  return out;
}

// Search songs in the local library. With `group`, only playlists in that
// group and its subgroups match. With `groupOnly`, only grouped playlists match.
export function searchLibrary(state, query, opts = {}) {
  const tokens = norm(query).split(/\s+/).filter(Boolean);
  let allowedGroups = null;
  if (opts.group) {
    const root = findGroup(state, opts.group);
    allowedGroups = descendantGroupIds(state, root.id);
  }
  const hits = [];
  for (const pl of state?.playlists || []) {
    if (opts.groupOnly && !pl.groupId) continue;
    if (allowedGroups && (!pl.groupId || !allowedGroups.has(pl.groupId))) continue;
    const pathLabel = pl.groupId ? groupPathLabel(state, pl.groupId) : '';
    const plName = norm(pl.name);
    for (const item of pl.items || []) {
      const title = norm(item.title);
      const artist = norm(item.artist);
      const album = norm(item.album);
      const hay = `${title} ${artist} ${album} ${plName} ${norm(pathLabel)}`;
      if (tokens.length && !tokens.every((t) => hay.includes(t))) continue;
      let score = 0;
      for (const t of tokens) {
        if (title.startsWith(t)) score += 5;
        else if (title.includes(t)) score += 4;
        if (artist.includes(t)) score += 2;
        if (plName.includes(t)) score += 2;
        if (norm(pathLabel).includes(t)) score += 1;
      }
      hits.push({
        score,
        playlistId: pl.id,
        playlistName: pl.name,
        groupId: pl.groupId || null,
        groupPath: pathLabel,
        item,
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title));
  return hits;
}

// Give the current song's position and length when a player page reported it.
export function playbackTime(playback, state) {
  const cur = currentEntry(state);
  if (!cur?.item) return null;
  const same = Boolean(playback && playback.itemId && playback.itemId === cur.item.id);
  const duration = Math.max(0, Number(same ? playback.duration : 0) || Number(cur.item.duration) || 0);
  const position = Math.max(0, Number(same ? playback.position : 0) || 0);
  return { position, duration, live: same };
}

// ---------------------------------------------------------------------------
// Import files (JSON exports and local audio/video files)
// ---------------------------------------------------------------------------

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

// Accept the same inputs as the player Import button: full exports, raw state,
// one playlist/song export, arrays of playlists/songs and plain objects.
export function parseImportPayload(parsed) {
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

const MEDIA_FILES = {
  mp3: ['audio', 'audio/mpeg'], wav: ['audio', 'audio/wav'], opus: ['audio', 'audio/ogg'],
  ogg: ['audio', 'audio/ogg'], oga: ['audio', 'audio/ogg'], flac: ['audio', 'audio/flac'],
  m4a: ['audio', 'audio/mp4'], aac: ['audio', 'audio/aac'], weba: ['audio', 'audio/webm'],
  mp4: ['video', 'video/mp4'], webm: ['video', 'video/webm'], m4v: ['video', 'video/mp4'],
  mov: ['video', 'video/quicktime'],
};

export function mediaFileInfo(filePath) {
  const match = String(filePath || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = match ? match[1] : '';
  const info = MEDIA_FILES[ext];
  return { ext, kind: info ? info[0] : '', mime: info ? info[1] : 'application/octet-stream' };
}

export function cleanFilePath(value) {
  let raw = String(value || '').trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(raw)) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      // Keep the original text; the file will not be found below.
    }
  }
  return raw;
}

export async function uploadMediaFile(server, filePath) {
  const info = mediaFileInfo(filePath);
  if (!info.kind) {
    throw new CliError('Unsupported file type. Use MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM or MP4.');
  }
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    throw new CliError(`File “${filePath}” was not found.`);
  }
  if (!stat.isFile()) throw new CliError(`“${filePath}” is not a file.`);
  const url = `${server}/api/media?name=${encodeURIComponent(path.basename(filePath))}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { ...authHeaders(server), 'Content-Type': info.mime, 'Content-Length': String(stat.size) },
      body: Readable.toWeb(fs.createReadStream(filePath)),
      duplex: 'half',
      signal: AbortSignal.timeout(30 * 60 * 1000),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'request timed out' : err?.cause?.code || err?.message || 'network error';
    throw new CliError(`Cannot upload “${path.basename(filePath)}” to ${server} (${reason}).`);
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.url) {
    throw new CliError(payload?.error || `The upload failed (${res.status}).`);
  }
  return payload;
}

export async function importFile(client, filePath, opts = {}) {
  const clean = cleanFilePath(filePath);
  if (!clean) throw new CliError('Give a file path to import.');
  const abs = path.resolve(clean);
  let stat;
  try {
    stat = await fs.promises.stat(abs);
  } catch {
    throw new CliError(`File “${filePath}” was not found.`);
  }
  if (!stat.isFile()) throw new CliError(`“${filePath}” is not a file.`);
  const ext = path.extname(abs).slice(1).toLowerCase();
  if (ext === 'json') {
    let parsed;
    try {
      parsed = JSON.parse(await fs.promises.readFile(abs, 'utf8'));
    } catch {
      throw new CliError(`“${path.basename(abs)}” is not valid JSON.`);
    }
    const imported = parseImportPayload(parsed);
    if (!imported) throw new CliError(`“${path.basename(abs)}” is not a Veena export of playlists or songs.`);
    const mode = opts.mode === 'replace' ? 'replace' : 'merge';
    const res = await client.core('data:import', { state: imported, mode, now: Date.now() });
    return {
      type: 'json',
      file: path.basename(abs),
      mode,
      playlists: res?.playlists || 0,
      tracks: res?.tracks || 0,
      addedPlaylists: res?.addedPlaylists || 0,
      mergedPlaylists: res?.mergedPlaylists || 0,
      addedTracks: res?.addedTracks || 0,
      skippedTracks: res?.skippedTracks || 0,
    };
  }
  const info = mediaFileInfo(abs);
  if (!info.kind) {
    throw new CliError('This file type cannot be imported. Drop a Veena JSON export or an MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM or MP4 file.');
  }
  const uploaded = await uploadMediaFile(client.server, abs);
  const snap = await client.core('snapshot');
  const state = snap?.state;
  let playlist = null;
  if (opts.playlistRef) {
    playlist = findPlaylist(state, opts.playlistRef);
  } else if (opts.playlistId) {
    playlist = (state?.playlists || []).find((p) => p.id === opts.playlistId) || null;
    if (!playlist) throw new CliError('The selected playlist was not found.');
  } else {
    playlist = (state?.playlists || []).find((p) => p.id === state?.activePlaylistId) || (state?.playlists || [])[0] || null;
  }
  if (!playlist) {
    const created = await client.core('playlist:create', { name: 'Favorites' });
    playlist = (created?.state?.playlists || []).find((p) => p.id === created.playlistId) || (created?.state?.playlists || [])[0] || null;
  }
  if (!playlist) throw new CliError('Could not find or create a playlist for the file.');
  const title = path.basename(abs).replace(/\.[^.]+$/, '').trim() || path.basename(abs);
  const kind = uploaded.kind || info.kind;
  const item = {
    title,
    artist: 'Local file',
    source: 'direct',
    sourceId: uploaded.url,
    url: uploaded.url,
    playUrl: uploaded.url,
    kind,
  };
  const added = await client.core('items:add', { playlistId: playlist.id, items: [item] });
  return {
    type: 'media',
    file: path.basename(abs),
    title,
    kind,
    playlist: playlist.name,
    playlistId: playlist.id,
    added: added?.added || 0,
    skipped: added?.skipped || 0,
    url: uploaded.url,
  };
}

// Search results that can play in the Veena player (same rule as the browser player).
export function isPlayable(item) {
  if (!item) return false;
  if (item.source === 'youtube' || item.source === 'soundcloud' || item.source === 'spotify') return true;
  if (item.source === 'deezer') return Boolean(item.playUrl);
  if (item.source === 'ard' || item.source === 'zdf') return Boolean(item.playUrl);
  if (item.source === 'direct') return Boolean(item.playUrl || item.url);
  return false;
}
