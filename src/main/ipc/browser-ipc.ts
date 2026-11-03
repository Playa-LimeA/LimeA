import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { browserMountSchema, browserUiRequestSchema } from '../../shared/contracts/browser';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { createBrowserHost } from '../browser/browser-host';
import type { createBackendHost } from '../backend/backend-host';

export function registerBrowserIpc(options: {
  browser: ReturnType<typeof createBrowserHost>;
  backend: ReturnType<typeof createBackendHost>;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
}) {
  let owner: WebContents | undefined;
  const hide = () => options.browser.hide();
  // Only replacing the app document invalidates its display binding.
  const navigating = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) hide();
  };
  const unbind = () => {
    owner?.off('destroyed', hide);
    owner?.off('render-process-gone', hide);
    owner?.off('did-start-navigation', navigating);
  };
  const bind = (value: WebContents) => {
    if (owner === value) return;
    hide();
    unbind();
    owner = value;
    owner.on('destroyed', hide);
    owner.on('render-process-gone', hide);
    owner.on('did-start-navigation', navigating);
  };
  const reply = async (action: () => unknown) => {
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? String(error.code) : 'browser-operation-failed';
      return { ok: false, code };
    }
  };
  ipcMain.handle(DESKTOP_IPC.browserRequest, (event, input: unknown) =>
    reply(async () => {
      options.assertMainFrame(event);
      bind(event.sender);
      const parsed = browserUiRequestSchema.parse(input);
      await options.backend.start();
      return options.backend.request({ type: 'browser', input: parsed });
    }),
  );
  ipcMain.handle(DESKTOP_IPC.browserMount, (event, input: unknown) =>
    reply(() => {
      options.assertMainFrame(event);
      bind(event.sender);
      const parsed = browserMountSchema.parse(input);
      const zoom = event.sender.getZoomFactor();
      if (parsed.bounds)
        parsed.bounds = {
          x: Math.round(parsed.bounds.x * zoom),
          y: Math.round(parsed.bounds.y * zoom),
          width: Math.round(parsed.bounds.width * zoom),
          height: Math.round(parsed.bounds.height * zoom),
        };
      options.browser.mount(parsed);
    }),
  );
  return () => {
    hide();
    unbind();
    ipcMain.removeHandler(DESKTOP_IPC.browserRequest);
    ipcMain.removeHandler(DESKTOP_IPC.browserMount);
  };
}
