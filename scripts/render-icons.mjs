// Renders extension/icons/icon.svg to the PNG sizes required by the manifests,
// the PWA, iOS and macOS (icns).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = path.join(root, 'extension', 'icons');
const svg = fs.readFileSync(path.join(iconsDir, 'icon.svg'), 'utf8');

const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const chrome = candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error('No Chrome/Chromium/Brave binary found. Set CHROME_PATH.');
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'veena-icons-'));

function renderPng(name, size, bodyHtml, options = {}) {
  const { background = '', opaque = false } = options;
  const html = `<!doctype html><html><head><style>
    html,body{margin:0;padding:0;background:transparent;overflow:hidden}
    body{width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;${background}}
    svg{display:block}
  </style></head><body>${bodyHtml}</body></html>`;
  const htmlPath = path.join(tmp, `${name}.html`);
  const pngPath = path.join(iconsDir, name);
  fs.writeFileSync(htmlPath, html);
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-sandbox',
    `--default-background-color=${opaque ? 'ff0a0812' : '00000000'}`,
    '--force-device-scale-factor=1',
    `--window-size=${size},${size}`,
    `--screenshot=${pngPath}`,
    `file:///${htmlPath.replace(/\\/g, '/')}`,
  ];
  execFileSync(chrome, args, { stdio: 'ignore' });
  const kb = (fs.statSync(pngPath).size / 1024).toFixed(1);
  console.log(`icons/${name} (${kb} KB)`);
}

const sizes = [16, 32, 48, 64, 128, 180, 192, 256, 512, 1024];
for (const size of sizes) {
  renderPng(`icon${size}.png`, size, `<div style="width:${size}px;height:${size}px">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</div>`);
}

const padded = (size) => {
  const inner = Math.round(size * 0.72);
  return svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `);
};
renderPng('icon-maskable-512.png', 512, padded(512), {
  background: 'background:radial-gradient(circle at 30% 20%, #241537, #0a0812 72%);',
  opaque: true,
});
renderPng('icon-app-store-1024.png', 1024, padded(1024), {
  background: 'background:radial-gradient(circle at 30% 20%, #241537, #0a0812 72%);',
  opaque: true,
});

function writeIcns(outFile) {
  const entries = [
    ['icp4', 'icon16.png'],
    ['icp5', 'icon32.png'],
    ['icp6', 'icon64.png'],
    ['ic07', 'icon128.png'],
    ['ic08', 'icon256.png'],
    ['ic09', 'icon512.png'],
    ['ic10', 'icon1024.png'],
  ];
  const chunks = [];
  for (const [type, file] of entries) {
    const png = fs.readFileSync(path.join(iconsDir, file));
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, 'ascii');
    head.writeUInt32BE(png.length + 8, 4);
    chunks.push(head, png);
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(body.length + 8, 4);
  fs.writeFileSync(outFile, Buffer.concat([header, body]));
  const kb = (fs.statSync(outFile).size / 1024).toFixed(1);
  console.log(`icons/icon.icns (${kb} KB)`);
}
writeIcns(path.join(iconsDir, 'icon.icns'));

fs.rmSync(tmp, { recursive: true, force: true });
