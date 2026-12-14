import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { countRuns, listAssets, listRuns, type RunKind, type RunSource, type RunStatus } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();

  const sp = req.nextUrl.searchParams;
  const kindParam = sp.get("kind");
  const kind: RunKind | undefined = kindParam === "generate" || kindParam === "analyze" ? kindParam : undefined;
  const sourceParam = sp.get("source");
  const source: RunSource | undefined = sourceParam === "web" || sourceParam === "mcp" ? sourceParam : undefined;
  const statusParam = sp.get("status");
  const status: RunStatus | undefined = statusParam === "ok" || statusParam === "error" ? statusParam : undefined;
  const q = sp.get("q")?.trim() || undefined;
  const limit = Math.min(Number(sp.get("limit") ?? 30) || 30, 100);
  const offset = Math.max(Number(sp.get("offset") ?? 0) || 0, 0);

  try {
    const rows = listRuns({ kind, source, status, query: q, limit, offset });
    const total = countRuns({ kind, source, status, query: q });
    const runs = rows.map((row) => {
      const assets = listAssets(row.id);
      return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        source: row.source,
        model: row.model,
        imageModel: row.image_model,
        prompt: row.prompt,
        createdAt: row.created_at,
        finishedAt: row.finished_at,
        estTokens: row.est_tokens,
        estCostUsd: row.est_cost_usd,
        errorCode: row.error_code,
        thumb: assets.find((a) => a.role === "output")?.id ?? assets[0]?.id ?? null,
        assetCount: assets.length,
      };
    });
    return ok({ runs, total, limit, offset, filters: { kind: kind ?? null, source: source ?? null, status: status ?? null, q: q ?? null } });
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : "读取历史失败");
  }
}
