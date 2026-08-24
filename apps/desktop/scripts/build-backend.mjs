/**
 * 构建后端 sidecar：先安装项目依赖，再用 PyInstaller 按 packaging/zot-api.spec 打包。
 * 产物：apps/api/dist/zot-api/zot-api(.exe)（目录模式）。
 *
 *   ZOT_DESKTOP_PYTHON 可指定 Python 解释器（默认 python / python3）
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/ 位于 apps/desktop/scripts，api 在 apps/api
const apiRoot = path.resolve(__dirname, "../../api");
const isWin = process.platform === "win32";
const python = process.env.ZOT_DESKTOP_PYTHON ?? (isWin ? "python" : "python3");

function run(args, opts = {}) {
  console.log(`[backend] $ ${python} ${args.join(" ")}`);
  const res = spawnSync(python, args, { stdio: "inherit", ...opts });
  if (res.status !== 0) {
    console.error(`[backend] 失败 (code=${res.status})`);
    process.exit(res.status ?? 1);
  }
}

// 确保 pyinstaller 可用（--no-warn-script-location：抑制脚本目录不在 PATH 的提示）
run(["-m", "pip", "install", "--no-warn-script-location", "pyinstaller"], { cwd: apiRoot });
// 确保依赖齐全（markitdown[pdf] 等，spec 中 collect 到）
run(["-m", "pip", "install", "--no-warn-script-location", "-e", "."], { cwd: apiRoot });
// 按 spec 打包
run(["-m", "PyInstaller", "--clean", "--noconfirm", "packaging/zot-api.spec"], { cwd: apiRoot });

const outDir = path.join(apiRoot, "dist", "zot-api");
const exeName = isWin ? "zot-api.exe" : "zot-api";
if (!existsSync(path.join(outDir, exeName))) {
  console.error(`[backend] 未找到打包产物: ${path.join(outDir, exeName)}`);
  process.exit(1);
}
console.log(`[backend] sidecar 就绪: ${path.join(outDir, exeName)}`);
