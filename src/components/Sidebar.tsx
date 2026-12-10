"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import BrandMark from "./BrandMark";
import { useStudioProvider } from "./provider-context";
import { providerCapabilities, unavailableReason, type ProviderCapabilities } from "@/lib/capabilities";

const NAV = [
  {
    href: "/generate",
    label: "生成 / 编辑",
    capability: "generate" as keyof ProviderCapabilities,
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="8.5" cy="8.5" r="1.6" />
        <path d="M21 15.5 16.5 11 7 20.5" />
      </svg>
    ),
  },
  {
    href: "/layers",
    label: "图层分解",
    capability: "layerDecomposition" as keyof ProviderCapabilities,
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <path d="M12 3 3 8l9 5 9-5-9-5Z" />
        <path d="m3 12 9 5 9-5" />
        <path d="m3 16 9 5 9-5" />
      </svg>
    ),
  },
  {
    href: "/providers",
    label: "供应商",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="3" y="4" width="18" height="6.5" rx="2" />
        <rect x="3" y="13.5" width="18" height="6.5" rx="2" />
        <path d="M7 7.2h.01M7 16.8h.01M11 7.2h4M11 16.8h4" />
      </svg>
    ),
  },
  {
    href: "/stickers",
    label: "表情包",
    capability: "transparent" as keyof ProviderCapabilities,
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <path d="M8.5 9.5h.01M15.5 9.5h.01M8 14c1 1.3 2.4 2 4 2s3-.7 4-2" />
      </svg>
    ),
  },
  {
    href: "/analyze",
    label: "视觉分析",
    capability: "analyze" as keyof ProviderCapabilities,
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <circle cx="12" cy="12" r="3.2" />
        <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      </svg>
    ),
  },
  {
    href: "/calculator",
    label: "Token 估算",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="4" y="3" width="16" height="18" rx="2.5" />
        <path d="M8 7h8M8 12h2m4 0h2M8 16h2m4 0h2" />
      </svg>
    ),
  },
  {
    href: "/tokens",
    label: "Agent 接入",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <circle cx="8" cy="12" r="4.2" />
        <path d="M12.2 12H21M18 12v3.2M15.2 12v2.2" />
      </svg>
    ),
  },
  {
    href: "/history",
    label: "历史记录",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 5v4.5H8" />
        <path d="M12 7.5V12l3 2" />
      </svg>
    ),
  },
];

export default function Sidebar({ user }: { user: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const { selected, loading } = useStudioProvider();
  const caps = providerCapabilities(selected);

  async function logout() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="sidebar">
      <div className="brand">
        <BrandMark />
        <div>
          <div className="brand-name">PixSmith</div>
          <div className="brand-sub">AI 图像工作台</div>
        </div>
      </div>

      <nav className="nav">
        <div className="nav-label">工作台</div>
        {NAV.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          const capability = (item as { capability?: keyof ProviderCapabilities }).capability;
          const noProviderReady = !loading && !selected;
          const blocked = capability ? noProviderReady || (selected ? !caps[capability] : false) : false;
          const reason = blocked
            ? capability && selected
              ? unavailableReason(capability, selected)
              : "没有可用的生图供应商，请先到「供应商」页面添加"
            : undefined;
          if (blocked) {
            return (
              <span
                key={item.href}
                className="nav-item"
                aria-disabled="true"
                title={reason}
                style={{ opacity: 0.38, cursor: "not-allowed", filter: "grayscale(1)" }}
              >
                <span className="nav-icon">{item.icon}</span>
                <span>{item.label}</span>
              </span>
            );
          }
          return (
            <Link key={item.href} href={item.href} className={`nav-item${active ? " active" : ""}`}>
              <span className="nav-icon">{item.icon}</span>
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <div className="user-chip">
          <span className="avatar">{user.slice(0, 2)}</span>
          <span className="user-name" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
            {user}
          </span>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={logout} disabled={busy}>
          {busy ? "退出中…" : "退出登录"}
        </button>
      </div>
    </aside>
  );
}
