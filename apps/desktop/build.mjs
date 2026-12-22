// Packages the Veena desktop app for Windows and/or Linux.
// Usage: node build.mjs [win32] [linux]
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const requested = process.argv.slice(2);
const platforms = requested.length ? requested : ['win32', 'linux'];
const valid = new Set(['win32', 'linux']);

for (const platform of platforms) {
  if (!valid.has(platform)) {
    console.error(`Unknown platform: ${platform}. Use win32 or linux.`);
    process.exit(1);
  }
}

const outDir = path.join(__dirname, 'dist');
fs.mkdirSync(outDir, { recursive: true });

for (const platform of platforms) {
  console.log(`Packaging Veena for ${platform}...`);
  const appPaths = await packager({
    dir: __dirname,
    name: 'Veena',
    executableName: platform === 'linux' ? 'veena' : 'Veena',
    platform,
    arch: 'x64',
    out: outDir,
    overwrite: true,
    asar: true,
    icon:
      platform === 'win32'
        ? path.join(__dirname, 'installer', 'assets', 'icon.ico')
        : path.join(repoRoot, 'extension', 'icons', 'icon128.png'),
    extraResource: [
      path.join(repoRoot, 'server'),
      path.join(repoRoot, 'extension'),
      path.join(repoRoot, 'web'),
    ],
    ignore: [/^\/dist(\/|$)/, /^\/build\.mjs$/],
    win32metadata: {
      CompanyName: 'Veena',
      FileDescription: 'Veena music player',
      ProductName: 'Veena',
      InternalName: 'Veena',
    },
  });
  for (const appPath of appPaths) console.log(`Built: ${appPath}`);
}
