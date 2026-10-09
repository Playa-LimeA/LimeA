import { ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { DesktopApi, StartupState } from '../shared/contracts/app';
import { DESKTOP_IPC } from '../shared/protocol/desktop-ipc';

export function createDesktopApi(): DesktopApi {
  return {
    getAppInfo: () => ipcRenderer.invoke(DESKTOP_IPC.getAppInfo),
    getStartupState: () => ipcRenderer.invoke(DESKTOP_IPC.getStartupState),
    onStartupStateChanged(listener) {
      const onChanged = (_event: IpcRendererEvent, state: StartupState): void => listener(state);
      ipcRenderer.on(DESKTOP_IPC.startupStateChanged, onChanged);
      return () => { ipcRenderer.removeListener(DESKTOP_IPC.startupStateChanged, onChanged); };
    },
  };
}
