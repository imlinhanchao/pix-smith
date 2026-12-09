/**
 * OpenRouter 统一图像 API 接入（聚合 60+ 图像模型）。
 *
 * - 模型目录：GET {base}/images/models
 * - 生成/编辑：POST {base}/images（同一端点；参考图放在 input_references）
 * - 返回：{ created, data:[{ b64_json? | url?, media_type? }], usage:{ cost?, ... } }
 * - 文档：https://openrouter.ai/docs/guides/overview/multimodal/image-generation
 */
import { OpenAIRequestError, providerFetch } from "./openai";
import type { ImageProvider } from "./providers";
import { buildOpenRouterRequest, type GeneratePayload } from "./requests";
import { saveImageBuffer } from "./storage";

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

export interface OpenRouterAsset {
  id: string;
  url: string;
  mime: string;
}

export interface OpenRouterOutcome {
  provider: { id: string; label: string; mode: string };
  assets: OpenRouterAsset[];
  urls: string[];
  response: Record<string, unknown>;
  aspectRatio: string;
  size: string;
  quality: string | null;
  costUsd: number | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object";

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: { message: text.slice(0, 800) } };
  }
}

async function downloadRemoteImage(url: string, signal?: AbortSignal): Promise<Buffer> {
  const res = await fetch(url, {
    cache: "no-store",
    headers: { "user-agent": BROWSER_UA },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new OpenAIRequestError(502, {
      message: `下载 OpenRouter 结果图片失败（HTTP ${res.status}）`,
      code: "image_download_failed",
      type: "upstream_error",
    });
  }
  return Buffer.from(await res.arrayBuffer());
}

/** 生成（或编辑）图片并落盘；供 /api/generate 与 MCP 调用 */
export async function runOpenRouterTask(opts: {
  runId: string;
  payload: GeneratePayload;
  provider: ImageProvider;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<OpenRouterOutcome> {
  const { runId, payload, provider, signal } = opts;
  if (provider.mode !== "openrouter") {
    throw new OpenAIRequestError(400, {
      message: `供应商 ${provider.label} 不是 OpenRouter 模式`,
      code: "provider_mode_mismatch",
      type: "configuration_error",
    });
  }
  if (payload.images.length > 16) {
    throw new OpenAIRequestError(400, {
      message: "OpenRouter 最多支持 16 张参考图",
      code: "too_many_images",
      type: "invalid_request_error",
    });
  }
  const body = buildOpenRouterRequest(payload);
  const path = "/images";
  const res = await providerFetch(provider, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: opts.timeoutMs ?? 180_000,
    signal,
  });
  const requestId = res.headers.get("x-request-id");
  const json = await readJson(res);
  const record = isRecord(json) ? json : {};
  if (!res.ok) {
    const err = isRecord(record.error) ? (record.error as Record<string, unknown>) : {};
    throw new OpenAIRequestError(res.status, {
      message: String(err.message ?? `OpenRouter 请求失败（HTTP ${res.status}）`),
      code: typeof err.code === "string" ? err.code : null,
      type: "openrouter_error",
      requestId,
    });
  }
  if (isRecord(record.error)) {
    const err = record.error as Record<string, unknown>;
    throw new OpenAIRequestError(502, {
      message: String(err.message ?? "OpenRouter 上游返回错误"),
      code: typeof err.code === "string" ? err.code : "upstream_error",
      type: "openrouter_error",
      requestId,
    });
  }

  const items = Array.isArray(record.data) ? (record.data as Array<Record<string, unknown>>) : [];
  if (items.length === 0) {
    throw new OpenAIRequestError(502, {
      message: "OpenRouter 没有返回图片（可能被审核拦截）",
      code: "no_image_returned",
      type: "upstream_error",
    });
  }

  const assets: OpenRouterAsset[] = [];
  const urls: string[] = [];
  for (const item of items) {
    try {
      let buffer: Buffer | null = null;
      let mime = "image/png";
      if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
        buffer = Buffer.from(item.b64_json, "base64");
        mime = typeof item.media_type === "string" ? item.media_type : mime;
      } else if (typeof item.url === "string") {
        buffer = await downloadRemoteImage(item.url, signal);
        mime = typeof item.media_type === "string" ? item.media_type : mime;
        urls.push(item.url);
      }
      if (!buffer) continue;
      const saved = saveImageBuffer(runId, "output", buffer, mime);
      assets.push({ id: saved.id, url: `/api/assets/${saved.id}`, mime: saved.mime });
    } catch (err) {
      if (signal?.aborted) throw err;
      /* 单张失败不阻塞其它结果 */
    }
  }
  if (assets.length === 0) {
    throw new OpenAIRequestError(502, {
      message: "OpenRouter 返回了图片，但全部保存失败",
      code: "image_save_failed",
      type: "upstream_error",
    });
  }

  const usage = isRecord(record.usage) ? (record.usage as Record<string, unknown>) : null;
  const costRaw = Number(usage?.cost);
  const costUsd = Number.isFinite(costRaw) && costRaw > 0 ? Math.round(costRaw * 10000) / 10000 : null;
  const aspectRatio = String(body.aspect_ratio ?? "auto");
  const size = String(body.size ?? "1K");
  const quality = typeof body.quality === "string" ? body.quality : null;

  const response: Record<string, unknown> = {
    provider: provider.id,
    provider_label: provider.label,
    provider_mode: "openrouter",
    model: payload.params.imageModel,
    object: "openrouter.image",
    openrouter: { aspectRatio, size, quality, costUsd },
    data: assets.map((asset) => ({ assetId: asset.id, mime: asset.mime })),
    urls,
    usage,
    assets: assets.map((a) => ({ id: a.id, url: a.url, mime: a.mime })),
  };

  return {
    provider: { id: provider.id, label: provider.label, mode: provider.mode },
    assets,
    urls,
    response,
    aspectRatio,
    size,
    quality,
    costUsd,
  };
}
