import { fail, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { authenticateRequest } from "@/lib/tokens";
import { listAssets, listRunsByPackId } from "@/lib/db";
import { zipAssets, type AssetRefInput } from "@/lib/asset-zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 把一个表情包（同一 packId 的全部记录）里的图片打成 ZIP */
export async function GET(req: Request, ctx: { params: Promise<{ packId: string }> }) {
  if (!(await currentUser())) {
    const auth = authenticateRequest(req);
    if (!auth.ok) return unauthorized();
  }

  const { packId } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(packId)) return fail(400, "packId 不合法");

  const runs = listRunsByPackId(packId);
  if (runs.length === 0) return fail(404, "找不到这个表情包", { code: "not_found" });

  const files: AssetRefInput[] = [];
  for (const run of runs) {
    for (const asset of listAssets(run.id)) {
      if (!asset.mime.startsWith("image/")) continue;
      files.push({ assetId: asset.id, name: `${asset.role === "output" ? "sticker" : "input"}-${asset.id.slice(-6)}` });
    }
  }

  const result = zipAssets(files, `sticker-pack-${packId}`);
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
