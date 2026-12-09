/**
 * Grok（xAI）图像供应商接入。
 *
 * 与 OpenAI Images 类似但为同步接口：
 * - 文生图：POST {base}/images/generations（base 含 /v1，官方 https://api.x.ai/v1）
 * - 编辑：POST {base}/images/edits，JSON；单图 image:{url}，多图 images:[{url},...]（最多 5 张）
 * - 统一 response_format: "b64_json"，避免临时 URL 防盗链；也兼容 url 结果
 * - usage.cost_in_usd_ticks，1e10 ticks = $1
 *
 * 官方文档：https://docs.x.ai/developers/rest-api-reference/inference/images
 */
import { OpenAIRequestError, providerFetch } from "./openai";
import type { ImageProvider } from "./providers";
import { buildGrokRequest, type GeneratePayload } from "./requests";
import { saveImageBuffer } from "./storage";

const TICKS_PER_USD = 1e10;
const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

export interface GrokAsset {
  id: string;
  url: string;
  mime: string;
}

export interface GrokOutcome {
  provider: { id: string; label: string; mode: string };
  assets: GrokAsset[];
  urls: string[];
  response: Record<string, unknown>;
  aspectRatio: string;
  resolution: string;
  quality: string | null;
  costUsd: number | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object";

function qualityFor(body: Record<string, unknown>): string | null {
  const q = body.quality;
  return typeof q === "string" ? q : null;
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

/** 下载 xAI 临时图片 URL（需要浏览器 UA，否则 imgen.x.ai 可能 403） */
async function downloadRemoteImage(url: string, signal?: AbortSignal): Promise<Buffer> {
  const res = await fetch(url, {
    cache: "no-store",
    headers: { "user-agent": BROWSER_UA },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new OpenAIRequestError(502, {
      message: `下载 Grok 结果图片失败（HTTP ${res.status}）`,
      code: "image_download_failed",
      type: "upstream_error",
    });
  }
  return Buffer.from(await res.arrayBuffer());
}

/** 生成（或编辑）图片并落盘；供 /api/generate 与 MCP 调用 */
export async function runGrokTask(opts: {
  runId: string;
  payload: GeneratePayload;
  provider: ImageProvider;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<GrokOutcome> {
  const { runId, payload, provider, signal } = opts;
  if (provider.mode !== "grok") {
    throw new OpenAIRequestError(400, {
      message: `供应商 ${provider.label} 不是 Grok 模式`,
      code: "provider_mode_mismatch",
      type: "configuration_error",
    });
  }
  if (payload.images.length > 5) {
    throw new OpenAIRequestError(400, {
      message: "Grok 图像编辑最多支持 5 张参考图",
      code: "too_many_images",
      type: "invalid_request_error",
    });
  }
  const body = buildGrokRequest(payload);
  const path = payload.images.length > 0 ? "/images/edits" : "/images/generations";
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
    if (isRecord(record.error)) {
      const err = record.error as Record<string, unknown>;
      throw new OpenAIRequestError(res.status, {
        message: String(err.message ?? `Grok 请求失败（HTTP ${res.status}）`),
        code: typeof err.code === "string" ? err.code : null,
        type: "grok_error",
        requestId,
      });
    }
    throw new OpenAIRequestError(res.status, {
      message: `Grok 请求失败（HTTP ${res.status}）`,
      code: "grok_error",
      type: "upstream_error",
      requestId,
    });
  }
  if (isRecord(record.error)) {
    const err = record.error as Record<string, unknown>;
    throw new OpenAIRequestError(502, {
      message: String(err.message ?? "Grok 上游返回错误"),
      code: typeof err.code === "string" ? err.code : "upstream_error",
      type: "grok_error",
      requestId,
    });
  }

  const items = Array.isArray(record.data) ? (record.data as Array<Record<string, unknown>>) : [];
  if (items.length === 0) {
    throw new OpenAIRequestError(502, {
      message: "Grok 没有返回图片（可能被审核拦截）",
      code: "no_image_returned",
      type: "upstream_error",
    });
  }

  const assets: GrokAsset[] = [];
  const urls: string[] = [];
  for (const item of items) {
    try {
      let buffer: Buffer | null = null;
      let mime = "image/jpeg";
      if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
        buffer = Buffer.from(item.b64_json, "base64");
        mime = typeof item.mime_type === "string" ? item.mime_type : mime;
      } else if (typeof item.url === "string") {
        buffer = await downloadRemoteImage(item.url, signal);
        mime = typeof item.mime_type === "string" ? item.mime_type : mime;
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
      message: "Grok 返回了图片，但全部保存失败",
      code: "image_save_failed",
      type: "upstream_error",
    });
  }

  const costTicks = Number((record.usage as Record<string, unknown> | undefined)?.cost_in_usd_ticks);
  const costUsd = Number.isFinite(costTicks) && costTicks > 0 ? Math.round((costTicks / TICKS_PER_USD) * 10000) / 10000 : null;
  const aspectRatio = String(body.aspect_ratio ?? "auto");
  const resolution = String(body.resolution ?? "1k");
  const quality = qualityFor(body);

  const response: Record<string, unknown> = {
    provider: provider.id,
    provider_label: provider.label,
    provider_mode: "grok",
    model: payload.params.imageModel,
    object: "xai.image",
    grok: { aspectRatio, resolution, quality, costUsd },
    data: assets.map((asset) => ({ assetId: asset.id, mime: asset.mime })),
    urls,
    usage: record.usage ?? null,
    assets: assets.map((a) => ({ id: a.id, url: a.url, mime: a.mime })),
  };

  return {
    provider: { id: provider.id, label: provider.label, mode: provider.mode },
    assets,
    urls,
    response,
    aspectRatio,
    resolution,
    quality,
    costUsd,
  };
}
