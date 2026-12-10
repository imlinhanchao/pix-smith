"use client";

import { useState } from "react";
import {
  joinEndpoint,
  toCurl,
  toGeminiCurl,
  toGeminiPython,
  toGeminiTypeScript,
  toGrokCurl,
  toGrokPython,
  toGrokTypeScript,
  toOpenRouterCurl,
  toOpenRouterPython,
  toOpenRouterTypeScript,
  toImagesPython,
  toImagesTypeScript,
  toPython,
  toTypeScript,
} from "@/lib/codegen";
import { CopyButton } from "./ErrorPanel";

type Lang = "curl" | "ts" | "py" | "json";
export type CodeKind = "generate" | "analyze" | "images" | "gemini" | "grok" | "openrouter";

/** Gemini 内联参考图是裸 base64，预览里换成占位，避免生成超大文本（真实请求仍由服务端发出） */
function compactGeminiInline(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactGeminiInline);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // 只处理 inline_data / inlineData 里的 data 字段，避免误伤 prompt 等长文本
      if (k === "data" && typeof v === "string" && v.length > 400 && !v.startsWith("data:")) {
        out[k] = "<BASE64>";
      } else {
        out[k] = compactGeminiInline(v);
      }
    }
    return out;
  }
  return value;
}

export default function CodeTabs({
  body,
  kind,
  endpoint,
  model,
}: {
  body: unknown;
  kind: CodeKind;
  /** 接口的完整端点（images / gemini / grok / openrouter 模式用）：base + path */
  endpoint?: { base: string; path: string };
  /** Gemini 模式下的模型 id；不传则从 endpoint.path 里解析 */
  model?: string;
}) {
  const [lang, setLang] = useState<Lang>(kind === "analyze" ? "curl" : "ts");
  const imagesBase = endpoint?.base ?? "https://www.rightapi.ai/v1";
  const imagesPath = endpoint?.path ?? "/images/generations";
  const url = endpoint ? joinEndpoint(endpoint.base, endpoint.path) : undefined;
  const geminiBase = endpoint?.base ?? "https://generativelanguage.googleapis.com";
  const geminiPath = endpoint?.path ?? "/v1beta/models/gemini-nano-banana-3:generateContent";
  const geminiModel =
    model ?? /\/v1beta\/models\/([^/:]+):generateContent/.exec(geminiPath)?.[1] ?? "gemini-nano-banana-3";
  const grokBase = endpoint?.base ?? "https://api.x.ai/v1";
  const grokPath = endpoint?.path ?? "/images/generations";
  const openrouterBase = endpoint?.base ?? "https://openrouter.ai/api/v1";
  const openrouterPath = endpoint?.path ?? "/images";
  const viewBody = kind === "gemini" ? compactGeminiInline(body) : body;

  const snippet =
    lang === "curl"
      ? kind === "gemini"
        ? toGeminiCurl(viewBody, geminiBase, geminiModel)
        : kind === "grok"
          ? toGrokCurl(viewBody, grokBase, grokPath)
          : kind === "openrouter"
            ? toOpenRouterCurl(viewBody, openrouterBase, openrouterPath)
            : toCurl(viewBody, url)
      : lang === "ts"
        ? kind === "gemini"
          ? toGeminiTypeScript(viewBody, geminiBase, geminiModel)
          : kind === "grok"
            ? toGrokTypeScript(viewBody, grokBase, grokPath)
            : kind === "openrouter"
              ? toOpenRouterTypeScript(viewBody, openrouterBase, openrouterPath)
              : kind === "images"
                ? toImagesTypeScript(viewBody, imagesBase, imagesPath)
                : toTypeScript(viewBody, kind)
        : lang === "py"
          ? kind === "gemini"
            ? toGeminiPython(viewBody, geminiBase, geminiModel)
            : kind === "grok"
              ? toGrokPython(viewBody, grokBase, grokPath)
              : kind === "openrouter"
                ? toOpenRouterPython(viewBody, openrouterBase, openrouterPath)
                : kind === "images"
                  ? toImagesPython(viewBody, imagesBase, imagesPath)
                  : toPython(viewBody, kind)
          : JSON.stringify(viewBody, null, 2);

  return (
    <div>
      <div className="code-toolbar">
        <div className="tabs">
          {(
            [
              ["ts", "TypeScript"],
              ["py", "Python"],
              ["curl", "cURL"],
              ["json", "JSON"],
            ] as const
          ).map(([key, label]) => (
            <button key={key} type="button" className={`tab${lang === key ? " active" : ""}`} onClick={() => setLang(key)}>
              {label}
            </button>
          ))}
        </div>
        <CopyButton text={snippet} label="复制代码" />
      </div>
      <pre className="code">{snippet}</pre>
      <div className="hint" style={{ marginTop: 8 }}>
        {kind === "gemini" ? (
          <>
            Gemini <span className="mono">generateContent</span> 返回内联 base64（
            <span className="mono">candidates[].content.parts[].inlineData.data</span>）；兼容中转可能返回 URL，由服务端下载后落盘。
            鉴权用 <span className="mono">x-goog-api-key</span> 头；图片 base64 在示例里被压缩成{" "}
            <span className="mono">&lt;BASE64&gt;</span> 占位。
          </>
        ) : kind === "grok" ? (
          <>
            xAI Images API 是同步调用，直接返回 <span className="mono">data[].b64_json</span>（图片 URL 为 30 天临时地址）；
            结果由服务端解码后落盘。鉴权用 <span className="mono">Bearer $XAI_API_KEY</span>，图片 base64 在示例里被压缩成{" "}
            <span className="mono">&lt;BASE64&gt;</span> 占位。
          </>
        ) : kind === "openrouter" ? (
          <>
            OpenRouter Images API 是同步调用，返回 <span className="mono">data[].b64_json</span> 或 24 小时签名 URL；
            结果图片由服务端解码后落盘。鉴权用 <span className="mono">Bearer $OPENROUTER_API_KEY</span>，图片 base64 在示例里被压缩成{" "}
            <span className="mono">&lt;BASE64&gt;</span> 占位。
          </>
        ) : kind === "images" ? (
          <>
            RightCode 兼容接口是异步任务：提交后轮询 <span className="mono">GET /tasks/{"{task_id}"}</span>，结果为临时 URL（由服务端下载落盘）。
            data URL 在示例里被压缩成 <span className="mono">&lt;BASE64&gt;</span> 占位。
          </>
        ) : (
          <>
            图片的 base64 在示例里被压缩成 <span className="mono">&lt;BASE64&gt;</span> 占位，实际请求由服务端发出。
          </>
        )}
      </div>
    </div>
  );
}
