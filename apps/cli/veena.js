#!/usr/bin/env node
// Veena CLI: controls a running Veena server (same library, queue and search).
// Usage: veena [--server URL] [--json] <command> [arguments]

const VERSION = '0.1.0';
const DEFAULT_SERVER = 'http://localhost:8787';
const SOURCES = ['youtube', 'spotify', 'soundcloud', 'deezer', 'ard', 'zdf'];

const HELP = `Veena CLI ${VERSION}

Usage:
  veena [options] <command> [arguments]

Options:
  --server <url>   Veena server URL (default: $VEENA_URL or ${DEFAULT_SERVER})
  --json           Print JSON output
  -h, --help       Show this help
  -v, --version    Show the version

Library:
  playlists [--group <group>]         List playlists
  show <playlist> [--limit <n>]       List tracks in a playlist
  create <name>                       Create a playlist
  remove <playlist> <track>           Remove a track from a playlist
  search <query> [--source <source>] [--limit <n>]
                                      Search YouTube Music, Spotify, SoundCloud, Deezer, ARD or ZDF
  add <playlist> <query> [--source <source>] [--index <n>]
                                      Add a search result to a playlist (default: first YouTube Music result)

Playback:
  play <playlist> [track]             Play a playlist, or start at a track (number, title or id)
  now                                 Show the current track and playback state
  queue [--limit <n>]                 Show the queue
  pause | resume | toggle             Control playback
  next | prev                         Skip to the next or previous track
  volume <0-100>                      Set the volume
  radio [--limit <n>]                 Start My radio

Aliases: ls = playlists, tracks = show, np = now, vol = volume

Each playlist or track argument accepts an id, a full name/title or a
case-insensitive part of the name/title.`;

class CliError extends Error {}

function parseArgs(argv) {
  const options = { json: false, server: process.env.VEENA_URL || DEFAULT_SERVER, source: null, limit: null, index: null, group: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '-v' || arg === '--version') {
      options.version = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--server' || arg === '--url' || arg === '--source' || arg === '--limit' || arg === '--index' || arg === '--group') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new CliError(`Option ${arg} needs a value.`);
      i += 1;
      const key = arg === '--url' ? 'server' : arg.slice(2);
      if (key === 'source') {
        if (!SOURCES.includes(value)) throw new CliError(`Unknown source “${value}”. Use one of: ${SOURCES.join(', ')}.`);
        options.source = value;
      } else if (key === 'limit' || key === 'index') {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) throw new CliError(`Option ${arg} needs a positive whole number.`);
        options[key] = n;
      } else {
        options[key] = value;
      }
    } else if (arg.startsWith('-') && arg.length > 1 && !/^-\d/.test(arg)) {
      throw new CliError(`Unknown option ${arg}.`);
    } else {
      positional.push(arg);
    }
  }
  options.server = String(options.server || DEFAULT_SERVER).replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(options.server)) throw new CliError(`Server URL must start with http:// or https://: ${options.server}`);
  return { options, positional };
}

async function requestJson(url, body) {
  let res;
  try {
    res = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'request timed out' : err?.cause?.code || err?.message || 'network error';
    throw new CliError(`Cannot reach the Veena server at ${new URL(url).origin} (${reason}). Check that it is running and that --server is correct.`);
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || (payload && typeof payload.error === 'string' && !payload.state)) {
    throw new CliError((payload && payload.error) || `The Veena server returned ${res.status}.`);
  }
  return payload;
}

function makeClient(server) {
  return {
    async core(op, data = {}) {
      const res = await requestJson(`${server}/api/core`, { op, data });
      if (res && typeof res.error === 'string' && !res.state) throw new CliError(res.error);
      return res;
    },
    async search(query, source) {
      const body = { query };
      if (source) body.source = source;
      return requestJson(`${server}/api/search`, body);
    },
  };
}

const colorEnabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code) => (text) => (colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : String(text));
const cyan = paint('36');
const dim = paint('2');
const bold = paint('1');
const yellow = paint('33');

function fmtTime(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function norm(value) {
  return String(value || '').trim().toLowerCase();
}

function findPlaylist(state, ref) {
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

function findItem(playlist, ref) {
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

function queueEntries(state) {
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

function currentEntry(state) {
  return queueEntries(state).find((e) => e.current) || null;
}

function itemLine(item) {
  if (!item) return { title: 'Unknown track', artist: '' };
  return { title: item.title || 'Untitled', artist: item.artist || item.source || '' };
}

function printNow(state) {
  const q = state?.queue || {};
  const cur = currentEntry(state);
  if (!cur || !cur.item) {
    process.stdout.write(`${dim('Nothing is playing.')}\n`);
    return;
  }
  const { title, artist } = itemLine(cur.item);
  const status = q.isPlaying ? cyan('Playing') : yellow('Paused');
  process.stdout.write(`${status} ${bold(title)}\n`);
  if (artist) process.stdout.write(`  ${artist}\n`);
  if (cur.playlistName) process.stdout.write(`  ${dim('Playlist:')} ${cur.playlistName}${cur.recommended ? dim(' (recommended)') : ''}\n`);
  const flags = [];
  if (q.shuffle) flags.push('shuffle on');
  if (q.repeat && q.repeat !== 'off') flags.push(`repeat ${q.repeat}`);
  if (q.radio) flags.push('radio');
  if (flags.length) process.stdout.write(`  ${dim(flags.join(' · '))}\n`);
}

async function cmdPlaylists(client, options) {
  const res = await client.core('snapshot');
  const state = res?.state;
  let playlists = state?.playlists || [];
  if (options.group) {
    const groups = state?.playlistGroups || [];
    const group = groups.find((g) => g.id === options.group || norm(g.name) === norm(options.group))
      || groups.find((g) => norm(g.name).includes(norm(options.group)));
    if (!group) throw new CliError(`Group “${options.group}” was not found.`);
    playlists = playlists.filter((p) => p.groupId === group.id);
  }
  if (options.json) {
    printJson(playlists.map((p) => ({ id: p.id, name: p.name, tracks: p.items?.length || 0, group: (state?.playlistGroups || []).find((g) => g.id === p.groupId)?.name || null })));
    return;
  }
  if (!playlists.length) {
    process.stdout.write(`${dim('No playlists yet. Create one with: veena create "My playlist"')}\n`);
    return;
  }
  const activeId = state?.activePlaylistId;
  const groups = state?.playlistGroups || [];
  for (const p of playlists) {
    const active = p.id === activeId ? cyan('*') : ' ';
    const count = p.items?.length || 0;
    const group = p.groupId ? groups.find((g) => g.id === p.groupId) : null;
    const groupText = group ? `  ${dim(`[${group.name}]`)}` : '';
    process.stdout.write(`${active} ${bold(p.name)} ${dim(`(${count} track${count === 1 ? '' : 's'})`)}${groupText}\n`);
  }
}

async function cmdShow(client, options, positional) {
  const ref = positional[1];
  if (!ref) throw new CliError('Usage: veena show <playlist> [--limit <n>]');
  const res = await client.core('snapshot');
  const state = res?.state;
  const pl = findPlaylist(state, ref);
  const items = pl.items || [];
  const limit = options.limit || items.length;
  if (options.json) {
    printJson(items.slice(0, limit));
    return;
  }
  process.stdout.write(`${bold(pl.name)} ${dim(`(${items.length} track${items.length === 1 ? '' : 's'})`)}\n`);
  if (!items.length) {
    process.stdout.write(`${dim('This playlist is empty. Add a track with: veena add "' + pl.name + '" "song name"')}\n`);
    return;
  }
  const cur = currentEntry(state);
  items.slice(0, limit).forEach((it, i) => {
    const { title, artist } = itemLine(it);
    const isCur = cur && cur.kind === 'base' && cur.playlistId === pl.id && cur.item?.id === it.id;
    const dur = it.duration ? ` ${dim(fmtTime(it.duration))}` : '';
    process.stdout.write(`${isCur ? cyan('▶') : ' '} ${String(i + 1).padStart(2)}. ${bold(title)}${artist ? ` — ${artist}` : ''}${dur}\n`);
  });
  if (limit < items.length) process.stdout.write(`${dim(`… and ${items.length - limit} more (use --limit ${items.length} to see all)`)}\n`);
}

async function cmdCreate(client, options, positional) {
  const name = positional.slice(1).join(' ').trim();
  if (!name) throw new CliError('Usage: veena create <name>');
  const res = await client.core('playlist:create', { name });
  const pl = (res?.state?.playlists || []).find((p) => p.id === res.playlistId) || (res?.state?.playlists || []).at(-1);
  if (options.json) {
    printJson({ id: pl?.id || res.playlistId || null, name });
    return;
  }
  process.stdout.write(`Created playlist ${bold(pl?.name || name)} ${dim(`(${pl?.id || ''})`)}\n`);
}

async function cmdRemove(client, options, positional) {
  const [plRef, trackRef] = [positional[1], positional[2]];
  if (!plRef || !trackRef) throw new CliError('Usage: veena remove <playlist> <track>');
  const snap = await client.core('snapshot');
  const pl = findPlaylist(snap?.state, plRef);
  const item = findItem(pl, trackRef);
  const res = await client.core('items:remove', { playlistId: pl.id, itemId: item.id });
  if (options.json) {
    printJson({ removed: true, playlist: pl.name, item: { id: item.id, title: item.title } });
    return;
  }
  process.stdout.write(`Removed ${bold(item.title)} from ${bold(pl.name)}\n`);
  void res;
}

function flattenSearch(res, limitPerSource) {
  const groups = Array.isArray(res?.results) ? res.results : [];
  const lines = [];
  for (const group of groups) {
    if (group.error) {
      lines.push({ source: group.source, error: group.error, items: [] });
      continue;
    }
    const items = (group.items || []).slice(0, limitPerSource);
    lines.push({ source: group.source, items });
  }
  return lines;
}

async function cmdSearch(client, options, positional) {
  const query = positional.slice(1).join(' ').trim();
  if (!query) throw new CliError('Usage: veena search <query> [--source <source>] [--limit <n>]');
  const res = await client.search(query, options.source);
  const groups = flattenSearch(res, options.limit || 8);
  if (options.json) {
    printJson(groups);
    return;
  }
  let any = false;
  for (const group of groups) {
    if (group.error) {
      process.stdout.write(`${yellow(group.source)}: ${group.error}\n`);
      continue;
    }
    if (!group.items.length) continue;
    any = true;
    process.stdout.write(`${cyan(group.source)}\n`);
    group.items.forEach((it, i) => {
      const { title, artist } = itemLine(it);
      const dur = it.duration ? ` ${dim(fmtTime(it.duration))}` : '';
      process.stdout.write(`  ${String(i + 1).padStart(2)}. ${bold(title)}${artist ? ` — ${artist}` : ''}${dur}\n`);
    });
  }
  if (!any) process.stdout.write(`${dim(`No results for “${query}”.`)}\n`);
}

async function cmdAdd(client, options, positional) {
  const plRef = positional[1];
  const query = positional.slice(2).join(' ').trim();
  if (!plRef || !query) throw new CliError('Usage: veena add <playlist> <query> [--source <source>] [--index <n>]');
  const snap = await client.core('snapshot');
  const pl = findPlaylist(snap?.state, plRef);
  const source = options.source || 'youtube';
  const res = await client.search(query, source);
  const group = (res?.results || []).find((g) => g.source === source);
  if (group?.error) throw new CliError(`${source} search failed: ${group.error}`);
  const items = group?.items || [];
  const pick = options.index || 1;
  if (!items.length) throw new CliError(`No ${source} results for “${query}”.`);
  if (pick > items.length) throw new CliError(`Only ${items.length} ${source} result${items.length === 1 ? '' : 's'} found; --index ${pick} is too high.`);
  const item = items[pick - 1];
  const added = await client.core('items:add', { playlistId: pl.id, items: [item] });
  if (options.json) {
    printJson({ playlist: pl.name, added: added.added || 0, skipped: added.skipped || 0, item: { title: item.title, artist: item.artist, source: item.source } });
    return;
  }
  if ((added.added || 0) > 0) {
    process.stdout.write(`Added ${bold(item.title)}${item.artist ? ` — ${item.artist}` : ''} to ${bold(pl.name)}\n`);
  } else {
    process.stdout.write(`${bold(item.title)} is already in ${bold(pl.name)}\n`);
  }
}

async function cmdPlay(client, options, positional) {
  const plRef = positional[1];
  if (!plRef) throw new CliError('Usage: veena play <playlist> [track]');
  const snap = await client.core('snapshot');
  const state = snap?.state;
  const pl = findPlaylist(state, plRef);
  const data = { playlistId: pl.id };
  if (positional[2]) {
    const item = findItem(pl, positional[2]);
    data.startItemId = item.id;
  }
  const res = await client.core('queue:set', data);
  if (options.json) {
    printJson({ state: res?.state, ended: Boolean(res?.ended) });
    return;
  }
  if (res?.ended) {
    process.stdout.write(`${bold(pl.name)} is empty. Add tracks first with: veena add "${pl.name}" "song name"\n`);
    return;
  }
  printNow(res?.state);
}

async function cmdNow(client, options) {
  const res = await client.core('snapshot');
  if (options.json) {
    printJson({ queue: res?.state?.queue || {}, current: currentEntry(res?.state)?.item || null });
    return;
  }
  printNow(res?.state);
}

async function cmdQueue(client, options) {
  const res = await client.core('snapshot');
  const state = res?.state;
  const entries = queueEntries(state);
  const limit = options.limit || entries.length;
  if (options.json) {
    printJson(entries.slice(0, limit));
    return;
  }
  if (!entries.length) {
    process.stdout.write(`${dim('The queue is empty. Start a playlist with: veena play <playlist>')}\n`);
    return;
  }
  process.stdout.write(`${bold('Queue')} ${dim(`(${entries.length} track${entries.length === 1 ? '' : 's'})`)}\n`);
  entries.slice(0, limit).forEach((entry, i) => {
    const { title, artist } = itemLine(entry.item);
    const marker = entry.current ? cyan('▶') : ' ';
    const rec = entry.recommended ? dim(' (recommended)') : '';
    const dur = entry.item?.duration ? ` ${dim(fmtTime(entry.item.duration))}` : '';
    process.stdout.write(`${marker} ${String(i + 1).padStart(2)}. ${bold(title)}${artist ? ` — ${artist}` : ''}${dur}${rec}\n`);
  });
  if (limit < entries.length) process.stdout.write(`${dim(`… and ${entries.length - limit} more`)}\n`);
}

async function simpleControl(client, options, op, data) {
  const res = await client.core(op, data);
  if (options.json) {
    printJson(res?.state || res);
    return;
  }
  if (res?.state) printNow(res.state);
}

async function cmdVolume(client, options, positional) {
  const raw = positional[1];
  if (raw === undefined) throw new CliError('Usage: veena volume <0-100>');
  const pct = Number(raw);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new CliError('Volume must be a number from 0 to 100.');
  const res = await client.core('settings:setVolume', { volume: Math.round(pct) / 100 });
  if (options.json) {
    printJson(res?.state?.settings || {});
    return;
  }
  process.stdout.write(`Volume set to ${Math.round((res?.state?.settings?.volume ?? pct / 100) * 100)}%\n`);
}

async function cmdRadio(client, options) {
  const limit = options.limit || 15;
  const res = await client.core('radio:start', { limit });
  if (options.json) {
    printJson(res?.state || res);
    return;
  }
  if (res?.error) throw new CliError(res.error);
  printNow(res?.state);
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`veena: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  const { options, positional } = parsed;
  if (options.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (options.help || positional.length === 0) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  let command = positional[0];
  const aliases = { ls: 'playlists', list: 'playlists', tracks: 'show', np: 'now', vol: 'volume' };
  command = aliases[command] || command;
  const client = makeClient(options.server);
  try {
    switch (command) {
      case 'playlists':
        await cmdPlaylists(client, options);
        break;
      case 'show':
        await cmdShow(client, options, positional);
        break;
      case 'create':
        await cmdCreate(client, options, positional);
        break;
      case 'remove':
        await cmdRemove(client, options, positional);
        break;
      case 'search':
        await cmdSearch(client, options, positional);
        break;
      case 'add':
        await cmdAdd(client, options, positional);
        break;
      case 'play':
        await cmdPlay(client, options, positional);
        break;
      case 'now':
        await cmdNow(client, options);
        break;
      case 'queue':
        await cmdQueue(client, options);
        break;
      case 'pause':
        await simpleControl(client, options, 'queue:setPlaying', { playing: false });
        break;
      case 'resume':
        await simpleControl(client, options, 'queue:setPlaying', { playing: true });
        break;
      case 'toggle': {
        const snap = await client.core('snapshot');
        const playing = Boolean(snap?.state?.queue?.isPlaying);
        await simpleControl(client, options, 'queue:setPlaying', { playing: !playing });
        break;
      }
      case 'next':
        await simpleControl(client, options, 'queue:next', { manual: true });
        break;
      case 'prev':
        await simpleControl(client, options, 'queue:prev', {});
        break;
      case 'volume':
        await cmdVolume(client, options, positional);
        break;
      case 'radio':
        await cmdRadio(client, options);
        break;
      default:
        throw new CliError(`Unknown command “${positional[0]}”. Run “veena --help” to see commands.`);
    }
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(`veena: ${err.message}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`veena: ${err?.message || 'unexpected error'}\n`);
      process.exitCode = 1;
    }
  }
}

main();
