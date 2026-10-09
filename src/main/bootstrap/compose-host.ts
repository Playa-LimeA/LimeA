import { app } from 'electron';
import log from 'electron-log/main';
import { createWindowManager } from '../windows/window-manager';
import { registerDesktopIpc } from '../ipc/desktop-ipc';
import { registerLifecycle } from '../lifecycle/app-lifecycle';
import { handleStartupFailure } from './startup-failure';
import { createStartupState } from '../lifecycle/startup-state';

export function composeHost(disposeEarlyStartup: () => Promise<void>) {
  const startup = createStartupState();
  const windows = createWindowManager(() => startup.getSnapshot().phase === 'quitting');
  const disposeIpc = registerDesktopIpc(windows, startup);
  let disposal: Promise<void> | undefined;

  const dispose = (): Promise<void> => {
    if (disposal) return disposal;
    disposal = Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      // 后续后台、存储和插件清理放在 IPC 撤销之前；每步等待完成，窗口最后销毁。
      for (const cleanup of [disposeEarlyStartup, disposeIpc, windows.dispose]) {
        try { await cleanup(); }
        catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, '桌面宿主清理失败');
    });
    startup.setPhase('quitting');
    return disposal;
  };

  const fail = async (error: unknown): Promise<void> => {
    if (startup.getSnapshot().phase === 'quitting') return;
    startup.setPhase('failed');
    try { await dispose(); }
    catch (cleanupError) { log.error('启动失败后的清理失败', cleanupError); }
    disposeLifecycle();
    handleStartupFailure(error);
  };

  const disposeLifecycle = registerLifecycle({
    app,
    windows,
    startup,
    disposeHost: dispose,
    onActivationFailure: fail,
    onShutdownFailure(error) {
      log.error('退出清理失败', error);
      disposeLifecycle();
      // 所有清理步骤已经尝试；失败不能伪装成一次成功退出。
      app.exit(1);
    },
  });

  return { windows, startup, dispose, fail };
}
