/**
 * 供应商「SQLite 存储 + 管理接口 CRUD」端到端自测：
 *  - 起本地 mock 中转（scripts/mock-rightapi.mjs，端口 4110）
 *  - 用「空 DB + 无供应商配置」起 Next dev（独立端口 3212 / 独立 SQLite .tmp/e2e-crud/app.db）
 *  - 覆盖 GET/POST/PATCH/DELETE /api/providers、PUT /api/providers/order、POST /:id/test
 *  - 覆盖空库无自动导入（供应商只能用 API 创建）、api key 落 SQLite、接口不回传明文 key
 *  - 覆盖 CRUD 之后 /api/models 与 /api/generate 同步生效（用新建供应商自己的 key 生成）
 *  - 覆盖参数校验错误码（invalid_mode / missing_key / invalid_base / 404）
 *
 * 运行：node scripts/test-providers-crud.mjs
 * 需要：npm install（node_modules/next 存在）；端口 3212 / 4110 空闲（可用 E2E_APP_PORT / E2E_MOCK_PORT 覆盖）。
 * 注意：mock 4110 与 scripts/test-images-mode.mjs / test-providers.mjs 共用，必须顺序运行，不要并发。
 * 说明：mock 免费，不会调用真实供应商；脚本自行 spawn / 杀掉 Next dev 与 mock；不打印任何真实 key。
 *
 * 关于响应里的 key：/api/providers 只返回 keyMasked（前 4 + … + 后 4），
 * 断言用「整体 JSON 不含完整 key」而不是「不含 key 片段」。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { startMockRightApi } from "./mock-rightapi.mjs";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3212);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4110);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

/** 测试专用 key（只被本地 mock 识别，不是真实凭证） */
const KEY_DEFAULT = "sk-test-default";
const KEY_IMAGES = "test-key-images";
const KEY_RESPONSES = "test-key-responses";
/** 故意不可达：种子 default 用 images 模式且指向 mock，这里只给 OPENAI_*（responses）当离线端点 */
const OFFLINE_BASE = "http://127.0.0.1:4199/v1";

const TEMP_DIR = path.join(ROOT, ".tmp/e2e-crud");
const DB_FILE = path.join(TEMP_DIR, "app.db");

/** 与 test-providers.mjs 一致的图片生成参数（step 7 用） */
const GENERATE_PARAMS = {
  imageModel: "gpt-image-2.5-sunburst",
  action: "generate",
  size: "1024x1024",
  quality: "high",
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

// 已知的测试 key，日志/断言消息里统一脱敏（真实 key 永不打印）
const KNOWN_KEYS = [KEY_DEFAULT, KEY_IMAGES, KEY_RESPONSES];

/** 把文本里出现的完整 key 打码，避免失败日志打印 key */
function redact(text) {
  let out = String(text);
  for (const key of KNOWN_KEYS) out = out.split(key).join("[redacted]");
  return out;
}

function snippet(value, max = 700) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "<空>";
  const safe = redact(text);
  return safe.length > max ? `${safe.slice(0, max)}…（共 ${safe.length} 字符）` : safe;
}

/** 断言序列化后的对象不含任何一个完整 key（keyMasked 只含 key 的前/后 4 位，不会命中完整 key） */
function assertNoPlaintextKey(value, keys, label) {
  const text = JSON.stringify(value);
  for (const key of keys) {
    assert.ok(
      !text.includes(key),
      `${label} 不应包含完整明文 key（长度 ${key.length}，前缀 ${key.slice(0, 4)}…）`,
    );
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

/** 读一次响应体，返回文本与解析后的 JSON（避免 text()/json() 重复读取同一个 body） */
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

// ---------------------------------------------------------------- SQLite 读取（node:sqlite）
// 直接读 app.db 只是为了证明 key 真写进了 SQLite；只断言布尔/相等，绝不把 key 打到日志。
function withDb(fn) {
  if (!fs.existsSync(DB_FILE)) throw new Error("app.db 尚未生成");
  const db = new DatabaseSync(DB_FILE);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 带重试的 DB 读取（dev server 可能正在写库 / 文件刚创建） */
async function dbQuery(fn, label) {
  let last = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      return withDb(fn);
    } catch (err) {
      last = err;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`读取 SQLite 失败（${label}）：${last instanceof Error ? last.message : last}`);
}

const dbGet = (sql, params, label) =>
  dbQuery((db) => db.prepare(sql).get(...params), label ?? sql);

async function main() {
  const watchdog = setTimeout(() => {
    console.error("\n❌ 总体超时（300s），测试中止（不留下 Next dev / mock）");
    process.exit(1);
  }, 300_000);
  watchdog.unref?.();

  try {
    await mock.listen();
  } catch (err) {
    console.error(
      `\n❌ mock 无法监听 ${MOCK}（可能与其它 E2E 并发，4110 共用）：${err instanceof Error ? err.message : err}`,
    );
    console.error("   请等其它 E2E 结束后顺序运行：node scripts/test-providers-crud.mjs");
    process.exit(1);
  }
  console.log(`[mock] listening on ${MOCK}`);

  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  const env = {
    ...process.env,
    // 测试用进程环境变量覆盖项目 .env（否则会读到真实 key/供应商配置）
    PIXSMITH_ENV_OVERRIDE: "1",

    IMAGE_API_POLL_MS: "150",
    IMAGE_API_TIMEOUT_MS: "8000",
    DB_PATH: ".tmp/e2e-crud/app.db",
    IMAGE_DIR: ".tmp/e2e-crud/images",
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

    /** 带 cookie 的 API 调用，返回 { status, json, text } */
    async function call(method, pathname, body, timeoutMs = 25_000) {
      const init = { method };
      if (body !== undefined) init.body = JSON.stringify(body);
      const res = await request(`${APP}${pathname}`, authed(init), timeoutMs);
      const { text, json } = await readBody(res);
      return { res, status: res.status, json, text };
    }

    function expectStatus(r, status, label) {
      assert.equal(r.status, status, `${label}：期望 HTTP ${status}，实际 ${r.status}：${snippet(r.text)}`);
    }

    async function postGenerate(payload, timeoutMs = 90_000) {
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

    // ---------------------------------------------------------------- 1) 空库：不再从 env 导入，用 API 创建 default
    const emptyRes = await call("GET", "/api/providers");
    expectStatus(emptyRes, 200, "空库 GET /api/providers");
    assert.ok(Array.isArray(emptyRes.json?.providers), `providers 应为数组：${snippet(emptyRes.json)}`);
    assert.equal(emptyRes.json.providers.length, 0, `空库（无 env 导入）应没有供应商：${snippet(emptyRes.json.providers)}`);
    assert.deepEqual(emptyRes.json.order, [], `空库 order 应为空：${snippet(emptyRes.json.order)}`);
    assert.equal(emptyRes.json.defaultProviderId, null, `空库 defaultProviderId 应为 null：${snippet(emptyRes.json.defaultProviderId)}`);

    const seedCreate = await call("POST", "/api/providers", {
      id: "default",
      label: "Default",
      mode: "images",
      base: `${MOCK}/v1`,
      apiKey: KEY_IMAGES,
    });
    expectStatus(seedCreate, 201, "创建 default 供应商");

    const seedRes = await call("GET", "/api/providers");
    expectStatus(seedRes, 200, "创建后 GET /api/providers");
    const seed = seedRes.json;
    assert.equal(seed.providers.length, 1, `应只有 1 条供应商：${snippet(seed.providers.map((p) => p?.id))}`);
    const seedDefault = seed.providers[0];
    assert.equal(seedDefault.id, "default", `供应商 id 应为 default：${snippet(seedDefault)}`);
    assert.equal(seedDefault.mode, "images", `default 应为 images 协议：${snippet(seedDefault)}`);
    assert.equal(seedDefault.enabled, true, `default 应启用：${snippet(seedDefault)}`);
    assert.equal(seedDefault.keySet, true, `default 应有 key：${snippet(seedDefault)}`);
    assert.ok(
      typeof seedDefault.keyMasked === "string" && seedDefault.keyMasked.length > 0,
      `default 应有 keyMasked：${snippet(seedDefault)}`,
    );
    assert.ok(!String(seedDefault.keyMasked).includes(KEY_IMAGES), `keyMasked 不得含完整 key：${snippet(seedDefault.keyMasked)}`);
    assert.equal(seedDefault.online, true, `default 应在线（mock /v1/models）：${snippet(seedDefault)}`);
    assert.deepEqual(seed.order, ["default"], `只有 default 时 order 应为 [default]：${snippet(seed.order)}`);
    assert.equal(seed.defaultProviderId, "default", `defaultProviderId 应为 default：${snippet(seed.defaultProviderId)}`);
    assertNoPlaintextKey(seed, [KEY_IMAGES, KEY_DEFAULT], "创建后 /api/providers 响应");
    assert.equal(typeof seedDefault.createdAt, "string");
    assert.equal(typeof seedDefault.updatedAt, "string");

    const seedModelsRes = await call("GET", "/api/models");
    expectStatus(seedModelsRes, 200, "创建后 GET /api/models");
    const seedModels = seedModelsRes.json;
    const seedModelsDefault = seedModels.providers.find((p) => p?.id === "default");
    assert.ok(seedModelsDefault, `/api/models 应包含 default：${snippet(seedModels.providers.map((p) => p?.id))}`);
    assert.equal(seedModelsDefault.mode, "images");
    assert.equal(seedModelsDefault.online, true);
    assert.equal(seedModels.defaultProviderId, "default");
    assertNoPlaintextKey(seedModels, [KEY_IMAGES, KEY_DEFAULT], "创建后 /api/models 响应");
    console.log("[ok] 空库：不再从 env 导入（初始 0 条），API 创建 default 后在线/掩码 key，接口无明文 key");

    // ---------------------------------------------------------------- 2) 创建 responses 供应商（key 落 SQLite）
    const createRes = await call("POST", "/api/providers", {
      label: "Beta 官方",
      mode: "responses",
      base: `${MOCK}/v1`,
      apiKey: KEY_RESPONSES,
      models: ["gpt-image-2.5-sunburst", "gpt-6.2-astra"],
    });
    expectStatus(createRes, 201, "创建 Beta");
    const created = createRes.json;
    assert.ok(created?.provider, `创建响应应有 provider：${snippet(created)}`);
    assert.ok(Array.isArray(created.order), `创建响应应有 order 数组：${snippet(created)}`);
    const betaId = created.provider.id;
    assert.match(String(betaId), /^pv_/, `新建供应商 id 应形如 pv_：${snippet(betaId)}`);
    assert.equal(created.provider.label, "Beta 官方");
    assert.equal(created.provider.mode, "responses");
    assert.equal(created.provider.base, `${MOCK}/v1`);
    assert.equal(created.provider.enabled, true, `新建供应商默认启用：${snippet(created.provider)}`);
    assert.equal(created.provider.keySet, true);
    assert.ok(String(created.provider.keyMasked).startsWith("test"), `keyMasked 应是掩码（test 开头）：${snippet(created.provider.keyMasked)}`);
    assert.ok(!String(created.provider.keyMasked).includes(KEY_RESPONSES), `keyMasked 不得含完整 key：${snippet(created.provider.keyMasked)}`);
    assert.deepEqual(created.provider.models, ["gpt-image-2.5-sunburst", "gpt-6.2-astra"], `models 应保留配置值：${snippet(created.provider.models)}`);
    assert.equal(created.provider.online, true, `新供应商应在线（mock /v1/models 对 test-key-responses 返回 2xx）：${snippet(created.provider)}`);
    assert.ok(created.order.includes(betaId), `order 应包含新供应商：${snippet(created.order)}`);
    assertNoPlaintextKey(created, [KEY_RESPONSES, KEY_IMAGES, KEY_DEFAULT], "创建响应");

    const listAfterCreate = await call("GET", "/api/providers");
    expectStatus(listAfterCreate, 200, "创建后 GET /api/providers");
    const afterCreate = listAfterCreate.json;
    assert.equal(afterCreate.providers.length, 2, `列表应变成 2 条：${snippet(afterCreate.providers.map((p) => p.id))}`);
    const betaRow = afterCreate.providers.find((p) => p.id === betaId);
    assert.ok(betaRow, `列表应包含新供应商：${snippet(afterCreate.providers.map((p) => p.id))}`);
    assert.equal(betaRow.mode, "responses");
    assert.equal(betaRow.keyMasked, created.provider.keyMasked, "列表里的 keyMasked 应与创建响应一致");
    assert.equal(betaRow.online, true);
    assert.deepEqual(betaRow.models, ["gpt-image-2.5-sunburst", "gpt-6.2-astra"]);
    assertNoPlaintextKey(afterCreate, [KEY_RESPONSES, KEY_IMAGES, KEY_DEFAULT], "供应商列表");

    const modelsAfterCreateRes = await call("GET", "/api/models");
    expectStatus(modelsAfterCreateRes, 200, "创建后 GET /api/models");
    const modelsAfterCreate = modelsAfterCreateRes.json;
    const betaModels = modelsAfterCreate.providers.find((p) => p?.id === betaId);
    assert.ok(betaModels, `/api/models 应包含新供应商：${snippet(modelsAfterCreate.providers?.map((p) => p?.id))}`);
    assert.equal(betaModels.mode, "responses");
    assert.ok(
      Array.isArray(betaModels.models) && betaModels.models.includes("gpt-image-2.5-sunburst"),
      `新供应商 models 应覆盖配置的图像模型：${snippet(betaModels.models)}`,
    );
    assert.ok(
      Array.isArray(betaModels.mainlineModels) && betaModels.mainlineModels.includes("gpt-6.2-astra"),
      `新供应商 mainlineModels 应含 gpt-6.2-astra：${snippet(betaModels.mainlineModels)}`,
    );
    assert.ok(modelsAfterCreate.order.includes(betaId), `模型列表 order 应包含新供应商：${snippet(modelsAfterCreate.order)}`);
    assertNoPlaintextKey(modelsAfterCreate, [KEY_RESPONSES, KEY_IMAGES, KEY_DEFAULT], "/api/models");

    const betaDbRow = await dbGet("SELECT id, label, api_key, enabled FROM providers WHERE id = ?", [betaId], "创建后读 providers");
    assert.ok(betaDbRow, "SQLite providers 表里应有新建供应商行");
    assert.equal(betaDbRow.label, "Beta 官方");
    assert.equal(typeof betaDbRow.api_key, "string");
    assert.ok(betaDbRow.api_key.length > 0, "SQLite 里 api_key 不应为空");
    assert.equal(betaDbRow.api_key, KEY_RESPONSES, "SQLite 里应存明文 key（只断言相等，不打印）");
    assert.equal(Number(betaDbRow.enabled), 1);
    console.log("[ok] 创建：POST 201 / id 形如 pv_ / 列表与模型同步 / key 真正写入 SQLite");

    // ---------------------------------------------------------------- 3) 修改：key 留空不覆盖
    const maskBefore = betaRow.keyMasked;
    const patchLabelRes = await call("PATCH", `/api/providers/${betaId}`, { label: "Beta 官方 2" });
    expectStatus(patchLabelRes, 200, "PATCH label");
    assert.equal(patchLabelRes.json.provider.label, "Beta 官方 2", `label 应更新：${snippet(patchLabelRes.json)}`);
    assert.equal(patchLabelRes.json.provider.keyMasked, maskBefore, "只改 label 时 keyMasked 不应变化");
    const afterLabelDb = await dbGet("SELECT api_key FROM providers WHERE id = ?", [betaId], "PATCH label 后读 key");
    assert.equal(afterLabelDb.api_key, KEY_RESPONSES, "PATCH 未传 apiKey 时 SQLite 里的 key 不应被覆盖");

    const patchKeyRes = await call("PATCH", `/api/providers/${betaId}`, { apiKey: KEY_IMAGES });
    expectStatus(patchKeyRes, 200, "PATCH apiKey");
    assert.equal(patchKeyRes.json.provider.label, "Beta 官方 2", "改 key 不应改变 label");
    assert.notEqual(patchKeyRes.json.provider.keyMasked, maskBefore, "改 key 后 keyMasked 应变化");
    assert.ok(!String(patchKeyRes.json.provider.keyMasked).includes(KEY_IMAGES), `keyMasked 不得含完整 key：${snippet(patchKeyRes.json.provider.keyMasked)}`);
    assertNoPlaintextKey(patchKeyRes.json, [KEY_IMAGES, KEY_RESPONSES, KEY_DEFAULT], "PATCH 响应");

    const listAfterPatchRes = await call("GET", "/api/providers");
    expectStatus(listAfterPatchRes, 200, "PATCH 后 GET /api/providers");
    const betaPatched = listAfterPatchRes.json.providers.find((p) => p.id === betaId);
    assert.ok(betaPatched, "列表应仍包含该供应商");
    assert.equal(betaPatched.label, "Beta 官方 2");
    assert.equal(betaPatched.keyMasked, patchKeyRes.json.provider.keyMasked, "GET 列表的 keyMasked 应与 PATCH 响应一致");
    const afterKeyDb = await dbGet("SELECT api_key FROM providers WHERE id = ?", [betaId], "PATCH key 后读 key");
    assert.equal(afterKeyDb.api_key, KEY_IMAGES, "新 key 应写入 SQLite（只断言相等，不打印）");
    console.log("[ok] 修改：label 生效；apiKey 留空不覆盖；新 key 落 SQLite 且接口只回掩码");

    // ---------------------------------------------------------------- 4) 连通性测试
    const testRes = await call("POST", `/api/providers/${betaId}/test`);
    expectStatus(testRes, 200, "POST /api/providers/:id/test");
    assert.equal(testRes.json.online, true, `beta（key=test-key-images）应在线：${snippet(testRes.json)}`);
    assert.equal(typeof testRes.json.latencyMs, "number", `latencyMs 应为 number：${snippet(testRes.json)}`);
    assert.equal(typeof testRes.json.checkedAt, "number", `checkedAt 应为时间戳：${snippet(testRes.json)}`);
    console.log(`[ok] 连通性测试：online=true / latencyMs=${testRes.json.latencyMs} / checkedAt 有值`);

    // ---------------------------------------------------------------- 5) 禁用 + 排序（只含 default）
    const disableRes = await call("PATCH", `/api/providers/${betaId}`, { enabled: false });
    expectStatus(disableRes, 200, "禁用 beta");
    assert.equal(disableRes.json.provider.enabled, false, `应显示 disabled：${snippet(disableRes.json.provider)}`);
    assert.equal(disableRes.json.provider.online, false, `禁用的供应商应判离线：${snippet(disableRes.json.provider)}`);
    assert.match(String(disableRes.json.provider.detail ?? ""), /禁用/, `禁用后 detail 应含「禁用」：${snippet(disableRes.json.provider.detail)}`);
    assert.ok(!disableRes.json.order.includes(betaId), `禁用的供应商不应出现在 order：${snippet(disableRes.json.order)}`);

    const listDisabledRes = await call("GET", "/api/providers");
    expectStatus(listDisabledRes, 200, "禁用后 GET /api/providers");
    const betaDisabled = listDisabledRes.json.providers.find((p) => p.id === betaId);
    assert.ok(betaDisabled, "禁用后列表里仍有该供应商（管理页要能看到）");
    assert.equal(betaDisabled.enabled, false);
    assert.equal(betaDisabled.online, false);
    assert.match(String(betaDisabled.detail ?? ""), /禁用/);
    assert.ok(!listDisabledRes.json.order.includes(betaId), `GET order 不应含禁用供应商：${snippet(listDisabledRes.json.order)}`);

    const modelsDisabledRes = await call("GET", "/api/models");
    expectStatus(modelsDisabledRes, 200, "禁用后 GET /api/models");
    assert.ok(
      !modelsDisabledRes.json.providers.some((p) => p?.id === betaId),
      `/api/models 不应包含禁用的供应商：${snippet(modelsDisabledRes.json.providers?.map((p) => p?.id))}`,
    );
    assert.ok(!modelsDisabledRes.json.order.includes(betaId), `模型 order 不应含禁用供应商：${snippet(modelsDisabledRes.json.order)}`);

    const orderOnlyDefaultRes = await call("PUT", "/api/providers/order", { order: ["default"] });
    expectStatus(orderOnlyDefaultRes, 200, "PUT /api/providers/order（只含 default）");
    assert.deepEqual(orderOnlyDefaultRes.json.order, ["default"], `PUT order 只含 default 时应返回 [default]：${snippet(orderOnlyDefaultRes.json)}`);
    const listOrderedRes = await call("GET", "/api/providers");
    assert.deepEqual(listOrderedRes.json.order, ["default"], `GET order 应与 PUT 一致：${snippet(listOrderedRes.json.order)}`);
    console.log("[ok] 禁用：enabled=false / online=false / detail 含「禁用」/ /api/models 排除；PUT order 生效");

    // ---------------------------------------------------------------- 6) 重新启用 + 排序（gamma, beta, default）
    // mock 的 /v1/responses 只接受 test-key / test-key-responses；第 3 步把 beta 的 key 改成了
    // test-key-images（用于验证「改 key」），生成前先恢复成 test-key-responses。
    const enableRes = await call("PATCH", `/api/providers/${betaId}`, { enabled: true, apiKey: KEY_RESPONSES });
    expectStatus(enableRes, 200, "重新启用 beta");
    assert.equal(enableRes.json.provider.enabled, true);
    assert.equal(enableRes.json.provider.online, true, `重新启用后应在线：${snippet(enableRes.json.provider)}`);
    assert.notEqual(enableRes.json.provider.keyMasked, patchKeyRes.json.provider.keyMasked, "恢复 key 后 keyMasked 应再次变化");
    assert.ok(!String(enableRes.json.provider.keyMasked).includes(KEY_RESPONSES), `keyMasked 不得含完整 key：${snippet(enableRes.json.provider.keyMasked)}`);

    const gammaRes = await call("POST", "/api/providers", {
      label: "Gamma",
      mode: "images",
      base: `${MOCK}/v1`,
      apiKey: KEY_IMAGES,
    });
    expectStatus(gammaRes, 201, "创建 Gamma");
    const gammaId = gammaRes.json.provider.id;
    assert.match(String(gammaId), /^pv_/, `Gamma id 应形如 pv_：${snippet(gammaId)}`);
    assert.equal(gammaRes.json.provider.label, "Gamma");
    assert.equal(gammaRes.json.provider.mode, "images");
    assert.equal(gammaRes.json.provider.enabled, true);
    assert.equal(gammaRes.json.provider.online, true, `Gamma 应在线：${snippet(gammaRes.json.provider)}`);
    assert.equal(gammaRes.json.provider.keySet, true);
    assertNoPlaintextKey(gammaRes, [KEY_IMAGES, KEY_RESPONSES, KEY_DEFAULT], "创建 Gamma 响应");

    const desiredOrder = [gammaId, betaId, "default"];
    const orderRes = await call("PUT", "/api/providers/order", { order: desiredOrder });
    expectStatus(orderRes, 200, "PUT /api/providers/order");
    assert.deepEqual(orderRes.json.order, desiredOrder, `PUT order 应返回新顺序：${snippet(orderRes.json.order)}`);

    const listReorderedRes = await call("GET", "/api/providers");
    expectStatus(listReorderedRes, 200, "排序后 GET /api/providers");
    assert.deepEqual(listReorderedRes.json.order, desiredOrder, `GET order 应与 PUT 一致：${snippet(listReorderedRes.json.order)}`);
    assert.deepEqual(
      listReorderedRes.json.providers.map((p) => p.id),
      desiredOrder,
      `providers 数组（含禁用）也应按 sortOrder 排列：${snippet(listReorderedRes.json.providers.map((p) => p.id))}`,
    );

    const modelsReorderedRes = await call("GET", "/api/models");
    expectStatus(modelsReorderedRes, 200, "排序后 GET /api/models");
    const modelsReordered = modelsReorderedRes.json;
    assert.deepEqual(modelsReordered.order, desiredOrder, `/api/models order 应与 PUT 一致：${snippet(modelsReordered.order)}`);
    assert.deepEqual(
      modelsReordered.providers.map((p) => p?.id),
      desiredOrder,
      `/api/models providers 顺序应与 order 一致：${snippet(modelsReordered.providers?.map((p) => p?.id))}`,
    );
    const firstTwo = modelsReordered.providers.slice(0, 2);
    assert.deepEqual(firstTwo.map((p) => p.id), [gammaId, betaId], `前两个应是启用的 gamma、beta：${snippet(firstTwo.map((p) => p.id))}`);
    for (const provider of firstTwo) assert.equal(provider.online, true, `排序前两位应在线：${snippet(provider)}`);
    assert.equal(modelsReordered.defaultProviderId, gammaId, `自动选择应是排序最靠前且在线的 gamma：${snippet(modelsReordered.defaultProviderId)}`);
    console.log("[ok] 重新启用 + 排序：PUT order → GET /api/providers 与 /api/models 顺序一致");

    // ---------------------------------------------------------------- 7) 用新供应商生成（走它自己的 key）
    const beforeGen = seen.length;
    const gen = await postGenerate({
      provider: betaId,
      model: "gpt-6.2-astra",
      prompt: "CRUD e2e",
      images: [],
      params: { ...GENERATE_PARAMS },
    });
    assert.equal(gen.status, 200, `指定 beta 生成返回 ${gen.status}：${snippet(gen.text)}`);
    const genDone = pickDone(gen.events, gen.json);
    assert.ok(genDone, `缺少 done 事件：${snippet(gen.text)}`);
    assert.equal(genDone.status, "completed", `done.status 应为 completed：${snippet(genDone.status)}`);
    assert.equal(genDone.provider?.id, betaId, `done.provider.id 应为 beta（${betaId}）：${snippet(genDone.provider)}`);
    assert.equal(genDone.provider?.mode, "responses");
    assert.ok(
      typeof genDone.asset?.url === "string" && genDone.asset.url.startsWith("/api/assets/"),
      `done.asset 应是本地资产：${snippet(genDone.asset)}`,
    );
    const genAssetRes = await request(`${APP}${genDone.asset.url}`, { headers: { cookie } }, 10_000);
    assert.equal(genAssetRes.status, 200, `done.asset 应可下载：${genAssetRes.status}`);
    assert.equal(genAssetRes.headers.get("content-type"), "image/png");
    assert.ok((await genAssetRes.arrayBuffer()).byteLength > 0, "生成图片应非空");
    const genSeen = seen.slice(beforeGen);
    const respReq = [...genSeen].reverse().find((r) => r.path === "/v1/responses");
    assert.ok(respReq, `mock 没收到 /v1/responses：${snippet(genSeen.map((r) => r.path))}`);
    assert.equal(
      respReq.auth,
      `Bearer ${KEY_RESPONSES}`,
      `生成应使用 beta 在 SQLite 里最新的 key（mock 只认 test-key / test-key-responses）`,
    );
    console.log("[ok] 生成：指定新供应商 beta → Responses 协议 + 使用它自己的 key + 资产落盘");

    // ---------------------------------------------------------------- 8) 校验错误（错误码 / 404）
    const bogusModeRes = await call("POST", "/api/providers", { label: "Bad", mode: "bogus", base: `${MOCK}/v1`, apiKey: "x" });
    expectStatus(bogusModeRes, 400, "非法 mode");
    assert.equal(bogusModeRes.json?.error?.code, "invalid_mode", `非法 mode 的 code 应为 invalid_mode：${snippet(bogusModeRes.json)}`);

    const missingKeyRes = await call("POST", "/api/providers", { label: "NoKey", mode: "responses", base: `${MOCK}/v1` });
    expectStatus(missingKeyRes, 400, "缺 apiKey");
    assert.equal(missingKeyRes.json?.error?.code, "missing_key", `缺 key 的 code 应为 missing_key：${snippet(missingKeyRes.json)}`);

    const badBaseRes = await call("POST", "/api/providers", { label: "BadBase", mode: "images", base: "ftp://x", apiKey: "x" });
    expectStatus(badBaseRes, 400, "非法 base");
    assert.equal(badBaseRes.json?.error?.code, "invalid_base", `非法 base 的 code 应为 invalid_base：${snippet(badBaseRes.json)}`);

    const missingPatchRes = await call("PATCH", "/api/providers/pv_not_exist", { label: "x" });
    expectStatus(missingPatchRes, 404, "PATCH 不存在的 id");

    const missingDeleteRes = await call("DELETE", "/api/providers/pv_not_exist");
    expectStatus(missingDeleteRes, 404, "DELETE 不存在的 id");
    console.log("[ok] 校验：invalid_mode / missing_key / invalid_base / PATCH·DELETE 404");

    // ---------------------------------------------------------------- 9) 删除
    const deleteRes = await call("DELETE", `/api/providers/${gammaId}`);
    expectStatus(deleteRes, 200, "DELETE gamma");
    assert.equal(deleteRes.json.ok, true, `DELETE 应返回 ok:true：${snippet(deleteRes.json)}`);
    assert.equal(deleteRes.json.id, gammaId);
    assert.ok(Array.isArray(deleteRes.json.order) && !deleteRes.json.order.includes(gammaId), `order 应移除被删供应商：${snippet(deleteRes.json.order)}`);

    const listAfterDeleteRes = await call("GET", "/api/providers");
    expectStatus(listAfterDeleteRes, 200, "删除后 GET /api/providers");
    assert.equal(
      listAfterDeleteRes.json.providers.length,
      2,
      `删除后列表应少一条：${snippet(listAfterDeleteRes.json.providers.map((p) => p.id))}`,
    );
    assert.ok(!listAfterDeleteRes.json.providers.some((p) => p.id === gammaId), "列表不应再有被删供应商");
    const modelsAfterDeleteRes = await call("GET", "/api/models");
    expectStatus(modelsAfterDeleteRes, 200, "删除后 GET /api/models");
    assert.ok(
      !modelsAfterDeleteRes.json.providers.some((p) => p?.id === gammaId),
      `/api/models 应同步移除被删供应商：${snippet(modelsAfterDeleteRes.json.providers?.map((p) => p?.id))}`,
    );
    assert.ok(!modelsAfterDeleteRes.json.order.includes(gammaId), "模型 order 应同步移除被删供应商");

    const deleteAgainRes = await call("DELETE", `/api/providers/${gammaId}`);
    expectStatus(deleteAgainRes, 404, "重复 DELETE");
    console.log("[ok] 删除：DELETE 200 / 列表与模型同步 / 重复删除 404");

    // ---------------------------------------------------------------- 10) 最终：DB 里所有真实 key 都不出现在任何接口响应里
    const finalAdminRes = await call("GET", "/api/providers");
    expectStatus(finalAdminRes, 200, "最终 GET /api/providers");
    const finalAdmin = finalAdminRes.json;
    const dbKeyRows = await dbQuery(
      (db) => db.prepare("SELECT api_key FROM providers").all(),
      "最终读 providers.api_key",
    );
    const realKeys = [...new Set(dbKeyRows.map((r) => String(r.api_key ?? "")).filter(Boolean))];
    assert.ok(realKeys.length >= 2, `SQLite 里应至少存着 default + beta 两个 key（实际 ${realKeys.length} 个）`);
    for (const provider of finalAdmin.providers) {
      for (const key of realKeys) {
        assert.ok(
          !String(provider.keyMasked ?? "").includes(key),
          `keyMasked 不得包含 SQLite 里的完整 key（供应商 ${provider.id}，key 长度 ${key.length}）`,
        );
      }
    }
    assertNoPlaintextKey(finalAdmin, realKeys, "最终 /api/providers 响应");

    const finalModelsRes = await call("GET", "/api/models");
    expectStatus(finalModelsRes, 200, "最终 GET /api/models");
    assert.ok(Array.isArray(finalModelsRes.json.providers) && finalModelsRes.json.providers.length >= 1, "最终 /api/models 应正常返回");
    assertNoPlaintextKey(finalModelsRes.json, realKeys, "最终 /api/models 响应");
    console.log(`[ok] 终检：${finalAdmin.providers.length} 个供应商、${realKeys.length} 个 SQLite key 均未以明文出现在接口响应`);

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
