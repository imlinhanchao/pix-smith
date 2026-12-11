#!/usr/bin/env node
/**
 * 把 `.next/standalone` 打成「自带 Node 运行时」的发布包，用户下载后解压即可部署。
 *
 * 用法：
 *   npm run build
 *   node scripts/package-release.mjs
 *
 * 环境变量：
 *   VERSION       发布版本号，默认取 package.json 的 version
 *   TARGET        目标平台：linux-x64 | linux-arm64 | darwin-x64 | darwin-arm64 | win-x64
 *                 默认按当前机器的 process.platform / process.arch 推断
 *   NODE_VERSION  内置的 Node.js 版本，默认 24.14.1
 *   OUT_DIR       产物目录，默认 dist/
 *   SKIP_SMOKE    设为 1 时跳过「解压后能真正启动」的自检
 *   KEEP_STAGE    设为 1 时保留打包中间目录，便于排查问题
 *
 * 产物：
 *   dist/pixsmith-<version>-<target>.tar.gz | .zip
 *   dist/pixsmith-<version>-<target>.<ext>.sha256
 */
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE_MIRROR = (process.env.NODE_DIST_MIRROR || "https://nodejs.org/dist").replace(/\/+$/, "");

/** @type {Record<string, {os: "linux"|"darwin"|"win", arch: string, nodeDir: string, nodeMember: string, binName: string, archive: "tar.xz"|"tar.gz"|"zip"}>} */
const TARGETS = {
  "linux-x64": {
    os: "linux", arch: "x64", nodeDir: "linux-x64", nodeMember: "bin/node", binName: "node", archive: "tar.xz",
  },
  "linux-arm64": {
    os: "linux", arch: "arm64", nodeDir: "linux-arm64", nodeMember: "bin/node", binName: "node", archive: "tar.xz",
  },
  "darwin-x64": {
    os: "darwin", arch: "x64", nodeDir: "darwin-x64", nodeMember: "bin/node", binName: "node", archive: "tar.gz",
  },
  "darwin-arm64": {
    os: "darwin", arch: "arm64", nodeDir: "darwin-arm64", nodeMember: "bin/node", binName: "node", archive: "tar.gz",
  },
  "win-x64": {
    os: "win", arch: "x64", nodeDir: "win-x64", nodeMember: "node.exe", binName: "node.exe", archive: "zip",
  },
};

const NODE_VERSION = process.env.NODE_VERSION || "24.14.1";

function log(...args) {
  console.log(`[package] ${args.join(" ")}`);
}

function fail(message) {
  console.error(`[package] ✗ ${message}`);
  process.exit(1);
}

function currentTargetKey() {
  if (process.env.TARGET) return process.env.TARGET;
  const osName = process.platform === "win32" ? "win" : process.platform;
  return `${osName}-${process.arch}`;
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/**
 * Windows 上用系统自带的 bsdtar（System32\tar.exe）；Git Bash 里的 GNU tar 不支持 zip。
 * Linux / macOS 上用系统 tar 即可。
 */
function tarBins() {
  if (process.platform !== "win32") return ["tar"];
  const sysRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return [path.join(sysRoot, "System32", "tar.exe"), "tar"];
}

/** 依次尝试候选命令，成功返回 true，全失败返回最后一次错误 */
function tryExec(bins, args) {
  let lastError;
  for (const bin of bins) {
    try {
      execFileSync(bin, args, { stdio: "inherit" });
      return true;
    } catch (err) {
      lastError = err;
    }
  }
  return lastError;
}

function powershell(script) {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
    stdio: "inherit",
  });
}

async function download(url, dest) {
  if (fs.existsSync(dest)) {
    log(`复用缓存 ${path.relative(ROOT, dest)}`);
    return;
  }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  log(`下载 ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) fail(`下载失败 ${res.status} ${res.statusText}: ${url}`);
  const tmp = `${dest}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    fail(`下载写入失败：${err.message}`);
  }
  await fsp.rename(tmp, dest);
  const size = fs.statSync(dest).size;
  log(`下载完成 ${(size / 1024 / 1024).toFixed(1)} MB`);
}

/** 校验官方 Node 发行包的 SHA256（SHASUMS256.txt） */
async function verifiedNodeRuntime(targetKey) {
  const target = TARGETS[targetKey];
  const fileName = `node-v${NODE_VERSION}-${target.nodeDir}.${target.archive}`;
  const cacheDir = path.join(ROOT, "dist", ".cache");
  const archiveFile = path.join(cacheDir, fileName);

  const sumsFile = path.join(cacheDir, `SHASUMS256-${NODE_VERSION}.txt`);
  await download(`${NODE_MIRROR}/v${NODE_VERSION}/SHASUMS256.txt`, sumsFile);
  const expected = fs
    .readFileSync(sumsFile, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find((parts) => parts[1] === fileName)?.[0];
  if (!expected) fail(`SHASUMS256.txt 里没有 ${fileName}，Node v${NODE_VERSION} 可能尚未发布`);

  await download(`${NODE_MIRROR}/v${NODE_VERSION}/${fileName}`, archiveFile);
  const actual = sha256(archiveFile);
  if (actual !== expected) {
    await fsp.rm(archiveFile, { force: true });
    fail(`Node 运行时校验失败：${fileName}\n  期望 ${expected}\n  实际 ${actual}`);
  }
  log(`Node 运行时校验通过 ${fileName}`);

  const extractDir = path.join(cacheDir, `node-v${NODE_VERSION}-${targetKey}`);
  const member = `node-v${NODE_VERSION}-${target.nodeDir}/${target.nodeMember}`;
  const binOut = path.join(extractDir, ...member.split("/"));
  if (!fs.existsSync(binOut)) {
    await fsp.rm(extractDir, { recursive: true, force: true });
    await fsp.mkdir(extractDir, { recursive: true });
    const flag = target.archive === "tar.xz" ? "-xJf" : target.archive === "tar.gz" ? "-xzf" : "-xf";
    log(`解出运行时 ${member}`);
    const ok = tryExec(tarBins(), [flag, archiveFile, "-C", extractDir, member]);
    if (ok !== true && process.platform === "win32") {
      log("tar 解压失败，改用 PowerShell Expand-Archive");
      powershell(`Expand-Archive -LiteralPath '${archiveFile}' -DestinationPath '${extractDir}' -Force`);
    }
  }
  if (!fs.existsSync(binOut)) fail(`解压后没有找到 ${member}`);
  return binOut;
}

async function copyDir(from, to, filter) {
  if (!fs.existsSync(from)) fail(`缺少 ${path.relative(ROOT, from)}，请先执行 npm run build`);
  await fsp.mkdir(to, { recursive: true });
  await fsp.cp(from, to, { recursive: true, force: true, filter });
}

/**
 * Next 的 standalone 产物会把构建机上的 `.env` 一起带进来（因为运行时按路径读取），
 * 绝不能把作者的真实密钥打进发布包：只保留 `.env.example`。
 */
function keepReleaseFile(src) {
  const base = path.basename(src);
  if (/^\.env(\.|$)/.test(base) && base !== ".env.example") return false;
  if (base === ".DS_Store") return false;
  return true;
}

function startSh() {
  return `#!/bin/sh
# PixSmith 启动脚本：压缩包里已内置 Node.js 运行时，目标机器无需安装 Node.js。
set -eu
cd "$(dirname "$0")"

export NODE_ENV=production
: "\${PORT:=3100}"
export PORT

if [ ! -f .env ] && [ -z "\${AUTH_PASSWORD:-}" ]; then
  echo "[pixsmith] 提示：还没有 .env，登录密码尚未配置。" >&2
  echo "[pixsmith] 首次启动前请执行：cp .env.example .env，并修改 AUTH_PASSWORD 与 AUTH_SECRET。" >&2
fi

exec ./node server.js
`;
}

function startCmd() {
  return `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not defined PORT set PORT=3100
set NODE_ENV=production

if not exist .env if not defined AUTH_PASSWORD (
  echo [pixsmith] 提示：还没有 .env，登录密码尚未配置。
  echo [pixsmith] 首次启动前请执行：copy .env.example .env，并修改 AUTH_PASSWORD 与 AUTH_SECRET。
)

node.exe server.js
if errorlevel 1 pause
`;
}

function deployDoc({ version, targetKey, target }) {
  const isWin = target.os === "win";
  const archiveName = `pixsmith-${version}-${targetKey}.${target.archive === "zip" ? "zip" : "tar.gz"}`;
  const unix = target.os !== "win";
  const startBlock = isWin
    ? `start.cmd`
    : `chmod +x start.sh node   # 从某些解压工具出来可能丢失执行位，补一次\n./start.sh`;
  const extract = isWin
    ? `Expand-Archive ${archiveName} -DestinationPath .`
    : `tar -xzf ${archiveName}`;
  const verifyCmd = isWin
    ? `Get-FileHash .\\${archiveName} -Algorithm SHA256`
    : target.os === "darwin"
      ? `shasum -a 256 -c ${archiveName}.sha256`
      : `sha256sum -c ${archiveName}.sha256`;
  const systemd = target.os === "linux"
    ? `
## 常驻运行（systemd，Linux）

\`\`\`ini
# /etc/systemd/system/pixsmith.service
[Unit]
Description=PixSmith
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/pixsmith
ExecStart=/opt/pixsmith/start.sh
Restart=always
RestartSec=3
# 如需改端口：Environment=PORT=3100
User=pixsmith

[Install]
WantedBy=multi-user.target
\`\`\`

\`\`\`bash
sudo systemctl daemon-reload
sudo systemctl enable --now pixsmith
\`\`\`
`
    : "";

  return `# PixSmith ${version} · ${targetKey} 部署说明

这个压缩包**已经内置 Node.js v${NODE_VERSION} 运行时**，目标机器不需要安装 Node.js / npm，
也不需要联网拉依赖。解压 → 配置 \`.env\` → 启动即可。

${unix ? `> 运行要求：${target.os === "linux" ? "Linux x86_64/arm64，glibc ≥ 2.28" : "macOS 11+"}。` : "> 运行要求：Windows 10/11 x64。"}

## 1. 解压

\`\`\`${isWin ? "powershell" : "bash"}
${extract}
\`\`\`

## 2. 配置登录账号

\`\`\`${isWin ? "powershell" : "bash"}
${isWin ? "copy .env.example .env" : "cp .env.example .env"}
\`\`\`

编辑 \`.env\`，至少修改三项：

| 变量 | 说明 |
| --- | --- |
| \`AUTH_USERNAME\` | 登录用户名 |
| \`AUTH_PASSWORD\` | 登录密码（留空则无法登录） |
| \`AUTH_SECRET\` | 会话签名密钥，建议 \`openssl rand -hex 32\` 生成 |

其余可选：\`SESSION_DAYS\`、\`DB_PATH\`、\`IMAGE_DIR\`、\`IMAGE_API_POLL_MS\`、\`IMAGE_API_TIMEOUT_MS\`。
供应商（OpenAI / RightCode / Gemini / Grok / OpenRouter）与 API Key 不进 \`.env\`，
启动后到 \`/providers\` 页面添加。

## 3. 启动

\`\`\`${isWin ? "bat" : "bash"}
${startBlock}
\`\`\`

默认监听 \`0.0.0.0:3100\`，浏览器打开 \`http://<服务器IP>:3100\`。

改端口：${isWin ? "\`set PORT=3200 && start.cmd\`" : "\`PORT=3200 ./start.sh\`"}。

数据默认写在当前目录的 \`data/app.db\` 与 \`data/images/\`（首次读写时自动创建）。
如果要放到别的磁盘/卷，在 \`.env\` 里把 \`DB_PATH\`、\`IMAGE_DIR\` 写成绝对路径。
${systemd}
## 反向代理 / HTTPS（可选）

\`\`\`nginx
server {
    listen 80;
    server_name pix.example.com;
    client_max_body_size 64m;   # 参考图/大图上传

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 660s;  # 生图任务可能 5–6 分钟
    }
}
\`\`\`

## 升级

1. 停掉服务；
2. 备份 \`data/\` 与 \`.env\`；
3. 解压新版本到新目录（或覆盖程序文件，但**不要覆盖** \`data/\`、\`.env\`）；
4. 启动。数据库会在启动时自动补齐新字段。

## 校验下载

\`\`\`${isWin ? "powershell" : "bash"}
${verifyCmd}
\`\`\`

或从 Release 页面的 \`SHA256SUMS\` 对比。

## 常见问题

- **登录一直失败**：\`.env\` 里没有 \`AUTH_PASSWORD\`，或改完没有重启。
- **端口被占用**：用 \`PORT\` 换端口，或停掉占用 3100 的进程。
- **页面打开是 502**：进程没起来，直接在前台执行启动命令看报错。
- **容器/PM2 里环境变量不生效**：本项目默认 \`.env\` 优先，设 \`PIXSMITH_ENV_OVERRIDE=1\` 让进程环境变量优先。
- ${isWin ? "**Windows 防火墙**：首次启动允许 Node 访问网络，否则其它机器打不开页面。" : "**macOS 提示无法验证开发者**：官方 Node 运行时已签名，如仍被拦，在「系统设置 → 隐私与安全性」里允许一次。"}
`;
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const version = (process.env.VERSION || pkg.version || "").replace(/^v/, "").trim();
  if (!/^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/.test(version)) fail(`版本号不合法：${version || "(空)"}`);

  const targetKey = currentTargetKey();
  const target = TARGETS[targetKey];
  if (!target) fail(`不支持的目标平台 ${targetKey}，可选：${Object.keys(TARGETS).join(", ")}`);

  const standalone = path.join(ROOT, ".next", "standalone");
  if (!fs.existsSync(path.join(standalone, "server.js"))) {
    fail("没有找到 .next/standalone/server.js，请先执行 npm run build（next.config.ts 需开启 output: \"standalone\"）");
  }

  const outDir = path.resolve(ROOT, process.env.OUT_DIR || "dist");
  const stageRoot = path.join(outDir, ".stage");
  const pkgName = `pixsmith-${version}-${targetKey}`;
  const pkgDir = path.join(stageRoot, pkgName);

  await fsp.rm(pkgDir, { recursive: true, force: true });
  await fsp.mkdir(pkgDir, { recursive: true });

  log(`版本 ${version} · 目标 ${targetKey} · 内置 Node v${NODE_VERSION}`);

  // 1) Next standalone 主体 + 静态资源
  await copyDir(standalone, pkgDir, keepReleaseFile);
  await copyDir(path.join(ROOT, ".next", "static"), path.join(pkgDir, ".next", "static"));
  await copyDir(path.join(ROOT, "public"), path.join(pkgDir, "public"));

  // 2) Node 运行时
  const nodeBin = await verifiedNodeRuntime(targetKey);
  const bundledNode = path.join(pkgDir, target.binName);
  await fsp.copyFile(nodeBin, bundledNode);
  if (target.os !== "win") await fsp.chmod(bundledNode, 0o755);

  // 3) 启动脚本、文档、示例配置
  const startFile = target.os === "win" ? "start.cmd" : "start.sh";
  await fsp.writeFile(path.join(pkgDir, startFile), target.os === "win" ? startCmd() : startSh());
  if (target.os !== "win") await fsp.chmod(path.join(pkgDir, startFile), 0o755);

  for (const name of [".env.example", "README.md", "LICENSE"]) {
    const src = path.join(ROOT, name);
    if (fs.existsSync(src)) await fsp.copyFile(src, path.join(pkgDir, name));
  }
  await fsp.writeFile(
    path.join(pkgDir, "VERSION"),
    `version=${version}\ntarget=${targetKey}\nnode=${NODE_VERSION}\nbuilt_at=${new Date().toISOString()}\n`,
  );
  await fsp.writeFile(path.join(pkgDir, "DEPLOY.md"), deployDoc({ version, targetKey, target }));

  // 发布包绝不能带上构建机上的真实配置/密钥
  const leak = findEnvLeaks(pkgDir);
  if (leak.length) fail(`发布包里出现了 .env 文件，已中止：\n  ${leak.join("\n  ")}`);

  // 4) 用包里的 node 真正启动一次，确认「下载即可部署」
  if (process.env.SKIP_SMOKE !== "1") {
    await smokeTest(pkgDir, target);
  } else {
    log("已跳过启动自检（SKIP_SMOKE=1）");
  }

  // 5) 归档
  const ext = target.archive === "zip" ? "zip" : "tar.gz";
  const archiveFile = path.join(outDir, `${pkgName}.${ext}`);
  await fsp.rm(archiveFile, { force: true });
  if (ext === "zip") {
    const ok = tryExec(tarBins(), ["-a", "-cf", archiveFile, "-C", stageRoot, pkgName]);
    if (ok !== true) {
      log("tar 创建 zip 失败，改用 PowerShell Compress-Archive");
      powershell(
        `Compress-Archive -LiteralPath '${pkgDir}' -DestinationPath '${archiveFile}' -Force`,
      );
    }
  } else {
    execFileSync("tar", ["-czf", archiveFile, "-C", stageRoot, pkgName], { stdio: "inherit" });
  }

  const digest = sha256(archiveFile);
  const sumFile = `${archiveFile}.sha256`;
  await fsp.writeFile(sumFile, `${digest}  ${path.basename(archiveFile)}\n`);

  if (process.env.KEEP_STAGE !== "1") await fsp.rm(stageRoot, { recursive: true, force: true });

  const mb = (fs.statSync(archiveFile).size / 1024 / 1024).toFixed(1);
  log(`✓ ${path.relative(ROOT, archiveFile)} (${mb} MB)`);
  log(`  sha256 ${digest}`);
  log(`✓ ${path.relative(ROOT, sumFile)}`);
}

function findEnvLeaks(dir) {
  const hits = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/^\.env(\.|$)/.test(entry.name) && entry.name !== ".env.example") {
        hits.push(path.relative(dir, full));
      }
    }
  };
  walk(dir);
  return hits;
}

/** 启动解压后的包，轮询 /login，确认服务能真正跑起来 */
async function smokeTest(pkgDir, target) {
  const port = 3200 + Math.floor(Math.random() * 500);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pixsmith-smoke-"));
  const bin = path.join(pkgDir, target.binName);
  const env = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    AUTH_USERNAME: "smoke",
    AUTH_PASSWORD: "smoke-test-password",
    AUTH_SECRET: "smoke-test-secret-smoke-test-secret",
    DB_PATH: path.join(tmp, "app.db"),
    IMAGE_DIR: path.join(tmp, "images"),
  };
  delete env.PIXSMITH_ENV_OVERRIDE;

  log(`启动自检：127.0.0.1:${port}/login`);
  const child = spawn(bin, ["server.js"], { cwd: pkgDir, env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    if (process.env.SMOKE_VERBOSE === "1") process.stdout.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-20000);
  });

  const deadline = Date.now() + 90_000;
  let ok = false;
  let lastError = "";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/login`, { signal: AbortSignal.timeout(3000) });
      const body = await res.text();
      if (res.status === 200 && body.includes("<html")) {
        ok = true;
        break;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  child.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if (child.exitCode === null) child.kill("SIGKILL");
  fs.rmSync(tmp, { recursive: true, force: true });

  if (!ok) {
    fail(`启动自检失败（${lastError || `进程提前退出，code=${child.exitCode}`}）\n${stderr.slice(-4000)}`);
  }
  log("启动自检通过：/login 返回 200");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((err) => fail(err?.stack || String(err)));

export { deployDoc, TARGETS };
