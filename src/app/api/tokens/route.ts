import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { listAllProviders } from "@/lib/providers";
import { createApiToken, listPublicTokens } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await currentUser())) return unauthorized();
  return ok({ tokens: listPublicTokens() });
}

export async function POST(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();

  let body: { name?: unknown; providers?: unknown } = {};
  try {
    body = (await req.json()) as { name?: unknown; providers?: unknown };
  } catch {
    body = {};
  }
  const name = typeof body.name === "string" ? body.name : "";

  // providers：省略或 null = 全部供应商；数组 = 白名单（[] 表示不允许任何供应商）
  let providers: string[] | null = null;
  if (body.providers !== undefined && body.providers !== null) {
    if (!Array.isArray(body.providers)) return fail(400, "providers 必须是字符串数组或 null", { code: "invalid_providers" });
    const known = new Set(listAllProviders().map((p) => p.id));
    const ids = body.providers.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return fail(400, `未知供应商：${unknown.join("、")}（可用：${[...known].join(" / ") || "无"}）`, {
        code: "unknown_provider",
      });
    }
    providers = [...new Set(ids)];
  }

  const { token, record } = createApiToken(name, providers);
  return ok(
    {
      token,
      // 明文只在这里返回一次，之后只能看到前缀
      tokenRecord: {
        id: record.id,
        name: record.name,
        prefix: record.prefix,
        createdAt: record.created_at,
        providers: providers,
      },
      endpoint: "/api/mcp",
    },
    { status: 201 },
  );
}
