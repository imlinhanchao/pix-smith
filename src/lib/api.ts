import { NextResponse } from "next/server";

export function ok<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data as object, init);
}

export interface ApiErrorBody {
  error: {
    message: string;
    code?: string | null;
    type?: string | null;
    param?: string | null;
    requestId?: string | null;
    moderation?: { stage?: string | null; categories?: string[] | null } | null;
    details?: unknown;
  };
}

export function fail(
  status: number,
  message: string,
  extra: Partial<ApiErrorBody["error"]> = {},
): NextResponse {
  return NextResponse.json({ error: { message, ...extra } } satisfies ApiErrorBody, { status });
}

/** 未登录统一 401 JSON，方便前端区分“掉登录”与“服务出错” */
export function unauthorized(message = "未登录或会话已过期"): NextResponse {
  return fail(401, message, { code: "unauthorized" });
}
