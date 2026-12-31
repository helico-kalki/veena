# Veena apps (browser extensions, PWA, Android, iOS, desktop, CLI)

The Veena apps use the same self-hosted Veena website, library and Rust/WASM core. The browser extensions run locally without a server by default. The website can be installed as a PWA. The Android, iOS and desktop apps connect to the website server, or start a local server in the case of the desktop app. Set up the website first (see [Raspberry Pi setup](raspberry-pi.md)) or run it on a computer with `node server/server.mjs`.

## Server users and sign-in

The server keeps one library per user. On a fresh server, or after an update from an older version, the **admin** user exists automatically with no password and holds the old library. Open **More → Server settings** (the shared **Settings → Server** section in every app) to set the admin password. Set the admin password first; after that the admin can add users with a user name and a password, and remove users. Each user can change their own password. The admin cannot see user passwords; the server stores them as hashes.

When the admin has a password, each app asks for the user name and password on its first visit and keeps the session for later visits. Sign in as a different user in **Server settings** to switch libraries. If the admin has no password yet, the server stays open like an older Veena server.

To build and publish all app packages with GitHub Actions, see [Release apps with GitHub Actions](releases.md).

## Firefox and Safari extensions

The shared extension code is in `extension/`. Firefox and Safari use the same files with their own manifest:

```bash
npm run browser:firefox:build
npm run browser:safari:build
npm run browser:build
```

The Firefox build writes an unpacked add-on folder to `apps/firefox/extension/` and an upload package to `apps/firefox/dist/`. Load the folder from `about:debugging#/runtime/this-firefox`. See [apps/firefox/README.md](../apps/firefox/README.md).

The Safari build stages `apps/safari/build/VeenaExtension/` and a ZIP in `apps/safari/dist/`. On macOS with Xcode, the same script runs Apple's `safari-web-extension-converter` to create `apps/safari/Veena/Veena.xcodeproj`. Open the project in Xcode, choose your signing team and run the Veena app. Safari needs version 16.4 or newer because the extension uses a module background page. See [apps/safari/README.md](../apps/safari/README.md).

Both extensions use the Promise-based `browser` namespace on Firefox and Safari and an event page instead of a Chrome service worker. Like the Chrome extension, they keep the library locally by default. Use **More → Server settings** to connect an optional server, sign in, change your password, or (as admin) add and remove users.

## PWA

The website is installable as a Progressive Web App (PWA). It has a web app manifest at `/manifest.webmanifest`, 192 and 512 pixel icons, a maskable icon, an Apple touch icon and a service worker at `/sw.js`.

Serve the site over HTTP(S) on a secure origin (for example `http://localhost:8787`, `http://127.0.0.1:8787`, or your HTTPS Tailscale address), open it in Chrome, Edge, Brave, Firefox or Safari, and use the browser's **Install app** / **Add to Home Screen** action. On Chromium browsers the player also shows **More → Install Veena** when installation is available.

The service worker keeps the app shell available offline after the first visit. Playlists, search, playback, user sign-in and state events still need the Veena server. Changes to playlists need the server; the cached player opens and shows the last saved page when the network is offline.

## Android

The Android app is a native WebView app with six home-screen widgets. It connects to your Veena server URL. On first start, enter the URL (for example `https://veena-pi.example.ts.net` or `http://10.0.2.2:8899` on an emulator). If the server asks for a sign-in, enter your user name and password on the next screen. You can change the server later under **More → Server settings**, which opens the same **Settings → Server** picker as the browser, with the server URL field, saved servers, sign-in, password change and admin user management. **More → Refresh widgets** updates the home-screen widgets. The Android app has no top title bar, so the web player uses the full screen. You do not need a server for local use in the browser extension or the desktop app; a server is only needed when you share one library between devices.

The app cleans the address before it saves it: you can omit `http://` or `https://`, and a Tailscale `.ts.net` name uses HTTPS first. The app checks `/api/health` and confirms that the server is Veena before it saves the address. If the check fails, the setup screen stays open and shows the error. Successful servers are added to **Saved servers** for quick switching. If a saved server stops responding later, the app opens the setup screen with the error and the saved server list instead of the browser error page.

Build the debug APK:

```bash
cd apps/android
./gradlew assembleDebug
```

On Windows, use `gradlew.bat assembleDebug`. The APK is written to:

```text
apps/android/app/build/outputs/apk/debug/app-debug.apk
```

Install it on a device or emulator with `adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk`.

The project needs Android SDK Platform 36 and build tools. Set `sdk.dir` in `apps/android/local.properties` or set `ANDROID_HOME`.

### Widgets

Add widgets from the Android home-screen widget picker:

| Widget | Default size | Minimum size | Action |
| --- | --- | --- | --- |
| Veena: Last track played | 1:2 (tall) | 1x1 | Shows the last played track; play starts it again. |
| Veena: Last playlist played | 1:2 (tall) | 1x1 | Shows the last played playlist; play starts the playlist. |
| Veena: Last playlist group played | 1:2 (tall) | 1x1 | Shows the last played group; play starts the group. |
| Veena: My playlist | 1:1 (square) | 1x1 | Shows a playlist you choose; play starts it. |
| Veena: My track | 1:1 (square) | 1x1 | Shows a track you choose; play starts it. |
| Veena: My radio | 1:1 (square) | 1x1 | Starts My radio. |

The first three use the 1:2 tall card layout. The last three use the 1:1 square layout. You can resize every widget down to one cell (1x1). At small sizes the widget shows only the cover art and the play button. All widgets use the dark Veena card style, rounded cover art with an overlaid gradient play button, a small pill badge and the selected font. The widget design follows the player appearance settings: **Gradient colors** tint the card, cover fallback and play button; **UI size** scales the widget text; and **Font** changes the widget typeface (Geist, Roboto, Martian Mono or Host Grotesk). Each widget has its own preview image in the Android widget picker. The two "My ..." widgets ask you to choose a playlist or track when you add them. Tap the play button on an empty "My ..." widget to choose again.

Widgets read the library from the configured Veena server. They refresh when you open the app, when playback changes while the app is open, when you tap a play button, and about every 30 minutes. When the server asks for a sign-in, sign in in the app once; the app saves the session token for the widgets. If the admin removes or signs out that user, sign in again. The phone and the server must be able to reach each other (for example through Tailscale). You do not need a server to use Veena locally on one device: the browser extension runs fully in the browser, and the desktop app starts its own local server on the computer. Connect a server when you want to share one library between devices, including the Android app and its widgets.

In split-screen on Android, drag a Veena JSON export or an audio/video file from another app onto the Veena app to import it. On iPad, drag files from Files or another app onto the player.

Background playback: the Android app keeps the WebView media session active when the app goes to the background, so tracks continue and advance to the next song automatically. The player also schedules an end-of-track timer for embedded sources and resumes the current track at the saved position after a page reload (instead of restarting it from the beginning).

Regenerate the widget preview images after design changes:

```bash
node scripts/render-widget-previews.mjs
```

## Windows, Linux and macOS desktop app

The desktop app is an Electron window. It starts the bundled Veena server on a random local port, stores the library in the app data folder, and opens the player. It does not need a separate browser or Node.js installation after packaging. You do not need to install or configure a separate server for the desktop app; it runs locally on this computer. The Windows and Linux windows use a custom title bar with a Veena menu for **Open in Browser**, **Open Data Folder**, **Reload**, **Developer Tools** and **Quit Veena**; the title bar has no Veena icon. You can drag JSON exports or audio/video files onto the window to import them. In **Settings → Server**, use **Local only** to keep data on this computer, or choose **Server** and enter a server URL to share one library between devices; saved servers appear in a list. If a saved server cannot be reached, the app uses the local server and shows a note. The same **Settings → Server** section has the user account: sign in, change the password, and (as admin) add or remove users. The bundled local server starts with the **admin** user and no password; set a password there if other people can reach it.

Install dependencies and run from source:

```bash
npm --prefix apps/desktop install
npm --prefix apps/desktop start
```

Build unpacked apps for Windows and Linux:

```bash
npm --prefix apps/desktop run build
```

Build only one platform:

```bash
npm --prefix apps/desktop run build:win
npm --prefix apps/desktop run build:linux
npm --prefix apps/desktop run build:mac
```

On Windows, `run-app.cmd` in the repo root opens the built app at `apps/desktop/dist/Veena-win32-x64/Veena.exe`. `run-installer.cmd` opens the built setup file in `apps/desktop/dist`. If a file is missing, the script shows the build command to run.

On macOS, build for Apple Silicon or Intel chips with the architecture flag:

```bash
node apps/desktop/build.mjs darwin --arch=arm64
node apps/desktop/build.mjs darwin --arch=x64
```

macOS builds need macOS with Xcode or the Xcode command line tools. They are unsigned development builds and open from `apps/desktop/dist/Veena-darwin-<arch>/Veena.app`. To share them, sign and notarize the app with your Apple Developer account. The macOS app has the standard About, Edit and Window menus, and `⌘W` / `⌘Q` work as usual.

Build output:

```text
apps/desktop/dist/Veena-win32-x64/Veena.exe
apps/desktop/dist/Veena-linux-x64/veena
apps/desktop/dist/Veena-darwin-arm64/Veena.app
apps/desktop/dist/Veena-darwin-x64/Veena.app
```

### Windows installer

After you build the Windows app, build the branded installer:

```bash
npm run app:windows:installer
```

The installer is written to `apps/desktop/dist/Veena-Setup-<package version>.exe`. The build needs NSIS 3.11 with `makensis`: extract NSIS to `.tools/nsis/nsis-3.11`, install it on Windows, or set `MAKENSIS` to `makensis.exe`. The installer script and artwork are in `apps/desktop/installer/`.

The installer has a dark Veena-branded welcome and finish sidebar, a custom header, the Veena app icon, a shortcuts page, and a Finish page with **Launch Veena** checked. It installs for the current Windows user, so it does not ask for administrator rights. It copies the app to `%LOCALAPPDATA%\Programs\Veena`, adds Start menu and desktop shortcuts, registers **Veena** in Windows Settings → Apps, and includes a matching uninstaller. During uninstall, you can choose whether to keep your library and settings; they are kept by default.

If you build the Linux app on Windows, run this once on Linux to restore the executable bits:

```bash
chmod +x Veena-linux-x64/veena Veena-linux-x64/chrome-sandbox Veena-linux-x64/chrome_crashpad_handler
```

The **Veena** menu has **Open in Browser** and **Open Data Folder**. The library is saved in the user data folder (`%APPDATA%\veena-desktop`), not inside the installation folder.

The Windows installer bundles the Geist font files (`apps/desktop/installer/fonts/`) and loads them privately for the installer and uninstaller, so all wizard text, buttons, checkboxes and labels use Geist. The font is licensed under the SIL Open Font License (`fonts/OFL.txt`).

## iOS

The iOS app is a SwiftUI app with a full-screen `WKWebView` for your self-hosted Veena website. It has a first-run server setup screen, a `/api/health` check, saved servers, inline video playback, and **More → Server settings**, which opens the shared **Settings → Server** picker with the server URL field, saved servers, sign-in, password change and admin user management. If the server asks for a sign-in, the player shows the sign-in form on first open. It needs iOS 16 or newer.

Build on macOS with Xcode 15+ and [XcodeGen](https://github.com/yonaskolb/XcodeGen):

```bash
brew install xcodegen
npm run app:ios:build
```

This creates `apps/ios/Veena.xcodeproj` and builds `apps/ios/build/Build/Products/Debug-iphonesimulator/Veena.app`. Open the project in Xcode to run on a device with your signing team. See [apps/ios/README.md](../apps/ios/README.md).

The app accepts HTTP servers on local networks and asks for local network access. For the iOS Simulator, `http://127.0.0.1:8787` reaches a server on the same Mac. You do not need a server to use Veena locally on one device: the browser extension runs fully in the browser, and the desktop app starts its own local server on the computer.

## Veena CLI

The CLI is a zero-dependency Node.js app (`apps/cli/`) with two modes: an interactive full-screen terminal app, and one-shot commands for scripts.

### Interactive terminal app

Type `veena` with no arguments in a terminal. It needs no configuration:

- When a saved server exists (from `veena connect`), the app connects to it. Open player pages on that server follow along. If the saved server cannot be reached, the app shows a connection error; press `u` to enter another server or switch back to the local library. If the server asks for a sign-in, run `veena login <username>` first; the CLI saves the session for that server.
- With no saved server, the app connects to `VEENA_URL` (default `http://localhost:8787`) when a Veena server answers there. Otherwise it starts a private Veena server on a random local port. The server, the Rust/WASM core, the website player files and a Node.js runtime are bundled. The library is saved in `~/.veena/data` (override with `VEENA_DATA_DIR`), so playlists and settings are kept between runs.

The app shows the Veena header, a now-playing card with volume and current song time, a playlist sidebar and the selected playlist or the queue. It refreshes the state every 2 seconds. Grouped playlists show a `▾` caret and their full group path. The search and import prompts have an editable blinking caret: use `←` / `→`, `Home`, `End`, `Delete` and normal typing to edit the text. The current time comes from the browser player (open it with `o`); it shows `Time: 0:42 / 3:20` when the player reports playback.

| Key | Action |
| --- | --- |
| `↑` / `↓` or `k` / `j` | Move the selection. |
| `Tab` or `←` / `→` | Switch between playlists and tracks. |
| `Enter` | Play the selected playlist (sidebar) or track (tracks list). In Queue view: jump to the selected track. |
| `Space` | Pause or resume. |
| `n` / `p` | Next / previous track. |
| `+` / `-` | Volume up / down in steps of 5%. |
| `1` / `2` | Library view / Queue view. |
| `/` | Open search. Type a query and press `Enter`; choose a result with `↑` / `↓` and press `Enter` to play it now. `Ctrl+A` adds the result to the selected playlist, `Tab` switches the scope (all, online sources, `library`, `groups`), and `Esc` closes search. `library` searches all playlists; `groups` also shows full group paths. Use `←` / `→`, `Home`, `End` and `Delete` to edit the query. |
| `i` | Import a JSON export or an audio/video file. Type or edit a path, or drag a file into the terminal window to paste its path, then press `Enter`. JSON merges into the library; media goes into the selected playlist. `Esc` cancels. |
| `c` | Create a new playlist. |
| `s` / `t` | Toggle shuffle / cycle repeat. |
| `r` | Start My radio. |
| `u` | Connect to a server. Enter a server URL to connect and save it for later runs, or type `local` to switch back to the local library. |
| `o` | Open the player in your browser at the server address. |
| `?` | Show the keyboard shortcuts. |
| `q` | Quit. |

The terminal app controls the library and queue. The browser player plays the audio: press `o` to open it. With the private local server, the browser player uses the same library in `~/.veena/data`. Play commands are sent twice to the player and the player retries start playback, so playback starts without a manual volume change. The player reports progress to `/api/playback`; the terminal shows that time.

The chosen server is saved in `~/.veena/config.json` (override with `VEENA_CONFIG`). `--server` and `VEENA_URL` override the saved server.

### CLI installers

The installers include the CLI, the Veena server, the Rust/WASM core, the website player files and a Node.js runtime. You do not need Node.js or a server before you install.

| Platform | Installer file | What the installer does |
| --- | --- | --- |
| Windows | `Veena-CLI-<version>-windows-x64-setup.exe` | Per-user install, no administrator rights. Copies the app to `%LOCALAPPDATA%\Programs\Veena CLI`, adds that folder to your PATH, creates a **Veena CLI** Start menu shortcut and an uninstall entry in Settings → Apps. Close and reopen terminals to load the new PATH, then type `veena`. |
| Linux | `Veena-CLI-<version>-linux-x64.tar.gz` | Extract the archive, then run `sh veena-cli/install.sh`. Copies the app to `~/.local/share/veena-cli`, adds the `veena` command to `~/.local/bin` and adds that folder to your shell PATH when needed. Remove it with `~/.local/share/veena-cli/uninstall.sh`. |
| macOS | `Veena-CLI-<version>-macos-arm64.pkg` (Apple Silicon) or `Veena-CLI-<version>-macos-x64.pkg` (Intel) | Open the package, or run `sudo installer -pkg Veena-CLI-...pkg -target /`. Installs the app to `/usr/local/veena-cli` and the `veena` command to `/usr/local/bin`. Remove it with `sudo rm -rf /usr/local/veena-cli /usr/local/bin/veena`. |

The installers keep your library in `~/.veena/data` when you uninstall.

Build the installers:

```bash
npm run cli:installer:win     # needs NSIS 3.11 (makensis)
npm run cli:installer:linux   # tar.gz, can be built on any OS
npm run cli:installer:mac     # .pkg for x64 and arm64, needs macOS (pkgbuild)
```

Output files:

```text
apps/cli/dist/Veena-CLI-Setup-<package version>.exe
apps/cli/dist/Veena-CLI-<package version>-linux-x64.tar.gz
apps/cli/dist/Veena-CLI-<package version>-macos-x64.pkg
apps/cli/dist/Veena-CLI-<package version>-macos-arm64.pkg
```

The Windows build uses NSIS from `.tools/nsis/nsis-3.11`, a system install, or the `MAKENSIS` environment variable. The build script downloads the Node.js runtime from nodejs.org once into `.tools/node-cache/`. The Node.js version is pinned in `scripts/build-cli-installers.mjs` (`NODE_VERSION`); set `VEENA_NODE_VERSION` to change it.

The installer sets the version from `VEENA_VERSION` or `apps/cli/package.json`.

### Run from the repo

```bash
node apps/cli/veena.js                              # interactive app, local library
node apps/cli/veena.js --server http://localhost:8787 playlists
npm run cli -- --server http://localhost:8787 now
```

On Windows you can also double-click `run-cli.cmd` in the repo root, or run it with arguments, for example `run-cli.cmd --server http://localhost:8787 playlists`.

Or install the `veena` command with `npm link` (or `npm install -g .`) inside `apps/cli`:

```bash
cd apps/cli
npm link
veena
```

Save a server URL once with `veena connect`, use `VEENA_URL`, or pass `--server <url>`:

```bash
veena connect https://veena-pi.example.ts.net
veena login admin
veena playlists
```

The admin starts without a password, so `veena login admin` with an empty password works on a new server. `veena login` prompts for the password; you can also pass `--password <password>` or set `VEENA_PASSWORD`. The session token is saved for that server. Run `veena logout` to remove it.

`--server` takes priority over `VEENA_URL`, and `VEENA_URL` takes priority over the saved server. Run `veena disconnect` to remove the saved server.

### One-shot commands

The one-shot commands control a running Veena server (the self-hosted website, desktop app server, local interactive app server, Android server URL or iOS server URL). They use the server's `/api/core` and `/api/search` HTTP API, so changes appear in open player pages right away. Without a running server, use the interactive app (`veena`) or start the server first with `node server/server.mjs`.

| Command | What it does |
| --- | --- |
| `tui` | Open the interactive terminal app. |
| `connect <url>` | Check that a Veena server answers, then save its URL for later commands. |
| `disconnect` | Remove the saved server URL. |
| `login <username> [--password <pw>]` | Sign in to the server and save the session for later commands. Prompts for the password when omitted. |
| `logout` | Remove the saved session for the server. |
| `playlists [--group <group>]` | List playlists with track counts and active marker. With `--group`, include playlists in that group and its subgroups. |
| `groups` | Show the playlist group tree with `▾` carets and nested paths. |
| `show <playlist> [--limit <n>]` | List tracks in a playlist. |
| `create <name>` | Create a playlist. |
| `remove <playlist> <track>` | Remove a track (by number, title or id). |
| `search <query> [--source <source>] [--limit <n>]` | Search YouTube Music, Spotify, SoundCloud, Deezer, ARD or ZDF. Add `--library` to search the local library, and `--group <group>` to limit library results to that group and its subgroups. |
| `import <file>... [--playlist <playlist>] [--replace]` | Import JSON exports or audio/video files. JSON merges by default; `--replace` replaces all data. Media files upload to the server and go into `--playlist`, or into the active playlist when `--playlist` is omitted. |
| `add <playlist> <query> [--source <source>] [--index <n>]` | Add a search result to a playlist (default: first YouTube Music result). |
| `play <playlist> [track]` | Play a playlist or start at a track. |
| `now` | Show the current track, playback state and current time when the browser player reports it. |
| `queue [--limit <n>]` | Show the queue. |
| `pause`, `resume`, `toggle`, `next`, `prev` | Control playback. |
| `volume <0-100>` | Set the volume. |
| `radio [--limit <n>]` | Start My radio. |

Add `--json` for machine-readable output. Playlist and track arguments accept an id, a full name/title, or a unique part of the name/title. Aliases: `ls`, `tracks`, `np`, `vol`.
