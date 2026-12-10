/** 供应商 mode → 界面显示名（内部协议 id 不变，只改文案） */
export const PROVIDER_MODE_LABELS: Record<string, string> = {
  responses: "OpenAI",
  images: "RightCode 兼容",
  gemini: "Gemini",
  grok: "Grok",
  openrouter: "OpenRouter",
};

export function providerModeLabel(mode: string | null | undefined): string {
  if (!mode) return "未知";
  return PROVIDER_MODE_LABELS[mode] ?? mode;
}
