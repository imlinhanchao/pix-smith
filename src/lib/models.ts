/**
 * 模型 id 的兜底列表与分类规则。
 * 真正的候选模型由各供应商的 GET /models 探测结果决定（见 providers.ts），
 * 这里只保留离线兜底和「哪些 id 是图像模型」的判定。
 */

export interface ModelCatalog {
  mainline: string[];
  image: string[];
  all: string[];
  source: "api" | "fallback";
  fetchedAt: string;
}

export const DEFAULT_MAINLINE_MODEL = "gpt-6.2-astra";
export const DEFAULT_IMAGE_MODEL = "gpt-image-2.6-sunburst";

export const FALLBACK_MAINLINE = [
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

export const FALLBACK_IMAGE = [
  "gpt-image-2.6-sunburst",
  "gpt-image-2.6-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.5-flare",
  "gpt-image-2",
  "gpt-image-2-2026-04-21",
  "gpt-image-1.5",
  "gpt-image-1-mini",
  "chatgpt-image-latest",
];

export const NON_CHAT_RE =
  /(embedding|tts|whisper|transcribe|moderation|dall-e|realtime|audio|image|sora|rerank|search|computer-use|codex-mini)/i;
export const IMAGE_MODEL_RE = /^(gpt-image|chatgpt-image)/i;

function rank(id: string): number {
  const order = [
    "gpt-6.2-astra",
    "gpt-6-astra",
    "gpt-6.2-sol",
    "gpt-6-sol",
    "gpt-6.1",
    "gpt-6-luna",
    "gpt-5.6",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.2",
    "gpt-5.1",
    "gpt-4.1",
    "gpt-4o",
  ];
  for (let i = 0; i < order.length; i += 1) if (id.startsWith(order[i])) return i;
  return order.length + 1;
}

/** 图像模型按版本优先级排序，然后按字母 */
export function sortImageIds(ids: Iterable<string>): string[] {
  const rankImage = (id: string): number => {
    const m = /^gpt-image-(\d+(?:\.\d+)?)/i.exec(id);
    if (!m) return 99;
    const version = Number(m[1]);
    const tier = /sunburst/i.test(id) ? 0 : /flare/i.test(id) ? 1 : 2;
    return 100 - version * 10 + tier;
  };
  return [...new Set(ids)]
    .filter(Boolean)
    .sort((a, b) => rankImage(a) - rankImage(b) || a.localeCompare(b));
}

export function sortMainlineIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)]
    .filter(Boolean)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** 把 /models 返回的 id 列表拆成图像模型与主模型（都做过滤 + 排序） */
export function splitModelIds(ids: string[]): { image: string[]; mainline: string[] } {
  const unique = [...new Set(ids.filter(Boolean))];
  return {
    image: sortImageIds(unique.filter((id) => IMAGE_MODEL_RE.test(id))),
    mainline: sortMainlineIds(unique.filter((id) => !IMAGE_MODEL_RE.test(id) && !NON_CHAT_RE.test(id))),
  };
}
