import type { NextRequest } from "next/server";
import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { createApiToken, listPublicTokens } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await currentUser())) return unauthorized();
  return ok({ tokens: listPublicTokens() });
}

export async function POST(req: NextRequest) {
  if (!(await currentUser())) return unauthorized();

  let body: { name?: unknown } = {};
  try {
    body = (await req.json()) as { name?: unknown };
  } catch {
    body = {};
  }
  const name = typeof body.name === "string" ? body.name : "";

  const { token, record } = createApiToken(name);
  return ok(
    {
      token,
      // 明文只在这里返回一次，之后只能看到前缀
      tokenRecord: {
        id: record.id,
        name: record.name,
        prefix: record.prefix,
        createdAt: record.created_at,
      },
      endpoint: "/api/mcp",
    },
    { status: 201 },
  );
}
