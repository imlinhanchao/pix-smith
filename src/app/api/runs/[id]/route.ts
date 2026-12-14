import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { deleteRun, getRun, listAssets } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  const run = getRun(id);
  if (!run) return fail(404, "记录不存在", { code: "not_found" });
  const assets = listAssets(run.id).map((a) => ({
    id: a.id,
    role: a.role,
    mime: a.mime,
    bytes: a.bytes,
    url: `/api/assets/${a.id}`,
  }));
  return ok({
    run: {
      id: run.id,
      kind: run.kind,
      status: run.status,
      source: run.source,
      model: run.model,
      imageModel: run.image_model,
      prompt: run.prompt,
      createdAt: run.created_at,
      finishedAt: run.finished_at,
      estTokens: run.est_tokens,
      estCostUsd: run.est_cost_usd,
      errorCode: run.error_code,
      errorType: run.error_type,
      requestId: run.request_id,
    },
    request: parseJson(run.request_json),
    response: parseJson(run.response_json),
    usage: parseJson(run.usage_json),
    error: parseJson(run.error_json),
    assets,
  });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  const removed = deleteRun(id);
  if (!removed) return fail(404, "记录不存在", { code: "not_found" });
  return ok({ ok: true, id });
}
