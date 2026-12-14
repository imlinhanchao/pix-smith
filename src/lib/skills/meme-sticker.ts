/**
 * MemeSticker 技能（https://github.com/shanliuling/meme-sticker，MIT）在 Web App 里的落地：
 * 不是逐张生成，而是「2 张 3×2 贴纸总览表 → 自动切图去底 → 12 张 512 透明 PNG」。
 * 切图/去底用 TypeScript 实现（sticker-sheet.ts），不依赖 Python 运行时。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { absPath } from "../env";
import { completeRun, createRun, getAsset, type RunSource } from "../db";
import { errorPayload, providerJson } from "../openai";
import { buildGenerateRequest, type GeneratePayload } from "../requests";
import { findImageCall } from "../response";
import { saveBase64Image, saveImageBuffer } from "../storage";
import { selectProvider, type ImageProvider } from "../providers";
import type { UsageLike } from "../pricing";
import { decodePng } from "../png";
import { encodePng, type RgbaImage } from "../png";
import { splitStickerSheet } from "../sticker-sheet";

export const MEME_STICKER_SOURCE = "https://github.com/shanliuling/meme-sticker";

import { MEME_KEY_COLORS, MEME_STICKER_REACTIONS as SHARED_REACTIONS } from "../sticker-presets";

export const MEME_SHEET_REACTIONS = SHARED_REACTIONS;

export interface KeyColorOption {
  id: string;
  label: string;
  hex: string;
  rgb: [number, number, number];
}

const RGB_OF: Record<string, [number, number, number]> = {
  magenta: [255, 0, 255],
  cyan: [0, 255, 255],
  green: [0, 255, 0],
  blue: [0, 68, 255],
};

/** 文档建议的高饱和 key 色；默认洋红（橙/棕色角色最常见） */
export const KEY_COLORS: KeyColorOption[] = MEME_KEY_COLORS.map((c) => ({
  id: c.id,
  label: c.label,
  hex: c.hex,
  rgb: RGB_OF[c.id] ?? [255, 0, 255],
}));

export interface MemeStickerOptions {
  character: string;
  stylePrompt: string;
  /** 批量自定义的 12 个反应（不足用默认补齐） */
  reactions?: Array<{ label: string; hint?: string }> | null;
  /** 自定义标签是否原样作为文案 */
  customCaptions?: boolean;
  theme: string;
  keyColorId: string;
  quality: "low" | "medium" | "high";
  model: string;
  imageModel: string;
  size: string;
  referenceDataUrl?: string | null;
  language: string;
  /** 指定使用的 Responses 供应商（右上角全局选择的那个）；不传则自动选在线供应商 */
  providerId?: string | null;
  /** 令牌授权集合（MCP 用）：null/undefined = 不限制 */
  allowedProviderIds?: string[] | null;
  /** 记录来源：web（页面/接口）或 mcp（令牌调用），只影响历史记录的来源标记 */
  source?: RunSource;
}

export interface MemeStickerItem {
  index: number;
  sheet: "a" | "b";
  label: string;
  assetId: string;
  url: string;
  mime: string;
  runId: string;
}

export interface MemeStickerEvent {
  type: "start" | "phase" | "sheet" | "item" | "error" | "done";
  [key: string]: unknown;
}

export function resolveReactions(opts: MemeStickerOptions): Array<{ sheet: "a" | "b"; label: string; hint: string }> {
  const provided = (opts.reactions ?? [])
    .map((r) => ({ label: String(r.label ?? "").trim().slice(0, 20), hint: String(r.hint ?? "").trim().slice(0, 120) }))
    .filter((r) => r.label.length > 0)
    .slice(0, 12);
  const merged = [...provided];
  for (const preset of MEME_SHEET_REACTIONS) {
    if (merged.length >= 12) break;
    if (!merged.some((r) => r.label === preset.label)) merged.push({ label: preset.label, hint: preset.hint });
  }
  return merged.map((r, i) => ({ ...r, sheet: i < 6 ? "a" : "b" }));
}

function keyColorOf(id: string): KeyColorOption {
  return KEY_COLORS.find((k) => k.id === id) ?? KEY_COLORS[0];
}

export function buildSheetPrompt(opts: MemeStickerOptions, sheet: "a" | "b"): string {
  const key = keyColorOf(opts.keyColorId);
  const all = resolveReactions(opts);
  const reactions = all.filter((r) => r.sheet === sheet);
  const list = reactions.map((r, i) => `第 ${i + 1} 格：${r.label}（${r.hint || r.label}）`).join("；");
  const theme = opts.theme.trim() ? `整体语气：${opts.theme.trim()}。` : "";
  const lang =
    opts.language === "en"
      ? "每张贴纸配一句很短的英文文案（1–3 个词，大写小写都行）。"
      : "每张贴纸配一句很短的中文文案（2–6 个字）。";

  const base = [
    `${opts.character}。`,
    `生成一张聊天贴纸总览表（sticker sheet）：严格 3 列 × 2 行，一共 6 张贴纸，横向画布。`,
    `这 6 格分别是：${list}。`,
    theme,
    opts.stylePrompt,
    "每张贴纸都要有清晰的白色模切描边（die-cut），可爱的聊天贴纸风格，主体居中、大小一致、构图饱满。",
    opts.customCaptions
      ? "每张贴纸上的文案必须原样使用该格的标签文字，一个字都不要改，也不要加额外文字。"
      : "",
    lang,
    `整张表只使用一种纯色背景：${key.label}（${key.hex}），背景必须从边到边完全均匀，不能有渐变、纹理、噪点或阴影。`,
    `这个背景色不能出现在角色、文案、白色描边或任何装饰里。`,
    "每张贴纸（角色、文案、白色描边、小装饰）必须完整待在各自的格子里，格子之间留出明显空隙；任何元素都不能越过格子边界，贴纸宁可小一点也不要碰到相邻格子。",
    "只输出贴纸表本体：不要聊天气泡、不要 App 界面、不要标题、不要说明文字、不要棋盘格、不要海报排版。",
  ];
  if (sheet === "b") {
    base.push("这是同一套贴纸的第二张：角色、画风、白色描边、文案语气、纯色背景都要与参考图第一张完全一致，只是换 6 个不同的表情/动作。");
  }
  return base.join("");
}

async function generateSheet(
  payload: GeneratePayload,
  meta: { packId: string; sheet: "a" | "b"; source: RunSource },
  provider: ImageProvider,
): Promise<{
  ok: boolean;
  runId: string;
  asset?: { id: string; url: string; mime: string };
  usage?: UsageLike | null;
  error?: { message: string; code: string | null; requestId: string | null };
}> {
  const runId = crypto.randomUUID();
  const requestBody = buildGenerateRequest(payload);
  createRun({
    id: runId,
    kind: "generate",
    source: meta.source,
    model: payload.model,
    imageModel: payload.params.imageModel,
    prompt: payload.prompt,
    request: {
      model: payload.model,
      input: typeof requestBody.input === "string" ? requestBody.input : "[含参考图]",
      tools: requestBody.tools,
      skill: { id: "meme-sticker", packId: meta.packId, sheet: meta.sheet, source: MEME_STICKER_SOURCE },
    },
  });

  try {
    const { data, requestId } = await providerJson<Record<string, unknown>>(provider, "/responses", requestBody, {
      timeoutMs: 300_000,
    });
    const call = findImageCall(data);
    const toolUsage = (data.tool_usage ?? null) as { image_gen?: UsageLike } | null;
    const mainUsage = (data.usage ?? null) as UsageLike | null;
    const imageUsage = toolUsage?.image_gen ?? mainUsage?.image_gen ?? null;
    const usage: UsageLike | null = mainUsage ? { ...mainUsage, image_gen: imageUsage } : imageUsage ? { image_gen: imageUsage } : null;

    if (!call?.result) {
      const message = "模型没有返回贴纸表";
      completeRun(runId, { status: "error", error: { message, code: "no_image_returned", type: "tool_result" }, requestId });
      return { ok: false, runId, error: { message, code: "no_image_returned", requestId } };
    }

    const asset = saveBase64Image(runId, "output", call.result, "image/png");
    const storedResponse = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
    for (const item of (storedResponse.output ?? []) as Array<Record<string, unknown>>) {
      if (item.type === "image_generation_call") item.result = `asset://${asset.id}`;
    }
    completeRun(runId, { status: "ok", response: storedResponse, usage, requestId });
    return { ok: true, runId, asset: { id: asset.id, url: `/api/assets/${asset.id}`, mime: asset.mime }, usage };
  } catch (err) {
    const p = errorPayload(err);
    completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
    return { ok: false, runId, error: { message: p.message, code: p.code, requestId: p.requestId } };
  }
}

function readAssetPng(assetId: string): RgbaImage | null {
  const asset = getAsset(assetId);
  if (!asset) return null;
  try {
    const buf = fs.readFileSync(absPath(asset.file_path));
    return decodePng(buf);
  } catch {
    return null;
  }
}

export async function generateMemeStickerPack(
  opts: MemeStickerOptions,
  onEvent: (event: MemeStickerEvent) => void = () => {},
): Promise<{
  packId: string;
  sheets: Array<{ sheet: "a" | "b"; assetId: string; url: string; runId: string }>;
  items: MemeStickerItem[];
  failedSheets: string[];
}> {
  // 贴纸表需要透明背景，只有 Responses 供应商支持；自动选一个在线的
  const provider = await selectProvider({
    id: opts.providerId ?? null,
    requireMode: "responses",
    allowedIds: opts.allowedProviderIds,
  });
  const packId = `ms_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
  onEvent({ type: "start", packId, total: 12, skill: "meme-sticker", source: MEME_STICKER_SOURCE });

  const baseParams = {
    imageModel: opts.imageModel,
    action: "generate" as const,
    size: opts.size || "1536x1024",
    quality: opts.quality,
    background: "opaque" as const,
    outputFormat: "png" as const,
    outputCompression: 100,
    moderation: "auto" as const,
    partialImages: 0,
  };

  const sheets: Array<{ sheet: "a" | "b"; assetId: string; url: string; runId: string }> = [];
  const failedSheets: string[] = [];
  let reference = opts.referenceDataUrl ?? null;

  for (const sheet of ["a", "b"] as const) {
    onEvent({ type: "phase", phase: `sheet_${sheet}`, label: sheet === "a" ? "生成贴纸表 A（6 张）" : "生成贴纸表 B（6 张）" });
    const prompt = buildSheetPrompt(opts, sheet);
    const payload: GeneratePayload = {
      model: opts.model,
      prompt,
      images: reference ? [{ kind: "data", dataUrl: reference }] : [],
      params: { ...baseParams, action: reference ? "edit" : "generate" },
    };
    const r = await generateSheet(payload, { packId, sheet, source: opts.source ?? "web" }, provider);
    if (!r.ok || !r.asset) {
      failedSheets.push(sheet);
      onEvent({ type: "error", phase: `sheet_${sheet}`, message: r.error?.message ?? "贴纸表生成失败" });
      continue;
    }
    sheets.push({ sheet, assetId: r.asset.id, url: r.asset.url, runId: r.runId });
    onEvent({ type: "sheet", sheet, assetId: r.asset.id, url: r.asset.url, runId: r.runId, mime: r.asset.mime });
    if (!reference) {
      const asset = getAsset(r.asset.id);
      if (asset) {
        try {
          reference = `data:${asset.mime};base64,${fs.readFileSync(absPath(asset.file_path)).toString("base64")}`;
        } catch {
          /* 参考图读取失败就退回无参考生成 */
        }
      }
    }
  }

  onEvent({ type: "phase", phase: "split", label: "切图、去底、统一 512 画布" });

  const items: MemeStickerItem[] = [];
  for (const sheetInfo of sheets) {
    const image = readAssetPng(sheetInfo.assetId);
    if (!image) {
      failedSheets.push(sheetInfo.sheet);
      onEvent({ type: "error", phase: `split_${sheetInfo.sheet}`, message: "贴纸表无法解码" });
      continue;
    }
    const split = splitStickerSheet(image, { cols: 3, rows: 2, size: 512 });
    const reactions = resolveReactions(opts).filter((r) => r.sheet === sheetInfo.sheet);
    for (let i = 0; i < split.images.length; i += 1) {
      const sticker = split.images[i];
      if (!split.hasContent[i]) {
        onEvent({ type: "error", phase: `sticker_${sheetInfo.sheet}_${i + 1}`, message: `第 ${i + 1} 格没有检测到内容` });
        continue;
      }
      const pngBuf = encodePng(sticker);
      const asset = saveImageBuffer(sheetInfo.runId, "output", pngBuf, "image/png");
      const index = items.length + 1;
      const item: MemeStickerItem = {
        index,
        sheet: sheetInfo.sheet,
        label: reactions[i]?.label ?? `#${index}`,
        assetId: asset.id,
        url: `/api/assets/${asset.id}`,
        mime: "image/png",
        runId: sheetInfo.runId,
      };
      items.push(item);
      onEvent({ type: "item", ...item });
    }
  }

  onEvent({
    type: "done",
    packId,
    skill: "meme-sticker",
    total: items.length,
    items,
    sheets,
    failedSheets,
  });

  return { packId, sheets, items, failedSheets };
}
