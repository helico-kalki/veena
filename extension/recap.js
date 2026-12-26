import { LOGO_SVG, icon, esc, coreCall, openPlayer, applyAppearance } from './ui-shared.js';

if (globalThis.browser && !globalThis.chrome) globalThis.chrome = globalThis.browser;

const $ = (id) => document.getElementById(id);

const SOURCE_COLORS = {
  ytmusic: '#ff3d8b',
  youtube: '#ff6b6b',
  soundcloud: '#ff9a3d',
  spotify: '#1ed760',
  audio: '#8b6bff',
  video: '#3ab7ff',
  other: '#22c55e',
};
const FALLBACK_COLORS = ['#ff3d8b', '#ff9a3d', '#7b5cff', '#3ab7ff', '#22c55e', '#f472b6'];
const CONFETTI_COLORS = ['#ff9a3d', '#ff3d8b', '#7b5cff', '#3ab7ff', '#22c55e', '#ffd166'];

let stats = null;
let period = 'year';
let slides = [];
let slideIndex = 0;
let toastTimer = null;

const nf = new Intl.NumberFormat('en-US');
const fmtInt = (n) => nf.format(Math.max(0, Math.round(Number(n) || 0)));

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function safeUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
}

// YouTube's hqdefault/sddefault thumbnails are 4:3 with letterbox bars; crop them in CSS.
function isLetterboxed(url) {
  return Boolean(url && /(?:i\.ytimg\.com|img\.youtube\.com)\/vi(?:_webp)?\/[^/]+\/(?:hqdefault|sddefault)/i.test(url));
}

function pctLabel(share) {
  const rounded = Math.round((Number(share) || 0) * 100);
  if (rounded === 0 && Number(share) > 0) return '&lt;1%';
  return `${rounded}%`;
}

function pctPlain(share) {
  const rounded = Math.round((Number(share) || 0) * 100);
  if (rounded === 0 && Number(share) > 0) return '<1%';
  return `${rounded}%`;
}

function fmtShort(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return `${Math.round(s)} sec`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  const h = s / 3600;
  return `${h >= 10 ? Math.round(h) : h.toFixed(1)} hr`;
}

function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s === 0) return '0 min';
  if (s < 60) return `${s} sec`;
  const totalMin = Math.floor(s / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h} hr ${m} min` : `${h} hr`;
  return `${m} min`;
}

function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const letters = words
    .slice(0, 2)
    .map((w) => [...w][0] || '')
    .join('');
  return letters.toUpperCase() || '?';
}

function hourText(hour) {
  const h = ((Number(hour) || 0) + 24) % 24;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${h < 12 ? 'AM' : 'PM'}`;
}

function fmtDayLabel(date) {
  if (!date) return '';
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function safeClass(x) {
  return String(x).replace(/[^a-z0-9_-]/gi, '');
}

function coverArt(url, iconName = 'music', cls = '') {
  const u = safeUrl(url);
  const lb = isLetterboxed(u) ? ' class="lb"' : '';
  return `<div class="cover-art ${cls}">${icon(iconName)}${u ? `<img${lb} data-fallback src="${esc(u)}" alt="" loading="lazy">` : ''}</div>`;
}

function avatar(thumb, name, size = '') {
  const u = safeUrl(thumb);
  const lb = isLetterboxed(u) ? ' class="lb"' : '';
  const ringCls = size === 'xl' ? 'xl' : '';
  const avCls = size === 'sm' ? 'sm' : '';
  return `<div class="avatar-ring ${ringCls}"><div class="avatar ${avCls}">${u ? `<img${lb} data-fallback src="${esc(u)}" alt="" loading="lazy">` : ''}<span class="avatar-fallback">${esc(initials(name))}</span></div></div>`;
}

function eyebrow(text, iconName = '') {
  return `<div class="eyebrow reveal" style="--i:0">${iconName ? icon(iconName) : ''}<span>${esc(text)}</span></div>`;
}

function makeSlide(id, label, inner) {
  return { id, label, html: `<div class="slide s-${safeClass(id)}" data-slide="${safeClass(id)}">${inner}</div>` };
}

// ---------------------------------------------------------------------------
// Slide builders (with plays)
// ---------------------------------------------------------------------------

function ringSvg() {
  return `<svg viewBox="0 0 320 320" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="ring-g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#5eead4"/><stop offset="0.5" stop-color="#3ab7ff"/><stop offset="1" stop-color="#7b5cff"/>
      </linearGradient>
    </defs>
    <circle cx="160" cy="160" r="132" stroke="url(#ring-g)" stroke-opacity="0.32" stroke-width="1.5"/>
    <circle cx="160" cy="160" r="132" stroke="url(#ring-g)" stroke-width="2.5" stroke-dasharray="4 14" stroke-linecap="round"/>
    <circle cx="160" cy="160" r="102" stroke="url(#ring-g)" stroke-opacity="0.5" stroke-width="1.5" stroke-dasharray="62 24"/>
    <circle cx="160" cy="160" r="72" stroke="rgba(255,255,255,0.18)" stroke-width="1"/>
  </svg>`;
}

function periodLine(s) {
  if (s.period === 'year') return `${s.year} · Your year in music`;
  if (s.period === 'month') return 'Last 30 days · Fresh recap';
  return 'All time · Every listen so far';
}

function coverSlide(s) {
  const t = s.totals;
  const pool = [...s.topTracks.map((x) => x.thumbnail), ...(s.library?.artists || []).map((a) => a.thumbnail)]
    .map(safeUrl)
    .filter(Boolean);
  const thumbs = [...new Set(pool)].slice(0, 4);
  while (thumbs.length < 4) thumbs.push(null);
  const tiles = thumbs
    .map((u, i) => {
      const lb = isLetterboxed(u) ? ' class="lb"' : '';
      return `<div class="cover-tile t${i + 1}">${icon('music')}${u ? `<img${lb} data-fallback src="${esc(u)}" alt="" loading="lazy">` : ''}</div>`;
    })
    .join('');
  const inner = `
    <div class="cover-halo" aria-hidden="true"></div>
    <div class="cover-top">
      <span class="cover-badge reveal" style="--i:0">${icon('rewind')}<span>Veena Recap · ${esc(s.periodLabel)}</span></span>
    </div>
    <div class="cover-art-stack reveal" style="--i:1" aria-hidden="true">${tiles}</div>
    <div class="cover-lower">
      <h1 class="cover-title reveal" style="--i:2">Veena<br><span class="grad-text">Recap</span></h1>
      <div class="cover-period reveal" style="--i:3">${icon('clock')}<span>${esc(periodLine(s))}</span></div>
      <div class="cover-summary reveal" style="--i:4">
        <div class="stat"><b>${esc(fmtShort(t.seconds))}</b><span>listened</span></div>
        <div class="stat"><b>${fmtInt(t.plays)}</b><span>${plural(t.plays, 'play', 'plays')}</span></div>
        <div class="stat"><b>${fmtInt(t.uniqueArtists)}</b><span>${plural(t.uniqueArtists, 'artist', 'artists')}</span></div>
      </div>
      <button class="btn primary wide reveal" style="--i:5" type="button" data-action="next"><span>Start the story</span>${icon('next')}</button>
    </div>
  `;
  return makeSlide('cover', 'Intro', inner);
}

function minutesSlide(s) {
  const t = s.totals;
  const useSeconds = t.seconds > 0 && t.seconds < 60;
  const big = useSeconds ? Math.round(t.seconds) : t.minutes;
  const unit = useSeconds ? 'seconds' : 'minutes';
  const hrLine = useSeconds ? `${Math.round(t.seconds)} sec` : `${t.hours} hr ${t.minutesPart} min`;
  const songs = Math.max(1, Number(t.songEquivalent) || 0);
  const sub = `${fmtInt(t.plays)} ${plural(t.plays, 'play', 'plays')} across ${fmtInt(t.uniqueDays)} ${plural(t.uniqueDays, 'day', 'days')}. ${fmtInt(t.uniqueTracks)} ${plural(t.uniqueTracks, 'track', 'tracks')} and ${fmtInt(t.uniqueArtists)} ${plural(t.uniqueArtists, 'artist', 'artists')} made the cut.`;
  const inner = `
    <div class="slide-head">
      ${eyebrow('Listening time', 'clock')}
      <h1 class="slide-title reveal" style="--i:1">Time well <span class="grad-text">spent</span></h1>
    </div>
    <div class="minutes-hero">
      <div class="minutes-ring" aria-hidden="true">${ringSvg()}</div>
      <div class="big-number-row reveal" style="--i:3">
        <span class="big-number" data-count="${Math.max(0, big)}">0</span>
        <span class="big-unit">${unit}</span>
      </div>
      <p class="minutes-sub reveal" style="--i:4">${esc(sub)}</p>
    </div>
    <div class="minutes-facts reveal" style="--i:5">
      <div class="fact"><span>That's</span><b>${esc(hrLine)}</b><i>of nonstop music</i></div>
      <div class="fact"><span>About</span><b>${fmtInt(songs)} ${plural(songs, 'song', 'songs')}</b><i>at 3 minutes each</i></div>
    </div>
  `;
  return makeSlide('minutes', 'Minutes', inner);
}

function tracksSlide(s) {
  const list = s.topTracks || [];
  if (!list.length) return null;
  const maxPlays = Math.max(...list.map((t) => Number(t.plays) || 0), 1);
  const rows = list
    .map((t, i) => {
      const pct = Math.max(8, Math.min(100, Math.round(((Number(t.plays) || 0) / maxPlays) * 100)));
      return `<div class="t-row reveal ${i === 0 ? 'top' : ''}" style="--i:${i + 2}">
        <span class="t-rank">${String(i + 1).padStart(2, '0')}</span>
        ${coverArt(t.thumbnail, 'music', 't-art')}
        <div class="t-main">
          <div class="t-title">${esc(t.title)}</div>
          <div class="t-artist">${esc(t.artist)} · ${esc(t.sourceLabel)}</div>
          <div class="t-bar"><span data-bar="${pct}"></span></div>
        </div>
        <div class="t-right"><span class="t-plays">${fmtInt(t.plays)} ${plural(t.plays, 'play', 'plays')}</span></div>
      </div>`;
    })
    .join('');
  const inner = `
    <div class="slide-head">
      ${eyebrow('Top tracks', 'music')}
      <h1 class="slide-title reveal" style="--i:1">On <span class="grad-text">repeat</span></h1>
    </div>
    <div class="track-list">${rows}</div>
  `;
  return makeSlide('tracks', 'Top tracks', inner);
}

function artistsSlide(s) {
  const list = s.topArtists || [];
  if (!list.length) return null;
  const top = list[0];
  const maxPlays = Math.max(...list.map((a) => Number(a.plays) || 0), 1);
  const rest = list
    .slice(1)
    .map((a, idx) => {
      const pct = Math.max(8, Math.min(100, Math.round(((Number(a.plays) || 0) / maxPlays) * 100)));
      return `<div class="a-row reveal" style="--i:${idx + 4}">
        <span class="a-rank">${idx + 2}</span>
        ${avatar(a.thumbnail, a.name, 'sm')}
        <div class="a-main">
          <div class="a-name">${esc(a.name)}</div>
          <div class="a-bar"><span data-bar="${pct}"></span></div>
        </div>
        <span class="a-plays">${fmtInt(a.plays)} ${plural(a.plays, 'play', 'plays')}</span>
      </div>`;
    })
    .join('');
  const inner = `
    <div class="slide-head">
      ${eyebrow('Top artists', 'sparkle')}
      <h1 class="slide-title reveal" style="--i:1">The voices of <span class="grad-text">your year</span></h1>
    </div>
    <div class="artist-hero reveal" style="--i:2">
      ${avatar(top.thumbnail, top.name, 'xl')}
      <div class="artist-hero-name">${esc(top.name)}</div>
      <div class="artist-hero-meta">${fmtInt(top.plays)} ${plural(top.plays, 'play', 'plays')} · ${fmtInt(top.tracks)} ${plural(top.tracks, 'track', 'tracks')}</div>
      ${top.topTrack ? `<div class="artist-top-track">${icon('music')}<span>Top track</span><b>${esc(top.topTrack)}</b></div>` : ''}
    </div>
    ${rest ? `<div class="artist-list">${rest}</div>` : ''}
  `;
  return makeSlide('artists', 'Top artists', inner);
}

function sourcesSlide(s) {
  const list = s.sources || [];
  if (!list.length) return null;
  const useSeconds = Number(s.totals?.seconds) > 0;
  const weights = list.map((src) => (useSeconds ? Number(src.seconds) || 0 : Number(src.plays) || 0));
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const shares = weights.map((w) => w / totalW);
  const colorOf = (key, i) => SOURCE_COLORS[key] || FALLBACK_COLORS[i % FALLBACK_COLORS.length];
  let acc = 0;
  const stops = list.map((src, i) => {
    const start = acc;
    acc += shares[i];
    return `${colorOf(src.key, i)} ${(start * 100).toFixed(2)}% ${(acc * 100).toFixed(2)}%`;
  });
  const top = list[0];
  const rows = list
    .slice(0, 5)
    .map((src, i) => {
      const col = colorOf(src.key, i);
      return `<div class="src-row reveal" style="--i:${i + 2}">
        <span class="src-dot" style="background:${col}; color:${col}"></span>
        <div class="src-info">
          <div class="src-name">${esc(src.label)}</div>
          <div class="src-meta">${esc(fmtShort(src.seconds))} · ${fmtInt(src.plays)} ${plural(src.plays, 'play', 'plays')}</div>
        </div>
        <span class="src-pct">${pctLabel(shares[i])}</span>
      </div>`;
    })
    .join('');
  const inner = `
    <div class="slide-head">
      ${eyebrow('Your sound', 'list')}
      <h1 class="slide-title reveal" style="--i:1">Where it <span class="grad-text">came from</span></h1>
    </div>
    <div class="sources-body">
      <div class="donut-wrap reveal" style="--i:2">
        <div class="donut" style="background: conic-gradient(${stops.join(', ')})"></div>
        <div class="donut-hole">
          <div class="donut-pct">${pctLabel(shares[0])}</div>
          <div class="donut-label">${esc(top.label)}</div>
        </div>
      </div>
      <div class="src-list">${rows}</div>
    </div>
  `;
  return makeSlide('sources', 'Your sound', inner);
}

function playlistSlide(s) {
  const list = s.topPlaylists || [];
  if (!list.length) return null;
  const top = list[0];
  const thumbs = (top.thumbs || []).map(safeUrl).filter(Boolean).slice(0, 4);
  while (thumbs.length < 4) thumbs.push(null);
  const cells = thumbs.map((u) => coverArt(u, 'music')).join('');
  const other = list.slice(1, 4);
  const inner = `
    <div class="slide-head">
      ${eyebrow('Your playlist', 'queue')}
      <h1 class="slide-title reveal" style="--i:1">Your <span class="grad-text">home base</span></h1>
    </div>
    <div class="playlist-body">
      <div class="mosaic reveal" style="--i:2" aria-hidden="true">${cells}</div>
      <span class="playlist-badge reveal" style="--i:3">${icon('heart')}<span>Most played playlist</span></span>
      <div class="playlist-name reveal" style="--i:4">${esc(top.name)}</div>
      <div class="playlist-stats reveal" style="--i:5">
        <div class="playlist-stat"><b>${fmtInt(top.plays)}</b><span>${plural(top.plays, 'play', 'plays')}</span></div>
        <div class="playlist-stat"><b>${esc(fmtShort(top.seconds))}</b><span>listened</span></div>
        <div class="playlist-stat"><b>${fmtInt(top.tracks)}</b><span>${plural(top.tracks, 'track', 'tracks')}</span></div>
      </div>
      ${
        other.length
          ? `<div class="playlist-others reveal" style="--i:6"><span class="also">Also in rotation</span>${other
              .map((p) => `<span class="playlist-chip">${esc(p.name)} · ${fmtInt(p.plays)} ${plural(p.plays, 'play', 'plays')}</span>`)
              .join('')}</div>`
          : ''
      }
    </div>
  `;
  return makeSlide('playlist', 'Top playlist', inner);
}

function clockSlide(s) {
  const hourly = Array.from({ length: 24 }, (_, h) => Number(s.hourly?.[h]) || 0);
  const maxV = Math.max(...hourly, 1);
  const peak = ((Number(s.peakHour) || 0) % 24 + 24) % 24;
  const bars = hourly
    .map((v, h) => {
      const pct = v > 0 ? Math.max(6, Math.round((v / maxV) * 100)) : 3;
      return `<div class="hour-col ${h === peak ? 'peak' : ''}" title="${esc(hourText(h))}"><div class="hour-bar" data-h="${pct}"></div></div>`;
    })
    .join('');
  const persona = s.persona || { title: 'Music lover', blurb: 'You found your sound this year.' };
  const article = /^[aeiou]/i.test(persona.title) ? 'an' : 'a';
  const factDay = s.topDay?.date ? fmtDayLabel(s.topDay.date) : s.topWeekday || '—';
  const dayNote = s.topDay ? `${fmtShort(s.topDay.seconds)} listened` : 'most active weekday';
  const inner = `
    <div class="slide-head">
      ${eyebrow('Listening clock', 'clock')}
      <h1 class="slide-title reveal" style="--i:1">You're ${article} <span class="grad-text">${esc(persona.title)}</span></h1>
      <p class="persona-blurb reveal" style="--i:2">${esc(persona.blurb)}</p>
    </div>
    <div class="clock-body">
      <div class="clock-chart reveal" style="--i:3" aria-hidden="true">${bars}</div>
      <div class="clock-axis reveal" style="--i:4"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>
      <div class="clock-facts reveal" style="--i:5">
        <div class="fact"><span>Peak hour</span><b>${esc(s.peakHourLabel || hourText(peak))}</b><i>when you press play most</i></div>
        <div class="fact"><span>Busiest day</span><b>${esc(factDay)}</b><i>${esc(dayNote)}</i></div>
      </div>
      <div class="clock-days reveal" style="--i:6">Music on ${fmtInt(s.totals.uniqueDays)} ${plural(s.totals.uniqueDays, 'day', 'days')} ${s.period === 'all' ? 'so far' : `in ${esc(String(s.periodLabel))}`}</div>
    </div>
  `;
  return makeSlide('clock', 'Listening clock', inner);
}

function recapSlide(s) {
  const t = s.totals;
  const topTrack = s.topTracks?.[0];
  const topArtist = s.topArtists?.[0];
  const topSource = s.sources?.[0];
  const useSeconds = t.seconds > 0 && t.seconds < 60;
  const big = useSeconds ? Math.round(t.seconds) : t.minutes;
  const unitShort = useSeconds ? 'sec' : 'min';
  const confetti = Array.from({ length: 18 }, (_, i) => {
    const left = (i * 37 + 11) % 100;
    const delay = ((i * 13) % 10) / 2.2;
    const dur = 2.8 + ((i * 7) % 10) / 5;
    const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    const round = i % 3 === 0 ? ' round' : '';
    return `<span class="confetti-piece${round}" style="left:${left}%; background:${color}; animation-delay:${delay.toFixed(2)}s; animation-duration:${dur.toFixed(2)}s;"></span>`;
  }).join('');
  const inner = `
    <div class="confetti" aria-hidden="true">${confetti}</div>
    <div class="slide-head">
      ${eyebrow('The wrap-up', 'sparkle')}
      <h1 class="slide-title reveal" style="--i:1">That's a <span class="grad-text">wrap</span></h1>
    </div>
    <div class="recap-body">
      ${
        topTrack
          ? `<div class="recap-card reveal" style="--i:2">
              ${coverArt(topTrack.thumbnail, 'music', 'recap-art')}
              <div class="recap-main">
                <div class="recap-kicker">Your top track</div>
                <div class="recap-title">${esc(topTrack.title)}</div>
                <div class="recap-artist">${esc(topTrack.artist)}</div>
              </div>
              <span class="recap-plays">${fmtInt(topTrack.plays)} ${plural(topTrack.plays, 'play', 'plays')}</span>
            </div>`
          : ''
      }
      <div class="recap-grid reveal" style="--i:3">
        <div class="recap-tile"><span>Minutes</span><b>${fmtInt(big)} ${unitShort}</b></div>
        <div class="recap-tile"><span>Plays</span><b>${fmtInt(t.plays)}</b></div>
        <div class="recap-tile"><span>Artists</span><b>${fmtInt(t.uniqueArtists)}</b></div>
        <div class="recap-tile"><span>Days</span><b>${fmtInt(t.uniqueDays)}</b></div>
      </div>
      <div class="recap-chips reveal" style="--i:4">
        ${topArtist ? `<span class="recap-chip">${icon('heart')}<span>Top artist</span> <b>${esc(topArtist.name)}</b></span>` : ''}
        ${topSource ? `<span class="recap-chip">${icon('music')}<span>Top source</span> <b>${esc(topSource.label)}</b></span>` : ''}
      </div>
      <div class="recap-actions reveal" style="--i:5">
        <button class="btn primary wide" type="button" data-action="player">${icon('play')}<span>Open player</span></button>
        <div class="recap-actions-row">
          <button class="btn glass" type="button" data-action="copy">${icon('copy')}<span>Copy recap</span></button>
          <button class="btn glass" type="button" data-action="replay">${icon('repeat')}<span>Replay</span></button>
        </div>
      </div>
      <div class="recap-foot reveal" style="--i:6">Veena Recap · ${esc(s.periodLabel)}</div>
    </div>
  `;
  return makeSlide('recap', 'Wrap-up', inner);
}

// ---------------------------------------------------------------------------
// Slide builders (no plays yet)
// ---------------------------------------------------------------------------

function librarySlide(s) {
  const lib = s.library || {};
  const tracks = Number(lib.tracks) || 0;
  const hasLib = tracks > 0;
  const topSource = lib.sources?.[0]?.label || '—';
  const artists = (lib.artists || []).slice(0, 3);
  const when =
    s?.period === 'year' ? `in ${s.year}` : s?.period === 'month' ? 'in the last 30 days' : '';
  const sub = hasLib
    ? `No plays ${when || 'yet'}. Press play in the player, and your top tracks, artists and minutes will show up here.`
    : 'Add music from YouTube Music, SoundCloud, or any page with audio. Press play, and Veena Recap fills itself in.';
  const inner = `
    <div class="lib-body">
      <div class="empty-stack">
        <span class="lib-badge reveal" style="--i:0">${icon('rewind')}<span>Recap · ${esc(s.periodLabel)}</span></span>
        <div>
          <h1 class="slide-title reveal" style="--i:1">${hasLib ? 'Your Recap is <span class="grad-text">warming up</span>' : 'Your story <span class="grad-text">starts here</span>'}</h1>
          <p class="slide-sub reveal" style="--i:2">${esc(sub)}</p>
        </div>
        <div class="lib-stats reveal" style="--i:3">
          <div class="lib-stat"><b>${fmtInt(tracks)}</b><span>tracks in library</span></div>
          <div class="lib-stat"><b>${fmtInt(lib.playlists || 0)}</b><span>${plural(lib.playlists || 0, 'playlist', 'playlists')}</span></div>
          <div class="lib-stat"><b>${esc(fmtShort(lib.seconds || 0))}</b><span>of music saved</span></div>
          <div class="lib-stat"><b>${esc(topSource)}</b><span>top source</span></div>
        </div>
        ${
          artists.length
            ? `<div class="lib-artists reveal" style="--i:4">
                <div class="lib-artists-label">Artists in your library</div>
                ${artists
                  .map(
                    (a) => `<div class="lib-artist-row">${avatar(a.thumbnail, a.name, 'sm')}<span class="lib-artist-name">${esc(a.name)}</span><span class="lib-artist-meta">${fmtInt(a.tracks)} ${plural(a.tracks, 'track', 'tracks')}</span></div>`
                  )
                  .join('')}
              </div>`
            : ''
        }
        <div class="empty-cta reveal" style="--i:5">
          <button class="btn primary wide" type="button" data-action="player">${icon('play')}<span>Open the player</span></button>
        </div>
      </div>
    </div>
  `;
  return makeSlide('library', 'Your library', inner);
}

function howSlide() {
  const inner = `
    <div class="slide-head">
      ${eyebrow('How it works', 'info')}
      <h1 class="slide-title reveal" style="--i:1">Your recap, <span class="grad-text">your rules</span></h1>
    </div>
    <div class="how-body">
      <div class="how-step reveal" style="--i:2">
        <div class="how-icon">${icon('play')}</div>
        <div><b>Press play</b><p>Every track you play in Veena adds minutes, plays, artists and sources to your Recap.</p></div>
      </div>
      <div class="how-step reveal" style="--i:3">
        <div class="how-icon">${icon('sparkle')}</div>
        <div><b>Watch it build</b><p>Stats update after every listen. Switch between this year, last 30 days and all time at the top.</p></div>
      </div>
      <div class="how-step reveal" style="--i:4">
        <div class="how-icon">${icon('clock')}</div>
        <div><b>Your data stays local</b><p>Your listening history is saved on this device with your playlists. Reset it any time from the top bar.</p></div>
      </div>
      <div class="empty-cta reveal" style="--i:5">
        <button class="btn primary wide" type="button" data-action="player">${icon('play')}<span>Open the player</span></button>
        <button class="btn ghost" type="button" data-action="replay">${icon('repeat')}<span>Back to start</span></button>
      </div>
    </div>
  `;
  return makeSlide('how', 'How it works', inner);
}

function buildSlides(s) {
  if (!s || !s.hasPlays) {
    return [librarySlide(s), howSlide()].filter(Boolean);
  }
  return [
    coverSlide(s),
    minutesSlide(s),
    tracksSlide(s),
    artistsSlide(s),
    sourcesSlide(s),
    playlistSlide(s),
    clockSlide(s),
    recapSlide(s),
  ].filter(Boolean);
}

// ---------------------------------------------------------------------------
// Rendering, animation & chrome
// ---------------------------------------------------------------------------

function animateCount(el, target) {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || target <= 0) {
    el.textContent = fmtInt(target);
    return;
  }
  const start = performance.now();
  const dur = 950;
  const tick = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmtInt(target * eased);
    if (p < 1) requestAnimationFrame(tick);
    else el.textContent = fmtInt(target);
  };
  requestAnimationFrame(tick);
}

function renderSlide() {
  const stage = $('story-stage');
  const slide = slides[slideIndex];
  if (!slide) return;
  stage.innerHTML = slide.html;
  stage.scrollTop = 0;

  // Bind image fallbacks immediately, before the images finish loading.
  stage.querySelectorAll('img[data-fallback]').forEach((img) => {
    img.addEventListener('error', () => img.remove(), { once: true });
    if (img.complete && img.naturalWidth === 0) img.remove();
  });

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      stage.querySelectorAll('[data-bar]').forEach((el) => {
        const v = Math.max(0, Math.min(100, Number(el.dataset.bar) || 0));
        el.style.width = `${v}%`;
      });
      stage.querySelectorAll('[data-h]').forEach((el) => {
        const v = Math.max(0, Math.min(100, Number(el.dataset.h) || 0));
        el.style.height = `${v}%`;
      });
      stage.querySelectorAll('[data-count]').forEach((el) => animateCount(el, Number(el.dataset.count) || 0));
    });
  });
  updateChrome();
}

function updateChrome() {
  const bar = $('story-progress');
  if (bar.dataset.count !== String(slides.length)) {
    bar.dataset.count = String(slides.length);
    bar.innerHTML = slides
      .map(
        (s, i) =>
          `<button class="seg" type="button" data-goto="${i}" title="${esc(s.label || `Slide ${i + 1}`)}" aria-label="Slide ${i + 1}: ${esc(s.label || '')}"><span class="seg-fill"></span></button>`
      )
      .join('');
  }
  bar.querySelectorAll('.seg').forEach((seg, i) => {
    seg.classList.toggle('active', i === slideIndex);
    seg.classList.toggle('done', i < slideIndex);
    if (i === slideIndex) seg.setAttribute('aria-current', 'step');
    else seg.removeAttribute('aria-current');
  });
  $('story-counter').textContent = `${String(slideIndex + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
  $('nav-prev').disabled = slideIndex <= 0;
  $('nav-next').disabled = slideIndex >= slides.length - 1;
  const hint = $('story-hint');
  if (slides.length <= 1) hint.textContent = '';
  else if (slideIndex === slides.length - 1) hint.textContent = 'Press ← to go back, or replay the story';
  else hint.textContent = 'Use ← → keys or the arrows';

  const yearBtn = document.querySelector('#period-switch [data-period="year"]');
  if (yearBtn) yearBtn.textContent = String(stats?.year || new Date().getFullYear());
  document.querySelectorAll('#period-switch .period-btn').forEach((btn) => {
    const active = btn.dataset.period === period;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function goTo(index) {
  if (!slides.length) return;
  const next = Math.max(0, Math.min(slides.length - 1, index));
  if (next === slideIndex) return;
  slideIndex = next;
  renderSlide();
}

function showToast(text, kind = 'ok') {
  const el = $('toast');
  clearTimeout(toastTimer);
  el.className = `toast${kind === 'error' ? ' error' : ''}`;
  el.innerHTML = `${icon(kind === 'error' ? 'warning' : 'check')}<span>${esc(text)}</span>`;
  el.hidden = false;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function recapText(s) {
  const t = s.totals;
  const lines = [`My Veena Recap ${s.periodLabel}`];
  const useSeconds = t.seconds > 0 && t.seconds < 60;
  const time = useSeconds ? `${fmtInt(Math.round(t.seconds))} seconds` : `${fmtInt(t.minutes)} minutes`;
  lines.push(`${time} · ${fmtInt(t.plays)} ${plural(t.plays, 'play', 'plays')} · ${fmtInt(t.uniqueArtists)} ${plural(t.uniqueArtists, 'artist', 'artists')}`);
  if (s.topTracks?.[0]) lines.push(`Top track: ${s.topTracks[0].title} — ${s.topTracks[0].artist} (${fmtInt(s.topTracks[0].plays)} ${plural(s.topTracks[0].plays, 'play', 'plays')})`);
  if (s.sources?.length) {
    const parts = s.sources.slice(0, 3).map((src) => {
      const share = s.totals.seconds > 0 ? src.seconds / Math.max(1, s.totals.seconds) : src.plays / Math.max(1, s.totals.plays);
      return `${src.label} ${pctPlain(share)}`;
    });
    lines.push(`Sources: ${parts.join(', ')}`);
  }
  if (s.topArtists?.[0]) lines.push(`Top artist: ${s.topArtists[0].name}`);
  if (s.topPlaylists?.[0]) lines.push(`Top playlist: ${s.topPlaylists[0].name}`);
  if (s.sources?.[0]) lines.push(`Top source: ${s.sources[0].label}`);
  if (s.persona?.title) lines.push(`Listening type: ${s.persona.title}`);
  return lines.join('\n');
}

async function copyRecap() {
  if (!stats || !stats.hasPlays) return;
  const text = recapText(stats);
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {
      ok = false;
    }
  }
  showToast(ok ? 'Recap copied to clipboard' : 'Could not copy the recap', ok ? 'ok' : 'error');
}

async function loadStats() {
  const stage = $('story-stage');
  try {
    const res = await coreCall('stats:recap', { period });
    stats = res;
    slides = buildSlides(stats);
    slideIndex = 0;
    $('story-progress').dataset.count = '';
    renderSlide();
  } catch (err) {
    stats = null;
    slides = [];
    $('story-progress').innerHTML = '';
    $('story-progress').dataset.count = '0';
    $('story-counter').textContent = '';
    $('nav-prev').disabled = true;
    $('nav-next').disabled = true;
    stage.innerHTML = `<div class="slide s-library"><div class="error-box"><div class="how-icon">${icon('warning')}</div><h2>Recap is taking a break</h2><p>${esc(err?.message || 'Could not load your stats.')}</p><button class="btn primary" type="button" data-action="reload">${icon('repeat')}<span>Try again</span></button></div></div>`;
  }
}

async function setPeriod(next) {
  if (!next || next === period) return;
  period = next;
  document.querySelectorAll('#period-switch .period-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.period === period));
  await loadStats();
}

function openResetDialog() {
  const dlg = $('reset-dialog');
  if (dlg.open) return;
  dlg.returnValue = '';
  dlg.showModal();
}

async function confirmReset() {
  try {
    await coreCall('history:clear');
    await loadStats();
    showToast('Listening history cleared');
  } catch (err) {
    showToast(err?.message || 'Could not reset history', 'error');
  }
}

// ---------------------------------------------------------------------------
// Events & init
// ---------------------------------------------------------------------------

function bindEvents() {
  $('nav-prev').addEventListener('click', () => goTo(slideIndex - 1));
  $('nav-next').addEventListener('click', () => goTo(slideIndex + 1));

  $('story-progress').addEventListener('click', (ev) => {
    const seg = ev.target.closest('[data-goto]');
    if (!seg) return;
    goTo(Number(seg.dataset.goto));
  });

  $('period-switch').addEventListener('click', (ev) => {
    const btn = ev.target.closest('.period-btn');
    if (!btn) return;
    setPeriod(btn.dataset.period);
  });

  $('btn-player').addEventListener('click', () => {
    openPlayer();
  });
  $('btn-reset').addEventListener('click', openResetDialog);

  $('story-stage').addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-action]');
    if (!act) return;
    const action = act.dataset.action;
    if (action === 'next') goTo(slideIndex + 1);
    else if (action === 'replay') goTo(0);
    else if (action === 'player') openPlayer();
    else if (action === 'copy') copyRecap();
    else if (action === 'reload') loadStats();
  });

  document.addEventListener('keydown', (ev) => {
    if ($('reset-dialog').open) return;
    const t = ev.target;
    const tag = (t?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable) return;
    if (ev.key === 'ArrowRight' || ev.key === 'PageDown') {
      ev.preventDefault();
      goTo(slideIndex + 1);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'PageUp') {
      ev.preventDefault();
      goTo(slideIndex - 1);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      goTo(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      goTo(slides.length - 1);
    } else if (ev.key === ' ' || ev.key === 'Spacebar') {
      if (tag === 'button' || tag === 'a') return;
      ev.preventDefault();
      goTo(slideIndex + 1);
    }
  });

  // Swipe on touch screens.
  let touchStart = null;
  const card = $('story-card');
  card.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse') return;
    touchStart = { x: ev.clientX, y: ev.clientY };
  });
  card.addEventListener('pointerup', (ev) => {
    if (!touchStart) return;
    const dx = ev.clientX - touchStart.x;
    const dy = ev.clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    if (dx < 0) goTo(slideIndex + 1);
    else goTo(slideIndex - 1);
  });
  card.addEventListener('pointercancel', () => {
    touchStart = null;
  });

  $('reset-dialog').addEventListener('close', () => {
    if ($('reset-dialog').returnValue === 'confirm') confirmReset();
  });
}

function init() {
  $('brand-logo').innerHTML = LOGO_SVG;
  $('btn-player').innerHTML = icon('queue');
  $('btn-reset').innerHTML = icon('trash');
  $('nav-prev').innerHTML = icon('prev');
  $('nav-next').innerHTML = icon('next');
  $('dialog-icon').innerHTML = icon('warning');
  bindEvents();
  coreCall('snapshot')
    .then((res) => applyAppearance(res?.state?.settings || {}))
    .catch(() => {});
  loadStats();
}

init();
