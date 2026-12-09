/**
 * 运行时配置。所有值优先来自项目根目录的 .env（`.env.local` > `.env`），
 * 进程环境变量只作为补充 —— 这样以 .env 为主，避免 shell / PM2 / 容器里遗留的
 * OPENAI_API_KEY、OPENAI_BASE_URL 等变量悄悄覆盖项目配置（本项目历史上踩过这个坑）。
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
  // 为空字符串也算「显式设置」，方便在 override 模式下清空 .env 里的值（例如 IMAGE_PROVIDERS=）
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

/**
 * 图像接口模式（内置 default 供应商）：
 * - "responses"（默认）：OpenAI 官方 Responses API（tools:[{type:"image_generation"}]，流式过程图、透明背景，base64 结果）
 * - "images"：OpenAI Images 协议兼容中转（如 RightAPI/RC）：/images/generations、/images/edits，async 任务 + 轮询，结果为 URL
 */
export type ImageApiMode = "responses" | "images";

const imageApiModeRaw = setting("IMAGE_API_MODE").toLowerCase();
const openaiBase = (setting("OPENAI_API_BASE") || "https://api.openai.com/v1").replace(/\/+$/, "");
const openaiKey = setting("OPENAI_API_KEY") || setting("KEY");

/** 图片接口端点：默认跟随 OPENAI_API_BASE，可用 IMAGE_API_BASE 单独指向中转（例如 https://www.rightapi.ai/v1） */
const imageApiBase = (setting("IMAGE_API_BASE") || openaiBase).replace(/\/+$/, "");

export const ENV = {
  /** OpenAI key：优先 OPENAI_API_KEY，兼容用户原先写的 KEY */
  openaiKey,
  /**
   * 端点。刻意不读 OPENAI_BASE_URL —— 本机 shell 里那个变量指向别的服务商（DeepSeek），
   * 继承进来会让所有请求打错服务。要换代理请改 OPENAI_API_BASE。
   */
  openaiBase,

  /** 图像接口模式（见上方注释），默认 responses */
  imageApiMode: (imageApiModeRaw === "images" ? "images" : "responses") as ImageApiMode,
  /** 图像接口端点（IMAGE_API_BASE 优先，否则 OPENAI_API_BASE） */
  imageApiBase,
  /** 图像接口 key（IMAGE_API_KEY 优先，否则与 OPENAI_API_KEY 共用） */
  imageApiKey: setting("IMAGE_API_KEY") || openaiKey,
  /** Images 协议异步任务轮询间隔（毫秒） */
  imageApiPollMs: num("IMAGE_API_POLL_MS", 4000, 1000, 30_000),
  /** Images 协议异步任务整体等待上限（毫秒），GIF 大图可能 5–6 分钟 */
  imageApiTimeoutMs: num("IMAGE_API_TIMEOUT_MS", 600_000, 30_000, 3_600_000),

  authUser: setting("AUTH_USERNAME") || "admin",
  authPass: setting("AUTH_PASSWORD"),
  authSecret: setting("AUTH_SECRET") || "insecure-dev-secret-change-me",
  sessionDays: Number(setting("SESSION_DAYS") || "7") || 7,

  dbPath: setting("DB_PATH") || "data/app.db",
  imageDir: setting("IMAGE_DIR") || "data/images",

  /** 是否由进程环境变量覆盖 .env（PIXSMITH_ENV_OVERRIDE=1） */
  envOverride: ENV_OVERRIDE,

  hasKey: () => Boolean(ENV.openaiKey),
  hasImageKey: () => Boolean(ENV.imageApiKey),
  isImagesMode: () => ENV.imageApiMode === "images",
} as const;

export function absPath(p: string): string {
  return p.startsWith("/") ? p : `${process.cwd()}/${p}`;
}
