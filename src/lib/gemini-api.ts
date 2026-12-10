/**
 * Gemini（Nano Banana）图像供应商接入。
 *
 * 支持两种形态（按 base host 自动判断，见 providers.geminiFlavor）：
 * - Google 官方：POST {base}/v1beta/models/{model}:generateContent，同步 JSON，图片在
 *   candidates[].content.parts[].inlineData.data（base64）。
 * - 兼容中转（如 RightAPI）：同一路径但请求体带 async:true，先拿 task_id，再轮询
 *   GET {base}/v1/tasks/{id}；完成时 candidates[].content.parts[].text 是图片 URL。
 *
 * 响应被规范成「有序图文块」：
 * - 一次请求可能返回多张图（图层分解、分组 SVG、交错图文），按 parts 顺序落盘；
 * - thought 图 / 内部 toolCall、toolResponse / 巨型 thoughtSignature 一律丢弃；
 * - 历史里 inline base64 换成 assetId，避免把 7–13MB 的响应塞进 SQLite（实测见 docs/plan-nano-banana-advanced.md）。
 */
import { ENV } from "./env";
import { OpenAIRequestError, parseOpenAIError, providerFetch } from "./openai";
import { geminiFlavor, type ImageProvider } from "./providers";
import type { UsageLike } from "./pricing";
import {
  buildGeminiRequest,
  DEFAULT_GEMINI_ASPECT,
  DEFAULT_GEMINI_IMAGE_SIZE,
  DEFAULT_GEMINI_TASK_IMAGE_SIZE,
  geminiModelPath,
  type GeneratePayload,
  type ImageRef,
} from "./requests";
import { saveImageBuffer } from "./storage";

export interface GeminiProgress {
  taskId: string;
  status: string;
  progress: number | null;
  message: string | null;
}

export interface GeminiAsset {
  id: string;
  url: string;
  mime: string;
}

/** 规范化的响应块：文本或图片，保持上游 parts 顺序 */
export type GeminiOutcomePart =
  | { kind: "text"; text: string }
  | { kind: "image"; mime: string; assetId: string; url: string };

export interface GeminiOutcome {
  provider: { id: string; label: string; mode: string };
  taskId: string | null;
  urls: string[];
  assets: GeminiAsset[];
  /** 有序图文块（交错图文 / 分层输出按此顺序渲染） */
  parts: GeminiOutcomePart[];
  /** 所有文本块拼接（没有文本时为空串） */
  text: string;
  /** Gemini 任务：auto / svg_layering / layer_decomposition */
  task: string;
  /** 图层分解时返回的图片层数 */
  layers: number | null;
  response: Record<string, unknown>;
  usage: UsageLike | null;
  aspectRatio: string;
  imageSize: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function dataUrlMimeAndData(dataUrl: string): { mime: string; data: string } {
  const m = /^data:([^;,]+)(?:;[^,]*)?,(.*)$/s.exec(dataUrl);
  if (!m) return { mime: "image/png", data: dataUrl };
  return { mime: m[1] || "image/png", data: m[2] ?? "" };
}

/** 参考图转成 Gemini 的 inline_data part；URL 参考图会先由服务端下载再转 base64 */
async function refToInlinePart(ref: ImageRef, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (ref.kind === "data") {
    const { mime, data } = dataUrlMimeAndData(ref.dataUrl);
    return { inline_data: { mime_type: mime, data } };
  }
  if (ref.kind === "file") {
    throw new OpenAIRequestError(400, {
      message: "Gemini 供应商不支持 file_id 参考图，请改用图片 URL 或上传本地文件",
      code: "invalid_image_ref",
      type: "invalid_request_error",
    });
  }
  const res = await fetch(ref.url, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new OpenAIRequestError(400, {
      message: `参考图下载失败（HTTP ${res.status}）：${ref.url}`,
      code: "image_fetch_failed",
      type: "invalid_request_error",
    });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  const mime = /^image\/[a-z0-9.+-]+$/i.test(contentType) ? contentType.toLowerCase() : "image/png";
  return { inline_data: { mime_type: mime, data: buffer.toString("base64") } };
}

/**
 * 用 requests.buildGeminiRequest 构造请求（与生成页预览 / MCP 共用同一份逻辑），
 * 再把 URL 参考图的 file_data 占位换成下载后的 inline_data。
 */
async function buildGeminiBody(
  payload: GeneratePayload,
  provider: ImageProvider,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const body = buildGeminiRequest(payload);
  const contents = (body.contents ?? []) as Array<Record<string, unknown>>;
  const parts = (contents[0]?.parts ?? []) as Array<Record<string, unknown>>;
  for (let i = 0; i < parts.length; i++) {
    const fileData = parts[i].file_data as { file_uri?: string } | undefined;
    if (fileData?.file_uri) {
      parts[i] = await refToInlinePart({ kind: "url", url: fileData.file_uri }, signal);
    }
  }
  if (geminiFlavor(provider) === "relay") body.async = true;
  return body;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: { message: text.slice(0, 800) } };
  }
}

function geminiError(status: number, body: unknown, requestId: string | null): OpenAIRequestError {
  if (isRecord(body) && isRecord(body.error)) {
    const err = body.error as Record<string, unknown>;
    return new OpenAIRequestError(status, {
      message: String(err.message ?? `Gemini 请求失败（HTTP ${status}）`),
      code: typeof err.status === "string" ? err.status : ((err.code as string | number | undefined)?.toString() ?? null),
      type: "gemini_error",
      requestId,
    });
  }
  return parseOpenAIError(status, body, requestId);
}

async function submitGenerate(
  provider: ImageProvider,
  model: string,
  body: Record<string, unknown>,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const res = await providerFetch(provider, geminiModelPath(model), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: opts.timeoutMs ?? 300_000,
    signal: opts.signal,
  });
  const requestId = res.headers.get("x-request-id");
  const json = await readJson(res);
  const record = isRecord(json) ? json : {};
  if (!res.ok) throw geminiError(res.status, json, requestId);
  if (isRecord(record.error)) throw geminiError(502, record, requestId);
  return record;
}

function hasCandidates(json: Record<string, unknown>): boolean {
  return Array.isArray(json.candidates) && json.candidates.length > 0;
}

async function pollRelayTask(
  provider: ImageProvider,
  taskId: string,
  opts: {
    signal?: AbortSignal;
    timeoutMs?: number;
    onProgress?: (p: GeminiProgress) => void;
  },
): Promise<Record<string, unknown>> {
  const overallTimeout = opts.timeoutMs ?? ENV.imageApiTimeoutMs;
  const deadline = Date.now() + overallTimeout;
  let last: Record<string, unknown> = {};
  let pollErrors = 0;

  while (Date.now() < deadline) {
    await sleep(ENV.imageApiPollMs, opts.signal);
    const res = await providerFetch(provider, `/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: "GET",
      timeoutMs: 30_000,
      signal: opts.signal,
    });
    const requestId = res.headers.get("x-request-id");
    const json = await readJson(res);
    const record = isRecord(json) ? json : last;

    if (!res.ok) {
      pollErrors += 1;
      if (res.status === 401 || res.status === 403) throw geminiError(res.status, json, requestId);
      if (res.status === 404 && pollErrors >= 2) throw geminiError(404, json, requestId);
      if (pollErrors >= 5) throw geminiError(res.status, json, requestId);
      continue;
    }
    pollErrors = 0;
    last = record;

    const status = String(record.status ?? "");
    opts.onProgress?.({
      taskId,
      status: status || "in_progress",
      progress: typeof record.progress === "number" ? record.progress : null,
      message: typeof record.message === "string" ? record.message : null,
    });

    if (hasCandidates(record)) return record;
    if (status === "failed" || status === "expired" || status === "canceled") {
      throw geminiError(status === "failed" ? 502 : 410, record, requestId);
    }
  }

  const minutes = Math.round(overallTimeout / 60_000);
  throw new OpenAIRequestError(504, {
    message: `Gemini 任务 ${taskId} 超过 ${minutes} 分钟仍未完成`,
    code: "task_timeout",
    type: "timeout",
  });
}

function mapUsage(raw: unknown): UsageLike | null {
  if (!isRecord(raw)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const prompt = num(raw.promptTokenCount);
  const candidates = num(raw.candidatesTokenCount);
  const thoughts = num(raw.thoughtsTokenCount);
  const details = Array.isArray(raw.promptTokensDetails) ? (raw.promptTokensDetails as Array<Record<string, unknown>>) : [];
  const outDetails = Array.isArray(raw.candidatesTokensDetails)
    ? (raw.candidatesTokensDetails as Array<Record<string, unknown>>)
    : [];
  const imageInput = details.filter((d) => d.modality === "IMAGE").reduce((sum, d) => sum + num(d.tokenCount), 0);
  const imageOutput = outDetails.filter((d) => d.modality === "IMAGE").reduce((sum, d) => sum + Math.max(num(d.tokenCount), 0), 0);
  return {
    input_tokens: prompt,
    output_tokens: candidates + thoughts,
    total_tokens: prompt + candidates + thoughts,
    input_tokens_details: { image_tokens: imageInput, text_tokens: Math.max(prompt - imageInput, 0) },
    output_tokens_details: { image_tokens: imageOutput },
  };
}

type RawContentPart =
  | { kind: "text"; text: string }
  | { kind: "image"; mime: string; data: string }
  | { kind: "image"; url: string };

/**
 * 把 generateContent 的 candidates[].content.parts 规范成有序块：
 * - 跳过 thought:true（思考过程中的中间图，不是结果）
 * - 跳过内部 toolCall / toolResponse（SVG 与图层分解实测会带 MEDIA_PROCESSING 工具对）
 * - text 若是纯 URL 视为中转返回的图片地址
 * - 兼容少数中转直接回 OpenAI ImagesResponse 形状（data[].url）
 */
function extractContentParts(json: Record<string, unknown>): RawContentPart[] {
  const out: RawContentPart[] = [];
  const candidates = Array.isArray(json.candidates) ? (json.candidates as Array<Record<string, unknown>>) : [];
  for (const candidate of candidates) {
    const content = (candidate?.content ?? null) as Record<string, unknown> | null;
    const parts = Array.isArray(content?.parts) ? (content.parts as Array<Record<string, unknown>>) : [];
    for (const part of parts) {
      if (part.thought === true) continue;
      if (part.toolCall || part.toolResponse) continue;
      const inline = (part.inlineData ?? part.inline_data) as Record<string, unknown> | undefined;
      if (inline && typeof inline.data === "string") {
        const mime =
          typeof inline.mimeType === "string"
            ? inline.mimeType
            : typeof inline.mime_type === "string"
              ? inline.mime_type
              : "image/png";
        out.push({ kind: "image", mime, data: inline.data });
        continue;
      }
      if (typeof part.text === "string") {
        const text = part.text.trim();
        if (!text) continue;
        if (/^https?:\/\/\S+$/i.test(text)) out.push({ kind: "image", url: text });
        else out.push({ kind: "text", text });
      }
    }
  }
  const data = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : [];
  for (const item of data) if (typeof item.url === "string") out.push({ kind: "image", url: item.url });
  return out;
}

async function downloadImage(url: string, signal?: AbortSignal): Promise<{ buffer: Buffer; mime: string }> {
  const res = await fetch(url, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new OpenAIRequestError(502, { message: `下载 Gemini 结果图片失败（HTTP ${res.status}）`, code: "image_download_failed", type: "upstream_error" });
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  const mime = /^image\/[a-z0-9.+-]+$/i.test(contentType) ? contentType.toLowerCase() : "image/png";
  return { buffer: Buffer.from(await res.arrayBuffer()), mime };
}

function noImageMessage(json: Record<string, unknown>): string {
  const feedback = (json.promptFeedback ?? null) as Record<string, unknown> | null;
  if (feedback && typeof feedback.blockReason === "string") return `Gemini 拒绝了请求：${feedback.blockReason}`;
  const candidates = Array.isArray(json.candidates) ? (json.candidates as Array<Record<string, unknown>>) : [];
  for (const candidate of candidates) {
    if (typeof candidate.finishReason === "string" && candidate.finishReason !== "STOP") {
      return `Gemini 没有返回图片（finishReason: ${candidate.finishReason}）`;
    }
  }
  // 模型有时只回文本（拒绝/说明），把第一段文本带出来，便于排查
  const textParts = extractContentParts(json).filter((p): p is { kind: "text"; text: string } => p.kind === "text");
  if (textParts.length > 0) return `Gemini 没有返回图片，模型回复：${textParts[0].text.slice(0, 300)}`;
  return "Gemini 没有返回图片";
}

/** 生成一张（或一组）图片并落盘；供 /api/generate、MCP（以及表情包）调用 */
export async function runGeminiTask(opts: {
  runId: string;
  payload: GeneratePayload;
  provider: ImageProvider;
  onProgress?: (p: GeminiProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<GeminiOutcome> {
  const { runId, payload, provider, onProgress, signal } = opts;
  if (provider.mode !== "gemini") {
    throw new OpenAIRequestError(400, {
      message: `供应商 ${provider.label} 不是 Gemini 模式`,
      code: "provider_mode_mismatch",
      type: "configuration_error",
    });
  }
  const model = String(payload.params.imageModel ?? "").trim();
  if (!model) {
    throw new OpenAIRequestError(400, { message: "缺少 Gemini 图像模型", code: "missing_image_model", type: "invalid_request_error" });
  }
  const flavor = geminiFlavor(provider);
  const task = payload.params.task ?? "auto";
  const aspectRatio = payload.params.aspectRatio || DEFAULT_GEMINI_ASPECT;
  const imageSize =
    payload.params.imageSize || (task === "auto" ? DEFAULT_GEMINI_IMAGE_SIZE : DEFAULT_GEMINI_TASK_IMAGE_SIZE);
  const body = await buildGeminiBody(payload, provider, signal);

  let finalJson: Record<string, unknown>;
  let taskId: string | null = null;
  if (flavor === "google") {
    finalJson = await submitGenerate(provider, model, body, { signal, timeoutMs: opts.timeoutMs });
  } else {
    const submitted = await submitGenerate(provider, model, body, { signal, timeoutMs: 120_000 });
    if (hasCandidates(submitted)) {
      finalJson = submitted;
    } else {
      taskId = typeof submitted.task_id === "string" ? submitted.task_id : null;
      if (!taskId) {
        throw new OpenAIRequestError(502, {
          message: "Gemini 兼容接口没有返回 task_id，无法轮询任务结果",
          code: "missing_task_id",
          type: "upstream_error",
        });
      }
      onProgress?.({
        taskId,
        status: String(submitted.status ?? "processing"),
        progress: typeof submitted.progress === "number" ? submitted.progress : null,
        message: typeof submitted.message === "string" ? submitted.message : null,
      });
      finalJson = await pollRelayTask(provider, taskId, {
        signal,
        timeoutMs: opts.timeoutMs,
        onProgress,
      });
    }
  }

  const rawParts = extractContentParts(finalJson);
  if (!rawParts.some((part) => part.kind === "image")) {
    throw new OpenAIRequestError(502, {
      message: noImageMessage(finalJson),
      code: "no_image_returned",
      type: "upstream_error",
    });
  }

  const assets: GeminiAsset[] = [];
  const urls: string[] = [];
  const parts: GeminiOutcomePart[] = [];
  for (const part of rawParts) {
    if (part.kind === "text") {
      parts.push({ kind: "text", text: part.text });
      continue;
    }
    try {
      const { buffer, mime } =
        "url" in part ? await downloadImage(part.url, signal) : { buffer: Buffer.from(part.data, "base64"), mime: part.mime };
      const saved = saveImageBuffer(runId, "output", buffer, mime);
      const url = `/api/assets/${saved.id}`;
      assets.push({ id: saved.id, url, mime: saved.mime });
      if ("url" in part) urls.push(part.url);
      parts.push({ kind: "image", mime: saved.mime, assetId: saved.id, url });
    } catch (err) {
      if (signal?.aborted) throw err;
      /* 单张失败不阻塞其它结果 */
    }
  }
  if (assets.length === 0) {
    throw new OpenAIRequestError(502, {
      message: "Gemini 返回了图片，但下载/保存失败",
      code: "image_save_failed",
      type: "upstream_error",
    });
  }

  const text = parts
    .filter((part): part is { kind: "text"; text: string } => part.kind === "text")
    .map((part) => part.text)
    .join("\n\n")
    .trim();
  const layers = task === "layer_decomposition" ? assets.length : null;
  const usage = mapUsage(finalJson.usageMetadata);
  // 只存规范化后的结构：剥掉 thoughtSignature / toolCall / toolResponse / inlineData，
  // 否则一份分层响应的签名就有 5–7MB，历史表会被撑爆。
  const response: Record<string, unknown> = {
    provider: provider.id,
    provider_label: provider.label,
    provider_mode: "gemini",
    model,
    object: "gemini.generateContent",
    created: Math.floor(Date.now() / 1000),
    task,
    gemini: { aspectRatio, imageSize, flavor, task, layers },
    parts: parts.map((part) =>
      part.kind === "text"
        ? { type: "text", text: part.text }
        : { type: "image", mimeType: part.mime, assetId: part.assetId, url: part.url },
    ),
    usageMetadata: finalJson.usageMetadata ?? null,
    assets: assets.map((a) => ({ id: a.id, url: a.url, mime: a.mime })),
    data: urls.map((url) => ({ url })),
  };

  return {
    provider: { id: provider.id, label: provider.label, mode: provider.mode },
    taskId,
    urls,
    assets,
    parts,
    text,
    task,
    layers,
    response,
    usage,
    aspectRatio,
    imageSize,
  };
}
