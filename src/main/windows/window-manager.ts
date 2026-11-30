import { join } from 'node:path';
import { BrowserWindow, nativeImage, screen, shell } from 'electron';
import { resolveWindowPlacement } from './window-placement.ts';
import type { SavedWindowState } from './window-placement.ts';
import { createWindowStateStore } from './window-state-store.ts';
import { DEFAULT_SHELL_CANVAS_COLOR } from '../../shared/contracts/appearance.ts';

export interface WindowManager {
  getMainWindow(): BrowserWindow | undefined;
  getWindowState(): WindowState;
  minimize(): void;
  toggleMaximize(): WindowState;
  close(): void;
  onWindowStateChanged(listener: (state: WindowState) => void): () => void;
  openOrFocus(): Promise<void>;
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
  iconPath?: string;
  onWindowCreated?: (window: BrowserWindow) => void;
  prepareSession?: (session: Electron.Session) => void;
  readBackgroundColor?: () => Promise<string>;
}): WindowManager {
  const { isQuitting, iconPath } = options;
  const stateStore = createWindowStateStore(options.stateFilePath, options.onStateError);
  let mainWindow: BrowserWindow | undefined;
  let opening: Promise<void> | undefined;
  let disposed = false;
  let disposal: Promise<void> | undefined;
  let geometryReady = false;
  let lastMaximized = false;
  let hiddenByClose = false;
  const stateListeners = new Set<(state: WindowState) => void>();
  const getWindowState = (): WindowState => ({
    isMaximized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
    isVisible: Boolean(
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized(),
    ),
  });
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
      options.readBackgroundColor?.().catch(() => DEFAULT_SHELL_CANVAS_COLOR) ??
        Promise.resolve(DEFAULT_SHELL_CANVAS_COLOR),
    ]);
    if (disposed || isQuitting()) return;
    const placement = resolvePlacement(saved);
    // 图标资源缺失或解不出图像时不传，回退到 Electron 默认图标。
    const icon = iconPath ? nativeImage.createFromPath(iconPath) : undefined;
    const window = new BrowserWindow({
      title: 'LimeA',
      ...(icon && !icon.isEmpty() ? { icon } : {}),
      ...placement.bounds,
      minWidth: placement.minWidth,
      minHeight: placement.minHeight,
      show: false,
      frame: false,
      backgroundColor,
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    options.prepareSession?.(window.webContents.session);
    mainWindow = window;
    options.onWindowCreated?.(window);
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
      if (disposed || isQuitting() || window.isDestroyed() || hiddenByClose) return;
      showWindow(window);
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
      if (mainWindow === window) {
        mainWindow = undefined;
        geometryReady = false;
      }
      void stateStore.flush();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password)
          void shell.openExternal(target.href).catch(() => {});
      } catch {
        /* 非网页地址不交给系统。 */
      }
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event, url) => {
      // 允许当前页面重载；Vite 更新预加载脚本时会触发这条路径。
      if (url.split('#')[0] !== window.webContents.getURL().split('#')[0]) event.preventDefault();
    });

    const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
    try {
      if (process.env['NODE_ENV'] === 'development' && rendererUrl)
        await window.loadURL(rendererUrl);
      else await window.loadFile(join(__dirname, '../renderer/index.html'));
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
    async openOrFocus() {
      if (disposed || isQuitting()) return;
      hiddenByClose = false;
      if (opening) {
        await opening;
        // 等待窗口加载期间，用户可能又关了窗。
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
