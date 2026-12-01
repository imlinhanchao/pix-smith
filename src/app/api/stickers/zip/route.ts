import fs from "node:fs";
import type { NextRequest } from "next/server";
import { fail, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { authenticateRequest } from "@/lib/tokens";
import { absPath } from "@/lib/env";
import { getAsset } from "@/lib/db";
import { buildZip, type ZipEntry } from "@/lib/zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface FileRequest {
  assetId?: unknown;
  name?: unknown;
}

function safeName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned || fallback;
}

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

  const files = Array.isArray(body.files) ? (body.files as FileRequest[]) : [];
  if (files.length === 0) return fail(400, "没有要打包的图片");
  if (files.length > 64) return fail(400, "一次最多打包 64 张");

  const entries: ZipEntry[] = [];
  for (const [i, item] of files.entries()) {
    const assetId = typeof item.assetId === "string" ? item.assetId : "";
    if (!assetId) return fail(400, `第 ${i + 1} 项缺少 assetId`);
    const asset = getAsset(assetId);
    if (!asset) return fail(404, `找不到资源 ${assetId}`);
    let data: Buffer;
    try {
      data = fs.readFileSync(absPath(asset.file_path));
    } catch {
      return fail(404, `资源文件已丢失 ${assetId}`);
    }
    const ext = asset.mime === "image/gif" ? "gif" : asset.mime === "image/webp" ? "webp" : asset.mime === "image/jpeg" ? "jpg" : "png";
    const given = typeof item.name === "string" ? item.name : "";
    const base = safeName(given, `sticker-${i + 1}`);
    entries.push({ name: base.endsWith(`.${ext}`) ? base : `${base}.${ext}`, data });
  }

  const zip = buildZip(entries);
  const rawName = typeof body.filename === "string" ? body.filename : "stickers";
  const filename = `${safeName(rawName, "stickers")}.zip`;

  return new Response(new Uint8Array(zip), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(zip.length),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "cache-control": "no-store",
    },
  });
}
