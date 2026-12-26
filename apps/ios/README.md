# Veena for iOS

The iOS app is a SwiftUI wrapper around a full-screen `WKWebView` for your self-hosted Veena website. It connects to the same server and library as the Android app, desktop app and website.

## Features

- First-run setup screen with URL cleaning and a `/api/health` check that confirms the server is Veena.
- **Saved servers** for quick switching, with the same server error messages as Android.
- Full-screen player and Recap pages with inline video playback.
- External links open in Safari; links on your Veena server stay in the app.
- **More → Server settings** opens the native server screen. The app injects this entry into the shared More sheet.
- HTTP servers work on local networks (`NSAllowsArbitraryLoads`), and the app asks for local network access.

## Requirements

- macOS with Xcode 15 or newer.
- [XcodeGen](https://github.com/yonaskolb/XcodeGen): `brew install xcodegen`.
- An iOS 16 or newer device or simulator.

## Build

```bash
npm run app:ios:build
```

This runs `xcodegen generate` and `xcodebuild` for the iOS Simulator in `apps/ios`.

To run on a device:

1. Open `apps/ios/Veena.xcodeproj` in Xcode.
2. Choose your team under **Signing & Capabilities**.
3. Select your device and run the **Veena** scheme.

The app icon is `Veena/Assets.xcassets/AppIcon.appiconset/AppIcon.png`, rendered by `scripts/render-icons.mjs`.

## Server address

Use the address of your self-hosted Veena website. For example:

- `http://192.168.1.50:8899` on your local network
- `https://your-pi.your-tailnet.ts.net` with Tailscale
- `http://127.0.0.1:8787` in the iOS Simulator when the server runs on the same Mac

The app checks the server before it saves the address. Change it later under **More → Server settings** in the player.
