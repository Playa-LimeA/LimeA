import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type {
  ChooseFirstLaunchAvatarResult,
  FirstLaunchSaveResult,
  FirstLaunchState,
} from '../../shared/contracts/first-launch';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { chooseAvatarImage } from '../media/avatar-image';
import type { createFirstLaunchSetup } from '../settings/first-launch-setup';

export function registerFirstLaunchIpc(options: {
  setup: ReturnType<typeof createFirstLaunchSetup>;
  assertMainFrame: (event: IpcMainInvokeEvent) => BrowserWindow;
  assertSetupFrame: (event: IpcMainInvokeEvent) => BrowserWindow;
  ownRequest: (event: IpcMainInvokeEvent) => () => boolean;
  onDeferred: (window: BrowserWindow) => void;
  onFinished: (window: BrowserWindow) => void;
}) {
  const { setup } = options;
  let picking = false;

  async function reply(
    event: IpcMainInvokeEvent,
    operation: (isCurrent: () => boolean) => Promise<FirstLaunchState>,
    deferHandoff?: unknown,
  ): Promise<FirstLaunchSaveResult> {
    const window = options.assertMainFrame(event);
    if (deferHandoff !== undefined && typeof deferHandoff !== 'boolean')
      return { ok: false, code: 'first-launch-invalid-input' };
    const isCurrent = options.ownRequest(event);
    try {
      const wasPending = setup.get().status === 'pending';
      const value = await operation(isCurrent);
      if (wasPending && value.status === 'completed' && deferHandoff) options.onDeferred(window);
      // 终态重放只读回执。自动交接在完成回执发出后开始。
      else if (wasPending && (value.status === 'completed' || value.status === 'skipped'))
        setImmediate(() => options.onFinished(window));
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        code:
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'first-launch-save-failed',
      };
    }
  }

  ipcMain.handle(DESKTOP_IPC.getFirstLaunchState, (event) => {
    options.assertMainFrame(event);
    return setup.get();
  });
  ipcMain.handle(
    DESKTOP_IPC.chooseFirstLaunchAvatar,
    async (event): Promise<ChooseFirstLaunchAvatarResult> => {
      const window = options.assertMainFrame(event);
      const isCurrent = options.ownRequest(event);
      if (picking || !setup.canChooseAvatar()) return { status: 'canceled' };
      picking = true;
      try {
        const image = await chooseAvatarImage(window, () => isCurrent() && setup.canChooseAvatar());
        if (image.status !== 'selected') return image;
        const avatarToken = setup.stageAvatar(image.png, isCurrent);
        return avatarToken
          ? { status: 'selected', avatarUrl: image.avatarUrl, avatarToken }
          : { status: 'canceled' };
      } finally {
        picking = false;
      }
    },
  );
  ipcMain.handle(DESKTOP_IPC.completeFirstLaunch, (event, input: unknown, deferHandoff?: unknown) =>
    reply(event, (isCurrent) => setup.complete(input, isCurrent), deferHandoff),
  );
  ipcMain.handle(DESKTOP_IPC.skipFirstLaunch, (event) => reply(event, setup.skip));
  ipcMain.handle(DESKTOP_IPC.enterFirstLaunchWorkspace, (event) => {
    const window = options.assertSetupFrame(event);
    if (setup.get().status !== 'completed') throw new Error('first-launch-not-completed');
    if (!options.ownRequest(event)()) throw new Error('first-launch-request-expired');
    setImmediate(() => options.onFinished(window));
  });

  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.getFirstLaunchState);
    ipcMain.removeHandler(DESKTOP_IPC.chooseFirstLaunchAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.completeFirstLaunch);
    ipcMain.removeHandler(DESKTOP_IPC.skipFirstLaunch);
    ipcMain.removeHandler(DESKTOP_IPC.enterFirstLaunchWorkspace);
  };
}
