import type { NextRequest } from "next/server";
import { fail, unauthorized } from "@/lib/api";
import { errorPayload } from "@/lib/openai";
import { selectProvider } from "@/lib/providers";
import { currentUser } from "@/lib/auth";
import { authenticateRequest, tokenProviderIds } from "@/lib/tokens";
import { STICKER_STYLES } from "@/lib/sticker-presets";
import { KEY_COLORS, generateMemeStickerPack, type MemeStickerEvent, type MemeStickerOptions } from "@/lib/skills/meme-sticker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

const enc = new TextEncoder();

function sse(payload: unknown): Uint8Array {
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

  const providerId = asString(body.provider);
  // MemeSticker 技能依赖 Responses（贴纸表 + 切图），指定了供应商就用它
  try {
    await selectProvider({ id: providerId ?? null, requireMode: "responses", allowedIds: allowedProviderIds });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }

  const character = asString(body.character);
  if (!character) return fail(400, "请先描述角色（例如：一只橘色小猫，圆脸、短腿）");
  if (character.length > 500) return fail(400, "角色描述过长（上限 500 字）");

  const customStyle = asString(body.customStyle)?.slice(0, 160);
  const styleId = asString(body.styleId) ?? "flat";
  const style = STICKER_STYLES.find((s) => s.id === styleId);
  if (!customStyle && !style) return fail(400, `未知风格：${styleId}`);

  const reactionsRaw = Array.isArray(body.reactions) ? body.reactions : [];
  const reactions = reactionsRaw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      label: typeof item.label === "string" ? item.label.trim().slice(0, 20) : "",
      hint: typeof item.hint === "string" ? item.hint.trim().slice(0, 120) : "",
    }))
    .filter((r) => r.label.length > 0)
    .slice(0, 12);

  const keyColorId = asString(body.keyColor) ?? "magenta";
  if (!KEY_COLORS.some((k) => k.id === keyColorId)) return fail(400, `未知背景色：${keyColorId}`);

  const qualityRaw = String(body.quality ?? "high");
  const quality = qualityRaw === "low" || qualityRaw === "medium" ? qualityRaw : "high";
  const language = body.language === "en" ? "en" : "zh";
  const referenceRaw = asString(body.referenceDataUrl);
  if (referenceRaw && !referenceRaw.startsWith("data:image/")) {
    return fail(400, "参考图需要是 data:image/... 的 data URL");
  }

  const opts: MemeStickerOptions = {
    character,
    stylePrompt: customStyle ?? style!.prompt,
    reactions: reactions.length > 0 ? reactions : null,
    customCaptions: reactions.length > 0,
    theme: asString(body.theme) ?? "",
    keyColorId,
    quality,
    model: asString(body.model) ?? "gpt-6.2-astra",
    imageModel: asString(body.imageModel) ?? "gpt-image-2.6-sunburst",
    size: asString(body.size) ?? "1536x1024",
    referenceDataUrl: referenceRaw ?? null,
    language,
    providerId: providerId ?? null,
    allowedProviderIds,
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: MemeStickerEvent | Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(sse(event));
        } catch {
          closed = true;
        }
      };
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(": keep-alive\n\n"));
        } catch {
          closed = true;
        }
      }, 15_000);

      try {
        await generateMemeStickerPack(opts, (event) => send(event));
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
