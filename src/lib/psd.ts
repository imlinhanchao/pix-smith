/**
 * 最小 PSD（Photoshop 8BPS v1，RGB 8-bit）写出器。
 *
 * 只做「把若干张同尺寸 RGBA 图层按顺序写成一个可编辑 PSD」这一件事：
 * - 图层按传入顺序自下而上（第 1 张是最底层 / 背景）
 * - 每个图层 4 个通道：alpha(-1) + R(0) + G(1) + B(2)，8-bit
 * - 图层通道与合成图都用 RLE(PackBits) 压缩；合成图是 3 通道（白底铺平）
 * - 图层名：pascal 名字用 ASCII 兜底，真名写进 unicode 块（luni），中文名在 PS 里正常显示
 *
 * 纯函数、不依赖 Node / 浏览器 API，可同时在前端（canvas 解码后直接导出）和脚本里用。
 * 尺寸上限：单边 ≤ 30000、像素×图层 ≤ 40M（浏览器内存兜底）。
 */
import type { RgbaImage } from "./png";

export interface PsdLayerInput {
  /** 图层名（可含中文，会写进 luni unicode 块） */
  name: string;
  image: RgbaImage;
}

export const PSD_MAX_LAYERS = 8;
export const PSD_MAX_SIDE = 30_000;
export const PSD_MAX_PIXELS = 40_000_000;

class ByteWriter {
  private parts: Uint8Array[] = [];
  private size = 0;

  bytes(data: Uint8Array | number[]): this {
    const arr = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.parts.push(arr);
    this.size += arr.length;
    return this;
  }

  u8(v: number): this {
    return this.bytes([v & 0xff]);
  }

  u16(v: number): this {
    return this.bytes([(v >> 8) & 0xff, v & 0xff]);
  }

  i16(v: number): this {
    return this.u16(v < 0 ? v + 0x10000 : v);
  }

  u32(v: number): this {
    return this.bytes([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  }

  ascii(text: string): this {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
    return this.bytes(out);
  }

  zeros(n: number): this {
    return this.bytes(new Uint8Array(n));
  }

  get length(): number {
    return this.size;
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** PackBits 编码一行；输出 PSD 的 RLE 行数据 */
export function packBits(row: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < row.length) {
    // 连续相同字节 >= 3 → 重复包
    let run = 1;
    while (i + run < row.length && row[i + run] === row[i] && run < 128) run += 1;
    if (run >= 3) {
      out.push((1 - run) & 0xff, row[i]);
      i += run;
      continue;
    }
    // 字面包：最多 128 字节，遇到后面有 >=3 连续相同就截断
    let len = 0;
    while (i + len < row.length && len < 128) {
      if (i + len + 2 < row.length && row[i + len] === row[i + len + 1] && row[i + len] === row[i + len + 2]) break;
      len += 1;
    }
    if (len === 0) len = 1;
    out.push(len - 1);
    for (let k = 0; k < len; k += 1) out.push(row[i + k]);
    i += len;
  }
  return new Uint8Array(out);
}

/** 把平面按行 PackBits 打包 */
function packPlaneRows(plane: Uint8Array, width: number, height: number): Uint8Array[] {
  const rows: Uint8Array[] = [];
  for (let y = 0; y < height; y += 1) {
    rows.push(packBits(plane.subarray(y * width, (y + 1) * width)));
  }
  return rows;
}

/** 单个通道的 RLE 数据：行字节数 + 行数据（图层通道用；合成图是所有通道共用一个计数区） */
function rlePlane(plane: Uint8Array, width: number, height: number): Uint8Array {
  const rows = packPlaneRows(plane, width, height);
  const writer = new ByteWriter();
  for (const row of rows) writer.u16(row.length);
  for (const row of rows) writer.bytes(row);
  return writer.toBytes();
}

/** 图层通道数据：2 字节压缩方式(1=RLE) + 平面 RLE 数据 */
function layerChannel(plane: Uint8Array, width: number, height: number): Uint8Array {
  const writer = new ByteWriter();
  writer.u16(1);
  writer.bytes(rlePlane(plane, width, height));
  return writer.toBytes();
}

function channelPlane(rgba: Uint8Array, offset: number, pixels: number): Uint8Array {
  const out = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i += 1) out[i] = rgba[i * 4 + offset];
  return out;
}

/** 白底 + 自下而上 alpha 合成，得到 PSD 里的扁平预览（3 通道） */
function flatten(layers: PsdLayerInput[], width: number, height: number): Uint8Array {
  const pixels = width * height;
  const out = new Uint8Array(pixels * 3).fill(255);
  for (const layer of layers) {
    const src = layer.image.data;
    for (let i = 0; i < pixels; i += 1) {
      const alpha = src[i * 4 + 3] / 255;
      if (alpha === 0) continue;
      const o = i * 3;
      if (alpha >= 1) {
        out[o] = src[i * 4];
        out[o + 1] = src[i * 4 + 1];
        out[o + 2] = src[i * 4 + 2];
      } else {
        out[o] = Math.round(src[i * 4] * alpha + out[o] * (1 - alpha));
        out[o + 1] = Math.round(src[i * 4 + 1] * alpha + out[o + 1] * (1 - alpha));
        out[o + 2] = Math.round(src[i * 4 + 2] * alpha + out[o + 2] * (1 - alpha));
      }
    }
  }
  return out;
}

/** pascal 图层名（ASCII 兜底），整块补齐到 4 的倍数 */
function pascalName(name: string): Uint8Array {
  const cleaned = name.replace(/[^\x20-\x7e]/g, "?").slice(0, 200) || "Layer";
  const raw = new Uint8Array(cleaned.length);
  for (let i = 0; i < cleaned.length; i += 1) raw[i] = cleaned.charCodeAt(i);
  const total = 1 + raw.length;
  const padded = Math.ceil(total / 4) * 4;
  const block = new Uint8Array(padded);
  block[0] = raw.length;
  block.set(raw, 1);
  return block;
}

/** unicode 图层名块（'8BIM' + 'luni'）：PhotoShop 用它显示中文名 */
function unicodeNameBlock(name: string): Uint8Array {
  const units = Math.min(name.length, 255);
  const writer = new ByteWriter();
  writer.ascii("8BIM");
  writer.ascii("luni");
  writer.u32(4 + units * 2);
  writer.u32(units);
  for (let i = 0; i < units; i += 1) writer.u16(name.charCodeAt(i));
  return writer.toBytes();
}

/**
 * 把若干张同尺寸 RGBA 图层写成 PSD。
 * @throws 图层数为 0 / 尺寸不一致 / 超过上限
 */
export function buildPsd(layers: PsdLayerInput[]): Uint8Array {
  if (layers.length === 0) throw new Error("PSD 至少需要 1 个图层");
  if (layers.length > PSD_MAX_LAYERS) throw new Error(`一个 PSD 最多 ${PSD_MAX_LAYERS} 层`);
  const width = layers[0].image.width;
  const height = layers[0].image.height;
  if (width <= 0 || height <= 0) throw new Error("图层尺寸无效");
  if (width > PSD_MAX_SIDE || height > PSD_MAX_SIDE) throw new Error(`单边不能超过 ${PSD_MAX_SIDE}px`);
  if (width * height * layers.length > PSD_MAX_PIXELS) {
    throw new Error(`像素 × 图层超过上限（${PSD_MAX_PIXELS / 1_000_000}M），请先缩小图片或减少图层`);
  }
  for (const layer of layers) {
    if (layer.image.width !== width || layer.image.height !== height) {
      throw new Error("所有图层的尺寸必须一致（图层分解输出天然对齐，混入其它尺寸的图会导致错位）");
    }
  }

  const pixels = width * height;
  const header = new ByteWriter()
    .ascii("8BPS")
    .u16(1) // version
    .zeros(6) // reserved
    .u16(3) // composite channels (RGB)
    .u32(height)
    .u32(width)
    .u16(8) // depth
    .u16(3); // RGB color mode

  // 每个图层：alpha + B + G + R 四个通道。
  // 通道 ID 决定语义（-1 alpha / 0 R / 1 G / 2 B），顺序按常见实现（PIL 等）期望的
  // 字母序 A,B,G,R 存放；Photoshop 按 ID 读取，两种顺序都能正确显示。
  const layerChannels = layers.map((layer) => [
    layerChannel(channelPlane(layer.image.data, 3, pixels), width, height),
    layerChannel(channelPlane(layer.image.data, 2, pixels), width, height),
    layerChannel(channelPlane(layer.image.data, 1, pixels), width, height),
    layerChannel(channelPlane(layer.image.data, 0, pixels), width, height),
  ]);

  const records = new ByteWriter();
  layers.forEach((layer, index) => {
    const nameBlock = pascalName(layer.name || `Layer ${index + 1}`);
    const luniBlock = unicodeNameBlock(layer.name || `Layer ${index + 1}`);
    const extra = new ByteWriter()
      .u32(0) // layer mask data length
      .u32(0) // blending ranges length
      .bytes(nameBlock)
      .bytes(luniBlock);

    records.u32(0); // top
    records.u32(0); // left
    records.u32(height); // bottom
    records.u32(width); // right
    records.u16(4); // channel count
    const ids = [-1, 2, 1, 0] as const;
    ids.forEach((id, channelIndex) => {
      records.i16(id);
      records.u32(layerChannels[index][channelIndex].length);
    });
    records.ascii("8BIM"); // blend mode signature
    records.ascii("norm"); // normal
    records.u8(255); // opacity
    records.u8(0); // clipping
    records.u8(0); // flags
    records.u8(0); // filler
    records.u32(extra.length);
    records.bytes(extra.toBytes());
  });

  const channelData = new ByteWriter();
  for (const channels of layerChannels) for (const channel of channels) channelData.bytes(channel);

  const layerInfo = new ByteWriter().u16(layers.length).bytes(records.toBytes()).bytes(channelData.toBytes());
  if (layerInfo.length % 2 === 1) layerInfo.u8(0);

  const layerAndMask = new ByteWriter()
    .u32(layerInfo.length)
    .bytes(layerInfo.toBytes())
    .u32(0); // global layer mask info length
  if (layerAndMask.length % 2 === 1) layerAndMask.u8(0);

  // 合成图：2 字节压缩方式 + RLE。注意与图层通道不同：合成图的
  // 行字节数先把所有通道（channels × height）依次写完，再写各通道数据。
  const composite = flatten(layers, width, height);
  const compositeRows: Uint8Array[][] = [];
  for (let c = 0; c < 3; c += 1) {
    const plane = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i += 1) plane[i] = composite[i * 3 + c];
    compositeRows.push(packPlaneRows(plane, width, height));
  }
  const imageData = new ByteWriter().u16(1);
  for (const rows of compositeRows) for (const row of rows) imageData.u16(row.length);
  for (const rows of compositeRows) for (const row of rows) imageData.bytes(row);

  return concat([
    header.toBytes(),
    new ByteWriter().u32(0).toBytes(), // color mode data
    new ByteWriter().u32(0).toBytes(), // image resources
    new ByteWriter().u32(layerAndMask.length).bytes(layerAndMask.toBytes()).toBytes(),
    imageData.toBytes(),
  ]);
}
