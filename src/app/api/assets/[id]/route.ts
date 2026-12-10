import fs from "node:fs";
import { fail, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getAsset } from "@/lib/db";
import { authenticateRequest } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  // 浏览器会话或 MCP 令牌都可以取图，方便 agent 直接用 /api/assets/<id>
  if (!(await currentUser())) {
    const auth = authenticateRequest(req);
    if (!auth.ok) return unauthorized();
  }
  const { id } = await ctx.params;
  const asset = getAsset(id);
  if (!asset) return fail(404, "图片不存在", { code: "not_found" });

  try {
    const buf = fs.readFileSync(asset.file_path.startsWith("/") ? asset.file_path : `${process.cwd()}/${asset.file_path}`);
    // SVG 是模型生成的不可信内容：同源直接打开可能执行脚本，必须加 CSP 沙箱 + nosniff。
    // 页面里只允许用 <img> 引用（<img> 不执行脚本）。
    const isSvg = asset.mime === "image/svg+xml";
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": asset.mime,
        "content-length": String(buf.length),
        "x-content-type-options": "nosniff",
        ...(isSvg
          ? {
              "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src https:",
              "content-disposition": `inline; filename="${asset.id}.svg"`,
            }
          : {}),
        // 资源 id 不可变，可长缓存
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  } catch {
    return fail(404, "图片文件已丢失", { code: "file_missing" });
  }
}
