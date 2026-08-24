/**
 * Zot 桌面壳主进程：单实例锁 → 启动画面 → 拉起 web + api 运行时 → 主窗口。
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import path from "path";

import { DESKTOP_CHANNELS } from "./channels";
import { getDesktopConfig } from "./config";
import { startPackagedRuntime, stopRuntime, type RuntimeInfo } from "./runtime";
import { requestUpdateCheck, setupUpdater } from "./updater";

let splashWindow: BrowserWindow | null = null;
let mainWindow: BrowserWindow | null = null;
let runtimeInfo: RuntimeInfo | null = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(launch);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => stopRuntime());
}

function createSplashWindow(): void {
  splashWindow = new BrowserWindow({
    width: 420,
    height: 260,
    frame: false,
    resizable: false,
    show: false,
    alwaysOnTop: true,
    icon: path.join(app.getAppPath(), "assets", "logo.png"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  splashWindow.loadFile(path.join(app.getAppPath(), "assets", "splash.html"));
  splashWindow.once("ready-to-show", () => splashWindow?.show());
  // 关闭后立即置空引用，避免后续对已销毁窗口再次 close() 抛
  // "Object has been destroyed"（launch() 的 finally 与主窗口 ready-to-show 都会 close splash）
  splashWindow.on("closed", () => {
    splashWindow = null;
  });
}

function createMainWindow(webUrl: string): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    icon: path.join(app.getAppPath(), "assets", "logo.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadURL(webUrl);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // 应用内打开的链接一律留在应用内；外部链接交给系统浏览器
    if (url.startsWith(webUrl)) {
      return { action: "allow" };
    }
    void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    splashWindow?.close();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // IPC：运行时信息 + 更新
  ipcMain.handle(DESKTOP_CHANNELS.getRuntimeInfo, () => runtimeInfo);
  ipcMain.handle(DESKTOP_CHANNELS.checkForUpdates, () => requestUpdateCheck());
}

async function launch(): Promise<void> {
  createSplashWindow();

  // 开发模式：直接加载外部 dev server（web 与 api 由 scripts/dev.mjs 启动）
  if (!app.isPackaged) {
    const devWebUrl = process.env.ZOT_DESKTOP_DEV_WEB_URL ?? "http://localhost:3000";
    createMainWindow(devWebUrl);
    splashWindow?.close();
    return;
  }

  try {
    runtimeInfo = await startPackagedRuntime();
    createMainWindow(runtimeInfo.webUrl);
    setupUpdater(mainWindow!);
  } catch (err) {
    dialog.showErrorBox(
      "Zot 启动失败",
      `${String(err)}\n\n请查看日志后重试，或联系开发者。`,
    );
    app.quit();
  } finally {
    splashWindow?.close();
  }
}
