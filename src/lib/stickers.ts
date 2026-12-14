/**
 * 表情包（贴纸）工坊：把「角色 + 风格 + 表情清单」变成一组风格一致、透明背景的贴纸。
 * 一致性策略：先出一张基准图，后续每张都把它当参考图（input_image）传给模型。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { absPath } from "./env";
import { completeRun, createRun, getAsset, type RunSource } from "./db";
import { errorPayload, providerJson } from "./openai";
import { runGeminiTask } from "./gemini-api";
import { buildGeminiRequest, buildGenerateRequest, type GenerateParams, type GeneratePayload } from "./requests";
import { findImageCall, outputText } from "./response";
import { saveBase64Image } from "./storage";
import { selectTransparentProvider, type ImageProvider } from "./providers";
import type { UsageLike } from "./pricing";
import {
  STICKER_EXPRESSIONS,
  STICKER_SIZES,
  STICKER_STYLES,
  expressionById,
  styleById,
  type StickerExpressionPreset,
  type StickerStylePreset,
} from "./sticker-presets";

export { STICKER_EXPRESSIONS, STICKER_SIZES, STICKER_STYLES };

export interface StickerPackOptions {
  character: string;
  styleId: string;
  /** 表情：预设 id / 中文标签 / 自定义 {label,prompt} */
  expressions: Array<string | { label: string; prompt?: string }>;
  mode: "static" | "animated";
  frameCount: number;
  frameDurationMs: number;
  quality: "low" | "medium" | "high";
  model: string;
  imageModel: string;
  size: string;
  /** 用户自带的角色设定图（data URL），给了就用它做一致性参考 */
  referenceDataUrl?: string | null;
  /** 自定义表情的标签是否原样印在贴纸上（预设表情仍由模型自由配文案） */
  literalCaption?: boolean;
  /** 批量自定义的风格描述；给了就覆盖 styleId 对应的预设 */
  customStylePrompt?: string | null;
  /** 指定使用的供应商（右上角全局选择的那个）；不传则自动选在线透明供应商 */
  providerId?: string | null;
  /** 令牌授权集合（MCP 用）：null/undefined = 不限制 */
  allowedProviderIds?: string[] | null;
  /** 记录来源：web（页面/接口）或 mcp（令牌调用），只影响历史记录的来源标记 */
  source?: RunSource;
}

export interface StickerItem {
  index: number;
  expressionId: string;
  expressionLabel: string;
  runId: string;
  assetId: string;
  url: string;
  mime: string;
}

export interface StickerPackEvent {
  type: "start" | "phase" | "baseline" | "progress" | "item" | "item_error" | "done";
  [key: string]: unknown;
}

const CONSTRAINT = "画面里只出现这一个角色，居中，正方形构图，主体占画面约 75%，边缘干净，不要文字、水印、边框或多余元素";


export function buildStickerPrompt(opts: {
  character: string;
  style: StickerStylePreset;
  expression: StickerExpressionPreset;
  mode: "static" | "animated";
  withReference: boolean;
  literalCaption?: boolean;
}): string {
  const { character, style, expression, mode, withReference, literalCaption } = opts;
  const refLine = withReference
    ? "参考图中的角色是关键设定：必须保持完全一致的外形、比例、配色与画风，只改变表情/动作。"
    : "";
  if (mode === "animated") {
    return [
      character,
      style.prompt,
      `动作/表情：${expression.prompt}。`,
      refLine,
      "做一段这个角色的循环小动画：起势→动作峰值→回到起势，首尾自然衔接，循环播放不突兀。",
      "透明背景（不要背景色、地面、投影），贴纸风格，",
      CONSTRAINT,
    ]
      .filter(Boolean)
      .join("");
  }
  return [
    character,
    style.prompt,
    `表情/动作：${expression.prompt}。`,
    refLine,
    literalCaption
      ? `贴纸上的文案必须原样是「${expression.label}」，一个字都不要改、不要加标点或额外文字。`
      : "",
    "透明背景（不要背景色、地面、投影），单个贴纸。",
    CONSTRAINT,
  ]
    .filter(Boolean)
    .join("");
}

export function buildBaselinePrompt(character: string, style: StickerStylePreset): string {
  return [
    character,
    style.prompt,
    "生成这个角色的标准半身定妆图，正面、自然表情、双手自然摆放，用于后续保持角色一致性的参考。",
    "透明背景（不要背景色、地面、投影），单个贴纸，",
    CONSTRAINT,
  ].join("");
}

function readAssetDataUrl(assetId: string): string | null {
  const asset = getAsset(assetId);
  if (!asset) return null;
  try {
    const buf = fs.readFileSync(absPath(asset.file_path));
    return `data:${asset.mime};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

function baseParams(opts: StickerPackOptions): GenerateParams {
  if (opts.mode === "animated") {
    // 实测：帧画布最长边不能超过 3840，512×512 × 4 帧是最稳的组合
    return {
      imageModel: opts.imageModel,
      action: "generate",
      size: opts.size || "512x512",
      quality: opts.quality,
      background: "transparent",
      outputFormat: "gif",
      outputCompression: 100,
      moderation: "auto",
      partialImages: 0,
      frameCount: Math.min(Math.max(opts.frameCount, 2), 16),
      frameDurationMs: Math.min(Math.max(opts.frameDurationMs, 20), 2000),
    };
  }
  return {
    imageModel: opts.imageModel,
    action: "generate",
    size: opts.size || "1024x1024",
    quality: opts.quality,
    background: "transparent",
    outputFormat: "png",
    outputCompression: 100,
    moderation: "auto",
    partialImages: 0,
  };
}

const GEMINI_RATIO_TABLE: Array<[string, number]> = [
  ["1:1", 1],
  ["3:2", 3 / 2],
  ["2:3", 2 / 3],
  ["3:4", 3 / 4],
  ["4:3", 4 / 3],
  ["4:5", 4 / 5],
  ["5:4", 5 / 4],
  ["9:16", 9 / 16],
  ["16:9", 16 / 9],
  ["21:9", 21 / 9],
  ["1:4", 1 / 4],
  ["4:1", 4],
  ["1:8", 1 / 8],
  ["8:1", 8],
];

/** 把 "1024x1024" 这类尺寸映射到最接近的 Gemini 宽高比 */
function geminiAspectForSize(size: string): string {
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(size.trim());
  if (!m) return "1:1";
  const ratio = Number(m[1]) / Number(m[2]);
  let best = GEMINI_RATIO_TABLE[0];
  let bestDiff = Infinity;
  for (const item of GEMINI_RATIO_TABLE) {
    const diff = Math.abs(item[1] - ratio);
    if (diff < bestDiff) {
      best = item;
      bestDiff = diff;
    }
  }
  return best[0];
}

function geminiImageSizeFor(size: string): string {
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(size.trim());
  const longest = m ? Math.max(Number(m[1]), Number(m[2])) : 1024;
  return longest > 1024 ? "2K" : "1K";
}

interface OneResult {
  ok: boolean;
  runId: string;
  asset?: { id: string; url: string; mime: string };
  usage?: UsageLike | null;
  revisedPrompt?: string | null;
  error?: { message: string; code: string | null; type: string | null; requestId: string | null };
}

async function generateOne(
  payload: GeneratePayload,
  meta: {
    packId: string;
    expressionId: string;
    expressionLabel: string;
    role: "baseline" | "sticker";
    source: RunSource;
  },
  provider: ImageProvider,
): Promise<OneResult> {
  const runId = crypto.randomUUID();
  const gemini = provider.mode === "gemini";
  const requestBody = gemini ? buildGeminiRequest(payload) : buildGenerateRequest(payload);
  // 参考图不进库（同一张基准图会被复用 N 次），只在请求里用
  const storedRequest = gemini
    ? {
        model: payload.params.imageModel,
        prompt: payload.prompt,
        generationConfig: (requestBody.generationConfig ?? null) as unknown,
        hasReferenceImages: payload.images.length > 0,
        _provider: provider.id,
        _model: payload.params.imageModel,
        sticker: { packId: meta.packId, expressionId: meta.expressionId, expressionLabel: meta.expressionLabel, role: meta.role },
      }
    : {
        model: payload.model,
        input: typeof requestBody.input === "string" ? requestBody.input : "[含参考图]",
        tools: (requestBody.tools as Array<Record<string, unknown>> | undefined)?.map((tool) => ({
          ...tool,
          input_image_mask: undefined,
        })),
        _provider: provider.id,
        sticker: { packId: meta.packId, expressionId: meta.expressionId, expressionLabel: meta.expressionLabel, role: meta.role },
      };

  createRun({
    id: runId,
    kind: "generate",
    source: meta.source,
    model: gemini ? payload.params.imageModel : payload.model,
    imageModel: payload.params.imageModel,
    prompt: payload.prompt,
    request: storedRequest,
  });

  try {
    if (gemini) {
      const outcome = await runGeminiTask({ runId, payload, provider });
      const first = outcome.assets[0];
      if (!first) {
        const message = "Gemini 没有返回图像";
        completeRun(runId, { status: "error", error: { message, code: "no_image_returned", type: "tool_result" } });
        return { ok: false, runId, error: { message, code: "no_image_returned", type: null, requestId: null } };
      }
      completeRun(runId, { status: "ok", response: outcome.response, usage: outcome.usage, requestId: null });
      return { ok: true, runId, asset: first, usage: outcome.usage, revisedPrompt: null };
    }

    const { data, requestId } = await providerJson<Record<string, unknown>>(provider, "/responses", requestBody, {
      timeoutMs: 300_000,
    });
    const call = findImageCall(data);
    const toolUsage = (data.tool_usage ?? null) as { image_gen?: UsageLike } | null;
    const mainUsage = (data.usage ?? null) as UsageLike | null;
    const imageUsage = toolUsage?.image_gen ?? mainUsage?.image_gen ?? null;
    const usage: UsageLike | null = mainUsage ? { ...mainUsage, image_gen: imageUsage } : imageUsage ? { image_gen: imageUsage } : null;

    if (!call?.result) {
      const message = outputText(data) || "模型没有返回图像";
      completeRun(runId, { status: "error", error: { message, code: "no_image_returned", type: "tool_result" }, requestId });
      return { ok: false, runId, error: { message, code: "no_image_returned", type: null, requestId } };
    }

    const fmt = payload.params.outputFormat;
    const mime = fmt === "gif" ? "image/gif" : fmt === "webp" ? "image/webp" : fmt === "jpeg" ? "image/jpeg" : "image/png";
    const asset = saveBase64Image(runId, "output", call.result, mime);
    const storedResponse = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
    for (const item of (storedResponse.output ?? []) as Array<Record<string, unknown>>) {
      if (item.type === "image_generation_call") item.result = `asset://${asset.id}`;
    }
    completeRun(runId, { status: "ok", response: storedResponse, usage, requestId });

    return {
      ok: true,
      runId,
      asset: { id: asset.id, url: `/api/assets/${asset.id}`, mime: asset.mime },
      usage,
      revisedPrompt: call.revised_prompt ?? null,
    };
  } catch (err) {
    const p = errorPayload(err);
    completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
    return { ok: false, runId, error: { message: p.message, code: p.code, type: p.type, requestId: p.requestId } };
  }
}

/**
 * 生成一整包表情。onEvent 用于把进度推给前端（SSE），也方便 MCP 里收集结果。
 */
export async function generateStickerPack(
  opts: StickerPackOptions,
  onEvent: (event: StickerPackEvent) => void = () => {},
): Promise<{
  packId: string;
  mode: "static" | "animated";
  styleLabel: string;
  baselineAssetId: string | null;
  baselineUrl: string | null;
  items: StickerItem[];
  failures: number;
  usageTokens: number;
  estimatedCostUsd: number;
}> {
  // 表情包需要透明背景：responses 或 Gemini（Nano Banana 3 原生透明）；动态 GIF 只支持 responses
  const provider = await selectTransparentProvider({
    id: opts.providerId ?? null,
    noGemini: opts.mode === "animated",
    allowedIds: opts.allowedProviderIds,
  });
  const packId = `pk_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
  const style: StickerStylePreset = opts.customStylePrompt
    ? { id: "custom", label: opts.customStylePrompt.slice(0, 30), prompt: opts.customStylePrompt }
    : styleById(opts.styleId);
  const expressions = opts.expressions.map(expressionById);
  const total = expressions.length;
  const params = baseParams(opts);
  if (provider.mode === "gemini") {
    params.aspectRatio = geminiAspectForSize(params.size);
    params.imageSize = geminiImageSizeFor(params.size);
    params.background = "transparent";
  }

  onEvent({ type: "start", packId, total, mode: opts.mode, styleId: style.id, styleLabel: style.label });

  let baselineAssetId: string | null = null;
  let baselineUrl: string | null = null;
  let reference = opts.referenceDataUrl ?? null;

  const usageTokens = { value: 0 };
  const addUsage = (usage: UsageLike | null | undefined) => {
    if (!usage) return;
    const g = usage.image_gen ?? usage;
    usageTokens.value += Number(g.total_tokens ?? 0);
  };

  // 动画模式先出一张静态定妆图做角色锚点
  if (opts.mode === "animated") {
    onEvent({ type: "phase", phase: "baseline", label: "生成角色基准图" });
    const baselinePayload: GeneratePayload = {
      model: opts.model,
      prompt: buildBaselinePrompt(opts.character, style),
      images: reference ? [{ kind: "data", dataUrl: reference }] : [],
      params: { ...baseParams({ ...opts, mode: "static" }), size: "1024x1024", action: reference ? "edit" : "generate" },
    };
    const r = await generateOne(
      baselinePayload,
      {
        packId,
        expressionId: "baseline",
        expressionLabel: "角色基准图",
        role: "baseline",
        source: opts.source ?? "web",
      },
      provider,
    );
    if (r.ok && r.asset) {
      baselineAssetId = r.asset.id;
      baselineUrl = r.asset.url;
      reference = readAssetDataUrl(r.asset.id) ?? reference;
      addUsage(r.usage);
      onEvent({ type: "baseline", runId: r.runId, assetId: r.asset.id, url: r.asset.url, mime: r.asset.mime });
    } else {
      onEvent({ type: "item_error", index: 0, expressionId: "baseline", expressionLabel: "角色基准图", error: r.error?.message ?? "基准图生成失败" });
    }
  }

  const items: StickerItem[] = [];
  let failures = 0;

  for (let i = 0; i < expressions.length; i += 1) {
    const expr = expressions[i];
    onEvent({ type: "progress", index: i + 1, total, expressionId: expr.id, expressionLabel: expr.label });

    const withReference = Boolean(reference);
    const prompt = buildStickerPrompt({
      character: opts.character,
      style,
      expression: expr,
      mode: opts.mode,
      withReference,
      literalCaption: Boolean(opts.literalCaption) && expr.id.startsWith("custom_"),
    });

    const payload: GeneratePayload = {
      model: opts.model,
      prompt,
      images: reference ? [{ kind: "data", dataUrl: reference }] : [],
      params: { ...params, action: withReference ? "edit" : "generate" },
    };

    const r = await generateOne(
      payload,
      {
        packId,
        expressionId: expr.id,
        expressionLabel: expr.label,
        role: "sticker",
        source: opts.source ?? "web",
      },
      provider,
    );

    if (r.ok && r.asset) {
      addUsage(r.usage);
      if (!baselineAssetId) {
        baselineAssetId = r.asset.id;
        baselineUrl = r.asset.url;
        if (!reference) reference = readAssetDataUrl(r.asset.id);
      }
      const item: StickerItem = {
        index: i + 1,
        expressionId: expr.id,
        expressionLabel: expr.label,
        runId: r.runId,
        assetId: r.asset.id,
        url: r.asset.url,
        mime: r.asset.mime,
      };
      items.push(item);
      onEvent({ type: "item", ...item });
    } else {
      failures += 1;
      onEvent({
        type: "item_error",
        index: i + 1,
        expressionId: expr.id,
        expressionLabel: expr.label,
        error: r.error?.message ?? "生成失败",
        code: r.error?.code ?? null,
      });
    }
  }

  const estimatedCostUsd = usageTokens.value > 0 ? 0 : 0;
  onEvent({
    type: "done",
    packId,
    mode: opts.mode,
    styleLabel: style.label,
    baselineAssetId,
    baselineUrl,
    items,
    failures,
    usageTokens: usageTokens.value,
  });

  return {
    packId,
    mode: opts.mode,
    styleLabel: style.label,
    baselineAssetId,
    baselineUrl,
    items,
    failures,
    usageTokens: usageTokens.value,
    estimatedCostUsd,
  };
}
