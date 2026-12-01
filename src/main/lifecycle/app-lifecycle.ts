import type { App, Event } from 'electron';
import type { WindowManager } from '../windows/window-manager';
import type { StartupStateStore } from './startup-state';

interface LifecycleOptions {
  app: Pick<App, 'on' | 'removeListener' | 'quit'>;
  windows: Pick<WindowManager, 'openOrFocus'>;
  startup: StartupStateStore;
  disposeHost: () => Promise<void>;
  onActivationFailure: (error: unknown) => Promise<void>;
  onShutdownFailure: (error: unknown) => void;
}

export function registerLifecycle(options: LifecycleOptions) {
  const { app, windows, startup, disposeHost, onActivationFailure, onShutdownFailure } = options;
  let finalQuitAllowed = false;
  let cleanup: Promise<void> | undefined;
  let finalAction: (() => Promise<void>) | undefined;

  const activate = (): void => {
    if (startup.getSnapshot().phase === 'quitting') return;
    void windows.openOrFocus().catch(onActivationFailure).catch(onShutdownFailure);
  };
  const onWindowAllClosed = (): void => {
    // 订阅该事件可阻止 Electron 在最后一个窗口销毁后自动退出。
  };
  const onBeforeQuit = (event: Event): void => {
    if (finalQuitAllowed) return;
    event.preventDefault();
    if (cleanup) return;

    // 先保存共享 Promise，再调用清理；重入或连续退出请求不会重复执行。
    cleanup = Promise.resolve().then(disposeHost);
    startup.setPhase('quitting');
    void cleanup
      .then(async () => {
        if (finalAction) await finalAction();
        finalQuitAllowed = true;
        app.quit();
      })
      .catch(onShutdownFailure);
  };

  app.on('activate', activate);
  app.on('window-all-closed', onWindowAllClosed);
  app.on('before-quit', onBeforeQuit);

  const unregister = (): void => {
    app.removeListener('activate', activate);
    app.removeListener('window-all-closed', onWindowAllClosed);
    app.removeListener('before-quit', onBeforeQuit);
    app.removeListener('will-quit', unregister);
  };
  // before-quit 的守卫一直保留到最终退出，不能混入宿主的异步清理步骤。
  app.on('will-quit', unregister);
  return {
    activate,
    unregister,
    quitForUpdate(afterCleanup: () => Promise<void>): boolean {
      if (cleanup || finalAction || startup.getSnapshot().phase !== 'shell-ready') return false;
      finalAction = afterCleanup;
      app.quit();
      return true;
    },
  };
}
