import { providerModeLabel } from "./provider-labels";

/**
 * 供应商能力判定（前后端都可用的纯函数，不依赖 Node API）。
 * 页面据此决定某个功能是否可用；不可用时菜单与页面整体置灰。
 */
export interface CapabilityProvider {
  mode?: "responses" | "images" | "gemini" | string | null;
  geminiFlavor?: "google" | "relay" | null;
  supports?: {
    partialImages?: boolean;
    transparentBackground?: boolean;
    fileIdRefs?: boolean;
    mask?: boolean;
    svg?: boolean;
    /** 分层 SVG（task=svg_layering） */
    svgLayering?: boolean;
    /** 图层分解（独立页面） */
    layerDecomposition?: boolean;
    /** 交错图文输出 */
    interleavedText?: boolean;
  } | null;
}

export interface ProviderCapabilities {
  /** 图像生成 / 编辑：所有生图供应商都支持（能力细节不同由参数面板适配） */
  generate: boolean;
  /** 视觉分析：当前 analyze 走 OpenAI Responses 协议，只有 responses 供应商可用 */
  analyze: boolean;
  /** 透明背景（表情包逐张静态贴纸等） */
  transparent: boolean;
  /** 动态贴纸 / MemeSticker 技能（GIF 与贴纸表切图）：只有 responses 供应商 */
  animatedStickers: boolean;
  /** 分层 SVG：Gemini 官方直连（docs：nano-banana-3 的 imageConfig.task） */
  svgLayering: boolean;
  /** 图层分解：Gemini 官方直连 */
  layerDecomposition: boolean;
  /** 交错文本 + 多图输出：Gemini 官方直连 */
  interleavedText: boolean;
}

export function providerCapabilities(provider: CapabilityProvider | null | undefined): ProviderCapabilities {
  const mode = provider?.mode ?? null;
  return {
    generate: Boolean(provider),
    analyze: mode === "responses",
    transparent: Boolean(provider?.supports?.transparentBackground),
    animatedStickers: mode === "responses",
    svgLayering: Boolean(provider?.supports?.svgLayering),
    layerDecomposition: Boolean(provider?.supports?.layerDecomposition),
    interleavedText: Boolean(provider?.supports?.interleavedText),
  };
}

/** 页面/菜单置灰时的统一提示 */
export function unavailableReason(capability: keyof ProviderCapabilities, provider: CapabilityProvider | null | undefined): string {
  const mode = provider?.mode ? `（${providerModeLabel(provider.mode)}）` : "";
  switch (capability) {
    case "analyze":
      return `当前供应商${mode}不支持视觉分析：视觉分析走 OpenAI 协议，请到右上角切换到 OpenAI 供应商。`;
    case "transparent":
      return `当前供应商${mode}不支持透明背景：表情包工坊需要 OpenAI 或 Gemini（Nano Banana）供应商。`;
    case "animatedStickers":
      return `当前供应商${mode}不支持 GIF / 贴纸表：动态表情包与 MemeSticker 技能需要 OpenAI 供应商。`;
    case "svgLayering":
      return `当前供应商${mode}不支持分层 SVG：需要 Gemini 官方直连（兼容中转不支持 imageConfig.task）。`;
    case "layerDecomposition":
      return `当前供应商${mode}不支持图层分解：需要 Gemini 官方直连 + gemini-nano-banana-3。`;
    case "interleavedText":
      return `当前供应商${mode}不支持交错图文：需要 Gemini 官方直连。`;
    default:
      return `当前供应商${mode}不支持该功能。`;
  }
}
