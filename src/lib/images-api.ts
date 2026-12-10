/**
 * OpenAI Images 协议兼容层（RightAPI / RC 等中转）。
 *
 * 与官方 Responses API 的差别：
 * - 文生图 POST {base}/images/generations，图片编辑 POST {base}/images/edits
 * - 请求体必须带 async: true，立即返回 task_id，再轮询 GET {base}/tasks/{task_id}
 * - 结果固定为 data[].url（不返回 base64），需要服务端下载后落盘
 * - 不支持透明背景 / mask / variations / 过程图；SVG 会退化成 PNG
 *
 * 文档：https://docs.rightapi.io/docs/rc_draw/openai.html
 */
import { ENV } from "./env";
import { OpenAIRequestError, parseOpenAIError, providerFetch } from "./openai";
import type { ImageProvider } from "./providers";
import { buildImagesRequest, imagesRequestPath, type GeneratePayload } from "./requests";
import { saveImageBuffer } from "./storage";

export interface ImagesProgress {
  taskId: string;
  status: string;
  progress: number | null;
  message: string | null;
}

export interface ImagesAsset {
  id: string;
  url: string;
  mime: string;
}

export interface ImagesTaskOutcome {
  /** 实际使用的供应商（id / label / mode），写进历史与 SSE */
  provider: { id: string; label: string; mode: string };
  taskId: string | null;
  urls: string[];
  assets: ImagesAsset[];
  response: Record<string, unknown>;
  size: string | null;
  quality: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object";

/** 任务查询返回 data 即视为完成（完成时不再带 status） */
function hasResult(json: Record<string, unknown>): boolean {
  return Array.isArray(json.data);
}

function failureMessage(body: Record<string, unknown>): string {
  const err = body.error;
  if (typeof err === "string" && err.trim()) {
    const extra = typeof body.message === "string" ? body.message : "";
    return extra && !extra.includes(err) ? `${err}（${extra}）` : err;
  }
  if (isRecord(err)) {
    const msg = typeof err.message === "string" ? err.message : "";
    if (msg) return msg;
  }
  if (typeof body.message === "string" && body.message.trim()) return body.message;
  return "上游任务失败";
}

/** 把兼容接口的各种错误形状归一成 OpenAIRequestError，前端错误面板可直接展示 */
function imagesError(status: number, body: unknown, requestId: string | null): OpenAIRequestError {
  if (isRecord(body) && (typeof body.error === "string" || isRecord(body.error) || typeof body.message === "string")) {
    const err = body.error;
    const info = {
      message: failureMessage(body),
      type: (isRecord(err) ? (err.type as string | undefined) : undefined) ?? "upstream_error",
      code: (isRecord(err) ? (err.code as string | undefined) : undefined) ?? "task_failed",
      param: null,
      requestId,
      moderation: null,
    };
    if (info.message && info.message !== `请求失败（HTTP ${status}）`) {
      return new OpenAIRequestError(status, info);
    }
  }
  return parseOpenAIError(status, body, requestId);
}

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

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: { message: text.slice(0, 800) } };
  }
}

/** 提交任务并轮询到完成，返回最终结果 + 已落盘的图片资产 */
export async function runImagesTask(opts: {
  runId: string;
  payload: GeneratePayload;
  provider: ImageProvider;
  onProgress?: (p: ImagesProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<ImagesTaskOutcome> {
  const { runId, payload, provider, onProgress, signal } = opts;
  if (provider.mode !== "images") {
    throw new OpenAIRequestError(400, {
      message: `供应商 ${provider.label} 不是 RightCode 兼容模式，不能走异步任务接口`,
      code: "provider_mode_mismatch",
      type: "configuration_error",
    });
  }
  const params = payload.params;
  const path = imagesRequestPath(payload);
  const body = buildImagesRequest(payload);
  const overallTimeout = opts.timeoutMs ?? ENV.imageApiTimeoutMs;

  // 1) 提交任务
  const submitRes = await providerFetch(provider, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 120_000,
    signal,
  });
  const submitRequestId = submitRes.headers.get("x-request-id");
  const submitBody = await readJson(submitRes);
  if (!submitRes.ok) throw imagesError(submitRes.status, submitBody, submitRequestId);

  const submitted = isRecord(submitBody) ? submitBody : {};
  let taskId = typeof submitted.task_id === "string" ? submitted.task_id : null;
  const submittedStatus = String(submitted.status ?? "");
  if (submittedStatus === "failed" || submittedStatus === "expired" || submittedStatus === "canceled") {
    throw imagesError(502, submitted, submitRequestId);
  }

  let finalJson: Record<string, unknown> | null = null;
  if (hasResult(submitted)) {
    // 少数情况（例如同步返回）会直接带 data
    finalJson = submitted;
  } else {
    if (!taskId) {
      throw new OpenAIRequestError(502, {
        message: "图片接口没有返回 task_id，无法轮询任务结果",
        code: "missing_task_id",
        type: "upstream_error",
        requestId: submitRequestId,
      });
    }
    onProgress?.({
      taskId,
      status: submittedStatus || "processing",
      progress: typeof submitted.progress === "number" ? submitted.progress : null,
      message: typeof submitted.message === "string" ? submitted.message : null,
    });

    // 2) 轮询任务
    const deadline = Date.now() + overallTimeout;
    let pollErrors = 0;
    while (Date.now() < deadline) {
      await sleep(ENV.imageApiPollMs, signal);

      const res = await providerFetch(provider, `/tasks/${encodeURIComponent(taskId)}`, {
        method: "GET",
        timeoutMs: 30_000,
        signal,
      });
      const requestId = res.headers.get("x-request-id");
      const json = await readJson(res);
      const record = isRecord(json) ? json : {};

      if (!res.ok) {
        // 404 通常是任务已被清理；401/403 直接失败；其它错误容忍几次网络抖动
        pollErrors += 1;
        if (res.status === 401 || res.status === 403) throw imagesError(res.status, record, requestId);
        if (res.status === 404 && pollErrors >= 2) throw imagesError(404, record, requestId);
        if (pollErrors >= 5) throw imagesError(res.status, record, requestId);
        continue;
      }
      pollErrors = 0;

      const status = String(record.status ?? "");
      onProgress?.({
        taskId,
        status: status || "in_progress",
        progress: typeof record.progress === "number" ? record.progress : null,
        message: typeof record.message === "string" ? record.message : null,
      });

      if (hasResult(record)) {
        finalJson = record;
        break;
      }
      if (status === "failed" || status === "expired" || status === "canceled") {
        throw imagesError(status === "failed" ? 502 : 410, record, requestId);
      }
    }

    if (!finalJson) {
      const minutes = Math.round(overallTimeout / 60_000);
      throw new OpenAIRequestError(504, {
        message: `图片任务 ${taskId} 超过 ${minutes} 分钟仍未完成；可稍后到中转控制台查看，或调大 IMAGE_API_TIMEOUT_MS`,
        code: "task_timeout",
        type: "timeout",
        requestId: null,
      });
    }
  }

  // 3) 下载结果并落盘（兼容接口只给临时 URL）
  const data = Array.isArray(finalJson.data) ? finalJson.data : [];
  const urls = data
    .map((item) => (isRecord(item) && typeof item.url === "string" ? item.url : null))
    .filter((url): url is string => Boolean(url));

  if (urls.length === 0) {
    throw new OpenAIRequestError(502, {
      message: "任务已完成，但结果里没有图片 URL",
      code: "no_image_returned",
      type: "upstream_error",
      requestId: null,
    });
  }

  const assets: ImagesAsset[] = [];
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(180_000)])
          : AbortSignal.timeout(180_000),
      });
      if (!res.ok) continue;
      const buffer = Buffer.from(await res.arrayBuffer());
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
      const mimeHint = /^image\/(png|jpeg|webp|gif|svg\+xml)$/i.test(contentType) ? contentType.toLowerCase() : undefined;
      const saved = saveImageBuffer(runId, "output", buffer, mimeHint);
      assets.push({ id: saved.id, url: `/api/assets/${saved.id}`, mime: saved.mime });
    } catch (err) {
      // 客户端取消要往外抛；单张下载失败才继续，调用方可用 remoteUrl 兜底展示
      if (signal?.aborted) throw err;
    }
  }

  const response: Record<string, unknown> = {
    id: `img_${runId.slice(0, 8)}`,
    object: "image.generation",
    provider: provider.id,
    provider_label: provider.label,
    provider_mode: provider.mode,
    model: params.imageModel,
    created: typeof finalJson.created === "number" ? finalJson.created : Math.floor(Date.now() / 1000),
    task_id: taskId,
    data: urls.map((url) => ({ url })),
    assets: assets.map((asset) => ({ id: asset.id, url: asset.url, mime: asset.mime })),
    output: [
      {
        type: "image_generation_call",
        id: assets[0]?.id ?? null,
        status: "completed",
        result: assets[0] ? `asset://${assets[0].id}` : null,
        revised_prompt: null,
        size: params.size,
        quality: params.quality,
      },
    ],
    task: finalJson,
  };

  return {
    provider: { id: provider.id, label: provider.label, mode: provider.mode },
    taskId,
    urls,
    assets,
    response,
    size: params.size || null,
    quality: params.quality || null,
  };
}
