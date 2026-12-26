// Copies the shared extension runtime (everything except the Chrome manifest)
// into a browser-specific unpacked extension folder.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const extensionDir = path.join(root, 'extension');
export const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

export function copyExtensionRuntime(outDir, manifestPath) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const entry of fs.readdirSync(extensionDir)) {
    if (entry === 'manifest.json') continue;
    const source = path.join(extensionDir, entry);
    const target = path.join(outDir, entry);
    if (fs.statSync(source).isDirectory()) {
      fs.cpSync(source, target, { recursive: true });
    } else {
      fs.copyFileSync(source, target);
    }
  }
  fs.copyFileSync(manifestPath, path.join(outDir, 'manifest.json'));
}
