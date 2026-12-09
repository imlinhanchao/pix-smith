import { ENV } from "./env";

export interface OpenAIErrorInfo {
  message: string;
  type?: string | null;
  code?: string | null;
  param?: string | null;
  requestId?: string | null;
  moderation?: { stage?: string | null; categories?: string[] | null } | null;
}

export class OpenAIRequestError extends Error {
  status: number;
  info: OpenAIErrorInfo;
  constructor(status: number, info: OpenAIErrorInfo) {
    super(info.message);
    this.name = "OpenAIRequestError";
    this.status = status;
    this.info = info;
  }
}

export function assertKey(): void {
  if (!ENV.hasKey()) {
    throw new OpenAIRequestError(500, {
      message: "服务端没有配置 OPENAI_API_KEY，请检查 .env",
      code: "missing_api_key",
      type: "configuration_error",
    });
  }
}

/** 统一的 fetch 包装：注入鉴权、绝对超时、错误归一化数据 */
async function authedFetch(
  base: string,
  key: string,
  pathname: string,
  init: RequestInit & { timeoutMs?: number } = {},
  opts: { bearer?: boolean } = {},
): Promise<Response> {
  const { timeoutMs = 300_000, headers, signal, ...rest } = init;
  const url = `${base}${pathname}`;
  // 调用方可以额外传 signal（例如客户端断开时停止轮询），与绝对超时合并
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return fetch(url, {
    ...rest,
    headers: {
      // Google 官方 Gemini 用 x-goog-api-key，不能同时带 Bearer（会被判无效凭据）
      ...(opts.bearer === false ? {} : { authorization: `Bearer ${key}` }),
      ...(headers as Record<string, string> | undefined),
    },
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    cache: "no-store",
  });
}

/** 官方端点（Responses / Files / Models）的 fetch 包装 */
export async function openaiFetch(
  pathname: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  assertKey();
  return authedFetch(ENV.openaiBase, ENV.openaiKey, pathname, init);
}

/** 供应商端点：base 含 /v1（Gemini 为纯主机），key 为该供应商的 key */
export interface ProviderEndpoint {
  id?: string;
  label?: string;
  base: string;
  key: string;
  /** 协议：Gemini 官方端点用 x-goog-api-key，其它用 Authorization: Bearer */
  mode?: "responses" | "images" | "gemini" | "grok" | "openrouter";
}

/** 任意生图供应商的 fetch 包装：注入该供应商的 base/key、超时与错误数据 */
export async function providerFetch(
  provider: ProviderEndpoint,
  pathname: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  if (!provider.key) {
    throw new OpenAIRequestError(500, {
      message: `供应商 ${provider.label ?? provider.id ?? ""} 没有配置 API key，请检查 .env`.replace(/ {2,}/g, " "),
      code: "missing_api_key",
      type: "configuration_error",
    });
  }
  // Gemini 官方（generativelanguage.googleapis.com）用 x-goog-api-key；兼容中转用 Bearer
  if (provider.mode === "gemini" && /googleapis\.com/i.test(provider.base)) {
    return authedFetch(
      provider.base,
      provider.key,
      pathname,
      {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), "x-goog-api-key": provider.key },
      },
      { bearer: false },
    );
  }
  return authedFetch(provider.base, provider.key, pathname, init);
}

/** 供应商端点的 JSON POST（非 2xx 抛归一化错误），供 Responses 模式的生图/表情包使用 */
export async function providerJson<T = unknown>(
  provider: ProviderEndpoint,
  pathname: string,
  body: unknown,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ data: T; requestId: string | null }> {
  const res = await providerFetch(provider, pathname, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  });
  const requestId = res.headers.get("x-request-id");
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    if (!res.ok) {
      throw parseOpenAIError(res.status, { error: { message: text.slice(0, 500) } }, requestId);
    }
  }
  if (!res.ok) throw parseOpenAIError(res.status, parsed, requestId);
  return { data: parsed as T, requestId };
}

export function parseOpenAIError(
  status: number,
  body: unknown,
  requestId: string | null | undefined,
): OpenAIRequestError {
  const root = (body ?? {}) as Record<string, unknown>;
  const rawErr = (root.error ?? root) as Record<string, unknown>;
  const mod = (rawErr.moderation_details ?? rawErr.moderationDetails) as
    | { moderation_stage?: string; categories?: string[] }
    | undefined;
  return new OpenAIRequestError(status, {
    message: String(rawErr.message ?? `请求失败（HTTP ${status}）`),
    type: (rawErr.type as string | undefined) ?? null,
    code: (rawErr.code as string | undefined) ?? null,
    param: (rawErr.param as string | undefined) ?? null,
    requestId: requestId ?? null,
    moderation: mod ? { stage: mod.moderation_stage ?? null, categories: mod.categories ?? null } : null,
  });
}

/** 读取 JSON；非 2xx 抛归一化错误 */
export async function openaiJson<T = unknown>(
  pathname: string,
  body: unknown,
  opts: { timeoutMs?: number } = {},
): Promise<{ data: T; requestId: string | null }> {
  const res = await openaiFetch(pathname, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: opts.timeoutMs,
  });
  const requestId = res.headers.get("x-request-id");
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    if (!res.ok) {
      throw parseOpenAIError(res.status, { error: { message: text.slice(0, 500) } }, requestId);
    }
  }
  if (!res.ok) throw parseOpenAIError(res.status, parsed, requestId);
  return { data: parsed as T, requestId };
}

/** 把各类异常统一成给前端展示的结构 */
export function errorPayload(err: unknown): {
  message: string;
  code: string | null;
  type: string | null;
  requestId: string | null;
  moderation: { stage?: string | null; categories?: string[] | null } | null;
  status: number;
} {
  if (err instanceof OpenAIRequestError) {
    return {
      message: err.info.message,
      code: err.info.code ?? null,
      type: err.info.type ?? null,
      requestId: err.info.requestId ?? null,
      moderation: err.info.moderation ?? null,
      status: err.status,
    };
  }
  if (err instanceof Error) {
    const isTimeout = err.name === "TimeoutError" || err.name === "AbortError";
    return {
      message: isTimeout ? "请求超时（图像生成复杂提示词可能需要 2 分钟以上）" : err.message,
      code: isTimeout ? "timeout" : null,
      type: isTimeout ? "timeout" : "server_error",
      requestId: null,
      moderation: null,
      status: isTimeout ? 504 : 500,
    };
  }
  return {
    message: "未知错误",
    code: null,
    type: "server_error",
    requestId: null,
    moderation: null,
    status: 500,
  };
}
