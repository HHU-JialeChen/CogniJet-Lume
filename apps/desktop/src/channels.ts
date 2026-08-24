/** 主进程 ↔ 渲染进程 IPC 通道名。 */

export const DESKTOP_CHANNELS = {
  getRuntimeInfo: "zot:runtime:get-info",
  onRuntimeInfo: "zot:runtime:info",
  checkForUpdates: "zot:update:check",
  onUpdateState: "zot:update:state",
} as const;
