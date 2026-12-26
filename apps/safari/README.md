# Veena for Safari

The Safari Web Extension uses the shared Veena extension code in `../../extension` and the Safari manifest in this folder. It needs Safari 16.4 or newer (macOS 13.3 or newer, or iOS/iPadOS 16.4 or newer for the iOS Safari extension).

## Stage the extension

```bash
npm run browser:safari:build
```

This creates:

- `apps/safari/build/VeenaExtension/` — the unpacked web extension resources.
- `apps/safari/dist/veena-safari-extension-<version>.zip` — a copy for moving to a Mac.

On macOS with Xcode command line tools, the same command runs `xcrun safari-web-extension-converter` to create `apps/safari/Veena/Veena.xcodeproj` and the app targets. If you want to run the converter by hand:

```bash
xcrun safari-web-extension-converter apps/safari/build/VeenaExtension \
  --project-location apps/safari \
  --app-name Veena \
  --bundle-identifier app.veena.safari \
  --swift \
  --no-open
```

## Build and load

1. Open `apps/safari/Veena/Veena.xcodeproj` in Xcode.
2. Choose your team under **Signing & Capabilities**.
3. Set the deployment target to macOS 13.3 or newer (and iOS 16.4 or newer if you also build the iOS Safari extension).
4. Run the **Veena** app target.
5. In Safari, open **Settings → Extensions**, enable Veena, and grant website access.
6. In Safari, use **Develop → Allow Unsigned Extensions** while testing locally.

The Safari manifest uses a non-persistent module background page and `browser.*` promise APIs. Like the Firefox add-on, it works locally without a server; **More → Server settings** in the player connects an optional server.
