import { createComputerHost } from '../computer/host';
import { createBrowserHost } from '../browser/browser-host';
import { createGameCenterModelStore } from '../settings/game-center-models';
import { createBrowserWebviewHost } from '../browser/browser-webview-host';
import { BROWSER_GUEST_WEBVIEW_ARG } from '../../shared/protocol/browser-guest-ipc';
import { createAskSettingsStore } from '../settings/ask-settings-store';
import { createPluginResources } from '../plugins/plugin-resources';
import {
  pluginDialogFiltersSchema,
  type PluginDialogRequest,
  type PluginDialogResult,
  type PluginRecord,
} from '../../shared/contracts/plugin-management';
import { app, BrowserWindow, dialog, powerMonitor, safeStorage, screen } from 'electron';
import log from 'electron-log/main';
import { createPluginWindows } from '../windows/plugin-windows';
import { createPluginWindowHost } from '../windows/plugin-window-host';
import { registerPluginWindowIpc } from '../ipc/plugin-window-ipc';
import { createWindowManager } from '../windows/window-manager';
import { createFirstLaunchWindow } from '../windows/first-launch-window';
import { createGameCenterWindow } from '../windows/game-center-window';
import { createScriptResources } from '../scripts/script-resources';
import {
  loadRendererWindow,
  readRendererBackgroundColor,
  rendererWindowOptions,
} from '../windows/renderer-window';
import { attachTextContextMenu } from '../windows/text-context-menu';
import { registerTeamDesktopReminderIpc } from '../ipc/team-desktop-reminder-ipc';
import { registerDesktopIpc } from '../ipc/desktop-ipc';
import { registerLifecycle } from '../lifecycle/app-lifecycle';
import { createAppIcons } from '../lifecycle/app-icons';
import { handleStartupFailure } from './startup-failure';
import { createStartupState } from '../lifecycle/startup-state';
import { join } from 'node:path';
import { createBackendHost } from '../backend/backend-host';
import { createAppUpdateHost } from '../updates/app-update-host';
import { createAnnouncementCache } from '../announcements/announcement-cache';
import { createAnnouncementService } from '../announcements/announcement-service';
import type { AnnouncementSources } from '../announcements/announcement-sources';
import type { CharacterMarketPreferences } from '../../shared/contracts/character-market';
import { createModelSettingsStore } from '../settings/model-settings-store';
import { createModelSettingsCoordinator } from '../settings/model-settings-coordinator';
import { createAppearanceSettingsStore } from '../settings/appearance-settings-store';
import { createUserProfileStore } from '../settings/user-profile-store';
import { createFirstLaunchSetup } from '../settings/first-launch-setup';
import type { openFirstLaunchState } from '../settings/first-launch-state';
import type { ChatEvent } from '../../shared/contracts/chat';
import type { MemoryOverview } from '../../shared/contracts/memory';
import { memoryConnectionFingerprint } from '../../application/memory/memory-request';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { getOffering } from '../../integrations/models/catalog';
import { DEFAULT_APPEARANCE_SETTINGS, resolveThemeColors } from '../../shared/contracts/appearance';

declare const __LIMEA_ANNOUNCEMENT_SOURCES__: AnnouncementSources;

export async function composeHost(
  disposeEarlyStartup: () => Promise<void>,
  firstLaunchState: Awaited<ReturnType<typeof openFirstLaunchState>>,
) {
  const startup = createStartupState();
  const appearanceSettingsPath = join(app.getPath('userData'), 'settings', 'appearance.json');
  const appearanceSettings = createAppearanceSettingsStore({ filePath: appearanceSettingsPath });
  const initial = await appearanceSettings.get().catch(() => DEFAULT_APPEARANCE_SETTINGS);
  const icons = createAppIcons(initial.appIcon);
  const windowOptions = {
    isQuitting: () => startup.getSnapshot().phase === 'quitting',
    getIcon: icons.getImage,
    prepareSession: (session: Electron.Session) => {
      resources.register(session);
      scriptResources.register(session);
    },
    readBackgroundColor: async () =>
      resolveThemeColors(await appearanceSettings.get()).shellCanvasColor,
  };
  const browserWebview = createBrowserWebviewHost();
  const windows = createWindowManager({
    ...windowOptions,
    browserWebviewArgument: BROWSER_GUEST_WEBVIEW_ARG,
    stateFilePath: join(app.getPath('userData'), 'settings', 'window-state.json'),
    onStateError: (error) => log.warn('窗口偏好读写失败', error),
    onWindowCreated(window) {
      icons.track(window);
      browserWebview.bind(window);
      computer.attach(window);
      attachTextContextMenu(window);
      reminders.attach(window);
    },
  });
  const firstLaunchWindow = createFirstLaunchWindow({
    ...windowOptions,
    onWindowCreated: icons.track,
    onClose() {
      startup.setPhase('quitting');
      // 等原生 close 事件退出再调用 quit，避免嵌套关闭流程互相取消。
      setImmediate(() => app.quit());
    },
  });
  const gameCenterWindow = createGameCenterWindow({
    isQuitting: windowOptions.isQuitting,
    stateFilePath: join(app.getPath('userData'), 'settings', 'game-center-window-state.json'),
    onStateError: (error) => log.warn('游戏中心窗口偏好读写失败', error),
    async createWindow(placement) {
      const backgroundColor = await readRendererBackgroundColor(windowOptions.readBackgroundColor);
      const window = new BrowserWindow({
        ...rendererWindowOptions(backgroundColor, icons.getImage()),
        title: 'LimeA 游戏中心',
        ...placement.bounds,
        minWidth: placement.minWidth,
        minHeight: placement.minHeight,
      });
      icons.track(window);
      windowOptions.prepareSession(window.webContents.session);
      attachTextContextMenu(window);
      // 关窗即暂停进行中的对局，进行中的模型调用中止，重开后从剩余时间继续。
      window.once('closed', () => {
        void backend.request({ type: 'game-center-window-closed' }).catch(() => undefined);
      });
      return window;
    },
    loadWindow: (window) => loadRendererWindow(window, 'game-center'),
    readWorkAreas: () => ({
      displays: screen.getAllDisplays().map((display) => display.workArea),
      primary: screen.getPrimaryDisplay().workArea,
    }),
  });
  let handoff: Promise<void> | undefined;
  let deferredHandoffWindow: Electron.BrowserWindow | undefined;
  function openOrFocus(): Promise<void> {
    if (windowOptions.isQuitting()) return Promise.resolve();
    const setupWindow = firstLaunchWindow.getWindow();
    if (
      firstLaunchState.get().status === 'pending' ||
      (setupWindow && setupWindow === deferredHandoffWindow)
    )
      return firstLaunchWindow.openOrFocus();
    if (!setupWindow) return windows.openOrFocus();
    handoff ??= windows
      .openOrFocus({ waitUntilReadyToShow: true })
      .then(() => {
        if (!windowOptions.isQuitting() && windows.getWindowState().isVisible)
          firstLaunchWindow.dispose();
      })
      .finally(() => {
        handoff = undefined;
      });
    return handoff;
  }
  const reminders = registerTeamDesktopReminderIpc({
    getMainWindow: windows.getMainWindow,
    openOrFocus,
  });
  let disposal: Promise<void> | undefined;
  let failure: Promise<void> | undefined;
  const modelSettingsStore = createModelSettingsStore({
    filePath: join(app.getPath('userData'), 'settings', 'model-profile.json'),
    storage: safeStorage,
    resolveProviderId: (offeringId) => getOffering(offeringId)?.providerId,
  });
  const userProfile = createUserProfileStore({
    filePath: join(app.getPath('userData'), 'settings', 'user-profile.json'),
    avatarPath: join(app.getPath('userData'), 'settings', 'avatar.png'),
    coverPath: join(app.getPath('userData'), 'settings', 'cover.webp'),
  });
  const askSettings = createAskSettingsStore({
    filePath: join(app.getPath('userData'), 'settings', 'ask.json'),
  });
  const browser = createBrowserHost({
    window: windows.getMainWindow,
    webview: browserWebview,
    changed: (page) => backend.browserChanged(page),
    popup: async (input) => {
      await backend.request({ type: 'browser-popup', input });
    },
  });
  const computer = createComputerHost({
    appearance: initial,
    parent: windows.getMainWindow,
    connection: () => modelSettings.getConnection(),
    invalidate: (id, cancel) => backend.invalidateComputer(id, cancel),
    pending: () => backend.request({ type: 'computer-pending' }),
    resolve: (id, effective) => backend.request({ type: 'computer-resolve', id, effective }),
  });
  const backend = createBackendHost({
    computerHost: computer,
    browserHost: browser,
    readAskSettings: askSettings.get,
    appearanceSettingsPath,
    onSpeechEvent: (value) => {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.speechEvent, value);
    },
    onWindowInvalidation: (change) => pluginWindows.invalidate(change),
    onModelProvidersChanged: () => {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.modelProvidersChanged);
    },
    dataDirectory: join(app.getPath('userData'), 'storage'),
    onProgress: (value) => startup.setDatabase(value),
    onTeamDesktopReminder: reminders.receive,
    onChatEvent: (event: ChatEvent) => {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.chatEvent, event);
    },
    onGameCenterEvent: (value) => {
      const window = gameCenterWindow.getWindow();
      if (window && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.gameCenterEvent, value);
    },
    onTeamGroupChanged: (value) => {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.teamGroupChanged, value);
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
    resolveModelConnection: async (selection, teamCharacterId) => {
      const preferred =
        teamCharacterId && !selection
          ? await modelSettings.getTeamReplyModel(teamCharacterId)
          : null;
      const model = selection ?? preferred ?? (await modelSettings.getView());
      const effective =
        'profileId' in model
          ? model
          : model.activeProfileId && model.offeringId
            ? { profileId: model.activeProfileId, offeringId: model.offeringId }
            : undefined;
      const [connection, profile] = await Promise.all([
        modelSettings.getConnection(effective),
        userProfile.get(),
      ]);
      return { connection, userProfile: profile, ...(effective ? { selection: effective } : {}) };
    },
    onFailure: (error) => {
      pluginWindows.closeAll();
      void fail(error);
    },
  });
  const modelSettings = createModelSettingsCoordinator({
    store: modelSettingsStore,
    pluginProviders: {
      async listSnapshots() {
        await backend.start();
        return backend.request({ type: 'list-plugin-model-providers' });
      },
      async refresh(providerId) {
        await backend.start();
        return backend.request({ type: 'refresh-plugin-model-provider', providerId });
      },
      async resolveConnection(offeringId) {
        await backend.start();
        return backend.request({ type: 'resolve-plugin-model-connection', offeringId });
      },
    },
  });
  const scriptResources = createScriptResources({
    root: join(app.getPath('userData'), 'storage', 'scripts'),
    pageUrls: () => [
      windows.getMainWindow()?.webContents.getURL(),
      gameCenterWindow.getWindow()?.webContents.getURL(),
    ],
  });
  const resources = createPluginResources({
    windowUrl: () => windows.getMainWindow()?.webContents.getURL(),
    storageRoot: join(app.getPath('userData'), 'storage'),
    records: async () => {
      await backend.start();
      return backend.request({ type: 'get-plugin-resources' }) as Promise<PluginRecord[]>;
    },
  });
  async function readMarketSource() {
    await backend.start();
    const preferences = await backend.request<CharacterMarketPreferences>({
      type: 'get-character-market-preferences',
    });
    return preferences.source;
  }
  const appUpdates = createAppUpdateHost({
    getWindow: windows.getMainWindow,
    readSource: readMarketSource,
    quitForUpdate: (action) => lifecycle.quitForUpdate(action),
    publish(snapshot) {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.appUpdateStateChanged, snapshot);
    },
  });
  const announcements = createAnnouncementService({
    sources:
      typeof __LIMEA_ANNOUNCEMENT_SOURCES__ === 'undefined' ? {} : __LIMEA_ANNOUNCEMENT_SOURCES__,
    cache: createAnnouncementCache({
      filePath: join(app.getPath('userData'), 'settings', 'announcements.json'),
    }),
    readSource: readMarketSource,
    publish(snapshot) {
      const window = windows.getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.announcementStateChanged, snapshot);
    },
    log: (error) => log.warn('公告中心操作失败', error),
  });
  function startAnnouncementsIfReady(): void {
    if (
      startup.getSnapshot().phase === 'shell-ready' &&
      firstLaunchState.get().status !== 'pending'
    )
      void announcements.start().catch((error: unknown) => log.warn('公告中心启动失败', error));
  }
  const firstLaunch = createFirstLaunchSetup({
    state: firstLaunchState,
    profile: userProfile,
    appearance: {
      async patch(input) {
        const saved = await appearanceSettings.patch(input);
        computer.setAppearance(saved);
        return saved;
      },
    },
    startBackend: backend.start,
    getMemorySettings: async () =>
      (await backend.request<MemoryOverview>({ type: 'memory', input: { op: 'overview' } }))
        .settings,
    getMemoryFingerprint: (selection) =>
      modelSettings.getConnection(selection).then(memoryConnectionFingerprint, () => undefined),
    saveMemorySettings: (input) =>
      backend.request({ type: 'memory', input: { op: 'settings', input } }),
    saveMarketSource: (source) =>
      backend.request({ type: 'save-character-market-preferences', input: { source } }),
    savePermission: (mode) => backend.request({ type: 'save-default-permission', mode }),
  });
  const pluginWindows = createPluginWindows({
    root: join(app.getPath('userData'), 'settings', 'plugin-windows'),
    isQuitting: windowOptions.isQuitting,
    resolve: (target) => backend.request({ type: 'resolve-plugin-window', target }),
    areas: () => ({
      displays: screen.getAllDisplays().map((d) => d.workArea),
      primary: screen.getPrimaryDisplay().workArea,
    }),
    create: (binding, placement, origin, live) => {
      const host = createPluginWindowHost(binding, placement, origin, live, icons.getImage());
      icons.track(host.window);
      return host;
    },
    onError: (error) => log.warn('插件窗口操作失败', error),
  });
  screen.on('display-removed', pluginWindows.fit);
  screen.on('display-metrics-changed', pluginWindows.fit);
  const disposeWindowIpc = registerPluginWindowIpc(pluginWindows, windows.getMainWindow, backend);
  const disposeIpc = registerDesktopIpc(
    windows,
    startup,
    backend,
    modelSettings,
    userProfile,
    {
      ...appearanceSettings,
      async save(input: unknown) {
        const saved = await appearanceSettings.save(input);
        computer.setAppearance(saved);
        icons.apply(saved.appIcon);
        return saved;
      },
    },
    askSettings,
    browser,
    computer,
    {
      setup: firstLaunch,
      window: firstLaunchWindow,
      onDeferred: (window) => {
        deferredHandoffWindow = window;
      },
      onFinished: () => {
        deferredHandoffWindow = undefined;
        startAnnouncementsIfReady();
        void openOrFocus().catch(fail);
      },
    },
    appUpdates,
    announcements,
    gameCenterWindow,
    createGameCenterModelStore(
      join(app.getPath('userData'), 'settings', 'game-center-models.json'),
    ),
    readMarketSource,
  );

  const dispose = (): Promise<void> => {
    if (disposal) return disposal;
    disposal = Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      // 后续后台、存储和插件清理放在 IPC 撤销之前；每步等待完成，窗口最后销毁。
      for (const cleanup of [
        async () => {
          powerMonitor.removeListener('resume', announcements.resume);
          await announcements.dispose();
        },
        appUpdates.dispose,
        async () => reminders.dispose(),
        disposeEarlyStartup,
        async () => icons.dispose(),
        firstLaunch.dispose,
        async () => {
          screen.removeListener('display-removed', pluginWindows.fit);
          screen.removeListener('display-metrics-changed', pluginWindows.fit);
          await pluginWindows.dispose();
        },
        disposeWindowIpc,
        computer.dispose,
        backend.dispose,
        async () => browser.dispose(),
        modelSettings.dispose,
        userProfile.dispose,
        appearanceSettings.dispose,
        askSettings.dispose,
        disposeIpc,
        // 插件会话注销是同步清理，包一层让它与其余异步清理成员同型。
        async () => resources.dispose(),
        async () => scriptResources.dispose(),
        async () => firstLaunchWindow.dispose(),
        gameCenterWindow.dispose,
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
      lifecycle.unregister();
      handleStartupFailure(error);
    })();
    return failure;
  };

  const lifecycle = registerLifecycle({
    app,
    windows: { openOrFocus },
    startup,
    disposeHost: dispose,
    onActivationFailure: fail,
    onShutdownFailure(error) {
      log.error('退出清理失败', error);
      lifecycle.unregister();
      // 所有清理步骤已经尝试；失败不能伪装成一次成功退出。
      void appUpdates.recordShutdownFailure().finally(() => app.exit(1));
    },
  });

  const { activate } = lifecycle;
  icons.start(activate);

  powerMonitor.on('resume', announcements.resume);
  return { openOrFocus, startup, backend, activate, dispose, fail, startAnnouncementsIfReady };
}
