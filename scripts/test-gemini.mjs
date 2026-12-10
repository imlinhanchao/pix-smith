/**
 * Gemini（Nano Banana）供应商协议端到端自测（兼容中转 relay flavor）：
 *  - 起本地 mock 中转（scripts/mock-rightapi.mjs：/v1beta/models、:generateContent、/v1/tasks 轮询）
 *  - 用 gemini 供应商 env 起 Next dev（独立端口 3213 / 独立 SQLite .tmp/e2e-gemini）
 *  - 覆盖：
 *    1) /api/models：gemini1 的 mode / geminiFlavor=relay / asyncTasks / supports / 模型目录与过滤 / generationsPath
 *    2) /api/generate 无参考图：async:true 提交、contents.parts[0].text、imageConfig 透传、responseModalities 含 IMAGE、
 *       轮询 candidates → 下载落盘、done.provider / done.gemini、历史 request._provider / _model
 *    3) /api/generate 参考图 data URL：contents.parts 里 inline_data（mime_type + 纯 base64）
 *    3b) 官方直连（flavor=google）：分层 SVG（imageConfig.task / thinking 大写 / SVG+CSP / 历史剥签名）\n *    3c) 图层分解：注册层提示词 / 1 张输入图 / 3 张混合 mime 资产 / z 序保持\n *    3d) 交错图文：parts 顺序保留 / done.text 汇总 / 多图资产\n *    3e) 能力门控：中转 provider_unsupported / 非 NB3 model_unsupported / 缺图 invalid_image_count\n *    4) MCP：令牌 → initialize → generate_image(provider/aspect_ratio/image_size) → list_models
 *    5) /api/providers：创建 mode=gemini 供应商（201 / geminiFlavor=relay / 掩码 key）→ /api/models 生效 → 删除
 *    6) 错误路径：prompt 含 FAIL → SSE error（mock gemini failure）
 *    6b) 能力置灰：analyze 拒绝 gemini（仅 responses）；stickers 静态可走 gemini、animated 拒绝；
 *        skill 拒绝 gemini；三个接口的未知 provider 都 400 unknown_provider
 *    7) 收尾：/api/models 与 /api/providers 响应不含明文 key
 *
 * 运行：node scripts/test-gemini.mjs
 * 需要：npm install（node_modules/next 存在），端口 3213 / 4110 空闲（可用 E2E_APP_PORT / E2E_MOCK_PORT 覆盖）。
 * 说明：mock 免费，不会调用真实供应商；脚本自行 spawn / 杀掉 Next dev 与 mock，不会长期占用端口。
 *       mock 4110 与其它 E2E 共用，必须顺序运行，不要并发。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { startMockRightApi, PNG_BYTES, MOCK_GEMINI_KEY } from "./mock-rightapi.mjs";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3213);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4110);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

/** 测试专用 key（只被本地 mock 识别，不是真实凭证；mock key 可以出现在日志里） */
const KEY_GEMINI = MOCK_GEMINI_KEY;
const KEY_IMAGES = "test-key-images";
const KEY_DEFAULT = "sk-test-default";
/** 故意不可达：让内置 default 的 OPENAI_* 判离线 */
const OFFLINE_BASE = "http://127.0.0.1:4199/v1";

const TEMP_DIR = path.join(ROOT, ".tmp/e2e-gemini");
const DB_FILE = path.join(TEMP_DIR, "app.db");

const MOCK_IMAGE_MODEL = "gemini-nano-banana-3";
const MOCK_MODEL_2 = "gemini-nano-banana-2.1";
const PROMPT = "Gemini e2e 生图";
const REF_PROMPT = "Gemini e2e 参考图";
const MCP_PROMPT = "MCP gemini";

/** 与 test-images-mode.mjs / test-providers.mjs 一致的图片生成参数 */
const BASE_PARAMS = {
  action: "generate",
  size: "1024x1024",
  quality: "high",
  background: "transparent",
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

/** responseModalities 位置兼容：generationConfig.responseModalities 优先，也接受顶层/ imageConfig 内 */
function pickResponseModalities(body) {
  const cfg = body?.generationConfig ?? {};
  return cfg.responseModalities ?? body?.responseModalities ?? cfg.imageConfig?.responseModalities ?? null;
}

/** Gemini 参考图 part：官方 REST 用 snake_case（inline_data / mime_type）；也容忍 camelCase 变体 */
function pickInlineData(part) {
  const inline = part?.inline_data ?? part?.inlineData;
  if (!inline || typeof inline !== "object") return null;
  return {
    mimeType: inline.mime_type ?? inline.mimeType ?? null,
    data: inline.data ?? null,
  };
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
    console.error("   请等其它 E2E 结束后顺序运行：node scripts/test-gemini.mjs");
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

    // Gemini 供应商：base 不带 /v1 → host 是 127.0.0.1 → relay flavor
    IMAGE_PROVIDERS: "gemini1,gemini-google",
    IMAGE_PROVIDER_GEMINI1_MODE: "gemini",
    IMAGE_PROVIDER_GEMINI1_LABEL: "Gemini 官方",
    IMAGE_PROVIDER_GEMINI1_BASE: `${MOCK}`,
    IMAGE_PROVIDER_GEMINI1_KEY: KEY_GEMINI,
    IMAGE_PROVIDER_GEMINI1_MODELS: MOCK_IMAGE_MODEL,
    // 「官方直连」形状（base 里带 googleapis.com → flavor=google，同步 JSON + 多图）
    IMAGE_PROVIDER_GEMINI_GOOGLE_MODE: "gemini",
    IMAGE_PROVIDER_GEMINI_GOOGLE_LABEL: "Gemini 官方直连 mock",
    IMAGE_PROVIDER_GEMINI_GOOGLE_BASE: `${MOCK}/googleapis.com`,
    IMAGE_PROVIDER_GEMINI_GOOGLE_KEY: KEY_GEMINI,
    IMAGE_PROVIDER_GEMINI_GOOGLE_MODELS: MOCK_IMAGE_MODEL,

    DB_PATH: ".tmp/e2e-gemini/app.db",
    IMAGE_DIR: ".tmp/e2e-gemini/images",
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

    /** 从 mock 的 state.seen 里找最后一次 Gemini generateContent 请求 */
    function pickGeminiGenerate(slice) {
      return [...slice].reverse().find((r) => /^\/v1beta\/models\/[^/]+:generateContent$/.test(r.path));
    }

    /** Google 官方直连形状的 mock（base 里带 googleapis.com） */
    function pickGoogleGenerate(slice) {
      return [...slice].reverse().find((r) => /^\/googleapis\.com\/v1beta\/models\/[^/]+:generateContent$/.test(r.path));
    }

    // ---------------------------------------------------------------- 1) /api/models
    const modelsRes = await request(`${APP}/api/models`, authed({ method: "GET" }));
    const modelsBody = await readBody(modelsRes);
    assert.equal(modelsRes.status, 200, `/api/models 返回 ${modelsRes.status}：${snippet(modelsBody.text)}`);
    const models = modelsBody.json;
    assert.ok(models && Array.isArray(models.providers), `/api/models 应有 providers 数组：${snippet(models)}`);
    const gemini1 = models.providers.find((p) => p?.id === "gemini1");
    assert.ok(gemini1, `/api/models 应包含 gemini1：${snippet(models.providers.map((p) => p?.id))}`);
    assert.equal(gemini1.mode, "gemini", `gemini1.mode 应为 gemini：${snippet(gemini1)}`);
    assert.equal(gemini1.geminiFlavor, "relay", `host 是 127.0.0.1 时应是 relay flavor：${snippet(gemini1)}`);
    assert.equal(gemini1.asyncTasks, true, `relay flavor 应走异步任务：${snippet(gemini1)}`);
    assert.equal(gemini1.label, "Gemini 官方", `label 应保留 env 配置：${snippet(gemini1.label)}`);
    assert.equal(gemini1.online, true, `gemini1 应在线（mock /v1beta/models）：${snippet(gemini1)}`);
    assert.ok(
      gemini1.supports && gemini1.supports.transparentBackground === true,
      `gemini 应支持透明背景（原生 provider）：${snippet(gemini1.supports)}`,
    );
    // 分层能力只在「官方直连」上开放：relay 全 false，google 全 true
    assert.equal(gemini1.supports?.svgLayering, false, `relay 不应支持分层 SVG：${snippet(gemini1.supports)}`);
    assert.equal(gemini1.supports?.layerDecomposition, false, `relay 不应支持图层分解：${snippet(gemini1.supports)}`);
    const geminiGoogle = models.providers.find((p) => p?.id === "gemini-google");
    assert.ok(geminiGoogle, `/api/models 应包含 gemini-google：${snippet(models.providers.map((p) => p?.id))}`);
    assert.equal(geminiGoogle.geminiFlavor, "google", `base 含 googleapis.com 应是 google flavor：${snippet(geminiGoogle)}`);
    assert.equal(geminiGoogle.supports?.svgLayering, true, `google flavor 应支持分层 SVG：${snippet(geminiGoogle.supports)}`);
    assert.equal(
      geminiGoogle.supports?.layerDecomposition,
      true,
      `google flavor 应支持图层分解：${snippet(geminiGoogle.supports)}`,
    );
    assert.equal(geminiGoogle.supports?.interleavedText, true, `google flavor 应支持交错图文：${snippet(geminiGoogle.supports)}`);
    assert.equal(geminiGoogle.asyncTasks, false, `google flavor 应是同步调用：${snippet(geminiGoogle)}`);
    assert.ok(
      Array.isArray(gemini1.models) && gemini1.models.includes(MOCK_IMAGE_MODEL),
      `gemini1.models 应含 ${MOCK_IMAGE_MODEL}：${snippet(gemini1.models)}`,
    );
    // /v1beta/models 里的另一个图像模型也应该被探测出来；flash 不是图像模型，必须过滤掉
    assert.ok(
      gemini1.models.includes(MOCK_MODEL_2),
      `gemini1.models 应包含探测到的图像模型 ${MOCK_MODEL_2}：${snippet(gemini1.models)}`,
    );
    assert.ok(
      !gemini1.models.includes("gemini-3.5-flash"),
      `gemini1.models 不应包含非图像模型 gemini-3.5-flash：${snippet(gemini1.models)}`,
    );
    assert.ok(
      typeof gemini1.generationsPath === "string" &&
        gemini1.generationsPath.includes("/v1beta/models/{model}:generateContent"),
      `generationsPath 应是 /v1beta/models/{model}:generateContent 模板：${snippet(gemini1.generationsPath)}`,
    );
    assertNoPlaintextKey(models, [KEY_GEMINI, KEY_IMAGES, KEY_DEFAULT], "/api/models 响应");
    console.log("[ok] /api/models：gemini1 mode=gemini / flavor=relay / asyncTasks / supports / 模型目录与过滤 / generationsPath");

    // ---------------------------------------------------------------- 2) 无参考图 + 透明背景生成
    const beforeGen = seen.length;
    const gen = await postGenerate({
      provider: "gemini1",
      model: "gemini-any",
      prompt: PROMPT,
      images: [],
      params: {
        ...BASE_PARAMS,
        imageModel: MOCK_IMAGE_MODEL,
        aspectRatio: "16:9",
        imageSize: "2K",
      },
    });
    assert.equal(gen.status, 200, `gemini 生成返回 ${gen.status}：${snippet(gen.text)}`);
    assert.equal(gen.events[0]?.type, "start", `首个 SSE 事件应是 start：${snippet(gen.text)}`);
    assert.ok(gen.events.some((e) => e.type === "progress"), `应有 progress 事件：${snippet(gen.text)}`);
    const genDone = pickDone(gen.events, gen.json);
    assert.ok(genDone, `缺少 done 事件：${snippet(gen.text)}`);
    assert.equal(genDone.status, "completed", `done.status 应为 completed：${snippet(genDone.status)}`);
    assert.equal(genDone.provider?.id, "gemini1", `done.provider.id 应为 gemini1：${snippet(genDone.provider)}`);
    assert.equal(
      genDone.gemini?.aspectRatio,
      "16:9",
      `done.gemini.aspectRatio 应为 16:9：${snippet(genDone.gemini)}`,
    );
    assert.equal(genDone.gemini?.imageSize, "2K", `done.gemini.imageSize 应为 2K：${snippet(genDone.gemini)}`);
    assert.ok(
      typeof genDone.asset?.url === "string" && genDone.asset.url.startsWith("/api/assets/"),
      `done.asset 应是本地资产：${snippet(genDone.asset)}`,
    );
    const genSeen = seen.slice(beforeGen);
    const genReq = pickGeminiGenerate(genSeen);
    assert.ok(
      genReq,
      `mock 没收到 Gemini generateContent：${snippet(genSeen.map((r) => r.path))}`,
    );
    assert.equal(
      genReq.path,
      `/v1beta/models/${MOCK_IMAGE_MODEL}:generateContent`,
      `应使用 params.imageModel 作为路径里的 model：${snippet(genReq.path)}`,
    );
    assert.equal(genReq.auth, `Bearer ${KEY_GEMINI}`, `gemini1 应使用自己的 key：${snippet(genReq.auth)}`);
    assert.equal(genReq.body?.async, true, `relay 提交应带 async:true：${snippet(genReq.body)}`);
    assert.equal(
      genReq.body?.contents?.[0]?.parts?.[0]?.text,
      PROMPT,
      `contents[0].parts[0].text 应是 prompt：${snippet(genReq.body?.contents)}`,
    );
    const imageConfig = genReq.body?.generationConfig?.imageConfig;
    assert.ok(imageConfig, `generationConfig.imageConfig 应存在：${snippet(genReq.body?.generationConfig)}`);
    assert.equal(imageConfig.aspectRatio, "16:9", `imageConfig.aspectRatio 应为 16:9：${snippet(imageConfig)}`);
    assert.equal(imageConfig.imageSize, "2K", `imageConfig.imageSize 应为 2K：${snippet(imageConfig)}`);
    assert.equal(imageConfig.background, "transparent", `imageConfig.background 应为 transparent：${snippet(imageConfig)}`);
    const modalities = pickResponseModalities(genReq.body);
    assert.ok(
      Array.isArray(modalities) && modalities.includes("IMAGE"),
      `responseModalities 应含 IMAGE：${snippet(genReq.body?.generationConfig ?? genReq.body)}`,
    );
    // 无参考图时不应带 inline_data / inlineData
    const allParts = (genReq.body?.contents ?? []).flatMap((c) => (Array.isArray(c?.parts) ? c.parts : []));
    assert.ok(
      allParts.every((p) => !pickInlineData(p)),
      `无参考图时不应带 inline_data：${snippet(allParts)}`,
    );
    // 服务端轮询 candidates.parts[].text 的 URL 并下载落盘
    const genAsset = await request(`${APP}${genDone.asset.url}`, { headers: { cookie } }, 10_000);
    assert.equal(genAsset.status, 200, `done.asset 应可下载：${genAsset.status}`);
    assert.equal(genAsset.headers.get("content-type"), "image/png", "资产 content-type 应为 image/png");
    assert.ok((await genAsset.arrayBuffer()).byteLength > 0, "生成图片应非空");
    // 历史记录：request._provider / request._model / response.provider
    const runRes = await request(`${APP}/api/runs/${genDone.runId}`, { headers: { cookie } });
    assert.equal(runRes.status, 200, `GET /api/runs/${genDone.runId} 返回 ${runRes.status}`);
    const run = await runRes.json();
    assert.equal(run.request?._provider, "gemini1", `历史 request._provider 应为 gemini1：${snippet(run.request)}`);
    assert.equal(run.request?._model, MOCK_IMAGE_MODEL, `历史 request._model 应为 ${MOCK_IMAGE_MODEL}：${snippet(run.request)}`);
    assert.equal(run.response?.provider, "gemini1", `历史 response.provider 应为 gemini1：${snippet(run.response)}`);
    console.log("[ok] 生成：async:true 提交 / prompt 与 imageConfig 透传 / responseModalities=IMAGE / 轮询下载落盘 / done 与历史字段");

    // ---------------------------------------------------------------- 3) 参考图 data URL → inline_data
    const refBase64 = PNG_BYTES.toString("base64");
    const dataUrl = `data:image/png;base64,${refBase64}`;
    const beforeRef = seen.length;
    const ref = await postGenerate({
      provider: "gemini1",
      model: "gemini-any",
      prompt: REF_PROMPT,
      images: [{ kind: "data", dataUrl }],
      params: {
        ...BASE_PARAMS,
        imageModel: MOCK_IMAGE_MODEL,
        aspectRatio: "1:1",
        imageSize: "1K",
      },
    });
    assert.equal(ref.status, 200, `参考图生成返回 ${ref.status}：${snippet(ref.text)}`);
    const refDone = pickDone(ref.events, ref.json);
    assert.ok(refDone, `参考图生成缺少 done 事件：${snippet(ref.text)}`);
    assert.equal(refDone.status, "completed", `参考图生成 done.status 应为 completed：${snippet(refDone)}`);
    const refSeen = seen.slice(beforeRef);
    const refReq = pickGeminiGenerate(refSeen);
    assert.ok(refReq, `mock 没收到参考图的 Gemini generateContent：${snippet(refSeen.map((r) => r.path))}`);
    const refParts = refReq.body?.contents?.[0]?.parts;
    assert.ok(Array.isArray(refParts) && refParts.length >= 2, `参考图请求 parts 应至少 text + inline_data：${snippet(refParts)}`);
    assert.equal(refParts[0]?.text, REF_PROMPT, `parts[0].text 应是 prompt：${snippet(refParts)}`);
    const inlinePart = refParts.map((p) => pickInlineData(p)).find(Boolean);
    assert.ok(inlinePart, `parts 里应有 inline_data 图片：${snippet(refParts)}`);
    assert.equal(inlinePart.mimeType, "image/png", `inline_data.mime_type 应为 image/png：${snippet(inlinePart)}`);
    assert.equal(inlinePart.data, refBase64, "inline_data.data 应是纯 base64（不含 data: 前缀，且等于 PNG bytes）");
    assert.ok(!String(inlinePart.data).startsWith("data:"), "inline_data.data 不应带 data: 前缀");
    const refImageConfig = refReq.body?.generationConfig?.imageConfig;
    assert.ok(refImageConfig, `参考图生成也应有 generationConfig.imageConfig：${snippet(refReq.body?.generationConfig)}`);
    assert.equal(refImageConfig.aspectRatio, "1:1", `参考图 imageConfig.aspectRatio 应为 1:1：${snippet(refImageConfig)}`);
    assert.equal(refImageConfig.imageSize, "1K", `参考图 imageConfig.imageSize 应为 1K：${snippet(refImageConfig)}`);
    console.log("[ok] 参考图：contents.parts 带 text + inline_data（image/png + 纯 base64）/ aspectRatio 与 imageSize 透传");

    // ---------------------------------------------------------------- 3b) 官方直连：分层 SVG / 图层分解 / 交错图文
    // 完整 prompt / 响应形状见 docs/plan-nano-banana-advanced.md（2026-12-10 真机验证）
    const beforeSvg = seen.length;
    const svg = await postGenerate({
      provider: "gemini-google",
      model: "gemini-any",
      prompt: "SVGLAYER 建一张爵士音乐节海报",
      images: [],
      params: {
        ...BASE_PARAMS,
        background: "transparent",
        imageModel: MOCK_IMAGE_MODEL,
        aspectRatio: "3:4",
        imageSize: "1K",
        task: "svg_layering",
        thinkingLevel: "medium",
      },
    });
    assert.equal(svg.status, 200, `分层 SVG 返回 ${svg.status}：${snippet(svg.text)}`);
    const svgDone = pickDone(svg.events, svg.json);
    assert.ok(svgDone, `分层 SVG 缺少 done：${snippet(svg.text)}`);
    assert.equal(svgDone.gemini?.task, "svg_layering", `done.gemini.task 应为 svg_layering：${snippet(svgDone.gemini)}`);
    assert.ok(Array.isArray(svgDone.parts) && svgDone.parts.length === 2, `应返回 SVG + 预览 2 个 part：${snippet(svgDone.parts)}`);
    assert.equal(svgDone.parts[0].kind, "image", `part[0] 应是 image：${snippet(svgDone.parts[0])}`);
    assert.equal(svgDone.parts[0].mime, "image/svg+xml", `part[0] 应是 SVG：${snippet(svgDone.parts[0])}`);
    assert.equal(svgDone.parts[1].mime, "image/png", `part[1] 应是 PNG 预览：${snippet(svgDone.parts[1])}`);
    assert.ok(Array.isArray(svgDone.assets) && svgDone.assets.length === 2, `done.assets 应有 2 张：${snippet(svgDone.assets)}`);
    assert.equal(svgDone.assets[0].mime, "image/svg+xml", `assets[0] 应是 svg：${snippet(svgDone.assets)}`);
    const svgReq = pickGoogleGenerate(seen.slice(beforeSvg));
    assert.ok(svgReq, `mock 没收到官方直连请求：${snippet(seen.slice(beforeSvg).map((r) => r.path))}`);
    const svgCfg = svgReq.body?.generationConfig?.imageConfig;
    assert.equal(svgReq.body?.async, undefined, `Google 官方直连不应带 async：${snippet(svgReq.body)}`);
    assert.equal(svgCfg?.task, "SVG_LAYERING", `imageConfig.task 应为 SVG_LAYERING：${snippet(svgCfg)}`);
    assert.equal(svgCfg?.aspectRatio, "3:4", `aspectRatio 应透传：${snippet(svgCfg)}`);
    assert.equal(svgCfg?.imageSize, "1K", `分层任务默认 1K：${snippet(svgCfg)}`);
    assert.equal(svgCfg?.background, undefined, `SVG 任务不应传 background：${snippet(svgCfg)}`);
    assert.equal(
      svgReq.body?.generationConfig?.thinkingConfig?.thinkingLevel,
      "MEDIUM",
      `thinkingLevel 应大写透传：${snippet(svgReq.body?.generationConfig)}`,
    );
    // SVG 资产：正确 content-type + 防同源脚本执行的 CSP
    const svgRes = await request(`${APP}${svgDone.assets[0].url}`, { headers: { cookie } }, 10_000);
    assert.equal(svgRes.headers.get("content-type"), "image/svg+xml", `SVG 资产 content-type 应正确`);
    assert.ok(
      (svgRes.headers.get("content-security-policy") ?? "").includes("default-src 'none'"),
      `SVG 资产应带 CSP 沙箱：${svgRes.headers.get("content-security-policy")}`,
    );
    assert.equal(svgRes.headers.get("x-content-type-options"), "nosniff", "SVG 资产应带 nosniff");
    const svgText = await svgRes.text();
    assert.ok(svgText.includes("<svg"), `SVG 内容应可读：${snippet(svgText, 200)}`);
    // 历史：巨型 thoughtSignature / 内部工具调用必须剥离
    const svgRun = await (await request(`${APP}/api/runs/${svgDone.runId}`, { headers: { cookie } })).json();
    const svgStored = JSON.stringify(svgRun.response ?? {});
    assert.ok(svgStored.length < 50_000, `历史响应应剥离签名（当前 ${svgStored.length} 字节）`);
    assert.ok(!svgStored.includes("thoughtSignature"), "历史响应不应含 thoughtSignature");
    assert.ok(!svgStored.includes("toolCall"), "历史响应不应含 toolCall");
    assert.equal(svgRun.assets?.length, 2, `历史应有 2 个资产：${snippet(svgRun.assets)}`);
    assert.equal(svgRun.assets[0].mime, "image/svg+xml", `历史资产顺序应保持：${snippet(svgRun.assets)}`);
    assert.equal(svgRun.response?.parts?.[1]?.type, "image", `历史 parts 应保留：${snippet(svgRun.response?.parts)}`);
    assert.ok(svgRun.response?.parts?.[1]?.assetId, `历史 part 应回填 assetId：${snippet(svgRun.response?.parts)}`);
    console.log("[ok] 分层 SVG：imageConfig.task / thinking 大写 / SVG+CSP / 多 part 与历史剥离签名");

    // ---------------------------------------------------------------- 3c) 图层分解：注册层提示词 + 多图 + z 序
    const beforeLayers = seen.length;
    const layers = await postGenerate({
      provider: "gemini-google",
      model: "gemini-any",
      prompt: "把这张图拆层",
      images: [{ kind: "data", dataUrl }],
      params: {
        ...BASE_PARAMS,
        imageModel: MOCK_IMAGE_MODEL,
        aspectRatio: "1:1",
        imageSize: "1K",
        task: "layer_decomposition",
        layerSpec: "LAYERS3 红色咖啡杯\n盆栽蕨类",
        thinkingLevel: "high",
      },
    });
    assert.equal(layers.status, 200, `图层分解返回 ${layers.status}：${snippet(layers.text)}`);
    const layersDone = pickDone(layers.events, layers.json);
    assert.ok(layersDone, `图层分解缺少 done：${snippet(layers.text)}`);
    assert.equal(layersDone.gemini?.task, "layer_decomposition", `task 应为 layer_decomposition：${snippet(layersDone.gemini)}`);
    assert.equal(layersDone.gemini?.layers, 3, `应返回 3 层：${snippet(layersDone.gemini)}`);
    assert.equal(layersDone.assets?.length, 3, `done.assets 应有 3 张：${snippet(layersDone.assets)}`);
    assert.equal(layersDone.assets[0].mime, "image/jpeg", `第 1 层（背景）默认 JPEG：${snippet(layersDone.assets)}`);
    assert.equal(layersDone.assets[1].mime, "image/png", `前景层应是 PNG：${snippet(layersDone.assets)}`);
    const layersReq = pickGoogleGenerate(seen.slice(beforeLayers));
    assert.ok(layersReq, `mock 没收到图层分解请求：${snippet(seen.slice(beforeLayers).map((r) => r.path))}`);
    const layerParts = layersReq.body?.contents?.[0]?.parts ?? [];
    const composed = String(layerParts[0]?.text ?? "");
    assert.ok(
      composed.includes("Decompose this image into 3 separate full-canvas registered layers"),
      `应由服务端拼注册层提示词：${snippet(composed)}`,
    );
    assert.ok(composed.includes("红色咖啡杯"), `提示词应包含用户图层描述：${snippet(composed)}`);
    assert.ok(layerParts.some((p) => pickInlineData(p)), `图层分解应带输入图 inline_data：${snippet(layerParts)}`);
    assert.equal(
      layersReq.body?.generationConfig?.imageConfig?.task,
      undefined,
      `图层分解不应带 task（prompt 驱动）：${snippet(layersReq.body?.generationConfig)}`,
    );
    assert.equal(
      layersReq.body?.generationConfig?.imageConfig?.background,
      undefined,
      `图层分解不应传 background：${snippet(layersReq.body?.generationConfig)}`,
    );
    const layersRun = await (await request(`${APP}/api/runs/${layersDone.runId}`, { headers: { cookie } })).json();
    assert.deepEqual(
      layersRun.assets?.map((a) => a.mime),
      ["image/jpeg", "image/png", "image/png"],
      `历史资产必须保持 z 序：${snippet(layersRun.assets)}`,
    );
    console.log("[ok] 图层分解：注册层提示词 / 1 张输入图 / 3 张混合 mime 资产 / z 序保持");

    // ---------------------------------------------------------------- 3d) 交错图文（relay 也能回多块）
    const multi = await postGenerate({
      provider: "gemini1",
      model: "gemini-any",
      prompt: "MULTIPART 三步柠檬茶食谱",
      images: [],
      params: { ...BASE_PARAMS, imageModel: MOCK_IMAGE_MODEL, aspectRatio: "1:1", imageSize: "1K" },
    });
    assert.equal(multi.status, 200, `交错图文返回 ${multi.status}：${snippet(multi.text)}`);
    const multiDone = pickDone(multi.events, multi.json);
    assert.ok(multiDone, `交错图文缺少 done：${snippet(multi.text)}`);
    const multiParts = multiDone.parts ?? [];
    assert.equal(multiParts.length, 4, `应是 text/image 交替 4 块：${snippet(multiParts)}`);
    assert.equal(multiParts[0].kind, "text", `第 1 块应是 text：${snippet(multiParts[0])}`);
    assert.equal(multiParts[1].kind, "image", `第 2 块应是 image：${snippet(multiParts[1])}`);
    assert.ok(String(multiDone.text ?? "").includes("Step 1"), `done.text 应汇总文本块：${snippet(multiDone.text)}`);
    assert.equal(multiDone.assets?.length, 2, `交错图文应有 2 张图：${snippet(multiDone.assets)}`);
    console.log("[ok] 交错图文：parts 顺序保留 / done.text 汇总 / 多图资产");

    // ---------------------------------------------------------------- 3e) 能力门控
    const relayTask = await postGenerate({
      provider: "gemini1",
      model: "gemini-any",
      prompt: "SVGLAYER",
      images: [],
      params: { ...BASE_PARAMS, imageModel: MOCK_IMAGE_MODEL, task: "svg_layering" },
    });
    assert.equal(relayTask.status, 400, `中转供应商分层任务应 400：${snippet(relayTask.text)}`);
    assert.equal(relayTask.json?.error?.code, "provider_unsupported", `错误码应是 provider_unsupported：${snippet(relayTask.json)}`);
    const badModel = await postGenerate({
      provider: "gemini-google",
      model: "gemini-any",
      prompt: "SVGLAYER",
      images: [],
      params: { ...BASE_PARAMS, imageModel: MOCK_MODEL_2, task: "svg_layering" },
    });
    assert.equal(badModel.status, 400, `非 nano-banana-3 应 400：${snippet(badModel.text)}`);
    assert.equal(badModel.json?.error?.code, "model_unsupported", `错误码应是 model_unsupported：${snippet(badModel.json)}`);
    const noImage = await postGenerate({
      provider: "gemini-google",
      model: "gemini-any",
      prompt: "拆层",
      images: [],
      params: { ...BASE_PARAMS, imageModel: MOCK_IMAGE_MODEL, task: "layer_decomposition", layerSpec: "杯子\n盆栽" },
    });
    assert.equal(noImage.status, 400, `图层分解缺输入图应 400：${snippet(noImage.text)}`);
    assert.equal(noImage.json?.error?.code, "invalid_image_count", `错误码应是 invalid_image_count：${snippet(noImage.json)}`);
    console.log("[ok] 能力门控：中转 provider_unsupported / 非 NB3 model_unsupported / 缺图 invalid_image_count");

    // ---------------------------------------------------------------- 4) MCP
    const tokenRes = await request(
      `${APP}/api/tokens`,
      authed({ method: "POST", body: JSON.stringify({ name: "e2e-gemini" }) }),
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
        clientInfo: { name: "e2e-gemini", version: "1.0.0" },
      });
      assert.equal(init.status, 200, `MCP initialize 返回 ${init.status}：${snippet(init.text)}`);
      assert.equal(init.json?.result?.serverInfo?.name, "pixsmith", `initialize serverInfo 不对：${snippet(init.json)}`);

      const call = await rpc("tools/call", {
        name: "generate_image",
        arguments: {
          provider: "gemini1",
          prompt: MCP_PROMPT,
          model: MOCK_IMAGE_MODEL,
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
      assert.equal(meta.provider?.id, "gemini1", `MCP meta.provider.id 应为 gemini1：${snippet(meta.provider)}`);

      // 高级能力 1：分层 SVG（官方直连）—— MCP 应返回 SVG + 预览 2 张 image content
      const svgCall = await rpc("tools/call", {
        name: "generate_image",
        arguments: {
          provider: "gemini-google",
          prompt: "SVGLAYER MCP 分层海报",
          image_model: MOCK_IMAGE_MODEL,
          image_size: "1K",
          aspect_ratio: "1:1",
          task: "svg_layering",
          thinking_level: "medium",
        },
      });
      const svgResult = svgCall.json?.result;
      assert.ok(svgResult && !svgResult.isError, `MCP 分层 SVG 应成功：${snippet(svgCall.text)}`);
      const svgContents = Array.isArray(svgResult.content) ? svgResult.content : [];
      const svgImages = svgContents.filter((c) => c?.type === "image");
      assert.equal(svgImages.length, 2, `分层 SVG 应返回 2 张 image content：${snippet(svgContents.map((c) => c?.type))}`);
      assert.ok(
        svgImages.some((c) => c?.mimeType === "image/svg+xml"),
        `应包含 image/svg+xml content：${snippet(svgImages.map((c) => c?.mimeType))}`,
      );
      const svgMeta = JSON.parse(svgContents.find((c) => c?.type === "text")?.text ?? "{}");
      assert.equal(svgMeta.task, "svg_layering", `MCP meta.task 应为 svg_layering：${snippet(svgMeta)}`);
      assert.equal(svgMeta.assets?.length, 2, `MCP meta.assets 应有 2 项：${snippet(svgMeta.assets)}`);
      assert.ok(
        Array.isArray(svgMeta.parts) && svgMeta.parts[0]?.type === "image",
        `MCP meta.parts 应保留顺序：${snippet(svgMeta.parts)}`,
      );

      // 高级能力 2：图层分解（1 张参考图）—— 应返回 3 张图 + z 序信息，可用 get_asset 单取
      const layerCall = await rpc("tools/call", {
        name: "generate_image",
        arguments: {
          provider: "gemini-google",
          prompt: "把这张图拆层",
          image_model: MOCK_IMAGE_MODEL,
          image_size: "1K",
          aspect_ratio: "1:1",
          task: "layer_decomposition",
          layer_spec: "LAYERS3 红色咖啡杯\n盆栽蕨类",
          thinking_level: "high",
          reference_images: [{ data_url: dataUrl }],
        },
      });
      const layerResult = layerCall.json?.result;
      assert.ok(layerResult && !layerResult.isError, `MCP 图层分解应成功：${snippet(layerCall.text)}`);
      const layerContents = Array.isArray(layerResult.content) ? layerResult.content : [];
      assert.equal(
        layerContents.filter((c) => c?.type === "image").length,
        3,
        `图层分解应返回 3 张 image content：${snippet(layerContents.map((c) => c?.type))}`,
      );
      const layerMeta = JSON.parse(layerContents.find((c) => c?.type === "text")?.text ?? "{}");
      assert.equal(layerMeta.task, "layer_decomposition", `MCP meta.task 应为 layer_decomposition：${snippet(layerMeta.task)}`);
      assert.equal(layerMeta.layers, 3, `MCP meta.layers 应为 3：${snippet(layerMeta.layers)}`);
      assert.deepEqual(
        (layerMeta.assets ?? []).map((a) => a.mime),
        ["image/jpeg", "image/png", "image/png"],
        `MCP meta.assets 应保持 z 序与 mime：${snippet(layerMeta.assets)}`,
      );
      const assetCall = await rpc("tools/call", {
        name: "get_asset",
        arguments: { asset_id: layerMeta.assets[1].assetId },
      });
      assert.ok(
        (assetCall.json?.result?.content ?? []).some((c) => c?.type === "image"),
        `get_asset 应能取回单个图层：${snippet(assetCall.text)}`,
      );

      // 高级能力 3：relay 供应商调用 task 应被明确拒绝
      const relayTask = await rpc("tools/call", {
        name: "generate_image",
        arguments: { provider: "gemini1", prompt: "SVGLAYER", image_model: MOCK_IMAGE_MODEL, task: "svg_layering" },
      });
      const relayTaskResult = relayTask.json?.result;
      assert.ok(relayTaskResult?.isError, `relay + task 应返回 isError：${snippet(relayTask.text)}`);
      assert.match(
        JSON.stringify(relayTaskResult.content ?? ""),
        /官方直连|不支持/,
        `relay 拒绝原因应说明需要官方直连：${snippet(relayTaskResult.content)}`,
      );

      const callModels = await rpc("tools/call", { name: "list_models", arguments: {} });
      assert.ok(callModels.json?.result, `MCP list_models 没有 result：${snippet(callModels.text)}`);
      const modelsText = Array.isArray(callModels.json.result.content)
        ? callModels.json.result.content.find((c) => c?.type === "text")?.text
        : null;
      let mcpModels = null;
      try {
        mcpModels = JSON.parse(modelsText);
      } catch {
        mcpModels = null;
      }
      assert.ok(mcpModels && Array.isArray(mcpModels.providers), `MCP list_models 应含 providers：${snippet(modelsText)}`);
      const mcpGemini = mcpModels.providers.find((p) => p?.id === "gemini1");
      assert.ok(mcpGemini, `MCP list_models 应含 gemini1：${snippet(mcpModels.providers.map((p) => p?.id))}`);
      assert.equal(mcpGemini.mode, "gemini", `MCP list_models 里 gemini1.mode 应为 gemini：${snippet(mcpGemini)}`);
      console.log("[ok] MCP：initialize / generate_image / 分层 SVG / 图层分解 / get_asset / list_models / relay 拒绝 task");
    } finally {
      if (tokenId) {
        await request(`${APP}/api/tokens/${tokenId}`, authed({ method: "DELETE" })).catch(() => {});
      }
    }

    // ---------------------------------------------------------------- 5) /api/providers 创建 / 删除 gemini 供应商
    const createRes = await request(
      `${APP}/api/providers`,
      authed({
        method: "POST",
        body: JSON.stringify({
          label: "Gemini 新增",
          mode: "gemini",
          base: MOCK,
          apiKey: KEY_GEMINI,
          models: [MOCK_MODEL_2],
        }),
      }),
    );
    const createBody = await readBody(createRes);
    assert.equal(createRes.status, 201, `创建 gemini 供应商返回 ${createRes.status}：${snippet(createBody.text)}`);
    const created = createBody.json;
    assert.ok(created?.provider, `创建响应应有 provider：${snippet(created)}`);
    const newId = created.provider.id;
    assert.match(String(newId), /^pv_/, `新建供应商 id 应形如 pv_：${snippet(newId)}`);
    assert.equal(created.provider.label, "Gemini 新增");
    assert.equal(created.provider.mode, "gemini", `provider.mode 应为 gemini：${snippet(created.provider)}`);
    assert.equal(
      created.provider.geminiFlavor,
      "relay",
      `base 是 127.0.0.1 时应是 relay flavor：${snippet(created.provider)}`,
    );
    assert.equal(created.provider.keySet, true, `新建供应商应有 key：${snippet(created.provider)}`);
    assert.ok(
      typeof created.provider.keyMasked === "string" && created.provider.keyMasked.length > 0,
      `应有 keyMasked：${snippet(created.provider)}`,
    );
    assert.ok(
      !String(created.provider.keyMasked).includes(KEY_GEMINI),
      `keyMasked 不得含完整 key：${snippet(created.provider.keyMasked)}`,
    );
    assertNoPlaintextKey(created, [KEY_GEMINI, KEY_IMAGES, KEY_DEFAULT], "创建 gemini 供应商响应");

    const modelsAfterCreate = await readBody(await request(`${APP}/api/models`, authed({ method: "GET" })));
    const newProvider = modelsAfterCreate.json?.providers?.find((p) => p?.id === newId);
    assert.ok(
      newProvider,
      `/api/models 应出现新建 gemini 供应商：${snippet(modelsAfterCreate.json?.providers?.map((p) => p?.id))}`,
    );
    assert.equal(newProvider.mode, "gemini", `新供应商 mode 应为 gemini：${snippet(newProvider)}`);
    assert.equal(newProvider.geminiFlavor, "relay", `新供应商应是 relay flavor：${snippet(newProvider)}`);
    assert.ok(
      Array.isArray(newProvider.models) && newProvider.models.includes(MOCK_MODEL_2),
      `新供应商 models 应含 ${MOCK_MODEL_2}：${snippet(newProvider.models)}`,
    );
    assertNoPlaintextKey(modelsAfterCreate.json, [KEY_GEMINI, KEY_IMAGES, KEY_DEFAULT], "创建后 /api/models 响应");

    const deleteRes = await request(`${APP}/api/providers/${newId}`, authed({ method: "DELETE" }));
    const deleteBody = await readBody(deleteRes);
    assert.equal(deleteRes.status, 200, `DELETE gemini 供应商返回 ${deleteRes.status}：${snippet(deleteBody.text)}`);
    assert.equal(deleteBody.json?.ok, true, `DELETE 应返回 ok:true：${snippet(deleteBody.json)}`);
    const modelsAfterDelete = await readBody(await request(`${APP}/api/models`, authed({ method: "GET" })));
    assert.ok(
      !modelsAfterDelete.json?.providers?.some((p) => p?.id === newId),
      `删除后 /api/models 不应再含该供应商：${snippet(modelsAfterDelete.json?.providers?.map((p) => p?.id))}`,
    );
    console.log("[ok] /api/providers：创建 mode=gemini（201 / relay / 掩码 key）→ /api/models 生效 → 删除清理");

    // ---------------------------------------------------------------- 6) 错误路径：prompt 含 FAIL → mock 500 → SSE error
    const fail = await postGenerate({
      provider: "gemini1",
      model: "gemini-any",
      prompt: "FAIL gemini 错误路径",
      images: [],
      params: { ...BASE_PARAMS, imageModel: MOCK_IMAGE_MODEL, aspectRatio: "1:1", imageSize: "1K" },
    });
    const failErr = pickError(fail.events, fail.json);
    assert.ok(failErr, `prompt 含 FAIL 应返回 error：${snippet(fail.text)}`);
    const failMsg = String(failErr.error?.message ?? failErr.message ?? "");
    assert.ok(
      failMsg.includes("mock gemini failure"),
      `错误消息应包含上游 mock gemini failure（允许带归一化前缀）：${snippet(failMsg)}`,
    );
    console.log(`[ok] 错误路径：prompt 含 FAIL → SSE error（${failMsg.slice(0, 120)}）`);

    // ---------------------------------------------------------------- 6b) 能力置灰：analyze / stickers / skill 的 provider 参数
    const capabilitiesPngDataUrl = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
    async function postJson(pathname, payload, timeoutMs = 30_000) {
      const res = await request(
        `${APP}${pathname}`,
        authed({ method: "POST", body: JSON.stringify(payload) }),
        timeoutMs,
      );
      const { text, json } = await readBody(res);
      return { res, status: res.status, text, json };
    }

    // 6b-1) analyze 只允许 responses 供应商：gemini → 400 provider_mode_mismatch
    const analyzeGemini = await postJson("/api/analyze", {
      provider: "gemini1",
      model: "gpt-6.2-astra",
      prompt: "这张图里是什么",
      detail: "auto",
      images: [{ kind: "data", dataUrl: capabilitiesPngDataUrl }],
    });
    assert.equal(analyzeGemini.status, 400, `analyze 指定 gemini 供应商应返回 400：${snippet(analyzeGemini.text)}`);
    assert.equal(
      analyzeGemini.json?.error?.code,
      "provider_mode_mismatch",
      `analyze + gemini 的 error.code 应为 provider_mode_mismatch：${snippet(analyzeGemini.json)}`,
    );

    // 6b-2) stickers 静态 + gemini → SSE done 且 items 非空；mock 收到 gemini generateContent（正确 key）
    const beforeGeminiSticker = seen.length;
    const geminiStickerRes = await request(
      `${APP}/api/stickers`,
      authed({
        method: "POST",
        body: JSON.stringify({
          provider: "gemini1",
          character: "橘猫",
          expressions: ["happy"],
          mode: "static",
          // 与前端一致：显式带上要用的 Gemini 图像模型（不传会回落到 OpenAI 的 gpt-image 默认值）
          imageModel: MOCK_IMAGE_MODEL,
        }),
      }),
      180_000,
    );
    const geminiStickerText = await geminiStickerRes.text();
    assert.equal(
      geminiStickerRes.status,
      200,
      `gemini 静态表情包返回 ${geminiStickerRes.status}：${snippet(geminiStickerText)}`,
    );
    const geminiStickerDone = parseSse(geminiStickerText).find((e) => e.type === "done");
    assert.ok(geminiStickerDone, `gemini 静态表情包应返回 done 事件：${snippet(geminiStickerText)}`);
    assert.ok(
      Array.isArray(geminiStickerDone.items) && geminiStickerDone.items.length > 0,
      `gemini 静态表情包 done.items 应至少 1 张：${snippet(geminiStickerDone.items)}`,
    );
    const geminiStickerSeen = seen.slice(beforeGeminiSticker);
    const geminiStickerReq = pickGeminiGenerate(geminiStickerSeen);
    assert.ok(
      geminiStickerReq,
      `gemini 表情包应请求 Gemini generateContent：${snippet(geminiStickerSeen.map((r) => r.path))}`,
    );
    assert.equal(
      geminiStickerReq.path,
      `/v1beta/models/${MOCK_IMAGE_MODEL}:generateContent`,
      `gemini 表情包应使用传入的 imageModel：${snippet(geminiStickerReq.path)}`,
    );
    assert.equal(
      geminiStickerReq.auth,
      `Bearer ${KEY_GEMINI}`,
      `gemini 表情包应使用 gemini1 的 key：${snippet(geminiStickerReq.auth)}`,
    );

    // 6b-3) stickers animated + gemini → 400 provider_unsupported（GIF 只支持 responses）
    const stickerAnimated = await postJson("/api/stickers", {
      provider: "gemini1",
      character: "橘猫",
      expressions: ["happy"],
      mode: "animated",
    });
    assert.equal(stickerAnimated.status, 400, `animated + gemini 应返回 400：${snippet(stickerAnimated.text)}`);
    assert.equal(
      stickerAnimated.json?.error?.code,
      "provider_unsupported",
      `animated + gemini 的 error.code 应为 provider_unsupported：${snippet(stickerAnimated.json)}`,
    );

    // 6b-4) stickers/skill 只允许 responses：gemini → 400 provider_mode_mismatch
    const skillGemini = await postJson("/api/stickers/skill", { provider: "gemini1", character: "橘猫" });
    assert.equal(skillGemini.status, 400, `skill 指定 gemini 应返回 400：${snippet(skillGemini.text)}`);
    assert.equal(
      skillGemini.json?.error?.code,
      "provider_mode_mismatch",
      `skill + gemini 的 error.code 应为 provider_mode_mismatch：${snippet(skillGemini.json)}`,
    );

    // 6b-5) 未知 provider：analyze / stickers / skill 都应 400 unknown_provider
    const analyzeUnknown = await postJson("/api/analyze", {
      provider: "nope",
      model: "gpt-6.2-astra",
      prompt: "这张图里是什么",
      detail: "auto",
      images: [{ kind: "data", dataUrl: capabilitiesPngDataUrl }],
    });
    assert.equal(analyzeUnknown.status, 400, `analyze 未知供应商应返回 400：${snippet(analyzeUnknown.text)}`);
    assert.equal(
      analyzeUnknown.json?.error?.code,
      "unknown_provider",
      `analyze 未知供应商的 error.code 应为 unknown_provider：${snippet(analyzeUnknown.json)}`,
    );
    const stickerUnknown = await postJson("/api/stickers", {
      provider: "nope",
      character: "橘猫",
      expressions: ["happy"],
      mode: "static",
    });
    assert.equal(stickerUnknown.status, 400, `stickers 未知供应商应返回 400：${snippet(stickerUnknown.text)}`);
    assert.equal(
      stickerUnknown.json?.error?.code,
      "unknown_provider",
      `stickers 未知供应商的 error.code 应为 unknown_provider：${snippet(stickerUnknown.json)}`,
    );
    const skillUnknown = await postJson("/api/stickers/skill", { provider: "nope", character: "橘猫" });
    assert.equal(skillUnknown.status, 400, `skill 未知供应商应返回 400：${snippet(skillUnknown.text)}`);
    assert.equal(
      skillUnknown.json?.error?.code,
      "unknown_provider",
      `skill 未知供应商的 error.code 应为 unknown_provider：${snippet(skillUnknown.json)}`,
    );
    console.log(
      "[ok] 能力置灰：analyze 拒绝 gemini / stickers 静态走 gemini 成功·animated 拒绝 / skill 拒绝 gemini / 三接口未知 provider 均 400",
    );

    // ---------------------------------------------------------------- 7) 收尾：接口无明文 key
    const finalModels = await readBody(await request(`${APP}/api/models`, authed({ method: "GET" })));
    assert.equal(finalModels.json ? 200 : 0, 200, `/api/models 最终应返回 JSON：${snippet(finalModels.text)}`);
    assertNoPlaintextKey(finalModels.json, [KEY_GEMINI, KEY_IMAGES, KEY_DEFAULT], "最终 /api/models 响应");
    const finalProviders = await readBody(await request(`${APP}/api/providers`, authed({ method: "GET" })));
    assert.equal(finalProviders.json ? 200 : 0, 200, `/api/providers 最终应返回 JSON：${snippet(finalProviders.text)}`);
    assertNoPlaintextKey(finalProviders.json, [KEY_GEMINI, KEY_IMAGES, KEY_DEFAULT], "最终 /api/providers 响应");
    for (const p of finalProviders.json?.providers ?? []) {
      assert.ok(
        !String(p?.keyMasked ?? "").includes(KEY_GEMINI),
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
