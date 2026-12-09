#!/usr/bin/env node
// A stand-in for headless Google Chrome (DRYDOCK_CHROME), for Release's tests: writes a PNG of the window's size
// (20 px taller, as Chrome's can be) to --screenshot, with transparency, so cropping and flattening both run.
// A page without the fonts inlined, or that loads anything from the network, is refused. A page that measures its
// text logs a share as Chrome does (27% when its text says TEXT-HEAVY, else 12%). --pattern=noise makes an image
// whose pixels vary, which doesn't look blank.
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const [w, h] = (arg('window-size') ?? '').split(',').map(Number);
const out = arg('screenshot');
const page = process.argv.at(-1);
if (!w || !h || !out || !page?.startsWith('file://')) {
  console.error('fake chrome: missing arguments');
  process.exit(2);
}
const html = readFileSync(page.slice('file://'.length), 'utf8');
if (/(src|href)=["']https?:/i.test(html) || /url\(\s*['"]?https?:/i.test(html)) {
  console.error('fake chrome: the page loads from the network');
  process.exit(3);
}
const H = h + 20;
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
const row = Buffer.alloc(1 + w * 4);
for (let x = 0; x < w; x++) row.set([30, 120, 200, x % 2 ? 255 : 200], 1 + x * 4);
const noisy = (y) => {
  const r = Buffer.alloc(1 + w * 4);
  for (let x = 0; x < w; x++) r.set([(x * 7 + y * 13) % 256, (x * 31 + y * 3) % 256, (x * y) % 256, 255], 1 + x * 4);
  return r;
};
const raw = Buffer.concat(Array.from({ length: H }, (_, y) => (arg('pattern') === 'noise' ? noisy(y) : row)));
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log(`fake chrome: ${w}x${h}`);
if (html.includes('drydock-text-share')) console.error(`[1:1:1208/120000.000000:INFO:CONSOLE:1] "drydock-text-share=${html.includes('TEXT-HEAVY') ? '0.270' : '0.120'}", source: ${page} (1)`);
