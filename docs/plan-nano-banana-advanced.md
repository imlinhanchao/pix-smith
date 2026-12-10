# 计划：接入 Nano Banana 3 三项高级图像能力

实测日期 2026-12-10，真实付费 key（`gemini-nano-banana-3`，`generativelanguage.googleapis.com`，v1beta）。
原始响应与产物在 `.tmp/probe/`（`svg-resp.json`、`layers-resp.json`、`interleaved-resp.json`、`scene-resp.json` 及各 PNG/SVG）。

目标功能：**图层分解**、**可编辑分层 SVG**、**交错的文本 + 多图输出**。

## 1. 实测结论（已验证，非文档推断）

| 探针 | 请求要点 | 耗时 | 返回 | 图像 token | 文本/思考 token | 估算成本 |
|---|---|---|---|---|---|---|
| 基线出图 1K | 无 task | 10.4s | 1×JPEG 1024² | 1120 | 0 / 1090 | ~$0.042 |
| 图层分解 1K | 原图 + 3 层指令，thinking=HIGH，1:1 | 30.5s | 背景 JPEG + 2×RGBA PNG，均 1024²、画布对齐 | 3360（3×1120） | 286 / 3458 | ~$0.131 |
| 分层 SVG 1K | `imageConfig.task="SVG_LAYERING"`，3:4 | 50.6s | `image/svg+xml` 689KB + 预览 PNG 900×1200 | 1120 | 4372（SVG 标记）/ 4578 | ~$0.101 |
| 交错图文 1K | 无 task，3 步食谱 | 13.6s | **text→image→text→image→text→image** 6 个非 thought parts | 3360 | 109 / 813 | ~$0.108 |

总花费约 **$0.38**（按 NB3 Standard：输入 $1.5/M，文本+思考输出 $7.5/M，图像输出 $30/M）。

关键事实（都影响实现）：

1. **1K 档可用**：SVG 分层与图层分解都不要求 2K（文档写 2K 默认，实测 1K 正常）。2K 图像 token 1680/张，5–7 倍文本成本之外还要多等数分钟。
2. **响应里混入内部工具调用**：SVG 与图层分解的 parts 前部有 `MEDIA_PROCESSING` 的 `toolCall`/`toolResponse` 对，`thought:false`，无图片数据，但必须**丢弃**——不是结果图。
3. **`thoughtSignature` 巨大**：单条 405KB / 1.36MB / 1.4MB；整个响应 7.3MB（SVG）、12.7MB（图层）、3.5MB（交错图文）。现在 `stripInlineData` 只替换 `inlineData.data`，签名会原样进 SQLite，必须一起剥。
4. **图层 mime 不统一**：第 0 层（背景）默认 `image/jpeg`（不透明），1..N 层为 `image/png`（RGBA）。实测 layer-1/2 透明像素 86.6% / 92.8%，内容框分别 [71,305,762,811]、[499,645,990,876]，与背景同画布 1024² 对齐，叠加即可复原。
5. **SVG 不"自包含"**：返回的 `<svg>` 里 `@import url('https://fonts.googleapis.com/...')` 拉 League Spartan / Montserrat。离线或严格 CSP 下字体回退；编辑文字前需注意。SVG 内含 1 个 base64 JPEG 光栅层、2 个 `<text>`、7 个 `<g>`。
6. **思考图未观察到**：`includeThoughts=false` 时 `thoughtImageCount=0`。但文档示例代码一律 `if part.thought continue`，过滤仍要做（跨模型/跨版本安全）。
7. **交错图文完全由 parts 顺序表达**：文本 part 带 Markdown（`### Step 1: ...`）；图片 part 也带 `thoughtSignature`。
8. **计费结构**：SVG 那次 1120 图像 token + 4372 文本 token + 4578 思考 token；图层分解按层计费（3 层 3360）。现有 `pricing.ts` 只算图像输出，会漏掉"文本+思考"部分（SVG 实际贵约 3 倍）。

## 2. 由此确定的设计约束

- 只对 **Gemini 官方 flavor**（`geminiFlavor(provider) === "google"`）开放这三项：中转（RightAPI 一类）走 `async:true` + 任务轮询，结果只从 `parts[].text` 取 URL，基本不具备多图/mime/内部工具语义，本期不赌它支持，先禁用并在 UI 说明。
- 模型白名单：`gemini-nano-banana-3`（任务参数只在它上面实测通过）；`gemini-3-pro-image` 可用于交错图文；其余模型只显示"标准"。
- 默认 **1K**（快、便宜、够验证）；2K 作为可选项并提示"更慢更贵"。
- 请求/响应协议从"单图"升级为"有序图文块"，但保留旧字段兼容。

## 3. 目标协议

### 3.1 请求参数（`GenerateParams` 新增）

```ts
task?: "auto" | "svg_layering" | "layer_decomposition"; // 默认 auto
thinkingLevel?: "minimal" | "medium" | "high";           // 默认 medium；分解建议 high
layerSpec?: string;   // 分解用：用户描述"背景 / 咖啡杯 / 盆栽 / 报纸"，服务端拼成注册层提示词
```

`buildGeminiRequest`：

- `svg_layering` → `generationConfig.imageConfig.task = "SVG_LAYERING"`；
- `layer_decomposition` → 必须带 1 张参考图；`aspectRatio` 默认取输入图比例（前端已有 `width/height`）；prompt 用固定模板包住 `layerSpec`（"拆成 N 个全画布对齐图层，保持原始像素坐标…"），`thinkingLevel` 默认 `high`；
- 其余同现状。

### 3.2 响应 / SSE `done`

```jsonc
{
  "type": "done",
  "asset": { "id": "...", "url": "...", "mime": "image/jpeg" }, // 兼容旧字段（第一张）
  "assets": [{ "id": "...", "url": "...", "mime": "image/jpeg" }, ...], // 新增，按 z 序/内容序
  "parts": [                                    // 新增，保序（交错图文必需）
    { "kind": "text", "text": "..." },
    { "kind": "image", "assetId": "as_...", "mime": "image/png", "url": "/api/assets/..." }
  ],
  "text": "…",                                  // 新增：所有 text part 拼接（兼容旧 UI 可先只显示这个）
  "gemini": { "aspectRatio": "1:1", "imageSize": "1K", "task": "layer_decomposition", "layers": 3 }
}
```

### 3.3 存储（`runs.response_json`）

规范化后再入库，避免 10MB/条：

```jsonc
{
  "provider_mode": "gemini",
  "model": "gemini-nano-banana-3",
  "gemini": { "task": "...", "aspectRatio": "...", "imageSize": "..." },
  "parts": [ { "type": "text", "text": "..." },
             { "type": "image", "mimeType": "image/png", "assetId": "as_..." } ],
  "usageMetadata": { ... },
  "assets": [{ "id", "url", "mime" }]
}
```

剥离：`inlineData.data` → `assetId`；丢弃 `thoughtSignature`、`toolCall`、`toolResponse`；`thought:true` 的 part 整体丢弃。目标单条响应 < 100KB。

## 4. 改动清单（按文件）

| 文件 | 改动 |
|---|---|
| `src/lib/requests.ts` | `GenerateParams` 加 `task/thinkingLevel/layerSpec`；`buildGeminiRequest` 写 `imageConfig.task`、`thinkingConfig`；分解提示词模板 + 层级数校验（3–6）；导出 `GEMINI_TASKS`、模型白名单判断 |
| `src/lib/gemini-api.ts` | 核心：`extractParts()` 单次遍历产出 `{kind:"text"|"image", …}`（过滤 `thought`、跳过 `toolCall/toolResponse`）；保存时按序落盘并回填 `assetId`；`stripForStorage()` 剥签名/工具/内联数据；`GeminiOutcome` 加 `parts/text/layers/task`；按 task 调超时（SVG/分解 ≥300s） |
| `src/app/api/generate/route.ts` | `done` 事件加 `assets/parts/text`；Gemini 分支加 **15–20s 心跳**（`{type:"progress",status:"generating"}`），避免反代断流；`gemini` 元数据补 `task/layers` |
| `src/app/(studio)/generate/page.tsx` | `GenParams`/`GenResult` 扩展；Gemini 参数面板加"任务"选择（标准/分层 SVG/图层分解）+ 思考档 + 图层描述；结果区改"按 parts 渲染"（文本块 + 图片网格）；图层视图（按序叠放、canvas 合成预览、单层下载、整包 ZIP 走 `/api/assets/zip`）；历史回放多图 |
| `src/app/(studio)/history/RunDetail.tsx` | 多图已支持；补"按 `response.parts` 顺序显示"和层标签（第 1 层=背景） |
| `src/lib/db.ts` | `listAssets` 改 `ORDER BY created_at ASC, rowid ASC`（同毫秒写入时保证 z 序，零迁移） |
| `src/app/api/assets/[id]/route.ts` | SVG 响应加 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` + `X-Content-Type-Options: nosniff`（防同源脚本执行） |
| `src/lib/providers.ts` / `capabilities.ts` | `supports` 加 `svgLayering`、`layerDecomposition`、`interleavedText`：仅 google flavor + 模型白名单为 true；relay 为 false |
| `src/lib/mcp.ts` | `generate_image` 支持 `task/thinking_level/layer_spec`；返回**所有**图片 + 拼接文本（当前只回第一张） |
| `src/lib/pricing.ts` | 加"文本+思考输出"价格行（`$7.5/M`），SVG/分层成本不再少算 |
| `src/app/(studio)/generate/CodeTabs.tsx` / `codegen.ts` | Gemini TypeScript 片段改为遍历 parts（现在只取第一张 inlineData） |
| `docs/api-notes.md` §10、`README.md` | 记录三项能力、实测数据、flavor/模型限制 |
| `scripts/mock-rightapi.mjs`、`scripts/test-gemini.mjs` | mock 返回多 part（含 tool 对、超大签名、混合 mime、SVG）；断言 `done.parts/assets`、存储已剥离、历史顺序、SVG CSP 头、MCP 多图 |

## 5. 交付切分

**PR1 底座：有序图文块（含交错图文上线）**
- `extractParts` + 剥离签名/工具 + SSE `parts/assets/text` + 前端 parts 渲染 + MCP 多图 + `listAssets` tie-break + history 多图回放。
- 交错图文零请求改动，随 PR1 直接可用。
- 验收：mock 交错 3 图 3 文 → UI 顺序正确、ZIP 可下、历史可回放；`response_json` < 100KB；`npm run typecheck` + `test:gemini` 通过。

**PR2 分层 SVG（小）**
- `task` 参数 + 能力门控 + SVG 安全头 + 结果区"SVG/预览"配对 + 下载 `.svg`。
- 验收：1K 3:4 出 SVG+PNG；下载文件可被浏览器打开、`<text>` 可改；relay 下入口置灰并提示。

**PR3 图层分解（中）**
- 预设提示词模板 + 图层描述输入 + 层堆栈 UI（背景/前景标签、canvas 合成、单层下载、ZIP）+ 成本提示（N 层 × 图 token）+ 心跳。
- 验收：3 层 1K 出图，按序叠加与原因一致；4 层 2K 在 600s 内完成且不断流；历史层序正确。

## 6. 风险与降级

| 风险 | 处理 |
|---|---|
| relay 不支持 task/多图 | 按 flavor 置灰；错误码提示"需要 Gemini 官方直连" |
| 2K/6 层耗时数分钟 | 心跳 + 客户端不超时（600s）+ UI 进度文案 |
| 响应 7–13MB | 只允许 1K/2K；剥离签名后入库；`readJson` 内存峰值可接受（自托管） |
| SVG 同源执行脚本 | 资源路由加 CSP/nosniff + 前端只用 `<img>`，不 `<object>`/直开 |
| SVG 字体外链 | 文档标注；可选后续做字体内联/替换 |
| 成本误算 | pricing 加文本+思考行，跑前显示"预计 N 层/1 张图" |
| 模型/版本变化 | 三项能力都走白名单，未命中则隐藏入口 |

## 7. 决策（2026-12-10 已确认）

1. 默认档位：**1K**（分层 SVG / 图层分解）；标准出图仍 2K。
2. 图层分解入口：**独立页面 `/layers`**（生成页只保留「标准 / 分层 SVG」任务切换）。
3. 交错图文文本：**Markdown 渲染**（自写安全渲染器，不引第三方、不用 dangerouslySetInnerHTML）。
4. relay：**一律禁用**（`supports.svgLayering/layerDecomposition/interleavedText` 仅 google flavor 为 true）。

## 8. 实现状态（已落地）

| 改动 | 文件 |
| --- | --- |
| 任务参数 `task/thinkingLevel/layerSpec`、注册层提示词、`imageConfig.task`、按任务默认 1K、SVG/分解不传 background | `src/lib/requests.ts` |
| 有序 `parts` 解析（过滤 thought / toolCall / toolResponse）、多图落盘、响应规范化（剥 `thoughtSignature`）、`GeminiOutcome.parts/text/task/layers` | `src/lib/gemini-api.ts` |
| `done` 增加 `assets/parts/text/gemini.task/layers`；15s 心跳；能力门控三种错误码 | `src/app/api/generate/route.ts` |
| SVG 资产响应头：`CSP: default-src 'none'` + `nosniff` + `Content-Disposition` | `src/app/api/assets/[id]/route.ts` |
| 资产顺序 `ORDER BY created_at, rowid` | `src/lib/db.ts` |
| `supports` 三标志 + `supportsForProvider`（flavor 判定） | `src/lib/providers.ts` |
| 能力判定 `svgLayering/layerDecomposition/interleavedText` | `src/lib/capabilities.ts`、`src/components/provider-context.tsx` |
| 费用：Gemini 官方单价 +「文本+思考输出」行 | `src/lib/pricing.ts` |
| 生成页：任务/思考选择、parts 渲染、打包下载、历史多图回放、SVG 结果下载 | `src/app/(studio)/generate/page.tsx` |
| 图层分解页（上传/描述/合成预览/逐层下载/ZIP/送去编辑） | `src/app/(studio)/layers/page.tsx` |
| 侧边栏入口 | `src/components/Sidebar.tsx` |
| 安全 Markdown 渲染 + 有序图文块组件 | `src/components/Markdown.tsx`、`src/components/ResultParts.tsx` |
| 多图/多段结果、任务参数 | `src/lib/mcp.ts` |
| 等价代码片段遍历 parts | `src/lib/codegen.ts` |

测试：`scripts/mock-rightapi.mjs` 增加「官方直连」形状 mock（SVG / 3 层 / 交错图文 / 超大签名 / 内部工具对）；`scripts/test-gemini.mjs` 新增 5 段断言（分层 SVG、图层分解、交错图文、能力门控、签名剥离 + SVG CSP），`npm run test:gemini` 全绿；`npm run typecheck`、`npm run build` 通过。浏览器实测（mock 供应商）：生成页 SVG 任务出 SVG+预览并给「打包下载 2 张」、交错图文按 Markdown+图片顺序渲染、`/layers` 页面渲染与入口正常。

### 8.1 追加：PSD 导出（2026-12-10）

- 目标：图层分解结果导出可编辑 PSD（背景 1 层 + 前景 N 层）。
- 实测发现：**`imageConfig.imageOutputOptions` 是 Vertex 专属字段**，Gemini API（generativelanguage v1beta）返回
  `Unknown name "imageOutputOptions"`（HTTP 400）；因此无法让图层分解的背景层直接出 PNG，仍是 JPEG。
- 方案：PSD 在**浏览器端**生成。背景 JPEG 用 canvas 解码成 RGBA，再交给纯函数 PSD 编码器
  `src/lib/psd.ts`（8BPS v1、RGB 8-bit、图层 4 通道、PackBits RLE、unicode `luni` 图层名），
  不新增依赖、不占服务端内存；`/layers` 页面新增「导出 PSD」。
- 验证：`npm run test:psd` 用两张 8×8 图生成 PSD 再按规范独立解析（头字段 / 图层数 / 通道 ID / alpha / 合成像素）；
  PIL 能打开并读出正确合成像素与 2 个图层帧；浏览器 mock 端到端导出 3 层、文件头 `8BPS`。

未做（保持原计划）：2K/6 层的大图实测、SVG 在线编辑 UI。
