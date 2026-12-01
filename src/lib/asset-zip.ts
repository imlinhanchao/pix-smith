import fs from "node:fs";
import { absPath } from "./env";
import { getAsset } from "./db";
import { buildZip, type ZipEntry } from "./zip";

export interface AssetRefInput {
  assetId?: unknown;
  name?: unknown;
}

function safeName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned || fallback;
}

export function extensionOf(mime: string): string {
  if (mime === "image/gif") return "gif";
  if (mime === "image/webp") return "webp";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/svg+xml") return "svg";
  return "png";
}

/** 把一批 asset 打成 ZIP；返回 Buffer 或错误信息 */
export function zipAssets(
  files: AssetRefInput[],
  filename = "assets",
): { ok: true; buffer: Buffer; filename: string } | { ok: false; message: string } {
  if (files.length === 0) return { ok: false, message: "没有要打包的图片" };
  if (files.length > 64) return { ok: false, message: "一次最多打包 64 张" };

  const entries: ZipEntry[] = [];
  for (const [i, item] of files.entries()) {
    const assetId = typeof item.assetId === "string" ? item.assetId : "";
    if (!assetId) return { ok: false, message: `第 ${i + 1} 项缺少 assetId` };
    const asset = getAsset(assetId);
    if (!asset) return { ok: false, message: `找不到资源 ${assetId}` };
    let data: Buffer;
    try {
      data = fs.readFileSync(absPath(asset.file_path));
    } catch {
      return { ok: false, message: `资源文件已丢失 ${assetId}` };
    }
    const ext = extensionOf(asset.mime);
    const given = typeof item.name === "string" ? item.name : "";
    const base = safeName(given, `asset-${String(i + 1).padStart(2, "0")}`);
    entries.push({ name: base.endsWith(`.${ext}`) ? base : `${base}.${ext}`, data });
  }

  const zip = buildZip(entries);
  return { ok: true, buffer: zip, filename: `${safeName(filename, "assets")}.zip` };
}
