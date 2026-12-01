"use client";

import { useState } from "react";
import { toCurl, toPython, toTypeScript } from "@/lib/codegen";
import { CopyButton } from "./ErrorPanel";

type Lang = "curl" | "ts" | "py" | "json";

export default function CodeTabs({ body, kind }: { body: unknown; kind: "generate" | "analyze" }) {
  const [lang, setLang] = useState<Lang>(kind === "generate" ? "ts" : "curl");
  const snippet =
    lang === "curl"
      ? toCurl(body)
      : lang === "ts"
        ? toTypeScript(body, kind)
        : lang === "py"
          ? toPython(body, kind)
          : JSON.stringify(body, null, 2);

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
        图片的 base64 在示例里被压缩成 <span className="mono">&lt;BASE64&gt;</span> 占位，实际请求由服务端发出。
      </div>
    </div>
  );
}
