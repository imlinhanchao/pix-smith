import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { fail, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { completeRun, createRun } from "@/lib/db";
import { errorPayload, openaiFetch, parseOpenAIError } from "@/lib/openai";
import { buildGenerateRequest, type GeneratePayload } from "@/lib/requests";
import { saveBase64Image, sanitizeForStorage } from "@/lib/storage";
import { findImageCall, outputText } from "@/lib/response";
import type { UsageLike } from "@/lib/pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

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

  if (!model) return fail(400, "缺少主模型（mainline model）");
  if (!prompt) return fail(400, "请填写提示词");
  if (prompt.length > 32_000) return fail(400, "提示词过长（上限 32,000 字符）");
  if (!params?.imageModel) return fail(400, "缺少图像生成模型");
  if (images.length > 16) return fail(400, "参考图最多 16 张");

  const runId = crypto.randomUUID();
  const requestBody = buildGenerateRequest({ ...body, model, prompt, images, stream: true });

  let storedRequest: unknown;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch (err) {
    storedRequest = { model, prompt, note: "输入图片保存失败", error: String(err) };
  }

  createRun({
    id: runId,
    kind: "generate",
    model,
    imageModel: params.imageModel,
    prompt,
    request: storedRequest,
  });

  let upstream: Response;
  try {
    upstream = await openaiFetch("/responses", {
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
  // 万一上游回的是普通 JSON（没有流），直接透传处理
  if (!upstream.body || !contentType.includes("text/event-stream")) {
    const json = (await upstream.json().catch(() => null)) as Record<string, unknown> | null;
    return finishNonStream(runId, json, requestBody, params.outputFormat);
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
      text: outputText(response),
      asset,
      revisedPrompt: call?.revised_prompt ?? null,
      size: call?.size ?? null,
      quality: call?.quality ?? null,
      usage,
      status: call?.status ?? "completed",
    };
  }

  async function finishNonStream(runIdInner: string, json: Record<string, unknown> | null, _req: unknown, fmt: string) {
    try {
      const done = await persistAndBuildDone(runIdInner, json ?? {}, fmt);
      return Response.json(done);
    } catch (err) {
      const p = errorPayload(err);
      completeRun(runIdInner, { status: "error", error: { message: p.message, code: p.code, type: p.type } });
      return fail(p.status, p.message, { code: p.code ?? undefined });
    }
  }
}
