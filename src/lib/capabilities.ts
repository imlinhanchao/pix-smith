/**
 * 供应商能力判定（前后端都可用的纯函数，不依赖 Node API）。
 * 页面据此决定某个功能是否可用；不可用时菜单与页面整体置灰。
 */
export interface CapabilityProvider {
  mode?: "responses" | "images" | "gemini" | string | null;
  supports?: {
    partialImages?: boolean;
    transparentBackground?: boolean;
    fileIdRefs?: boolean;
    mask?: boolean;
    svg?: boolean;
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
}

export function providerCapabilities(provider: CapabilityProvider | null | undefined): ProviderCapabilities {
  const mode = provider?.mode ?? null;
  return {
    generate: Boolean(provider),
    analyze: mode === "responses",
    transparent: Boolean(provider?.supports?.transparentBackground),
    animatedStickers: mode === "responses",
  };
}

/** 页面/菜单置灰时的统一提示 */
export function unavailableReason(capability: keyof ProviderCapabilities, provider: CapabilityProvider | null | undefined): string {
  const mode = provider?.mode ? `（${provider.mode}）` : "";
  switch (capability) {
    case "analyze":
      return `当前供应商${mode}不支持视觉分析：视觉分析走 OpenAI Responses 协议，请到右上角切换到 Responses 供应商。`;
    case "transparent":
      return `当前供应商${mode}不支持透明背景：表情包工坊需要 Responses 或 Gemini（Nano Banana）供应商。`;
    case "animatedStickers":
      return `当前供应商${mode}不支持 GIF / 贴纸表：动态表情包与 MemeSticker 技能需要 Responses 供应商。`;
    default:
      return `当前供应商${mode}不支持该功能。`;
  }
}
