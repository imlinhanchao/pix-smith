import type { NextRequest } from "next/server";
import { fail, unauthorized } from "@/lib/api";
import { errorPayload } from "@/lib/openai";
import { selectTransparentProvider } from "@/lib/providers";
import { currentUser } from "@/lib/auth";
import { authenticateRequest, tokenProviderIds } from "@/lib/tokens";
import {
  STICKER_EXPRESSIONS,
  STICKER_STYLES,
  generateStickerPack,
  type StickerPackEvent,
  type StickerPackOptions,
} from "@/lib/stickers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

const enc = new TextEncoder();

function sseEvent(payload: unknown): Uint8Array {
  return enc.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export async function POST(req: NextRequest) {
  let allowedProviderIds: string[] | null = null;
  if (!(await currentUser())) {
    const auth = authenticateRequest(req);
    if (!auth.ok) return unauthorized();
    allowedProviderIds = tokenProviderIds(auth.token);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }

  const character = asString(body.character);
  if (!character) return fail(400, "请先描述角色（例如：一只橘色小猫，圆脸，短腿）");
  if (character.length > 500) return fail(400, "角色描述过长（上限 500 字）");

  const customStyle = asString(body.customStyle)?.slice(0, 160);
  const styleId = customStyle ? "custom" : asString(body.styleId) ?? STICKER_STYLES[0].id;
  if (!customStyle && !STICKER_STYLES.some((s) => s.id === styleId)) return fail(400, `未知风格：${styleId}`);

  const mode = body.mode === "animated" ? "animated" : "static";
  const providerId = asString(body.provider);

  // 表情包需要透明背景（responses / Gemini）；指定了供应商就用它，否则自动选在线透明供应商
  let stickerProvider;
  try {
    stickerProvider = await selectTransparentProvider({
      id: providerId ?? null,
      noGemini: mode === "animated",
      allowedIds: allowedProviderIds,
    });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
  const presetExpressions = Array.isArray(body.expressions) ? body.expressions.filter((e): e is string => typeof e === "string" && e.trim().length > 0) : [];
  const unknown = presetExpressions.filter((e) => !STICKER_EXPRESSIONS.some((p) => p.id === e || p.label === e));
  if (unknown.length > 0) return fail(400, `未知表情：${unknown.join("、")}`);

  const customExpressionsRaw = Array.isArray(body.customExpressions) ? body.customExpressions : [];
  const customExpressions = customExpressionsRaw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      label: typeof item.label === "string" ? item.label.trim().slice(0, 20) : "",
      prompt: typeof item.prompt === "string" ? item.prompt.trim().slice(0, 200) : "",
    }))
    .filter((item) => item.label.length > 0);

  const totalExpressions = presetExpressions.length + customExpressions.length;
  if (totalExpressions === 0) return fail(400, "至少选择一个表情，或用批量自定义添加标签");
  if (totalExpressions > 12) return fail(400, "一次最多 12 个表情");

  const requestedSize = mode === "animated" ? "512x512" : asString(body.size) ?? "1024x1024";
  if (mode === "static") {
    const m = /^(\d{2,4})x(\d{2,4})$/.exec(requestedSize);
    if (!m) return fail(400, "静态贴纸尺寸格式应为 宽x高");
    const pixels = Number(m[1]) * Number(m[2]);
    if (pixels < 655_360) return fail(400, `尺寸 ${requestedSize} 太小：API 要求总像素不少于 655,360（正方形至少约 832×832）`);
  }

  const referenceRaw = asString(body.referenceDataUrl);
  if (referenceRaw && !referenceRaw.startsWith("data:image/")) {
    return fail(400, "参考图需要是 data:image/... 的 data URL");
  }
  if (referenceRaw && referenceRaw.length > 12 * 1024 * 1024) {
    return fail(413, "参考图太大了（解码后上限约 8MB）");
  }

  const frameCountRaw = Number(body.frameCount ?? 4);
  const frameCount = Number.isFinite(frameCountRaw) ? Math.min(Math.max(Math.round(frameCountRaw), 2), 16) : 4;
  const frameDurationRaw = Number(body.frameDurationMs ?? 200);
  const frameDurationMs = Number.isFinite(frameDurationRaw) ? Math.min(Math.max(Math.round(frameDurationRaw / 10) * 10, 20), 2000) : 200;
  const qualityRaw = String(body.quality ?? "medium");
  const quality = qualityRaw === "low" || qualityRaw === "high" ? qualityRaw : "medium";

  const opts: StickerPackOptions = {
    character,
    styleId: customStyle ? "custom" : styleId,
    expressions: [
      ...presetExpressions,
      ...customExpressions.map((item) => ({ label: item.label, prompt: item.prompt })),
    ],
    literalCaption: customExpressions.length > 0,
    customStylePrompt: customStyle ?? null,
    mode,
    frameCount,
    frameDurationMs,
    quality,
    model: asString(body.model) ?? "gpt-6.2-astra",
    imageModel:
      asString(body.imageModel) ??
      (stickerProvider.mode === "gemini" ? "gemini-nano-banana-3" : "gpt-image-2.6-sunburst"),
    size: requestedSize,
    referenceDataUrl: referenceRaw ?? null,
    providerId: providerId ?? null,
    allowedProviderIds,
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: StickerPackEvent | Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(sseEvent(event));
        } catch {
          closed = true;
        }
      };
      // 心跳，避免反代/浏览器把长任务连接判死
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(": keep-alive\n\n"));
        } catch {
          closed = true;
        }
      }, 15_000);

      try {
        await generateStickerPack(opts, (event) => send(event));
      } catch (err) {
        send({ type: "error", message: err instanceof Error ? err.message : "生成过程中出错" });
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
