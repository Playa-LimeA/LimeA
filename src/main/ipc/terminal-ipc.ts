import { commandRuntimeRequestSchema } from '../../shared/contracts/command-runtime';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { terminalRequestSchema } from '../../shared/contracts/terminal';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBackendHost } from '../backend/backend-host';
export function registerTerminalIpc(
  backend: ReturnType<typeof createBackendHost>,
  assertMainFrame: (event: IpcMainInvokeEvent) => void,
) {
  ipcMain.handle(DESKTOP_IPC.terminalRequest, async (event, input: unknown) => {
    assertMainFrame(event);
    const parsed = terminalRequestSchema.parse(input);
    await backend.start();
    return backend.request({ type: 'user-terminal', input: parsed });
  });
  ipcMain.handle(DESKTOP_IPC.commandRuntime, async (event, input: unknown) => {
    assertMainFrame(event);
    const parsed = commandRuntimeRequestSchema.parse(input);
    await backend.start();
    return backend.request({ type: 'command-runtime', input: parsed });
  });
  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.terminalRequest);
    ipcMain.removeHandler(DESKTOP_IPC.commandRuntime);
  };
}
