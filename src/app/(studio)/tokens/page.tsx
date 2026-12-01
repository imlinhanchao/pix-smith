"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import CopyButton from "@/components/CopyButton";

interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  active: boolean;
}

interface CreateResponse {
  token: string;
  tokenRecord: { id: string; name: string; prefix: string; createdAt: string };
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

export default function TokensPage() {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<CreateResponse | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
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
  }, [load]);

  async function create() {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = (await res.json().catch(() => ({}))) as CreateResponse & { error?: { message?: string } };
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      if (!res.ok || !data.token) throw new Error(data.error?.message ?? `创建失败（HTTP ${res.status}）`);
      setFresh(data);
      setName("");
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
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(data.error?.message ?? `吊销失败（HTTP ${res.status}）`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "吊销失败");
    }
  }

  const endpoint = `${origin || "http://127.0.0.1:3100"}/api/mcp`;
  const activeCount = tokens.filter((t) => t.active).length;

  const snippets = useMemo(() => {
    const token = fresh?.token ?? "mcp_你的令牌";
    return {
      claude: `claude mcp add --transport http image-studio ${endpoint} \\\n  --header "Authorization: Bearer ${token}"`,
      cursor: JSON.stringify(
        {
          mcpServers: {
            "image-studio": {
              url: endpoint,
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      ),
      codex: `# ~/.codex/config.toml\n[mcp_servers.image-studio]\nurl = "${endpoint}"\nbearer_token_env_var = "IMAGE_STUDIO_TOKEN"\n\n# 然后在 shell 里：\nexport IMAGE_STUDIO_TOKEN="${token}"`,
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
            <button type="button" className="btn btn-primary btn-block" style={{ marginTop: 16 }} onClick={() => void create()} disabled={creating}>
              {creating ? "创建中…" : "生成新令牌"}
            </button>
            <div className="hint" style={{ marginTop: 12 }}>
              令牌等同于这台工作台的 OpenAI 调用权限：拿到它就能消耗你的额度生成图片。别贴到公开仓库或聊天记录里。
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
                      <th style={{ textAlign: "right" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((t) => (
                      <tr key={t.id}>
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
                        <td style={{ textAlign: "right" }}>
                          {t.active ? (
                            <button type="button" className="btn btn-sm btn-danger" onClick={() => void revoke(t)}>
                              吊销
                            </button>
                          ) : (
                            <span className="hint">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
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
