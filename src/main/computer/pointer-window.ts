import { BrowserWindow, screen } from 'electron';
import type { AppearanceTheme } from '../../shared/contracts/appearance.ts';
import { pointerHtml } from './pointer-art.ts';
import {
  pointerLayout,
  pointerSize,
  type PointerFeedback,
  type PointerGesture,
  type PointerMark,
} from './pointer.ts';
import type { Probe } from './visual.ts';

// One small, non-activating surface per uninterrupted period of control.
// Neither the window nor its HTML receives any model text, window titles or pixels.
function createSurface(signal: AbortSignal, canShow: () => boolean) {
  const win = new BrowserWindow({
    ...pointerSize,
    show: false,
    frame: false,
    focusable: false,
    resizable: false,
    transparent: true,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      partition: 'limea-computer-pointer',
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      javascript: false,
      backgroundThrottling: false,
    },
  });
  let revision = 0;
  let style: string | undefined;
  function dispose() {
    revision++;
    if (!win.isDestroyed()) win.destroy();
  }
  win.once('closed', () => signal.removeEventListener('abort', dispose));
  signal.addEventListener('abort', dispose, { once: true });
  try {
    signal.throwIfAborted();
    win.setIgnoreMouseEvents(true);
    win.setContentProtection(true);
    if (!win.isContentProtected()) throw Error('指针无法从桌面截图中排除');
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('render-process-gone', dispose);
    const ready = win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(pointerHtml));
    return {
      win,
      signal,
      dispose,
      async paint(
        position: ReturnType<typeof pointerLayout>,
        theme: AppearanceTheme,
        gesture: PointerGesture,
      ) {
        const id = ++revision;
        const current = () => !signal.aborted && !win.isDestroyed() && id === revision;
        await ready;
        if (!current()) return;
        const { x, y, anchor, leftwards, below } = position;
        const next = await win.webContents.insertCSS(`body{
          --x:${anchor.x}px;--y:${anchor.y}px;
          --sx:${leftwards ? -1 : 1};--sy:${below ? 1 : -1};
          --left:${leftwards ? -91 : 25}px;--top:${below ? 26 : -49}px;
          --theme:${theme};--gesture:${gesture};--pulse:${id % 2 ? 'ping-a' : 'ping-b'};
        }`);
        if (!current()) {
          if (!win.isDestroyed()) await win.webContents.removeInsertedCSS(next);
          return;
        }
        // Loading the page or applying the theme can outlive the original foreground.
        if (!canShow()) return dispose();
        const previous = style;
        style = next;
        win.setPosition(x, y, false);
        if (!win.isVisible()) win.showInactive();
        if (previous) await win.webContents.removeInsertedCSS(previous);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function createPointerIndicator(
  theme: AppearanceTheme,
  probe: () => Pick<Probe, 'foregroundId' | 'atPoint'>,
) {
  let surface: ReturnType<typeof createSurface> | undefined;
  let position: ReturnType<typeof pointerLayout> | undefined;
  let bound: PointerMark | undefined;
  function clear() {
    surface = undefined;
    position = undefined;
    bound = undefined;
  }
  function dispose() {
    surface?.dispose();
    clear();
  }
  // Single-window automation can operate in the background. Do not leave
  // the mark over another application if focus or occlusion changes.
  function canShow() {
    if (bound?.windowId === undefined) return true;
    const { windowId, point } = bound;
    return (
      probe().foregroundId() === windowId && probe().atPoint(point.x, point.y)?.id === windowId
    );
  }
  const show: PointerFeedback = (mark, signal) => {
    if (signal.aborted) return;
    try {
      if (surface?.signal !== signal) dispose();
      bound = mark === 'ready' ? undefined : mark;
      if (!canShow()) return dispose();
      const point =
        mark === 'ready' ? screen.getCursorScreenPoint() : screen.screenToDipPoint(mark.point);
      const area = screen.getDisplayNearestPoint(point).bounds;
      if (!surface) {
        const created = createSurface(signal, canShow);
        created.win.once('closed', () => {
          if (surface === created) clear();
        });
        surface = created;
      }
      position = pointerLayout(point, area);
      void surface
        .paint(position, theme, mark === 'ready' ? 'move' : mark.gesture)
        .catch(surface.dispose);
    } catch {
      dispose();
    }
  };
  return {
    show,
    dispose,
    monitor() {
      try {
        if (!canShow()) dispose();
      } catch {
        dispose();
      }
    },
    setTheme(value: AppearanceTheme) {
      if (theme === value) return;
      theme = value;
      if (surface && !surface.signal.aborted && position)
        void surface.paint(position, theme, 'move').catch(surface.dispose);
    },
  };
}
