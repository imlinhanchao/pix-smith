import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { fail, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { completeRun, createRun, updateRunRequest } from "@/lib/db";
import { ENV } from "@/lib/env";
import { runGeminiTask } from "@/lib/gemini-api";
import { runGrokTask } from "@/lib/grok-api";
import { runOpenRouterTask } from "@/lib/openrouter-api";
import { runImagesTask } from "@/lib/images-api";
import { errorPayload, parseOpenAIError, providerFetch } from "@/lib/openai";
import {
  buildGenerateRequest,
  buildGeminiRequest,
  buildGrokRequest,
  buildImagesRequest,
  buildOpenRouterRequest,
  geminiModelSupportsTask,
  type GeneratePayload,
} from "@/lib/requests";
import { geminiFlavor, providerDescriptor, selectProvider, type ImageProvider } from "@/lib/providers";
import { saveBase64Image, sanitizeForStorage } from "@/lib/storage";
import { findImageCall, outputText } from "@/lib/response";
import type { UsageLike } from "@/lib/pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

const enc = new TextEncoder();

function sseEvent(payload: unknown): Uint8Array {
  return enc.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

export async function POST(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();

  let body: GeneratePayload;
  try {
    body = (await req.json()) as GeneratePayload;
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }

  const model = String(body?.model ?? "").trim();
  const prompt = String(body?.prompt ?? "").trim();
  const params = body?.params;
  const images = Array.isArray(body?.images) ? body.images : [];
  const providerId = String(body?.provider ?? "").trim();

  if (!prompt) return fail(400, "请填写提示词");
  if (prompt.length > 32_000) return fail(400, "提示词过长（上限 32,000 字符）");
  if (!params?.imageModel) return fail(400, "缺少图像生成模型");
  if (images.length > 16) return fail(400, "参考图最多 16 张");

  // 选择供应商：显式指定则用之；未指定自动选配置顺序里第一个在线的
  let provider: ImageProvider;
  try {
    provider = await selectProvider({ id: providerId || null });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
  const imagesMode = provider.mode === "images";
  const geminiMode = provider.mode === "gemini";
  const grokMode = provider.mode === "grok";
  const openrouterMode = provider.mode === "openrouter";
  // Images / Gemini / Grok / OpenRouter 供应商都不需要 Responses 的主模型；请求里只有图像模型
  if (!imagesMode && !geminiMode && !grokMode && !openrouterMode && !model) {
    return fail(400, "缺少主模型（mainline model）");
  }
  if ((imagesMode || geminiMode || grokMode || openrouterMode) && images.some((img) => img?.kind === "file")) {
    const name = geminiMode ? "Gemini" : grokMode ? "Grok" : openrouterMode ? "OpenRouter" : "RightCode 兼容";
    return fail(400, `${name} 供应商不支持 file_id 参考图：请改用图片 URL 或上传本地文件`);
  }
  if (grokMode && images.length > 5) return fail(400, "Grok 图像编辑最多支持 5 张参考图");
  if (openrouterMode && images.length > 16) return fail(400, "OpenRouter 最多支持 16 张参考图");

  // Gemini 高级任务（分层 SVG / 图层分解）：只在官方直连 + nano-banana-3 上开放
  const geminiTask = geminiMode ? (params.task ?? "auto") : "auto";
  if (geminiMode && geminiTask !== "auto") {
    if (geminiFlavor(provider) !== "google") {
      return fail(400, "分层 SVG / 图层分解需要 Gemini 官方直连（兼容中转不支持这些能力）", {
        code: "provider_unsupported",
        type: "configuration_error",
      });
    }
    if (!geminiModelSupportsTask(params.imageModel)) {
      return fail(400, "分层能力需要 gemini-nano-banana-3 模型", {
        code: "model_unsupported",
        type: "invalid_request_error",
      });
    }
    if (geminiTask === "layer_decomposition" && images.length !== 1) {
      return fail(400, "图层分解需要且只需要 1 张输入图片", { code: "invalid_image_count", type: "invalid_request_error" });
    }
  }

  const runId = crypto.randomUUID();
  const generatePayload: GeneratePayload = {
    ...body,
    model: model || params.imageModel,
    prompt,
    images,
  };
  let requestBody: Record<string, unknown>;
  try {
    requestBody = imagesMode
      ? buildImagesRequest(generatePayload)
      : geminiMode
        ? buildGeminiRequest(generatePayload)
        : grokMode
          ? buildGrokRequest(generatePayload)
          : openrouterMode
            ? buildOpenRouterRequest(generatePayload)
            : buildGenerateRequest({ ...generatePayload, stream: true });
  } catch (err) {
    return fail(400, err instanceof Error ? err.message : "请求参数不合法");
  }

  createRun({
    id: runId,
    kind: "generate",
    // Images / Gemini / Grok 模式没有主模型，用图像模型填充历史记录的 model 字段
    model: imagesMode || geminiMode || grokMode || openrouterMode ? params.imageModel : model,
    imageModel: params.imageModel,
    prompt,
    request: {},
  });

  // 内联图片要落成 assets 行（有 run_id 外键），必须等 run 建好后再 sanitize
  let storedRequest: unknown;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch (err) {
    storedRequest = { model: imagesMode ? params.imageModel : model, prompt, note: "输入图片保存失败", error: String(err) };
  }
  // 记录供应商，历史记录/回放据此恢复；不会发往上游
  if (storedRequest && typeof storedRequest === "object" && !Array.isArray(storedRequest)) {
    storedRequest = {
      ...(storedRequest as Record<string, unknown>),
      _provider: provider.id,
      // Gemini / Grok 的模型可能不在请求体里（或需要特殊还原），历史/复现单独记一份
      ...(geminiMode || grokMode || openrouterMode ? { _model: params.imageModel } : {}),
    };
  }
  updateRunRequest(runId, storedRequest);

  // OpenRouter 模式：统一 Images API（POST /images），b64_json 或 24h 签名 URL；服务端落盘
  if (openrouterMode) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: unknown) => {
          try {
            controller.enqueue(sseEvent(payload));
          } catch {
            /* client gone */
          }
        };
        send({ type: "start", runId });
        try {
          const outcome = await runOpenRouterTask({
            runId,
            payload: generatePayload,
            provider,
            signal: req.signal,
          });
          completeRun(runId, { status: "ok", response: outcome.response, usage: null, requestId: null });
          send({
            type: "done",
            runId,
            provider: providerDescriptor(provider),
            openrouter: {
              model: params.imageModel,
              aspectRatio: outcome.aspectRatio,
              size: outcome.size,
              quality: outcome.quality,
              costUsd: outcome.costUsd,
            },
            text: "",
            asset: outcome.assets[0] ?? null,
            remoteUrl: outcome.urls[0] ?? null,
            revisedPrompt: null,
            size: `${outcome.aspectRatio} · ${outcome.size}`,
            quality: outcome.quality,
            usage: null,
            status: "completed",
          });
        } catch (err) {
          const aborted = (err as Error)?.name === "AbortError";
          const p = aborted
            ? { message: "客户端已取消", code: "client_aborted", type: "client_error", requestId: null, moderation: null, status: 499 }
            : errorPayload(err);
          completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
          if (!aborted) send({ type: "error", error: p });
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }

  // Grok（xAI）模式：同步 Images API，b64_json 返回；服务端落盘
  if (grokMode) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: unknown) => {
          try {
            controller.enqueue(sseEvent(payload));
          } catch {
            /* client gone */
          }
        };
        send({ type: "start", runId });
        try {
          const outcome = await runGrokTask({
            runId,
            payload: generatePayload,
            provider,
            signal: req.signal,
          });
          completeRun(runId, { status: "ok", response: outcome.response, usage: null, requestId: null });
          send({
            type: "done",
            runId,
            provider: providerDescriptor(provider),
            grok: {
              aspectRatio: outcome.aspectRatio,
              resolution: outcome.resolution,
              quality: outcome.quality,
              costUsd: outcome.costUsd,
            },
            text: "",
            asset: outcome.assets[0] ?? null,
            remoteUrl: outcome.urls[0] ?? null,
            revisedPrompt: null,
            size: `${outcome.aspectRatio} · ${outcome.resolution}`,
            quality: outcome.quality,
            usage: null,
            status: "completed",
          });
        } catch (err) {
          const aborted = (err as Error)?.name === "AbortError";
          const p = aborted
            ? { message: "客户端已取消", code: "client_aborted", type: "client_error", requestId: null, moderation: null, status: 499 }
            : errorPayload(err);
          completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
          if (!aborted) send({ type: "error", error: p });
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }

  // Gemini 模式：Google 官方同步返回内联 base64；兼容中转走 async 任务轮询
  if (geminiMode) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: unknown) => {
          try {
            controller.enqueue(sseEvent(payload));
          } catch {
            /* client gone */
          }
        };
        send({ type: "start", runId });
        // 分层 SVG / 图层分解实测 30–60s+，长静默会被反代掐断，定时推一条进度心跳
        const heartbeat = setInterval(() => {
          send({ type: "progress", taskId: "", status: "in_progress", progress: null, message: "模型生成中…" });
        }, 15_000);
        try {
          const outcome = await runGeminiTask({
            runId,
            payload: generatePayload,
            provider,
            onProgress: (progress) => send({ type: "progress", ...progress }),
            signal: req.signal,
            timeoutMs: ENV.imageApiTimeoutMs,
          });
          completeRun(runId, { status: "ok", response: outcome.response, usage: outcome.usage, requestId: null });
          send({
            type: "done",
            runId,
            provider: providerDescriptor(provider),
            gemini: {
              aspectRatio: outcome.aspectRatio,
              imageSize: outcome.imageSize,
              task: outcome.task,
              layers: outcome.layers,
            },
            text: outcome.text,
            asset: outcome.assets[0] ?? null,
            assets: outcome.assets,
            parts: outcome.parts,
            remoteUrl: outcome.urls[0] ?? null,
            revisedPrompt: null,
            size: `${outcome.aspectRatio} · ${outcome.imageSize}`,
            quality: null,
            usage: outcome.usage,
            status: "completed",
          });
        } catch (err) {
          const aborted = (err as Error)?.name === "AbortError";
          const p = aborted
            ? { message: "客户端已取消，任务仍在服务端继续（可到中转控制台查看结果）", code: "client_aborted", type: "client_error", requestId: null, moderation: null, status: 499 }
            : errorPayload(err);
          completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
          if (!aborted) send({ type: "error", error: p });
        } finally {
          clearInterval(heartbeat);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }

  // Images 兼容模式：提交异步任务 → 轮询 task_id → 下载结果落盘；进度通过 SSE 推给前端
  if (imagesMode) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: unknown) => {
          try {
            controller.enqueue(sseEvent(payload));
          } catch {
            /* client gone */
          }
        };
        send({ type: "start", runId });
        try {
          const outcome = await runImagesTask({
            runId,
            payload: generatePayload,
            provider,
            onProgress: (progress) => send({ type: "progress", ...progress }),
            signal: req.signal,
            timeoutMs: ENV.imageApiTimeoutMs,
          });
          completeRun(runId, { status: "ok", response: outcome.response, usage: null, requestId: null });
          send({
            type: "done",
            runId,
            text: "",
            asset: outcome.assets[0] ?? null,
            remoteUrl: outcome.urls[0] ?? null,
            revisedPrompt: null,
            size: outcome.size,
            quality: outcome.quality,
            usage: null,
            status: "completed",
            provider: providerDescriptor(provider),
          });
        } catch (err) {
          const aborted = (err as Error)?.name === "AbortError";
          const p = aborted
            ? { message: "客户端已取消，任务仍在服务端继续（可到中转控制台查看结果）", code: "client_aborted", type: "client_error", requestId: null, moderation: null, status: 499 }
            : errorPayload(err);
          completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
          if (!aborted) send({ type: "error", error: p });
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }

  let upstream: Response;
  try {
    upstream = await providerFetch(provider, "/responses", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(requestBody),
      timeoutMs: 300_000,
    });
  } catch (err) {
    const p = errorPayload(err);
    completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type }, requestId: p.requestId });
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined, requestId: p.requestId });
  }

  if (!upstream.ok) {
    const requestId = upstream.headers.get("x-request-id");
    const text = await upstream.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: { message: text.slice(0, 800) } };
    }
    const err = parseOpenAIError(upstream.status, data, requestId);
    completeRun(runId, {
      status: "error",
      error: { message: err.info.message, code: err.info.code, type: err.info.type, json: data },
      requestId,
    });
    return fail(upstream.status, err.info.message, {
      code: err.info.code ?? undefined,
      type: err.info.type ?? undefined,
      requestId,
      moderation: err.info.moderation ?? undefined,
    });
  }

  const contentType = upstream.headers.get("content-type") ?? "";
  // 万一上游回的是普通 JSON（没有流），也包装成 SSE，保持前端解析一致
  if (!upstream.body || !contentType.includes("text/event-stream")) {
    const json = (await upstream.json().catch(() => null)) as Record<string, unknown> | null;
    return streamJsonResult(runId, json, params.outputFormat);
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstream.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      const send = (payload: unknown) => {
        try {
          controller.enqueue(sseEvent(payload));
        } catch {
          /* client gone */
        }
      };

      send({ type: "start", runId });

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let idx = buffer.indexOf("\n\n");
          while (idx !== -1) {
            const chunk = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            idx = buffer.indexOf("\n\n");

            const dataLines = chunk
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (dataLines.length === 0) continue;
            const raw = dataLines.join("\n");
            if (!raw || raw === "[DONE]") continue;

            let evt: Record<string, unknown>;
            try {
              evt = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              continue;
            }

            const type = String(evt.type ?? "");
            if (type === "response.image_generation_call.partial_image") {
              send({
                type: "partial",
                index: Number(evt.partial_image_index ?? 0),
                b64: String(evt.partial_image_b64 ?? ""),
              });
            } else if (type === "response.completed") {
              const response = evt.response as Record<string, unknown>;
              finished = true;
              send(await persistAndBuildDone(runId, response, params.outputFormat));
            } else if (type === "response.failed" || type === "error") {
              const response = (evt.response ?? null) as Record<string, unknown> | null;
              const err = (response?.error ?? evt.error ?? {}) as Record<string, unknown>;
              const message = String(err.message ?? "图像生成失败");
              const code = (err.code as string | undefined) ?? null;
              const errType = (err.type as string | undefined) ?? null;
              const mod = err.moderation_details as { moderation_stage?: string; categories?: string[] } | undefined;
              completeRun(runId, {
                status: "error",
                error: {
                  message,
                  code,
                  type: errType,
                  json: { code, type: errType, message, moderation_details: mod ?? null },
                },
                requestId: null,
              });
              send({
                type: "error",
                error: {
                  message,
                  code,
                  type: errType,
                  moderation: mod ? { stage: mod.moderation_stage ?? null, categories: mod.categories ?? null } : null,
                  requestId: null,
                  status: 200,
                },
              });
              finished = true;
            }
          }
        }
        if (!finished) {
          const message = "上游流式响应提前结束，未收到完成事件";
          completeRun(runId, { status: "error", error: { message, code: "stream_incomplete", type: "upstream_error" } });
          send({ type: "error", error: { message, code: "stream_incomplete", type: "upstream_error", requestId: null, status: 502 } });
        }
      } catch (err) {
        const p = errorPayload(err);
        completeRun(runId, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
        send({ type: "error", error: p });
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });

  async function persistAndBuildDone(runIdInner: string, response: Record<string, unknown>, fmt: string) {
    const call = findImageCall(response);
    let asset: { id: string; url: string; mime: string } | null = null;
    const stored = JSON.parse(JSON.stringify(response)) as Record<string, unknown>;
    // 把供应商写进历史响应（不会发往上游）
    stored.provider = provider.id;
    stored.provider_label = provider.label;
    stored.provider_mode = provider.mode;

    if (call?.result) {
      const saved = saveBase64Image(runIdInner, "output", call.result, `image/${fmt === "jpg" ? "jpeg" : fmt}`);
      asset = { id: saved.id, url: `/api/assets/${saved.id}`, mime: saved.mime };
      const output = (stored.output ?? []) as Array<Record<string, unknown>>;
      for (const item of output) {
        if (item.type === "image_generation_call") item.result = `asset://${saved.id}`;
      }
    }

    // 图像 token 明细在 response.tool_usage.image_gen 里（文档示例写的是 usage.image_gen），两处都兼容
    const mainUsage = (response.usage ?? null) as UsageLike | null;
    const toolUsage = (response.tool_usage ?? null) as { image_gen?: UsageLike } | null;
    const imageUsage = toolUsage?.image_gen ?? (mainUsage?.image_gen ?? null);
    const usage: UsageLike | null = mainUsage
      ? { ...mainUsage, image_gen: imageUsage }
      : imageUsage
        ? { image_gen: imageUsage }
        : null;

    completeRun(runIdInner, {
      status: "ok",
      response: stored,
      usage,
      requestId: null,
    });

    return {
      type: "done",
      runId: runIdInner,
      provider: providerDescriptor(provider),
      text: outputText(response),
      asset,
      revisedPrompt: call?.revised_prompt ?? null,
      size: call?.size ?? null,
      quality: call?.quality ?? null,
      usage,
      status: call?.status ?? "completed",
    };
  }

  /** 上游非流式时，把结果包成与流式一致的 SSE（start → done/error） */
  function streamJsonResult(runIdInner: string, json: Record<string, unknown> | null, fmt: string): Response {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: unknown) => {
          try {
            controller.enqueue(sseEvent(payload));
          } catch {
            /* client gone */
          }
        };
        send({ type: "start", runId: runIdInner });
        try {
          const upstreamError = (json?.error ?? null) as Record<string, unknown> | null;
          if (upstreamError) {
            const message = String(upstreamError.message ?? "图像生成失败");
            const code = (upstreamError.code as string | undefined) ?? null;
            const errType = (upstreamError.type as string | undefined) ?? null;
            completeRun(runIdInner, { status: "error", error: { message, code, type: errType, json: json ?? undefined } });
            send({ type: "error", error: { message, code, type: errType, requestId: null, status: 502 } });
            return;
          }
          send(await persistAndBuildDone(runIdInner, json ?? {}, fmt));
        } catch (err) {
          const p = errorPayload(err);
          completeRun(runIdInner, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
          send({ type: "error", error: p });
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }
}
