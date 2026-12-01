import crypto from "node:crypto";
import {
  findApiTokenByHash,
  insertApiToken,
  listApiTokens,
  revokeApiToken,
  touchApiToken,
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
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function createApiToken(name: string): { token: string; record: ApiTokenRecord } {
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
  };
}

export function listPublicTokens(): PublicToken[] {
  return listApiTokens().map(toPublicToken);
}

export function revokeToken(id: string): boolean {
  return revokeApiToken(id);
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
