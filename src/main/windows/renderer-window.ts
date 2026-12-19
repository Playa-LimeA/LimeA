import { join } from 'node:path';
import {
  nativeImage,
  shell,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
} from 'electron';
import type { WindowState } from '../../shared/contracts/app.ts';
import { DEFAULT_SHELL_CANVAS_COLOR } from '../../shared/contracts/appearance.ts';
import { computerFrame } from '../../shared/games/limea-world/computer.ts';
import { createComputerOpener } from './world-computer.ts';

export async function readRendererBackgroundColor(read?: () => Promise<string>): Promise<string> {
  return read ? read().catch(() => DEFAULT_SHELL_CANVAS_COLOR) : DEFAULT_SHELL_CANVAS_COLOR;
}

export function rendererWindowOptions(
  backgroundColor: string,
  iconPath?: string,
): BrowserWindowConstructorOptions {
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : undefined;
  return {
    title: 'LimeA',
    ...(icon && !icon.isEmpty() ? { icon } : {}),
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
  };
}

export function readRendererWindowState(window: BrowserWindow | undefined): WindowState {
  if (!window || window.isDestroyed()) return { isMaximized: false, isVisible: false };
  return {
    isMaximized: window.isMaximized(),
    isVisible: window.isVisible() && !window.isMinimized(),
  };
}

export function loadRendererWindow(
  window: BrowserWindow,
  surface?: 'first-launch' | 'game-center',
): Promise<void> {
  const contents = window.webContents;
  const openComputer = surface === 'game-center' ? createComputerOpener(window) : undefined;
  contents.setWindowOpenHandler((details) => {
    if (openComputer && details.frameName === computerFrame) return openComputer(details);
    const { url } = details;
    try {
      const target = new URL(url);
      if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password)
        void shell.openExternal(target.href).catch(() => {});
    } catch {
      /* 非网页地址不交给系统。 */
    }
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    // 允许当前入口重载，并保留其窗口标识。
    if (url.split('#')[0] !== contents.getURL().split('#')[0]) event.preventDefault();
  });

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  if (process.env['NODE_ENV'] === 'development' && rendererUrl) {
    if (!surface) return window.loadURL(rendererUrl);
    const url = new URL(rendererUrl);
    url.searchParams.set('surface', surface);
    return window.loadURL(url.href);
  }
  return window.loadFile(
    join(__dirname, '../renderer/index.html'),
    surface ? { query: { surface } } : undefined,
  );
}
