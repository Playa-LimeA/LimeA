import { app, ipcMain, shell, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import type { createBackendHost } from '../backend/backend-host';
import {
  fileRequestSchema,
  fileErrorCodeSchema,
  type FileReply,
  type OpenFileView,
  type FileContext,
} from '../../shared/contracts/files';
import { fileExternalOpenTargetSchema } from '../../shared/protocol/backend';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { openExternalFile, resolveVSCodeLauncher } from './file-external-open';
import { loadExternalOpenIcons } from './file-external-open-icons';

export function registerFilesIpc(options: {
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  const { backend, assertMainFrame } = options;
  let owner: WebContents | undefined;
  let generation = 0;
  let disposed = false;
  let opening = 0;
  const owned = new Map<string, FileContext>();
  async function release(context: FileContext) {
    if (backend.getEpoch() === context.backendEpoch)
      await backend
        .request({
          type: 'file-browser',
          epoch: context.backendEpoch,
          input: {
            type: 'disposeView',
            backendEpoch: context.backendEpoch,
            viewId: context.viewId,
            generation: context.generation,
            requestId: randomUUID(),
          },
        })
        .catch(() => {});
  }
  function clear() {
    generation++;
    const views = [...owned.values()];
    owned.clear();
    return Promise.allSettled(views.map(release));
  }
  const gone = () => {
    void clear();
  };
  const navigation = (
    _event: Electron.Event,
    _url: string,
    inPlace: boolean,
    mainFrame: boolean,
  ) => {
    if (mainFrame && !inPlace) gone();
  };
  function unbind() {
    owner?.off('destroyed', gone);
    owner?.off('render-process-gone', gone);
    owner?.off('did-start-navigation', navigation);
  }
  function bind(sender: WebContents) {
    if (owner === sender) return;
    gone();
    unbind();
    owner = sender;
    sender.on('destroyed', gone);
    sender.on('render-process-gone', gone);
    sender.on('did-start-navigation', navigation);
  }
  const unsubscribe = backend.onFileEvent((event) => {
    const context = owned.get(event.viewId);
    if (
      context &&
      context.backendEpoch === event.backendEpoch &&
      context.generation === event.generation &&
      owner &&
      !owner.isDestroyed()
    )
      owner.send(DESKTOP_IPC.filesEvent, event);
  });
  const unsubscribeInvalidation = backend.onFilesInvalidated(() => {
    if (owner && !owner.isDestroyed())
      for (const context of owned.values())
        owner.send(DESKTOP_IPC.filesEvent, {
          backendEpoch: context.backendEpoch,
          viewId: context.viewId,
          generation: context.generation,
          sequence: 0,
          changes: [{ type: 'view-invalidated', reason: 'backend-restarted' }],
        });
    owned.clear();
    generation++;
  });
  const handleRequest = async (
    event: IpcMainInvokeEvent,
    raw: unknown,
  ): Promise<FileReply<unknown>> => {
    try {
      assertMainFrame(event);
      const parsed = fileRequestSchema.safeParse(raw);
      if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 320 * 1024)
        return { ok: false, error: { code: 'invalid-input', retryable: false } };
      const input = parsed.data;
      bind(event.sender);
      const navigationGeneration = generation;
      if (input.type === 'openView') {
        if (owned.size + opening >= 8 || disposed)
          return { ok: false, error: { code: 'invalid-input', retryable: false } };
        opening++;
        try {
          await backend.start();
          assertMainFrame(event);
          if (generation !== navigationGeneration || disposed) throw new Error('view-closed');
          const epoch = backend.getEpoch();
          if (!epoch) throw Object.assign(new Error(), { code: 'backend-restarted' });
          const value = await backend.request<OpenFileView>({
            type: 'file-browser',
            input,
            epoch,
          });
          if (generation !== navigationGeneration || disposed || event.sender.isDestroyed()) {
            await release(value);
            throw Object.assign(new Error(), { code: 'view-closed' });
          }
          owned.set(value.viewId, {
            backendEpoch: value.backendEpoch,
            viewId: value.viewId,
            generation: value.generation,
            requestId: value.requestId,
          });
          return { ok: true, value };
        } finally {
          opening--;
        }
      }
      if (input.backendEpoch !== backend.getEpoch())
        return { ok: false, error: { code: 'backend-restarted', retryable: true } };
      const context = owned.get(input.viewId);
      if (!context) {
        if (input.type === 'disposeView') return { ok: true, value: null };
        return { ok: false, error: { code: 'view-closed', retryable: true } };
      }
      if (context.generation !== input.generation)
        return { ok: false, error: { code: 'stale-generation', retryable: false } };
      if (input.type === 'disposeView') owned.delete(input.viewId);
      const editor =
        input.type === 'openExternally' && input.application === 'vscode'
          ? await resolveVSCodeLauncher(app)
          : null;
      const value = await backend.request({
        type: 'file-browser',
        input,
        epoch: input.backendEpoch,
      });
      if (generation !== navigationGeneration || disposed)
        return { ok: false, error: { code: 'view-closed', retryable: true } };
      assertMainFrame(event);
      if (input.type === 'openExternally') {
        if (owner !== event.sender || owned.get(input.viewId) !== context)
          return { ok: false, error: { code: 'view-closed', retryable: true } };
        if (backend.getEpoch() !== context.backendEpoch)
          return { ok: false, error: { code: 'backend-restarted', retryable: true } };
        const target = fileExternalOpenTargetSchema.parse(value);
        await openExternalFile(target, input.application, { editor, shell });
        return { ok: true, value: null };
      }
      return { ok: true, value };
    } catch (error) {
      const parsed = fileErrorCodeSchema.safeParse(
        error && typeof error === 'object' && 'code' in error ? error.code : undefined,
      );
      const code = parsed.success ? parsed.data : 'io-failed';
      return {
        ok: false,
        error: {
          code,
          retryable: !['invalid-input', 'path-denied', 'stale-generation'].includes(code),
        },
      };
    }
  };
  ipcMain.handle(DESKTOP_IPC.filesRequest, async (event, raw: unknown) =>
    JSON.stringify(await handleRequest(event, raw)),
  );
  let externalOpenIcons: ReturnType<typeof loadExternalOpenIcons> | undefined;
  ipcMain.handle(DESKTOP_IPC.filesExternalOpenIcons, (event) => {
    assertMainFrame(event);
    return (externalOpenIcons ??= loadExternalOpenIcons(app));
  });
  return async () => {
    disposed = true;
    unbind();
    unsubscribe();
    unsubscribeInvalidation();
    ipcMain.removeHandler(DESKTOP_IPC.filesRequest);
    ipcMain.removeHandler(DESKTOP_IPC.filesExternalOpenIcons);
    await clear();
  };
}
