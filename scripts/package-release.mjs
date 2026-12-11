#!/usr/bin/env node
/**
 * 把生产构建（`.next`）打包成 Node 可直接运行的发布包：
 * 用户解压后执行 `npm install --omit=dev`，再 `npm start` 即可部署。
 *
 * 用法：
 *   npm run build
 *   node scripts/package-release.mjs
 *
 * 环境变量：
 *   VERSION       发布版本号，默认取 package.json 的 version
 *   OUT_DIR       产物目录，默认 dist/
 *   SKIP_SMOKE    设为 1 时跳过「安装生产依赖并真正启动」的自检
 *   KEEP_STAGE    设为 1 时保留打包中间目录，便于排查问题
 *
 * 产物：
 *   dist/pixsmith-<version>.tar.gz
 *   dist/pixsmith-<version>.zip
 *   dist/pixsmith-<version>.tar.gz.sha256
 *   dist/pixsmith-<version>.zip.sha256
 */
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** .next 里只随包发布运行必需的产物，构建缓存/standalone/类型等一律不带 */
const SKIP_NEXT_ENTRIES = new Set(["cache", "standalone", "trace", "diagnostics", "types"]);

function log(...args) {
  console.log(`[package] ${args.join(" ")}`);
}

function fail(message) {
  console.error(`[package] ✗ ${message}`);
  process.exit(1);
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** 依次尝试候选命令，成功返回 true，全失败返回最后一次错误 */
function tryExec(bins, args, options = {}) {
  let lastError;
  for (const bin of bins) {
    try {
      execFileSync(bin, args, { stdio: "inherit", ...options });
      return true;
    } catch (err) {
      lastError = err;
    }
  }
  return lastError;
}

/**
 * Windows 上用系统自带的 bsdtar（System32\tar.exe）；Git Bash 里的 GNU tar 不支持 zip。
 */
function tarBins() {
  if (process.platform !== "win32") return ["tar"];
  const sysRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return [path.join(sysRoot, "System32", "tar.exe"), "tar"];
}

function powershell(script) {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
    stdio: "inherit",
  });
}

async function copyDir(from, to, filter) {
  if (!fs.existsSync(from)) fail(`缺少 ${path.relative(ROOT, from)}，请先执行 npm run build`);
  await fsp.mkdir(to, { recursive: true });
  await fsp.cp(from, to, { recursive: true, force: true, filter });
}

/** 构建机上的真实配置/密钥绝不能进发布包：只保留 .env.example */
function keepReleaseFile(src) {
  const base = path.basename(src);
  if (/^\.env(\.|$)/.test(base) && base !== ".env.example") return false;
  if (base === ".DS_Store") return false;
  return true;
}

function nextFilter(src) {
  if (!keepReleaseFile(src)) return false;
  const rel = path.relative(path.join(ROOT, ".next"), src);
  const top = rel.split(path.sep)[0];
  if (rel && SKIP_NEXT_ENTRIES.has(top)) return false;
  return true;
}

function deployDoc({ version }) {
  const archive = `pixsmith-${version}`;
  return `# PixSmith ${version} 部署说明

这是一个 Next.js 应用发布包，**已经包含生产构建产物（\`.next\`）**，目标机器只需要 Node.js，
不需要重新执行 \`next build\`。

> 要求：Node.js 24+（24 起内置 \`node:sqlite\` 无需实验参数；22.x 需要 \`--experimental-sqlite\`，不推荐）。
> 包内不含 \`node_modules\`，解压后安装一次生产依赖即可。

## 1. 解压

\`\`\`bash
tar -xzf ${archive}.tar.gz
cd ${archive}
\`\`\`

Windows（PowerShell）：

\`\`\`powershell
Expand-Archive ${archive}.zip -DestinationPath .
cd ${archive}
\`\`\`

## 2. 安装生产依赖

\`\`\`bash
npm install --omit=dev
# 或：npm ci --omit=dev（有 package-lock.json，速度更快、版本更确定）
\`\`\`

## 3. 配置登录账号

\`\`\`bash
cp .env.example .env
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

## 4. 启动

\`\`\`bash
npm start
\`\`\`

默认监听 \`0.0.0.0:3100\`，浏览器打开 \`http://<服务器IP>:3100\`。

改端口：编辑 \`package.json\` 里 \`start\` 脚本的 \`-p 3100\`，或执行 \`npm start -- -p 3200\`。

数据默认写在当前目录的 \`data/app.db\` 与 \`data/images/\`（首次读写时自动创建）。
如果要放到别的磁盘/卷，在 \`.env\` 里把 \`DB_PATH\`、\`IMAGE_DIR\` 写成绝对路径。

## 常驻运行（systemd，Linux）

\`\`\`ini
# /etc/systemd/system/pixsmith.service
[Unit]
Description=PixSmith
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/pixsmith
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=3
Environment=NODE_ENV=production
User=pixsmith

[Install]
WantedBy=multi-user.target
\`\`\`

\`\`\`bash
sudo systemctl daemon-reload
sudo systemctl enable --now pixsmith
\`\`\`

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
3. 解压新版本到新目录，把旧的 \`data/\` 和 \`.env\` 复制过去（或一开始就用绝对路径的 \`DB_PATH\` / \`IMAGE_DIR\`）；
4. 在新目录执行 \`npm install --omit=dev\`，再 \`npm start\`。数据库会在启动时自动补齐新字段。

## 校验下载

\`\`\`bash
sha256sum -c ${archive}.tar.gz.sha256
# macOS：shasum -a 256 -c ${archive}.tar.gz.sha256
\`\`\`

或从 Release 页面的 \`SHA256SUMS\` 对比。

## 常见问题

- **登录一直失败**：\`.env\` 里没有 \`AUTH_PASSWORD\`，或改完没有重启。
- **启动报 node:sqlite 相关错误**：Node.js 版本过低，请用 Node 24+。
- **端口被占用**：换端口，或停掉占用 3100 的进程。
- **页面打开是 502**：进程没起来，直接在前台执行 \`npm start\` 看报错。
- **容器/PM2 里环境变量不生效**：本项目默认 \`.env\` 优先，设 \`PIXSMITH_ENV_OVERRIDE=1\` 让进程环境变量优先。
`;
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

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* 进程可能已退出 */
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/**
 * 按用户真实路径自检：复制发布包 → npm install --omit=dev → npm start → 请求 /login。
 * 这一步保证「下载解压后能跑」，而不只是文件看起来齐全。
 */
async function smokeTest(pkgDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pixsmith-smoke-"));
  const appDir = path.join(tmp, "app");
  await fsp.cp(pkgDir, appDir, { recursive: true, force: true });

  // 换一个端口启动，避免和真实服务冲突；不动发布包里的原始 package.json
  const port = 3200 + Math.floor(Math.random() * 500);
  const pkgJsonPath = path.join(appDir, "package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  pkgJson.scripts.start = `next start -H 127.0.0.1 -p ${port}`;
  fs.writeFileSync(pkgJsonPath, `${JSON.stringify(pkgJson, null, 2)}\n`);

  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const useShell = process.platform === "win32";

  log("自检：npm install --omit=dev（相当于用户拿到包后的第一次安装）");
  const install = spawnSync(npm, ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: appDir,
    env: process.env,
    stdio: "inherit",
    shell: useShell,
  });
  if (install.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true });
    fail(`自检失败：npm install --omit=dev 退出码 ${install.status}`);
  }

  log(`自检：npm start @ 127.0.0.1:${port}`);
  const env = {
    ...process.env,
    NODE_ENV: "production",
    AUTH_USERNAME: "smoke",
    AUTH_PASSWORD: "smoke-test-password",
    AUTH_SECRET: "smoke-test-secret-smoke-test-secret",
    DB_PATH: path.join(tmp, "app.db"),
    IMAGE_DIR: path.join(tmp, "images"),
  };
  delete env.PIXSMITH_ENV_OVERRIDE;
  delete env.PORT;

  const child = spawn(npm, ["start"], {
    cwd: appDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    shell: useShell,
    detached: process.platform !== "win32",
  });
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    if (process.env.SMOKE_VERBOSE === "1") process.stdout.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-20000);
  });

  const deadline = Date.now() + 120_000;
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

  killTree(child);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if (child.exitCode === null) child.kill("SIGKILL");
  fs.rmSync(tmp, { recursive: true, force: true });

  if (!ok) {
    fail(`自检失败（${lastError || `进程提前退出，code=${child.exitCode}`}）\n${stderr.slice(-4000)}`);
  }
  log("自检通过：npm start 后 /login 返回 200");
}

function createZip(archiveFile, stageRoot, pkgName) {
  if (process.platform === "win32") {
    const ok = tryExec(tarBins(), ["-a", "-cf", archiveFile, "-C", stageRoot, pkgName]);
    if (ok !== true) {
      log("tar 创建 zip 失败，改用 PowerShell Compress-Archive");
      powershell(`Compress-Archive -LiteralPath '${path.join(stageRoot, pkgName)}' -DestinationPath '${archiveFile}' -Force`);
    }
    return;
  }
  try {
    execFileSync("zip", ["-q", "-r", archiveFile, pkgName], { cwd: stageRoot, stdio: "inherit" });
  } catch (err) {
    const ok = tryExec(["tar"], ["-a", "-cf", archiveFile, "-C", stageRoot, pkgName]);
    if (ok !== true) throw err;
  }
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const version = (process.env.VERSION || pkg.version || "").replace(/^v/, "").trim();
  if (!/^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/.test(version)) fail(`版本号不合法：${version || "(空)"}`);

  const nextDir = path.join(ROOT, ".next");
  if (!fs.existsSync(path.join(nextDir, "BUILD_ID"))) {
    fail("没有找到 .next/BUILD_ID，请先执行 npm run build");
  }

  const outDir = path.resolve(ROOT, process.env.OUT_DIR || "dist");
  const stageRoot = path.join(outDir, ".stage");
  const pkgName = `pixsmith-${version}`;
  const pkgDir = path.join(stageRoot, pkgName);

  await fsp.rm(pkgDir, { recursive: true, force: true });
  await fsp.mkdir(pkgDir, { recursive: true });

  log(`版本 ${version} · Node 运行包（含 .next 构建产物）`);

  // 1) 生产构建产物 + 静态资源
  await copyDir(nextDir, path.join(pkgDir, ".next"), nextFilter);
  await copyDir(path.join(ROOT, "public"), path.join(pkgDir, "public"), keepReleaseFile);

  // 2) npm 安装所需的清单，以及运行时读取的配置
  for (const name of ["package.json", "package-lock.json", "next.config.mjs", ".env.example", "README.md", "LICENSE"]) {
    const src = path.join(ROOT, name);
    if (!fs.existsSync(src)) {
      if (name === "package-lock.json") fail("缺少 package-lock.json，部署时无法稳定安装依赖");
      continue;
    }
    await fsp.copyFile(src, path.join(pkgDir, name));
  }
  await fsp.writeFile(path.join(pkgDir, "VERSION"), `version=${version}\nbuilt_at=${new Date().toISOString()}\n`);
  await fsp.writeFile(path.join(pkgDir, "DEPLOY.md"), deployDoc({ version }));

  // 发布包绝不能带上构建机上的真实配置/密钥
  const leak = findEnvLeaks(pkgDir);
  if (leak.length) fail(`发布包里出现了 .env 文件，已中止：\n  ${leak.join("\n  ")}`);

  // 3) 按用户路径真实安装 + 启动一次
  if (process.env.SKIP_SMOKE !== "1") {
    await smokeTest(pkgDir);
  } else {
    log("已跳过安装/启动自检（SKIP_SMOKE=1）");
  }

  // 4) 归档：tar.gz + zip，内容完全一致
  const tarFile = path.join(outDir, `${pkgName}.tar.gz`);
  const zipFile = path.join(outDir, `${pkgName}.zip`);
  await fsp.rm(tarFile, { force: true });
  await fsp.rm(zipFile, { force: true });
  execFileSync("tar", ["-czf", tarFile, "-C", stageRoot, pkgName], { stdio: "inherit" });
  createZip(zipFile, stageRoot, pkgName);

  // 5) 校验和
  const sums = [];
  for (const file of [tarFile, zipFile]) {
    const digest = sha256(file);
    await fsp.writeFile(`${file}.sha256`, `${digest}  ${path.basename(file)}\n`);
    sums.push(`${digest}  ${path.basename(file)}`);
  }

  if (process.env.KEEP_STAGE !== "1") await fsp.rm(stageRoot, { recursive: true, force: true });

  for (const file of [tarFile, zipFile]) {
    const mb = (fs.statSync(file).size / 1024 / 1024).toFixed(1);
    log(`✓ ${path.relative(ROOT, file)} (${mb} MB)`);
  }
  log(`  sha256（tar.gz）${sums[0].split(/\s+/)[0]}`);
  log(`  sha256（zip）   ${sums[1].split(/\s+/)[0]}`);
  log("部署方式：解压 → npm install --omit=dev → cp .env.example .env → npm start");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((err) => fail(err?.stack || String(err)));

export { deployDoc };
