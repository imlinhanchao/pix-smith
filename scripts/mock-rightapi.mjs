/**
 * 本地 mock：OpenAI 兼容中转（RightAPI / RC 形状 + Responses API）。
 *
 * 独立运行：node scripts/mock-rightapi.mjs            # 监听 4110，供手动调试/截图用
 * 作为模块：import { startMockRightApi } from "./mock-rightapi.mjs"
 *
 * 实现：
 *   GET  /v1/models                                   按 Bearer key 返回不同模型目录（多供应商在线探测用）
 *   POST /v1/responses                                Responses 协议图片生成，非流式 JSON（base64 PNG）
 *   POST /v1/images/generations | /v1/images/edits   校验 Bearer key + async:true，返回 task_id
 *   GET  /v1/tasks/{task_id}                          第 3 次轮询返回 { created, data: [{ url }] }
 *   GET  /files/{task_id}.png|gif                     返回 1×1 PNG / GIF
 *   GET  /ref.png                                     1×1 PNG（当参考图 URL 用）
 *   GET  /v1beta/models                               Gemini（Nano Banana）兼容中转模型目录（Bearer test-key-gemini）
 *   POST /v1beta/models/{model}:generateContent       Gemini 兼容中转：async:true → task_id；轮询第 3 次返回 candidates 形状
 *   GET  /googleapis.com/v1beta/models                Gemini「官方直连」形状的 mock（x-goog-api-key: test-key-gemini）
 *   POST /googleapis.com/v1beta/models/{model}:generateContent
 *                                                     Google 官方同步形状：直接回 candidates（多图 / SVG / 多模态）；
 *                                                     用于验证 flavor=google 的分层 SVG、图层分解、交错图文
 *   GET  /xai/v1/models                               Grok（xAI）模型目录（Bearer test-key-xai）
 *   POST /xai/v1/images/generations                    Grok 文生图：同步返回 { data:[{ b64_json }], usage.cost_in_usd_ticks }
 *   POST /xai/v1/images/edits                          Grok 编辑：单图 image / 多图 images（最多 5 张），返回同形状
 *   GET  /openrouter/v1/images/models                 OpenRouter 聚合模型目录（Bearer test-key-openrouter）
 *   POST /openrouter/v1/images                        OpenRouter 生成：同步 { created, data:[{ b64_json }], usage.cost }
 *
 * 密钥（多供应商测试用）：
 *   test-key                  → Images 端点可用；/v1/models 返回「主模型 + 图像模型」
 *   含 "images"（如 test-key-images）  → /v1/models 只返回图像模型
 *   含 "responses"（如 test-key-responses）→ /v1/models 返回主模型 + 图像模型
 *   test-key-gemini           → /v1beta/models 与 Gemini generateContent / 轮询可用
 *   test-key-xai              → /xai/v1/models 与 Grok 文生图 / 编辑可用
 *   test-key-openrouter       → /openrouter/v1/images/models 与 /openrouter/v1/images 可用
 *   其它 key                  → /v1/models 401（用来模拟某个供应商离线）
 *
 * prompt 关键词（Images 端点）：FAIL_AT_SUBMIT（提交即 failed）、FAIL_AT_POLL（轮询 failed）、HANG（一直 in_progress）
 * prompt 关键词（Responses 端点）：FAIL（返回 500 JSON）
 * prompt 关键词（Gemini generateContent）：FAIL（返回 500 mock gemini failure）
 * prompt 关键词（Gemini 官方 mock）：SVGLAYER（SVG+PNG 预览 + 内部 toolCall 对）、LAYERS3（3 张图，混合 mime）、
 *   MULTIPART（text/image 交替）；默认 1 张 PNG。响应里带超大 thoughtSignature，用来验证入库前剥离。
 * prompt 关键词（Grok Images 端点）：FAIL（返回 500 mock xai failure）
 * prompt 关键词（OpenRouter 端点）：FAIL（返回 500 mock openrouter failure）
 * OpenRouter 探测失败开关：state.openrouterProbeFailOnce=true 让下一次 GET images/models 返回 500（探测回退用例）
 */
import http from "node:http";
import { pathToFileURL } from "node:url";

export const MOCK_API_KEY = "test-key";
export const MOCK_IMAGES_KEY = "test-key-images";
export const MOCK_RESPONSES_KEY = "test-key-responses";
export const MOCK_GEMINI_KEY = "test-key-gemini";
export const MOCK_XAI_KEY = "test-key-xai";
export const MOCK_OPENROUTER_KEY = "test-key-openrouter";
export const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
export const GIF_BYTES = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** /v1/models 给「图像中转」key（如 test-key-images）返回的目录 */
const IMAGE_MODEL_IDS = [
  "gpt-image-2",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
];
/** /v1/models 给「Responses」key（如 test-key-responses）返回的目录 */
const RESPONSES_MODEL_IDS = ["gpt-6.2-astra", "gpt-5.4", "gpt-image-2.5-sunburst", "gpt-image-2.6-sunburst"];

/** GET /v1beta/models 返回的 Gemini 目录：前两个是图像模型，flash 用来验证服务端的图像模型过滤 */
const GEMINI_MODELS = [
  {
    name: "models/gemini-nano-banana-3",
    displayName: "Nano Banana 3",
    supportedGenerationMethods: ["generateContent"],
  },
  {
    name: "models/gemini-nano-banana-2.1",
    displayName: "Nano Banana 2.1",
    supportedGenerationMethods: ["generateContent"],
  },
  {
    name: "models/gemini-3-pro-image",
    displayName: "Gemini 3 Pro Image",
    supportedGenerationMethods: ["generateContent"],
  },
  {
    name: "models/gemini-3.5-flash",
    displayName: "Gemini 3.5 Flash",
    supportedGenerationMethods: ["generateContent"],
  },
];

/** GET /xai/v1/models 返回的 xAI 目录：前两个是图像模型，video / 纯文本模型用于验证服务端过滤 */
const XAI_MODEL_IDS = [
  "grok-imagine-image-2.0",
  "grok-imagine-image",
  "grok-imagine-video-1.5",
  "grok-4.7",
];

/** GET /openrouter/v1/images/models 返回的聚合目录：大多数是图像模型，最后一个无关模型用于验证过滤 */
const OPENROUTER_MODEL_IDS = [
  "openai/gpt-image-2.6-sunburst",
  "bytedance-seed/seedream-4.5",
  "black-forest-labs/flux-3-1-image",
  "ideogram/ideogram-v4.6",
  "qwen/qwen-image-3",
  "some-video-model",
];

/** 从 Authorization: Bearer xxx 里取出 key（没有就返回 null） */
function bearerKey(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
  return m ? m[1].trim() : null;
}

/**
 * key → 模型 id 列表。用于 GET /v1/models。
 * - test-key：主模型 + 图像模型（保持单供应商旧测试可探测在线）
 * - 含 "images"：只有图像模型
 * - 含 "responses"：主模型 + 图像模型
 * - 其它 / 没传：null（调用方返回 401，用来让供应商判离线）
 */
function modelsForKey(key) {
  if (!key) return null;
  if (key === MOCK_API_KEY) return [...new Set([...RESPONSES_MODEL_IDS, ...IMAGE_MODEL_IDS])];
  if (/images/i.test(key)) return [...IMAGE_MODEL_IDS];
  if (/responses/i.test(key)) return [...RESPONSES_MODEL_IDS];
  return null;
}

/** Images / Gemini 轮询认的 key：旧 test-key + 多供应商测试用的两个 key + Gemini key */
function isAuthorizedKey(req) {
  const key = bearerKey(req);
  if (key === MOCK_GEMINI_KEY) return true;
  return modelsForKey(key) !== null;
}

/** 从 Gemini generateContent 的 contents[].parts[].text 里拼出 prompt，用于 FAIL 判定 */
function geminiPromptText(contents) {
  const parts = [];
  for (const content of Array.isArray(contents) ? contents : []) {
    for (const part of Array.isArray(content?.parts) ? content.parts : []) {
      if (part && typeof part.text === "string") parts.push(part.text);
    }
  }
  return parts.join("\n");
}

// ---------------------------------------------------------------- Gemini 官方直连 mock

/** SVG 输出的 mock（真正的 image/svg+xml，带 <text>/<g>） */
const MOCK_SVG_B64 = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><g id="title"><text x="1" y="5">MOCK</text></g></svg>',
).toString("base64");
/** 超大 thoughtSignature：验证服务端入库前会剥离（真实响应里单条 0.4–1.4MB） */
const MOCK_SIGNATURE = "S".repeat(120_000);
const MOCK_TOOL_SIGNATURE = "T".repeat(40_000);

function mockImagePart(mime, data, signature) {
  return { inlineData: { mimeType: mime, data }, ...(signature ? { thoughtSignature: signature } : {}) };
}

/** 官方同步响应：按 prompt 关键词返回多图 / SVG / 交错图文 */
function geminiSyncPayload(prompt, model) {
  const png = PNG_BYTES.toString("base64");
  const usage = (imageTokens) => ({
    promptTokenCount: 12,
    candidatesTokenCount: imageTokens + 40,
    thoughtsTokenCount: 50,
    totalTokenCount: 12 + imageTokens + 40 + 50,
    promptTokensDetails: [{ modality: "TEXT", tokenCount: 12 }],
    candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: imageTokens }],
  });
  const wrap = (parts, imageTokens) => ({
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
    usageMetadata: usage(imageTokens),
    modelVersion: model,
  });

  if (prompt.includes("SVGLAYER")) {
    return wrap(
      [
        { toolCall: { toolType: "MEDIA_PROCESSING", id: "call_svg" }, thoughtSignature: MOCK_TOOL_SIGNATURE },
        { toolResponse: { toolType: "MEDIA_PROCESSING", id: "call_svg" }, thoughtSignature: MOCK_TOOL_SIGNATURE },
        mockImagePart("image/svg+xml", MOCK_SVG_B64),
        mockImagePart("image/png", png, MOCK_SIGNATURE),
      ],
      1120,
    );
  }
  if (prompt.includes("LAYERS3")) {
    return wrap(
      [
        { toolCall: { toolType: "MEDIA_PROCESSING", id: "call_layers" }, thoughtSignature: MOCK_TOOL_SIGNATURE },
        { toolResponse: { toolType: "MEDIA_PROCESSING", id: "call_layers" }, thoughtSignature: MOCK_TOOL_SIGNATURE },
        mockImagePart("image/jpeg", png),
        mockImagePart("image/png", png),
        mockImagePart("image/png", png, MOCK_SIGNATURE),
      ],
      3360,
    );
  }
  if (prompt.includes("MULTIPART")) {
    return wrap(
      [
        { text: "### Step 1: mix" },
        mockImagePart("image/png", png),
        { text: "### Step 2: serve" },
        mockImagePart("image/png", png, MOCK_SIGNATURE),
      ],
      2240,
    );
  }
  return wrap([mockImagePart("image/png", png, MOCK_SIGNATURE)], 1120);
}

/** 从 Responses 的 input（字符串 / content 数组）里拼出 prompt，用于 FAIL 判定 */
function responsesPromptText(input) {
  if (typeof input === "string") return input;
  if (Array.isArray(input)) {
    const parts = [];
    for (const item of input) {
      if (typeof item === "string") parts.push(item);
      else if (item && typeof item === "object") {
        if (typeof item.text === "string") parts.push(item.text);
        else if (item.content !== undefined) parts.push(responsesPromptText(item.content));
      }
    }
    return parts.join("\n");
  }
  return "";
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

function sendBytes(res, bytes, mime) {
  res.writeHead(200, { "content-type": mime, "content-length": bytes.length });
  res.end(bytes);
}

export function startMockRightApi(port = 4110) {
  const state = { seen: [], tasks: new Map(), taskSeq: 0, openrouterProbeFailOnce: false };
  const origin = `http://127.0.0.1:${port}`;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = { raw };
    }
    state.seen.push({ method: req.method, path: url.pathname, body, auth: req.headers.authorization ?? null });

    // 供应商在线探测：GET {base}/models，按 key 返回不同目录（key 不对 → 401 → 供应商判离线）
    if (req.method === "GET" && url.pathname === "/v1/models") {
      const ids = modelsForKey(bearerKey(req));
      if (!ids) return sendJson(res, 401, { error: { message: "invalid api key" } });
      return sendJson(res, 200, { success: true, object: "list", data: ids.map((id) => ({ id })) });
    }

    // Gemini（Nano Banana）兼容中转：模型目录。base 不带 /v1，服务端按 mode=gemini 探测
    if (req.method === "GET" && url.pathname === "/v1beta/models") {
      if (bearerKey(req) !== MOCK_GEMINI_KEY) {
        return sendJson(res, 401, { error: { code: 401, message: "invalid api key", status: "UNAUTHENTICATED" } });
      }
      return sendJson(res, 200, { models: GEMINI_MODELS });
    }

    // Gemini 兼容中转：generateContent（relay flavor 走 async:true + 任务轮询）
    const geminiGenerate = /^\/v1beta\/models\/([^/]+):generateContent$/.exec(url.pathname);
    if (req.method === "POST" && geminiGenerate) {
      if (bearerKey(req) !== MOCK_GEMINI_KEY) {
        return sendJson(res, 401, { error: { code: 401, message: "invalid api key", status: "UNAUTHENTICATED" } });
      }
      const model = decodeURIComponent(geminiGenerate[1]);
      const contents = body?.contents;
      if (!Array.isArray(contents) || contents.length === 0) {
        return sendJson(res, 400, {
          error: { code: 400, message: "mock gemini: missing contents", status: "INVALID_ARGUMENT" },
        });
      }
      if (geminiPromptText(contents).includes("FAIL")) {
        return sendJson(res, 500, {
          error: { code: 500, message: "mock gemini failure", status: "INTERNAL" },
        });
      }
      // 兼容 relay 的异步协议：body.async===true 时是任务；不为 true 也返回同样的 task 形状，测试更宽容
      const taskId = `gtask_${String(++state.taskSeq).padStart(8, "0")}`;
      state.tasks.set(taskId, { kind: "gemini", polls: 0, model, body });
      return sendJson(res, 200, {
        task_id: taskId,
        status: "processing",
        progress: 0,
        message: `任务id: ${taskId}，任务还在处理中，请稍后到异步任务中查看结果`,
      });
    }

    // Gemini「官方直连」形状的 mock：base 里带 googleapis.com（测试里与服务端 flavor 判定一致）
    const GOOGLE_PREFIX = "/googleapis.com";
    if (req.method === "GET" && url.pathname === `${GOOGLE_PREFIX}/v1beta/models`) {
      if (req.headers["x-goog-api-key"] !== MOCK_GEMINI_KEY) {
        return sendJson(res, 401, { error: { code: 401, message: "invalid api key", status: "UNAUTHENTICATED" } });
      }
      return sendJson(res, 200, { models: GEMINI_MODELS });
    }
    const googleGenerate = /^\/googleapis\.com\/v1beta\/models\/([^/]+):generateContent$/.exec(url.pathname);
    if (req.method === "POST" && googleGenerate) {
      if (req.headers["x-goog-api-key"] !== MOCK_GEMINI_KEY) {
        return sendJson(res, 401, { error: { code: 401, message: "invalid api key", status: "UNAUTHENTICATED" } });
      }
      const model = decodeURIComponent(googleGenerate[1]);
      const contents = body?.contents;
      if (!Array.isArray(contents) || contents.length === 0) {
        return sendJson(res, 400, {
          error: { code: 400, message: "mock gemini: missing contents", status: "INVALID_ARGUMENT" },
        });
      }
      const prompt = geminiPromptText(contents);
      if (prompt.includes("FAIL")) {
        return sendJson(res, 500, { error: { code: 500, message: "mock gemini failure", status: "INTERNAL" } });
      }
      return sendJson(res, 200, geminiSyncPayload(prompt, model));
    }

    // Responses 协议（responses 模式供应商）：非流式 JSON，图片以 output[].result 的 base64 返回
    if (req.method === "POST" && url.pathname === "/v1/responses") {
      const key = bearerKey(req);
      if (key !== MOCK_API_KEY && key !== MOCK_RESPONSES_KEY) {
        return sendJson(res, 401, { error: { message: "invalid api key" } });
      }
      // 有参考图时 input 是数组（input_text + input_image），mock 忽略图片只取文字判断 FAIL
      const prompt = responsesPromptText(body?.input);
      if (prompt.includes("FAIL")) {
        return sendJson(res, 500, { error: { message: "mock upstream failure", code: "mock_failure" } });
      }
      return sendJson(res, 200, {
        id: "resp_mock",
        object: "response",
        model: "gpt-6.2-astra",
        created_at: 1782800000,
        output: [
          {
            type: "image_generation_call",
            id: "ig_mock",
            status: "completed",
            result: PNG_BYTES.toString("base64"),
            revised_prompt: "mock revised prompt",
            size: "1024x1024",
            quality: "high",
          },
        ],
        usage: {
          input_tokens: 12,
          output_tokens: 34,
          total_tokens: 46,
          input_tokens_details: { image_tokens: 0, text_tokens: 12 },
          output_tokens_details: { image_tokens: 34, text_tokens: 0 },
        },
        tool_usage: { image_gen: { input_tokens: 0, output_tokens: 34, total_tokens: 34 } },
      });
    }

    // xAI（Grok）风格图像 API：Bearer test-key-xai；同步返回 b64_json
    if (req.method === "GET" && url.pathname === "/xai/v1/models") {
      if (bearerKey(req) !== MOCK_XAI_KEY) {
        return sendJson(res, 401, { error: { message: "invalid api key", code: "auth_error" } });
      }
      return sendJson(res, 200, { object: "list", data: XAI_MODEL_IDS.map((id) => ({ id })) });
    }

    if (
      req.method === "POST" &&
      (url.pathname === "/xai/v1/images/generations" || url.pathname === "/xai/v1/images/edits")
    ) {
      if (bearerKey(req) !== MOCK_XAI_KEY) {
        return sendJson(res, 401, { error: { message: "invalid api key", code: "auth_error" } });
      }
      const isEdit = url.pathname.endsWith("/edits");
      const prompt = String(body?.prompt ?? "");
      if (!prompt) {
        return sendJson(res, 400, { error: { message: "mock xai: missing prompt", code: "missing_prompt" } });
      }
      if (isEdit) {
        const images = body?.images;
        const hasSingle = Boolean(body?.image);
        const hasMultiple = Array.isArray(images) && images.length > 0;
        if (!hasSingle && !hasMultiple) {
          return sendJson(res, 400, { error: { message: "mock xai: missing image", code: "missing_image" } });
        }
        if (Array.isArray(images) && images.length > 5) {
          return sendJson(res, 400, { error: { message: "mock xai: too many images (max 5)", code: "too_many_images" } });
        }
      }
      if (prompt.includes("FAIL")) {
        return sendJson(res, 500, { error: { message: "mock xai failure", code: "mock_failure" } });
      }
      return sendJson(res, 200, {
        data: [{ b64_json: PNG_BYTES.toString("base64"), mime_type: "image/png" }],
        usage: { cost_in_usd_ticks: isEdit ? 700_000_000 : 400_000_000 },
      });
    }

    // OpenRouter（聚合）图像 API：Bearer test-key-openrouter；同步返回 b64_json/url
    if (req.method === "GET" && url.pathname === "/openrouter/v1/images/models") {
      if (bearerKey(req) !== MOCK_OPENROUTER_KEY) {
        return sendJson(res, 401, { error: { message: "invalid api key", code: "auth_error" } });
      }
      // 探测失败用例：让下一次（或 N 次）探测返回 500，验证服务端回退到配置的模型列表
      if (state.openrouterProbeFailOnce) {
        state.openrouterProbeFailOnce = false;
        return sendJson(res, 500, { error: { message: "mock openrouter probe failure", code: "mock_failure" } });
      }
      return sendJson(res, 200, { data: OPENROUTER_MODEL_IDS.map((id) => ({ id })) });
    }

    if (req.method === "POST" && url.pathname === "/openrouter/v1/images") {
      if (bearerKey(req) !== MOCK_OPENROUTER_KEY) {
        return sendJson(res, 401, { error: { message: "invalid api key", code: "auth_error" } });
      }
      const prompt = String(body?.prompt ?? "");
      if (!body?.model || !prompt) {
        return sendJson(res, 400, { error: { message: "mock openrouter: missing model/prompt", code: "missing_param" } });
      }
      const references = Array.isArray(body?.input_references) ? body.input_references : null;
      if (references && references.length > 16) {
        return sendJson(res, 400, { error: { message: "mock openrouter: too many references (max 16)", code: "too_many_references" } });
      }
      if (prompt.includes("FAIL")) {
        return sendJson(res, 500, { error: { message: "mock openrouter failure", code: "mock_failure" } });
      }
      return sendJson(res, 200, {
        created: 1765000000,
        data: [{ b64_json: PNG_BYTES.toString("base64"), media_type: "image/png" }],
        usage: { cost: 0.04, completion_tokens: 4175, prompt_tokens: 0, total_tokens: 4175 },
      });
    }

    if (url.pathname === "/ref.png") return sendBytes(res, PNG_BYTES, "image/png");

    if (req.method === "GET" && /^\/files\/[^/]+\.(png|gif|webp|jpg)$/.test(url.pathname)) {
      const isGif = url.pathname.endsWith(".gif");
      return sendBytes(res, isGif ? GIF_BYTES : PNG_BYTES, isGif ? "image/gif" : "image/png");
    }

    if (url.pathname === "/v1/images/generations" || url.pathname === "/v1/images/edits") {
      // 兼容旧 test-key，也接受多供应商测试的 test-key-images / test-key-responses
      if (!isAuthorizedKey(req)) {
        return sendJson(res, 401, { error: { message: "invalid api key", type: "auth_error", code: "invalid_api_key" } });
      }
      const prompt = String(body?.prompt ?? "");
      if (!body?.model || !prompt) {
        return sendJson(res, 400, { error: { message: "缺少 model 或 prompt", type: "invalid_request_error", code: "missing_param" } });
      }
      if (body.async !== true) {
        return sendJson(res, 400, { error: { message: "必须带 async: true", type: "invalid_request_error", code: "async_required" } });
      }
      if (prompt.includes("FAIL_AT_SUBMIT")) {
        return sendJson(res, 200, {
          task_id: "task_submit_fail",
          status: "failed",
          error: { message: "上游 HTTP 404: 404 page not found", code: "upstream_failed" },
        });
      }
      const taskId = `task_${String(++state.taskSeq).padStart(8, "0")}`;
      state.tasks.set(taskId, {
        polls: 0,
        failAtPoll: prompt.includes("FAIL_AT_POLL"),
        hang: prompt.includes("HANG"),
        gif: body.output_format === "gif",
        body,
      });
      return sendJson(res, 200, {
        task_id: taskId,
        status: "processing",
        progress: 0,
        message: `任务id: ${taskId}，任务还在处理中，请稍后到异步任务中查看结果`,
      });
    }

    if (req.method === "GET" && url.pathname.startsWith("/v1/tasks/")) {
      if (!isAuthorizedKey(req)) {
        return sendJson(res, 401, { error: { message: "invalid api key", type: "auth_error", code: "invalid_api_key" } });
      }
      const taskId = decodeURIComponent(url.pathname.slice("/v1/tasks/".length));
      const task = state.tasks.get(taskId);
      if (!task) {
        return sendJson(res, 404, { error: { message: `task not found: ${taskId}`, type: "not_found", code: "task_not_found" } });
      }
      task.polls += 1;
      // Gemini relay 任务：前两次 in_progress，第 3 次返回 candidates（parts[].text 是图片 URL）
      // prompt 含 MULTIPART 时返回 text/image 交替的多块（验证有序图文）
      if (task.kind === "gemini") {
        if (task.polls < 3) {
          return sendJson(res, 200, { task_id: taskId, status: "in_progress", progress: 30 });
        }
        const relayPrompt = geminiPromptText(task.body?.contents);
        const relayParts = relayPrompt.includes("MULTIPART")
          ? [
              { text: "### Step 1: mix" },
              { text: `${origin}/files/${taskId}.png` },
              { text: "### Step 2: serve" },
              { text: `${origin}/files/${taskId}.png` },
            ]
          : [{ text: `${origin}/files/${taskId}.png` }];
        return sendJson(res, 200, {
          candidates: [
            {
              content: { role: "model", parts: relayParts },
              finishReason: "STOP",
              index: 0,
            },
          ],
          modelVersion: task.model,
        });
      }
      if (task.hang) {
        return sendJson(res, 200, {
          task_id: taskId,
          object: "image",
          model: task.body.model,
          status: "in_progress",
          progress: 30,
          created_at: 1782800000,
        });
      }
      if (task.failAtPoll) {
        return sendJson(res, 200, {
          task_id: taskId,
          object: "image",
          model: task.body.model,
          status: "failed",
          progress: 100,
          error: { message: "上游生成失败", code: "" },
        });
      }
      if (task.polls < 3) {
        return sendJson(res, 200, {
          task_id: taskId,
          object: "image",
          model: task.body.model,
          status: "in_progress",
          progress: task.polls * 30,
          created_at: 1782800000,
        });
      }
      return sendJson(res, 200, {
        created: 1782800000,
        data: [{ url: `${origin}/files/${taskId}.${task.gif ? "gif" : "png"}` }],
      });
    }

    sendJson(res, 404, { error: { message: `mock 未实现：${url.pathname}` } });
  });

  return {
    state,
    origin,
    listen: () => new Promise((resolve, reject) => server.listen(port, "127.0.0.1", resolve).on("error", reject)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// 直接运行时的入口
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_PORT ?? 4110);
  const mock = startMockRightApi(port);
  await mock.listen();
  console.log(`[mock-rightapi] listening on ${mock.origin}（key: ${MOCK_API_KEY}）`);
  process.on("SIGTERM", () => mock.close().then(() => process.exit(0)));
  process.on("SIGINT", () => mock.close().then(() => process.exit(0)));
}
