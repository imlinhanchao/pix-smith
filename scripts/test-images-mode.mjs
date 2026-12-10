/**
 * RightCode 兼容模式（RightAPI / rightapi.io rc_draw/openai）端到端自测：
 *  - 起一个本地 mock 中转（/v1/images/generations、/v1/images/edits、/v1/tasks/{id}）
 *  - 起 Next dev server（独立端口 3210 / 独立 SQLite），登录后创建一条 images 协议供应商
 *  - 登录后 POST /api/generate，断言 SSE 进度、done、图片落盘、历史记录
 *  - 覆盖文生图、URL 参考图编辑、data URL 参考图、GIF、提交失败、轮询失败、超时
 *
 * 运行：node scripts/test-images-mode.mjs
 * 需要：npm install（node_modules/next 存在），端口 3210 / 4110 空闲。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { PNG_BYTES, startMockRightApi } from "./mock-rightapi.mjs";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3210);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4110);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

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

// 本地 mock 中转（实现见 scripts/mock-rightapi.mjs）
const mock = startMockRightApi(MOCK_PORT);
const seen = mock.state.seen;

// ---------------------------------------------------------------- 起 mock + app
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

async function main() {
  await mock.listen();
  console.log(`[mock] listening on ${MOCK}`);

  fs.rmSync(path.join(ROOT, ".tmp/e2e-images"), { recursive: true, force: true });
  const env = {
    ...process.env,
    // 测试用进程环境变量覆盖项目 .env（否则会读到真实 key/供应商配置）
    PIXSMITH_ENV_OVERRIDE: "1",
    IMAGE_API_POLL_MS: "150",
    IMAGE_API_TIMEOUT_MS: "6000",
    DB_PATH: ".tmp/e2e-images/app.db",
    IMAGE_DIR: ".tmp/e2e-images/images",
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
      const res = await fetch(`${APP}/login`);
      return res.status === 200;
    }, 120_000, "Next dev server 启动");

    // 登录拿会话 cookie
    const login = await fetch(`${APP}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: AUTH_USERNAME, password: AUTH_PASSWORD }),
    });
    assert.equal(login.status, 200, `登录失败：${login.status}`);
    const cookie = (login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""])
      .map((c) => c.split(";")[0])
      .filter(Boolean)
      .join("; ");
    assert.ok(cookie, "登录没有拿到 cookie");
    const authed = (init = {}) => ({ ...init, headers: { "content-type": "application/json", cookie, ...(init.headers ?? {}) } });

    // 供应商不再从 .env 导入：先建一条 images 协议供应商
    const seedRes = await fetch(
      `${APP}/api/providers`,
      authed({
        method: "POST",
        body: JSON.stringify({ id: "default", label: "RightCode", mode: "images", base: `${MOCK}/v1`, apiKey: "test-key" }),
      }),
    );
    assert.equal(seedRes.status, 201, `创建 images 供应商失败：${seedRes.status} ${await seedRes.text()}`);

    // 0) /api/models 暴露 imageApi 能力
    const modelsRes = await fetch(`${APP}/api/models`, authed({ method: "GET" }));
    assert.equal(modelsRes.status, 200);
    const models = await modelsRes.json();
    assert.equal(models.imageApi?.mode, "images");
    assert.equal(models.imageApi?.supports?.transparentBackground, false);
    assert.equal(models.imageApi?.generationsPath, "/images/generations");
    // 单供应商也有 providers 数组，且自动选择到 default
    assert.ok(Array.isArray(models.providers), `应暴露 providers 数组，实际：${JSON.stringify(models.providers)?.slice(0, 200)}`);
    const defaultProvider = models.providers.find((p) => p?.id === "default");
    assert.ok(defaultProvider, `providers 里应有配置的 default，实际：${JSON.stringify(models.providers?.map((p) => p?.id))}`);
    assert.equal(defaultProvider.mode, "images");
    assert.equal(defaultProvider.online, true);
    assert.equal(models.defaultProviderId, "default");
    assert.equal(models.onlineResponsesProviderId ?? null, null);
    console.log("[ok] /api/models 暴露 RightCode 兼容能力 + 配置的 default 供应商");

    const baseParams = {
      action: "auto",
      size: "1536x864",
      quality: "xhigh",
      background: "auto",
      outputFormat: "png",
      outputCompression: 100,
      moderation: "auto",
      partialImages: 0,
    };

    async function generate(payload) {
      const res = await fetch(`${APP}/api/generate`, authed({ method: "POST", body: JSON.stringify({ ...payload, stream: true }) }));
      const text = await res.text();
      assert.equal(res.status, 200, `generate 返回 ${res.status}: ${text.slice(0, 500)}`);
      return text
        .split("\n\n")
        .map((chunk) => chunk.split("\n").find((line) => line.startsWith("data:")))
        .filter(Boolean)
        .map((line) => JSON.parse(line.slice(5).trim()));
    }

    function assertProgressAndDone(events) {
      assert.equal(events[0]?.type, "start");
      const progress = events.filter((e) => e.type === "progress");
      assert.ok(progress.length >= 1, "应至少有一个 progress 事件");
      assert.ok(progress.some((e) => e.progress === 60), "应能拿到轮询进度");
      const done = events.find((e) => e.type === "done");
      assert.ok(done, "缺少 done 事件");
      assert.equal(done.status, "completed");
      // 多供应商改造：done 事件新增 provider 对象
      assert.equal(done.provider?.id, "default", `done.provider.id 应为 default，实际：${JSON.stringify(done.provider)}`);
      assert.equal(typeof done.provider?.label, "string");
      assert.equal(done.provider?.mode, "images");
      assert.ok(done.asset?.url?.startsWith("/api/assets/"), "done.asset 应该是本地资产");
      assert.ok(String(done.remoteUrl).includes("/files/"), "done.remoteUrl 应该是中转结果 URL");
      return done;
    }

    // 1) 文生图
    const genEvents = await generate({
      model: "gpt-image-2.6-sunburst",
      prompt: "一只戴着太空头盔的橘猫",
      images: [],
      params: { ...baseParams, imageModel: "gpt-image-2.6-sunburst" },
    });
    const genDone = assertProgressAndDone(genEvents);
    const genReq = [...seen].reverse().find((r) => r.path === "/v1/images/generations");
    assert.ok(genReq, "mock 没收到 generations 请求");
    assert.equal(genReq.body.async, true);
    assert.equal(genReq.body.n, 1);
    assert.equal(genReq.body.size, "1536x864");
    assert.equal(genReq.body.quality, "xhigh");
    assert.equal(genReq.body.image, undefined);
    const assetRes = await fetch(`${APP}${genDone.asset.url}`, { headers: { cookie } });
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get("content-type"), "image/png");
    assert.ok((await assetRes.arrayBuffer()).byteLength > 0);
    console.log("[ok] 文生图：提交 → 轮询 → URL 下载 → 落盘");

    // 2) 历史记录
    const runId = genDone.runId;
    const detailRes = await fetch(`${APP}/api/runs/${runId}`, { headers: { cookie } });
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.run.status, "ok");
    // 多供应商改造：响应里的 provider 现在是供应商 id，请求里记录 _provider
    assert.equal(detail.response?.provider, "default");
    assert.equal(detail.request?._provider, "default", `历史 request._provider 应为 default，实际：${JSON.stringify(detail.request?._provider)}`);
    assert.ok(detail.response?.task_id, "响应里应记录 task_id");
    assert.ok(detail.response?.data?.[0]?.url, "响应里应保留远端 URL");
    assert.equal(detail.request?.async, true);
    console.log("[ok] 历史记录：请求/响应/资产都可回放");

    // 3) URL 参考图 → /images/edits
    const editEvents = await generate({
      model: "gpt-image-2.6-sunburst",
      prompt: "把第一张图的背景换成夜晚的雪山",
      images: [{ kind: "url", url: `${MOCK}/ref.png` }],
      params: { ...baseParams, imageModel: "gpt-image-2.5-sunburst", quality: "max" },
    });
    assertProgressAndDone(editEvents);
    const editReq = [...seen].reverse().find((r) => r.path === "/v1/images/edits");
    assert.ok(editReq, "mock 没收到 edits 请求");
    assert.deepEqual(editReq.body.images, [`${MOCK}/ref.png`]);
    console.log("[ok] 参考图编辑：URL → /images/edits");

    // 4) data URL 参考图 → /images/edits（服务端把 data URL 直接透传）
    const dataUrl = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
    const dataEvents = await generate({
      model: "gpt-image-2.6-sunburst",
      prompt: "参考图产品换成纯白影棚背景",
      images: [{ kind: "data", dataUrl }],
      params: { ...baseParams, imageModel: "gpt-image-2.5-flare", background: "transparent" },
    });
    const dataDone = assertProgressAndDone(dataEvents);
    const dataReq = [...seen].reverse().find((r) => r.path === "/v1/images/edits");
    assert.ok(Array.isArray(dataReq.body.images) && String(dataReq.body.images[0]).startsWith("data:image/png;base64,"));
    assert.equal(dataReq.body.background, undefined, "兼容接口不应收到 transparent");
    // 入库的请求应把内联参考图换成 asset://，且输入图作为 input 资产存在（run 先建、后 sanitize）
    const dataRun = await (await fetch(`${APP}/api/runs/${dataDone.runId}`, { headers: { cookie } })).json();
    assert.ok(
      Array.isArray(dataRun.request?.images) && String(dataRun.request.images[0]).startsWith("asset://"),
      `入库请求应保存 asset:// 参考图，实际：${JSON.stringify(dataRun.request?.images)}`,
    );
    assert.ok(
      (dataRun.assets ?? []).some((a) => a.role === "input"),
      "应有 role=input 的参考图资产",
    );
    console.log("[ok] data URL 编辑 + transparent 自动降级 + 输入图入库");

    // 5) GIF：2.6 模型 + frame 参数
    const gifEvents = await generate({
      model: "gpt-image-2.6-sunburst",
      prompt: "一只卡通猫挥动爪子，固定机位循环动画",
      images: [],
      params: { ...baseParams, imageModel: "gpt-image-2.6-flare", outputFormat: "gif", frameCount: 9, frameDurationMs: 200 },
    });
    const gifDone = assertProgressAndDone(gifEvents);
    const gifReq = [...seen].reverse().find((r) => r.path === "/v1/images/generations");
    assert.equal(gifReq.body.output_format, "gif");
    assert.equal(gifReq.body.frame_count, 9);
    assert.equal(gifReq.body.frame_duration_ms, 200);
    const gifAsset = await fetch(`${APP}${gifDone.asset.url}`, { headers: { cookie } });
    assert.equal(gifAsset.headers.get("content-type"), "image/gif");
    console.log("[ok] GIF：frame 参数透传 + GIF 落盘");

    // 6) 提交就失败
    const submitFailEvents = await generate({
      model: "gpt-image-2",
      prompt: "FAIL_AT_SUBMIT 测试",
      images: [],
      params: { ...baseParams, imageModel: "gpt-image-2", quality: "high" },
    });
    const submitFail = submitFailEvents.find((e) => e.type === "error");
    assert.ok(submitFail, "应返回 error 事件");
    assert.match(submitFail.error.message, /404 page not found/);
    console.log("[ok] 提交阶段失败：错误归一化");

    // 7) 轮询失败
    const pollFailEvents = await generate({
      model: "gpt-image-2",
      prompt: "FAIL_AT_POLL 测试",
      images: [],
      params: { ...baseParams, imageModel: "gpt-image-2", quality: "high" },
    });
    const pollFail = pollFailEvents.find((e) => e.type === "error");
    assert.ok(pollFail, "轮询失败应返回 error 事件");
    assert.match(pollFail.error.message, /上游生成失败/);
    console.log("[ok] 轮询阶段失败：错误归一化");

    // 8) 超时
    const hangEvents = await generate({
      model: "gpt-image-2",
      prompt: "HANG 测试",
      images: [],
      params: { ...baseParams, imageModel: "gpt-image-2", quality: "high" },
    });
    const hangErr = hangEvents.find((e) => e.type === "error");
    assert.ok(hangErr, "超时应返回 error 事件");
    assert.match(hangErr.error.message, /仍未完成|超时/);
    console.log("[ok] 轮询超时：按失败处理并提示");

    // 9) 表情包在「只有 images 供应商」时被明确拒绝
    // 多供应商改造后，拒绝原因由「images 模式不支持」变成「没有在线的 OpenAI 供应商」，
    // 仍然是 400 + 明确错误码，不会被默默送进 Images 协议。
    const stickerRes = await fetch(`${APP}/api/stickers`, authed({ method: "POST", body: JSON.stringify({ character: "橘猫", expressions: ["happy"] }) }));
    assert.equal(stickerRes.status, 400);
    const stickerBody = await stickerRes.json();
    const stickerCode = stickerBody.error?.code;
    assert.ok(
      stickerCode === "no_provider" || stickerCode === "images_mode_unsupported",
      `表情包应被明确拒绝（no_provider / images_mode_unsupported），实际：${JSON.stringify(stickerBody.error)}`,
    );
    const stickerMsg = String(stickerBody.error?.message ?? "");
    assert.ok(
      /Responses|透明|供应商/i.test(stickerMsg),
      `拒绝原因应说明需要 OpenAI 供应商/透明背景，实际：${JSON.stringify(stickerMsg)}`,
    );
    console.log(`[ok] 表情包：只有 images 供应商时明确拒绝（${stickerCode}）`);

    console.log("\n全部通过 ✅");
  } catch (err) {
    console.error("\n❌ 失败：", err instanceof Error ? err.message : err);
    console.error("\n--- dev server 日志尾部 ---\n" + appLog.slice(-4000));
    process.exitCode = 1;
  } finally {
    await new Promise((resolve) => {
      app.once("exit", resolve);
      stop();
      setTimeout(resolve, 5000);
    });
  }
}

await main();
