import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { errorPayload, parseOpenAIError, providerFetch } from "@/lib/openai";
import { selectProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 代理上传到 Files API（purpose=vision），返回 file_id 给视觉分析/参考图复用。
 * 浏览器不能直接调 OpenAI，所以走这里。
 * 上传到「OpenAI（responses）」供应商：表单可带 provider，不传则自动选第一个在线的 responses 供应商。
 */
export async function POST(req: NextRequest) {
  if (!(await currentUser())) return fail(401, "未登录或会话已过期", { code: "unauthorized" });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail(400, "需要 multipart/form-data 上传");
  }

  const file = form.get("file");
  if (!(file instanceof File)) return fail(400, "缺少 file 字段");
  if (file.size === 0) return fail(400, "文件为空");
  if (file.size > 50 * 1024 * 1024) return fail(413, "文件超过 50MB 限制");

  let provider;
  try {
    provider = await selectProvider({
      id: String(form.get("provider") ?? "").trim() || null,
      requireMode: "responses",
    });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }

  const upstream = new FormData();
  upstream.append("file", file, file.name || "image.png");
  upstream.append("purpose", "vision");
  upstream.append("expires_after[anchor]", "created_at");
  upstream.append("expires_after[seconds]", "2592000");

  try {
    const res = await providerFetch(provider, "/files", {
      method: "POST",
      body: upstream,
      timeoutMs: 120_000,
    });
    const requestId = res.headers.get("x-request-id");
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = parseOpenAIError(res.status, data, requestId);
      return fail(res.status, err.info.message, {
        code: err.info.code,
        type: err.info.type,
        requestId: err.info.requestId,
      });
    }
    const fileInfo = data as { id?: string; filename?: string; bytes?: number; status?: string };
    return ok({
      id: fileInfo.id ?? null,
      filename: fileInfo.filename ?? file.name,
      bytes: fileInfo.bytes ?? file.size,
      status: fileInfo.status ?? "unknown",
      requestId,
    });
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : "上传失败", { code: "upload_failed" });
  }
}
