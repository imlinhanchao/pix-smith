import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ENV, absPath } from "./env";
import { listAssets, saveAssetRecord, type AssetRecord } from "./db";

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

export function sniffMime(buf: Buffer): string {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP")
    return "image/webp";
  if (buf.length > 6 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  const head = buf.toString("utf8", 0, Math.min(buf.length, 200)).trimStart();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) return "image/svg+xml";
  return "image/png";
}

export function saveImageBuffer(
  runId: string,
  role: AssetRecord["role"],
  buffer: Buffer,
  mimeHint?: string,
): AssetRecord {
  const mime = mimeHint && MIME_EXT[mimeHint] ? mimeHint : sniffMime(buffer);
  const ext = MIME_EXT[mime] ?? "png";
  const id = `as_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
  const rel = path.join(ENV.imageDir, `${runId}-${id}.${ext}`);
  const abs = absPath(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buffer);
  return saveAssetRecord({
    id,
    run_id: runId,
    role,
    mime,
    file_path: rel,
    bytes: buffer.length,
    width: null,
    height: null,
    created_at: new Date().toISOString(),
  });
}

export function saveBase64Image(
  runId: string,
  role: AssetRecord["role"],
  base64: string,
  mimeHint?: string,
): AssetRecord {
  const clean = base64.replace(/^data:[^;]+;base64,/, "");
  return saveImageBuffer(runId, role, Buffer.from(clean, "base64"), mimeHint);
}

const DATA_URL_RE = /^data:image\/([a-zA-Z0-9.+-]+);base64,/;

/**
 * 把请求/响应里内联的图片（data URL 或裸 base64）换成 asset://<id> 再入库，
 * 避免 SQLite 里塞几十 MB 的 base64，同时历史里还能看到原图。
 */
export function sanitizeForStorage(runId: string, value: unknown, role: AssetRecord["role"] = "input"): unknown {
  if (typeof value === "string") {
    if (DATA_URL_RE.test(value)) {
      const m = DATA_URL_RE.exec(value)!;
      const asset = saveBase64Image(runId, role, value, `image/${m[1] === "jpg" ? "jpeg" : m[1]}`);
      return `asset://${asset.id}`;
    }
    // 裸 base64：只在明显是图片且很长时处理
    if (value.length > 2048 && /^[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 512))) {
      try {
        const asset = saveBase64Image(runId, role, value, "image/png");
        return `asset://${asset.id}`;
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => sanitizeForStorage(runId, v, role));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = sanitizeForStorage(runId, v, role);
    return out;
  }
  return value;
}

export function assetFilePath(asset: AssetRecord): string {
  return absPath(asset.file_path);
}

export function readAssetBuffer(asset: AssetRecord): Buffer {
  return fs.readFileSync(assetFilePath(asset));
}

/** 历史里把 asset://id 还原成可访问的 URL */
export function assetUrl(id: string): string {
  return `/api/assets/${id}`;
}

/** 清理超过 N 天的孤立文件（暂未使用，保留给维护脚本） */
export function listRunAssets(runId: string): AssetRecord[] {
  return listAssets(runId);
}
