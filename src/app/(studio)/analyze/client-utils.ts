/**
 * /analyze 页面的客户端工具：接口请求包装、错误归一化、图片读取。
 * 只依赖浏览器 API 与共享纯函数，不 import 任何服务端模块。
 */

import type { ImageRef } from "@/lib/requests";
import type { AnalyzeError, ImageItem } from "./types";

/** 带结构化信息的接口错误（401 会先跳转登录页再抛出） */
export class ApiError extends Error {
  readonly info: AnalyzeError;

  constructor(info: AnalyzeError) {
    super(info.message);
    this.name = "ApiError";
    this.info = info;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 把服务端统一错误体（{ error: { message, code, type, requestId, moderation } }）归一化 */
export function parseErrorBody(status: number, body: unknown): AnalyzeError {
  const root = isRecord(body) ? body : {};
  const error = isRecord(root.error) ? root.error : {};
  const message =
    typeof error.message === "string" && error.message.trim().length > 0
      ? error.message
      : `请求失败（HTTP ${status}）`;

  let moderation: AnalyzeError["moderation"] = null;
  if (isRecord(error.moderation)) {
    const raw = error.moderation;
    const stage =
      typeof raw.stage === "string"
        ? raw.stage
        : typeof raw.moderation_stage === "string"
          ? raw.moderation_stage
          : null;
    const categories = Array.isArray(raw.categories)
      ? raw.categories.filter((item): item is string => typeof item === "string")
      : null;
    moderation = { stage, categories };
  }

  return {
    message,
    code: typeof error.code === "string" ? error.code : null,
    type: typeof error.type === "string" ? error.type : null,
    requestId: typeof error.requestId === "string" ? error.requestId : null,
    moderation,
    status,
    rawJson: JSON.stringify(body ?? { error: { message } }, null, 2),
  };
}

/** 掉登录时统一跳转（契约：/login?next=<当前路径>） */
export function redirectToLogin(): void {
  if (typeof window === "undefined") return;
  window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
}

/**
 * fetch + JSON 解析 + 错误归一化。
 * 401 时先跳转登录页，再抛 ApiError，避免页面把「掉登录」当普通错误展示。
 */
export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, cache: "no-store" });
  } catch {
    throw new ApiError({
      message: "网络错误，无法连接到服务",
      code: null,
      type: null,
      requestId: null,
      moderation: null,
      status: 0,
      rawJson: JSON.stringify({ error: { message: "网络错误，无法连接到服务" } }, null, 2),
    });
  }

  const text = await response.text().catch(() => "");
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = { error: { message: text.slice(0, 500) } };
    }
  }

  if (response.status === 401) {
    redirectToLogin();
    throw new ApiError({
      message: "登录已过期，正在跳转到登录页…",
      code: "unauthorized",
      type: null,
      requestId: null,
      moderation: null,
      status: 401,
      rawJson: JSON.stringify(body ?? {}, null, 2),
    });
  }

  if (!response.ok) throw new ApiError(parseErrorBody(response.status, body));
  return body as T;
}

let idSeq = 0;

/** 本地唯一 id（仅用于列表 key） */
export function nextId(): string {
  idSeq += 1;
  return `img-${Date.now().toString(36)}-${idSeq}`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function formatDims(width: number | null, height: number | null): string {
  return width != null && height != null ? `${width}×${height}` : "尺寸未知";
}

/** 读取图片像素尺寸（用于本地预估视觉 token；跨域图片也能读尺寸） */
export function readImageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error("无法读取图片尺寸"));
    image.src = src;
  });
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("读取文件失败"));
    };
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export function isImageFile(file: File): boolean {
  if (file.type.startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** 从 URL 里取一个便于识别的名字 */
export function urlToName(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split("/").filter(Boolean).pop();
    return last ? decodeURIComponent(last) : parsed.hostname;
  } catch {
    return url;
  }
}

/** 释放本地 blob 缩略图 */
export function revokePreview(item: ImageItem): void {
  if (item.preview && item.preview.startsWith("blob:")) URL.revokeObjectURL(item.preview);
}

/** 把列表条目转成接口需要的 ImageRef（上传中 / 失败时为 null） */
export function buildImageRef(item: ImageItem): ImageRef | null {
  const ref = item.ref;
  if (!ref) return null;
  const meta = {
    ...(item.width != null ? { width: item.width } : {}),
    ...(item.height != null ? { height: item.height } : {}),
    ...(item.name ? { name: item.name } : {}),
  };
  switch (ref.kind) {
    case "url":
      return { kind: "url", url: ref.url, ...meta };
    case "data":
      return { kind: "data", dataUrl: ref.dataUrl, ...meta };
    case "file":
      return { kind: "file", fileId: ref.fileId, ...meta };
  }
}

/** 任意异常的展示文案 */
export function errorMessage(error: unknown, fallback = "未知错误"): string {
  if (error instanceof ApiError) return error.info.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
