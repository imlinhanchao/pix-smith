import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { errorPayload } from "@/lib/openai";
import { reorderProviders } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PUT /api/providers/order —— 保存供应商排序，body: { order: string[] }（数组下标即 sort_order） */
export async function PUT(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();
  let body: { order?: unknown };
  try {
    body = (await req.json()) as { order?: unknown };
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }
  try {
    return ok({ order: reorderProviders(body?.order) });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
}
