import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { WINDOW_IPC } from '../shared/protocol/plugin-window-ipc';
import type { PluginWindowBridge, PluginWindowEvent } from '../shared/contracts/plugin-windows';

if (process.isMainFrame) {
  const bridge: PluginWindowBridge = {
    initialize: () => ipcRenderer.invoke(WINDOW_IPC.init),
    command: (method, payload) => ipcRenderer.invoke(WINDOW_IPC.command, method, payload),
    ready: (success) => ipcRenderer.send(WINDOW_IPC.ready, success),
    close: () => ipcRenderer.invoke(WINDOW_IPC.close),
    disposed: () => ipcRenderer.send(WINDOW_IPC.disposed),
    listen(listener) {
      const receive = (_event: IpcRendererEvent, value: PluginWindowEvent) => listener(value);
      ipcRenderer.on(WINDOW_IPC.event, receive);
      return () => {
        ipcRenderer.removeListener(WINDOW_IPC.event, receive);
      };
    },
  };
  contextBridge.exposeInMainWorld('limeaPluginWindow', bridge);
}
