export interface ImageGenCall {
  type?: string;
  result?: string | null;
  revised_prompt?: string | null;
  status?: string;
  output_format?: string;
  size?: string;
  quality?: string;
  background?: string;
  action?: string;
  error?: { code?: string; message?: string } | null;
}

export function findImageCall(response: Record<string, unknown> | null | undefined): ImageGenCall | null {
  const output = (response?.output ?? []) as Array<Record<string, unknown>>;
  const hit = output.find((item) => item.type === "image_generation_call");
  return (hit as ImageGenCall) ?? null;
}

export function outputText(response: Record<string, unknown> | null | undefined): string {
  const output = (response?.output ?? []) as Array<Record<string, unknown>>;
  const parts: string[] = [];
  for (const item of output) {
    if (item.type !== "message") continue;
    for (const c of (item.content ?? []) as Array<Record<string, unknown>>) {
      if (c.type === "output_text" && typeof c.text === "string") parts.push(c.text);
    }
  }
  return parts.join("\n").trim();
}

export function outputRefusals(response: Record<string, unknown> | null | undefined): string[] {
  const output = (response?.output ?? []) as Array<Record<string, unknown>>;
  const refusals: string[] = [];
  for (const item of output) {
    if (item.type !== "message") continue;
    for (const c of (item.content ?? []) as Array<Record<string, unknown>>) {
      if (c.type === "refusal" && typeof c.refusal === "string") refusals.push(c.refusal);
    }
  }
  return refusals;
}
