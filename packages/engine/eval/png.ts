// Минимальный декодер PNG для оценки на датасете (Node, без зависимостей):
// 8 бит — серый, RGB, серый+альфа, RGBA; палитра 1/2/4/8 бит. Без чересстрочной развёртки.

import { deflateSync, inflateSync } from 'node:zlib';

export interface Rgba { width: number; height: number; data: Uint8Array }

export function decodePng(buf: Uint8Array): Rgba {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (sig.some((v, i) => buf[i] !== v)) throw new Error('не PNG');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 8;
  let type = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  while (pos < buf.length) {
    const len = dv.getUint32(pos);
    const name = String.fromCharCode(...buf.subarray(pos + 4, pos + 8));
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      width = dv.getUint32(pos + 8);
      height = dv.getUint32(pos + 12);
      depth = body[8]!;
      type = body[9]!;
      if (body[12]) throw new Error('чересстрочный PNG не поддерживается');
    } else if (name === 'PLTE') palette = body;
    else if (name === 'tRNS') trns = body;
    else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) throw new Error(`тип цвета ${type} не поддерживается`);
  if (depth !== 8 && !(depth < 8 && (type === 0 || type === 3))) throw new Error(`глубина ${depth} не поддерживается`);
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((width * channels * depth) / 8);
  const px = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let v = line[i]!;
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[i] = v & 255;
    }
    prev = out;
  }
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let r: number;
      let g: number;
      let b: number;
      let al = 255;
      if (depth < 8) {
        const bit = x * depth;
        const v = (px[y * stride + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        if (type === 3) {
          r = palette![v * 3]!; g = palette![v * 3 + 1]!; b = palette![v * 3 + 2]!;
          if (trns && v < trns.length) al = trns[v]!;
        } else {
          r = g = b = Math.round((v * 255) / ((1 << depth) - 1));
        }
      } else {
        const i = y * stride + x * channels;
        if (type === 0) r = g = b = px[i]!;
        else if (type === 2) { r = px[i]!; g = px[i + 1]!; b = px[i + 2]!; }
        else if (type === 3) {
          const v = px[i]!;
          r = palette![v * 3]!; g = palette![v * 3 + 1]!; b = palette![v * 3 + 2]!;
          if (trns && v < trns.length) al = trns[v]!;
        } else if (type === 4) { r = g = b = px[i]!; al = px[i + 1]!; }
        else { r = px[i]!; g = px[i + 1]!; b = px[i + 2]!; al = px[i + 3]!; }
      }
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = al;
    }
  }
  return { width, height, data };
}

/** Кодирование RGBA в PNG (без сжатия фильтрами) — для отладочных картинок. */
export function encodePng(img: Rgba): Buffer {
  const { width, height, data } = img;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (name: string, body: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const nb = Buffer.concat([Buffer.from(name, 'ascii'), body]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(nb));
    return Buffer.concat([len, nb, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
