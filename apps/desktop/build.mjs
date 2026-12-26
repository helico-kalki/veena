// Packages the Veena desktop app for Windows, Linux and macOS.
// Usage: node build.mjs [win32] [linux] [darwin] [--arch=x64|arm64]
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const rawArgs = process.argv.slice(2);
let platforms = [];
let arch = process.platform === 'darwin' ? process.arch : 'x64';
for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === '--arch') {
    arch = rawArgs[++i] || '';
  } else if (arg.startsWith('--arch=')) {
    arch = arg.slice('--arch='.length);
  } else {
    platforms.push(arg);
  }
}
if (!platforms.length) platforms = process.platform === 'darwin' ? ['darwin'] : ['win32', 'linux'];
const valid = new Set(['win32', 'linux', 'darwin']);
const validArch = new Set(['x64', 'arm64']);

for (const platform of platforms) {
  if (!valid.has(platform)) {
    console.error(`Unknown platform: ${platform}. Use win32, linux or darwin.`);
    process.exit(1);
  }
}
if (!validArch.has(arch)) {
  console.error(`Unknown architecture: ${arch}. Use x64 or arm64.`);
  process.exit(1);
}

const outDir = path.join(__dirname, 'dist');
fs.mkdirSync(outDir, { recursive: true });

for (const platform of platforms) {
  console.log(`Packaging Veena for ${platform} (${arch})...`);
  const appPaths = await packager({
    dir: __dirname,
    name: 'Veena',
    executableName: platform === 'linux' ? 'veena' : 'Veena',
    platform,
    arch,
    out: outDir,
    overwrite: true,
    asar: true,
    appBundleId: platform === 'darwin' ? 'app.veena.desktop' : undefined,
    appCategoryType: platform === 'darwin' ? 'public.app-category.music' : undefined,
    icon:
      platform === 'win32'
        ? path.join(__dirname, 'installer', 'assets', 'icon.ico')
        : platform === 'darwin'
          ? path.join(repoRoot, 'extension', 'icons', 'icon.icns')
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
