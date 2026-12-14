# FOUNDATION —— 页面开发的接口约定与设计规范

> 任何页面开发前先读完本文。所有路径以项目根 `/home/hancel/project/open-ai-image` 为准。
>
> 本文最初是多 agent 并行开发时的任务书（所以 §1 里保留「Lead / A / B」这类分工标注）；**§3 接口契约已按现状持续更新**，新页面/新功能以本节为准。多供应商相关的协议细节见 [api-notes.md](api-notes.md) §9.5 与 §10–§12。

## 0. 运行方式

- 技术栈：Next.js 15 App Router + TypeScript + `node:sqlite`，单进程。
- 端口 3100，`npm run dev` 启动；**只有 Lead 会启动 dev server / 跑 build**。
- 你只运行 `npx tsc --noEmit` 做类型检查。不要 `next build`、不要起服务、不要 `npm install`。
- 环境变量在 `.env`（已被 gitignore，**以 `.env` 为主**，`PIXSMITH_ENV_OVERRIDE=1` 才让进程环境变量优先）：只有运行环境配置 —— `AUTH_USERNAME` / `AUTH_PASSWORD` / `AUTH_SECRET`、`SESSION_DAYS`、`DB_PATH` / `IMAGE_DIR`、`IMAGE_API_POLL_MS` / `IMAGE_API_TIMEOUT_MS`。**供应商配置不再放 `.env`**，也没有首次导入。
- 生图供应商与 API Key 只存 SQLite（`data/app.db` 的 `providers` 表），由 `/providers` 页面或 `/api/providers` 维护（空库启动后列表为空，需先添加）；页面通过右上角全局下拉选择供应商。
- 登录：`/login`，会话是 httpOnly cookie。所有 `(studio)` 组下的页面默认已受保护。

## 1. 目录与文件归属

```
src/app/(studio)/layout.tsx        Lead       侧边栏 + 右上角供应商切换外壳
src/app/(studio)/providers/        Lead       供应商管理页（SQLite CRUD / 排序 / 连通性测试）
src/app/(studio)/generate/         Lead       生成/编辑页（五种协议参数联动）
src/app/(studio)/analyze/          你(A)      视觉分析页 ← task A
src/app/(studio)/calculator/       你(B)      Token/费用估算页 ← task B
src/app/(studio)/history/          你(B)      历史记录页 ← task B
src/components/                    Lead       共享组件（provider-context / ProviderSwitcher / Sidebar）
src/lib/                           Lead       共享库（providers / capabilities / env / *-api 等，只读引用）
```

**不要修改** `src/lib/**`、`src/components/**`、`src/app/layout.tsx`、`src/app/(studio)/layout.tsx`、`globals.css`、`package.json`、`.env`。需要新样式时用内联 `style` 或页面内的 className 组合，不要改 globals.css。

## 2. 设计规范

- 深色开发者工具风格，全部中文文案（参数名、模型 id、JSON 保持英文）。
- 只用 `globals.css` 里已有的类，最重要的一套：

| 用途 | 类名 |
|---|---|
| 页面容器 | `page` / `page-head` / `eyebrow` / `page-title` / `page-sub` |
| 面板 | `panel` / `panel-head` / `panel-title` / `panel-body` / `panel-foot` |
| 两栏 | `split`（左 380px 右自适应）/ `split wide-left` / `stack` |
| 栅格 | `grid-2` / `grid-3` / `row` / `wrap` / `spacer` |
| 表单 | `field` / `label` / `hint` / `input` / `select` / `textarea` / `checkbox` |
| 按钮 | `btn` / `btn-primary` / `btn-ghost` / `btn-sm` / `btn-danger` / `btn-block` |
| 徽章 | `badge` + `badge-ok` / `badge-warn` / `badge-danger` / `badge-info` / `tag` |
| 代码 | `code` / `code-toolbar` / `mono` |
| 表格 | `table` / `clip` |
| 图片 | `image-stage` / `thumb` / `thumbs` / `thumb-wrap` / `thumb-remove` / `dropzone` |
| 统计 | `stats` / `stat` / `stat-label` / `stat-value` / `stat-sub` |
| 空状态 | `empty` / `empty-icon` |
| 错误 | `error-card` / `error-title` / `error-msg` / `kv` |
| 其他 | `muted` / `small` / `tiny` / `nowrap` / `divider` / `spinner` / `pulse-dot` / `tag` |

- 动效克制：只用 CSS 里已有的（`rise`、`spinner`、`pulse-dot`）。
- 图标不要引入图标库；用内联 SVG（stroke 风格，`strokeWidth 1.7`，16–20px），参考 `src/components/Sidebar.tsx`。

## 3. 服务端接口（已实现，直接用）

所有接口都需要登录 cookie。401 时前端应 `location.href = "/login?next=" + encodeURIComponent(location.pathname)`。

**多供应商约定**：`/api/generate`、`/api/analyze`、`/api/stickers`、`/api/stickers/skill` 都接受可选 `provider`（供应商 id）；不传则服务端按排序自动选第一个在线供应商。当前供应商不支持该能力时返回 400（`provider_mode_mismatch` / `provider_unsupported`），未知/禁用返回 `unknown_provider` / `provider_disabled`。前端统一从 `useStudioProvider()`（`@/components/provider-context`）读 `providers` / `selected` / `selectedId`，用 `providerCapabilities(selected)`（`@/lib/capabilities`）判断功能是否可用；不可用时置灰页面并在顶部说明原因。
错误响应统一为：

```json
{ "error": { "message": "供用户看的中文消息", "code": "moderation_blocked", "type": "image_generation_user_error", "requestId": "req_x", "moderation": { "stage": "input", "categories": ["violence"] } } }
```

### POST `/api/analyze` —— 视觉分析（A 用）

请求：

```json
{
  "model": "gpt-6.2-astra",
  "provider": "openai",
  "prompt": "这张图片里有什么？",
  "detail": "auto",
  "images": [
    { "kind": "url",  "url": "https://example.com/a.jpg", "width": 800, "height": 600 },
    { "kind": "data", "dataUrl": "data:image/png;base64,...", "name": "a.png", "width": 800, "height": 600 },
    { "kind": "file", "fileId": "file-abc123", "name": "b.png" }
  ]
}
```

- `detail`: `"auto" | "low" | "high" | "original"`。
- `provider` 可选，只接受 `responses` 协议的供应商（视觉分析走 Responses API）；不传用 `.env` 的默认 Responses 端点。
- `width`/`height` 可选，用于本地预估视觉 token；能拿到就传（`<img>` 的 `naturalWidth/Height`）。
- 一次 1–4 张图。
- 200 响应：

```json
{ "runId": "uuid", "text": "模型回答", "refusals": [], "usage": { "input_tokens": 1200, "output_tokens": 90 },
  "requestId": "req_x", "estTokens": 1229, "estimatedImages": 1, "model": "gpt-6.2-astra" }
```

### POST `/api/files` —— 上传到 Files API 换 `file_id`（A 用）

`multipart/form-data`，字段名 `file`。返回 `{ "id": "file-xxx", "filename": "...", "bytes": 12345, "status": "processed", "requestId": "..." }`。

### GET `/api/models` —— 模型目录 + 供应商（A、B 用）

```json
{
  "mainline": ["gpt-6.2-astra"], "image": ["gpt-image-2.6-sunburst"], "all": [], "source": "api", "fetchedAt": "ISO",
  "providers": [{ "id": "default", "label": "RightCode", "mode": "images", "base": "https://api.site/v1",
                  "online": true, "latencyMs": 948, "detail": null,
                  "models": ["gpt-image-2.6-sunburst"], "mainlineModels": [], "geminiFlavor": null,
                  "generationsPath": "/images/generations", "editsPath": "/images/edits", "asyncTasks": true,
                  "supports": { "partialImages": false, "transparentBackground": false, "fileIdRefs": false, "mask": false, "svg": false } }],
  "order": ["default", "openai"],
  "defaultProviderId": "default",
  "onlineResponsesProviderId": "openai",
  "onlineTransparentProviderId": "openai"
}
```

`mode` 取值 `responses | images | gemini | grok | openrouter`。`GET /api/models?force=1` 跳过 60 秒探测缓存。

### POST `/api/generate` —— 生成 / 编辑（SSE）

请求：`{ provider?, model?, prompt, images: [{kind:"data"|"url"|"file", ...}], params: { imageModel, action, size, quality, background, outputFormat, outputCompression, moderation, partialImages, aspectRatio?, imageSize?, resolution? }, stream: true }`。
响应是 SSE：`start`（`runId`）→ 过程图/进度（仅 Responses 与部分中转）→ `done`（`asset`、`usage`、`provider`、按协议附 `gemini` / `grok` / `openrouter` 字段）或 `error`。
`params` 里各协议只取自己用得到的字段：`responses` 用 `size/quality/background/partialImages`；`images` 用 `imageModel/size/quality/outputFormat`；`gemini` 用 `aspectRatio/imageSize/background`；`grok` 用 `aspectRatio/resolution/quality`；`openrouter` 用 `aspectRatio/imageSize(size 档)/quality/outputFormat/background`。

### POST `/api/stickers`、`/api/stickers/skill` —— 表情包（SSE）

请求同上（`character`、`styleId`、`expressions`、`mode` 等）+ 可选 `provider`。`/api/stickers` 需要支持透明背景的供应商（`responses` / `gemini`），`mode:"animated"` 与 `/api/stickers/skill` 只接受 `responses`。

### 供应商管理接口（`/providers` 页用）

`GET/POST /api/providers`、`PATCH/DELETE /api/providers/:id`、`POST /api/providers/:id/test`、`PUT /api/providers/order`；Key 只返回 `keyMasked`，更新时留空表示不覆盖。

### MCP 令牌接口（`/tokens` 页用）

`GET /api/tokens`（每项含 `providers: string[] | null`，`null` = 全部）、`POST /api/tokens`（body `{ name?, providers? }`，未知 id → 400 `unknown_provider`）、`PATCH /api/tokens/:id`（改 `providers` / `name`）、`DELETE /api/tokens/:id`（吊销）。令牌的供应商授权会传给 MCP：`list_models` 只返回授权内供应商（附 `restricted` / `allowedProviderIds`），`generate_image` / `generate_sticker_pack` 传未授权 id 返回 `provider_not_allowed`。

### GET `/api/runs` —— 历史列表（B 用）

查询参数：`kind=generate|analyze`、`source=web|mcp`（来源：网页 / MCP 令牌调用）、`status=ok|error`、
`q=关键词`（匹配提示词、模型、图像模型或错误码）、`limit`（≤100）、`offset`。
返回：

```json
{ "runs": [{ "id": "uuid", "kind": "generate", "status": "ok", "model": "gpt-6.2-astra", "imageModel": "gpt-image-2.6-sunburst",
             "source": "web",
             "prompt": "…", "createdAt": "ISO", "finishedAt": "ISO", "estTokens": 1229, "estCostUsd": 0.0123,
             "errorCode": null, "thumb": "as_xxx", "assetCount": 2 }],
  "total": 12, "limit": 30, "offset": 0,
  "filters": { "kind": null, "source": "mcp", "status": null, "q": null } }
```

`thumb` 是 asset id，可直接 `<img src={`/api/assets/${thumb}`} />`。

### GET `/api/runs/:id` —— 单条详情（B 用）

```json
{ "run": { "id": "...", "kind": "generate", "status": "ok", "source": "web", "model": "...", "imageModel": "...", "prompt": "...",
           "createdAt": "ISO", "finishedAt": "ISO", "estTokens": null, "estCostUsd": null,
           "errorCode": null, "errorType": null, "requestId": null },
  "request": { "...": "入库前的请求 JSON，图片被替换成 asset://<assetId>" },
  "response": { "...": "响应 JSON，图片同样被替换成 asset://<assetId>" },
  "usage": { "...": "usage 对象或 null" },
  "error": { "...": "错误对象或 null" },
  "assets": [{ "id": "as_x", "role": "input|output", "mime": "image/png", "bytes": 123, "url": "/api/assets/as_x" }] }
```

### DELETE `/api/runs/:id` —— 删除一条（B 用）

返回 `{ "ok": true, "id": "uuid" }`。

### GET `/api/assets/:id` —— 图片二进制（直接放 `<img src>`）

## 4. 可直接引用的前端库

```ts
// 视觉 token 数学（纯函数，客户端可用）
import { estimateVision, MODEL_RULES, ruleOptions, findRule } from "@/lib/vision-tokens";
// 估算结果：{ ok, tokens, rejected, effectiveDetail, supportedDetails, steps: [{label, value}], resized, message? }

// 费用
import { DEFAULT_IMAGE_PRICES, DEFAULT_VISION_PRICE_PER_M, imageGenCost, visionCost, usd, int } from "@/lib/pricing";

// 请求体构造 + 代码片段（分析页要展示"等价代码"时用）
import { buildAnalyzeRequest, buildGrokRequest, buildOpenRouterRequest } from "@/lib/requests";
import { toCurl, toTypeScript, toPython } from "@/lib/codegen";

// 供应商上下文与能力（页面判断功能是否可用）
import { useStudioProvider } from "@/components/provider-context";
import { providerCapabilities, unavailableReason } from "@/lib/capabilities";
```

`estimateVision(model, width, height, detail)` 的 `steps` 已经是给用户看的中文中间步骤（像素限制、缩放开销、分片/图像块、系数、硬上限），直接渲染成列表即可。

## 5. 验收标准

- `npx tsc --noEmit` 零错误；改到生成/供应商链路时跑对应 E2E（`npm run test:images|providers|providers-crud|gemini|grok|openrouter`，顺序跑，共用一个 mock 端口 4110）。
- 页面能在中文、深色风格下完整走通：空状态 → 操作 → 结果 → 错误提示。
- 新增/修改供应商协议时，必须同时覆盖：`/api/models` 探测、生成、MCP `generate_image`、`list_models`、能力 gating（置灰或 400）。
- 不新增任何依赖；不修改共享文件；不使用 `any` 兜底（实在需要时写明确类型）。
- 报告里说明：改了哪些文件、页面怎么用、遗留问题。
