import type { BrowserWindow } from 'electron';
import type { WindowState } from '../../shared/contracts/app.ts';
import { resolveWindowPlacement } from './window-placement.ts';
import type { WindowBounds, WindowPlacement } from './window-placement.ts';
import { createWindowStateStore } from './window-state-store.ts';

export interface GameCenterWindow {
  getWindow(): BrowserWindow | undefined;
  getWindowState(): WindowState;
  onWindowStateChanged(listener: (state: WindowState) => void): () => void;
  openOrFocus(): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * 游戏中心是独立的系统窗口：单实例，关闭即销毁，不影响主窗口和应用退出。
 * Electron 运行时能力由调用方注入，便于在普通 Node 测试进程中覆盖并发与失败路径。
 */
export function createGameCenterWindow(options: {
  isQuitting: () => boolean;
  stateFilePath: string;
  onStateError: (error: unknown) => void;
  /** 按位置创建尚未加载页面的窗口；调用方负责窗口外观、预加载与会话准备。 */
  createWindow: (placement: WindowPlacement) => Promise<BrowserWindow>;
  loadWindow: (window: BrowserWindow) => Promise<void>;
  readWorkAreas: () => { displays: WindowBounds[]; primary: WindowBounds };
}): GameCenterWindow {
  const stateStore = createWindowStateStore(options.stateFilePath, options.onStateError);
  const stateListeners = new Set<(state: WindowState) => void>();
  let current: BrowserWindow | undefined;
  let opening: Promise<void> | undefined;
  let ready = false;
  let lastMaximized = false;
  let disposed = false;
  let disposal: Promise<void> | undefined;

  const isClosing = () => disposed || options.isQuitting();
  const getWindowState = (): WindowState => {
    if (!current || current.isDestroyed()) return { isMaximized: false, isVisible: false };
    return {
      isMaximized: current.isMaximized(),
      isVisible: current.isVisible() && !current.isMinimized(),
    };
  };
  const publish = (): void => {
    const state = getWindowState();
    for (const listener of stateListeners) listener(state);
  };
  const remember = (window: BrowserWindow): void => {
    if (!ready || window.isDestroyed()) return;
    if (!window.isMinimized()) lastMaximized = window.isMaximized();
    const areas = options.readWorkAreas();
    const placement = resolveWindowPlacement(
      { version: 1, bounds: window.getNormalBounds(), isMaximized: lastMaximized },
      areas.displays,
      areas.primary,
    );
    stateStore.save({ version: 1, bounds: placement.bounds, isMaximized: lastMaximized });
  };
  const focus = (window: BrowserWindow): void => {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };

  async function open(): Promise<void> {
    const saved = await stateStore.read();
    if (isClosing()) return;
    const areas = options.readWorkAreas();
    const placement = resolveWindowPlacement(saved, areas.displays, areas.primary);
    const window = await options.createWindow(placement);
    if (isClosing()) {
      window.destroy();
      return;
    }
    current = window;
    ready = false;
    lastMaximized = placement.isMaximized;
    const rememberCurrent = () => remember(window);
    const changed = () => {
      rememberCurrent();
      publish();
    };
    window.on('move', rememberCurrent);
    window.on('resize', rememberCurrent);
    window.on('show', changed);
    window.on('hide', changed);
    window.on('minimize', changed);
    window.on('restore', changed);
    window.on('maximize', changed);
    window.on('unmaximize', changed);
    window.once('ready-to-show', () => {
      if (isClosing() || window.isDestroyed()) return;
      if (lastMaximized) window.maximize();
      window.show();
      window.focus();
      ready = true;
      rememberCurrent();
    });
    window.on('close', () => {
      // 不阻止关闭：游戏中心不常驻，状态以持久记录为准。
      rememberCurrent();
      void stateStore.flush();
    });
    window.once('closed', () => {
      if (current === window) {
        current = undefined;
        ready = false;
      }
      publish();
    });
    // 渲染进程崩溃后不留空白窗口，用户再次点击入口时重建。
    window.webContents.once('render-process-gone', () => {
      if (!window.isDestroyed()) window.destroy();
    });
    try {
      await options.loadWindow(window);
    } catch (error) {
      if (current === window) current = undefined;
      if (!window.isDestroyed()) window.destroy();
      if (isClosing()) return;
      throw error;
    }
  }

  return {
    getWindow: () => (current && !current.isDestroyed() ? current : undefined),
    getWindowState,
    onWindowStateChanged(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    async openOrFocus() {
      if (isClosing()) return;
      if (opening) {
        await opening;
        if (isClosing()) return;
      }
      if (current && !current.isDestroyed()) {
        // 加载中的窗口会在可显示时自行显示和聚焦。
        if (ready) focus(current);
        return;
      }
      opening = open();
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
        if (current && !current.isDestroyed()) remember(current);
        try {
          await stateStore.dispose();
        } finally {
          if (current && !current.isDestroyed()) current.destroy();
          current = undefined;
          stateListeners.clear();
        }
      });
      return disposal;
    },
  };
}
