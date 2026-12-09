import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { listAllProviders } from "@/lib/providers";
import { revokeToken, toPublicToken, updateToken } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  const revoked = revokeToken(id);
  if (!revoked) return fail(404, "令牌不存在或已吊销", { code: "not_found" });
  return ok({ ok: true, id });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;

  let body: { providers?: unknown; name?: unknown } = {};
  try {
    body = (await req.json()) as { providers?: unknown; name?: unknown };
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }

  const patch: { providers?: string[] | null; name?: string } = {};
  if (body.providers !== undefined) {
    if (body.providers !== null && !Array.isArray(body.providers)) {
      return fail(400, "providers 必须是字符串数组或 null", { code: "invalid_providers" });
    }
    if (body.providers === null) {
      patch.providers = null;
    } else {
      const known = new Set(listAllProviders().map((p) => p.id));
      const ids = (body.providers as unknown[])
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim());
      const unknown = ids.filter((pid) => !known.has(pid));
      if (unknown.length > 0) {
        return fail(400, `未知供应商：${unknown.join("、")}（可用：${[...known].join(" / ") || "无"}）`, {
          code: "unknown_provider",
        });
      }
      patch.providers = [...new Set(ids)];
    }
  }
  if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim().slice(0, 60);

  const updated = updateToken(id, patch);
  if (!updated) return fail(404, "令牌不存在或已吊销", { code: "not_found" });
  return ok({ token: toPublicToken(updated) });
}
