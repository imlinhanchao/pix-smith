"use client";

/**
 * 全局「当前生图供应商」上下文：
 * - 右上角 header 的供应商下拉、侧边栏能力置灰、各页面提交时用的 provider 都从这里取
 * - 选中项持久化在 localStorage `studio.imageProvider`
 * - 数据来自 GET /api/models（providers/order/defaultProviderId）；旧服务端只有 imageApi 时合成一个虚拟供应商
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export interface StudioProviderSupports {
  partialImages: boolean;
  transparentBackground: boolean;
  fileIdRefs: boolean;
  mask: boolean;
  svg: boolean;
  /** 分层 SVG（仅 Gemini 官方直连） */
  svgLayering?: boolean;
  /** 图层分解（仅 Gemini 官方直连） */
  layerDecomposition?: boolean;
  /** 交错图文输出（仅 Gemini 官方直连） */
  interleavedText?: boolean;
}

export interface StudioProviderInfo {
  id: string;
  label: string;
  mode: "responses" | "images" | "gemini" | "grok" | "openrouter";
  base: string;
  online: boolean;
  latencyMs: number | null;
  detail: string | null;
  models: string[];
  mainlineModels: string[];
  supports: StudioProviderSupports;
  geminiFlavor?: "google" | "relay" | null;
}

interface ModelsResponse {
  providers?: StudioProviderInfo[];
  order?: string[];
  defaultProviderId?: string | null;
  imageApi?: {
    mode?: "responses" | "images";
    base?: string;
    generationsPath?: string;
    editsPath?: string;
    supports?: StudioProviderSupports;
  } | null;
}

export interface StudioProviderState {
  providers: StudioProviderInfo[];
  selected: StudioProviderInfo | null;
  selectedId: string;
  loading: boolean;
  error: string | null;
  setSelectedId: (id: string) => void;
  reload: (force?: boolean) => Promise<void>;
}

const STORAGE_KEY = "studio.imageProvider";
const LEGACY_PROVIDER: StudioProviderInfo = {
  id: "default",
  label: "默认供应商",
  mode: "responses",
  base: "",
  online: true,
  latencyMs: null,
  detail: null,
  models: [],
  mainlineModels: [],
  supports: { partialImages: true, transparentBackground: true, fileIdRefs: true, mask: true, svg: true },
};

function legacyProvider(data: ModelsResponse): StudioProviderInfo | null {
  const api = data.imageApi;
  if (!api) return null;
  const mode = api.mode === "images" ? "images" : "responses";
  return {
    ...LEGACY_PROVIDER,
    label: mode === "images" ? "默认供应商（RightCode 兼容）" : "默认供应商（OpenAI）",
    mode,
    base: api.base ?? "",
    supports: api.supports ?? LEGACY_PROVIDER.supports,
  };
}

const StudioProviderContext = createContext<StudioProviderState | null>(null);

export function StudioProviderProvider({ children }: { children: ReactNode }) {
  const [providers, setProviders] = useState<StudioProviderInfo[]>([]);
  const [selectedId, setSelectedIdState] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/models${force ? "?force=1" : ""}`, { cache: "no-store" });
      if (res.status === 401) {
        const next = encodeURIComponent(window.location.pathname);
        window.location.href = `/login?next=${next}`;
        return;
      }
      if (!res.ok) throw new Error(`供应商列表获取失败（HTTP ${res.status}）`);
      const data = (await res.json()) as ModelsResponse;
      const raw = Array.isArray(data.providers) && data.providers.length > 0 ? data.providers : null;
      const list = raw
        ? [...raw].sort((a, b) => {
            const order = data.order ?? [];
            const ia = order.indexOf(a.id);
            const ib = order.indexOf(b.id);
            return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib);
          })
        : legacyProvider(data)
          ? [legacyProvider(data)!]
          : [];
      setProviders(list);
      let stored: string | null = null;
      try {
        stored = localStorage.getItem(STORAGE_KEY);
      } catch {
        stored = null;
      }
      const preferred =
        (stored && list.some((p) => p.id === stored) ? stored : null) ??
        (data.defaultProviderId && list.some((p) => p.id === data.defaultProviderId) ? data.defaultProviderId : null) ??
        list[0]?.id ??
        "";
      setSelectedIdState((current) => (current && list.some((p) => p.id === current) ? current : preferred));
    } catch (err) {
      setError(err instanceof Error ? err.message : "供应商列表获取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setSelectedId = useCallback((id: string) => {
    setSelectedIdState(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo<StudioProviderState>(() => {
    const selected = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null;
    return {
      providers,
      selected,
      selectedId: selected?.id ?? "",
      loading,
      error,
      setSelectedId,
      reload: load,
    };
  }, [providers, selectedId, loading, error, setSelectedId, load]);

  return <StudioProviderContext.Provider value={value}>{children}</StudioProviderContext.Provider>;
}

export function useStudioProvider(): StudioProviderState {
  const ctx = useContext(StudioProviderContext);
  if (!ctx) throw new Error("useStudioProvider 必须在 StudioProviderProvider 内使用");
  return ctx;
}
