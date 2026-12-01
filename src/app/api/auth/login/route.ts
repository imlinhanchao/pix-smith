import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api";
import { checkCredentials, isThrottled, recordFailure, sessionCookieOptions, signSession, SESSION_COOKIE } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "local";
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const throttle = isThrottled(ip);
  if (throttle.blocked) {
    return fail(429, `尝试过于频繁，请 ${throttle.retryAfter} 秒后再试`, { code: "rate_limited" });
  }

  let body: { username?: unknown; password?: unknown };
  try {
    body = (await req.json()) as { username?: unknown; password?: unknown };
  } catch {
    return fail(400, "请求体不是合法 JSON");
  }

  const username = typeof body.username === "string" ? body.username : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!checkCredentials(username, password)) {
    recordFailure(ip);
    return fail(401, "用户名或密码不正确", { code: "invalid_credentials" });
  }

  const { token, maxAge } = signSession(username);
  const res = ok({ user: username });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(maxAge));
  return res;
}
