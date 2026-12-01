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
  ownRequest: (event: IpcMainInvokeEvent) => () => boolean;
  onFinished: (window: BrowserWindow) => void;
}) {
  const { setup } = options;
  let picking = false;

  async function reply(
    event: IpcMainInvokeEvent,
    operation: (isCurrent: () => boolean) => Promise<FirstLaunchState>,
  ): Promise<FirstLaunchSaveResult> {
    const window = options.assertMainFrame(event);
    const isCurrent = options.ownRequest(event);
    try {
      const value = await operation(isCurrent);
      // 先结算请求，窗口交接独立于已经保存的配置结果。
      if (value.status === 'completed' || value.status === 'skipped')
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
  ipcMain.handle(DESKTOP_IPC.completeFirstLaunch, (event, input: unknown) =>
    reply(event, (isCurrent) => setup.complete(input, isCurrent)),
  );
  ipcMain.handle(DESKTOP_IPC.skipFirstLaunch, (event) => reply(event, setup.skip));

  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.getFirstLaunchState);
    ipcMain.removeHandler(DESKTOP_IPC.chooseFirstLaunchAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.completeFirstLaunch);
    ipcMain.removeHandler(DESKTOP_IPC.skipFirstLaunch);
  };
}
