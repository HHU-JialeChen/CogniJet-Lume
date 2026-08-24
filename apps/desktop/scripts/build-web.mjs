/**
 * 构建前端：next build（output: standalone），并把 API 地址注入到产物。
 * 桌面模式下 API 固定监听 http://localhost:8000（见 runtime.ts / config.ts）。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/ 位于 apps/desktop/scripts，web 在 apps/web
const webRoot = path.resolve(__dirname, "../../web");
const nextBin = path.join(webRoot, "node_modules", "next", "dist", "bin", "next");

function run(cmd, args, opts = {}) {
  console.log(`[web] $ ${cmd} ${args.join(" ")}`);
  // 直接用 node.exe 跑 next bin，绕开 npm.cmd / cmd.exe：
  // Windows 下 spawnSync *.cmd 报 EINVAL、shell:true 又报 cmd.exe ENOENT（Node 22 已知问题）
  const res = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (res.status !== 0) {
    console.error(`[web] 构建失败 (code=${res.status} ${res.error?.message ?? ""})`);
    process.exit(res.status ?? 1);
  }
}

run(process.execPath, [nextBin, "build"], {
  cwd: webRoot,
  env: { ...process.env, NEXT_PUBLIC_API_BASE: "http://localhost:8000" },
});

const standalone = path.join(webRoot, ".next", "standalone");
if (!existsSync(path.join(standalone, "server.js"))) {
  console.error(`[web] 未找到 standalone 产物: ${standalone}`);
  process.exit(1);
}
console.log(`[web] standalone 产物就绪: ${standalone}`);
