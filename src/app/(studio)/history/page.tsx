"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { int, usd } from "@/lib/pricing";
import RunDetail from "./RunDetail";
import Lightbox from "./Lightbox";
import {
  apiErrorMessage,
  formatTime,
  kindLabel,
  redirectIfUnauthorized,
  sourceLabel,
  statusLabel,
  type RunsPage,
} from "./types";

const LIMIT = 30;

type KindFilter = "" | "generate" | "analyze";
type SourceFilter = "" | "web" | "mcp";
type StatusFilter = "" | "ok" | "error";

const KIND_TABS: Array<{ value: KindFilter; label: string }> = [
  { value: "", label: "全部" },
  { value: "generate", label: "生成" },
  { value: "analyze", label: "分析" },
];

const SOURCE_OPTIONS: Array<{ value: SourceFilter; label: string }> = [
  { value: "", label: "全部来源" },
  { value: "web", label: "网页" },
  { value: "mcp", label: "MCP" },
];

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: "", label: "全部状态" },
  { value: "ok", label: "成功" },
  { value: "error", label: "失败" },
];

function HistoryIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 5v4.5H8" />
      <path d="M12 7.5V12l3 2" />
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

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

export default function HistoryPage() {
  const [kind, setKind] = useState<KindFilter>("");
  const [source, setSource] = useState<SourceFilter>("");
  const [status, setStatus] = useState<StatusFilter>("");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<RunsPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ assets: Array<{ id: string; url: string }>; index: number } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const detailRef = useRef<HTMLDivElement | null>(null);

  // 选中某条记录后把详情面板滚进视野（面板在列表下方，列表可能很长）
  useEffect(() => {
    if (selectedId && detailRef.current) {
      detailRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [selectedId]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);

    const params = new URLSearchParams();
    if (kind) params.set("kind", kind);
    if (source) params.set("source", source);
    if (status) params.set("status", status);
    if (appliedQuery) params.set("q", appliedQuery);
    params.set("limit", String(LIMIT));
    params.set("offset", String(offset));

    fetch(`/api/runs?${params.toString()}`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (redirectIfUnauthorized(res)) return null;
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(apiErrorMessage(body) ?? `读取历史失败（HTTP ${res.status}）`);
        }
        return body as RunsPage;
      })
      .then((page) => {
        if (alive && page) setData(page);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "网络错误，无法读取历史记录");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [kind, source, status, appliedQuery, offset, reloadKey]);

  function onSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAppliedQuery(query.trim());
    setOffset(0);
  }

  function changeKind(next: KindFilter) {
    setKind(next);
    setOffset(0);
  }

  function changeSource(next: SourceFilter) {
    setSource(next);
    setOffset(0);
  }

  function changeStatus(next: StatusFilter) {
    setStatus(next);
    setOffset(0);
  }

  function clearFilters() {
    setKind("");
    setSource("");
    setStatus("");
    setQuery("");
    setAppliedQuery("");
    setOffset(0);
  }

  async function remove(id: string) {
    if (!window.confirm("确定删除这条记录吗？关联的图片会一并删除，且无法恢复。")) return;
    setDeletingId(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (redirectIfUnauthorized(res)) return;
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(apiErrorMessage(body) ?? `删除失败（HTTP ${res.status}）`);
      }
      if (selectedId === id) setSelectedId(null);
      // 删掉当前页最后一条时回退一页，避免停在空页
      if (data && data.runs.length <= 1 && offset > 0) {
        setOffset(Math.max(0, offset - LIMIT));
      } else {
        setReloadKey((k) => k + 1);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "删除失败，请稍后重试");
    } finally {
      setDeletingId(null);
    }
  }

  const total = data?.total ?? 0;
  const from = data && data.runs.length > 0 ? data.offset + 1 : 0;
  const to = data ? Math.min(data.offset + data.runs.length, data.total) : 0;
  const hasPrev = offset > 0;
  const hasNext = data ? offset + LIMIT < data.total : false;
  const filtered = kind !== "" || source !== "" || status !== "" || appliedQuery !== "";

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">HISTORY</div>
          <h1 className="page-title">历史记录</h1>
          <p className="page-sub">
            所有生成与视觉分析请求都记在这里：状态、模型、提示词、估算费用，点开可以看到入库的请求 / 响应 JSON
            与图片。网页和 MCP（agent 调用）的记录都在这里，可按来源、类型、状态筛选，也能搜索提示词与模型。
          </p>
        </div>
        <div className="row wrap">
          <span className="badge badge-info">共 {int(total)} 条</span>
          {loading ? <span className="badge badge-warn">读取中</span> : null}
        </div>
      </div>

      <section className="panel" style={{ marginBottom: 20 }}>
        <div className="panel-body tight">
          <div className="row wrap" style={{ gap: 10 }}>
            <div className="tabs">
              {KIND_TABS.map((tab) => (
                <button
                  key={tab.value || "all"}
                  type="button"
                  className={`tab${kind === tab.value ? " active" : ""}`}
                  onClick={() => changeKind(tab.value)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              className="select"
              value={source}
              onChange={(e) => changeSource(e.target.value as SourceFilter)}
              aria-label="按来源筛选"
              title="来源：网页 = 工作台页面 / 接口创建，MCP = agent 通过令牌创建"
              style={{ width: 118 }}
            >
              {SOURCE_OPTIONS.map((item) => (
                <option key={item.value || "all"} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>

            <select
              className="select"
              value={status}
              onChange={(e) => changeStatus(e.target.value as StatusFilter)}
              aria-label="按状态筛选"
              title="只看成功或失败的记录"
              style={{ width: 118 }}
            >
              {STATUS_OPTIONS.map((item) => (
                <option key={item.value || "all"} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>

            <form className="row" style={{ flex: 1, minWidth: 240, gap: 8 }} onSubmit={onSearch}>
              <input
                className="input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索提示词、模型或错误码…"
                aria-label="搜索提示词、模型或错误码"
                style={{ minWidth: 0 }}
              />
              <button type="submit" className="btn btn-sm" disabled={loading}>
                <SearchIcon />
                搜索
              </button>
              {filtered ? (
                <button type="button" className="btn btn-sm btn-ghost" onClick={clearFilters}>
                  清空
                </button>
              ) : null}
            </form>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
            >
              {loading ? "读取中…" : "刷新"}
            </button>
          </div>
        </div>
      </section>

      {actionError ? (
        <div className="error-card" style={{ marginBottom: 20 }} role="alert">
          <h3 className="error-title">
            <WarnIcon />
            操作失败
          </h3>
          <p className="error-msg">{actionError}</p>
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-sm" onClick={() => setActionError(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div className="stack">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <HistoryIcon />
              运行记录
            </h2>
            <span className="tiny muted">
              {data ? `第 ${from}–${to} 条 / 共 ${int(data.total)} 条` : "—"}
            </span>
          </div>

          <div className="panel-body" style={{ padding: 0 }}>
            {error && !loading ? (
              <div className="panel-body">
                <div className="error-card" role="alert">
                  <h3 className="error-title">
                    <WarnIcon />
                    读取历史失败
                  </h3>
                  <p className="error-msg">{error}</p>
                  <div style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setReloadKey((k) => k + 1)}
                    >
                      重试
                    </button>
                  </div>
                </div>
              </div>
            ) : loading && !data ? (
              <div className="empty">
                <span className="spinner" />
                <div style={{ marginTop: 10 }}>正在读取历史记录…</div>
              </div>
            ) : data && data.runs.length === 0 ? (
              <div className="empty">
                <div className="empty-icon">🗂</div>
                {filtered ? "没有匹配的记录。" : "还没有任何运行记录。"}
                {filtered ? (
                  <div style={{ marginTop: 12 }}>
                    <button type="button" className="btn btn-sm" onClick={clearFilters}>
                      清空筛选
                    </button>
                  </div>
                ) : (
                  <div className="hint" style={{ marginTop: 8 }}>
                    去「生成 / 编辑」或「视觉分析」跑一次，记录就会出现在这里。
                  </div>
                )}
              </div>
            ) : data ? (
              <div style={{ overflowX: "auto" }}>
                <table className="table" style={{ tableLayout: "fixed", minWidth: 1090 }}>
                  <thead>
                    <tr>
                      <th style={{ width: 92 }}>图片</th>
                      <th style={{ width: 64 }}>类型</th>
                      <th style={{ width: 68 }}>来源</th>
                      <th style={{ width: 112 }}>状态</th>
                      <th style={{ width: 176 }}>模型</th>
                      <th>提示词</th>
                      <th style={{ width: 140 }}>时间</th>
                      <th style={{ width: 104 }}>估算</th>
                      <th style={{ width: 156, textAlign: "right" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.runs.map((run) => (
                      <tr
                        key={run.id}
                        style={selectedId === run.id ? { background: "var(--accent-soft)" } : undefined}
                      >
                        <td>
                          {run.thumb ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedId(run.id);
                                setPreview({ assets: [{ id: run.thumb!, url: `/api/assets/${run.thumb}` }], index: 0 });
                              }}
                              title="点开看大图（同时展开详情）"
                              style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", display: "block" }}
                            >
                              <img
                                className="thumb"
                                src={`/api/assets/${run.thumb}`}
                                alt="缩略图"
                                loading="lazy"
                                style={{ width: 56, height: 56, objectFit: "cover" }}
                              />
                            </button>
                          ) : (
                            <div
                              className="thumb"
                              style={{
                                width: 56,
                                height: 56,
                                display: "grid",
                                placeItems: "center",
                                fontSize: 10,
                                color: "var(--muted)",
                              }}
                            >
                              无图
                            </div>
                          )}
                        </td>
                        <td>
                          <span className={`badge${run.kind === "generate" ? " badge-info" : ""}`}>
                            {kindLabel(run.kind)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`badge${run.source === "mcp" ? " badge-warn" : ""}`}
                            title={run.source === "mcp" ? "agent 通过 MCP 令牌创建" : "工作台页面 / 接口创建"}
                          >
                            {sourceLabel(run.source)}
                          </span>
                        </td>
                        <td>
                          <span className={`badge ${run.status === "ok" ? "badge-ok" : "badge-danger"}`}>
                            {statusLabel(run.status)}
                          </span>
                          {run.errorCode ? (
                            <div
                              className="mono tiny muted"
                              title={run.errorCode}
                              style={{
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                maxWidth: 104,
                              }}
                            >
                              {run.errorCode}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <div className="mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                            {run.model || "—"}
                          </div>
                          {run.imageModel ? (
                            <div
                              className="mono"
                              style={{ fontSize: 11, whiteSpace: "nowrap", color: "var(--muted)" }}
                            >
                              {run.imageModel}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <div className="clip small" title={run.prompt}>
                            {run.prompt || "（无提示词）"}
                          </div>
                        </td>
                        <td>
                          <span className="small muted" style={{ whiteSpace: "nowrap" }}>
                            {formatTime(run.createdAt)}
                          </span>
                        </td>
                        <td>
                          <div className="mono tiny" style={{ whiteSpace: "nowrap" }}>
                            {run.estTokens != null ? `${int(run.estTokens)} tok` : "—"}
                          </div>
                          <div className="mono tiny muted" style={{ whiteSpace: "nowrap" }}>
                            {usd(run.estCostUsd)}
                          </div>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div className="row" style={{ justifyContent: "flex-end", gap: 6, flexWrap: "nowrap" }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setSelectedId(run.id === selectedId ? null : run.id)}
                            >
                              {run.id === selectedId ? "收起" : "查看"}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => void remove(run.id)}
                              disabled={deletingId === run.id}
                            >
                              {deletingId === run.id ? "删除中…" : "删除"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">没有数据。</div>
            )}
          </div>

          <div className="panel-foot">
            <span className="hint">
              点「查看」在下方展开详情
              {data ? ` · 第 ${from}–${to} 条 / 共 ${int(data.total)} 条` : ""}
              {filtered ? " · 已筛选" : ""}
            </span>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setOffset(Math.max(0, offset - LIMIT))}
                disabled={loading || !hasPrev}
              >
                上一页
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setOffset(offset + LIMIT)}
                disabled={loading || !hasNext}
              >
                下一页
              </button>
            </div>
          </div>
        </section>

        {selectedId ? (
          <div ref={detailRef} style={{ scrollMarginTop: 20 }}>
            <RunDetail id={selectedId} onDelete={remove} deleting={deletingId === selectedId} />
          </div>
        ) : null}
      </div>

      {preview ? (
        <Lightbox
          assets={preview.assets}
          index={preview.index}
          onIndexChange={(next) => setPreview((p) => (p ? { ...p, index: next } : p))}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </div>
  );
}
