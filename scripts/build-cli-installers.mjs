// Builds the Veena CLI installers for Windows, Linux and macOS.
// Each installer bundles the CLI, the Veena server, the Rust/WASM core, the
// website files and a Node.js runtime, so `veena` works without extra setup.
//
// Usage: node scripts/build-cli-installers.mjs [win32] [linux] [darwin] [--arch=x64|arm64]
//   win32  -> apps/cli/dist/Veena-CLI-Setup-<version>.exe (needs NSIS)
//   linux  -> apps/cli/dist/Veena-CLI-<version>-linux-<arch>.tar.gz
//   darwin -> apps/cli/dist/Veena-CLI-<version>-macos-<arch>.pkg (needs macOS pkgbuild)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = path.join(root, 'apps', 'cli');
const installerDir = path.join(cliDir, 'installer');
const distDir = path.join(cliDir, 'dist');
const cacheDir = path.join(root, '.tools', 'node-cache');
const pkg = JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8'));
const version = String(process.env.VEENA_VERSION || pkg.version || '0.1.0').replace(/^v/i, '');
const version4 = /^\d+\.\d+\.\d+\.\d+$/.test(version)
  ? version
  : `${version}${/^\d+\.\d+\.\d+$/.test(version) ? '.0' : ''}`;
const NODE_VERSION = process.env.VEENA_NODE_VERSION || 'v26.15.1';

const rawArgs = process.argv.slice(2);
let arch = 'x64';
const platforms = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === '--arch') {
    arch = rawArgs[++i] || '';
  } else if (arg.startsWith('--arch=')) {
    arch = arg.slice('--arch='.length);
  } else {
    platforms.push(arg);
  }
}
if (!platforms.length) platforms.push(process.platform);
const validPlatforms = new Set(['win32', 'linux', 'darwin']);
const validArch = new Set(['x64', 'arm64']);
for (const platform of platforms) {
  if (!validPlatforms.has(platform)) {
    console.error(`Unknown platform: ${platform}. Use win32, linux or darwin.`);
    process.exit(1);
  }
}
if (!validArch.has(arch)) {
  console.error(`Unknown architecture: ${arch}. Use x64 or arm64.`);
  process.exit(1);
}

const UNIX_WRAPPER = `#!/bin/sh
script="$0"
while [ -h "$script" ]; do
  dir=$(CDPATH= cd -- "$(dirname -- "$script")" && pwd)
  link=$(readlink "$script")
  case "$link" in
    /*) script="$link" ;;
    *) script="$dir/$link" ;;
  esac
done
here=$(CDPATH= cd -- "$(dirname -- "$script")" && pwd)
exec "$here/node" "$here/veena.js" "$@"
`;

const WINDOWS_SH_WRAPPER = `#!/bin/sh
script="$0"
while [ -h "$script" ]; do
  dir=$(CDPATH= cd -- "$(dirname -- "$script")" && pwd)
  link=$(readlink "$script")
  case "$link" in
    /*) script="$link" ;;
    *) script="$dir/$link" ;;
  esac
done
here=$(CDPATH= cd -- "$(dirname -- "$script")" && pwd)
exec "$here/node.exe" "$here/veena.js" "$@"
`;

const WINDOWS_CMD_WRAPPER = '@echo off\r\n"%~dp0node.exe" "%~dp0veena.js" %*\r\n';

function nodeArchive(platform, forArch) {
  const osName = platform === 'win32' ? 'win' : platform === 'darwin' ? 'darwin' : 'linux';
  const name = `node-${NODE_VERSION}-${osName}-${forArch}`;
  const ext = platform === 'win32' ? 'zip' : 'tar.gz';
  return {
    name,
    file: `${name}.${ext}`,
    url: `https://nodejs.org/dist/${NODE_VERSION}/${name}.${ext}`,
  };
}

async function downloadFile(url, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  console.log(`Downloading ${url}...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}: ${url}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(target, buffer);
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

// GNU tar on Windows needs forward slashes with --force-local for drive paths.
function tarPath(value) {
  return process.platform === 'win32' ? value.replace(/\\/g, '/') : value;
}

async function extractRuntime(platform, forArch) {
  const archive = nodeArchive(platform, forArch);
  const archivePath = path.join(cacheDir, archive.file);
  if (!fs.existsSync(archivePath)) {
    await downloadFile(archive.url, archivePath);
  }
  const extractDir = path.join(cacheDir, archive.name);
  const runtimeName = platform === 'win32' ? 'node.exe' : path.join('bin', 'node');
  const candidatePaths = [
    path.join(extractDir, archive.name, runtimeName),
    path.join(extractDir, runtimeName),
  ];
  const findRuntime = () => candidatePaths.find((p) => fs.existsSync(p)) || null;
  let runtimePath = findRuntime();
  if (!runtimePath) {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    if (platform === 'win32') {
      const bsdtar = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
      let result = fs.existsSync(bsdtar)
        ? spawnSync(bsdtar, ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' })
        : null;
      if (!result || result.status !== 0) {
        result = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-Command', `Expand-Archive -LiteralPath ${psQuote(archivePath)} -DestinationPath ${psQuote(extractDir)} -Force`],
          { stdio: 'inherit' },
        );
      }
      if (result.status !== 0) throw new Error('Could not extract the Node.js runtime zip.');
    } else {
      const tarArgs = ['-xzf', tarPath(archivePath), '-C', tarPath(extractDir)];
      let result = spawnSync('tar', process.platform === 'win32' ? ['--force-local', ...tarArgs] : tarArgs, { stdio: 'inherit' });
      if (result.status !== 0 && process.platform === 'win32') {
        result = spawnSync('tar', tarArgs, { stdio: 'inherit' });
      }
      if (result.status !== 0) throw new Error('Could not extract the Node.js runtime archive.');
    }
  }
  runtimePath = findRuntime();
  if (!runtimePath) throw new Error(`The Node.js runtime was not found after extraction in ${extractDir}`);
  return runtimePath;
}

async function stageCli(platform, forArch) {
  const stageRoot = path.join(distDir, 'stage', `${platform}-${forArch}`);
  const stageDir = path.join(stageRoot, 'veena-cli');
  fs.rmSync(stageRoot, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  for (const file of fs.readdirSync(cliDir)) {
    const full = path.join(cliDir, file);
    if (file.endsWith('.js') && fs.statSync(full).isFile()) {
      fs.copyFileSync(full, path.join(stageDir, file));
    }
  }
  fs.copyFileSync(path.join(cliDir, 'package.json'), path.join(stageDir, 'package.json'));
  for (const dir of ['server', 'extension', 'web']) {
    fs.cpSync(path.join(root, dir), path.join(stageDir, dir), { recursive: true });
  }

  const runtimePath = await extractRuntime(platform, forArch);
  if (platform === 'win32') {
    fs.copyFileSync(runtimePath, path.join(stageDir, 'node.exe'));
    fs.writeFileSync(path.join(stageDir, 'veena.cmd'), WINDOWS_CMD_WRAPPER);
    fs.writeFileSync(path.join(stageDir, 'veena'), WINDOWS_SH_WRAPPER, { mode: 0o755 });
  } else {
    fs.copyFileSync(runtimePath, path.join(stageDir, 'node'));
    fs.chmodSync(path.join(stageDir, 'node'), 0o755);
    fs.copyFileSync(path.join(installerDir, 'install.sh'), path.join(stageDir, 'install.sh'));
    fs.chmodSync(path.join(stageDir, 'install.sh'), 0o755);
    fs.writeFileSync(path.join(stageDir, 'veena'), UNIX_WRAPPER, { mode: 0o755 });
    fs.chmodSync(path.join(stageDir, 'veena'), 0o755);
  }
  return { stageRoot, stageDir };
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

function buildWindowsInstaller(stageDir) {
  const makensis = findMakensis();
  if (!makensis) {
    throw new Error('NSIS (makensis) was not found. Download NSIS 3.11 and extract it to .tools/nsis, or set MAKENSIS to makensis.exe.');
  }
  const outFile = path.join(distDir, `Veena-CLI-Setup-${version}.exe`);
  fs.rmSync(outFile, { force: true });
  console.log(`Building ${path.relative(root, outFile)} (version ${version})...`);
  const result = spawnSync(
    makensis,
    [
      `/DVERSION=${version}`,
      `/DVERSION4=${version4}`,
      `/DSOURCE_DIR=${stageDir}`,
      `/DOUTFILE=${outFile}`,
      'VeenaCLI.nsi',
    ],
    { cwd: installerDir, stdio: 'inherit' },
  );
  if (result.status !== 0) throw new Error(`NSIS failed with code ${result.status ?? 1}.`);
  if (!fs.existsSync(outFile)) throw new Error(`Installer was not created: ${outFile}`);
  return outFile;
}

function buildLinuxTar(stageRoot, forArch) {
  const outFile = path.join(distDir, `Veena-CLI-${version}-linux-${forArch}.tar.gz`);
  fs.rmSync(outFile, { force: true });
  console.log(`Building ${path.relative(root, outFile)} (version ${version})...`);
  const baseArgs = ['-czf', tarPath(outFile), '-C', tarPath(stageRoot), 'veena-cli'];
  const gnuArgs = ['--force-local', '--mode=u+rwx,go+rx', ...baseArgs];
  let result = spawnSync('tar', process.platform === 'win32' ? gnuArgs : baseArgs, { stdio: 'inherit' });
  if (result.status !== 0 && process.platform === 'win32') {
    // bsdtar on Windows has no --force-local/--mode; the install script fixes permissions.
    result = spawnSync('tar', baseArgs, { stdio: 'inherit' });
  }
  if (result.status !== 0) throw new Error(`tar failed with code ${result.status ?? 1}.`);
  if (!fs.existsSync(outFile)) throw new Error(`Archive was not created: ${outFile}`);
  return outFile;
}

function buildMacPkg(stageDir, forArch) {
  if (process.platform !== 'darwin') {
    throw new Error('The macOS .pkg installer must be built on macOS (it uses pkgbuild).');
  }
  const scriptsDir = path.join(installerDir, 'macos');
  const postinstall = path.join(scriptsDir, 'postinstall');
  fs.chmodSync(postinstall, 0o755);
  const outFile = path.join(distDir, `Veena-CLI-${version}-macos-${forArch}.pkg`);
  fs.rmSync(outFile, { force: true });
  console.log(`Building ${path.relative(root, outFile)} (version ${version})...`);
  const result = spawnSync(
    'pkgbuild',
    [
      '--root', stageDir,
      '--identifier', 'app.veena.cli',
      '--version', version,
      '--scripts', scriptsDir,
      '--install-location', '/usr/local/veena-cli',
      outFile,
    ],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) throw new Error(`pkgbuild failed with code ${result.status ?? 1}.`);
  if (!fs.existsSync(outFile)) throw new Error(`Installer was not created: ${outFile}`);
  return outFile;
}

fs.mkdirSync(distDir, { recursive: true });
for (const platform of platforms) {
  console.log(`Packaging Veena CLI for ${platform} (${arch})...`);
  const { stageRoot, stageDir } = await stageCli(platform, arch);
  let outFile;
  if (platform === 'win32') outFile = buildWindowsInstaller(stageDir);
  else if (platform === 'linux') outFile = buildLinuxTar(stageRoot, arch);
  else outFile = buildMacPkg(stageDir, arch);
  const sizeMb = (fs.statSync(outFile).size / (1024 * 1024)).toFixed(1);
  console.log(`Built ${path.relative(root, outFile)} (${sizeMb} MB)`);
}
