// External music search providers for the Veena website server.
// The server proxies these public endpoints because browser pages cannot call
// them directly (CORS), and parses results with the shared Rust/WASM core.

// The Spotify web player signs its anonymous token request with a rotating TOTP.
// Spotify changes this secret and version when the web player is updated.
const SPOTIFY_TOTP = { version: 61, secret: ',7/*F("rLJ2oxaKL^f+E1xvP@N' };
const SPOTIFY_SEARCH_HASH = 'dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc';
const YTM_API_KEY = 'AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30';
const YTM_CLIENT_VERSION = '1.20261213.16.00';
const YTM_SONGS_FILTER = 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV';
const SEARCH_LIMIT = 12;

function spotifyTotpKey(secret) {
  const joined = [...secret].map((ch, i) => ch.charCodeAt(0) ^ ((i % 33) + 9)).join('');
  return new TextEncoder().encode(joined);
}

async function makeSpotifyTotp() {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey(
    'raw',
    spotifyTotpKey(SPOTIFY_TOTP.secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
  const offset = sig[sig.length - 1] & 0x0f;
  const code =
    (((sig[offset] & 0x7f) << 24) | (sig[offset + 1] << 16) | (sig[offset + 2] << 8) | sig[offset + 3]) %
    1000000;
  return String(code).padStart(6, '0');
}

function findYtmContinuation(value) {
  if (!value || typeof value !== 'object') return '';
  if (value.nextContinuationData && value.nextContinuationData.continuation) {
    return String(value.nextContinuationData.continuation);
  }
  if (value.continuationCommand && value.continuationCommand.token) {
    return String(value.continuationCommand.token);
  }
  for (const key of Object.keys(value)) {
    const found = findYtmContinuation(value[key]);
    if (found) return found;
  }
  return '';
}

function withSoundCloudClientId(rawUrl, clientId) {
  const url = new URL(rawUrl);
  url.searchParams.set('client_id', clientId);
  return url.toString();
}

export function createSearch(callCore) {
  const spotifyTokenCache = { token: '', expiresAt: 0, promise: null };
  const soundcloudClientCache = { id: '', at: 0 };

  async function getSpotifyToken(force = false) {
    if (!force && spotifyTokenCache.token && Date.now() < spotifyTokenCache.expiresAt - 60000) {
      return spotifyTokenCache.token;
    }
    if (spotifyTokenCache.promise && !force) return spotifyTokenCache.promise;
    const promise = (async () => {
      const code = await makeSpotifyTotp();
      const url = `https://open.spotify.com/api/token?reason=init&productType=web-player&totp=${code}&totpServer=${code}&totpVer=${SPOTIFY_TOTP.version}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Spotify sign-in failed (${res.status}).`);
      const data = await res.json();
      if (!data || !data.accessToken) throw new Error('Spotify did not return a search token.');
      spotifyTokenCache.token = data.accessToken;
      spotifyTokenCache.expiresAt =
        Number(data.accessTokenExpirationTimestampMs) || Date.now() + 30 * 60 * 1000;
      return data.accessToken;
    })();
    spotifyTokenCache.promise = promise;
    try {
      return await promise;
    } finally {
      if (spotifyTokenCache.promise === promise) spotifyTokenCache.promise = null;
    }
  }

  async function searchSpotify(query, opts = {}) {
    const page = Math.max(0, Number(opts.page) || 0);
    const offset = page * SEARCH_LIMIT;
    const body = JSON.stringify({
      variables: {
        searchTerm: query,
        offset,
        limit: SEARCH_LIMIT,
        numberOfTopResults: page === 0 ? 5 : 0,
        includeAudiobooks: false,
        includeArtistHasConcertsField: false,
        includePreReleases: false,
        includeAlbumPreReleases: false,
        includeAuthors: false,
        includeEpisodeContentRatingsV2: true,
        isPrefix: null,
        sectionFilters: ['GENERIC'],
      },
      operationName: 'searchDesktop',
      extensions: { persistedQuery: { version: 1, sha256Hash: SPOTIFY_SEARCH_HASH } },
    });
    const run = (token) =>
      fetch('https://api-partner.spotify.com/pathfinder/v2/query', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body,
      });
    let token = await getSpotifyToken();
    let res = await run(token);
    if (res.status === 401 || res.status === 400) {
      token = await getSpotifyToken(true);
      res = await run(token);
    }
    if (!res.ok) throw new Error(`Spotify search failed (${res.status}).`);
    const data = await res.json();
    const parsed = callCore('search:spotify', { data });
    const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
    return { items, hasMore: items.length >= SEARCH_LIMIT, cursor: '' };
  }

  async function searchYouTubeMusic(query, opts = {}) {
    const url = `https://music.youtube.com/youtubei/v1/search?key=${YTM_API_KEY}&prettyPrint=false`;
    const cursor = String(opts.cursor || '');
    const context = {
      client: {
        clientName: 'WEB_REMIX',
        clientVersion: YTM_CLIENT_VERSION,
        hl: 'en',
        gl: 'US',
      },
    };
    const payload = cursor ? { context, continuation: cursor } : { context, query, params: YTM_SONGS_FILTER };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`YouTube Music search failed (${res.status}).`);
    const data = await res.json();
    const parsed = callCore('search:ytm', { raw: data });
    const items = (parsed.items || []).slice(0, 20);
    const next = findYtmContinuation(data);
    return { items, hasMore: Boolean(next) && items.length > 0, cursor: next };
  }

  async function getSoundCloudClientId(force = false) {
    if (!force && soundcloudClientCache.id && Date.now() - soundcloudClientCache.at < 10 * 60 * 1000) {
      return soundcloudClientCache.id;
    }
    const res = await fetch(`https://soundcloud.com/search?q=${encodeURIComponent('music')}`, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    if (!res.ok) throw new Error(`SoundCloud returned ${res.status}.`);
    const html = await res.text();
    const m = html.match(/window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);?\s*<\/script>/);
    if (!m) throw new Error('Could not read SoundCloud search setup.');
    let hydration;
    try {
      hydration = JSON.parse(m[1]);
    } catch {
      throw new Error('Could not read SoundCloud search setup.');
    }
    const client = Array.isArray(hydration)
      ? hydration.find((h) => h && h.hydratable === 'apiClient')
      : null;
    const id = client && client.data && client.data.id;
    if (!id) throw new Error('Could not read the SoundCloud client id.');
    soundcloudClientCache.id = String(id);
    soundcloudClientCache.at = Date.now();
    return soundcloudClientCache.id;
  }

  async function searchSoundCloud(query, opts = {}) {
    const page = Math.max(0, Number(opts.page) || 0);
    const cursor = String(opts.cursor || '');
    const buildBase = () => {
      if (cursor && cursor.startsWith('https://api-v2.soundcloud.com/')) return cursor;
      return `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}&offset=${page * SEARCH_LIMIT}&linked_partitioning=1`;
    };
    const run = async (clientId) => {
      const url = withSoundCloudClientId(buildBase(), clientId);
      return fetch(url, { headers: { Accept: 'application/json' } });
    };
    let clientId = await getSoundCloudClientId();
    let res = await run(clientId);
    if (res.status === 401 || res.status === 403) {
      clientId = await getSoundCloudClientId(true);
      res = await run(clientId);
    }
    if (!res.ok) throw new Error(`SoundCloud search failed (${res.status}).`);
    const data = await res.json();
    const parsed = callCore('search:soundcloud', { data });
    const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
    const next = typeof data.next_href === 'string' ? data.next_href : '';
    return { items, hasMore: Boolean(next) && items.length > 0, cursor: next };
  }

  async function searchDeezer(query, opts = {}) {
    const page = Math.max(0, Number(opts.page) || 0);
    const offset = page * SEARCH_LIMIT;
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}&index=${offset}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Deezer search failed (${res.status}).`);
    const data = await res.json();
    if (data && data.error) {
      throw new Error(`Deezer search failed: ${(data.error && data.error.message) || 'service error'}.`);
    }
    const parsed = callCore('search:deezer', { data });
    const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
    const raw = Array.isArray(data && data.data) ? data.data.length : 0;
    const total = Number(data && data.total);
    const hasMore = raw >= SEARCH_LIMIT && (!Number.isFinite(total) || offset + raw < total);
    return { items, hasMore, cursor: '' };
  }

  async function searchMediathek(source, query, opts = {}) {
    const page = Math.max(0, Number(opts.page) || 0);
    const offset = page * SEARCH_LIMIT;
    const channel = source === 'zdf' ? 'zdf' : 'ard';
    const label = channel === 'zdf' ? 'ZDF' : 'ARD';
    const body = JSON.stringify({
      queries: [
        { fields: ['title', 'topic', 'description'], query },
        { fields: ['channel'], query: channel },
      ],
      sortBy: 'timestamp',
      sortOrder: 'desc',
      future: false,
      offset,
      size: SEARCH_LIMIT,
    });
    const res = await fetch('https://mediathekviewweb.de/api/query', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Accept: 'application/json' },
      body,
    });
    if (!res.ok) throw new Error(`${label} Mediathek search failed (${res.status}).`);
    const data = await res.json();
    const parsed = callCore('search:mediathek', { data, source: channel });
    const items = (parsed.items || []).slice(0, SEARCH_LIMIT);
    const raw = Array.isArray(data && data.result && data.result.results) ? data.result.results.length : 0;
    const total = Number(data && data.result && data.result.queryInfo && data.result.queryInfo.totalResults);
    const hasMore = raw >= SEARCH_LIMIT && (!Number.isFinite(total) || offset + raw < total);
    return { items, hasMore, cursor: '' };
  }

  async function searchExternal(query, opts = {}) {
    const q = String(query || '').trim();
    if (!q) return { results: [] };
    const providers = [
      { source: 'youtube', run: searchYouTubeMusic },
      { source: 'spotify', run: searchSpotify },
      { source: 'soundcloud', run: searchSoundCloud },
      { source: 'deezer', run: searchDeezer },
      { source: 'ard', run: (query, o) => searchMediathek('ard', query, o) },
      { source: 'zdf', run: (query, o) => searchMediathek('zdf', query, o) },
    ];
    const pages = opts.pages && typeof opts.pages === 'object' ? opts.pages : {};
    const cursors = opts.cursors && typeof opts.cursors === 'object' ? opts.cursors : {};
    const selected = providers.filter((p) => !opts.source || p.source === opts.source);
    const settled = await Promise.allSettled(
      selected.map((p) =>
        p.run(q, { page: Math.max(0, Number(pages[p.source]) || 0), cursor: String(cursors[p.source] || '') })
      )
    );
    return {
      results: settled.map((outcome, i) => {
        const p = selected[i];
        const page = Math.max(0, Number(pages[p.source]) || 0);
        if (outcome.status === 'fulfilled') {
          const value = outcome.value || {};
          return {
            source: p.source,
            items: value.items || [],
            error: null,
            hasMore: Boolean(value.hasMore),
            cursor: value.cursor || '',
            page,
          };
        }
        return {
          source: p.source,
          items: [],
          error: outcome.reason && outcome.reason.message ? outcome.reason.message : 'Search failed.',
          hasMore: false,
          cursor: '',
          page,
        };
      }),
    };
  }

  return { searchExternal };
}
