/**
 * PSD 写出器自检：node --experimental-strip-types scripts/test-psd.ts
 *
 * 用两张 8×8 合成图（背景纯红 + 前景透明绿块）生成 PSD，再按 PSD 规范独立解析回来：
 * 头字段、图层数、图层名（luni）、每层 alpha 通道、合成图像素，全部要和输入一致。
 * 生成的文件写到 .tmp/psd-test/output.psd，可用 Photoshop / PIL 再验一次。
 */
import fs from "node:fs";
import path from "node:path";
import { buildPsd, type PsdLayerInput } from "../src/lib/psd.ts";
import { decodePng, encodePng, type RgbaImage } from "../src/lib/png.ts";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, ".tmp", "psd-test");
fs.mkdirSync(OUT_DIR, { recursive: true });

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function u16(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}
function i16(b: Uint8Array, o: number): number {
  const v = u16(b, o);
  return v >= 0x8000 ? v - 0x10000 : v;
}
function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function ascii(b: Uint8Array, o: number, len: number): string {
  return Buffer.from(b.subarray(o, o + len)).toString("ascii");
}

/** PackBits 解码（PSD RLE 行数据） */
function unpackRow(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < src.length) {
    const n = src[i] < 128 ? src[i] : src[i] - 256;
    i += 1;
    if (n >= 0) {
      for (let k = 0; k < n + 1; k += 1) out.push(src[i + k]);
      i += n + 1;
    } else if (n !== -128) {
      const count = 1 - n;
      const value = src[i];
      i += 1;
      for (let k = 0; k < count; k += 1) out.push(value);
    }
  }
  return new Uint8Array(out);
}

/** 解码一个通道：compression(2) + h 个行长度 + 行数据 */
function readChannel(
  buf: Uint8Array,
  offset: number,
  width: number,
  height: number,
): { plane: Uint8Array; next: number } {
  const compression = u16(buf, offset);
  offset += 2;
  assert(compression === 1, `通道应使用 RLE 压缩，实际 ${compression}`);
  const lengths: number[] = [];
  for (let y = 0; y < height; y += 1) {
    lengths.push(u16(buf, offset));
    offset += 2;
  }
  const plane = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const packed = buf.subarray(offset, offset + lengths[y]);
    offset += lengths[y];
    const row = unpackRow(packed);
    assert(row.length === width, `第 ${y} 行解码宽度 ${row.length} != ${width}`);
    plane.set(row, y * width);
  }
  return { plane, next: offset };
}

function makeImage(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y);
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return { width, height, data };
}

// 背景：纯红不透明；前景：只保留 (2..3, 2..3) 的绿色块，其余透明
const background = makeImage(8, 8, () => [200, 30, 30, 255]);
const foreground = makeImage(8, 8, (x, y) =>
  x >= 2 && x <= 3 && y >= 2 && y <= 3 ? [0, 255, 0, 255] : [0, 0, 0, 0],
);

// 先过一遍 PNG 编解码，顺便覆盖真实链路的字节（canvas 里拿到的也是 RGBA）
const bgPng = encodePng(background);
const fgPng = encodePng(foreground);
const layers: PsdLayerInput[] = [
  { name: "背景", image: decodePng(bgPng) },
  { name: "前景 · 绿色方块", image: decodePng(fgPng) },
];

const psd = buildPsd(layers);
const file = path.join(OUT_DIR, "output.psd");
fs.writeFileSync(file, psd);

// ---------------------------------------------------------------- 解析回来校验

assert(ascii(psd, 0, 4) === "8BPS", "签名应为 8BPS");
assert(u16(psd, 4) === 1, "PSD 版本应为 1");
const channels = u16(psd, 12);
const height = u32(psd, 14);
const width = u32(psd, 18);
const depth = u16(psd, 22);
const mode = u16(psd, 24);
assert(channels === 3 && width === 8 && height === 8 && depth === 8 && mode === 3, "头部字段不正确");

let offset = 26;
offset += 4 + u32(psd, offset); // color mode data
offset += 4 + u32(psd, offset); // image resources
const layerMaskLen = u32(psd, offset);
offset += 4;
const layerMaskEnd = offset + layerMaskLen;
const layerInfoLen = u32(psd, offset);
offset += 4;
void layerInfoLen;
const layerCount = i16(psd, offset);
offset += 2;
assert(layerCount === 2, `图层数应为 2，实际 ${layerCount}`);

const records: Array<{ name: string; channelLengths: number[]; channelIds: number[] }> = [];
for (let i = 0; i < layerCount; i += 1) {
  offset += 16; // rect
  const channelCount = u16(psd, offset);
  offset += 2;
  const channelIds: number[] = [];
  const channelLengths: number[] = [];
  for (let c = 0; c < channelCount; c += 1) {
    channelIds.push(i16(psd, offset));
    offset += 2;
    channelLengths.push(u32(psd, offset));
    offset += 4;
  }
  assert(ascii(psd, offset, 4) === "8BIM", "混色模式签名应为 8BIM");
  offset += 8; // signature + blend key
  offset += 4; // opacity + clipping + flags + filler
  const extraLen = u32(psd, offset);
  offset += 4;
  const extraEnd = offset + extraLen;
  offset += 4 + u32(psd, offset); // layer mask data
  offset += 4 + u32(psd, offset); // blending ranges
  const nameLen = psd[offset];
  const pascal = ascii(psd, offset + 1, nameLen);
  offset += Math.ceil((1 + nameLen) / 4) * 4;
  let unicodeName = "";
  while (offset + 12 <= extraEnd) {
    const sig = ascii(psd, offset, 4);
    const key = ascii(psd, offset + 4, 4);
    const len = u32(psd, offset + 8);
    if (sig !== "8BIM") break;
    const dataStart = offset + 12;
    if (key === "luni") {
      const count = u32(psd, dataStart);
      unicodeName = "";
      for (let k = 0; k < count; k += 1) unicodeName += String.fromCharCode(u16(psd, dataStart + 4 + k * 2));
    }
    offset = dataStart + len;
  }
  offset = extraEnd;
  records.push({ name: unicodeName || pascal, channelIds, channelLengths });
}
assert(records[0].name === "背景", `图层 1 名字应为「背景」，实际「${records[0].name}」`);
assert(records[1].name === "前景 · 绿色方块", `图层 2 名字不符：「${records[1].name}」`);

// 通道数据紧跟在所有记录之后（records 循环已把 offset 推到记录末尾）
const channelStart = offset;
const decoded: Array<Map<number, Uint8Array>> = [];
offset = channelStart;
for (const rec of records) {
  const byId = new Map<number, Uint8Array>();
  for (let c = 0; c < rec.channelLengths.length; c += 1) {
    const { plane, next } = readChannel(psd, offset, width, height);
    byId.set(rec.channelIds[c], plane);
    offset = next;
  }
  decoded.push(byId);
}
// 通道语义由 ID 决定（-1 alpha / 0 R / 1 G / 2 B），与存放顺序无关
const backgroundAlpha = decoded[0].get(-1)!;
const backgroundRed = decoded[0].get(0)!;
const foregroundAlpha = decoded[1].get(-1)!;
const foregroundGreen = decoded[1].get(1)!;
assert(backgroundAlpha.every((v) => v === 255), "背景层 alpha 应全不透明");
assert(backgroundRed[0] === 200, "背景层 R 通道应为 200");
assert(foregroundAlpha[2 * width + 2] === 255, "前景绿块 alpha 应为 255");
assert(foregroundAlpha[0] === 0, "前景透明区 alpha 应为 0");
assert(foregroundGreen[2 * width + 2] === 255, "前景绿块 G 通道应为 255");

// 合成图（3 通道 RLE，无每通道压缩字段）
offset = layerMaskEnd;
const compositeCompression = u16(psd, offset);
offset += 2;
assert(compositeCompression === 1, "合成图应使用 RLE");
// 合成图：先连续读 3×height 个行字节数，再读各通道数据
const composite: Uint8Array[] = [];
const compositeLengths: number[][] = [[], [], []];
for (let c = 0; c < 3; c += 1) {
  for (let y = 0; y < height; y += 1) {
    compositeLengths[c].push(u16(psd, offset));
    offset += 2;
  }
}
for (let c = 0; c < 3; c += 1) {
  const plane = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = unpackRow(psd.subarray(offset, offset + compositeLengths[c][y]));
    offset += compositeLengths[c][y];
    plane.set(row, y * width);
  }
  composite.push(plane);
}
assert(offset === psd.length, `解析应恰好读到文件尾（${offset} vs ${psd.length}）`);
const pixel = (x: number, y: number) => [composite[0][y * width + x], composite[1][y * width + x], composite[2][y * width + x]];
assert(pixel(0, 0).join(",") === "200,30,30", `合成图 (0,0) 应为背景红，实际 ${pixel(0, 0)}`);
assert(pixel(2, 2).join(",") === "0,255,0", `合成图 (2,2) 应为前景绿，实际 ${pixel(2, 2)}`);

console.log("[ok] PSD 写出器自检通过");
console.log(
  JSON.stringify(
    {
      file,
      bytes: psd.length,
      header: { width, height, channels, depth, mode },
      layers: records.map((r) => ({ name: r.name, channelIds: r.channelIds, channelLengths: r.channelLengths })),
      compositeSample: { "(0,0)": pixel(0, 0), "(2,2)": pixel(2, 2) },
    },
    null,
    2,
  ),
);
