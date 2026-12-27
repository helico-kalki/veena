# Release apps with GitHub Actions

The workflow in `.github/workflows/release-apps.yml` builds the app packages in order and attaches each one to a GitHub Release as soon as it is ready: Linux desktop, Windows desktop, Android, Firefox and Safari extension packages, macOS desktop, the iOS Simulator app, then the CLI installers for Linux, Windows and macOS. It uses GitHub-hosted runners, so you do not need a local Android SDK, Xcode or Electron environment to make a release.

## What the workflow builds

| Job | Runner | Output file |
| --- | --- | --- |
| Linux desktop app | `ubuntu-latest` | `Veena-<version>-linux-x64.tar.gz` |
| Windows desktop app | `windows-latest` | `Veena-<version>-windows-x64.zip` and `Veena-<version>-windows-x64-setup.exe` |
| Android APK | `ubuntu-latest` | `Veena-<version>-android.apk` |
| Firefox and Safari extension packages | `ubuntu-latest` | `Veena-<version>-firefox.zip` and `Veena-<version>-safari-extension.zip` |
| macOS desktop app | `macos-latest` | `Veena-<version>-macos-x64.zip` and `Veena-<version>-macos-arm64.zip` |
| iOS Simulator app | `macos-latest` | `Veena-<version>-ios-simulator.zip` |
| Linux CLI installer | `ubuntu-latest` | `Veena-CLI-<version>-linux-x64.tar.gz` |
| Windows CLI installer | `windows-latest` | `Veena-CLI-<version>-windows-x64-setup.exe` |
| macOS CLI installers | `macos-latest` | `Veena-CLI-<version>-macos-x64.pkg` and `Veena-CLI-<version>-macos-arm64.pkg` |

The Android job builds `assembleDebug`, so the APK is signed with the Android debug key. It installs on a device with `adb install` or by opening the file, but it is not a Play Store upload build. The desktop jobs run `node apps/desktop/build.mjs` and archive the unpacked folder. On Windows, unzip and run `Veena.exe`; on Linux, extract the archive and run `veena`; on macOS, unzip the matching architecture and open `Veena.app`. The Windows job also downloads NSIS 3.11, builds the branded per-user `.exe` installer with `scripts/build-windows-installer.mjs`, and publishes it as `Veena-<version>-windows-x64-setup.exe`. The installer needs no administrator rights, installs to `%LOCALAPPDATA%\Programs\Veena`, creates Start menu and desktop shortcuts, and adds an uninstall entry in Windows Settings.

The CLI installer jobs run `node scripts/build-cli-installers.mjs` on each platform. The installers bundle the CLI, the Veena server, the Rust/WASM core, the website files and a Node.js runtime downloaded from nodejs.org. The Linux job publishes the `.tar.gz` installer, the Windows job downloads NSIS 3.11 and publishes the `.exe` installer, and the macOS job uses `pkgbuild` to publish Intel and Apple Silicon `.pkg` installers.

The macOS app builds are unsigned development builds for Intel (`x64`) and Apple Silicon (`arm64`). Sign and notarize them with your Apple Developer account before sharing them widely.

The Firefox package is a ZIP for addons.mozilla.org or temporary loading. The Safari package is the staged web extension ZIP. To build the signed Safari app extension, run `npm run browser:safari:build` on a Mac with Xcode, open `apps/safari/Veena/Veena.xcodeproj`, choose your signing team, and run or archive the app. The iOS Simulator build is unsigned and opens in Xcode's Simulator; build a device IPA from `apps/ios/Veena.xcodeproj` with your signing team. The website PWA needs no release file because the server serves its manifest and service worker.

## One-time GitHub setup

1. Push this repository to GitHub.
2. Open **Settings → Actions → General** and make sure Actions are enabled. Under **Workflow permissions**, select **Read and write permissions** so the Linux release step can create a GitHub Release with the built-in `GITHUB_TOKEN`. The workflow also declares `permissions: contents: write`.
3. Check that Actions are allowed to run for tags. No repository secrets are needed for debug APK, browser extension packages, desktop packages or the unsigned iOS Simulator build.
4. If an organization policy blocks `GITHUB_TOKEN` writes, allow the workflow to create releases in the organization settings, or change the release step to use a personal access token secret.

The Android build downloads Android SDK Platform 36 and build tools 36.0.0 from Google. The Windows installer step downloads NSIS 3.11 from SourceForge. The iOS job installs XcodeGen with Homebrew. The first run takes longer because Gradle, the Android SDK, Electron, NSIS and XcodeGen are downloaded. Later runs use the runner caches.

## Optional version bumps before a release

The workflow names files from the release tag. It does not change app versions automatically. Before you tag a release, update these values:

- `apps/android/app/build.gradle`: `versionName` and `versionCode`
- `apps/cli/package.json`: `version`
- `apps/desktop/package.json`: `version`
- `apps/ios/project.yml`: `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION`
- `apps/firefox/manifest.json` and `apps/safari/manifest.json`: `version`
- `extension/manifest.json`: `version`
- `package.json`: `version`

Commit the version change first.

## Make a release from a tag

Create a tag that starts with `v` and push it:

```bash
git tag v0.1.0
git push origin v0.1.0
```

The tag push starts the **Release apps** workflow. The jobs run one after another:

1. `desktop-linux` builds the Linux app, creates a GitHub Release named after the tag, and adds `Veena-v0.1.0-linux-x64.tar.gz`.
2. `desktop-windows` builds the Windows app and installer, then adds `Veena-v0.1.0-windows-x64.zip` and `Veena-v0.1.0-windows-x64-setup.exe` to the same release.
3. `android` builds the APK, then adds `Veena-v0.1.0-android.apk` to the same release.
4. `browser-extensions` builds the Firefox and Safari packages, then adds `Veena-v0.1.0-firefox.zip` and `Veena-v0.1.0-safari-extension.zip`.
5. `desktop-macos` builds Intel and Apple Silicon apps, then adds `Veena-v0.1.0-macos-x64.zip` and `Veena-v0.1.0-macos-arm64.zip`.
6. `ios-simulator` builds the iOS Simulator app, then adds `Veena-v0.1.0-ios-simulator.zip`.
7. `cli-linux` builds the Linux CLI installer, then adds `Veena-CLI-v0.1.0-linux-x64.tar.gz`.
8. `cli-windows` builds the Windows CLI installer, then adds `Veena-CLI-v0.1.0-windows-x64-setup.exe`.
9. `cli-macos` builds the macOS CLI installers, then adds `Veena-CLI-v0.1.0-macos-x64.pkg` and `Veena-CLI-v0.1.0-macos-arm64.pkg`.

If a later job fails, the release still contains the files from the jobs that passed. For example, if the Android build fails, the Linux and Windows files stay published.

GitHub generates the release notes from commits since the last release. You can edit the release text after it is created. Tags that do not start with `v` do not start this workflow.

## Run the workflow by hand

1. Open the repository on GitHub.
2. Go to **Actions → Release apps → Run workflow**.
3. Choose the branch and enter a release tag, for example `v0.1.0`.
4. Click **Run workflow**.

If you enter a tag that does not exist yet, the Linux job creates that tag at the selected commit. If you leave the tag empty, all builds still run in order and upload their files as workflow artifacts, but the release steps are skipped. Download those files from the workflow run page under **Artifacts**.

## Test the release without publishing

Push a tag or run the workflow by hand and wait for the build jobs. To check the files before publishing, leave the tag input empty in a manual run, download the workflow artifacts, and test them on your devices. Then push the real `v*` tag or run the workflow again with the tag input.

## Local equivalent

Build the same packages on your own computer:

```bash
npm run app:android:build
npm run app:desktop:build
npm run app:windows:installer
npm run browser:build
npm run app:mac:build
npm run app:ios:build
npm run cli:installer:linux
npm run cli:installer:win
npm run cli:installer:mac
```

`npm run app:windows:installer` needs the packaged `apps/desktop/dist/Veena-win32-x64` folder and NSIS 3.11 (`makensis`). Put NSIS in `.tools/nsis/nsis-3.11`, install it on your system, or set `MAKENSIS` to the full `makensis.exe` path. macOS and iOS builds need macOS with Xcode; iOS also needs `xcodegen` (`brew install xcodegen`). `npm run cli:installer:win` needs NSIS too, and `npm run cli:installer:mac` needs macOS with `pkgbuild`. The CLI installer builds download the Node.js runtime once into `.tools/node-cache/`.

Local output paths:

```text
apps/android/app/build/outputs/apk/debug/app-debug.apk
apps/desktop/dist/Veena-win32-x64/Veena.exe
apps/desktop/dist/Veena-Setup-<package version>.exe
apps/desktop/dist/Veena-linux-x64/veena
apps/desktop/dist/Veena-darwin-<arch>/Veena.app
apps/firefox/extension/manifest.json
apps/firefox/dist/veena-firefox-<version>.zip
apps/safari/build/VeenaExtension/manifest.json
apps/safari/dist/veena-safari-extension-<version>.zip
apps/ios/build/Build/Products/Debug-iphonesimulator/Veena.app
apps/cli/dist/Veena-CLI-Setup-<package version>.exe
apps/cli/dist/Veena-CLI-<package version>-linux-x64.tar.gz
apps/cli/dist/Veena-CLI-<package version>-macos-<arch>.pkg
```

On a Windows computer, build the Linux desktop folder first, then run the `chmod` command shown in [apps.md](apps.md#windows-linux-and-macos-desktop-app) on Linux before archiving it. The GitHub workflow does this automatically on the Linux runner.

## Problems and fixes

- **Android SDK license error**: the workflow accepts licenses with `sdkmanager --licenses`. If Google changes the build tools version required by the Android Gradle plugin, update `build-tools;36.0.0` and `platforms;android-36` in the workflow and the SDK line in `docs/apps.md`.
- **Release step cannot create a release**: check **Settings → Actions → General → Workflow permissions** and repository rules. The workflow needs write access to repository contents.
- **A later build fails after earlier files publish**: the release already contains the earlier files. Fix the failing build, then run the workflow again with the same tag to add the remaining files to the existing release.
- **Linux app does not start after manual archiving**: extract it on Linux or run `chmod +x` on `veena`, `chrome-sandbox` and `chrome_crashpad_handler`. The published `.tar.gz` keeps these permissions.
- **macOS app is blocked by Gatekeeper**: the workflow builds unsigned apps. Sign and notarize the app with your Apple Developer account, or right-click the app and choose **Open** for a local test.
- **iOS build fails**: make sure XcodeGen is installed (`brew install xcodegen`) and Xcode command line tools are selected with `xcode-select`.
- **A manual run did not publish a release**: the tag input was empty. Run again with a tag such as `v0.1.0`, or push the tag.
- **Desktop packaging fails on Windows**: run `npm ci --prefix apps/desktop` first. The workflow does this before packaging.
- **NSIS was not found while building the installer locally**: extract the NSIS 3.11 zip to `.tools/nsis` so `.tools/nsis/nsis-3.11/Bin/makensis.exe` exists, or set `MAKENSIS` to your `makensis.exe` path.
