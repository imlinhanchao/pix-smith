"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { int, usd } from "@/lib/pricing";
import {
  apiErrorMessage,
  errorInfo,
  formatTime,
  isRecord,
  kindLabel,
  prettyJson,
  redirectIfUnauthorized,
  sourceLabel,
  statusLabel,
  type RunAsset,
  type RunDetailData,
} from "./types";

type JsonTab = "request" | "response" | "usage";

const TABS: Array<{ key: JsonTab; label: string }> = [
  { key: "request", label: "请求 JSON" },
  { key: "response", label: "响应 JSON" },
  { key: "usage", label: "usage" },
];

function DetailIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M5 3.5h9l5 5v12a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 20.5V5A1.5 1.5 0 0 1 5.5 3.5Z" />
      <path d="M14 3.5V9h5M8 13h8M8 16.5h5" />
    </svg>
  );
}

function WarnIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M12 3.5 21 20H3L12 3.5Z" />
      <path d="M12 9.5v4.5M12 17.2v.3" />
    </svg>
  );
}

function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.setTimeout(() => setDone(false), 1400);
    } catch {
      setDone(false);
    }
  }

  return (
    <button type="button" className="btn btn-sm" onClick={() => void copy()}>
      {done ? "已复制" : label}
    </button>
  );
}

function AssetGroup({
  label,
  assets,
  onOpen,
}: {
  label: string;
  assets: RunAsset[];
  onOpen: (asset: RunAsset) => void;
}) {
  if (assets.length === 0) return null;
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="tiny muted" style={{ marginBottom: 6 }}>
        {label} · {assets.length} 张
      </div>
      <div className="thumbs">
        {assets.map((asset) => (
          <button
            key={asset.id}
            type="button"
            className="thumb-wrap"
            onClick={() => onOpen(asset)}
            title={`${asset.id} · ${asset.mime} · 点击查看大图`}
            style={{ display: "block", padding: 0, cursor: "zoom-in", border: "1px solid var(--border-strong)" }}
          >
            <img src={asset.url} alt={asset.id} loading="lazy" />
          </button>
        ))}
      </div>
    </div>
  );
}

function extractPackId(request: unknown): string | null {
  if (!isRecord(request)) return null;
  for (const key of ["sticker", "skill"]) {
    const value = request[key];
    if (isRecord(value) && typeof value.packId === "string" && value.packId.trim()) return value.packId.trim();
  }
  return null;
}

async function downloadAssetFile(asset: RunAsset) {
  try {
    const res = await fetch(asset.url);
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${asset.id}.${asset.mime === "image/gif" ? "gif" : asset.mime === "image/webp" ? "webp" : asset.mime === "image/jpeg" ? "jpg" : "png"}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    /* 忽略下载失败 */
  }
}

export default function RunDetail({
  id,
  onDelete,
  deleting,
}: {
  id: string | null;
  onDelete: (id: string) => void;
  deleting: boolean;
}) {
  const [data, setData] = useState<RunDetailData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<JsonTab>("request");
  const [reloadKey, setReloadKey] = useState(0);
  const [preview, setPreview] = useState<{ list: RunAsset[]; index: number } | null>(null);
  const [zipBusy, setZipBusy] = useState(false);

  useEffect(() => {
    setTab("request");
    if (!id) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);

    fetch(`/api/runs/${encodeURIComponent(id)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (redirectIfUnauthorized(res)) return null;
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(apiErrorMessage(body) ?? `读取详情失败（HTTP ${res.status}）`);
        }
        return body as RunDetailData;
      })
      .then((detail) => {
        if (alive && detail) setData(detail);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "网络错误，无法读取详情");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [id, reloadKey]);

  const run = data?.run ?? null;
  const failure = data ? errorInfo(data.error) : null;
  const assets = data?.assets ?? [];
  const outputs = assets.filter((a) => a.role === "output");
  const inputs = assets.filter((a) => a.role === "input");
  const others = assets.filter((a) => a.role !== "output" && a.role !== "input");
  const packId = useMemo(() => extractPackId(data?.request), [data]);

  const closePreview = useCallback(() => setPreview(null), []);
  const stepPreview = useCallback((delta: number) => {
    setPreview((prev) => {
      if (!prev || prev.list.length === 0) return prev;
      const next = (prev.index + delta + prev.list.length) % prev.list.length;
      return { ...prev, index: next };
    });
  }, []);

  useEffect(() => {
    if (!preview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePreview();
      if (event.key === "ArrowLeft") stepPreview(-1);
      if (event.key === "ArrowRight") stepPreview(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview, closePreview, stepPreview]);

  async function downloadRunZip() {
    if (zipBusy || assets.length === 0) return;
    setZipBusy(true);
    try {
      const res = await fetch("/api/assets/zip", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          files: assets.map((a) => ({ assetId: a.id, name: `${a.role}-${a.id.slice(-6)}` })),
          filename: `run-${run?.id?.slice(0, 8) ?? "assets"}`,
        }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `run-${run?.id?.slice(0, 8) ?? "assets"}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setZipBusy(false);
    }
  }

  const jsonText = data
    ? prettyJson(tab === "request" ? data.request : tab === "response" ? data.response : data.usage)
    : "// 无数据";

  const usageRecord = data && isRecord(data.usage) ? data.usage : null;
  const usageInput = usageRecord && typeof usageRecord.input_tokens === "number" ? usageRecord.input_tokens : null;
  const usageOutput =
    usageRecord && typeof usageRecord.output_tokens === "number" ? usageRecord.output_tokens : null;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">
          <DetailIcon />
          运行详情
        </h2>
        {run ? (
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => onDelete(run.id)}
            disabled={deleting}
          >
            {deleting ? "删除中…" : "删除"}
          </button>
        ) : null}
      </div>

      <div className="panel-body">
        {!id ? (
          <div className="empty">
            <div className="empty-icon">↤</div>
            从左侧列表选择一条记录，这里会展开它的提示词、请求 / 响应 JSON 与图片。
          </div>
        ) : loading ? (
          <div className="empty">
            <span className="spinner" />
            <div style={{ marginTop: 10 }}>正在读取详情…</div>
          </div>
        ) : error ? (
          <div className="error-card" role="alert">
            <h3 className="error-title">
              <WarnIcon />
              读取详情失败
            </h3>
            <p className="error-msg">{error}</p>
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn btn-sm" onClick={() => setReloadKey((k) => k + 1)}>
                重试
              </button>
            </div>
          </div>
        ) : data && run ? (
          <div className="stack" style={{ gap: 16 }}>
            <div>
              <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
                <span className={`badge ${run.status === "ok" ? "badge-ok" : "badge-danger"}`}>
                  {statusLabel(run.status)}
                </span>
                <span className="badge badge-info">{kindLabel(run.kind)}</span>
                <span className={`badge${run.source === "mcp" ? " badge-warn" : ""}`}>
                  来源：{sourceLabel(run.source)}
                </span>
                {run.errorCode ? <span className="badge badge-danger">{run.errorCode}</span> : null}
                <span className="spacer" />
                {run.kind === "generate" ? (
                  <a
                    className="btn btn-sm btn-primary"
                    href={`/generate?fromRun=${encodeURIComponent(run.id)}`}
                    style={{ textDecoration: "none" }}
                    title="把这次生成的参数回填到生成页，并显示原图"
                  >
                    在生成页复现
                  </a>
                ) : null}
              </div>
              <div className="code" style={{ whiteSpace: "pre-wrap", maxHeight: 180, fontSize: 13 }}>
                {run.prompt || "（无提示词）"}
              </div>
            </div>

            <dl className="kv">
              <dt>记录 id</dt>
              <dd className="mono tiny">{run.id}</dd>
              <dt>来源</dt>
              <dd>
                {sourceLabel(run.source)}
                {run.source === "mcp" ? <span className="tiny muted"> · agent 通过 MCP 令牌调用</span> : null}
              </dd>
              <dt>模型</dt>
              <dd className="mono tiny">{run.model || "—"}</dd>
              {run.imageModel ? (
                <>
                  <dt>图像模型</dt>
                  <dd className="mono tiny">{run.imageModel}</dd>
                </>
              ) : null}
              <dt>创建时间</dt>
              <dd>{formatTime(run.createdAt)}</dd>
              <dt>完成时间</dt>
              <dd>{formatTime(run.finishedAt)}</dd>
              <dt>估算 tokens</dt>
              <dd className="mono">{int(run.estTokens)}</dd>
              <dt>估算费用</dt>
              <dd className="mono">{usd(run.estCostUsd)}</dd>
              {usageInput != null ? (
                <>
                  <dt>usage 输入</dt>
                  <dd className="mono">{int(usageInput)} tokens</dd>
                </>
              ) : null}
              {usageOutput != null ? (
                <>
                  <dt>usage 输出</dt>
                  <dd className="mono">{int(usageOutput)} tokens</dd>
                </>
              ) : null}
              {run.requestId ? (
                <>
                  <dt>request_id</dt>
                  <dd className="mono tiny">{run.requestId}</dd>
                </>
              ) : null}
              {run.errorType ? (
                <>
                  <dt>error.type</dt>
                  <dd className="mono tiny">{run.errorType}</dd>
                </>
              ) : null}
            </dl>

            {failure || run.status === "error" ? (
              <div className="error-card" role="alert">
                <h3 className="error-title">
                  <WarnIcon />
                  运行失败
                </h3>
                <p className="error-msg">
                  {failure?.message ?? (run.errorCode ? `错误代码 ${run.errorCode}` : "这次运行没有成功，详见错误 JSON。")}
                </p>
                {failure ? (
                  <dl className="kv" style={{ marginTop: 10 }}>
                    {failure.code ? (
                      <>
                        <dt>error.code</dt>
                        <dd className="mono tiny">{failure.code}</dd>
                      </>
                    ) : null}
                    {failure.type ? (
                      <>
                        <dt>error.type</dt>
                        <dd className="mono tiny">{failure.type}</dd>
                      </>
                    ) : null}
                    {failure.requestId ? (
                      <>
                        <dt>request_id</dt>
                        <dd className="mono tiny">{failure.requestId}</dd>
                      </>
                    ) : null}
                  </dl>
                ) : null}
              </div>
            ) : null}

            <div>
              <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
                <div className="label">
                  图片资产 <span className="opt">{assets.length} 张 · 点击看大图</span>
                </div>
                <span className="spacer" />
                {assets.length > 0 ? (
                  <button type="button" className="btn btn-sm" onClick={() => void downloadRunZip()} disabled={zipBusy}>
                    {zipBusy ? "打包中…" : "下载全部 ZIP"}
                  </button>
                ) : null}
                {packId ? (
                  <a className="btn btn-sm btn-primary" href={`/api/packs/${encodeURIComponent(packId)}/zip`} style={{ textDecoration: "none" }}>
                    下载整包 ZIP
                  </a>
                ) : null}
              </div>
              {assets.length === 0 ? (
                <div className="hint">这条记录没有关联图片。</div>
              ) : (
                <>
                  <AssetGroup label="输出" assets={outputs} onOpen={(asset) => setPreview({ list: assets, index: assets.findIndex((a) => a.id === asset.id) })} />
                  <AssetGroup label="输入" assets={inputs} onOpen={(asset) => setPreview({ list: assets, index: assets.findIndex((a) => a.id === asset.id) })} />
                  <AssetGroup label="其他" assets={others} onOpen={(asset) => setPreview({ list: assets, index: assets.findIndex((a) => a.id === asset.id) })} />
                </>
              )}
            </div>

            <div>
              <div className="code-toolbar">
                <div className="tabs">
                  {TABS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`tab${tab === item.key ? " active" : ""}`}
                      onClick={() => setTab(item.key)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <CopyButton text={jsonText} label="复制 JSON" />
              </div>
              <pre className="code" style={{ maxHeight: 320 }}>
                {jsonText}
              </pre>
              <div className="hint" style={{ marginTop: 6 }}>
                入库时图片被替换成 <span className="mono">asset://&lt;id&gt;</span> 占位，真实二进制在上面的「图片资产」里。
              </div>
            </div>
          </div>
        ) : (
          <div className="empty">没有可展示的数据。</div>
        )}
      </div>

      {preview && preview.list[preview.index] ? (
        <div className="lightbox" role="dialog" aria-modal="true" onClick={closePreview}>
          <div className="lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-head">
              <span className="mono tiny">{preview.list[preview.index].id}</span>
              <div className="row wrap" style={{ gap: 8 }}>
                {preview.list.length > 1 ? (
                  <>
                    <button type="button" className="btn btn-sm" onClick={() => stepPreview(-1)}>
                      上一张
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => stepPreview(1)}>
                      下一张
                    </button>
                  </>
                ) : null}
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void downloadAssetFile(preview.list[preview.index])}>
                  下载
                </button>
                <a className="btn btn-sm" href={preview.list[preview.index].url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                  新窗口
                </a>
                <button type="button" className="btn btn-ghost btn-sm" onClick={closePreview}>
                  关闭
                </button>
              </div>
            </div>
            <img className="lightbox-img" src={preview.list[preview.index].url} alt={preview.list[preview.index].id} />
            <div className="hint" style={{ marginTop: 8 }}>
              {preview.index + 1} / {preview.list.length} · {preview.list[preview.index].mime} ·{" "}
              {preview.list[preview.index].bytes.toLocaleString("en-US")} 字节
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
