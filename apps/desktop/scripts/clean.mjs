/** 清理桌面打包产物（不触碰 web/.next 开发产物）。 */
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..");
const apiRoot = path.resolve(desktopRoot, "../api");

const targets = [
  path.join(desktopRoot, "dist"),
  path.join(desktopRoot, "release"),
  path.join(desktopRoot, "runtime-manifest.json"),
  path.join(apiRoot, "dist"),
  path.join(apiRoot, "build"),
];

for (const t of targets) {
  rmSync(t, { recursive: true, force: true });
  console.log(`[clean] removed ${t}`);
}
