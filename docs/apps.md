# Veena apps (Android, Windows, Linux)

The Veena apps use the same self-hosted Veena website, library and Rust/WASM core. Set up the website first (see [Raspberry Pi setup](raspberry-pi.md)) or run it on a computer with `npm start`-style server command (`node server/server.mjs`).

To build and publish all app packages with GitHub Actions, see [Release apps with GitHub Actions](releases.md).

## Android

The Android app is a native WebView app with six home-screen widgets. It connects to your Veena server URL. On first start, enter the URL (for example `https://veena-pi.example.ts.net` or `http://10.0.2.2:8899` on an emulator). You can change it later with **Server settings** in the menu.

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

| Widget | Minimum size | Action |
| --- | --- | --- |
| Veena: Last track played | 1:2 (tall) | Shows the last played track; play starts it again. |
| Veena: Last playlist played | 1:2 (tall) | Shows the last played playlist; play starts the playlist. |
| Veena: Last playlist group played | 1:2 (tall) | Shows the last played group; play starts the group. |
| Veena: My playlist | 1:1 (square) | Shows a playlist you choose; play starts it. |
| Veena: My track | 1:1 (square) | Shows a track you choose; play starts it. |
| Veena: My radio | 1:1 (square) | Starts My radio. |

The first three use the 1:2 tall card layout. The last three use the 1:1 square layout. All widgets use the dark Veena card style, gradient cover area and gradient round play button. The two "My ..." widgets ask you to choose a playlist or track when you add them. Tap the play button on an empty "My ..." widget to choose again.

Widgets read the library from the configured Veena server. They refresh when you open the app, when playback changes while the app is open, when you tap a play button, and about every 30 minutes. The phone and the server must be able to reach each other (for example through Tailscale).

## Windows and Linux desktop app

The desktop app is an Electron window. It starts the bundled Veena server on a random local port, stores the library in the app data folder, and opens the player. It does not need a separate browser or Node.js installation after packaging.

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
```

Build output:

```text
apps/desktop/dist/Veena-win32-x64/Veena.exe
apps/desktop/dist/Veena-linux-x64/veena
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
