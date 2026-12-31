# Veena functionality and technical details

This file holds the full feature details, usage notes, architecture, build commands and limits. See [README.md](README.md) for the short setup guide.

## Feature details

- A full music player page with a cover/video stage, seek bar, volume, queue and keyboard shortcuts.
- Artwork and video view: tracks show cover art by default. YouTube items and direct videos have a **Video** / **Artwork** button on the stage to switch views without reloading the player. In video view, a **Fullscreen** button plays the stage full screen. In fullscreen, the Fullscreen and Artwork buttons hide after a few seconds without mouse movement and come back when you move the cursor.
- Picture-in-picture: videos have a **Picture-in-picture** button on the stage. Direct videos use the browser video window. YouTube videos open a small floating window with the YouTube player in Chrome, Edge and the desktop app. Turn it off or on under **Settings → Playback → Picture-in-picture**. When it is off, the button is hidden and an open picture-in-picture window closes.
- Automatic next track: when a track ends, the queue continues by itself. The **Preload** button (bolt icon, `P`) warms up the next track, and the player also preloads the next item in the background. The preloaded player is reused when the track starts.
- Better playlists: create, rename, delete, sort, search, reorder by drag and drop, remove tracks, and drag sidebar playlists to sort them. The **Sort** button sits on the right, has a sort icon, and opens a custom menu with Title, Artist, Duration and Recently added. After a sort or a manual track reorder, an **Undo sort** / **Undo reorder** button restores the previous order.
- Playlist groups: create groups with the folder button above the playlist list, drag playlists onto a group header or use **Move to group** in the playlist right-click menu, then collapse, expand, rename or delete groups. Groups can be added inside other groups to any depth: use **New subgroup…** or **Move group to…** in the group right-click menu, or drag a group onto another group. A subgroup shows inside its parent group. Drag a group onto the top or bottom edge of a group, onto an ungrouped playlist, or onto the empty area below the list to move it out to the top level. Ungrouped playlists and groups share one sidebar order, and you can drag either kind to sort them independently of their type. Deleting a group keeps its playlists in the library and moves its subgroups up one level. Adding items or importing playlists never changes the playlist that is open in the player.
- Duplicate and copy playlists: right-click a playlist and choose **Duplicate playlist** to create an independent copy with the same tracks in the same group, or **Copy playlist** to copy its name, track list and links to the clipboard.
- No server needed: Veena runs locally in the browser extension by default, with all data in this browser. Open **Settings → Server** and keep **Local only** to use it without any server. To share one library between devices, choose **Server**, enter your self-hosted Veena server URL and connect; you can switch back to local mode at any time.
- Server users and sign-in: the self-hosted server keeps a separate library and media folder for each user. A fresh server, and a server updated from an older version (which moves the old library into **admin**), always has an **admin** user with no password. Under **Settings → Server**, which is shared by every app, the admin can set or change their own password, add users with only a user name and a password, and remove users. Each user can change their own password. Passwords are stored as scrypt hashes and the admin cannot see them. When the admin has a password, each device asks for the user name and password on its first visit. While the admin has no password, the server stays open like before.
- Recommendations and **My radio**: start **My radio** in the sidebar for an endless mix of your library, frequent tracks and new suggestions. Use the **Autoplay recommendations** switch in the Playback sidebar to turn automatic recommendations after a playlist ends on or off. Tracks, playlists and playlist groups have **Exclude ... from My radio** / **Include ... in My radio** in their right-click menus.
- Added-state indicators: the toolbar badge shows `✓` with the title **Veena — already added to Veena** when the page media is in your library, or `+` with **Veena — not added to Veena** when it is not. In-page add buttons change from **Add ... to Veena** to **Already added to Veena** (or **Playlist already added**), and the popup page card and playlist rows show **Already added** / **Not added** instead of song counts.
- Playlist pictures: use **Edit picture** or right-click a playlist and choose **Change picture**. Pick an image file (it is cropped to a square and saved locally) or paste an image link, then save or remove it.
- Search music and play without a playlist: click **Search** in the player sidebar (or press `Ctrl+K`) to open the large search dialog. It searches your library and online sources: YouTube Music, Spotify, SoundCloud, Deezer, ARD Mediathek and ZDF Mediathek. Source filter buttons sit inside the dialog; the default is **YouTube Music**, **All sources** shows every online provider, and **In library** shows only matches from your own playlists. Use **More results** inside the dialog to load another page for the active source (or for every source with more). The dialog stays open while you type, filter or load more; there is no separate full-results page. Click a result to play it right away in an independent queue — no playlist is needed and your playlists are not changed. Use `+` to add a playable result to the active playlist instead. **Right-click** a search result for **Play now**, **Add to playlist**, **Export song**, or **Open on ...**.
- Add your own files: use **Add files** in the playlist header or in the **More** sheet, or drag audio and video files onto the window (or onto the app in split-screen on Android and on iPad), to add MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM and MP4 files from this device to the open playlist. On the website and apps the files are uploaded to the Veena server so every connected device can play them. In local-only extension mode they are stored in the browser (IndexedDB) and still play after a reload.
- Make available offline: direct audio and video links (for example self-hosted MP3, WAV, MP4 files) can be saved as offline copies in the browser with the download button on the track row or the track menu. When an offline copy exists, playback uses the cached file. This feature is limited to direct media links only; it does not download tracks from YouTube, SoundCloud, Spotify, Deezer or ARD/ZDF.
- Export and import playlists and songs: the **Export** and **Import** buttons at the bottom of the player sidebar save all playlists and songs (plus settings, queue and listening history) to a JSON file. You can also right-click a playlist and choose **Export playlist**, or right-click a track and choose **Export song**. On import, **Merge with my library** is the default: it adds missing playlists and songs and skips duplicates without removing or overwriting current data. Choose **Replace all data** in the dialog only when you want to overwrite the current library. Import accepts full exports, single playlist files, single song files and lists of playlists or songs. You can also drag JSON export files onto the player window to import them.
- Resizable layout: slide the edge of the playlist sidebar and the playback panel to change their widths. Each sidebar has a hide button; small restore buttons bring a hidden sidebar back. The player remembers both sizes and hidden states.
- Right-click menus on tracks, sidebar playlists, groups and queue rows: Play / Play now, **Play next**, **Add to queue**, **Add to playlist**, **Duplicate playlist**, **Copy playlist**, **New subgroup…**, **Move group to…**, **Exclude ... from My radio** / **Include ... in My radio**, Change picture (playlists), Remove, Rename, Delete.
- **Play next** for a track or a whole playlist: it starts right after the current track ends, then normal order continues. **Add to queue** appends a track or a whole playlist from any playlist to the end of the current queue.
- Shuffle and loop (repeat off / all / one), queue reordering.
- SoundCloud support: add the playing track, or import a whole set, from an in-page button or the toolbar popup.
- YouTube Music: add a whole playlist with one button on the page, or choose "Whole playlist" in the popup.
- Spotify support: open a Spotify track or playlist page and use the in-page button to add it. The player plays Spotify tracks through Spotify's embedded player.
- ARD Mediathek and ZDF Mediathek support: on a video page, use the **Add to Veena** button on the page or the toolbar popup to add the current video and its direct MP4 stream to your library.
- The toolbar icon opens a popup that adds the media on the current page directly to the playlist you choose, and creates new playlists inline. The popup page card and playlist rows show whether the current media is **Already added** or **Not added**, and the page card has a matching status badge. A switch in the popup hides or shows the in-page **Add ... to Veena** button on supported media pages. The popup top bar has only the Open player button. The brand taglines under the Veena logo are removed, and the **Video**, **Artwork**, **Fullscreen** and **Exit fullscreen** stage buttons show only their icons (the text is in the tooltip and accessibility label).
- **Veena Recap**: a recap-style story of your listening, with minutes, top tracks, top artists, sources, top playlist, listening clock, and a shareable recap. Switch between this year, the last 30 days and all time.
- The core logic (library state, queue, play-next, independent queue, offline flags, shuffle/repeat, search, layout settings, URL classification, YouTube Music, SoundCloud, Spotify, Deezer and Mediathek import and search parsing) is written in Rust and compiled to WebAssembly.
- The interface uses the **Geist** font, bundled locally in `extension/fonts/` (SIL Open Font License 1.1).

Veena stores its own library in `chrome.storage.local` (key `veena_state_v1`). It does not read or change Brave's built-in Playlist data.

## Platform details

### Apps

The apps reuse the self-hosted website and its Rust/WASM core. Firefox and Safari extensions reuse the shared extension code with browser-specific manifests. The website is installable as a PWA. The Android app is a native WebView app with six home-screen widgets. The iOS app is a SwiftUI WebView app with a setup screen and saved servers. The Windows, Linux and macOS desktop app is an Electron window around a bundled local Veena server. The CLI opens an interactive terminal app that starts a private local Veena server when none is running, and also talks to a running Veena server through its HTTP API.

```bash
npm run browser:build           # package the Firefox and Safari extensions
npm run app:ios:build           # build the iOS Simulator app (macOS, XcodeGen)
npm run app:mac:build           # package the macOS desktop app (macOS)
npm run app:android:build       # debug APK in apps/android/app/build/outputs/apk/debug/
npm run app:desktop             # run the desktop app from source
npm run app:desktop:build       # package the Windows and Linux desktop apps
npm run app:windows:installer   # build branded Veena-Setup-<version>.exe (needs NSIS)
npm run cli -- --help           # run the Veena CLI from the repo
npm run cli:installer:win       # build the Windows CLI installer (needs NSIS)
npm run cli:installer:linux     # build the Linux CLI installer tar.gz
npm run cli:installer:mac       # build the macOS CLI installers .pkg (macOS, pkgbuild)
```

See [docs/apps.md](docs/apps.md) for server setup, widget sizes, installation and build details, and [docs/releases.md](docs/releases.md) for the GitHub Actions release workflow.

### Website (self-hosted)

The website lives in `server/` and `web/`. It reuses the extension's player, recap, styles, fonts, icons and `core.wasm`. The Rust core runs on the server, each user's library is saved to `/data/users/<name>/state.json` with media in `/data/users/<name>/media/`, the user list is in `/data/users.json`, and external search is proxied by the server so the browser has no CORS problems. On an update from an older version, `/data/state.json` and `/data/media` are moved into the **admin** user. The extension is not changed by the website and stays a separate tool; move a library between them with **Export** and **Import**.

The website is also a Progressive Web App (PWA). Open the server address over HTTP(S) on a secure origin, then install it from the browser menu or **More → Install Veena**. On iPhone and iPad Safari, use **Share → Add to Home Screen**. A service worker (`web/sw.js`) caches the app shell for offline opening; the library and playback still need the server.

Run it locally (Node.js 20+, no `npm install` needed for the server):

```bash
VEENA_DATA_DIR=./data node server/server.mjs
# open http://localhost:8787
```

```bash
$env:VEENA_DATA_DIR="./data"
node server/server.mjs
```

Or run it with Docker:

```bash
docker compose up -d --build
# open http://localhost:8787
```

The Docker setup binds to `127.0.0.1:8787` by default. Set `VEENA_BIND=0.0.0.0` in `.env` to bind all interfaces, or publish it to your tailnet over HTTPS with `tailscale serve --bg 8787`.

The step-by-step guide for a Raspberry Pi with Docker and Tailscale is in [docs/raspberry-pi.md](docs/raspberry-pi.md).

How the website differs from the extension:

- Add music with the Search button (type to search, click a result to play it now, or click `+` to add it to a playlist), or with **Import** from an extension export. There is no toolbar button or in-page **Add to Veena** button on the website; use the extension for those.
- Playlists, queue, settings and listening history live on the server for each user, so every device that signs in as that user sees the same library. Offline media copies stay in each browser's IndexedDB.
- Sign-in: a fresh server starts with the **admin** user and no password. Set an admin password in **More → Server settings**; after that, devices ask for the user name and password. Keep the site on your Tailscale network and set the admin password before you publish it with `tailscale funnel`.

## How to use

- **Toolbar popup**: open a page with audio/video, YouTube Music, SoundCloud or Spotify, then click the Veena icon. The popup shows what it found on the page. Click a playlist row to add it, or use **New playlist…** to create one and add the media at the same time. When the page has both a current track and a playlist, a switch lets you pick **This track** or **Whole playlist**. A mini player appears at the bottom when something is in the queue. The switch **Show "Add to Veena" button on pages** hides or shows the in-page add button.
- **YouTube Music / YouTube**: on a playlist page, click **Add playlist to Veena** in the bottom-right corner. On a video or track page, click **Add to Veena** (and **Add whole playlist** when the page has a list). The target is the last playlist you used.
- **SoundCloud**: on a track page, click **Add track to Veena**. On a set page, click **Add playlist to Veena** to import the full set.
- **Spotify**: on a track page, click **Add track to Veena**. On a playlist page, click **Add playlist to Veena** to import the playlist. In the player, a Spotify item shows Spotify's embedded player in the cover area; use its play button or the player's Play / Pause buttons.
- **ARD Mediathek / ZDF Mediathek**: on a video page, click **Add to Veena** in the bottom-right corner or open the toolbar popup and pick a playlist. Veena reads the page title, picture, duration and stream URL. If the page offers only an HLS stream, Veena looks up the matching public MP4 stream.
- **Player page**: open it from the popup header button. Use it to play, browse and edit playlists. Changes made in any view show up everywhere immediately. Drag JSON exports or audio/video files onto the player window to import them.
  - **Right-click** a track, sidebar playlist, search result or queue row for its menu. Use **Play next** to queue a track or a playlist after the current track; the playback panel shows it under **Play next**. Use **Add to queue** to append it to the end of the playback panel, even if it comes from another playlist. Use **Add to playlist** to pick a target playlist (or create a new one) and add the track or all tracks of the playlist there. Playlist and track menus also have **Export playlist** and **Export song**; search result menus have **Play now**, **Add to playlist**, **Export song** and **Open on ...**.
  - To change a playlist picture, use **Edit picture** in the playlist header or right-click the playlist and choose **Change picture**. Choose an image file or paste an https image link, then click **Save**. **Remove picture** goes back to the default cover.
  - Use **Export** in the sidebar footer to download a JSON backup of all playlists and songs. Use **Import** to load a backup, single playlist, single song or a list of them. The dialog defaults to **Merge with my library**: imported playlists with the same name get the missing songs appended, other playlists are added, and existing playlists, pictures, settings, queue and history stay unchanged. Select **Replace all data** in the dialog to remove the current data first.
  - Drag a sidebar playlist or group by its grip to change the shared sidebar order; drop a playlist onto a group header to move it into that group, or drop a group onto another group header to nest it. Drag the vertical edges of the sidebar and playback panel to resize them. Use the hide button in each sidebar to hide it; click the small restore button at the top corner to show it again.
  - Use the **bolt** button (or `P`) to preload the next track. Use the **Video / Artwork** button on the cover to switch views. In video view, use **Fullscreen** (or Exit fullscreen) to fill the screen. In fullscreen, the Fullscreen and Artwork buttons hide after a few idle seconds and show again when you move the mouse.
  - Use the **Sort** button on the right of the playlist header to open its custom sort menu.
  - Use the **Undo sort** button that appears after sorting or dragging tracks to restore the previous order.
  - Click **Search** in the sidebar (or press `Ctrl+K`) to open the search dialog. It opens with the **YouTube Music** filter selected; use the filter buttons inside the dialog to switch to **All sources**, **In library**, Spotify, SoundCloud, Deezer, ARD Mediathek or ZDF Mediathek. Click **More results** inside the dialog to append more results from the active source (or from every source that has more). While the dialog is open, click a result to play it in the independent queue without adding it to a playlist, or click `+` to add it to the active playlist. The dialog stays open until you close it with the X button or `Esc`.
  - **Offline copies**: a download button appears on tracks with a direct audio/video link. Click it to save the file in the browser, or right-click the track and choose **Make available offline**. The button changes to a check mark when the copy is saved. Click it again or choose **Remove offline copy** to delete the cached file. Offline copies are stored in the browser's IndexedDB for this extension and are not included in **Export**; after **Import**, saved offline flags are cleared and old cached files are removed.
- **Veena Recap**: open it from the **Veena Recap** button at the bottom of the player sidebar. The popup top bar has no Recap button.
  - The player records each listening session (track, playlist, time of day, day, listened seconds) locally as you play. Recap turns that history into a story deck.
  - Use the arrows, the progress bar, or the keys `←` / `→`, `Home` / `End`, `PageUp` / `PageDown` and `Space` to move through the slides. On touch screens, swipe left or right.
  - Switch between **this year**, **Last 30 days** and **All time** at the top. The slide ends with **Open player**, **Copy recap** (copies a short text recap) and **Replay**.
  - The trash button at the top right resets your listening history after a confirmation. Playlists and tracks are not touched.
  - With no plays in the selected period, Recap shows your library summary and a short how-it-works guide instead.

### Player keyboard shortcuts

- `Space`: play / pause
- `←` / `→`: seek back / forward 5 seconds
- `Shift + ←` / `Shift + →`: previous / next track
- `S`: shuffle on / off
- `R`: cycle repeat (off → all → one)
- `M`: mute / unmute
- `P`: preload the next track (when available)

## Project layout

```
web/
  ui-shared.js          Website adapter and PWA service worker registration
  sw.js                 PWA service worker: caches the app shell for offline use
server/
  server.mjs            Website server: static files, PWA manifest/service worker, /api/core, /api/search, /api/auth/*, per-user SSE state events
  auth.mjs              Users, scrypt password hashes, sessions and legacy data migration to admin
  core-store.mjs        Owns the WASM core, serializes operations, saves /data/users/<name>/state.json
  search.mjs            External search providers (YouTube Music, Spotify, SoundCloud, Deezer, ARD/ZDF)
docs/
  raspberry-pi.md       Tutorial: website on a Raspberry Pi with Docker and Tailscale
  apps.md               Extension, PWA, Android, iOS, desktop and CLI setup, builds and widgets
  releases.md           GitHub Actions setup for app releases
apps/
  cli/veena.js          Veena CLI (playlists, search, playback, queue, volume)
  android/              Android WebView app and home-screen widgets
  ios/                  iOS SwiftUI WebView app (XcodeGen project)
  desktop/              Electron desktop app, Windows installer and macOS packaging
  firefox/              Firefox add-on manifest and build output
  safari/               Safari Web Extension manifest and Xcode converter helper
extension/
  manifest.json         Chrome Manifest V3 configuration
  manifest.webmanifest  PWA web app manifest
  background.js         Service worker: owns the WASM core, storage, messaging
  core.wasm             Compiled Rust core
  core_glue.js          WASM loading and JSON call wrapper
  ui-shared.js          Shared icons, helpers and messaging
  popup.html/css/js     Toolbar popup
  player.html/css/js    Full player page
  recap.html/css/js   Veena Recap story recap page
  content/
    detector.js         Generic page media detector + provider registry
    youtube.js          YouTube / YouTube Music detection, import, in-page buttons
    soundcloud.js       SoundCloud detection, full-set hydration, in-page buttons
    spotify.js          Spotify track/playlist metadata from the embed page, in-page buttons
    mediathek.js        ARD/ZDF Mediathek video detection and in-page add button
  fonts/                Bundled Geist variable font + license
  icons/                Extension icons (SVG source + PNG renders)
rust/core/
  src/lib.rs            WASM ABI and op dispatch
  src/engine.rs         Playlist, queue, import, search and history logic
  src/stats.rs          Recap aggregation (periods, top lists, sources, clock, persona)
  src/parse.rs          URL classification and page-data parsers
  src/model.rs          State model
  src/rng.rs            Small deterministic RNG for shuffle
  tests/core.rs         Rust tests (fixtures in tests/fixtures)
scripts/
  build-core.mjs        Builds the Rust core for wasm32-unknown-unknown
  build-firefox.mjs     Builds the Firefox add-on folder and ZIP
  build-safari.mjs      Stages the Safari extension and runs Apple's converter on macOS
  build-ios.mjs         Generates and builds the iOS app with XcodeGen and Xcode
  browser-extension.mjs Shared extension copy helper
  zip.mjs               Small ZIP writer for extension packages
  render-icons.mjs      Renders PNG icons from the SVG with headless Chrome
  render-widget-previews.mjs  Renders the Android widget preview PNGs
  render-installer-assets.mjs Renders the Windows installer artwork
  build-windows-installer.mjs Builds the branded Windows installer
tests/
  core.test.mjs         Node tests that call the WASM core directly
  e2e.test.mjs          Headless browser end-to-end test of the extension
Dockerfile              Builds the website container (Node.js 20 Alpine)
docker-compose.yml      Runs the website with a persistent veena-data volume
```

## Build and test

Prerequisites: Rust with the `wasm32-unknown-unknown` target, Node.js 20+, and Chrome or Brave (for the end-to-end test).

```bash
npm install                 # installs puppeteer-core (tests and icon rendering only)
npm run build:core          # cargo build --release --target wasm32-unknown-unknown + copy to extension/core.wasm
npm test                    # Rust tests, WASM build, Node WASM tests
npm run test:e2e            # loads the extension in headless Chrome and runs the full flow
```

`npm run test:e2e` uses Chrome by default. To use Brave or another executable:

```bash
CHROME_PATH="C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe" npm run test:e2e
```

The end-to-end test needs network access because it imports a real public YouTube Music playlist, a real public SoundCloud set, real public Spotify track and playlist pages, and searches providers. It has 28 steps and checks that the extension's in-page buttons (including **Already added** states and the toolbar badge), popup (including added/not-added rows and the page status badge), player (including preload, auto-advance after a real YouTube video ends, play next, context menus, add to queue, add to playlist without jumping playlists, sidebar drag sorting, playlist groups, resizing, artwork default, icon-only video/artwork/fullscreen buttons, fullscreen with idle-hiding controls, paused equalizer, custom sort menu, undo sort, search dialog with the YouTube Music default, source filter buttons and More results inside the dialog, independent playback without a playlist, remaining search sources, search result context menu, offline copying of a direct track and playback from the cache, playlist picture editor, full and single playlist/song export, import merge with duplicate skipping and explicit replace), page-button setting, Spotify import and embed, SoundCloud playback, ARD and ZDF Mediathek video pages, and Veena Recap (history recorded from real playback, slide deck, period switch, copy recap, reset history) work.

## How the main features work

- **YouTube / YouTube Music playback**: the player embeds `youtube.com/embed/<id>` and talks to it with `postMessage` (no remote script, so the Manifest V3 content security policy stays strict). YouTube refuses embeds without an HTTP `Referer`; Chrome does not send one from extension pages (YouTube error 153). The background worker adds a `Referer` header for YouTube embed frames requested by this extension only, using a `declarativeNetRequest` rule (id `9001`).
- **SoundCloud playback**: the hidden SoundCloud widget iframe is driven with its `postMessage` protocol. Commands are sent after the widget sends `ready`.
- **YouTube Music playlist import**: the content script fetches the current playlist page and reads the initial data the page itself received. The raw entries go to the Rust parser (`import:youtube`). If the fetch fails, track rows rendered on the page are used as a fallback. The Rust side checks the playlist id so data from a different playlist is not imported.
- **SoundCloud set import**: SoundCloud only includes full metadata for a few tracks in the page data. The content script reads the set from `window.__sc_hydration` and fetches missing track ids in batches from the public SoundCloud API (`api-v2.soundcloud.com`) with the page's own client id. The service worker can fetch as a fallback. The merged set goes to the Rust parser (`import:soundcloud`).
- **Auto-advance and preload**: the next queue item is preloaded in the background (YouTube and SoundCloud iframes in their final host, Spotify embed, or a hidden audio element for direct files). When the current item switches, the preloaded iframe is reused instead of created again. End detection listens to the YouTube and SoundCloud end messages, the media `ended` event, Spotify playback updates, and a near-end watchdog for YouTube, SoundCloud and Spotify. The queue request is applied to the UI as soon as it returns.
- **Play next and Add to queue**: `queue:playNext` stores a pending playlist/track in the Rust queue state. When the current track ends (or Next is pressed), `queue:next` plays the pending target first, then normal order, shuffle and repeat continue from there. `queue:add` appends track references from any playlist to a separate `queue.extra` list; the playback panel shows them after the base playlist, and `queue:next`, `queue:prev` and `queue:jump` include them. If the queue is empty, `queue:add` starts playback. Removed playlists or tracks are dropped from the list on the next sync.
- **Independent search player**: `queue:playIndependent` takes the visible search results plus the clicked index, normalizes full track snapshots into `queue.extra` entries with no playlist id, and starts playback. The queue has no playlist id and is kept valid without a playlist; `queue:next`, `queue:prev`, `queue:jump`, history and the queue panel all work with these snapshot entries. Playlists are never modified by clicking a search result.
- **Offline copies**: only items with `source: "direct"` and an http(s) media URL can be cached. The player fetches the file, stores the `Blob` in IndexedDB (`veena_offline_v1`, store `media`) and calls `items:setOffline` to set the item flag after the download succeeds. Direct playback resolves a cached blob object URL when the flag is set; otherwise it uses the original URL. The Rust core rejects offline flags for non-direct sources and clears all offline flags on import because files are not part of the JSON export. Removing a track, deleting its playlist, removing its offline copy, or importing data removes the cached blob.
- **Playlist pictures**: `playlist:setThumbnail` stores an http(s) link or an embedded `data:image/...;base64` picture. Files chosen in the editor are drawn to a 512×512 square canvas and saved as JPEG data URLs. The Rust core rejects other URL forms and drops invalid pictures during state normalization.
- **Export and import playlists and songs**: **Export** downloads `veena-data-YYYY-MM-DD_HH-mm-ss.json` with `{ app: "veena", kind: "veena-data", version: 1, exportedAt, state }`; `exportedAt` is the UTC ISO time of the export. **Export playlist** downloads `veena-playlist-<name>-YYYY-MM-DD_HH-mm-ss.json` with the playlist, its `createdAt`/`updatedAt` times and its songs; **Export song** downloads `veena-song-<title>-YYYY-MM-DD_HH-mm-ss.json` with one song. Song entries include their `addedAt` time. Offline flags, internal ids and settings are not needed in single-item files. **Import** accepts full exports, raw state, single playlist files, single song files, arrays of playlists or songs, and plain playlist/song objects. The dialog defaults to merge. In merge mode, `data:import` with `mode: "merge"` adds new playlists and appends missing songs to playlists with the same name, skips duplicates by source id, ignores imported settings/history, keeps offline flags off, and leaves the current queue, settings and active playlist unchanged. Replace mode (`mode: "replace"`) replaces the whole state as before, clears offline copies and stops playback.
- **Undo sort**: the player remembers the track id order before a sort or drag reorder. **Undo** calls `playlist:restoreOrder` in the Rust core, which puts the items back in that order and keeps any track added after the change at the end.
- **Search**: `search:external` in the service worker asks the selected sources in parallel: YouTube Music, Spotify, SoundCloud, Deezer, ARD Mediathek and ZDF Mediathek. YouTube Music uses its public InnerTube search API with the `WEB_REMIX` client and follows continuation tokens from **More results**. SoundCloud reads the public `apiClient` id from its search page and calls `api-v2.soundcloud.com/search/tracks`, following `next_href`. Spotify requests an anonymous web-player token (signed with the same TOTP method the web player uses), then calls the public `searchDesktop` query with offset paging. Deezer calls the public `api.deezer.com/search` endpoint (12 results, 30-second preview URLs, offset paging). ARD and ZDF use the public MediathekViewWeb query API and return public video URLs. Raw responses for YouTube Music, SoundCloud, Spotify, Deezer and Mediathek are parsed in Rust (`search:ytm`, `search:soundcloud`, `search:spotify`, `search:deezer`, `search:mediathek`). Adding a result uses the existing `items:add` operation, while clicking a result uses `queue:playIndependent`. The search dialog contains the source filter buttons (including **In library**) and the **More results** button; there is no separate full-results page.
- **ARD/ZDF Mediathek pages**: `content/mediathek.js` reads the page title, picture, duration and stream URLs for `ardmediathek.de`, `zdf.de`, `zdfheute.de` and `zdfmediathek.de` video pages. It prefers a direct progressive MP4 URL from the page. For HLS-only pages (for example ZDF), it sends `mediathek:resolve` to the service worker, which searches MediathekViewWeb for the matching public item and returns its direct MP4 URL. The in-page button and the popup both use the same provider via `veena:getPageMedia`, then add the video with `items:add`.
- **Paused equalizer and fullscreen controls**: track and queue equalizer bars get a `paused` class when the queue is not playing; the CSS removes their animation so they stay still. In fullscreen, moving the pointer clears `fs-idle` and restarts a 2.5-second timer; when the timer ends, `.fs-idle` fades out the stage buttons and lets pointer movement wake them again.
- **Artwork and video**: artwork is the default for every track. YouTube and direct video items keep their frame/media loaded while artwork is shown, so switching views does not restart playback. **Fullscreen** uses the browser Fullscreen API on the cover stage.
- **Spotify import and playback**: `content/spotify.js` reads the public embed page data (`__NEXT_DATA__`) for a track or playlist and sends it to `import:spotify` (or adds the track with `items:add`). In the player, Spotify items use `open.spotify.com/embed/track/<id>` in the cover area, with best-effort postMessage commands (`play`, `pause`, `seek`).
- **Veena Recap**: the player opens a play session when a track starts and sends progress on pause, when the tab is hidden, and every 8 seconds; it closes the session when the track ends or changes. These `history:*` calls are saved but not broadcast, so they never re-render open views. `stats:recap` is a read-only Rust operation that filters history by period (`year`, `month` = last 30 days, `all`) and aggregates totals, top tracks/artists/playlists, source shares, a 24-hour clock, day parts, weekdays and a persona. History is capped at the newest 5000 plays.
- **Storage**: all state lives in one JSON document owned by the service worker. Mutations go through the Rust core in order, are saved to `chrome.storage.local`, and are broadcast to open views.
- **Data backup notes**: export files include public playlist and track metadata, playlist pictures, settings, the current queue and listening history. They do not include any login data or offline media files. By default, import merges into the current library without overwriting current playlists, pictures, settings, queue or history. Replacing data is a separate explicit choice in the import dialog. Picture uploads are resized to 512×512 JPEG; linked pictures need network access to show. Imported embedded pictures are kept up to about 3 MB each.

## Limits and notes

- Veena is not connected to Brave's built-in Playlist storage; the two libraries are separate.
- YouTube playback can fail for videos whose owner blocks embedding or for region-restricted videos; the player shows a message and an **Open on YouTube** link.
- YouTube Music import reads the data included in the initial page load. Very long playlists that the site loads lazily can be shorter than the full list. Auto-generated mixes and radios without a playlist id cannot be imported.
- SoundCloud tracks that the API does not return during hydration are skipped from set imports.
- Spotify support reads public track and playlist pages and public search results only. It does not sign in, so private playlists and your Spotify library are not available. Spotify playback uses Spotify's embedded player; the play/pause/seek messages are best-effort, so if Spotify ignores a command, use the controls inside the embed. Auto-advance for Spotify depends on the embed's playback updates and is not guaranteed.
- External search uses public web endpoints of Spotify, YouTube Music, SoundCloud, Deezer and MediathekViewWeb, not official partner APIs. Spotify changes its web-player signing secret from time to time; if Spotify search stops working, update the secret/version in `extension/background.js`. SoundCloud search needs a public client id from its search page, and very new or region-locked tracks may not appear. YouTube Music search returns songs only. Deezer results play 30-second previews. ARD and ZDF results and video pages return public Mediathek video URLs (videos can be shown with the **Video** button). ARD/ZDF videos can be region-locked or removed by the broadcaster; if the page exposes no usable stream, adding the video shows an error.
- **Offline copies are legal only for direct links you are allowed to download.** Veena does not remove DRM or bypass streaming terms, and it never downloads from YouTube, SoundCloud, Spotify, Deezer or ARD/ZDF. The extension requests `<all_urls>` host access so it can fetch direct media files for offline storage and read public search endpoints; it already used `<all_urls>` content script matching. Offline files count toward browser storage; remove copies you no longer need.
- The popup's "Whole playlist" switch appears when the page has both a current track and a playlist. On a playlist page with nothing playing, the popup opens directly in playlist mode.
- Recap stats only cover playback inside Veena. Media played in other players is not counted. Clearing history cannot be undone.
- Icons and Geist font are bundled; the extension makes no requests to font or icon CDNs.
- Veena is an independent project and is not affiliated with Brave, SoundCloud or Spotify.
