"use client";

import { Fragment, useMemo } from "react";
import { DEFAULT_VISION_PRICE_PER_M, int, usd, visionCost } from "@/lib/pricing";
import type { UsageLike } from "@/lib/pricing";
import { estimateVision } from "@/lib/vision-tokens";
import type { VisionEstimate } from "@/lib/vision-tokens";
import CopyButton from "./CopyButton";
import { AlertIcon, ImageIcon, SparkIcon } from "./icons";
import type { AnalyzeResult } from "./types";

interface ResultPanelProps {
  result: AnalyzeResult;
}

interface EstimateEntry {
  imageIndex: number;
  kind: "url" | "data" | "file";
  width: number | null;
  height: number | null;
  estimate: VisionEstimate | null;
}

function imageTokensOf(usage: UsageLike | null): number | null {
  const tokens = usage?.input_tokens_details?.image_tokens;
  return typeof tokens === "number" && Number.isFinite(tokens) ? tokens : null;
}

export default function ResultPanel({ result }: ResultPanelProps) {
  const { submitted } = result;

  const entries = useMemo<EstimateEntry[]>(() => {
    return submitted.images.map((image, index) => {
      const width = typeof image.width === "number" ? image.width : null;
      const height = typeof image.height === "number" ? image.height : null;
      const estimate =
        width != null && height != null ? estimateVision(submitted.model, width, height, submitted.detail) : null;
      return { imageIndex: index, kind: image.kind, width, height, estimate };
    });
  }, [submitted]);

  const localTotal = entries.reduce((sum, entry) => {
    if (entry.estimate?.ok && entry.estimate.tokens != null) return sum + entry.estimate.tokens;
    return sum;
  }, 0);

  const inputImageTokens = imageTokensOf(result.usage);
  const estTokens = result.estTokens;

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <SparkIcon />
            模型回答
            <span className="badge badge-ok">完成</span>
          </h2>
          <CopyButton text={result.text} label="复制回答" disabled={!result.text} />
        </div>

        <div className="panel-body">
          <div className="stats">
            <div className="stat">
              <div className="stat-label">输入 token</div>
              <div className="stat-value">{int(result.usage?.input_tokens)}</div>
              <div className="stat-sub">{inputImageTokens != null ? `其中图片 ${int(inputImageTokens)}` : "来自响应 usage"}</div>
            </div>
            <div className="stat">
              <div className="stat-label">输出 token</div>
              <div className="stat-value">{int(result.usage?.output_tokens)}</div>
              <div className="stat-sub">来自响应 usage</div>
            </div>
            <div className="stat">
              <div className="stat-label">视觉输入预估</div>
              <div className="stat-value">{estTokens == null ? "—" : int(estTokens)}</div>
              <div className="stat-sub">
                {estTokens == null
                  ? "该图片来源无法预估"
                  : `${result.estimatedImages}/${submitted.images.length} 张可估算${
                      localTotal > 0 && localTotal !== estTokens ? ` · 本地算 ${int(localTotal)}` : ""
                    }`}
              </div>
            </div>
            <div className="stat">
              <div className="stat-label">视觉预估费用</div>
              <div className="stat-value">{usd(visionCost(estTokens, DEFAULT_VISION_PRICE_PER_M))}</div>
              <div className="stat-sub">参考单价 $2.5 / 百万 token</div>
            </div>
          </div>

          <div className="divider" />

          {result.text ? (
            <div style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: 1.75 }}>{result.text}</div>
          ) : (
            <p className="hint">模型没有返回文本内容。</p>
          )}

          {result.refusals.length > 0 ? (
            <div className="error-card" style={{ marginTop: 16 }}>
              <h3 className="error-title">
                <AlertIcon />
                模型拒绝回答
              </h3>
              {result.refusals.map((refusal, index) => (
                <p className="error-msg" key={index}>
                  {refusal}
                </p>
              ))}
            </div>
          ) : null}
        </div>

        <div className="panel-foot">
          <span className="tiny muted">
            runId <span className="mono">{result.runId}</span>
          </span>
          <span className="tiny muted">
            requestId <span className="mono">{result.requestId ?? "—"}</span>
          </span>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <ImageIcon />
            视觉 token 明细
          </h2>
          <span className="badge badge-info">estTokens {estTokens == null ? "—" : int(estTokens)}</span>
        </div>
        <div className="panel-body">
          <p className="hint" style={{ marginTop: 0 }}>
            {estTokens == null
              ? "该图片来源无法预估（缺少像素尺寸，或模型不在文档的缩放规则表里）。"
              : `服务端按 ${result.estimatedImages}/${submitted.images.length} 张可估算图片合计 ${int(estTokens)} tokens；下面是每张图按 estimateVision 规则展开的中间步骤。`}
          </p>

          {entries.map((entry) => {
            const { estimate } = entry;
            const dims = entry.width != null && entry.height != null ? `${entry.width}×${entry.height}` : "尺寸未知";
            return (
              <details key={`${entry.imageIndex}-${entry.kind}`} style={{ marginTop: 10 }}>
                <summary style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", listStyle: "none" }}>
                  <span className="tag">图 {entry.imageIndex + 1}</span>
                  <span className="small">{dims}</span>
                  <span className="badge">{entry.kind === "url" ? "URL" : entry.kind === "data" ? "Data URL" : "file_id"}</span>
                  <span className="spacer" />
                  {estimate && estimate.ok && estimate.tokens != null ? (
                    <span className="badge badge-ok">{int(estimate.tokens)} tokens</span>
                  ) : (
                    <span className="badge badge-warn">{estimate?.message ?? "无法预估"}</span>
                  )}
                </summary>

                {estimate ? (
                  <dl className="kv" style={{ marginTop: 8 }}>
                    <dt>规则</dt>
                    <dd>
                      {estimate.ruleLabel ?? "未命中"}
                      {estimate.method === "patch" ? "（图像块）" : estimate.method === "tile" ? "（分片）" : ""}
                    </dd>
                    <dt>detail</dt>
                    <dd className="mono">
                      {estimate.requestedDetail} → {estimate.effectiveDetail ?? "—"}
                      {estimate.resized ? "（会被缩小）" : ""}
                    </dd>
                    {estimate.steps.map((step, stepIndex) => (
                      <Fragment key={`${stepIndex}-${step.label}`}>
                        <dt>{step.label}</dt>
                        <dd className="mono">{step.value}</dd>
                      </Fragment>
                    ))}
                  </dl>
                ) : (
                  <p className="hint">
                    这张图片没有像素尺寸，无法按文档规则预估（URL 图片可能因链接失效或跨域读不到尺寸）。
                  </p>
                )}
              </details>
            );
          })}

          {entries.length === 0 ? <p className="hint">没有提交图片。</p> : null}
        </div>
      </section>
    </div>
  );
}
