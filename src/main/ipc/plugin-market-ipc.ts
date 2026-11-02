import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { pluginMarketSelectionSchema } from '../../shared/contracts/plugin-market';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBackendHost } from '../backend/backend-host';

export function registerPluginMarketIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  ipcMain.handle(DESKTOP_IPC.pluginMarketList, async (event) => {
    options.assertMainFrame(event);
    await options.backend.start();
    options.assertMainFrame(event);
    return options.backend.request({ type: 'plugin-market-list' });
  });
  for (const [channel, type] of [
    [DESKTOP_IPC.pluginMarketIcon, 'plugin-market-icon'],
    [DESKTOP_IPC.pluginMarketInstall, 'plugin-market-install'],
  ] as const) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      options.assertMainFrame(event);
      const input = pluginMarketSelectionSchema.parse(raw);
      await options.backend.start();
      options.assertMainFrame(event);
      return options.backend.request({ type, input });
    });
  }
  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.pluginMarketList);
    ipcMain.removeHandler(DESKTOP_IPC.pluginMarketIcon);
    ipcMain.removeHandler(DESKTOP_IPC.pluginMarketInstall);
  };
}
