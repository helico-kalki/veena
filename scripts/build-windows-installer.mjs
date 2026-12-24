// Builds the branded Windows installer for the packaged desktop app.
// Requires the packaged folder from `npm run app:desktop:build` and NSIS.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(root, 'apps', 'desktop');
const installerDir = path.join(desktopDir, 'installer');
const packagedDir = path.join(desktopDir, 'dist', 'Veena-win32-x64');
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const version = String(process.env.VEENA_VERSION || pkg.version || '0.1.0').replace(/^v/i, '');
const version4 = /^\d+\.\d+\.\d+\.\d+$/.test(version)
  ? version
  : `${version}${/^\d+\.\d+\.\d+$/.test(version) ? '.0' : ''}`;

if (!fs.existsSync(path.join(packagedDir, 'Veena.exe'))) {
  console.error('Missing packaged app. Run `npm run app:desktop:build` first.');
  process.exit(1);
}

function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    path.join(root, '.tools', 'nsis', 'nsis-3.11', 'Bin', 'makensis.exe'),
    'C:/Program Files (x86)/NSIS/makensis.exe',
    'C:/Program Files/NSIS/makensis.exe',
    'makensis',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'makensis') {
      const probe = spawnSync('makensis', ['/VERSION'], { encoding: 'utf8' });
      if (probe.status === 0) return 'makensis';
      continue;
    }
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const makensis = findMakensis();
if (!makensis) {
  console.error('NSIS (makensis) was not found.');
  console.error('Download NSIS 3.11 and extract it to .tools/nsis, or set MAKENSIS to makensis.exe.');
  process.exit(1);
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

const packageMb = Math.max(1, Math.round(dirSize(packagedDir) / (1024 * 1024)));
const outFile = path.join(desktopDir, 'dist', `Veena-Setup-${version}.exe`);
console.log(`Building ${path.relative(root, outFile)} (version ${version}, package ${packageMb} MB)...`);
const result = spawnSync(
  makensis,
  [`/DVERSION=${version}`, `/DVERSION4=${version4}`, `/DPACKAGE_MB=${packageMb}`, 'Veena.nsi'],
  { cwd: installerDir, stdio: 'inherit' }
);
if (result.status !== 0) process.exit(result.status ?? 1);
if (!fs.existsSync(outFile)) {
  console.error('Installer was not created:', outFile);
  process.exit(1);
}
const sizeMb = (fs.statSync(outFile).size / (1024 * 1024)).toFixed(1);
console.log(`Built ${path.relative(root, outFile)} (${sizeMb} MB)`);
