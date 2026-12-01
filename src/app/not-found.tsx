import Link from "next/link";

export default function NotFound() {
  return (
    <div className="login-wrap">
      <div className="login-card" style={{ maxWidth: 420 }}>
        <div className="login-logo">404</div>
        <h1 className="login-title">页面不存在</h1>
        <p className="login-sub">这个地址没有对应的页面，可能是链接过期了。</p>
        <Link className="btn btn-primary" href="/generate" style={{ marginTop: 8 }}>
          回到生成页
        </Link>
      </div>
    </div>
  );
}
