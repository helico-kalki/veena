#!/usr/bin/env node
// Veena CLI: opens an interactive terminal app by default, and also controls
// a running Veena server with one-shot commands.
// Usage: veena [--server URL] [--json] <command> [arguments]

import readline from 'node:readline';
import { startLocalServer } from './local-server.js';
import {
  CliError, DEFAULT_SERVER, SOURCES, clearServerUrl, currentEntry, descendantGroupIds, findGroup,
  findItem, findPlaylist, fmtTime, groupPathLabel, groupTree, healthCheck, importFile, itemLine,
  loginServer, logoutServer, makeClient, norm, normalizeServerUrl, playbackTime, queueEntries,
  saveServerUrl, savedServerUrl, searchLibrary,
} from './shared.js';

const VERSION = '0.1.0';

const HELP = `Veena CLI ${VERSION}

Usage:
  veena                          Open the interactive terminal app (no setup needed)
  veena [options] <command>      Control a running Veena server
  veena tui                      Open the interactive terminal app

Options:
  --server <url>   Veena server URL (default: $VEENA_URL, saved server, or ${DEFAULT_SERVER})
  --password <pw>  Password for “veena login” (default: prompt or $VEENA_PASSWORD)
  --json           Print JSON output (one-shot commands)
  -h, --help       Show this help
  -v, --version    Show the version

The interactive app does not need a server: when no Veena server is running it
starts a private local server and saves your library in the Veena data folder.
Press u in the interactive app to connect to a server or switch back to the
local library. "veena connect <url>" saves a server for later commands.

Server:
  connect <url>                       Check and save a Veena server URL
  disconnect                          Remove the saved server URL
  login <username> [--password <pw>]  Sign in to the saved server (admin starts without a password)
  logout                              Sign out of the saved server

Library:
  playlists [--group <group>]         List playlists (--group includes its subgroups)
  groups                              List playlist groups as a tree
  show <playlist> [--limit <n>]       List tracks in a playlist
  create <name>                       Create a playlist
  remove <playlist> <track>           Remove a track from a playlist
  search <query> [--source <source>] [--limit <n>]
                                      Search YouTube Music, Spotify, SoundCloud, Deezer, ARD or ZDF
  search <query> --library [--group <group>]
                                      Search songs in your library or in a playlist group
  add <playlist> <query> [--source <source>] [--index <n>]
                                      Add a search result to a playlist (default: first YouTube Music result)
  import <file>... [--playlist <playlist>] [--replace]
                                      Import JSON exports or audio/video files (merge by default)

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

function parseArgs(argv) {
  const envServer = process.env.VEENA_URL || '';
  const saved = envServer ? '' : savedServerUrl();
  const options = {
    json: false,
    server: envServer || saved || DEFAULT_SERVER,
    serverExplicit: Boolean(envServer),
    serverSaved: Boolean(!envServer && saved),
    source: null,
    limit: null,
    index: null,
    group: null,
    playlist: null,
    password: null,
    library: false,
    replace: false,
  };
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
    } else if (arg === '--library') {
      options.library = true;
    } else if (arg === '--replace') {
      options.replace = true;
    } else if (arg === '--server' || arg === '--url' || arg === '--source' || arg === '--limit' || arg === '--index' || arg === '--group' || arg === '--playlist' || arg === '--password') {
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
        if (key === 'server') options.serverExplicit = true;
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

const colorEnabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code) => (text) => (colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : String(text));
const cyan = paint('36');
const dim = paint('2');
const bold = paint('1');
const yellow = paint('33');

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printNow(state, playback = null) {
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
  const time = playbackTime(playback, state);
  if (time && time.duration > 0) {
    const shown = time.live ? fmtTime(time.position) : '--:--';
    process.stdout.write(`  ${dim('Time:')} ${shown} / ${fmtTime(time.duration)}${time.live ? '' : dim(' (open the browser player for live time)')}\n`);
  }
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
    const group = findGroup(state, options.group);
    const ids = descendantGroupIds(state, group.id);
    playlists = playlists.filter((p) => p.groupId && ids.has(p.groupId));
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
  await client.core('items:remove', { playlistId: pl.id, itemId: item.id });
  if (options.json) {
    printJson({ removed: true, playlist: pl.name, item: { id: item.id, title: item.title } });
    return;
  }
  process.stdout.write(`Removed ${bold(item.title)} from ${bold(pl.name)}\n`);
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

async function cmdGroups(client, options) {
  const snap = await client.core('snapshot');
  const state = snap?.state;
  const tree = groupTree(state);
  const playlists = state?.playlists || [];
  if (options.json) {
    printJson(tree.map(({ group, depth }) => ({
      id: group.id,
      name: group.name,
      parentId: group.parentId || null,
      depth,
      path: groupPathLabel(state, group.id),
      playlists: playlists.filter((p) => p.groupId === group.id).map((p) => p.name),
    })));
    return;
  }
  if (!tree.length) {
    process.stdout.write(`${dim('No playlist groups yet.')}\n`);
    return;
  }
  for (const { group, depth } of tree) {
    const count = playlists.filter((p) => p.groupId === group.id).length;
    const caret = cyan('▾');
    const label = `${'  '.repeat(depth)}${caret} ${bold(group.name)} ${dim(`(${count} playlist${count === 1 ? '' : 's'})`)}`;
    process.stdout.write(`${label}\n`);
    for (const pl of playlists.filter((p) => p.groupId === group.id)) {
      process.stdout.write(`${'  '.repeat(depth + 1)}  ${pl.name} ${dim(`(${pl.items?.length || 0} track${(pl.items?.length || 0) === 1 ? '' : 's'})`)}\n`);
    }
  }
}

async function cmdSearch(client, options, positional) {
  const query = positional.slice(1).join(' ').trim();
  if (!query) throw new CliError('Usage: veena search <query> [--source <source>] [--library] [--group <group>] [--limit <n>]');
  if (options.library || options.group) {
    const snap = await client.core('snapshot');
    const hits = searchLibrary(snap?.state, query, { group: options.group || null });
    const limit = options.limit || 25;
    const shown = hits.slice(0, limit);
    if (options.json) {
      printJson(shown.map((h) => ({
        title: h.item.title,
        artist: h.item.artist,
        playlist: h.playlistName,
        group: h.groupPath || null,
        item: h.item,
      })));
      return;
    }
    if (!shown.length) {
      process.stdout.write(`${dim(`No library results for “${query}”${options.group ? ` in group “${options.group}”` : ''}.`)}\n`);
      return;
    }
    shown.forEach((h, i) => {
      const { title, artist } = itemLine(h.item);
      const dur = h.item.duration ? ` ${dim(fmtTime(h.item.duration))}` : '';
      const group = h.groupPath ? ` ${dim(`[${h.groupPath}]`)}` : '';
      process.stdout.write(`  ${String(i + 1).padStart(2)}. ${bold(title)}${artist ? ` — ${artist}` : ''} ${dim(`· ${h.playlistName}`)}${group}${dur}\n`);
    });
    if (hits.length > shown.length) process.stdout.write(`${dim(`… and ${hits.length - shown.length} more (use --limit ${hits.length} to see all)`)}\n`);
    return;
  }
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
  let res = await client.core('queue:set', data);
  if (res?.state?.queue?.isPlaying) {
    // Send one more playing update so an open player retries start playback.
    res = await client.core('queue:setPlaying', { playing: true });
  }
  if (options.json) {
    printJson({ state: res?.state, ended: Boolean(res?.ended) });
    return;
  }
  if (res?.ended) {
    process.stdout.write(`${bold(pl.name)} is empty. Add tracks first with: veena add "${pl.name}" "song name"\n`);
    return;
  }
  const playback = await client.playback().catch(() => null);
  printNow(res?.state, playback);
}

async function cmdNow(client, options) {
  const res = await client.core('snapshot');
  const playback = await client.playback().catch(() => null);
  if (options.json) {
    printJson({
      queue: res?.state?.queue || {},
      current: currentEntry(res?.state)?.item || null,
      playback,
      time: playbackTime(playback, res?.state),
    });
    return;
  }
  printNow(res?.state, playback);
}

async function cmdImport(client, options, positional) {
  const files = positional.slice(1);
  if (!files.length) {
    throw new CliError('Usage: veena import <file>... [--playlist <playlist>] [--replace]');
  }
  const results = [];
  for (const file of files) {
    results.push(await importFile(client, file, {
      mode: options.replace ? 'replace' : 'merge',
      playlistRef: options.playlist || null,
    }));
  }
  if (options.json) {
    printJson(results);
    return;
  }
  for (const r of results) {
    if (r.type === 'json') {
      if (r.mode === 'replace') {
        process.stdout.write(`Imported ${bold(r.file)} (replace): ${r.playlists} playlist${r.playlists === 1 ? '' : 's'}, ${r.tracks} song${r.tracks === 1 ? '' : 's'}\n`);
      } else {
        const bits = [];
        if (r.addedPlaylists) bits.push(`added ${r.addedPlaylists} playlist${r.addedPlaylists === 1 ? '' : 's'}`);
        if (r.mergedPlaylists) bits.push(`merged ${r.mergedPlaylists} playlist${r.mergedPlaylists === 1 ? '' : 's'}`);
        if (r.addedTracks) bits.push(`added ${r.addedTracks} song${r.addedTracks === 1 ? '' : 's'}`);
        if (r.skippedTracks) bits.push(`${r.skippedTracks} already there`);
        process.stdout.write(`Imported ${bold(r.file)} (merge): ${bits.length ? bits.join(', ') : 'no new songs'}\n`);
      }
    } else if (r.added > 0) {
      process.stdout.write(`Added ${bold(r.title)} to ${bold(r.playlist)}\n`);
    } else {
      process.stdout.write(`${bold(r.title)} is already in ${bold(r.playlist)}\n`);
    }
  }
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
  let res = await client.core('radio:start', { limit });
  if (res?.state?.queue?.isPlaying) {
    res = await client.core('queue:setPlaying', { playing: true });
  }
  if (options.json) {
    printJson(res?.state || res);
    return;
  }
  if (res?.error) throw new CliError(res.error);
  printNow(res?.state);
}

async function cmdConnect(options, positional) {
  const input = positional.slice(1).join(' ').trim();
  if (!input) throw new CliError('Give a server URL, for example “veena connect http://localhost:8787”.');
  const url = normalizeServerUrl(input);
  if (!(await healthCheck(url, 4000))) {
    throw new CliError(`Cannot reach the Veena server at ${url}. Check the address and that the server is running.`);
  }
  saveServerUrl(url);
  process.stdout.write(`Connected to ${url}. Saved as the Veena server.\n`);
}

function cmdDisconnect() {
  const had = clearServerUrl();
  process.stdout.write(had
    ? 'Server connection removed. The CLI uses the local library when no server runs.\n'
    : 'No saved server connection.\n');
}

function askPassword(prompt) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      resolve('');
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (text) => {
      if (/[\r\n]/.test(text)) write(text);
      else process.stdout.write('*');
    };
    process.stdout.write(prompt);
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function cmdLogin(options, positional) {
  const username = positional.slice(1).join(' ').trim();
  if (!username) throw new CliError('Give a user name: “veena login <username>”.');
  let password = options.password;
  if (password == null) {
    if (process.env.VEENA_PASSWORD !== undefined) password = process.env.VEENA_PASSWORD;
    else password = await askPassword('Password: ');
  }
  const res = await loginServer(options.server, username, password);
  process.stdout.write(`Signed in as ${res?.user?.name || username} on ${options.server}.\n`);
}

async function cmdLogout(options) {
  await logoutServer(options.server);
  process.stdout.write('Signed out.\n');
}

// Open the interactive terminal app. No configuration is needed: a running
// Veena server is used when present, otherwise a private local server starts.
async function launchTui(options) {
  let serverUrl = options.server;
  let local = null;
  if (options.serverExplicit) {
    if (!(await healthCheck(serverUrl, 4000))) {
      throw new CliError(`Cannot reach the Veena server at ${serverUrl}. Check that it is running and that --server is correct.`);
    }
  } else if (options.serverSaved) {
    // Use the saved server. If it is down, the app shows the connection error
    // and u opens the connect dialog.
  } else if (await healthCheck(serverUrl)) {
    // A running Veena server answers at the default address: use it.
  } else {
    local = await startLocalServer();
    serverUrl = local.url;
  }
  const { runTui } = await import('./tui.js');
  await runTui({
    client: makeClient(serverUrl),
    serverUrl,
    local,
    isLocal: Boolean(local),
  });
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
  if (options.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  if (positional.length === 0) {
    const interactive = Boolean(process.stdout.isTTY && process.stdin.isTTY) && !options.json;
    if (interactive) {
      try {
        await launchTui(options);
      } catch (err) {
        process.stderr.write(`veena: ${err?.message || 'unexpected error'}\n`);
        process.exitCode = 1;
      }
      return;
    }
    process.stdout.write(`${HELP}\n\n${dim('Run “veena” in a terminal to open the interactive app.')}\n`);
    return;
  }
  let command = positional[0];
  const aliases = { ls: 'playlists', list: 'playlists', tracks: 'show', np: 'now', vol: 'volume' };
  command = aliases[command] || command;
  if (command === 'tui') {
    try {
      if (!process.stdout.isTTY || !process.stdin.isTTY) throw new CliError('The interactive app needs a terminal.');
      await launchTui(options);
    } catch (err) {
      process.stderr.write(`veena: ${err?.message || 'unexpected error'}\n`);
      process.exitCode = 1;
    }
    return;
  }
  const client = makeClient(options.server);
  try {
    switch (command) {
      case 'connect':
        await cmdConnect(options, positional);
        break;
      case 'disconnect':
        cmdDisconnect();
        break;
      case 'login':
        await cmdLogin(options, positional);
        break;
      case 'logout':
        await cmdLogout(options);
        break;
      case 'playlists':
        await cmdPlaylists(client, options);
        break;
      case 'groups':
        await cmdGroups(client, options);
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
      case 'import':
        await cmdImport(client, options, positional);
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
