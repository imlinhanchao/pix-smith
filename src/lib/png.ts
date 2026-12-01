/**
 * 最小 PNG 编解码（只处理 8-bit、非隔行、colorType 0/2/4/6）。
 * 够用：OpenAI 返回的贴纸表是标准 PNG；切完再编码回 PNG。
 */
import zlib from "node:zlib";

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA，长度 = width*height*4 */
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buf: Buffer): RgbaImage {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error("不是 PNG 文件");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  const idat: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") {
      palette = Buffer.from(data);
    } else if (type === "tRNS") {
      trns = Buffer.from(data);
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
  }

  if (bitDepth !== 8) throw new Error(`暂不支持的位深：${bitDepth}`);
  if (interlace !== 0) throw new Error("暂不支持隔行 PNG");

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : colorType === 3 ? 1 : 0;
  if (channels === 0) throw new Error(`暂不支持的颜色类型：${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * channels);

  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const row = raw.subarray(rowStart, rowStart + stride);
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      const r = row[x];
      switch (filter) {
        case 0:
          out[x] = r;
          break;
        case 1:
          out[x] = (r + a) & 0xff;
          break;
        case 2:
          out[x] = (r + b) & 0xff;
          break;
        case 3:
          out[x] = (r + ((a + b) >> 1)) & 0xff;
          break;
        case 4:
          out[x] = (r + paeth(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`未知的 PNG 过滤类型：${filter}`);
      }
    }
    prev = out;
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    if (colorType === 6) {
      rgba[o] = pixels[i * 4];
      rgba[o + 1] = pixels[i * 4 + 1];
      rgba[o + 2] = pixels[i * 4 + 2];
      rgba[o + 3] = pixels[i * 4 + 3];
    } else if (colorType === 2) {
      rgba[o] = pixels[i * 3];
      rgba[o + 1] = pixels[i * 3 + 1];
      rgba[o + 2] = pixels[i * 3 + 2];
      rgba[o + 3] = 255;
    } else if (colorType === 0) {
      const g = pixels[i];
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = 255;
    } else if (colorType === 4) {
      const g = pixels[i * 2];
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = pixels[i * 2 + 1];
    } else if (colorType === 3) {
      const idx = pixels[i];
      if (!palette) throw new Error("调色板 PNG 缺少 PLTE");
      rgba[o] = palette[idx * 3];
      rgba[o + 1] = palette[idx * 3 + 1];
      rgba[o + 2] = palette[idx * 3 + 2];
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  return { width, height, data: rgba };
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function encodePng(image: RgbaImage): Buffer {
  const { width, height, data } = image;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/** 双线性缩放（预乘 alpha，避免边缘发黑） */
export function resizeRgba(src: RgbaImage, dstW: number, dstH: number): RgbaImage {
  const out = new Uint8Array(dstW * dstH * 4);
  const sx = src.width / dstW;
  const sy = src.height / dstH;
  const sample = (x: number, y: number, c: number): number => {
    const px = Math.min(src.width - 1, Math.max(0, x));
    const py = Math.min(src.height - 1, Math.max(0, y));
    return src.data[(py * src.width + px) * 4 + c];
  };
  for (let y = 0; y < dstH; y += 1) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = Math.floor(fy);
    const wy = fy - y0;
    for (let x = 0; x < dstW; x += 1) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = Math.floor(fx);
      const wx = fx - x0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [dx, dy, w] of [
        [0, 0, (1 - wx) * (1 - wy)],
        [1, 0, wx * (1 - wy)],
        [0, 1, (1 - wx) * wy],
        [1, 1, wx * wy],
      ] as const) {
        if (w === 0) continue;
        const ia = sample(x0 + dx, y0 + dy, 3) / 255;
        r += sample(x0 + dx, y0 + dy, 0) * ia * w;
        g += sample(x0 + dx, y0 + dy, 1) * ia * w;
        b += sample(x0 + dx, y0 + dy, 2) * ia * w;
        a += ia * w;
      }
      const o = (y * dstW + x) * 4;
      if (a > 0.0001) {
        out[o] = Math.min(255, Math.round(r / a));
        out[o + 1] = Math.min(255, Math.round(g / a));
        out[o + 2] = Math.min(255, Math.round(b / a));
        out[o + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  return { width: dstW, height: dstH, data: out };
}
