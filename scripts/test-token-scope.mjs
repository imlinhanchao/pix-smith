/**
 * MCP 令牌「可用供应商授权」端到端自测：
 *  - 起本地 mock（scripts/mock-rightapi.mjs，4110）
 *  - 起 Next dev（3217 / .tmp/e2e-token-scope），登录后创建 default/alpha（images）/ beta（responses）三个供应商
 *  - 覆盖：
 *    1) POST /api/tokens 带 providers:["alpha"] → tokenRecord.providers 正确；GET /api/tokens 同步
 *    2) MCP list_models 按令牌收窄：providers/order/defaultProviderId/restricted/allowedProviderIds
 *    3) generate_image 不传 provider → 只在授权集合里自动选（alpha + 正确 mock key）
 *    4) generate_image 传未授权 provider → isError + provider_not_allowed
 *    5) generate_image 传不存在的 provider → unknown_provider
 *    6) 授权为空数组 [] → list_models 空、generate_image no_provider/no_online_provider；estimate_vision_tokens 不受影响
 *    7) 不传 providers = 全部（restricted=false、allowedProviderIds=null）
 *    8) PATCH /api/tokens/:id 修改授权后 list_models 立即变化（放开 / 收回）
 *    9) POST /api/tokens 带未知 provider id → 400 unknown_provider
 *    10) generate_sticker_pack 按授权过滤（未授权 → isError + provider_not_allowed）
 *    11) 吊销令牌后 /api/mcp → 401
 *    12) 收尾：GET /api/tokens 无明文 token（只有 prefix），无真实 key
 *
 * 运行：node scripts/test-token-scope.mjs
 * 需要：npm install（node_modules/next 存在），端口 3217 / 4110 空闲（可用 E2E_APP_PORT / E2E_MOCK_PORT 覆盖）。
 * 说明：mock 免费；脚本自行 spawn / 杀掉 Next dev 与 mock，不会长期占用端口。
 *       mock 4110 与其它 E2E 共用，必须顺序运行，不要并发。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { startMockRightApi } from "./mock-rightapi.mjs";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3217);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4110);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const OFFLINE_BASE = "http://127.0.0.1:4199/v1";

const TEMP_DIR = path.join(ROOT, ".tmp/e2e-token-scope");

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

/** 已知测试 key：日志里只打码非 mock key */
const KNOWN_KEYS = ["sk-test-default"];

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

// 本地 mock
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

/** 所有 HTTP 请求都带超时，任何一步卡住都会快速失败并给出片段 */
function request(url, init = {}, timeoutMs = 25_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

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

/** 从 MCP tools/call 结果里取 text 内容 */
function toolTexts(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content.filter((c) => c?.type === "text").map((c) => String(c.text ?? ""));
}

/** 解析 MCP 结果 text 里的 JSON：优先整体 JSON，其次用正则找 code */
function toolJson(result) {
  for (const text of toolTexts(result)) {
    try {
      return JSON.parse(text);
    } catch {
      /* 继续下一个 */
    }
  }
  return null;
}

function toolErrorCode(result) {
  const obj = toolJson(result);
  const fromObj = obj && typeof obj === "object" ? (obj.code ?? obj.error?.code ?? obj.error_code ?? null) : null;
  if (fromObj) return String(fromObj);
  for (const text of toolTexts(result)) {
    const m = /"code"\s*:\s*"([a-z0-9_]+)"/i.exec(text) ?? /(provider_not_allowed|unknown_provider|no_provider|no_online_provider)/.exec(text);
    if (m) return m[1];
  }
  return null;
}

function toolMeta(result) {
  const obj = toolJson(result);
  if (obj && typeof obj === "object" && !obj.error) return obj;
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
    console.error("   请等其它 E2E 结束后顺序运行：node scripts/test-token-scope.mjs");
    process.exit(1);
  }
  console.log(`[mock] listening on ${MOCK}`);

  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  const env = {
    ...process.env,
    PIXSMITH_ENV_OVERRIDE: "1",

    IMAGE_API_POLL_MS: "150",
    IMAGE_API_TIMEOUT_MS: "8000",

    DB_PATH: ".tmp/e2e-token-scope/app.db",
    IMAGE_DIR: ".tmp/e2e-token-scope/images",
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

    // 供应商不再从 .env 导入：default（images）/ alpha（images）/ beta（responses）三条
    async function createProvider(spec) {
      const res = await fetch(`${APP}/api/providers`, authed({ method: "POST", body: JSON.stringify(spec) }));
      assert.equal(res.status, 201, `创建供应商 ${spec.id} 失败：${res.status} ${await res.text()}`);
    }
    await createProvider({ id: "default", label: "Default", mode: "images", base: `${MOCK}/v1`, apiKey: "test-key-images" });
    await createProvider({ id: "alpha", label: "Alpha", mode: "images", base: `${MOCK}/v1`, apiKey: "test-key-images" });
    await createProvider({ id: "beta", label: "Beta", mode: "responses", base: `${MOCK}/v1`, apiKey: "test-key-responses" });

    /** 带 cookie 的 REST 调用 */
    async function rest(method, pathname, body, timeoutMs = 30_000) {
      const init = { method };
      if (body !== undefined) init.body = JSON.stringify(body);
      const res = await request(`${APP}${pathname}`, authed(init), timeoutMs);
      const { text, json } = await readBody(res);
      return { res, status: res.status, text, json };
    }

    /** 创建令牌；用 cookie */
    async function createToken(name, providers) {
      const body = { name };
      if (providers !== undefined) body.providers = providers;
      const r = await rest("POST", "/api/tokens", body);
      return r;
    }

    /** 创建一个带令牌的 MCP RPC 客户端 */
    function mcpClient(token) {
      let rpcId = 0;
      return async function rpc(method, params) {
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
          60_000,
        );
        const { text, json } = await readBody(res);
        return { status: res.status, text, json };
      };
    }

    async function initAndListModels(token, label) {
      const rpc = mcpClient(token);
      const init = await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: `e2e-token-scope-${label}`, version: "1.0.0" },
      });
      assert.equal(init.status, 200, `[${label}] MCP initialize 返回 ${init.status}：${snippet(init.text)}`);
      const call = await rpc("tools/call", { name: "list_models", arguments: {} });
      assert.equal(call.status, 200, `[${label}] list_models 返回 ${call.status}：${snippet(call.text)}`);
      const result = call.json?.result;
      assert.ok(result, `[${label}] list_models 没有 result：${snippet(call.text)}`);
      assert.ok(!result.isError, `[${label}] list_models 不应 isError：${snippet(result.content ?? result)}`);
      const data = toolJson(result);
      assert.ok(data && typeof data === "object", `[${label}] list_models 的 text 应是 JSON：${snippet(result.content)}`);
      return { rpc, data, result };
    }

    // ---------------------------------------------------------------- 1) 创建令牌 A（providers:["alpha"]）
    const tokenARes = await createToken("令牌 A", ["alpha"]);
    assert.equal(tokenARes.status, 201, `创建令牌 A 返回 ${tokenARes.status}：${snippet(tokenARes.text)}`);
    const tokenA = tokenARes.json?.token;
    const recordA = tokenARes.json?.tokenRecord;
    assert.ok(typeof tokenA === "string" && tokenA.startsWith("mcp_"), `令牌 A 明文应以 mcp_ 开头：${snippet(tokenA)}`);
    assert.ok(recordA, `创建令牌 A 应返回 tokenRecord：${snippet(tokenARes.json)}`);
    assert.deepEqual(recordA.providers, ["alpha"], `令牌 A 的 tokenRecord.providers 应为 ["alpha"]：${snippet(recordA)}`);
    const idA = recordA.id;

    let tokensList = await rest("GET", "/api/tokens");
    assert.equal(tokensList.status, 200, `GET /api/tokens 返回 ${tokensList.status}：${snippet(tokensList.text)}`);
    const tokenRowA = (tokensList.json?.tokens ?? []).find((t) => t?.id === idA);
    assert.ok(tokenRowA, `GET /api/tokens 应包含令牌 A：${snippet(tokensList.json?.tokens?.map((t) => t?.id))}`);
    assert.deepEqual(tokenRowA.providers, ["alpha"], `GET /api/tokens 中令牌 A.providers 应为 ["alpha"]：${snippet(tokenRowA)}`);
    console.log("[ok] 创建令牌 A：201 / mcp_ 前缀 / tokenRecord.providers=[alpha] / 列表同步");

    // ---------------------------------------------------------------- 2) 令牌 A 的 list_models 只含 alpha
    const aCtx = await initAndListModels(tokenA, "A");
    const aModels = aCtx.data;
    const aProviderIds = (aModels.providers ?? []).map((p) => p?.id);
    assert.deepEqual(aProviderIds, ["alpha"], `令牌 A 的 list_models.providers 应只有 alpha：${snippet(aModels.providers)}`);
    assert.deepEqual(aModels.order, ["alpha"], `令牌 A 的 list_models.order 应为 ["alpha"]：${snippet(aModels.order)}`);
    assert.equal(aModels.defaultProviderId, "alpha", `令牌 A 的 defaultProviderId 应为 alpha：${snippet(aModels.defaultProviderId)}`);
    assert.equal(aModels.restricted, true, `令牌 A 的 restricted 应为 true：${snippet(aModels.restricted)}`);
    assert.deepEqual(aModels.allowedProviderIds, ["alpha"], `令牌 A 的 allowedProviderIds 应为 ["alpha"]：${snippet(aModels.allowedProviderIds)}`);
    assert.equal(aModels.onlineResponsesProviderId, null, `令牌 A 未授权 beta，onlineResponsesProviderId 应为 null：${snippet(aModels.onlineResponsesProviderId)}`);
    // tools/list 正常，且 generate_sticker_pack 暴露 provider 参数
    const toolsList = await aCtx.rpc("tools/list", {});
    assert.equal(toolsList.status, 200, `tools/list 返回 ${toolsList.status}：${snippet(toolsList.text)}`);
    const tools = Array.isArray(toolsList.json?.result?.tools) ? toolsList.json.result.tools : [];
    const stickerTool = tools.find((t) => t?.name === "generate_sticker_pack");
    assert.ok(stickerTool, `tools/list 应含 generate_sticker_pack：${snippet(tools.map((t) => t?.name))}`);
    assert.ok(
      stickerTool.inputSchema?.properties?.provider,
      `generate_sticker_pack.inputSchema 应有 provider 参数：${snippet(stickerTool.inputSchema)}`,
    );
    console.log("[ok] 令牌 A list_models：providers/order/defaultProviderId 收窄到 alpha，restricted=true，allowedProviderIds=[alpha]");

    // ---------------------------------------------------------------- 3) 令牌 A 不传 provider 自动选 alpha
    const beforeAuto = seen.length;
    const aGen = await aCtx.rpc("tools/call", {
      name: "generate_image",
      arguments: { prompt: "令牌 A 自动选择", model: "gpt-image-2" },
    });
    const aGenResult = aGen.json?.result;
    assert.ok(aGenResult, `令牌 A generate_image 没有 result：${snippet(aGen.text)}`);
    assert.ok(!aGenResult.isError, `令牌 A generate_image 不应失败：${snippet(aGenResult.content ?? aGenResult)}`);
    const aGenMeta = toolMeta(aGenResult);
    assert.equal(aGenMeta?.provider?.id, "alpha", `令牌 A generate_image 应自动选 alpha：${snippet(aGenMeta?.provider)}`);
    const autoSeen = seen.slice(beforeAuto);
    const autoReq = [...autoSeen].reverse().find((r) => r.path === "/v1/images/generations");
    assert.ok(autoReq, `令牌 A generate_image 应请求 /v1/images/generations：${snippet(autoSeen.map((r) => r.path))}`);
    assert.equal(autoReq.auth, "Bearer test-key-images", `自动选择应使用 alpha 的 key：${snippet(autoReq.auth)}`);
    console.log("[ok] 令牌 A generate_image 不传 provider：自动选中授权的 alpha，mock 收到 alpha 的 images 请求");

    // ---------------------------------------------------------------- 4) 令牌 A 传未授权 provider=beta → provider_not_allowed
    const aBeta = await aCtx.rpc("tools/call", {
      name: "generate_image",
      arguments: { prompt: "令牌 A 越权", provider: "beta" },
    });
    const aBetaResult = aBeta.json?.result;
    assert.ok(aBetaResult, `令牌 A generate_image(beta) 没有 result：${snippet(aBeta.text)}`);
    assert.equal(aBetaResult.isError, true, `令牌 A 传未授权 beta 应 isError：${snippet(aBetaResult)}`);
    assert.equal(
      toolErrorCode(aBetaResult),
      "provider_not_allowed",
      `未授权 provider 的 code 应为 provider_not_allowed：${snippet(toolTexts(aBetaResult))}`,
    );

    // ---------------------------------------------------------------- 5) 令牌 A 传不存在 provider → unknown_provider
    const aNope = await aCtx.rpc("tools/call", {
      name: "generate_image",
      arguments: { prompt: "令牌 A 未知供应商", provider: "nope" },
    });
    const aNopeResult = aNope.json?.result;
    assert.ok(aNopeResult, `令牌 A generate_image(nope) 没有 result：${snippet(aNope.text)}`);
    assert.equal(aNopeResult.isError, true, `未知 provider 应 isError：${snippet(aNopeResult)}`);
    assert.equal(
      toolErrorCode(aNopeResult),
      "unknown_provider",
      `未知 provider 的 code 应为 unknown_provider：${snippet(toolTexts(aNopeResult))}`,
    );
    console.log("[ok] generate_image 授权过滤：未授权 beta → provider_not_allowed；不存在 → unknown_provider");

    // ---------------------------------------------------------------- 6) 令牌 B（providers:[]）→ 空授权
    const tokenBRes = await createToken("令牌 B", []);
    assert.equal(tokenBRes.status, 201, `创建令牌 B 返回 ${tokenBRes.status}：${snippet(tokenBRes.text)}`);
    const tokenB = tokenBRes.json?.token;
    const recordB = tokenBRes.json?.tokenRecord;
    assert.ok(typeof tokenB === "string" && tokenB.startsWith("mcp_"), `令牌 B 明文应以 mcp_ 开头：${snippet(tokenB)}`);
    assert.deepEqual(recordB?.providers, [], `令牌 B 的 tokenRecord.providers 应为 []：${snippet(recordB)}`);

    const bCtx = await initAndListModels(tokenB, "B");
    const bModels = bCtx.data;
    assert.equal((bModels.providers ?? []).length, 0, `令牌 B 的 list_models.providers 应为空：${snippet(bModels.providers)}`);
    assert.equal(bModels.defaultProviderId, null, `令牌 B 的 defaultProviderId 应为 null：${snippet(bModels.defaultProviderId)}`);
    assert.equal(bModels.restricted, true, `令牌 B 的 restricted 应为 true：${snippet(bModels.restricted)}`);
    assert.deepEqual(bModels.allowedProviderIds, [], `令牌 B 的 allowedProviderIds 应为 []：${snippet(bModels.allowedProviderIds)}`);

    const bGen = await bCtx.rpc("tools/call", {
      name: "generate_image",
      arguments: { prompt: "令牌 B 无授权", model: "gpt-image-2" },
    });
    const bGenResult = bGen.json?.result;
    assert.ok(bGenResult, `令牌 B generate_image 没有 result：${snippet(bGen.text)}`);
    assert.equal(bGenResult.isError, true, `令牌 B 无授权 generate_image 应 isError：${snippet(bGenResult)}`);
    const bGenCode = toolErrorCode(bGenResult);
    assert.ok(
      bGenCode === "no_provider" || bGenCode === "no_online_provider",
      `令牌 B generate_image 的 code 应为 no_provider / no_online_provider，实际 ${snippet(bGenCode)}：${snippet(toolTexts(bGenResult))}`,
    );

    // 授权不影响 estimate_vision_tokens（离线计算）
    const bEst = await bCtx.rpc("tools/call", {
      name: "estimate_vision_tokens",
      arguments: { model: "gpt-6.2-astra", width: 1024, height: 1024, detail: "auto" },
    });
    const bEstResult = bEst.json?.result;
    assert.ok(bEstResult, `令牌 B estimate_vision_tokens 没有 result：${snippet(bEst.text)}`);
    assert.ok(!bEstResult.isError, `授权为空不应影响 estimate_vision_tokens：${snippet(bEstResult.content ?? bEstResult)}`);
    const bEstMeta = toolJson(bEstResult);
    assert.ok(bEstMeta && typeof bEstMeta === "object", `estimate_vision_tokens 的 text 应是 JSON：${snippet(bEstResult.content)}`);
    assert.ok(Number.isFinite(bEstMeta.tokens), `estimate_vision_tokens 应返回 tokens：${snippet(bEstMeta)}`);
    console.log("[ok] 令牌 B（providers:[]）：list_models 空 / defaultProviderId=null / generate_image no_provider；estimate_vision_tokens 不受影响");

    // ---------------------------------------------------------------- 7) 令牌 C 不传 providers = 全部
    const tokenCRes = await createToken("令牌 C");
    assert.equal(tokenCRes.status, 201, `创建令牌 C 返回 ${tokenCRes.status}：${snippet(tokenCRes.text)}`);
    const tokenC = tokenCRes.json?.token;
    const recordC = tokenCRes.json?.tokenRecord;
    assert.ok(typeof tokenC === "string" && tokenC.startsWith("mcp_"), `令牌 C 明文应以 mcp_ 开头：${snippet(tokenC)}`);
    assert.equal(recordC?.providers, null, `不传 providers 时 tokenRecord.providers 应为 null：${snippet(recordC)}`);

    const cCtx = await initAndListModels(tokenC, "C");
    const cModels = cCtx.data;
    const cProviderIds = (cModels.providers ?? []).map((p) => p?.id);
    assert.ok(cProviderIds.includes("alpha"), `令牌 C 的 list_models 应含 alpha：${snippet(cProviderIds)}`);
    assert.ok(cProviderIds.includes("beta"), `令牌 C 的 list_models 应含 beta：${snippet(cProviderIds)}`);
    assert.equal(cModels.restricted, false, `令牌 C 的 restricted 应为 false：${snippet(cModels.restricted)}`);
    assert.equal(cModels.allowedProviderIds, null, `令牌 C 的 allowedProviderIds 应为 null：${snippet(cModels.allowedProviderIds)}`);

    tokensList = await rest("GET", "/api/tokens");
    const tokenRowC = (tokensList.json?.tokens ?? []).find((t) => t?.id === recordC?.id);
    assert.ok(tokenRowC, `GET /api/tokens 应包含令牌 C：${snippet(tokensList.json?.tokens?.map((t) => t?.id))}`);
    assert.equal(tokenRowC.providers, null, `GET /api/tokens 中令牌 C.providers 应为 null：${snippet(tokenRowC)}`);
    console.log("[ok] 令牌 C（不传 providers）：全部供应商可见，restricted=false，allowedProviderIds=null，列表 providers=null");

    // ---------------------------------------------------------------- 8) PATCH 修改授权：放开 → 收回
    const patchOpen = await rest("PATCH", `/api/tokens/${idA}`, { providers: ["alpha", "beta"] });
    assert.equal(patchOpen.status, 200, `PATCH 令牌 A 授权返回 ${patchOpen.status}：${snippet(patchOpen.text)}`);
    const patchOpenData = patchOpen.json?.token ?? patchOpen.json;
    assert.deepEqual(patchOpenData?.providers, ["alpha", "beta"], `PATCH 后返回的 providers 应为 ["alpha","beta"]：${snippet(patchOpenData)}`);
    const aOpenCtx = await initAndListModels(tokenA, "A-open");
    assert.deepEqual(
      (aOpenCtx.data.providers ?? []).map((p) => p?.id),
      ["alpha", "beta"],
      `放开授权后 list_models.providers 应为 alpha+beta（顺序保持）：${snippet(aOpenCtx.data.providers)}`,
    );
    assert.deepEqual(
      aOpenCtx.data.allowedProviderIds,
      ["alpha", "beta"],
      `放开授权后 allowedProviderIds 应为 ["alpha","beta"]：${snippet(aOpenCtx.data.allowedProviderIds)}`,
    );

    const patchEmpty = await rest("PATCH", `/api/tokens/${idA}`, { providers: [] });
    assert.equal(patchEmpty.status, 200, `PATCH 令牌 A 收回授权返回 ${patchEmpty.status}：${snippet(patchEmpty.text)}`);
    const aEmptyCtx = await initAndListModels(tokenA, "A-empty");
    assert.equal((aEmptyCtx.data.providers ?? []).length, 0, `收回授权后 list_models.providers 应为空：${snippet(aEmptyCtx.data.providers)}`);
    assert.equal(aEmptyCtx.data.defaultProviderId, null, `收回授权后 defaultProviderId 应为 null：${snippet(aEmptyCtx.data.defaultProviderId)}`);
    console.log("[ok] PATCH 令牌授权：放开到 alpha+beta 立即生效；收回 [] 后 list_models 为空");

    // ---------------------------------------------------------------- 9) POST 令牌带未知 provider id → 400 unknown_provider
    const badTokenRes = await createToken("坏令牌", ["nope"]);
    assert.equal(badTokenRes.status, 400, `未知 provider id 创建令牌应 400：${snippet(badTokenRes.text)}`);
    assert.equal(
      badTokenRes.json?.error?.code,
      "unknown_provider",
      `未知 provider id 的 error.code 应为 unknown_provider：${snippet(badTokenRes.json)}`,
    );
    console.log("[ok] POST /api/tokens providers 含未知 id：400 + unknown_provider");

    // ---------------------------------------------------------------- 10) generate_sticker_pack 按授权过滤
    // 把 A 限制为 beta（只授权 responses 供应商），再用它给 alpha → provider_not_allowed
    const patchBetaOnly = await rest("PATCH", `/api/tokens/${idA}`, { providers: ["beta"] });
    assert.equal(patchBetaOnly.status, 200, `PATCH 令牌 A 为 beta 返回 ${patchBetaOnly.status}：${snippet(patchBetaOnly.text)}`);
    const aBetaCtx = await initAndListModels(tokenA, "A-beta");
    const stickerDenied = await aBetaCtx.rpc("tools/call", {
      name: "generate_sticker_pack",
      arguments: { character: "橘猫", expressions: ["happy"], provider: "alpha" },
    });
    const stickerDeniedResult = stickerDenied.json?.result;
    assert.ok(stickerDeniedResult, `generate_sticker_pack 没有 result：${snippet(stickerDenied.text)}`);
    assert.equal(stickerDeniedResult.isError, true, `未授权 alpha 的贴纸包应 isError：${snippet(stickerDeniedResult)}`);
    assert.equal(
      toolErrorCode(stickerDeniedResult),
      "provider_not_allowed",
      `贴纸包未授权 provider 的 code 应为 provider_not_allowed：${snippet(toolTexts(stickerDeniedResult))}`,
    );

    // 令牌 C（不限）传不存在的 provider → 按实现返回 unknown_provider / provider_not_allowed 之一
    const stickerUnknown = await cCtx.rpc("tools/call", {
      name: "generate_sticker_pack",
      arguments: { character: "橘猫", expressions: ["happy"], provider: "nope" },
    });
    const stickerUnknownResult = stickerUnknown.json?.result;
    assert.ok(stickerUnknownResult, `generate_sticker_pack(nope) 没有 result：${snippet(stickerUnknown.text)}`);
    assert.equal(stickerUnknownResult.isError, true, `不存在 provider 的贴纸包应 isError：${snippet(stickerUnknownResult)}`);
    const stickerUnknownCode = toolErrorCode(stickerUnknownResult);
    assert.ok(
      stickerUnknownCode === "unknown_provider" || stickerUnknownCode === "provider_not_allowed",
      `不存在 provider 的贴纸包 code 应为 unknown_provider 或 provider_not_allowed，实际 ${snippet(stickerUnknownCode)}：${snippet(toolTexts(stickerUnknownResult))}`,
    );
    console.log(
      `[ok] generate_sticker_pack 授权过滤：未授权 alpha → provider_not_allowed；不存在 provider → ${stickerUnknownCode}`,
    );

    // ---------------------------------------------------------------- 11) 吊销令牌 A 后 /api/mcp → 401
    const revokeRes = await rest("DELETE", `/api/tokens/${idA}`);
    assert.equal(revokeRes.status, 200, `吊销令牌 A 返回 ${revokeRes.status}：${snippet(revokeRes.text)}`);
    const revokedCall = await mcpClient(tokenA)("tools/list", {});
    assert.equal(revokedCall.status, 401, `吊销后的令牌应返回 401，实际 ${revokedCall.status}：${snippet(revokedCall.text)}`);
    console.log("[ok] 吊销令牌 A 后 /api/mcp：401");

    // ---------------------------------------------------------------- 12) 收尾：令牌列表无明文 token / 无真实 key
    const finalTokensRes = await rest("GET", "/api/tokens");
    assert.equal(finalTokensRes.status, 200, `最终 GET /api/tokens 返回 ${finalTokensRes.status}：${snippet(finalTokensRes.text)}`);
    const listedTokens = finalTokensRes.json?.tokens ?? [];
    const finalText = JSON.stringify(finalTokensRes.json);
    for (const [label, tokenValue] of [
      ["A", tokenA],
      ["B", tokenB],
      ["C", tokenC],
    ]) {
      assert.ok(!finalText.includes(tokenValue), `/api/tokens 不应返回令牌 ${label} 的明文 token`);
    }
    for (const row of listedTokens) {
      assert.equal(row.token, undefined, `/api/tokens 每项不应有明文 token 字段：${snippet(row)}`);
      assert.ok(typeof row.prefix === "string" && row.prefix.startsWith("mcp_"), `/api/tokens 应只返回 prefix：${snippet(row)}`);
      assert.ok(String(row.prefix).length < 32, `prefix 应是短前缀而不是完整 token：${snippet(row.prefix)}`);
    }
    for (const key of ["test-key-images", "test-key-responses", "sk-test-default"]) {
      assert.ok(!finalText.includes(key), `/api/tokens 响应不应包含明文 key（长度 ${key.length}）`);
    }
    console.log("[ok] 收尾：/api/tokens 只返回 prefix，无明文 token，也无真实 key");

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
