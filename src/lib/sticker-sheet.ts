/**
 * 把「贴纸总览表」（3 列 × 2 行、纯色 key 背景）切成单张贴纸：
 * 分割 → 按 key 色抠背景（含颜色反解）→ 裁到内容边界 → 居中缩放到统一画布。
 */
import { encodePng, resizeRgba, type RgbaImage } from "./png";

export interface SplitOptions {
  cols?: number;
  rows?: number;
  /** 输出画布边长（默认 512） */
  size?: number;
  /** 与 key 色的距离小于该值 → 全透明 */
  transparentBelow?: number;
  /** 大于该值 → 完全不透明；中间做线性过渡 */
  opaqueAbove?: number;
  /** 内容占比（0.86 表示四周各留 7% 边距） */
  contentRatio?: number;
}

export interface SplitResult {
  images: RgbaImage[];
  keyColor: [number, number, number];
  /** 每张是否有内容（全透明视为切图失败） */
  hasContent: boolean[];
}

function sampleKeyColor(image: RgbaImage): [number, number, number] {
  const { width, height, data } = image;
  const pixels: Array<[number, number, number]> = [];
  const push = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    pixels.push([data[o], data[o + 1], data[o + 2]]);
  };
  for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 64))) {
    push(x, 1);
    push(x, height - 2);
  }
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 64))) {
    push(1, y);
    push(width - 2, y);
  }
  const median = (idx: 0 | 1 | 2) => {
    const values = pixels.map((p) => p[idx]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 0;
  };
  return [median(0), median(1), median(2)];
}

function distance(r: number, g: number, b: number, k: [number, number, number]): number {
  const dr = r - k[0];
  const dg = g - k[1];
  const db = b - k[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function removeKeyBackground(
  cell: RgbaImage,
  key: [number, number, number],
  transparentBelow: number,
  opaqueAbove: number,
): RgbaImage {
  const out = new Uint8Array(cell.data.length);
  const { data } = cell;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const d = distance(r, g, b, key);
    if (d <= transparentBelow) continue; // 全透明
    if (d >= opaqueAbove) {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
      continue;
    }
    // 过渡带：按距离估 alpha，再用合成公式反解原色，去掉 key 色溢色
    const a = (d - transparentBelow) / (opaqueAbove - transparentBelow);
    const inv = 1 - a;
    out[i] = Math.max(0, Math.min(255, Math.round((r - key[0] * inv) / a)));
    out[i + 1] = Math.max(0, Math.min(255, Math.round((g - key[1] * inv) / a)));
    out[i + 2] = Math.max(0, Math.min(255, Math.round((b - key[2] * inv) / a)));
    out[i + 3] = Math.round(a * 255);
  }
  return { width: cell.width, height: cell.height, data: out };
}

function contentBounds(image: RgbaImage): { x0: number; y0: number; x1: number; y1: number } | null {
  const { width, height, data } = image;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1, y1 };
}

function crop(image: RgbaImage, x0: number, y0: number, x1: number, y1: number): RgbaImage {
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const srcStart = ((y0 + y) * image.width + x0) * 4;
    data.set(image.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return { width: w, height: h, data };
}

function centerOnCanvas(image: RgbaImage, size: number, ratio: number): RgbaImage {
  const box = Math.floor(size * ratio);
  const scale = Math.min(box / image.width, box / image.height, 4);
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const resized = resizeRgba(image, w, h);
  const canvas = new Uint8Array(size * size * 4);
  const ox = Math.floor((size - w) / 2);
  const oy = Math.floor((size - h) / 2);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * w * 4;
    canvas.set(resized.data.subarray(rowStart, rowStart + w * 4), ((oy + y) * size + ox) * 4);
  }
  return { width: size, height: size, data: canvas };
}

export function splitStickerSheet(image: RgbaImage, options: SplitOptions = {}): SplitResult {
  const cols = options.cols ?? 3;
  const rows = options.rows ?? 2;
  const size = options.size ?? 512;
  const transparentBelow = options.transparentBelow ?? 46;
  const opaqueAbove = options.opaqueAbove ?? 110;
  const contentRatio = options.contentRatio ?? 0.88;

  const key = sampleKeyColor(image);
  const cellW = Math.floor(image.width / cols);
  const cellH = Math.floor(image.height / rows);
  const images: RgbaImage[] = [];
  const hasContent: boolean[] = [];

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x0 = col * cellW;
      const y0 = row * cellH;
      const cell = crop(image, x0, y0, x0 + cellW - 1, y0 + cellH - 1);
      const cleaned = removeKeyBackground(cell, key, transparentBelow, opaqueAbove);
      const bounds = contentBounds(cleaned);
      if (!bounds) {
        images.push(centerOnCanvas({ width: 1, height: 1, data: new Uint8Array(4) }, size, contentRatio));
        hasContent.push(false);
        continue;
      }
      images.push(centerOnCanvas(cleaned, size, contentRatio));
      hasContent.push(true);
    }
  }

  return { images, keyColor: key, hasContent };
}

export function sheetStickerPngs(image: RgbaImage): Buffer[] {
  return splitStickerSheet(image).images.map((img) => encodePng(img));
}
