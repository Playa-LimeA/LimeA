import { BrowserWindow, screen } from 'electron';
import { glowHtml } from './glow-art.ts';
import {
  glowAccent,
  glowShape,
  glowSlice,
  glowWindowBounds,
  type FrameProbe,
  type ControlAppearance,
  type GlowTarget,
  type GlowEdges,
  type GlowFeedback,
} from './glow.ts';
import type { DesktopBounds } from './windows.ts';

type Plan = { bounds: DesktopBounds; edges: GlowEdges };

function plans(target: GlowTarget, probe: () => FrameProbe): Plan[] {
  const displays = screen.getAllDisplays();
  if (target === 'desktop')
    return displays.map(({ bounds }) => ({
      bounds,
      edges: { top: true, right: true, bottom: true, left: true },
    }));
  const frame = glowWindowBounds(target, probe());
  if (!frame) return [];
  const result: Plan[] = [];
  for (const { bounds } of displays) {
    const part = glowSlice(screen.dipToScreenRect(null, bounds), frame);
    if (!part) continue;
    const rect = screen.screenToDipRect(null, part.rect);
    if (rect.width > 0 && rect.height > 0) result.push({ bounds: rect, edges: part.edges });
  }
  return result;
}

function createFrame({ bounds, edges }: Plan, current: () => boolean) {
  const { depth, bands } = glowShape(bounds, edges);
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    show: false,
    focusable: false,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      partition: 'limea-computer-glow',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });
  function dispose() {
    if (!win.isDestroyed()) win.destroy();
  }
  try {
    win.setIgnoreMouseEvents(true);
    win.setContentProtection(true);
    if (!win.isContentProtected()) throw Error('光晕无法从桌面截图中排除');
    // On Windows constructor bounds are clamped to the work area. Restore
    // the full display (including the taskbar) before clipping the four bands.
    win.setBounds(bounds, false);
    win.setShape(bands);
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('render-process-gone', dispose);
    let revision = 0,
      style: string | undefined;
    const ready = win.loadURL(
      'data:text/html;charset=utf-8,' + encodeURIComponent(glowHtml(edges, depth)),
    );
    async function paint(color: string) {
      const number = ++revision;
      await ready;
      if (win.isDestroyed() || number !== revision) return;
      const next = await win.webContents.insertCSS(`body{--accent:${color}}`);
      if (win.isDestroyed()) return;
      if (number !== revision) {
        await win.webContents.removeInsertedCSS(next);
        return;
      }
      if (!current()) return dispose();
      const previous = style;
      style = next;
      if (!win.isVisible()) win.showInactive();
      if (previous) await win.webContents.removeInsertedCSS(previous);
    }
    return {
      dispose,
      paint(color: string) {
        void paint(color).catch(dispose);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

// The controller owns the lifetime. Painting and foreground checks are best
// effort and never feed into input dispatch or the independent stop controls.
export function createControlGlow(appearance: ControlAppearance, probe: () => FrameProbe) {
  let color = glowAccent(appearance);
  let active: { signal: AbortSignal; target: GlowTarget } | undefined;
  let layout: string | undefined;
  const frames: ReturnType<typeof createFrame>[] = [];
  function clear() {
    for (const frame of frames.splice(0)) frame.dispose();
    layout = undefined;
  }
  function dispose() {
    active?.signal.removeEventListener('abort', dispose);
    active = undefined;
    clear();
  }
  function monitor() {
    if (!active) return;
    const { target, signal } = active;
    if (target === 'desktop' && layout) return;
    try {
      const next = plans(target, probe);
      const key = JSON.stringify(next);
      if (layout === key) return;
      clear();
      layout = key;
      const current = () => {
        if (signal.aborted || active?.signal !== signal || layout !== key) return false;
        if (JSON.stringify(plans(target, probe)) === key) return true;
        // A focus change during load can be shorter than one monitor tick.
        // Invalidate the key even if the window is back by the next check.
        layout = undefined;
        return false;
      };
      for (const plan of next) {
        const frame = createFrame(plan, current);
        frames.push(frame);
        frame.paint(color);
      }
    } catch {
      dispose();
    }
  }
  const show: GlowFeedback = (signal, target) => {
    if (signal.aborted) return;
    if (!target) {
      if (active?.signal === signal) dispose();
      return;
    }
    dispose();
    active = { signal, target };
    signal.addEventListener('abort', dispose, { once: true });
    monitor();
  };
  return {
    show,
    dispose,
    monitor,
    setAppearance(value: ControlAppearance) {
      const next = glowAccent(value);
      if (next === color) return;
      color = next;
      for (const frame of frames) frame.paint(color);
    },
  };
}
