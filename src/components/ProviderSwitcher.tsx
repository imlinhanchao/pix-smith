"use client";

/** 全局右上角「供应商」切换条：选择对整站生效，并显示在线状态。 */
import Link from "next/link";
import { useStudioProvider } from "./provider-context";
import { providerModeLabel } from "@/lib/provider-labels";

export default function ProviderSwitcher() {
  const { providers, selected, selectedId, loading, error, setSelectedId } = useStudioProvider();

  return (
    <div
      className="row wrap"
      style={{ alignItems: "center", gap: 8, justifyContent: "flex-end", width: "100%" }}
      aria-label="供应商切换"
    >
      <span className="tiny muted" style={{ whiteSpace: "nowrap" }}>
        供应商
      </span>
      {error ? (
        <span className="badge badge-danger" title={error}>
          供应商加载失败
        </span>
      ) : (
        <select
          className="select mono"
          style={{ width: 250, height: 32, fontSize: 12.5 }}
          value={selectedId}
          disabled={loading || providers.length === 0}
          onChange={(e) => setSelectedId(e.target.value)}
          title="切换对生成/分析/表情包等页面生效"
        >
          {loading && providers.length === 0 ? <option value="">正在检测供应商…</option> : null}
          {!loading && providers.length === 0 ? <option value="">没有可用供应商</option> : null}
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label} · {providerModeLabel(p.mode)} · {p.online ? "在线" : "离线"}
            </option>
          ))}
        </select>
      )}
      {selected ? (
        <span
          className={`badge ${selected.online ? "badge-ok" : "badge-danger"}`}
          title={selected.detail ?? (selected.online ? "在线" : "离线")}
        >
          {selected.online ? `在线 · ${selected.latencyMs ?? "?"}ms` : "离线"}
        </span>
      ) : null}
      <Link className="btn btn-ghost btn-sm" href="/providers">
        管理
      </Link>
    </div>
  );
}
