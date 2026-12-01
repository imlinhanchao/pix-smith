"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "./icons";

interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  className?: string;
  disabled?: boolean;
}

/** 复制到剪贴板，带「已复制」反馈与 execCommand 回退 */
export default function CopyButton({
  text,
  label = "复制",
  copiedLabel = "已复制",
  className = "btn btn-sm",
  disabled = false,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  async function copy(): Promise<void> {
    if (disabled || !text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 非安全上下文 / 无剪贴板权限时的回退
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
      } catch {
        document.body.removeChild(area);
        return;
      }
      document.body.removeChild(area);
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  return (
    <button type="button" className={className} onClick={copy} disabled={disabled || !text}>
      {copied ? <CheckIcon /> : <CopyIcon />}
      {copied ? copiedLabel : label}
    </button>
  );
}
