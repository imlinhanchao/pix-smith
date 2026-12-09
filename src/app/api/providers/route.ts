import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { errorPayload } from "@/lib/openai";
import { createProvider, describeProviderById, describeProvidersAdmin, providerOrder } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/providers —— 供应商管理列表（含掩码 key、在线状态、顺序）
 * POST /api/providers —— 新建供应商（API Key 写入 SQLite，接口不回传明文）
 */
export async function GET(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();
  const force = new URL(req.url).searchParams.get("force") === "1";
  try {
    const data = await describeProvidersAdmin({ force });
    return ok(data);
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
}

export async function POST(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }
  try {
    const record = createProvider(body);
    const provider = await describeProviderById(record.id);
    return ok({ provider, order: providerOrder() }, { status: 201 });
  } catch (err) {
    const p = errorPayload(err);
    return fail(p.status, p.message, { code: p.code ?? undefined, type: p.type ?? undefined });
  }
}
