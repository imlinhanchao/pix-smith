/**
 * /history 页用到的类型与纯工具函数。
 * 类型与 docs/FOUNDATION.md §3 的接口返回保持一致；不引入 any，未知结构一律按 unknown 收窄。
 */

export type RunKind = "generate" | "analyze";
export type RunStatus = "ok" | "error";
export type RunSource = "web" | "mcp";

export interface RunListItem {
  id: string;
  kind: RunKind;
  status: RunStatus;
  source: RunSource;
  model: string;
  imageModel: string | null;
  prompt: string;
  createdAt: string;
  finishedAt: string | null;
  estTokens: number | null;
  estCostUsd: number | null;
  errorCode: string | null;
  thumb: string | null;
  assetCount: number;
}

export interface RunsPage {
  runs: RunListItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface RunAsset {
  id: string;
  role: string;
  mime: string;
  bytes: number;
  url: string;
}

export interface RunDetailRun {
  id: string;
  kind: RunKind;
  status: RunStatus;
  source: RunSource;
  model: string;
  imageModel: string | null;
  prompt: string;
  createdAt: string;
  finishedAt: string | null;
  estTokens: number | null;
  estCostUsd: number | null;
  errorCode: string | null;
  errorType: string | null;
  requestId: string | null;
}

export interface RunDetailData {
  run: RunDetailRun;
  request: unknown;
  response: unknown;
  usage: unknown;
  error: unknown;
  assets: RunAsset[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从统一错误体 { error: { message } } 里取给用户看的中文消息 */
export function apiErrorMessage(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const err = body.error;
  if (isRecord(err) && typeof err.message === "string" && err.message.trim()) {
    return err.message;
  }
  return null;
}

/** 401 时按 FOUNDATION 约定跳登录页；返回 true 表示已跳转 */
export function redirectIfUnauthorized(res: Response): boolean {
  if (res.status !== 401) return false;
  const next = encodeURIComponent(window.location.pathname);
  window.location.href = `/login?next=${next}`;
  return true;
}

export function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}`;
}

export function kindLabel(kind: string): string {
  if (kind === "generate") return "生成";
  if (kind === "analyze") return "分析";
  return kind || "—";
}

export function statusLabel(status: string): string {
  if (status === "ok") return "成功";
  if (status === "error") return "失败";
  return status || "—";
}

export function sourceLabel(source: string): string {
  if (source === "mcp") return "MCP";
  if (source === "web") return "网页";
  return source || "—";
}

/** 安全地格式化成 JSON 文本（循环引用/不可序列化时退化为字符串） */
export function prettyJson(value: unknown): string {
  if (value === null || value === undefined) return "// 无数据";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export interface ErrorInfo {
  message: string;
  code: string | null;
  type: string | null;
  requestId: string | null;
}

/** 把入库的 error_json 收窄成可展示的错误信息 */
export function errorInfo(value: unknown): ErrorInfo | null {
  if (typeof value === "string") {
    return value ? { message: value, code: null, type: null, requestId: null } : null;
  }
  if (!isRecord(value)) return null;
  const message = typeof value.message === "string" ? value.message : null;
  const code = typeof value.code === "string" ? value.code : null;
  const type = typeof value.type === "string" ? value.type : null;
  const requestId =
    typeof value.requestId === "string"
      ? value.requestId
      : typeof value.request_id === "string"
        ? value.request_id
        : null;
  if (!message && !code && !type) return null;
  return { message: message ?? "请求失败（详细信息见错误 JSON）", code, type, requestId };
}
