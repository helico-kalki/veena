// Renders the branded Windows installer bitmaps (setup backgrounds, buttons, checkboxes).
// Needs Chrome/Chromium/Brave. Writes 24-bit BMP files into apps/desktop/installer/assets.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = path.join(root, 'apps', 'desktop', 'installer', 'assets');
const previewDir = path.join(root, '.tmp-preview');
const fontB64 = fs.readFileSync(path.join(root, 'extension', 'fonts', 'Geist-Variable.woff2')).toString('base64');
const logoSvg = fs.readFileSync(path.join(root, 'extension', 'icons', 'icon.svg'), 'utf8');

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

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function bmpToPng(src, dst) {
  const b = fs.readFileSync(src);
  const off = b.readUInt32LE(10);
  const w = b.readInt32LE(18);
  const h0 = b.readInt32LE(22);
  const bpp = b.readUInt16LE(28);
  const h = Math.abs(h0);
  const flip = h0 > 0;
  const rowSize = Math.ceil((w * bpp) / 32) * 4;
  const ch = bpp / 8;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const sy = flip ? h - 1 - y : y;
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = off + sy * rowSize + x * ch;
      const d = y * (w * 3 + 1) + 1 + x * 3;
      raw[d] = b[i + 2];
      raw[d + 1] = b[i + 1];
      raw[d + 2] = b[i];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(dst, png);
}

function pngToBmp(src, dst) {
  const b = fs.readFileSync(src);
  let pos = 8;
  let w = 0;
  let h = 0;
  let colorType = 0;
  let bitDepth = 0;
  const idats = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos);
    const type = b.toString('ascii', pos + 4, pos + 8);
    const data = b.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('Interlaced PNG is not supported');
    } else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (depth ${bitDepth}, type ${colorType})`);
  }
  const ch = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = w * ch;
  const pixels = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const up = prev[x];
      const c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (a + up) >> 1;
      else if (filter === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      cur[x] = v & 255;
    }
    cur.copy(pixels, y * stride);
    prev = cur;
  }
  const rowSize = Math.ceil((w * 3) / 4) * 4;
  const imageSize = rowSize * h;
  const out = Buffer.alloc(54 + imageSize);
  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(54 + imageSize, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(w, 18);
  out.writeInt32LE(h, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(imageSize, 34);
  out.writeInt32LE(3780, 38);
  out.writeInt32LE(3780, 42);
  for (let y = 0; y < h; y++) {
    const sy = h - 1 - y;
    const row = 54 + y * rowSize;
    for (let x = 0; x < w; x++) {
      const si = sy * stride + x * ch;
      const di = row + x * 3;
      out[di] = pixels[si + 2];
      out[di + 1] = pixels[si + 1];
      out[di + 2] = pixels[si];
    }
  }
  fs.writeFileSync(dst, out);
}

const baseFont = `@font-face{font-family:Geist;src:url(data:font/woff2;base64,${fontB64}) format('woff2');font-weight:100 900;font-style:normal}`;
const commonCss = `${baseFont}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:880px;height:600px;overflow:hidden;background:#120f20}
body{font-family:Geist,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased;position:relative}
.side{position:absolute;left:0;top:0;width:300px;height:600px;overflow:hidden;
  background:
    radial-gradient(120% 80% at 18% 8%, rgba(255,61,139,.30), transparent 62%),
    radial-gradient(110% 70% at 88% 96%, rgba(255,154,61,.30), transparent 62%),
    linear-gradient(165deg,#241239 0%,#1a1030 48%,#2b1230 100%);}
.ring{position:absolute;border-radius:50%;border:1px solid rgba(255,255,255,.07)}
.ring.r1{width:420px;height:420px;left:-60px;top:70px}
.ring.r2{width:300px;height:300px;left:0;top:130px;border-color:rgba(255,255,255,.05)}
.ring.r3{width:540px;height:540px;left:-120px;top:10px;border-color:rgba(255,255,255,.045)}
.brand{position:absolute;left:0;top:150px;width:300px;text-align:center}
.logo{width:84px;height:84px;margin:0 auto;border-radius:26px;filter:drop-shadow(0 16px 34px rgba(255,61,139,.38))}
.logo svg{display:block;width:84px;height:84px}
.name{margin-top:22px;font-size:38px;font-weight:760;letter-spacing:-.025em;color:#f5f3ff;line-height:1}
.tag{margin-top:9px;font-size:13px;font-weight:450;color:#c3b9e0;line-height:1.45}
.eq{position:absolute;left:44px;right:44px;bottom:74px;height:58px;display:flex;align-items:flex-end;justify-content:center;gap:5px;opacity:.9}
.eq i{display:block;width:5px;border-radius:99px;background:linear-gradient(180deg,#ffb066,#ff3d8b 55%,#8b6bff)}
.foot{position:absolute;left:0;right:0;bottom:26px;text-align:center;font-size:8.5px;font-weight:700;letter-spacing:.26em;color:#9e93c6}
.right{position:absolute;left:300px;top:0;width:580px;height:600px;background:#120f20}
.eyebrow{position:absolute;left:52px;top:43px;font-size:10px;font-weight:750;letter-spacing:.17em;color:#ff85bd}
.title{position:absolute;left:52px;top:66px;width:476px;font-size:31px;font-weight:760;letter-spacing:-.025em;line-height:1.15;color:#f5f3ff}
.sub{position:absolute;left:52px;top:114px;width:460px;font-size:12.5px;font-weight:450;line-height:1.5;color:#a9a2c9}
.card{position:absolute;left:52px;top:164px;width:476px;height:108px;border-radius:16px;background:#1c1730;border:1px solid #2e2748}
.card-label{position:absolute;left:20px;top:16px;font-size:9.5px;font-weight:750;letter-spacing:.12em;color:#9a91c2}
.section{position:absolute;left:52px;top:298px;font-size:12px;font-weight:650;color:#cfc8ee;letter-spacing:.01em}
.divider{position:absolute;left:52px;top:462px;width:476px;height:1px;background:rgba(255,255,255,.09)}
.x{position:absolute;left:816px;top:30px;width:28px;height:28px;display:grid;place-items:center;color:#9a91c2}
.x svg{width:16px;height:16px}
.done-badge{position:absolute;left:52px;top:190px;width:64px;height:64px;border-radius:20px;
  background:linear-gradient(135deg,#ff9a3d,#ff3d8b 50%,#7b5cff);
  display:grid;place-items:center;box-shadow:0 16px 36px rgba(255,61,139,.28)}
.done-badge svg{width:28px;height:28px;stroke:#fff;stroke-width:3;fill:none;stroke-linecap:round;stroke-linejoin:round}
.busy{position:absolute;left:52px;top:196px;width:120px;height:6px;border-radius:99px;overflow:hidden;background:rgba(255,255,255,.08)}
.busy i{display:block;height:100%;width:68%;border-radius:99px;background:linear-gradient(90deg,#ff9a3d,#ff3d8b 55%,#7b5cff)}
`;

const eqBars = [18, 30, 14, 40, 24, 52, 34, 58, 28, 44, 22, 50, 36, 56, 30, 46, 20, 38, 26, 42, 16, 30, 22, 14];
const eqHtml = eqBars.map((h) => `<i style="height:${h}px"></i>`).join('');

function sidebar() {
  return `<div class="side">
    <div class="ring r3"></div><div class="ring r1"></div><div class="ring r2"></div>
    <div class="brand">
      <div class="logo">${logoSvg}</div>
      <div class="name">Veena</div>
      <div class="tag">Music, playlists and My radio</div>
    </div>
    <div class="eq">${eqHtml}</div>
    <div class="foot">WINDOWS DESKTOP APP</div>
  </div>`;
}

function installBg() {
  return `<!doctype html><html><head><style>${commonCss}</style></head><body>
    ${sidebar()}
    <div class="right">
      <div class="eyebrow">INSTALLATION</div>
      <div class="title">Install Veena</div>
      <div class="sub">Installs for your Windows user. No administrator rights or extra software are needed.</div>
      <div class="card"><div class="card-label">TARGET FOLDER</div></div>
      <div class="section">Set up for you</div>
      <div class="divider"></div>
    </div>
  </body></html>`;
}

function busyBg() {
  return `<!doctype html><html><head><style>${commonCss}</style></head><body>
    ${sidebar()}
    <div class="right">
      <div class="eyebrow">INSTALLATION</div>
      <div class="title">Installing Veena…</div>
      <div class="sub">Copying files to your computer. This takes only a few seconds.</div>
      <div class="busy"><i></i></div>
    </div>
  </body></html>`;
}

function doneBg() {
  return `<!doctype html><html><head><style>${commonCss}</style></head><body>
    ${sidebar()}
    <div class="right">
      <div class="eyebrow">INSTALLATION</div>
      <div class="title">Veena is ready</div>
      <div class="sub">Veena is installed on your computer. You can start it whenever you like.</div>
      <div class="done-badge"><svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg></div>
    </div>
  </body></html>`;
}

function buttonBg(label) {
  return `<!doctype html><html><head><style>${baseFont}
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:156px;height:46px;overflow:hidden;background:#120f20}
    .btn{width:156px;height:46px;border-radius:14px;display:grid;place-items:center;
      background:linear-gradient(135deg,#ff9a3d 0%,#ff3d8b 52%,#7b5cff 100%);
      box-shadow:0 10px 24px rgba(255,61,139,.25), inset 0 1px 0 rgba(255,255,255,.28);
      color:#fff;font-family:Geist,'Segoe UI',sans-serif;font-size:14.5px;font-weight:650;letter-spacing:.01em}
  </style></head><body><div class="btn">${label}</div></body></html>`;
}

function closeBg() {
  return `<!doctype html><html><head><style>
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:28px;height:28px;overflow:hidden;background:#120f20}
    .x{width:28px;height:28px;border-radius:8px;display:grid;place-items:center}
    svg{width:15px;height:15px;stroke:#9a91c2;stroke-width:2;fill:none;stroke-linecap:round;display:block}
  </style></head><body><div class="x"><svg viewBox="0 0 16 16"><path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5"/></svg></div></body></html>`;
}

function checkboxBg(checked) {
  const inner = checked
    ? `<div class="box on"><svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg></div>`
    : `<div class="box"></div>`;
  return `<!doctype html><html><head><style>
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:18px;height:18px;overflow:hidden;background:#120f20}
    .box{width:18px;height:18px;border-radius:5px;background:#1c1730;border:1.5px solid #40375f;display:grid;place-items:center}
    .box.on{background:linear-gradient(135deg,#ff9a3d,#ff3d8b 55%,#7b5cff);border-color:transparent;box-shadow:0 4px 10px rgba(255,61,139,.3)}
    svg{width:11px;height:11px;stroke:#fff;stroke-width:3.2;fill:none;stroke-linecap:round;stroke-linejoin:round;display:block}
  </style></head><body>${inner}</body></html>`;
}

const shots = [
  { name: 'setup-install.bmp', w: 880, h: 600, html: installBg() },
  { name: 'setup-busy.bmp', w: 880, h: 600, html: busyBg() },
  { name: 'setup-done.bmp', w: 880, h: 600, html: doneBg() },
  { name: 'btn-install.bmp', w: 156, h: 46, html: buttonBg('Install') },
  { name: 'btn-finish.bmp', w: 156, h: 46, html: buttonBg('Finish') },
  { name: 'check-on.bmp', w: 18, h: 18, html: checkboxBg(true) },
  { name: 'check-off.bmp', w: 18, h: 18, html: checkboxBg(false) },
  { name: 'close.bmp', w: 28, h: 28, html: closeBg() },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'veena-installer-'));
fs.mkdirSync(assetsDir, { recursive: true });
for (const shot of shots) {
  const htmlPath = path.join(tmp, `${shot.name}.html`);
  const pngPath = path.join(tmp, `${shot.name}.png`);
  fs.writeFileSync(htmlPath, shot.html);
  execFileSync(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-sandbox',
      '--force-device-scale-factor=1',
      `--window-size=${shot.w},${shot.h}`,
      `--screenshot=${pngPath}`,
      `file:///${htmlPath.replace(/\\/g, '/')}`,
    ],
    { stdio: 'ignore' }
  );
  const bmpPath = path.join(assetsDir, shot.name);
  pngToBmp(pngPath, bmpPath);
  const kb = (fs.statSync(bmpPath).size / 1024).toFixed(1);
  console.log(`assets/${shot.name} (${kb} KB)`);
  if (shot.w === 880) bmpToPng(bmpPath, path.join(tmp, `${shot.name}.preview.png`));
}
fs.mkdirSync(previewDir, { recursive: true });
for (const shot of shots) {
  const pngPath = path.join(tmp, `${shot.name}.png`);
  if (fs.existsSync(pngPath)) fs.copyFileSync(pngPath, path.join(previewDir, `${shot.name}.png`));
}
fs.rmSync(tmp, { recursive: true, force: true });
