/**
 * MCP（Model Context Protocol）服务端实现 —— Streamable HTTP 传输，JSON-RPC 2.0。
 * 让其他 agent（Claude Code / Codex / Cursor / DSH 等）通过带令牌的 HTTP 端点调用本工作台的能力。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { completeRun, createRun, getAsset, listRuns, type RunKind } from "./db";
import { errorPayload, openaiJson } from "./openai";
import { buildAnalyzeRequest, buildGenerateRequest, type AnalyzePayload, type GeneratePayload, type ImageRef } from "./requests";
import { findImageCall, outputText } from "./response";
import { getModelCatalog } from "./models";
import { estimateVision, findRule, type Detail } from "./vision-tokens";
import { generateStickerPack } from "./stickers";
import { generateMemeStickerPack } from "./skills/meme-sticker";
import { STICKER_EXPRESSIONS, STICKER_STYLES } from "./sticker-presets";
import { saveBase64Image, sanitizeForStorage } from "./storage";
import { absPath } from "./env";
import type { UsageLike } from "./pricing";

export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_SERVER_INFO = {
  name: "image-studio",
  title: "OpenAI Image Studio",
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
      "用 Responses API 的 image_generation 工具生成图片。传 reference_images 时自动走编辑模式（action=edit）。返回图片本身（image content）以及 runId、模型改写后的提示词、usage token 与估算费用。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", minLength: 1, description: "画面描述；有参考图时描述要改什么" },
        model: { type: "string", default: "gpt-6.2-astra", description: "Responses API 的主模型（理解与改写）" },
        image_model: { type: "string", default: "gpt-image-2.6-sunburst", description: "tools[].model：真正画图的 GPT Image 模型" },
        size: { type: "string", default: "1024x1024", description: '1024x1024 / 1024x1536 / 1536x1024 / auto，或自定义 "宽x高"（需被 16 整除）' },
        quality: { type: "string", enum: ["auto", "low", "medium", "high", "xhigh", "max"], default: "high" },
        background: { type: "string", enum: ["auto", "opaque", "transparent"], default: "auto" },
        output_format: { type: "string", enum: ["png", "webp", "jpeg"], default: "png" },
        moderation: { type: "string", enum: ["auto", "low"], default: "auto" },
        action: { type: "string", enum: ["auto", "generate", "edit"], default: "auto" },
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
    description: "返回当前 key 可用的主线模型与图像生成模型（来自 /v1/models，带离线兜底）。",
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
      "一次生成一整包风格一致的透明背景表情包（贴纸）：给一个角色描述 + 风格 + 表情清单，先出角色基准图，再以它为参考逐张生成。支持静态 PNG 贴纸或动态 GIF 贴纸。返回每张图片本身与 assetId。",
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
    description: "列出本工作台最近的生成/分析记录（元数据，不含图片字节）。",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["generate", "analyze"], description: "只看某类记录" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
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

async function runGenerate(args: Record<string, unknown>): Promise<ToolResult> {
  const prompt = asString(args.prompt);
  if (!prompt) return { content: [text("缺少 prompt")], isError: true };

  const images = toImageRefs(args.reference_images);
  if (images.length > 16) return { content: [text("参考图最多 16 张")], isError: true };

  const outputFormat = (asString(args.output_format) ?? "png") as "png" | "webp" | "jpeg";
  const payload: GeneratePayload = {
    model: asString(args.model) ?? "gpt-6.2-astra",
    prompt,
    images,
    params: {
      imageModel: asString(args.image_model) ?? "gpt-image-2.6-sunburst",
      action: (asString(args.action) as "auto" | "generate" | "edit") ?? (images.length ? "edit" : "auto"),
      size: asString(args.size) ?? "1024x1024",
      quality: asString(args.quality) ?? "high",
      background: (asString(args.background) as "auto" | "opaque" | "transparent") ?? "auto",
      outputFormat,
      outputCompression: 100,
      moderation: (asString(args.moderation) as "auto" | "low") ?? "auto",
      partialImages: 0,
    },
  };

  const requestBody = buildGenerateRequest(payload);
  const runId = crypto.randomUUID();
  let storedRequest: unknown = requestBody;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch {
    storedRequest = { model: payload.model, prompt, note: "输入图片保存失败" };
  }
  createRun({ id: runId, kind: "generate", model: payload.model, imageModel: payload.params.imageModel, prompt, request: storedRequest });

  try {
    const { data, requestId } = await openaiJson<Record<string, unknown>>("/responses", requestBody, { timeoutMs: 300_000 });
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
    for (const item of (storedResponse.output ?? []) as Array<Record<string, unknown>>) {
      if (item.type === "image_generation_call") item.result = `asset://${asset.id}`;
    }
    completeRun(runId, { status: "ok", response: storedResponse, usage, requestId });

    const meta = {
      runId,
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

async function runAnalyze(args: Record<string, unknown>): Promise<ToolResult> {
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
  const runId = crypto.randomUUID();
  let storedRequest: unknown = requestBody;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch {
    storedRequest = { model: payload.model, note: "输入图片保存失败" };
  }
  createRun({ id: runId, kind: "analyze", model: payload.model, imageModel: null, prompt: payload.prompt, request: storedRequest });

  try {
    const { data, requestId } = await openaiJson<Record<string, unknown>>("/responses", requestBody, { timeoutMs: 240_000 });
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

async function runListModels(): Promise<ToolResult> {
  const catalog = await getModelCatalog();
  return {
    content: [
      text(
        JSON.stringify(
          { source: catalog.source, mainline: catalog.mainline, image: catalog.image, fetchedAt: catalog.fetchedAt },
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
  const limit = Math.min(Math.max(Number(args.limit ?? 10) || 10, 1), 50);
  const runs = listRuns({ kind, limit });
  return {
    content: [
      text(
        JSON.stringify(
          runs.map((r) => ({
            id: r.id,
            kind: r.kind,
            status: r.status,
            model: r.model,
            imageModel: r.image_model,
            prompt: r.prompt,
            createdAt: r.created_at,
            tokens: r.est_tokens,
            costUsd: r.est_cost_usd,
            errorCode: r.error_code,
          })),
          null,
          2,
        ),
      ),
    ],
  };
}


async function runMemeStickerSkill(character: string, styleId: string, args: Record<string, unknown>): Promise<ToolResult> {
  const style = STICKER_STYLES.find((s) => s.id === styleId) ?? STICKER_STYLES[0];
  const qualityRaw = asString(args.quality);
  const quality = qualityRaw === "low" || qualityRaw === "medium" ? qualityRaw : "high";
  const refs = toImageRefs(args.reference_image ? [args.reference_image] : []);
  const result = await generateMemeStickerPack({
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
  });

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

async function runStickerPack(args: Record<string, unknown>): Promise<ToolResult> {
  const character = asString(args.character);
  if (!character) return { content: [text("缺少 character（角色描述）")], isError: true };

  const styleId = asString(args.style) ?? "flat";
  if (!STICKER_STYLES.some((s) => s.id === styleId)) return { content: [text(`未知风格：${styleId}`)], isError: true };

  if (asString(args.skill) === "meme-sticker") {
    return runMemeStickerSkill(character, styleId, args);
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

  const result = await generateStickerPack({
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
  });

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

export async function callMcpTool(name: string, args: unknown): Promise<ToolResult> {
  const a = asRecord(args);
  switch (name) {
    case "generate_image":
      return runGenerate(a);
    case "analyze_image":
      return runAnalyze(a);
    case "estimate_vision_tokens":
      return runEstimate(a);
    case "list_models":
      return runListModels();
    case "get_asset":
      return runGetAsset(a);
    case "generate_sticker_pack":
      return runStickerPack(a);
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
      "OpenAI 图像与视觉工作台。generate_image 生成或编辑图片（返回图片本身）；analyze_image 看图回答问题；estimate_vision_tokens 离线预估视觉 token；list_models 列出可用模型；get_asset 取回历史图片；list_runs 查看调用历史。所有调用都会记录到本工作台的历史里。",
  };
}

/** 处理单条 JSON-RPC 消息；通知返回 null */
export async function handleMcpMessage(raw: unknown): Promise<JsonRpcResponse | null> {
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
      const result = await callMcpTool(name, params.arguments ?? {});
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
