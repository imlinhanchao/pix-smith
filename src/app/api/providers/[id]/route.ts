import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { errorPayload } from "@/lib/openai";
import { deleteProvider, describeProviderById, providerOrder, updateProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/providers/:id —— 修改供应商；apiKey 留空表示不修改 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }
  try {
    const record = updateProvider(id, body);
    if (!record) return fail(404, "供应商不存在", { code: "not_found" });
    const provider = await describeProviderById(record.id);
    return ok({ provider, order: providerOrder() });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
}

/** DELETE /api/providers/:id */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  const removed = deleteProvider(id);
  if (!removed) return fail(404, "供应商不存在", { code: "not_found" });
  return ok({ ok: true, id, order: providerOrder() });
}
