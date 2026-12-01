# FOUNDATION —— 页面开发的接口约定与设计规范

> 任何页面开发前先读完本文。所有路径以项目根 `/home/hancel/project/open-ai-image` 为准。

## 0. 运行方式

- 技术栈：Next.js 15 App Router + TypeScript + `node:sqlite`，单进程。
- 端口 3100，`npm run dev` 启动；**只有 Lead 会启动 dev server / 跑 build**。
- 你只运行 `npx tsc --noEmit` 做类型检查。不要 `next build`、不要起服务、不要 `npm install`。
- 环境变量在 `.env`（已被 gitignore）：`OPENAI_API_KEY` / `AUTH_USERNAME=admin` / `AUTH_PASSWORD`。
- 登录：`/login`，会话是 httpOnly cookie。所有 `(studio)` 组下的页面默认已受保护。

## 1. 目录与文件归属

```
src/app/(studio)/layout.tsx        Lead       侧边栏外壳（已存在）
src/app/(studio)/generate/         Lead       生成/编辑页
src/app/(studio)/analyze/          你(A)      视觉分析页 ← task A
src/app/(studio)/calculator/       你(B)      Token/费用估算页 ← task B
src/app/(studio)/history/          你(B)      历史记录页 ← task B
src/components/                    Lead       共享组件（不要动）
src/lib/                           Lead       共享库（只读引用，不要修改）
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
错误响应统一为：

```json
{ "error": { "message": "供用户看的中文消息", "code": "moderation_blocked", "type": "image_generation_user_error", "requestId": "req_x", "moderation": { "stage": "input", "categories": ["violence"] } } }
```

### POST `/api/analyze` —— 视觉分析（A 用）

请求：

```json
{
  "model": "gpt-6.2-astra",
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
- `width`/`height` 可选，用于本地预估视觉 token；能拿到就传（`<img>` 的 `naturalWidth/Height`）。
- 一次 1–4 张图。
- 200 响应：

```json
{ "runId": "uuid", "text": "模型回答", "refusals": [], "usage": { "input_tokens": 1200, "output_tokens": 90 },
  "requestId": "req_x", "estTokens": 1229, "estimatedImages": 1, "model": "gpt-6.2-astra" }
```

### POST `/api/files` —— 上传到 Files API 换 `file_id`（A 用）

`multipart/form-data`，字段名 `file`。返回 `{ "id": "file-xxx", "filename": "...", "bytes": 12345, "status": "processed", "requestId": "..." }`。

### GET `/api/models` —— 模型目录（A、B 用）

```json
{ "mainline": ["gpt-6.2-astra", "..."], "image": ["gpt-image-2.6-sunburst", "..."], "all": [], "source": "api", "fetchedAt": "ISO" }
```

### GET `/api/runs` —— 历史列表（B 用）

查询参数：`kind=generate|analyze`、`q=关键词`、`limit`（≤100）、`offset`。
返回：

```json
{ "runs": [{ "id": "uuid", "kind": "generate", "status": "ok", "model": "gpt-6.2-astra", "imageModel": "gpt-image-2.6-sunburst",
             "prompt": "…", "createdAt": "ISO", "finishedAt": "ISO", "estTokens": 1229, "estCostUsd": 0.0123,
             "errorCode": null, "thumb": "as_xxx", "assetCount": 2 }],
  "total": 12, "limit": 30, "offset": 0 }
```

`thumb` 是 asset id，可直接 `<img src={`/api/assets/${thumb}`} />`。

### GET `/api/runs/:id` —— 单条详情（B 用）

```json
{ "run": { "id": "...", "kind": "generate", "status": "ok", "model": "...", "imageModel": "...", "prompt": "...",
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
import { buildAnalyzeRequest } from "@/lib/requests";
import { toCurl, toTypeScript, toPython } from "@/lib/codegen";
```

`estimateVision(model, width, height, detail)` 的 `steps` 已经是给用户看的中文中间步骤（像素限制、缩放开销、分片/图像块、系数、硬上限），直接渲染成列表即可。

## 5. 验收标准

- `npx tsc --noEmit` 零错误。
- 页面能在中文、深色风格下完整走通：空状态 → 操作 → 结果 → 错误提示。
- 不新增任何依赖；不修改共享文件；不使用 `any` 兜底（实在需要时写明确类型）。
- 报告里说明：改了哪些文件、页面怎么用、遗留问题。
