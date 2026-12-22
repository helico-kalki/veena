# Release apps with GitHub Actions

The workflow in `.github/workflows/release-apps.yml` builds the three app packages in order and attaches each one to a GitHub Release as soon as it is ready: Linux first, then Windows, then Android. It uses GitHub-hosted runners, so you do not need a local Android SDK or Electron environment to make a release.

## What the workflow builds

| Job | Runner | Output file |
| --- | --- | --- |
| Linux desktop app | `ubuntu-latest` | `Veena-<version>-linux-x64.tar.gz` |
| Windows desktop app | `windows-latest` | `Veena-<version>-windows-x64.zip` and `Veena-<version>-windows-x64-setup.exe` |
| Android APK | `ubuntu-latest` | `Veena-<version>-android.apk` |

The Android job builds `assembleDebug`, so the APK is signed with the Android debug key. It installs on a device with `adb install` or by opening the file, but it is not a Play Store upload build. The desktop jobs run `node apps/desktop/build.mjs` and archive the unpacked folder. Unzip or extract the archive, then run `Veena.exe` on Windows or `veena` on Linux. The Windows job also downloads NSIS 3.11, builds the branded per-user `.exe` installer with `scripts/build-windows-installer.mjs`, and publishes it as `Veena-<version>-windows-x64-setup.exe`. The installer needs no administrator rights, installs to `%LOCALAPPDATA%\Programs\Veena`, creates Start menu and desktop shortcuts, and adds an uninstall entry in Windows Settings.

## One-time GitHub setup

1. Push this repository to GitHub.
2. Open **Settings → Actions → General** and make sure Actions are enabled. Under **Workflow permissions**, select **Read and write permissions** so the Linux release step can create a GitHub Release with the built-in `GITHUB_TOKEN`. The workflow also declares `permissions: contents: write`.
3. Check that Actions are allowed to run for tags. No repository secrets are needed for debug APK or desktop packages.
4. If an organization policy blocks `GITHUB_TOKEN` writes, allow the workflow to create releases in the organization settings, or change the release step to use a personal access token secret.

The Android build downloads Android SDK Platform 36 and build tools 36.0.0 from Google. The Windows installer step downloads NSIS 3.11 from SourceForge. The first run takes longer because Gradle, the Android SDK, Electron and NSIS are downloaded. Later runs use the runner caches.

## Optional version bumps before a release

The workflow names files from the release tag. It does not change app versions automatically. Before you tag a release, update these values:

- `apps/android/app/build.gradle`: `versionName` and `versionCode`
- `apps/desktop/package.json`: `version`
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

If a later job fails, the release still contains the files from the jobs that passed. For example, if the Android build fails, the Linux and Windows files stay published.

GitHub generates the release notes from commits since the last release. You can edit the release text after it is created. Tags that do not start with `v` do not start this workflow.

## Run the workflow by hand

1. Open the repository on GitHub.
2. Go to **Actions → Release apps → Run workflow**.
3. Choose the branch and enter a release tag, for example `v0.1.0`.
4. Click **Run workflow**.

If you enter a tag that does not exist yet, the Linux job creates that tag at the selected commit. If you leave the tag empty, all three builds still run in order and upload their files as workflow artifacts, but the release steps are skipped. Download those files from the workflow run page under **Artifacts**.

## Test the release without publishing

Push a tag or run the workflow by hand and wait for the three build jobs. To check the files before publishing, leave the tag input empty in a manual run, download the workflow artifacts, and test them on your devices. Then push the real `v*` tag or run the workflow again with the tag input.

## Local equivalent

Build the same packages on your own computer:

```bash
npm run app:android:build
npm run app:desktop:build
npm run app:windows:installer
```

`npm run app:windows:installer` needs the packaged `apps/desktop/dist/Veena-win32-x64` folder and NSIS 3.11 (`makensis`). Put NSIS in `.tools/nsis/nsis-3.11`, install it on your system, or set `MAKENSIS` to the full `makensis.exe` path.

Local output paths:

```text
apps/android/app/build/outputs/apk/debug/app-debug.apk
apps/desktop/dist/Veena-win32-x64/Veena.exe
apps/desktop/dist/Veena-Setup-<package version>.exe
apps/desktop/dist/Veena-linux-x64/veena
```

On a Windows computer, build the Linux desktop folder first, then run the `chmod` command shown in [apps.md](apps.md#windows-and-linux-desktop-app) on Linux before archiving it. The GitHub workflow does this automatically on the Linux runner.

## Problems and fixes

- **Android SDK license error**: the workflow accepts licenses with `sdkmanager --licenses`. If Google changes the build tools version required by the Android Gradle plugin, update `build-tools;36.0.0` and `platforms;android-36` in the workflow and the SDK line in `docs/apps.md`.
- **Release step cannot create a release**: check **Settings → Actions → General → Workflow permissions** and repository rules. The workflow needs write access to repository contents.
- **Android build fails after Linux and Windows publish**: the release already contains the Linux and Windows files. Fix the Android build, then run the workflow again with the same tag to add the APK to the existing release.
- **Linux app does not start after manual archiving**: extract it on Linux or run `chmod +x` on `veena`, `chrome-sandbox` and `chrome_crashpad_handler`. The published `.tar.gz` keeps these permissions.
- **A manual run did not publish a release**: the tag input was empty. Run again with a tag such as `v0.1.0`, or push the tag.
- **Desktop packaging fails on Windows**: run `npm ci --prefix apps/desktop` first. The workflow does this before packaging.
- **NSIS was not found while building the installer locally**: extract the NSIS 3.11 zip to `.tools/nsis` so `.tools/nsis/nsis-3.11/Bin/makensis.exe` exists, or set `MAKENSIS` to your `makensis.exe` path.
