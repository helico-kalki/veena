// Builds the Rust core to WebAssembly and copies it into the extension.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = path.join(root, 'rust', 'core', 'Cargo.toml');
const src = path.join(root, 'rust', 'core', 'target', 'wasm32-unknown-unknown', 'release', 'veena_core.wasm');
const dest = path.join(root, 'extension', 'core.wasm');

console.log('Building Rust core for wasm32-unknown-unknown (release)...');
execFileSync('cargo', ['build', '--manifest-path', manifest, '--target', 'wasm32-unknown-unknown', '--release'], {
  stdio: 'inherit',
});
fs.copyFileSync(src, dest);
const kb = (fs.statSync(dest).size / 1024).toFixed(1);
console.log(`Copied extension/core.wasm (${kb} KB)`);
