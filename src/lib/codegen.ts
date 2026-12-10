/**
 * 把请求体转成可复制的示例代码（文档里的 cURL / TypeScript 形式）。
 * 纯函数，客户端也能用。
 */
import { geminiModelPath } from "./requests";

const LONG_DATA_URL = 400;

function compactDeep(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.startsWith("data:") && value.length > LONG_DATA_URL) {
      const head = value.slice(0, value.indexOf(",") + 1);
      return `${head}<BASE64>`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(compactDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = compactDeep(v);
    return out;
  }
  return value;
}

export function prettyJson(body: unknown): string {
  return JSON.stringify(body, null, 2);
}

export function toCurl(body: unknown, url = "https://api.openai.com/v1/responses"): string {
  const payload = prettyJson(compactDeep(body));
  const indented = payload
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `curl ${url} \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $OPENAI_API_KEY" \\
  -d '${indented}'`;
}

export function toTypeScript(body: unknown, kind: "generate" | "analyze"): string {
  const compact = compactDeep(body) as Record<string, unknown>;
  const model = String(compact.model ?? "gpt-6.2-astra");
  const tools = compact.tools as Array<Record<string, unknown>> | undefined;
  const input = compact.input;

  if (kind === "generate") {
    const toolJson = prettyJson(tools?.[0] ?? { type: "image_generation" })
      .split("\n")
      .map((l, i) => (i === 0 ? l : `  ${l}`))
      .join("\n");
    const inputJson =
      typeof input === "string" ? JSON.stringify(input) : prettyJson(input).replace(/\n/g, "\n  ");
    return `import fs from "fs";
import OpenAI from "openai";

const openai = new OpenAI();

const response = await openai.responses.create({
  model: "${model}",
  input: ${inputJson},
  tools: [${toolJson}],
});

const image = response.output.find((item) => item.type === "image_generation_call");
if (!image || !("result" in image) || !image.result) throw new Error("没有返回图像");
fs.writeFileSync("output.png", Buffer.from(image.result, "base64"));`;
  }

  const inputJson = prettyJson(input).replace(/\n/g, "\n  ");
  return `import OpenAI from "openai";

const openai = new OpenAI();

const response = await openai.responses.create({
  model: "${model}",
  input: ${inputJson},
});

console.log(response.output_text);`;
}

export function toPython(body: unknown, kind: "generate" | "analyze"): string {
  const compact = compactDeep(body) as Record<string, unknown>;
  const model = String(compact.model ?? "gpt-6.2-astra");
  const tools = compact.tools as Array<Record<string, unknown>> | undefined;
  const input = compact.input;
  const inputPy = prettyJson(input).replace(/\btrue\b/g, "True").replace(/\bfalse\b/g, "False").replace(/\bnull\b/g, "None");

  if (kind === "generate") {
    const toolPy = prettyJson(tools?.[0] ?? { type: "image_generation" })
      .replace(/\btrue\b/g, "True")
      .replace(/\bfalse\b/g, "False")
      .replace(/\bnull\b/g, "None");
    return `import base64
from openai import OpenAI

client = OpenAI()

response = client.responses.create(
    model="${model}",
    input=${inputPy},
    tools=[${toolPy}],
)

image = next((o for o in response.output if o.type == "image_generation_call"), None)
if image is None:
    raise RuntimeError("no image returned")

with open("output.png", "wb") as f:
    f.write(base64.b64decode(image.result))`;
  }

  return `from openai import OpenAI

client = OpenAI()

response = client.responses.create(
    model="${model}",
    input=${inputPy},
)

print(response.output_text)`;
}

// ------------------------------------------------------------- Images 兼容协议

/** 把 base + path 拼成完整端点，去掉重复的斜杠 */
export function joinEndpoint(base: string, path: string): string {
  const b = base.replace(/\/+$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${b}${p}`;
}

function indentedJson(body: unknown, indent: string): string {
  return prettyJson(compactDeep(body))
    .split("\n")
    .map((line, i) => (i === 0 ? line : `${indent}${line}`))
    .join("\n");
}

/**
 * Images 兼容协议（RightAPI / RC 等）的等价 TypeScript：
 * 提交 async 任务 → 轮询 /tasks/{task_id} → 下载 data[].url。
 */
export function toImagesTypeScript(body: unknown, base: string, path: string): string {
  const endpoint = joinEndpoint(base, path);
  const taskBase = base.replace(/\/+$/, "");
  const payloadJson = indentedJson(body, "  ");
  return `import fs from "node:fs";

// Images 兼容接口（RightAPI / RC 等）：提交异步任务 → 轮询 task_id → 下载 URL
const BASE_URL = "${taskBase}";
const API_KEY = process.env.OPENAI_API_KEY!;

const payload = ${payloadJson};

const submit = await fetch("${endpoint}", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: \`Bearer \${API_KEY}\` },
  body: JSON.stringify(payload),
});
let task = await submit.json();

// 完成时返回 data[].url，处理中返回 status/progress；失败看 error
while (!Array.isArray(task.data)) {
  if (["failed", "expired", "canceled"].includes(task.status)) {
    throw new Error(task.error?.message ?? task.error ?? "任务失败");
  }
  await new Promise((resolve) => setTimeout(resolve, 4000));
  task = await (
    await fetch(\`\${BASE_URL}/tasks/\${task.task_id}\`, {
      headers: { Authorization: \`Bearer \${API_KEY}\` },
    })
  ).json();
}

for (const [i, item] of task.data.entries()) {
  const res = await fetch(item.url);
  fs.writeFileSync(\`output-\${i + 1}.png\`, Buffer.from(await res.arrayBuffer()));
}`;
}

/** Images 兼容协议的等价 Python（提交 + 轮询） */
export function toImagesPython(body: unknown, base: string, path: string): string {
  const endpoint = joinEndpoint(base, path);
  const taskBase = base.replace(/\/+$/, "");
  const payloadPy = prettyJson(compactDeep(body))
    .replace(/\btrue\b/g, "True")
    .replace(/\bfalse\b/g, "False")
    .replace(/\bnull\b/g, "None");
  return `import time
import requests

# Images 兼容接口（RightAPI / RC 等）：提交异步任务 → 轮询 task_id → 下载 URL
BASE_URL = "${taskBase}"
API_KEY = "sk-xxxxx"
headers = {"Authorization": f"Bearer {API_KEY}"}

payload = ${payloadPy}

resp = requests.post("${endpoint}", headers=headers, json=payload, timeout=120)
task = resp.json()

while "data" not in task:
    if task.get("status") in ("failed", "expired", "canceled"):
        raise RuntimeError(str(task.get("error") or "任务失败"))
    time.sleep(4)
    task = requests.get(f"{BASE_URL}/tasks/{task['task_id']}", headers=headers, timeout=30).json()

for i, item in enumerate(task["data"], 1):
    content = requests.get(item["url"], timeout=120).content
    with open(f"output-{i}.png", "wb") as f:
        f.write(content)`;
}

// ------------------------------------------------------------- Gemini 协议


function geminiUrl(base: string, model: string): string {
  return `${base.replace(/\/+$/, "")}${geminiModelPath(model)}`;
}

/** Gemini generateContent 的等价 cURL（Google 官方用 x-goog-api-key） */
export function toGeminiCurl(body: unknown, base: string, model: string): string {
  const payload = prettyJson(compactDeep(body));
  const indented = payload
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `curl ${geminiUrl(base, model)} \\
  -H "Content-Type: application/json" \\
  -H "x-goog-api-key: $GEMINI_API_KEY" \\
  -d '${indented}'`;
}

/**
 * Gemini generateContent 的等价 TypeScript（Google 官方同步返回 inlineData base64；
 * 兼容中转的服务端会异步轮询 task，结果在 candidates[].parts[].text 的 URL 里）。
 */
export function toGeminiTypeScript(body: unknown, base: string, model: string): string {
  const payloadJson = indentedJson(body, "  ");
  return `import fs from "node:fs";

const BASE_URL = "${base.replace(/\/+$/, "")}";
const MODEL = "${model}";
const API_KEY = process.env.GEMINI_API_KEY!;

const payload = ${payloadJson};

const res = await fetch(\`\${BASE_URL}/v1beta/models/\${MODEL}:generateContent\`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
  body: JSON.stringify(payload),
});
const data = await res.json();

// 一次可能返回多张图（图层分解 / 分组 SVG / 交错图文），按 parts 顺序遍历；
// 跳过 thought 中间图与内部 toolCall / toolResponse
const parts = (data.candidates?.[0]?.content?.parts ?? []).filter(
  (p: Record<string, any>) => !p.thought && !p.toolCall && !p.toolResponse,
);
const images = parts.filter((p: Record<string, any>) => p.inlineData?.data);
const texts = parts.filter((p: Record<string, any>) => typeof p.text === "string" && !/^https?:\\/\\//i.test(p.text.trim()));
if (images.length === 0) throw new Error("Gemini 没有返回内联图片（若是兼容中转，结果在 parts[].text 的 URL 里）");

images.forEach((part: Record<string, any>, i: number) => {
  const mime = String(part.inlineData.mimeType ?? "image/png");
  const ext = mime.includes("svg") ? "svg" : mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
  fs.writeFileSync(\`output-\${i + 1}.\${ext}\`, Buffer.from(part.inlineData.data, "base64"));
});
if (texts.length > 0) console.log(texts.map((p: Record<string, any>) => p.text).join("\\n\\n"));`;
}

/** Gemini generateContent 的等价 Python */
export function toGeminiPython(body: unknown, base: string, model: string): string {
  const payloadPy = prettyJson(compactDeep(body))
    .replace(/\btrue\b/g, "True")
    .replace(/\bfalse\b/g, "False")
    .replace(/\bnull\b/g, "None");
  return `import base64
import requests

BASE_URL = "${base.replace(/\/+$/, "")}"
MODEL = "${model}"
API_KEY = "AIza..."

payload = ${payloadPy}

res = requests.post(
    f"{BASE_URL}/v1beta/models/{MODEL}:generateContent",
    headers={"Content-Type": "application/json", "x-goog-api-key": API_KEY},
    json=payload,
    timeout=300,
)
data = res.json()

parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
# 跳过 thought 中间图与内部 toolCall / toolResponse；一次可能返回多张图
images = [p["inlineData"] for p in parts
          if not p.get("thought") and not p.get("toolCall") and not p.get("toolResponse") and "inlineData" in p]
if not images:
    # 兼容中转：图片 URL 在 parts[].text 里
    raise RuntimeError("Gemini 没有返回内联图片，请检查 parts[].text")

for i, inline in enumerate(images):
    mime = inline.get("mimeType", "image/png")
    ext = "svg" if "svg" in mime else "jpg" if "jpeg" in mime else "webp" if "webp" in mime else "png"
    with open(f"output-{i + 1}.{ext}", "wb") as f:
        f.write(base64.b64decode(inline["data"]))`;
}

// ------------------------------------------------------------- Grok（xAI）

/** Grok（xAI）同步 Images 接口的等价 cURL */
export function toGrokCurl(body: unknown, base: string, path: string): string {
  const payload = prettyJson(compactDeep(body));
  const indented = payload
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `curl ${base.replace(/\/+$/, "")}${path} \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $XAI_API_KEY" \\
  -d '${indented}'`;
}

/** Grok（xAI）同步 Images 接口的等价 TypeScript（b64_json → 写文件） */
export function toGrokTypeScript(body: unknown, base: string, path: string): string {
  const payloadJson = indentedJson(body, "  ");
  return `import fs from "node:fs";

const BASE_URL = "${base.replace(/\/+$/, "")}";
const API_KEY = process.env.XAI_API_KEY!;

const payload = ${payloadJson};

const res = await fetch(\`\${BASE_URL}${path}\`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: \`Bearer \${API_KEY}\` },
  body: JSON.stringify(payload),
});
const data = await res.json();
if (!res.ok) throw new Error(data?.error?.message ?? "Grok 请求失败");

const item = data.data?.[0];
if (!item?.b64_json) throw new Error("Grok 没有返回图片（可能被审核拦截）");

fs.writeFileSync("output.jpeg", Buffer.from(item.b64_json, "base64"));`;
}

/** Grok（xAI）同步 Images 接口的等价 Python */
export function toGrokPython(body: unknown, base: string, path: string): string {
  const payloadPy = prettyJson(compactDeep(body))
    .replace(/\btrue\b/g, "True")
    .replace(/\bfalse\b/g, "False")
    .replace(/\bnull\b/g, "None");
  return `import base64
import requests

BASE_URL = "${base.replace(/\/+$/, "")}"
API_KEY = "xai-..."
payload = ${payloadPy}

res = requests.post(
    f"{BASE_URL}${path}",
    headers={"Authorization": f"Bearer {API_KEY}"},
    json=payload,
    timeout=180,
)
data = res.json()
item = (data.get("data") or [None])[0]
if not item or not item.get("b64_json"):
    raise RuntimeError(data.get("error", {}).get("message", "Grok 没有返回图片"))

with open("output.jpeg", "wb") as f:
    f.write(base64.b64decode(item["b64_json"]))`;
}

// ------------------------------------------------------------- OpenRouter

/** OpenRouter 统一图像接口的等价 cURL */
export function toOpenRouterCurl(body: unknown, base: string, path: string): string {
  const payload = prettyJson(compactDeep(body));
  const indented = payload
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `curl ${base.replace(/\/+$/, "")}${path} \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $OPENROUTER_API_KEY" \\
  -d '${indented}'`;
}

/** OpenRouter 统一图像接口的等价 TypeScript（b64_json → 写文件） */
export function toOpenRouterTypeScript(body: unknown, base: string, path: string): string {
  const payloadJson = indentedJson(body, "  ");
  return `import fs from "node:fs";

const BASE_URL = "${base.replace(/\/+$/, "")}";
const API_KEY = process.env.OPENROUTER_API_KEY!;

const payload = ${payloadJson};

const res = await fetch(\`\${BASE_URL}${path}\`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: \`Bearer \${API_KEY}\` },
  body: JSON.stringify(payload),
});
const data = await res.json();
if (!res.ok) throw new Error(data?.error?.message ?? "OpenRouter 请求失败");

const item = data.data?.[0];
if (!item) throw new Error("OpenRouter 没有返回图片");

if (item.b64_json) {
  fs.writeFileSync("output.png", Buffer.from(item.b64_json, "base64"));
} else if (item.url) {
  const img = await fetch(item.url);
  fs.writeFileSync("output.png", Buffer.from(await img.arrayBuffer()));
}`;
}

/** OpenRouter 统一图像接口的等价 Python */
export function toOpenRouterPython(body: unknown, base: string, path: string): string {
  const payloadPy = prettyJson(compactDeep(body))
    .replace(/\btrue\b/g, "True")
    .replace(/\bfalse\b/g, "False")
    .replace(/\bnull\b/g, "None");
  return `import base64
import requests

BASE_URL = "${base.replace(/\/+$/, "")}"
API_KEY = "sk-or-v1-..."
payload = ${payloadPy}

res = requests.post(
    f"{BASE_URL}${path}",
    headers={"Authorization": f"Bearer {API_KEY}"},
    json=payload,
    timeout=180,
)
data = res.json()
item = (data.get("data") or [None])[0]
if not item:
    raise RuntimeError(data.get("error", {}).get("message", "OpenRouter 没有返回图片"))

if item.get("b64_json"):
    with open("output.png", "wb") as f:
        f.write(base64.b64decode(item["b64_json"]))
else:
    with open("output.png", "wb") as f:
        f.write(requests.get(item["url"], timeout=120).content)`;
}
