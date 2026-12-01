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
}

export interface GeneratePayload {
  model: string;
  prompt: string;
  images: ImageRef[];
  mask?: ImageRef | null;
  params: GenerateParams;
  stream?: boolean;
}

export interface AnalyzePayload {
  model: string;
  prompt: string;
  detail: Detail;
  images: ImageRef[];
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
};

export const SIZE_PRESETS = ["auto", "1024x1024", "1024x1536", "1536x1024", "2048x2048", "1536x864"] as const;
export const QUALITY_OPTIONS = ["auto", "low", "medium", "high", "xhigh", "max"] as const;
export const DETAIL_OPTIONS: Detail[] = ["auto", "low", "high", "original"];
export const OUTPUT_FORMATS = ["png", "webp", "jpeg", "gif", "svg"] as const;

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
