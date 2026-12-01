"use client";

import CopyButton from "./CopyButton";
import { AlertIcon } from "./icons";
import { MODERATION_STAGE_LABELS } from "./types";
import type { AnalyzeError } from "./types";

interface ErrorCardProps {
  error: AnalyzeError;
  onDismiss: () => void;
}

const MODERATION_HINTS: Record<string, string> = {
  input: "输入（提示词或图片）被安全策略拦截。调整措辞或换一张图片后重试；系统不会自动重试。",
  output: "模型输出被安全策略拦截。换个问法或降低 detail 后重试；系统不会自动重试。",
};

export default function ErrorCard({ error, onDismiss }: ErrorCardProps) {
  const moderation = error.moderation;
  const stage = moderation?.stage ?? null;
  const stageLabel = stage ? (MODERATION_STAGE_LABELS[stage] ?? stage) : "未知";

  return (
    <div className="error-card">
      <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
        <h2 className="error-title" style={{ flex: 1 }}>
          <AlertIcon />
          分析失败
        </h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>
          关闭
        </button>
      </div>

      <p className="error-msg">{error.message}</p>

      <dl className="kv" style={{ marginTop: 12 }}>
        <dt>HTTP 状态</dt>
        <dd className="mono">{error.status > 0 ? error.status : "网络错误"}</dd>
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
            <dt>requestId</dt>
            <dd className="mono">{error.requestId}</dd>
          </>
        ) : null}
      </dl>

      {moderation ? (
        <div style={{ marginTop: 14 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="badge badge-danger">内容审核拦截</span>
            <span className="badge">阶段：{stageLabel}</span>
            {(moderation.categories ?? []).map((category) => (
              <span className="tag" key={category}>
                {category}
              </span>
            ))}
          </div>
          {stage && MODERATION_HINTS[stage] ? (
            <p className="hint" style={{ marginTop: 8 }}>
              {MODERATION_HINTS[stage]}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="row wrap" style={{ marginTop: 14, gap: 8 }}>
        <CopyButton text={error.rawJson} label="复制错误 JSON" className="btn btn-sm" />
        {error.requestId ? <CopyButton text={error.requestId} label="复制 requestId" className="btn btn-sm" /> : null}
      </div>
    </div>
  );
}
