/**
 * /analyze 页面共享的类型与常量。
 * 纯类型 / 常量，客户端安全（不 import 任何服务端模块）。
 */

import type { ImageRef } from "@/lib/requests";
import type { Detail } from "@/lib/vision-tokens";
import type { UsageLike } from "@/lib/pricing";

/** 一次分析允许的图片数量（服务端同样限制为 1–4 张） */
export const MAX_IMAGES = 4;

/** 本地图片转 data URL 的单张大小上限：base64 会内联进请求体，过大既慢又占内存 */
export const MAX_DATA_BYTES = 10 * 1024 * 1024;

/** 上传 Files API 的单张大小上限（服务端限制 50MB） */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** 默认主模型（/api/models 的 mainline 通常也把它排在最前） */
export const DEFAULT_MODEL = "gpt-6.2-astra";

/**
 * /api/models 不可用时的兜底列表。
 * 与 src/lib/models.ts 里的 FALLBACK_MAINLINE 保持一致（那边是服务端模块，不能在这里 import）。
 */
export const FALLBACK_MAINLINE: string[] = [
  "gpt-6.2-astra",
  "gpt-6-astra",
  "gpt-6.2-sol",
  "gpt-6-sol",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.2",
  "gpt-5.1",
  "gpt-4.1",
  "gpt-4.1-mini",
  "gpt-4o",
  "gpt-4o-mini",
];

/** 图像输入方式 */
export type InputMode = "url" | "data" | "file";

/** 待提交的图片条目（上传中 / 失败时 ref 为 null） */
export interface ImageItem {
  id: string;
  ref: ImageRef | null;
  name: string;
  /** 缩略图地址：远程 URL 或本地 blob: URL */
  preview: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  uploading: boolean;
  error: string | null;
}

/** 提交时的快照，用于结果区按当时参数展示明细与等价代码 */
export interface AnalyzeSubmitted {
  model: string;
  prompt: string;
  detail: Detail;
  images: ImageRef[];
}

/** POST /api/analyze 的 200 响应 */
export interface AnalyzeResponse {
  runId: string;
  text: string;
  refusals: string[];
  usage: UsageLike | null;
  requestId: string | null;
  estTokens: number | null;
  estimatedImages: number;
  model: string;
}

/** 结果区展示的数据：响应 + 提交快照 */
export interface AnalyzeResult extends AnalyzeResponse {
  submitted: AnalyzeSubmitted;
}

/** 结构化错误里的 moderation 信息（服务端字段为 { stage, categories }） */
export interface ErrorModeration {
  stage: string | null;
  categories: string[] | null;
}

/** 统一后的错误信息，供 ErrorCard 展示与复制 */
export interface AnalyzeError {
  message: string;
  code: string | null;
  type: string | null;
  requestId: string | null;
  moderation: ErrorModeration | null;
  /** HTTP 状态码；0 表示网络层失败 */
  status: number;
  rawJson: string;
}

/** GET /api/models */
export interface ModelCatalogResponse {
  mainline: string[];
  image: string[];
  all: string[];
  source: "api" | "fallback";
  fetchedAt: string;
}

/** POST /api/files */
export interface UploadResponse {
  id: string | null;
  filename: string;
  bytes: number;
  status: string;
  requestId: string | null;
}

/** 当前输入下的视觉 token 预估汇总 */
export interface EstimateSummary {
  /** 合计 token；没有任何一张可估算时为 null */
  tokens: number | null;
  counted: number;
  total: number;
  /** 是否有图片超过 30,000 图像块硬上限（会被 API 拒绝） */
  rejected: boolean;
}

export const DETAIL_LABELS: Record<Detail, string> = {
  auto: "auto",
  low: "low",
  high: "high",
  original: "original",
};

export const DETAIL_HINTS: Record<Detail, string> = {
  auto: "按模型默认档位（多数模型等同 original / high）",
  low: "低精度，token 最少，适合粗看",
  high: "高精度，受像素上限与图像块预算限制",
  original: "保持原始尺寸，部分模型不支持",
};

export const MODERATION_STAGE_LABELS: Record<string, string> = {
  input: "输入",
  output: "输出",
  unknown: "未知",
};
