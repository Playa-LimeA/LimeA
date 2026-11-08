import { createBrowserHost } from '../browser/browser-host';
import { createAskSettingsStore } from '../settings/ask-settings-store';
import { createPluginResources } from '../plugins/plugin-resources';
import {
  pluginDialogFiltersSchema,
  type PluginDialogRequest,
  type PluginDialogResult,
  type PluginRecord,
} from '../../shared/contracts/plugin-management';
import { app, dialog, safeStorage } from 'electron';
import log from 'electron-log/main';
import { createWindowManager } from '../windows/window-manager';
import { registerDesktopIpc } from '../ipc/desktop-ipc';
import { registerLifecycle } from '../lifecycle/app-lifecycle';
import { handleStartupFailure } from './startup-failure';
import { createStartupState } from '../lifecycle/startup-state';
import { join } from 'node:path';
import { createBackendHost } from '../backend/backend-host';
import { createModelSettingsStore } from '../settings/model-settings-store';
import { createAppearanceSettingsStore } from '../settings/appearance-settings-store';
import { createUserProfileStore } from '../settings/user-profile-store';
import type { ChatEvent } from '../../shared/contracts/chat';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { getOffering } from '../../integrations/models/catalog';
import { resolveThemeColors } from '../../shared/contracts/appearance';

export function composeHost(disposeEarlyStartup: () => Promise<void>) {
  const startup = createStartupState();
  // 窗口图标：打包后由打包配置拷进应用资源目录，开发时读仓库里的同一张图。
  const windowIconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(app.getAppPath(), 'resources', 'icon.png');
  const windows = createWindowManager({
    isQuitting: () => startup.getSnapshot().phase === 'quitting',
    stateFilePath: join(app.getPath('userData'), 'settings', 'window-state.json'),
    onStateError: (error) => log.warn('窗口偏好读写失败', error),
    iconPath: windowIconPath,
    prepareSession: (session) => resources.register(session),
    readBackgroundColor: async () =>
      resolveThemeColors(await appearanceSettings.get()).shellCanvasColor,
  });
  let disposal: Promise<void> | undefined;
  let failure: Promise<void> | undefined;
  const modelSettings = createModelSettingsStore({
    filePath: join(app.getPath('userData'), 'settings', 'model-profile.json'),
    storage: safeStorage,
    resolveProviderId: (offeringId) => getOffering(offeringId)?.providerId,
  });
  const userProfile = createUserProfileStore({
    filePath: join(app.getPath('userData'), 'settings', 'user-profile.json'),
    avatarPath: join(app.getPath('userData'), 'settings', 'avatar.png'),
  });
  const askSettings = createAskSettingsStore({
    filePath: join(app.getPath('userData'), 'settings', 'ask.json'),
  });
  const browser = createBrowserHost({
    window: windows.getMainWindow,
    changed: (page) => backend.browserChanged(page),
    popup: async (input) => {
      await backend.request({ type: 'browser-popup', input });
    },
  });
  const backend = createBackendHost({
    browserHost: browser,
    readAskSettings: askSettings.get,
    onSpeechEvent: (value) => {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.speechEvent, value);
    },
    dataDirectory: join(app.getPath('userData'), 'storage'),
    onProgress: (value) => startup.setDatabase(value),
    onChatEvent: (event: ChatEvent) => {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.chatEvent, event);
    },
    // 插件选文件走宿主内置对话框：路径只回给插件，不经过渲染进程（与头像同款安全模式）。
    onPluginDialog: async (request: PluginDialogRequest): Promise<PluginDialogResult> => {
      const window = windows.getMainWindow();
      if (!window || window.isDestroyed()) return { status: 'canceled' };
      const filters = pluginDialogFiltersSchema.parse(request.filters ?? []);
      const title = typeof request.title === 'string' ? request.title.slice(0, 128) : undefined;
      const selected = await dialog.showOpenDialog(window, {
        ...(title ? { title } : {}),
        properties: ['openFile'],
        ...(filters.length ? { filters } : {}),
      });
      if (selected.canceled || !selected.filePaths[0]) return { status: 'canceled' };
      return { status: 'selected', path: selected.filePaths[0] };
    },
    // 定时任务派发前实时解析当前模型连接与用户档案（与 chatStartRun 同源）。
    resolveModelConnection: async (selection) => {
      const [connection, profile] = await Promise.all([
        modelSettings.getConnection(selection),
        userProfile.get(),
      ]);
      return { connection, userProfile: profile };
    },
    onFailure: (error) => {
      void fail(error);
    },
  });
  const resources = createPluginResources({
    windowUrl: () => windows.getMainWindow()?.webContents.getURL(),
    storageRoot: join(app.getPath('userData'), 'storage'),
    records: async () => {
      await backend.start();
      return backend.request({ type: 'get-plugin-resources' }) as Promise<PluginRecord[]>;
    },
  });
  const appearanceSettings = createAppearanceSettingsStore({
    filePath: join(app.getPath('userData'), 'settings', 'appearance.json'),
  });
  const disposeIpc = registerDesktopIpc(
    windows,
    startup,
    backend,
    modelSettings,
    userProfile,
    appearanceSettings,
    askSettings,
    browser,
  );

  const dispose = (): Promise<void> => {
    if (disposal) return disposal;
    disposal = Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      // 后续后台、存储和插件清理放在 IPC 撤销之前；每步等待完成，窗口最后销毁。
      for (const cleanup of [
        disposeEarlyStartup,
        backend.dispose,
        async () => browser.dispose(),
        modelSettings.dispose,
        userProfile.dispose,
        appearanceSettings.dispose,
        askSettings.dispose,
        disposeIpc,
        // 插件会话注销是同步清理，包一层让它与其余异步清理成员同型。
        async () => resources.dispose(),
        windows.dispose,
      ]) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, '桌面宿主清理失败');
    });
    startup.setPhase('quitting');
    return disposal;
  };

  const fail = (error: unknown): Promise<void> => {
    if (failure) return failure;
    if (startup.getSnapshot().phase === 'quitting') return Promise.resolve();
    startup.setPhase('failed');
    failure = (async () => {
      try {
        await dispose();
      } catch (cleanupError) {
        log.error('启动失败后的清理失败', cleanupError);
      }
      disposeLifecycle();
      handleStartupFailure(error);
    })();
    return failure;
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

  return { windows, startup, backend, dispose, fail };
}
