"use client";

import { useState } from "react";

export function CopyButton({ text, label = "复制", className = "btn btn-sm" }: { text: string; label?: string; className?: string }) {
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
    <button type="button" className={className} onClick={copy}>
      {done ? "已复制" : label}
    </button>
  );
}

export interface UiError {
  message: string;
  code?: string | null;
  type?: string | null;
  requestId?: string | null;
  moderation?: { stage?: string | null; categories?: string[] | null } | null;
  status?: number;
}

const STAGE_LABEL: Record<string, string> = {
  input: "输入阶段（提示词/参考图）",
  output: "输出阶段（生成结果被判违规）",
  unknown: "未知阶段",
};

export default function ErrorPanel({ error }: { error: UiError }) {
  const json = JSON.stringify(
    {
      message: error.message,
      code: error.code ?? null,
      type: error.type ?? null,
      requestId: error.requestId ?? null,
      moderation: error.moderation ?? null,
    },
    null,
    2,
  );

  return (
    <div className="error-card" role="alert">
      <h3 className="error-title">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7.5v5.5M12 16.2v.3" />
        </svg>
        请求失败
      </h3>
      <p className="error-msg">{error.message}</p>

      {error.moderation ? (
        <div style={{ marginTop: 10 }}>
          <span className="badge badge-danger">审核拦截 moderation_blocked</span>
          <div className="hint" style={{ marginTop: 6 }}>
            阶段：{STAGE_LABEL[error.moderation.stage ?? "unknown"] ?? error.moderation.stage}
            {error.moderation.categories?.length ? ` · 命中类别：${error.moderation.categories.join("、")}` : ""}
            。文档建议：对最终用户只展示通用提示，类别信息留在日志里。
          </div>
        </div>
      ) : null}

      <dl className="kv" style={{ marginTop: 12 }}>
        {error.code ? (
          <>
            <dt>error.code</dt>
            <dd className="mono">{error.code}</dd>
          </>
        ) : null}
        {error.type ? (
          <>
            <dt>error.type</dt>
            <dd className="mono">{error.type}</dd>
          </>
        ) : null}
        {error.requestId ? (
          <>
            <dt>request_id</dt>
            <dd className="mono">{error.requestId}</dd>
          </>
        ) : null}
      </dl>

      <div style={{ marginTop: 12 }}>
        <CopyButton text={json} label="复制错误 JSON" className="btn btn-sm" />
      </div>
    </div>
  );
}
