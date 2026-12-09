/**
 * Grok（xAI）供应商协议端到端自测：
 *  - 起本地 mock 中转（scripts/mock-rightapi.mjs：/xai/v1/models、/xai/v1/images/generations|edits）
 *  - 用 grok 供应商 env 起 Next dev（独立端口 3214 / 独立 SQLite .tmp/e2e-grok）
 *  - 覆盖：
 *    1) /api/models：grok1 的 mode / asyncTasks=false / supports.transparentBackground=false /
 *       mainlineModels=[] / 模型目录过滤 video 与纯文本 / generationsPath / editsPath
 *    2) /api/generate 无参考图：同步 b64_json → 落盘；mock 收到 model/prompt/n=1/response_format=b64_json/
 *       aspect_ratio/resolution/quality；done.provider / done.grok(aspectRatio,resolution,costUsd) / 历史字段
 *    3) 单参考图编辑：images 一张 data URL → /xai/v1/images/edits 的 image:{url}，不带 images
 *    4) 多参考图编辑：images 两张 data URL → images:[{url}…]（长度 2），不带 image
 *    5) MCP：generate_image(provider=grok1, aspect_ratio, image_size) → meta.provider / meta.grok(resolution=1k) / image content
 *    6) /api/providers：创建 mode=grok 供应商（201 / 掩码 key）→ /api/models 生效 → 删除
 *    7) 能力：/api/analyze 400 provider_mode_mismatch；/api/stickers 400 provider_unsupported
 *    8) 错误路径：prompt 含 FAIL → SSE error（mock xai failure）
 *    9) 收尾：/api/models 与 /api/providers 响应不含明文 key
 *
 * 运行：node scripts/test-grok.mjs
 * 需要：npm install（node_modules/next 存在），端口 3214 / 4110 空闲（可用 E2E_APP_PORT / E2E_MOCK_PORT 覆盖）。
 * 说明：mock 免费，不会调用真实供应商；脚本自行 spawn / 杀掉 Next dev 与 mock，不会长期占用端口。
 *       mock 4110 与其它 E2E 共用，必须顺序运行，不要并发。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { startMockRightApi, PNG_BYTES, MOCK_XAI_KEY } from "./mock-rightapi.mjs";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3214);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4110);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

/** 测试专用 key（只被本地 mock 识别，不是真实凭证；mock key 可以出现在日志里） */
const KEY_XAI = MOCK_XAI_KEY;
const KEY_IMAGES = "test-key-images";
const KEY_DEFAULT = "sk-test-default";
/** 故意不可达：让内置 default 的 OPENAI_* 判离线 */
const OFFLINE_BASE = "http://127.0.0.1:4199/v1";

const TEMP_DIR = path.join(ROOT, ".tmp/e2e-grok");
const DB_FILE = path.join(TEMP_DIR, "app.db");

const GROK_IMAGE_MODEL = "grok-imagine-image-2.0";
const PROMPT = "Grok e2e 文生图";
const EDIT_PROMPT = "Grok e2e 单图编辑";
const MULTI_EDIT_PROMPT = "Grok e2e 多图编辑";
const MCP_PROMPT = "MCP grok";

/** 与 test-images-mode.mjs 一致的图片生成参数（grok 的 aspectRatio / resolution 由 xAI 专用字段透传） */
const BASE_PARAMS = {
  action: "generate",
  size: "1024x1024",
  quality: "medium",
  background: "auto",
  outputFormat: "png",
  outputCompression: 100,
  moderation: "auto",
  partialImages: 0,
};

function readDotEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

const dotenv = readDotEnv(path.join(ROOT, ".env"));
const AUTH_USERNAME = dotenv.AUTH_USERNAME ?? process.env.AUTH_USERNAME ?? "admin";
const AUTH_PASSWORD = dotenv.AUTH_PASSWORD ?? process.env.AUTH_PASSWORD ?? "";
if (!AUTH_PASSWORD) throw new Error("缺少 AUTH_PASSWORD（.env 或环境变量）");

/** 已知测试 key：日志里只打码真实 key；mock 的 key 无需打码（不是凭证） */
const KNOWN_KEYS = [KEY_IMAGES, KEY_DEFAULT];

function redact(text) {
  let out = String(text);
  for (const key of KNOWN_KEYS) out = out.split(key).join("[redacted]");
  return out;
}

function snippet(value, max = 900) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "<空>";
  const safe = redact(text);
  return safe.length > max ? `${safe.slice(0, max)}…（共 ${safe.length} 字符）` : safe;
}

/** 断言序列化后的对象不含明文 key（mock key 也会被检查，用来证明服务端只回掩码） */
function assertNoPlaintextKey(value, keys, label) {
  const text = JSON.stringify(value);
  for (const key of keys) {
    assert.ok(!text.includes(key), `${label} 不应包含完整明文 key（长度 ${key.length}，前缀 ${key.slice(0, 4)}…）`);
  }
}

// 本地 mock 中转（实现见 scripts/mock-rightapi.mjs）
const mock = startMockRightApi(MOCK_PORT);
const seen = mock.state.seen;

function waitFor(check, timeoutMs, label) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const value = await check();
        if (value) return resolve(value);
      } catch {
        /* 还没起来 */
      }
      if (Date.now() - started > timeoutMs) return reject(new Error(`等待超时：${label}`));
      setTimeout(tick, 250);
    };
    void tick();
  });
}

/** 所有 HTTP 请求都带超时，任何一步卡住都会快速失败并给出片段（不含真实 key） */
function request(url, init = {}, timeoutMs = 25_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/** 读一次响应体，返回文本与解析后的 JSON */
async function readBody(res) {
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { text, json };
}

/** 解析 SSE：只取 data: 行，心跳注释与 [DONE] 忽略 */
function parseSse(text) {
  const events = [];
  for (const chunk of String(text).split("\n\n")) {
    const line = chunk.split("\n").find((l) => l.startsWith("data:"));
    if (!line) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    try {
      events.push(JSON.parse(raw));
    } catch {
      /* 忽略坏行 */
    }
  }
  return events;
}

/** done 事件兼容 SSE done / 非流式 JSON */
function pickDone(events, json) {
  const done = events.find((e) => e.type === "done");
  if (done) return done;
  if (json && json.type === "done") return json;
  return null;
}

/** 错误事件兼容 SSE error / 非流式 JSON error */
function pickError(events, json) {
  const evt = events.find((e) => e.type === "error");
  if (evt) return evt;
  if (json && json.error) return { type: "error", error: json.error };
  return null;
}

/** 从 mock 的 state.seen 里找最后一次指定 xAI 端点请求 */
function pickXaiRequest(slice, kind) {
  const pathname = kind === "edits" ? "/xai/v1/images/edits" : "/xai/v1/images/generations";
  return [...slice].reverse().find((r) => r.method === "POST" && r.path === pathname);
}

/** 参考图元素既可能是 {url} 也可能是纯字符串，统一取 url 字符串 */
function refUrl(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof value.url === "string") return value.url;
  return null;
}

async function main() {
  const watchdog = setTimeout(() => {
    console.error("\n❌ 总体超时（300s），测试中止（不留下 Next dev / mock）");
    process.exit(1);
  }, 300_000);
  watchdog.unref?.();

  try {
    await mock.listen();
  } catch (err) {
    console.error(`\n❌ mock 无法监听 ${MOCK}（可能与其它 E2E 并发，4110 共用）：${err instanceof Error ? err.message : err}`);
    console.error("   请等其它 E2E 结束后顺序运行：node scripts/test-grok.mjs");
    process.exit(1);
  }
  console.log(`[mock] listening on ${MOCK}`);

  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  const env = {
    ...process.env,
    // 测试用进程环境变量覆盖项目 .env（否则会读到真实 key/供应商配置）
    PIXSMITH_ENV_OVERRIDE: "1",

    // 内置 default：images 模式指向 mock（在线，但不用于本测试），OPENAI_* 指向不可达端点
    IMAGE_API_MODE: "images",
    IMAGE_API_BASE: `${MOCK}/v1`,
    IMAGE_API_KEY: KEY_IMAGES,
    OPENAI_API_BASE: OFFLINE_BASE,
    OPENAI_API_KEY: KEY_DEFAULT,
    IMAGE_API_POLL_MS: "150",
    IMAGE_API_TIMEOUT_MS: "8000",

    // Grok 供应商：xAI 官方 Images API（同步 b64_json）
    IMAGE_PROVIDERS: "grok1",
    IMAGE_PROVIDER_GROK1_MODE: "grok",
    IMAGE_PROVIDER_GROK1_LABEL: "Grok 官方",
    IMAGE_PROVIDER_GROK1_BASE: `${MOCK}/xai/v1`,
    IMAGE_PROVIDER_GROK1_KEY: KEY_XAI,
    IMAGE_PROVIDER_GROK1_MODELS: GROK_IMAGE_MODEL,

    DB_PATH: ".tmp/e2e-grok/app.db",
    IMAGE_DIR: ".tmp/e2e-grok/images",
  };
  const nextBin = path.join(ROOT, "node_modules/next/dist/bin/next");
  const app = spawn(process.execPath, [nextBin, "dev", "-H", "127.0.0.1", "-p", String(APP_PORT)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let appLog = "";
  app.stdout.on("data", (d) => {
    appLog += d.toString();
    if (process.env.E2E_VERBOSE) process.stdout.write(`[app] ${d}`);
  });
  app.stderr.on("data", (d) => {
    appLog += d.toString();
    if (process.env.E2E_VERBOSE) process.stderr.write(`[app] ${d}`);
  });
  const stop = () => {
    try {
      app.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    void mock.close();
  };

  try {
    await waitFor(async () => {
      const res = await request(`${APP}/login`, {}, 3000);
      return res.status === 200;
    }, 120_000, "Next dev server 启动");

    // 登录拿会话 cookie
    const login = await request(`${APP}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: AUTH_USERNAME, password: AUTH_PASSWORD }),
    });
    const loginBody = await readBody(login);
    assert.equal(login.status, 200, `登录失败：${login.status} ${snippet(loginBody.text)}`);
    const cookie = (login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""])
      .map((c) => c.split(";")[0])
      .filter(Boolean)
      .join("; ");
    assert.ok(cookie, "登录没有拿到 cookie");
    const authed = (init = {}) => ({
      ...init,
      headers: { "content-type": "application/json", cookie, ...(init.headers ?? {}) },
    });

    async function postGenerate(payload, timeoutMs = 120_000) {
      const res = await request(
        `${APP}/api/generate`,
        authed({ method: "POST", body: JSON.stringify({ stream: true, ...payload }) }),
        timeoutMs,
      );
      const { text, json } = await readBody(res);
      return {
        res,
        status: res.status,
        contentType: res.headers.get("content-type") ?? "",
        text,
        json,
        events: parseSse(text),
      };
    }

    async function postJson(pathname, payload, timeoutMs = 30_000) {
      const res = await request(
        `${APP}${pathname}`,
        authed({ method: "POST", body: JSON.stringify(payload) }),
        timeoutMs,
      );
      const { text, json } = await readBody(res);
      return { res, status: res.status, text, json };
    }

    /** 断言 done.asset 可下载为 PNG 且非空 */
    async function assertAssetPng(done, label) {
      assert.ok(
        typeof done.asset?.url === "string" && done.asset.url.startsWith("/api/assets/"),
        `${label} 的 done.asset 应是本地资产：${snippet(done.asset)}`,
      );
      const asset = await request(`${APP}${done.asset.url}`, { headers: { cookie } }, 10_000);
      assert.equal(asset.status, 200, `${label} 的 done.asset 应可下载：${asset.status}`);
      assert.equal(asset.headers.get("content-type"), "image/png", `${label} 的资产 content-type 应为 image/png`);
      assert.ok((await asset.arrayBuffer()).byteLength > 0, `${label} 的生成图片应非空`);
    }

    const pngDataUrl = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
    const genParams = {
      ...BASE_PARAMS,
      imageModel: GROK_IMAGE_MODEL,
      aspectRatio: "16:9",
      resolution: "1k",
    };

    // ---------------------------------------------------------------- 1) /api/models
    const modelsRes = await request(`${APP}/api/models`, authed({ method: "GET" }));
    const modelsBody = await readBody(modelsRes);
    assert.equal(modelsRes.status, 200, `/api/models 返回 ${modelsRes.status}：${snippet(modelsBody.text)}`);
    const models = modelsBody.json;
    assert.ok(models && Array.isArray(models.providers), `/api/models 应有 providers 数组：${snippet(models)}`);
    const grok1 = models.providers.find((p) => p?.id === "grok1");
    assert.ok(grok1, `/api/models 应包含 grok1：${snippet(models.providers.map((p) => p?.id))}`);
    assert.equal(grok1.mode, "grok", `grok1.mode 应为 grok：${snippet(grok1)}`);
    assert.equal(grok1.label, "Grok 官方", `label 应保留 env 配置：${snippet(grok1.label)}`);
    assert.equal(grok1.online, true, `grok1 应在线（mock /xai/v1/models）：${snippet(grok1)}`);
    assert.equal(grok1.asyncTasks, false, `grok 是同步协议，asyncTasks 应为 false：${snippet(grok1.asyncTasks)}`);
    assert.equal(
      grok1.supports?.transparentBackground,
      false,
      `grok 不支持透明背景：${snippet(grok1.supports)}`,
    );
    assert.ok(
      Array.isArray(grok1.mainlineModels) && grok1.mainlineModels.length === 0,
      `grok 供应商的 mainlineModels 应为空数组：${snippet(grok1.mainlineModels)}`,
    );
    assert.ok(
      Array.isArray(grok1.models) && grok1.models.includes(GROK_IMAGE_MODEL),
      `grok1.models 应含 ${GROK_IMAGE_MODEL}：${snippet(grok1.models)}`,
    );
    assert.ok(
      grok1.models.includes("grok-imagine-image"),
      `grok1.models 应含探测到的 grok-imagine-image：${snippet(grok1.models)}`,
    );
    assert.ok(
      !grok1.models.includes("grok-imagine-video-1.5"),
      `grok1.models 不应包含视频模型 grok-imagine-video-1.5：${snippet(grok1.models)}`,
    );
    assert.ok(
      !grok1.models.includes("grok-4.7"),
      `grok1.models 不应包含纯文本模型 grok-4.7：${snippet(grok1.models)}`,
    );
    assert.equal(grok1.generationsPath, "/images/generations", `generationsPath 应为 /images/generations：${snippet(grok1.generationsPath)}`);
    assert.equal(grok1.editsPath, "/images/edits", `editsPath 应为 /images/edits：${snippet(grok1.editsPath)}`);
    assertNoPlaintextKey(models, [KEY_XAI, KEY_IMAGES, KEY_DEFAULT], "/api/models 响应");
    console.log("[ok] /api/models：grok1 mode=grok / sync / 不支持透明 / mainlineModels=[] / 模型过滤 video·文本 / 路径");

    // ---------------------------------------------------------------- 2) 无参考图生成
    const beforeGen = seen.length;
    const gen = await postGenerate({
      provider: "grok1",
      model: "grok-any",
      prompt: PROMPT,
      images: [],
      params: genParams,
    });
    assert.equal(gen.status, 200, `grok 生成返回 ${gen.status}：${snippet(gen.text)}`);
    assert.ok(gen.events.some((e) => e.type === "start"), `应有 start 事件：${snippet(gen.text)}`);
    const genDone = pickDone(gen.events, gen.json);
    assert.ok(genDone, `缺少 done 事件：${snippet(gen.text)}`);
    assert.equal(genDone.status, "completed", `done.status 应为 completed：${snippet(genDone.status)}`);
    assert.equal(genDone.provider?.id, "grok1", `done.provider.id 应为 grok1：${snippet(genDone.provider)}`);
    assert.equal(genDone.grok?.aspectRatio, "16:9", `done.grok.aspectRatio 应为 16:9：${snippet(genDone.grok)}`);
    assert.equal(genDone.grok?.resolution, "1k", `done.grok.resolution 应为 1k：${snippet(genDone.grok)}`);
    assert.equal(typeof genDone.grok?.costUsd, "number", `done.grok.costUsd 应为数字：${snippet(genDone.grok)}`);
    assert.ok(
      Math.abs(genDone.grok.costUsd - 0.04) < 0.001,
      `done.grok.costUsd 应约为 0.04（cost_in_usd_ticks/1e10）：${snippet(genDone.grok)}`,
    );
    await assertAssetPng(genDone, "grok 文生图");

    const genSeen = seen.slice(beforeGen);
    const genReq = pickXaiRequest(genSeen, "generations");
    assert.ok(genReq, `mock 没收到 /xai/v1/images/generations：${snippet(genSeen.map((r) => r.path))}`);
    assert.equal(genReq.auth, `Bearer ${KEY_XAI}`, `grok1 应使用自己的 key：${snippet(genReq.auth)}`);
    assert.equal(genReq.body?.model, GROK_IMAGE_MODEL, `body.model 应为 ${GROK_IMAGE_MODEL}：${snippet(genReq.body)}`);
    assert.equal(genReq.body?.prompt, PROMPT, `body.prompt 应是 prompt：${snippet(genReq.body?.prompt)}`);
    assert.equal(genReq.body?.n, 1, `body.n 应为 1：${snippet(genReq.body?.n)}`);
    assert.equal(
      genReq.body?.response_format,
      "b64_json",
      `body.response_format 应为 b64_json：${snippet(genReq.body?.response_format)}`,
    );
    assert.equal(genReq.body?.aspect_ratio, "16:9", `body.aspect_ratio 应为 16:9：${snippet(genReq.body?.aspect_ratio)}`);
    assert.equal(genReq.body?.resolution, "1k", `body.resolution 应为 1k：${snippet(genReq.body?.resolution)}`);
    assert.equal(genReq.body?.quality, "medium", `body.quality 应为 medium：${snippet(genReq.body?.quality)}`);

    const runRes = await request(`${APP}/api/runs/${genDone.runId}`, { headers: { cookie } });
    assert.equal(runRes.status, 200, `GET /api/runs/${genDone.runId} 返回 ${runRes.status}`);
    const run = await runRes.json();
    assert.equal(run.request?._provider, "grok1", `历史 request._provider 应为 grok1：${snippet(run.request)}`);
    assert.equal(run.request?._model, GROK_IMAGE_MODEL, `历史 request._model 应为 ${GROK_IMAGE_MODEL}：${snippet(run.request)}`);
    assert.equal(run.response?.provider, "grok1", `历史 response.provider 应为 grok1：${snippet(run.response)}`);
    console.log("[ok] 文生图：b64_json 落盘 / body 参数（model·prompt·n·response_format·aspect_ratio·resolution·quality）/ done.grok / 历史字段");

    // ---------------------------------------------------------------- 3) 单参考图编辑
    const beforeEdit1 = seen.length;
    const edit1 = await postGenerate({
      provider: "grok1",
      model: "grok-any",
      prompt: EDIT_PROMPT,
      images: [{ kind: "data", dataUrl: pngDataUrl }],
      params: genParams,
    });
    assert.equal(edit1.status, 200, `单图编辑返回 ${edit1.status}：${snippet(edit1.text)}`);
    const edit1Done = pickDone(edit1.events, edit1.json);
    assert.ok(edit1Done, `单图编辑缺少 done 事件：${snippet(edit1.text)}`);
    assert.equal(edit1Done.status, "completed", `单图编辑 done.status 应为 completed：${snippet(edit1Done.status)}`);
    await assertAssetPng(edit1Done, "grok 单图编辑");
    const edit1Seen = seen.slice(beforeEdit1);
    const edit1Req = pickXaiRequest(edit1Seen, "edits");
    assert.ok(edit1Req, `单图编辑没请求 /xai/v1/images/edits：${snippet(edit1Seen.map((r) => r.path))}`);
    assert.equal(edit1Req.body?.prompt, EDIT_PROMPT, `编辑 body.prompt 应是 prompt：${snippet(edit1Req.body?.prompt)}`);
    assert.ok(edit1Req.body?.image, `单图编辑应带 body.image：${snippet(edit1Req.body)}`);
    assert.equal(refUrl(edit1Req.body.image), pngDataUrl, `body.image 应是 {url:dataUrl}（或等价字符串）：${snippet(edit1Req.body.image)}`);
    assert.equal(edit1Req.body?.images, undefined, `单图编辑不应带 body.images：${snippet(edit1Req.body?.images)}`);
    console.log("[ok] 单图编辑：/xai/v1/images/edits + body.image:{url:dataUrl}，无 body.images");

    // ---------------------------------------------------------------- 4) 多参考图编辑
    const beforeEdit2 = seen.length;
    const edit2 = await postGenerate({
      provider: "grok1",
      model: "grok-any",
      prompt: MULTI_EDIT_PROMPT,
      images: [
        { kind: "data", dataUrl: pngDataUrl },
        { kind: "data", dataUrl: pngDataUrl },
      ],
      params: genParams,
    });
    assert.equal(edit2.status, 200, `多图编辑返回 ${edit2.status}：${snippet(edit2.text)}`);
    const edit2Done = pickDone(edit2.events, edit2.json);
    assert.ok(edit2Done, `多图编辑缺少 done 事件：${snippet(edit2.text)}`);
    assert.equal(edit2Done.status, "completed", `多图编辑 done.status 应为 completed：${snippet(edit2Done.status)}`);
    await assertAssetPng(edit2Done, "grok 多图编辑");
    const edit2Seen = seen.slice(beforeEdit2);
    const edit2Req = pickXaiRequest(edit2Seen, "edits");
    assert.ok(edit2Req, `多图编辑没请求 /xai/v1/images/edits：${snippet(edit2Seen.map((r) => r.path))}`);
    const multiImages = edit2Req.body?.images;
    assert.ok(Array.isArray(multiImages), `多图编辑应带 body.images 数组：${snippet(edit2Req.body)}`);
    assert.equal(multiImages.length, 2, `body.images 长度应为 2：${snippet(multiImages)}`);
    for (const item of multiImages) {
      assert.equal(refUrl(item), pngDataUrl, `body.images 元素应是含 url 的引用：${snippet(item)}`);
    }
    assert.equal(edit2Req.body?.image, undefined, `多图编辑不应带 body.image：${snippet(edit2Req.body?.image)}`);
    console.log("[ok] 多图编辑：/xai/v1/images/edits + body.images:[{url}…]（长度 2），无 body.image");

    // ---------------------------------------------------------------- 5) MCP
    const tokenRes = await request(
      `${APP}/api/tokens`,
      authed({ method: "POST", body: JSON.stringify({ name: "e2e-grok" }) }),
    );
    const tokenBodyRaw = await readBody(tokenRes);
    assert.ok([200, 201].includes(tokenRes.status), `创建令牌失败：${tokenRes.status} ${snippet(tokenBodyRaw.text)}`);
    const tokenBody = tokenBodyRaw.json ?? {};
    const token = tokenBody.token;
    const tokenId = tokenBody.tokenRecord?.id;
    assert.ok(typeof token === "string" && token.length > 0, `没有拿到 MCP 令牌：${snippet(tokenBody)}`);
    try {
      let rpcId = 0;
      async function rpc(method, params) {
        rpcId += 1;
        const res = await request(
          `${APP}/api/mcp`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
          },
          30_000,
        );
        const { text, json } = await readBody(res);
        return { status: res.status, text, json };
      }

      const init = await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "e2e-grok", version: "1.0.0" },
      });
      assert.equal(init.status, 200, `MCP initialize 返回 ${init.status}：${snippet(init.text)}`);
      assert.equal(init.json?.result?.serverInfo?.name, "pixsmith", `initialize serverInfo 不对：${snippet(init.json)}`);

      const beforeMcp = seen.length;
      const call = await rpc("tools/call", {
        name: "generate_image",
        arguments: {
          provider: "grok1",
          prompt: MCP_PROMPT,
          model: GROK_IMAGE_MODEL,
          aspect_ratio: "1:1",
          image_size: "1K",
        },
      });
      const result = call.json?.result;
      assert.ok(result, `MCP generate_image 没有 result：${snippet(call.text)}`);
      assert.ok(!result.isError, `MCP generate_image 不应返回错误：${snippet(result.content ?? result)}`);
      const contents = Array.isArray(result.content) ? result.content : [];
      assert.ok(
        contents.some((c) => c?.type === "image"),
        `MCP 结果应包含 image content：${snippet(contents.map((c) => c?.type))}`,
      );
      const textBlock = contents.find((c) => c?.type === "text");
      assert.ok(textBlock, `MCP 结果缺少 text content：${snippet(contents)}`);
      let meta = null;
      try {
        meta = JSON.parse(textBlock.text);
      } catch {
        meta = null;
      }
      assert.ok(meta && typeof meta === "object", `MCP 的 text 应是 JSON：${snippet(textBlock.text)}`);
      assert.equal(meta.provider?.id, "grok1", `MCP meta.provider.id 应为 grok1：${snippet(meta.provider)}`);
      assert.ok(meta.grok && typeof meta.grok === "object", `MCP meta.grok 应存在：${snippet(meta.grok)}`);
      assert.equal(meta.grok.resolution, "1k", `MCP meta.grok.resolution 应为 1k：${snippet(meta.grok)}`);
      const mcpSeen = seen.slice(beforeMcp);
      const mcpReq = pickXaiRequest(mcpSeen, "generations");
      assert.ok(mcpReq, `MCP 生成应请求 /xai/v1/images/generations：${snippet(mcpSeen.map((r) => r.path))}`);
      assert.equal(mcpReq.auth, `Bearer ${KEY_XAI}`, `MCP 生成应使用 grok1 的 key：${snippet(mcpReq.auth)}`);
      assert.equal(mcpReq.body?.aspect_ratio, "1:1", `MCP body.aspect_ratio 应为 1:1：${snippet(mcpReq.body?.aspect_ratio)}`);
      assert.equal(mcpReq.body?.resolution, "1k", `MCP body.resolution 应为 1k：${snippet(mcpReq.body?.resolution)}`);
      assert.equal(mcpReq.body?.model, GROK_IMAGE_MODEL, `MCP body.model 应为 ${GROK_IMAGE_MODEL}：${snippet(mcpReq.body?.model)}`);
      console.log("[ok] MCP：generate_image(provider=grok1, aspect_ratio=1:1, image_size=1K) → mock 参数正确 / meta.grok / image content");
    } finally {
      if (tokenId) {
        await request(`${APP}/api/tokens/${tokenId}`, authed({ method: "DELETE" })).catch(() => {});
      }
    }

    // ---------------------------------------------------------------- 6) /api/providers 创建 / 删除 grok 供应商
    const createRes = await request(
      `${APP}/api/providers`,
      authed({
        method: "POST",
        body: JSON.stringify({
          label: "Grok 新增",
          mode: "grok",
          base: `${MOCK}/xai/v1`,
          apiKey: KEY_XAI,
          models: [GROK_IMAGE_MODEL],
        }),
      }),
    );
    const createBody = await readBody(createRes);
    assert.equal(createRes.status, 201, `创建 grok 供应商返回 ${createRes.status}：${snippet(createBody.text)}`);
    const created = createBody.json;
    assert.ok(created?.provider, `创建响应应有 provider：${snippet(created)}`);
    const newId = created.provider.id;
    assert.match(String(newId), /^pv_/, `新建供应商 id 应形如 pv_：${snippet(newId)}`);
    assert.equal(created.provider.label, "Grok 新增");
    assert.equal(created.provider.mode, "grok", `provider.mode 应为 grok：${snippet(created.provider)}`);
    assert.equal(created.provider.keySet, true, `新建供应商应有 key：${snippet(created.provider)}`);
    assert.ok(
      typeof created.provider.keyMasked === "string" && created.provider.keyMasked.length > 0,
      `应有 keyMasked：${snippet(created.provider)}`,
    );
    assert.ok(
      !String(created.provider.keyMasked).includes(KEY_XAI),
      `keyMasked 不得含完整 key：${snippet(created.provider.keyMasked)}`,
    );
    assertNoPlaintextKey(created, [KEY_XAI, KEY_IMAGES, KEY_DEFAULT], "创建 grok 供应商响应");

    const modelsAfterCreate = await readBody(await request(`${APP}/api/models`, authed({ method: "GET" })));
    const newProvider = modelsAfterCreate.json?.providers?.find((p) => p?.id === newId);
    assert.ok(
      newProvider,
      `/api/models 应出现新建 grok 供应商：${snippet(modelsAfterCreate.json?.providers?.map((p) => p?.id))}`,
    );
    assert.equal(newProvider.mode, "grok", `新供应商 mode 应为 grok：${snippet(newProvider)}`);
    assert.ok(
      Array.isArray(newProvider.models) && newProvider.models.includes(GROK_IMAGE_MODEL),
      `新供应商 models 应含 ${GROK_IMAGE_MODEL}：${snippet(newProvider.models)}`,
    );
    assertNoPlaintextKey(modelsAfterCreate.json, [KEY_XAI, KEY_IMAGES, KEY_DEFAULT], "创建后 /api/models 响应");

    const deleteRes = await request(`${APP}/api/providers/${newId}`, authed({ method: "DELETE" }));
    const deleteBody = await readBody(deleteRes);
    assert.equal(deleteRes.status, 200, `DELETE grok 供应商返回 ${deleteRes.status}：${snippet(deleteBody.text)}`);
    assert.equal(deleteBody.json?.ok, true, `DELETE 应返回 ok:true：${snippet(deleteBody.json)}`);
    const modelsAfterDelete = await readBody(await request(`${APP}/api/models`, authed({ method: "GET" })));
    assert.ok(
      !modelsAfterDelete.json?.providers?.some((p) => p?.id === newId),
      `删除后 /api/models 不应再含该供应商：${snippet(modelsAfterDelete.json?.providers?.map((p) => p?.id))}`,
    );
    console.log("[ok] /api/providers：创建 mode=grok（201 / 掩码 key）→ /api/models 生效 → 删除清理");

    // ---------------------------------------------------------------- 7) 能力：analyze / stickers 的 provider gating
    const analyzeGrok = await postJson("/api/analyze", {
      provider: "grok1",
      model: "gpt-6.2-astra",
      prompt: "这张图里是什么",
      detail: "auto",
      images: [{ kind: "data", dataUrl: pngDataUrl }],
    });
    assert.equal(analyzeGrok.status, 400, `analyze 指定 grok 应返回 400：${snippet(analyzeGrok.text)}`);
    assert.equal(
      analyzeGrok.json?.error?.code,
      "provider_mode_mismatch",
      `analyze + grok 的 error.code 应为 provider_mode_mismatch：${snippet(analyzeGrok.json)}`,
    );
    const stickersGrok = await postJson("/api/stickers", {
      provider: "grok1",
      character: "橘猫",
      expressions: ["happy"],
      mode: "static",
    });
    assert.equal(stickersGrok.status, 400, `stickers 指定 grok 应返回 400：${snippet(stickersGrok.text)}`);
    assert.equal(
      stickersGrok.json?.error?.code,
      "provider_unsupported",
      `stickers + grok 的 error.code 应为 provider_unsupported：${snippet(stickersGrok.json)}`,
    );
    console.log("[ok] 能力：analyze 拒绝 grok（provider_mode_mismatch）/ stickers 拒绝 grok（不支持透明背景 provider_unsupported）");

    // ---------------------------------------------------------------- 8) 错误路径：prompt 含 FAIL → mock 500 → SSE error
    const fail = await postGenerate({
      provider: "grok1",
      model: "grok-any",
      prompt: "FAIL grok 错误路径",
      images: [],
      params: genParams,
    });
    const failErr = pickError(fail.events, fail.json);
    assert.ok(failErr, `prompt 含 FAIL 应返回 error：${snippet(fail.text)}`);
    const failMsg = String(failErr.error?.message ?? failErr.message ?? "");
    assert.ok(
      failMsg.includes("mock xai failure"),
      `错误消息应包含上游 mock xai failure（允许带归一化前缀）：${snippet(failMsg)}`,
    );
    console.log(`[ok] 错误路径：prompt 含 FAIL → SSE error（${failMsg.slice(0, 120)}）`);

    // ---------------------------------------------------------------- 9) 收尾：接口无明文 key
    const finalModels = await readBody(await request(`${APP}/api/models`, authed({ method: "GET" })));
    assert.ok(finalModels.json, `/api/models 最终应返回 JSON：${snippet(finalModels.text)}`);
    assertNoPlaintextKey(finalModels.json, [KEY_XAI, KEY_IMAGES, KEY_DEFAULT], "最终 /api/models 响应");
    const finalProviders = await readBody(await request(`${APP}/api/providers`, authed({ method: "GET" })));
    assert.ok(finalProviders.json, `/api/providers 最终应返回 JSON：${snippet(finalProviders.text)}`);
    assertNoPlaintextKey(finalProviders.json, [KEY_XAI, KEY_IMAGES, KEY_DEFAULT], "最终 /api/providers 响应");
    for (const p of finalProviders.json?.providers ?? []) {
      assert.ok(
        !String(p?.keyMasked ?? "").includes(KEY_XAI),
        `provider ${p?.id} 的 keyMasked 不得含完整 key：${snippet(p?.keyMasked)}`,
      );
    }
    console.log("[ok] 收尾：/api/models 与 /api/providers 响应均不含明文 key");

    console.log("\n全部通过 ✅");
  } catch (err) {
    console.error("\n❌ 失败：", err instanceof Error ? err.message : err);
    console.error("\n--- dev server 日志尾部 ---\n" + appLog.slice(-4000));
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    await new Promise((resolve) => {
      app.once("exit", resolve);
      stop();
      setTimeout(resolve, 5000);
    });
  }
}

await main();
