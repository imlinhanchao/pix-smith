"use client";

import { useRef, useState } from "react";
import type { ChangeEvent, DragEvent, ReactNode } from "react";
import { formatBytes, formatDims } from "./client-utils";
import { CloudIcon, CloseIcon, ImageIcon, LinkIcon, TrashIcon, UploadIcon } from "./icons";
import { MAX_DATA_BYTES, MAX_FILE_BYTES, MAX_IMAGES } from "./types";
import type { ImageItem, InputMode } from "./types";

interface ImageInputsProps {
  images: ImageItem[];
  mode: InputMode;
  onModeChange: (mode: InputMode) => void;
  /** 返回 null 表示成功，否则是给用户看的错误文案 */
  onAddUrl: (url: string) => string | null;
  onAddFiles: (files: File[], mode: "data" | "file") => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

const MODES: Array<{ id: InputMode; label: string; icon: ReactNode }> = [
  { id: "url", label: "图片链接", icon: <LinkIcon /> },
  { id: "data", label: "本地图片", icon: <UploadIcon /> },
  { id: "file", label: "Files API", icon: <CloudIcon /> },
];

const MODE_HINTS: Record<InputMode, string> = {
  url: "粘贴可公开访问的 http(s) 图片链接，添加后自动读取像素尺寸用于 token 预估。",
  data: `读取本地图片并转成 data URL 内联进请求，单张 ≤ ${formatBytes(MAX_DATA_BYTES)}。`,
  file: `先上传到 Files API 换取 file_id 再引用，单张 ≤ ${formatBytes(MAX_FILE_BYTES)}，适合复用同一张图。`,
};

const KIND_LABELS: Record<InputMode, string> = {
  url: "URL",
  data: "Data URL",
  file: "file_id",
};

export default function ImageInputs({
  images,
  mode,
  onModeChange,
  onAddUrl,
  onAddFiles,
  onRemove,
  onClear,
}: ImageInputsProps) {
  const [urlDraft, setUrlDraft] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const full = images.length >= MAX_IMAGES;
  const busyUploading = images.some((item) => item.uploading);

  function changeMode(next: InputMode): void {
    setUrlError(null);
    onModeChange(next);
  }

  function submitUrl(): void {
    if (full) {
      setUrlError(`一次最多 ${MAX_IMAGES} 张图片`);
      return;
    }
    const error = onAddUrl(urlDraft);
    if (error) {
      setUrlError(error);
      return;
    }
    setUrlDraft("");
    setUrlError(null);
  }

  function pickFiles(): void {
    fileInputRef.current?.click();
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>): void {
    const list = event.target.files;
    if (list && list.length > 0) onAddFiles(Array.from(list), mode === "file" ? "file" : "data");
    event.target.value = "";
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(true);
  }

  function handleDragLeave(): void {
    setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(false);
    if (mode === "url") return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) onAddFiles(files, mode === "file" ? "file" : "data");
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">
          <ImageIcon />
          图像输入
          <span className={`badge ${images.length > 0 ? "badge-info" : ""}`}>
            {images.length} / {MAX_IMAGES}
          </span>
        </h2>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClear}
          disabled={images.length === 0}
        >
          <TrashIcon />
          清空
        </button>
      </div>

      <div className="panel-body">
        <div className="tabs" role="tablist" aria-label="图像输入方式">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={mode === item.id}
              className={`tab${mode === item.id ? " active" : ""}`}
              onClick={() => changeMode(item.id)}
            >
              <span className="row" style={{ gap: 6 }}>
                {item.icon}
                {item.label}
              </span>
            </button>
          ))}
        </div>

        <p className="hint" style={{ marginTop: 10 }}>
          {MODE_HINTS[mode]}
        </p>

        {mode === "url" ? (
          <div className="field" style={{ marginTop: 12 }}>
            <label className="label" htmlFor="analyze-image-url">
              图片链接
              <span className="opt">http(s)</span>
            </label>
            <div className="row">
              <input
                id="analyze-image-url"
                className="input mono"
                value={urlDraft}
                onChange={(event) => {
                  setUrlDraft(event.target.value);
                  setUrlError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitUrl();
                  }
                }}
                placeholder="https://example.com/photo.jpg"
                disabled={full}
              />
              <button type="button" className="btn" onClick={submitUrl} disabled={full || !urlDraft.trim()}>
                添加
              </button>
            </div>
            {urlError ? <p className="hint" style={{ color: "var(--danger)" }}>{urlError}</p> : null}
            {full ? <p className="hint">已达上限，删除一张后才能继续添加。</p> : null}
          </div>
        ) : (
          <div
            className={`dropzone${dragging ? " dragover" : ""}`}
            style={{ marginTop: 12 }}
            role="button"
            tabIndex={0}
            onClick={pickFiles}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                pickFiles();
              }
            }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <div className="row" style={{ justifyContent: "center", gap: 8 }}>
              {mode === "file" ? <CloudIcon size={18} /> : <UploadIcon size={18} />}
              <span>{mode === "file" ? "点击或拖拽图片到这里，上传到 Files API" : "点击或拖拽图片到这里，转成 data URL"}</span>
            </div>
            <div className="tiny muted" style={{ marginTop: 6 }}>
              {full ? `已达 ${MAX_IMAGES} 张上限` : "支持 PNG / JPEG / WEBP / 非动画 GIF，可一次选择多张"}
            </div>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={handleFileChange}
        />

        {images.length > 0 ? (
          <>
            <div className="divider" />
            <div className="thumbs">
              {images.map((item) => (
                <div className="thumb-wrap" key={item.id} title={item.name}>
                  {item.preview ? (
                    <img
                      src={item.preview}
                      alt={item.name}
                      onError={(event) => {
                        event.currentTarget.style.visibility = "hidden";
                      }}
                    />
                  ) : (
                    <div className="empty" style={{ padding: 0, height: "100%", display: "grid", placeItems: "center" }}>
                      <ImageIcon size={18} />
                    </div>
                  )}
                  <button
                    type="button"
                    className="thumb-remove"
                    aria-label={`移除 ${item.name}`}
                    onClick={() => onRemove(item.id)}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              ))}
            </div>

            <div className="stack" style={{ gap: 6, marginTop: 12 }}>
              {images.map((item, index) => {
                const kindLabel = item.ref ? KIND_LABELS[item.ref.kind] : "—";
                return (
                  <div className="row" key={item.id} style={{ gap: 8, minWidth: 0 }}>
                    <span className="tag">{index + 1}</span>
                    <span
                      className="small"
                      style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}
                    >
                      {item.name}
                    </span>
                    <span className="spacer" />
                    {item.uploading ? (
                      <span className="row tiny muted nowrap" style={{ gap: 6 }}>
                        <span className="spinner" />
                        {mode === "file" ? "上传中…" : "读取中…"}
                      </span>
                    ) : item.error ? (
                      <span className="tiny nowrap" style={{ color: "var(--danger)" }} title={item.error}>
                        失败
                      </span>
                    ) : (
                      <span className="tiny muted nowrap">
                        {formatDims(item.width, item.height)}
                        {item.bytes != null ? ` · ${formatBytes(item.bytes)}` : ""}
                      </span>
                    )}
                    <span className="badge badge-info nowrap">{kindLabel}</span>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <p className="hint" style={{ marginTop: 12 }}>
            还没有图片。支持 1–{MAX_IMAGES} 张，三种输入方式可以混合使用。
          </p>
        )}

        {busyUploading ? (
          <p className="hint" style={{ marginTop: 8 }}>
            图片处理中，完成后才能提交分析。
          </p>
        ) : null}
      </div>
    </section>
  );
}
