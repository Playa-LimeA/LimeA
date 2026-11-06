import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { connectionRequestSchema, connectionViewSchema } from '../../shared/contracts/connections';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBackendHost } from '../backend/backend-host';

export function registerConnectionIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame(event: IpcMainInvokeEvent): void;
}) {
  ipcMain.handle(DESKTOP_IPC.connectionRequest, async (event, raw: unknown) => {
    try {
      options.assertMainFrame(event);
      const input = connectionRequestSchema.parse(raw);
      await options.backend.start();
      options.assertMainFrame(event);
      return {
        ok: true,
        value: connectionViewSchema.parse(
          await options.backend.request({ type: 'connections', input }),
        ),
      };
    } catch (error) {
      return {
        ok: false,
        code:
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'connection-operation-failed',
      };
    }
  });
  return () => ipcMain.removeHandler(DESKTOP_IPC.connectionRequest);
}
