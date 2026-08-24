/** 自动更新：基于 electron-updater，未配置发布源时安全禁用。 */
import { app, dialog, type BrowserWindow } from "electron";
import log from "electron-log";
import { autoUpdater } from "electron-updater";

import { DESKTOP_CHANNELS } from "./channels";
import { getDesktopConfig } from "./config";

let initialized = false;
let updaterWindow: BrowserWindow | null = null;

export function setupUpdater(mainWindow: BrowserWindow): void {
  const config = getDesktopConfig();
  // 未配置 publish 源（electron-builder.config.cjs publish: null）时检查会报错，
  // 直接禁用，不影响应用本身。
  if (!config.updaterEnabled) return;
  if (initialized) return;
  initialized = true;
  updaterWindow = mainWindow;

  autoUpdater.logger = log;
  autoUpdater.autoDownload = true;

  autoUpdater.on("update-available", () => {
    updaterWindow?.webContents.send(DESKTOP_CHANNELS.onUpdateState, { status: "available" });
  });
  autoUpdater.on("update-downloaded", async () => {
    updaterWindow?.webContents.send(DESKTOP_CHANNELS.onUpdateState, { status: "downloaded" });
    if (!updaterWindow) return;
    const { response } = await dialog.showMessageBox(updaterWindow, {
      type: "info",
      title: "Zot 更新已就绪",
      message: "新版本已下载完成，重启应用以完成更新。",
      buttons: ["立即重启", "稍后"],
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("error", (err) => {
    log.error("[updater]", err);
    updaterWindow?.webContents.send(DESKTOP_CHANNELS.onUpdateState, {
      status: "error",
      message: String(err),
    });
  });

  const check = (): void => {
    autoUpdater.checkForUpdates().catch((err) => {
      // 未配置发布源时静默失败
      log.debug("[updater] check skipped:", err);
    });
  };
  setInterval(check, config.updateCheckIntervalMs);
  check();
}

export function requestUpdateCheck(): void {
  if (!initialized) return;
  autoUpdater.checkForUpdates().catch((err) => {
    log.debug("[updater] check skipped:", err);
  });
}
