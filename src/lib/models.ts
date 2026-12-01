import { openaiFetch } from "./openai";

export interface ModelCatalog {
  mainline: string[];
  image: string[];
  all: string[];
  source: "api" | "fallback";
  fetchedAt: string;
}

export const DEFAULT_MAINLINE_MODEL = "gpt-6.2-astra";
export const DEFAULT_IMAGE_MODEL = "gpt-image-2.6-sunburst";

const FALLBACK_MAINLINE = [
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

const FALLBACK_IMAGE = [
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

const NON_CHAT = /(embedding|tts|whisper|transcribe|moderation|dall-e|realtime|audio|image|sora|rerank|search|computer-use|codex-mini)/i;
const IMAGE_MODEL = /^(gpt-image|chatgpt-image)/i;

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

function sortIds(ids: Iterable<string>): string[] {
  return [...ids]
    .filter(Boolean)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function dedupe(list: string[]): string[] {
  return [...new Set(list)];
}

const g = globalThis as unknown as { __modelCache?: { at: number; data: ModelCatalog } };
const TTL_MS = 5 * 60 * 1000;

export async function getModelCatalog(force = false): Promise<ModelCatalog> {
  const cached = g.__modelCache;
  if (!force && cached && Date.now() - cached.at < TTL_MS) return cached.data;

  let data: ModelCatalog;
  try {
    const res = await openaiFetch("/models", { method: "GET", timeoutMs: 20_000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (body.data ?? []).map((m) => m.id ?? "").filter(Boolean);
    if (ids.length === 0) throw new Error("empty model list");
    const image = sortIds(dedupe([...ids.filter((id) => IMAGE_MODEL.test(id)), ...FALLBACK_IMAGE]));
    const mainline = sortIds(
      dedupe([...ids.filter((id) => !IMAGE_MODEL.test(id) && !NON_CHAT.test(id)), ...FALLBACK_MAINLINE]),
    );
    data = { mainline, image, all: [...mainline, ...image], source: "api", fetchedAt: new Date().toISOString() };
  } catch {
    data = {
      mainline: sortIds(dedupe(FALLBACK_MAINLINE)),
      image: sortIds(dedupe(FALLBACK_IMAGE)),
      all: [],
      source: "fallback",
      fetchedAt: new Date().toISOString(),
    };
    data.all = [...data.mainline, ...data.image];
  }
  g.__modelCache = { at: Date.now(), data };
  return data;
}
