/**
 * 打包运行时管理：启动/停止 Next.js standalone（utilityProcess）与
 * FastAPI sidecar（zot-api.exe），等待就绪后返回地址。
 */
import { spawn, type ChildProcess } from "child_process";
import { createServer } from "net";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { app, utilityProcess } from "electron";
import type { UtilityProcess } from "electron";

import { getDesktopConfig } from "./config";

export interface RuntimeInfo {
  webUrl: string;
  apiUrl: string;
}

let webProcess: UtilityProcess | null = null;
let apiProcess: ChildProcess | null = null;

/** 从 preferred 起找一个空闲端口（仅回环探测）。 */
export function findAvailablePort(preferred: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", () => {
      server.close(() => resolve(findAvailablePort(preferred + 1)));
    });
    server.listen(preferred, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** 轮询等待 URL 返回 200。 */
async function waitForUrl(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`等待服务就绪超时: ${url} (${lastError ?? "无响应"})`);
}

async function waitForApiReady(apiUrl: string, timeoutMs: number): Promise<void> {
  await waitForUrl(`${apiUrl}/api/v1/system/ready`, timeoutMs);
}

/** 启动 Next.js standalone server（utilityProcess 子进程）。 */
async function startNextRuntime(webRoot: string, webPort: number): Promise<void> {
  const webRuntimePath = path.join(__dirname, "web-runtime.js");
  webProcess = utilityProcess.fork(webRuntimePath, [], {
    env: {
      ...process.env,
      ZOT_WEB_ROOT: webRoot,
      ZOT_WEB_PORT: String(webPort),
    },
    stdio: "pipe",
    serviceName: "Zot Web Runtime",
  });
  webProcess.stdout?.on("data", (d: Buffer) => console.log("[web]", d.toString().trimEnd()));
  webProcess.stderr?.on("data", (d: Buffer) => console.error("[web]", d.toString().trimEnd()));
}

/** 启动 FastAPI sidecar（resources/backend/zot-api/zot-api(.exe)）。 */
async function startPythonRuntime(
  apiRoot: string,
  apiPort: number,
  secretKey: string,
  webOrigin: string,
): Promise<void> {
  const exeName = process.platform === "win32" ? "zot-api.exe" : "zot-api";
  const exePath = path.join(apiRoot, "zot-api", exeName);
  if (!fs.existsSync(exePath)) {
    throw new Error(`后端可执行文件不存在: ${exePath}（请先运行 npm run build:backend）`);
  }
  const userDataDir = app.getPath("userData");
  const dataDir = path.join(userDataDir, ".data");
  apiProcess = spawn(exePath, [], {
    cwd: userDataDir,
    env: {
      ...process.env,
      ZOT_DESKTOP_HOST: "127.0.0.1",
      ZOT_DESKTOP_PORT: String(apiPort),
      ZOT_SECRET_KEY: secretKey,
      // 允许桌面窗口（localhost:webPort）跨端口调用
      ZOT_CORS_ORIGINS: JSON.stringify([webOrigin]),
      // 用户数据落在 Electron userData，避免写进安装目录/解压目录
      ZOT_DATA_DIR: dataDir,
      ZOT_UPLOAD_DIR: path.join(dataDir, "uploads"),
      ZOT_DATABASE_URL: `sqlite+aiosqlite:///${path.join(dataDir, "zot.db").replace(/\\/g, "/")}`,
      PYTHONUNBUFFERED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  apiProcess.stdout?.on("data", (d: Buffer) => console.log("[api]", d.toString().trimEnd()));
  apiProcess.stderr?.on("data", (d: Buffer) => console.error("[api]", d.toString().trimEnd()));
}

/** 持久化一个随机密钥（首次生成后复用，重启后 JWT 不失效）。 */
function loadOrCreateSecretKey(userDataDir: string): string {
  const file = path.join(userDataDir, "desktop-runtime.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as { secretKey?: string };
    if (data.secretKey) return data.secretKey;
  } catch {
    // 首次启动或文件损坏，走生成流程
  }
  const secretKey = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, JSON.stringify({ secretKey }), "utf8");
  return secretKey;
}

/** 启动打包运行时：web + api 全部就绪后返回地址。 */
export async function startPackagedRuntime(): Promise<RuntimeInfo> {
  const config = getDesktopConfig();
  const userDataDir = app.getPath("userData");
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(path.join(userDataDir, ".data"), { recursive: true });

  const resourcesPath = process.resourcesPath;
  const webRoot = path.join(resourcesPath, "web");
  const apiRoot = path.join(resourcesPath, "backend");
  if (!fs.existsSync(path.join(webRoot, "server.js"))) {
    throw new Error(`Web 资源缺失: ${webRoot}（请先运行 npm run build:web）`);
  }

  const webPort = await findAvailablePort(config.preferredWebPort);
  const webUrl = `http://localhost:${webPort}`;
  const apiUrl = `http://${config.apiHost}:${config.apiPort}`;
  const secretKey = loadOrCreateSecretKey(userDataDir);

  await startNextRuntime(webRoot, webPort);
  await startPythonRuntime(apiRoot, config.apiPort, secretKey, webUrl);

  await waitForUrl(webUrl, config.startupTimeoutMs);
  await waitForApiReady(apiUrl, config.startupTimeoutMs);
  return { webUrl, apiUrl };
}

/** 停止已启动的 web/api 子进程（退出前调用）。 */
export function stopRuntime(): void {
  try {
    apiProcess?.kill();
  } catch {
    // 已退出则忽略
  }
  try {
    webProcess?.kill();
  } catch {
    // 已退出则忽略
  }
  apiProcess = null;
  webProcess = null;
}
