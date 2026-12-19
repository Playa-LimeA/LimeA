import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { pluginCommandInputSchema } from '../../shared/contracts/plugin-management';
import { jsonValue } from '../../shared/contracts/json';
import {
  pluginWindowRequest,
  type PluginWindowResult,
} from '../../shared/contracts/plugin-windows';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { WINDOW_IPC } from '../../shared/protocol/plugin-window-ipc';
import type { createBackendHost } from '../backend/backend-host';
import type { PluginWindows } from '../windows/plugin-windows';

export function registerPluginWindowIpc(
  windows: PluginWindows,
  main: () => BrowserWindow | undefined,
  backend: ReturnType<typeof createBackendHost>,
) {
  function owner(event: IpcMainEvent | IpcMainInvokeEvent) {
    const { sender, senderFrame } = event;
    const instance = windows.owner(sender);
    if (
      instance &&
      !sender.isDestroyed() &&
      senderFrame &&
      senderFrame === sender.mainFrame &&
      senderFrame.url.split('#')[0] === instance.url
    )
      return instance;
    return undefined;
  }
  ipcMain.handle(
    DESKTOP_IPC.openPluginWindow,
    (event, raw: unknown): Promise<PluginWindowResult> | PluginWindowResult => {
      const win = main(),
        frame = event.senderFrame;
      const valid = () =>
        !!win &&
        !!frame &&
        main() === win &&
        !win.isDestroyed() &&
        win.isVisible() &&
        !win.isMinimized() &&
        event.sender === win.webContents &&
        frame === win.webContents.mainFrame;
      const input = pluginWindowRequest.safeParse(raw);
      if (!valid() || !win?.isFocused() || !input.success)
        return { ok: false, code: 'unavailable' };
      return windows.open(input.data, valid);
    },
  );
  ipcMain.handle(WINDOW_IPC.init, (event) => {
    const instance = owner(event);
    if (!instance?.live()) throw new Error('unavailable');
    return instance.init();
  });
  ipcMain.handle(WINDOW_IPC.command, async (event, method: unknown, payload: unknown) => {
    const instance = owner(event);
    if (!instance?.live()) throw new Error('unavailable');
    try {
      const target = instance.target;
      const input = pluginCommandInputSchema.parse({ pluginId: target.pluginId, method, payload });
      const result = await backend.request({ type: 'plugin-window-command', target, input });
      if (instance.live() && owner(event) === instance) return jsonValue.parse(result);
    } catch {
      /* Keep backend paths and exceptions inside the host. */
    }
    throw new Error('plugin-window-command-failed');
  });
  ipcMain.handle(WINDOW_IPC.close, (event) => {
    owner(event)?.close();
  });
  const ready = (event: IpcMainEvent, success: unknown) => owner(event)?.ready(success === true);
  const disposed = (event: IpcMainEvent) => owner(event)?.disposed();
  ipcMain.on(WINDOW_IPC.ready, ready);
  ipcMain.on(WINDOW_IPC.disposed, disposed);
  return async () => {
    for (const channel of [
      DESKTOP_IPC.openPluginWindow,
      WINDOW_IPC.init,
      WINDOW_IPC.command,
      WINDOW_IPC.close,
    ])
      ipcMain.removeHandler(channel);
    ipcMain.removeListener(WINDOW_IPC.ready, ready);
    ipcMain.removeListener(WINDOW_IPC.disposed, disposed);
  };
}
