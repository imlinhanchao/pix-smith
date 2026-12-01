"use client";

import type { KeyboardEvent } from "react";
import { DETAIL_OPTIONS } from "@/lib/requests";
import type { Detail } from "@/lib/vision-tokens";
import { int } from "@/lib/pricing";
import { EyeIcon, SparkIcon } from "./icons";
import { DETAIL_HINTS, DETAIL_LABELS } from "./types";
import type { EstimateSummary } from "./types";

interface AnalyzeFormProps {
  models: string[];
  modelsSource: "api" | "fallback" | null;
  model: string;
  onModelChange: (model: string) => void;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  detail: Detail;
  onDetailChange: (detail: Detail) => void;
  supportedDetails: Detail[];
  ruleLabel: string | null;
  estimate: EstimateSummary;
  busy: boolean;
  canSubmit: boolean;
  formError: string | null;
  onSubmit: () => void;
}

export default function AnalyzeForm({
  models,
  modelsSource,
  model,
  onModelChange,
  prompt,
  onPromptChange,
  detail,
  onDetailChange,
  supportedDetails,
  ruleLabel,
  estimate,
  busy,
  canSubmit,
  formError,
  onSubmit,
}: AnalyzeFormProps) {
  function handlePromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSubmit && !busy) onSubmit();
  }

  const estimateBadge = estimate.rejected
    ? "badge-danger"
    : estimate.tokens != null
      ? "badge-info"
      : "";
  const detailSupported = supportedDetails.includes(detail);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">
          <SparkIcon />
          分析设置
        </h2>
        <span className="tiny muted">{ruleLabel ? `规则：${ruleLabel}` : "该模型不在文档规则表"}</span>
      </div>

      <div className="panel-body">
        <div className="field">
          <label className="label" htmlFor="analyze-model">
            主模型
            <span className="opt">mainline</span>
          </label>
          <select
            id="analyze-model"
            className="select mono"
            value={model}
            onChange={(event) => onModelChange(event.target.value)}
          >
            {models.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
          <p className="hint">
            {modelsSource === "fallback"
              ? "模型目录接口不可用，当前使用内置列表。"
              : "视觉分析用 Responses API 顶层 model；图片放在 input_image 里。"}
          </p>
        </div>

        <div className="field">
          <label className="label" htmlFor="analyze-prompt">
            问题
            <span className="opt">必填</span>
          </label>
          <textarea
            id="analyze-prompt"
            className="textarea"
            rows={4}
            value={prompt}
            onChange={(event) => onPromptChange(event.target.value)}
            onKeyDown={handlePromptKeyDown}
            placeholder="例如：这张图片里有什么？请描述主体、场景和画面中的文字。"
          />
          <p className="hint">Enter 提交，Shift + Enter 换行。</p>
        </div>

        <div className="field">
          <span className="label">
            detail
            <span className="opt">图片精度</span>
          </span>
          <div className="tabs" role="group" aria-label="detail 档位">
            {DETAIL_OPTIONS.map((option) => {
              const supported = supportedDetails.includes(option);
              const active = option === detail;
              return (
                <button
                  key={option}
                  type="button"
                  className={`tab${active ? " active" : ""}`}
                  aria-pressed={active}
                  disabled={!supported}
                  title={supported ? DETAIL_HINTS[option] : "该模型不支持此档位"}
                  style={supported ? undefined : { opacity: 0.4, cursor: "not-allowed" }}
                  onClick={() => onDetailChange(option)}
                >
                  {DETAIL_LABELS[option]}
                </button>
              );
            })}
          </div>
          <p className="hint">
            {DETAIL_HINTS[detail]}
            {supportedDetails.length > 0 && supportedDetails.length < DETAIL_OPTIONS.length
              ? ` · 该模型支持 ${supportedDetails.join(" / ")}`
              : ""}
          </p>
          {detailSupported ? null : (
            <p className="hint" style={{ color: "var(--danger)" }}>
              当前 detail 不受该模型支持，请切换档位后再提交。
            </p>
          )}
        </div>

        <div className="divider" />

        <div className="row wrap" style={{ gap: 8 }}>
          <span className={`badge ${estimateBadge}`}>
            {estimate.tokens != null ? `视觉 token 预估 ${int(estimate.tokens)}` : "视觉 token 无法预估"}
          </span>
          {estimate.total > 0 ? (
            <span className="tiny muted">
              {estimate.counted}/{estimate.total} 张可预估
            </span>
          ) : null}
          {estimate.rejected ? <span className="badge badge-danger">尺寸会被拒绝（超过 30,000 图像块）</span> : null}
        </div>
        {estimate.total === 0 ? (
          <p className="hint" style={{ marginTop: 8 }}>
            添加图片后，这里会按文档规则实时预估视觉 token。
          </p>
        ) : null}
      </div>

      <div className="panel-foot">
        <span className="hint" style={{ flex: 1, color: formError ? "var(--danger)" : undefined }}>
          {formError ??
            (busy
              ? "请求已发出，视觉分析通常需要几秒到一分钟。"
              : "detail 越高 token 越多；只是粗看时用 low 更省。")}
        </span>
        <button type="button" className="btn btn-primary" onClick={onSubmit} disabled={!canSubmit || busy}>
          {busy ? (
            <>
              <span className="spinner" />
              分析中…
            </>
          ) : (
            <>
              <EyeIcon />
              开始分析
            </>
          )}
        </button>
      </div>
    </section>
  );
}
