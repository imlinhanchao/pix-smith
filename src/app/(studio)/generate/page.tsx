"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  DEFAULT_GENERATE_PARAMS,
  OUTPUT_FORMATS,
  QUALITY_OPTIONS,
  SIZE_PRESETS,
  buildGenerateRequest,
  type GeneratePayload,
  type ImageRef,
} from "@/lib/requests";
import { DEFAULT_IMAGE_PRICES, imageGenCost, int, usd, type ImagePrices, type UsageLike } from "@/lib/pricing";
import CodeTabs from "./CodeTabs";
import ErrorPanel, { CopyButton, type UiError } from "./ErrorPanel";

const DEFAULT_MODEL = "gpt-6.2-astra";
const NEXT_IMAGE_HOST = "gpt-image-2.6-sunburst";

const EXAMPLES = [
  "Generate an image of gray tabby cat hugging an otter with an orange scarf",
  "一只在雨夜的东京街头等车的柴犬，霓虹灯倒影，电影感",
  "把参考图里的产品背景换成纯白影棚，保留产品本身不动",
];

interface ModelCatalog {
  mainline: string[];
  image: string[];
  source: "api" | "fallback";
  fetchedAt: string;
}

interface RefImage {
  id: string;
  kind: "url" | "data" | "file";
  url?: string;
  dataUrl?: string;
  fileId?: string;
  name?: string;
  width?: number;
  height?: number;
  note?: string;
}

interface GenResult {
  runId: string;
  text: string;
  asset: { id: string; url: string; mime: string } | null;
  revisedPrompt: string | null;
  size: string | null;
  quality: string | null;
  usage: UsageLike | null;
  status: string;
}

interface GenParams {
  imageModel: string;
  action: "auto" | "generate" | "edit";
  size: string;
  quality: string;
  background: "auto" | "transparent" | "opaque";
  outputFormat: "png" | "webp" | "jpeg" | "gif" | "svg";
  outputCompression: number;
  moderation: "auto" | "low";
  partialImages: number;
  frameCount?: number;
  frameDurationMs?: number;
}

let seq = 0;
const uid = () => `img_${Date.now()}_${seq++}`;

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

async function imageDims(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = src;
  });
}

function validateCustomSize(size: string): string | null {
  if (!/^\d{2,4}x\d{2,4}$/.test(size)) return "格式应为 宽x高，例如 1536x864";
  const [w, h] = size.split("x").map(Number);
  if (w % 16 !== 0 || h % 16 !== 0) return "宽高都必须能被 16 整除";
  const ratio = w / h;
  if (ratio > 3 || ratio < 1 / 3) return "宽高比必须在 1:3 到 3:1 之间";
  if (Math.max(w, h) > 3840 || Math.max(w, h) > 3840) return "最长边不能超过 3840px";
  if (w > 3840 || h > 2160) return "不能超过 3840×2160";
  const pixels = w * h;
  if (pixels < 655_360) return "总像素太少（至少 655,360，约 1024×640）";
  if (pixels > 8_294_400) return "总像素过多（上限 8,294,400）";
  return null;
}

export default function GeneratePage() {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [prompt, setPrompt] = useState("");
  const [images, setImages] = useState<RefImage[]>([]);
  const [params, setParams] = useState<GenParams>({ ...DEFAULT_GENERATE_PARAMS, imageModel: NEXT_IMAGE_HOST });
  const [customSize, setCustomSize] = useState("");
  const [sizeMode, setSizeMode] = useState<"preset" | "custom">("preset");

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [partial, setPartial] = useState<string | null>(null);
  const [partialCount, setPartialCount] = useState(0);
  const [result, setResult] = useState<GenResult | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [requestPreview, setRequestPreview] = useState<Record<string, unknown> | null>(null);

  const [prices, setPrices] = useState<ImagePrices>(DEFAULT_IMAGE_PRICES);
  const [showPrices, setShowPrices] = useState(false);
  const [urlDraft, setUrlDraft] = useState("");
  const [fileIdDraft, setFileIdDraft] = useState("");
  const fileInput = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // ---------- 初始化：模型目录、价格、历史复现 ----------
  useEffect(() => {
    fetch("/api/models")
      .then(async (res) => {
        if (res.status === 401) {
          window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
          return null;
        }
        if (!res.ok) throw new Error(`模型列表获取失败（HTTP ${res.status}）`);
        return (await res.json()) as ModelCatalog;
      })
      .then((data) => {
        if (!data) return;
        setCatalog(data);
        if (data.mainline.length && !data.mainline.includes(model)) setModel(data.mainline[0]);
        if (data.image.length && !data.image.includes(params.imageModel)) {
          const preferred = data.image.find((m) => m.includes("2.6-sunburst")) ?? data.image[0];
          setParams((p) => ({ ...p, imageModel: preferred }));
        }
      })
      .catch((err: Error) => setCatalogError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("studio.imagePrices");
      if (raw) setPrices({ ...DEFAULT_IMAGE_PRICES, ...(JSON.parse(raw) as Partial<ImagePrices>) });
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("studio.imagePrices", JSON.stringify(prices));
    } catch {
      /* ignore */
    }
  }, [prices]);

  // ?fromRun=<id> —— 从历史记录复现参数
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("fromRun");
    if (!id) return;
    (async () => {
      try {
        const res = await fetch(`/api/runs/${id}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          run: { id: string; model: string; prompt: string };
          request: Record<string, unknown> | null;
          response: Record<string, unknown> | null;
          usage: UsageLike | null;
          assets: Array<{ id: string; role: string; mime: string }>;
        };
        const req = data.request ?? {};
        const tool = ((req.tools as Array<Record<string, unknown>> | undefined) ?? [])[0] ?? {};
        setModel(data.run.model || DEFAULT_MODEL);
        setPrompt(data.run.prompt || "");
        setParams((p) => ({
          ...p,
          imageModel: String(tool.model ?? p.imageModel),
          action: (tool.action as GenParams["action"]) ?? p.action,
          size: String(tool.size ?? p.size),
          quality: String(tool.quality ?? p.quality),
          background: (tool.background as GenParams["background"]) ?? p.background,
          outputFormat: (tool.output_format as GenParams["outputFormat"]) ?? p.outputFormat,
          outputCompression: Number(tool.output_compression ?? p.outputCompression),
          moderation: (tool.moderation as GenParams["moderation"]) ?? p.moderation,
          partialImages: Number(tool.partial_images ?? p.partialImages),
        }));

        const input = req.input;
        const parts = Array.isArray(input)
          ? (((input[0] as Record<string, unknown>)?.content as Array<Record<string, unknown>>) ?? [])
          : [];
        const refs: RefImage[] = [];
        for (const part of parts) {
          const url = part.image_url;
          if (typeof url !== "string") continue;
          if (url.startsWith("asset://")) {
            const assetId = url.slice("asset://".length);
            const blobRes = await fetch(`/api/assets/${assetId}`);
            if (!blobRes.ok) continue;
            const blob = await blobRes.blob();
            const dataUrl = await new Promise<string>((resolve) => {
              const r = new FileReader();
              r.onload = () => resolve(String(r.result));
              r.readAsDataURL(blob);
            });
            const dims = await imageDims(dataUrl);
            refs.push({ id: uid(), kind: "data", dataUrl, name: "历史参考图", ...dims });
          } else {
            refs.push({ id: uid(), kind: "url", url });
          }
        }
        if (refs.length) setImages(refs);

        // 把历史里的输出图直接显示在结果区，方便“复现”时对照
        const outputAsset = data.assets.find((a) => a.role === "output");
        const outputCall = ((data.response?.output as Array<Record<string, unknown>> | undefined) ?? []).find(
          (item) => item.type === "image_generation_call",
        );
        if (outputAsset && outputCall) {
          setResult({
            runId: data.run.id,
            text: "",
            asset: { id: outputAsset.id, url: `/api/assets/${outputAsset.id}`, mime: outputAsset.mime },
            revisedPrompt: (outputCall.revised_prompt as string | null) ?? null,
            size: (outputCall.size as string | null) ?? null,
            quality: (outputCall.quality as string | null) ?? null,
            usage: data.usage ?? null,
            status: String(outputCall.status ?? "completed"),
          });
          setStatusText("已从历史载入结果");
        }
      } catch {
        /* 复现失败不阻塞页面 */
      }
    })();
  }, []);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (list.length === 0) return;
    const next: RefImage[] = [];
    for (const file of list.slice(0, 16)) {
      try {
        const dataUrl = await fileToDataUrl(file);
        const dims = await imageDims(dataUrl);
        next.push({ id: uid(), kind: "data", dataUrl, name: file.name, ...dims });
      } catch {
        /* skip */
      }
    }
    setImages((prev) => [...prev, ...next].slice(0, 16));
  }, []);

  async function addUrl() {
    const url = urlDraft.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url) && !url.startsWith("data:image/")) {
      setError({ message: "图片 URL 需要以 http(s):// 开头，或直接上传本地文件", code: "invalid_image_url" });
      return;
    }
    const dims = url.startsWith("data:") ? await imageDims(url) : await imageDims(url);
    const item: RefImage = { id: uid(), kind: "url", url, width: dims.width, height: dims.height };
    setImages((prev) => [...prev, item].slice(0, 16));
    setUrlDraft("");
  }

  function addFileId() {
    const id = fileIdDraft.trim();
    if (!id) return;
    if (!/^file-/.test(id)) {
      setError({ message: "file_id 通常以 file- 开头", code: "invalid_file_id" });
      return;
    }
    const item: RefImage = { id: uid(), kind: "file", fileId: id, name: id };
    setImages((prev) => [...prev, item].slice(0, 16));
    setFileIdDraft("");
  }

  const effectiveSize = sizeMode === "custom" ? customSize.trim() : params.size;
  const sizeIssue = sizeMode === "custom" ? validateCustomSize(customSize.trim()) : null;

  const payload: GeneratePayload = useMemo(
    () => ({
      model,
      prompt,
      images: images.map<ImageRef>((img) => {
        const meta = { name: img.name, width: img.width, height: img.height };
        if (img.kind === "url") return { kind: "url", url: img.url ?? "", ...meta };
        if (img.kind === "data") return { kind: "data", dataUrl: img.dataUrl ?? "", ...meta };
        return { kind: "file", fileId: img.fileId ?? "", ...meta };
      }),
      params: {
        ...params,
        size: effectiveSize,
        outputCompression: params.outputCompression,
      },
    }),
    [model, prompt, images, params, effectiveSize],
  );

  const previewBody = useMemo(() => {
    try {
      return buildGenerateRequest({ ...payload, stream: params.partialImages > 0 });
    } catch {
      return null;
    }
  }, [payload, params.partialImages]);

  function resetResult() {
    setResult(null);
    setError(null);
    setPartial(null);
    setPartialCount(0);
    setStatusText("");
  }

  async function submit() {
    if (running) return;
    setError(null);
    if (!prompt.trim()) {
      setError({ message: "请先写提示词", code: "empty_prompt" });
      return;
    }
    if (sizeMode === "custom" && sizeIssue) {
      setError({ message: `自定义尺寸不合法：${sizeIssue}`, code: "invalid_size" });
      return;
    }
    resetResult();
    setRunning(true);
    setStatusText("正在提交…");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, stream: true }),
        signal: controller.signal,
      });

      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }

      const ctype = res.headers.get("content-type") ?? "";
      if (!res.ok || !res.body || !ctype.includes("text/event-stream")) {
        const data = (await res.json().catch(() => ({}))) as { error?: UiError };
        setError(data.error ?? { message: `请求失败（HTTP ${res.status}）`, code: `http_${res.status}` });
        setRunning(false);
        return;
      }

      setStatusText("已提交，等待生成…");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx !== -1) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          idx = buffer.indexOf("\n\n");
          const dataLine = chunk
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("");
          if (!dataLine) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(dataLine) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = String(evt.type ?? "");
          if (type === "start") {
            setStatusText("生成中…");
          } else if (type === "partial") {
            const b64 = String(evt.b64 ?? "");
            if (b64) {
              const mime = params.outputFormat === "jpeg" ? "jpeg" : params.outputFormat;
              setPartial(`data:image/${mime};base64,${b64}`);
              setPartialCount((n) => n + 1);
              setStatusText("实时预览中…");
            }
          } else if (type === "done") {
            setResult({
              runId: String(evt.runId ?? ""),
              text: String(evt.text ?? ""),
              asset: (evt.asset as GenResult["asset"]) ?? null,
              revisedPrompt: (evt.revisedPrompt as string | null) ?? null,
              size: (evt.size as string | null) ?? null,
              quality: (evt.quality as string | null) ?? null,
              usage: (evt.usage as UsageLike | null) ?? null,
              status: String(evt.status ?? "completed"),
            });
            setStatusText("完成");
          } else if (type === "error") {
            setError(evt.error as UiError);
            setStatusText("失败");
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setStatusText("已取消");
      } else {
        setError({ message: (err as Error).message, code: "network_error" });
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }

  function cancel() {
    abortRef.current?.abort();
    setRunning(false);
    setStatusText("已取消");
  }

  async function download() {
    if (!result?.asset) return;
    const res = await fetch(result.asset.url);
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ext = result.asset.mime === "image/jpeg" ? "jpg" : result.asset.mime.split("/")[1] ?? "png";
    a.href = url;
    a.download = `studio-${result.runId.slice(0, 8)}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const cost = result?.usage ? imageGenCost(result.usage, prices) : null;
  const shownImage = partial ?? result?.asset?.url ?? null;
  const mainlineOptions = catalog?.mainline ?? [DEFAULT_MODEL];
  const imageOptions = catalog?.image ?? [NEXT_IMAGE_HOST];

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Responses API · image_generation</div>
          <h1 className="page-title">生成 / 编辑图像</h1>
          <p className="page-sub">
            主模型决定理解与改写，<span className="mono">tools[].model</span> 决定画图。支持参考图编辑、实时过程图与完整参数面板。
          </p>
        </div>
        <div className="row wrap">
          <span className="badge">{catalog?.source === "api" ? "模型目录已同步" : "模型目录（离线兜底）"}</span>
          <span className="badge badge-info mono">/v1/responses</span>
        </div>
      </header>

      <div className="split">
        {/* ------------------------------ 左：控制区 ------------------------------ */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">提示词</h2>
              <span className="badge">{prompt.length.toLocaleString()} / 32,000</span>
            </div>
            <div className="panel-body">
              <textarea
                className="textarea"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="描述你想要的画面；有参考图时描述要改什么。"
                rows={5}
                maxLength={32000}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
              <div className="row wrap" style={{ marginTop: 10 }}>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setPrompt(ex)}
                    title="填入示例"
                    style={{ maxWidth: 230, overflow: "hidden", textOverflow: "ellipsis" }}
                  >
                    {ex.length > 22 ? `${ex.slice(0, 22)}…` : ex}
                  </button>
                ))}
              </div>
              <div className="hint" style={{ marginTop: 8 }}>
                按 <span className="mono">Ctrl/⌘ + Enter</span> 快速生成
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                参考图 <span className="badge">{images.length} / 16</span>
              </h2>
              <button type="button" className="btn btn-sm" onClick={() => fileInput.current?.click()} disabled={images.length >= 16}>
                上传本地图片
              </button>
            </div>
            <div className="panel-body">
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />

              {images.length > 0 ? (
                <div className="thumbs" style={{ marginBottom: 12 }}>
                  {images.map((img) => (
                    <div className="thumb-wrap" key={img.id} title={img.name ?? img.url ?? img.fileId}>
                      {img.kind === "url" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={img.url} alt={img.name ?? "参考图"} />
                      ) : img.kind === "data" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={img.dataUrl} alt={img.name ?? "参考图"} />
                      ) : (
                        <div style={{ display: "grid", placeItems: "center", height: "100%", fontSize: 10 }} className="mono">
                          FILE ID
                        </div>
                      )}
                      <button
                        type="button"
                        className="thumb-remove"
                        onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                        aria-label="移除"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input mono"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void addUrl();
                    }
                  }}
                  placeholder="https://… 图片 URL"
                />
                <button type="button" className="btn" onClick={() => void addUrl()} disabled={!urlDraft.trim()}>
                  添加
                </button>
              </div>
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <input
                  className="input mono"
                  value={fileIdDraft}
                  onChange={(e) => setFileIdDraft(e.target.value)}
                  placeholder="file-… 已有 File ID（可选）"
                />
                <button type="button" className="btn" onClick={addFileId} disabled={!fileIdDraft.trim()}>
                  添加
                </button>
              </div>
              <div className="hint" style={{ marginTop: 10 }}>
                参考图会作为 <span className="mono">input_image</span> 传给模型。有参考图时 <span className="mono">action</span> 会自动落到
                edit。
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">生成参数</h2>
              <span className="badge mono">{params.imageModel}</span>
            </div>
            <div className="panel-body">
              <div className="field">
                <label className="label" htmlFor="mainline">
                  主模型 <span className="opt">Responses API 的 model</span>
                </label>
                <select id="mainline" className="select mono" value={model} onChange={(e) => setModel(e.target.value)}>
                  {mainlineOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                {catalogError ? <div className="hint">模型目录获取失败：{catalogError}</div> : null}
              </div>

              <div className="grid-2" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="imageModel">
                    图像模型 <span className="opt">tools[].model</span>
                  </label>
                  <select
                    id="imageModel"
                    className="select mono"
                    value={params.imageModel}
                    onChange={(e) => setParams((p) => ({ ...p, imageModel: e.target.value }))}
                  >
                    {imageOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="action">
                    action
                  </label>
                  <select
                    id="action"
                    className="select mono"
                    value={params.action}
                    onChange={(e) => setParams((p) => ({ ...p, action: e.target.value as GenParams["action"] }))}
                  >
                    <option value="auto">auto</option>
                    <option value="generate">generate</option>
                    <option value="edit">edit</option>
                  </select>
                </div>
              </div>

              <div className="grid-2" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="sizeMode">
                    尺寸
                  </label>
                  <select
                    id="sizeMode"
                    className="select"
                    value={sizeMode === "custom" ? "custom" : params.size}
                    onChange={(e) => {
                      if (e.target.value === "custom") {
                        setSizeMode("custom");
                        setCustomSize(params.size === "auto" ? "1536x864" : params.size);
                      } else {
                        setSizeMode("preset");
                        setParams((p) => ({ ...p, size: e.target.value }));
                      }
                    }}
                  >
                    {SIZE_PRESETS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                    <option value="custom">自定义 WxH…</option>
                  </select>
                  {sizeMode === "custom" ? (
                    <>
                      <input
                        className="input mono"
                        value={customSize}
                        onChange={(e) => setCustomSize(e.target.value)}
                        placeholder="1536x864"
                      />
                      <div className="hint" style={{ color: sizeIssue ? "var(--danger)" : undefined }}>
                        {sizeIssue ?? "宽高需被 16 整除、比例 1:3～3:1、总像素 655,360～8,294,400"}
                      </div>
                    </>
                  ) : null}
                </div>
                <div className="field">
                  <label className="label" htmlFor="quality">
                    quality
                  </label>
                  <select
                    id="quality"
                    className="select mono"
                    value={params.quality}
                    onChange={(e) => setParams((p) => ({ ...p, quality: e.target.value }))}
                  >
                    {QUALITY_OPTIONS.map((q) => (
                      <option key={q} value={q}>
                        {q}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid-3" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="background">
                    background
                  </label>
                  <select
                    id="background"
                    className="select mono"
                    value={params.background}
                    onChange={(e) => setParams((p) => ({ ...p, background: e.target.value as GenParams["background"] }))}
                  >
                    <option value="auto">auto</option>
                    <option value="opaque">opaque</option>
                    <option value="transparent">transparent</option>
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="format">
                    output_format
                  </label>
                  <select
                    id="format"
                    className="select mono"
                    value={params.outputFormat}
                    onChange={(e) => setParams((p) => ({ ...p, outputFormat: e.target.value as GenParams["outputFormat"] }))}
                  >
                    {OUTPUT_FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="moderation">
                    moderation
                  </label>
                  <select
                    id="moderation"
                    className="select mono"
                    value={params.moderation}
                    onChange={(e) => setParams((p) => ({ ...p, moderation: e.target.value as GenParams["moderation"] }))}
                  >
                    <option value="auto">auto</option>
                    <option value="low">low</option>
                  </select>
                </div>
              </div>

              <div className="grid-2" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="compression">
                    output_compression <span className="opt">{params.outputCompression}</span>
                  </label>
                  <input
                    id="compression"
                    type="range"
                    min={0}
                    max={100}
                    value={params.outputCompression}
                    disabled={params.outputFormat !== "jpeg" && params.outputFormat !== "webp"}
                    onChange={(e) => setParams((p) => ({ ...p, outputCompression: Number(e.target.value) }))}
                    style={{ accentColor: "var(--accent)" }}
                  />
                  <div className="hint">仅 jpeg / webp 生效</div>
                </div>
                <div className="field">
                  <label className="label">
                    过程图 partial_images <span className="opt">{params.partialImages}</span>
                  </label>
                  <div className="tabs">
                    {[0, 1, 2, 3].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`tab${params.partialImages === n ? " active" : ""}`}
                        onClick={() => setParams((p) => ({ ...p, partialImages: n }))}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <div className="hint">每张过程图会在流式事件里返回，实时显示在右侧</div>
                </div>
              </div>
              {params.outputFormat === "gif" ? (
                <div className="grid-2" style={{ marginTop: 16 }}>
                  <div className="field">
                    <label className="label" htmlFor="frameCount">
                      frame_count <span className="opt">2–16，GIF 专用</span>
                    </label>
                    <input
                      id="frameCount"
                      className="input mono"
                      type="number"
                      min={2}
                      max={16}
                      value={params.frameCount ?? 9}
                      onChange={(e) => setParams((p) => ({ ...p, frameCount: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="frameDuration">
                      frame_duration_ms
                    </label>
                    <input
                      id="frameDuration"
                      className="input mono"
                      type="number"
                      min={20}
                      max={2000}
                      step={10}
                      value={params.frameDurationMs ?? 200}
                      onChange={(e) => setParams((p) => ({ ...p, frameDurationMs: Number(e.target.value) }))}
                    />
                  </div>
                  <div className="hint" style={{ gridColumn: "1 / -1" }}>
                    GIF 不支持过程图与自定义压缩；帧尺寸 × 帧数不能超过 3840px 画布，1024×1024 建议只用 2–4 帧。
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <details className="panel" open={showPrices} onToggle={(e) => setShowPrices((e.target as HTMLDetailsElement).open)}>
            <summary
              style={{
                cursor: "pointer",
                padding: "14px 20px",
                fontSize: 13,
                fontWeight: 600,
                listStyle: "none",
              }}
            >
              费用单价（可编辑，用于估算）
            </summary>
            <div className="panel-body" style={{ paddingTop: 0 }}>
              <div className="grid-3">
                {(
                  [
                    ["imageOutputPerM", "图像输出 $/M"],
                    ["imageInputPerM", "图像输入 $/M"],
                    ["textInputPerM", "文本输入 $/M"],
                  ] as const
                ).map(([key, label]) => (
                  <div className="field" key={key}>
                    <label className="label">{label}</label>
                    <input
                      className="input mono"
                      type="number"
                      step="0.01"
                      min={0}
                      value={prices[key]}
                      onChange={(e) => setPrices((p) => ({ ...p, [key]: Number(e.target.value) }))}
                    />
                  </div>
                ))}
              </div>
              <div className="hint" style={{ marginTop: 10 }}>
                默认值取自文档公开单价（GPT-Image-2.5 档位）。文档没有给出每尺寸/每质量的输出 token 表，所以费用按真实响应的 usage
                token 计算，属于估算。
              </div>
            </div>
          </details>

          <div className="row" style={{ gap: 10 }}>
            <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={() => void submit()} disabled={running}>
              {running ? (
                <>
                  <span className="spinner" /> {statusText || "生成中…"}
                </>
              ) : (
                <>生成图像</>
              )}
            </button>
            {running ? (
              <button type="button" className="btn" onClick={cancel}>
                取消
              </button>
            ) : null}
          </div>
        </div>

        {/* ------------------------------ 右：结果区 ------------------------------ */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                结果
                {result ? <span className="badge badge-ok">completed</span> : running ? <span className="badge badge-info">running</span> : null}
              </h2>
              <div className="row" style={{ gap: 8 }}>
                {result ? <Link className="badge" href={`/history?highlight=${result.runId}`}>已存入历史</Link> : null}
              </div>
            </div>
            <div className="panel-body">
              <div className="image-stage">
                {shownImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={shownImage} alt={result?.revisedPrompt ?? "生成结果"} />
                ) : (
                  <div className="empty" style={{ padding: 24 }}>
                    <div className="empty-icon">
                      <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
                        <rect x="3" y="3" width="18" height="18" rx="3" />
                        <circle cx="8.5" cy="8.5" r="1.6" />
                        <path d="M21 15.5 16.5 11 7 20.5" />
                      </svg>
                    </div>
                    {running ? statusText || "生成中…" : "还没有结果：写提示词后点“生成图像”"}
                  </div>
                )}
              </div>

              {running || partial ? (
                <div className="row" style={{ marginTop: 12, gap: 10 }}>
                  {running ? <span className="spinner" /> : null}
                  <span className="hint">
                    {statusText}
                    {partialCount > 0 ? ` · 已收到 ${partialCount} 张过程图` : ""}
                  </span>
                </div>
              ) : null}

              {result ? (
                <div className="row wrap" style={{ marginTop: 14, gap: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void download()}>
                    下载图片
                  </button>
                  {result.asset ? <CopyButton text={result.asset.url} label="复制图片链接" /> : null}
                  <button type="button" className="btn btn-sm" onClick={() => void submit()} disabled={running}>
                    再生成一次
                  </button>
                  <Link className="btn btn-sm" href={`/history?highlight=${result.runId}`}>
                    查看历史记录
                  </Link>
                </div>
              ) : null}
            </div>

            {result ? (
              <div className="panel-foot">
                <div className="row wrap" style={{ gap: 8 }}>
                  {result.size ? <span className="tag">{result.size}</span> : null}
                  {result.quality ? <span className="tag">quality: {result.quality}</span> : null}
                  <span className="tag">{params.imageModel}</span>
                </div>
                <span className="hint mono">{result.runId.slice(0, 8)}</span>
              </div>
            ) : null}
          </section>

          {error ? <ErrorPanel error={error} /> : null}

          {result ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">用量与费用</h2>
                <span className="badge">估算</span>
              </div>
              <div className="panel-body">
                <div className="stats" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
                  <div className="stat">
                    <div className="stat-label">图像输出 tokens</div>
                    <div className="stat-value">{int(cost?.imageOutputTokens)}</div>
                    <div className="stat-sub">{result.usage ? "" : "响应未返回 usage"}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">估算费用</div>
                    <div className="stat-value">{usd(cost?.usd)}</div>
                    <div className="stat-sub">按 {usd(prices.imageOutputPerM)} / M 输出 token 折算</div>
                  </div>
                </div>

                {cost && cost.lines.some((l) => l.tokens > 0) ? (
                  <table className="table" style={{ marginTop: 14 }}>
                    <thead>
                      <tr>
                        <th>项目</th>
                        <th>tokens</th>
                        <th>单价 / M</th>
                        <th>小计</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cost.lines
                        .filter((l) => l.tokens > 0)
                        .map((l) => (
                          <tr key={l.label}>
                            <td>{l.label}</td>
                            <td className="mono">{int(l.tokens)}</td>
                            <td className="mono">{usd(l.unitPrice)}</td>
                            <td className="mono">{usd(l.usd)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                ) : null}

                {result.revisedPrompt ? (
                  <div style={{ marginTop: 14 }}>
                    <div className="label">模型改写后的提示词（revised_prompt）</div>
                    <div className="hint" style={{ marginTop: 4 }}>
                      {result.revisedPrompt}
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {previewBody ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">等价请求</h2>
                <span className="badge mono">POST /v1/responses</span>
              </div>
              <div className="panel-body">
                <CodeTabs body={previewBody} kind="generate" />
              </div>
            </section>
          ) : null}

          <details className="panel">
            <summary style={{ cursor: "pointer", padding: "14px 20px", fontSize: 13, fontWeight: 600, listStyle: "none" }}>
              这一页对应文档里的哪些能力？
            </summary>
            <div className="panel-body" style={{ paddingTop: 0 }}>
              <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                <li>Responses API + <span className="mono">tools:[{"{"}type:&quot;image_generation&quot;{"}"}]</span> 生成图像</li>
                <li>图像模型放在 <span className="mono">tools[].model</span>，主模型用 <span className="mono">gpt-5</span> 及更新的主线模型</li>
                <li>参考图走普通 <span className="mono">input_image</span>，<span className="mono">action: &quot;edit&quot;</span> 触发改图</li>
                <li><span className="mono">partial_images</span> 流式返回过程图；每张过程图额外计入 100 个图像输出 token</li>
                <li>审核拦截返回 <span className="mono">error.code = moderation_blocked</span>，不自动重试，改提示词再试</li>
              </ul>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
