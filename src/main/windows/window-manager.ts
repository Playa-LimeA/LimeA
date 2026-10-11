import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';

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
}

export function createWindowManager(isQuitting: () => boolean): WindowManager {
  let mainWindow: BrowserWindow | undefined;
  let opening: Promise<void> | undefined;
  let disposed = false;
  let disposal: Promise<void> | undefined;
  const stateListeners = new Set<(state: WindowState) => void>();
  const getWindowState = (): WindowState => ({
    isMaximized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
  });
  const publishWindowState = (): void => {
    const state = getWindowState();
    for (const listener of stateListeners) listener(state);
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
      if (opening) await opening;
      if (disposed || isQuitting()) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        return;
      }

      const window = new BrowserWindow({
        title: 'LimeA',
        width: 1280,
        height: 820,
        minWidth: 840,
        minHeight: 560,
        show: false,
        frame: false,
        backgroundColor: '#141414',
        autoHideMenuBar: true,
        webPreferences: {
          preload: join(__dirname, '../preload/index.cjs'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      mainWindow = window;
      window.on('maximize', publishWindowState);
      window.on('unmaximize', publishWindowState);
      window.on('restore', publishWindowState);

      window.once('ready-to-show', () => {
        if (!disposed && !isQuitting() && !window.isDestroyed()) window.show();
      });
      window.on('close', (event) => {
        if (!disposed && (process.platform !== 'darwin' || isQuitting())) {
          // 先进入退出协调，窗口由组合根在资源清理序列末尾销毁。
          event.preventDefault();
          app.quit();
        }
      });
      window.once('closed', () => {
        if (mainWindow === window) mainWindow = undefined;
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event, url) => {
        // 允许当前页面重载；Vite 更新预加载脚本时会触发这条路径。
        if (url.split('#')[0] !== window.webContents.getURL().split('#')[0]) event.preventDefault();
      });

      const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
      opening = process.env['NODE_ENV'] === 'development' && rendererUrl
        ? window.loadURL(rendererUrl)
        : window.loadFile(join(__dirname, '../renderer/index.html'));

      try {
        await opening;
      } catch (error) {
        if (!window.isDestroyed()) window.destroy();
        throw error;
      } finally {
        opening = undefined;
      }
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      disposal = Promise.resolve().then(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
        mainWindow = undefined;
      });
      return disposal;
    },
  };
}
