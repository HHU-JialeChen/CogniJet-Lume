/** 桌面运行时配置：端口、超时、更新等集中管理（环境变量可覆盖）。 */

export interface DesktopConfig {
  /** 后端 API 监听地址（回环，不对外暴露） */
  apiHost: string;
  /** 后端 API 端口：固定值，前端构建时按此注入 NEXT_PUBLIC_API_BASE */
  apiPort: number;
  /** Next.js standalone 首选端口，被占用时自动顺延 */
  preferredWebPort: number;
  /** 启动总超时（毫秒）：等待 web 与 api 就绪 */
  startupTimeoutMs: number;
  /** 应用版本（npm_package_version，构建时由 package.json 注入） */
  appVersion: string;
  /** 自动更新检查间隔（毫秒） */
  updateCheckIntervalMs: number;
  /** 是否启用自动更新（未配置发布源时安全禁用） */
  updaterEnabled: boolean;
}

let cached: DesktopConfig | null = null;

export function getDesktopConfig(): DesktopConfig {
  if (cached) return cached;
  const env = process.env;
  cached = {
    apiHost: "127.0.0.1",
    apiPort: Number(env.ZOT_DESKTOP_API_PORT ?? 8000),
    preferredWebPort: Number(env.ZOT_DESKTOP_WEB_PORT ?? 32100),
    startupTimeoutMs: 100_000,
    appVersion: env.npm_package_version ?? "0.0.0",
    updateCheckIntervalMs: 60 * 60 * 1000,
    updaterEnabled: true,
  };
  return cached;
}
