import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { ENV } from "./env";

export const SESSION_COOKIE = "studio_session";

interface SessionPayload {
  u: string;
  exp: number; // 秒
}

/** 登录节流：同一 IP 每分钟最多 5 次失败尝试 */
const attempts = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 5;

function recFor(ip: string, now: number) {
  const rec = attempts.get(ip);
  if (!rec || rec.resetAt < now) {
    const fresh = { count: 0, resetAt: now + WINDOW_MS };
    attempts.set(ip, fresh);
    return fresh;
  }
  return rec;
}

/** 是否已被节流（不增加计数） */
export function isThrottled(ip: string): { blocked: boolean; retryAfter: number } {
  const now = Date.now();
  const rec = recFor(ip, now);
  if (rec.count >= MAX_ATTEMPTS) {
    return { blocked: true, retryAfter: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
  }
  return { blocked: false, retryAfter: 0 };
}

/** 记录一次失败尝试 */
export function recordFailure(ip: string): void {
  const now = Date.now();
  const rec = recFor(ip, now);
  rec.count += 1;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** 恒定时间比较，避免通过响应时间探测密码 */
export function checkCredentials(username: string, password: string): boolean {
  if (!ENV.authPass || !username) return false;
  const userOk = timingSafeEqual(digest(username), digest(ENV.authUser));
  const passOk = timingSafeEqual(digest(password), digest(ENV.authPass));
  return userOk && passOk;
}

export function signSession(user: string, days = ENV.sessionDays): { token: string; maxAge: number } {
  const maxAge = days * 24 * 60 * 60;
  const payload: SessionPayload = { u: user, exp: Math.floor(Date.now() / 1000) + maxAge };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", ENV.authSecret).update(body).digest("base64url");
  return { token: `${body}.${sig}`, maxAge };
}

export function verifySession(token: string | undefined | null): SessionPayload | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", ENV.authSecret).update(body).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    if (typeof payload.u !== "string" || typeof payload.exp !== "number") return null;
    if (payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/** 服务端组件/路由里读取当前登录用户 */
export async function currentUser(): Promise<string | null> {
  const store = await cookies();
  const payload = verifySession(store.get(SESSION_COOKIE)?.value);
  return payload?.u ?? null;
}

export function sessionCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    // 本机 http 访问，不能加 Secure，否则浏览器不会回传
    secure: false,
    maxAge,
  };
}
