"use client";

import { useCallback, useEffect } from "react";

export interface LightboxAsset {
  id: string;
  url: string;
  mime?: string;
  bytes?: number;
}

function extOf(mime?: string, url?: string): string {
  if (mime?.includes("gif")) return "gif";
  if (mime?.includes("webp")) return "webp";
  if (mime?.includes("jpeg") || mime?.includes("jpg")) return "jpg";
  if (url?.match(/\.gif$/i)) return "gif";
  return "png";
}

async function download(asset: LightboxAsset) {
  try {
    const res = await fetch(asset.url);
    if (!res.ok) return;
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = `${asset.id}.${extOf(asset.mime, asset.url)}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  } catch {
    /* 忽略 */
  }
}

/** 页内大图预览：键盘 ← → 切换、Esc 关闭、可下载或开新窗口 */
export default function Lightbox({
  assets,
  index,
  onIndexChange,
  onClose,
}: {
  assets: LightboxAsset[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) {
  const asset = assets[index];

  const step = useCallback(
    (delta: number) => {
      if (assets.length === 0) return;
      onIndexChange((index + delta + assets.length) % assets.length);
    },
    [assets.length, index, onIndexChange],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, step]);

  if (!asset) return null;

  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="lightbox-inner" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-head">
          <span className="mono tiny">{asset.id}</span>
          <div className="row wrap" style={{ gap: 8 }}>
            {assets.length > 1 ? (
              <>
                <button type="button" className="btn btn-sm" onClick={() => step(-1)}>
                  上一张
                </button>
                <button type="button" className="btn btn-sm" onClick={() => step(1)}>
                  下一张
                </button>
              </>
            ) : null}
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void download(asset)}>
              下载
            </button>
            <a className="btn btn-sm" href={asset.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
              新窗口
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
        <img className="lightbox-img" src={asset.url} alt={asset.id} />
        <div className="hint" style={{ marginTop: 8 }}>
          {index + 1} / {assets.length}
          {asset.mime ? ` · ${asset.mime}` : ""}
          {typeof asset.bytes === "number" && asset.bytes > 0 ? ` · ${asset.bytes.toLocaleString("en-US")} 字节` : ""}
          {" · 点背景或按 Esc 关闭"}
        </div>
      </div>
    </div>
  );
}
