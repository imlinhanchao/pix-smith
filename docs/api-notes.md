# OpenAI image API notes (Responses API)

Fetched 2026-12-01 from `developers.openai.com` (`.md` variants). Facts quoted/paraphrased from the docs only; nothing below was tested against the live API.

Pages actually retrieved (all HTTP 200): [images-vision](https://developers.openai.com/api/docs/guides/images-vision.md), [image-generation](https://developers.openai.com/api/docs/guides/image-generation.md), [image-cost-calculator](https://developers.openai.com/api/docs/guides/image-cost-calculator.md), [responses/create](https://developers.openai.com/api/reference/resources/responses/methods/create.md) (561 KB — tool schema, `input_image`, usage, error fields), [files/create](https://developers.openai.com/api/reference/resources/files/methods/create.md), plus [llms.txt](https://developers.openai.com/llms.txt) / [api/llms.txt](https://developers.openai.com/api/llms.txt). No 404s.

## 1. Image generation via Responses

Source: https://developers.openai.com/api/reference/resources/responses/methods/create#responses-create-tools and https://developers.openai.com/api/docs/guides/image-generation

```json
POST /v1/responses
{
  "model": "gpt-6.2-astra",
  "input": "Generate an image of gray tabby cat hugging an otter with an orange scarf",
  "tools": [
    {
      "type": "image_generation",
      "model": "gpt-image-2.5-sunburst",
      "quality": "high",
      "size": "1024x1024",
      "background": "auto",
      "output_format": "png",
      "output_compression": 100,
      "moderation": "auto",
      "partial_images": 0,
      "action": "generate",
      "input_image_mask": { "file_id": "file-abc123" }
    }
  ]
}
```

Top-level `model` is a **mainline** model; the image model goes in `tools[].model`. Docs: "With the Responses API, select a supported mainline model at the top level and specify `gpt-image-2.5-sunburst` or `gpt-image-2.5-flare` in the image generation tool's `model` field."

Tool object (`ImageGeneration object { type, action, background, 13 more }`):

| Field | Values / notes |
|---|---|
| `type` | always `"image_generation"` |
| `action` | `"generate" \| "edit" \| "auto"`, default `auto` |
| `background` | `"transparent" \| "opaque" \| "auto"`, default `auto`; `transparent` requires `output_format` `png`/`webp` (preview on `gpt-image-2`, supported on 2.5/2.6) |
| `complexity` | `"low" \| "medium" \| "high"`; planning effort, overrides outer `reasoning.effort`; no separate fee |
| `frame_count` | integer, default 9, min 2, max 16; requires `output_format: "gif"` |
| `frame_duration_ms` | integer, default 200, 20–2000, rounded to 10 ms; requires `gif` |
| `input_fidelity` | `"high" \| "low" \| null`; `gpt-image-1.5` only, `gpt-image-1-mini` low only; "For `gpt-image-2`, omit this parameter" |
| `input_image_mask` | `{ "file_id"?: string, "image_url"?: string }` — `image_url` documented as "Base64-encoded mask image" |
| `model` | see §6; default `gpt-image-2.6-sunburst` |
| `moderation` | `"auto" \| "low"`, default `auto` |
| `output_compression` | integer 0–100, default 100 |
| `output_format` | `"png" \| "webp" \| "jpeg" \| "gif" \| "svg"`, default `png`; GIF disallows `partial_images>0`, mask, custom compression |
| `partial_images` | integer 0–3, default 0 |
| `quality` | `"low" \| "medium" \| "high" \| "xhigh" \| "max" \| "auto"`, default `auto`; `xhigh`/`max` on 2.5/2.6 Sunburst+Flare only |
| `size` | `"1024x1024" \| "1024x1536" \| "1536x1024" \| "auto"`, default `auto`; also arbitrary `"WIDTHxHEIGHT"` for gpt-image-2/2.5/2.6: both sides divisible by 16, ratio 1:3–3:1, >`2560x1440` experimental, max `3840x2160`; total pixels 655,360–8,294,400 |

Response — output item (`ImageGenerationCall object { id, result, status, 9 more }`):

```json
{
  "type": "image_generation_call",
  "id": "ig_123",
  "status": "completed",              // in_progress | completed | generating | failed
  "result": "<base64 image bytes>",   // string or null
  "revised_prompt": "A gray tabby cat hugging an otter ...",
  "action": "generate",               // generate | edit | auto
  "background": "auto",               // transparent | opaque | auto
  "output_format": "png",
  "quality": "high",
  "size": "1536x864",
  "error": null,                      // {code, message, param, type, moderation_details}
  "svg_usage": null                   // {input_tokens, model, output_tokens, reasoning_tokens, total_tokens}
}
```

Usage accounting: `response.usage.image_gen` = `{input_tokens, input_tokens_details:{image_tokens,text_tokens}, output_tokens, total_tokens, cached_tokens?, cached_tokens_details:{cached_image_tokens,cached_text_tokens}?, output_tokens_details:{image_tokens,text_tokens}?}`.

Streaming: `stream: true` + `tools[].partial_images` → events `response.image_generation_call.partial_image` carrying `partial_image_index` and `partial_image_b64`; final image from `response.completed` → `response.output[].result`. Fewer partials than requested may arrive.

## 2. Image editing via Responses

Source: https://developers.openai.com/api/docs/guides/image-generation#edit-images

- Inputs are ordinary `input_image` parts; reference images can be mixed `image_url` (data URL) and `file_id` in one content array.
- Regional edit uses `input_image_mask`; "If you provide multiple input images, the mask will be applied to the first image." Masking is "entirely prompt-based" — the model may not follow the exact mask shape.
- Mask requirements: mask and image "must be of the same format and size (less than 50MB in size)"; mask must contain an alpha channel.
- Mask by file id (`{"file_id": "file-..."}`) or by base64 string (`{"image_url": "<base64>"}`).
- Multi-turn: reuse prior `image_generation_call` in context or `previous_response_id`; `action` forces `generate`/`edit`, `auto` lets the model decide.
- Markup/annotation edits (`markup` field) are documented only for `POST /v1/images/edits` (Images API), not for the Responses tool.

## 3. Vision input

Source: https://developers.openai.com/api/docs/guides/images-vision#giving-a-model-images-as-input

```json
{"role": "user", "content": [
  {"type": "input_text", "text": "what's in this image?"},
  {"type": "input_image", "image_url": "https://example.com/cat.jpg", "detail": "auto"}
]}
```
```json
{"type": "input_image", "image_url": "data:image/jpeg;base64,<BASE64>", "detail": "auto"}
```
```json
{"type": "input_image", "file_id": "file-abc123", "detail": "auto"}
```

`ResponseInputImage`: `detail` (`low|high|auto|original`, default `auto`), `type` (`input_image`), `file_id?` (string|null), `image_url?` (uri — "A fully qualified URL or base64 encoded image in a data URL"), optional `prompt_cache_breakpoint`.

Detail support and resizing (vision models):

| Model family | detail | behavior |
|---|---|---|
| `gpt-6-astra` | low, high, original, auto | low ≤512×512; high ≤2,500 patches, 65,535 px max dim; original keeps size (cap 65,535); auto = original |
| `gpt-5.6-sol/terra/luna` | low, high, original, auto | high ≤2048×2048 **and** 2,500 patches; original cap 65,535 px |
| `gpt-5.5` | low, high, original, auto | high ≤2,500 patches, 2048 px; original ≤10,000 patches, 6000 px |
| `gpt-5.4`, `-mini`, `-nano` | low, high, original, auto | low = 2048 px + 6,144 patches (can exceed `high`); auto = high |
| `gpt-5.2`, `gpt-4.1-mini` | low, high, auto | 2048 px max, 6,144-patch budget; **no `original`** |
| `gpt-5.1`, `gpt-4.1`, `gpt-4o`, `gpt-4o-mini` | low, high, auto | tile-based rules |

Limits: PNG/JPEG/WEBP/non-animated GIF; ≤512 MB total payload per request; ≤1,500 images per request; ≤30,000 patches per image — images exceeding it are **rejected, not resized**. Filenames/metadata are not processed.

## 4. Files API upload (for `file_id`)

Source: https://developers.openai.com/api/reference/resources/files/methods/create

```http
POST https://api.openai.com/v1/files
Content-Type: multipart/form-data

file=@photo.jpg
purpose=vision
expires_after[anchor]=created_at
expires_after[seconds]=2592000
```
```json
{"id": "file-abc123", "object": "file", "bytes": 120000, "created_at": 1677610602,
 "expires_at": 1680202602, "filename": "photo.jpg", "purpose": "vision", "status": "processed"}
```
`purpose` ∈ `assistants|batch|fine-tune|vision|user_data|evals`; `expires_after.seconds` 3600–2592000. Limits: 512 MB per file, 2.5 TB per project, 1,000 uploads/min. Use the returned `id` as `input_image.file_id`.

## 5. Token / cost math documented

Sources: https://developers.openai.com/api/docs/guides/images-vision#calculating-costs , https://developers.openai.com/api/docs/guides/image-cost-calculator , https://developers.openai.com/api/docs/guides/image-generation#calculating-costs

Patch-based (`32×32` px patches, aspect-preserving, never enlarged):
1. `patch_count = ceil(width/32) × ceil(height/32)` after the detail level's pixel-dimension limit.
2. If a patch budget applies: `shrink = sqrt(32²·budget/(w·h))`, then `adjusted = shrink · min(floor(w·shrink/32)/(w·shrink/32), floor(h·shrink/32)/(h·shrink/32))`.
3. `resized_patch_count = ceil(rw/32) × ceil(rh/32)`; >30,000 → request rejected.
4. `image_input_tokens = ceil(patch_count × multiplier)`; multiplier applies to image tokens only, once.

Multipliers: `gpt-6-astra`, `gpt-5.6-*`, `gpt-5.5`, `gpt-5.4`, `gpt-5.2`, `gpt-5-mini` = 1.2; `gpt-4.1-mini` = 1.62; `gpt-5-nano` = 1.5; `gpt-4.1-nano`(2025-04-14) = 2.46; `o4-mini` = 1.72. Worked example (`gpt-6-astra`, high): 1024²→1024 patches→`ceil(1024·1.2)=1229` tokens; 2048²→4096 patches→shrunk to 1600²=2500→3000 tokens; 4096×512→2048→2458. Billing may differ by one token.

Tile-based (legacy models), `detail: high|auto`: fit 2048×2048 (no upscale) → if shortest side >768, scale to 768 and floor the other side → count 512 px squares → `tokens = base + squares × tile`. `detail: low` = base only. Base/tile: `gpt-5.1` 70/140, `gpt-5` 70/140, `gpt-4o`/`gpt-4.1` 85/170, `gpt-4o-mini` 2833/5667, `o1` 75/150.

Image generation money (GPT-Image-2.6 / 2.5, per million tokens): image output **$30**; 2.5 also image input $8, cached image input $2, text input $5, cached text input $1.25. Each streamed partial image adds **100 image output tokens**. Responses requests bill mainline-model tokens *plus* image tokens. Cached input pricing applies only to the Responses tool for gpt-image-2/2.5 (not `/v1/images/edits`) and is not visible in `usage`. SVG: billed for the reference image plus the authoring model's tokens. **No documented per-size/per-quality output-token table** — the docs expose an interactive calculator, so exact per-image cost cannot be computed from prose alone.

## 6. Model id strings (exact, as listed)

- Vision, in the sizing table: `gpt-6-astra`; `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`; `gpt-5.5`; `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`; `gpt-5.2`; `gpt-4.1-mini`; `gpt-5.1`, `gpt-4.1`, `gpt-4o`, `gpt-4o-mini`. Deprecated (excluded from calculator): `gpt-5-mini`, `gpt-5-nano`, `gpt-4.1-nano`, `o4-mini`, `o1`, `o1-pro`, `o3`, `gpt-5`, `gpt-image-1`.
- Vision, in code samples: `gpt-6.2-astra`.
- `tools[].model` (12 documented values): `gpt-image-1-mini`, `gpt-image-1.5`, `gpt-image-2`, `gpt-image-2-2026-04-21`, `gpt-image-2.5-sunburst`, `gpt-image-2.5-sunburst-2026-09-08`, `gpt-image-2.5-flare`, `gpt-image-2.5-flare-2026-09-08`, `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, `gpt-image-1`, `chatgpt-image-latest`. Default `gpt-image-2.6-sunburst`. `gpt-image-1` "was shut down on October 23, 2026".
- Mainline models usable with the tool: "`gpt-5` and newer models should support the image generation tool" (verify per model page). Mainline model naming in prose: Sunburst/Flare ship in GPT-Image-2.6 and GPT-Image-2.5.

## 7. Errors, safety, limits a UI should surface

Sources: https://developers.openai.com/api/docs/guides/image-generation#limitations , https://developers.openai.com/api/docs/guides/image-generation#handling-blocked-requests-and-other-errors , https://developers.openai.com/api/docs/guides/images-vision#limitations

- `error.type = "image_generation_user_error"` is user-correctable; docs: don't auto-retry without changing prompt/inputs. Use `error.code` as the stable discriminator.
- `error.code = "moderation_blocked"` may carry `error.moderation_details = {"moderation_stage": "input"|"output"|"unknown", "categories": ["harassment", "self-harm", "sexual", "violence", ...]}`. Docs advise a generic end-user message and to keep `categories` for logs/analytics.
- Always log the request ID; retry only transient rate-limit/5xx; never auto-retry quota.
- CAPTCHAs: "For safety reasons, our system blocks the submission of CAPTCHAs."
- GPT Image latency: "Complex prompts may take up to 2 minutes"; weak spots: precise text placement, character/brand consistency, layout-sensitive compositions.
- Vision weaknesses: medical images, non-Latin text, small text, rotated images, graphs, spatial reasoning, panoramic/fisheye, approximate counts, no metadata.
- `safety_identifier` (Images API; ≤128 chars, hashed, `user` deprecated) is recommended, not required.
- Possible gate: API Organization Verification before GPT Image models work.

## 8. Open questions / ambiguous

1. `gpt-6-astra` (size/price tables) vs `gpt-6.2-astra` (every code sample) — which id is actually callable is not stated.
2. SVG: the tool schema accepts `output_format: "svg"`, but the SVG section documents it on `POST /v1/images/generations` and says images-edit doesn't support SVG. Responses-tool SVG support is implied, never demonstrated.
3. `input_image_mask.image_url` is "Base64-encoded mask image" — raw base64 vs `data:` URL is unspecified, and the alpha-channel/same-size rule is stated under Images API edits.
4. No per-size/per-quality output-token table; only a React calculator. A cost estimator must either scrape pricing or hardcode token assumptions.
5. `purpose: "vision"` is documented for vision fine-tuning yet used for plain chat image inputs.
6. Whether `detail` affects `input_image` parts fed to the image_generation tool (vs edited image fidelity) is not stated.
7. Streaming partial-image events appear only in the guide, not in the responses reference event list; exact event payload names (`partial_image_b64`, `partial_image_index`) come from sample code only.
8. "30,000 patches" rejection vs per-model patch budgets: budgets resize silently, the 30k cap rejects — the interaction order is described but easy to implement wrongly.

## 9. Images 协议兼容模式（RightAPI / Right Code）

来源：<https://docs.rightapi.io/docs/rc_draw/openai.html>（OpenAI 生成）与 <https://docs.rightapi.io/docs/rc_draw/tasks.html>（任务查询），抓取于 2026-12-07。本项目通过 `IMAGE_API_MODE=images` 启用这条链路，实现见 `src/lib/images-api.ts`。

### 9.1 协议流程

1. `POST {base}/images/generations`（文生图）或 `POST {base}/images/edits`（图生图 / 多图融合），`Content-Type: application/json`，`Authorization: Bearer sk-xxx`。
2. 请求体固定 `async: true`，立即返回 `{ task_id, status: "processing", progress, message }`。
3. 轮询 `GET {base}/tasks/{task_id}`（建议 3–5 秒，整体上限 10 分钟）：处理中返回 `status: processing/queued/in_progress` 与 `progress`；失败返回 `status: failed/expired/canceled` + `error`。
4. 完成时**不再带 `status`**，返回 OpenAI `ImagesResponse` 形状：`{ created, data: [{ url }] }`。结果固定为图片 URL，不返回 base64，`response_format` 不生效。
5. 本项目会在服务端下载 `data[].url` 并落盘（`data/images/`），历史与页面使用本地 `/api/assets/:id`，同时把远端 URL 保留在响应 JSON 与 SSE `done.remoteUrl` 里。

### 9.2 请求参数（与 Responses 的差异）

| 参数 | 说明 |
|---|---|
| `model` | 直接写图像模型：`gpt-image-2`、`gpt-image-2.5-flare/sunburst`、`gpt-image-2.6-flare/sunburst` |
| `prompt` / `n` / `size` / `quality` | 同 OpenAI；`quality` 对 2.5/2.6 额外支持 `xhigh`、`max` |
| `output_format` | `png` / `jpeg` / `webp`；2.6 模型额外支持 `gif`（配 `frame_count`、`frame_duration_ms`） |
| `output_compression` | 0–100，仅 jpeg/webp |
| `images`（编辑） | JSON 下 `image` 与 `images` 等价：data URL 或公网 http(s) URL；**不支持** `file_id` |
| `background` | 默认 `auto`，**不支持 `transparent`**，本项目只在用户选 `opaque` 时传 |
| `mask` / `variations` | 当前不生效 / 不支持；`svg` 会返回 PNG |
| `async` | 必须 `true` |

### 9.3 尺寸规则

像素尺寸、非 1K/2K/4K 档位：宽高都 ≤ 3840、都是 16 的倍数、长边:短边 ≤ 3:1、总像素 655,360–8,294,400；常用 1024×1024、1536×1024、1024×1536、2048×2048、2048×1152、3840×2160、2160×3840。

### 9.4 本项目适配点

- **配置**：`IMAGE_API_MODE=images` + `IMAGE_API_BASE`（不填复用 `OPENAI_API_BASE`）+ `IMAGE_API_KEY`（不填复用 `OPENAI_API_KEY`）；`IMAGE_API_POLL_MS` / `IMAGE_API_TIMEOUT_MS` 控制轮询节奏与整体等待。
- **只影响生成/编辑**：视觉分析（`/analyze`）与文件上传仍是 Responses/Files 协议，走 `OPENAI_API_BASE`。
- **UI**：隐藏主模型、action、`partial_images`、`file_id`，过滤 `svg`、禁止 `transparent`，显示 task 进度；等价请求代码切到「提交 + 轮询」示例。
- **不支持**：透明背景与 mask 导致的表情包工坊（`/stickers`、MCP `generate_sticker_pack`）在此模式下会被明确拒绝。

### 9.5 多供应商（SQLite + 管理界面）

实现见 `src/lib/providers.ts`、`src/lib/capabilities.ts`、`src/lib/db.ts`（`providers` / `app_meta` 表）。供应商 = `{ id, label, mode, base, api_key, models, sort_order, enabled }`，`mode` 决定走哪条协议（下表）。五个模式的细节分别在 §9（images）、§10（gemini）、§11（grok）、§12（openrouter），`responses` 即 §1–§2。

| mode | 端点 | 结果形态 | 探测路径 |
| --- | --- | --- | --- |
| `responses` | `/responses` | SSE + base64 | `GET /models` |
| `images` | `/images/generations`、`/images/edits` + `/tasks/{id}` 轮询 | URL（服务端下载落盘） | `GET /models` |
| `gemini` | `generateContent`（Google 官方同步 / 中转 async + 任务） | 内联 base64 / URL | `GET /v1beta/models` |
| `grok` | `/images/generations`、`/images/edits`（JSON） | `b64_json` | `GET /models` |
| `openrouter` | `POST /images`（统一端点） | `b64_json` / 24h 签名 URL | `GET /images/models` |

- **存储**：供应商与 API Key 存 `data/app.db` 的 `providers` 表（明文，仅服务端读取；接口只返回 `keyMasked`，如 `sk-c…abcd`）。管理接口 `GET/POST /api/providers`、`PATCH/DELETE /api/providers/:id`、`POST /api/providers/:id/test`、`PUT /api/providers/order`；页面 `/providers`。
- **首次导入**：`providers` 表为空时，把 `.env` 里的供应商一次性导入（内置 `default` 由 `OPENAI_*` / `IMAGE_API_*` 决定，`IMAGE_PROVIDERS` 里的 id 追加；`GEMINI_API_KEY` / `XAI_API_KEY` / `OPENROUTER_API_KEY` 作为对应模式的 key 兜底），并在 `app_meta.providers_seeded` 记标记；之后不再读 `.env` 的供应商配置，改配置走页面/接口。
- **在线探测**：3.5s 超时、60s 缓存，路径按 mode 不同（上表）；2xx 在线并缓存模型 id；400/404/405 视为在线但无模型目录（用内置兜底列表）；401/403/网络错误视为离线。供应商 key/base 变更后缓存指纹自动失效。
- **选择规则**：显式 `provider` 只做存在性/启用/模式校验后直接使用（离线也尝试，返回真实上游错误；已禁用返回 `provider_disabled`）；未指定时按 `sort_order` 取第一个启用且在线供应商，全部离线返回 `no_online_provider` 并附每个供应商的离线原因。
- **能力矩阵**（`capabilities.ts`，Web 与 API 共用）：`generate` 全部支持；`analyze` 仅 `responses`；`transparent` 仅 `responses` / `gemini`（`supports.transparentBackground`）；`animatedStickers` 仅 `responses`。Web 侧不支持就置灰菜单与页面，API 侧对应参数会返回 `provider_mode_mismatch` / `provider_unsupported`。
- **API**：`GET /api/models` 返回 `providers`（含 `online`、`models`、`mainlineModels`、`supports`、`geminiFlavor`）、`order`、`defaultProviderId`、`onlineResponsesProviderId`、`onlineTransparentProviderId`；`POST /api/generate`、`POST /api/analyze`、`POST /api/stickers`、`POST /api/stickers/skill` 均支持可选 `provider`。SSE `done` 按协议带 `provider` 与协议特有字段（`gemini` / `grok` / `openrouter`），历史请求 JSON 里的 `_provider`、`_model` 用于回放。
- **Web**：右上角 header 的全局供应商下拉（`ProviderSwitcher` + `StudioProviderProvider`）对生成/分析/表情包页同时生效，选中项存 localStorage；各页模型与参数随协议联动。
- **MCP**：`generate_image` 支持 `provider`、`aspect_ratio`、`image_size`（按协议映射）、`quality`；`list_models` 返回供应商列表与自动选择结果（不回传 API Key）。
- **令牌授权（MCP 作用域）**：`api_tokens` 表新增 `provider_ids`（JSON 数组；`NULL` = 全部供应商）。`POST /api/tokens` / `PATCH /api/tokens/:id` 接受 `providers: string[] | null`（未知 id → 400 `unknown_provider`；`[]` = 不允许任何供应商）。MCP 路由把令牌的授权集合传给 `handleMcpMessage(raw, { providerIds })`，`describeProviders` / `selectProvider` / `selectTransparentProvider` 都接受 `allowedIds`：`list_models` 按授权过滤并返回 `restricted` / `allowedProviderIds`，`generate_image` / `generate_sticker_pack` 传未授权 id 返回 `provider_not_allowed`（校验顺序：不存在 `unknown_provider` → 禁用 `provider_disabled` → 未授权 `provider_not_allowed`）。`analyze_image` 与 `estimate_vision_tokens` 不受供应商授权影响。


## 10. Gemini 图像供应商（Nano Banana）

来源：Google AI Studio / Gemini API 文档（`generateContent`、rate limits、changelog）、RightAPI「Gemini 生成」文档（<https://docs.rightapi.io/docs/rc_draw/gemini.html>），以及 2026-12-09 用真实付费 key 的实测。

### 10.1 两种形态（本项目按 base host 自动识别）

| 形态 | base 示例 | 鉴权 | 流程 | 结果 |
| --- | --- | --- | --- | --- |
| Google 官方 | `https://generativelanguage.googleapis.com` | `x-goog-api-key` 头 | 同步 JSON | `candidates[].content.parts[].inlineData.data`（base64） |
| 兼容中转（RightAPI 等） | `https://api.site` | `Authorization: Bearer` | 请求体 `async: true` → `task_id` → 轮询 `GET {base}/v1/tasks/{id}` | 完成后 `candidates[].content.parts[].text` 是图片 URL |

识别规则：base host 含 `googleapis.com` → 官方；否则按中转处理。两者路径相同：
`POST {base}/v1beta/models/{model}:generateContent`（base 填主机，不要带 `/v1` 或 `/v1beta`）。

### 10.2 请求

```json
{
  "contents": [
    { "role": "user", "parts": [
      { "text": "一只戴太空头盔的橘猫" },
      { "inline_data": { "mime_type": "image/png", "data": "<纯 base64>" } }
    ]}
  ],
  "generationConfig": {
    "responseModalities": ["TEXT", "IMAGE"],
    "imageConfig": { "aspectRatio": "16:9", "imageSize": "2K", "background": "transparent" }
  }
}
```

- 参考图：每个 `inline_data` part 一张；URL 参考图本项目会先服务端下载再转 base64；不支持 `file_id`。
- `imageConfig.aspectRatio` 常用 1:1、3:2、2:3、3:4、4:3、4:5、5:4、9:16、16:9、21:9、1:4、4:1、1:8、8:1；`imageSize` 为 1K/2K/4K/8K（8K 仅部分新模型）。
- `imageConfig.background: "transparent"`：Banana 3 实测返回原生透明 PNG（RGBA，alpha=0 的像素存在）；不传时可能返回 JPEG。
- 中转形态额外带 `"async": true`。

### 10.3 实测（gemini-nano-banana-3，付费层）

| 场景 | 结果 |
| --- | --- |
| 文生图 1:1 1K | 200，约 8.4–8.8s，JPEG 1024²，usage：prompt 23 + 图像输出 1120 + 思考 453–859 |
| `background: transparent` | 200，PNG 1024² RGBA（约 70 万像素 alpha<10，真透明） |
| `inline_data` 参考图编辑 | 200，约 10.8s，JPEG 1024²；输入含图像 token 1120 + 文本 26 |
| 免费层调用 | 429 `generate_content_free_tier_requests, limit: 0`（官方 rate limits：Banana 3 的 Free 档位 Not supported；需开通结算的 Paid tier） |

费用按 token 计；1K 图约 1–2 美分（以 Google 账单为准）。usage 字段：`promptTokenCount`、`candidatesTokenCount`、`thoughtsTokenCount`、`promptTokensDetails[].modality`、`candidatesTokensDetails[].modality`。

### 10.4 高级能力（2026-12-10 真机实测，付费 key）

三者在 `generateContent` 上都能用，**只在官方直连（`geminiFlavor=google`）+ `gemini-nano-banana-3`** 上开放；兼容中转的 async+URL 形态不传 `imageConfig.task`、也没有多图语义，实现里统一置灰。

| 能力 | 请求 | 响应 | 计费（实测） |
| --- | --- | --- | --- |
| 分层 SVG | `imageConfig.task="SVG_LAYERING"`（v1beta），`aspectRatio` + `imageSize`，单轮、不支持 tools | 先出现 2 个 `MEDIA_PROCESSING` 的 `toolCall`/`toolResponse`（无图数据，丢弃），随后 1 个 `image/svg+xml` + 1 个 PNG 预览 | 1K/3:4 50.6s；1120 图像 token + 4372 文本（SVG 标记）+ 4578 思考 ≈ $0.10 |
| 图层分解 | 无专用参数，prompt 驱动：传输入图 + “拆成 N 个 full-canvas registered layers…”，`thinkingLevel` 建议 HIGH，`aspectRatio` 与输入一致，**不要传 background** | 多个非 thought `inlineData`，按 z 序：第 0 层 inpaint 背景（默认 JPEG，不透明），1..N 层透明 RGBA PNG，均与原图同画布 | 1K/3 层 30.5s；3×1120 图像 token + 思考 ≈ $0.13（按层计费） |
| 交错图文 | 无新参数，`responseModalities:["TEXT","IMAGE"]` 即可 | `parts` 里 text 与 image 交替（文本是 Markdown，图片带 `thoughtSignature`）；单次可返回多张图 | 1K/3 图 13.6s；3×1120 图像 + 109 文本 + 813 思考 ≈ $0.11 |

实现要点（`src/lib/gemini-api.ts`）：

- 解析时跳过 `part.thought === true`（思考中间图）与 `toolCall` / `toolResponse`（内部工具），文本若是纯 URL 视为中转图片；
- 响应规范成有序 `parts` + `assets` 后入库：**必须剥掉 `thoughtSignature`**（实测单条 0.4–1.4MB，一份 SVG 响应 7.3MB、图层响应 12.7MB）+ 内联 base64，否则历史表会被撑爆；
- `assets` 顺序即 z 序：`listAssets` 用 `ORDER BY created_at, rowid` 兜底（同毫秒写入）；
- 分层任务默认 1K（`DEFAULT_GEMINI_TASK_IMAGE_SIZE`），SSE 15s 心跳防反代断流；
- 能力门控在 `/api/generate`、MCP 与前端三处一致：非官方直连 → `provider_unsupported`，非 NB3 → `model_unsupported`，分解输入图数 ≠1 → `invalid_image_count`；
- **`imageConfig.imageOutputOptions` 是 Vertex 专属字段**：Gemini API（generativelanguage v1beta）实测返回 400 `Unknown name "imageOutputOptions"`，所以图层分解的背景层拿不到 PNG（默认 JPEG）；需要 PNG 的链路（如 PSD 导出）在前端用 canvas 解码任意格式。
- 单价：输入 $1.5/M、文本+思考输出 $7.5/M、图像输出 $30/M（1K=1120≈$0.0336，2K=1680≈$0.0504）；SVG 的文本与思考占成本约 2/3，`pricing.ts` 已加“文本+思考输出”行。


## 11. Grok（xAI）图像供应商

来源：xAI Image & Video 文档与 OpenAPI（<https://docs.x.ai/developers/rest-api-reference/inference/images>、<https://docs.x.ai/openapi.json>），2026-12-09 用真实付费 key 实测。

### 11.1 接口

| 用途 | 请求 | 说明 |
| --- | --- | --- |
| 文生图 | `POST {base}/images/generations` | base 含 `/v1`，官方 `https://api.x.ai/v1`；Bearer key |
| 编辑 | `POST {base}/images/edits` | JSON（**不支持 multipart**）；单图 `image:{url}`，多图 `images:[{url},...]`，最多 5 张；多图提示词用 `<IMAGE_0>` 等指代 |
| 模型 | `GET {base}/models` | OpenAI 风格 `{data:[{id}]}`；图像模型 `grok-imagine-image-2.0`、`grok-imagine-image`（video 模型需排除） |

请求参数：`model`、`prompt`、`n`（1–10）、`aspect_ratio`（`1:1`、`3:4`、`4:3`、`9:16`、`16:9`、`2:3`、`3:2`、`9:19.5`、`19.5:9`、`9:20`、`20:9`、`1:2`、`2:1`、`21:9`、`5:2`、`auto`）、`resolution`（`1k`/`1.5k`/`2k`）、`quality`（`auto`/`low`/`medium`，官方 REST schema 未列但实测可用）、`response_format`（`url`/`b64_json`）、`deferred`（异步 + `GET {base}/images/{request_id}` 轮询，202 pending / 200 done）。

### 11.2 实测（grok-imagine-image-2.0）

| 场景 | 结果 |
| --- | --- |
| 文生图（16:9/1k/url） | 200，约 10.5s，`data[0].url` 为 `imgen.x.ai` 临时地址；直接 urllib 下载 403，**带浏览器 UA 可下载** |
| 文生图（b64_json） | 200，约 12s，`data[0].b64_json`（image/jpeg，约 126KB），`usage.cost_in_usd_ticks=400000000`（按 1e10 ticks/$ 即 **$0.04**） |
| 参考图编辑（`image:{url:dataURL}`） | 200，约 15.3s，b64_json；cost ticks `700000000`（$0.07） |

本项目统一用 `response_format: "b64_json"`，避免临时 URL 的防盗链；若上游只回 URL，则服务端带浏览器 UA 下载后落盘。能力：无透明背景 / 过程图 / mask / GIF；不支持 OpenAI multipart 编辑，不支持我们的 file_id 参考图。


## 12. OpenRouter 统一图像供应商

来源：<https://openrouter.ai/docs/guides/overview/multimodal/image-generation>、<https://openrouter.ai/docs/api-reference/images/generate-an-image>（2026-12 核对）。本项目按官方文档 + mock E2E 实现；暂无真实 key，未做真机验证。

### 12.1 接口

| 用途 | 请求 | 说明 |
| --- | --- | --- |
| 模型目录 | `GET {base}/images/models` | base 含 `/v1`，官方 `https://openrouter.ai/api/v1`；返回 `{data:[{id, supported_parameters, pricing}]}` |
| 生成/编辑 | `POST {base}/images` | 同一个端点；参考图放 `input_references: [{type:"image_url", image_url:{url}}]`，最多 16 张 |

统一参数：`model`、`prompt`、`n`、`response_format`（`url`/`b64_json`）、`aspect_ratio`、`size`（档位如 `2K` 或像素）、`quality`（auto/low/medium/high/xhigh/max）、`output_format`（png/jpeg/webp/svg/gif）、`background`（auto/transparent/opaque）、`input_references`、`stream`、`provider`（路由）等，具体支持情况以每个模型的 `supported_parameters` 为准。

响应：`{ created, data:[{ b64_json? | url?, media_type? }], usage:{ cost?, ... } }`；`response_format` 省略或 `b64_json` 返回内联 base64，`url` 返回 24 小时签名地址。计费按模型，可能是按张、按像素或按 token。

### 12.2 本项目实现

- 协议 `mode="openrouter"`：`generationsPath` 与 `editsPath` 都是 `/images`，同步返回，`b64_json` 优先、url 回退下载。
- 模型列表：配置了 models 就只用配置列表，否则取 `/images/models` 探测结果（最多 80 个）；都没有则用内置 slop 回退（gpt-image-2.6-sunburst / seedream-4.5 / flux-3-1-image / ideogram-v4.6 / recraft-v4.1 / qwen-image-3）。
- 能力：保守按 `transparentBackground=false`、`fileIdRefs=false` 处理（透明是否生效取决于所选模型），因此表情包/视觉分析在 OpenRouter 下置灰。
- 成本：从 `usage.cost` 读取，写入 done.openrouter.costUsd 与历史 response；没有 token usage 概念，用量面板显示「响应未返回 usage」。
- 无真实 key，E2E 使用 mock（`scripts/test-openrouter.mjs`）；注册 OpenRouter、充值后即可在 `/providers` 添加真实供应商。
