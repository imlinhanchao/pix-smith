/**
 * 运行时配置。所有值优先来自项目根目录的 .env（`.env.local` > `.env`），
 * 进程环境变量只作为补充 —— 这样以 .env 为主，避免 shell / PM2 / 容器里遗留的
 * 变量悄悄覆盖项目配置。
 *
 * 只保留「运行环境」级配置：登录认证、会话、存储路径、异步任务轮询参数、环境覆盖开关。
 * 生图供应商（名称、协议、端点、API Key、模型）全部在 SQLite 的 providers 表里，
 * 通过 /providers 页面管理，不再从 .env 读取、也不做首次导入。
 *
 * 需要让进程环境变量优先（容器只注入 env、CI、E2E 测试）时设置：
 *   PIXSMITH_ENV_OVERRIDE=1
 * 此时优先级变为：进程环境变量 > .env.local > .env。
 *
 * 密钥永远只在服务端读取，不会进浏览器。
 */
import fs from "node:fs";
import path from "node:path";

/** 解析 .env 风格文件：KEY=VALUE、# 注释、可选引号；不做变量展开 */
function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      // 引号包裹：取到最后一个同类引号，保留内部空格与 # 号
      const end = value.lastIndexOf(quote);
      value = end > 0 ? value.slice(1, end) : value.slice(1);
    } else {
      // 未加引号：空白 + # 之后视为行内注释
      const hash = value.search(/\s#/);
      if (hash >= 0) value = value.slice(0, hash);
      value = value.trim();
    }
    out[m[1]] = value;
  }
  return out;
}

const cwd = process.cwd();
// 文件优先级：.env.local 覆盖 .env
const fileEnv: Record<string, string> = {
  ...parseEnvFile(path.join(cwd, ".env")),
  ...parseEnvFile(path.join(cwd, ".env.local")),
};

/** 进程环境变量优先（容器/CI/测试用）；默认 .env 为主 */
export const ENV_OVERRIDE = (process.env.PIXSMITH_ENV_OVERRIDE ?? "").trim() === "1";

/** 读配置：默认 .env 优先，进程环境变量兜底；ENV_OVERRIDE=1 时反过来 */
export function setting(name: string, fallback = ""): string {
  const fromFile = (fileEnv[name] ?? "").trim();
  // 为空字符串也算「显式设置」，方便在 override 模式下清空 .env 里的值
  const hasProcess = Object.prototype.hasOwnProperty.call(process.env, name);
  const fromProcess = hasProcess ? (process.env[name] ?? "").trim() : null;
  const value = ENV_OVERRIDE ? (fromProcess !== null ? fromProcess : fromFile) : fromFile || fromProcess || "";
  return value || fallback;
}

const num = (name: string, fallback: number, min: number, max: number) => {
  const n = Number(setting(name) || String(fallback));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
};

export const ENV = {
  /** 异步任务轮询间隔（毫秒），RightCode 兼容 / Gemini 中转等任务型接口共用 */
  imageApiPollMs: num("IMAGE_API_POLL_MS", 4000, 1000, 30_000),
  /** 异步任务整体等待上限（毫秒），GIF 大图可能 5–6 分钟 */
  imageApiTimeoutMs: num("IMAGE_API_TIMEOUT_MS", 600_000, 30_000, 3_600_000),

  authUser: setting("AUTH_USERNAME") || "admin",
  authPass: setting("AUTH_PASSWORD"),
  authSecret: setting("AUTH_SECRET") || "insecure-dev-secret-change-me",
  sessionDays: Number(setting("SESSION_DAYS") || "7") || 7,

  dbPath: setting("DB_PATH") || "data/app.db",
  imageDir: setting("IMAGE_DIR") || "data/images",

  /** 是否由进程环境变量覆盖 .env（PIXSMITH_ENV_OVERRIDE=1） */
  envOverride: ENV_OVERRIDE,
} as const;

export function absPath(p: string): string {
  return p.startsWith("/") ? p : `${process.cwd()}/${p}`;
}
