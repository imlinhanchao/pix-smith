# PixSmith（像素匠）—— OpenAI Responses API 图像工作台

> **PixSmith** = pix（像素）+ smith（工匠）。一个把图像能力做成工具台的“像素匠人”：能生成、能看图、能算钱、能打表情包，还能通过 MCP 把同一套能力交给其他 agent 使用。

把 [《图像与视觉》](https://developers.openai.com/zh-Hans/api/docs/guides/images-vision?api-mode=responses) 这份文档做成了一个能真正跑起来的 Web App：
生成/编辑图像、分析图像、按文档公式估算 token 与费用、并把每次调用记录进本地 SQLite。
还有一个**表情包工坊**（逐张生成，或勾选开源 [MemeSticker](https://github.com/shanliuling/meme-sticker) 技能一次出 12 张），以及一个**带令牌认证的 MCP 端点**，Claude Code / Cursor / Codex 这类 agent 可以直接调用这些能力。

![生成页](screenshots/generate-result.png)

| 视觉分析 | Token / 费用估算 |
| --- | --- |
| ![分析页](screenshots/analyze-result.png) | ![估算器](screenshots/calculator.png) |

| 历史记录（SQLite） | 历史详情 · 大图预览 |
| --- | --- |
| ![历史页](screenshots/history.png) | ![大图预览](screenshots/history-lightbox.png) |

| Agent 接入（MCP 令牌） |
| --- |
| ![Agent 接入](screenshots/tokens.png) |

| 表情包工坊（逐张生成） | 表情包工坊（MemeSticker 技能 · 12 张） |
| --- | --- |
| ![表情包](screenshots/stickers.png) | ![技能表情包](screenshots/stickers-skill.png) |

批量自定义风格 / 表情标签（勾选技能后可一次改 12 条文案）：

![批量自定义](screenshots/stickers-batch.png)

## 快速开始

```bash
npm install          # 首次
npm run dev          # 开发模式：http://localhost:3100
# 或
npm run build && npm start   # 生产模式，同一个端口
```

浏览器打开 <http://127.0.0.1:3100>，用 `.env` 里的账号登录：

| 变量 | 说明 |
| --- | --- |
| `AUTH_USERNAME` / `AUTH_PASSWORD` | 登录账号密码（部署前务必改掉默认值） |
| `AUTH_SECRET` | 会话 cookie 的 HMAC 签名密钥，泄露等于泄露登录态 |
| `OPENAI_API_KEY` | OpenAI key，只在服务端使用，不会下发到浏览器 |
| `OPENAI_API_BASE` | 默认 `https://api.openai.com/v1`；用代理时改这里 |
| `SESSION_DAYS` | 会话有效期，默认 7 天 |

> 兼容性：代码同时接受 `OPENAI_API_KEY` 和旧的 `KEY` 变量名；但**不会**读取 shell 里的 `OPENAI_BASE_URL`，
> 以免误继承指向其它服务商的地址。

## 四个页面

### 1. `/generate` —— 生成 / 编辑
- Responses API + `tools:[{type:"image_generation"}]`，主模型与图像模型分开选择（主模型是理解与改写，`tools[].model` 才是画图模型）。
- 参考图三种来源：本地文件、图片 URL、已有 `file_id`；有参考图时 `action` 落到 edit。
- 参数面板：`size`（含任意 `WxH` 校验）、`quality`、`background`、`output_format`、`output_compression`、`moderation`、`partial_images`。
- `partial_images > 0` 时右侧实时显示流式过程图，并统计收到的帧数。
- 完成后显示 `revised_prompt`、尺寸/质量、`usage` token 明细、可编辑单价折算的估算费用，可下载、复制图片链接、一键再生成。
- 「等价请求」面板把当前表单实时翻译成 TypeScript / Python / cURL / JSON，可直接复制。

### 2. `/stickers` —— 表情包工坊
两种生成方式，页面顶部勾选切换：

**A. 逐张生成（默认）**
- 输入角色描述 + 风格（扁平/3D/手绘/像素/水彩/毛绒/白边贴纸）+ 表情清单（14 个预设，可多选到 12 个）。
- **批量自定义**：风格和表情标签都能一次粘贴一批（每行一个，表情可写「标签|动作说明」），自动进本地库、下次还在；自定义标签会**原样印在贴纸上**。
- 一致性：第一张出「角色基准图」，后面每张都拿它当 `input_image` 参考，只改表情/动作。
- 输出两种：**静态贴纸**（透明 PNG，1024/896）和 **动态贴纸**（透明 GIF，`frame_count` 4/6/8、每帧 200ms、512×512）。

**B. MemeSticker 技能（勾选后启用）**
- 按开源技能 [shanliuling/meme-sticker](https://github.com/shanliuling/meme-sticker)（MIT）的固定策略：**2 张 3×2 贴纸表 → 自动切图去底 → 12 张 512×512 透明 PNG**。
- 提示词遵循它的 generation contract：每格 6 张贴纸、纯色 key 背景（洋红/青/绿/蓝可选）、白色模切描边、格间留白、禁止 UI/海报元素。
- 切图/去底/画布标准化用 TypeScript 复刻（`png.ts` + `sticker-sheet.ts`），不依赖 Python 运行时；仍是 2 次生成调用。
- **12 个反应可批量自定义**：默认 12 个（开心/大笑/生气/哭泣/无语/震惊 + 比心/点赞/睡觉/干饭/疑问/加油），在文本框里按「标签|动作说明」一次替换，标签原样作为贴纸文案；不足 12 个自动用默认补齐。
- 风格同样支持批量自定义（与逐张模式共用本地风格库）。

两种方式都能：贴纸墙逐张回填、单张下载、**一键 ZIP 打包**、落盘进历史；也都能通过 MCP 的 `generate_sticker_pack` 让 agent 调用（加 `skill: "meme-sticker"` 即走技能路线）。

### 3. `/analyze` —— 视觉分析
- 三种图像输入（URL / Base64 data URL / Files API 上传换 `file_id`），一次 1–4 张。
- `detail` 选择器按模型能力自动禁用不支持的档位（例如 `gpt-4o` 没有 `original`）。
- 结果区展示回答、`usage`、按文档公式本地预估的视觉 token（带逐张明细），以及 `request_id`。
- 审核拦截等错误以结构化卡片呈现：`error.code`、`error.type`、阶段（输入/输出）、命中类别，可复制错误 JSON。

### 4. `/calculator` —— Token / 费用估算
把文档里那两套容易算错的规则原样实现，并**把每一步摊开给用户看**：

- 32×32 图像块（patch）规则：像素上限 → 块数 → 块预算缩放 → 硬上限检查 → 乘模型系数。
- 512 像素分片（tile）规则：缩到 2048² 以内 → 短边压到 768 → 分片计数 → 基础 token + 分片 token。
- 覆盖文档表格里的模型系列（`gpt-6`、`gpt-5.6`、`gpt-5.5`、`gpt-5.4`、`gpt-5.2`、`gpt-4.1-mini`、`gpt-5.1`、`gpt-4.1`、`gpt-4o`、`gpt-4o-mini`）。
- 上传图片自动读宽高；超 30,000 patch 会明确提示「API 会拒绝，而不是自动缩小」。

### 5. `/tokens` —— Agent 接入（MCP）
- 生成 / 吊销 MCP 访问令牌（明文只显示一次，库里存 SHA-256 哈希 + 前缀，记录最近使用时间）。
- 页面直接给出端点、支持的 6 个工具，以及 Claude Code / Cursor / Codex / curl 的接入片段。
- 端点：`POST /api/mcp`，认证 `Authorization: Bearer mcp_…`；Streamable HTTP + JSON-RPC 2.0。
- 工具：`generate_image`、`generate_sticker_pack`、`analyze_image`、`estimate_vision_tokens`、`list_models`、`get_asset`、`list_runs`。
- 详细协议、参数与客户端配置见 [docs/MCP.md](docs/MCP.md)。

### 6. `/history` —— 历史记录
- 每次生成/分析都落 SQLite（`runs` + `assets`），图片文件在 `data/images/`。
- 支持按类型筛选、关键词搜索、分页、查看完整请求/响应 JSON、删除（连同图片文件一起清）。
- **点缩略图看大图**：页内灯箱（上一张/下一张、键盘 ← →、Esc 关闭），可直接下载或开新窗口。
- **重新下载**：单张「下载」、整条记录「下载全部 ZIP」（`POST /api/assets/zip`）、表情包「下载整包 ZIP」（`GET /api/packs/<packId>/zip`，同一包的表 + 12 张贴纸一起打包）。
- 生成页可以用 `?fromRun=<id>` 从历史回填参数（参考图也会从资产表还原成 data URL）。

## 技术栈与结构

- Next.js 15 App Router + TypeScript（严格模式），单进程，端口 3100，绑定 `0.0.0.0` 便于同 Wi-Fi 手机验收。
- 持久化用 Node 内置 `node:sqlite`，没有原生依赖。
- 鉴权：自实现 HMAC 签名 cookie（`httpOnly` + `SameSite=Lax`），`(studio)` 路由组统一拦截，API 未登录返回 `401 JSON`，登录失败按 IP 节流（5 次/分钟）。
- OpenAI 调用全部走服务端 Route Handler，浏览器只和同源 `/api/*` 通信。

```
src/
  app/
    (studio)/           需要登录的页面：generate / analyze / calculator / history
    login/              登录页
    api/
      auth/             login / logout / me
      tokens/           MCP 令牌创建 / 列表 / 吊销
      mcp/              MCP 端点（Streamable HTTP，Bearer 令牌）
      stickers/         表情包生成（SSE）+ ZIP 打包
      stickers/skill/   MemeSticker 技能路线（2 张贴纸表 → 12 张）
      models/           /v1/models 目录（5 分钟缓存 + 离线兜底）
      files/            Files API 上传（purpose=vision）
      generate/         生成/编辑，SSE 流式转出过程图与完成事件
      analyze/          视觉分析
      runs/             SQLite 历史 CRUD
      assets/[id]/      本地图片二进制
  lib/
    auth.ts             会话签名、节流、凭据比较
    tokens.ts           MCP 令牌生成、哈希校验、吊销
    mcp.ts              MCP 协议实现（JSON-RPC、工具定义与执行）
    stickers.ts         表情包生成（角色锚点 + 参考图一致性）
    sticker-presets.ts  风格/表情预设（前后端共用）
    zip.ts              零依赖 ZIP 打包
    png.ts              最小 PNG 编解码（切图用）
    sticker-sheet.ts    贴纸表切分 / key 色抠图 / 512 画布标准化
    skills/meme-sticker.ts  按 MemeSticker 技能生成两张贴纸表并切图
    db.ts               node:sqlite schema 与查询
    openai.ts           fetch 封装、错误归一化
    requests.ts         请求体构造（前后端共用）
    vision-tokens.ts    两套 token 公式
    pricing.ts          费用估算
    codegen.ts          cURL / TS / Python 片段生成
    storage.ts          图片落盘与 asset:// 占位
  components/           侧边栏、品牌图标
scripts/
  token-check.ts        文档示例数字自检
  shot.mjs              无依赖 CDP 截图脚本
docs/
  api-notes.md          从官方文档抓下来的请求/响应结构、参数、限制
  FOUNDATION.md         页面开发契约（给并行开发者）
  MCP.md                MCP 接入指南（协议、工具、各客户端配置）
```

## 文档 → 功能对照

| 文档里的内容 | 落在哪 |
| --- | --- |
| Responses API + `image_generation` 工具生成图像 | `/generate` |
| `tools[].model` 选择 GPT Image 模型 | `/generate` 图像模型下拉 |
| 参考图编辑（`input_image` + `action: edit`） | `/generate` 参考图区 |
| `partial_images` 流式过程图 | `/generate` 右侧实时预览 |
| 三种图像输入：URL / Base64 / File ID | `/analyze` 输入区 + `/api/files` |
| `detail` 级别与模型缩放规则 | `/analyze` 选择器 + `/calculator` |
| 基于图像块 / 分片的 token 公式与模型系数 | `/calculator` |
| 30,000 patch 硬拒绝 | `/calculator` 与 `/analyze` 提示 |
| 审核拦截（`moderation_blocked`）与错误处理 | 统一错误卡片 |
| 视觉能力局限性 | `/analyze` 页尾折叠块 |
| 给其他 agent 调用 | `/tokens` + `POST /api/mcp`（见 [docs/MCP.md](docs/MCP.md)） |

## 已验证（真实调用）

| 项 | 结果 |
| --- | --- |
| 生成：`gpt-6.2-astra` + `gpt-image-2.6-sunburst`，1024×1024 / low | HTTP 200，约 19s，PNG 817 KB 落盘，`revised_prompt` 正常返回 |
| 分析：`gpt-6.2-astra`，URL 图片 654×800 / auto | HTTP 200，约 4s，回答正确（`input_tokens=656`、`output_tokens=79`，本地预估 630） |
| 分析：`gpt-5.4-nano`，1024×1024 / auto | HTTP 200，约 6.3s，回答正确，`input_tokens=1250`（本地预估 1229，差异来自提示词） |
| token 公式自检 `npm run check:tokens` | 全部通过（含文档三个工作示例 1229 / 3000 / 2458） |
| MCP：`initialize` / `notifications/initialized` / `tools/list` | 200 / 202 / 6 个工具，protocolVersion 回显正确 |
| MCP：`analyze_image` 真实调用 | 200，6.1s，回答正确（usage 644 / 66） |
| MCP：`generate_image` 真实调用（low/1024） | 200，16.2s，返回 image content（PNG 763 KB），asset 落盘、runId 入库 |
| MCP：`get_asset` / 带令牌取图 / `list_runs` / `list_models` | 全部通过；`/api/assets/<id>` 支持 Bearer 令牌 |
| 表情包：静态 3 张（透明 PNG，low） | 105s 全部成功，RGBA 透明通道正常，ZIP 三张打包校验通过 |
| 表情包：动态 2 张（透明 GIF，4 帧 / 200ms） | 基准图 + 2 张 GIF，GIF89a、512×512、4 帧、palette transparency 正常 |
| 表情包：MCP `generate_sticker_pack` | 2 张静态贴纸，65s 返回 2 个 image content，usage 3,109 token |
| MemeSticker 技能：2 张 3×2 贴纸表 → 12 张 | 93s，两张表 + 12 张 512×512 透明 PNG 全部切出，0 失败 |
| MemeSticker 技能：MCP `skill: "meme-sticker"` | 83s，返回 12 个 image content；ZIP 12 张校验通过 |
| 批量自定义标签 + 自定义风格（逐张，3 张） | 113s，标签「摸鱼/退退退/已读不回」原样出现在贴纸上，自定义风格生效 |
| 批量自定义 12 个标签（技能，2 张表） | 89s，12 张标签全部按自定义文案出图，0 失败 |
| 历史：整包 ZIP（`/api/packs/<packId>/zip`） | 14 个文件（2 张贴纸表 + 12 张切图），ZIP 校验通过 |
| 历史：单条记录 ZIP（`/api/assets/zip`） | 中文文件名正常解码，`摸鱼.png` 等条目正确 |
| 历史：大图灯箱 | 页内预览、上一张/下一张、键盘导航，截图见 `screenshots/history-lightbox.png` |
| MCP：无令牌 / 已吊销令牌 | 401，`reason` 分别为 `missing_token` / `revoked_token` |
| 生产构建 `npm run build` | 成功，20 条路由（6 页面 + 12 个 API + 404 等） |
| 移动端 390px | 导航可横向滑动、面板单列堆叠（见 `screenshots/generate-mobile.png`） |
| 登录 / 401 / 历史 / 资产读取 | 通过 |

## 致谢

- [shanliuling/meme-sticker](https://github.com/shanliuling/meme-sticker)（MIT）：表情包技能的固定生成策略、贴纸表 contract 与切图流程参考；本应用用 TypeScript 复刻了切图部分。

## 已知限制

- **模型版本**：页面里的模型清单来自 `/v1/models`（带文档型号兜底）。文档表格写作 `gpt-6-astra`、代码示例写作 `gpt-6.2-astra`，两个 id 都在下拉里。
- **费用是估算**：文档只给了单价，没有「每尺寸/每质量输出 token」表；费用按真实响应的 `tool_usage.image_gen` token 数折算，单价可编辑。
- **表情包尺寸**：静态贴纸受 API 最小像素预算约束（≥655,360 px，正方形 1024 或 896）；GIF 因帧画布 3840px 上限固定 512 一帧，所以动图分辨率比静态低。
- **MemeSticker 技能**：固定 12 张、贴纸表 1536×1024；切图依赖「纯色 key 背景」，如果模型把 key 色画进了角色/文案，或贴纸越界，会出现边缘残留——技能文档建议的补救就是重生成那一张表。
- **遮罩编辑未做**：文档明确遮罩是提示词驱动、模型不严格遵循形状，v1 用参考图编辑覆盖改图场景。
- **SVG 输出**：工具 schema 接受 `output_format: "svg"`，但文档没有给出 Responses 工具下的 SVG 示例，行为以实际 API 为准。
- **局域网访问**：绑 `0.0.0.0` 意味着同网段设备能访问登录页；请务必改掉默认密码，不要把端口暴露到公网。
- **MCP 认证**：用的是静态 Bearer 令牌（适合本地/内网 agent），没有实现 OAuth 2.1 授权流程；令牌等同于 OpenAI 调用权限，按 agent 分别签发、怀疑泄露立即吊销。
- **MCP 传输**：只做 Streamable HTTP 的请求/响应，不做服务端主动推送的 SSE 流（`GET /api/mcp` 返回 405，客户端会退化，符合规范）。

## 维护命令

```bash
npm run check:tokens                          # 校验 token 公式（文档示例数字）
npm run typecheck                             # tsc --noEmit
npm run build && npm start                    # 生产构建（端口 3100）
node scripts/shot.mjs /tokens screenshots/tokens.png --auth       # 截图
node scripts/shot.mjs /generate screenshots/generate.png --auth
sqlite3 data/app.db 'select count(*) from runs'                   # 看历史条数
```
