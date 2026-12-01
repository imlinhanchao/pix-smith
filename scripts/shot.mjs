/**
 * 无依赖截图脚本：用系统 Chrome + CDP 给页面截图（含登录 cookie）。
 * 用法：node scripts/shot.mjs <path> <out.png> [--auth] [--width=1440] [--height=1000] [--wait=1500]
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const target = args[0] ?? "/generate";
const outFile = args[1] ?? "screenshots/page.png";
const wantAuth = args.includes("--auth");
const widthArg = args.find((a) => a.startsWith("--width="));
const heightArg = args.find((a) => a.startsWith("--height="));
const waitArg = args.find((a) => a.startsWith("--wait="));
const evalArg = args.find((a) => a.startsWith("--eval="));
const afterArg = args.find((a) => a.startsWith("--after="));
const WIDTH = Number(widthArg?.split("=")[1] ?? 1440);
const HEIGHT = Number(heightArg?.split("=")[1] ?? 1000);
const WAIT = Number(waitArg?.split("=")[1] ?? 1600);
const AFTER = Number(afterArg?.split("=")[1] ?? 0);
const VIEWPORT_ONLY = args.includes("--viewport");
const baseArg = args.find((a) => a.startsWith("--base="));
const BASE = baseArg?.split("=")[1] ?? "http://127.0.0.1:3100";
const PORT = 9223;

function readEnv() {
  const file = path.join(process.cwd(), ".env");
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2];
  }
  return env;
}

function signSession(user, secret, days = 7) {
  const maxAge = days * 24 * 60 * 60;
  const payload = Buffer.from(JSON.stringify({ u: user, exp: Math.floor(Date.now() / 1000) + maxAge })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  const res = await fetch(url);
  return res.json();
}

async function main() {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const profileDir = args.includes("--fresh")
    ? `.tmp/chrome-profile-${Date.now()}`
    : ".tmp/chrome-profile";
  fs.mkdirSync(profileDir, { recursive: true });

  const chrome = spawn(
    "google-chrome",
    [
      "--headless=new",
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--window-size=${WIDTH},${HEIGHT}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let ws = null;
  try {
    for (let i = 0; i < 80; i += 1) {
      try {
        await getJSON(`http://127.0.0.1:${PORT}/json/version`);
        break;
      } catch {
        await sleep(200);
      }
    }

    const created = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
    ws = new WebSocket(created.webSocketDebuggerUrl);

    let id = 0;
    const pending = new Map();

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    };

    await new Promise((resolve) => {
      ws.onopen = () => resolve();
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        id += 1;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send("Page.enable");
    await send("Network.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });

    if (wantAuth) {
      const env = readEnv();
      const token = signSession(env.AUTH_USERNAME || "admin", env.AUTH_SECRET);
      await send("Network.setCookie", {
        name: "studio_session",
        value: token,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
      });
    }

    const url = target.startsWith("http") ? target : `${BASE}${target}`;
    await send("Page.navigate", { url });
    await sleep(WAIT);

    if (evalArg) {
      const code = fs.readFileSync(evalArg.split("=")[1], "utf8");
      const res = await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true });
      const r = res?.result ?? {};
      console.log("eval:", r.subtype === "error" ? r.description : JSON.stringify(r.value ?? r.description ?? null).slice(0, 400));
      if (AFTER > 0) await sleep(AFTER);
    }

    // 去掉 Next dev 的悬浮指示器，避免出现在截图里
    await send("Runtime.evaluate", {
      expression: "document.querySelectorAll('nextjs-portal').forEach((el) => { el.style.display = 'none'; });",
    });

    const metrics = await send("Page.getLayoutMetrics");
    const cs = metrics.cssContentSize ?? metrics.contentSize;
    const clipHeight = Math.min(Math.max(cs.height, HEIGHT), 3600);
    const shot = VIEWPORT_ONLY
      ? await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })
      : await send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: cs.width, height: clipHeight, scale: 1 },
        });
    fs.writeFileSync(outFile, Buffer.from(shot.data, "base64"));
    console.log(`screenshot ${outFile} (${VIEWPORT_ONLY ? "viewport" : `${cs.width}x${clipHeight}`})`);
  } finally {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    chrome.kill("SIGKILL");
    if (args.includes("--fresh")) {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
