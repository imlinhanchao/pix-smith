/**
 * 费用估算。文档没有给出“每尺寸/每质量”的图像输出 token 表，只给了单价，
 * 所以这里的原则是：token 用真实响应里的 usage，单价可编辑，标注为估算。
 */

export interface ImagePrices {
  imageOutputPerM: number;
  imageInputPerM: number;
  cachedImageInputPerM: number;
  textInputPerM: number;
  cachedTextInputPerM: number;
  /** 文本/思考输出单价（Gemini 把 SVG 标记与 thinking 都按文本输出计费）；0 = 不计入 */
  textOutputPerM?: number;
}

/** 默认取自 docs/api-notes.md §5（GPT-Image-2.5 档位的公开单价，美元/百万 token） */
export const DEFAULT_IMAGE_PRICES: ImagePrices = {
  imageOutputPerM: 30,
  imageInputPerM: 8,
  cachedImageInputPerM: 2,
  textInputPerM: 5,
  cachedTextInputPerM: 1.25,
  textOutputPerM: 0,
};

/**
 * Gemini Nano Banana 3 公开单价（2026-12 官方 pricing 页，美元/百万 token）：
 * 输入（文本/图片/视频）$1.5；输出文本与思考 $7.5；输出图片 $30（1K=1120 token ≈ $0.0336/张）。
 */
export const GEMINI_IMAGE_PRICES: ImagePrices = {
  imageOutputPerM: 30,
  imageInputPerM: 1.5,
  cachedImageInputPerM: 1.5,
  textInputPerM: 1.5,
  cachedTextInputPerM: 1.5,
  textOutputPerM: 7.5,
};

export const DEFAULT_VISION_PRICE_PER_M = 2.5;

export interface UsageLike {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { image_tokens?: number; text_tokens?: number; cached_tokens?: number } | null;
  output_tokens_details?: { image_tokens?: number; text_tokens?: number } | null;
  cached_tokens?: number;
  cached_tokens_details?: { cached_image_tokens?: number; cached_text_tokens?: number } | null;
  image_gen?: UsageLike | null;
}

export interface CostBreakdown {
  usd: number;
  imageOutputTokens: number;
  imageInputTokens: number;
  textInputTokens: number;
  textOutputTokens: number;
  lines: Array<{ label: string; tokens: number; unitPrice: number; usd: number }>;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** 图像生成（Responses + image_generation）的估算费用 */
export function imageGenCost(usage: UsageLike | null | undefined, prices: ImagePrices): CostBreakdown {
  const u: UsageLike = usage?.image_gen ?? usage ?? {};
  const imageOutputTokens = num(u.output_tokens_details?.image_tokens ?? u.output_tokens);
  const imageInputTokens = num(u.input_tokens_details?.image_tokens);
  const textInputTokens = num(u.input_tokens_details?.text_tokens);
  // Gemini 的 SVG 标记 / thinking 都算文本输出；OpenAI 的 textOutputPerM 为 0，不影响原有估算
  const textOutputTokens = Math.max(num(u.output_tokens) - imageOutputTokens, 0);
  const lines = [
    {
      label: "图像输出",
      tokens: imageOutputTokens,
      unitPrice: prices.imageOutputPerM,
      usd: (imageOutputTokens / 1_000_000) * prices.imageOutputPerM,
    },
    {
      label: "图像输入",
      tokens: imageInputTokens,
      unitPrice: prices.imageInputPerM,
      usd: (imageInputTokens / 1_000_000) * prices.imageInputPerM,
    },
    {
      label: "文本输入",
      tokens: textInputTokens,
      unitPrice: prices.textInputPerM,
      usd: (textInputTokens / 1_000_000) * prices.textInputPerM,
    },
    ...(prices.textOutputPerM && prices.textOutputPerM > 0
      ? [
          {
            label: "文本+思考输出",
            tokens: textOutputTokens,
            unitPrice: prices.textOutputPerM,
            usd: (textOutputTokens / 1_000_000) * prices.textOutputPerM,
          },
        ]
      : []),
  ];
  return {
    usd: lines.reduce((sum, l) => sum + l.usd, 0),
    imageOutputTokens,
    imageInputTokens,
    textInputTokens,
    textOutputTokens,
    lines,
  };
}

/** 视觉输入的估算费用：token 数 × 单价 */
export function visionCost(tokens: number | null, pricePerM: number): number | null {
  if (tokens == null) return null;
  return (tokens / 1_000_000) * pricePerM;
}

export function usd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  if (n < 0.0001) return `$${n.toFixed(6)}`;
  if (n < 0.01) return `$${n.toFixed(5)}`;
  if (n < 1) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function int(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US");
}
