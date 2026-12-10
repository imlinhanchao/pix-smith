import type { Detail } from "./vision-tokens";

export interface ImageMeta {
  name?: string;
  /** 客户端读取到的原始像素尺寸，用于离线估算视觉 token */
  width?: number;
  height?: number;
}

export type ImageRef =
  | ({ kind: "url"; url: string } & ImageMeta)
  | ({ kind: "data"; dataUrl: string } & ImageMeta)
  | ({ kind: "file"; fileId: string } & ImageMeta);

export interface GenerateParams {
  imageModel: string;
  action: "auto" | "generate" | "edit";
  size: string;
  quality: string;
  background: "auto" | "transparent" | "opaque";
  outputFormat: "png" | "webp" | "jpeg" | "gif" | "svg";
  outputCompression: number;
  moderation: "auto" | "low";
  partialImages: number;
  complexity?: "low" | "medium" | "high";
  /** GIF 动画帧数（2–16），仅 output_format=gif 生效 */
  frameCount?: number;
  /** GIF 每帧时长（20–2000ms，按 10ms 取整） */
  frameDurationMs?: number;
  /** Gemini 专用：宽高比，如 "1:1"、"16:9" */
  aspectRatio?: string;
  /** Gemini 专用：分辨率档位 "1K" | "2K" | "4K" | "8K" */
  imageSize?: string;
  /** Grok（xAI）专用：分辨率 "1k" | "1.5k" | "2k" */
  resolution?: string;
  /**
   * Gemini 专用任务：
   * - auto：标准文生图 / 编辑（默认）
   * - svg_layering：可编辑分层 SVG（imageConfig.task = SVG_LAYERING）
   * - layer_decomposition：把一张输入图拆成 3–6 个全画布对齐图层（prompt 驱动）
   */
  task?: GeminiTask;
  /** Gemini 专用：思考档位；分层 SVG / 图层分解建议 medium / high */
  thinkingLevel?: GeminiThinkingLevel;
  /** 图层分解用：前景图层描述，一行一个（背景层由服务端自动补成第 1 层） */
  layerSpec?: string;
}

export type GeminiTask = "auto" | "svg_layering" | "layer_decomposition";
export const GEMINI_TASKS: readonly GeminiTask[] = ["auto", "svg_layering", "layer_decomposition"];
export const GEMINI_THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

/**
 * 只有 gemini-nano-banana-3 实测支持 `imageConfig.task` 与多图层输出；
 * 其它 Nano Banana 模型（2 / 2.1 / Pro）只支持标准出图与交错图文。
 */
export function geminiModelSupportsTask(model: string): boolean {
  return /nano-banana-3/i.test(model);
}

/** 图层分解：把用户填的前景描述（一行一个）拆成数组，最多 5 个（连同背景层共 6 层） */
export function layerForegrounds(layerSpec: string | undefined): string[] {
  return String(layerSpec ?? "")
    .split(/\r?\n|、|;/)
    .map((s) => s.replace(/^\s*(?:\d+[.、)]|[-*])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 5);
}

/**
 * 图层分解提示词：注册层（full-canvas registered layers）+ 明确背景层与前景层。
 * 与实测通过的 prompt 结构一致（docs/plan-nano-banana-advanced.md §1）。
 */
export function buildLayerDecompositionPrompt(layerSpec: string | undefined, hint?: string): string {
  const foregrounds = layerForegrounds(layerSpec);
  const list = [
    "the clean, fully inpainted background with every foreground subject and text removed",
    ...foregrounds.map((s) => `${s} isolated on a transparent background`),
  ];
  const parts = list.map((item, i) => `(${i + 1}) ${item}`).join(", ");
  const extra = (hint ?? "").trim();
  return (
    `Decompose this image into ${list.length} separate full-canvas registered layers, keeping every element at its ` +
    `EXACT original pixel coordinates and scale (do not re-center, enlarge, or crop any layer): ${parts}.` +
    (extra ? ` ${extra}` : "")
  );
}

export interface GeneratePayload {
  model: string;
  prompt: string;
  images: ImageRef[];
  mask?: ImageRef | null;
  params: GenerateParams;
  stream?: boolean;
  /** 生图供应商 id；不传则由服务端自动选一个在线的 */
  provider?: string;
}

export interface AnalyzePayload {
  model: string;
  prompt: string;
  detail: Detail;
  images: ImageRef[];
  /** 指定供应商（只允许 responses 模式）；不传则用 .env 里的默认 Responses 端点 */
  provider?: string;
}

export const DEFAULT_GENERATE_PARAMS: GenerateParams = {
  imageModel: "gpt-image-2.6-sunburst",
  action: "auto",
  size: "1024x1024",
  quality: "high",
  background: "auto",
  outputFormat: "png",
  outputCompression: 100,
  moderation: "auto",
  partialImages: 0,
  aspectRatio: "1:1",
  imageSize: "2K",
};

export const SIZE_PRESETS = [
  "auto",
  "1024x1024",
  "1024x1536",
  "1536x1024",
  "2048x2048",
  "1536x864",
  "2048x1152",
  "3840x2160",
  "2160x3840",
] as const;
export const QUALITY_OPTIONS = ["auto", "low", "medium", "high", "xhigh", "max"] as const;
export const DETAIL_OPTIONS: Detail[] = ["auto", "low", "high", "original"];
export const OUTPUT_FORMATS = ["png", "webp", "jpeg", "gif", "svg"] as const;

/** Images 兼容协议（RightAPI / RC 等）的两个端点，均相对于 IMAGE_API_BASE */
export const IMAGES_GENERATIONS_PATH = "/images/generations";
export const IMAGES_EDITS_PATH = "/images/edits";

/** Gemini 图像模型支持的宽高比（以 Banana 3 文档列出的常用值为准） */
export const GEMINI_ASPECT_RATIOS = [
  "1:1",
  "3:2",
  "2:3",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
] as const;
/** Gemini 分辨率档位（8K 仅部分新模型支持） */
export const GEMINI_IMAGE_SIZES = ["1K", "2K", "4K", "8K"] as const;
export const DEFAULT_GEMINI_ASPECT = "1:1";
export const DEFAULT_GEMINI_IMAGE_SIZE = "2K";
/** 分层 SVG / 图层分解默认档位：1K（实测可用，成本约为 2K 的 2/3） */
export const DEFAULT_GEMINI_TASK_IMAGE_SIZE = "1K";
/** 图层分解最少/最多层数（含背景层）：文档给出 3–6 */
export const GEMINI_LAYER_MIN = 3;
export const GEMINI_LAYER_MAX = 6;

/** Grok（xAI）宽高比（不含 auto 之外的其余值按官方枚举） */
export const XAI_ASPECT_RATIOS = [
  "auto",
  "1:1",
  "3:4",
  "4:3",
  "9:16",
  "16:9",
  "2:3",
  "3:2",
  "9:19.5",
  "19.5:9",
  "9:20",
  "20:9",
  "1:2",
  "2:1",
  "21:9",
  "5:2",
] as const;
export const XAI_RESOLUTIONS = ["1k", "1.5k", "2k"] as const;
export const XAI_QUALITIES = ["auto", "low", "medium"] as const;
export const DEFAULT_GROK_ASPECT = "auto";
export const DEFAULT_GROK_RESOLUTION = "1k";

/** 参考图转成 Grok 需要的 url 字符串（data URL 或公网 URL） */
export function grokImageUrl(ref: ImageRef): string {
  if (ref.kind === "data") return ref.dataUrl;
  if (ref.kind === "url") return ref.url;
  throw new Error("Grok 供应商不支持 file_id 参考图，请改用图片 URL 或上传本地文件");
}

/**
 * 构造 Grok（xAI）Images 请求体（纯函数，前后端共用）。
 * 官方同步返回，统一用 response_format: "b64_json" 避免临时 URL 防盗链问题。
 */
export function buildGrokRequest(p: GeneratePayload): Record<string, unknown> {
  const { params } = p;
  const body: Record<string, unknown> = {
    model: params.imageModel,
    prompt: p.prompt,
    n: 1,
    response_format: "b64_json",
    aspect_ratio: params.aspectRatio || DEFAULT_GROK_ASPECT,
    resolution: params.resolution || DEFAULT_GROK_RESOLUTION,
  };
  const quality = params.quality;
  if (quality === "low" || quality === "medium" || quality === "auto") body.quality = quality;
  if (p.images.length === 1) body.image = { url: grokImageUrl(p.images[0]) };
  else if (p.images.length > 1) {
    if (p.images.length > 5) throw new Error("Grok 图像编辑最多支持 5 张参考图");
    body.images = p.images.map((ref) => ({ url: grokImageUrl(ref) }));
  }
  return body;
}

/** OpenRouter 统一图像 API：宽高比 */
export const OPENROUTER_ASPECT_RATIOS = [
  "auto",
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
  "3:2",
  "2:3",
  "4:5",
  "5:4",
  "2:1",
  "1:2",
  "21:9",
  "9:21",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
] as const;
export const OPENROUTER_SIZE_TIERS = ["1K", "1.5K", "2K", "2.5K", "3.5K", "4K"] as const;
export const OPENROUTER_QUALITIES = ["auto", "low", "medium", "high", "xhigh", "max"] as const;
export const OPENROUTER_OUTPUT_FORMATS = ["png", "jpeg", "webp"] as const;
export const DEFAULT_OPENROUTER_SIZE = "1K";

/** 参考图转 URL 字符串（OpenRouter / Grok 共用） */
export function refUrl(ref: ImageRef): string {
  if (ref.kind === "data") return ref.dataUrl;
  if (ref.kind === "url") return ref.url;
  throw new Error("该供应商不支持 file_id 参考图，请改用图片 URL 或上传本地文件");
}

/**
 * 构造 OpenRouter 统一图像 API 请求体（纯函数，前后端共用）。
 * 文档：https://openrouter.ai/docs/guides/overview/multimodal/image-generation
 */
export function buildOpenRouterRequest(p: GeneratePayload): Record<string, unknown> {
  const { params } = p;
  const body: Record<string, unknown> = {
    model: params.imageModel,
    prompt: p.prompt,
    n: 1,
    response_format: "b64_json",
    aspect_ratio: params.aspectRatio || "auto",
    size: params.imageSize || DEFAULT_OPENROUTER_SIZE,
  };
  if (params.quality) body.quality = params.quality;
  if (params.outputFormat) body.output_format = params.outputFormat;
  if (params.background) body.background = params.background;
  if (p.images.length > 0) {
    if (p.images.length > 16) throw new Error("OpenRouter 最多支持 16 张参考图");
    body.input_references = p.images.map((ref) => ({
      type: "image_url",
      image_url: { url: refUrl(ref) },
    }));
  }
  return body;
}

/** Gemini 模型路径（相对 base；base 是主机地址，不含 /v1beta） */
export function geminiModelPath(model: string): string {
  return `/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

function dataUrlMime(dataUrl: string): string {
  const m = /^data:([^;,]+)/.exec(dataUrl);
  return m?.[1] ?? "image/png";
}

function dataUrlBase64(dataUrl: string): string {
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

/**
 * 构造 Gemini generateContent 请求体（纯函数，前后端共用）。
 * - data URL 参考图直接内联成 inline_data
 * - http(s) URL 参考图用 file_data.file_uri 占位：服务端实际请求前会先下载并转成 inline_data
 * - task=svg_layering 时写 imageConfig.task = "SVG_LAYERING"（v1beta）
 * - task=layer_decomposition 时把用户描述的前景层拼成注册层提示词，并要求恰好 1 张输入图
 */
export function buildGeminiRequest(p: GeneratePayload): Record<string, unknown> {
  const task: GeminiTask = p.params.task ?? "auto";
  const progress = task !== "auto";

  if (progress && !geminiModelSupportsTask(p.params.imageModel)) {
    throw new Error("分层能力需要 gemini-nano-banana-3 模型");
  }
  if (task === "layer_decomposition" && p.images.length !== 1) {
    throw new Error("图层分解需要且只需要 1 张输入图片");
  }

  const prompt =
    task === "layer_decomposition"
      ? buildLayerDecompositionPrompt(p.params.layerSpec)
      : p.prompt;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  for (const ref of p.images) {
    if (ref.kind === "data") {
      parts.push({ inline_data: { mime_type: dataUrlMime(ref.dataUrl), data: dataUrlBase64(ref.dataUrl) } });
    } else if (ref.kind === "url") {
      parts.push({ file_data: { file_uri: ref.url } });
    } else {
      throw new Error("Gemini 供应商不支持 file_id 参考图，请改用图片 URL 或上传本地文件");
    }
  }
  const imageConfig: Record<string, unknown> = {
    aspectRatio: p.params.aspectRatio || DEFAULT_GEMINI_ASPECT,
    // 分层任务默认 1K：实测 1K 可用且成本约为 2K 的 2/3，耗时少得多
    imageSize: p.params.imageSize || (progress ? DEFAULT_GEMINI_TASK_IMAGE_SIZE : DEFAULT_GEMINI_IMAGE_SIZE),
  };
  if (task === "svg_layering") imageConfig.task = "SVG_LAYERING";
  // 图层分解必须不传 background（否则背景层也被强制透明）；SVG 输出由矢量图形决定背景，transparent 无意义
  if (p.params.background === "transparent" && task === "auto") {
    imageConfig.background = "transparent";
  }
  const generationConfig: Record<string, unknown> = {
    responseModalities: ["TEXT", "IMAGE"],
    imageConfig,
  };
  if (p.params.thinkingLevel) {
    // REST / generateContent 用大写枚举值（实测 HIGH / MEDIUM 可用）
    generationConfig.thinkingConfig = { thinkingLevel: p.params.thinkingLevel.toUpperCase() };
  }
  return {
    contents: [{ role: "user", parts }],
    generationConfig,
  };
}

/** 有参考图走 /images/edits，否则走 /images/generations */
export function imagesRequestPath(p: Pick<GeneratePayload, "images">): string {
  return p.images.length > 0 ? IMAGES_EDITS_PATH : IMAGES_GENERATIONS_PATH;
}

/**
 * 构造 OpenAI Images 兼容协议请求体（RightAPI/RC 等中转）。
 * 纯函数，前后端共用：页面用它展示等价请求，服务端用它真正发请求。
 *
 * 协议要点：
 * - 必须带 async: true，立即返回 task_id，再轮询 GET /tasks/{task_id}
 * - 结果固定为 data[].url（不返回 base64），response_format 不生效
 * - 参考图用 JSON 的 image/images 数组：data URL 或公网 URL
 * - 不支持透明背景（不要传 transparent）、mask、variations；SVG 会退化成 PNG
 */
export function buildImagesRequest(p: GeneratePayload): Record<string, unknown> {
  const { params } = p;
  const body: Record<string, unknown> = {
    model: params.imageModel,
    prompt: p.prompt,
    n: 1,
    async: true,
  };

  if (params.size) body.size = params.size;
  if (params.quality) body.quality = params.quality;
  const format = params.outputFormat === "svg" ? "png" : params.outputFormat;
  if (format) body.output_format = format;
  if (format === "jpeg" || format === "webp") body.output_compression = params.outputCompression;
  // 兼容接口不支持透明背景；auto 是默认值，不传也不会出错，只在明确要求不透明时传
  if (params.background === "opaque") body.background = "opaque";
  if (params.moderation) body.moderation = params.moderation;
  if (format === "gif") {
    body.frame_count = params.frameCount ?? 9;
    body.frame_duration_ms = params.frameDurationMs ?? 200;
  }

  if (p.images.length > 0) {
    body.images = p.images.map((ref) => {
      if (ref.kind === "url") return ref.url;
      if (ref.kind === "data") return ref.dataUrl;
      throw new Error("RightCode 兼容接口不支持 file_id 参考图，请改用图片 URL 或上传本地文件");
    });
  }

  return body;
}

export function imageContentPart(ref: ImageRef, detail?: Detail): Record<string, unknown> {
  const part: Record<string, unknown> = { type: "input_image" };
  if (ref.kind === "url") part.image_url = ref.url;
  else if (ref.kind === "data") part.image_url = ref.dataUrl;
  else part.file_id = ref.fileId;
  if (detail) part.detail = detail;
  return part;
}

export function buildGenerateRequest(p: GeneratePayload): Record<string, unknown> {
  const { params } = p;
  const tool: Record<string, unknown> = {
    type: "image_generation",
    model: params.imageModel,
    action: params.action,
    size: params.size,
    quality: params.quality,
    background: params.background,
    output_format: params.outputFormat,
    moderation: params.moderation,
  };
  if (params.outputFormat === "jpeg" || params.outputFormat === "webp") {
    tool.output_compression = params.outputCompression;
  }
  if (params.outputFormat === "gif") {
    // 文档：GIF 不支持流式/中间图/自定义压缩；帧数和时长只对 GIF 生效
    tool.frame_count = params.frameCount ?? 9;
    tool.frame_duration_ms = params.frameDurationMs ?? 200;
  } else if (params.partialImages > 0) {
    tool.partial_images = params.partialImages;
  }
  if (params.complexity) tool.complexity = params.complexity;
  if (p.mask) {
    tool.input_image_mask =
      p.mask.kind === "file" ? { file_id: p.mask.fileId } : { image_url: p.mask.kind === "data" ? p.mask.dataUrl : p.mask.url };
  }

  const input =
    p.images.length === 0
      ? p.prompt
      : [
          {
            role: "user",
            content: [{ type: "input_text", text: p.prompt }, ...p.images.map((ref) => imageContentPart(ref))],
          },
        ];

  const body: Record<string, unknown> = { model: p.model, input, tools: [tool] };
  if (p.stream) body.stream = true;
  return body;
}

export function buildAnalyzeRequest(p: AnalyzePayload): Record<string, unknown> {
  return {
    model: p.model,
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: p.prompt },
          ...p.images.map((ref) => imageContentPart(ref, p.detail)),
        ],
      },
    ],
  };
}
