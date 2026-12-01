/**
 * 运行时配置。所有值来自 .env（Next.js 会自动加载），密钥永远不进浏览器。
 */
const s = (v: string | undefined, fallback = "") => (v ?? fallback).trim();

export const ENV = {
  /** OpenAI key：优先 OPENAI_API_KEY，兼容用户原先写的 KEY */
  openaiKey: s(process.env.OPENAI_API_KEY) || s(process.env.KEY),
  /**
   * 端点。刻意不读 OPENAI_BASE_URL —— 本机 shell 里那个变量指向别的服务商（DeepSeek），
   * 继承进来会让所有请求打错服务。要换代理请改 OPENAI_API_BASE。
   */
  openaiBase: (s(process.env.OPENAI_API_BASE) || "https://api.openai.com/v1").replace(/\/+$/, ""),

  authUser: s(process.env.AUTH_USERNAME) || "admin",
  authPass: process.env.AUTH_PASSWORD ?? "",
  authSecret: process.env.AUTH_SECRET ?? "insecure-dev-secret-change-me",
  sessionDays: Number(s(process.env.SESSION_DAYS) || "7") || 7,

  dbPath: s(process.env.DB_PATH) || "data/app.db",
  imageDir: s(process.env.IMAGE_DIR) || "data/images",

  hasKey: () => Boolean(ENV.openaiKey),
} as const;

export function absPath(p: string): string {
  return p.startsWith("/") ? p : `${process.cwd()}/${p}`;
}
