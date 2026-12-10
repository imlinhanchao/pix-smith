"use client";

/**
 * 生成结果渲染：按上游 parts 顺序展示「文本块 + 图片」。
 * - 交错图文：文本用 Markdown 渲染，图片插在对应位置
 * - 分层 SVG：SVG 与扁平预览各占一格，SVG 标注可编辑
 * - 图层分解：由调用方传 labels（第 1 层 背景 / 第 2 层 …）
 */
import { Markdown } from "./Markdown";

export type ResultPart =
  | { kind: "text"; text: string }
  | { kind: "image"; url: string; mime?: string | null; assetId?: string | null; label?: string | null };

function mimeLabel(mime: string | null | undefined): string | null {
  if (!mime) return null;
  if (mime === "image/svg+xml") return "SVG · 文字/图层可编辑";
  if (mime === "image/png") return "PNG";
  if (mime === "image/jpeg") return "JPEG";
  if (mime === "image/webp") return "WEBP";
  return mime.replace("image/", "").toUpperCase();
}

export function ResultParts({ parts }: { parts: ResultPart[] }) {
  const images = parts.filter((p): p is Extract<ResultPart, { kind: "image" }> => p.kind === "image");
  const manyImages = images.length > 1;
  let imageIndex = 0;
  let textIndex = 0;

  return (
    <div className={manyImages ? "result-parts result-parts-multi" : "result-parts"}>
      {parts.map((part, idx) => {
        if (part.kind === "text") {
          textIndex += 1;
          return (
            <div className="result-text" key={`t${idx}`}>
              <Markdown text={part.text} />
            </div>
          );
        }
        imageIndex += 1;
        const caption =
          part.label ??
          (part.mime === "image/svg+xml"
            ? "分层 SVG"
            : manyImages
              ? `图 ${imageIndex}`
              : null);
        const meta = mimeLabel(part.mime);
        return (
          <figure className="result-figure" key={`i${idx}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={part.url} alt={caption ?? `生成结果 ${imageIndex}`} loading="lazy" />
            {caption || meta || part.assetId ? (
              <figcaption className="hint">
                {caption ? <span className="tag">{caption}</span> : null}
                {meta ? <span className="tag">{meta}</span> : null}
                {part.mime === "image/svg+xml" ? (
                  <a className="tag" href={part.url} target="_blank" rel="noreferrer">
                    打开 SVG
                  </a>
                ) : part.assetId ? (
                  <a className="tag" href={part.url} download>
                    下载
                  </a>
                ) : null}
              </figcaption>
            ) : null}
          </figure>
        );
      })}
      {textIndex === 0 && images.length === 0 ? <div className="hint">（模型没有返回可展示内容）</div> : null}
    </div>
  );
}
