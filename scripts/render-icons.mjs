// Renders extension/icons/icon.svg to the PNG sizes required by the manifest.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = path.join(root, 'extension', 'icons');
const svg = fs.readFileSync(path.join(iconsDir, 'icon.svg'), 'utf8');

const candidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const chrome = process.env.CHROME_PATH || candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error('No Chrome/Chromium/Brave binary found. Set CHROME_PATH.');
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'veena-icons-'));
for (const size of [16, 32, 48, 128]) {
  const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style></head><body>${svg}</body></html>`;
  const htmlPath = path.join(tmp, `icon-${size}.html`);
  const pngPath = path.join(iconsDir, `icon${size}.png`);
  fs.writeFileSync(htmlPath, html);
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-sandbox',
    '--default-background-color=00000000',
    '--force-device-scale-factor=1',
    `--window-size=${size},${size}`,
    `--screenshot=${pngPath}`,
    `file:///${htmlPath.replace(/\\/g, '/')}`,
  ];
  execFileSync(chrome, args, { stdio: 'ignore' });
  const kb = (fs.statSync(pngPath).size / 1024).toFixed(1);
  console.log(`icons/icon${size}.png (${kb} KB)`);
}
fs.rmSync(tmp, { recursive: true, force: true });
