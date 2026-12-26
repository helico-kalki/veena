# Veena for Firefox

The Firefox add-on uses the shared Veena extension code in `../../extension` and the Firefox manifest in this folder.

## Build

```bash
npm run browser:firefox:build
```

This creates:

- `apps/firefox/extension/` — an unpacked add-on folder you can load in Firefox.
- `apps/firefox/dist/veena-firefox-<version>.zip` — an upload package for addons.mozilla.org.

The shared scripts use the Promise-based `browser` namespace on Firefox and Safari. The Firefox manifest uses an event page (`background.scripts`) instead of a service worker, because Firefox Manifest V3 does not run service workers.

## Test in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**.
3. Choose `apps/firefox/extension/manifest.json`.

The add-on needs Firefox 140 or newer. It works locally without a server. To share a library, open **More → Server settings** in the player.

## Publish

Create a ZIP again after changes, then upload `apps/firefox/dist/veena-firefox-<version>.zip` on [addons.mozilla.org](https://addons.mozilla.org/developers/). The add-on ID is `veena@veena.local`.
