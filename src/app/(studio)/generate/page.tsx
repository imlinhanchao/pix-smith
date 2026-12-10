"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  DEFAULT_GENERATE_PARAMS,
  DEFAULT_GROK_ASPECT,
  DEFAULT_GROK_RESOLUTION,
  GEMINI_ASPECT_RATIOS,
  GEMINI_IMAGE_SIZES,
  OPENROUTER_ASPECT_RATIOS,
  OPENROUTER_OUTPUT_FORMATS,
  OPENROUTER_QUALITIES,
  OPENROUTER_SIZE_TIERS,
  OUTPUT_FORMATS,
  DEFAULT_OPENROUTER_SIZE,
  QUALITY_OPTIONS,
  SIZE_PRESETS,
  XAI_ASPECT_RATIOS,
  XAI_QUALITIES,
  XAI_RESOLUTIONS,
  buildGeminiRequest,
  buildGenerateRequest,
  buildGrokRequest,
  buildImagesRequest,
  buildOpenRouterRequest,
  geminiModelPath,
  type GeneratePayload,
  type ImageRef,
} from "@/lib/requests";
import { DEFAULT_IMAGE_PRICES, GEMINI_IMAGE_PRICES, imageGenCost, int, usd, type ImagePrices, type UsageLike } from "@/lib/pricing";
import { useStudioProvider } from "@/components/provider-context";
import { ResultParts, type ResultPart } from "@/components/ResultParts";
import CodeTabs from "./CodeTabs";
import ErrorPanel, { CopyButton, type UiError } from "./ErrorPanel";
import { providerModeLabel } from "@/lib/provider-labels";

const DEFAULT_MODEL = "gpt-6.2-astra";
const NEXT_IMAGE_HOST = "gpt-image-2.6-sunburst";
const GEMINI_FALLBACK_MODELS = ["gemini-nano-banana-3", "gemini-nano-banana-2.1", "nano-banana-pro-preview"];
const GROK_FALLBACK_MODELS = ["grok-imagine-image-2.0", "grok-imagine-image"];
/** 生成页可选的 Gemini 任务：图层分解在独立页面（/layers） */
const GEMINI_TASK_OPTIONS = [
  { value: "auto", label: "标准出图 / 编辑" },
  { value: "svg_layering", label: "分层 SVG（可编辑）" },
] as const;
const GEMINI_THINKING_OPTIONS = [
  { value: "minimal", label: "minimal（最快）" },
  { value: "medium", label: "medium（默认）" },
  { value: "high", label: "high（复杂排版/分层）" },
] as const;
/** 分层能力只验证过 nano-banana-3 */
function modelSupportsGeminiTask(model: string): boolean {
  return /nano-banana-3/i.test(model);
}
const OPENROUTER_FALLBACK_MODELS = [
  "openai/gpt-image-2.6-sunburst",
  "bytedance-seed/seedream-4.5",
  "black-forest-labs/flux-3-1-image",
];

const EXAMPLES = [
  "Generate an image of gray tabby cat hugging an otter with an orange scarf",
  "一只在雨夜的东京街头等车的柴犬，霓虹灯倒影，电影感",
  "把参考图里的产品背景换成纯白影棚，保留产品本身不动",
];

interface ModelCatalog {
  mainline: string[];
  image: string[];
  source: "api" | "fallback";
  fetchedAt: string;
}

/** RightCode 兼容模式的异步任务状态（用于进度展示） */
interface TaskInfo {
  taskId: string;
  status: string;
  progress: number | null;
}

interface RefImage {
  id: string;
  kind: "url" | "data" | "file";
  url?: string;
  dataUrl?: string;
  fileId?: string;
  name?: string;
  width?: number;
  height?: number;
  note?: string;
}

interface GenResult {
  runId: string;
  text: string;
  asset: { id: string; url: string; mime: string } | null;
  revisedPrompt: string | null;
  size: string | null;
  quality: string | null;
  usage: UsageLike | null;
  status: string;
  /** RightCode 兼容模式：上游返回的图片 URL（可能同时有 asset，asset 由服务端下载落盘） */
  remoteUrl?: string | null;
  /** RightCode 兼容模式：异步任务 id，仅用于结果区展示 */
  taskId?: string | null;
  /** 产生这张图的供应商（SSE done 事件返回） */
  provider?: { id?: string; label?: string; mode?: string } | null;
  /** Gemini 模式：服务端解析/回填的宽高比、分辨率与任务 */
  gemini?: { aspectRatio?: string | null; imageSize?: string | null; task?: string | null; layers?: number | null } | null;
  /** 一次请求可能返回多张图（图层分解 / 分组 SVG / 交错图文） */
  assets?: Array<{ id: string; url: string; mime: string }> | null;
  /** 有序图文块：交错图文按此顺序渲染文本与图片 */
  parts?: ResultPart[] | null;
  /** Grok 模式：服务端回填的宽高比/分辨率/质量与费用 */
  grok?: {
    aspectRatio?: string | null;
    resolution?: string | null;
    quality?: string | null;
    costUsd?: number | null;
  } | null;
  /** OpenRouter 模式：服务端回填的模型/画幅/尺寸/质量与费用 */
  openrouter?: {
    model?: string | null;
    aspectRatio?: string | null;
    size?: string | null;
    quality?: string | null;
    costUsd?: number | null;
  } | null;
}

interface GenParams {
  imageModel: string;
  action: "auto" | "generate" | "edit";
  size: string;
  quality: string;
  background: "auto" | "transparent" | "opaque";
  outputFormat: "png" | "webp" | "jpeg" | "gif" | "svg";
  outputCompression: number;
  moderation: "auto" | "low";
  partialImages: number;
  /** Gemini：宽高比（GEMINI_ASPECT_RATIOS） */
  aspectRatio?: string;
  /** Gemini：分辨率档位（GEMINI_IMAGE_SIZES） */
  imageSize?: string;
  /** Gemini：任务（auto / svg_layering；layer_decomposition 在独立页面） */
  task?: "auto" | "svg_layering" | "layer_decomposition";
  /** Gemini：思考档位 */
  thinkingLevel?: "minimal" | "medium" | "high";
  /** Grok：分辨率（XAI_RESOLUTIONS） */
  resolution?: string;
  frameCount?: number;
  frameDurationMs?: number;
}

let seq = 0;
const uid = () => `img_${Date.now()}_${seq++}`;

/** 异步任务 id 已带 task_ 前缀，展示时缩成短 id，避免出现 "task task_xxx" */
function shortTaskId(id: string): string {
  return id.replace(/^task_/, "").slice(0, 8);
}

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

async function imageDims(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = src;
  });
}

function validateCustomSize(size: string): string | null {
  if (!/^\d{2,4}x\d{2,4}$/.test(size)) return "格式应为 宽x高，例如 1536x864";
  const [w, h] = size.split("x").map(Number);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return "宽高必须是正整数";
  // 文档：宽高各自 16 的倍数、都不超过 3840、长边:短边 ≤ 3:1、总像素 655,360–8,294,400
  if (w > 3840 || h > 3840) return "宽高都不能超过 3840px";
  if (w % 16 !== 0 || h % 16 !== 0) return "宽高都必须能被 16 整除";
  const ratio = Math.max(w, h) / Math.min(w, h);
  if (ratio > 3) return "长边:短边不能超过 3:1";
  const pixels = w * h;
  if (pixels < 655_360) return "总像素太少（至少 655,360，约 1024×640）";
  if (pixels > 8_294_400) return "总像素过多（上限 8,294,400）";
  return null;
}

/** 当前图像模型不在供应商模型列表里时，切到该供应商的第一个可用模型（Gemini 优先 nano-banana-3） */
function pickProviderModel(current: string, models: string[], preferGeminiDefault = false): string {
  if (!models.length || models.includes(current)) return current;
  if (preferGeminiDefault) return models.find((m) => m.includes("nano-banana-3")) ?? models[0];
  return models[0];
}

export default function GeneratePage() {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [prompt, setPrompt] = useState("");
  const [images, setImages] = useState<RefImage[]>([]);
  const [params, setParams] = useState<GenParams>({ ...DEFAULT_GENERATE_PARAMS, imageModel: NEXT_IMAGE_HOST });
  const [customSize, setCustomSize] = useState("");
  const [sizeMode, setSizeMode] = useState<"preset" | "custom">("preset");

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [partial, setPartial] = useState<string | null>(null);
  const [partialCount, setPartialCount] = useState(0);
  const [result, setResult] = useState<GenResult | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [requestPreview, setRequestPreview] = useState<Record<string, unknown> | null>(null);

  const [prices, setPrices] = useState<ImagePrices>(DEFAULT_IMAGE_PRICES);
  const [showPrices, setShowPrices] = useState(false);
  const [taskInfo, setTaskInfo] = useState<TaskInfo | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const [fileIdDraft, setFileIdDraft] = useState("");
  const fileInput = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** ?fromRun= 恢复的供应商 id，等全局上下文就绪后应用一次 */
  const [fromRunProviderId, setFromRunProviderId] = useState<string | null>(null);
  /** 上一轮的供应商 mode，用于识别「切到 OpenRouter」并套用默认参数 */
  const prevProviderModeRef = useRef<string | undefined>(undefined);

  // 供应商统一由全局 header 的 StudioProvider 上下文管理
  const {
    providers,
    selected: selectedProvider,
    selectedId,
    loading: providerLoading,
    error: providerError,
    setSelectedId,
  } = useStudioProvider();
  // 供应商 mode 目前类型里可能还没有 "grok"（Lead 正在扩 context），先按 string 比较
  const providerMode: string | undefined = selectedProvider?.mode;

  const imagesMode = providerMode === "images";
  const geminiMode = providerMode === "gemini";
  const grokMode = providerMode === "grok";
  const openrouterMode = providerMode === "openrouter";
  /** Grok 编辑最多 5 张参考图，其它供应商沿用 16 张上限 */
  const maxRefImages = grokMode ? 5 : 16;
  const base = selectedProvider?.base || (grokMode ? "https://api.x.ai/v1" : "https://api.openai.com/v1");
  const endpointPath = geminiMode
    ? geminiModelPath(params.imageModel)
    : openrouterMode
      ? "/images"
      : imagesMode || grokMode
        ? images.length > 0
          ? "/images/edits"
          : "/images/generations"
        : "/responses";
  const endpoint = `${base}${endpointPath}`;
  const noOnlineProvider = !providerLoading && providers.length > 0 && !providers.some((p) => p.online);
  /** 空库（还没在 /providers 添加任何供应商） */
  const noProviders = !providerLoading && providers.length === 0;

  // ---------- 初始化：模型目录、价格、历史复现 ----------
  useEffect(() => {
    fetch("/api/models")
      .then(async (res) => {
        if (res.status === 401) {
          window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
          return null;
        }
        if (!res.ok) throw new Error(`模型列表获取失败（HTTP ${res.status}）`);
        return (await res.json()) as ModelCatalog;
      })
      .then((data) => {
        if (!data) return;
        setCatalog(data);
      })
      .catch((err: Error) => setCatalogError(err.message));
  }, []);

  // 历史复现的供应商：上下文就绪后若 _provider 存在且与当前选择不同，切换过去（只应用一次）
  useEffect(() => {
    if (!fromRunProviderId || providerLoading) return;
    if (!providers.some((p) => p.id === fromRunProviderId)) {
      setFromRunProviderId(null);
      return;
    }
    const target = fromRunProviderId;
    setFromRunProviderId(null);
    if (target !== selectedId) setSelectedId(target);
  }, [fromRunProviderId, providers, selectedId, providerLoading, setSelectedId]);

  // 当前供应商的模型列表变化时，校正图像模型 / 主模型，保证下拉框取值有效
  useEffect(() => {
    if (!catalog || !selectedProvider) return;
    const models = selectedProvider.models?.length
      ? selectedProvider.models
      : providerMode === "gemini"
        ? GEMINI_FALLBACK_MODELS
        : providerMode === "grok"
          ? GROK_FALLBACK_MODELS
          : providerMode === "openrouter"
            ? OPENROUTER_FALLBACK_MODELS
            : catalog.image ?? [];
    if (models.length) {
      setParams((p) => {
        const next = pickProviderModel(p.imageModel, models, providerMode === "gemini");
        return next === p.imageModel ? p : { ...p, imageModel: next };
      });
    }
    if (providerMode === "responses") {
      const mainline = selectedProvider.mainlineModels?.length ? selectedProvider.mainlineModels : catalog.mainline ?? [];
      if (mainline.length) setModel((m) => (mainline.includes(m) ? m : mainline[0]));
    }
  }, [catalog, selectedProvider]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("studio.imagePrices");
      if (raw) setPrices({ ...DEFAULT_IMAGE_PRICES, ...(JSON.parse(raw) as Partial<ImagePrices>) });
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("studio.imagePrices", JSON.stringify(prices));
    } catch {
      /* ignore */
    }
  }, [prices]);

  // ---------- RightCode 兼容模式：把 OpenAI 专有的参数值归一化 ----------
  useEffect(() => {
    if (providerMode !== "images") return;
    setParams((p) => {
      const patch: Partial<GenParams> = {};
      if (p.partialImages !== 0) patch.partialImages = 0;
      if (p.background === "transparent") patch.background = "auto";
      if (p.outputFormat === "svg") patch.outputFormat = "png";
      const autoAction: GenParams["action"] = images.length > 0 ? "edit" : "generate";
      if (p.action !== autoAction) patch.action = autoAction;
      return Object.keys(patch).length > 0 ? { ...p, ...patch } : p;
    });
  }, [selectedProvider?.mode, images.length]);

  // ---------- Gemini 模式：补齐 aspectRatio / imageSize 默认值，背景只支持 auto / transparent ----------
  useEffect(() => {
    if (providerMode !== "gemini") return;
    setParams((p) => {
      const patch: Partial<GenParams> = {};
      if (!p.aspectRatio || !(GEMINI_ASPECT_RATIOS as readonly string[]).includes(p.aspectRatio)) {
        patch.aspectRatio = "1:1";
      }
      // 分层 SVG 默认 1K（实测可用；成本约为 2K 的 2/3）。标准出图维持 2K。
      const fallbackSize = p.task === "svg_layering" ? "1K" : "2K";
      if (!p.imageSize || !(GEMINI_IMAGE_SIZES as readonly string[]).includes(p.imageSize)) patch.imageSize = fallbackSize;
      if (p.background !== "auto" && p.background !== "transparent") patch.background = "auto";
      // 不支持分层能力的供应商（兼容中转）：把任务退回标准出图
      if (p.task && p.task !== "auto" && !selectedProvider?.supports?.svgLayering) patch.task = "auto";
      return Object.keys(patch).length > 0 ? { ...p, ...patch } : p;
    });
  }, [selectedProvider?.mode, selectedProvider?.supports?.svgLayering]);

  // ---------- Grok 模式：补齐并校验 aspectRatio / resolution / quality ----------
  useEffect(() => {
    if (providerMode !== "grok") return;
    setParams((p) => {
      const patch: Partial<GenParams> = {};
      if (!p.aspectRatio || !(XAI_ASPECT_RATIOS as readonly string[]).includes(p.aspectRatio)) {
        patch.aspectRatio = DEFAULT_GROK_ASPECT;
      }
      if (!p.resolution || !(XAI_RESOLUTIONS as readonly string[]).includes(p.resolution)) {
        patch.resolution = DEFAULT_GROK_RESOLUTION;
      }
      if (!(XAI_QUALITIES as readonly string[]).includes(p.quality)) patch.quality = "auto";
      return Object.keys(patch).length > 0 ? { ...p, ...patch } : p;
    });
  }, [selectedProvider?.mode]);

  // ---------- OpenRouter 模式：校验画幅 / 尺寸档 / 质量 / 格式 / 背景 ----------
  useEffect(() => {
    if (providerMode !== "openrouter") return;
    setParams((p) => {
      const patch: Partial<GenParams> = {};
      if (!p.aspectRatio || !(OPENROUTER_ASPECT_RATIOS as readonly string[]).includes(p.aspectRatio)) {
        patch.aspectRatio = "auto";
      }
      if (!p.imageSize || !(OPENROUTER_SIZE_TIERS as readonly string[]).includes(p.imageSize)) {
        patch.imageSize = DEFAULT_OPENROUTER_SIZE;
      }
      if (!(OPENROUTER_QUALITIES as readonly string[]).includes(p.quality)) patch.quality = "auto";
      if (!(OPENROUTER_OUTPUT_FORMATS as readonly string[]).includes(p.outputFormat)) patch.outputFormat = "png";
      if (p.background !== "auto" && p.background !== "transparent" && p.background !== "opaque") {
        patch.background = "auto";
      }
      return Object.keys(patch).length > 0 ? { ...p, ...patch } : p;
    });
  }, [selectedProvider?.mode]);

  // 切到 OpenRouter 时套用该协议的默认参数（?fromRun 回放时保留历史参数，只做上面的合法性校验）
  useEffect(() => {
    const prev = prevProviderModeRef.current;
    prevProviderModeRef.current = providerMode;
    if (providerMode !== "openrouter" || prev === "openrouter") return;
    if (new URLSearchParams(window.location.search).get("fromRun")) return;
    setParams((p) => ({
      ...p,
      aspectRatio: "auto",
      imageSize: DEFAULT_OPENROUTER_SIZE,
      quality: "auto",
      outputFormat: "png",
      background: "auto",
    }));
  }, [providerMode]);

  // ?fromRun=<id> —— 从历史记录复现参数
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("fromRun");
    if (!id) return;
    (async () => {
      try {
        const res = await fetch(`/api/runs/${id}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          run: { id: string; model: string; prompt: string };
          request: Record<string, unknown> | null;
          response: Record<string, unknown> | null;
          usage: UsageLike | null;
          assets: Array<{ id: string; role: string; mime: string }>;
        };
        const req = data.request ?? {};
        // 从历史请求里恢复供应商（服务端入库的 _provider）；等上下文就绪后由上面的 effect 应用
        const providerFromHistory = req._provider;
        if (typeof providerFromHistory === "string" && providerFromHistory) {
          setFromRunProviderId(providerFromHistory);
        }
        const tools = req.tools as Array<Record<string, unknown>> | undefined;
        // Gemini 历史请求：{ contents, generationConfig, _provider, _model }
        const geminiRequest = Array.isArray(req.contents);
        // OpenRouter 历史请求：input_references 或 response_format=b64_json + size，且无 image/images
        const openrouterRequest =
          !geminiRequest &&
          !Array.isArray(tools) &&
          (Array.isArray(req.input_references) ||
            (req.response_format === "b64_json" && typeof req.size === "string")) &&
          req.image === undefined &&
          req.images === undefined;
        // Grok（xAI）历史请求：{ model, prompt, aspect_ratio, resolution, quality?, image/images, _provider, _model }
        const grokRequest =
          !geminiRequest &&
          !openrouterRequest &&
          !Array.isArray(tools) &&
          typeof req.prompt === "string" &&
          (typeof req.aspect_ratio === "string" || typeof req.resolution === "string");
        // Images 协议的历史请求：没有 tools，只有顶层 model 与 prompt
        const imagesRequest =
          !geminiRequest &&
          !grokRequest &&
          !openrouterRequest &&
          !Array.isArray(tools) &&
          typeof req.model === "string" &&
          typeof req.prompt === "string";
        setModel(data.run.model || DEFAULT_MODEL);
        setPrompt(data.run.prompt || String(req.prompt ?? ""));

        if (geminiRequest) {
          const contents = req.contents as Array<Record<string, unknown>>;
          const parts = (contents[0]?.parts as Array<Record<string, unknown>> | undefined) ?? [];
          const text = parts
            .map((part) => (typeof part.text === "string" ? part.text : ""))
            .filter(Boolean)
            .join("\n");
          const generationConfig = (req.generationConfig as Record<string, unknown> | undefined) ?? {};
          const imageConfig = (generationConfig.imageConfig as Record<string, unknown> | undefined) ?? {};
          const refs: RefImage[] = [];
          for (const part of parts) {
            const inline = (part.inline_data ?? part.inlineData) as Record<string, unknown> | undefined;
            if (inline && typeof inline === "object") {
              const mime =
                typeof inline.mime_type === "string"
                  ? inline.mime_type
                  : typeof inline.mimeType === "string"
                    ? inline.mimeType
                    : "image/png";
              let raw = typeof inline.data === "string" ? inline.data : "";
              if (!raw) continue;
              if (raw.startsWith("asset://")) {
                const assetId = raw.slice("asset://".length);
                const blobRes = await fetch(`/api/assets/${assetId}`);
                if (!blobRes.ok) continue;
                const blob = await blobRes.blob();
                raw = await new Promise<string>((resolve) => {
                  const r = new FileReader();
                  r.onload = () => resolve(String(r.result));
                  r.readAsDataURL(blob);
                });
              } else if (!raw.startsWith("data:")) {
                raw = `data:${mime};base64,${raw}`;
              }
              const dims = await imageDims(raw);
              refs.push({ id: uid(), kind: "data", dataUrl: raw, name: "历史参考图", ...dims });
              continue;
            }
            const fileData = (part.file_data ?? part.fileData) as Record<string, unknown> | undefined;
            const fileUri =
              typeof fileData?.file_uri === "string"
                ? fileData.file_uri
                : typeof fileData?.fileUri === "string"
                  ? fileData.fileUri
                  : typeof part.file_uri === "string"
                    ? part.file_uri
                    : "";
            if (fileUri) refs.push({ id: uid(), kind: "url", url: fileUri });
          }
          if (text) setPrompt(text);
          setParams((p) => ({
            ...p,
            imageModel: String(req._model ?? p.imageModel),
            aspectRatio: imageConfig.aspectRatio ? String(imageConfig.aspectRatio) : p.aspectRatio ?? "1:1",
            imageSize: imageConfig.imageSize ? String(imageConfig.imageSize) : p.imageSize ?? "2K",
            background: imageConfig.background === "transparent" ? "transparent" : p.background,
          }));
          if (refs.length) setImages(refs);
        } else if (openrouterRequest) {
          const rawRefs: unknown[] = Array.isArray(req.input_references)
            ? (req.input_references as unknown[])
            : [];
          const refs: RefImage[] = [];
          for (const raw of rawRefs) {
            let ref = "";
            if (typeof raw === "string") ref = raw;
            else if (raw && typeof raw === "object") {
              const obj = raw as Record<string, unknown>;
              const imageUrl = obj.image_url ?? obj.imageUrl;
              if (typeof imageUrl === "string") ref = imageUrl;
              else if (imageUrl && typeof imageUrl === "object") {
                const u = (imageUrl as Record<string, unknown>).url;
                if (typeof u === "string") ref = u;
              }
              if (!ref) ref = String(obj.url ?? "");
            }
            if (!ref) continue;
            if (ref.startsWith("asset://")) {
              const assetId = ref.slice("asset://".length);
              const blobRes = await fetch(`/api/assets/${assetId}`);
              if (!blobRes.ok) continue;
              const blob = await blobRes.blob();
              const dataUrl = await new Promise<string>((resolve) => {
                const r = new FileReader();
                r.onload = () => resolve(String(r.result));
                r.readAsDataURL(blob);
              });
              const dims = await imageDims(dataUrl);
              refs.push({ id: uid(), kind: "data", dataUrl, name: "历史参考图", ...dims });
            } else if (ref.startsWith("data:")) {
              const dims = await imageDims(ref);
              refs.push({ id: uid(), kind: "data", dataUrl: ref, name: "历史参考图", ...dims });
            } else if (/^https?:\/\//i.test(ref)) {
              refs.push({ id: uid(), kind: "url", url: ref });
            }
          }
          if (typeof req.prompt === "string" && req.prompt) setPrompt(req.prompt);
          setParams((p) => {
            const formatRaw = typeof req.output_format === "string" ? req.output_format : "";
            const bgRaw = typeof req.background === "string" ? req.background : "";
            return {
              ...p,
              imageModel: String(req._model ?? req.model ?? p.imageModel),
              aspectRatio: typeof req.aspect_ratio === "string" ? req.aspect_ratio : p.aspectRatio ?? "auto",
              imageSize: typeof req.size === "string" ? req.size : p.imageSize ?? DEFAULT_OPENROUTER_SIZE,
              quality: typeof req.quality === "string" ? req.quality : p.quality,
              outputFormat: (OPENROUTER_OUTPUT_FORMATS as readonly string[]).includes(formatRaw)
                ? (formatRaw as GenParams["outputFormat"])
                : p.outputFormat,
              background:
                bgRaw === "auto" || bgRaw === "transparent" || bgRaw === "opaque"
                  ? (bgRaw as GenParams["background"])
                  : p.background,
            };
          });
          if (refs.length) setImages(refs.slice(0, 16));
        } else if (grokRequest) {
          const rawRefs: unknown[] = [];
          if (Array.isArray(req.images)) rawRefs.push(...(req.images as unknown[]));
          if (req.image !== undefined && req.image !== null) rawRefs.push(req.image);
          const refs: RefImage[] = [];
          for (const raw of rawRefs) {
            let ref = "";
            if (typeof raw === "string") ref = raw;
            else if (raw && typeof raw === "object") {
              const obj = raw as Record<string, unknown>;
              ref = String(obj.url ?? obj.image_url ?? "");
            }
            if (!ref) continue;
            if (ref.startsWith("asset://")) {
              const assetId = ref.slice("asset://".length);
              const blobRes = await fetch(`/api/assets/${assetId}`);
              if (!blobRes.ok) continue;
              const blob = await blobRes.blob();
              const dataUrl = await new Promise<string>((resolve) => {
                const r = new FileReader();
                r.onload = () => resolve(String(r.result));
                r.readAsDataURL(blob);
              });
              const dims = await imageDims(dataUrl);
              refs.push({ id: uid(), kind: "data", dataUrl, name: "历史参考图", ...dims });
            } else if (ref.startsWith("data:")) {
              const dims = await imageDims(ref);
              refs.push({ id: uid(), kind: "data", dataUrl: ref, name: "历史参考图", ...dims });
            } else if (/^https?:\/\//i.test(ref)) {
              refs.push({ id: uid(), kind: "url", url: ref });
            }
          }
          if (typeof req.prompt === "string" && req.prompt) setPrompt(req.prompt);
          setParams((p) => ({
            ...p,
            imageModel: String(req._model ?? req.model ?? p.imageModel),
            aspectRatio:
              typeof req.aspect_ratio === "string" ? req.aspect_ratio : p.aspectRatio ?? DEFAULT_GROK_ASPECT,
            resolution:
              typeof req.resolution === "string" ? req.resolution : p.resolution ?? DEFAULT_GROK_RESOLUTION,
            quality: typeof req.quality === "string" ? req.quality : p.quality,
          }));
          if (refs.length) setImages(refs.slice(0, 5));
        } else if (imagesRequest) {
          const rawRefs = Array.isArray(req.images)
            ? (req.images as unknown[])
            : Array.isArray(req.image)
              ? (req.image as unknown[])
              : req.image && typeof req.image === "object"
                ? [req.image]
                : typeof req.image === "string"
                  ? [req.image]
                  : [];
          const refs: RefImage[] = [];
          for (const raw of rawRefs) {
            let ref = "";
            if (typeof raw === "string") ref = raw;
            else if (raw && typeof raw === "object") {
              const obj = raw as Record<string, unknown>;
              ref = String(obj.url ?? obj.image_url ?? obj.dataUrl ?? obj.data_url ?? "");
            }
            if (!ref) continue;
            if (ref.startsWith("asset://")) {
              const assetId = ref.slice("asset://".length);
              const blobRes = await fetch(`/api/assets/${assetId}`);
              if (!blobRes.ok) continue;
              const blob = await blobRes.blob();
              const dataUrl = await new Promise<string>((resolve) => {
                const r = new FileReader();
                r.onload = () => resolve(String(r.result));
                r.readAsDataURL(blob);
              });
              const dims = await imageDims(dataUrl);
              refs.push({ id: uid(), kind: "data", dataUrl, name: "历史参考图", ...dims });
            } else if (ref.startsWith("data:")) {
              const dims = await imageDims(ref);
              refs.push({ id: uid(), kind: "data", dataUrl: ref, name: "历史参考图", ...dims });
            } else if (/^https?:\/\//i.test(ref)) {
              refs.push({ id: uid(), kind: "url", url: ref });
            }
          }
          setParams((p) => ({
            ...p,
            imageModel: String(req.model ?? p.imageModel),
            action: refs.length > 0 ? "edit" : "generate",
            size: String(req.size ?? p.size),
            quality: String(req.quality ?? p.quality),
            background: (req.background as GenParams["background"]) ?? p.background,
            outputFormat: (req.output_format as GenParams["outputFormat"]) ?? p.outputFormat,
            outputCompression: Number(req.output_compression ?? p.outputCompression),
            moderation: (req.moderation as GenParams["moderation"]) ?? p.moderation,
            partialImages: 0,
            frameCount: req.frame_count !== undefined ? Number(req.frame_count) : p.frameCount,
            frameDurationMs: req.frame_duration_ms !== undefined ? Number(req.frame_duration_ms) : p.frameDurationMs,
          }));
          if (refs.length) setImages(refs);
        } else {
          const tool = (tools ?? [])[0] ?? {};
          setParams((p) => ({
            ...p,
            imageModel: String(tool.model ?? p.imageModel),
            action: (tool.action as GenParams["action"]) ?? p.action,
            size: String(tool.size ?? p.size),
            quality: String(tool.quality ?? p.quality),
            background: (tool.background as GenParams["background"]) ?? p.background,
            outputFormat: (tool.output_format as GenParams["outputFormat"]) ?? p.outputFormat,
            outputCompression: Number(tool.output_compression ?? p.outputCompression),
            moderation: (tool.moderation as GenParams["moderation"]) ?? p.moderation,
            partialImages: Number(tool.partial_images ?? p.partialImages),
          }));

          const input = req.input;
          const parts = Array.isArray(input)
            ? (((input[0] as Record<string, unknown>)?.content as Array<Record<string, unknown>>) ?? [])
            : [];
          const refs: RefImage[] = [];
          for (const part of parts) {
            const url = part.image_url;
            if (typeof url !== "string") continue;
            if (url.startsWith("asset://")) {
              const assetId = url.slice("asset://".length);
              const blobRes = await fetch(`/api/assets/${assetId}`);
              if (!blobRes.ok) continue;
              const blob = await blobRes.blob();
              const dataUrl = await new Promise<string>((resolve) => {
                const r = new FileReader();
                r.onload = () => resolve(String(r.result));
                r.readAsDataURL(blob);
              });
              const dims = await imageDims(dataUrl);
              refs.push({ id: uid(), kind: "data", dataUrl, name: "历史参考图", ...dims });
            } else {
              refs.push({ id: uid(), kind: "url", url });
            }
          }
          if (refs.length) setImages(refs);
        }

        // 把历史里的输出图直接显示在结果区，方便“复现”时对照
        const outputAssets = data.assets
          .filter((a) => a.role === "output")
          .map((a) => ({ id: a.id, url: `/api/assets/${a.id}`, mime: a.mime }));
        const outputCall = ((data.response?.output as Array<Record<string, unknown>> | undefined) ?? []).find(
          (item) => item.type === "image_generation_call",
        );
        if (outputAssets.length > 0) {
          // Gemini 历史里存了有序 parts；其它协议按输出资产顺序回放
          const storedParts = (data.response?.parts as Array<Record<string, unknown>> | undefined) ?? [];
          const parts: ResultPart[] =
            storedParts.length > 0
              ? storedParts.map((p) =>
                  p.type === "text"
                    ? ({ kind: "text", text: String(p.text ?? "") } as ResultPart)
                    : ({
                        kind: "image",
                        url: String(p.url ?? `/api/assets/${String(p.assetId ?? "")}`),
                        mime: (p.mimeType as string | null) ?? null,
                        assetId: (p.assetId as string | null) ?? null,
                      } as ResultPart),
                )
              : outputAssets.map((a) => ({ kind: "image", url: a.url, mime: a.mime, assetId: a.id }) as ResultPart);
          setResult({
            runId: data.run.id,
            text: parts
              .filter((p): p is Extract<ResultPart, { kind: "text" }> => p.kind === "text")
              .map((p) => p.text)
              .join("\n\n"),
            asset: outputAssets[0],
            revisedPrompt: (outputCall?.revised_prompt as string | null) ?? null,
            size: (outputCall?.size as string | null) ?? null,
            quality: (outputCall?.quality as string | null) ?? null,
            usage: data.usage ?? null,
            status: String(outputCall?.status ?? "completed"),
            remoteUrl: null,
            assets: outputAssets,
            parts,
            gemini: (data.response?.gemini as GenResult["gemini"]) ?? null,
          });
          setStatusText("已从历史载入结果");
        }
      } catch {
        /* 复现失败不阻塞页面 */
      }
    })();
  }, []);

  // ---------- 图层分解页交接：把选中的图层作为参考图带进来 ----------
  useEffect(() => {
    let pending: unknown = null;
    try {
      const raw = localStorage.getItem("studio.pendingRefs");
      if (raw) {
        localStorage.removeItem("studio.pendingRefs");
        pending = JSON.parse(raw);
      }
    } catch {
      pending = null;
    }
    if (!Array.isArray(pending) || pending.length === 0) return;
    let cancelled = false;
    void (async () => {
      const refs: RefImage[] = [];
      for (const id of pending.slice(0, 4)) {
        if (typeof id !== "string" || !id) continue;
        const res = await fetch(`/api/assets/${id}`);
        if (!res.ok) continue;
        const blob = await res.blob();
        const dataUrl = await new Promise<string>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.readAsDataURL(blob);
        });
        const dims = await imageDims(dataUrl);
        refs.push({ id: uid(), kind: "data", dataUrl, name: "图层素材", ...dims });
      }
      if (!cancelled && refs.length > 0) setImages((prev) => [...refs, ...prev].slice(0, 16));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (list.length === 0) return;
    const remaining = maxRefImages - images.length;
    if (remaining <= 0) {
      setError({
        message: grokMode ? `Grok 编辑最多 ${maxRefImages} 张参考图` : `参考图最多 ${maxRefImages} 张`,
        code: "too_many_images",
      });
      return;
    }
    if (list.length > remaining) {
      setError({
        message: `参考图最多 ${maxRefImages} 张，只添加了前 ${remaining} 张`,
        code: "too_many_images",
      });
    }
    const next: RefImage[] = [];
    for (const file of list.slice(0, remaining)) {
      try {
        const dataUrl = await fileToDataUrl(file);
        const dims = await imageDims(dataUrl);
        next.push({ id: uid(), kind: "data", dataUrl, name: file.name, ...dims });
      } catch {
        /* skip */
      }
    }
    setImages((prev) => [...prev, ...next].slice(0, maxRefImages));
  }

  async function addUrl() {
    const url = urlDraft.trim();
    if (!url) return;
    if (images.length >= maxRefImages) {
      setError({
        message: grokMode ? `Grok 编辑最多 ${maxRefImages} 张参考图` : `参考图最多 ${maxRefImages} 张`,
        code: "too_many_images",
      });
      return;
    }
    if (!/^https?:\/\//i.test(url) && !url.startsWith("data:image/")) {
      setError({ message: "图片 URL 需要以 http(s):// 开头，或直接上传本地文件", code: "invalid_image_url" });
      return;
    }
    const dims = await imageDims(url);
    const item: RefImage = { id: uid(), kind: "url", url, width: dims.width, height: dims.height };
    setImages((prev) => [...prev, item].slice(0, maxRefImages));
    setUrlDraft("");
  }

  function addFileId() {
    const id = fileIdDraft.trim();
    if (!id) return;
    if (images.length >= maxRefImages) {
      setError({ message: `参考图最多 ${maxRefImages} 张`, code: "too_many_images" });
      return;
    }
    if (!/^file-/.test(id)) {
      setError({ message: "file_id 通常以 file- 开头", code: "invalid_file_id" });
      return;
    }
    const item: RefImage = { id: uid(), kind: "file", fileId: id, name: id };
    setImages((prev) => [...prev, item].slice(0, maxRefImages));
    setFileIdDraft("");
  }

  const effectiveSize = sizeMode === "custom" ? customSize.trim() : params.size;
  const sizeIssue = sizeMode === "custom" ? validateCustomSize(customSize.trim()) : null;

  const payload: GeneratePayload = useMemo(
    () => ({
      model,
      prompt,
      provider: selectedId || undefined,
      images: images.map<ImageRef>((img) => {
        const meta = { name: img.name, width: img.width, height: img.height };
        if (img.kind === "url") return { kind: "url", url: img.url ?? "", ...meta };
        if (img.kind === "data") return { kind: "data", dataUrl: img.dataUrl ?? "", ...meta };
        return { kind: "file", fileId: img.fileId ?? "", ...meta };
      }),
      params: {
        ...params,
        size: effectiveSize,
        outputCompression: params.outputCompression,
      },
    }),
    [model, prompt, selectedId, images, params, effectiveSize],
  );

  const previewBody = useMemo(() => {
    try {
      if (geminiMode) return buildGeminiRequest(payload);
      if (grokMode) return buildGrokRequest(payload);
      if (openrouterMode) return buildOpenRouterRequest(payload);
      if (imagesMode) return buildImagesRequest(payload);
      return buildGenerateRequest({ ...payload, stream: params.partialImages > 0 });
    } catch {
      return null;
    }
  }, [geminiMode, grokMode, openrouterMode, imagesMode, payload, params.partialImages]);

  function resetResult() {
    setResult(null);
    setError(null);
    setPartial(null);
    setPartialCount(0);
    setTaskInfo(null);
    setStatusText("");
  }

  async function submit() {
    if (running) return;
    setError(null);
    if (!prompt.trim()) {
      setError({ message: "请先写提示词", code: "empty_prompt" });
      return;
    }
    if (geminiMode && images.some((img) => img.kind === "file")) {
      setError({
        message: "Gemini 供应商不支持 file_id 参考图：请移除该参考图，或改用图片 URL / 本地上传",
        code: "invalid_image_ref",
      });
      return;
    }
    if (geminiMode && (params.task ?? "auto") !== "auto") {
      if (!selectedProvider?.supports?.svgLayering) {
        setError({
          message: "分层 SVG 需要 Gemini 官方直连（兼容中转不支持 imageConfig.task）",
          code: "provider_unsupported",
        });
        return;
      }
      if (!modelSupportsGeminiTask(params.imageModel)) {
        setError({ message: "分层能力需要 gemini-nano-banana-3 模型", code: "model_unsupported" });
        return;
      }
    }
    if (grokMode && images.some((img) => img.kind === "file")) {
      setError({
        message: "Grok 供应商不支持 file_id 参考图：请移除该参考图，或改用图片 URL / 本地上传",
        code: "invalid_image_ref",
      });
      return;
    }
    if (grokMode && images.length > maxRefImages) {
      setError({ message: `Grok 编辑最多 ${maxRefImages} 张参考图`, code: "too_many_images" });
      return;
    }
    if (openrouterMode && images.some((img) => img.kind === "file")) {
      setError({
        message: "OpenRouter 不支持 file_id 参考图：请移除该参考图，或改用图片 URL / 本地上传",
        code: "invalid_image_ref",
      });
      return;
    }
    if (openrouterMode && images.length > 16) {
      setError({ message: "OpenRouter 最多支持 16 张参考图", code: "too_many_images" });
      return;
    }
    if (!geminiMode && !grokMode && sizeMode === "custom" && sizeIssue) {
      setError({ message: `自定义尺寸不合法：${sizeIssue}`, code: "invalid_size" });
      return;
    }
    resetResult();
    setRunning(true);
    setStatusText("正在提交…");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, stream: true }),
        signal: controller.signal,
      });

      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }

      const ctype = res.headers.get("content-type") ?? "";
      if (!res.ok || !res.body || !ctype.includes("text/event-stream")) {
        const data = (await res.json().catch(() => ({}))) as { error?: UiError };
        setError(data.error ?? { message: `请求失败（HTTP ${res.status}）`, code: `http_${res.status}` });
        setRunning(false);
        return;
      }

      setStatusText(imagesMode ? "已提交，等待异步任务…" : "已提交，等待生成…");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let lastTask: TaskInfo | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx !== -1) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          idx = buffer.indexOf("\n\n");
          const dataLine = chunk
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("");
          if (!dataLine) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(dataLine) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = String(evt.type ?? "");
          if (type === "start") {
            setStatusText(imagesMode ? "任务已创建，等待轮询…" : "生成中…");
          } else if (type === "progress") {
            // RightCode 兼容模式：异步任务的轮询进度（status 可能是 queued / in_progress / processing）
            const status = String(evt.status ?? "");
            const progressRaw = evt.progress;
            const info: TaskInfo = {
              taskId: String(evt.taskId ?? ""),
              status,
              progress: typeof progressRaw === "number" ? progressRaw : null,
            };
            lastTask = info;
            setTaskInfo(info);
            const statusLabel =
              status === "queued" ? "排队中" : status === "in_progress" || status === "processing" ? "生成中" : status || "生成中";
            const pct = info.progress !== null ? ` · ${Math.round(info.progress)}%` : "";
            const msg = String(evt.message ?? "").trim();
            setStatusText(`${statusLabel}${pct}${msg ? ` · ${msg}` : ""}`);
          } else if (type === "partial") {
            const b64 = String(evt.b64 ?? "");
            if (b64) {
              const mime = params.outputFormat === "jpeg" ? "jpeg" : params.outputFormat;
              setPartial(`data:image/${mime};base64,${b64}`);
              setPartialCount((n) => n + 1);
              setStatusText("实时预览中…");
            }
          } else if (type === "done") {
            setResult({
              runId: String(evt.runId ?? ""),
              text: String(evt.text ?? ""),
              asset: (evt.asset as GenResult["asset"]) ?? null,
              revisedPrompt: (evt.revisedPrompt as string | null) ?? null,
              size: (evt.size as string | null) ?? null,
              quality: (evt.quality as string | null) ?? null,
              usage: (evt.usage as UsageLike | null) ?? null,
              status: String(evt.status ?? "completed"),
              remoteUrl: (evt.remoteUrl as string | null | undefined) ?? null,
              taskId: lastTask?.taskId || null,
              provider:
                (evt.provider as GenResult["provider"]) ??
                (selectedProvider
                  ? { id: selectedProvider.id, label: selectedProvider.label, mode: selectedProvider.mode }
                  : null),
              gemini: (evt.gemini as GenResult["gemini"]) ?? null,
              grok: (evt.grok as GenResult["grok"]) ?? null,
              openrouter: (evt.openrouter as GenResult["openrouter"]) ?? null,
              assets: (evt.assets as GenResult["assets"]) ?? null,
              parts: (evt.parts as GenResult["parts"]) ?? null,
            });
            setTaskInfo(null);
            setStatusText("完成");
          } else if (type === "error") {
            setError(evt.error as UiError);
            setTaskInfo(null);
            setStatusText("失败");
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setStatusText("已取消");
      } else {
        setError({ message: (err as Error).message, code: "network_error" });
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }

  function cancel() {
    abortRef.current?.abort();
    setRunning(false);
    setTaskInfo(null);
    setStatusText("已取消");
  }

  async function download() {
    if (!result?.asset) return;
    const res = await fetch(result.asset.url);
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ext = result.asset.mime === "image/jpeg" ? "jpg" : result.asset.mime.split("/")[1] ?? "png";
    a.href = url;
    a.download = `studio-${result.runId.slice(0, 8)}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** 一次请求多张图时打包下载（复用 /api/assets/zip） */
  async function downloadAll() {
    const files = (result?.assets ?? []).map((a, i) => ({
      assetId: a.id,
      name: `${i === 0 && result?.gemini?.task === "layer_decomposition" ? "layer-0-background" : `image-${i + 1}`}`,
    }));
    if (files.length === 0) return;
    const res = await fetch("/api/assets/zip", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files, filename: `studio-${result!.runId.slice(0, 8)}` }),
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `studio-${result!.runId.slice(0, 8)}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Gemini 用官方单价（图像 $30/M、文本+思考 $7.5/M、输入 $1.5/M）；其它供应商沿用可编辑的默认单价
  const priceSet = geminiMode ? GEMINI_IMAGE_PRICES : prices;
  const cost = result?.usage ? imageGenCost(result.usage, priceSet) : null;
  // 优先按服务端返回的有序 parts 渲染（交错图文 / 分层 SVG）；旧协议回退到单图
  const resultParts: ResultPart[] = useMemo(() => {
    if (partial) return [{ kind: "image", url: partial }];
    if (result?.parts && result.parts.length > 0) return result.parts;
    const url = result?.asset?.url ?? result?.remoteUrl ?? null;
    if (!url) return [];
    return [{ kind: "image", url, mime: result?.asset?.mime ?? null, assetId: result?.asset?.id ?? null }];
  }, [partial, result]);
  // 模型选项按当前供应商：provider.models / provider.mainlineModels，旧服务端回退 catalog
  const providerImageModels = selectedProvider?.models?.length
    ? selectedProvider.models
    : geminiMode
      ? GEMINI_FALLBACK_MODELS
      : grokMode
        ? GROK_FALLBACK_MODELS
        : openrouterMode
          ? OPENROUTER_FALLBACK_MODELS
          : catalog?.image ?? [];
  const providerMainlineModels = selectedProvider?.mainlineModels?.length
    ? selectedProvider.mainlineModels
    : catalog?.mainline ?? [];
  const imageOptions = providerImageModels.length ? providerImageModels : [NEXT_IMAGE_HOST];
  const mainlineOptions = providerMainlineModels.length ? providerMainlineModels : [DEFAULT_MODEL];
  const outputFormatOptions = imagesMode ? OUTPUT_FORMATS.filter((f) => f !== "svg") : OUTPUT_FORMATS;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">
            {geminiMode
              ? "Gemini · Nano Banana"
              : grokMode
                ? "Grok · xAI Images"
                : openrouterMode
                  ? "OpenRouter · 聚合图像模型"
                  : imagesMode
                    ? "RightCode 兼容 · 异步任务"
                    : "OpenAI · image_generation"}
          </div>
          <h1 className="page-title">生成 / 编辑图像</h1>
          <p className="page-sub">
            {geminiMode ? (
              <>
                Gemini 图像生成：用 <span className="mono">aspectRatio</span> /{" "}
                <span className="mono">imageSize</span> 控制画幅，参考图走 <span className="mono">inline_data</span>（URL 由服务端先下载）。
              </>
            ) : grokMode ? (
              <>
                Grok（xAI）同步生图：用 <span className="mono">aspectRatio</span> /{" "}
                <span className="mono">resolution</span> / <span className="mono">quality</span> 控制画幅；编辑时参考图最多 5 张。
              </>
            ) : openrouterMode ? (
              <>
                OpenRouter（聚合）：统一 Images API，同步返回 <span className="mono">b64_json</span>；支持 60+ 图像模型，
                画幅 / 尺寸档 / 质量按模型能力生效。
              </>
            ) : imagesMode ? (
              <>
                提交任务 → 轮询 <span className="mono">task_id</span> → 取图片 URL；支持多参考图编辑；2.6 模型支持 GIF。
              </>
            ) : (
              <>
                主模型决定理解与改写，<span className="mono">tools[].model</span> 决定画图。支持参考图编辑、实时过程图与完整参数面板。
              </>
            )}
          </p>
        </div>
        <div className="row wrap">
          <span className="badge">{catalog?.source === "api" ? "模型目录已同步" : "模型目录（离线兜底）"}</span>
          {providerLoading ? (
            <span className="badge">
              <span className="spinner" />
              正在检测供应商…
            </span>
          ) : providerError ? (
            <span className="badge badge-danger">{providerError}</span>
          ) : null}
          <span className="badge badge-info mono">{endpoint}</span>
        </div>
      </header>

      {providerLoading ? (
        <div className="hint" style={{ marginBottom: 18 }}>
          正在检测供应商…
        </div>
      ) : noProviders ? (
        <div className="row wrap" style={{ marginBottom: 18, gap: 8 }}>
          <span className="badge badge-warn">还没有配置生图供应商</span>
          <span className="hint">先到</span>
          <Link className="btn btn-sm" href="/providers">
            供应商页面
          </Link>
          <span className="hint">添加一个（协议 / base / API Key 存在 SQLite），再回来生成。</span>
        </div>
      ) : providerError ? (
        <div className="row wrap" style={{ marginBottom: 18, gap: 8 }}>
          <span className="badge badge-danger">供应商检测失败</span>
          <span className="hint">{providerError}</span>
        </div>
      ) : noOnlineProvider ? (
        <div className="row wrap" style={{ marginBottom: 18, gap: 8 }}>
          <span className="badge badge-warn">没有在线的生图供应商</span>
          <span className="hint">当前没有在线的生图供应商，提交会失败。</span>
        </div>
      ) : null}

      <div className="split">
        {/* ------------------------------ 左：控制区 ------------------------------ */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">提示词</h2>
              <span className="badge">{prompt.length.toLocaleString()} / 32,000</span>
            </div>
            <div className="panel-body">
              <textarea
                className="textarea"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="描述你想要的画面；有参考图时描述要改什么。"
                rows={5}
                maxLength={32000}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
              <div className="row wrap" style={{ marginTop: 10 }}>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setPrompt(ex)}
                    title="填入示例"
                    style={{ maxWidth: 230, overflow: "hidden", textOverflow: "ellipsis" }}
                  >
                    {ex.length > 22 ? `${ex.slice(0, 22)}…` : ex}
                  </button>
                ))}
              </div>
              <div className="hint" style={{ marginTop: 8 }}>
                按 <span className="mono">Ctrl/⌘ + Enter</span> 快速生成
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                参考图 <span className="badge">{images.length} / {maxRefImages}</span>
              </h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => fileInput.current?.click()}
                disabled={images.length >= maxRefImages}
              >
                上传本地图片
              </button>
            </div>
            <div className="panel-body">
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />

              {images.length > 0 ? (
                <div className="thumbs" style={{ marginBottom: 12 }}>
                  {images.map((img) => (
                    <div className="thumb-wrap" key={img.id} title={img.name ?? img.url ?? img.fileId}>
                      {img.kind === "url" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={img.url} alt={img.name ?? "参考图"} />
                      ) : img.kind === "data" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={img.dataUrl} alt={img.name ?? "参考图"} />
                      ) : (
                        <div style={{ display: "grid", placeItems: "center", height: "100%", fontSize: 10 }} className="mono">
                          FILE ID
                        </div>
                      )}
                      <button
                        type="button"
                        className="thumb-remove"
                        onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                        aria-label="移除"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input mono"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void addUrl();
                    }
                  }}
                  placeholder="https://… 图片 URL"
                />
                <button type="button" className="btn" onClick={() => void addUrl()} disabled={!urlDraft.trim()}>
                  添加
                </button>
              </div>
              {imagesMode || geminiMode || grokMode || openrouterMode ? null : (
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <input
                    className="input mono"
                    value={fileIdDraft}
                    onChange={(e) => setFileIdDraft(e.target.value)}
                    placeholder="file-… 已有 File ID（可选）"
                  />
                  <button type="button" className="btn" onClick={addFileId} disabled={!fileIdDraft.trim()}>
                    添加
                  </button>
                </div>
              )}
              <div className="hint" style={{ marginTop: 10 }}>
                {grokMode ? (
                  <>
                    Grok 编辑最多 5 张参考图，多图时提示词用 <span className="mono">{"<IMAGE_0>"}</span>、
                    <span className="mono">{"<IMAGE_1>"}</span> 指代；不支持 file_id。
                  </>
                ) : openrouterMode ? (
                  <>
                    OpenRouter 编辑用 <span className="mono">input_references</span>；支持参考图的模型以官方 catalog 为准，不支持
                    file_id（最多 16 张）。
                  </>
                ) : geminiMode ? (
                  <>
                    参考图会作为 <span className="mono">inline_data</span> 内联（data URL 直传；公网 URL 由服务端先下载再内联）；Gemini
                    不支持 file_id 参考图。
                  </>
                ) : imagesMode ? (
                  <>
                    参考图以 JSON 传图：<span className="mono">data URL</span> 或公网 <span className="mono">URL</span>；有参考图自动走{" "}
                    <span className="mono">/images/edits</span>。
                  </>
                ) : (
                  <>
                    参考图会作为 <span className="mono">input_image</span> 传给模型。有参考图时 <span className="mono">action</span>{" "}
                    会自动落到 edit。
                  </>
                )}
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">生成参数</h2>
              <div className="row wrap" style={{ gap: 8, justifyContent: "flex-end" }}>
                <span className="badge mono">{params.imageModel}</span>
              </div>
            </div>
            <div className="panel-body">
              <div className="hint" style={{ marginBottom: 16 }}>
                供应商在右上角切换（当前：
                <span className="mono">
                  {selectedProvider ? `${selectedProvider.label} · ${providerModeLabel(selectedProvider.mode)}` : "未选择"}
                </span>
                ）。
              </div>

              {geminiMode || grokMode || openrouterMode ? null : imagesMode ? (
                <div className="field" style={{ marginTop: 16 }}>
                  <label className="label">
                    主模型 <span className="opt">兼容接口不需要</span>
                  </label>
                  <div className="hint">
                    兼容接口不需要主模型：请求直接发往 图像模型 + 端点 <span className="mono">{endpoint}</span>。
                  </div>
                  {catalogError ? <div className="hint">模型目录获取失败：{catalogError}</div> : null}
                </div>
              ) : (
                <div className="field" style={{ marginTop: 16 }}>
                  <label className="label" htmlFor="mainline">
                    主模型 <span className="opt">{selectedProvider?.label ?? "OpenAI"} 的 model</span>
                  </label>
                  <select id="mainline" className="select mono" value={model} onChange={(e) => setModel(e.target.value)}>
                    {mainlineOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    {mainlineOptions.includes(model) ? null : <option value={model}>{model}</option>}
                  </select>
                  {catalogError ? <div className="hint">模型目录获取失败：{catalogError}</div> : null}
                </div>
              )}

              <div
                className="grid-2"
                style={{
                  marginTop: 16,
                  // 没有 action 字段时让图像模型独占整行，避免 slug 被截断
                  gridTemplateColumns: imagesMode || geminiMode || grokMode || openrouterMode ? "1fr" : undefined,
                }}
              >
                <div className="field">
                  <label className="label" htmlFor="imageModel">
                    图像模型{" "}
                    <span className="opt">
                      {geminiMode ? "Gemini 的 model" : grokMode ? "Grok 的 model" : openrouterMode ? "OpenRouter 的 model" : imagesMode ? "请求里的 model" : "tools[].model"}
                    </span>
                  </label>
                  <select
                    id="imageModel"
                    className="select mono"
                    value={params.imageModel}
                    onChange={(e) => setParams((p) => ({ ...p, imageModel: e.target.value }))}
                  >
                    {imageOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    {imageOptions.includes(params.imageModel) ? null : <option value={params.imageModel}>{params.imageModel}</option>}
                  </select>
                </div>
                {imagesMode || geminiMode || grokMode || openrouterMode ? null : (
                  <div className="field">
                    <label className="label" htmlFor="action">
                      action
                    </label>
                    <select
                      id="action"
                      className="select mono"
                      value={params.action}
                      onChange={(e) => setParams((p) => ({ ...p, action: e.target.value as GenParams["action"] }))}
                    >
                      <option value="auto">auto</option>
                      <option value="generate">generate</option>
                      <option value="edit">edit</option>
                    </select>
                  </div>
                )}
              </div>

              {geminiMode ? (
                <>
                  <div className="grid-2" style={{ marginTop: 16 }}>
                    <div className="field">
                      <label className="label" htmlFor="geminiTask">
                        Gemini 任务 task
                      </label>
                      <select
                        id="geminiTask"
                        className="select mono"
                        value={params.task ?? "auto"}
                        disabled={!selectedProvider?.supports?.svgLayering}
                        onChange={(e) => {
                          const task = e.target.value as GenParams["task"];
                          setParams((p) => ({
                            ...p,
                            task,
                            // 分层 SVG 默认 1K，标准出图回到 2K
                            imageSize: task === "svg_layering" ? "1K" : "2K",
                          }));
                        }}
                      >
                        {GEMINI_TASK_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <div className="hint">
                        {selectedProvider?.supports?.svgLayering
                          ? "分层 SVG 返回 image/svg+xml + 预览 PNG，文字与图层可编辑；需要 nano-banana-3。图层分解在独立页面「图层分解」。"
                          : "当前供应商不支持分层 SVG：需要 Gemini 官方直连（兼容中转不支持 imageConfig.task）。"}
                      </div>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="geminiThinking">
                        思考档位 thinkingLevel
                      </label>
                      <select
                        id="geminiThinking"
                        className="select mono"
                        value={params.thinkingLevel ?? "medium"}
                        onChange={(e) =>
                          setParams((p) => ({ ...p, thinkingLevel: e.target.value as GenParams["thinkingLevel"] }))
                        }
                      >
                        {GEMINI_THINKING_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <div className="hint">thinking token 照常计费；复杂排版 / 分层用 high</div>
                    </div>
                  </div>
                  {params.task === "svg_layering" ? (
                    <div className="hint" style={{ marginTop: 10 }}>
                      分层 SVG 单轮专用：不支持多轮对话与 Google 搜索接地；返回的 SVG 会引用 Google Fonts 字体，离线打开可能字体回退。
                    </div>
                  ) : null}
                  <div className="grid-2" style={{ marginTop: 16 }}>
                    <div className="field">
                      <label className="label" htmlFor="aspectRatio">
                        宽高比 aspectRatio
                      </label>
                      <select
                        id="aspectRatio"
                        className="select mono"
                        value={params.aspectRatio ?? "1:1"}
                        onChange={(e) => setParams((p) => ({ ...p, aspectRatio: e.target.value }))}
                      >
                        {GEMINI_ASPECT_RATIOS.map((ratio) => (
                          <option key={ratio} value={ratio}>
                            {ratio}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="imageSize">
                        分辨率 imageSize
                      </label>
                      <select
                        id="imageSize"
                        className="select mono"
                        value={params.imageSize ?? "2K"}
                        onChange={(e) => setParams((p) => ({ ...p, imageSize: e.target.value }))}
                      >
                        {GEMINI_IMAGE_SIZES.map((size) => (
                          <option key={size} value={size}>
                            {size}
                          </option>
                        ))}
                      </select>
                      <div className="hint">8K 仅部分模型支持，4K+ 更慢更贵</div>
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 16 }}>
                    <label className="label" htmlFor="geminiBackground">
                      背景 background
                    </label>
                    <select
                      id="geminiBackground"
                      className="select mono"
                      value={params.background === "transparent" ? "transparent" : "auto"}
                      disabled={(params.task ?? "auto") !== "auto"}
                      onChange={(e) =>
                        setParams((p) => ({ ...p, background: e.target.value as GenParams["background"] }))
                      }
                    >
                      <option value="auto">auto</option>
                      <option value="transparent">transparent</option>
                    </select>
                    <div className="hint">
                      {(params.task ?? "auto") !== "auto"
                        ? "分层任务固定按 auto 发送（图层分解的透明由各图层自带 alpha 决定）"
                        : "transparent 生成原生透明 PNG（Banana 3 支持）"}
                    </div>
                  </div>
                </>
              ) : grokMode ? (
                <>
                  <div className="grid-2" style={{ marginTop: 16 }}>
                    <div className="field">
                      <label className="label" htmlFor="grokAspectRatio">
                        宽高比 aspectRatio
                      </label>
                      <select
                        id="grokAspectRatio"
                        className="select mono"
                        value={params.aspectRatio ?? DEFAULT_GROK_ASPECT}
                        onChange={(e) => setParams((p) => ({ ...p, aspectRatio: e.target.value }))}
                      >
                        {XAI_ASPECT_RATIOS.map((ratio) => (
                          <option key={ratio} value={ratio}>
                            {ratio}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="grokResolution">
                        分辨率 resolution
                      </label>
                      <select
                        id="grokResolution"
                        className="select mono"
                        value={params.resolution ?? DEFAULT_GROK_RESOLUTION}
                        onChange={(e) => setParams((p) => ({ ...p, resolution: e.target.value }))}
                      >
                        {XAI_RESOLUTIONS.map((resolution) => (
                          <option key={resolution} value={resolution}>
                            {resolution}
                          </option>
                        ))}
                      </select>
                      <div className="hint">1.5k / 2k 更贵</div>
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 16 }}>
                    <label className="label" htmlFor="grokQuality">
                      质量 quality
                    </label>
                    <select
                      id="grokQuality"
                      className="select mono"
                      value={(XAI_QUALITIES as readonly string[]).includes(params.quality) ? params.quality : "auto"}
                      onChange={(e) => setParams((p) => ({ ...p, quality: e.target.value }))}
                    >
                      {XAI_QUALITIES.map((q) => (
                        <option key={q} value={q}>
                          {q}
                        </option>
                      ))}
                    </select>
                    <div className="hint">仅 grok-imagine-image-2.0 支持</div>
                  </div>
                </>
              ) : openrouterMode ? (
                <>
                  <div className="grid-2" style={{ marginTop: 16 }}>
                    <div className="field">
                      <label className="label" htmlFor="openrouterAspectRatio">
                        宽高比 aspectRatio
                      </label>
                      <select
                        id="openrouterAspectRatio"
                        className="select mono"
                        value={params.aspectRatio ?? "auto"}
                        onChange={(e) => setParams((p) => ({ ...p, aspectRatio: e.target.value }))}
                      >
                        {OPENROUTER_ASPECT_RATIOS.map((ratio) => (
                          <option key={ratio} value={ratio}>
                            {ratio}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="openrouterSize">
                        尺寸档 size
                      </label>
                      <select
                        id="openrouterSize"
                        className="select mono"
                        value={params.imageSize ?? DEFAULT_OPENROUTER_SIZE}
                        onChange={(e) => setParams((p) => ({ ...p, imageSize: e.target.value }))}
                      >
                        {OPENROUTER_SIZE_TIERS.map((tier) => (
                          <option key={tier} value={tier}>
                            {tier}
                          </option>
                        ))}
                      </select>
                      <div className="hint">各模型支持的尺寸档不同，以官方 catalog 为准</div>
                    </div>
                  </div>
                  <div className="grid-3" style={{ marginTop: 16 }}>
                    <div className="field">
                      <label className="label" htmlFor="openrouterQuality">
                        质量 quality
                      </label>
                      <select
                        id="openrouterQuality"
                        className="select mono"
                        value={
                          (OPENROUTER_QUALITIES as readonly string[]).includes(params.quality)
                            ? params.quality
                            : "auto"
                        }
                        onChange={(e) => setParams((p) => ({ ...p, quality: e.target.value }))}
                      >
                        {OPENROUTER_QUALITIES.map((q) => (
                          <option key={q} value={q}>
                            {q}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="openrouterFormat">
                        格式 output_format
                      </label>
                      <select
                        id="openrouterFormat"
                        className="select mono"
                        value={
                          (OPENROUTER_OUTPUT_FORMATS as readonly string[]).includes(params.outputFormat)
                            ? params.outputFormat
                            : "png"
                        }
                        onChange={(e) =>
                          setParams((p) => ({ ...p, outputFormat: e.target.value as GenParams["outputFormat"] }))
                        }
                      >
                        {OPENROUTER_OUTPUT_FORMATS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="openrouterBackground">
                        背景 background
                      </label>
                      <select
                        id="openrouterBackground"
                        className="select mono"
                        value={params.background}
                        onChange={(e) =>
                          setParams((p) => ({ ...p, background: e.target.value as GenParams["background"] }))
                        }
                      >
                        <option value="auto">auto</option>
                        <option value="transparent">transparent</option>
                        <option value="opaque">opaque</option>
                      </select>
                      <div className="hint">透明是否生效取决于模型</div>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid-2" style={{ marginTop: 16 }}>
                    <div className="field">
                      <label className="label" htmlFor="sizeMode">
                    尺寸
                  </label>
                  <select
                    id="sizeMode"
                    className="select"
                    value={sizeMode === "custom" ? "custom" : params.size}
                    onChange={(e) => {
                      if (e.target.value === "custom") {
                        setSizeMode("custom");
                        setCustomSize(params.size === "auto" ? "1536x864" : params.size);
                      } else {
                        setSizeMode("preset");
                        setParams((p) => ({ ...p, size: e.target.value }));
                      }
                    }}
                  >
                    {SIZE_PRESETS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                    <option value="custom">自定义 WxH…</option>
                  </select>
                  {sizeMode === "custom" ? (
                    <>
                      <input
                        className="input mono"
                        value={customSize}
                        onChange={(e) => setCustomSize(e.target.value)}
                        placeholder="1536x864"
                      />
                      <div className="hint" style={{ color: sizeIssue ? "var(--danger)" : undefined }}>
                        {sizeIssue ?? "宽高需被 16 整除、比例 1:3～3:1、总像素 655,360～8,294,400"}
                      </div>
                    </>
                  ) : null}
                </div>
                <div className="field">
                  <label className="label" htmlFor="quality">
                    quality
                  </label>
                  <select
                    id="quality"
                    className="select mono"
                    value={params.quality}
                    onChange={(e) => setParams((p) => ({ ...p, quality: e.target.value }))}
                  >
                    {QUALITY_OPTIONS.map((q) => (
                      <option key={q} value={q}>
                        {q}
                      </option>
                    ))}
                  </select>
                  <div className="hint">xhigh / max 只有 2.5 / 2.6 模型支持</div>
                </div>
              </div>

              <div className="grid-3" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="background">
                    background
                  </label>
                  <select
                    id="background"
                    className="select mono"
                    value={params.background}
                    onChange={(e) => setParams((p) => ({ ...p, background: e.target.value as GenParams["background"] }))}
                  >
                    <option value="auto">auto</option>
                    <option value="opaque">opaque</option>
                    {imagesMode ? null : <option value="transparent">transparent</option>}
                  </select>
                  {imagesMode ? <div className="hint">兼容接口不支持 transparent</div> : null}
                </div>
                <div className="field">
                  <label className="label" htmlFor="format">
                    output_format
                  </label>
                  <select
                    id="format"
                    className="select mono"
                    value={params.outputFormat}
                    onChange={(e) => setParams((p) => ({ ...p, outputFormat: e.target.value as GenParams["outputFormat"] }))}
                  >
                    {outputFormatOptions.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                  {imagesMode ? <div className="hint">兼容接口暂无 SVG，会返回 PNG</div> : null}
                </div>
                <div className="field">
                  <label className="label" htmlFor="moderation">
                    moderation
                  </label>
                  <select
                    id="moderation"
                    className="select mono"
                    value={params.moderation}
                    onChange={(e) => setParams((p) => ({ ...p, moderation: e.target.value as GenParams["moderation"] }))}
                  >
                    <option value="auto">auto</option>
                    <option value="low">low</option>
                  </select>
                </div>
              </div>

              <div className="grid-2" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="compression">
                    output_compression <span className="opt">{params.outputCompression}</span>
                  </label>
                  <input
                    id="compression"
                    type="range"
                    min={0}
                    max={100}
                    value={params.outputCompression}
                    disabled={params.outputFormat !== "jpeg" && params.outputFormat !== "webp"}
                    onChange={(e) => setParams((p) => ({ ...p, outputCompression: Number(e.target.value) }))}
                    style={{ accentColor: "var(--accent)" }}
                  />
                  <div className="hint">仅 jpeg / webp 生效</div>
                </div>
                <div className="field">
                  {imagesMode ? (
                    <>
                      <label className="label">
                        过程图 partial_images <span className="opt">不支持</span>
                      </label>
                      <div className="hint">兼容接口不支持过程图</div>
                    </>
                  ) : (
                    <>
                      <label className="label">
                        过程图 partial_images <span className="opt">{params.partialImages}</span>
                      </label>
                      <div className="tabs">
                        {[0, 1, 2, 3].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={`tab${params.partialImages === n ? " active" : ""}`}
                            onClick={() => setParams((p) => ({ ...p, partialImages: n }))}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                      <div className="hint">每张过程图会在流式事件里返回，实时显示在右侧</div>
                    </>
                  )}
                </div>
              </div>
              {params.outputFormat === "gif" ? (
                <div className="grid-2" style={{ marginTop: 16 }}>
                  <div className="field">
                    <label className="label" htmlFor="frameCount">
                      frame_count <span className="opt">2–16，GIF 专用</span>
                    </label>
                    <input
                      id="frameCount"
                      className="input mono"
                      type="number"
                      min={2}
                      max={16}
                      value={params.frameCount ?? 9}
                      onChange={(e) => setParams((p) => ({ ...p, frameCount: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="frameDuration">
                      frame_duration_ms
                    </label>
                    <input
                      id="frameDuration"
                      className="input mono"
                      type="number"
                      min={20}
                      max={2000}
                      step={10}
                      value={params.frameDurationMs ?? 200}
                      onChange={(e) => setParams((p) => ({ ...p, frameDurationMs: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="hint" style={{ gridColumn: "1 / -1" }}>
                    {imagesMode
                      ? "GIF 仅 2.6 模型支持；不支持过程图与自定义压缩；帧尺寸 × 帧数不能超过 3840px 画布，1024×1024 建议只用 2–4 帧。"
                      : "GIF 不支持过程图与自定义压缩；帧尺寸 × 帧数不能超过 3840px 画布，1024×1024 建议只用 2–4 帧。"}
                  </div>
                </div>
              ) : null}
                </>
              )}
            </div>
          </section>

          <details className="panel" open={showPrices} onToggle={(e) => setShowPrices((e.target as HTMLDetailsElement).open)}>
            <summary
              style={{
                cursor: "pointer",
                padding: "14px 20px",
                fontSize: 13,
                fontWeight: 600,
                listStyle: "none",
              }}
            >
              费用单价（可编辑，用于估算）
            </summary>
            <div className="panel-body" style={{ paddingTop: 0 }}>
              <div className="grid-3">
                {(
                  [
                    ["imageOutputPerM", "图像输出 $/M"],
                    ["imageInputPerM", "图像输入 $/M"],
                    ["textInputPerM", "文本输入 $/M"],
                  ] as const
                ).map(([key, label]) => (
                  <div className="field" key={key}>
                    <label className="label">{label}</label>
                    <input
                      className="input mono"
                      type="number"
                      step="0.01"
                      min={0}
                      value={prices[key]}
                      onChange={(e) => setPrices((p) => ({ ...p, [key]: Number(e.target.value) }))}
                    />
                  </div>
                ))}
              </div>
              <div className="hint" style={{ marginTop: 10 }}>
                默认值取自文档公开单价（GPT-Image-2.5 档位）。文档没有给出每尺寸/每质量的输出 token 表，所以费用按真实响应的 usage
                token 计算，属于估算。
                {geminiMode ? " Gemini 模式使用官方固定单价：图像 $30/M、文本与思考 $7.5/M、输入 $1.5/M（不受这里编辑影响）。" : ""}
              </div>
            </div>
          </details>

          <div className="row" style={{ gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => void submit()}
              disabled={running || noProviders}
            >
              {running ? (
                <>
                  <span className="spinner" /> {statusText || "生成中…"}
                </>
              ) : (
                <>生成图像</>
              )}
            </button>
            {running ? (
              <button type="button" className="btn" onClick={cancel}>
                取消
              </button>
            ) : null}
          </div>
        </div>

        {/* ------------------------------ 右：结果区 ------------------------------ */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                结果
                {result ? <span className="badge badge-ok">completed</span> : running ? <span className="badge badge-info">running</span> : null}
              </h2>
              <div className="row" style={{ gap: 8 }}>
                {result ? <Link className="badge" href={`/history?highlight=${result.runId}`}>已存入历史</Link> : null}
              </div>
            </div>
            <div className="panel-body">
              {resultParts.length > 0 ? (
                <ResultParts parts={resultParts} />
              ) : (
                <div className="image-stage">
                  <div className="empty" style={{ padding: 24 }}>
                    <div className="empty-icon">
                      <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
                        <rect x="3" y="3" width="18" height="18" rx="3" />
                        <circle cx="8.5" cy="8.5" r="1.6" />
                        <path d="M21 15.5 16.5 11 7 20.5" />
                      </svg>
                    </div>
                    {running ? statusText || "生成中…" : "还没有结果：写提示词后点“生成图像”"}
                  </div>
                </div>
              )}

              {running || partial ? (
                <div className="row" style={{ marginTop: 12, gap: 10 }}>
                  {running ? <span className="spinner" /> : null}
                  <span className="hint">
                    {statusText}
                    {partialCount > 0 ? ` · 已收到 ${partialCount} 张过程图` : ""}
                  </span>
                </div>
              ) : null}

              {taskInfo ? (
                <div className="row wrap" style={{ marginTop: 10, gap: 8 }}>
                  {taskInfo.taskId ? <span className="badge mono">task {shortTaskId(taskInfo.taskId)}</span> : null}
                  <span className="tag">{taskInfo.status || "processing"}</span>
                  {taskInfo.progress !== null ? <span className="tag">{Math.round(taskInfo.progress)}%</span> : null}
                </div>
              ) : null}

              {result ? (
                <div className="row wrap" style={{ marginTop: 14, gap: 8 }}>
                  {(result.assets?.length ?? 0) > 1 ? (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void downloadAll()}>
                      打包下载 {result.assets!.length} 张
                    </button>
                  ) : result.asset ? (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void download()}>
                      下载图片
                    </button>
                  ) : null}
                  {result.asset ? (
                    <CopyButton text={result.asset.url} label="复制图片链接" />
                  ) : result.remoteUrl ? (
                    <CopyButton text={result.remoteUrl} label="复制图片链接" />
                  ) : null}
                  {result.remoteUrl && !result.asset ? (
                    <a className="btn btn-sm" href={result.remoteUrl} target="_blank" rel="noreferrer">
                      在新标签页打开
                    </a>
                  ) : null}
                  {result.gemini?.task === "layer_decomposition" ? (
                    <Link className="btn btn-sm" href="/layers">
                      图层分解页
                    </Link>
                  ) : null}
                  <button type="button" className="btn btn-sm" onClick={() => void submit()} disabled={running}>
                    再生成一次
                  </button>
                  <Link className="btn btn-sm" href={`/history?highlight=${result.runId}`}>
                    查看历史记录
                  </Link>
                </div>
              ) : null}
            </div>

            {result ? (
              <div className="panel-foot">
                <div className="row wrap" style={{ gap: 8 }}>
                  {result.size && !geminiMode && !grokMode && !openrouterMode ? (
                    <span className="tag">{result.size}</span>
                  ) : null}
                  {result.quality && !openrouterMode ? <span className="tag">quality: {result.quality}</span> : null}
                  {geminiMode || result.gemini ? (
                    <>
                      <span className="tag">aspectRatio: {result.gemini?.aspectRatio ?? params.aspectRatio ?? "1:1"}</span>
                      <span className="tag">imageSize: {result.gemini?.imageSize ?? params.imageSize ?? "2K"}</span>
                      {result.gemini?.task && result.gemini.task !== "auto" ? (
                        <span className="tag">task: {result.gemini.task}</span>
                      ) : null}
                      {result.gemini?.layers ? <span className="tag">{result.gemini.layers} 层</span> : null}
                      {(result.assets?.length ?? 0) > 1 ? <span className="tag">{result.assets!.length} 张图</span> : null}
                    </>
                  ) : null}
                  {openrouterMode || result.openrouter ? (
                    <>
                      <span className="tag">model: {result.openrouter?.model ?? params.imageModel}</span>
                      <span className="tag">
                        aspectRatio: {result.openrouter?.aspectRatio ?? params.aspectRatio ?? "auto"}
                      </span>
                      <span className="tag">
                        size: {result.openrouter?.size ?? params.imageSize ?? DEFAULT_OPENROUTER_SIZE}
                      </span>
                      {result.openrouter?.quality ? (
                        <span className="tag">quality: {result.openrouter.quality}</span>
                      ) : null}
                      {typeof result.openrouter?.costUsd === "number" ? (
                        <span className="tag">${result.openrouter.costUsd.toFixed(4)}</span>
                      ) : null}
                    </>
                  ) : null}
                  {grokMode || result.grok ? (
                    <>
                      <span className="tag">
                        aspectRatio: {result.grok?.aspectRatio ?? params.aspectRatio ?? DEFAULT_GROK_ASPECT}
                      </span>
                      <span className="tag">
                        resolution: {result.grok?.resolution ?? params.resolution ?? DEFAULT_GROK_RESOLUTION}
                      </span>
                      {typeof result.grok?.costUsd === "number" ? (
                        <span className="tag">${result.grok.costUsd.toFixed(4)}</span>
                      ) : null}
                    </>
                  ) : null}
                  {result.provider?.label ? (
                    <span className="tag">
                      供应商: {result.provider.label}
                      {result.provider.mode ? ` · ${providerModeLabel(result.provider.mode)}` : ""}
                    </span>
                  ) : null}
                  <span className="tag">{params.imageModel}</span>
                  {geminiMode ? (
                    <span className="tag">Gemini 模式</span>
                  ) : grokMode ? (
                    <span className="tag">Grok 模式</span>
                  ) : openrouterMode ? (
                    <span className="tag">OpenRouter 模式</span>
                  ) : imagesMode ? (
                    <span className="tag">RightCode 兼容模式</span>
                  ) : null}
                  {result.taskId ? <span className="tag mono">task {shortTaskId(result.taskId)}</span> : null}
                </div>
                <span className="hint mono">{result.runId.slice(0, 8)}</span>
              </div>
            ) : null}
          </section>

          {error ? <ErrorPanel error={error} /> : null}

          {result ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">用量与费用</h2>
                <span className="badge">估算</span>
              </div>
              <div className="panel-body">
                <div className="stats" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
                  <div className="stat">
                    <div className="stat-label">图像输出 tokens</div>
                    <div className="stat-value">{int(cost?.imageOutputTokens)}</div>
                    <div className="stat-sub">{result.usage ? "" : "响应未返回 usage"}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">估算费用</div>
                    <div className="stat-value">{usd(cost?.usd)}</div>
                    <div className="stat-sub">
                      按 {usd(priceSet.imageOutputPerM)} / M 图像输出 token{geminiMode ? " + 文本/思考 $7.5/M" : ""} 折算
                    </div>
                  </div>
                </div>

                {cost && cost.lines.some((l) => l.tokens > 0) ? (
                  <table className="table" style={{ marginTop: 14 }}>
                    <thead>
                      <tr>
                        <th>项目</th>
                        <th>tokens</th>
                        <th>单价 / M</th>
                        <th>小计</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cost.lines
                        .filter((l) => l.tokens > 0)
                        .map((l) => (
                          <tr key={l.label}>
                            <td>{l.label}</td>
                            <td className="mono">{int(l.tokens)}</td>
                            <td className="mono">{usd(l.unitPrice)}</td>
                            <td className="mono">{usd(l.usd)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                ) : null}

                {result.revisedPrompt ? (
                  <div style={{ marginTop: 14 }}>
                    <div className="label">模型改写后的提示词（revised_prompt）</div>
                    <div className="hint" style={{ marginTop: 4 }}>
                      {result.revisedPrompt}
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {previewBody ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title" style={{ whiteSpace: "nowrap" }}>
                  等价请求
                </h2>
                <span
                  className="badge mono"
                  style={{ maxWidth: "68%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  title={`POST ${endpoint}`}
                >
                  POST {geminiMode ? endpointPath : endpoint}
                </span>
              </div>
              <div className="panel-body">
                {geminiMode ? (
                  <CodeTabs body={previewBody} kind="gemini" endpoint={{ base, path: endpointPath }} model={params.imageModel} />
                ) : grokMode ? (
                  <CodeTabs body={previewBody} kind="grok" endpoint={{ base, path: endpointPath }} />
                ) : openrouterMode ? (
                  <CodeTabs body={previewBody} kind="openrouter" endpoint={{ base, path: endpointPath }} />
                ) : imagesMode ? (
                  <CodeTabs body={previewBody} kind="images" endpoint={{ base, path: endpointPath }} />
                ) : (
                  <CodeTabs body={previewBody} kind="generate" endpoint={{ base, path: "/responses" }} />
                )}
                {geminiMode ? (
                  <div className="hint" style={{ marginTop: 8 }}>
                    Google 官方返回内联 base64（<span className="mono">candidates[].content.parts[].inlineData.data</span>
                    ）；兼容中转可能返回 URL，由服务端下载后落盘。URL 参考图在预览里以{" "}
                    <span className="mono">file_data.file_uri</span> 占位，实际请求前服务端会先下载并转成{" "}
                    <span className="mono">inline_data</span>。
                  </div>
                ) : grokMode ? (
                  <div className="hint" style={{ marginTop: 8 }}>
                    xAI Images API 同步返回 <span className="mono">data[].b64_json</span>，图片由服务端解码后落盘；接口返回的图片 URL
                    是 30 天临时地址。
                  </div>
                ) : openrouterMode ? (
                  <div className="hint" style={{ marginTop: 8 }}>
                    OpenRouter 同步返回 <span className="mono">data[].b64_json</span> 或 24 小时签名 URL，图片由服务端下载/解码后落盘；
                    参考图走 <span className="mono">input_references</span>。
                  </div>
                ) : imagesMode ? (
                  <div className="hint" style={{ marginTop: 8 }}>
                    异步任务 + 轮询：请求带 <span className="mono">async: true</span>，拿到{" "}
                    <span className="mono">task_id</span> 后由服务端轮询，结果图片由服务端下载后落盘。
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          <details className="panel">
            <summary style={{ cursor: "pointer", padding: "14px 20px", fontSize: 13, fontWeight: 600, listStyle: "none" }}>
              这一页对应文档里的哪些能力？
            </summary>
            <div className="panel-body" style={{ paddingTop: 0 }}>
              {grokMode ? (
                <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                  <li>
                    Grok（xAI）Images API：<span className="mono">POST {"{base}"}/images/generations</span>（编辑走{" "}
                    <span className="mono">/images/edits</span>），同步返回
                  </li>
                  <li>
                    结果在 <span className="mono">data[].b64_json</span>，由服务端解码后落盘；接口返回的图片 URL 为 30 天临时地址
                  </li>
                  <li>
                    画幅：<span className="mono">aspect_ratio</span>（auto/1:1/16:9…）、
                    <span className="mono">resolution</span>（1k / 1.5k / 2k）、
                    <span className="mono">quality</span>（auto/low/medium，仅 grok-imagine-image-2.0 支持）
                  </li>
                  <li>
                    编辑参考图最多 5 张，多图时提示词用 <span className="mono">{"<IMAGE_0>"}</span>、
                    <span className="mono">{"<IMAGE_1>"}</span> 指代；不支持透明背景与 file_id
                  </li>
                </ul>
              ) : openrouterMode ? (
                <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                  <li>
                    OpenRouter Images API：<span className="mono">POST {"{base}"}/images</span>，同步返回{" "}
                    <span className="mono">data[].b64_json</span> 或 24 小时签名 URL
                  </li>
                  <li>
                    聚合 60+ 图像模型，模型用 slug（如 <span className="mono">openai/gpt-image-2.6-sunburst</span>）；
                    各模型支持的画幅 / 尺寸档 / 质量不同
                  </li>
                  <li>
                    画幅 <span className="mono">aspect_ratio</span>、尺寸档 <span className="mono">size</span>（1K–4K）、
                    <span className="mono">quality</span>、<span className="mono">output_format</span>、
                    <span className="mono">background</span>
                  </li>
                  <li>
                    编辑参考图走 <span className="mono">input_references</span>（最多 16 张），不支持 file_id
                  </li>
                </ul>
              ) : geminiMode ? (
                <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                  <li>
                    Gemini generateContent：<span className="mono">{"{base}"}/v1beta/models/{"{model}"}:generateContent</span>，鉴权头{" "}
                    <span className="mono">x-goog-api-key</span>
                  </li>
                  <li>
                    画幅由 <span className="mono">generationConfig.imageConfig.aspectRatio</span> /{" "}
                    <span className="mono">imageSize</span> 控制（1K–8K，8K 仅部分模型支持）
                  </li>
                  <li>
                    Google 官方返回内联 base64：<span className="mono">candidates[].content.parts[].inlineData.data</span>
                  </li>
                  <li>兼容中转可能返回任务 / URL，由服务端轮询下载后落盘</li>
                  <li>
                    参考图：data URL → <span className="mono">inline_data</span>；公网 URL 由服务端先下载再内联（预览里用{" "}
                    <span className="mono">file_data.file_uri</span> 占位）
                  </li>
                  <li>
                    <span className="mono">transparent</span> 生成原生透明 PNG（Nano Banana 3 支持）
                  </li>
                </ul>
              ) : imagesMode ? (
                <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                  <li>
                    Images API：<span className="mono">/images/generations</span> 与{" "}
                    <span className="mono">/images/edits</span>（有参考图自动走 edits）
                  </li>
                  <li>
                    <span className="mono">async: true</span> 提交后返回 <span className="mono">task_id</span>，服务端轮询{" "}
                    <span className="mono">GET /tasks/{"{task_id}"}</span>
                  </li>
                  <li>
                    结果从 <span className="mono">data[].url</span> 取图片 URL，再由服务端下载落盘
                  </li>
                  <li>
                    质量档位：<span className="mono">auto / low / medium / high / xhigh / max</span>
                  </li>
                  <li>
                    2.6 模型支持 GIF（<span className="mono">output_format=gif</span> + 帧数/帧时长）
                  </li>
                  <li>不支持：透明背景、mask、variations、SVG</li>
                </ul>
              ) : (
                <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                  <li>OpenAI + <span className="mono">tools:[{"{"}type:&quot;image_generation&quot;{"}"}]</span> 生成图像</li>
                  <li>图像模型放在 <span className="mono">tools[].model</span>，主模型用 <span className="mono">gpt-5</span> 及更新的主线模型</li>
                  <li>参考图走普通 <span className="mono">input_image</span>，<span className="mono">action: &quot;edit&quot;</span> 触发改图</li>
                  <li><span className="mono">partial_images</span> 流式返回过程图；每张过程图额外计入 100 个图像输出 token</li>
                  <li>审核拦截返回 <span className="mono">error.code = moderation_blocked</span>，不自动重试，改提示词再试</li>
                </ul>
              )}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
