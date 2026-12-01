/**
 * 视觉输入 token 估算 —— 严格按《图像与视觉》指南的两套规则实现：
 *  1) 32×32 图像块（patch）+ 模型系数
 *  2) 512 像素分片（tile）+ 基础 token
 * 规则来源见 docs/api-notes.md §5。任何数字都能在 UI 里看到中间步骤，方便对照文档。
 */

export type Detail = "low" | "high" | "original" | "auto";

export interface SizeRule {
  /** 应用该细节级别时的最长边上限（像素） */
  maxDim: number | null;
  /** 缩放时的图像块预算 */
  patchBudget: number | null;
}

export interface PatchRule {
  kind: "patch";
  details: Detail[];
  auto: Detail;
  low?: SizeRule;
  high?: SizeRule;
  original?: SizeRule;
  multiplier: number;
}

export interface TileRule {
  kind: "tile";
  details: Detail[];
  auto: Detail;
  base: number;
  perTile: number;
}

export interface ModelRuleBase {
  /** 展示名 */
  label: string;
  /** 命中前缀（去日期后缀后再比较） */
  match: string[];
  note?: string;
}

export type ModelRule = ModelRuleBase & (PatchRule | TileRule);

const PATCH_GPT6: PatchRule = {
  kind: "patch",
  details: ["low", "high", "original", "auto"],
  auto: "original",
  low: { maxDim: 512, patchBudget: null },
  high: { maxDim: 65535, patchBudget: 2500 },
  original: { maxDim: 65535, patchBudget: null },
  multiplier: 1.2,
};

const PATCH_GPT56: PatchRule = {
  kind: "patch",
  details: ["low", "high", "original", "auto"],
  auto: "original",
  low: { maxDim: 512, patchBudget: null },
  high: { maxDim: 2048, patchBudget: 2500 },
  original: { maxDim: 65535, patchBudget: null },
  multiplier: 1.2,
};

const PATCH_GPT55: PatchRule = {
  kind: "patch",
  details: ["low", "high", "original", "auto"],
  auto: "original",
  low: { maxDim: 512, patchBudget: null },
  high: { maxDim: 2048, patchBudget: 2500 },
  original: { maxDim: 6000, patchBudget: 10000 },
  multiplier: 1.2,
};

const PATCH_GPT54: PatchRule = {
  kind: "patch",
  details: ["low", "high", "original", "auto"],
  auto: "high",
  low: { maxDim: 2048, patchBudget: 6144 },
  high: { maxDim: 2048, patchBudget: 2500 },
  original: { maxDim: 6000, patchBudget: 10000 },
  multiplier: 1.2,
};

const PATCH_GPT52: PatchRule = {
  kind: "patch",
  details: ["low", "high", "auto"],
  auto: "high",
  low: { maxDim: 2048, patchBudget: 6144 },
  high: { maxDim: 2048, patchBudget: 6144 },
  multiplier: 1.2,
};

const PATCH_GPT41_MINI: PatchRule = {
  ...PATCH_GPT52,
  multiplier: 1.62,
};

const TILE_GPT51: TileRule = { kind: "tile", details: ["low", "high", "auto"], auto: "high", base: 70, perTile: 140 };
const TILE_GPT41: TileRule = { kind: "tile", details: ["low", "high", "auto"], auto: "high", base: 85, perTile: 170 };
const TILE_GPT4O: TileRule = { kind: "tile", details: ["low", "high", "auto"], auto: "high", base: 85, perTile: 170 };
const TILE_GPT4O_MINI: TileRule = { kind: "tile", details: ["low", "high", "auto"], auto: "high", base: 2833, perTile: 5667 };

export const MODEL_RULES: ModelRule[] = [
  { label: "GPT-6 Astra", match: ["gpt-6.2-astra", "gpt-6-astra", "gpt-6.2-sol", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6"], ...PATCH_GPT6, note: "low ≤512px；high 2,500 patch；original/auto 保持原尺寸" },
  { label: "GPT-5.6 Sol / Terra / Luna", match: ["gpt-5.6"], ...PATCH_GPT56, note: "high 2048px 与 2,500 patch 双重限制" },
  { label: "GPT-5.5", match: ["gpt-5.5"], ...PATCH_GPT55, note: "original 上限 10,000 patch / 6000px" },
  { label: "GPT-5.4 / mini / nano", match: ["gpt-5.4"], ...PATCH_GPT54, note: "low 的 patch 预算(6,144)反而比 high(2,500)大" },
  { label: "GPT-5.2", match: ["gpt-5.2"], ...PATCH_GPT52, note: "low/high 同为 2,048px + 6,144 patch" },
  { label: "GPT-4.1 mini", match: ["gpt-4.1-mini"], ...PATCH_GPT41_MINI, note: "系数 1.62" },
  { label: "GPT-5.1（分片）", match: ["gpt-5.1"], ...TILE_GPT51, note: "基础 70 + 每分片 140" },
  { label: "GPT-4.1（分片）", match: ["gpt-4.1"], ...TILE_GPT41, note: "基础 85 + 每分片 170" },
  { label: "GPT-4o（分片）", match: ["gpt-4o"], ...TILE_GPT4O, note: "基础 85 + 每分片 170" },
  { label: "GPT-4o mini（分片）", match: ["gpt-4o-mini"], ...TILE_GPT4O_MINI, note: "基础 2,833 + 每分片 5,667" },
];

/** 去掉日期快照后缀，例如 gpt-5.4-2026-03-05 -> gpt-5.4 */
export function normalizeModelId(model: string): string {
  return model.trim().toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function findRule(model: string): ModelRule | null {
  const id = normalizeModelId(model);
  if (!id) return null;
  const candid = MODEL_RULES.filter((r) => r.match.some((m) => id === m || id.startsWith(`${m}-`) || id.startsWith(m)));
  if (candid.length === 0) return null;
  // 取匹配前缀最长的一条（gpt-4.1-mini 优先于 gpt-4.1）
  candid.sort((a, b) => {
    const la = Math.max(...a.match.map((m) => (id.startsWith(m) ? m.length : 0)));
    const lb = Math.max(...b.match.map((m) => (id.startsWith(m) ? m.length : 0)));
    return lb - la;
  });
  return candid[0];
}

export interface VisionEstimate {
  ok: boolean;
  /** 无法计算时的原因 */
  message?: string;
  model: string;
  ruleLabel: string | null;
  method: "patch" | "tile" | null;
  requestedDetail: Detail;
  effectiveDetail: Detail | null;
  supportedDetails: Detail[];
  tokens: number | null;
  rejected: boolean;
  steps: Array<{ label: string; value: string }>;
  /** 输入图片是否会被缩小 */
  resized: boolean;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(2);
}

function pixelLimitSteps(
  steps: VisionEstimate["steps"],
  w: number,
  h: number,
  limit: number | null,
): { w: number; h: number } {
  if (!limit || Math.max(w, h) <= limit) {
    steps.push({ label: "像素尺寸限制", value: limit ? `最长边 ≤ ${fmt(limit)}px，无需缩小` : "无边长限制" });
    return { w, h };
  }
  const scale = limit / Math.max(w, h);
  const nw = Math.round(w * scale);
  const nh = Math.round(h * scale);
  steps.push({ label: "像素尺寸限制", value: `最长边缩至 ${fmt(limit)}px → ${fmt(nw)}×${fmt(nh)}` });
  return { w: nw, h: nh };
}

function patchRuleFor(rule: PatchRule, detail: Detail): SizeRule | undefined {
  const effective = detail === "auto" ? rule.auto : detail;
  if (effective === "low") return rule.low;
  if (effective === "high") return rule.high;
  if (effective === "original") return rule.original;
  return undefined;
}

export function estimateVision(model: string, width: number, height: number, detail: Detail): VisionEstimate {
  const rule = findRule(model);
  const base: VisionEstimate = {
    ok: false,
    model,
    ruleLabel: rule?.label ?? null,
    method: rule?.kind ?? null,
    requestedDetail: detail,
    effectiveDetail: null,
    supportedDetails: rule?.details ?? [],
    tokens: null,
    rejected: false,
    steps: [],
    resized: false,
  };

  if (!rule) return { ...base, message: "该模型不在文档的缩放规则表里，无法估算" };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ...base, message: "请填写有效的图片宽高" };
  }
  if (!rule.details.includes(detail)) {
    return { ...base, message: `该模型支持 ${rule.details.join(" / ")}，不支持 ${detail}` };
  }

  const effective = detail === "auto" ? rule.auto : detail;
  const steps = base.steps;
  steps.push({ label: "原图尺寸", value: `${fmt(width)}×${fmt(height)}` });

  let tokens: number;
  let rejected = false;
  let resized = false;

  if (rule.kind === "patch") {
    const sizeRule = patchRuleFor(rule, detail);
    const afterLimit = pixelLimitSteps(steps, width, height, sizeRule?.maxDim ?? null);
    // 像素上限缩放也要标记 resized（原先只在块预算缩小时置位）
    if (afterLimit.w !== width || afterLimit.h !== height) resized = true;
    let w = afterLimit.w;
    let h = afterLimit.h;

    let patches = Math.ceil(w / 32) * Math.ceil(h / 32);
    steps.push({ label: "初始图像块", value: `ceil(${fmt(w)}/32) × ceil(${fmt(h)}/32) = ${fmt(patches)}` });

    const budget = sizeRule?.patchBudget ?? null;
    if (budget && patches > budget) {
      const shrink = Math.sqrt((32 * 32 * budget) / (w * h));
      const wx = (w * shrink) / 32;
      const hy = (h * shrink) / 32;
      const adjusted = shrink * Math.min(Math.floor(wx) / wx, Math.floor(hy) / hy);
      const nw = Math.floor(w * adjusted);
      const nh = Math.floor(h * adjusted);
      const next = Math.ceil(nw / 32) * Math.ceil(nh / 32);
      steps.push({
        label: "超过块预算，按比例缩小",
        value: `预算 ${fmt(budget)}，shrink=${shrink.toFixed(4)}，调整系数=${adjusted.toFixed(4)} → ${fmt(nw)}×${fmt(nh)}`,
      });
      steps.push({ label: "缩小后图像块", value: `ceil(${fmt(nw)}/32) × ceil(${fmt(nh)}/32) = ${fmt(next)}` });
      w = nw;
      h = nh;
      patches = next;
      resized = true;
    } else if (budget) {
      steps.push({ label: "块预算", value: `${fmt(patches)} ≤ ${fmt(budget)}，不缩小` });
    } else {
      steps.push({ label: "块预算", value: "无（保持原尺寸）" });
    }

    if (patches > 30000) {
      rejected = true;
      steps.push({ label: "硬上限检查", value: `${fmt(patches)} > 30,000 → API 会拒绝该请求（不会自动缩小）` });
      tokens = 0;
    } else {
      steps.push({ label: "硬上限检查", value: `${fmt(patches)} ≤ 30,000` });
      tokens = Math.ceil(patches * rule.multiplier);
      steps.push({ label: "乘以模型系数", value: `ceil(${fmt(patches)} × ${rule.multiplier}) = ${fmt(tokens)} tokens` });
    }
    return {
      ...base,
      ok: !rejected,
      effectiveDetail: effective,
      tokens: rejected ? null : tokens,
      rejected,
      resized,
      steps,
    };
  }

  // ---- 分片（tile）规则 ----
  if (detail === "low") {
    tokens = rule.base;
    steps.push({ label: "detail = low", value: `固定消耗基础 token ${fmt(rule.base)}` });
    return { ...base, ok: true, effectiveDetail: detail, tokens, steps };
  }

  let w = width;
  let h = height;
  const fitScale = Math.min(1, 2048 / Math.max(w, h));
  if (fitScale < 1) {
    w = w * fitScale;
    h = h * fitScale;
    resized = true;
    steps.push({ label: "缩放到 2048×2048 以内", value: `× ${fitScale.toFixed(4)} → ${fmt(w)}×${fmt(h)}` });
  } else {
    steps.push({ label: "缩放到 2048×2048 以内", value: "图片更小，不放大" });
  }
  const short = Math.min(w, h);
  if (short > 768) {
    const s2 = 768 / short;
    w = Math.floor(w * s2);
    h = Math.floor(h * s2);
    resized = true;
    steps.push({ label: "短边压到 768px", value: `× ${s2.toFixed(4)}，向下取整 → ${fmt(w)}×${fmt(h)}` });
  } else {
    steps.push({ label: "短边检查", value: `${fmt(short)}px ≤ 768px，不压缩` });
  }
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  tokens = rule.base + tiles * rule.perTile;
  steps.push({ label: "512px 分片数", value: `ceil(${fmt(w)}/512) × ceil(${fmt(h)}/512) = ${fmt(tiles)}` });
  steps.push({ label: "合计", value: `${fmt(rule.base)} + ${fmt(tiles)} × ${fmt(rule.perTile)} = ${fmt(tokens)} tokens` });

  return { ...base, ok: true, effectiveDetail: effective, tokens, resized, steps };
}

/** 给 UI 用的模型列表（按文档顺序） */
export function ruleOptions(): Array<{ label: string; models: string[]; note?: string }> {
  return MODEL_RULES.map((r) => ({ label: r.label, models: r.match, note: r.note }));
}
