import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { errorPayload } from "@/lib/openai";
import { testProviderById } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/providers/:id/test —— 用已存的 key 重新探测在线状态（绕过 60s 缓存） */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  try {
    const probe = await testProviderById(id);
    if (!probe) return fail(404, "供应商不存在", { code: "not_found" });
    return ok({ online: probe.online, latencyMs: probe.latencyMs, detail: probe.detail, checkedAt: probe.checkedAt });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
}
