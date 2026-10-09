import { app, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import type { AppInfo } from '../../shared/contracts/app';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { WindowManager } from '../windows/window-manager';
import { tHost } from '../i18n/host-i18n';
import type { StartupStateStore } from '../lifecycle/startup-state';

export function registerDesktopIpc(windows: WindowManager, startup: StartupStateStore): () => Promise<void> {
  const assertMainFrame = (event: IpcMainInvokeEvent): void => {
    const window = windows.getMainWindow();
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error(tHost('errors.requestSource'));
    }
  };

  ipcMain.handle(DESKTOP_IPC.getAppInfo, (event): AppInfo => {
    assertMainFrame(event);

    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      versions: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      },
    };
  });
  ipcMain.handle(DESKTOP_IPC.getStartupState, (event) => {
    assertMainFrame(event);
    return startup.getSnapshot();
  });
  const unsubscribe = startup.onChanged((state) => {
    const window = windows.getMainWindow();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(DESKTOP_IPC.startupStateChanged, state);
    }
  });

  return async () => {
    unsubscribe();
    ipcMain.removeHandler(DESKTOP_IPC.getAppInfo);
    ipcMain.removeHandler(DESKTOP_IPC.getStartupState);
  };
}
