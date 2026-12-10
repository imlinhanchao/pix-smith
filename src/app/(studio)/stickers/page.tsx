"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { providerCapabilities, unavailableReason } from "@/lib/capabilities";
import { useStudioProvider } from "@/components/provider-context";
import {
  DEFAULT_EXPRESSIONS,
  MEME_KEY_COLORS,
  MEME_STICKER_REACTIONS,
  STICKER_EXPRESSIONS,
  STICKER_SIZES,
  STICKER_STYLES,
  parseBatchExpressions,
  parseBatchStyles,
} from "@/lib/sticker-presets";
import { providerModeLabel } from "@/lib/provider-labels";

interface PackItem {
  index: number;
  expressionId: string;
  expressionLabel: string;
  assetId: string;
  url: string;
  mime: string;
}

interface PackState {
  packId: string;
  total: number;
  mode: "static" | "animated";
  styleLabel: string;
  baselineUrl: string | null;
  items: PackItem[];
  errors: Array<{ index: number; label: string; message: string }>;
  usageTokens: number;
  sheets: { a?: string; b?: string };
}

/** 供应商模型为空时的兜底列表 */
const FALLBACK_MAINLINE_MODELS = ["gpt-6.2-astra"];
const FALLBACK_IMAGE_MODELS = ["gpt-image-2.6-sunburst", "gpt-image-2.5-sunburst", "gpt-image-2"];
const FALLBACK_GEMINI_MODELS = ["gemini-nano-banana-3", "gemini-nano-banana-2.1", "nano-banana-pro-preview"];

const CHARACTER_EXAMPLES = [
  "一只橘色的小猫，圆脸、短腿、尾巴蓬松",
  "一只柴犬，戴红色围巾，表情丰富",
  "一只圆滚滚的企鹅，背着小书包",
];

const DEFAULT_SKILL_REACTIONS_TEXT = MEME_STICKER_REACTIONS.map((r) => `${r.label}|${r.hint}`).join("\n");

const customKey = (label: string, prompt: string) => `c:${label}:${prompt}`;

const CHECKER =
  "repeating-conic-gradient(#1b2432 0% 25%, #0d1118 0% 50%) 50% / 20px 20px";

export default function StickersPage() {
  const [character, setCharacter] = useState("");
  const [styleId, setStyleId] = useState(STICKER_STYLES[0].id);
  const [selected, setSelected] = useState<string[]>(DEFAULT_EXPRESSIONS);
  const [mode, setMode] = useState<"static" | "animated">("static");
  const [frameCount, setFrameCount] = useState(4);
  const [size, setSize] = useState("1024x1024");
  const [quality, setQuality] = useState<"low" | "medium" | "high">("medium");
  const [refImage, setRefImage] = useState<{ dataUrl: string; name: string } | null>(null);
  const [model, setModel] = useState("gpt-6.2-astra");
  const [imageModel, setImageModel] = useState("gpt-image-2.6-sunburst");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [skillMode, setSkillMode] = useState(false);
  const [customExpressions, setCustomExpressions] = useState<Array<{ label: string; prompt: string }>>([]);
  const [customStyles, setCustomStyles] = useState<string[]>([]);
  const [customStyle, setCustomStyle] = useState("");
  const [exprBatch, setExprBatch] = useState("");
  const [styleBatch, setStyleBatch] = useState("");
  const [skillReactionsText, setSkillReactionsText] = useState(DEFAULT_SKILL_REACTIONS_TEXT);
  const [theme, setTheme] = useState("");
  const [keyColor, setKeyColor] = useState("magenta");
  const [language, setLanguage] = useState<"zh" | "en">("zh");

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [pack, setPack] = useState<PackState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 供应商来自全局 header；透明背景 / GIF / 技能能力按供应商能力判定
  const {
    selected: provider,
    loading: providerLoading,
    error: providerError,
  } = useStudioProvider();
  const caps = providerCapabilities(provider);
  const blocked = !providerLoading && (!provider || !caps.transparent);
  const modeBlocked =
    !providerLoading && Boolean(provider) && (skillMode || mode === "animated") && !caps.animatedStickers;

  // 模型下拉选项：优先供应商自己的列表，空则按供应商模式兜底
  const mainlineModels = provider?.mainlineModels?.length ? provider.mainlineModels : FALLBACK_MAINLINE_MODELS;
  const imageModels = provider?.models?.length
    ? provider.models
    : provider?.mode === "gemini"
      ? FALLBACK_GEMINI_MODELS
      : FALLBACK_IMAGE_MODELS;

  useEffect(() => {
    if (!provider) return;
    setModel((current) => (mainlineModels.includes(current) ? current : mainlineModels[0]));
    setImageModel((current) => (imageModels.includes(current) ? current : imageModels[0]));
  }, [provider, mainlineModels, imageModels]);

  useEffect(() => {
    try {
      const ce = localStorage.getItem("studio.customExpressions");
      if (ce) setCustomExpressions(JSON.parse(ce) as Array<{ label: string; prompt: string }>);
      const cs = localStorage.getItem("studio.customStyles");
      if (cs) setCustomStyles(JSON.parse(cs) as string[]);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("studio.customExpressions", JSON.stringify(customExpressions));
    } catch {
      /* ignore */
    }
  }, [customExpressions]);

  useEffect(() => {
    try {
      localStorage.setItem("studio.customStyles", JSON.stringify(customStyles));
    } catch {
      /* ignore */
    }
  }, [customStyles]);

  const selectedCustomExpressions = useMemo(
    () => customExpressions.filter((e) => selected.includes(customKey(e.label, e.prompt))),
    [customExpressions, selected],
  );

  const orderedSelection = useMemo(() => {
    const presets = STICKER_EXPRESSIONS.filter((e) => selected.includes(e.id)).map((e) => e.id);
    return [...presets, ...selectedCustomExpressions.map((e) => customKey(e.label, e.prompt))];
  }, [selected, selectedCustomExpressions]);

  const parsedSkillReactions = useMemo(() => parseBatchExpressions(skillReactionsText, 12), [skillReactionsText]);

  function addCustomExpressions() {
    const parsed = parseBatchExpressions(exprBatch, 12);
    if (parsed.length === 0) return;
    setCustomExpressions((prev) => {
      const merged = [...prev];
      for (const item of parsed) {
        if (!merged.some((e) => e.label === item.label && e.prompt === item.prompt)) merged.push(item);
      }
      return merged.slice(0, 40);
    });
    setSelected((prev) => {
      const next = [...prev];
      for (const item of parsed) {
        const key = customKey(item.label, item.prompt);
        if (!next.includes(key) && next.length < 12) next.push(key);
      }
      return next;
    });
    setExprBatch("");
  }

  function addCustomStyles() {
    const parsed = parseBatchStyles(styleBatch, 20);
    if (parsed.length === 0) return;
    setCustomStyles((prev) => [...new Set([...prev, ...parsed])].slice(0, 40));
    if (parsed[0]) setCustomStyle(parsed[0]);
    setStyleBatch("");
  }

  function removeCustomStyle(style: string) {
    setCustomStyles((prev) => prev.filter((x) => x !== style));
    if (customStyle === style) setCustomStyle("");
  }

  function removeCustomExpression(label: string, prompt: string) {
    setCustomExpressions((prev) => prev.filter((e) => !(e.label === label && e.prompt === prompt)));
    setSelected((prev) => prev.filter((k) => k !== customKey(label, prompt)));
  }

  function toggleExpression(id: string) {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 12) return prev;
      return [...prev, id];
    });
  }

  async function pickReference(file: File) {
    if (!file.type.startsWith("image/")) {
      setError("参考图需要是图片文件");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error("读取失败"));
      reader.readAsDataURL(file);
    });
    setRefImage({ dataUrl, name: file.name });
  }

  async function start() {
    if (running || blocked || modeBlocked) return;
    setError(null);
    if (!character.trim()) {
      setError("先描述一下角色：它是什么、长什么样");
      return;
    }
    if (!skillMode && orderedSelection.length === 0) {
      setError("至少选一个表情");
      return;
    }

    setRunning(true);
    setStatusText("正在提交…");
    setPack({
      packId: "",
      total: skillMode ? 12 : orderedSelection.length,
      mode,
      styleLabel: STICKER_STYLES.find((s) => s.id === styleId)?.label ?? "",
      baselineUrl: null,
      items: [],
      errors: [],
      usageTokens: 0,
      sheets: {},
    });

    try {
      const res = await fetch(skillMode ? "/api/stickers/skill" : "/api/stickers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          skillMode
            ? {
                character,
                theme,
                styleId,
                customStyle: customStyle || undefined,
                reactions: parsedSkillReactions.map((r) => ({ label: r.label, hint: r.prompt })),
                keyColor,
                language,
                quality: quality === "low" ? "low" : "high",
                size: "1536x1024",
                model,
                imageModel,
                provider: provider?.id,
                referenceDataUrl: refImage?.dataUrl ?? null,
              }
            : {
                character,
                styleId,
                expressions: orderedSelection,
                mode,
                frameCount,
                frameDurationMs: 200,
                quality,
                size,
                model,
                imageModel,
                provider: provider?.id,
                referenceDataUrl: refImage?.dataUrl ?? null,
              },
        ),
      });

      if (res.status === 401) {
        window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
        return;
      }
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(data.error?.message ?? `请求失败（HTTP ${res.status}）`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx !== -1) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          idx = buffer.indexOf("\n\n");
          if (chunk.startsWith(":")) continue; // keep-alive
          const dataLine = chunk
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("");
          if (!dataLine) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(dataLine) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = String(evt.type ?? "");
          if (type === "start") {
            setPack((p) =>
              p
                ? {
                    ...p,
                    packId: String(evt.packId ?? ""),
                    total: Number(evt.total ?? p.total),
                    styleLabel: String(evt.styleLabel ?? p.styleLabel),
                  }
                : p,
            );
            setStatusText(mode === "animated" ? "先生成角色基准图…" : "开始生成第一张…");
          } else if (type === "phase") {
            setStatusText(String(evt.label ?? "准备中…"));
          } else if (type === "baseline") {
            setPack((p) => (p ? { ...p, baselineUrl: String(evt.url ?? "") } : p));
            setStatusText("基准图完成，开始批量生成…");
          } else if (type === "sheet") {
            const which = String(evt.sheet ?? "");
            setPack((p) => (p ? { ...p, sheets: { ...p.sheets, [which]: String(evt.url ?? "") } } : p));
            setStatusText(`贴纸表 ${which.toUpperCase()} 完成`);
          } else if (type === "progress") {
            setStatusText(`正在生成 ${evt.index}/${evt.total}：${evt.expressionLabel}`);
          } else if (type === "item") {
            setPack((p) =>
              p
                ? {
                    ...p,
                    items: [
                      ...p.items,
                      {
                        index: Number(evt.index),
                        expressionId: String(evt.expressionId ?? evt.label ?? ""),
                        expressionLabel: String(evt.expressionLabel ?? evt.label ?? ""),
                        assetId: String(evt.assetId),
                        url: String(evt.url),
                        mime: String(evt.mime),
                      },
                    ],
                  }
                : p,
            );
          } else if (type === "item_error") {
            setPack((p) =>
              p
                ? {
                    ...p,
                    errors: [
                      ...p.errors,
                      {
                        index: Number(evt.index),
                        label: String(evt.expressionLabel ?? evt.expressionId ?? ""),
                        message: String(evt.error ?? "生成失败"),
                      },
                    ],
                  }
                : p,
            );
          } else if (type === "done") {
            setPack((p) =>
              p ? { ...p, usageTokens: Number(evt.usageTokens ?? 0), packId: String(evt.packId ?? p.packId) } : p,
            );
            setStatusText("完成");
          } else if (type === "error") {
            setError(String(evt.message ?? "生成过程中出错"));
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成失败");
    } finally {
      setRunning(false);
    }
  }

  async function downloadOne(item: PackItem) {
    const res = await fetch(item.url);
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ext = item.mime === "image/gif" ? "gif" : item.mime === "image/webp" ? "webp" : "png";
    a.href = url;
    a.download = `${item.index}-${item.expressionLabel}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function downloadZip() {
    if (!pack || pack.items.length === 0) return;
    const res = await fetch("/api/stickers/zip", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        files: pack.items.map((item) => ({
          assetId: item.assetId,
          name: `${String(item.index).padStart(2, "0")}-${item.expressionLabel}`,
        })),
        filename: `表情包-${pack.styleLabel}-${pack.packId || "pack"}`,
      }),
    });
    if (!res.ok) {
      setError("打包下载失败");
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `表情包-${pack.styleLabel}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const total = skillMode ? 12 : orderedSelection.length;
  const calls = skillMode ? 2 : mode === "animated" ? total + 1 : total;
  const costHint = `预计 ${calls} 次生成调用`;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">STICKER STUDIO · 透明背景 / GIF</div>
          <h1 className="page-title">表情包工坊</h1>
          <p className="page-sub">
            一个角色 + 一组表情 → 风格一致的贴纸包。第一张做角色锚点，后面每张都拿它当参考图，保证同一只角色演进。
          </p>
        </div>
        <div className="row wrap">
          <span className="badge badge-info">透明背景</span>
          {mode === "animated" ? <span className="badge">GIF · {frameCount} 帧</span> : <span className="badge">PNG</span>}
          {providerLoading ? (
            <span className="badge">
              <span className="spinner" />
              正在检测供应商…
            </span>
          ) : providerError ? (
            <span className="badge badge-danger">{providerError}</span>
          ) : null}
          <Link className="badge" href="/tokens">
            也能被 agent 调用
          </Link>
        </div>
      </header>

      {blocked ? (
        <section className="panel" style={{ marginBottom: 18, borderColor: "rgba(245, 181, 103, 0.4)" }}>
          <div className="panel-head">
            <h2 className="panel-title">当前供应商不支持透明背景</h2>
            <span className="badge badge-warn">表情包工坊不可用</span>
          </div>
          <div className="panel-body">
            <div className="hint" style={{ lineHeight: 1.9 }}>
              {unavailableReason("transparent", provider)}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <Link className="btn btn-sm" href="/providers">
                管理供应商
              </Link>
            </div>
          </div>
        </section>
      ) : null}

      {!blocked && modeBlocked ? (
        <section className="panel" style={{ marginBottom: 18, borderColor: "rgba(245, 181, 103, 0.4)" }}>
          <div className="panel-head">
            <h2 className="panel-title">当前供应商不支持 GIF / 技能</h2>
            <span className="badge badge-warn">当前模式不可用</span>
          </div>
          <div className="panel-body">
            <div className="hint" style={{ lineHeight: 1.9 }}>
              {unavailableReason("animatedStickers", provider)}
            </div>
          </div>
        </section>
      ) : null}

      {!blocked && !modeBlocked && provider ? (
        <div className="hint" style={{ marginBottom: 18 }}>
          当前供应商：
          <span className="mono">
            {provider.label} · {providerModeLabel(provider.mode)}
          </span>
        </div>
      ) : null}

      <div
        style={
          blocked
            ? { opacity: 0.45, pointerEvents: "none", filter: "grayscale(0.7)" }
            : undefined
        }
      >
      <div className="split">
        {/* --------------------------------- 左：配置 --------------------------------- */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">角色</h2>
              <span className="badge">{character.length}/500</span>
            </div>
            <div className="panel-body">
              <textarea
                className="textarea"
                rows={3}
                maxLength={500}
                value={character}
                onChange={(e) => setCharacter(e.target.value)}
                placeholder="它是什么、长什么样：一只橘色小猫，圆脸、短腿、尾巴蓬松"
              />
              <div className="row wrap" style={{ marginTop: 10 }}>
                {CHARACTER_EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setCharacter(ex)}
                    style={{ maxWidth: 250, overflow: "hidden", textOverflow: "ellipsis" }}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">风格</h2>
              <span className="badge mono">{styleId}</span>
            </div>
            <div className="panel-body">
              <div className="row wrap" style={{ gap: 8 }}>
                {STICKER_STYLES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`btn btn-sm${styleId === s.id && !customStyle ? " btn-primary" : ""}`}
                    onClick={() => {
                      setStyleId(s.id);
                      setCustomStyle("");
                    }}
                  >
                    {s.label}
                  </button>
                ))}
                {customStyles.map((style) => (
                  <span key={style} className="row" style={{ gap: 0 }}>
                    <button
                      type="button"
                      className={`btn btn-sm${customStyle === style ? " btn-primary" : ""}`}
                      onClick={() => setCustomStyle(style)}
                      title={style}
                      style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis" }}
                    >
                      {style}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => removeCustomStyle(style)}
                      title="从自定义库移除"
                      style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: 6, paddingRight: 8 }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              <details style={{ marginTop: 12 }}>
                <summary className="label" style={{ cursor: "pointer" }}>
                  批量自定义风格（每行一个）
                </summary>
                <textarea
                  className="textarea mono"
                  rows={3}
                  value={styleBatch}
                  onChange={(e) => setStyleBatch(e.target.value)}
                  placeholder={"赛博朋克霓虹，高对比灯光\n水墨国风，留白\n粘土定格动画质感"}
                  style={{ marginTop: 8 }}
                />
                <div className="row" style={{ marginTop: 8 }}>
                  <button type="button" className="btn btn-sm" onClick={addCustomStyles}>
                    添加到风格库
                  </button>
                  <span className="hint">存本地，下次还在；点 × 可移除</span>
                </div>
              </details>
            </div>
          </section>

          {skillMode ? null : (
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                表情 <span className="badge">{selected.length}/12</span>
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelected(DEFAULT_EXPRESSIONS)}
              >
                恢复默认
              </button>
            </div>
            <div className="panel-body">
              <div className="row wrap" style={{ gap: 8 }}>
                {STICKER_EXPRESSIONS.map((e) => {
                  const on = selected.includes(e.id);
                  return (
                    <button
                      key={e.id}
                      type="button"
                      className={`btn btn-sm${on ? " btn-primary" : ""}`}
                      onClick={() => toggleExpression(e.id)}
                      title={e.prompt}
                    >
                      {e.label}
                    </button>
                  );
                })}
                {customExpressions.map((e) => {
                  const key = customKey(e.label, e.prompt);
                  const on = selected.includes(key);
                  return (
                    <span key={key} className="row" style={{ gap: 0 }}>
                      <button
                        type="button"
                        className={`btn btn-sm${on ? " btn-primary" : ""}`}
                        onClick={() => toggleExpression(key)}
                        title={e.prompt}
                        style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
                      >
                        {e.label}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => removeCustomExpression(e.label, e.prompt)}
                        title="从自定义库移除"
                        style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: 6, paddingRight: 8 }}
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>

              <details style={{ marginTop: 12 }}>
                <summary className="label" style={{ cursor: "pointer" }}>
                  批量自定义表情标签（每行一个，可写「标签|动作说明」）
                </summary>
                <textarea
                  className="textarea mono"
                  rows={4}
                  value={exprBatch}
                  onChange={(e) => setExprBatch(e.target.value)}
                  placeholder={"摸鱼|躺着划水\n退退退|伸手推开\n已读不回|面无表情举手机"}
                  style={{ marginTop: 8 }}
                />
                <div className="row" style={{ marginTop: 8 }}>
                  <button type="button" className="btn btn-sm" onClick={addCustomExpressions}>
                    添加到表情库并选中
                  </button>
                  <span className="hint">自定义标签会原样印在贴纸上</span>
                </div>
              </details>
              <div className="hint" style={{ marginTop: 10 }}>
                按上面顺序生成。一次最多 12 个（够微信/Telegram 一整套了）。
              </div>
            </div>
          </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">输出</h2>
              <span className="badge">{costHint}</span>
            </div>
            <div className="panel-body">
              <label className="checkbox" style={{ marginBottom: 14 }}>
                <input type="checkbox" checked={skillMode} onChange={(e) => setSkillMode(e.target.checked)} />
                <span>
                  使用 <span className="mono">MemeSticker</span> 技能（1 张图 → 2 张 3×2 贴纸表 → 自动切 12 张）
                </span>
              </label>
              {skillMode ? (
                <div className="hint" style={{ marginBottom: 14 }}>
                  开源技能实现：
                  <a href="https://github.com/shanliuling/meme-sticker" target="_blank" rel="noreferrer">
                    shanliuling/meme-sticker
                  </a>
                  （MIT）。本应用用 TypeScript 复刻了它的切图/去底/512 画布标准化，不需要 Python 运行时。
                </div>
              ) : null}

              {skillMode ? null : (
              <div className="tabs">
                <button
                  type="button"
                  className={`tab${mode === "static" ? " active" : ""}`}
                  onClick={() => setMode("static")}
                >
                  静态贴纸 PNG
                </button>
                <button
                  type="button"
                  className={`tab${mode === "animated" ? " active" : ""}`}
                  onClick={() => setMode("animated")}
                >
                  动态贴纸 GIF
                </button>
              </div>
              )}

              {skillMode ? (
                <>
                  <div className="field">
                    <label className="label" htmlFor="sticker-theme">
                      主题 / 语气 <span className="opt">可选</span>
                    </label>
                    <input
                      id="sticker-theme"
                      className="input"
                      value={theme}
                      maxLength={80}
                      placeholder="例如：工作群里用，语气轻松；或：阴阳怪气"
                      onChange={(e) => setTheme(e.target.value)}
                    />
                  </div>
                  <div className="field" style={{ marginTop: 14 }}>
                    <label className="label">贴纸表背景色（抠图用的 key 色）</label>
                    <div className="row wrap" style={{ gap: 8 }}>
                      {MEME_KEY_COLORS.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className={`btn btn-sm${keyColor === c.id ? " btn-primary" : ""}`}
                          onClick={() => setKeyColor(c.id)}
                        >
                          {c.label}
                          <span
                            style={{
                              display: "inline-block",
                              width: 10,
                              height: 10,
                              borderRadius: 3,
                              background: c.hex,
                              marginLeft: 6,
                            }}
                          />
                        </button>
                      ))}
                    </div>
                    <div className="hint" style={{ marginTop: 6 }}>
                      背景色要和角色反差大；橙/棕色角色建议洋红，绿色角色建议青色。
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 14 }}>
                    <label className="label">文案语言</label>
                    <div className="tabs">
                      <button type="button" className={`tab${language === "zh" ? " active" : ""}`} onClick={() => setLanguage("zh")}>
                        中文
                      </button>
                      <button type="button" className={`tab${language === "en" ? " active" : ""}`} onClick={() => setLanguage("en")}>
                        English
                      </button>
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 14 }}>
                    <label className="label">
                      12 个表情标签 <span className="opt">每行「标签|动作说明」，原样印在贴纸上</span>
                    </label>
                    <textarea
                      className="textarea mono"
                      rows={6}
                      value={skillReactionsText}
                      onChange={(e) => setSkillReactionsText(e.target.value)}
                      style={{ marginTop: 6 }}
                    />
                    <div className="row" style={{ marginTop: 8 }}>
                      <button type="button" className="btn btn-sm" onClick={() => setSkillReactionsText(DEFAULT_SKILL_REACTIONS_TEXT)}>
                        恢复默认
                      </button>
                      <span className="hint">{parsedSkillReactions.length}/12，不足会自动用默认补齐</span>
                    </div>
                  </div>
                  <div className="hint" style={{ marginTop: 10 }}>
                    共 2 次生成调用；技能先把 12 个反应排成 2 张 3×2 贴纸表，再切图去底。
                  </div>
                </>
              ) : mode === "static" ? (
                <div className="field" style={{ marginTop: 14 }}>
                  <label className="label" htmlFor="sticker-size">
                    尺寸
                  </label>
                  <select id="sticker-size" className="select" value={size} onChange={(e) => setSize(e.target.value)}>
                    {STICKER_SIZES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="field" style={{ marginTop: 14 }}>
                  <label className="label">
                    帧数 <span className="opt">512×512，每帧 200ms</span>
                  </label>
                  <div className="tabs">
                    {[4, 6, 8].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`tab${frameCount === n ? " active" : ""}`}
                        onClick={() => setFrameCount(n)}
                      >
                        {n} 帧
                      </button>
                    ))}
                  </div>
                  <div className="hint" style={{ marginTop: 8 }}>
                    动图会先花一次调用生成「角色基准图」，再逐张做动画，所以是 {total + 1} 次调用。
                    帧画布有 3840px 上限，所以动图固定 512 一帧。
                  </div>
                </div>
              )}

              <div className="field" style={{ marginTop: 14 }}>
                <label className="label" htmlFor="sticker-quality">
                  质量
                </label>
                <select
                  id="sticker-quality"
                  className="select"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as "low" | "medium" | "high")}
                >
                  <option value="low">low（草图 / 最便宜）</option>
                  <option value="medium">medium（推荐）</option>
                  <option value="high">high（成品）</option>
                </select>
              </div>

              <div className="field" style={{ marginTop: 14 }}>
                <label className="label">
                  角色参考图 <span className="opt">可选</span>
                </label>
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                    {refImage ? "换一张" : "上传设定图"}
                  </button>
                  {refImage ? (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRefImage(null)}>
                      移除
                    </button>
                  ) : null}
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void pickReference(f);
                    e.target.value = "";
                  }}
                />
                {refImage ? (
                  <div className="row" style={{ gap: 10, marginTop: 10 }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={refImage.dataUrl} alt="参考图" className="thumb" style={{ width: 64, height: 64, objectFit: "cover" }} />
                    <span className="hint">{refImage.name}：会作为第一张参考图，后续都跟着它走。</span>
                  </div>
                ) : (
                  <div className="hint" style={{ marginTop: 6 }}>
                    不上传的话，第一张生成的角色就是后续的参考基准。
                  </div>
                )}
              </div>

              <details style={{ marginTop: 14 }} open={showAdvanced} onToggle={(e) => setShowAdvanced((e.target as HTMLDetailsElement).open)}>
                <summary className="label" style={{ cursor: "pointer" }}>
                  高级：模型
                </summary>
                {provider?.mode === "responses" ? (
                  <div className="field" style={{ marginTop: 10 }}>
                    <label className="label" htmlFor="sticker-mainline">
                      主模型 <span className="opt">OpenAI 专用</span>
                    </label>
                    <select
                      id="sticker-mainline"
                      className="select mono"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      {mainlineModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      {mainlineModels.includes(model) ? null : <option value={model}>{model}</option>}
                    </select>
                  </div>
                ) : null}
                <div className="field" style={{ marginTop: 10 }}>
                  <label className="label" htmlFor="sticker-image-model">
                    图像模型
                  </label>
                  <select
                    id="sticker-image-model"
                    className="select mono"
                    value={imageModel}
                    onChange={(e) => setImageModel(e.target.value)}
                  >
                    {imageModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    {imageModels.includes(imageModel) ? null : <option value={imageModel}>{imageModel}</option>}
                  </select>
                  {provider?.mode === "gemini" ? (
                    <div className="hint">Gemini 图像模型（如 gemini-nano-banana-3）</div>
                  ) : null}
                </div>
              </details>
            </div>
          </section>

          {error ? (
            <div className="error-card" role="alert">
              <h3 className="error-title">出错了</h3>
              <p className="error-msg">{error}</p>
            </div>
          ) : null}

          {blocked || modeBlocked ? (
            <div className="hint">
              {blocked
                ? unavailableReason("transparent", provider)
                : unavailableReason("animatedStickers", provider)}
            </div>
          ) : null}

          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={() => void start()}
            disabled={running || blocked || modeBlocked}
            title={
              blocked
                ? unavailableReason("transparent", provider)
                : modeBlocked
                  ? unavailableReason("animatedStickers", provider)
                  : undefined
            }
          >
            {running ? (
              <>
                <span className="spinner" /> {statusText || "生成中…"}
              </>
            ) : blocked ? (
              <>没有可用的透明背景供应商</>
            ) : modeBlocked ? (
              <>当前模式需要 OpenAI 供应商</>
            ) : (
              <>{skillMode ? `用技能制作 ${total} 张贴纸` : `制作表情包（${total} 张）`}</>
            )}
          </button>
        </div>

        {/* --------------------------------- 右：结果 --------------------------------- */}
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                贴纸墙
                {pack ? <span className="badge">{pack.items.length}/{pack.total}</span> : <span className="badge">未开始</span>}
              </h2>
              <div className="row" style={{ gap: 8 }}>
                {pack && pack.items.length > 0 ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void downloadZip()}>
                    全部下载 ZIP
                  </button>
                ) : null}
                {pack ? (
                  <Link className="btn btn-sm" href="/history">
                    历史
                  </Link>
                ) : null}
              </div>
            </div>
            <div className="panel-body">
              {!pack ? (
                <div className="empty" style={{ padding: "56px 20px" }}>
                  <div className="empty-icon">
                    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M8.5 10h.01M15.5 10h.01M8.5 14.5c1 1.2 2.2 1.8 3.5 1.8s2.5-.6 3.5-1.8" />
                    </svg>
                  </div>
                  在左边描述角色、挑好表情，然后点“制作表情包”
                </div>
              ) : (
                <>
                  {skillMode && (pack.sheets.a || pack.sheets.b) ? (
                    <div className="row" style={{ gap: 12, marginBottom: 14 }}>
                      {(["a", "b"] as const).map((k) =>
                        pack.sheets[k] ? (
                          <div key={k}>
                            <div
                              style={{
                                width: 132,
                                height: 88,
                                overflow: "hidden",
                                borderRadius: 8,
                                border: "1px solid var(--border-strong)",
                                background: "#0b0e13",
                              }}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={pack.sheets[k]} alt={`贴纸表 ${k.toUpperCase()}`} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                            </div>
                            <div className="hint" style={{ marginTop: 4 }}>
                              贴纸表 {k.toUpperCase()}
                            </div>
                          </div>
                        ) : null,
                      )}
                    </div>
                  ) : null}

                  {pack.baselineUrl ? (
                    <div className="row" style={{ gap: 12, marginBottom: 14 }}>
                      <div
                        style={{
                          width: 72,
                          height: 72,
                          borderRadius: 10,
                          overflow: "hidden",
                          border: "1px solid var(--border-strong)",
                          background: CHECKER,
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={pack.baselineUrl} alt="角色基准图" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                      </div>
                      <div>
                        <div className="label">角色基准图</div>
                        <div className="hint">后续每张都参考它，保证是同一只角色</div>
                      </div>
                    </div>
                  ) : null}

                  {running ? (
                    <div className="row" style={{ gap: 10, marginBottom: 12 }}>
                      <span className="spinner" />
                      <span className="hint">{statusText}</span>
                    </div>
                  ) : null}

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                      gap: 12,
                    }}
                  >
                    {Array.from({ length: pack.total }).map((_, i) => {
                      const item = pack.items.find((x) => x.index === i + 1);
                      const failed = pack.errors.find((x) => x.index === i + 1);
                      const key = orderedSelection[i] ?? "";
                      const custom = customExpressions.find((e) => customKey(e.label, e.prompt) === key);
                      const label = skillMode
                        ? parsedSkillReactions[i]?.label ?? MEME_STICKER_REACTIONS[i]?.label ?? `#${i + 1}`
                        : custom?.label ?? STICKER_EXPRESSIONS.find((e) => e.id === key)?.label ?? `#${i + 1}`;
                      return (
                        <div key={i}>
                          <div
                            style={{
                              position: "relative",
                              aspectRatio: "1 / 1",
                              borderRadius: 10,
                              overflow: "hidden",
                              border: "1px solid var(--border-strong)",
                              background: CHECKER,
                              display: "grid",
                              placeItems: "center",
                            }}
                          >
                            {item ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={item.url} alt={item.expressionLabel} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                            ) : failed ? (
                              <div className="hint" style={{ padding: 10, textAlign: "center", color: "var(--danger)" }}>
                                生成失败
                              </div>
                            ) : (
                              <div className="hint">{running ? <span className="spinner" /> : "未生成"}</div>
                            )}
                          </div>
                          <div className="row" style={{ justifyContent: "space-between", marginTop: 6, gap: 6 }}>
                            <span className="small">{item?.expressionLabel ?? label}</span>
                            {item ? (
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void downloadOne(item)}>
                                下载
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {pack.errors.length > 0 ? (
                    <div className="error-card" style={{ marginTop: 14 }}>
                      <h3 className="error-title">{pack.errors.length} 张没生成出来</h3>
                      <ul className="hint" style={{ paddingLeft: 18, margin: 0 }}>
                        {pack.errors.map((e) => (
                          <li key={e.index}>
                            {e.label}：{e.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {pack.usageTokens > 0 ? (
                    <div className="hint" style={{ marginTop: 12 }}>
                      本次共消耗图像任务 token {pack.usageTokens.toLocaleString("en-US")}（每张都已存入历史，可在
                      <Link href="/history">历史记录</Link> 里回看或删掉）
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </section>

          <details className="panel">
            <summary>表情包是怎么保证一致的？</summary>
            <div className="panel-body" style={{ paddingTop: 0 }}>
              <ul className="hint" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                <li>第 1 张（或你上传的设定图）作为角色锚点，后续每张都以它作为 <span className="mono">input_image</span> 参考。</li>
                <li>每张只改表情/动作，提示词里固定「同一角色、同一画风、同一描边」，并强制 <span className="mono">background: transparent</span>。</li>
                <li>静态用 PNG（透明），动态用 GIF（<span className="mono">frame_count</span> 4/6/8、每帧 200ms、透明背景）。</li>
                <li>所有图都会落盘进 <span className="mono">data/images/</span>，并写进 SQLite 历史。</li>
              </ul>
            </div>
          </details>
        </div>
      </div>
      </div>
    </div>
  );
}
