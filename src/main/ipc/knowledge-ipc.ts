import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { knowledgeRequestSchema } from '../../shared/contracts/knowledge-api';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBackendHost } from '../backend/backend-host';

export function registerKnowledgeIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  ipcMain.handle(DESKTOP_IPC.knowledgeRequest, async (event, raw: unknown) => {
    try {
      options.assertMainFrame(event);
      const parsed = knowledgeRequestSchema.safeParse(raw);
      if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 64 * 1024)
        return { ok: false, code: 'knowledge-invalid-input' };
      await options.backend.start();
      options.assertMainFrame(event);
      return {
        ok: true,
        value: await options.backend.request({ type: 'knowledge', input: parsed.data }),
      };
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? error.code
          : 'knowledge-operation-failed';
      return { ok: false, code };
    }
  });
  return () => ipcMain.removeHandler(DESKTOP_IPC.knowledgeRequest);
}
