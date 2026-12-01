"use client";

import { useMemo, useState } from "react";
import { toCurl, toPython, toTypeScript } from "@/lib/codegen";
import { buildAnalyzeRequest } from "@/lib/requests";
import CopyButton from "./CopyButton";
import { CodeIcon } from "./icons";
import type { AnalyzeSubmitted } from "./types";

interface RequestPreviewProps {
  submitted: AnalyzeSubmitted;
}

type CodeKind = "curl" | "ts" | "py";

const CODE_TABS: Array<{ id: CodeKind; label: string }> = [
  { id: "curl", label: "cURL" },
  { id: "ts", label: "TypeScript" },
  { id: "py", label: "Python" },
];

/** 用共享的 buildAnalyzeRequest / codegen 生成等价请求代码（data URL 会被折叠） */
export default function RequestPreview({ submitted }: RequestPreviewProps) {
  const [kind, setKind] = useState<CodeKind>("curl");

  const code = useMemo(() => {
    const body = buildAnalyzeRequest(submitted);
    if (kind === "curl") return toCurl(body);
    if (kind === "ts") return toTypeScript(body, "analyze");
    return toPython(body, "analyze");
  }, [submitted, kind]);

  return (
    <section className="panel">
      <details>
        <summary className="panel-head" style={{ cursor: "pointer", listStyle: "none" }}>
          <span className="panel-title">
            <CodeIcon />
            等价请求代码
          </span>
          <span className="tiny muted">cURL / TypeScript / Python · 点击展开</span>
        </summary>
        <div className="panel-body" style={{ paddingTop: 14 }}>
          <div className="code-toolbar">
            <div className="tabs" role="group" aria-label="代码语言">
              {CODE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`tab${kind === tab.id ? " active" : ""}`}
                  onClick={() => setKind(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <CopyButton text={code} label="复制代码" />
          </div>
          <pre className="code">{code}</pre>
          <p className="hint" style={{ marginTop: 8 }}>
            基于本次提交生成的 /v1/responses 请求；data URL 已折叠为 &lt;BASE64&gt;。页面实际走服务端代理，密钥不会进浏览器。
          </p>
        </div>
      </details>
    </section>
  );
}
