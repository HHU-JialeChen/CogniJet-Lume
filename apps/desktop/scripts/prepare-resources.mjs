/**
 * 打包前校验：确认 web standalone 与后端 sidecar 产物齐全，
 * 并生成 desktop/runtime-manifest.json（版本等元信息，供 electron-builder 与运行时使用）。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..");
const webRoot = path.resolve(desktopRoot, "../web");
const apiRoot = path.resolve(desktopRoot, "../api");
const isWin = process.platform === "win32";

const webServer = path.join(webRoot, ".next", "standalone", "server.js");
const backendExe = path.join(apiRoot, "dist", "zot-api", isWin ? "zot-api.exe" : "zot-api");

const problems = [];
if (!existsSync(webServer)) problems.push(`缺少 Web standalone 产物: ${webServer}`);
if (!existsSync(backendExe)) problems.push(`缺少后端 sidecar: ${backendExe}`);

let version = "0.0.0";
const pkgPath = path.join(desktopRoot, "package.json");
if (existsSync(pkgPath)) {
  try {
    version = JSON.parse(readFileSync(pkgPath, "utf8")).version ?? version;
  } catch {
    // 忽略解析失败，沿用 0.0.0
  }
}

if (problems.length > 0) {
  console.error("[prepare] 资源校验失败：\n  " + problems.join("\n  "));
  console.error("[prepare] 请先运行 npm run build:web 与 npm run build:backend");
  process.exit(1);
}

writeFileSync(
  path.join(desktopRoot, "runtime-manifest.json"),
  JSON.stringify(
    {
      version,
      webServer: path.relative(desktopRoot, webServer),
      backendExe: path.relative(desktopRoot, backendExe),
    },
    null,
    2,
  ),
  "utf8",
);
console.log(`[prepare] 资源就绪 (version=${version})`);
