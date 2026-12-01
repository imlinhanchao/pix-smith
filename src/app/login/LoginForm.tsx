"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import BrandMark from "@/components/BrandMark";

export default function LoginForm() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data?.error?.message ?? "登录失败，请重试");
        return;
      }
      const next = new URLSearchParams(window.location.search).get("next");
      router.replace(next && next.startsWith("/") ? next : "/generate");
      router.refresh();
    } catch {
      setError("网络错误，请检查服务是否在运行");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div style={{ marginBottom: 18 }}><BrandMark size={42} /></div>
        <h1 className="login-title">Image Studio</h1>
        <p className="login-sub">Responses API 图像工作台 · 请先登录</p>

        {error ? <div className="login-error">{error}</div> : null}

        <form onSubmit={submit}>
          <div className="field">
            <label className="label" htmlFor="username">
              用户名
            </label>
            <input
              id="username"
              className="input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="AUTH_USERNAME"
              autoFocus
              required
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="password">
              密码
            </label>
            <input
              id="password"
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="AUTH_PASSWORD"
              required
            />
          </div>

          <div style={{ marginTop: 22 }}>
            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? "登录中…" : "登录"}
            </button>
          </div>
        </form>

        <div className="login-foot">账号密码写在项目 .env 里（AUTH_USERNAME / AUTH_PASSWORD）</div>
      </div>
    </div>
  );
}
