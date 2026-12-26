import { BrowserWindow, screen, type Session } from 'electron';
import type { WindowState } from '../../shared/contracts/app.ts';
import {
  loadRendererWindow,
  readRendererBackgroundColor,
  readRendererWindowState,
  rendererWindowOptions,
} from './renderer-window.ts';

export function createFirstLaunchWindow(options: {
  getIcon?: () => Electron.NativeImage;
  onWindowCreated?: (window: BrowserWindow) => void;
  isQuitting: () => boolean;
  onClose: () => void;
  prepareSession?: (session: Session) => void;
  readBackgroundColor?: () => Promise<string>;
}) {
  let current: BrowserWindow | undefined;
  let opening: Promise<void> | undefined;
  let disposed = false;
  let ready = false;
  const stateListeners = new Set<(state: WindowState) => void>();
  const getWindowState = () => readRendererWindowState(current);
  const isClosing = () => disposed || options.isQuitting();

  async function open(): Promise<void> {
    const backgroundColor = await readRendererBackgroundColor(options.readBackgroundColor);
    if (isClosing()) return;
    const display = screen.getPrimaryDisplay().workAreaSize;
    const window = new BrowserWindow({
      ...rendererWindowOptions(backgroundColor, options.getIcon?.()),
      width: Math.min(960, display.width),
      height: Math.min(640, display.height),
      center: true,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
    });
    current = window;
    ready = false;
    const publish = () => {
      const state = getWindowState();
      for (const listener of stateListeners) listener(state);
    };
    window.on('show', publish);
    window.on('hide', publish);
    window.on('minimize', publish);
    window.on('restore', publish);
    window.once('ready-to-show', () => {
      if (isClosing() || window.isDestroyed()) return;
      ready = true;
      window.show();
    });
    window.on('close', (event) => {
      event.preventDefault();
      if (!isClosing()) options.onClose();
    });
    window.once('closed', () => {
      if (current === window) current = undefined;
    });
    try {
      options.onWindowCreated?.(window);
      options.prepareSession?.(window.webContents.session);
      await loadRendererWindow(window, 'first-launch');
    } catch (error) {
      if (isClosing()) return;
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  }

  return {
    getWindow: () => current,
    getWindowState,
    onWindowStateChanged(listener: (state: WindowState) => void) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    async openOrFocus(): Promise<void> {
      if (isClosing()) return;
      if (opening) await opening;
      if (isClosing()) return;
      if (current && !current.isDestroyed()) {
        if (ready) {
          if (current.isMinimized()) current.restore();
          current.show();
          current.focus();
        }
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
      disposed = true;
      stateListeners.clear();
      if (current && !current.isDestroyed()) current.destroy();
    },
  };
}
