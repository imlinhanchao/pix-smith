"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { providerModeLabel } from "@/lib/provider-labels";

interface ProviderRecord {
  id: string;
  label: string;
  mode: "responses" | "images" | "gemini" | "grok" | "openrouter";
  base: string;
  /** Gemini 供应商的实现形态：google=官方，relay=兼容中转 */
  geminiFlavor?: "google" | "relay" | null;
  keyMasked: string;
  keySet: boolean;
  models: string[];
  enabled: boolean;
  sortOrder: number;
  online: boolean;
  latencyMs: number | null;
  detail: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ProvidersResponse {
  providers: ProviderRecord[];
  order: string[];
  defaultProviderId: string | null;
}

interface TestResult {
  online: boolean;
  latencyMs: number | null;
  detail: string | null;
  checkedAt: number;
}

type TestState = { state: "loading" } | { state: "done"; result: TestResult } | { state: "error"; message: string };

interface FormState {
  label: string;
  mode: "responses" | "images" | "gemini" | "grok" | "openrouter";
  base: string;
  apiKey: string;
  modelsText: string;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  label: "",
  mode: "responses",
  base: "",
  apiKey: "",
  modelsText: "",
  enabled: true,
};

/* ---------------------------------------------------------------- icons */

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 5v4.5H8" />
      <path d="M20.5 12a8.5 8.5 0 0 1-2.6 6.1" />
    </svg>
  );
}

function ServerIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <rect x="3" y="4" width="18" height="6.5" rx="2" />
      <rect x="3" y="13.5" width="18" height="6.5" rx="2" />
      <path d="M7 7.2h.01M7 16.8h.01M11 7.2h4M11 16.8h4" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function BoltIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M13 2.5 4.5 13.5H11l-1 8 8.5-11H12l1-8Z" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M4 20h4.5L20 8.5a2.1 2.1 0 0 0-3-3L5.5 17 4 20Z" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M4 6.5h16M9 6.5V4h6v2.5M6.5 6.5 7.5 20h9l1-13.5M10 10.5v5.5M14 10.5v5.5" />
    </svg>
  );
}

function UpIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
    </svg>
  );
}

function DownIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M12 5v14M5.5 12.5 12 19l6.5-6.5" />
    </svg>
  );
}

/* -------------------------------------------------------------- helpers */

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: { message?: string } };
    return data.error?.message ?? fallback;
  } catch {
    return fallback;
  }
}

function parseModels(text: string): string[] {
  return [...new Set(text.split(/[\n,，]/).map((item) => item.trim()).filter(Boolean))];
}

function providerStatus(p: ProviderRecord): { className: string; text: string } {
  if (!p.enabled) return { className: "badge", text: "已禁用" };
  if (p.online) {
    return {
      className: "badge badge-ok",
      text: typeof p.latencyMs === "number" ? `在线 · ${Math.round(p.latencyMs)}ms` : "在线",
    };
  }
  return { className: "badge badge-danger", text: "离线" };
}

/** mode 徽标配色：responses/info，images/warn，gemini/ok，grok/openrouter/info */
function modeBadgeClass(mode: ProviderRecord["mode"]): string {
  if (mode === "responses" || mode === "grok" || mode === "openrouter") return "badge badge-info";
  if (mode === "images") return "badge badge-warn";
  return "badge badge-ok";
}

/** Gemini 实现形态文案 */
function geminiFlavorLabel(flavor: ProviderRecord["geminiFlavor"]): string {
  if (flavor === "google") return "官方";
  if (flavor === "relay") return "兼容中转";
  return "未识别";
}

/* ------------------------------------------------------------------ page */

export default function ProvidersPage() {
  const [data, setData] = useState<ProvidersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      // 手动刷新时强制重新探测在线状态，首次加载走 60s 缓存
      const res = await fetch(`/api/providers${force ? "?force=1" : ""}`, { cache: "no-store" });
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      if (!res.ok) {
        setError(await readErrorMessage(res, `供应商列表获取失败（HTTP ${res.status}）`));
        return;
      }
      const json = (await res.json()) as ProvidersResponse;
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "网络请求失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const providers = useMemo(() => {
    const list = data?.providers ?? [];
    // sortOrder 相同的（例如旧 env 导入）保持接口原始顺序
    return [...list].sort((a, b) => a.sortOrder - b.sortOrder);
  }, [data]);

  const editingProvider = useMemo(
    () => (data?.providers ?? []).find((p) => p.id === editingId) ?? null,
    [data, editingId],
  );

  const defaultLabel = data?.defaultProviderId
    ? (data.providers.find((p) => p.id === data.defaultProviderId)?.label ?? data.defaultProviderId)
    : "无";

  async function requestJson(
    url: string,
    init: RequestInit,
  ): Promise<{ ok: boolean; json?: unknown; message?: string }> {
    try {
      const res = await fetch(url, init);
      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return { ok: false };
      }
      if (!res.ok) return { ok: false, message: await readErrorMessage(res, `请求失败（HTTP ${res.status}）`) };
      const json = res.status === 204 ? null : await res.json().catch(() => null);
      return { ok: true, json };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "网络请求失败" };
    }
  }

  function startCreate() {
    setEditingId(null);
    setForm({ ...EMPTY_FORM });
    setFormError(null);
    setError(null);
  }

  function startEdit(p: ProviderRecord) {
    setEditingId(p.id);
    setForm({
      label: p.label,
      mode: p.mode,
      base: p.base,
      apiKey: "",
      modelsText: p.models.join(", "),
      enabled: p.enabled,
    });
    setFormError(null);
    setError(null);
    setNotice(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setForm({ ...EMPTY_FORM });
    setFormError(null);
  }

  async function submit() {
    if (saving) return;
    setFormError(null);
    setError(null);
    setNotice(null);

    const label = form.label.trim();
    const base = form.base.trim().replace(/\/+$/, "");
    const models = parseModels(form.modelsText);
    const apiKey = form.apiKey.trim();

    if (!label) {
      setFormError("名称必填");
      return;
    }
    if (label.length > 60) {
      setFormError("名称不能超过 60 个字符");
      return;
    }
    if (!/^https?:\/\//i.test(base)) {
      setFormError("端点需要以 http:// 或 https:// 开头");
      return;
    }
    if (!editingId && !apiKey) {
      setFormError("新增供应商时必须填写 API Key");
      return;
    }

    setSaving(true);
    try {
      const body: Record<string, unknown> = { label, mode: form.mode, base, models, enabled: form.enabled };
      if (apiKey) body.apiKey = apiKey;
      const editing = Boolean(editingId);
      const result = await requestJson(editing ? `/api/providers/${encodeURIComponent(editingId as string)}` : "/api/providers", {
        method: editing ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!result.ok) {
        if (result.message) setError(result.message);
        return;
      }
      setNotice(editing ? `已保存供应商「${label}」` : `已添加供应商「${label}」`);
      setEditingId(null);
      setForm({ ...EMPTY_FORM });
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(p: ProviderRecord) {
    if (busy) return;
    setBusy(`toggle:${p.id}`);
    setError(null);
    setNotice(null);
    const result = await requestJson(`/api/providers/${encodeURIComponent(p.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: !p.enabled }),
    });
    setBusy(null);
    if (!result.ok) {
      if (result.message) setError(result.message);
      return;
    }
    setNotice(p.enabled ? `已禁用「${p.label}」，不再参与自动选择` : `已启用「${p.label}」`);
    await load();
  }

  async function moveProvider(p: ProviderRecord, dir: -1 | 1) {
    if (busy) return;
    const ids = providers.map((item) => item.id);
    const index = ids.indexOf(p.id);
    const target = index + dir;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const next = [...ids];
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;

    setBusy(`move:${p.id}`);
    setError(null);
    setNotice(null);
    const result = await requestJson("/api/providers/order", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order: next }),
    });
    setBusy(null);
    if (!result.ok) {
      if (result.message) setError(result.message);
      return;
    }
    setNotice("排序已更新");
    await load();
  }

  async function testProvider(p: ProviderRecord) {
    setTests((prev) => ({ ...prev, [p.id]: { state: "loading" } }));
    setError(null);
    setNotice(null);
    const result = await requestJson(`/api/providers/${encodeURIComponent(p.id)}/test`, { method: "POST" });
    if (!result.ok) {
      setTests((prev) => ({
        ...prev,
        [p.id]: { state: "error", message: result.message ?? "测试失败" },
      }));
      return;
    }
    setTests((prev) => ({ ...prev, [p.id]: { state: "done", result: result.json as TestResult } }));
  }

  async function removeProvider(p: ProviderRecord) {
    if (busy) return;
    if (!window.confirm(`确定删除供应商「${p.label}」吗？此操作不可撤销。`)) return;
    setBusy(`delete:${p.id}`);
    setError(null);
    setNotice(null);
    const result = await requestJson(`/api/providers/${encodeURIComponent(p.id)}`, { method: "DELETE" });
    setBusy(null);
    if (!result.ok) {
      if (result.message) setError(result.message);
      return;
    }
    setNotice(`已删除供应商「${p.label}」`);
    if (editingId === p.id) cancelEdit();
    await load();
  }

  const listBusy = busy !== null || saving;
  const normalizedBase =
    form.base.trim().replace(/\/+$/, "") ||
    (form.mode === "gemini"
      ? "https://generativelanguage.googleapis.com"
      : form.mode === "grok"
        ? "https://api.x.ai/v1"
        : form.mode === "openrouter"
          ? "https://openrouter.ai/api/v1"
          : "https://api.example.com/v1");
  const baseProbe =
    form.mode === "gemini"
      ? `${normalizedBase}/v1beta/models`
      : form.mode === "openrouter"
        ? `${normalizedBase}/images/models`
        : `${normalizedBase}/models`;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">PROVIDERS · SQLITE</div>
          <h1 className="page-title">生图供应商</h1>
          <p className="page-sub">
            API Key 存放在 <span className="mono">data/app.db</span>（仅服务端使用），页面只显示掩码；生成时默认自动选择第一个在线供应商，也可在生成页下拉切换；改完立即生效、无需重启。
          </p>
        </div>
        <div className="row wrap">
          <Link className="btn btn-primary btn-sm" href="/generate">
            打开生成页
          </Link>
          <button type="button" className="btn btn-sm" onClick={() => void load(true)} disabled={loading}>
            <RefreshIcon />
            {loading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </header>

      {error ? (
        <div className="error-card" role="alert" style={{ marginBottom: 18 }}>
          <h3 className="error-title">操作失败</h3>
          <p className="error-msg">{error}</p>
        </div>
      ) : null}

      {notice ? (
        <div className="row wrap" style={{ marginBottom: 14, gap: 8 }}>
          <span className="badge badge-ok">成功</span>
          <span className="hint">{notice}</span>
        </div>
      ) : null}

      {data && providers.length === 0 ? (
        <div className="row wrap" style={{ marginBottom: 18, gap: 8 }}>
          <span className="badge badge-warn">没有供应商时生成会失败</span>
          <span className="hint">请至少添加一个可用的供应商。</span>
        </div>
      ) : null}

      <div className="split">
        {/* ------------------------------- 左：新增 / 编辑表单 ------------------------------- */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">{editingId ? `编辑供应商 ${editingProvider?.label ?? ""}` : "添加供应商"}</h2>
              {editingId ? (
                <div className="row" style={{ gap: 8 }}>
                  <span className="badge badge-info">编辑中</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={startCreate} disabled={saving}>
                    新建
                  </button>
                </div>
              ) : (
                <span className="badge">新建</span>
              )}
            </div>
            <div className="panel-body">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
              >
                <div className="field">
                  <label className="label" htmlFor="pv-label">
                    名称 <span className="opt">必填，≤60 字</span>
                  </label>
                  <input
                    id="pv-label"
                    className="input"
                    value={form.label}
                    maxLength={60}
                    onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                    placeholder="例如：RightCode"
                  />
                </div>

                <div className="field">
                  <label className="label" htmlFor="pv-mode">
                    协议
                  </label>
                  <select
                    id="pv-mode"
                    className="select"
                    value={form.mode}
                    onChange={(e) => setForm((f) => ({ ...f, mode: e.target.value as FormState["mode"] }))}
                  >
                    <option value="responses">OpenAI（支持透明背景/过程图）</option>
                    <option value="images">RightCode 兼容（RightAPI/RC，异步任务+URL）</option>
                    <option value="gemini">Gemini（Nano Banana）</option>
                    <option value="grok">Grok（xAI）</option>
                    <option value="openrouter">OpenRouter（聚合）</option>
                  </select>
                  {form.mode === "gemini" && editingId && editingProvider?.geminiFlavor ? (
                    <div className="hint">
                      当前实现形态：<span className="mono">{geminiFlavorLabel(editingProvider.geminiFlavor)}</span>
                      （由 base 自动判定，保存后重新探测）。
                    </div>
                  ) : null}
                </div>

                <div className="field">
                  <label className="label" htmlFor="pv-base">
                    端点 base <span className="opt">必填</span>
                  </label>
                  <input
                    id="pv-base"
                    className="input mono"
                    value={form.base}
                    onChange={(e) => setForm((f) => ({ ...f, base: e.target.value }))}
                    placeholder={
                      form.mode === "gemini"
                        ? "https://generativelanguage.googleapis.com"
                        : form.mode === "grok"
                          ? "https://api.x.ai/v1"
                          : form.mode === "openrouter"
                            ? "https://openrouter.ai/api/v1"
                            : "https://api.example.com/v1"
                    }
                  />
                  <div className="hint">
                    {form.mode === "gemini" ? (
                      <>
                        填主机地址，不要加 <span className="mono">/v1</span>：官方{" "}
                        <span className="mono">https://generativelanguage.googleapis.com</span>；中转填网关根地址（如{" "}
                        <span className="mono">https://api.site</span>）。探测 GET <span className="mono">{baseProbe}</span>。
                      </>
                    ) : form.mode === "grok" ? (
                      <>
                        填 <span className="mono">https://api.x.ai/v1</span>（xAI 官方，OpenAI Images 风格）；探测 GET{" "}
                        <span className="mono">{baseProbe}</span>。
                      </>
                    ) : form.mode === "openrouter" ? (
                      <>
                        填 <span className="mono">https://openrouter.ai/api/v1</span>；探测 GET{" "}
                        <span className="mono">{baseProbe}</span>。
                      </>
                    ) : (
                      <>
                        含 <span className="mono">/v1</span>，末尾不要多余斜杠；服务端会 GET{" "}
                        <span className="mono">{baseProbe}</span> 探测在线。
                      </>
                    )}
                  </div>
                </div>

                <div className="field">
                  <label className="label" htmlFor="pv-key">
                    API Key <span className="opt">{editingId ? "留空则不修改" : "必填"}</span>
                  </label>
                  <input
                    id="pv-key"
                    className="input mono"
                    type="password"
                    autoComplete="off"
                    value={form.apiKey}
                    onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                    placeholder={editingId ? editingProvider?.keyMasked || "留空则不修改" : "sk-…"}
                  />
                  {form.mode === "gemini" ? <div className="hint">Google AI Studio 的 key（或中转 key）。</div> : null}
                  {form.mode === "grok" ? <div className="hint">xAI Console 的 XAI_API_KEY。</div> : null}
                  {form.mode === "openrouter" ? (
                    <div className="hint">OpenRouter Dashboard 的 API key。</div>
                  ) : null}
                  {editingId ? (
                    <div className="hint">
                      当前：<span className="mono">{editingProvider?.keySet ? editingProvider.keyMasked : "未配置"}</span>
                      ；留空则保持原 key 不变。
                    </div>
                  ) : null}
                </div>

                <div className="field">
                  <label className="label" htmlFor="pv-models">
                    图像模型 <span className="opt">可空</span>
                  </label>
                  <textarea
                    id="pv-models"
                    className="textarea mono"
                    rows={3}
                    value={form.modelsText}
                    onChange={(e) => setForm((f) => ({ ...f, modelsText: e.target.value }))}
                    placeholder={
                      form.mode === "gemini"
                        ? "gemini-nano-banana-3, gemini-nano-banana-2.1"
                        : form.mode === "grok"
                          ? "grok-imagine-image-2.0, grok-imagine-image"
                          : form.mode === "openrouter"
                            ? "openai/gpt-image-2.6-sunburst, bytedance-seed/seedream-4.5, black-forest-labs/flux-3-1-image"
                            : "gpt-image-2.6-sunburst, gpt-image-2.5-sunburst"
                    }
                  />
                  <div className="hint">
                    {form.mode === "gemini" ? (
                      <>
                        如 <span className="mono">gemini-nano-banana-3</span>、
                        <span className="mono">gemini-nano-banana-2.1</span>；逗号或换行分隔，留空自动探测。
                      </>
                    ) : form.mode === "grok" ? (
                      <>
                        如 <span className="mono">grok-imagine-image-2.0</span>、
                        <span className="mono">grok-imagine-image</span>；逗号或换行分隔，留空自动探测{" "}
                        <span className="mono">/models</span>。
                      </>
                    ) : form.mode === "openrouter" ? (
                      <>
                        如 <span className="mono">openai/gpt-image-2.6-sunburst</span>、
                        <span className="mono">bytedance-seed/seedream-4.5</span>、
                        <span className="mono">black-forest-labs/flux-3-1-image</span>、
                        <span className="mono">ideogram/ideogram-v4.6</span>、
                        <span className="mono">recraft/recraft-v4.1</span>、
                        <span className="mono">qwen/qwen-image-3</span>；逗号或换行分隔，留空自动取{" "}
                        <span className="mono">/images/models</span>。
                      </>
                    ) : (
                      <>
                        逗号或换行分隔；留空表示用该端点 <span className="mono">/models</span> 探测结果 + 兜底列表。
                      </>
                    )}
                  </div>
                </div>

                <div className="field">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={form.enabled}
                      onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                    />
                    启用（参与自动选择与生成页下拉）
                  </label>
                </div>

                {formError ? (
                  <div className="hint" style={{ color: "var(--danger)", marginTop: 10 }} role="alert">
                    {formError}
                  </div>
                ) : null}

                <div className="row wrap" style={{ gap: 8, marginTop: 16 }}>
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? <span className="spinner" /> : <PlusIcon />}
                    {saving ? "保存中…" : "保存"}
                  </button>
                  {editingId ? (
                    <button type="button" className="btn" onClick={cancelEdit} disabled={saving}>
                      取消编辑
                    </button>
                  ) : null}
                </div>
              </form>
            </div>
          </section>
        </div>

        {/* ------------------------------- 右：供应商列表 ------------------------------- */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                供应商列表 <span className="badge">{providers.length} 个</span>
              </h2>
              <span className="badge badge-info">
                自动选择：<span className="mono">{defaultLabel}</span>
              </span>
            </div>
            <div className="panel-body">
              {loading && !data ? (
                <div className="hint">正在加载供应商…</div>
              ) : providers.length === 0 ? (
                <div className="empty">
                  <div className="empty-icon" style={{ color: "var(--muted)" }}>
                    <ServerIcon size={30} />
                  </div>
                  还没有供应商。用左侧表单添加第一个：协议、base、API Key 会存进 SQLite，之后全站右上角即可切换（不再从 .env 读取供应商配置）。
                </div>
              ) : (
                <div className="stack" style={{ gap: 12 }}>
                  {providers.map((p, index) => {
                    const status = providerStatus(p);
                    const testState = tests[p.id];
                    const rowBusy = busy !== null && busy.endsWith(`:${p.id}`);
                    const testLoading = testState?.state === "loading";
                    return (
                      <div
                        key={p.id}
                        style={{
                          border: "1px solid var(--border)",
                          borderRadius: "var(--radius)",
                          padding: 14,
                          background: editingId === p.id ? "var(--accent-soft)" : "rgba(255, 255, 255, 0.02)",
                        }}
                      >
                        <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
                          <span className="tiny mono nowrap" style={{ color: "var(--muted)" }}>
                            #{index + 1}
                          </span>
                          <strong>{p.label}</strong>
                          <span className={modeBadgeClass(p.mode)}>{providerModeLabel(p.mode)}</span>
                          {p.mode === "gemini" && p.geminiFlavor ? (
                            <span className="tag">{geminiFlavorLabel(p.geminiFlavor)}</span>
                          ) : null}
                          <span className={status.className}>{status.text}</span>
                          {!p.keySet ? <span className="badge badge-danger">未配置 Key</span> : null}
                          {editingId === p.id ? <span className="badge badge-info">编辑中</span> : null}
                          <span className="spacer" />
                          <span className="tiny mono" style={{ color: "var(--muted)" }}>
                            {p.enabled ? "已启用" : "已禁用"}
                          </span>
                        </div>

                        <div className="row wrap" style={{ gap: 14, marginTop: 8 }}>
                          <span className="hint mono">{p.base}</span>
                          <span className="hint mono">key: {p.keySet ? p.keyMasked : "未配置"}</span>
                        </div>
                        {!p.enabled ? (
                          <div className="hint">已禁用，不参与自动选择与生成页下拉。</div>
                        ) : !p.online && p.detail ? (
                          <div className="hint">离线原因：{p.detail}</div>
                        ) : null}

                        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                          {p.models.length > 0 ? (
                            p.models.map((model) => (
                              <span className="tag" key={model}>
                                {model}
                              </span>
                            ))
                          ) : (
                            <span className="tag">自动探测</span>
                          )}
                        </div>

                        {testState ? (
                          testState.state === "loading" ? (
                            <div className="hint" style={{ marginTop: 8 }}>
                              <span className="spinner" /> 测试中…
                            </div>
                          ) : testState.state === "error" ? (
                            <div className="hint" style={{ marginTop: 8, color: "var(--danger)" }}>
                              测试失败：{testState.message}
                            </div>
                          ) : (
                            <div className="hint" style={{ marginTop: 8 }}>
                              测试结果：
                              {testState.result.online
                                ? `在线${typeof testState.result.latencyMs === "number" ? ` · ${Math.round(testState.result.latencyMs)}ms` : ""}`
                                : `离线${testState.result.detail ? ` · ${testState.result.detail}` : ""}`}
                            </div>
                          )
                        ) : null}

                        <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => startEdit(p)}
                            disabled={listBusy}
                          >
                            <EditIcon />
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void testProvider(p)}
                            disabled={listBusy || testLoading}
                          >
                            <BoltIcon />
                            {testLoading ? "测试中…" : "测试"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void moveProvider(p, -1)}
                            disabled={listBusy || index === 0}
                            title="上移"
                          >
                            <UpIcon />
                            上移
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void moveProvider(p, 1)}
                            disabled={listBusy || index === providers.length - 1}
                            title="下移"
                          >
                            <DownIcon />
                            下移
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void toggleEnabled(p)}
                            disabled={listBusy}
                          >
                            {p.enabled ? "禁用" : "启用"}
                          </button>
                          <span className="spacer" />
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void removeProvider(p)}
                            disabled={listBusy || rowBusy}
                          >
                            <TrashIcon />
                            删除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <details className="panel">
            <summary style={{ cursor: "pointer", padding: "14px 20px", fontSize: 13, fontWeight: 600, listStyle: "none" }}>
              这一页对应哪些能力？
            </summary>
            <div className="panel-body" style={{ paddingTop: 0 }}>
              <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                <li>
                  供应商配置存放在 SQLite（<span className="mono">data/app.db</span>），API Key 只落库、不返回到浏览器
                </li>
                <li>
                  自动选择生效顺序里第一个<b>在线</b>且<b>已启用</b>的供应商；生成页可手动指定
                </li>
                <li>
                  <span className="mono">OpenAI</span>（<span className="mono">responses</span>）供应商支持透明背景/过程图；
                  <span className="mono">RightCode 兼容</span>（<span className="mono">images</span>）供应商是异步任务 + URL 结果；<span className="mono">gemini</span>（Nano Banana）走 Google{" "}
                  <span className="mono">generateContent</span>，官方返回内联 base64，兼容中转可能返回 URL；
                  <span className="mono">grok</span>（xAI）走 OpenAI 形状的同步 Images 接口，返回{" "}
                  <span className="mono">b64_json</span>；<span className="mono">openrouter</span> 聚合 60+ 图像模型，
                  统一走 <span className="mono">/images</span> 同步接口
                </li>
                <li>
                  在线状态由服务端探测并缓存：<span className="mono">{"{base}"}/models</span>（gemini 为{" "}
                  <span className="mono">{"{base}"}/v1beta/models</span>）；点「测试」可强制探测单条
                </li>
                <li>修改、排序、启用/禁用立即生效，无需重启服务</li>
              </ul>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
