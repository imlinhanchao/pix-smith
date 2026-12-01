"use client";

import { useEffect } from "react";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // 保留在控制台，方便排查
    console.error("[studio] render error:", error);
  }, [error]);

  return (
    <div className="login-wrap">
      <div className="login-card" style={{ maxWidth: 440 }}>
        <div className="login-logo" style={{ background: "linear-gradient(140deg,#ff8a8a,#ff6b6b)" }}>
          !
        </div>
        <h1 className="login-title">页面出错了</h1>
        <p className="login-sub">这是一个未捕获的渲染错误，下面是错误信息。</p>
        <pre className="code" style={{ maxHeight: 180 }}>
          {error.message}
          {error.digest ? `\n\ndigest: ${error.digest}` : ""}
        </pre>
        <div className="row" style={{ marginTop: 18, gap: 10 }}>
          <button type="button" className="btn btn-primary" onClick={reset}>
            重试
          </button>
          <a className="btn" href="/generate">
            回到生成页
          </a>
        </div>
      </div>
    </div>
  );
}
