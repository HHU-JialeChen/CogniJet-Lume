/** Preload：向渲染进程暴露只读的桌面运行时信息（contextBridge 隔离）。 */
import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";

import { DESKTOP_CHANNELS } from "./channels";

const zotDesktop = {
  platform: process.platform,
  getRuntimeInfo: (): Promise<{ webUrl: string; apiUrl: string } | null> =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.getRuntimeInfo),
  onRuntimeInfo: (callback: (info: { webUrl: string; apiUrl: string } | null) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, info: { webUrl: string; apiUrl: string } | null) =>
      callback(info);
    ipcRenderer.on(DESKTOP_CHANNELS.onRuntimeInfo, listener);
    return () => ipcRenderer.removeListener(DESKTOP_CHANNELS.onRuntimeInfo, listener);
  },
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHANNELS.checkForUpdates),
  onUpdateState: (
    callback: (state: { status: string; message?: string }) => void,
  ): (() => void) => {
    const listener = (_event: IpcRendererEvent, state: { status: string; message?: string }) =>
      callback(state);
    ipcRenderer.on(DESKTOP_CHANNELS.onUpdateState, listener);
    return () => ipcRenderer.removeListener(DESKTOP_CHANNELS.onUpdateState, listener);
  },
};

contextBridge.exposeInMainWorld("zotDesktop", zotDesktop);

export type ZotDesktopApi = typeof zotDesktop;
