# Veena apps (browser extensions, PWA, Android, iOS, desktop, CLI)

The Veena apps use the same self-hosted Veena website, library and Rust/WASM core. The browser extensions run locally without a server by default. The website can be installed as a PWA. The Android, iOS and desktop apps connect to the website server, or start a local server in the case of the desktop app. Set up the website first (see [Raspberry Pi setup](raspberry-pi.md)) or run it on a computer with `node server/server.mjs`.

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

Both extensions use the Promise-based `browser` namespace on Firefox and Safari and an event page instead of a Chrome service worker. Like the Chrome extension, they keep the library locally by default. Use **More → Server settings** to connect an optional server.

## PWA

The website is installable as a Progressive Web App (PWA). It has a web app manifest at `/manifest.webmanifest`, 192 and 512 pixel icons, a maskable icon, an Apple touch icon and a service worker at `/sw.js`.

Serve the site over HTTP(S) on a secure origin (for example `http://localhost:8787`, `http://127.0.0.1:8787`, or your HTTPS Tailscale address), open it in Chrome, Edge, Brave, Firefox or Safari, and use the browser's **Install app** / **Add to Home Screen** action. On Chromium browsers the player also shows **More → Install Veena** when installation is available.

The service worker keeps the app shell available offline after the first visit. Playlists, search, playback and state events still need the Veena server. Changes to playlists need the server; the cached player opens and shows the last saved page when the network is offline.

## Android

The Android app is a native WebView app with six home-screen widgets. It connects to your Veena server URL. On first start, enter the URL (for example `https://veena-pi.example.ts.net` or `http://10.0.2.2:8899` on an emulator). You can change it later under **More → Server settings**; **Settings → Server** in the player shows the current server. **More → Refresh widgets** updates the home-screen widgets. The Android app has no top title bar, so the web player uses the full screen. You do not need a server for local use in the browser extension or the desktop app; a server is only needed when you share one library between devices.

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

Widgets read the library from the configured Veena server. They refresh when you open the app, when playback changes while the app is open, when you tap a play button, and about every 30 minutes. The phone and the server must be able to reach each other (for example through Tailscale). You do not need a server to use Veena locally on one device: the browser extension runs fully in the browser, and the desktop app starts its own local server on the computer. Connect a server when you want to share one library between devices, including the Android app and its widgets.

Background playback: the Android app keeps the WebView media session active when the app goes to the background, so tracks continue and advance to the next song automatically. The player also schedules an end-of-track timer for embedded sources and resumes the current track at the saved position after a page reload (instead of restarting it from the beginning).

Regenerate the widget preview images after design changes:

```bash
node scripts/render-widget-previews.mjs
```

## Windows, Linux and macOS desktop app

The desktop app is an Electron window. It starts the bundled Veena server on a random local port, stores the library in the app data folder, and opens the player. It does not need a separate browser or Node.js installation after packaging. You do not need to install or configure a separate server for the desktop app; it runs locally on this computer. **Settings → Server** in the player shows the local server address.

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

The iOS app is a SwiftUI app with a full-screen `WKWebView` for your self-hosted Veena website. It has a first-run server setup screen, a `/api/health` check, saved servers, inline video playback, and **More → Server settings** in the shared player menu. It needs iOS 16 or newer.

Build on macOS with Xcode 15+ and [XcodeGen](https://github.com/yonaskolb/XcodeGen):

```bash
brew install xcodegen
npm run app:ios:build
```

This creates `apps/ios/Veena.xcodeproj` and builds `apps/ios/build/Build/Products/Debug-iphonesimulator/Veena.app`. Open the project in Xcode to run on a device with your signing team. See [apps/ios/README.md](../apps/ios/README.md).

The app accepts HTTP servers on local networks and asks for local network access. For the iOS Simulator, `http://127.0.0.1:8787` reaches a server on the same Mac. You do not need a server to use Veena locally on one device: the browser extension runs fully in the browser, and the desktop app starts its own local server on the computer.

## Veena CLI

The CLI is a zero-dependency Node.js app (`apps/cli/veena.js`) that controls a running Veena server (the self-hosted website, desktop app server, Android server URL or iOS server URL). It uses the server's `/api/core` and `/api/search` HTTP API, so changes appear in open player pages right away.

Run it directly from the repo:

```bash
node apps/cli/veena.js --server http://localhost:8787 playlists
npm run cli -- --server http://localhost:8787 now
```

Or install the `veena` command with `npm link` (or `npm install -g .`) inside `apps/cli`:

```bash
cd apps/cli
npm link
veena playlists
```

Set the server URL once with `VEENA_URL` (default `http://localhost:8787`), or pass `--server <url>`:

```bash
export VEENA_URL=https://veena-pi.example.ts.net
veena playlists
```

Commands:

| Command | What it does |
| --- | --- |
| `playlists [--group <group>]` | List playlists with track counts and active marker. |
| `show <playlist> [--limit <n>]` | List tracks in a playlist. |
| `create <name>` | Create a playlist. |
| `remove <playlist> <track>` | Remove a track (by number, title or id). |
| `search <query> [--source <source>] [--limit <n>]` | Search YouTube Music, Spotify, SoundCloud, Deezer, ARD or ZDF. |
| `add <playlist> <query> [--source <source>] [--index <n>]` | Add a search result to a playlist (default: first YouTube Music result). |
| `play <playlist> [track]` | Play a playlist or start at a track. |
| `now` | Show the current track and playback state. |
| `queue [--limit <n>]` | Show the queue. |
| `pause`, `resume`, `toggle`, `next`, `prev` | Control playback. |
| `volume <0-100>` | Set the volume. |
| `radio [--limit <n>]` | Start My radio. |

Add `--json` for machine-readable output. Playlist and track arguments accept an id, a full name/title, or a unique part of the name/title. Aliases: `ls`, `tracks`, `np`, `vol`.
