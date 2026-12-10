"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import CopyButton from "@/components/CopyButton";
import { providerModeLabel } from "@/lib/provider-labels";

interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  active: boolean;
  /** null / undefined = 全部供应商（不限制）；[] = 不允许任何供应商 */
  providers?: string[] | null;
}

interface ProviderOption {
  id: string;
  label: string;
  mode: string;
  base: string;
  keyMasked: string;
  keySet: boolean;
  models: string[];
  enabled: boolean;
  online: boolean;
  latencyMs: number | null;
  detail: string | null;
  geminiFlavor?: "google" | "relay" | null;
}

interface ProvidersResponse {
  providers?: ProviderOption[];
  error?: { message?: string };
}

interface TokenRecord {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  providers?: string[] | null;
}

interface CreateResponse {
  token: string;
  tokenRecord: TokenRecord;
  endpoint: string;
}

const TOOLS = [
  { name: "generate_image", desc: "生成/编辑图片，直接返回图片本身" },
  { name: "analyze_image", desc: "看图回答问题、读图中文字" },
  { name: "estimate_vision_tokens", desc: "离线预估视觉 token（不花钱）" },
  { name: "generate_sticker_pack", desc: "生成一整包风格一致的表情贴纸（PNG/GIF）" },
  { name: "list_models", desc: "列出可用的主线/图像模型" },
  { name: "get_asset", desc: "按 asset id 取回历史图片" },
  { name: "list_runs", desc: "查看调用历史元数据" },
];

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", { hour12: false });
}

function modeBadgeClass(mode: string): string {
  if (mode === "images") return "badge badge-warn";
  if (mode === "gemini") return "badge badge-ok";
  return "badge badge-info";
}

/** 创建区/编辑区的授权摘要 */
function scopeSummaryText(all: boolean, selected: string[], labelOf: (id: string) => string): string {
  if (all) return "全部供应商";
  if (selected.length === 0) return "不允许任何供应商（只能查历史与估算 token）";
  const labels = selected.map(labelOf);
  const head = labels.length > 5 ? `${labels.slice(0, 5).join("、")} 等 ${labels.length} 个` : labels.join("、");
  return `已选 ${selected.length} 个：${head}`;
}

/** 令牌列表里的授权摘要（按 ids 渲染，超过 3 个折叠） */
function tokenScope(
  ids: string[] | null | undefined,
  labelOf: (id: string) => string,
): { text: string; title: string; className: string } {
  if (ids === null || ids === undefined) {
    return { text: "全部", title: "全部供应商（不限制）", className: "badge badge-info" };
  }
  if (ids.length === 0) {
    return { text: "无", title: "不允许任何供应商（只能查历史与估算 token）", className: "badge badge-warn" };
  }
  const labels = ids.map(labelOf);
  return {
    text: labels.length > 3 ? `${labels.slice(0, 3).join("、")} 等 ${labels.length} 个` : labels.join("、"),
    title: labels.join("、"),
    className: "badge",
  };
}

/* ------------------------------------------------------ 供应商授权选择器 */

function ProviderPicker({
  providers,
  loading,
  error,
  all,
  selected,
  disabled,
  onAllChange,
  onSelectedChange,
  onReload,
}: {
  providers: ProviderOption[];
  loading: boolean;
  error: string | null;
  all: boolean;
  selected: string[];
  disabled?: boolean;
  onAllChange: (all: boolean) => void;
  onSelectedChange: (ids: string[]) => void;
  onReload: () => void;
}) {
  const labelOf = (id: string) => providers.find((p) => p.id === id)?.label ?? id;

  function selectAll() {
    onAllChange(false);
    onSelectedChange(providers.map((p) => p.id));
  }

  function selectNone() {
    onAllChange(false);
    onSelectedChange([]);
  }

  function selectOnline() {
    onAllChange(false);
    onSelectedChange(providers.filter((p) => p.enabled && p.online).map((p) => p.id));
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <label className="checkbox">
        <input type="checkbox" checked={all} disabled={disabled} onChange={(e) => onAllChange(e.target.checked)} />
        全部供应商（不限制）
      </label>

      {loading ? (
        <div className="hint">正在读取供应商…</div>
      ) : error ? (
        <div className="hint" style={{ color: "var(--danger)" }}>
          {error}
        </div>
      ) : providers.length === 0 ? (
        <div className="hint">
          还没有供应商：可以先到「供应商」页添加。不限制时令牌仍可查看历史与估算 token。
        </div>
      ) : (
        <div className="stack" style={{ gap: 6, maxHeight: 260, overflowY: "auto", paddingRight: 4 }}>
          {providers.map((p) => {
            const latency = typeof p.latencyMs === "number" ? ` · ${Math.round(p.latencyMs)}ms` : "";
            return (
              <label
                key={p.id}
                className="checkbox"
                style={{ alignItems: "flex-start", opacity: p.enabled ? 1 : 0.7 }}
              >
                <input
                  type="checkbox"
                  checked={all || selected.includes(p.id)}
                  disabled={all || disabled}
                  style={{ marginTop: 2 }}
                  onChange={(e) => {
                    if (e.target.checked) onSelectedChange([...new Set([...selected, p.id])]);
                    else onSelectedChange(selected.filter((id) => id !== p.id));
                  }}
                />
                <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                  <span className="row wrap" style={{ gap: 6, alignItems: "center" }}>
                    <span className="mono small">{p.label}</span>
                    <span className={modeBadgeClass(p.mode)}>{providerModeLabel(p.mode)}</span>
                    {p.online ? (
                      <span className="badge badge-ok">在线{latency}</span>
                    ) : (
                      <span className="badge">离线</span>
                    )}
                    {p.enabled ? null : <span className="badge badge-warn">已禁用</span>}
                  </span>
                  {!p.online && p.detail ? (
                    <span className="tiny" style={{ color: "var(--muted)" }}>
                      {p.detail}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      )}

      <div className="row wrap" style={{ gap: 8 }}>
        <button
          type="button"
          className="btn btn-sm"
          onClick={selectAll}
          disabled={disabled || loading || providers.length === 0}
        >
          全选
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={selectNone}
          disabled={disabled || loading || providers.length === 0}
        >
          全不选
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={selectOnline}
          disabled={disabled || loading || providers.length === 0}
        >
          仅在线
        </button>
        <button type="button" className="btn btn-sm" onClick={onReload} disabled={disabled || loading}>
          {loading ? "检测中…" : "重新检测"}
        </button>
      </div>

      <div className="hint">{scopeSummaryText(all, selected, labelOf)}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ page */

export default function TokensPage() {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<CreateResponse | null>(null);
  const [freshScope, setFreshScope] = useState("");
  const [origin, setOrigin] = useState("");

  // 供应商授权
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [createAll, setCreateAll] = useState(true);
  const [createSelected, setCreateSelected] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAll, setEditAll] = useState(true);
  const [editSelected, setEditSelected] = useState<string[]>([]);
  const [savingAuth, setSavingAuth] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const loadProviders = useCallback(async (force = false) => {
    setProvidersLoading(true);
    setProvidersError(null);
    try {
      const res = await fetch(`/api/providers${force ? "?force=1" : ""}`, { cache: "no-store" });
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      const data = (await res.json().catch(() => ({}))) as ProvidersResponse;
      if (!res.ok) throw new Error(data.error?.message ?? `读取供应商失败（HTTP ${res.status}）`);
      setProviders(data.providers ?? []);
    } catch (err) {
      setProvidersError(err instanceof Error ? err.message : "读取供应商失败");
    } finally {
      setProvidersLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/tokens");
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { tokens?: TokenRow[]; error?: { message?: string } };
      if (!res.ok) throw new Error(data.error?.message ?? `读取令牌失败（HTTP ${res.status}）`);
      setTokens(data.tokens ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取令牌失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadProviders();
  }, [load, loadProviders]);

  const providerLabel = useCallback(
    (id: string) => providers.find((p) => p.id === id)?.label ?? id,
    [providers],
  );

  async function create() {
    if (creating) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, providers: createAll ? null : createSelected }),
      });
      const data = (await res.json().catch(() => ({}))) as CreateResponse & { error?: { message?: string } };
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      if (!res.ok || !data.token) throw new Error(data.error?.message ?? `创建失败（HTTP ${res.status}）`);
      setFresh(data);
      setFreshScope(
        data.tokenRecord?.providers === undefined
          ? createAll
            ? "全部供应商"
            : scopeSummaryText(false, createSelected, providerLabel)
          : scopeSummaryText(
              data.tokenRecord.providers === null,
              data.tokenRecord.providers ?? [],
              providerLabel,
            ),
      );
      setName("");
      setCreateAll(true);
      setCreateSelected([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(row: TokenRow) {
    if (!window.confirm(`确定吊销令牌「${row.name}」（${row.prefix}…）吗？已接入的 agent 会立刻失效。`)) return;
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(data.error?.message ?? `吊销失败（HTTP ${res.status}）`);
      }
      if (editingId === row.id) setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "吊销失败");
    }
  }

  function startEditAuth(row: TokenRow) {
    setEditingId(row.id);
    setEditAll(row.providers === null || row.providers === undefined);
    setEditSelected(Array.isArray(row.providers) ? row.providers : []);
    setError(null);
    setNotice(null);
  }

  function cancelEditAuth() {
    setEditingId(null);
    setEditSelected([]);
    setEditAll(true);
  }

  async function saveAuth(row: TokenRow) {
    if (savingAuth) return;
    setSavingAuth(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(row.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providers: editAll ? null : editSelected }),
      });
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) throw new Error(data.error?.message ?? `保存授权失败（HTTP ${res.status}）`);
      setEditingId(null);
      setNotice(`已更新令牌「${row.name}」的授权供应商`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存授权失败");
    } finally {
      setSavingAuth(false);
    }
  }

  const endpoint = `${origin || "http://127.0.0.1:3100"}/api/mcp`;
  const activeCount = tokens.filter((t) => t.active).length;

  const snippets = useMemo(() => {
    const token = fresh?.token ?? "mcp_你的令牌";
    return {
      claude: `claude mcp add --transport http pixsmith ${endpoint} \\\n  --header "Authorization: Bearer ${token}"`,
      cursor: JSON.stringify(
        {
          mcpServers: {
            "pixsmith": {
              url: endpoint,
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      ),
      codex: `# ~/.codex/config.toml\n[mcp_servers.pixsmith]\nurl = "${endpoint}"\nbearer_token_env_var = "PIXSMITH_TOKEN"\n\n# 然后在 shell 里：\nexport PIXSMITH_TOKEN="${token}"`,
      curl: `curl -s ${endpoint} \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -H "Accept: application/json, text/event-stream" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`,
    };
  }, [endpoint, fresh]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">MCP · Streamable HTTP</div>
          <h1 className="page-title">Agent 接入</h1>
          <p className="page-sub">
            给其他 agent 一个带令牌的 MCP 端点：它们能调这里的生成、视觉分析、token 估算能力，所有调用同样记进历史。
            令牌只能使用被授权的供应商；agent 可用 <span className="mono">list_models</span> 查询该令牌可用的供应商与模型，
            并用 <span className="mono">generate_image</span> 的 <span className="mono">provider</span>{" "}
            参数选择；未授权的 id 会返回 <span className="mono">provider_not_allowed</span>。
          </p>
        </div>
        <div className="row wrap">
          <span className="badge badge-info">JSON-RPC 2.0</span>
          <span className="badge">{loading ? "读取中…" : `${activeCount} 个可用令牌`}</span>
        </div>
      </header>

      {error ? (
        <div className="error-card" style={{ marginBottom: 20 }} role="alert">
          <h3 className="error-title">出错了</h3>
          <p className="error-msg">{error}</p>
        </div>
      ) : null}

      {notice ? (
        <div className="row wrap" style={{ marginBottom: 16, gap: 8 }}>
          <span className="badge badge-ok">成功</span>
          <span className="hint">{notice}</span>
        </div>
      ) : null}

      <section className="panel" style={{ marginBottom: 20 }}>
        <div className="panel-head">
          <h2 className="panel-title">端点</h2>
          <span className="badge mono">POST</span>
        </div>
        <div className="panel-body">
          <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
            <code className="input mono" style={{ flex: "1 1 420px", padding: "10px 12px" }}>
              {endpoint}
            </code>
            <CopyButton text={endpoint} label="复制端点" />
          </div>
          <div className="grid-3" style={{ marginTop: 16 }}>
            <div>
              <div className="label">认证</div>
              <div className="hint mono">Authorization: Bearer mcp_…</div>
            </div>
            <div>
              <div className="label">传输</div>
              <div className="hint">Streamable HTTP（POST 单条/批量 JSON-RPC）</div>
            </div>
            <div>
              <div className="label">非流式</div>
              <div className="hint">不支持服务端推送 SSE，GET 返回 405（符合规范）</div>
            </div>
          </div>
          <div className="divider" />
          <div className="label" style={{ marginBottom: 8 }}>
            暴露的工具
          </div>
          <div className="grid-3">
            {TOOLS.map((t) => (
              <div key={t.name} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px" }}>
                <div className="mono small" style={{ color: "var(--accent-2)" }}>
                  {t.name}
                </div>
                <div className="hint">{t.desc}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {fresh ? (
        <section className="panel" style={{ marginBottom: 20, borderColor: "rgba(245,181,103,0.4)" }}>
          <div className="panel-head">
            <h2 className="panel-title">
              新令牌「{fresh.tokenRecord.name}」
              <span className="badge badge-warn">只显示这一次</span>
            </h2>
            <button type="button" className="btn btn-sm" onClick={() => setFresh(null)}>
              我已保存
            </button>
          </div>
          <div className="panel-body">
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              <code className="input mono" style={{ flex: "1 1 420px", padding: "10px 12px", color: "#ffe0a8" }}>
                {fresh.token}
              </code>
              <CopyButton text={fresh.token} label="复制令牌" className="btn btn-primary btn-sm" />
            </div>
            <div className="hint" style={{ marginTop: 10 }}>
              关掉这个提示后就查不到了（库里只存哈希）。丢了就吊销重建。
            </div>
            <div className="hint" style={{ marginTop: 6 }}>
              授权范围：<span className="mono">{freshScope || "全部供应商"}</span>
            </div>
          </div>
        </section>
      ) : null}

      <div className="split">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">创建令牌</h2>
          </div>
          <div className="panel-body">
            <div className="field">
              <label className="label" htmlFor="token-name">
                名称 <span className="opt">给哪个 agent 用</span>
              </label>
              <input
                id="token-name"
                className="input"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void create();
                }}
                placeholder="例如：claude-code、codex、cursor"
              />
              <div className="hint">名称只用于你在列表里辨认，不影响权限。</div>
            </div>

            <div className="field">
              <div className="label">
                供应商授权 <span className="opt">令牌只能使用勾选的供应商</span>
              </div>
              <ProviderPicker
                providers={providers}
                loading={providersLoading}
                error={providersError}
                all={createAll}
                selected={createSelected}
                disabled={creating}
                onAllChange={setCreateAll}
                onSelectedChange={setCreateSelected}
                onReload={() => void loadProviders(true)}
              />
            </div>

            <button
              type="button"
              className="btn btn-primary btn-block"
              style={{ marginTop: 16 }}
              onClick={() => void create()}
              disabled={creating}
            >
              {creating ? "创建中…" : "生成新令牌"}
            </button>
            <div className="hint" style={{ marginTop: 12 }}>
              令牌等同于这台工作台中被授权供应商的调用权限：拿到它就能消耗你的额度生成图片。别贴到公开仓库或聊天记录里。
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">令牌列表</h2>
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
              刷新
            </button>
          </div>
          <div className="panel-body tight">
            {loading && tokens.length === 0 ? (
              <div className="empty">读取中…</div>
            ) : tokens.length === 0 ? (
              <div className="empty">
                <div className="empty-icon">◎</div>
                还没有令牌：在左边创建一个，然后把端点加进你的 agent 配置。
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>名称</th>
                      <th>前缀</th>
                      <th>创建时间</th>
                      <th>最近使用</th>
                      <th>状态</th>
                      <th>授权供应商</th>
                      <th style={{ textAlign: "right" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((t) => {
                      const scope = tokenScope(t.providers, providerLabel);
                      return (
                        <Fragment key={t.id}>
                          <tr>
                            <td>{t.name}</td>
                            <td className="mono nowrap">{t.prefix}…</td>
                            <td className="nowrap small muted">{fmtDate(t.createdAt)}</td>
                            <td className="nowrap small muted">{fmtDate(t.lastUsedAt)}</td>
                            <td>
                              {t.active ? (
                                <span className="badge badge-ok">可用</span>
                              ) : (
                                <span className="badge badge-danger">已吊销</span>
                              )}
                            </td>
                            <td style={{ maxWidth: 260 }}>
                              <span
                                className={scope.className}
                                title={scope.title}
                                style={{
                                  maxWidth: 240,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  display: "inline-block",
                                  verticalAlign: "middle",
                                }}
                              >
                                {scope.text}
                              </span>
                            </td>
                            <td style={{ textAlign: "right" }}>
                              <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => startEditAuth(t)}
                                  disabled={savingAuth || !t.active}
                                  title={t.active ? undefined : "已吊销令牌不可修改"}
                                >
                                  编辑授权
                                </button>
                                {t.active ? (
                                  <button type="button" className="btn btn-sm btn-danger" onClick={() => void revoke(t)}>
                                    吊销
                                  </button>
                                ) : (
                                  <span className="hint">—</span>
                                )}
                              </div>
                            </td>
                          </tr>
                          {editingId === t.id ? (
                            <tr>
                              <td colSpan={7} style={{ background: "rgba(255, 255, 255, 0.02)" }}>
                                <div style={{ padding: "10px 0" }}>
                                  <div className="label" style={{ marginBottom: 8 }}>
                                    编辑「{t.name}」的授权供应商
                                  </div>
                                  <ProviderPicker
                                    providers={providers}
                                    loading={providersLoading}
                                    error={providersError}
                                    all={editAll}
                                    selected={editSelected}
                                    disabled={savingAuth}
                                    onAllChange={setEditAll}
                                    onSelectedChange={setEditSelected}
                                    onReload={() => void loadProviders(true)}
                                  />
                                  <div className="row" style={{ gap: 8, marginTop: 10 }}>
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-sm"
                                      onClick={() => void saveAuth(t)}
                                      disabled={savingAuth}
                                    >
                                      {savingAuth ? "保存中…" : "保存授权"}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={cancelEditAuth}
                                      disabled={savingAuth}
                                    >
                                      取消
                                    </button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="panel" style={{ marginTop: 20 }}>
        <div className="panel-head">
          <h2 className="panel-title">接入示例</h2>
          <span className="badge mono">{fresh ? "已填入新令牌" : "把 mcp_你的令牌 替换成实际令牌"}</span>
        </div>
        <div className="panel-body stack" style={{ gap: 18 }}>
          <div>
            <div className="code-toolbar">
              <span className="label">Claude Code（一条命令）</span>
              <CopyButton text={snippets.claude} />
            </div>
            <pre className="code">{snippets.claude}</pre>
          </div>

          <div>
            <div className="code-toolbar">
              <span className="label">Cursor / 通用 mcpServers 配置</span>
              <CopyButton text={snippets.cursor} />
            </div>
            <pre className="code">{snippets.cursor}</pre>
          </div>

          <div>
            <div className="code-toolbar">
              <span className="label">Codex CLI（config.toml）</span>
              <CopyButton text={snippets.codex} />
            </div>
            <pre className="code">{snippets.codex}</pre>
          </div>

          <div>
            <div className="code-toolbar">
              <span className="label">curl 自测：列工具</span>
              <CopyButton text={snippets.curl} />
            </div>
            <pre className="code">{snippets.curl}</pre>
          </div>
        </div>
        <div className="panel-foot">
          <span className="hint">
            更细的协议说明、simulate 示例和工具参数见 <span className="mono">docs/MCP.md</span>
          </span>
        </div>
      </section>
    </div>
  );
}
