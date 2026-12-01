import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { memoryUiRequestSchema } from '../../shared/contracts/memory-api';
import type { MemoryExportPage, MemoryOverview } from '../../shared/contracts/memory';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBackendHost } from '../backend/backend-host';

export function registerMemoryIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
  assertOverviewFrame: (event: IpcMainInvokeEvent) => void;
}) {
  ipcMain.handle(DESKTOP_IPC.memoryRequest, async (event, raw: unknown) => {
    try {
      options.assertOverviewFrame(event);
      const request = memoryUiRequestSchema.parse(raw);
      const assertFrame =
        request.op === 'overview' ? options.assertOverviewFrame : options.assertMainFrame;
      assertFrame(event);
      if (Buffer.byteLength(JSON.stringify(request), 'utf8') > 16 * 1024)
        return { ok: false, code: 'memory-invalid-input' };
      await options.backend.start();
      assertFrame(event);
      return { ok: true, value: await options.backend.request({ type: 'memory', input: request }) };
    } catch (error) {
      return {
        ok: false,
        code:
          error instanceof Error && 'code' in error
            ? String(error.code)
            : 'memory-operation-failed',
      };
    }
  });
  ipcMain.handle(DESKTOP_IPC.memoryExport, async (event) => {
    options.assertMainFrame(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new Error('memory-export-window-missing');
    const selected = await dialog.showSaveDialog(window, {
      defaultPath: 'limea-memory.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (selected.canceled || !selected.filePath) return { status: 'cancelled' };
    options.assertMainFrame(event);
    await options.backend.start();
    const overview = await options.backend.request<MemoryOverview>({
      type: 'memory',
      input: { op: 'overview' },
    });
    const temporary = `${selected.filePath}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx');
    let closed = false;
    try {
      await handle.writeFile(
        `{"format":"limea-memory-v1","dataRevision":${overview.settings.dataRevision},"records":[`,
      );
      let cursor: MemoryExportPage['cursor'] = null,
        first = true;
      do {
        options.assertMainFrame(event);
        const page: MemoryExportPage = await options.backend.request<MemoryExportPage>({
          type: 'memory',
          input: {
            op: 'export',
            input: { dataRevision: overview.settings.dataRevision, ...(cursor ? { cursor } : {}) },
          },
        });
        for (const row of page.rows) {
          await handle.writeFile(`${first ? '' : ','}\n${JSON.stringify(row)}`);
          first = false;
        }
        cursor = page.cursor;
      } while (cursor);
      await handle.writeFile('\n]}\n');
      await handle.sync();
      await handle.close();
      closed = true;
      await rename(temporary, selected.filePath);
      return { status: 'saved', path: selected.filePath };
    } finally {
      if (!closed) await handle.close();
      await rm(temporary, { force: true });
    }
  });
  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.memoryRequest);
    ipcMain.removeHandler(DESKTOP_IPC.memoryExport);
  };
}
