// Minimal PNG/JPEG reading and PNG encoding on node:zlib (no npm image libraries).
import { deflateSync, inflateSync } from "node:zlib";

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type PngInfo = { width: number; height: number; bitDepth: number; colorType: number; hasAlpha: boolean; interlaced: boolean };
export type ImageInfo = { format: "png" | "jpeg"; width: number; height: number; hasAlpha: boolean };
export type RawImage = { width: number; height: number; channels: 3 | 4; data: Uint8Array };

type Chunk = { type: string; data: Buffer };

function chunks(buf: Buffer): Chunk[] {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error("Not a PNG file");
  const out: Chunk[] = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString("latin1", p + 4, p + 8);
    if (p + 12 + len > buf.length) throw new Error(`PNG chunk ${type} is truncated`);
    out.push({ type, data: buf.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === "IEND") break;
  }
  if (out[0]?.type !== "IHDR") throw new Error("PNG has no IHDR chunk");
  return out;
}

function header(ihdr: Buffer) {
  return {
    width: ihdr.readUInt32BE(0),
    height: ihdr.readUInt32BE(4),
    bitDepth: ihdr[8],
    colorType: ihdr[9],
    interlaced: ihdr[12] === 1,
  };
}

export function pngInfo(buf: Buffer): PngInfo {
  const cs = chunks(buf);
  const h = header(cs[0].data);
  const hasAlpha = h.colorType === 4 || h.colorType === 6 || cs.some((c) => c.type === "tRNS");
  return { ...h, hasAlpha };
}

export function jpegInfo(buf: Buffer): { width: number; height: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("Not a JPEG file");
  let p = 2;
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff) throw new Error("Malformed JPEG marker");
    const m = buf[p + 1];
    if (m === 0xff) { p++; continue; } // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; } // markers without length
    const len = buf.readUInt16BE(p + 2);
    // SOF0–SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (p + 9 > buf.length) break;
      return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7) };
    }
    if (m === 0xd9 || m === 0xda) break; // EOI / start of scan before any SOF
    p += 2 + len;
  }
  throw new Error("JPEG has no SOF marker");
}

export function imageInfo(buf: Buffer): ImageInfo {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return { format: "jpeg", ...jpegInfo(buf), hasAlpha: false };
  const i = pngInfo(buf);
  return { format: "png", width: i.width, height: i.height, hasAlpha: i.hasAlpha };
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

const SAMPLES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function decodePng(buf: Buffer): RawImage {
  const cs = chunks(buf);
  const { width, height, bitDepth, colorType, interlaced } = header(cs[0].data);
  if (interlaced) throw new Error("Interlaced (Adam7) PNGs are not supported; re-save without interlacing");
  const spp = SAMPLES[colorType];
  if (!spp) throw new Error(`Unknown PNG colour type ${colorType}`);
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error(`PNG bit depth ${bitDepth} is not supported (8 or 16 only)`);
  if (colorType === 3 && bitDepth !== 8) throw new Error("Palette PNGs must be 8-bit");

  const bpp = (spp * bitDepth) / 8; // bytes per pixel
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(cs.filter((c) => c.type === "IDAT").map((c) => c.data)));
  if (raw.length < (stride + 1) * height) throw new Error("PNG image data is truncated");

  // Unfilter in place into `px`.
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, row = y * stride, prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= bpp ? px[row + x - bpp] : 0;
      const b = y > 0 ? px[prev + x] : 0;
      const c = y > 0 && x >= bpp ? px[prev + x - bpp] : 0;
      let out: number;
      switch (ft) {
        case 0: out = v; break;
        case 1: out = v + a; break;
        case 2: out = v + b; break;
        case 3: out = v + ((a + b) >> 1); break;
        case 4: out = v + paeth(a, b, c); break;
        default: throw new Error(`Unknown PNG filter type ${ft} on row ${y}`);
      }
      px[row + x] = out & 0xff;
    }
  }

  // Down-convert 16-bit to 8-bit (keep the high byte).
  const s8 = bitDepth === 16 ? px.filter((_, i) => i % 2 === 0) : px;

  const pal = cs.find((c) => c.type === "PLTE")?.data;
  const trns = cs.find((c) => c.type === "tRNS")?.data;
  const hasAlpha = colorType === 4 || colorType === 6 || !!trns;
  const channels: 3 | 4 = hasAlpha ? 4 : 3;
  const n = width * height;
  const data = new Uint8Array(n * channels);
  // tRNS for grey/RGB is a 16-bit sample value; compare against the original-depth samples.
  const key = (i: number, k: number) => (bitDepth === 16 ? (px[(i * spp + k) * 2] << 8) | px[(i * spp + k) * 2 + 1] : px[i * spp + k]);
  for (let i = 0; i < n; i++) {
    let r: number, g: number, b: number, a = 255;
    if (colorType === 3) {
      const idx = s8[i];
      if (!pal || idx * 3 + 2 >= pal.length) throw new Error("PNG palette index out of range");
      r = pal[idx * 3]; g = pal[idx * 3 + 1]; b = pal[idx * 3 + 2];
      if (trns && idx < trns.length) a = trns[idx];
    } else if (colorType === 0 || colorType === 4) {
      r = g = b = s8[i * spp];
      if (colorType === 4) a = s8[i * spp + 1];
      else if (trns && trns.length >= 2 && key(i, 0) === trns.readUInt16BE(0)) a = 0;
    } else {
      r = s8[i * spp]; g = s8[i * spp + 1]; b = s8[i * spp + 2];
      if (colorType === 6) a = s8[i * spp + 3];
      else if (trns && trns.length >= 6 && key(i, 0) === trns.readUInt16BE(0) && key(i, 1) === trns.readUInt16BE(2) && key(i, 2) === trns.readUInt16BE(4)) a = 0;
    }
    data[i * channels] = r; data[i * channels + 1] = g; data[i * channels + 2] = b;
    if (channels === 4) data[i * channels + 3] = a;
  }
  return { width, height, channels, data };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encode 8-bit RGB/RGBA pixels. Each row uses Sub or Up, whichever has the smaller absolute sum. */
export function encodePng(rgb: Uint8Array, width: number, height: number, channels: 3 | 4): Buffer {
  const stride = width * channels;
  if (rgb.length < stride * height) throw new Error("Pixel buffer is smaller than width × height × channels");
  const raw = Buffer.alloc((stride + 1) * height);
  const sub = new Uint8Array(stride), up = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    let sSub = 0, sUp = 0;
    for (let x = 0; x < stride; x++) {
      const v = rgb[row + x];
      sub[x] = (v - (x >= channels ? rgb[row + x - channels] : 0)) & 0xff;
      up[x] = (v - (y > 0 ? rgb[row - stride + x] : 0)) & 0xff;
      sSub += sub[x] < 128 ? sub[x] : 256 - sub[x];
      sUp += up[x] < 128 ? up[x] : 256 - up[x];
    }
    const o = y * (stride + 1);
    raw[o] = sUp < sSub ? 2 : 1;
    raw.set(sUp < sSub ? up : sub, o + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Composite over `background` and return an RGB PNG. Input without alpha is returned unchanged. */
export function flattenPng(buf: Buffer, background: [number, number, number] = [255, 255, 255]): Buffer {
  if (!pngInfo(buf).hasAlpha) return buf;
  const img = decodePng(buf);
  return encodePng(flattenRaw(img, background), img.width, img.height, 3);
}

function flattenRaw(img: RawImage, bg: [number, number, number]): Uint8Array {
  if (img.channels === 3) return img.data;
  const n = img.width * img.height, out = new Uint8Array(n * 3), d = img.data;
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3];
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round((d[i * 4 + k] * a + bg[k] * (255 - a)) / 255);
  }
  return out;
}

/** Crop to the top-left `width` × `height`. */
export function cropTopLeft(img: RawImage, width: number, height: number): RawImage {
  if (width > img.width || height > img.height) throw new Error(`Cannot crop ${img.width}×${img.height} to ${width}×${height}`);
  const c = img.channels, data = new Uint8Array(width * height * c);
  for (let y = 0; y < height; y++) data.set(img.data.subarray(y * img.width * c, (y * img.width + width) * c), y * width * c);
  return { width, height, channels: c, data };
}
