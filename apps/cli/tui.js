// Veena terminal app: an interactive full-screen player for the library,
// search, queue and playback. Zero dependencies, works on Windows, Linux and macOS.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { startLocalServer } from './local-server.js';
import {
  CliError, SOURCES, clearServerUrl, currentEntry, fmtTime, groupPathLabel, healthCheck, importFile,
  isPlayable, itemLine, makeClient, normalizeServerUrl, playbackTime, queueEntries,
  saveServerUrl, searchLibrary,
} from './shared.js';

const ESC = '\x1b';
const COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const C = {
  orange: 208,
  pink: 205,
  purple: 141,
  border: 61,
  text: 255,
  muted: 247,
  faint: 240,
  green: 114,
  yellow: 220,
  red: 203,
  cyan: 117,
  selBg: 54,
  logo: [208, 209, 204, 205, 141],
};

const SOURCE_COLORS = {
  youtube: 203, spotify: 114, soundcloud: 208, deezer: 141, ard: 117, zdf: 220,
  library: 114, groups: 220,
};
const SEARCH_SCOPES = ['all', ...SOURCES, 'library', 'groups'];
const SEARCH_SOURCES = SEARCH_SCOPES;
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// ---------------------------------------------------------------------------
// Styling helpers
// ---------------------------------------------------------------------------

function st(text, opts = {}) {
  const str = String(text ?? '');
  if (!COLOR) return str;
  const codes = [];
  if (opts.bold) codes.push('1');
  if (opts.dim) codes.push('2');
  if (opts.italic) codes.push('3');
  if (opts.underline) codes.push('4');
  if (opts.reverse) codes.push('7');
  if (opts.fg != null) codes.push(`38;5;${opts.fg}`);
  if (opts.bg != null) codes.push(`48;5;${opts.bg}`);
  if (!codes.length) return str;
  return `${ESC}[${codes.join(';')}m${str}${ESC}[0m`;
}

const fg = (color, text, style = {}) => st(text, { fg: color, ...style });

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

function plain(text) {
  return String(text ?? '').replace(ANSI_RE, '');
}

function isWide(cp) {
  return (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe30 && cp <= 0xfe4f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x1f300 && cp <= 0x1faff);
}

function charWidth(ch) {
  const cp = ch.codePointAt(0);
  if (cp === 0 || cp < 32) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || cp === 0xfe0f) return 0;
  return isWide(cp) ? 2 : 1;
}

function vlen(text) {
  let w = 0;
  for (const ch of plain(text)) w += charWidth(ch);
  return w;
}

function trunc(text, width) {
  const s = String(text ?? '');
  if (width <= 0) return '';
  if (vlen(s) <= width) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = charWidth(ch);
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

function padRight(text, width) {
  const len = vlen(text);
  return len >= width ? text : text + ' '.repeat(width - len);
}

// Clip a string that may contain ANSI codes to a visible width.
function clipAnsi(text, width) {
  const s = String(text ?? '');
  if (width <= 0) return '';
  if (vlen(s) <= width) return s;
  let out = '';
  let w = 0;
  let i = 0;
  const keep = Math.max(0, width - 1);
  while (i < s.length) {
    if (s[i] === ESC) {
      const match = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(s.slice(i));
      if (match) {
        out += match[0];
        i += match[0].length;
        continue;
      }
    }
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = charWidth(ch);
    if (w + cw > keep) break;
    out += ch;
    w += cw;
    i += ch.length;
  }
  return `${out}…${ESC}[0m`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function wrapIndex(index, len) {
  if (len <= 0) return 0;
  return ((index % len) + len) % len;
}

function windowStart(selected, scroll, total, height) {
  if (height <= 0) return 0;
  const maxStart = Math.max(0, total - height);
  let start = clamp(scroll, 0, maxStart);
  if (selected < start) start = selected;
  if (selected >= start + height) start = selected - height + 1;
  return clamp(start, 0, maxStart);
}

// ---------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------

function boxLines({ width, height, title = '', right = null, rows = [], titleColor = C.pink }) {
  const inner = Math.max(1, width - 2);
  const border = (t) => fg(C.border, t);
  const rightPlain = right?.text ? ` ${right.text} ` : '';
  const rightStyled = right?.text ? ` ${fg(right.color ?? C.faint, right.text)} ` : '';
  const maxTitle = Math.max(0, inner - 2 - vlen(rightPlain));
  const titlePlain = title ? ` ${trunc(title, Math.max(0, maxTitle - 2))} ` : '';
  const titleStyled = title ? ` ${fg(titleColor, plain(titlePlain).trim(), { bold: true })} ` : '';
  const fill = Math.max(0, inner - 2 - vlen(titlePlain) - vlen(rightPlain));
  const lines = [];
  lines.push(
    border('╭─')
    + titleStyled
    + border('─'.repeat(fill))
    + rightStyled
    + border('─╮'),
  );
  const bodyRows = [];
  for (let i = 0; i < height - 2; i += 1) bodyRows.push(rows[i] ?? '');
  for (const row of bodyRows) {
    lines.push(border('│') + padRight(row, inner) + border('│'));
  }
  lines.push(border(`╰${'─'.repeat(inner)}╯`));
  return lines;
}

function splitRow(left, right, inner) {
  if (!right) return clipAnsi(left, inner);
  const rightW = vlen(right);
  if (rightW >= inner) return clipAnsi(left, inner);
  const leftMax = inner - rightW - 1;
  const leftFit = clipAnsi(left, leftMax);
  const gap = Math.max(1, inner - vlen(leftFit) - rightW);
  return leftFit + ' '.repeat(gap) + right;
}

// One list row: prefix (marker + index), body text, right-aligned suffix.
function composeRow({ inner, selected, prefix, prefixColor, body, bodyColor, right = '', bold = false }) {
  const rightW = vlen(right);
  const prefixFit = trunc(prefix, Math.max(1, inner));
  const maxBody = Math.max(0, inner - vlen(prefixFit) - rightW - 1);
  const bodyText = trunc(body, maxBody);
  const gap = Math.max(1, inner - vlen(prefixFit) - vlen(bodyText) - rightW);
  if (selected) {
    const selPrefix = `▌${prefixFit.slice(1)}`;
    const line = `${selPrefix}${bodyText}${' '.repeat(gap)}${right}`;
    return st(padRight(line, inner), { bg: C.selBg, fg: C.text, bold: true });
  }
  return fg(prefixColor, prefixFit) + fg(bodyColor, bodyText, { bold }) + ' '.repeat(gap) + (right ? fg(C.faint, right) : '');
}

function gradientLine(width) {
  const third = Math.floor(width / 3);
  return fg(C.orange, '─'.repeat(third))
    + fg(C.pink, '─'.repeat(third))
    + fg(C.purple, '─'.repeat(Math.max(0, width - third * 2)));
}

function logoText() {
  const letters = ['V', 'E', 'E', 'N', 'A'];
  return fg(C.orange, '♪', { bold: true })
    + ' '
    + letters.map((ch, i) => fg(C.logo[i] ?? C.purple, ch, { bold: true })).join('');
}

function volumeBar(volume) {
  const filled = clamp(Math.round((Number(volume) || 0) * 10), 0, 10);
  const bar = fg(C.purple, '▮'.repeat(filled), { bold: true }) + fg(C.faint, '▯'.repeat(10 - filled));
  return `${bar} ${fg(C.muted, `${Math.round((Number(volume) || 0) * 100)}%`)}`;
}

// ---------------------------------------------------------------------------
// Frame rendering
// ---------------------------------------------------------------------------

function headerLine(app) {
  const { cols, ui, isLocal, serverUrl } = app;
  const logo = logoText();
  const tab = (label, active) => (active
    ? st(` ${label} `, { bg: C.selBg, fg: C.text, bold: true })
    : fg(C.muted, ` ${label} `));
  const tabs = `${tab('Library', ui.view === 'library')} ${tab('Queue', ui.view === 'queue')}`;
  let host = '';
  try {
    host = new URL(serverUrl).host;
  } catch {
    host = serverUrl;
  }
  const badgeText = isLocal
    ? (cols >= 72 ? '● Local library' : '● Local')
    : `● ${trunc(host, Math.max(8, cols - 36))}`;
  const badge = fg(isLocal ? C.green : C.purple, badgeText);
  const head = ` ${logo}  ${tabs}`;
  const gap = cols - vlen(head) - vlen(badge) - 1;
  if (gap >= 1) return `${head}${' '.repeat(gap)}${badge} `;
  const plainHead = ` ${plain(logo)}  ${tabs}`;
  return clipAnsi(`${plainHead} ${badge} `, cols);
}

function nowPlayingLines(app) {
  const { state, playback, snapshotError, serverUrl } = app;
  const inner = Math.max(1, app.cols - 2);
  const rows = [];
  if (snapshotError) {
    rows.push(fg(C.red, ` ${trunc('Cannot reach the Veena server.', inner - 2)}`, { bold: true }));
    rows.push(fg(C.muted, ` ${trunc(snapshotError, inner - 2)}`));
    rows.push(fg(C.faint, ` ${trunc('Press u to connect to another server or the local library.', inner - 2)}`));
    return { lines: boxLines({ width: app.cols, height: 4, title: 'Connection', right: { text: 'retrying', color: C.yellow }, rows }), rows: 4 };
  }
  const cur = currentEntry(state);
  const q = state?.queue || {};
  if (!cur || !cur.item) {
    rows.push(fg(C.muted, ` ${trunc('♪  Nothing playing yet — choose a playlist and press Enter', inner - 2)}`));
    rows.push(fg(C.faint, ` ${trunc('Press / to search and play now · c to create a playlist', inner - 2)}`));
    return { lines: boxLines({ width: app.cols, height: 4, title: 'Now playing', rows }), rows: 4 };
  }
  const { title, artist } = itemLine(cur.item);
  const playing = Boolean(q.isPlaying);
  const status = playing
    ? fg(C.green, '▶ Playing', { bold: true })
    : fg(C.yellow, '❚❚ Paused', { bold: true });
  const titleText = ` ${status} ${fg(C.text, trunc(title, Math.max(12, inner - 30)), { bold: true })}`
    + (artist ? fg(C.muted, ` — ${trunc(artist, 26)}`) : '');
  const playlistText = cur.playlistName
    ? fg(C.purple, ` ${trunc(cur.playlistName, 28)} `, { bold: true })
    : fg(C.purple, ' Search queue ', { bold: true });
  rows.push(splitRow(titleText, playlistText, inner));

  const entries = queueEntries(state);
  const pos = entries.findIndex((e) => e.current);
  const flags = [];
  flags.push(`${pos >= 0 ? pos + 1 : 1} of ${Math.max(1, entries.length)}`);
  if (q.shuffle) flags.push('shuffle');
  if (q.repeat && q.repeat !== 'off') flags.push(`repeat ${q.repeat}`);
  if (q.radio) flags.push('radio');
  if (cur.recommended) flags.push('recommended');
  const time = playbackTime(playback, state);
  const timeText = time && time.duration > 0 ? `${fmtTime(time.position)} / ${fmtTime(time.duration)}` : '';
  const vol = ` ${volumeBar(state?.settings?.volume ?? 0.8)} `;
  const flagsRoom = Math.max(6, inner - vlen(vol) - 2 - (timeText ? vlen(timeText) + 4 : 0));
  const flagsText = (timeText ? fg(C.cyan, ` ${timeText}`, { bold: true }) + fg(C.muted, '  ·  ') : fg(C.muted, '   '))
    + fg(C.muted, trunc(flags.join('  ·  '), flagsRoom));
  rows.push(splitRow(flagsText, vol, inner));
  return { lines: boxLines({ width: app.cols, height: 4, title: 'Now playing', rows }), rows: 4 };
}

function sidebarRows(app, inner, height) {
  const playlists = app.state?.playlists || [];
  const selectedIndex = clamp(app.ui.playlistIndex, 0, Math.max(0, playlists.length - 1));
  const start = windowStart(selectedIndex, app.ui.playlistScroll, playlists.length, height);
  app.ui.playlistScroll = start;
  const rows = [];
  if (!playlists.length) {
    rows.push(fg(C.muted, ' No playlists yet'));
    rows.push('');
    rows.push(fg(C.faint, ' Press c to create one'));
    return rows;
  }
  for (let i = start; i < playlists.length && rows.length < height; i += 1) {
    const p = playlists[i];
    const selected = i === selectedIndex;
    const active = p.id === app.state?.activePlaylistId;
    const count = `(${p.items?.length || 0})`;
    const group = p.groupId ? groupPathLabel(app.state, p.groupId) : '';
    const name = group ? `▾ ${p.name}  [${group}]` : p.name;
    rows.push(composeRow({
      inner,
      selected,
      prefix: ` ${active ? '●' : ' '} `,
      prefixColor: active ? C.pink : C.faint,
      body: name,
      bodyColor: active ? C.text : C.muted,
      right: count,
      bold: active,
    }));
  }
  return rows;
}

function trackRows(app, playlist, inner, height) {
  const items = playlist?.items || [];
  const cur = currentEntry(app.state);
  const selectedIndex = clamp(app.ui.trackIndex, 0, Math.max(0, items.length - 1));
  const start = windowStart(selectedIndex, app.ui.trackScroll, items.length, height);
  app.ui.trackScroll = start;
  const rows = [];
  if (!playlist) {
    rows.push(fg(C.muted, ' Select a playlist on the left'));
    return rows;
  }
  if (!items.length) {
    rows.push(fg(C.muted, ' This playlist is empty'));
    rows.push('');
    rows.push(fg(C.faint, ' Press / to search music, then press Ctrl+A to add a result'));
    rows.push(fg(C.faint, ' Press c to create another playlist'));
    return rows;
  }
  for (let i = start; i < items.length && rows.length < height; i += 1) {
    const item = items[i];
    const selected = i === selectedIndex;
    const { title, artist } = itemLine(item);
    const playing = Boolean(cur && cur.kind === 'base' && cur.playlistId === playlist.id && cur.item?.id === item.id);
    const num = String(i + 1).padStart(2);
    const dur = item.duration ? fmtTime(item.duration) : '';
    rows.push(composeRow({
      inner,
      selected,
      prefix: ` ${playing ? '♪' : ' '} ${num} `,
      prefixColor: playing ? C.pink : C.faint,
      body: `${title}${artist ? ` — ${artist}` : ''}`,
      bodyColor: playing ? C.pink : (selected ? C.text : C.text),
      right: dur,
      bold: playing,
    }));
  }
  return rows;
}

function queueViewRows(app, inner, height) {
  const entries = queueEntries(app.state);
  const selectedIndex = clamp(app.ui.queueIndex, 0, Math.max(0, entries.length - 1));
  const start = windowStart(selectedIndex, app.ui.queueScroll, entries.length, height);
  app.ui.queueScroll = start;
  const rows = [];
  if (!entries.length) {
    rows.push(fg(C.muted, ' The queue is empty'));
    rows.push('');
    rows.push(fg(C.faint, ' Select a playlist in Library view and press Enter'));
    return rows;
  }
  for (let i = start; i < entries.length && rows.length < height; i += 1) {
    const entry = entries[i];
    const selected = i === selectedIndex;
    const { title, artist } = itemLine(entry.item);
    const num = String(i + 1).padStart(2);
    const dur = entry.item?.duration ? fmtTime(entry.item.duration) : '';
    const extra = entry.recommended ? ' · recommended' : (entry.playlistName ? ` · ${entry.playlistName}` : '');
    rows.push(composeRow({
      inner,
      selected,
      prefix: ` ${entry.current ? '▶' : ' '} ${num} `,
      prefixColor: entry.current ? C.pink : C.faint,
      body: `${title}${artist ? ` — ${artist}` : ''}${extra}`,
      bodyColor: entry.current ? C.pink : C.text,
      right: dur,
      bold: entry.current,
    }));
  }
  return rows;
}

function footerLine(app) {
  const { cols, ui } = app;
  if (ui.toast && Date.now() < ui.toast.until) {
    const toast = ui.toast;
    const color = toast.kind === 'error' ? C.red : C.green;
    return ` ${clipAnsi(fg(color, `✦ ${toast.text}`, { bold: true }), cols - 2)}`;
  }
  const right = fg(C.muted, '? help · q quit ');
  const hints = '↑↓ · Enter play · Space pause · n/p · / search · i import · c new · u server · +/- vol · o player';
  const avail = Math.max(10, cols - vlen(right) - 2);
  return ` ${fg(C.faint, trunc(hints, avail))}${' '.repeat(Math.max(1, cols - vlen(right) - 1 - vlen(trunc(hints, avail))))}${right}`;
}

function buildFrame(app) {
  const { cols, rows, ui } = app;
  const lines = [];
  lines.push(headerLine(app));
  lines.push(gradientLine(cols));

  const card = nowPlayingLines(app);
  lines.push(...card.lines);

  const bodyH = Math.max(3, rows - lines.length - 1);
  const innerH = bodyH - 2;
  const showSidebar = cols >= 64;
  const sidebarW = showSidebar ? clamp(Math.floor(cols * 0.3), 22, 40) : 0;
  const gap = showSidebar ? 1 : 0;
  const mainW = cols - sidebarW - gap;

  const playlists = app.state?.playlists || [];
  const selectedPlaylist = playlists[clamp(ui.playlistIndex, 0, Math.max(0, playlists.length - 1))] || null;

  let mainTitle = 'Tracks';
  let mainRight = null;
  let mainRows = [];
  const mainInner = Math.max(1, mainW - 2);
  if (ui.view === 'queue') {
    mainTitle = 'Queue';
    mainRight = { text: String(queueEntries(app.state).length), color: C.muted };
    mainRows = queueViewRows(app, mainInner, innerH);
  } else {
    mainTitle = selectedPlaylist ? `Tracks · ${selectedPlaylist.name}` : 'Tracks';
    mainRight = { text: String(selectedPlaylist?.items?.length || 0), color: C.muted };
    mainRows = trackRows(app, selectedPlaylist, mainInner, innerH);
  }
  const focused = ui.focus === 'main' || ui.view === 'queue' || !showSidebar;
  const mainBox = boxLines({
    width: mainW,
    height: bodyH,
    title: mainTitle,
    right: mainRight,
    rows: mainRows,
    titleColor: focused && ui.view === 'library' ? C.pink : C.purple,
  });

  if (showSidebar) {
    const sidebarInner = Math.max(1, sidebarW - 2);
    const sideBox = boxLines({
      width: sidebarW,
      height: bodyH,
      title: 'Playlists',
      right: { text: String(playlists.length), color: C.muted },
      rows: sidebarRows(app, sidebarInner, innerH),
      titleColor: ui.focus === 'sidebar' && ui.view === 'library' ? C.pink : C.purple,
    });
    for (let i = 0; i < bodyH; i += 1) lines.push(`${sideBox[i]}${' '.repeat(gap)}${mainBox[i]}`);
  } else {
    lines.push(...mainBox);
  }

  lines.push(footerLine(app));
  return lines;
}

function modalSourceLabel(source) {
  if (source === 'all') return 'all sources';
  if (source === 'library') return 'library';
  if (source === 'groups') return 'playlist groups';
  return source;
}

function insertTextAt(value, cursor, text) {
  const raw = String(value ?? '');
  const pos = clamp(Number(cursor) || 0, 0, raw.length);
  return { value: raw.slice(0, pos) + text + raw.slice(pos), cursor: pos + text.length };
}

// Text input line with a real editable caret. The caret blinks with ui.caretOn.
function inputWithCaret(value, cursor, placeholder, blinkOn, maxWidth) {
  const raw = String(value ?? '');
  const pos = clamp(Number(cursor) || 0, 0, raw.length);
  if (!raw) {
    const hint = placeholder || '';
    if (!hint) return blinkOn ? fg(C.orange, '▌', { bold: true }) : '';
    const first = hint.slice(0, 1);
    const rest = hint.slice(1);
    return blinkOn
      ? st(first, { bg: C.orange, fg: C.faint, bold: true }) + fg(C.faint, rest)
      : fg(C.faint, hint);
  }
  let visible = raw;
  let visibleCursor = pos;
  if (maxWidth > 0 && vlen(visible) > maxWidth) {
    let start = 0;
    while (start < visibleCursor && vlen(`…${raw.slice(start)}`) > maxWidth) start += 1;
    if (start > 0) {
      visible = `…${raw.slice(start)}`;
      visibleCursor = visibleCursor - start + 1;
    }
    while (vlen(visible) > maxWidth) visible = visible.slice(0, -1);
    visibleCursor = clamp(visibleCursor, 0, visible.length);
  }
  const before = visible.slice(0, visibleCursor);
  const at = visible.slice(visibleCursor, visibleCursor + 1);
  const after = visible.slice(visibleCursor + 1);
  const caret = at
    ? (blinkOn ? st(at, { bg: C.orange, fg: C.text, bold: true }) : fg(C.text, at))
    : (blinkOn ? fg(C.orange, '▌', { bold: true }) : '');
  return fg(C.text, before) + caret + fg(C.text, after);
}

function buildSearchModal(app) {
  const { cols, rows, ui } = app;
  const m = ui.modal;
  const w = Math.min(Math.max(40, cols - 4), 86);
  const h = clamp(rows - 4, 10, 22);
  const inner = w - 2;
  const contentH = h - 2;
  const rowsOut = [];
  const placeholder = m.source === 'library'
    ? 'Search songs, artists, playlists, groups…'
    : m.source === 'groups'
      ? 'Search playlist groups, playlists, songs…'
      : 'Search songs, artists, albums…';
  const sourceRight = fg(C.muted, ` ${modalSourceLabel(m.source)}  `);
  const inputLeft = fg(C.pink, ' › ', { bold: true })
    + inputWithCaret(m.query, m.cursor, placeholder, ui.caretOn, Math.max(8, inner - vlen(sourceRight) - 6));
  rowsOut.push(splitRow(inputLeft, sourceRight, inner));

  const spinner = SPINNER[app.spinner % SPINNER.length];
  if (m.loading) {
    rowsOut.push(fg(C.pink, ` ${spinner} Searching ${modalSourceLabel(m.source)}…`, { bold: true }));
  } else if (m.error) {
    rowsOut.push(fg(C.red, ` ${trunc(m.error, inner - 2)}`));
  } else if (m.results === null) {
    rowsOut.push(fg(C.faint, ` Type a name and press Enter · Tab switches source (${modalSourceLabel(m.source)})`));
  } else if (!m.flat.length) {
    rowsOut.push(fg(C.muted, ` No results${m.errors.length ? ` · ${m.errors.length} source failed` : ''}`));
  } else {
    const failed = m.errors.length ? ` · ${m.errors.length} source failed` : '';
    rowsOut.push(fg(C.faint, ` ${m.flat.length} results${failed} · Tab scope (${modalSourceLabel(m.source)})`));
  }

  const resultHeight = Math.max(1, contentH - 4);
  m.scroll = windowStart(m.index, m.scroll, m.flat.length, resultHeight);
  for (let i = 0; i < resultHeight; i += 1) {
    const flatIndex = m.scroll + i;
    const entry = m.flat[flatIndex];
    if (!entry) {
      rowsOut.push('');
      continue;
    }
    const selected = flatIndex === m.index;
    const { title, artist } = itemLine(entry.item);
    const dur = entry.item?.duration ? fmtTime(entry.item.duration) : '';
    const num = String(flatIndex + 1).padStart(2);
    const sourceName = entry.source || entry.item?.source || 'web';
    const playable = isPlayable(entry.item);
    const where = entry.playlistName
      ? ` · ${entry.playlistName}${entry.groupPath ? ` / ${entry.groupPath}` : ''}`
      : '';
    rowsOut.push(composeRow({
      inner,
      selected,
      prefix: ` ${num} [${sourceName}] `,
      prefixColor: SOURCE_COLORS[sourceName] ?? C.purple,
      body: `${playable ? '' : '↗ '}${title}${artist ? ` — ${artist}` : ''}${where}`,
      bodyColor: playable ? C.text : C.muted,
      right: dur,
    }));
  }
  rowsOut.push(fg(C.faint, ' ↑↓ select · Enter play now · Ctrl+A add to playlist · Tab scope · Esc close'));
  return boxLines({
    width: w,
    height: h,
    title: 'Search music',
    right: { text: m.loading ? 'searching' : 'Esc close', color: C.faint },
    rows: rowsOut,
  });
}

function buildInputModal(app) {
  const { cols, rows, ui } = app;
  const m = ui.modal;
  const w = Math.min(Math.max(36, cols - 6), 64);
  const h = 7;
  const inner = w - 2;
  const rowsOut = [
    '',
    ` ${inputWithCaret(m.value, m.cursor, m.placeholder, app.ui.caretOn, inner - 4)}`,
    '',
    fg(C.faint, ` ${trunc(m.footnote || 'Enter save · Esc cancel', inner - 2)}`),
  ];
  return boxLines({
    width: w,
    height: h,
    title: m.title,
    right: { text: m.hint || '', color: C.faint },
    rows: rowsOut,
  });
}

const HELP_ITEMS = [
  ['↑ / ↓  or  j / k', 'Move the selection'],
  ['Tab  or  ← / →', 'Switch between playlists and tracks'],
  ['Enter', 'Play playlist or track (queue view: jump to track)'],
  ['Space', 'Pause or resume'],
  ['n / p', 'Next / previous track'],
  ['+ / -', 'Volume up / down'],
  ['1 / 2', 'Library view / Queue view'],
  ['/', 'Search YouTube Music, Spotify, SoundCloud, Deezer, ARD, ZDF, your library or playlist groups'],
  ['Ctrl+A', 'In search: add the selected result to the selected playlist'],
  ['i', 'Import a file: drag a JSON export or audio/video file into the prompt'],
  ['c', 'Create a new playlist'],
  ['s / t', 'Toggle shuffle / cycle repeat'],
  ['r', 'Start My radio'],
  ['u', 'Connect to a server (type local for local library)'],
  ['o', 'Open the player in your browser'],
  ['q', 'Quit Veena'],
];

function buildHelpModal(app) {
  const { cols, rows } = app;
  const w = Math.min(Math.max(44, cols - 6), 78);
  const inner = w - 2;
  const rowsOut = [];
  for (const [keys, desc] of HELP_ITEMS) {
    rowsOut.push(` ${fg(C.pink, padRight(keys, 18), { bold: true })} ${fg(C.text, trunc(desc, Math.max(8, inner - 22)))}`);
  }
  rowsOut.push('');
  rowsOut.push(fg(C.faint, ' Enter or Esc closes this help'));
  const h = Math.min(rows - 2, rowsOut.length + 2);
  return boxLines({
    width: w,
    height: h,
    title: 'Keyboard shortcuts',
    right: { text: 'Esc close', color: C.faint },
    rows: rowsOut,
  });
}

function buildModal(app) {
  const { cols, rows, ui } = app;
  const m = ui.modal;
  if (!m) return null;
  let lines;
  if (m.type === 'search') lines = buildSearchModal(app);
  else if (m.type === 'input') lines = buildInputModal(app);
  else lines = buildHelpModal(app);
  const w = Math.max(...lines.map((line) => vlen(line)));
  const h = lines.length;
  const x = Math.max(1, Math.floor((cols - w) / 2) + 1);
  const y = Math.max(1, Math.floor((rows - h) / 2) + 1);
  return { x, y, lines };
}

// ---------------------------------------------------------------------------
// Interactive app
// ---------------------------------------------------------------------------

export function runTui({ client, serverUrl, local, isLocal = Boolean(local) }) {
  return new Promise((resolve) => {
    const ui = {
      view: 'library',
      focus: 'sidebar',
      playlistIndex: 0,
      playlistScroll: 0,
      trackIndex: 0,
      trackScroll: 0,
      queueIndex: 0,
      queueScroll: 0,
      modal: null,
      toast: null,
      spinner: 0,
      caretOn: true,
      caretToggleAt: 0,
      cols: process.stdout.columns || 100,
      rows: process.stdout.rows || 30,
    };

    let state = null;
    let playback = null;
    let snapshotError = '';
    let closed = false;
    let initialized = false;
    let refreshing = false;
    let playbackRefreshing = false;

    const appView = () => ({
      state,
      playback,
      snapshotError,
      ui,
      cols: Math.max(40, ui.cols),
      rows: Math.max(12, ui.rows),
      serverUrl,
      isLocal,
    });

    function touchCaret() {
      ui.caretOn = true;
      ui.caretToggleAt = Date.now();
    }

    async function refreshPlayback() {
      if (closed || !state || playbackRefreshing) return;
      const activeClient = client;
      playbackRefreshing = true;
      try {
        const pb = await activeClient.playback();
        if (closed || activeClient !== client) return;
        const next = pb && pb.itemId ? pb : null;
        if (JSON.stringify(next) !== JSON.stringify(playback)) {
          playback = next;
          render();
        }
      } catch {
        // Older servers may not have the playback endpoint.
      } finally {
        if (activeClient === client) playbackRefreshing = false;
      }
    }

    function render() {
      if (closed) return;
      const app = appView();
      const lines = buildFrame(app);
      let out = `${ESC}[?25l`;
      for (let i = 0; i < lines.length; i += 1) {
        out += `${ESC}[${i + 1};1H${lines[i]}${ESC}[K`;
      }
      const modal = buildModal(app);
      if (modal) {
        modal.lines.forEach((line, i) => {
          out += `${ESC}[${modal.y + i};${modal.x}H${line}`;
        });
      }
      process.stdout.write(out);
    }

    function toast(text, kind = 'ok') {
      ui.toast = { text: String(text ?? ''), kind, until: Date.now() + 3200 };
      render();
    }

    function clampState() {
      const playlists = state?.playlists || [];
      ui.playlistIndex = clamp(ui.playlistIndex, 0, Math.max(0, playlists.length - 1));
      const items = playlists[ui.playlistIndex]?.items || [];
      ui.trackIndex = clamp(ui.trackIndex, 0, Math.max(0, items.length - 1));
      const entries = queueEntries(state);
      ui.queueIndex = clamp(ui.queueIndex, 0, Math.max(0, entries.length - 1));
    }

    async function refresh() {
      if (closed || refreshing) return;
      const activeClient = client;
      refreshing = true;
      try {
        const res = await activeClient.core('snapshot');
        if (closed || activeClient !== client) return;
        if (res?.state) {
          state = res.state;
          snapshotError = '';
          if (!initialized) {
            initialized = true;
            const activeIndex = (state.playlists || []).findIndex((p) => p.id === state.activePlaylistId);
            if (activeIndex >= 0) ui.playlistIndex = activeIndex;
          }
          clampState();
        } else {
          snapshotError = 'The server returned no library state.';
        }
      } catch (err) {
        if (closed || activeClient !== client) return;
        snapshotError = err?.message || 'Network error.';
      } finally {
        if (activeClient === client) refreshing = false;
      }
      render();
      refreshPlayback().catch(() => {});
    }

    // Run one core operation and update the screen from the returned state.
    async function runOp(op, data, okMessage) {
      const activeClient = client;
      try {
        const res = await activeClient.core(op, data);
        if (activeClient !== client) return null;
        if (res?.state) {
          state = res.state;
          snapshotError = '';
          clampState();
        }
        if (okMessage) {
          const message = typeof okMessage === 'function' ? okMessage(res) : okMessage;
          if (message) toast(message);
          else render();
        } else {
          render();
        }
        refreshPlayback().catch(() => {});
        return res;
      } catch (err) {
        if (activeClient !== client) return null;
        toast(err?.message || 'The action failed.', 'error');
        return null;
      }
    }

    const selectedPlaylist = () => {
      const playlists = state?.playlists || [];
      return playlists[clamp(ui.playlistIndex, 0, Math.max(0, playlists.length - 1))] || null;
    };

    function openSearch() {
      ui.modal = {
        type: 'search',
        query: '',
        results: null,
        flat: [],
        errors: [],
        index: 0,
        scroll: 0,
        loading: false,
        source: 'all',
        cursor: 0,
        requestId: 0,
      };
      touchCaret();
      render();
    }

    function resetSearchResults(m) {
      m.results = null;
      m.flat = [];
      m.errors = [];
      m.index = 0;
      m.scroll = 0;
      m.error = '';
      m.loading = false;
      m.requestId += 1;
    }

    async function runSearch() {
      const m = ui.modal;
      if (!m || m.type !== 'search') return;
      const query = m.query.trim();
      if (!query) return;
      m.loading = true;
      m.error = '';
      m.results = null;
      m.flat = [];
      m.errors = [];
      m.index = 0;
      m.scroll = 0;
      const requestId = ++m.requestId;
      const activeClient = client;
      render();
      if (m.source === 'library' || m.source === 'groups') {
        if (!state) {
          m.loading = false;
          m.results = [];
          m.flat = [];
          m.error = 'The library is not loaded yet.';
          render();
          return;
        }
        try {
          const hits = searchLibrary(state, query, { groupOnly: m.source === 'groups' });
          if (ui.modal !== m || m.requestId !== requestId) return;
          m.flat = hits.slice(0, 200).map((h) => ({
            source: m.source,
            item: h.item,
            playlistId: h.playlistId,
            playlistName: h.playlistName,
            groupPath: h.groupPath,
          }));
          m.results = m.flat;
          m.errors = [];
          m.loading = false;
        } catch (err) {
          m.loading = false;
          m.results = [];
          m.flat = [];
          m.error = err?.message || 'Library search failed.';
        }
        render();
        return;
      }
      try {
        const res = await activeClient.search(query, m.source === 'all' ? null : m.source);
        if (activeClient !== client || ui.modal !== m || m.requestId !== requestId) return;
        const groups = Array.isArray(res?.results) ? res.results : [];
        const flat = [];
        const errors = [];
        for (const group of groups) {
          if (group.error) {
            errors.push({ source: group.source, error: group.error });
            continue;
          }
          for (const item of (group.items || []).slice(0, 8)) {
            flat.push({ source: group.source || item.source || 'web', item });
          }
        }
        m.flat = flat;
        m.results = flat;
        m.errors = errors;
        m.loading = false;
      } catch (err) {
        if (ui.modal !== m || m.requestId !== requestId) return;
        m.loading = false;
        m.results = [];
        m.flat = [];
        m.error = err?.message || 'Search failed.';
      }
      render();
    }

    function nudgePlayback() {
      client.core('queue:setPlaying', { playing: true }).catch(() => {});
    }

    async function playSearchSelection() {
      const m = ui.modal;
      if (!m || m.type !== 'search') return;
      const entry = m.flat[m.index];
      if (!entry) return;
      if (!isPlayable(entry.item)) {
        toast('This result cannot be played in Veena.', 'error');
        return;
      }
      const playable = m.flat.filter((e) => isPlayable(e.item));
      const startIndex = playable.findIndex((e) => e === entry);
      const res = await runOp(
        'queue:playIndependent',
        { items: playable.map((e) => e.item), startIndex: Math.max(0, startIndex) },
        `Playing “${trunc(itemLine(entry.item).title, 40)}”`,
      );
      if (res?.state?.queue?.isPlaying) nudgePlayback();
      if (res && ui.modal === m) {
        ui.modal = null;
        render();
      }
    }

    async function addSearchSelection() {
      const m = ui.modal;
      if (!m || m.type !== 'search') return;
      const entry = m.flat[m.index];
      if (!entry) return;
      if (!isPlayable(entry.item)) {
        toast(`This ${entry.source} result cannot be added.`, 'error');
        return;
      }
      const pl = selectedPlaylist();
      if (!pl) {
        toast('Create a playlist first (press c, then try again).', 'error');
        return;
      }
      await runOp(
        'items:add',
        { playlistId: pl.id, items: [entry.item] },
        (res) => (res?.added > 0
          ? `Added “${trunc(itemLine(entry.item).title, 28)}” to “${trunc(pl.name, 24)}”`
          : `“${trunc(itemLine(entry.item).title, 28)}” is already in “${trunc(pl.name, 24)}”`),
      );
    }

    function openHelp() {
      ui.modal = { type: 'help' };
      render();
    }

    function openInputModal(title, hint, onSubmit, opts = {}) {
      const initial = String(opts.value || '');
      ui.modal = {
        type: 'input',
        title,
        hint,
        value: initial,
        cursor: initial.length,
        placeholder: opts.placeholder || '',
        footnote: opts.footnote || '',
        onSubmit,
      };
      touchCaret();
      render();
    }

    function watchLocal(instance) {
      if (!instance?.onExit) return;
      instance.onExit(() => {
        if (closed || local !== instance) return;
        snapshotError = 'The local server stopped. Press q to quit.';
        render();
      });
    }

    function resetConnectionState() {
      state = null;
      snapshotError = '';
      initialized = false;
      refreshing = false;
      ui.playlistIndex = 0;
      ui.playlistScroll = 0;
      ui.trackIndex = 0;
      ui.trackScroll = 0;
      ui.queueIndex = 0;
      ui.queueScroll = 0;
      playback = null;
      playbackRefreshing = false;
    }

    async function applyConnection(value) {
      if (/^local$/i.test(String(value || '').trim())) {
        if (isLocal) {
          toast('Already using the local library.');
          return;
        }
        toast('Starting the local library…');
        const started = await startLocalServer();
        if (closed) {
          try {
            started.stop();
          } catch {
            // The instance already stopped.
          }
          return;
        }
        const oldLocal = local;
        local = null;
        try {
          oldLocal?.stop();
        } catch {
          // The old local server already stopped.
        }
        local = started;
        serverUrl = started.url;
        isLocal = true;
        client = makeClient(serverUrl);
        clearServerUrl();
        watchLocal(started);
        resetConnectionState();
        await refresh();
        toast('Using the local library.');
        return;
      }
      const url = normalizeServerUrl(value);
      toast(`Connecting to ${url}…`);
      const ok = await healthCheck(url, 4000);
      if (!ok) {
        throw new CliError(`Cannot reach the Veena server at ${url}. Check the address and that the server is running.`);
      }
      if (closed) return;
      const oldLocal = local;
      local = null;
      serverUrl = url;
      isLocal = false;
      client = makeClient(url);
      saveServerUrl(url);
      try {
        oldLocal?.stop();
      } catch {
        // The old local server already stopped.
      }
      resetConnectionState();
      await refresh();
      if (!snapshotError) toast(`Connected to ${new URL(url).host}`);
    }

    function openConnect(prefill) {
      const attempted = prefill != null ? prefill : '';
      openInputModal('Server connection', 'Enter connect', async (value) => {
        try {
          await applyConnection(value);
        } catch (err) {
          openConnect(value);
          toast(err?.message || 'Connection failed.', 'error');
        }
      }, {
        value: attempted,
        placeholder: isLocal ? 'http://host:8787 or local' : serverUrl,
        footnote: 'Enter connect · type local to use the local library',
      });
    }

    function openPlayer() {
      try {
        if (process.platform === 'win32') {
          spawn('cmd', ['/c', 'start', '', serverUrl], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [serverUrl], { detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('xdg-open', [serverUrl], { detached: true, stdio: 'ignore' }).unref();
        }
        toast('Opened the Veena player in your browser');
      } catch {
        toast(`Open ${serverUrl} in your browser.`, 'error');
      }
    }

    function moveSelection(delta) {
      if (ui.view === 'queue') {
        const entries = queueEntries(state);
        if (!entries.length) return;
        ui.queueIndex = wrapIndex(ui.queueIndex + delta, entries.length);
      } else if (ui.focus === 'sidebar') {
        const playlists = state?.playlists || [];
        if (!playlists.length) return;
        const next = wrapIndex(ui.playlistIndex + delta, playlists.length);
        if (next !== ui.playlistIndex) {
          ui.playlistIndex = next;
          ui.trackIndex = 0;
          ui.trackScroll = 0;
        }
      } else {
        const items = selectedPlaylist()?.items || [];
        if (!items.length) return;
        ui.trackIndex = wrapIndex(ui.trackIndex + delta, items.length);
      }
      render();
    }

    async function enterSelection() {
      if (ui.view === 'queue') {
        const entries = queueEntries(state);
        if (!entries.length) return;
        const res = await runOp('queue:jump', { index: ui.queueIndex }, (res) => {
          const cur = currentEntry(res.state);
          return cur?.item ? `▶ ${trunc(itemLine(cur.item).title, 40)}` : 'Jumped';
        });
        if (res?.state?.queue?.isPlaying) nudgePlayback();
        return;
      }
      const pl = selectedPlaylist();
      if (!pl) {
        toast('Create a playlist first (press c).', 'error');
        return;
      }
      const sidebarShown = Math.max(40, ui.cols) >= 64;
      if (ui.focus === 'sidebar' && sidebarShown) {
        if (!pl.items?.length) {
          toast(`“${trunc(pl.name, 30)}” is empty. Press / to search and add tracks.`, 'error');
          return;
        }
        const res = await runOp('queue:set', { playlistId: pl.id }, (res) => {
          if (res?.ended) return `“${trunc(pl.name, 30)}” is empty.`;
          const cur = currentEntry(res.state);
          const title = cur?.item ? itemLine(cur.item).title : '';
          return title ? `▶ ${trunc(title, 40)}` : `Playing “${trunc(pl.name, 30)}”`;
        });
        if (res?.state?.queue?.isPlaying) nudgePlayback();
      } else {
        const item = pl.items?.[clamp(ui.trackIndex, 0, Math.max(0, (pl.items?.length || 1) - 1))];
        if (!item) return;
        const res = await runOp('queue:set', { playlistId: pl.id, startItemId: item.id }, `▶ ${trunc(itemLine(item).title, 40)}`);
        if (res?.state?.queue?.isPlaying) nudgePlayback();
      }
    }

    async function togglePlayback() {
      if (!state) return;
      const playing = Boolean(state?.queue?.isPlaying);
      await runOp('queue:setPlaying', { playing: !playing }, playing ? '❚❚ Paused' : '▶ Playing');
    }

    async function changeVolume(delta) {
      if (!state) return;
      const current = Math.round((Number(state?.settings?.volume ?? 0.8) || 0) * 100);
      const next = clamp(current + delta, 0, 100);
      if (next === current) return;
      await runOp('settings:setVolume', { volume: next / 100 }, `Volume ${next}%`);
    }

    async function submitInput(m) {
      const value = m.value.trim();
      if (!value) return;
      const onSubmit = m.onSubmit;
      ui.modal = null;
      render();
      if (onSubmit) await onSubmit(value);
    }

    async function submitCreatePlaylist(name) {
      await runOp('playlist:create', { name }, `Created playlist “${trunc(name, 34)}”`);
      const playlists = state?.playlists || [];
      const createdIndex = playlists.findIndex((p) => p.name === name);
      if (createdIndex >= 0) {
        ui.playlistIndex = createdIndex;
        ui.trackIndex = 0;
      }
      render();
    }

    function openImportDialog() {
      openInputModal('Import file', 'Enter import', async (value) => {
        const pl = selectedPlaylist();
        try {
          const result = await importFile(client, value, { playlistId: pl?.id, mode: 'merge' });
          await refresh();
          if (result.type === 'json') {
            const bits = [];
            if (result.addedPlaylists) bits.push(`added ${result.addedPlaylists} playlist${result.addedPlaylists === 1 ? '' : 's'}`);
            if (result.mergedPlaylists) bits.push(`merged ${result.mergedPlaylists} playlist${result.mergedPlaylists === 1 ? '' : 's'}`);
            if (result.addedTracks) bits.push(`added ${result.addedTracks} song${result.addedTracks === 1 ? '' : 's'}`);
            if (result.skippedTracks) bits.push(`${result.skippedTracks} already there`);
            toast(`Imported ${trunc(result.file, 24)}: ${bits.length ? bits.join(', ') : 'no new songs'}`);
          } else if (result.added > 0) {
            toast(`Added “${trunc(result.title, 24)}” to “${trunc(result.playlist, 24)}”`);
          } else {
            toast(`“${trunc(result.title, 24)}” is already in “${trunc(result.playlist, 24)}”`, 'error');
          }
        } catch (err) {
          toast(err?.message || 'Import failed.', 'error');
        }
      }, {
        placeholder: 'Drag a file here or type its path',
        footnote: 'JSON export, or audio/video into the selected playlist · Enter import · Esc cancel',
      });
    }

    function onKeypress(str, key = {}) {
      if (closed) return;
      const name = key.name || '';
      const ch = str && str.length === 1 ? str : (name === 'space' ? ' ' : '');
      if (key.ctrl && name === 'c') {
        quit();
        return;
      }
      const m = ui.modal;
      if (m) {
        if (m.type === 'help') {
          ui.modal = null;
          render();
          return;
        }
        if (m.type === 'input') {
          const value = String(m.value ?? '');
          if (!Number.isFinite(m.cursor)) m.cursor = value.length;
          m.cursor = clamp(m.cursor, 0, value.length);
          if (name === 'escape') {
            ui.modal = null;
            render();
          } else if (name === 'return' || name === 'enter') {
            submitInput(m).catch((err) => toast(err?.message || 'Failed', 'error'));
          } else if (key.ctrl && name === 'u') {
            m.value = '';
            m.cursor = 0;
            touchCaret();
            render();
          } else if (name === 'left') {
            m.cursor = Math.max(0, m.cursor - 1);
            touchCaret();
            render();
          } else if (name === 'right') {
            m.cursor = Math.min(value.length, m.cursor + 1);
            touchCaret();
            render();
          } else if (name === 'home') {
            m.cursor = 0;
            touchCaret();
            render();
          } else if (name === 'end') {
            m.cursor = value.length;
            touchCaret();
            render();
          } else if (name === 'backspace') {
            if (m.cursor > 0) {
              m.value = value.slice(0, m.cursor - 1) + value.slice(m.cursor);
              m.cursor -= 1;
            }
            touchCaret();
            render();
          } else if (name === 'delete') {
            if (m.cursor < value.length) {
              m.value = value.slice(0, m.cursor) + value.slice(m.cursor + 1);
            }
            touchCaret();
            render();
          } else if (!key.ctrl && !key.meta && typeof str === 'string' && str) {
            const raw = name === 'space' ? ' ' : str;
            const text = [...raw].filter((c) => c >= ' ' && c !== '\x7f').join('');
            if (text) {
              const next = insertTextAt(value, m.cursor, text);
              m.value = next.value;
              m.cursor = next.cursor;
              touchCaret();
              render();
            }
          }
          return;
        }
        if (m.type === 'search') {
          const query = String(m.query ?? '');
          if (!Number.isFinite(m.cursor)) m.cursor = query.length;
          m.cursor = clamp(m.cursor, 0, query.length);
          if (name === 'escape') {
            ui.modal = null;
            render();
            return;
          }
          if (name === 'up') {
            if (m.flat.length) m.index = wrapIndex(m.index - 1, m.flat.length);
            render();
            return;
          }
          if (name === 'down') {
            if (m.flat.length) m.index = wrapIndex(m.index + 1, m.flat.length);
            render();
            return;
          }
          if (name === 'pageup') {
            if (m.flat.length) m.index = clamp(m.index - 8, 0, m.flat.length - 1);
            render();
            return;
          }
          if (name === 'pagedown') {
            if (m.flat.length) m.index = clamp(m.index + 8, 0, m.flat.length - 1);
            render();
            return;
          }
          if (name === 'tab') {
            const i = SEARCH_SCOPES.indexOf(m.source);
            m.source = SEARCH_SCOPES[(i + 1) % SEARCH_SCOPES.length];
            resetSearchResults(m);
            touchCaret();
            render();
            return;
          }
          if (name === 'return' || name === 'enter') {
            if (m.loading) return;
            if (m.results === null) runSearch().catch((err) => toast(err?.message || 'Search failed', 'error'));
            else playSearchSelection().catch((err) => toast(err?.message || 'Playback failed', 'error'));
            return;
          }
          if (key.ctrl && name === 'a') {
            addSearchSelection().catch((err) => toast(err?.message || 'Add failed', 'error'));
            return;
          }
          if (key.ctrl && name === 'u') {
            m.query = '';
            m.cursor = 0;
            resetSearchResults(m);
            touchCaret();
            render();
            return;
          }
          if (name === 'left') {
            m.cursor = Math.max(0, m.cursor - 1);
            touchCaret();
            render();
            return;
          }
          if (name === 'right') {
            m.cursor = Math.min(query.length, m.cursor + 1);
            touchCaret();
            render();
            return;
          }
          if (name === 'home') {
            m.cursor = 0;
            touchCaret();
            render();
            return;
          }
          if (name === 'end') {
            m.cursor = query.length;
            touchCaret();
            render();
            return;
          }
          if (name === 'backspace') {
            if (m.cursor > 0) {
              m.query = query.slice(0, m.cursor - 1) + query.slice(m.cursor);
              m.cursor -= 1;
              resetSearchResults(m);
            }
            touchCaret();
            render();
            return;
          }
          if (name === 'delete') {
            if (m.cursor < query.length) {
              m.query = query.slice(0, m.cursor) + query.slice(m.cursor + 1);
              resetSearchResults(m);
            }
            touchCaret();
            render();
            return;
          }
          if (!key.ctrl && !key.meta && typeof str === 'string' && str) {
            const raw = name === 'space' ? ' ' : str;
            const text = [...raw].filter((c) => c >= ' ' && c !== '\x7f').join('');
            if (text) {
              const next = insertTextAt(query, m.cursor, text);
              m.query = next.value;
              m.cursor = next.cursor;
              resetSearchResults(m);
              touchCaret();
              render();
            }
          }
          return;
        }
      }

      if (name === 'q' || ch === 'q') {
        quit();
        return;
      }
      if (ch === '?' || name === '?') {
        openHelp();
        return;
      }
      if (name === 'up' || ch === 'k') {
        moveSelection(-1);
        return;
      }
      if (name === 'down' || ch === 'j') {
        moveSelection(1);
        return;
      }
      if (name === 'home') {
        if (ui.view === 'queue') ui.queueIndex = 0;
        else if (ui.focus === 'sidebar') ui.playlistIndex = 0;
        else { ui.trackIndex = 0; ui.trackScroll = 0; }
        render();
        return;
      }
      if (name === 'end') {
        if (ui.view === 'queue') ui.queueIndex = Math.max(0, queueEntries(state).length - 1);
        else if (ui.focus === 'sidebar') ui.playlistIndex = Math.max(0, (state?.playlists || []).length - 1);
        else { const len = selectedPlaylist()?.items?.length || 0; ui.trackIndex = Math.max(0, len - 1); ui.trackScroll = 0; }
        render();
        return;
      }
      if (name === 'tab') {
        if (ui.view === 'library' && Math.max(40, ui.cols) >= 64) {
          ui.focus = ui.focus === 'sidebar' ? 'main' : 'sidebar';
          render();
        }
        return;
      }
      if (name === 'left' || ch === 'h') {
        if (ui.view === 'library' && Math.max(40, ui.cols) >= 64) ui.focus = 'sidebar';
        else if (ui.view === 'library') ui.focus = 'main';
        render();
        return;
      }
      if (name === 'right' || ch === 'l') {
        if (ui.view === 'library') ui.focus = 'main';
        render();
        return;
      }
      if (ch === '1') {
        ui.view = 'library';
        render();
        return;
      }
      if (ch === '2') {
        ui.view = 'queue';
        const currentIndex = queueEntries(state).findIndex((e) => e.current);
        if (currentIndex >= 0) ui.queueIndex = currentIndex;
        render();
        return;
      }
      if (name === 'return' || name === 'enter') {
        enterSelection().catch((err) => toast(err?.message || 'Playback failed', 'error'));
        return;
      }
      if (name === 'space') {
        togglePlayback().catch((err) => toast(err?.message || 'Failed', 'error'));
        return;
      }
      if (ch === 'n') {
        runOp('queue:next', { manual: true }, (res) => {
          const cur = currentEntry(res.state);
          return cur?.item ? `▶ ${trunc(itemLine(cur.item).title, 40)}` : 'Queue ended';
        }).catch(() => {});
        return;
      }
      if (ch === 'p') {
        runOp('queue:prev', {}, (res) => {
          const cur = currentEntry(res.state);
          return cur?.item ? `▶ ${trunc(itemLine(cur.item).title, 40)}` : 'No previous track';
        }).catch(() => {});
        return;
      }
      if (ch === '+' || ch === '=') {
        changeVolume(5).catch(() => {});
        return;
      }
      if (ch === '-' || ch === '_') {
        changeVolume(-5).catch(() => {});
        return;
      }
      if (ch === 'r') {
        runOp('radio:start', { limit: 15 }, 'My radio started')
          .then((res) => { if (res?.state?.queue?.isPlaying) nudgePlayback(); })
          .catch(() => {});
        return;
      }
      if (ch === 's') {
        runOp('queue:toggleShuffle', {}, (res) => `Shuffle ${res.state?.queue?.shuffle ? 'on' : 'off'}`).catch(() => {});
        return;
      }
      if (ch === 't') {
        runOp('queue:cycleRepeat', {}, (res) => `Repeat: ${res.state?.queue?.repeat || 'off'}`).catch(() => {});
        return;
      }
      if (ch === 'c') {
        openInputModal('New playlist', 'Enter save', (value) => submitCreatePlaylist(value));
        return;
      }
      if (ch === 'i') {
        openImportDialog();
        return;
      }
      if (ch === '/') {
        openSearch();
        return;
      }
      if (ch === 'u') {
        openConnect();
        return;
      }
      if (ch === 'o') {
        openPlayer();
        return;
      }
      if (ch === 'R') {
        refresh().catch(() => {});
      }
    }

    function onResize() {
      ui.cols = process.stdout.columns || 100;
      ui.rows = process.stdout.rows || 30;
      render();
    }

    function tick() {
      if (closed) return;
      let dirty = false;
      if (ui.toast && Date.now() >= ui.toast.until) {
        ui.toast = null;
        dirty = true;
      }
      const now = Date.now();
      if ((ui.modal?.type === 'input' || ui.modal?.type === 'search') && now - ui.caretToggleAt >= 500) {
        ui.caretOn = !ui.caretOn;
        ui.caretToggleAt = now;
        dirty = true;
      }
      if (ui.modal?.type === 'search' && ui.modal.loading) {
        ui.spinner += 1;
        dirty = true;
      }
      if (dirty) render();
    }

    let refreshTimer = null;
    let playbackTimer = null;
    let tickTimer = null;
    const onSignal = () => quit();

    function quit() {
      if (closed) return;
      closed = true;
      if (refreshTimer) clearInterval(refreshTimer);
      if (playbackTimer) clearInterval(playbackTimer);
      if (tickTimer) clearInterval(tickTimer);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      process.stdin.off('keypress', onKeypress);
      process.stdout.off('resize', onResize);
      try {
        process.stdin.setRawMode(false);
      } catch {
        // The terminal was already closed.
      }
      process.stdin.pause();
      process.stdout.write(`${ESC}[?7h${ESC}[?25h${ESC}[?1049l`);
      if (local) {
        try {
          local.stop();
        } catch {
          // The local server already stopped.
        }
      }
      resolve();
    }

    process.stdout.write(`${ESC}[?1049h${ESC}[?25l${ESC}[?7l`);
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('keypress', onKeypress);
    process.stdout.on('resize', onResize);
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    watchLocal(local);

    refreshTimer = setInterval(() => {
      refresh().catch(() => {});
    }, 2000);
    playbackTimer = setInterval(() => {
      refreshPlayback().catch(() => {});
    }, 1000);
    tickTimer = setInterval(tick, 200);
    refresh().catch(() => {});
  });
}
