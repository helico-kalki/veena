// Minimal ZIP writer used for Firefox and Safari extension packages.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function listFiles(dir, base = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, rel, out);
    else if (entry.isFile()) out.push({ rel, full });
  }
  return out;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

export function zipDirectory(sourceDir, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const { time, day } = dosDateTime();
  const local = [];
  const central = [];
  let offset = 0;

  for (const { rel, full } of listFiles(sourceDir)) {
    const name = Buffer.from(rel.replace(/\\/g, '/'), 'utf8');
    const raw = fs.readFileSync(full);
    const crc = crc32(raw);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;

    const localHead = Buffer.alloc(30);
    localHead.writeUInt32LE(0x04034b50, 0);
    localHead.writeUInt16LE(20, 4);
    localHead.writeUInt16LE(0x0800, 6);
    localHead.writeUInt16LE(method, 8);
    localHead.writeUInt16LE(time, 10);
    localHead.writeUInt16LE(day, 12);
    localHead.writeUInt32LE(crc, 14);
    localHead.writeUInt32LE(data.length, 18);
    localHead.writeUInt32LE(raw.length, 22);
    localHead.writeUInt16LE(name.length, 26);
    localHead.writeUInt16LE(0, 28);

    local.push(localHead, name, data);

    const centralHead = Buffer.alloc(46);
    centralHead.writeUInt32LE(0x02014b50, 0);
    centralHead.writeUInt16LE(20, 4);
    centralHead.writeUInt16LE(20, 6);
    centralHead.writeUInt16LE(0x0800, 8);
    centralHead.writeUInt16LE(method, 10);
    centralHead.writeUInt16LE(time, 12);
    centralHead.writeUInt16LE(day, 14);
    centralHead.writeUInt32LE(crc, 16);
    centralHead.writeUInt32LE(data.length, 20);
    centralHead.writeUInt32LE(raw.length, 24);
    centralHead.writeUInt16LE(name.length, 28);
    centralHead.writeUInt16LE(0, 30);
    centralHead.writeUInt16LE(0, 32);
    centralHead.writeUInt16LE(0, 34);
    centralHead.writeUInt16LE(0, 36);
    centralHead.writeUInt32LE(0, 38);
    centralHead.writeUInt32LE(offset, 42);
    central.push(centralHead, name);

    offset += localHead.length + name.length + data.length;
  }

  const centralSize = central.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  fs.writeFileSync(outFile, Buffer.concat([...local, ...central, end]));
  return outFile;
}
