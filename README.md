<div align="center">

<img src="docs/brand/logo.png" width="116" alt="PixSmith logo" />

# PixSmith · 像素匠

**OpenAI 图像工作台** —— 生成、看图、估费、做表情包，并通过 MCP 把同一套能力交给其他 agent。另可选 **RightCode 兼容模式**，直接接 RightAPI / RC 这类中转。

[![Next.js](docs/brand/badges/nextjs.svg)](https://nextjs.org)
[![TypeScript](docs/brand/badges/typescript.svg)](https://www.typescriptlang.org)
[![Node.js](docs/brand/badges/nodejs.svg)](https://nodejs.org)
[![MCP](docs/brand/badges/mcp.svg)](docs/MCP.md)
[![License](docs/brand/badges/license.svg)](LICENSE)
[![GitHub](docs/brand/badges/github.svg)](https://github.com/imlinhanchao/pix-smith)
[![CI](https://github.com/imlinhanchao/pix-smith/actions/workflows/ci.yml/badge.svg)](https://github.com/imlinhanchao/pix-smith/actions/workflows/ci.yml)

`pix`（像素）+ `smith`（工匠）：一个把 [《图像与视觉》](https://developers.openai.com/zh-Hans/api/docs/guides/images-vision?api-mode=responses) 文档真正跑起来的工坊。

仓库：<https://github.com/imlinhanchao/pix-smith>

</div>

---

## 亮点

- **多个工作区**：生成/编辑、图层分解、视觉分析、Token 与费用估算、历史记录、表情包工坊、供应商管理、Agent 接入。
- **五种供应商协议，一个右上角切换**：OpenAI、RightCode 兼容中转、Gemini/Nano Banana、Grok（xAI）、OpenRouter（聚合 60+ 模型）；供应商与 Key 存 SQLite，不支持的功能自动置灰。
- **Gemini 高级图像能力**：分层 SVG（`imageConfig.task=SVG_LAYERING`，返回可编辑矢量 + 预览）、**图层分解**（独立页面，把一张图拆成背景 + 多个透明前景层）、**交错文本 + 多图输出**（有序 parts 渲染，文本走 Markdown）。仅 Gemini 官方直连 + `gemini-nano-banana-3`，中转自动置灰。
- **文档对齐**：两套图像 token 公式（32×32 patch / 512 tile）、30,000 patch 硬拒、`detail` 缩放规则，全部按官方文档实现并带逐步中间结果。
- **给 agent 用**：内置 MCP 服务端（Streamable HTTP + Bearer 令牌），Claude Code / Cursor / Codex 可直接调用生成、看图、做表情包。
- **表情包两条路线**：逐张生成（角色锚点 + 参考图一致性）或勾选开源 [MemeSticker](https://github.com/shanliuling/meme-sticker) 技能（2 张 3×2 贴纸表 → 自动切图去底 → 12 张 512 透明 PNG）。
- **单进程、零原生依赖**：Next.js 15 一体化，SQLite 用 Node 内置 `node:sqlite`，图片处理用自写 PNG 编解码。

## 截图

| 生成 / 编辑 | 视觉分析 |
| --- | --- |
| ![生成页](screenshots/generate-result.png) | ![分析页](screenshots/analyze-result.png) |

| Token / 费用估算 | 表情包工坊（MemeSticker 技能） |
| --- | --- |
| ![估算器](screenshots/calculator.png) | ![表情包](screenshots/stickers-skill.png) |

| 历史记录 · 大图预览 | Agent 接入（MCP 令牌） |
| --- | --- |
| ![历史](screenshots/history-lightbox.png) | ![令牌](screenshots/tokens.png) |

| 供应商管理（SQLite · 五种协议） | OpenRouter 聚合生成（宽高比 / 尺寸档 / 质量 / 格式 / 背景） |
| --- | --- |
| ![供应商](screenshots/providers.png) | ![OpenRouter](screenshots/generate-openrouter.png) |

| 能力置灰（Gemini 下视觉分析不可用） |
| --- |
| ![置灰](screenshots/analyze-gated.png) |

## 功能

| 能力 | 说明 |
| --- | --- |
| 生成 / 编辑图像 | `tools:[{type:"image_generation"}]`；参考图、`size`/`quality`/`background`/`output_format`、GIF 帧参数、`partial_images` 流式过程图；结果带 `revised_prompt`、usage、费用估算与等价代码 |
| RightCode 兼容 | 在 `/providers` 添加「RightCode 兼容」供应商：走 `/images/generations`、`/images/edits` 的异步任务（提交 → 轮询 `/tasks/{task_id}` → 下载 URL），适配 [RightAPI/RC](https://docs.rightapi.io/docs/rc_draw/openai.html) 一类中转，支持 `xhigh`/`max` 质量与 GIF |
| 多供应商 | 供应商与 API Key 存 SQLite，`/providers` 页面增删改查（五种协议混用），自动探测在线；**右上角 header 全局下拉切换**，各页模型与参数联动，不支持的能力自动置灰；MCP `generate_image` 用 `provider` 参数指定，不传自动选在线 |
| Gemini（Nano Banana） | `mode=gemini` 供应商：Google 官方（同步内联 base64）与兼容中转（异步任务 + URL）都支持；宽高比、1K–8K、原生透明背景、多参考图编辑；生成页/MCP 可直接用。官方直连额外支持**分层 SVG**（`task=svg_layering`）、**图层分解**（`/layers` 页面，3–6 层，背景 JPEG + 前景 RGBA PNG，可**导出可编辑 PSD**）、**交错文本 + 多图输出**（`parts` 保序渲染）；一次请求多图、MCP 一次回全部 image content |
| Grok（xAI） | `mode=grok` 供应商：官方 `grok-imagine-image-2.0`，同步 `b64_json`；宽高比、resolution 1k–2k、质量 auto–medium、最多 5 张参考图编辑（`<IMAGE_0>` 指代）；按张计费并回填 `costUsd` |
| OpenRouter（聚合） | `mode=openrouter` 供应商：统一 `POST /images`，一个 key 覆盖 GPT Image / Gemini / Seedream / FLUX / Ideogram / Recraft / Qwen / 腾讯等 60+ 模型；宽高比、尺寸档、质量、格式、背景、最多 16 张参考图；成本读 `usage.cost` |
| 视觉分析 | URL / Base64 data URL / Files API `file_id` 三种输入，1–4 张图，`detail` 按模型能力禁用，返回回答、usage、视觉 token 预估明细 |
| Token / 费用估算 | 两套公式逐步展开（像素上限 → patch → 预算缩放 → 硬上限 → 模型系数），费用按可编辑单价折算 |
| 表情包工坊 | 逐张生成（透明 PNG / GIF 动图）或 MemeSticker 技能（12 张 512 透明 PNG），支持批量自定义风格与表情标签、整包 ZIP |
| 历史记录 | SQLite 全量记录，筛选/搜索/分页、请求与响应 JSON、页内大图灯箱、单条与整包 ZIP 下载 |
| MCP 服务 | 7 个工具：`generate_image`、`generate_sticker_pack`、`analyze_image`、`estimate_vision_tokens`、`list_models`、`get_asset`、`list_runs`；**令牌可限定可用供应商**（`/tokens` 创建时勾选），agent 用 `list_models` 查询授权内的供应商与模型、再用 `provider` 选择 |
| 登录鉴权 | 单账号（`.env`）、HMAC 签名 httpOnly cookie、登录失败节流、API 401 JSON |

## 快速开始

**要求**：Node.js 24+（内置 `node:sqlite`；22.x 需要 `--experimental-sqlite`），启动后在 `/providers` 页面添加至少一个生图供应商（OpenAI、RightAPI/RC 一类中转、Google Gemini、xAI Grok 或 OpenRouter 任选）；供应商与 API Key 只存 SQLite，`.env` 里不再配置供应商。

```bash
git clone https://github.com/imlinhanchao/pix-smith.git && cd pix-smith
npm install
cp .env.example .env      # 填好登录账号与会话密钥；供应商启动后在 /providers 页面添加
npm run dev               # http://localhost:3100
```

首次启动会自动创建 `data/app.db` 与 `data/images/`，此时**还没有供应商**——登录后先到 `/providers` 页面添加一个（协议 + base + API Key，会存进 SQLite），右上角选中后即可生成。

生产模式：

```bash
npm run build && npm start
```

### 下载发布包部署（Release）

不想 clone 仓库，可以直接从 [Releases](https://github.com/imlinhanchao/pix-smith/releases) 下载发布包
（`pixsmith-<version>.tar.gz` / `.zip`）。包里已经包含 `.next` 生产构建产物，目标机器只需要 Node.js 24+，
**不需要重新 `next build`**，也没有 `node_modules`：

```bash
tar -xzf pixsmith-<version>.tar.gz
cd pixsmith-<version>
npm install --omit=dev      # 或 npm ci --omit=dev
cp .env.example .env        # 必改 AUTH_USERNAME / AUTH_PASSWORD / AUTH_SECRET
npm start                   # http://<服务器IP>:3100
```

> Node.js 24+ 才内置可用的 `node:sqlite`；22.x 需要 `--experimental-sqlite`，不建议用发布包部署。

包内 `DEPLOY.md` 写明了 systemd、Nginx 反代、HTTPS、升级与备份做法；数据默认在解压目录的 `data/`。
Windows 解压 `zip` 后同样执行 `npm install --omit=dev`、复制 `.env.example` 为 `.env`，再 `npm start`。

每个 Release 都附带 `SHA256SUMS`，下载后可以校验文件是否完整：

```bash
# Linux
grep 'pixsmith-<version>.tar.gz' SHA256SUMS | sha256sum -c -
# macOS
grep 'pixsmith-<version>.tar.gz' SHA256SUMS | shasum -a 256 -c -
```

Windows PowerShell：

```powershell
Get-FileHash .\pixsmith-<version>.zip -Algorithm SHA256   # 与 SHA256SUMS 中对应行比对
```

发布由 [release.yml](.github/workflows/release.yml) 完成：生产构建 → 打包 → **在干净目录里真实执行 `npm install --omit=dev` + `npm start` 自检** → 汇总 SHA256 → 发布到 GitHub Release。打 tag 即触发：

```bash
git tag v0.1.0 && git push origin v0.1.0
```

也可以在 Actions 页面手动运行（`publish` 关掉就只打包、不发 Release）。本机预览打包产物：

```bash
npm run build
npm run pack:release        # 产物在 dist/，同时生成 tar.gz 与 zip
```

### 环境变量

> **供应商与 API Key 只存在 SQLite**（`/providers` 页面管理）。`.env` 只保留运行环境配置；v1 的 `OPENAI_API_KEY`、`IMAGE_API_*`、`IMAGE_PROVIDERS`、`IMAGE_PROVIDER_*`、`GEMINI/XAI/OPENROUTER_API_KEY` 已全部移除，填了也不会生效。

| 变量 | 首启必填 | 说明 |
| --- | --- | --- |
| `AUTH_USERNAME` / `AUTH_PASSWORD` / `AUTH_SECRET` | ✅ | 登录账号、密码与会话签名密钥；`AUTH_SECRET` 泄露等于泄露登录态 |
| `SESSION_DAYS` |  | 会话有效期，默认 7 天 |
| `DB_PATH` / `IMAGE_DIR` |  | 默认 `data/app.db` / `data/images` |
| `PIXSMITH_ENV_OVERRIDE` |  | `1` 时进程环境变量优先（容器/CI 只用 env 时用）；默认以 `.env` 为主 |
| `IMAGE_API_POLL_MS` / `IMAGE_API_TIMEOUT_MS` |  | 任务型接口（RightCode 兼容 / Gemini 中转）的轮询间隔（默认 4000ms）与整体超时（默认 600000ms） |

> `.env`、`data/`、`.next/`、`.tmp/` 均已被 `.gitignore` 排除；仓库里只保留不含真实密钥的 [.env.example](.env.example)。

**配置优先级**：`.env.local` > `.env` > 进程环境变量 —— 以 `.env` 为主。这样即使 shell / PM2 / 容器里残留了 `AUTH_*`、`DB_PATH` 等变量，也不会覆盖项目配置。如果部署环境只用环境变量（比如容器只注入 env），设置 `PIXSMITH_ENV_OVERRIDE=1` 即可让进程环境变量优先。改 `.env` 后重启服务生效。

### 配置都放在哪？

| 配置 | 存放位置 | 怎么改 |
| --- | --- | --- |
| 登录账号 / 会话 / 存储路径 | `.env` | 改文件后重启 |
| 供应商（名称、协议、base、**API Key**、模型、启用、排序） | SQLite `providers` 表 | `/providers` 页面，改完立即生效 |
| MCP 令牌（只存 SHA-256 哈希） | SQLite `api_tokens` 表 | `/tokens` 页面创建/吊销 |
| 生成历史、请求参数、响应 JSON、用量 | SQLite `runs` 表 | 页面自动写入；`/history` 查看/回放 |
| 图片文件 | `data/images/`，元数据在 `assets` 表 | 自动落盘 |
| 右上角当前供应商、费用单价 | 浏览器 localStorage | header 下拉 / 生成页「费用单价」面板 |

## RightCode 兼容（RightAPI / Right Code）

这是 OpenAI Images 协议形状的中转（异步任务 + URL）。**推荐在 `/providers` 页面添加**：协议选「RightCode 兼容」，base 填渠道地址（如 `https://www.rightapi.ai/v1`），key 填中转 key——不需要改 `.env`，也不用重启。

该供应商下的 `/generate` 走异步任务流程：提交 `POST /images/generations`（带参考图时 `POST /images/edits`）→ 拿 `task_id` → 轮询 `GET /tasks/{task_id}` → 服务端下载结果 URL 并落盘。页面会实时显示任务进度，历史记录里保留请求、task 响应与本地图片；等价请求面板会生成对应的「提交 + 轮询」代码。

差异与限制：

- 不需要 OpenAI 的主模型，图像模型直接作为 `model` 发给接口（`gpt-image-2` / `-2.5-flare|sunburst` / `-2.6-flare|sunburst`）。
- 结果只有临时图片 URL（本项目自动下载保存），没有流式过程图 `partial_images`。
- 不支持透明背景、mask、variations；SVG 会退化成 PNG。因此**表情包工坊在 RightCode 兼容供应商下会置灰**（接口层返回 `provider_unsupported`）。
- 视觉分析和表情包只接受 OpenAI（responses）供应商（选中其它供应商时界面置灰）；没有指定供应商的视觉分析会自动选第一个在线的 OpenAI（responses）供应商。Files API 上传也走选中的 OpenAI 供应商。
- 中转的排队、限流、额度与耗时不受本项目控制；GIF 与 `xhigh`/`max` 大图建议调大 `IMAGE_API_TIMEOUT_MS`。

## 多供应商管理（SQLite）

供应商（名称、协议、端点、**API Key**、模型、启用状态、排序）存在 `data/app.db` 的 `providers` 表里，在 **`/providers` 页面**可视化增删改查，无需改 `.env`。API Key 只服务端读取，页面上只显示掩码（如 `sk-c…abcd`）。

- **首次运行**：空库启动后供应商列表为空，右上角会提示「没有可用供应商」，到 `/providers` 页面添加第一个即可（协议、base、API Key 都写进 SQLite）。项目**不再从 `.env` 导入**供应商；旧版本已经导入到 `providers` 表的记录不受影响，可继续在页面维护。
- **在线探测**（3.5 秒超时，60 秒缓存）：默认 `GET {base}/models`；Gemini 用 `GET {base}/v1beta/models`；OpenRouter 用 `GET {base}/images/models`。2xx 视为在线并缓存模型 id；400/404/405 视为在线但无模型目录（用兜底列表）；401/403/网络错误视为离线。
- **自动选择**：不指定供应商时，取排序里第一个「启用且在线」的供应商；全部离线则报错并列出每个供应商的原因。显式指定离线供应商会直接尝试，返回真实错误；指定已禁用的会提示去启用。
- **Web**：供应商下拉在**页面右上角 header**（全站生效，显示在线状态与延迟），生成页/分析页/表情包页都使用当前选中的供应商；切换后各页模型与参数自动联动。
- **MCP**：`generate_image` / `generate_sticker_pack` 可选参数 `provider`（id 见 `list_models` 的 `providers`）；不传自动选择；`list_models` 返回供应商的 `online` / `models` / `mainlineModels` 等，**不返回 API Key**。
- **令牌授权**：`/tokens` 创建或编辑令牌时可勾选允许的供应商（默认全部）。令牌调用 MCP 时 `list_models` 只返回授权范围内的供应商（`restricted` / `allowedProviderIds` 标明范围），`generate_image` 传未授权 id 返回 `provider_not_allowed`；`estimate_vision_tokens` 与 `analyze_image` 不受影响。
- 修改供应商后立即生效（探测缓存会失效），不需要重启服务。

### 供应商协议

| mode | 协议 | 结果 | 能力 |
| --- | --- | --- | --- |
| `responses` | OpenAI | base64 | 过程图、透明背景、主模型 + 图像模型 |
| `images` | RightCode 兼容（RightAPI/RC 等） | URL（逐张异步任务） | 无透明背景 / 过程图 |
| `gemini` | Gemini generateContent（Google 官方或兼容中转，按 base host 自动识别） | Google 内联 base64；中转 URL | 原生透明背景、宽高比 / 1K–8K 档位、多参考图；无过程图 / GIF。**官方直连**另有分层 SVG、图层分解、交错图文（仅 `gemini-nano-banana-3`，1K 档默认），中转置灰 |
| `grok` | xAI Grok Imagine（官方 Images API，同步） | `b64_json`（服务端落盘） | 宽高比 / resolution 1k–2k / 质量 auto–medium、最多 5 张参考图编辑；无透明背景 / 过程图 / GIF |
| `openrouter` | OpenRouter 统一图像 API（聚合 60+ 模型：GPT Image / Gemini / Seedream / FLUX / Ideogram / Recraft / Qwen / 腾讯等） | b64_json 或 24h 签名 URL | 模型、宽高比、尺寸档、质量、格式、背景、最多 16 张参考图；能力随模型不同，透明背景按不支持处理 |

Gemini 供应商在 `/providers` 里添加：mode 选 `gemini`，base 填主机（官方 `https://generativelanguage.googleapis.com`，不要加 `/v1`；中转填网关根地址），模型填 `gemini-nano-banana-3` 等（留空会自动探测）。生成页会切换成 Gemini 参数（任务 / 思考档位 / 宽高比 / 分辨率 / 透明背景），MCP 也可用 `provider` 指定，并支持 `aspect_ratio` / `image_size` / `task` / `thinking_level` / `layer_spec`。

Gemini 官方直连的高级能力：**分层 SVG** 在生成页把「Gemini 任务」切到「分层 SVG」（返回 `.svg` + 预览 PNG，文字与 `<g>` 图层可编辑）；**图层分解**在侧边栏 `/layers` 独立页面（上传 1 张图 + 2–5 个前景描述 → 3–6 层，第 1 层背景 JPEG、其余透明 PNG，支持合成预览 / 逐层下载 / 打包 ZIP / 送单层回生成页继续编辑）；**交错图文**直接用普通提示词（如「三步食谱，图文交替」），结果按 `parts` 顺序渲染、文本走 Markdown。三者都只在官方直连 + `gemini-nano-banana-3` 上开放，中转供应商入口自动置灰。

Grok 供应商在 `/providers` 添加：mode 选 `grok`，base 填 `https://api.x.ai/v1`，key 填 xAI Console 的 `XAI_API_KEY`，模型填 `grok-imagine-image-2.0`（留空自动探测）。生成页会切换成 Grok 参数（宽高比 / resolution / 质量），参考图编辑最多 5 张（多图时提示词用 `<IMAGE_0>`、`<IMAGE_1>` 指代）；不支持透明背景，因此表情包会置灰。

OpenRouter 供应商在 `/providers` 添加：mode 选 `openrouter`，base 填 `https://openrouter.ai/api/v1`，key 填 OpenRouter API key，模型填想启用的 slug（如 `openai/gpt-image-2.6-sunburst`、`bytedance-seed/seedream-4.5`、`black-forest-labs/flux-3-1-image`、`ideogram/ideogram-v4.6`、`recraft/recraft-v4.1`、`qwen/qwen-image-3`，留空自动取 `/images/models`）。生成页切换成 OpenRouter 参数（模型 / 宽高比 / 尺寸档 / 质量 / 格式 / 背景），参考图最多 16 张；透明背景与模型能力随所选模型不同，本项目按「不支持透明」保守处理（表情包会置灰）。OpenRouter 需要账户余额，没有 `:free` 图像模型。

**能力 gating**：当前供应商不支持的功能，侧边栏菜单会置灰、页面整体置灰并禁用（顶部给出原因与切换提示）：

| 功能 | 需要的供应商能力 |
| --- | --- |
| 生成 / 编辑图像 | 任意供应商 |
| 视觉分析 | `responses`（走 OpenAI 协议） |
| 表情包 · 逐张静态 | 支持透明背景（`responses` 或 `gemini`） |
| 表情包 · GIF / MemeSticker 技能 | `responses` |

Grok / OpenRouter / RightCode 兼容供应商都不支持透明背景，所以在它们下面「表情包」会置灰；视觉分析只有 `responses` 可用。切换右上角供应商即可恢复，无需重启。

表情包页的「高级：模型」也改成了下拉：主模型取所选供应商的 `mainlineModels`（仅 responses 模式显示），图像模型取 `models`（Gemini / Grok / RightCode 兼容模式下只显示图像模型）。

供应商（含 API Key、模型、排序、启用状态）只在 `/providers` 页面维护：增删改查都会立即写 SQLite 并生效，不需要改 `.env` 或重启。

## 页面

| 路由 | 作用 |
| --- | --- |
| `/generate` | 生成 / 编辑图像 |
| `/providers` | 生图供应商管理（SQLite，API Key 只显示掩码） |
| `/stickers` | 表情包工坊（逐张 / MemeSticker 技能） |
| `/analyze` | 视觉分析 |
| `/calculator` | Token 与费用估算 |
| `/tokens` | MCP 令牌管理（含可用供应商授权）与接入片段 |
| `/history` | 历史记录、大图与下载 |

## MCP 接入

在 `/tokens` 生成令牌后，端点即 `POST http://<host>:3100/api/mcp`：

```bash
claude mcp add --transport http pixsmith http://127.0.0.1:3100/api/mcp \
  --header "Authorization: Bearer mcp_你的令牌"
```

协议细节、工具参数、Cursor / Codex 配置与 curl 示例见 **[docs/MCP.md](docs/MCP.md)**。

## 架构

```text
src/
  app/                        Next.js App Router
    (studio)/                 需登录的页面：generate / layers / providers / stickers / analyze / calculator / tokens / history
    login/                    登录页
    api/
      generate/               生成/编辑，SSE；按供应商走 responses / images / gemini / grok / openrouter
      stickers/               逐张表情包（SSE）+ skill 路线 + ZIP
      analyze/  files/        视觉分析、Files API 上传
      models/                 模型目录（60 秒供应商探测缓存 + 离线兜底）
      providers/              供应商与 API Key 的 CRUD / 排序 / 连通性测试
      runs/  assets/  packs/  历史、图片二进制、整包 ZIP
      mcp/                    MCP 端点（JSON-RPC over Streamable HTTP）
      tokens/                 MCP 令牌签发 / 吊销
  lib/
    env.ts auth.ts tokens.ts  配置加载（.env 优先）、会话与令牌
    db.ts                     node:sqlite schema（runs / assets / api_tokens / providers / app_meta）
    providers.ts capabilities.ts  供应商注册表、在线探测、自动选择、能力判定
    openai.ts requests.ts     调用封装与请求构造（前后端共用）
    images-api.ts             RightCode 兼容（异步任务 + 轮询 + URL 落盘）
    gemini-api.ts             Gemini（Google 同步 inlineData / 中转 async + URL）；多图 parts 规范、签名剥离
    grok-api.ts               Grok（xAI 同步 b64_json）
    openrouter-api.ts         OpenRouter 统一图像 API（b64_json / 签名 URL）
    vision-tokens.ts pricing.ts   文档公式与计费（Gemini 图像/文本+思考单价）
    components/ResultParts  Markdown  有序图文块渲染（交错图文 / 分层 SVG / 图层）
    mcp.ts                    MCP 协议与工具实现
    stickers.ts sticker-sheet.ts png.ts zip.ts   表情包生成、切图、打包
    skills/meme-sticker.ts    MemeSticker 技能流水线
    storage.ts codegen.ts     资产落盘、代码片段
  components/                 侧边栏、右上角供应商切换（ProviderSwitcher / provider-context）、品牌图标、复制按钮
docs/                         接入与实现文档、品牌资源
scripts/                      token 公式自检、无依赖 CDP 截图、mock 中转与六套 E2E
```

- **请求链路**：浏览器 → 同源 `/api/*` → 服务端按所选供应商注入 key → 对应上游（OpenAI / RightAPI / Gemini / xAI / OpenRouter）；密钥不经过前端，接口只回掩码。
- **数据**：元数据与供应商 API Key 进 SQLite（`data/app.db`），图片落盘 `data/images/`；删除记录会同步删除文件。
- **鉴权**：`(studio)` 路由组在服务端校验会话，API 未登录一律 401。

## 常用脚本

```bash
npm run dev            # 开发模式，:3100
npm run build          # 生产构建
npm start              # 生产模式，:3100
npm run pack:release   # 打包 Node 运行包（需先 build，产物在 dist/，含安装启动自检）
npm run typecheck      # tsc --noEmit
npm run check:tokens   # 用文档示例校验 token 公式（1229 / 3000 / 2458）
npm run test:images    # RightCode 兼容模式端到端自测（本地 mock 中转 + 独立 dev server）
npm run test:providers # 多供应商端到端自测（在线探测/自动选择/指定供应商/MCP/表情包）
npm run test:providers-crud # 供应商 SQLite CRUD 端到端自测（增删改查/排序/测试/密钥落库与掩码）
npm run test:gemini    # Gemini 端到端自测（relay 异步任务 / 官方直连多图 / 分层 SVG / 图层分解 / 交错图文 / 能力门控）
npm run test:psd       # PSD 写出器自检（图层/通道/RLE/合成像素，解析回来逐项校验）
npm run test:grok      # Grok（xAI）供应商端到端自测（同步 b64_json / 单图与多图编辑 / MCP / 能力置灰）
npm run test:openrouter # OpenRouter 聚合供应商端到端自测（/images/models 探测、/images 生成与 input_references 编辑、MCP、CRUD、能力置灰）
npm run test:token-scope # MCP 令牌供应商授权端到端自测（白名单/全空/不限制、list_models 收窄、provider_not_allowed、PATCH 生效）
npm run shot -- /login screenshots/login.png --fresh   # CDP 截图
```

## 已验证

| 场景 | 结果 |
| --- | --- |
| 生成 `gpt-6.2-astra` + `gpt-image-2.6-sunburst`，1024²/low | 200，约 19s，PNG 落盘，估算 $0.0256 |
| 分析 `gpt-6.2-astra`，URL 图 654×800 | 200，usage 656/79，本地预估 630（公式一致） |
| token 公式自检 | 全部通过（含文档三个工作示例） |
| 表情包 · 逐张（透明 PNG + GIF） | 3 张 PNG 全成功；GIF896 帧/200ms 透明通道正常 |
| 表情包 · MemeSticker 技能 | 2 张 3×2 表 → 12 张 512 透明 PNG，93s，0 失败 |
| RightCode 兼容模式（RightAPI 协议） | 本地 mock 中转 E2E：文生图 / URL 与 data URL 编辑 / GIF / 提交失败 / 轮询失败 / 超时 / 历史回放 / 进度事件，全部通过 |
| 多供应商 | 本地 mock E2E：供应商在线探测、离线跳过与自动选择、显式指定（五种协议各一轮）、未知/离线供应商报错、MCP `provider` 参数、表情包自动选在线透明供应商，全部通过 |
| 供应商 SQLite CRUD | mock E2E：空库无自动导入（初始 0 条，API 创建 default）、创建/修改（key 留空不覆盖）/禁用/排序/连通性测试/删除、key 真正写入 SQLite 且接口只回掩码、CRUD 后 `/api/models` 与生成链路生效，全部通过；浏览器实测表单新增成功 |
| Gemini（Nano Banana 3，真实 key） | Google 官方：1:1/16:9 1K 出图约 8–11s，返回内联 base64；`background: transparent` 得到 1344×756 RGBA 透明 PNG；`inline_data` 参考图编辑正常；MCP `generate_image` + `aspect_ratio/image_size` 正常；中转 flavor 的 E2E（async 任务 + URL）全绿 |
| Gemini 高级能力（真实 key，2026-12-10） | 分层 SVG 1K/3:4：50.6s，返回 689KB `image/svg+xml` + 1200P 预览 PNG，SVG 内含 2 个 `<text>`/7 个 `<g>`/1 个嵌入光栅；图层分解 1K/3 层：30.5s，背景 JPEG + 2 张 RGBA PNG（透明像素 86.6% / 92.8%），全画布对齐；交错图文 1K：13.6s，text→image×3 交错返回；三项合计约 $0.38；响应里 0.4–1.4MB 的 `thoughtSignature` 与内部 toolCall 已按设计剥离入库 |
| PSD 导出（纯前端编码器） | 图层分解结果在浏览器里导出 `.psd`（8BPS，图层通道 RLE）：自检脚本解析回来验证图层名（luni 中文）、alpha/色彩通道、合成像素；PIL 打开校验 8×8 合成图 (0,0)=背景红、(2,2)=前景绿；mock 端到端导出 3 层 PSD 头为 `8BPS` |
| 全局供应商 + 能力置灰 | 右上角 header 切换供应商；Gemini 下视觉分析、RightCode 兼容下表情包会自动置灰菜单与页面并禁用提交；表情包「高级：模型」为主模型/图像模型下拉；浏览器实测通过 |
| Grok（xAI，真实 key） | 官方 `grok-imagine-image-2.0`：文生图 16:9/1k 约 10s、编辑（data URL 参考图）约 15s，均返回 b64_json 并落盘；app API 与 MCP `generate_image` 实测通过（done.grok.costUsd 0.04–0.07）；错误/能力置灰 E2E 全绿 |
| 令牌供应商授权 | mock E2E 12 组全绿：创建 `["alpha"]`/`[]`/不传三种令牌、`list_models` 收窄与 `restricted`/`allowedProviderIds`、`generate_image` 自动选授权供应商、未授权 → `provider_not_allowed`、未知 → `unknown_provider`、空授权 `no_provider`、`PATCH` 实时生效、`generate_sticker_pack` 授权过滤、吊销 401、无明文 token/key；真机用「仅 Grok」令牌实测：list_models 只回 Grok、自动生成成功（$0.04）、传 `default` 被拒 |
| OpenRouter（mock E2E，暂无真实 key） | 9 段全绿：`/images/models` 真实探测（detail=null）、`POST /images` 全字段（含 background:auto）、`input_references` 单/多图与 file_id 拒绝、>16 张 400、探测失败回退、MCP `meta.openrouter`、providers CRUD、能力置灰、错误归一并无明文 key；获得 key 后即可在 `/providers` 启用 |
| MCP | 握手/工具列表/生成/分析/取图/整包下载全部通过，吊销后 401 |
| 生产构建 | 通过（页面 + API 路由全部编译） |

## 已知限制

- **费用是估算**：文档未给「每尺寸/每质量输出 token」表，费用按真实 `tool_usage` token × 可编辑单价折算。
- **遮罩编辑未做**：文档明确遮罩是提示词驱动，v1 用参考图编辑覆盖改图。
- **表情包尺寸**：静态贴纸受最小像素预算约束（≥655,360 px）；GIF 受 3840 px 帧画布限制，固定 512 一帧。
- **MemeSticker 切图**：依赖纯色 key 背景，若模型把 key 色画进主体或贴纸越界，需要重生成该张表。
- **MCP 认证**：静态 Bearer 令牌，未实现 OAuth 2.1；令牌等于 OpenAI 调用权限，按 agent 分别签发。
- **RightCode 兼容模式**：只覆盖生成/编辑（异步任务 + 轮询），不支持透明背景、mask、过程图与 SVG；表情包工坊不可用。中转的排队、限流与耗时不受本项目控制。
- **Gemini 模式**：Google 官方同步返回、兼容中转走任务轮询；不支持过程图 / mask / GIF，单张按 1K–8K 档位计费。表情包逐张静态模式可用（Banana 3 原生透明）；动态 GIF 与 MemeSticker 技能仍需要 OpenAI 供应商。
- **Gemini 分层能力**：分层 SVG / 图层分解 / 交错图文只在**官方直连 + `gemini-nano-banana-3`** 上开放（中转走 async+URL，不传 `imageConfig.task`、不保留多图语义，入口自动置灰）；分层 SVG 单轮专用、不支持 Google 搜索接地，返回的 SVG 字体是 Google Fonts 外链；图层分解实测 30s+（2K/多层可能数分钟），SSE 带 15s 心跳防断流；三项能力默认 1K 档。
- **Grok 模式**：官方 Images API 同步返回；无透明背景 / 过程图 / mask / GIF，编辑最多 5 张参考图且不支持 `file_id`；官方结果 URL 有防盗链，本项目统一用 `b64_json` 落盘。仅按张计费（`1k` / `1.5k` / `2k`），4K/8K 档位不适用。
- **OpenRouter 模式**：能力随所选模型差异很大（参考图数量、尺寸档、是否支持透明），本项目保守按「不支持透明」处理；需账户余额（图像模型无免费档），没有真实 key 时只用 mock E2E 验证过。
- **局域网访问**：默认绑 `0.0.0.0`，请改掉默认密码，不要直接暴露公网。
- **供应商 API Key 存 SQLite（明文）**：位于 `data/app.db` 的 `providers` 表，接口只返回掩码；请保护好 `data/` 目录与数据库备份，不要提交/外发该文件。

## 文档

| 文件 | 内容 |
| --- | --- |
| [docs/MCP.md](docs/MCP.md) | MCP 协议、工具参数、客户端配置、排错 |
| [docs/api-notes.md](docs/api-notes.md) | 从官方文档整理的请求/响应结构、参数、限制（实现依据） |
| [docs/FOUNDATION.md](docs/FOUNDATION.md) | 页面开发契约（接口、CSS 类、文件归属） |
| [docs/reference/](docs/reference/) | 抓取的官方文档 Markdown 原文（OpenAI 图像/视觉、OpenRouter 图像 API、xAI Grok 图像与 REST API） |

## 参与贡献

- 问题与建议：<https://github.com/imlinhanchao/pix-smith/issues>
- Pull Request 欢迎；提交前请跑 `npm run typecheck` 与 `npm run check:tokens`
- 涉及界面的改动建议附一张截图，涉及生成逻辑的改动请说明用到的模型与参数

## 致谢

- [shanliuling/meme-sticker](https://github.com/shanliuling/meme-sticker)（MIT）：表情包技能的贴纸表 contract 与切图流程参考，本项目的切图/去底为 TypeScript 复刻。
- OpenAI [图像与视觉指南](https://developers.openai.com/zh-Hans/api/docs/guides/images-vision?api-mode=responses)：本项目的功能与计费规则来源。
- Logo 由本项目自己的生成能力产出（`/generate` + GPT Image 模型）。

## License

[MIT](LICENSE) © 2026 PixSmith contributors
