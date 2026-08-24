/**
 * 开发模式：并行启动后端（uvicorn）、前端（next dev）与 Electron 壳。
 *
 *   ZOT_DESKTOP_PYTHON  可指定 Python 解释器（默认 python / python3）
 *   ZOT_DESKTOP_DEV_WEB_URL 可覆盖前端地址（默认 http://localhost:3000）
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..");
const webRoot = path.resolve(desktopRoot, "../web");
const apiRoot = path.resolve(desktopRoot, "../api");

const isWin = process.platform === "win32";
const python = process.env.ZOT_DESKTOP_PYTHON ?? (isWin ? "python" : "python3");
const webUrl = process.env.ZOT_DESKTOP_DEV_WEB_URL ?? "http://localhost:3000";
// 直接 spawn node.exe，绕开 npm.cmd / npx.cmd（Windows 下 spawn *.cmd 报 EINVAL 的问题）
const nextBin = path.join(webRoot, "node_modules", "next", "dist", "bin", "next");
const electronCli = path.join(desktopRoot, "node_modules", "electron", "cli.js");

const children = [];

function run(name, cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    stdio: ["inherit", "pipe", "pipe"],
    ...opts,
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[${name}] ${d}`));
  child.on("exit", (code) => {
    console.log(`[${name}] 已退出 (code=${code})`);
  });
  children.push(child);
  return child;
}

function waitPort(port, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`);
        if (res.ok) return resolve();
      } catch {
        // 未就绪，继续轮询
      }
      if (Date.now() > deadline) return reject(new Error(`等待端口 ${port} 超时`));
      setTimeout(tick, 500);
    };
    tick();
  });
}

async function main() {
  console.log(`[dev] 启动后端 (${python})`);
  const api = run("api", python, ["-m", "uvicorn", "zot_api.main:app", "--host", "127.0.0.1", "--port", "8000"], {
    cwd: apiRoot,
    env: { ...process.env, ZOT_CORS_ORIGINS: JSON.stringify(["http://localhost:3000"]) },
  });

  console.log(`[dev] 启动前端 (next dev)`);
  const web = run(
    "web",
    process.execPath,
    [nextBin, "dev", "-p", "3000", "--turbopack"],
    { cwd: webRoot, env: { ...process.env, NEXT_PUBLIC_API_BASE: "http://localhost:8000" } },
  );

  await waitPort(8000);
  await waitPort(3000);

  console.log(`[dev] 启动 Electron 壳 -> ${webUrl}`);
  run("electron", process.execPath, [electronCli, "."], {
    cwd: desktopRoot,
    env: { ...process.env, ZOT_DESKTOP_DEV_WEB_URL: webUrl },
  });

  const shutdown = () => {
    for (const c of children) c.kill();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
