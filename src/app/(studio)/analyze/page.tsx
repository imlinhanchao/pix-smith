"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { AnalyzePayload, ImageRef } from "@/lib/requests";
import { DETAIL_OPTIONS } from "@/lib/requests";
import { providerCapabilities, unavailableReason } from "@/lib/capabilities";
import { useStudioProvider } from "@/components/provider-context";
import type { Detail } from "@/lib/vision-tokens";
import { estimateVision, findRule } from "@/lib/vision-tokens";
import AnalyzeForm from "./AnalyzeForm";
import ErrorCard from "./ErrorCard";
import ImageInputs from "./ImageInputs";
import Limitations from "./Limitations";
import RequestPreview from "./RequestPreview";
import ResultPanel from "./ResultPanel";
import { EyeIcon } from "./icons";
import {
  ApiError,
  buildImageRef,
  errorMessage,
  formatBytes,
  isImageFile,
  isHttpUrl,
  nextId,
  readFileAsDataUrl,
  readImageSize,
  requestJson,
  revokePreview,
  urlToName,
} from "./client-utils";
import { DEFAULT_MODEL, FALLBACK_MAINLINE, MAX_DATA_BYTES, MAX_FILE_BYTES, MAX_IMAGES } from "./types";
import { providerModeLabel } from "@/lib/provider-labels";
import type {
  AnalyzeError,
  AnalyzeResponse,
  AnalyzeResult,
  EstimateSummary,
  ImageItem,
  InputMode,
  ModelCatalogResponse,
  UploadResponse,
} from "./types";

export default function AnalyzePage() {
  const [models, setModels] = useState<string[]>(FALLBACK_MAINLINE);
  const [modelsSource, setModelsSource] = useState<"api" | "fallback" | null>(null);
  const [model, setModel] = useState<string>(DEFAULT_MODEL);
  const [prompt, setPrompt] = useState("");
  const [detail, setDetail] = useState<Detail>("auto");
  const [images, setImages] = useState<ImageItem[]>([]);
  const [mode, setMode] = useState<InputMode>("url");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [error, setError] = useState<AnalyzeError | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const imagesRef = useRef<ImageItem[]>([]);

  // 当前供应商来自全局 header 的上下文；视觉分析只支持 OpenAI 供应商
  const {
    selected: provider,
    selectedId,
    loading: providerLoading,
    error: providerError,
  } = useStudioProvider();
  const caps = providerCapabilities(provider);
  const blocked = !providerLoading && (!provider || !caps.analyze);
  // 主模型优先用当前供应商的 mainlineModels，空则回退到 /api/models 目录
  const providerMainline = provider?.mainlineModels?.length ? provider.mainlineModels : null;
  const modelOptions = providerMainline ?? models;

  useEffect(() => {
    if (!provider) return;
    setModel((current) => (modelOptions.length && !modelOptions.includes(current) ? modelOptions[0] : current));
  }, [provider, modelOptions]);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  // 卸载时释放本地 blob 缩略图
  useEffect(() => {
    return () => {
      for (const item of imagesRef.current) revokePreview(item);
    };
  }, []);

  // 模型目录
  useEffect(() => {
    let cancelled = false;
    requestJson<ModelCatalogResponse>("/api/models")
      .then((data) => {
        if (cancelled) return;
        const list = data.mainline.length > 0 ? data.mainline : FALLBACK_MAINLINE;
        setModels(list);
        setModelsSource(data.source);
        setModel((current) => (list.includes(current) ? current : list.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : list[0]));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setModels(FALLBACK_MAINLINE);
        setModelsSource("fallback");
        setFormError(errorMessage(err, "模型目录加载失败，已使用内置列表"));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rule = useMemo(() => findRule(model), [model]);
  const supportedDetails: Detail[] = rule ? rule.details : DETAIL_OPTIONS;

  const estimate = useMemo<EstimateSummary>(() => {
    let tokens = 0;
    let counted = 0;
    let rejected = false;
    for (const item of images) {
      if (item.width == null || item.height == null) continue;
      const est = estimateVision(model, item.width, item.height, detail);
      if (est.ok && est.tokens != null) {
        tokens += est.tokens;
        counted += 1;
      } else if (est.rejected) {
        rejected = true;
      }
    }
    return { tokens: counted > 0 ? tokens : null, counted, total: images.length, rejected };
  }, [images, model, detail]);

  const uploading = images.some((item) => item.uploading);
  const failed = images.some((item) => !item.uploading && item.error !== null);
  const hasReadyImage = images.some((item) => item.ref !== null && !item.uploading && item.error === null);
  const canSubmit = !busy && prompt.trim().length > 0 && hasReadyImage && !uploading && !failed;

  function changeModel(next: string): void {
    setModel(next);
    const nextRule = findRule(next);
    if (nextRule && !nextRule.details.includes(detail)) setDetail("auto");
  }

  function changePrompt(next: string): void {
    setPrompt(next);
    if (formError) setFormError(null);
  }

  async function fillSize(id: string, src: string): Promise<void> {
    try {
      const size = await readImageSize(src);
      setImages((prev) => prev.map((item) => (item.id === id ? { ...item, width: size.width, height: size.height } : item)));
    } catch {
      setImages((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, error: item.error ?? "无法读取图片尺寸（链接可能失效或不可访问）" } : item,
        ),
      );
    }
  }

  function addUrl(raw: string): string | null {
    const url = raw.trim();
    if (!url) return "请输入图片链接";
    if (!isHttpUrl(url)) return "只支持 http(s) 图片链接；本地图片请切换到「本地图片」或「Files API」";
    if (images.length >= MAX_IMAGES) return `一次最多 ${MAX_IMAGES} 张图片`;
    if (images.some((item) => item.ref?.kind === "url" && item.ref.url === url)) return "这张链接已经在列表里了";

    const id = nextId();
    setImages((prev) => [
      ...prev,
      {
        id,
        ref: { kind: "url", url },
        name: urlToName(url),
        preview: url,
        width: null,
        height: null,
        bytes: null,
        uploading: false,
        error: null,
      },
    ]);
    void fillSize(id, url);
    return null;
  }

  async function addFiles(files: File[], target: "data" | "file"): Promise<void> {
    const remaining = MAX_IMAGES - imagesRef.current.length;
    if (remaining <= 0) {
      setFormError(`一次最多 ${MAX_IMAGES} 张图片`);
      return;
    }
    const candidates = files.filter((file) => isImageFile(file));
    if (candidates.length === 0) {
      setFormError("请选择图片文件（PNG / JPEG / WEBP / 非动画 GIF）");
      return;
    }
    const picked = candidates.slice(0, remaining);
    setFormError(candidates.length > remaining ? `一次最多 ${MAX_IMAGES} 张，只添加了前 ${remaining} 张` : null);

    for (const file of picked) {
      const limit = target === "data" ? MAX_DATA_BYTES : MAX_FILE_BYTES;
      if (file.size > limit) {
        setFormError(`「${file.name}」超过 ${formatBytes(limit)} 上限`);
        continue;
      }

      const id = nextId();
      const preview = URL.createObjectURL(file);
      setImages((prev) =>
        prev.length >= MAX_IMAGES
          ? prev
          : [
              ...prev,
              {
                id,
                ref: null,
                name: file.name,
                preview,
                width: null,
                height: null,
                bytes: file.size,
                uploading: true,
                error: null,
              },
            ],
      );

      try {
        const size = await readImageSize(preview);
        if (target === "data") {
          const dataUrl = await readFileAsDataUrl(file);
          setImages((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    ref: { kind: "data", dataUrl, name: file.name, width: size.width, height: size.height },
                    width: size.width,
                    height: size.height,
                    uploading: false,
                  }
                : item,
            ),
          );
        } else {
          const form = new FormData();
          form.append("file", file, file.name);
          // 上传到当前选中的 OpenAI（responses）供应商；未选中时由服务端自动挑一个在线的
          if (selectedId) form.append("provider", selectedId);
          const uploaded = await requestJson<UploadResponse>("/api/files", { method: "POST", body: form });
          const fileId = uploaded.id;
          if (!fileId) throw new Error("Files API 没有返回 file_id");
          setImages((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    ref: {
                      kind: "file",
                      fileId,
                      name: uploaded.filename || file.name,
                      width: size.width,
                      height: size.height,
                    },
                    width: size.width,
                    height: size.height,
                    uploading: false,
                  }
                : item,
            ),
          );
        }
      } catch (err) {
        setImages((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, uploading: false, error: errorMessage(err, "图片处理失败") } : item,
          ),
        );
      }
    }
  }

  function removeImage(id: string): void {
    const target = images.find((item) => item.id === id);
    if (target) revokePreview(target);
    setImages((prev) => prev.filter((item) => item.id !== id));
  }

  function clearImages(): void {
    for (const item of images) revokePreview(item);
    setImages([]);
  }

  async function submit(): Promise<void> {
    if (busy) return;

    const payloadImages: ImageRef[] = [];
    for (const item of images) {
      const ref = buildImageRef(item);
      if (ref) payloadImages.push(ref);
    }
    const question = prompt.trim();

    if (!question) {
      setFormError("请填写要问的问题");
      return;
    }
    if (rule && !rule.details.includes(detail)) {
      setFormError(`模型 ${model} 不支持 detail=${detail}，请改用 ${rule.details.join(" / ")}`);
      return;
    }
    if (uploading) {
      setFormError("图片还在处理中，请稍候");
      return;
    }
    if (failed) {
      setFormError("有图片读取或上传失败，请移除后重试");
      return;
    }
    if (payloadImages.length === 0) {
      setFormError("请至少添加一张图片");
      return;
    }

    setFormError(null);
    setError(null);
    setResult(null);
    setBusy(true);

    try {
      const payload: AnalyzePayload = { model, prompt: question, detail, images: payloadImages };
      const data = await requestJson<AnalyzeResponse>("/api/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, provider: selectedId }),
      });
      setResult({ ...data, submitted: { model, prompt: question, detail, images: payloadImages } });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.info);
      } else {
        const message = errorMessage(err, "请求失败，请稍后重试");
        setError({
          message,
          code: null,
          type: null,
          requestId: null,
          moderation: null,
          status: 0,
          rawJson: JSON.stringify({ error: { message } }, null, 2),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const catalogBadge =
    modelsSource === "api" ? (
      <span className="badge badge-ok">
        <span className="pulse-dot" />
        模型目录已同步
      </span>
    ) : modelsSource === "fallback" ? (
      <span className="badge badge-warn">模型目录：内置兜底</span>
    ) : (
      <span className="badge">
        <span className="spinner" />
        模型目录加载中
      </span>
    );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Vision · OpenAI</div>
          <h1 className="page-title">视觉分析</h1>
          <p className="page-sub">
            把 1–4 张图片交给主模型提问：支持图片链接、本地图片（data URL）与 Files API 上传。detail 档位与视觉 token
            预估都按文档规则实时计算，结果与错误都会完整记录到历史。
          </p>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          {providerLoading ? (
            <span className="badge">
              <span className="spinner" />
              正在检测供应商…
            </span>
          ) : (
            catalogBadge
          )}
          {providerError ? <span className="badge badge-danger">{providerError}</span> : null}
          <span className="badge badge-info">{MAX_IMAGES} 张以内</span>
        </div>
      </div>

      {blocked ? (
        <section className="panel" style={{ marginBottom: 18, borderColor: "rgba(245, 181, 103, 0.4)" }}>
          <div className="panel-head">
            <h2 className="panel-title">当前供应商不支持视觉分析</h2>
            <span className="badge badge-warn">视觉分析不可用</span>
          </div>
          <div className="panel-body">
            <div className="hint" style={{ lineHeight: 1.9 }}>
              {unavailableReason("analyze", provider)}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <Link className="btn btn-sm" href="/providers">
                管理供应商
              </Link>
            </div>
          </div>
        </section>
      ) : provider ? (
        <div className="hint" style={{ marginBottom: 14 }}>
          当前供应商：<span className="mono">{provider.label} · {providerModeLabel(provider.mode)}</span>
        </div>
      ) : null}

      <div style={blocked ? { opacity: 0.45, pointerEvents: "none", filter: "grayscale(0.7)" } : undefined}>
        <div className="split">
          <div className="stack">
            <ImageInputs
              images={images}
              mode={mode}
              onModeChange={setMode}
              onAddUrl={addUrl}
              onAddFiles={addFiles}
              onRemove={removeImage}
              onClear={clearImages}
            />
            <AnalyzeForm
              models={modelOptions}
              modelsSource={modelsSource}
              model={model}
              onModelChange={changeModel}
              prompt={prompt}
              onPromptChange={changePrompt}
              detail={detail}
              onDetailChange={setDetail}
              supportedDetails={supportedDetails}
              ruleLabel={rule?.label ?? null}
              estimate={estimate}
              busy={busy}
              canSubmit={canSubmit}
              formError={formError}
              onSubmit={() => {
                void submit();
              }}
            />
          </div>

          <div className="stack">
            {error ? <ErrorCard error={error} onDismiss={() => setError(null)} /> : null}

            {result ? (
              <>
                <ResultPanel result={result} />
                <RequestPreview submitted={result.submitted} />
              </>
            ) : (
              <section className="panel" style={{ minHeight: 360, display: "grid", placeItems: "center" }}>
                <div className="empty">
                  <div className="empty-icon">{busy ? <span className="spinner" /> : <EyeIcon size={26} />}</div>
                  {busy ? "正在分析图片…" : "还没有分析结果"}
                  {!busy ? (
                    <p className="hint" style={{ marginTop: 8 }}>
                      在左侧添加 1–{MAX_IMAGES} 张图片并输入问题，按 Enter 或点「开始分析」。
                    </p>
                  ) : null}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>

      <Limitations />
    </div>
  );
}
