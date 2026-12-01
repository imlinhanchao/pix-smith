/**
 * 把请求体转成可复制的示例代码（文档里的 cURL / TypeScript 形式）。
 * 纯函数，客户端也能用。
 */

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

export function toCurl(body: unknown, path = "/v1/responses"): string {
  const payload = prettyJson(compactDeep(body));
  const indented = payload
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `curl https://api.openai.com${path} \\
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
