"use client";

/**
 * 极简、安全的 Markdown 渲染：只处理模型最常见的几种块（标题 / 列表 / 引用 / 代码 / 段落），
 * 行内只处理 **粗体**、*斜体*、`代码`、[链接](https://…)、~~删除线~~。
 *
 * 刻意不引入第三方依赖、不用 dangerouslySetInnerHTML：Gemini 返回的文本不可信，
 * 全部走 React 文本节点，URL 只放行 http(s)。
 */
import type { ReactNode } from "react";

export function Markdown({ text }: { text: string }) {
  return <div className="md">{renderBlocks(text)}</div>;
}

const INLINE_RE =
  /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`]+`|~~[^~]+~~|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;

function renderInline(text: string, keyPrefix = ""): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) nodes.push(text.slice(last, idx));
    const token = m[0];
    const key = `${keyPrefix}-i${i++}`;
    if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("~~")) {
      nodes.push(<del key={key}>{renderInline(token.slice(2, -2), key)}</del>);
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      nodes.push(
        link ? (
          <a key={key} href={link[2]} target="_blank" rel="noreferrer">
            {renderInline(link[1], key)}
          </a>
        ) : (
          token
        ),
      );
    } else {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key)}</em>);
    }
    last = idx + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function renderBlocks(source: string): ReactNode[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;

  const pushParagraph = (text: string) => {
    if (!text.trim()) return;
    out.push(<p key={`p${key++}`}>{renderInline(text.trim())}</p>);
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 代码块
    const fence = /^```(\w*)\s*$/.exec(trimmed);
    if (fence) {
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(
        <pre key={`code${key++}`}>
          <code>{buf.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // 标题
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], `h${key}`);
      if (level <= 2) out.push(<h2 key={`h${key++}`}>{content}</h2>);
      else if (level === 3) out.push(<h3 key={`h${key++}`}>{content}</h3>);
      else out.push(<h4 key={`h${key++}`}>{content}</h4>);
      i += 1;
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(<hr key={`hr${key++}`} />);
      i += 1;
      continue;
    }

    // 引用
    if (trimmed.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        buf.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(<blockquote key={`q${key++}`}>{renderInline(buf.join("\n"), `q${key}`)}</blockquote>);
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      out.push(
        <ul key={`ul${key++}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `li${key}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // 有序列表
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      out.push(
        <ol key={`ol${key++}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `oli${key}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // 段落：收集到空行或下一个块级标记
    const para: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^```/.test(cur) ||
        /^#{1,6}\s+/.test(cur) ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        cur.startsWith(">") ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur)
      ) {
        break;
      }
      para.push(cur);
      i += 1;
    }
    if (para.length > 0) pushParagraph(para.join("\n"));
    else i += 1;
  }

  return out;
}
