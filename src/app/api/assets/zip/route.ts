import type { NextRequest } from "next/server";
import { fail, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { authenticateRequest } from "@/lib/tokens";
import { zipAssets, type AssetRefInput } from "@/lib/asset-zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await currentUser())) {
    const auth = authenticateRequest(req);
    if (!auth.ok) return unauthorized();
  }

  let body: { files?: unknown; filename?: unknown };
  try {
    body = (await req.json()) as { files?: unknown; filename?: unknown };
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }

  const files = Array.isArray(body.files) ? (body.files as AssetRefInput[]) : [];
  const result = zipAssets(files, typeof body.filename === "string" ? body.filename : "assets");
  if (!result.ok) return fail(400, result.message);

  return new Response(new Uint8Array(result.buffer), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(result.buffer.length),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      "cache-control": "no-store",
    },
  });
}
