<div align="center">

<img src="docs/brand/logo.png" width="116" alt="PixSmith logo" />

# PixSmith · 像素匠

**OpenAI Responses API 图像工作台** —— 生成、看图、估费、做表情包，并通过 MCP 把同一套能力交给其他 agent。

[![Next.js](https://img.shields.io/badge/Next.js-15-black?logo=nextdotjs)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-8b8cff)](docs/MCP.md)
[![License](https://img.shields.io/badge/License-MIT-59d6c4)](LICENSE)
[![GitHub](https://img.shields.io/badge/GitHub-imlinhanchao%2Fpix--smith-181717?logo=github)](https://github.com/imlinhanchao/pix-smith)
[![CI](https://github.com/imlinhanchao/pix-smith/actions/workflows/ci.yml/badge.svg)](https://github.com/imlinhanchao/pix-smith/actions/workflows/ci.yml)

`pix`（像素）+ `smith`（工匠）：一个把 [《图像与视觉》](https://developers.openai.com/zh-Hans/api/docs/guides/images-vision?api-mode=responses) 文档真正跑起来的工坊。

仓库：<https://github.com/imlinhanchao/pix-smith>

</div>

---

## 亮点

- **四块工作区**：生成/编辑、视觉分析、Token 与费用估算、历史记录，外加**表情包工坊**。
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

## 功能

| 能力 | 说明 |
| --- | --- |
| 生成 / 编辑图像 | `tools:[{type:"image_generation"}]`；参考图、`size`/`quality`/`background`/`output_format`、GIF 帧参数、`partial_images` 流式过程图；结果带 `revised_prompt`、usage、费用估算与等价代码 |
| 视觉分析 | URL / Base64 data URL / Files API `file_id` 三种输入，1–4 张图，`detail` 按模型能力禁用，返回回答、usage、视觉 token 预估明细 |
| Token / 费用估算 | 两套公式逐步展开（像素上限 → patch → 预算缩放 → 硬上限 → 模型系数），费用按可编辑单价折算 |
| 表情包工坊 | 逐张生成（透明 PNG / GIF 动图）或 MemeSticker 技能（12 张 512 透明 PNG），支持批量自定义风格与表情标签、整包 ZIP |
| 历史记录 | SQLite 全量记录，筛选/搜索/分页、请求与响应 JSON、页内大图灯箱、单条与整包 ZIP 下载 |
| MCP 服务 | 7 个工具：`generate_image`、`generate_sticker_pack`、`analyze_image`、`estimate_vision_tokens`、`list_models`、`get_asset`、`list_runs` |
| 登录鉴权 | 单账号（`.env`）、HMAC 签名 httpOnly cookie、登录失败节流、API 401 JSON |

## 快速开始

**要求**：Node.js ≥ 22（使用内置 `node:sqlite`），一个可用的 OpenAI API key。

```bash
git clone https://github.com/imlinhanchao/pix-smith.git && cd pix-smith
npm install
cp .env.example .env      # 按注释填好内部变量
npm run dev               # http://localhost:3100
```

首次启动会自动创建 `data/app.db` 与 `data/images/`。浏览器打开 <http://127.0.0.1:3100>，用 `.env` 里的账号登录。

生产模式：

```bash
npm run build && npm start
```

### 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `OPENAI_API_KEY` | ✅ | 服务端专用，绝不下发浏览器；兼容旧的 `KEY` 变量名 |
| `OPENAI_API_BASE` |  | 默认 `https://api.openai.com/v1`；使用代理时改这里（**不会**读取 shell 里的 `OPENAI_BASE_URL`） |
| `AUTH_USERNAME` | ✅ | 登录用户名 |
| `AUTH_PASSWORD` | ✅ | 登录密码（**部署前务必修改**） |
| `AUTH_SECRET` | ✅ | 会话 cookie 的 HMAC 签名密钥，泄露等于泄露登录态 |
| `SESSION_DAYS` |  | 会话有效期，默认 7 天 |
| `DB_PATH` / `IMAGE_DIR` |  | 默认 `data/app.db` / `data/images` |

> `.env`、`data/`、`.next/`、`.tmp/` 均已被 `.gitignore` 排除；仓库里只保留不含真实密钥的 [.env.example](.env.example)。

## 页面

| 路由 | 作用 |
| --- | --- |
| `/generate` | 生成 / 编辑图像 |
| `/stickers` | 表情包工坊（逐张 / MemeSticker 技能） |
| `/analyze` | 视觉分析 |
| `/calculator` | Token 与费用估算 |
| `/tokens` | MCP 令牌管理与接入片段 |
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
    (studio)/                 需登录的页面：generate / stickers / analyze / calculator / tokens / history
    login/                    登录页
    api/
      generate/               生成，SSE 转发过程图
      stickers/               逐张表情包（SSE）+ skill 路线 + ZIP
      analyze/  files/        视觉分析、Files API 上传
      models/                 模型目录（5 分钟缓存 + 离线兜底）
      runs/  assets/  packs/  历史、图片二进制、整包 ZIP
      mcp/                    MCP 端点（JSON-RPC over Streamable HTTP）
      tokens/                 MCP 令牌签发 / 吊销
  lib/
    auth.ts tokens.ts         会话与令牌
    db.ts                     node:sqlite schema（runs / assets / api_tokens）
    openai.ts requests.ts     调用封装与请求构造（前后端共用）
    vision-tokens.ts pricing.ts   文档公式与计费
    mcp.ts                    MCP 协议与工具实现
    stickers.ts sticker-sheet.ts png.ts zip.ts   表情包生成、切图、打包
    skills/meme-sticker.ts    MemeSticker 技能流水线
    storage.ts codegen.ts     资产落盘、代码片段
  components/                 侧边栏、品牌图标、复制按钮
docs/                         接入与实现文档、品牌资源
scripts/                      token 公式自检、无依赖 CDP 截图
```

- **请求链路**：浏览器 → 同源 `/api/*` → 服务端注入 key → OpenAI；密钥不经过前端。
- **数据**：元数据进 SQLite，图片落盘 `data/images/`；删除记录会同步删除文件。
- **鉴权**：`(studio)` 路由组在服务端校验会话，API 未登录一律 401。

## 常用脚本

```bash
npm run dev            # 开发模式，:3100
npm run build          # 生产构建
npm start              # 生产模式，:3100
npm run typecheck      # tsc --noEmit
npm run check:tokens   # 用文档示例校验 token 公式（1229 / 3000 / 2458）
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
| MCP | 握手/工具列表/生成/分析/取图/整包下载全部通过，吊销后 401 |
| 生产构建 | 通过（6 页面 + 14 个 API 路由） |

## 已知限制

- **费用是估算**：文档未给「每尺寸/每质量输出 token」表，费用按真实 `tool_usage` token × 可编辑单价折算。
- **遮罩编辑未做**：文档明确遮罩是提示词驱动，v1 用参考图编辑覆盖改图。
- **表情包尺寸**：静态贴纸受最小像素预算约束（≥655,360 px）；GIF 受 3840 px 帧画布限制，固定 512 一帧。
- **MemeSticker 切图**：依赖纯色 key 背景，若模型把 key 色画进主体或贴纸越界，需要重生成该张表。
- **MCP 认证**：静态 Bearer 令牌，未实现 OAuth 2.1；令牌等于 OpenAI 调用权限，按 agent 分别签发。
- **局域网访问**：默认绑 `0.0.0.0`，请改掉默认密码，不要直接暴露公网。

## 文档

| 文件 | 内容 |
| --- | --- |
| [docs/MCP.md](docs/MCP.md) | MCP 协议、工具参数、客户端配置、排错 |
| [docs/api-notes.md](docs/api-notes.md) | 从官方文档整理的请求/响应结构、参数、限制（实现依据） |
| [docs/FOUNDATION.md](docs/FOUNDATION.md) | 页面开发契约（接口、CSS 类、文件归属） |
| [docs/reference/](docs/reference/) | 抓取的官方文档 Markdown 原文 |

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
