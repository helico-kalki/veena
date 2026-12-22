// Owns the Rust/WASM core, serializes operations and persists the state file.
// This is the website counterpart of extension/background.js.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createCore } from '../extension/core_glue.js';

const READ_ONLY_OPS = new Set([
  'snapshot',
  'search',
  'recommend',
  'search:ytm',
  'search:soundcloud',
  'search:spotify',
  'search:deezer',
  'search:mediathek',
  'url:classify',
  'stats:recap',
]);
// History updates are persisted but not broadcast, so they never re-render open views.
const SILENT_OPS = new Set(['history:start', 'history:progress', 'history:finish', 'history:clear']);

function randomSeed() {
  return ((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0 || 1;
}

export async function createStore({ dataDir, wasmPath }) {
  await fsp.mkdir(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  const wasmBytes = await fsp.readFile(wasmPath);
  const core = await createCore(wasmBytes);

  let saved = null;
  try {
    saved = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn(`Veena: could not read ${stateFile}, starting with an empty library:`, err?.message || err);
    }
  }

  core.call('init', { state: saved, seed: randomSeed(), now: Date.now() });

  async function writeState(state) {
    const tmp = `${stateFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(state));
    await fsp.rename(tmp, stateFile);
  }

  if (!saved) {
    // First run: give the user a playlist to target right away.
    const created = core.call('playlist:create', { name: 'Favorites', now: Date.now() });
    if (created?.state) await writeState(created.state);
  }

  let chain = Promise.resolve();
  const store = {
    onStateChanged: null,
    // Read-only parse helpers for search (synchronous WASM calls).
    call(op, data = {}) {
      return core.call(op, data);
    },
    snapshot() {
      return core.call('snapshot', {});
    },
    runOp(op, data = {}) {
      const run = chain.then(async () => {
        const result = core.call(op, { ...data, now: Date.now() });
        if (!READ_ONLY_OPS.has(op)) {
          if (SILENT_OPS.has(op)) {
            const snap = core.call('snapshot', {});
            if (snap?.state) await writeState(snap.state);
          } else if (result?.state) {
            await writeState(result.state);
            if (store.onStateChanged) store.onStateChanged(result.state, op);
          }
        }
        return result;
      });
      chain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };
  return store;
}
