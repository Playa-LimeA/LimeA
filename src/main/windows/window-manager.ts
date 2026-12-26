import { BrowserWindow, screen } from 'electron';
import { resolveWindowPlacement } from './window-placement.ts';
import type { SavedWindowState } from './window-placement.ts';
import { createWindowStateStore } from './window-state-store.ts';
import {
  loadRendererWindow,
  readRendererBackgroundColor,
  readRendererWindowState,
  rendererWindowOptions,
} from './renderer-window.ts';

export interface WindowManager {
  getMainWindow(): BrowserWindow | undefined;
  getWindowState(): WindowState;
  minimize(): void;
  toggleMaximize(): WindowState;
  close(): void;
  onWindowStateChanged(listener: (state: WindowState) => void): () => void;
  openOrFocus(options?: { waitUntilReadyToShow?: boolean }): Promise<void>;
  dispose(): Promise<void>;
}

export interface WindowState {
  isMaximized: boolean;
  isVisible?: boolean;
}

export function createWindowManager(options: {
  isQuitting: () => boolean;
  stateFilePath: string;
  onStateError: (error: unknown) => void;
  getIcon?: () => Electron.NativeImage;
  onWindowCreated?: (window: BrowserWindow) => void;
  browserWebviewArgument?: string;
  prepareSession?: (session: Electron.Session) => void;
  readBackgroundColor?: () => Promise<string>;
}): WindowManager {
  const { isQuitting } = options;
  const stateStore = createWindowStateStore(options.stateFilePath, options.onStateError);
  let mainWindow: BrowserWindow | undefined;
  let opening: Promise<void> | undefined;
  let readyToShow: Promise<void> | undefined;
  let disposed = false;
  let disposal: Promise<void> | undefined;
  let geometryReady = false;
  let lastMaximized = false;
  let hiddenByClose = false;
  const stateListeners = new Set<(state: WindowState) => void>();
  const getWindowState = (): WindowState => readRendererWindowState(mainWindow);
  const publishWindowState = (): void => {
    const state = getWindowState();
    for (const listener of stateListeners) listener(state);
  };

  const resolvePlacement = (saved: SavedWindowState | undefined) =>
    resolveWindowPlacement(
      saved,
      screen.getAllDisplays().map((display) => display.workArea),
      screen.getPrimaryDisplay().workArea,
    );
  const rememberWindow = (): void => {
    if (!geometryReady || !mainWindow || mainWindow.isDestroyed()) return;
    // 最小化不改变上次的最大化状态；正常边界由 Electron 单独提供。
    if (!mainWindow.isMinimized()) lastMaximized = mainWindow.isMaximized();
    const placement = resolvePlacement({
      version: 1,
      bounds: mainWindow.getNormalBounds(),
      isMaximized: lastMaximized,
    });
    stateStore.save({ version: 1, bounds: placement.bounds, isMaximized: lastMaximized });
  };
  const showWindow = (window: BrowserWindow): void => {
    if (!geometryReady && lastMaximized) window.maximize();
    window.show();
    if (!geometryReady) {
      geometryReady = true;
      rememberWindow();
    }
  };
  const fitWindowToDisplays = (): void => {
    if (!geometryReady || !mainWindow || mainWindow.isDestroyed()) return;
    const bounds = mainWindow.getNormalBounds();
    const placement = resolvePlacement({ version: 1, bounds, isMaximized: lastMaximized });
    const minimum = mainWindow.getMinimumSize();
    if (minimum[0] !== placement.minWidth || minimum[1] !== placement.minHeight) {
      mainWindow.setMinimumSize(placement.minWidth, placement.minHeight);
    }
    // 最大化交给系统适应当前屏幕；还原时再修正正常窗口边界。
    if (
      !mainWindow.isMaximized() &&
      !mainWindow.isMinimized() &&
      (bounds.x !== placement.bounds.x ||
        bounds.y !== placement.bounds.y ||
        bounds.width !== placement.bounds.width ||
        bounds.height !== placement.bounds.height)
    ) {
      mainWindow.setBounds(placement.bounds);
    }
    rememberWindow();
  };
  const onDisplayMetricsChanged = (_event: unknown, _display: unknown, metrics: string[]): void => {
    if (
      metrics.some((metric) => ['bounds', 'workArea', 'scaleFactor', 'rotation'].includes(metric))
    )
      fitWindowToDisplays();
  };
  screen.on('display-removed', fitWindowToDisplays);
  screen.on('display-metrics-changed', onDisplayMetricsChanged);

  const openNewWindow = async (): Promise<void> => {
    const [saved, backgroundColor] = await Promise.all([
      stateStore.read(),
      readRendererBackgroundColor(options.readBackgroundColor),
    ]);
    if (disposed || isQuitting()) return;
    const placement = resolvePlacement(saved);
    const renderer = rendererWindowOptions(backgroundColor, options.getIcon?.());
    const window = new BrowserWindow({
      ...renderer,
      ...(options.browserWebviewArgument
        ? {
            webPreferences: {
              ...renderer.webPreferences,
              webviewTag: true,
              additionalArguments: [options.browserWebviewArgument],
            },
          }
        : {}),
      ...placement.bounds,
      minWidth: placement.minWidth,
      minHeight: placement.minHeight,
    });
    mainWindow = window;
    const ready = Promise.withResolvers<void>();
    readyToShow = ready.promise;
    void ready.promise.catch(() => {});
    geometryReady = false;
    lastMaximized = placement.isMaximized;
    window.on('move', rememberWindow);
    window.on('resize', rememberWindow);
    window.on('minimize', rememberWindow);
    window.on('minimize', publishWindowState);
    window.on('hide', publishWindowState);
    window.on('show', publishWindowState);
    window.on('maximize', () => {
      lastMaximized = true;
      rememberWindow();
      publishWindowState();
    });
    window.on('unmaximize', () => {
      lastMaximized = false;
      fitWindowToDisplays();
      publishWindowState();
    });
    window.on('restore', () => {
      fitWindowToDisplays();
      publishWindowState();
    });

    window.once('ready-to-show', () => {
      if (!disposed && !isQuitting() && !window.isDestroyed() && !hiddenByClose) showWindow(window);
      ready.resolve();
    });
    window.webContents.once('render-process-gone', () => {
      ready.reject(new Error('主窗口渲染进程在显示前退出'));
    });
    window.on('close', (event) => {
      event.preventDefault();
      if (disposed || isQuitting()) return;
      // 保留浏览器视图的宿主，让定时任务仍可使用浏览器工具。
      hiddenByClose = true;
      rememberWindow();
      window.hide();
      void stateStore.flush();
    });
    window.once('closed', () => {
      if (disposed || isQuitting()) ready.resolve();
      else ready.reject(new Error('主窗口在显示前关闭'));
      if (mainWindow === window) {
        mainWindow = undefined;
        readyToShow = undefined;
        geometryReady = false;
      }
      void stateStore.flush();
    });
    try {
      options.prepareSession?.(window.webContents.session);
      options.onWindowCreated?.(window);
      await loadRendererWindow(window);
    } catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  };

  return {
    getMainWindow: () => mainWindow,
    getWindowState,
    minimize() {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    },
    toggleMaximize() {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
      }
      return getWindowState();
    },
    close() {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    },
    onWindowStateChanged(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    async openOrFocus({ waitUntilReadyToShow = false } = {}) {
      if (disposed || isQuitting()) return;
      hiddenByClose = false;
      if (opening) {
        await opening;
        // 等待窗口加载期间，用户可能又关了窗。
        if (disposed || isQuitting() || hiddenByClose) return;
      }
      if (waitUntilReadyToShow && mainWindow && !mainWindow.isDestroyed()) {
        await readyToShow;
        if (disposed || isQuitting() || hiddenByClose) return;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        showWindow(mainWindow);
        mainWindow.focus();
        return;
      }

      opening = openNewWindow();
      try {
        await opening;
        if (waitUntilReadyToShow) await readyToShow;
      } finally {
        opening = undefined;
      }
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      disposal = Promise.resolve().then(async () => {
        screen.off('display-removed', fitWindowToDisplays);
        screen.off('display-metrics-changed', onDisplayMetricsChanged);
        rememberWindow();
        try {
          await stateStore.dispose();
        } finally {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
          mainWindow = undefined;
          geometryReady = false;
          stateListeners.clear();
        }
      });
      return disposal;
    },
  };
}
