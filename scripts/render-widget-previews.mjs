// Renders the Android home-screen widget preview images (2x PNGs).
// Needs Chrome/Chromium/Brave and the project's puppeteer-core dev dependency.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'apps', 'android', 'app', 'src', 'main', 'res', 'drawable-nodpi');
const fontB64 = fs.readFileSync(path.join(root, 'extension', 'fonts', 'Geist-Variable.woff2')).toString('base64');

const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const chrome = candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error('No Chrome/Chromium/Brave binary found. Set CHROME_PATH.');
  process.exit(1);
}

const ICONS = {
  note: '<path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>',
  playlist: '<path d="M4 6h16v2H4zM4 11h16v2H4zM4 16h10v2H4zM18 14v6l5-3z"/>',
  folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
  radio: '<path d="M4 8h16v12H4zM6 10v2h12v-2zM8 15h6v2H8zM17 15h2v2h-2zM8 3l8 4h-2L8 4z"/>',
  play: '<path d="M8 5v14l11-7z"/>',
};

const css = `
@font-face { font-family: Geist; src: url(data:font/woff2;base64,${fontB64}) format('woff2'); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: transparent; }
body { font-family: Geist, sans-serif; -webkit-font-smoothing: antialiased; }
.card {
  width: 100vw; height: 100vh; overflow: hidden;
  background: linear-gradient(315deg, #2a1d4a 0%, #17102e 48%, #0d0a1a 100%);
  border: 2px solid rgba(255,255,255,.20);
  display: flex; flex-direction: column;
}
.square .card { border-radius: 48px; padding: 24px; }
.tall .card { border-radius: 48px; padding: 28px; }
.badge {
  display: inline-flex; align-items: center; align-self: flex-start;
  padding: 6px 15px; border-radius: 999px;
  background: rgba(255,154,61,.15); border: 2px solid rgba(255,176,103,.25);
  color: #ffc59a; font-size: 17px; font-weight: 600; letter-spacing: .12em; line-height: 1.2;
}
.tall .top { display: flex; align-items: center; justify-content: space-between; }
.wordmark { color: #8f87b3; font-size: 18px; font-weight: 600; letter-spacing: .16em; }
.art-wrap { position: relative; flex: 1; min-height: 0; margin-top: 14px; }
.tall .art-wrap { margin-top: 20px; }
.art {
  width: 100%; height: 100%; border-radius: 36px; overflow: hidden; position: relative;
  background: linear-gradient(135deg, #ff9a3d, #ff3d8b 50%, #7b5cff);
  display: grid; place-items: center;
}
.square .art { border-radius: 32px; }
.art svg { width: 34%; height: 34%; max-width: 96px; max-height: 96px; fill: rgba(255,255,255,.9); filter: drop-shadow(0 8px 18px rgba(0,0,0,.25)); }
.art::after {
  content: ''; position: absolute; inset: 0;
  background: linear-gradient(160deg, rgba(255,255,255,.22), transparent 46%, rgba(0,0,0,.22));
}
.play {
  position: absolute; right: 12px; bottom: 12px; width: 68px; height: 68px; border-radius: 50%;
  background: linear-gradient(45deg, #ffb067, #ff3d8b 50%, #7b5cff);
  border: 2px solid rgba(255,255,255,.4);
  box-shadow: 0 8px 20px rgba(0,0,0,.35);
  display: grid; place-items: center;
}
.play svg { width: 36px; height: 36px; fill: #fff; }
.tall .play { right: 16px; bottom: 16px; width: 88px; height: 88px; }
.tall .play svg { width: 46px; height: 46px; }
.title { color: #f5f3ff; font-weight: 600; line-height: 1.22; overflow: hidden; }
.square .title { margin-top: 14px; font-size: 26px; white-space: nowrap; text-overflow: ellipsis; }
.tall .title { margin-top: 20px; font-size: 30px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.sub { color: #b9b2d6; line-height: 1.3; overflow: hidden; }
.square .sub { margin-top: 2px; font-size: 20px; white-space: nowrap; text-overflow: ellipsis; }
.tall .sub { margin-top: 4px; font-size: 22px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
`;

const previews = [
  { file: 'widget_preview_last_track.png', layout: 'tall', badge: 'LAST TRACK', icon: 'note', title: 'Midnight City', subtitle: 'M83 · Hurry Up, We\'re Dreaming', art: 'linear-gradient(135deg,#ff9a3d,#ff3d8b 50%,#7b5cff)' },
  { file: 'widget_preview_last_playlist.png', layout: 'tall', badge: 'LAST PLAYLIST', icon: 'playlist', title: 'Late Night Drive', subtitle: '24 tracks', art: 'linear-gradient(135deg,#3d8bff,#7b5cff 55%,#ff3d8b)' },
  { file: 'widget_preview_last_group.png', layout: 'tall', badge: 'LAST GROUP', icon: 'folder', title: 'Chill Vibes', subtitle: '3 playlists', art: 'linear-gradient(135deg,#22c1a4,#3d8bff 55%,#7b5cff)' },
  { file: 'widget_preview_selected_playlist.png', layout: 'square', badge: 'MY PLAYLIST', icon: 'playlist', title: 'Favorites', subtitle: '12 tracks', art: 'linear-gradient(135deg,#ff9a3d,#ff3d8b 50%,#7b5cff)' },
  { file: 'widget_preview_selected_track.png', layout: 'square', badge: 'MY TRACK', icon: 'note', title: 'Dreams', subtitle: 'Fleetwood Mac · Rumours', art: 'linear-gradient(135deg,#ffb067,#e5568f 50%,#5a4bd6)' },
  { file: 'widget_preview_radio.png', layout: 'square', badge: 'MY RADIO', icon: 'radio', title: 'My radio', subtitle: 'Songs, favorites and new picks', art: 'linear-gradient(135deg,#7b5cff,#3d8bff 50%,#22c1a4)' },
];

function htmlFor(p) {
  const tall = p.layout === 'tall';
  return `<!doctype html><html><head><style>${css}</style></head><body class="${p.layout}">
    <div class="card">
      ${tall
        ? `<div class="top"><span class="badge">${p.badge}</span><span class="wordmark">VEENA</span></div>`
        : `<span class="badge">${p.badge}</span>`}
      <div class="art-wrap">
        <div class="art" style="background:${p.art}"><svg viewBox="0 0 24 24">${ICONS[p.icon]}</svg></div>
        <div class="play"><svg viewBox="0 0 24 24">${ICONS.play}</svg></div>
      </div>
      <div class="title">${p.title}</div>
      <div class="sub">${p.subtitle}</div>
    </div>
  </body></html>`;
}

fs.mkdirSync(outDir, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--font-render-hinting=none'] });
try {
  const page = await browser.newPage();
  for (const p of previews) {
    const width = 320;
    const height = p.layout === 'tall' ? 640 : 320;
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.setContent(htmlFor(p), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(outDir, p.file), omitBackground: true });
    console.log(`rendered ${p.file}`);
  }
} finally {
  await browser.close();
}
