"use client";

/**
 * 图层分解（Gemini Nano Banana 3）。
 *
 * 把一张图拆成 3–6 个「全画布对齐」的图层：第 1 层是 inpaint 过的背景（不透明 JPEG），
 * 之后每层是一个前景元素（透明 RGBA PNG，位置/缩放与原图一致）。
 *
 * 请求走 /api/generate + params.task="layer_decomposition"，服务端负责拼注册层提示词、
 * 落盘多张图并按 z 序返回。只有 Gemini 官方直连 + gemini-nano-banana-3 可用（中转不支持）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useStudioProvider } from "@/components/provider-context";
import { DEFAULT_GENERATE_PARAMS, GEMINI_ASPECT_RATIOS, type ImageRef } from "@/lib/requests";
import { GEMINI_IMAGE_PRICES, imageGenCost, int, usd, type UsageLike } from "@/lib/pricing";
import { buildPsd, type PsdLayerInput } from "@/lib/psd";
import type { RgbaImage } from "@/lib/png";
import ErrorPanel, { type UiError } from "../generate/ErrorPanel";

const DEFAULT_SPECS = "红色咖啡杯\n盆栽蕨类\n折叠的报纸";
const MAX_SPECS = 5;

interface SourceImage {
  dataUrl: string;
  width: number;
  height: number;
  name: string;
}

interface LayerAsset {
  id: string;
  url: string;
  mime: string;
}

interface LayerResult {
  runId: string;
  assets: LayerAsset[];
  usage: UsageLike | null;
  aspectRatio: string;
  imageSize: string;
  text: string;
}

/** 按输入图比例挑最接近的 Gemini 预设宽高比 */
function nearestAspect(width: number, height: number): string {
  const target = width / height;
  let best = "1:1";
  let bestDiff = Infinity;
  for (const ratio of GEMINI_ASPECT_RATIOS) {
    const [a, b] = ratio.split(":").map(Number);
    if (!a || !b) continue;
    const diff = Math.abs(Math.log(a / b / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = ratio;
    }
  }
  return best;
}

function readImage(file: File): Promise<SourceImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result ?? "");
      const img = new Image();
      img.onload = () => resolve({ dataUrl, width: img.naturalWidth, height: img.naturalHeight, name: file.name });
      img.onerror = () => reject(new Error("图片解码失败"));
      img.src = dataUrl;
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function splitSpecs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.replace(/^\s*(?:\d+[.、)]|[-*])\s*/, "").trim())
    .filter(Boolean);
}

export default function LayersPage() {
  const router = useRouter();
  const { selected: selectedProvider, selectedId, loading: providerLoading } = useStudioProvider();
  const [source, setSource] = useState<SourceImage | null>(null);
  const [specText, setSpecText] = useState(DEFAULT_SPECS);
  const [imageSize, setImageSize] = useState<"1K" | "2K">("1K");
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState<UiError | null>(null);
  const [result, setResult] = useState<LayerResult | null>(null);
  const [view, setView] = useState<"composite" | "layers">("composite");
  const [psdBusy, setPsdBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const geminiMode = selectedProvider?.mode === "gemini";
  const googleFlavor = selectedProvider?.geminiFlavor === "google";
  const model = useMemo(() => {
    const hit = (selectedProvider?.models ?? []).find((m) => /nano-banana-3/i.test(m));
    return hit ?? "gemini-nano-banana-3";
  }, [selectedProvider?.models]);
  const available = Boolean(geminiMode && googleFlavor && selectedProvider?.supports?.layerDecomposition);

  const specs = splitSpecs(specText);
  const layerCount = specs.length + 1;
  const aspectRatio = source ? nearestAspect(source.width, source.height) : "1:1";
  const cost = result?.usage ? imageGenCost(result.usage, GEMINI_IMAGE_PRICES) : null;

  useEffect(() => () => abortRef.current?.abort(), []);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      const img = await readImage(file);
      setSource(img);
      setResult(null);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : "读取图片失败", code: "invalid_image" });
    }
  }

  async function submit() {
    if (running) return;
    setError(null);
    if (!available) {
      setError({ message: "图层分解需要 Gemini 官方直连 + gemini-nano-banana-3", code: "provider_unsupported" });
      return;
    }
    if (!source) {
      setError({ message: "请先上传一张要分解的图片", code: "missing_image" });
      return;
    }
    if (specs.length < 2 || specs.length > MAX_SPECS) {
      setError({ message: `请填写 2–${MAX_SPECS} 个前景图层（连同背景层共 3–6 层）`, code: "invalid_layers" });
      return;
    }
    setRunning(true);
    setResult(null);
    setStatusText("已提交，等待分解…");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const payload = {
        model: "",
        prompt: "把这张图拆成分层素材",
        provider: selectedId || undefined,
        images: [
          {
            kind: "data" as const,
            dataUrl: source.dataUrl,
            width: source.width,
            height: source.height,
            name: source.name,
          } satisfies ImageRef,
        ],
        params: {
          ...DEFAULT_GENERATE_PARAMS,
          imageModel: model,
          task: "layer_decomposition" as const,
          layerSpec: specs.join("\n"),
          thinkingLevel: "high" as const,
          aspectRatio,
          imageSize,
          background: "auto" as const,
        },
      };
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: UiError };
        setError(data.error ?? { message: `请求失败（HTTP ${res.status}）`, code: `http_${res.status}` });
        return;
      }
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
          const line = chunk
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("");
          if (!line) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = String(evt.type ?? "");
          if (type === "start") {
            setStatusText("生成中…（分层任务通常 30–90 秒）");
          } else if (type === "progress") {
            const status = String(evt.status ?? "");
            const pct = typeof evt.progress === "number" ? ` · ${Math.round(evt.progress)}%` : "";
            setStatusText(`${status === "in_progress" || status === "processing" ? "生成中" : status || "生成中"}${pct}`);
          } else if (type === "done") {
            const assets = (evt.assets as LayerAsset[] | undefined) ?? (evt.asset ? [evt.asset as LayerAsset] : []);
            const gemini = (evt.gemini as { aspectRatio?: string; imageSize?: string } | undefined) ?? {};
            setResult({
              runId: String(evt.runId ?? ""),
              assets,
              usage: (evt.usage as UsageLike | null) ?? null,
              aspectRatio: gemini.aspectRatio ?? aspectRatio,
              imageSize: gemini.imageSize ?? imageSize,
              text: String(evt.text ?? ""),
            });
            setStatusText("完成");
            setView("composite");
          } else if (type === "error") {
            setError(evt.error as UiError);
            setStatusText("失败");
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") setStatusText("已取消");
      else setError({ message: (err as Error).message, code: "network_error" });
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

  /** 用浏览器 canvas 解码任意格式（背景层可能是 JPEG），取出 RGBA 交给 PSD 写出器 */
  async function loadLayerImage(url: string): Promise<RgbaImage> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`读取图层失败（HTTP ${res.status}）`);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("浏览器不支持 canvas 2d");
      ctx.drawImage(bitmap, 0, 0);
      const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const data = new Uint8Array(imageData.data.length);
      data.set(imageData.data);
      return { width: bitmap.width, height: bitmap.height, data };
    } finally {
      bitmap.close?.();
    }
  }

  function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  /**
   * 导出可编辑 PSD：每一层都是独立图层（第 1 层背景，其余透明前景）。
   * 全部在浏览器里完成（PSD 编码器是纯函数），不经过服务端、不需要额外依赖。
   */
  async function exportPsd() {
    if (!result || psdBusy) return;
    setPsdBusy(true);
    setError(null);
    try {
      const layers: PsdLayerInput[] = [];
      for (let i = 0; i < result.assets.length; i += 1) {
        const image = await loadLayerImage(result.assets[i].url);
        layers.push({ name: i === 0 ? "背景" : `前景 ${i}`, image });
      }
      const bytes = buildPsd(layers);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      downloadBlob(new Blob([buffer], { type: "image/vnd.adobe.photoshop" }), `layers-${result.runId.slice(0, 8)}.psd`);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : "导出 PSD 失败", code: "psd_export_failed" });
    } finally {
      setPsdBusy(false);
    }
  }

  async function downloadAll() {
    if (!result) return;
    const files = result.assets.map((a, i) => ({
      assetId: a.id,
      name: i === 0 ? "layer-0-background" : `layer-${i}-foreground`,
    }));
    const res = await fetch("/api/assets/zip", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files, filename: `layers-${result.runId.slice(0, 8)}` }),
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `layers-${result.runId.slice(0, 8)}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** 把某一层送去生成页继续编辑（localStorage 交接，避免把大 base64 塞进 URL） */
  function editLayer(asset: LayerAsset) {
    try {
      localStorage.setItem("studio.pendingRefs", JSON.stringify([asset.id]));
    } catch {
      /* ignore */
    }
    router.push("/generate");
  }

  const aspectCss = (result?.aspectRatio ?? aspectRatio).replace(":", " / ");

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Gemini · Nano Banana 3 · 图层分解</div>
          <h1 className="page-title">图层分解</h1>
          <p className="page-sub">
            把一张图拆成「背景 + 前景」全画布对齐的图层：第 1 层是 inpaint 后的背景（不透明），之后每层是一个可独立移动/替换的透明
            PNG。适合做分层素材、视差动画、表情包拆件。
          </p>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <Link className="btn btn-sm" href="/generate">
            去生成页
          </Link>
          <Link className="btn btn-sm" href="/history">
            历史记录
          </Link>
        </div>
      </header>

      {!providerLoading && !available ? (
        <section className="panel">
          <div className="panel-body">
            <strong>当前供应商不可用：</strong>
            <div className="hint" style={{ marginTop: 6 }}>
              图层分解需要「Gemini 官方直连」且模型为 <span className="mono">gemini-nano-banana-3</span>；兼容中转（RightAPI
              一类）不支持该能力。请在右上角切换到 Gemini 官方供应商。
            </div>
          </div>
        </section>
      ) : null}

      <div className="split">
        {/* 左：输入 */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">1 · 上传图片</h2>
              {source ? <span className="badge badge-ok">已选择</span> : <span className="badge">必填</span>}
            </div>
            <div className="panel-body">
              <div
                role="button"
                tabIndex={0}
                onClick={() => fileInput.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") fileInput.current?.click();
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  void onPick(e.dataTransfer.files?.[0]);
                }}
                style={{
                  border: `1px dashed ${dragOver ? "var(--accent)" : "var(--border-strong)"}`,
                  borderRadius: "var(--radius-sm)",
                  padding: 14,
                  cursor: "pointer",
                  background: "#0b0e13",
                  display: "grid",
                  placeItems: "center",
                  minHeight: 180,
                }}
              >
                {source ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={source.dataUrl} alt="待分解的输入图" style={{ maxWidth: "100%", maxHeight: 260, borderRadius: 8 }} />
                ) : (
                  <div className="hint" style={{ textAlign: "center" }}>
                    点击选择或拖入图片
                    <br />
                    PNG / JPEG / WEBP
                  </div>
                )}
              </div>
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => void onPick(e.target.files?.[0] ?? undefined)}
              />
              {source ? (
                <div className="hint" style={{ marginTop: 8 }}>
                  {source.name} · {source.width}×{source.height} · 输出宽高比 {aspectRatio}
                </div>
              ) : null}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">2 · 图层描述</h2>
              <span className="badge">{layerCount} 层</span>
            </div>
            <div className="panel-body">
              <label className="label" htmlFor="layerSpec">
                前景图层（一行一个，2–{MAX_SPECS} 个）
              </label>
              <textarea
                id="layerSpec"
                className="input mono"
                rows={5}
                value={specText}
                onChange={(e) => setSpecText(e.target.value)}
                style={{ width: "100%", resize: "vertical" }}
              />
              <div className="hint" style={{ marginTop: 8 }}>
                第 1 层背景由模型自动补全（把描述到的前景从背景里 inpaint 掉）；按填写顺序依次是第 2、3… 层。描述越具体越好，例如「红色陶瓷咖啡杯」而不是「杯子」。
              </div>

              <div className="grid-2" style={{ marginTop: 14 }}>
                <div className="field">
                  <label className="label" htmlFor="layerSize">
                    分辨率 imageSize
                  </label>
                  <select
                    id="layerSize"
                    className="select mono"
                    value={imageSize}
                    onChange={(e) => setImageSize(e.target.value === "2K" ? "2K" : "1K")}
                  >
                    <option value="1K">1K（默认 · 快且便宜）</option>
                    <option value="2K">2K（更清晰 · 更慢更贵）</option>
                  </select>
                </div>
                <div className="field">
                  <label className="label">思考档位 thinking</label>
                  <input className="input mono" value="high（固定）" readOnly disabled />
                </div>
              </div>
              <div className="hint" style={{ marginTop: 8 }}>
                1K 约 {usd((GEMINI_IMAGE_PRICES.imageOutputPerM * 1120) / 1_000_000)}/层，2K 约{" "}
                {usd((GEMINI_IMAGE_PRICES.imageOutputPerM * 1680) / 1_000_000)}/层（另计 thinking token，实际以 usage 为准）。
              </div>
            </div>
          </section>

          <div className="row" style={{ gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => void submit()}
              disabled={running || !available}
            >
              {running ? (
                <>
                  <span className="spinner" /> {statusText || "分解中…"}
                </>
              ) : (
                <>分解为 {layerCount} 层</>
              )}
            </button>
            {running ? (
              <button type="button" className="btn" onClick={cancel}>
                取消
              </button>
            ) : null}
          </div>

          {error ? <ErrorPanel error={error} /> : null}
        </div>

        {/* 右：结果 */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                结果
                {result ? <span className="badge badge-ok">{result.assets.length} 层</span> : running ? <span className="badge badge-info">running</span> : null}
              </h2>
              {result ? (
                <div className="tabs">
                  <button type="button" className={`tab${view === "composite" ? " active" : ""}`} onClick={() => setView("composite")}>
                    合成预览
                  </button>
                  <button type="button" className={`tab${view === "layers" ? " active" : ""}`} onClick={() => setView("layers")}>
                    逐层
                  </button>
                </div>
              ) : null}
            </div>
            <div className="panel-body">
              {result ? (
                view === "composite" ? (
                  <div className="layer-canvas" style={{ aspectRatio: aspectCss }}>
                    {result.assets.map((asset, i) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={asset.id}
                        className="layer-img"
                        src={asset.url}
                        alt={`第 ${i + 1} 层`}
                        style={{ zIndex: i + 1 }}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="layer-grid">
                    {result.assets.map((asset, i) => (
                      <div className="layer-card" key={asset.id}>
                        <div className="layer-card-head">
                          <span className="tag">{i === 0 ? "第 1 层 · 背景" : `第 ${i + 1} 层 · 前景`}</span>
                          <span className="tag">{asset.mime.replace("image/", "").toUpperCase()}</span>
                        </div>
                        <div className="layer-card-img">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={asset.url} alt={i === 0 ? "背景层" : `前景层 ${i}`} loading="lazy" />
                        </div>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <a className="btn btn-sm" href={asset.url} download>
                            下载
                          </a>
                          <button type="button" className="btn btn-sm" onClick={() => editLayer(asset)}>
                            用此层继续编辑
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="image-stage">
                  <div className="empty" style={{ padding: 24 }}>
                    {running ? statusText || "分解中…（30–90 秒）" : "上传图片并填写前景描述后开始分解"}
                  </div>
                </div>
              )}

              {running ? (
                <div className="row" style={{ marginTop: 12, gap: 10 }}>
                  <span className="spinner" />
                  <span className="hint">{statusText}</span>
                </div>
              ) : null}

              {result ? (
                <div className="row wrap" style={{ marginTop: 14, gap: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void downloadAll()}>
                    打包下载 {result.assets.length} 层
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void exportPsd()}
                    disabled={psdBusy}
                    title="每层一个图层，背景层 + 透明前景，可在 Photoshop / Affinity / GIMP 里继续改"
                  >
                    {psdBusy ? "生成 PSD…" : "导出 PSD"}
                  </button>
                  <Link className="btn btn-sm" href={`/history?highlight=${result.runId}`}>
                    查看历史记录
                  </Link>
                  <span className="tag mono">{result.runId.slice(0, 8)}</span>
                  <span className="tag">
                    {result.aspectRatio} · {result.imageSize}
                  </span>
                </div>
              ) : null}
            </div>
          </section>

          {result && cost ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">用量与费用</h2>
                <span className="badge">估算 · Gemini 官方单价</span>
              </div>
              <div className="panel-body">
                <div className="stats" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
                  <div className="stat">
                    <div className="stat-label">输出图片</div>
                    <div className="stat-value">{result.assets.length}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">图像输出 tokens</div>
                    <div className="stat-value">{int(cost.imageOutputTokens)}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">估算费用</div>
                    <div className="stat-value">{usd(cost.usd)}</div>
                  </div>
                </div>
                <table className="table" style={{ marginTop: 12 }}>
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
              </div>
            </section>
          ) : null}

          {result?.text ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">模型说明</h2>
              </div>
              <div className="panel-body">
                <div className="hint" style={{ whiteSpace: "pre-wrap" }}>
                  {result.text}
                </div>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
