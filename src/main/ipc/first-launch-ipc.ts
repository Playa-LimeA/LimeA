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
  window: () => BrowserWindow | undefined;
  assertMainFrame: (event: IpcMainInvokeEvent) => void;
  ownRequest: (event: IpcMainInvokeEvent) => () => boolean;
}) {
  const { setup } = options;
  let picking = false;

  async function reply(operation: () => Promise<FirstLaunchState>): Promise<FirstLaunchSaveResult> {
    try {
      return { ok: true, value: await operation() };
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
      const isCurrent = options.ownRequest(event);
      const window = options.window();
      if (!window || picking || !setup.canChooseAvatar()) return { status: 'canceled' };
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
  ipcMain.handle(DESKTOP_IPC.completeFirstLaunch, (event, input: unknown) => {
    const isCurrent = options.ownRequest(event);
    return reply(() => setup.complete(input, isCurrent));
  });
  ipcMain.handle(DESKTOP_IPC.skipFirstLaunch, (event) => {
    const isCurrent = options.ownRequest(event);
    return reply(() => setup.skip(isCurrent));
  });

  return () => {
    ipcMain.removeHandler(DESKTOP_IPC.getFirstLaunchState);
    ipcMain.removeHandler(DESKTOP_IPC.chooseFirstLaunchAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.completeFirstLaunch);
    ipcMain.removeHandler(DESKTOP_IPC.skipFirstLaunch);
  };
}
