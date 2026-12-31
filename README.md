# Veena

Veena is a music player and playlist library. It runs as a browser extension for Brave, Chrome, Firefox and Safari, a self-hosted website and PWA, Android and iOS apps, a Windows/Linux/macOS desktop app, and a terminal app (Veena CLI). All forms share the same player and library format. You can export data from one form and import it into another.

## Main features

- A full player page with a cover/video stage, seek bar, volume, queue, shuffle, repeat, play next, preload and keyboard shortcuts.
- Playlists and nested playlist groups: create, rename, sort, search, reorder, duplicate, move between groups, and drag playlists or groups to reorder or nest them.
- Search online sources (YouTube Music, Spotify, SoundCloud, Deezer, ARD Mediathek, ZDF Mediathek) and search your own library or playlist groups.
- Import and export: JSON backups, single playlists and songs, and local MP3, WAV, OPUS, OGG, FLAC, M4A, AAC, WEBM and MP4 files. You can drag and drop JSON or audio/video files onto the player window. In the CLI, use `veena import <file>` or press `i` in the terminal app.
- Picture-in-picture and fullscreen for videos. Offline copies for direct audio and video links.
- My radio, autoplay recommendations and Veena Recap.
- Server users: the self-hosted server has one library per user. A fresh server starts with the **admin** user and no password; older data moves into **admin** automatically. In **More → Server settings** (every app), the admin can set a password and add or remove users; users can change their own passwords, and the admin cannot see them.
- Veena CLI: interactive terminal app for the library, playlists, groups, search, queue, current song time, playback and volume, plus one-shot commands for scripts.

## Setup

### Browser extension (unpacked)

1. In Brave, open `brave://flags/#playlist`, enable **Playlist** and restart Brave. Veena works without this flag, but it is needed for Brave's built-in Playlist too.
2. Open `brave://extensions` (or `chrome://extensions` in Chrome) and turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension` folder in this repository.
4. Pin **Veena** in the toolbar.

Requirements: Brave 159+ or Chrome 116+. Firefox 140+ and Safari 16.4+ builds are in `apps/firefox` and `apps/safari`; build them with `npm run browser:firefox:build` and `npm run browser:safari:build`. The compiled core `extension/core.wasm` is already included. Run `npm run build:core` after changing Rust code.

### Website (self-hosted)

Run the server from the repository (Node.js 20+, no `npm install` needed):

```bash
VEENA_DATA_DIR=./data node server/server.mjs
# open http://localhost:8787
```

On PowerShell:

```powershell
$env:VEENA_DATA_DIR="./data"
node server/server.mjs
```

Or run it with Docker:

```bash
docker compose up -d --build
```

The Docker setup binds to `127.0.0.1:8787` by default. Set `VEENA_BIND=0.0.0.0` in `.env` to bind all interfaces. The website can be installed as a PWA from the browser menu. On first start you are signed in as **admin** with no password; open **More → Server settings** to set the admin password and add users. For a Raspberry Pi with Docker and Tailscale, see [docs/raspberry-pi.md](docs/raspberry-pi.md).

### Windows desktop app, CLI and helper scripts

From the repository root:

```bash
npm run app:desktop             # run the desktop app from source
npm run app:desktop:build       # build the desktop app to apps/desktop/dist
npm run app:windows:installer   # build the Windows installer Veena-Setup-<version>.exe
npm run cli -- --help           # run the CLI from source
```

On Windows, `run-app.cmd` opens the built desktop app. `run-installer.cmd` opens the built Windows installer. `run-cli.cmd` opens the CLI. In the terminal app, press `o` to open the browser player for audio. Press `?` for all keys.

### Android, iOS, macOS and CLI installers

Setup and build steps for the Android app, iOS app, macOS app, Firefox/Safari extensions and CLI installers are in [docs/apps.md](docs/apps.md). Release automation is in [docs/releases.md](docs/releases.md).

## More documentation

- [FUNCTIONALITY.md](FUNCTIONALITY.md) — full feature details, how to use each view, keyboard shortcuts, architecture, project layout, build/test steps and limits.
- [docs/apps.md](docs/apps.md) — app setup, installers, widgets and platform builds.
- [docs/raspberry-pi.md](docs/raspberry-pi.md) — self-hosted server on a Raspberry Pi.
- [docs/releases.md](docs/releases.md) — GitHub Actions release setup.
