import crypto from "node:crypto";
import {
  findApiTokenByHash,
  insertApiToken,
  listApiTokens,
  revokeApiToken,
  touchApiToken,
  updateApiTokenName,
  updateApiTokenProviders,
  type ApiTokenRecord,
} from "./db";

const TOKEN_PREFIX = "mcp_";

export interface PublicToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  active: boolean;
  /** 允许使用的供应商 id；null = 全部供应商 */
  providers: string[] | null;
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

/** 解析令牌的供应商授权：null = 全部；数组 = 白名单（可能为空数组） */
export function tokenProviderIds(rec: ApiTokenRecord): string[] | null {
  if (rec.provider_ids === undefined || rec.provider_ids === null) return null;
  try {
    const parsed = JSON.parse(rec.provider_ids);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return null;
  }
}

export function createApiToken(
  name: string,
  providers: string[] | null = null,
): { token: string; record: ApiTokenRecord } {
  const secret = crypto.randomBytes(24).toString("base64url");
  const token = `${TOKEN_PREFIX}${secret}`;
  const record = insertApiToken({
    id: `tk_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    name: (name || "").trim().slice(0, 60) || "未命名令牌",
    // 只展示前 12 位（mcp_ + 8 个字符）用于识别，库里存的是完整哈希
    prefix: token.slice(0, 12),
    token_hash: hashToken(token),
    created_at: new Date().toISOString(),
    last_used_at: null,
    revoked_at: null,
    provider_ids: providers === null ? null : JSON.stringify(providers),
  });
  return { token, record };
}

export function toPublicToken(rec: ApiTokenRecord): PublicToken {
  return {
    id: rec.id,
    name: rec.name,
    prefix: rec.prefix,
    createdAt: rec.created_at,
    lastUsedAt: rec.last_used_at,
    revokedAt: rec.revoked_at,
    active: rec.revoked_at === null,
    providers: tokenProviderIds(rec),
  };
}

export function listPublicTokens(): PublicToken[] {
  return listApiTokens().map(toPublicToken);
}

export function revokeToken(id: string): boolean {
  return revokeApiToken(id);
}

/** 修改令牌授权与名称；返回更新后的记录（不存在返回 null） */
export function updateToken(
  id: string,
  patch: { providers?: string[] | null; name?: string },
): ApiTokenRecord | null {
  const existing = listApiTokens().find((t) => t.id === id && !t.revoked_at);
  if (!existing) return null;
  if (patch.providers !== undefined) updateApiTokenProviders(id, patch.providers);
  if (patch.name !== undefined) updateApiTokenName(id, patch.name);
  return listApiTokens().find((t) => t.id === id) ?? null;
}

function rawTokenFromRequest(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim();
  // 兼容部分客户端只支持自定义 header
  const alt = req.headers.get("x-api-key");
  return alt ? alt.trim() : null;
}

export type AuthResult =
  | { ok: true; token: ApiTokenRecord }
  | { ok: false; reason: "missing_token" | "invalid_token" | "revoked_token" };

/** MCP 端点用：校验 Authorization: Bearer <token> */
export function authenticateRequest(req: Request): AuthResult {
  const raw = rawTokenFromRequest(req);
  if (!raw) return { ok: false, reason: "missing_token" };
  const record = findApiTokenByHash(hashToken(raw));
  if (!record) return { ok: false, reason: "invalid_token" };
  if (record.revoked_at) return { ok: false, reason: "revoked_token" };
  touchApiToken(record.id);
  return { ok: true, token: record };
}
