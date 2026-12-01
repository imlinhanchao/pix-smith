"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent } from "react";
import { DEFAULT_VISION_PRICE_PER_M, int, usd, visionCost } from "@/lib/pricing";
import {
  MODEL_RULES,
  estimateVision,
  findRule,
  ruleOptions,
  type Detail,
  type VisionEstimate,
} from "@/lib/vision-tokens";

const DEFAULT_MODEL = "gpt-6.2-astra";
const PRESETS = [512, 1024, 2048, 4096, 8192] as const;
const ALL_DETAILS: Detail[] = ["auto", "low", "high", "original"];

const DETAIL_LABEL: Record<Detail, string> = {
  auto: "auto · 跟随模型默认",
  low: "low · 低细节",
  high: "high · 高细节",
  original: "original · 原始尺寸",
};

interface Preview {
  name: string;
  width: number;
  height: number;
  url: string;
}

/** 客户端读取图片宽高，不经过服务器 */
function readImageSize(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      URL.revokeObjectURL(url);
      if (width > 0 && height > 0) resolve({ width, height });
      else reject(new Error("图片尺寸为 0"));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片解码失败"));
    };
    img.src = url;
  });
}

function leadingNumber(text: string): number | null {
  const m = text.match(/([\d,]+)/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** 从库返回的 steps 里取出“缩放后尺寸”（steps 是唯一的真相来源，这里只做展示解析） */
function resizedTarget(steps: VisionEstimate["steps"]): string | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const m = steps[i].value.match(/→\s*([\d,]+(?:\.\d+)?×[\d,]+(?:\.\d+)?)/);
    if (m) return m[1];
  }
  return null;
}

function CalculatorIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <rect x="4" y="3" width="16" height="18" rx="2.5" />
      <path d="M8 7h8M8 12h2m4 0h2M8 16h2m4 0h2" />
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" />
      <path d="M4 16.5v2A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-2" />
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

function BookIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 0 4 21.5V5.5Z" />
      <path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5A1.5 1.5 0 0 1 20 21.5V5.5Z" />
    </svg>
  );
}

export default function CalculatorPage() {
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [customModel, setCustomModel] = useState("");
  const [width, setWidth] = useState("1024");
  const [height, setHeight] = useState("1024");
  const [detail, setDetail] = useState<Detail>("auto");
  const [price, setPrice] = useState(String(DEFAULT_VISION_PRICE_PER_M));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  const activeModel = customModel.trim() || model;
  const rule = useMemo(() => findRule(activeModel), [activeModel]);
  const supported = rule?.details ?? [];
  const detailOptions: Detail[] = supported.length > 0 ? supported : ALL_DETAILS;
  const detailValue: Detail = detailOptions.includes(detail) ? detail : (rule?.auto ?? "auto");

  const widthNum = Number.parseInt(width, 10);
  const heightNum = Number.parseInt(height, 10);
  const hasSize =
    Number.isFinite(widthNum) && Number.isFinite(heightNum) && widthNum > 0 && heightNum > 0;

  const est = useMemo(
    () => (hasSize ? estimateVision(activeModel, widthNum, heightNum, detailValue) : null),
    [hasSize, activeModel, widthNum, heightNum, detailValue],
  );

  const priceNum = Number.parseFloat(price);
  const priceValid = Number.isFinite(priceNum) && priceNum >= 0;
  const cost = est && est.tokens != null && priceValid ? visionCost(est.tokens, priceNum) : null;

  const resizedTo = est ? resizedTarget(est.steps) : null;
  // 注意：库里的 resized 只标记「块预算缩小」；像素上限缩放不会置位，
  // 所以以 steps 里是否出现 "→ 宽×高" 作为真正发生缩放的依据。
  const scaled = est ? est.resized || resizedTo !== null : false;
  const patchStep = est?.steps.find((s) => s.label === "硬上限检查");
  const patchCount = patchStep ? leadingNumber(patchStep.value) : null;

  function applyPreset(n: number) {
    setWidth(String(n));
    setHeight(String(n));
  }

  async function loadFile(file: File) {
    if (!file.type.startsWith("image/")) {
      setFileError("请选择图片文件（PNG / JPEG / WebP 等）");
      return;
    }
    setFileError(null);
    try {
      const size = await readImageSize(file);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(file);
      previewUrlRef.current = url;
      setPreview({ name: file.name, width: size.width, height: size.height, url });
      setWidth(String(size.width));
      setHeight(String(size.height));
    } catch {
      setFileError("无法读取这张图片的尺寸，请换一张常见的 PNG / JPEG 图片");
    }
  }

  async function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await loadFile(file);
  }

  function onDropFile(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void loadFile(file);
  }

  function reset() {
    setModel(DEFAULT_MODEL);
    setCustomModel("");
    setWidth("1024");
    setHeight("1024");
    setDetail("auto");
    setPrice(String(DEFAULT_VISION_PRICE_PER_M));
    setFileError(null);
    setPreview(null);
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }

  const sizeMismatch =
    preview !== null && hasSize && (preview.width !== widthNum || preview.height !== heightNum);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">TOKEN / 费用估算</div>
          <h1 className="page-title">视觉 Token 估算</h1>
          <p className="page-sub">
            按文档里的两套缩放规则（32×32 图像块 × 模型系数 / 512px 分片）算出输入图片的 token 与费用，
            并把每一步中间结果摊开，方便对照原文复核。
          </p>
        </div>
        <div className="row wrap">
          <span className="badge badge-info">文档公式</span>
          <span className="badge">离线计算，不发请求</span>
        </div>
      </div>

      <div className="split">
        {/* ------------------------------------------------------------ 输入 */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                <CalculatorIcon />
                输入参数
              </h2>
              {rule ? (
                <span className="badge badge-ok">已收录</span>
              ) : (
                <span className="badge badge-warn">未收录模型</span>
              )}
            </div>
            <div className="panel-body">
              <div className="field">
                <label className="label" htmlFor="calc-model">
                  模型 <span className="opt">按文档规则分组</span>
                </label>
                <select
                  id="calc-model"
                  className="select mono"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                >
                  {ruleOptions().map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.models.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {rule?.note ? <div className="hint">{rule.note}</div> : null}
              </div>

              <div className="field">
                <label className="label" htmlFor="calc-custom-model">
                  自定义模型 id <span className="opt">可选，优先于上面的选择</span>
                </label>
                <input
                  id="calc-custom-model"
                  className="input mono"
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                  placeholder="例如 gpt-5.6-sol-2026-04-01"
                  spellCheck={false}
                />
                <div className="hint">
                  当前使用 <span className="mono">{activeModel || "—"}</span>
                  {rule ? ` · 命中规则「${rule.label}」` : " · 不在文档规则表里，无法估算"}
                </div>
              </div>

              <div className="grid-2" style={{ marginTop: 16 }}>
                <div className="field">
                  <label className="label" htmlFor="calc-width">
                    宽（px）
                  </label>
                  <input
                    id="calc-width"
                    className="input mono"
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    value={width}
                    onChange={(e) => setWidth(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor="calc-height">
                    高（px）
                  </label>
                  <input
                    id="calc-height"
                    className="input mono"
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    value={height}
                    onChange={(e) => setHeight(e.target.value)}
                  />
                </div>
              </div>

              <div className="row wrap" style={{ marginTop: 10, gap: 6 }}>
                <span className="tiny muted">常用尺寸</span>
                {PRESETS.map((n) => (
                  <button key={n} type="button" className="btn btn-sm" onClick={() => applyPreset(n)}>
                    {n}²
                  </button>
                ))}
              </div>

              <div className="field" style={{ marginTop: 16 }}>
                <label className="label" htmlFor="calc-file">
                  上传图片读尺寸 <span className="opt">只在本地读取，不上传</span>
                </label>
                <div
                  className={`dropzone${dragOver ? " dragover" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={onDropFile}
                >
                  {preview ? (
                    <div className="row" style={{ justifyContent: "center", gap: 10 }}>
                      <img
                        className="thumb"
                        src={preview.url}
                        alt="已选择的图片"
                        style={{ width: 48, height: 48, objectFit: "cover" }}
                      />
                      <div style={{ textAlign: "left" }}>
                        <div className="small" style={{ color: "var(--text-2)" }}>
                          {preview.name}
                        </div>
                        <div className="tiny mono">
                          {preview.width}×{preview.height}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="row" style={{ justifyContent: "center", gap: 8 }}>
                      <UploadIcon />
                      <span>点击或拖入图片，自动读取宽高</span>
                    </div>
                  )}
                </div>
                <input
                  id="calc-file"
                  ref={fileInputRef}
                  className="sr-only"
                  type="file"
                  accept="image/*"
                  onChange={(e) => void onPickFile(e)}
                />
                {preview ? (
                  <div className="row" style={{ gap: 8 }}>
                    <span className="tiny muted">
                      已填入 {preview.width}×{preview.height}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        setPreview(null);
                        if (previewUrlRef.current) {
                          URL.revokeObjectURL(previewUrlRef.current);
                          previewUrlRef.current = null;
                        }
                      }}
                    >
                      移除
                    </button>
                  </div>
                ) : null}
                {sizeMismatch ? (
                  <div className="hint" style={{ color: "var(--warn)" }}>
                    当前尺寸与上传图片（{preview?.width}×{preview?.height}）不同，按当前输入计算。
                  </div>
                ) : null}
                {fileError ? (
                  <div className="hint" style={{ color: "var(--danger)" }}>
                    {fileError}
                  </div>
                ) : null}
              </div>

              <div className="field">
                <label className="label" htmlFor="calc-detail">
                  detail
                </label>
                <select
                  id="calc-detail"
                  className="select"
                  value={detailValue}
                  onChange={(e) => setDetail(e.target.value as Detail)}
                >
                  {detailOptions.map((d) => (
                    <option key={d} value={d}>
                      {DETAIL_LABEL[d]}
                    </option>
                  ))}
                </select>
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className="tiny muted">该模型支持：</span>
                  {(supported.length > 0 ? supported : ALL_DETAILS).map((d) => (
                    <span key={d} className={`badge${d === detailValue ? " badge-info" : ""}`}>
                      {d}
                    </span>
                  ))}
                </div>
              </div>

              <div className="field">
                <label className="label" htmlFor="calc-price">
                  视觉 token 单价 <span className="opt">美元 / 百万 token</span>
                </label>
                <input
                  id="calc-price"
                  className="input mono"
                  type="number"
                  min={0}
                  step={0.1}
                  inputMode="decimal"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
                <div className="hint">默认 {DEFAULT_VISION_PRICE_PER_M} 美元/百万 token，可按你的账单改。</div>
              </div>
            </div>
            <div className="panel-foot">
              <button type="button" className="btn btn-ghost btn-sm" onClick={reset}>
                重置
              </button>
              <span className="tiny muted">修改任意参数会自动重算</span>
            </div>
          </section>
        </div>

        {/* ------------------------------------------------------------ 结果 */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                <CalcResultIcon />
                估算结果
              </h2>
              {est ? (
                <span
                  className={`badge ${
                    est.rejected ? "badge-danger" : est.ok ? "badge-ok" : "badge-warn"
                  }`}
                >
                  {est.rejected ? "会被 API 拒绝" : est.ok ? "可计算" : "无法估算"}
                </span>
              ) : (
                <span className="badge">等待输入</span>
              )}
            </div>
            <div className="panel-body">
              {!est ? (
                <div className="empty">
                  <div className="empty-icon">⌁</div>
                  填写宽高或上传一张图片，这里会按文档公式给出 token 与每一步中间结果。
                </div>
              ) : (
                <>
                  <div className="stats">
                    <div className="stat">
                      <div className="stat-label">估算 tokens</div>
                      <div className="stat-value">{est.tokens != null ? int(est.tokens) : "—"}</div>
                      <div className="stat-sub">
                        {est.rejected
                          ? "超过 30,000 图像块"
                          : est.effectiveDetail
                            ? `detail = ${est.effectiveDetail}`
                            : "—"}
                      </div>
                    </div>
                    <div className="stat">
                      <div className="stat-label">估算费用</div>
                      <div className="stat-value">{usd(cost)}</div>
                      <div className="stat-sub">
                        {priceValid ? `按 $${priceNum.toFixed(2)} / 百万 token` : "单价无效"}
                      </div>
                    </div>
                    <div className="stat">
                      <div className="stat-label">输入尺寸</div>
                      <div className="stat-value" style={{ fontSize: 16 }}>
                        {int(widthNum)}×{int(heightNum)}
                      </div>
                      <div className="stat-sub">
                        {scaled ? `→ ${resizedTo ?? "已按规则缩小"}` : "未缩放"}
                      </div>
                    </div>
                    <div className="stat">
                      <div className="stat-label">估算方式</div>
                      <div className="stat-value" style={{ fontSize: 16 }}>
                        {est.method === "patch" ? "图像块" : est.method === "tile" ? "分片" : "—"}
                      </div>
                      <div className="stat-sub">{est.ruleLabel ?? "未命中规则"}</div>
                    </div>
                  </div>

                  {scaled ? (
                    <div className="row wrap" style={{ marginTop: 14, gap: 8 }}>
                      <span className="badge badge-warn">会先缩小再送模型</span>
                      <span className="mono small" style={{ color: "var(--text-2)" }}>
                        {int(widthNum)}×{int(heightNum)} → {resizedTo ?? "按规则缩小"}
                      </span>
                    </div>
                  ) : null}

                  {est.rejected ? (
                    <div className="error-card" style={{ marginTop: 14 }} role="alert">
                      <h3 className="error-title">
                        <WarnIcon />
                        超过 30,000 图像块硬上限
                      </h3>
                      <p className="error-msg">
                        当前 {patchCount != null ? int(patchCount) : "—"} 个图像块，API 会直接拒绝这次请求，
                        不会自动缩小。请降低分辨率，或改用带块预算的 detail（例如 high / low）。
                      </p>
                    </div>
                  ) : null}

                  {!est.ok && !est.rejected && est.message ? (
                    <div className="error-card" style={{ marginTop: 14 }} role="alert">
                      <h3 className="error-title">
                        <WarnIcon />
                        无法估算
                      </h3>
                      <p className="error-msg">{est.message}</p>
                      <div className="hint" style={{ marginTop: 8 }}>
                        文档只覆盖下方对照表里的模型系列；模型 id 请按 <span className="mono">gpt-x.y-name</span> 的形式填写。
                      </div>
                    </div>
                  ) : null}

                  {detail !== detailValue && supported.length > 0 ? (
                    <div className="row wrap" style={{ marginTop: 12, gap: 8 }}>
                      <span className="badge badge-warn">detail 不支持</span>
                      <span className="hint">
                        该模型只支持 {supported.join(" / ")}，已按 <span className="mono">{detailValue}</span>{" "}
                        计算。
                      </span>
                    </div>
                  ) : null}

                  {est.steps.length > 0 ? (
                    <>
                      <div className="divider" />
                      <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
                        <span className="label" style={{ margin: 0 }}>
                          计算步骤
                        </span>
                        <span className="tiny muted">共 {est.steps.length} 步</span>
                      </div>
                      <ol
                        style={{
                          listStyle: "none",
                          margin: 0,
                          padding: 0,
                          display: "flex",
                          flexDirection: "column",
                          gap: 9,
                        }}
                      >
                        {est.steps.map((step, i) => (
                          <li
                            key={`${i}-${step.label}`}
                            style={{
                              display: "grid",
                              gridTemplateColumns: "20px 168px minmax(0, 1fr)",
                              gap: 10,
                              alignItems: "baseline",
                            }}
                          >
                            <span className="tiny mono muted">{i + 1}</span>
                            <span className="small muted">{step.label}</span>
                            <span
                              className="mono"
                              style={{ fontSize: 12.5, color: "var(--text-2)", wordBreak: "break-word" }}
                            >
                              {step.value}
                            </span>
                          </li>
                        ))}
                      </ol>
                      <div className="hint" style={{ marginTop: 14 }}>
                        图像块规则：tokens = ceil(ceil(w/32) × ceil(h/32) × 系数)；分片规则：tokens = 基础 + 分片数 × 每片。
                        图像块硬上限 30,000，超过即被 API 拒绝。
                      </div>
                    </>
                  ) : null}

                  <div className="hint" style={{ marginTop: 12 }}>
                    费用为估算，实际以 OpenAI 账单为准；这里只算视觉输入，图像生成输出 token 另计。
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </div>

      {/* -------------------------------------------------------- 文档对照表 */}
      <section className="panel" style={{ marginTop: 20 }}>
        <div className="panel-head">
          <h2 className="panel-title">
            <BookIcon />
            文档对照 · 各模型缩放规则
          </h2>
          <span className="tiny muted">来源：src/lib/vision-tokens.ts 的 MODEL_RULES（与估算同一份）</span>
        </div>
        <div className="panel-body" style={{ padding: 0 }}>
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>模型系列</th>
                  <th>方式</th>
                  <th>参数</th>
                  <th>支持 detail</th>
                  <th>规则摘要</th>
                </tr>
              </thead>
              <tbody>
                {MODEL_RULES.map((item) => {
                  const current = rule === item;
                  return (
                    <tr key={item.label} style={current ? { background: "var(--accent-soft)" } : undefined}>
                      <td className="nowrap">
                        <span className="row" style={{ gap: 6 }}>
                          {item.label}
                          {current ? <span className="badge badge-info">当前</span> : null}
                        </span>
                        <div className="tiny mono muted">{item.match[0]}</div>
                      </td>
                      <td className="nowrap small">{item.kind === "patch" ? "32×32 图像块" : "512px 分片"}</td>
                      <td className="mono tiny nowrap">
                        {item.kind === "patch"
                          ? `系数 ${item.multiplier}`
                          : `基础 ${item.base} + 每片 ${item.perTile}`}
                      </td>
                      <td className="mono tiny">{item.details.join(" / ")}</td>
                      <td className="small muted">{item.note ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <div className="panel-foot">
          <span className="tiny muted">
            文档没有给出的组合（例如未收录的模型 id）不会猜数字，页面会直接提示无法估算。
          </span>
        </div>
      </section>
    </div>
  );
}

function CalcResultIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M4 19.5V13m5 6.5V8m5 11.5V4.5m5 15V10" />
    </svg>
  );
}
