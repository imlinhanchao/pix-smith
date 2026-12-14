/**
 * MCP（Model Context Protocol）服务端实现 —— Streamable HTTP 传输，JSON-RPC 2.0。
 * 让其他 agent（Claude Code / Codex / Cursor / DSH 等）通过带令牌的 HTTP 端点调用本工作台的能力。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import {
  completeRun,
  countRuns,
  createRun,
  getAsset,
  listAssets,
  listRuns,
  updateRunRequest,
  type RunKind,
  type RunSource,
  type RunStatus,
} from "./db";
import { errorPayload, providerJson } from "./openai";
import {
  buildAnalyzeRequest,
  buildGenerateRequest,
  buildGeminiRequest,
  buildGrokRequest,
  buildOpenRouterRequest,
  buildImagesRequest,
  geminiModelSupportsTask,
  type AnalyzePayload,
  type GeneratePayload,
  type GeminiTask,
  type GeminiThinkingLevel,
  type ImageRef,
} from "./requests";
import { findImageCall, outputText } from "./response";
import { estimateVision, findRule, type Detail } from "./vision-tokens";
import { generateStickerPack } from "./stickers";
import { generateMemeStickerPack } from "./skills/meme-sticker";
import { STICKER_EXPRESSIONS, STICKER_STYLES } from "./sticker-presets";
import { saveBase64Image, sanitizeForStorage } from "./storage";
import { absPath } from "./env";
import { runGeminiTask } from "./gemini-api";
import { runGrokTask } from "./grok-api";
import { runOpenRouterTask } from "./openrouter-api";
import { runImagesTask } from "./images-api";
import { describeProviders, geminiFlavor, providerDescriptor, selectProvider, type ImageProvider } from "./providers";
import type { UsageLike } from "./pricing";

/** 单次 MCP 调用的上下文（来自令牌授权） */
export interface McpCallContext {
  /** 令牌允许的供应商 id；null/undefined = 全部供应商 */
  providerIds?: string[] | null;
}

export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_SERVER_INFO = {
  name: "pixsmith",
  title: "PixSmith（像素匠）",
  version: "0.1.0",
};

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface TextContent {
  type: "text";
  text: string;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export type ToolContent = TextContent | ImageContent;

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export function rpcError(id: string | number | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message, data } };
}

// --------------------------------------------------------------- tool schemas

const IMAGE_REF_SCHEMA = {
  type: "object",
  description: "一张图片：url（公开可访问的图片地址）、data_url（data:image/...;base64,...）或 file_id（OpenAI Files API 的 id），三者取其一",
  properties: {
    url: { type: "string", description: "公开可访问的 http(s) 图片地址" },
    data_url: { type: "string", description: "data:image/png;base64,... 形式的内联图片" },
    file_id: { type: "string", description: "通过 Files API 上传得到的 file-xxx" },
    detail: { type: "string", enum: ["auto", "low", "high", "original"], description: "视觉精度（仅 analyze_image 使用）" },
  },
  additionalProperties: false,
};

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: "generate_image",
    title: "生成 / 编辑图像",
    description:
      "生成/编辑图片并返回图片本身（image content）。服务端可配置多个生图供应商（OpenAI、RightCode 兼容中转、Gemini/Nano Banana、Grok/xAI 或 OpenRouter 聚合）；传 provider 指定供应商，不传则自动选一个在线的。传 reference_images 时走编辑模式。返回 runId、实际供应商、模型改写后的提示词（OpenAI）、usage、aspectRatio/imageSize（Gemini）等元数据。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", minLength: 1, description: "画面描述；有参考图时描述要改什么" },
        provider: {
          type: "string",
          description:
            "生图供应商 id（见 list_models 的 providers，该列表已按当前令牌的授权范围过滤）。不传则自动选择配置顺序里第一个在线且已授权的供应商；显式指定未授权 id 返回 provider_not_allowed，未知 id 返回 unknown_provider，已禁用返回 provider_disabled；离线供应商会直接尝试并返回真实错误",
        },
        model: {
          type: "string",
          default: "gpt-6.2-astra",
          description:
            "主模型，仅 responses 供应商使用（理解与改写提示词）。其它协议会忽略它；若这里直接传了图像模型（gpt-image-*/含 banana、image、imagine 或带 / 的 OpenRouter slug），会自动当作 image_model 使用",
        },
        image_model: {
          type: "string",
          default: "gpt-image-2.6-sunburst",
          description:
            "真正画图的模型。未传时按供应商协议取：responses=gpt-image-2.6-sunburst，images=该供应商 models[0]，gemini=models[0] 或 gemini-nano-banana-3，grok=models[0] 或 grok-imagine-image-2.0，openrouter=models[0] 或 bytedance-seed/seedream-4.5",
        },
        size: { type: "string", default: "1024x1024", description: '1024x1024 / 1024x1536 / 1536x1024 / auto，或自定义 "宽x高"（需被 16 整除）' },
        quality: { type: "string", enum: ["auto", "low", "medium", "high", "xhigh", "max"], default: "high" },
        background: { type: "string", enum: ["auto", "opaque", "transparent"], default: "auto" },
        aspect_ratio: {
          type: "string",
          description:
            "gemini / grok / openrouter 供应商使用：宽高比，如 1:1、3:2、2:3、16:9、9:16（gemini 只支持 10 种标准比例；grok/openrouter 另支持 auto 与更宽的枚举）；默认 1:1",
        },
        image_size: {
          type: "string",
          enum: ["1K", "1.5K", "2K", "2.5K", "3.5K", "4K", "8K"],
          description:
            "Gemini：1K/2K/4K/8K（默认 2K）；Grok：1K/1.5K/2K（默认 1K，4K/8K 按 2K）；OpenRouter：尺寸档 1K/1.5K/2K/2.5K/3.5K/4K（默认 1K）",
        },
        output_format: { type: "string", enum: ["png", "webp", "jpeg"], default: "png" },
        moderation: { type: "string", enum: ["auto", "low"], default: "auto" },
        action: { type: "string", enum: ["auto", "generate", "edit"], default: "auto" },
        task: {
          type: "string",
          enum: ["auto", "svg_layering", "layer_decomposition"],
          description:
            "Gemini 专用高级任务（需要 Gemini 官方直连 + gemini-nano-banana-3）：auto=标准出图/编辑；svg_layering=可编辑分层 SVG（返回 SVG + 扁平 PNG 预览）；layer_decomposition=把 1 张输入图拆成多个全画布对齐图层（配合 layer_spec 描述要拆出的前景）",
        },
        thinking_level: {
          type: "string",
          enum: ["minimal", "medium", "high"],
          description: "Gemini 专用思考档位（默认 medium；图层分解建议 high）",
        },
        layer_spec: {
          type: "string",
          description: "图层分解用：前景图层描述，一行一个（例如「红色咖啡杯 / 盆栽」）；背景层自动成为第 1 层，总层数 3–6",
        },
        reference_images: { type: "array", items: IMAGE_REF_SCHEMA, maxItems: 16, description: "参考图，最多 16 张" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "analyze_image",
    title: "视觉分析",
    description:
      "把 1–4 张图片交给具备视觉能力的主模型分析：描述内容、读取图中文字、回答关于物体/形状/颜色/纹理的问题。返回模型回答、usage token 与 requestId。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "要问的问题，默认「请详细描述这张图片的内容」" },
        provider: {
          type: "string",
          description:
            "视觉分析供应商 id（必须是 OpenAI / responses 协议，见 list_models）；不传则自动选授权范围内第一个在线的 responses 供应商",
        },
        model: { type: "string", default: "gpt-6.2-astra", description: "支持视觉的主线模型" },
        detail: { type: "string", enum: ["auto", "low", "high", "original"], default: "auto", description: "图像精度；原图坐标类任务用 original" },
        images: { type: "array", items: IMAGE_REF_SCHEMA, minItems: 1, maxItems: 4 },
      },
      required: ["images"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "estimate_vision_tokens",
    title: "预估视觉 token",
    description:
      "按官方文档的两套规则（32×32 图像块 / 512 像素分片）离线计算一张图片会被算成多少输入 token，并给出每一步中间结果。不调用 API、不产生费用。",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string", default: "gpt-6.2-astra" },
        width: { type: "integer", minimum: 1, description: "图片像素宽" },
        height: { type: "integer", minimum: 1, description: "图片像素高" },
        detail: { type: "string", enum: ["auto", "low", "high", "original"], default: "auto" },
      },
      required: ["width", "height"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_models",
    title: "列出可用模型",
    description:
      "列出所有生图供应商及其在线状态（providers：id/label/mode/online/models/mainlineModels/supports）、自动选择结果 defaultProviderId，以及可用的图像模型与主模型合并列表。调用 generate_image 时把 provider 设为这里的 id 即可固定供应商。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_asset",
    title: "取回历史图片",
    description: "按 asset id 取回本工作台保存的图片（生成结果或输入图），返回 image content。",
    inputSchema: {
      type: "object",
      properties: { asset_id: { type: "string", description: "形如 as_xxx 的资源 id" } },
      required: ["asset_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "generate_sticker_pack",
    title: "生成表情包",
    description:
      "一次生成一整包风格一致的透明背景表情包（贴纸）：给一个角色描述 + 风格 + 表情清单，先出角色基准图，再以它为参考逐张生成。支持静态 PNG 贴纸或动态 GIF 贴纸。供应商自动选择：静态贴纸用第一个在线的「支持透明背景」供应商（responses 或 gemini）；动态 GIF 与 skill=meme-sticker 只接受 responses 供应商。没有可用供应商时返回错误。返回每张图片本身与 assetId。",
    inputSchema: {
      type: "object",
      properties: {
        character: { type: "string", minLength: 1, description: "角色描述，例如「一只橘色小猫，圆脸、短腿」" },
        style: {
          type: "string",
          enum: STICKER_STYLES.map((s) => s.id),
          default: "flat",
          description: STICKER_STYLES.map((s) => `${s.id}=${s.label}`).join("，"),
        },
        expressions: {
          type: "array",
          items: { type: "string", enum: STICKER_EXPRESSIONS.map((e) => e.id) },
          minItems: 1,
          maxItems: 12,
          description: `表情 id：${STICKER_EXPRESSIONS.map((e) => `${e.id}=${e.label}`).join("，")}`,
        },
        mode: { type: "string", enum: ["static", "animated"], default: "static", description: "static=透明 PNG 贴纸；animated=透明 GIF 动图" },
        frame_count: { type: "integer", minimum: 2, maximum: 16, default: 4, description: "仅 animated：GIF 帧数" },
        quality: { type: "string", enum: ["low", "medium", "high"], default: "medium" },
        size: { type: "string", default: "1024x1024", description: "仅 animated 之外生效；动图固定 512x512" },
        model: { type: "string", default: "gpt-6.2-astra" },
        image_model: { type: "string", default: "gpt-image-2.6-sunburst" },
        provider: {
          type: "string",
          description:
            "指定供应商 id（可选，仅能使用令牌已授权的供应商）。静态贴纸需要支持透明背景的供应商（responses 或 gemini）；animated 与 skill=meme-sticker 只接受 responses。不传则按授权集合自动选第一个在线可用供应商",
        },
        reference_image: IMAGE_REF_SCHEMA,
        skill: {
          type: "string",
          enum: ["meme-sticker"],
          description:
            "可选：使用 MemeSticker 技能（https://github.com/shanliuling/meme-sticker）——先出 2 张 3×2 贴纸表再自动切图去底，固定 12 张 512 透明 PNG。启用时忽略 expressions，增多 2 次生成调用。",
        },
      },
      required: ["character"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "list_runs",
    title: "查看调用历史",
    description:
      "列出本工作台的生成/分析记录（元数据，不含图片字节），支持按来源（MCP / 网页）、类型、状态、关键词过滤与分页。每条带 assetIds，可再用 get_asset(asset_id) 取回图片。",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["generate", "analyze"], description: "只看某类记录" },
        source: {
          type: "string",
          enum: ["web", "mcp"],
          description: "只看某个来源：web=工作台页面/接口创建，mcp=通过 MCP 令牌（agent）创建",
        },
        status: { type: "string", enum: ["ok", "error"], description: "只看成功或失败的记录" },
        q: { type: "string", description: "关键词，匹配提示词、模型 id 或错误码" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        offset: { type: "integer", minimum: 0, default: 0, description: "分页偏移" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

// ------------------------------------------------------------------ dispatch

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function text(content: string): TextContent {
  return { type: "text", text: content };
}

function toImageRefs(value: unknown): ImageRef[] {
  if (!Array.isArray(value)) return [];
  const refs: ImageRef[] = [];
  for (const item of value) {
    const o = asRecord(item);
    const url = asString(o.url);
    const dataUrl = asString(o.data_url);
    const fileId = asString(o.file_id);
    if (url) refs.push({ kind: "url", url });
    else if (dataUrl) refs.push({ kind: "data", dataUrl });
    else if (fileId) refs.push({ kind: "file", fileId });
  }
  return refs;
}

function mimeFromFormat(format: string): string {
  if (format === "jpeg" || format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  if (format === "gif") return "image/gif";
  if (format === "svg") return "image/svg+xml";
  return "image/png";
}

/** MCP 的 image_size → Grok resolution（1K/1.5K/2K；4K/8K 按 2K 处理） */
function mapGrokResolution(size: string | undefined): string {
  const v = (size ?? "").toLowerCase();
  if (v === "1.5k") return "1.5k";
  if (v === "2k" || v === "4k" || v === "8k") return "2k";
  return "1k";
}

function mapGrokQuality(quality: string | undefined): "auto" | "low" | "medium" {
  if (quality === "low") return "low";
  if (quality === "medium" || quality === "high" || quality === "xhigh" || quality === "max") return "medium";
  return "auto";
}

/** MCP 的 image_size → OpenRouter size tier */
function mapOpenRouterSize(size: string | undefined): string {
  const v = (size ?? "").toUpperCase();
  if (v === "8K") return "4K";
  return ["1K", "1.5K", "2K", "2.5K", "3.5K", "4K"].includes(v) ? v : "1K";
}

function mapOpenRouterQuality(quality: string | undefined): "auto" | "low" | "medium" | "high" | "xhigh" | "max" {
  return quality === "low" || quality === "medium" || quality === "high" || quality === "xhigh" || quality === "max"
    ? quality
    : "auto";
}

async function runGenerate(args: Record<string, unknown>, ctx: McpCallContext = {}): Promise<ToolResult> {
  const prompt = asString(args.prompt);
  if (!prompt) return { content: [text("缺少 prompt")], isError: true };

  let provider: ImageProvider;
  try {
    provider = await selectProvider({ id: asString(args.provider) ?? null, allowedIds: ctx.providerIds });
  } catch (err) {
    const p = errorPayload(err);
    return { content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type }, null, 2))], isError: true };
  }
  const imagesMode = provider.mode === "images";

  const geminiMode = provider.mode === "gemini";
  const grokMode = provider.mode === "grok";
  const openrouterMode = provider.mode === "openrouter";
  const images = toImageRefs(args.reference_images);
  if (images.length > 16) return { content: [text("参考图最多 16 张")], isError: true };
  if ((geminiMode || grokMode || openrouterMode) && images.some((img) => img.kind === "file")) {
    const name = geminiMode ? "Gemini" : grokMode ? "Grok" : "OpenRouter";
    return { content: [text(`${name} 供应商不支持 file_id 参考图，请改用 url 或 data_url`)], isError: true };
  }
  if (grokMode && images.length > 5) {
    return { content: [text("Grok 图像编辑最多支持 5 张参考图")], isError: true };
  }

  const outputFormat = (asString(args.output_format) ?? "png") as "png" | "webp" | "jpeg";
  const requestedModel = asString(args.model);
  const explicitImageModel = asString(args.image_model);
  // Images/Gemini 下 model 字段被忽略：若 agent 传的 model 本身就是图像模型 id，直接当作 image_model 用
  const modelLooksLikeImage = Boolean(requestedModel && /^(gpt-image|chatgpt-image)/i.test(requestedModel));
  const modelLooksLikeGeminiImage = Boolean(requestedModel && /(banana|image|imagen)/i.test(requestedModel));
  const modelLooksLikeGrokImage = Boolean(requestedModel && /imagine/i.test(requestedModel));
  const modelLooksLikeOpenRouterSlug = Boolean(requestedModel && requestedModel.includes("/"));
  const defaultGeminiModel = provider.configuredModels[0] ?? "gemini-nano-banana-3";
  const defaultGrokModel = provider.configuredModels[0] ?? "grok-imagine-image-2.0";
  const defaultOpenRouterModel = provider.configuredModels[0] ?? "bytedance-seed/seedream-4.5";
  const imageModel =
    explicitImageModel ??
    (imagesMode && modelLooksLikeImage
      ? requestedModel!
      : geminiMode
        ? modelLooksLikeGeminiImage
          ? requestedModel!
          : defaultGeminiModel
        : grokMode
          ? modelLooksLikeGrokImage
            ? requestedModel!
            : defaultGrokModel
          : openrouterMode
            ? modelLooksLikeOpenRouterSlug
              ? requestedModel!
              : defaultOpenRouterModel
            : "gpt-image-2.6-sunburst");
  const qualityArg = asString(args.quality);
  const qualityValue = openrouterMode
    ? mapOpenRouterQuality(qualityArg)
    : grokMode
      ? mapGrokQuality(qualityArg)
      : ((qualityArg as "auto" | "low" | "medium" | "high" | "xhigh" | "max" | undefined) ?? "high");
  // Gemini 高级任务（分层 SVG / 图层分解）：只在官方直连 + nano-banana-3 上开放（与 /api/generate 一致）
  const geminiTaskRaw = asString(args.task);
  const geminiTask: GeminiTask =
    geminiTaskRaw === "svg_layering" || geminiTaskRaw === "layer_decomposition" ? geminiTaskRaw : "auto";
  const thinkingRaw = asString(args.thinking_level);
  const thinkingLevel: GeminiThinkingLevel | undefined =
    thinkingRaw === "minimal" || thinkingRaw === "medium" || thinkingRaw === "high" ? thinkingRaw : undefined;
  if (geminiTask !== "auto") {
    if (!geminiMode) {
      return { content: [text("task（分层 SVG / 图层分解）只支持 Gemini 供应商")], isError: true };
    }
    if (geminiFlavor(provider) !== "google") {
      return { content: [text("分层 SVG / 图层分解需要 Gemini 官方直连（兼容中转不支持 imageConfig.task）")], isError: true };
    }
    if (!geminiModelSupportsTask(imageModel)) {
      return { content: [text("分层能力需要 gemini-nano-banana-3 模型")], isError: true };
    }
    if (geminiTask === "layer_decomposition" && images.length !== 1) {
      return { content: [text("图层分解需要且只需要 1 张参考图（reference_images）")], isError: true };
    }
  }
  const payload: GeneratePayload = {
    model: requestedModel ?? "gpt-6.2-astra",
    prompt,
    images,
    params: {
      imageModel,
      action: (asString(args.action) as "auto" | "generate" | "edit") ?? (images.length ? "edit" : "auto"),
      size: asString(args.size) ?? "1024x1024",
      quality: qualityValue,
      background: (asString(args.background) as "auto" | "opaque" | "transparent") ?? "auto",
      outputFormat,
      outputCompression: 100,
      moderation: (asString(args.moderation) as "auto" | "low") ?? "auto",
      partialImages: 0,
      aspectRatio: asString(args.aspect_ratio),
      imageSize: openrouterMode ? mapOpenRouterSize(asString(args.image_size)) : asString(args.image_size),
      resolution: grokMode ? mapGrokResolution(asString(args.image_size)) : undefined,
      ...(geminiMode ? { task: geminiTask, thinkingLevel, layerSpec: asString(args.layer_spec) } : {}),
    },
  };

  let requestBody: Record<string, unknown>;
  try {
    requestBody = imagesMode
      ? buildImagesRequest(payload)
      : geminiMode
        ? buildGeminiRequest(payload)
        : grokMode
          ? buildGrokRequest(payload)
          : openrouterMode
            ? buildOpenRouterRequest(payload)
            : buildGenerateRequest(payload);
  } catch (err) {
    return { content: [text(err instanceof Error ? err.message : "请求参数不合法")], isError: true };
  }
  const runId = crypto.randomUUID();
  createRun({
    id: runId,
    kind: "generate",
    source: "mcp",
    model: imagesMode ? payload.params.imageModel : payload.model,
    imageModel: payload.params.imageModel,
    prompt,
    request: {},
  });
  // 内联图片要落成 assets 行（有 run_id 外键），必须等 run 建好后再 sanitize
  let storedRequest: unknown = requestBody;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch {
    storedRequest = { model: payload.model, prompt, note: "输入图片保存失败" };
  }
  if (storedRequest && typeof storedRequest === "object" && !Array.isArray(storedRequest)) {
    storedRequest = {
      ...(storedRequest as Record<string, unknown>),
      _provider: provider.id,
      ...(geminiMode || grokMode || openrouterMode ? { _model: payload.params.imageModel } : {}),
    };
  }
  updateRunRequest(runId, storedRequest);

  if (geminiMode) {
    try {
      const outcome = await runGeminiTask({ runId, payload, provider });
      completeRun(runId, { status: "ok", response: outcome.response, usage: outcome.usage, requestId: null });
      const first = outcome.assets[0] ?? null;
      const meta = {
        runId,
        provider: providerDescriptor(provider),
        taskId: outcome.taskId,
        task: outcome.task,
        layers: outcome.layers,
        assetId: first?.id ?? null,
        mimeType: first?.mime ?? null,
        // 一次可能返回多张图（图层分解 / 分组 SVG / 交错图文），全部列出
        assets: outcome.assets.map((a) => ({ assetId: a.id, url: a.url, mime: a.mime })),
        text: outcome.text || null,
        parts: outcome.parts.map((part) =>
          part.kind === "text" ? { type: "text", text: part.text } : { type: "image", assetId: part.assetId, mime: part.mime, url: part.url },
        ),
        remoteUrl: outcome.urls[0] ?? null,
        gemini: { aspectRatio: outcome.aspectRatio, imageSize: outcome.imageSize },
        usage: outcome.usage,
        status: "completed",
        note: "Gemini 结果已落盘并作为 image content 返回；也可用 get_asset(asset_id) 取回。分层任务会按 z 序返回多张图（第 1 张是背景层）。",
      };
      const content: ToolContent[] = [text(JSON.stringify(meta, null, 2))];
      for (const item of outcome.assets) {
        const asset = getAsset(item.id);
        if (!asset) continue;
        try {
          content.push({ type: "image", data: fs.readFileSync(absPath(asset.file_path)).toString("base64"), mimeType: asset.mime });
        } catch {
          /* 单张读取失败不影响结果 */
        }
      }
      return { content };
    } catch (err) {
      const p = errorPayload(err);
      completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
      return {
        content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type, requestId: p.requestId, runId }, null, 2))],
        isError: true,
      };
    }
  }

  if (openrouterMode) {
    try {
      const outcome = await runOpenRouterTask({ runId, payload, provider });
      completeRun(runId, { status: "ok", response: outcome.response, usage: null, requestId: null });
      const first = outcome.assets[0] ?? null;
      const meta = {
        runId,
        provider: providerDescriptor(provider),
        assetId: first?.id ?? null,
        mimeType: first?.mime ?? null,
        remoteUrl: outcome.urls[0] ?? null,
        openrouter: {
          model: payload.params.imageModel,
          aspectRatio: outcome.aspectRatio,
          size: outcome.size,
          quality: outcome.quality,
          costUsd: outcome.costUsd,
        },
        status: "completed",
        note: "OpenRouter 图片已落盘并作为 image content 返回；也可用 get_asset(asset_id) 取回。",
      };
      const content: ToolContent[] = [text(JSON.stringify(meta, null, 2))];
      if (first) {
        const asset = getAsset(first.id);
        if (asset) {
          try {
            content.push({ type: "image", data: fs.readFileSync(absPath(asset.file_path)).toString("base64"), mimeType: asset.mime });
          } catch {
            /* 单张读取失败不影响结果 */
          }
        }
      }
      return { content };
    } catch (err) {
      const p = errorPayload(err);
      completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
      return {
        content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type, requestId: p.requestId, runId }, null, 2))],
        isError: true,
      };
    }
  }

  if (grokMode) {
    try {
      const outcome = await runGrokTask({ runId, payload, provider });
      completeRun(runId, { status: "ok", response: outcome.response, usage: null, requestId: null });
      const first = outcome.assets[0] ?? null;
      const meta = {
        runId,
        provider: providerDescriptor(provider),
        assetId: first?.id ?? null,
        mimeType: first?.mime ?? null,
        remoteUrl: outcome.urls[0] ?? null,
        grok: {
          aspectRatio: outcome.aspectRatio,
          resolution: outcome.resolution,
          quality: outcome.quality,
          costUsd: outcome.costUsd,
        },
        status: "completed",
        note: "Grok 图片已落盘并作为 image content 返回；也可用 get_asset(asset_id) 取回。",
      };
      const content: ToolContent[] = [text(JSON.stringify(meta, null, 2))];
      if (first) {
        const asset = getAsset(first.id);
        if (asset) {
          try {
            content.push({ type: "image", data: fs.readFileSync(absPath(asset.file_path)).toString("base64"), mimeType: asset.mime });
          } catch {
            /* 单张读取失败不影响结果 */
          }
        }
      }
      return { content };
    } catch (err) {
      const p = errorPayload(err);
      completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
      return {
        content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type, requestId: p.requestId, runId }, null, 2))],
        isError: true,
      };
    }
  }

  if (imagesMode) {
    try {
      const outcome = await runImagesTask({ runId, payload, provider });
      completeRun(runId, { status: "ok", response: outcome.response, usage: null, requestId: null });
      const first = outcome.assets[0] ?? null;
      const meta = {
        runId,
        provider: providerDescriptor(provider),
        taskId: outcome.taskId,
        assetId: first?.id ?? null,
        mimeType: first?.mime ?? null,
        remoteUrl: outcome.urls[0] ?? null,
        size: outcome.size,
        quality: outcome.quality,
        status: "completed",
        note: "图片已随本结果以 image content 返回；也可用 get_asset(asset_id) 或 GET /api/assets/<assetId>（带同样的 Bearer 令牌）取回。remoteUrl 是临时地址，可能过期。",
      };
      const content: ToolContent[] = [text(JSON.stringify(meta, null, 2))];
      if (first) {
        const asset = getAsset(first.id);
        if (asset) {
          try {
            content.push({ type: "image", data: fs.readFileSync(absPath(asset.file_path)).toString("base64"), mimeType: asset.mime });
          } catch {
            /* 单张读取失败不影响结果 */
          }
        }
      }
      return { content };
    } catch (err) {
      const p = errorPayload(err);
      completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
      return {
        content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type, requestId: p.requestId, runId }, null, 2))],
        isError: true,
      };
    }
  }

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
      const msg = outputText(data) || "模型没有返回图像（可能被安全策略拦截，或提示词被判定不需要生成图片）";
      completeRun(runId, { status: "error", error: { message: msg, code: "no_image_returned", type: "tool_result" }, requestId });
      return { content: [text(`生成失败：${msg}\nrunId: ${runId}\nrequestId: ${requestId ?? "-"}`)], isError: true };
    }

    const asset = saveBase64Image(runId, "output", call.result, mimeFromFormat(outputFormat));
    const storedResponse = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
    storedResponse.provider = provider.id;
    storedResponse.provider_label = provider.label;
    storedResponse.provider_mode = provider.mode;
    for (const item of (storedResponse.output ?? []) as Array<Record<string, unknown>>) {
      if (item.type === "image_generation_call") item.result = `asset://${asset.id}`;
    }
    completeRun(runId, { status: "ok", response: storedResponse, usage, requestId });

    const meta = {
      runId,
      provider: providerDescriptor(provider),
      assetId: asset.id,
      mimeType: asset.mime,
      revisedPrompt: call.revised_prompt ?? null,
      size: call.size ?? null,
      quality: call.quality ?? null,
      status: call.status ?? "completed",
      usage,
      requestId,
      note: "图片已随本结果以 image content 返回；也可用 get_asset(asset_id) 或 GET /api/assets/<assetId>（带同样的 Bearer 令牌）取回。",
    };

    return {
      content: [
        text(JSON.stringify(meta, null, 2)),
        { type: "image", data: call.result.replace(/^data:[^;]+;base64,/, ""), mimeType: asset.mime },
      ],
    };
  } catch (err) {
    const p = errorPayload(err);
    completeRun(runId, {
      status: "error",
      error: { message: p.message, code: p.code, type: p.type },
      requestId: p.requestId,
    });
    return {
      content: [
        text(
          JSON.stringify(
            { error: p.message, code: p.code, type: p.type, requestId: p.requestId, moderation: p.moderation, runId },
            null,
            2,
          ),
        ),
      ],
      isError: true,
    };
  }
}

async function runAnalyze(args: Record<string, unknown>, ctx: McpCallContext = {}): Promise<ToolResult> {
  const images = toImageRefs(args.images);
  if (images.length === 0) return { content: [text("images 至少需要一张图片")], isError: true };
  if (images.length > 4) return { content: [text("一次最多分析 4 张图片")], isError: true };

  const payload: AnalyzePayload = {
    model: asString(args.model) ?? "gpt-6.2-astra",
    prompt: asString(args.prompt) ?? "请详细描述这张图片的内容。",
    detail: ((asString(args.detail) as Detail | undefined) ?? "auto") as Detail,
    images,
  };

  const requestBody = buildAnalyzeRequest(payload);
  let provider;
  try {
    provider = await selectProvider({
      id: asString(args.provider) ?? null,
      requireMode: "responses",
      allowedIds: ctx.providerIds,
    });
  } catch (err) {
    const p = errorPayload(err);
    return { content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type }, null, 2))], isError: true };
  }
  const runId = crypto.randomUUID();
  createRun({
    id: runId,
    kind: "analyze",
    source: "mcp",
    model: payload.model,
    imageModel: null,
    prompt: payload.prompt,
    request: {},
  });
  // 内联图片要落成 assets 行（有 run_id 外键），必须等 run 建好后再 sanitize
  let storedRequest: unknown = requestBody;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch {
    storedRequest = { model: payload.model, note: "输入图片保存失败" };
  }
  if (storedRequest && typeof storedRequest === "object" && !Array.isArray(storedRequest)) {
    storedRequest = { ...(storedRequest as Record<string, unknown>), _provider: provider.id };
  }
  updateRunRequest(runId, storedRequest);

  try {
    const { data, requestId } = await providerJson<Record<string, unknown>>(provider, "/responses", requestBody, {
      timeoutMs: 240_000,
    });
    const answer = outputText(data);
    const usage = (data.usage ?? null) as UsageLike | null;
    let storedResponse: unknown = data;
    try {
      storedResponse = sanitizeForStorage(runId, data, "output");
    } catch {
      storedResponse = { note: "响应中的图片未能保存" };
    }
    completeRun(runId, { status: "ok", response: storedResponse, usage, requestId });

    return {
      content: [
        text(
          JSON.stringify(
            { runId, model: payload.model, detail: payload.detail, answer, usage, requestId },
            null,
            2,
          ),
        ),
        text(answer),
      ],
    };
  } catch (err) {
    const p = errorPayload(err);
    completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
    return {
      content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type, requestId: p.requestId, runId }, null, 2))],
      isError: true,
    };
  }
}

function runEstimate(args: Record<string, unknown>): ToolResult {
  const model = asString(args.model) ?? "gpt-6.2-astra";
  const width = Number(args.width);
  const height = Number(args.height);
  const detail = ((asString(args.detail) as Detail | undefined) ?? "auto") as Detail;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { content: [text("width/height 需要是正整数")], isError: true };
  }
  const rule = findRule(model);
  const est = estimateVision(model, Math.round(width), Math.round(height), detail);
  return {
    content: [
      text(
        JSON.stringify(
          {
            model,
            rule: rule?.label ?? null,
            method: est.method,
            detail: { requested: est.requestedDetail, effective: est.effectiveDetail, supported: est.supportedDetails },
            tokens: est.tokens,
            ok: est.ok,
            rejected: est.rejected,
            resized: est.resized,
            message: est.message ?? null,
            steps: est.steps,
          },
          null,
          2,
        ),
      ),
    ],
  };
}

async function runListModels(ctx: McpCallContext = {}): Promise<ToolResult> {
  const snapshot = await describeProviders({ allowedIds: ctx.providerIds });
  const mainline = [...new Set(snapshot.providers.flatMap((p) => p.mainlineModels))];
  const image = [...new Set(snapshot.providers.flatMap((p) => p.models))];
  return {
    content: [
      text(
        JSON.stringify(
          {
            providers: snapshot.providers,
            order: snapshot.order,
            defaultProviderId: snapshot.defaultProviderId,
            onlineResponsesProviderId: snapshot.onlineResponsesProviderId,
            restricted: snapshot.restricted,
            allowedProviderIds: snapshot.allowedProviderIds,
            mainline,
            image,
            fetchedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
      ),
    ],
  };
}

function runGetAsset(args: Record<string, unknown>): ToolResult {
  const assetId = asString(args.asset_id);
  if (!assetId) return { content: [text("缺少 asset_id")], isError: true };
  const asset = getAsset(assetId);
  if (!asset) return { content: [text(`找不到资源 ${assetId}`)], isError: true };
  try {
    const buf = fs.readFileSync(asset.file_path.startsWith("/") ? asset.file_path : `${process.cwd()}/${asset.file_path}`);
    return {
      content: [
        text(JSON.stringify({ assetId: asset.id, runId: asset.run_id, role: asset.role, mime: asset.mime, bytes: asset.bytes }, null, 2)),
        { type: "image", data: buf.toString("base64"), mimeType: asset.mime },
      ],
    };
  } catch {
    return { content: [text(`资源文件已丢失：${assetId}`)], isError: true };
  }
}

function runListRuns(args: Record<string, unknown>): ToolResult {
  const kindRaw = asString(args.kind);
  const kind: RunKind | undefined = kindRaw === "generate" || kindRaw === "analyze" ? kindRaw : undefined;
  const sourceRaw = asString(args.source);
  const source: RunSource | undefined = sourceRaw === "web" || sourceRaw === "mcp" ? sourceRaw : undefined;
  const statusRaw = asString(args.status);
  const status: RunStatus | undefined = statusRaw === "ok" || statusRaw === "error" ? statusRaw : undefined;
  const q = asString(args.q);
  const limit = Math.min(Math.max(Number(args.limit ?? 10) || 10, 1), 50);
  const offset = Math.max(Number(args.offset ?? 0) || 0, 0);
  const runs = listRuns({ kind, source, status, query: q, limit, offset });
  const total = countRuns({ kind, source, status, query: q });
  return {
    content: [
      text(
        JSON.stringify(
          {
            total,
            limit,
            offset,
            filters: { kind: kind ?? null, source: source ?? null, status: status ?? null, q: q ?? null },
            runs: runs.map((r) => {
              const assets = listAssets(r.id);
              return {
                id: r.id,
                kind: r.kind,
                status: r.status,
                source: r.source,
                model: r.model,
                imageModel: r.image_model,
                prompt: r.prompt,
                createdAt: r.created_at,
                tokens: r.est_tokens,
                costUsd: r.est_cost_usd,
                errorCode: r.error_code,
                assetIds: assets.map((a) => a.id),
              };
            }),
          },
          null,
          2,
        ),
      ),
    ],
  };
}


async function runMemeStickerSkill(
  character: string,
  styleId: string,
  args: Record<string, unknown>,
  ctx: McpCallContext = {},
): Promise<ToolResult> {
  const style = STICKER_STYLES.find((s) => s.id === styleId) ?? STICKER_STYLES[0];
  const qualityRaw = asString(args.quality);
  const quality = qualityRaw === "low" || qualityRaw === "medium" ? qualityRaw : "high";
  const refs = toImageRefs(args.reference_image ? [args.reference_image] : []);
  let result: Awaited<ReturnType<typeof generateMemeStickerPack>>;
  try {
    result = await generateMemeStickerPack({
      source: "mcp",
      character,
      stylePrompt: style.prompt,
      theme: asString(args.theme) ?? "",
      keyColorId: asString(args.key_color) ?? "magenta",
      quality,
      model: asString(args.model) ?? "gpt-6.2-astra",
      imageModel: asString(args.image_model) ?? "gpt-image-2.6-sunburst",
      size: "1536x1024",
      referenceDataUrl: refs[0]?.kind === "data" ? refs[0].dataUrl : null,
      language: asString(args.language) === "en" ? "en" : "zh",
      providerId: asString(args.provider) ?? null,
      allowedProviderIds: ctx.providerIds,
    });
  } catch (err) {
    const p = errorPayload(err);
    return { content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type }, null, 2))], isError: true };
  }

  const content: ToolContent[] = [
    text(
      JSON.stringify(
        {
          packId: result.packId,
          skill: "meme-sticker",
          total: result.items.length,
          failedSheets: result.failedSheets,
          sheets: result.sheets.map((s) => ({ sheet: s.sheet, assetId: s.assetId, runId: s.runId, url: s.url })),
          items: result.items.map((item) => ({
            index: item.index,
            label: item.label,
            assetId: item.assetId,
            runId: item.runId,
            mime: item.mime,
            url: item.url,
          })),
          note: "12 张贴纸都以 image content 附在后面；两张原始贴纸表也可以用 get_asset(sheet.assetId) 取回。",
        },
        null,
        2,
      ),
    ),
  ];

  for (const item of result.items) {
    const asset = getAsset(item.assetId);
    if (!asset) continue;
    try {
      const buf = fs.readFileSync(absPath(asset.file_path));
      content.push({ type: "image", data: buf.toString("base64"), mimeType: asset.mime });
    } catch {
      /* 单张失败不影响其它 */
    }
  }
  return { content, isError: result.items.length === 0 };
}

async function runStickerPack(args: Record<string, unknown>, ctx: McpCallContext = {}): Promise<ToolResult> {
  const character = asString(args.character);
  if (!character) return { content: [text("缺少 character（角色描述）")], isError: true };

  const styleId = asString(args.style) ?? "flat";
  if (!STICKER_STYLES.some((s) => s.id === styleId)) return { content: [text(`未知风格：${styleId}`)], isError: true };

  if (asString(args.skill) === "meme-sticker") {
    return runMemeStickerSkill(character, styleId, args, ctx);
  }

  const rawExpressions = Array.isArray(args.expressions) ? args.expressions.filter((e): e is string => typeof e === "string") : [];
  const expressions = rawExpressions.length > 0 ? rawExpressions.slice(0, 12) : ["happy"];
  const unknown = expressions.filter((e) => !STICKER_EXPRESSIONS.some((p) => p.id === e));
  if (unknown.length > 0) {
    return { content: [text(`未知表情 id：${unknown.join("、")}（可用：${STICKER_EXPRESSIONS.map((e) => e.id).join(", ")}）`)], isError: true };
  }

  const mode = args.mode === "animated" ? "animated" : "static";
  const frameCount = Math.min(Math.max(Number(args.frame_count ?? 4) || 4, 2), 16);
  const qualityRaw = asString(args.quality);
  const quality = qualityRaw === "low" || qualityRaw === "high" ? qualityRaw : "medium";

  const ref = args.reference_image;
  const refs = toImageRefs(ref ? [ref] : []);
  const referenceDataUrl = refs[0]?.kind === "data" ? refs[0].dataUrl : null;

  let result: Awaited<ReturnType<typeof generateStickerPack>>;
  try {
    result = await generateStickerPack({
      source: "mcp",
      character,
      styleId,
      expressions,
      mode,
      frameCount,
      frameDurationMs: 200,
      quality,
      model: asString(args.model) ?? "gpt-6.2-astra",
      imageModel: asString(args.image_model) ?? "gpt-image-2.6-sunburst",
      size: mode === "animated" ? "512x512" : asString(args.size) ?? "1024x1024",
      referenceDataUrl,
      providerId: asString(args.provider) ?? null,
      allowedProviderIds: ctx.providerIds,
    });
  } catch (err) {
    const p = errorPayload(err);
    return { content: [text(JSON.stringify({ error: p.message, code: p.code, type: p.type }, null, 2))], isError: true };
  }

  const content: ToolContent[] = [
    text(
      JSON.stringify(
        {
          packId: result.packId,
          mode: result.mode,
          style: result.styleLabel,
          total: result.items.length,
          failures: result.failures,
          usageTokens: result.usageTokens,
          baselineAssetId: result.baselineAssetId,
          items: result.items.map((item) => ({
            index: item.index,
            expression: item.expressionLabel,
            assetId: item.assetId,
            runId: item.runId,
            mime: item.mime,
            url: item.url,
          })),
          note: "每张图片都以 image content 附在本结果后面；也可用 get_asset(assetId) 单独取。",
        },
        null,
        2,
      ),
    ),
  ];

  for (const item of result.items) {
    const asset = getAsset(item.assetId);
    if (!asset) continue;
    try {
      const buf = fs.readFileSync(absPath(asset.file_path));
      content.push({ type: "image", data: buf.toString("base64"), mimeType: asset.mime });
    } catch {
      /* 单张读取失败不影响其它 */
    }
  }

  if (result.items.length === 0) content.push(text("整包都失败了，检查提示词或稍后重试。"));
  return { content, isError: result.items.length === 0 };
}

export async function callMcpTool(name: string, args: unknown, ctx: McpCallContext = {}): Promise<ToolResult> {
  const a = asRecord(args);
  switch (name) {
    case "generate_image":
      return runGenerate(a, ctx);
    case "analyze_image":
      return runAnalyze(a, ctx);
    case "estimate_vision_tokens":
      return runEstimate(a);
    case "list_models":
      return runListModels(ctx);
    case "get_asset":
      return runGetAsset(a);
    case "generate_sticker_pack":
      return runStickerPack(a, ctx);
    case "list_runs":
      return runListRuns(a);
    default:
      return { content: [text(`未知工具：${name}`)], isError: true };
  }
}

// ------------------------------------------------------------- JSON-RPC glue

function pickProtocolVersion(params: unknown): string {
  const requested = asString(asRecord(params).protocolVersion);
  if (requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) return requested;
  return DEFAULT_PROTOCOL_VERSION;
}

function initializeResult(params: unknown): unknown {
  return {
    protocolVersion: pickProtocolVersion(params),
    capabilities: { tools: { listChanged: false } },
    serverInfo: MCP_SERVER_INFO,
    instructions:
      "OpenAI 图像与视觉工作台。generate_image 生成或编辑图片（返回图片本身）；analyze_image 看图回答问题；estimate_vision_tokens 离线预估视觉 token；list_models 列出当前令牌可用（受授权范围限制）的供应商与模型；get_asset 取回历史图片；list_runs 查看调用历史（可按 source=web/mcp、kind、status、q 关键词过滤并分页，记录的 assetIds 可再交给 get_asset）。生成前建议先 list_models 查看 providers（含 id、协议、在线状态、模型），再用 generate_image 的 provider 参数选择；不传 provider 时按授权集合里第一个在线供应商执行。所有 MCP 调用同样会记入本工作台历史，来源标记为 mcp。",
  };
}

/** 处理单条 JSON-RPC 消息；通知返回 null */
export async function handleMcpMessage(raw: unknown, ctx: McpCallContext = {}): Promise<JsonRpcResponse | null> {
  const msg = asRecord(raw);
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
  const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    if (!hasId) return null; // 既不是请求也不是合法的通知，直接忽略
    return rpcError(id, -32600, "Invalid Request：需要 jsonrpc=2.0 且带 method");
  }

  const method = msg.method;

  if (!hasId) {
    // 通知：initialized / cancelled 等，无需响应
    return null;
  }

  switch (method) {
    case "initialize":
      return rpcResult(id, initializeResult(msg.params));
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: MCP_TOOLS });
    case "tools/call": {
      const params = asRecord(msg.params);
      const name = asString(params.name);
      if (!name) return rpcError(id, -32602, "tools/call 需要 params.name");
      const result = await callMcpTool(name, params.arguments ?? {}, ctx);
      return rpcResult(id, result);
    }
    case "resources/list":
      return rpcResult(id, { resources: [] });
    case "resources/templates/list":
      return rpcResult(id, { resourceTemplates: [] });
    case "prompts/list":
      return rpcResult(id, { prompts: [] });
    case "logging/setLevel":
      return rpcResult(id, {});
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
