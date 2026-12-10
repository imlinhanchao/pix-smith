/**
 * 多生图供应商：SQLite 存储、在线探测、自动选择、后台管理。
 *
 * 供应商配置存在 `data/app.db` 的 `providers` 表里（API Key 也在表里，仅服务端读取，
 * 接口只返回掩码）。首次启动时如果 providers 表为空，会把 `.env` 里的配置作为种子导入一次
 * （内置 default 由 OPENAI_* / IMAGE_API_* 决定，另外 IMAGE_PROVIDERS 里的 id 也会导入），
 * 之后只在管理页面/接口里维护，不再读 .env 的供应商配置。
 *
 * 在线探测：GET {base}/models（带 key，3.5s 超时，60s 缓存）。2xx 视为在线；
 * 404/405/400 视为「服务在线但没实现 /models」，仍算在线（用兜底模型列表）；
 * 401/403 与网络错误视为离线。自动选择取顺序里第一个在线且启用的供应商。
 */
import crypto from "node:crypto";
import {
  countProviderRecords,
  deleteProviderRecord,
  getMeta,
  getProviderRecord,
  insertProviderRecord,
  listProviderRecords,
  nextProviderSortOrder,
  reorderProviderRecords,
  setMeta,
  updateProviderRecord,
  type ProviderRecord,
} from "./db";
import { ENV, setting } from "./env";
import { providerModeLabel } from "./provider-labels";
import { FALLBACK_IMAGE, FALLBACK_MAINLINE, sortImageIds, sortMainlineIds, splitModelIds } from "./models";
import { OpenAIRequestError, providerFetch } from "./openai";

export type ProviderMode = "responses" | "images" | "gemini" | "grok" | "openrouter";

export interface ProviderSupports {
  partialImages: boolean;
  transparentBackground: boolean;
  fileIdRefs: boolean;
  mask: boolean;
  svg: boolean;
  /** 分层 SVG（imageConfig.task = SVG_LAYERING）：仅 Gemini 官方直连 + nano-banana-3 */
  svgLayering: boolean;
  /** 图层分解：仅 Gemini 官方直连 + nano-banana-3 */
  layerDecomposition: boolean;
  /** 交错图文输出：Gemini 官方直连的模型都支持（中转只回图片 URL） */
  interleavedText: boolean;
}

export interface ImageProvider {
  id: string;
  label: string;
  mode: ProviderMode;
  /** 去掉末尾斜杠的端点，含 /v1 */
  base: string;
  key: string;
  /** 显式配置的图像模型（优先于探测结果） */
  configuredModels: string[];
  sortOrder: number;
  enabled: boolean;
  source: "env-seed" | "db";
}

export interface ProviderProbe {
  online: boolean;
  latencyMs: number | null;
  /** 离线原因 / 探测提示 */
  detail: string | null;
  checkedAt: number;
  /** /models 返回的原始 id 列表（没实现 /models 时为 null） */
  probeModels: string[] | null;
}

export interface ProviderPublic {
  id: string;
  label: string;
  mode: ProviderMode;
  base: string;
  online: boolean;
  latencyMs: number | null;
  detail: string | null;
  models: string[];
  mainlineModels: string[];
  generationsPath: string;
  editsPath: string;
  asyncTasks: boolean;
  supports: ProviderSupports;
  source: "env-seed" | "db";
  /** Gemini 供应商的形态：官方直连 / 兼容中转；其它协议为 null */
  geminiFlavor: "google" | "relay" | null;
}

export interface ProvidersSnapshot {
  providers: ProviderPublic[];
  order: string[];
  /** 自动选择结果：顺序里第一个在线供应商 */
  defaultProviderId: string | null;
  /** 第一个在线的 Responses 供应商 */
  onlineResponsesProviderId: string | null;
  hasResponsesProvider: boolean;
  /** 第一个支持透明背景且在线的供应商（responses 或 gemini；表情包工坊用） */
  onlineTransparentProviderId: string | null;
  hasTransparentProvider: boolean;
  /** 是否按令牌授权做了过滤 */
  restricted: boolean;
  /** 令牌允许的供应商 id（null = 全部） */
  allowedProviderIds: string[] | null;
}

/** 管理页面用的完整信息（含掩码 key，不含明文） */
export interface ProviderAdminView {
  id: string;
  label: string;
  mode: ProviderMode;
  base: string;
  keyMasked: string;
  keySet: boolean;
  models: string[];
  enabled: boolean;
  sortOrder: number;
  online: boolean;
  latencyMs: number | null;
  detail: string | null;
  createdAt: string;
  updatedAt: string;
  geminiFlavor: "google" | "relay" | null;
}

export const PROVIDER_PROBE_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 3_500;
const MAX_MODELS = 50;
const MAX_LABEL = 60;

// ---------------------------------------------------------------- 基础工具

const stripSlash = (base: string): string => base.replace(/\/+$/, "");

export function supportsFor(mode: ProviderMode): ProviderSupports {
  const base: ProviderSupports = {
    partialImages: false,
    transparentBackground: false,
    fileIdRefs: false,
    mask: false,
    svg: false,
    svgLayering: false,
    layerDecomposition: false,
    interleavedText: false,
  };
  if (mode === "openrouter") {
    // OpenRouter 统一图像 API：是否支持透明/参考图取决于具体模型，供应商层保守按不支持透明处理
    return base;
  }
  if (mode === "grok") {
    // Grok Imagine：同步 Images API；不支持透明背景/过程图/遮罩/file_id
    return base;
  }
  if (mode === "gemini") {
    // Gemini 图像模型：原生透明背景；但没有过程图 / 遮罩 / file_id 参考图 / SVG 文件输入。
    // 分层能力还要看 flavor + 模型，由 supportsForProvider 补齐。
    return { ...base, transparentBackground: true };
  }
  const images = mode === "images";
  return {
    partialImages: !images,
    transparentBackground: !images,
    fileIdRefs: !images,
    mask: !images,
    svg: !images,
    svgLayering: false,
    layerDecomposition: false,
    interleavedText: false,
  };
}

/** 结合 flavor 的能力判定：分层 SVG / 图层分解 / 交错图文只对 Gemini 官方直连开放 */
export function supportsForProvider(provider: Pick<ImageProvider, "mode" | "base">): ProviderSupports {
  const supports = { ...supportsFor(provider.mode) };
  if (provider.mode === "gemini" && geminiFlavor(provider) === "google") {
    supports.svgLayering = true;
    supports.layerDecomposition = true;
    supports.interleavedText = true;
  }
  return supports;
}

/** Gemini 供应商形态：官方直连（同步 JSON）还是兼容中转（async + 任务轮询） */
export function geminiFlavor(provider: Pick<ImageProvider, "mode" | "base">): "google" | "relay" | null {
  if (provider.mode !== "gemini") return null;
  return /googleapis\.com/i.test(provider.base) ? "google" : "relay";
}

/** 供应商的接口路径（相对 base）；Gemini 的路径里 {model} 由调用方替换 */
export function providerPaths(provider: Pick<ImageProvider, "mode" | "base">): {
  generationsPath: string;
  editsPath: string;
  asyncTasks: boolean;
} {
  if (provider.mode === "grok") {
    return { generationsPath: "/images/generations", editsPath: "/images/edits", asyncTasks: false };
  }
  if (provider.mode === "openrouter") {
    return { generationsPath: "/images", editsPath: "/images", asyncTasks: false };
  }
  if (provider.mode === "gemini") {
    const google = geminiFlavor(provider) === "google";
    return {
      generationsPath: "/v1beta/models/{model}:generateContent",
      editsPath: "/v1beta/models/{model}:generateContent",
      asyncTasks: !google,
    };
  }
  return provider.mode === "images"
    ? { generationsPath: "/images/generations", editsPath: "/images/edits", asyncTasks: true }
    : { generationsPath: "/responses", editsPath: "/responses", asyncTasks: false };
}

export function maskProviderKey(key: string): string {
  const k = key.trim();
  if (!k) return "";
  if (k.length <= 8) return "••••";
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

function recordToProvider(rec: ProviderRecord): ImageProvider {
  let models: string[] = [];
  try {
    const parsed = JSON.parse(rec.models) as unknown;
    if (Array.isArray(parsed)) models = parsed.filter((m): m is string => typeof m === "string");
  } catch {
    /* 坏数据按空处理 */
  }
  return {
    id: rec.id,
    label: rec.label,
    mode: (rec.mode === "images" || rec.mode === "gemini" || rec.mode === "grok" || rec.mode === "openrouter" ? rec.mode : "responses") as ProviderMode,
    base: stripSlash(rec.base),
    key: rec.api_key,
    configuredModels: models,
    sortOrder: rec.sort_order,
    enabled: rec.enabled === 1,
    source: "db",
  };
}

// ---------------------------------------------------------------- .env 种子

/** 解析 .env 里的供应商配置（只在 providers 表首次为空时作为种子导入） */
function envSeedProviders(): ImageProvider[] {
  const splitList = (raw: string | undefined): string[] =>
    (raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const providerEnv = (id: string, suffix: string): string =>
    setting(`IMAGE_PROVIDER_${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_${suffix}`);
  const modeOf = (raw: string, fallback: ProviderMode): ProviderMode => {
    const v = raw.toLowerCase();
    return v === "images" || v === "responses" || v === "gemini" || v === "grok" || v === "openrouter" ? v : fallback;
  };
  const idRe = /^[a-z0-9][a-z0-9_-]{0,31}$/;

  const ids = splitList(setting("IMAGE_PROVIDERS")).map((id) => id.toLowerCase());
  const extras: ImageProvider[] = [];
  const seen = new Set(["default"]);
  for (const id of ids) {
    if (id === "default" || !idRe.test(id) || seen.has(id)) continue;
    seen.add(id);
    const mode = modeOf(providerEnv(id, "MODE"), "responses");
    extras.push({
      id,
      label: providerEnv(id, "LABEL") || id,
      mode,
      base: stripSlash(
        providerEnv(id, "BASE") ||
          (mode === "images"
            ? ENV.imageApiBase
            : mode === "gemini"
              ? "https://generativelanguage.googleapis.com"
              : mode === "grok"
                ? "https://api.x.ai/v1"
                : mode === "openrouter"
                  ? "https://openrouter.ai/api/v1"
                  : ENV.openaiBase),
      ),
      key:
        providerEnv(id, "KEY") ||
        (mode === "images"
          ? ENV.imageApiKey
          : mode === "gemini"
            ? setting("GEMINI_API_KEY")
            : mode === "grok"
              ? setting("XAI_API_KEY")
              : mode === "openrouter"
                ? setting("OPENROUTER_API_KEY")
                : ENV.openaiKey),
      configuredModels: splitList(providerEnv(id, "MODELS")),
      sortOrder: 0,
      enabled: true,
      source: "env-seed",
    });
  }

  const defaultMode = ENV.imageApiMode;
  const defaultProvider: ImageProvider = {
    id: "default",
    label:
      setting("IMAGE_PROVIDER_DEFAULT_LABEL") || (defaultMode === "images" ? "默认（RightCode 兼容）" : "默认（OpenAI）"),
    mode: defaultMode,
    base: stripSlash(defaultMode === "images" ? ENV.imageApiBase : ENV.openaiBase),
    key: defaultMode === "images" ? ENV.imageApiKey : ENV.openaiKey,
    configuredModels: splitList(setting("IMAGE_PROVIDER_DEFAULT_MODELS")),
    sortOrder: 0,
    enabled: true,
    source: "env-seed",
  };

  const ordered: ImageProvider[] = [];
  if (!ids.includes("default")) ordered.push(defaultProvider);
  const byId = new Map<string, ImageProvider>([[defaultProvider.id, defaultProvider]]);
  for (const extra of extras) byId.set(extra.id, extra);
  if (ids.includes("default")) {
    for (const id of ids) {
      const provider = byId.get(id);
      if (!provider) continue;
      ordered.push(provider);
      byId.delete(id);
    }
  } else {
    ordered.push(...extras);
  }
  return ordered;
}

const g = globalThis as unknown as { __providersSeeded?: boolean };

/** 首次运行时把 .env 供应商一次性导入 SQLite（之后只读 DB） */
export function ensureProvidersSeeded(): void {
  if (g.__providersSeeded) return;
  const providerTableEmpty = countProviderRecords() === 0;
  const seededMarker = getMeta("providers_seeded");
  if (seededMarker !== "1" && providerTableEmpty) {
    const seeds = envSeedProviders();
    seeds.forEach((seed, index) => {
      insertProviderRecord({
        id: seed.id,
        label: seed.label,
        mode: seed.mode,
        base: seed.base,
        apiKey: seed.key,
        models: seed.configuredModels,
        sortOrder: index,
        enabled: true,
      });
    });
  }
  if (seededMarker !== "1") setMeta("providers_seeded", "1");
  g.__providersSeeded = true;
}

// ---------------------------------------------------------------- 读取

/** 启用中的供应商（顺序即自动选择优先级） */
export function listProviders(): ImageProvider[] {
  ensureProvidersSeeded();
  return listProviderRecords()
    .filter((rec) => rec.enabled === 1)
    .map(recordToProvider);
}

/** 全部供应商（管理页面用，含禁用） */
export function listAllProviders(): ImageProvider[] {
  ensureProvidersSeeded();
  return listProviderRecords().map(recordToProvider);
}

export function findProvider(id: string, opts: { includeDisabled?: boolean } = {}): ImageProvider | null {
  ensureProvidersSeeded();
  const provider = listProviders().find((p) => p.id === id);
  if (provider) return provider;
  if (opts.includeDisabled) {
    const rec = getProviderRecord(id);
    if (rec) return recordToProvider(rec);
  }
  return null;
}

// ---------------------------------------------------------------- 在线探测

const probeG = globalThis as unknown as { __providerProbes?: Map<string, ProviderProbe> };

function probeStore(): Map<string, ProviderProbe> {
  if (!probeG.__providerProbes) probeG.__providerProbes = new Map();
  return probeG.__providerProbes;
}

/** 简单指纹：key 或 base 修改后缓存自动失效 */
function fingerprint(provider: ImageProvider): string {
  const raw = `${provider.id}|${provider.mode}|${provider.base}|${provider.key}`;
  let hash = 5381;
  for (let i = 0; i < raw.length; i += 1) hash = ((hash << 5) + hash + raw.charCodeAt(i)) | 0;
  return `${provider.id}|${hash >>> 0}`;
}

/** 修改/删除供应商后清掉它的探测缓存（不传 id 清全部） */
export function invalidateProviderProbe(id?: string): void {
  const store = probeStore();
  if (!id) {
    store.clear();
    return;
  }
  for (const key of store.keys()) if (key.startsWith(`${id}|`)) store.delete(key);
}

export async function probeProvider(
  provider: ImageProvider,
  opts: { force?: boolean; timeoutMs?: number } = {},
): Promise<ProviderProbe> {
  const store = probeStore();
  const key = fingerprint(provider);
  const cached = store.get(key);
  if (!opts.force && cached && Date.now() - cached.checkedAt < PROVIDER_PROBE_TTL_MS) return cached;

  const started = Date.now();
  let result: ProviderProbe;
  if (!provider.key) {
    result = { online: false, latencyMs: null, detail: "未配置 API key", checkedAt: Date.now(), probeModels: null };
  } else {
    try {
      const probePath =
        provider.mode === "gemini" ? "/v1beta/models" : provider.mode === "openrouter" ? "/images/models" : "/models";
      const res = await providerFetch(provider, probePath, { method: "GET", timeoutMs: opts.timeoutMs ?? PROBE_TIMEOUT_MS });
      const latencyMs = Date.now() - started;
      const text = await res.text().catch(() => "");
      let ids: string[] | null = null;
      try {
        const body = JSON.parse(text) as {
          data?: Array<{ id?: string }>;
          models?: Array<{ name?: string }>;
        };
        if (provider.mode === "gemini") {
          const list = (body?.models ?? [])
            .map((m) => (m && typeof m.name === "string" ? m.name.replace(/^models\//, "") : ""))
            .filter(Boolean);
          if (list.length > 0) ids = list;
        } else {
          const list = (body?.data ?? []).map((m) => (m && typeof m.id === "string" ? m.id : "")).filter(Boolean);
          if (list.length > 0) ids = list;
        }
      } catch {
        /* 非 JSON：模型列表用兜底 */
      }
      if (res.ok) {
        result = { online: true, latencyMs, detail: null, checkedAt: Date.now(), probeModels: ids };
      } else if (res.status === 400 || res.status === 404 || res.status === 405) {
        result = {
          online: true,
          latencyMs,
          detail: `/models HTTP ${res.status}（模型列表用兜底）`,
          checkedAt: Date.now(),
          probeModels: null,
        };
      } else if (res.status === 401 || res.status === 403) {
        result = { online: false, latencyMs, detail: `鉴权失败（HTTP ${res.status}），检查 key`, checkedAt: Date.now(), probeModels: null };
      } else {
        result = { online: false, latencyMs, detail: `HTTP ${res.status}`, checkedAt: Date.now(), probeModels: ids };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result = {
        online: false,
        latencyMs: null,
        detail: /timeout|abort/i.test(message) ? "连接超时" : `无法连接：${message.slice(0, 120)}`,
        checkedAt: Date.now(),
        probeModels: null,
      };
    }
  }
  store.set(key, result);
  return result;
}

const GEMINI_IMAGE_RE = /(image|banana|imagen)/i;
const OPENROUTER_FALLBACK_MODELS = [
  "openai/gpt-image-2.6-sunburst",
  "bytedance-seed/seedream-4.5",
  "black-forest-labs/flux-3-1-image",
  "ideogram/ideogram-v4.6",
  "recraft/recraft-v4.1",
  "qwen/qwen-image-3",
];
const GEMINI_FALLBACK_MODELS = [
  "gemini-nano-banana-3",
  "gemini-nano-banana-2.1",
  "nano-banana-pro-preview",
  "gemini-3-pro-image",
  "gemini-3.1-flash-image",
];
/** Gemini 模型下拉的优先顺序：Banana 3 排最前 */
const GEMINI_MODEL_PREFERENCE = [
  "gemini-nano-banana-3",
  "gemini-nano-banana-2.1",
  "nano-banana-pro-preview",
  "gemini-3-pro-image",
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-image-preview",
  "gemini-2.5-flash-image",
];

function sortGrokModels(ids: string[]): string[] {
  const pref = ["grok-imagine-image-2.0", "grok-imagine-image"];
  return [...new Set(ids)].sort((a, b) => {
    const ia = pref.indexOf(a);
    const ib = pref.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

function sortGeminiModels(ids: string[]): string[] {
  return [...new Set(ids)].sort((a, b) => {
    const ia = GEMINI_MODEL_PREFERENCE.indexOf(a);
    const ib = GEMINI_MODEL_PREFERENCE.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

function publicInfo(provider: ImageProvider, probe: ProviderProbe): ProviderPublic {
  const split = probe.probeModels ? splitModelIds(probe.probeModels) : { image: [], mainline: [] };
  let models: string[];
  let mainlineModels: string[];
  if (provider.mode === "openrouter") {
    const probed = (probe.probeModels ?? []).filter((id) => !/video/i.test(id));
    const merged = provider.configuredModels.length > 0 ? provider.configuredModels : probed;
    models = merged.length > 0 ? [...new Set(merged)].slice(0, 80) : [...OPENROUTER_FALLBACK_MODELS];
    mainlineModels = [];
  } else if (provider.mode === "grok") {
    const probed = (probe.probeModels ?? []).filter(
      (id) => /imagine/i.test(id) && /image/i.test(id) && !/video/i.test(id),
    );
    const merged = [...provider.configuredModels, ...probed];
    models = merged.length > 0 ? sortGrokModels(merged) : ["grok-imagine-image-2.0", "grok-imagine-image"];
    mainlineModels = [];
  } else if (provider.mode === "gemini") {
    const probed = (probe.probeModels ?? []).filter((id) => {
      // 中转可能把 OpenAI 模型列表也返回；Gemini 供应商只保留 Gemini 图像模型
      if (/^(gpt-image|chatgpt-image)/i.test(id)) return false;
      return GEMINI_IMAGE_RE.test(id) || /^gemini/i.test(id) && /image/i.test(id) || /^nano-banana/i.test(id);
    });
    const merged = [...provider.configuredModels, ...probed];
    models = merged.length > 0 ? sortGeminiModels(merged) : [...GEMINI_FALLBACK_MODELS];
    mainlineModels = [];
  } else {
    const mergedImage = [...provider.configuredModels, ...split.image];
    models = mergedImage.length > 0 ? sortImageIds(mergedImage) : sortImageIds(FALLBACK_IMAGE);
    mainlineModels =
      provider.mode === "responses"
        ? split.mainline.length > 0
          ? split.mainline
          : sortMainlineIds(FALLBACK_MAINLINE)
        : [];
  }
  const paths = providerPaths(provider);
  return {
    id: provider.id,
    label: provider.label,
    mode: provider.mode,
    base: provider.base,
    online: probe.online,
    latencyMs: probe.latencyMs,
    detail: probe.detail,
    models,
    mainlineModels,
    ...paths,
    supports: supportsForProvider(provider),
    source: provider.source,
    geminiFlavor: geminiFlavor(provider),
  };
}

/** 探测所有启用的供应商，给 /api/models 与 MCP list_models 用 */
export async function describeProviders(
  opts: { force?: boolean; allowedIds?: string[] | null } = {},
): Promise<ProvidersSnapshot> {
  const all = listProviders();
  const allowed = opts.allowedIds === undefined ? null : opts.allowedIds;
  const providers = allowed === null ? all : all.filter((p) => allowed.includes(p.id));
  const probes = await Promise.all(providers.map((provider) => probeProvider(provider, { force: opts.force })));
  const publics = providers.map((provider, i) => publicInfo(provider, probes[i]));
  return {
    providers: publics,
    order: providers.map((p) => p.id),
    defaultProviderId: publics.find((p) => p.online)?.id ?? null,
    onlineResponsesProviderId: publics.find((p) => p.mode === "responses" && p.online)?.id ?? null,
    hasResponsesProvider: publics.some((p) => p.mode === "responses"),
    onlineTransparentProviderId: publics.find((p) => p.online && p.supports.transparentBackground)?.id ?? null,
    hasTransparentProvider: publics.some((p) => p.supports.transparentBackground),
    restricted: allowed !== null,
    allowedProviderIds: allowed,
  };
}

/** 管理页面用：含禁用的供应商 + 掩码 key + 在线状态 */
export async function describeProvidersAdmin(opts: { force?: boolean } = {}): Promise<{
  providers: ProviderAdminView[];
  order: string[];
  defaultProviderId: string | null;
}> {
  const providers = listAllProviders();
  const probes = await Promise.all(
    providers.map((provider) =>
      provider.enabled
        ? probeProvider(provider, { force: opts.force })
        : Promise.resolve({ online: false, latencyMs: null, detail: "已禁用", checkedAt: 0, probeModels: null }),
    ),
  );
  const views: ProviderAdminView[] = providers.map((provider, i) => {
    const probe = probes[i];
    return {
      id: provider.id,
      label: provider.label,
      mode: provider.mode,
      base: provider.base,
      keyMasked: maskProviderKey(provider.key),
      keySet: Boolean(provider.key),
      models: provider.configuredModels,
      enabled: provider.enabled,
      sortOrder: provider.sortOrder,
      online: probe.online,
      latencyMs: probe.latencyMs,
      detail: probe.detail,
      createdAt: getProviderRecord(provider.id)?.created_at ?? "",
      updatedAt: getProviderRecord(provider.id)?.updated_at ?? "",
      geminiFlavor: geminiFlavor(provider),
    };
  });
  const enabledOrder = views.filter((v) => v.enabled).sort((a, b) => a.sortOrder - b.sortOrder).map((v) => v.id);
  return {
    providers: views,
    order: enabledOrder,
    defaultProviderId: views.find((v) => v.enabled && v.online)?.id ?? null,
  };
}

// ---------------------------------------------------------------- 选择

/** 显式指定供应商时不做在线拦截；未指定则自动选顺序里第一个在线的 */
export async function selectProvider(opts: {
  id?: string | null;
  requireMode?: ProviderMode;
  /** 令牌授权集合：null/undefined = 不限制；[] = 不允许任何供应商 */
  allowedIds?: string[] | null;
} = {}): Promise<ImageProvider> {
  const providers = listProviders();
  const allowed = opts.allowedIds === undefined ? null : opts.allowedIds;
  const permitted = allowed === null ? providers : providers.filter((p) => allowed.includes(p.id));
  const id = (opts.id ?? "").trim();

  if (id) {
    // 顺序：不存在 → unknown_provider；存在但禁用 → provider_disabled；存在但令牌未授权 → provider_not_allowed
    const provider = providers.find((p) => p.id === id);
    if (!provider) {
      const disabled = getProviderRecord(id);
      if (disabled) {
        throw new OpenAIRequestError(400, {
          message: `供应商 ${disabled.label} 已被禁用，请先在供应商管理页启用`,
          code: "provider_disabled",
          type: "configuration_error",
        });
      }
      throw new OpenAIRequestError(400, {
        message: `未知供应商：${id}（可用：${permitted.map((p) => p.id).join(" / ") || "无"}）`,
        code: "unknown_provider",
        type: "configuration_error",
      });
    }
    if (allowed !== null && !allowed.includes(id)) {
      throw new OpenAIRequestError(400, {
        message: `令牌未授权使用供应商 ${id}（可用：${allowed.join(" / ") || "无"}）`,
        code: "provider_not_allowed",
        type: "configuration_error",
      });
    }
    if (opts.requireMode && provider.mode !== opts.requireMode) {
      throw new OpenAIRequestError(400, {
        message: `供应商 ${provider.label}（${providerModeLabel(provider.mode)}）不是 ${providerModeLabel(opts.requireMode)} 模式`,
        code: "provider_mode_mismatch",
        type: "configuration_error",
      });
    }
    return provider;
  }

  const candidates = permitted.filter((p) => !opts.requireMode || p.mode === opts.requireMode);
  if (candidates.length === 0) {
    throw new OpenAIRequestError(400, {
      message:
        allowed !== null
          ? `当前令牌没有可用的${opts.requireMode === "responses" ? " OpenAI " : ""}供应商：请在令牌授权里勾选至少一个${opts.requireMode === "responses" ? " OpenAI " : "启用的"}供应商`
          : opts.requireMode === "responses"
            ? "没有可用的 OpenAI 供应商：表情包等需要透明背景的功能至少要配置一个启用的 OpenAI 供应商"
            : "没有可用的生图供应商：请在 /providers 页面添加供应商",
      code: "no_provider",
      type: "configuration_error",
    });
  }

  const probes = await Promise.all(candidates.map((p) => probeProvider(p)));
  const online = candidates.filter((_, i) => probes[i].online);
  if (online.length === 0) {
    const detail = candidates.map((p, i) => `${p.label}（${p.mode}）：${probes[i].detail ?? "离线"}`).join("；");
    throw new OpenAIRequestError(503, {
      message: `没有在线的生图供应商。${detail}`,
      code: "no_online_provider",
      type: "upstream_unavailable",
    });
  }
  return online[0];
}

/**
 * 表情包等需要透明背景的功能：在「支持透明背景」的供应商（responses / gemini）里自动挑第一个在线的。
 * 传 noGemini 时只考虑 responses（例如需要 GIF 动图的场景，Gemini 不支持 GIF）。
 */
export async function selectTransparentProvider(opts: {
  id?: string | null;
  noGemini?: boolean;
  /** 令牌授权集合：null/undefined = 不限制；[] = 不允许任何供应商 */
  allowedIds?: string[] | null;
} = {}): Promise<ImageProvider> {
  const all = listProviders();
  const allowed = opts.allowedIds === undefined ? null : opts.allowedIds;
  const permitted = allowed === null ? all : all.filter((p) => allowed.includes(p.id));
  const explicitId = (opts.id ?? "").trim();
  if (explicitId) {
    // 顺序：不存在 → unknown_provider；存在但禁用 → provider_disabled；存在但令牌未授权 → provider_not_allowed
    const provider = all.find((p) => p.id === explicitId);
    if (!provider) {
      const disabled = getProviderRecord(explicitId);
      if (disabled) {
        throw new OpenAIRequestError(400, {
          message: `供应商 ${disabled.label} 已被禁用，请先在供应商管理页启用`,
          code: "provider_disabled",
          type: "configuration_error",
        });
      }
      throw new OpenAIRequestError(400, {
        message: `未知供应商：${explicitId}`,
        code: "unknown_provider",
        type: "configuration_error",
      });
    }
    if (allowed !== null && !allowed.includes(explicitId)) {
      throw new OpenAIRequestError(400, {
        message: `令牌未授权使用供应商 ${explicitId}（可用：${allowed.join(" / ") || "无"}）`,
        code: "provider_not_allowed",
        type: "configuration_error",
      });
    }
    if (!supportsFor(provider.mode).transparentBackground) {
      throw new OpenAIRequestError(400, {
        message: `供应商 ${provider.label}（${providerModeLabel(provider.mode)}）不支持透明背景，不能做表情包`,
        code: "provider_unsupported",
        type: "configuration_error",
      });
    }
    if (opts.noGemini && provider.mode === "gemini") {
      throw new OpenAIRequestError(400, {
        message: `供应商 ${provider.label}（Gemini）不支持 GIF 动图，动态表情包请选择 OpenAI 供应商`,
        code: "provider_unsupported",
        type: "configuration_error",
      });
    }
    return provider;
  }

  const providers = permitted.filter(
    (p) => supportsFor(p.mode).transparentBackground && !(opts.noGemini && p.mode === "gemini"),
  );
  if (providers.length === 0) {
    throw new OpenAIRequestError(400, {
      message: opts.noGemini
        ? "没有可用的 OpenAI 供应商：动态表情包（GIF）需要 OpenAI 供应商"
        : "没有支持透明背景的供应商：表情包工坊需要 responses 或 Gemini（Nano Banana）供应商",
      code: "no_provider",
      type: "configuration_error",
    });
  }
  const probes = await Promise.all(providers.map((p) => probeProvider(p)));
  const online = providers.filter((_, i) => probes[i].online);
  if (online.length === 0) {
    const detail = providers.map((p, i) => `${p.label}（${p.mode}）：${probes[i].detail ?? "离线"}`).join("；");
    throw new OpenAIRequestError(503, {
      message: `没有在线的透明背景供应商。${detail}`,
      code: "no_online_provider",
      type: "upstream_unavailable",
    });
  }
  return online[0];
}

/** 给 MCP / 日志用的轻量描述（不含 key） */
export function providerDescriptor(provider: Pick<ImageProvider, "id" | "label" | "mode">): {
  id: string;
  label: string;
  mode: ProviderMode;
} {
  return { id: provider.id, label: provider.label, mode: provider.mode };
}

/** 兼容旧前端的 imageApi 字段：描述自动选中（或第一个）供应商 */
export function legacyImageApi(snapshot: ProvidersSnapshot): {
  mode: ProviderMode;
  base: string;
  generationsPath: string;
  editsPath: string;
  pollIntervalMs: number;
  timeoutMs: number;
  asyncTasks: boolean;
  supports: ProviderSupports;
} | null {
  const primary = snapshot.providers.find((p) => p.id === snapshot.defaultProviderId) ?? snapshot.providers[0];
  if (!primary) return null;
  return {
    mode: primary.mode,
    base: primary.base,
    generationsPath: primary.generationsPath,
    editsPath: primary.editsPath,
    pollIntervalMs: ENV.imageApiPollMs,
    timeoutMs: ENV.imageApiTimeoutMs,
    asyncTasks: primary.asyncTasks,
    supports: primary.supports,
  };
}

// ---------------------------------------------------------------- 管理（CRUD）

function invalid(message: string, code: string): OpenAIRequestError {
  return new OpenAIRequestError(400, { message, code, type: "configuration_error" });
}

function normalizeLabel(input: unknown): string {
  const label = typeof input === "string" ? input.trim() : "";
  if (!label) throw invalid("请填写供应商名称", "invalid_provider");
  if (label.length > MAX_LABEL) throw invalid(`供应商名称过长（上限 ${MAX_LABEL} 字）`, "invalid_provider");
  return label;
}

function normalizeMode(input: unknown): ProviderMode {
  const mode = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (
    mode !== "responses" &&
    mode !== "images" &&
    mode !== "gemini" &&
    mode !== "grok" &&
    mode !== "openrouter"
  ) {
    throw invalid('协议必须是 "responses"、"images"、"gemini"、"grok" 或 "openrouter"', "invalid_mode");
  }
  return mode;
}

/** Gemini 的 base 是主机地址：容忍用户多填了 /v1 或 /v1beta */
function normalizeBaseForMode(base: string, mode: ProviderMode): string {
  if (mode === "gemini") return base.replace(/\/(v1beta|v1)$/i, "");
  if (mode === "grok" || mode === "openrouter") {
    return /\/v1$/i.test(base) ? base : `${base.replace(/\/+$/, "")}/v1`;
  }
  return base;
}

function normalizeBase(input: unknown): string {
  const base = typeof input === "string" ? input.trim().replace(/\/+$/, "") : "";
  if (!base) throw invalid("请填写端点 base", "invalid_base");
  if (!/^https?:\/\/[^\s]+$/i.test(base)) throw invalid("端点必须是 http(s):// 开头的完整地址，如 https://api.example.com/v1", "invalid_base");
  return base;
}

function normalizeKey(input: unknown, required: boolean): string {
  const key = typeof input === "string" ? input.trim() : "";
  if (!key && required) throw invalid("请填写 API Key", "missing_key");
  return key;
}

function normalizeModels(input: unknown): string[] {
  let list: string[] = [];
  if (typeof input === "string") list = input.split(/[\n,]/);
  else if (Array.isArray(input)) list = input.filter((m): m is string => typeof m === "string");
  const models = [...new Set(list.map((m) => m.trim()).filter(Boolean))].slice(0, MAX_MODELS);
  const bad = models.find((m) => m.length > 100 || /\s/.test(m));
  if (bad) throw invalid(`模型 id 不合法：${bad.slice(0, 40)}`, "invalid_provider");
  return models;
}

/** 新建供应商（API key 写入 SQLite） */
export function createProvider(input: Record<string, unknown>): ProviderRecord {
  ensureProvidersSeeded();
  const label = normalizeLabel(input.label);
  const mode = normalizeMode(input.mode);
  const base = normalizeBaseForMode(normalizeBase(input.base), mode);
  const apiKey = normalizeKey(input.apiKey, true);
  const models = input.models === undefined ? [] : normalizeModels(input.models);
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  const id = `pv_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const rec = insertProviderRecord({
    id,
    label,
    mode,
    base,
    apiKey,
    models,
    sortOrder: nextProviderSortOrder(),
    enabled,
  });
  invalidateProviderProbe(id);
  return rec;
}

/** 修改供应商；apiKey 省略或空字符串表示保持原 key 不变 */
export function updateProvider(id: string, input: Record<string, unknown>): ProviderRecord | null {
  ensureProvidersSeeded();
  const current = getProviderRecord(id);
  if (!current) return null;
  const patch: Parameters<typeof updateProviderRecord>[1] = {};
  if (input.label !== undefined) patch.label = normalizeLabel(input.label);
  if (input.mode !== undefined) patch.mode = normalizeMode(input.mode);
  if (input.base !== undefined) patch.base = normalizeBaseForMode(normalizeBase(input.base), patch.mode ?? current.mode);
  if (input.apiKey !== undefined) {
    const key = normalizeKey(input.apiKey, false);
    if (key) patch.apiKey = key; // 留空 = 不修改
  }
  if (input.models !== undefined) patch.models = normalizeModels(input.models);
  if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);
  if (input.sortOrder !== undefined && Number.isFinite(Number(input.sortOrder))) {
    patch.sortOrder = Math.max(0, Math.round(Number(input.sortOrder)));
  }
  const updated = updateProviderRecord(id, patch);
  invalidateProviderProbe(id);
  return updated;
}

export function deleteProvider(id: string): boolean {
  ensureProvidersSeeded();
  const removed = deleteProviderRecord(id);
  if (removed) invalidateProviderProbe(id);
  return removed;
}

export function reorderProviders(order: unknown): string[] {
  ensureProvidersSeeded();
  const ids = Array.isArray(order) ? order.filter((id): id is string => typeof id === "string" && Boolean(id)) : [];
  if (ids.length === 0) throw invalid("order 不能为空", "invalid_provider");
  reorderProviderRecords(ids);
  return listProviders().map((p) => p.id);
}

/** 管理页「测试」：直接探测某个供应商（允许测试已禁用的） */
export async function testProviderById(id: string): Promise<ProviderProbe | null> {
  ensureProvidersSeeded();
  const rec = getProviderRecord(id);
  if (!rec) return null;
  return probeProvider(recordToProvider(rec), { force: true });
}

/** 管理页用：单个供应商的完整信息（新建/修改后直接返回给页面） */
export async function describeProviderById(
  id: string,
  opts: { force?: boolean } = {},
): Promise<ProviderAdminView | null> {
  ensureProvidersSeeded();
  const rec = getProviderRecord(id);
  if (!rec) return null;
  const provider = recordToProvider(rec);
  const probe = provider.enabled
    ? await probeProvider(provider, { force: opts.force })
    : { online: false, latencyMs: null, detail: "已禁用", checkedAt: 0, probeModels: null };
  return {
    id: provider.id,
    label: provider.label,
    mode: provider.mode,
    base: provider.base,
    keyMasked: maskProviderKey(provider.key),
    keySet: Boolean(provider.key),
    models: provider.configuredModels,
    enabled: provider.enabled,
    sortOrder: provider.sortOrder,
    online: probe.online,
    latencyMs: probe.latencyMs,
    detail: probe.detail,
    createdAt: rec.created_at,
    updatedAt: rec.updated_at,
    geminiFlavor: geminiFlavor(provider),
  };
}

/** 当前启用供应商的顺序（新建/修改/删除后回给页面） */
export function providerOrder(): string[] {
  return listProviders().map((p) => p.id);
}
