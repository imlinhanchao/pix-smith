/**
 * 文档里的示例数字自检：node --experimental-strip-types scripts/token-check.ts
 * 这些期望值全部来自《图像与视觉》指南的计费示例与公式。
 */
import { estimateVision } from "../src/lib/vision-tokens.ts";

interface Case {
  name: string;
  model: string;
  w: number;
  h: number;
  detail: "low" | "high" | "original" | "auto";
  expect: number | null;
}

const cases: Case[] = [
  { name: "gpt-6-astra high 1024²（文档示例 1）", model: "gpt-6-astra", w: 1024, h: 1024, detail: "high", expect: 1229 },
  { name: "gpt-6-astra high 2048²（文档示例 2，缩到 1600²）", model: "gpt-6-astra", w: 2048, h: 2048, detail: "high", expect: 3000 },
  { name: "gpt-6-astra high 4096×512（文档示例 3）", model: "gpt-6-astra", w: 4096, h: 512, detail: "high", expect: 2458 },
  { name: "gpt-6-astra low 1024²（≤512 边长）", model: "gpt-6-astra", w: 1024, h: 1024, detail: "low", expect: 308 },
  { name: "gpt-4.1 tile high 1024²", model: "gpt-4.1", w: 1024, h: 1024, detail: "high", expect: 765 },
  { name: "gpt-4o-mini tile low（基础 token）", model: "gpt-4o-mini", w: 100, h: 100, detail: "low", expect: 2833 },
  { name: "gpt-4o tile high 小图", model: "gpt-4o", w: 256, h: 256, detail: "high", expect: 255 },
  { name: "gpt-5.4-mini auto = high", model: "gpt-5.4-mini", w: 1024, h: 1024, detail: "auto", expect: 1229 },
];

let failed = 0;
for (const c of cases) {
  const est = estimateVision(c.model, c.w, c.h, c.detail);
  const ok = est.tokens === c.expect && est.ok;
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}: got ${est.tokens}, want ${c.expect}${est.message ? ` (${est.message})` : ""}`);
}

const big = estimateVision("gpt-6-astra", 12000, 12000, "original");
console.log(`${big.rejected ? "PASS" : "FAIL"}  30,000 patch 硬上限会拒绝: rejected=${big.rejected}`);
if (!big.rejected) failed += 1;

const unsupported = estimateVision("gpt-4o", 800, 800, "original");
console.log(`${!unsupported.ok ? "PASS" : "FAIL"}  gpt-4o 不支持 original: ${unsupported.message}`);
if (unsupported.ok) failed += 1;

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
