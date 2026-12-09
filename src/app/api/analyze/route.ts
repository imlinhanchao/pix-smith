import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { completeRun, createRun, updateRunRequest } from "@/lib/db";
import { errorPayload, openaiJson, providerJson } from "@/lib/openai";
import { selectProvider, type ImageProvider } from "@/lib/providers";
import { buildAnalyzeRequest, type AnalyzePayload } from "@/lib/requests";
import { outputRefusals, outputText } from "@/lib/response";
import { sanitizeForStorage } from "@/lib/storage";
import { estimateVision } from "@/lib/vision-tokens";
import type { UsageLike } from "@/lib/pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();

  let body: AnalyzePayload;
  try {
    body = (await req.json()) as AnalyzePayload;
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }

  const model = String(body?.model ?? "").trim();
  const prompt = String(body?.prompt ?? "").trim();
  const detail = body?.detail ?? "auto";
  const images = Array.isArray(body?.images) ? body.images : [];

  if (!model) return fail(400, "缺少模型");
  if (!prompt) return fail(400, "请填写要问的问题");
  if (images.length === 0) return fail(400, "请至少提供一张图片");
  if (images.length > 4) return fail(400, "一次最多分析 4 张图片");

  // 视觉分析走 OpenAI Responses 协议；指定供应商时只允许 responses 模式
  let provider: ImageProvider | null = null;
  if (body.provider) {
    try {
      provider = await selectProvider({ id: body.provider, requireMode: "responses" });
    } catch (err) {
      const p = errorPayload(err);
      return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
    }
  }

  const runId = crypto.randomUUID();
  const requestBody = buildAnalyzeRequest({ model, prompt, detail, images });

  createRun({ id: runId, kind: "analyze", model, imageModel: null, prompt, request: {} });

  // 内联图片要落成 assets 行（有 run_id 外键），必须等 run 建好后再 sanitize
  let storedRequest: unknown;
  try {
    storedRequest = sanitizeForStorage(runId, requestBody, "input");
  } catch (err) {
    storedRequest = { model, prompt, note: "输入图片保存失败", error: String(err) };
  }
  if (provider && storedRequest && typeof storedRequest === "object" && !Array.isArray(storedRequest)) {
    storedRequest = { ...(storedRequest as Record<string, unknown>), _provider: provider.id };
  }
  updateRunRequest(runId, storedRequest);

  // 客户端有原始尺寸时，用文档规则预估视觉输入 token
  let estTokens: number | null = null;
  let estimatedCount = 0;
  for (const img of images) {
    if (!img || typeof img !== "object") continue;
    const w = Number((img as { width?: number }).width ?? NaN);
    const h = Number((img as { height?: number }).height ?? NaN);
    if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
    const est = estimateVision(model, w, h, detail);
    if (est.ok && est.tokens != null) {
      estTokens = (estTokens ?? 0) + est.tokens;
      estimatedCount += 1;
    }
  }

  try {
    const { data, requestId } = provider
      ? await providerJson<Record<string, unknown>>(provider, "/responses", requestBody, { timeoutMs: 240_000 })
      : await openaiJson<Record<string, unknown>>("/responses", requestBody, { timeoutMs: 240_000 });

    const text = outputText(data);
    const refusals = outputRefusals(data);
    const usage = (data.usage ?? null) as UsageLike | null;

    let storedResponse: unknown = data;
    try {
      storedResponse = sanitizeForStorage(runId, data, "output");
    } catch {
      storedResponse = { note: "响应中的图片未能保存" };
    }

    completeRun(runId, {
      status: "ok",
      response: storedResponse,
      usage,
      estTokens,
      requestId,
    });

    return ok({
      runId,
      text,
      refusals,
      usage,
      requestId,
      estTokens,
      estimatedImages: estimatedCount,
      model,
    });
  } catch (err) {
    const p = errorPayload(err);
    completeRun(runId, {
      status: "error",
      error: { message: p.message, code: p.code, type: p.type, json: { message: p.message, code: p.code, type: p.type } },
      requestId: p.requestId,
    });
    return fail(p.status, p.message, {
      code: p.code ?? undefined,
      type: p.type ?? undefined,
      requestId: p.requestId,
      moderation: p.moderation ?? undefined,
    });
  }
}
