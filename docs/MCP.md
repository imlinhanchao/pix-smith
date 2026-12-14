# MCP 接入指南

本工作台内置一个 **MCP（Model Context Protocol）服务端**，走 **Streamable HTTP** 传输、JSON-RPC 2.0 协议。
其他 agent（Claude Code、Cursor、Codex CLI、自研 agent）拿一个令牌就能调用这里的生成、视觉分析、token 估算能力。

- 端点：`POST http://<host>:3100/api/mcp`
- 认证：`Authorization: Bearer mcp_xxxxxxxx`（也兼容 `x-api-key`）
- 令牌在页面 **/tokens（Agent 接入）** 创建，只显示一次，库里存 SHA-256 哈希；可随时吊销。
- **令牌可限定供应商**：创建时勾选允许的供应商（默认「全部供应商」）。令牌只能看到/使用被授权的供应商——`list_models` 返回的 `providers`、`order`、`defaultProviderId` 都按授权范围收窄，并带 `restricted` / `allowedProviderIds`；`generate_image` / `generate_sticker_pack` 传未授权 id 会返回 `provider_not_allowed`。授权可以随时在页面上「编辑授权」（`PATCH /api/tokens/:id`）。

## 1. 协议要点

| 能力 | 实现 |
| --- | --- |
| 版本 | `2025-06-18`、`2025-03-26`、`2024-11-05`（回显客户端请求的版本，未知则用 `2025-06-18`） |
| 传输 | Streamable HTTP：`POST` 单条或批量 JSON-RPC |
| 通知 | `notifications/initialized` 等返回 `202 No Content` |
| 会话 | 无状态；`initialize` 响应带 `Mcp-Session-Id` 头，客户端不回传也不影响 |
| 服务端推送 | 不支持；`GET /api/mcp` 返回 `405`（符合规范，客户端会退化为纯请求/响应） |
| 方法 | `initialize`、`ping`、`tools/list`、`tools/call`、`resources/list`（空）、`prompts/list`（空）、`logging/setLevel` |
| 错误 | 协议错误走 JSON-RPC `-326xx`；工具执行失败走 `result.isError=true`（因此 agent 能看到失败详情继续处理） |
| 跨域 | 带 CORS 头，浏览器里的 agent 也能调 |

认证失败的返回：

```json
{ "jsonrpc": "2.0", "id": null,
  "error": { "code": -32001, "message": "缺少令牌：…",
             "data": { "reason": "missing_token" } } }
```

HTTP 401，并带 `WWW-Authenticate: Bearer realm="pixsmith"`。`reason` 取值：`missing_token` / `invalid_token` / `revoked_token`。

## 2. 工具一览

> 服务端可配置多个生图供应商（存在 SQLite，`/providers` 页面管理，见 README「多供应商管理」），协议包括 **OpenAI（Responses）、RightCode 兼容、Gemini（Nano Banana）、Grok（xAI）、OpenRouter（聚合）**。`generate_image` 传 `provider` 指定供应商，不传则自动选配置顺序里第一个在线的。各协议的差异：
>
> | 协议 | 端点与形态 | `model` 语义 | 参考图 | 返回元数据 |
> | --- | --- | --- | --- | --- |
> | `responses` | `POST /responses`，SSE 过程图 | 主模型（`image_model` 是 `tools[].model`） | 最多 16 张，支持 `file_id` | `revisedPrompt`、`usage`、`requestId` |
> | `images` | `/images/generations` `|` `/images/edits` 异步任务 + 轮询 | 图像模型直接作 `model` | 不支持 `file_id` | `taskId`、`remoteUrl`，`usage: null` |
> | `gemini` | `generateContent`（Google 同步 inlineData / 中转 async + URL） | 传 `image_model`（如 `gemini-nano-banana-3`） | `inline_data`，最多 16 张，不支持 `file_id` | `gemini:{aspectRatio,imageSize}` |
> | `grok` | `POST /images/generations` `|` `/images/edits`，同步 `b64_json` | 传 `image_model`（如 `grok-imagine-image-2.0`） | 最多 5 张，不支持 `file_id` | `grok:{aspectRatio,resolution,quality,costUsd}` |
> | `openrouter` | `POST /images`，同步 `b64_json` / 24h 签名 URL | 传 `image_model`（slug，如 `bytedance-seed/seedream-4.5`） | `input_references`，最多 16 张，不支持 `file_id` | `openrouter:{model,aspectRatio,size,quality,costUsd}` |
>
> `generate_sticker_pack` 会自动选一个**支持透明背景**的供应商（`responses` 或 `gemini`）；动态 GIF 与 MemeSticker 技能仍需要 `responses`。视觉分析固定走 `responses`（`analyze_image` 可选 `provider`，不传则自动选授权范围内第一个在线的 OpenAI 供应商）。

### `generate_image` —— 生成 / 编辑图像

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `prompt` | string | 必填 | 画面描述；带参考图时描述要改什么 |
| `provider` | string | 自动选择 | 生图供应商 id（见 `list_models.providers`，该列表已按令牌授权收窄）；不传则选授权集合里第一个在线供应商；未授权 → `provider_not_allowed` |
| `aspect_ratio` | string | `1:1` | Gemini / Grok / OpenRouter：宽高比（Gemini 只支持 `1:1/2:3/3:2/3:4/4:3/4:5/5:4/9:16/16:9/21:9`；Grok/OpenRouter 枚举更宽，含 `auto`） |
| `image_size` | enum | `2K`（Gemini 分层任务默认 `1K`） | Gemini：`1K/2K/4K/8K`（8K 仅部分模型）；Grok：`1K/1.5K/2K`（4K/8K 按 2K）；OpenRouter：尺寸档 `1K/1.5K/2K/2.5K/3.5K/4K` |
| `task` | enum | `auto` | **Gemini 官方直连 + `gemini-nano-banana-3` 专用**：`auto` 标准出图/编辑；`svg_layering` 可编辑分层 SVG；`layer_decomposition` 把 1 张参考图拆成 3–6 个全画布对齐图层。其它供应商/中转该参数会被拒绝 |
| `thinking_level` | enum | `medium` | Gemini 思考档位 `minimal/medium/high`；图层分解建议 `high` |
| `layer_spec` | string | — | 图层分解用：前景描述一行一个，例如 `"红色咖啡杯\n盆栽蕨类"`；背景层由服务端自动补成第 1 层 |
| `model` | string | `gpt-6.2-astra` | Responses 供应商的主模型（其它协议忽略；可传图像模型名，会自动映射到 `image_model`） |
| `image_model` | string | `gpt-image-2.6-sunburst` | 真正画图的模型：Responses 下是 `tools[].model`，Images/Grok 下是 `model`，Gemini/OpenRouter 下是模型 id/slug |
| `size` | string | `1024x1024` | 预设或自定义 `宽x高`（需被 16 整除） |
| `quality` | enum | `high` | `auto/low/medium/high/xhigh/max`；Grok 只接受 `auto/low/medium`，OpenRouter 原样透传 |
| `background` | enum | `auto` | `auto/opaque/transparent` |
| `output_format` | enum | `png` | `png/webp/jpeg` |
| `moderation` | enum | `auto` | `auto/low` |
| `action` | enum | 有参考图时 `edit`，否则 `auto` | `auto/generate/edit` |
| `reference_images` | array | — | 最多 16 张（Grok 最多 5 张），每张 `{url}` / `{data_url}` / `{file_id}`；除 `responses` 外都不支持 `file_id` |

返回 `content`：第一块是文本元数据 JSON，其余是 `{type:"image"}` 图片本身（客户端可直接保存/展示）。

- 通用元数据：`runId`、`provider:{id,label,mode}`、`assetId`、`mimeType`、`usage`、`status`。
- `responses`：另有 `revisedPrompt`、`size`、`quality`、`requestId`；`images`（RightCode 兼容）：另有 `taskId`、`remoteUrl`，`usage` 为 null；Grok 另有 `grok:{aspectRatio,resolution,quality,costUsd}`；OpenRouter 另有 `openrouter:{model,aspectRatio,size,quality,costUsd}`。
- **Gemini 多结果**：`gemini:{aspectRatio,imageSize}` 之外还有 `task`、`layers`（图层分解的层数）、`assets[]`（按 z 序/内容序的 `{assetId,url,mime}`）、`parts[]`（保序的 `text`/`image` 块，交错图文靠它保留图文顺序）、`text`（所有文本块拼接）。**所有图片都会作为独立 image content 返回，不只第一张**；分层 SVG 会返回 `image/svg+xml` + 预览 PNG 两个 content，`get_asset` 可取回任意一个。

#### 高级能力示例（Gemini 官方直连）

```bash
# 分层 SVG：返回 image/svg+xml + 预览 PNG 两个 image content
curl -s -X POST http://127.0.0.1:3100/api/mcp -H "Authorization: Bearer $MCP_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"generate_image","arguments":{
    "provider":"<gemini 官方供应商 id>","prompt":"巴黎爵士音乐节海报，复古几何",
    "image_model":"gemini-nano-banana-3","task":"svg_layering","image_size":"1K","aspect_ratio":"3:4"}}}'

# 图层分解：1 张参考图 + 前景描述 → 返回背景 + 各前景层（第 1 张是背景）
curl -s -X POST http://127.0.0.1:3100/api/mcp -H "Authorization: Bearer $MCP_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"generate_image","arguments":{
    "provider":"<gemini 官方供应商 id>","prompt":"把这张图拆层",
    "reference_images":[{"data_url":"data:image/png;base64,..."}],
    "image_model":"gemini-nano-banana-3","task":"layer_decomposition",
    "layer_spec":"红色咖啡杯\n盆栽蕨类","image_size":"1K","thinking_level":"high"}}}'

# 交错图文不需要 task：普通提示词即可，文本在 meta.text / meta.parts，图片按顺序返回
```

> 限制：这三种能力只在 **Gemini 官方直连 + `gemini-nano-banana-3`** 上可用；relay（RightAPI 等）会返回 `isError=true` 并说明需要官方直连。PSD 导出目前只在 Web 端（浏览器 canvas 解码），MCP 没有对应工具；需要 PSD 时先 `generate_image` 出图层，再用 `get_asset` 逐层取回自行合成。

### `analyze_image` —— 视觉分析

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `images` | array | 必填 | 1–4 张，每张 `{url}` / `{data_url}` / `{file_id}` |
| `prompt` | string | 「请详细描述这张图片的内容。」 | 要问的问题 |
| `model` | string | `gpt-6.2-astra` | 支持视觉的主线模型 |
| `detail` | enum | `auto` | `auto/low/high/original` |

返回两块文本：第一块是 JSON（`runId`、`answer`、`usage`、`requestId`），第二块是纯回答。

### `generate_sticker_pack` —— 生成表情包

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `character` | string | 必填 | 角色描述，如「一只橘色小猫，圆脸、短腿」 |
| `expressions` | array | 必填 | 表情 id，1–12 个：`happy/laugh/angry/cry/speechless/shock/heart/like/sleep/eat/question/cheer/wave/love` |
| `style` | enum | `flat` | `flat/3d/line/pixel/watercolor/plush/sticker` |
| `mode` | enum | `static` | `static`=透明 PNG 贴纸；`animated`=透明 GIF 动图 |
| `frame_count` | integer | `4` | 仅 animated，2–16 帧（每帧 512×512、200ms） |
| `quality` | enum | `medium` | `low/medium/high` |
| `size` | string | `1024x1024` | 静态尺寸，总像素不能低于 655,360 |
| `provider` | string | 自动选择 | 指定供应商 id（仅限令牌已授权的供应商）；静态贴纸需要透明背景供应商（`responses`/`gemini`），`animated` 与 `skill` 只接受 `responses`；未授权 → `provider_not_allowed` |
| `reference_image` | object | — | `{url}`/`{data_url}` 角色设定图，给了就作为一致性锚点 |
| `skill` | `"meme-sticker"` | — | 走 MemeSticker 技能：2 张 3×2 贴纸表 → 自动切 12 张 512 透明 PNG；启用时忽略 `expressions` |

一致性策略：先出一张角色基准图（动画模式必出；静态模式第 1 张兼任），后续每张都把它作为 `input_image` 参考，只改表情/动作。
返回：一块 JSON 元数据（packId、items、assetId、usage）+ **每张贴纸各一块 image content**。
`skill: "meme-sticker"` 时返回 12 张 + 两张原始贴纸表的 assetId（可用 `get_asset` 取回）。没有任何支持透明背景的在线供应商时该工具返回错误（`Images`/`Grok`/`OpenRouter` 协议都不支持透明背景）。

### `estimate_vision_tokens` —— 离线预估视觉 token

参数 `model`、`width`、`height`、`detail`。返回文档规则的逐步结果（像素限制、块预算缩放、分片、系数、30,000 硬拒）。**不调用 API、不花钱**，适合 agent 在真正分析前先算成本。

### `list_models` —— 列出供应商与模型

返回 `{ providers[], order[], defaultProviderId, onlineResponsesProviderId, restricted, allowedProviderIds, mainline[], image[], fetchedAt }`。每个 provider：`{ id, label, mode, base, online, latencyMs, detail, models, mainlineModels, generationsPath, editsPath, asyncTasks, supports, geminiFlavor }`；`defaultProviderId` 即自动选择结果（授权范围内第一个在线供应商），`generate_image` 的 `provider` 参数取这里的 `id`。`restricted=true` 表示该令牌限定了供应商，`allowedProviderIds` 是允许的 id 列表（`null` = 全部）。供应商的 API Key 存在服务端 SQLite（`data/app.db`），**不会出现在任何 MCP 返回里**；增删改请用 Web 的 `/providers` 页面。

### `get_asset` —— 取回历史图片

参数 `asset_id`（`as_xxx`）。返回图片内容。也可以直接用 `GET /api/assets/<assetId>` 并带上同一个 Bearer 令牌。

### `list_runs` —— 查看调用历史

参数：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `kind` | enum | `generate` / `analyze` |
| `source` | enum | `web`（工作台页面 / 接口创建）或 `mcp`（通过令牌的 agent 调用） |
| `status` | enum | `ok` / `error` |
| `q` | string | 关键词，匹配提示词、模型 id 或错误码 |
| `limit` | int | 1–50，默认 10 |
| `offset` | int | 分页偏移，默认 0 |

返回 `{ total, limit, offset, filters, runs[] }`。`runs[]` 每条包含 `id`、`kind`、`status`、`source`、`model`、
`imageModel`、`prompt`、`createdAt`、`tokens`、`costUsd`、`errorCode`、`assetIds`；`assetIds` 可直接交给
`get_asset` 取图。**通过 MCP 生成/分析/表情包的记录同样会写进历史**（`source=mcp`），网页端 `/history`
可按来源过滤。

## 3. 客户端配置

### Claude Code

```bash
claude mcp add --transport http pixsmith http://127.0.0.1:3100/api/mcp \
  --header "Authorization: Bearer mcp_你的令牌"
```

### Cursor / 通用 `mcpServers`

```json
{
  "mcpServers": {
    "pixsmith": {
      "url": "http://127.0.0.1:3100/api/mcp",
      "headers": { "Authorization": "Bearer mcp_你的令牌" }
    }
  }
}
```

### Codex CLI

```toml
# ~/.codex/config.toml
[mcp_servers.pixsmith]
url = "http://127.0.0.1:3100/api/mcp"
bearer_token_env_var = "PIXSMITH_TOKEN"
```

```bash
export PIXSMITH_TOKEN="mcp_你的令牌"
```

### 其他 agent

任何支持 Streamable HTTP MCP 的客户端都能接：给它 URL + `Authorization` header 即可。
只支持 stdio 的客户端可以用 `mcp-remote` 之类的桥接：

```bash
npx mcp-remote http://127.0.0.1:3100/api/mcp --header "Authorization: Bearer mcp_你的令牌"
```

## 4. 手测（curl）

```bash
TOKEN=mcp_你的令牌
URL=http://127.0.0.1:3100/api/mcp

# 1) 握手
curl -s $URL -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'

# 2) 列工具
curl -s $URL -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 3) 估算 token（免费）
curl -s $URL -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"estimate_vision_tokens","arguments":{"model":"gpt-6-astra","width":2048,"height":2048,"detail":"high"}}}'

# 4) 看图
curl -s $URL -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"analyze_image","arguments":{"prompt":"一句话描述","images":[{"url":"https://api.nga.gov/iiif/a2e6da57-3cd1-4235-b20e-95dcaefed6c8/full/!800,800/0/default.jpg"}]}}}'

# 5) 表情包（3 张静态贴纸，会花钱）
curl -s $URL -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"generate_sticker_pack","arguments":{"character":"一只橘色小猫，圆脸、短腿","style":"flat","expressions":["happy","angry","heart"],"quality":"low"}}}'

# 6) 生成图（会花钱）
curl -s $URL -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"generate_image","arguments":{"prompt":"a minimal flat illustration of a green triangle","quality":"low","size":"1024x1024"}}}'
```

## 5. 安全与成本

- **令牌 = 花钱权限**：拿到令牌就能用这台机器上的 OpenAI key 生成图片。按 agent 分别建令牌，怀疑泄露立即在 `/tokens` 吊销。
- 库里只存 `SHA-256` 哈希和 12 位前缀，明文只在创建时返回一次。
- 每次调用都会记进 `/history`（含 `runId`、usage、错误码），方便对账。
- 单次生成最长可能 2 分钟，客户端超时别设太短（建议 ≥180s）。
- 审核拦截会以 `isError=true` + `code: moderation_blocked` 返回，agent 应改提示词重试而不是原样重发。

## 6. 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| 401 `missing_token` | 没带 `Authorization: Bearer …`，或客户端把 header 写在了错误层级 |
| 401 `revoked_token` | 令牌已吊销，去 `/tokens` 重新创建 |
| `GET /api/mcp` 405 | 正常。本服务不做服务端推送，JSON-RPC 一律走 POST |
| 生成返回 `isError: true` / `no_image_returned` | 模型这次没出图（多为安全策略），换提示词重试 |
| 图片存哪 | 每次生成都会落盘到 `data/images/`，并记一行 `runs`/`assets`；agent 端同时拿到图片字节 |
