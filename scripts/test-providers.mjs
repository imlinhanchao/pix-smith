/**
 * 多生图供应商端到端自测：
 *  - 起本地 mock 中转（/v1/models 按 key 区分目录、/v1/responses、/v1/images/*）
 *  - 用多供应商 env 起 Next dev（独立端口 3211 / 独立 SQLite），故意让内置 default 指向不可达端口
 *  - 覆盖 /api/models 的 providers / online / defaultProviderId / onlineResponsesProviderId
 *  - 覆盖 /api/generate：不传 provider 自动选在线、按 provider 指定（images / responses 各一次）、离线报错、未知 provider 400
 *  - 覆盖 MCP：令牌 → initialize / tools/list（provider 参数）→ tools/call generate_image（自动 / 指定）→ list_models
 *  - 覆盖表情包：默认 responses 供应商离线时自动用在线的那一个（静态 1 个表情）
 *
 * 运行：node scripts/test-providers.mjs
 * 需要：npm install（node_modules/next 存在），端口 3211 / 4110 空闲（可用 E2E_APP_PORT / E2E_MOCK_PORT 覆盖）。
 * 说明：mock 免费，不会调用真实供应商；脚本自行 spawn / 杀掉 Next dev，不会长期占用端口。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { startMockRightApi, PNG_BYTES } from "./mock-rightapi.mjs";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3211);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4110);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
/** 故意不可达：让内置 default 与 gamma 判离线 */
const OFFLINE_BASE = "http://127.0.0.1:4199/v1";
/** 与 test-images-mode.mjs 一样的图片生成参数示例 */
const BASE_PARAMS = {
  action: "auto",
  size: "1024x1024",
  quality: "low",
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

function snippet(value, max = 700) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "<空>";
  return text.length > max ? `${text.slice(0, max)}…（共 ${text.length} 字符）` : text;
}

const dotenv = readDotEnv(path.join(ROOT, ".env"));
const AUTH_USERNAME = dotenv.AUTH_USERNAME ?? process.env.AUTH_USERNAME ?? "admin";
const AUTH_PASSWORD = dotenv.AUTH_PASSWORD ?? process.env.AUTH_PASSWORD ?? "";
if (!AUTH_PASSWORD) throw new Error("缺少 AUTH_PASSWORD（.env 或环境变量）");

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
function request(url, init = {}, timeoutMs = 20_000) {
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

/** done 事件兼容两种实现：规范 SSE done，或（Lead 未改完时）非流式 JSON 直接返回 */
function pickDone(events, json) {
  const done = events.find((e) => e.type === "done");
  if (done) return done;
  if (json && json.type === "done") return json;
  if (json && typeof json === "object" && (json.runId || json.asset)) return { type: "done", ...json };
  return null;
}

/** 错误事件兼容 SSE error / 非流式 JSON error */
function pickError(events, json) {
  const evt = events.find((e) => e.type === "error");
  if (evt) return evt;
  if (json && json.error) return { type: "error", error: json.error };
  return null;
}

async function main() {
  const watchdog = setTimeout(() => {
    console.error("\n❌ 总体超时（300s），测试中止（不留下 Next dev / mock）");
    process.exit(1);
  }, 300_000);
  watchdog.unref?.();

  await mock.listen();
  console.log(`[mock] listening on ${MOCK}`);

  fs.rmSync(path.join(ROOT, ".tmp/e2e-providers"), { recursive: true, force: true });
  const env = {
    ...process.env,
    // 测试用进程环境变量覆盖项目 .env（否则会读到真实 key/供应商配置）
    PIXSMITH_ENV_OVERRIDE: "1",

    // 内置 default 供应商：responses 模式，端点不可达 → 离线
    IMAGE_API_MODE: "responses",
    OPENAI_API_BASE: OFFLINE_BASE,
    OPENAI_API_KEY: "sk-test-default",
    IMAGE_API_KEY: "sk-test-default",
    // 显式覆盖，避免 .env 里的真实中转配置漏进来
    IMAGE_API_BASE: OFFLINE_BASE,
    IMAGE_API_POLL_MS: "150",
    IMAGE_API_TIMEOUT_MS: "8000",
    // 额外供应商：alpha（images，在线）/ beta（responses，在线）/ gamma（images，离线）
    IMAGE_PROVIDERS: "alpha,beta,gamma",
    IMAGE_PROVIDER_ALPHA_MODE: "images",
    IMAGE_PROVIDER_ALPHA_LABEL: "Alpha Images",
    IMAGE_PROVIDER_ALPHA_BASE: `${MOCK}/v1`,
    IMAGE_PROVIDER_ALPHA_KEY: "test-key-images",
    IMAGE_PROVIDER_BETA_MODE: "responses",
    IMAGE_PROVIDER_BETA_LABEL: "Beta Responses",
    IMAGE_PROVIDER_BETA_BASE: `${MOCK}/v1`,
    IMAGE_PROVIDER_BETA_KEY: "test-key-responses",
    IMAGE_PROVIDER_GAMMA_MODE: "images",
    IMAGE_PROVIDER_GAMMA_LABEL: "Gamma Offline",
    IMAGE_PROVIDER_GAMMA_BASE: OFFLINE_BASE,
    IMAGE_PROVIDER_GAMMA_KEY: "test-key-images",
    DB_PATH: ".tmp/e2e-providers/app.db",
    IMAGE_DIR: ".tmp/e2e-providers/images",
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
    const authed = (init = {}) => ({ ...init, headers: { "content-type": "application/json", cookie, ...(init.headers ?? {}) } });

    async function postGenerate(payload, timeoutMs = 90_000) {
      const res = await request(
        `${APP}/api/generate`,
        authed({ method: "POST", body: JSON.stringify({ stream: true, ...payload }) }),
        timeoutMs,
      );
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* 是 SSE，不是 JSON */
      }
      return { res, status: res.status, contentType: res.headers.get("content-type") ?? "", text, json, events: parseSse(text) };
    }

    // ---------------------------------------------------------------- 1) /api/models
    const modelsRes = await request(`${APP}/api/models`, authed({ method: "GET" }));
    const modelsBody = await readBody(modelsRes);
    assert.equal(modelsRes.status, 200, `/api/models 返回 ${modelsRes.status}：${snippet(modelsBody.text)}`);
    const models = modelsBody.json;
    assert.ok(models, `/api/models 不是 JSON：${snippet(modelsBody.text)}`);
    const PROVIDER_IDS = ["default", "alpha", "beta", "gamma"];

    assert.ok(Array.isArray(models.providers), `/api/models 应有 providers 数组，实际：${snippet(models)}`);
    assert.deepEqual(
      models.providers.map((p) => p?.id),
      PROVIDER_IDS,
      `providers 的 id/顺序不对：${snippet(models.providers)}`,
    );
    if (Array.isArray(models.order)) {
      assert.deepEqual(models.order, PROVIDER_IDS, `order 应与 providers 一致：${snippet(models.order)}`);
    }
    const byId = Object.fromEntries(models.providers.map((p) => [p.id, p]));
    assert.equal(byId.default.online, false, `default 应离线：${snippet(byId.default)}`);
    assert.equal(byId.alpha.online, true, `alpha 应在线：${snippet(byId.alpha)}`);
    assert.equal(byId.beta.online, true, `beta 应在线：${snippet(byId.beta)}`);
    assert.equal(byId.gamma.online, false, `gamma 应离线：${snippet(byId.gamma)}`);
    assert.equal(models.defaultProviderId, "alpha", `自动选择应跳过离线的 default：${snippet(models.defaultProviderId)}`);
    assert.equal(models.onlineResponsesProviderId, "beta", `在线 Responses 供应商应为 beta：${snippet(models.onlineResponsesProviderId)}`);
    assert.equal(byId.alpha.mode, "images");
    assert.equal(byId.alpha.asyncTasks, true);
    assert.equal(byId.alpha.label, "Alpha Images");
    assert.equal(byId.beta.mode, "responses");
    assert.equal(byId.beta.label, "Beta Responses");
    assert.equal(byId.gamma.label, "Gamma Offline");
    assert.ok(
      Array.isArray(byId.alpha.models) && byId.alpha.models.includes("gpt-image-2"),
      `alpha.models 应来自 mock 的 test-key-images 目录（含 gpt-image-2）：${snippet(byId.alpha.models)}`,
    );
    assert.ok(
      Array.isArray(byId.beta.mainlineModels) && byId.beta.mainlineModels.includes("gpt-6.2-astra"),
      `beta.mainlineModels 应含 gpt-6.2-astra：${snippet(byId.beta.mainlineModels)}`,
    );
    assert.equal(byId.alpha.generationsPath, "/images/generations");
    assert.equal(byId.beta.generationsPath, "/responses");
    console.log("[ok] /api/models：providers 顺序 / 在线状态 / 自动选择 / 模型目录");

    // ---------------------------------------------------------------- 2) 不传 provider → 自动选 alpha（images）
    const beforeAuto = seen.length;
    const auto = await postGenerate({
      model: "gpt-image-2.6-sunburst",
      prompt: "一只戴着太空头盔的橘猫",
      images: [],
      params: { ...BASE_PARAMS, imageModel: "gpt-image-2" },
    });
    assert.equal(auto.status, 200, `自动选择生成返回 ${auto.status}：${snippet(auto.text)}`);
    assert.equal(auto.events[0]?.type, "start", `首个 SSE 事件应是 start：${snippet(auto.text)}`);
    assert.ok(auto.events.some((e) => e.type === "progress"), `应有 progress 事件：${snippet(auto.text)}`);
    const autoDone = pickDone(auto.events, auto.json);
    assert.ok(autoDone, `缺少 done 事件：${snippet(auto.text)}`);
    assert.equal(autoDone.status, "completed");
    assert.equal(autoDone.provider?.id, "alpha", `done.provider.id 应为 alpha：${snippet(autoDone.provider)}`);
    assert.ok(
      typeof autoDone.asset?.url === "string" && autoDone.asset.url.startsWith("/api/assets/"),
      `done.asset 应是本地资产：${snippet(autoDone.asset)}`,
    );
    const autoSeen = seen.slice(beforeAuto);
    const genReq = [...autoSeen].reverse().find((r) => r.path === "/v1/images/generations");
    assert.ok(genReq, `mock 没收到 /v1/images/generations：${snippet(autoSeen.map((r) => r.path))}`);
    assert.equal(genReq.auth, "Bearer test-key-images", `自动选择后应使用 alpha 的 key：${genReq.auth}`);
    assert.equal(genReq.body?.model, "gpt-image-2");
    const autoAsset = await request(`${APP}${autoDone.asset.url}`, { headers: { cookie } }, 10_000);
    assert.equal(autoAsset.status, 200);
    assert.equal(autoAsset.headers.get("content-type"), "image/png");
    assert.ok((await autoAsset.arrayBuffer()).byteLength > 0);
    console.log("[ok] 不传 provider：自动选中在线的 alpha（images 协议 + 正确 key + 资产落盘）");

    // ---------------------------------------------------------------- 3) provider=beta（Responses）
    const beforeBeta = seen.length;
    const beta = await postGenerate({
      model: "gpt-6.2-astra",
      provider: "beta",
      prompt: "一只戴着太空头盔的橘猫",
      images: [],
      params: { ...BASE_PARAMS, imageModel: "gpt-image-2.5-sunburst" },
    });
    assert.equal(beta.status, 200, `指定 beta 生成返回 ${beta.status}：${snippet(beta.text)}`);
    const betaDone = pickDone(beta.events, beta.json);
    assert.ok(betaDone, `缺少 done 事件：${snippet(beta.text)}`);
    assert.equal(betaDone.status, "completed");
    assert.equal(betaDone.provider?.id, "beta", `done.provider.id 应为 beta：${snippet(betaDone.provider)}`);
    assert.ok(
      typeof betaDone.asset?.url === "string" && betaDone.asset.url.startsWith("/api/assets/"),
      `done.asset 应是本地资产：${snippet(betaDone.asset)}`,
    );
    const betaSeen = seen.slice(beforeBeta);
    const respReq = [...betaSeen].reverse().find((r) => r.path === "/v1/responses");
    assert.ok(respReq, `mock 没收到 /v1/responses：${snippet(betaSeen.map((r) => r.path))}`);
    assert.equal(respReq.auth, "Bearer test-key-responses", `beta 应使用自己的 key：${respReq.auth}`);
    const genTool = (Array.isArray(respReq.body?.tools) ? respReq.body.tools : []).find((t) => t?.type === "image_generation");
    assert.ok(genTool, `Responses 请求应带 image_generation 工具：${snippet(respReq.body)}`);
    assert.equal(genTool.model, "gpt-image-2.5-sunburst");
    const betaAsset = await request(`${APP}${betaDone.asset.url}`, { headers: { cookie } }, 10_000);
    assert.equal(betaAsset.status, 200);
    assert.equal(betaAsset.headers.get("content-type"), "image/png");
    assert.ok((await betaAsset.arrayBuffer()).byteLength > 0);
    const betaRunRes = await request(`${APP}/api/runs/${betaDone.runId}`, { headers: { cookie } });
    assert.equal(betaRunRes.status, 200);
    const betaRun = await betaRunRes.json();
    assert.equal(betaRun.run?.status, "ok", `run.status 应为 ok：${snippet(betaRun.run)}`);
    assert.equal(betaRun.request?._provider, "beta", `历史 request._provider 应为 beta：${snippet(betaRun.request)}`);
    assert.equal(betaRun.request?.model, "gpt-6.2-astra");
    console.log("[ok] provider=beta：Responses 协议 + 正确 key + base64 落盘 + 历史 _provider");

    // ---------------------------------------------------------------- 4) 显式选离线 provider=gamma → 明确报错
    const gamma = await postGenerate({
      model: "gpt-image-2.6-sunburst",
      provider: "gamma",
      prompt: "离线供应商测试",
      images: [],
      params: { ...BASE_PARAMS, imageModel: "gpt-image-2" },
    });
    const gammaErr = pickError(gamma.events, gamma.json);
    assert.ok(gammaErr, `显式选择离线供应商应返回 error：${snippet(gamma.text)}`);
    const gammaMsg = String(gammaErr.error?.message ?? gammaErr.message ?? "").trim();
    assert.ok(gammaMsg.length > 0, `离线供应商的错误消息不应为空：${snippet(gammaErr)}`);
    console.log(`[ok] 显式选离线 gamma：返回明确错误（${gammaMsg.slice(0, 120)}）`);

    // ---------------------------------------------------------------- 5) 未知 provider → 400 unknown_provider（JSON）
    const unknownRes = await request(
      `${APP}/api/generate`,
      authed({
        method: "POST",
        body: JSON.stringify({
          stream: true,
          model: "gpt-image-2.6-sunburst",
          provider: "nope",
          prompt: "未知供应商",
          images: [],
          params: { ...BASE_PARAMS, imageModel: "gpt-image-2" },
        }),
      }),
      30_000,
    );
    const unknownText = await unknownRes.text();
    assert.equal(unknownRes.status, 400, `未知 provider 应返回 400，实际 ${unknownRes.status}：${snippet(unknownText)}`);
    assert.ok(
      (unknownRes.headers.get("content-type") ?? "").includes("application/json"),
      `未知 provider 应返回 JSON 而不是 SSE：${snippet(unknownText)}`,
    );
    let unknownBody = null;
    try {
      unknownBody = JSON.parse(unknownText);
    } catch {
      unknownBody = null;
    }
    assert.equal(unknownBody?.error?.code, "unknown_provider", `error.code 应为 unknown_provider：${snippet(unknownBody ?? unknownText)}`);
    console.log("[ok] 未知 provider：400 + error.code=unknown_provider");

    // ---------------------------------------------------------------- 6) MCP
    const tokenRes = await request(`${APP}/api/tokens`, authed({ method: "POST", body: JSON.stringify({ name: "e2e-providers" }) }));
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
        const text = await res.text();
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        return { status: res.status, text, json };
      }

      const init = await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "e2e-providers", version: "1.0.0" },
      });
      assert.equal(init.status, 200, `MCP initialize 返回 ${init.status}：${snippet(init.text)}`);
      assert.equal(init.json?.result?.serverInfo?.name, "pixsmith", `initialize serverInfo 不对：${snippet(init.json)}`);

      const list = await rpc("tools/list", {});
      assert.equal(list.status, 200, `tools/list 返回 ${list.status}：${snippet(list.text)}`);
      const tools = Array.isArray(list.json?.result?.tools) ? list.json.result.tools : [];
      const genToolSchema = tools.find((t) => t?.name === "generate_image");
      assert.ok(genToolSchema, `tools/list 里应有 generate_image：${snippet(tools.map((t) => t?.name))}`);
      assert.ok(
        genToolSchema.inputSchema?.properties?.provider,
        `generate_image.inputSchema 应有 provider 参数：${snippet(genToolSchema.inputSchema)}`,
      );
      assert.ok(tools.some((t) => t?.name === "list_models"), "tools/list 里应有 list_models");

      function toolMeta(call) {
        const result = call.json?.result;
        assert.ok(result, `tools/call 没有 result：${snippet(call.text)}`);
        assert.ok(!result.isError, `tools/call 不应返回错误：${snippet(result.content ?? result)}`);
        const textBlock = Array.isArray(result.content) ? result.content.find((c) => c?.type === "text") : null;
        assert.ok(textBlock, `tools/call 结果缺少 text content：${snippet(result.content)}`);
        let meta = null;
        try {
          meta = JSON.parse(textBlock.text);
        } catch {
          meta = null;
        }
        assert.ok(meta && typeof meta === "object", `tools/call 的 text 应是 JSON：${snippet(textBlock.text)}`);
        assert.ok(
          (result.content ?? []).some((c) => c?.type === "image"),
          `tools/call 结果应包含 image content：${snippet((result.content ?? []).map((c) => c?.type))}`,
        );
        return meta;
      }

      // 6a) 不传 provider → 自动 alpha（images）
      const beforeMcpAuto = seen.length;
      const callAuto = await rpc("tools/call", {
        name: "generate_image",
        arguments: { prompt: "一只戴着太空头盔的橘猫", model: "gpt-image-2", quality: "low" },
      });
      const metaAuto = toolMeta(callAuto);
      assert.equal(metaAuto.provider?.id, "alpha", `MCP 自动选择应为 alpha：${snippet(metaAuto.provider)}`);
      const mcpAutoSeen = seen.slice(beforeMcpAuto);
      assert.ok(
        mcpAutoSeen.some((r) => r.path === "/v1/images/generations" && r.auth === "Bearer test-key-images"),
        `MCP 自动选择应请求 alpha 的 Images 端点：${snippet(mcpAutoSeen.map((r) => `${r.path} ${r.auth}`))}`,
      );

      // 6b) 指定 provider=beta（responses）
      const beforeMcpBeta = seen.length;
      const callBeta = await rpc("tools/call", {
        name: "generate_image",
        arguments: { prompt: "一只戴着太空头盔的橘猫", provider: "beta" },
      });
      const metaBeta = toolMeta(callBeta);
      assert.equal(metaBeta.provider?.id, "beta", `MCP 指定 beta 应生效：${snippet(metaBeta.provider)}`);
      const mcpBetaSeen = seen.slice(beforeMcpBeta);
      assert.ok(
        mcpBetaSeen.some((r) => r.path === "/v1/responses" && r.auth === "Bearer test-key-responses"),
        `MCP 指定 beta 应请求 Responses 端点：${snippet(mcpBetaSeen.map((r) => `${r.path} ${r.auth}`))}`,
      );

      // 6c) list_models 暴露 providers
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
      assert.ok(mcpModels, `MCP list_models 的 text 应是 JSON：${snippet(modelsText)}`);
      assert.ok(Array.isArray(mcpModels.providers), `MCP list_models 应含 providers：${snippet(mcpModels)}`);
      assert.deepEqual(mcpModels.providers.map((p) => p?.id), PROVIDER_IDS, `MCP providers 顺序不对：${snippet(mcpModels.providers)}`);
      const mcpOnline = Object.fromEntries(mcpModels.providers.map((p) => [p.id, p.online]));
      assert.deepEqual(mcpOnline, { default: false, alpha: true, beta: true, gamma: false }, `MCP providers 在线状态不对：${snippet(mcpOnline)}`);
      assert.equal(mcpModels.defaultProviderId, "alpha", `MCP defaultProviderId 应为 alpha：${snippet(mcpModels.defaultProviderId)}`);
      console.log("[ok] MCP：initialize / tools/list(provider) / generate_image 自动+指定 / list_models");
    } finally {
      if (tokenId) {
        await request(`${APP}/api/tokens/${tokenId}`, authed({ method: "DELETE" })).catch(() => {});
      }
    }

    // ---------------------------------------------------------------- 7) 表情包：自动用在线 responses 供应商（beta）
    const beforeSticker = seen.length;
    const stickerRes = await request(
      `${APP}/api/stickers`,
      authed({ method: "POST", body: JSON.stringify({ character: "橘猫", expressions: ["happy"], mode: "static" }) }),
      120_000,
    );
    const stickerText = await stickerRes.text();
    assert.equal(stickerRes.status, 200, `表情包返回 ${stickerRes.status}：${snippet(stickerText)}`);
    const stickerEvents = parseSse(stickerText);
    const stickerDone = stickerEvents.find((e) => e.type === "done");
    assert.ok(stickerDone, `表情包应返回 done 事件：${snippet(stickerText)}`);
    assert.ok(
      Array.isArray(stickerDone.items) && stickerDone.items.length > 0,
      `表情包 done.items 应至少 1 张：${snippet(stickerDone.items)}`,
    );
    const stickerSeen = seen.slice(beforeSticker);
    const stickerRespReq = [...stickerSeen].reverse().find((r) => r.path === "/v1/responses");
    assert.ok(stickerRespReq, `表情包没请求 Responses 端点：${snippet(stickerSeen.map((r) => r.path))}`);
    assert.equal(stickerRespReq.auth, "Bearer test-key-responses", `表情包应自动用在线的 beta：${stickerRespReq.auth}`);
    console.log("[ok] 表情包：默认 responses 供应商离线 → 自动使用在线的 beta");

    // ---------------------------------------------------------------- 8) 能力置灰：/api/analyze 与 /api/stickers 的 provider 参数
    // 视觉分析只允许 responses；表情包只允许支持透明背景的供应商（responses / gemini）
    const pngDataUrl = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
    const analyzePayload = (provider) => ({
      provider,
      model: "gpt-6.2-astra",
      prompt: "这张图里是什么",
      detail: "auto",
      images: [{ kind: "data", dataUrl: pngDataUrl }],
    });
    async function postJson(pathname, payload, timeoutMs = 30_000) {
      const res = await request(
        `${APP}${pathname}`,
        authed({ method: "POST", body: JSON.stringify(payload) }),
        timeoutMs,
      );
      return { res, status: res.status, ...(await readBody(res)) };
    }

    // 8a) analyze + alpha（images）→ 400 provider_mode_mismatch
    const analyzeImages = await postJson("/api/analyze", analyzePayload("alpha"));
    assert.equal(analyzeImages.status, 400, `analyze 指定 images 供应商应返回 400：${snippet(analyzeImages.text)}`);
    assert.equal(
      analyzeImages.json?.error?.code,
      "provider_mode_mismatch",
      `analyze + alpha 的 error.code 应为 provider_mode_mismatch：${snippet(analyzeImages.json)}`,
    );

    // 8b) analyze + beta（responses）→ 200，且 mock 收到 beta 的 /v1/responses（auth 断言）
    const beforeAnalyze = seen.length;
    const analyzeBeta = await postJson("/api/analyze", analyzePayload("beta"), 120_000);
    assert.equal(analyzeBeta.status, 200, `analyze 指定 responses 供应商应返回 200：${snippet(analyzeBeta.text)}`);
    assert.ok(analyzeBeta.json?.runId, `analyze 应返回 runId：${snippet(analyzeBeta.json)}`);
    const analyzeSeen = seen.slice(beforeAnalyze);
    const analyzeRespReq = [...analyzeSeen].reverse().find((r) => r.path === "/v1/responses");
    assert.ok(analyzeRespReq, `analyze 应请求 beta 的 /v1/responses：${snippet(analyzeSeen.map((r) => r.path))}`);
    assert.equal(
      analyzeRespReq.auth,
      "Bearer test-key-responses",
      `analyze 应使用 beta 的 key：${snippet(analyzeRespReq.auth)}`,
    );

    // 8c) stickers + alpha（images，不支持透明背景）→ 400 provider_unsupported
    const stickerImages = await postJson("/api/stickers", {
      provider: "alpha",
      character: "橘猫",
      expressions: ["happy"],
      mode: "static",
    });
    assert.equal(stickerImages.status, 400, `stickers 指定 images 供应商应返回 400：${snippet(stickerImages.text)}`);
    assert.equal(
      stickerImages.json?.error?.code,
      "provider_unsupported",
      `stickers + alpha 的 error.code 应为 provider_unsupported：${snippet(stickerImages.json)}`,
    );

    // 8d) stickers + beta（responses）显式指定 → SSE done 且 items 非空
    const beforeStickerBeta = seen.length;
    const stickerBetaRes = await request(
      `${APP}/api/stickers`,
      authed({
        method: "POST",
        body: JSON.stringify({ provider: "beta", character: "橘猫", expressions: ["happy"], mode: "static" }),
      }),
      120_000,
    );
    const stickerBetaText = await stickerBetaRes.text();
    assert.equal(stickerBetaRes.status, 200, `显式指定 beta 的表情包返回 ${stickerBetaRes.status}：${snippet(stickerBetaText)}`);
    const stickerBetaDone = parseSse(stickerBetaText).find((e) => e.type === "done");
    assert.ok(stickerBetaDone, `显式指定 beta 的表情包应返回 done：${snippet(stickerBetaText)}`);
    assert.ok(
      Array.isArray(stickerBetaDone.items) && stickerBetaDone.items.length > 0,
      `显式指定 beta 的表情包 done.items 应至少 1 张：${snippet(stickerBetaDone.items)}`,
    );
    const stickerBetaSeen = seen.slice(beforeStickerBeta);
    const stickerBetaReq = [...stickerBetaSeen].reverse().find((r) => r.path === "/v1/responses");
    assert.ok(stickerBetaReq, `显式指定 beta 应请求 /v1/responses：${snippet(stickerBetaSeen.map((r) => r.path))}`);
    assert.equal(
      stickerBetaReq.auth,
      "Bearer test-key-responses",
      `显式指定 beta 时应使用 beta 的 key：${snippet(stickerBetaReq.auth)}`,
    );

    // 8e) 未知 provider：analyze / stickers 都应 400 unknown_provider
    const analyzeUnknown = await postJson("/api/analyze", analyzePayload("nope"));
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
    console.log("[ok] 能力置灰：analyze 仅 responses / stickers 拒绝 images / 显式指定 beta 生效 / 未知 provider 400 unknown_provider");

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
