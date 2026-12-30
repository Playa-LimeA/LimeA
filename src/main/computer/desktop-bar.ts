import { BrowserWindow, screen } from 'electron';
import { createRequire } from 'node:module';
import { release } from 'node:os';
import type { AppearanceTheme } from '../../shared/contracts/appearance.ts';
import styles from '../../shared/computer-bar.css?raw';
import type { DesktopControls } from './desktop-controller.ts';

export function displayLayout() {
  const entries = screen
    .getAllDisplays()
    .map(({ id, bounds, scaleFactor, rotation }) => ({ id, bounds, scaleFactor, rotation }))
    .sort((a, b) => a.id - b.id);
  return { count: entries.length, key: JSON.stringify(entries) };
}
// The non-activating bar owns no preload, Node bridge, application data or arbitrary links.
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>LimeA Desktop Controls</title><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>
body{margin:0;background:transparent;overflow:hidden;user-select:none;font:13px "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif}
${styles}
</style><body>
<main class="computer-bar computer-desktop" aria-label="电脑控制">
  <span class="computer-mark" aria-hidden="true"><i></i></span>
  <div class="computer-copy" role="status">
    <strong>LimeA</strong><span class="computer-live">正在控制桌面</span><span class="computer-idle">已暂停</span>
  </div>
  <a target="_blank" href="https://limea.invalid/pause" data-action="pause"><i></i>暂停</a>
  <a target="_blank" href="https://limea.invalid/resume" data-action="resume"><i></i>继续</a>
  <a target="_blank" href="https://limea.invalid/stop" data-action="stop"><i></i>停止</a>
</main></body></html>`;

// CSS backdrop-filter can't sample other windows. Use the Windows compositor for
// desktop glass. Older builds and devices without effects keep the tinted surface.
function backdrop(bar: BrowserWindow, theme: AppearanceTheme) {
  if (process.platform !== 'win32' || Number(release().split('.')[2]) < 22621) return false;
  const glass = theme !== 'scrapbook';
  try {
    bar.setBackgroundMaterial(glass ? 'acrylic' : 'none');
    if (!glass) bar.setBackgroundColor('#00000000');
  } catch {
    return false;
  }
  try {
    // DWMWA_WINDOW_CORNER_PREFERENCE clips the system material as well as the
    // client area. Leave the paper's silhouette to CSS on the transparent window.
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default;
    const set = koffi
      .load('dwmapi.dll')
      .func('int DwmSetWindowAttribute(uintptr_t,uint32_t,void*,uint32_t)');
    const corner = new Uint32Array([glass ? 2 : 1]); // DWMWCP_ROUND / DONOTROUND
    set(bar.getNativeWindowHandle().readBigUInt64LE(), 33, corner, corner.byteLength);
  } catch {
    // The system default corner style is also usable.
  }
  return glass;
}

export function desktopBar(
  parent: BrowserWindow,
  controls: DesktopControls,
  theme: AppearanceTheme,
) {
  const area = screen.getDisplayMatching(parent.getBounds()).workArea;
  const width = 412;
  const bar = new BrowserWindow({
    width,
    height: 50,
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 12,
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false,
    transparent: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'limea-desktop-indicator',
      javascript: false,
      backgroundThrottling: false,
    },
  });
  let closed = false,
    shown = false,
    loaded = false,
    minimized = false,
    paused = false;
  let style: string | undefined;
  bar.setAlwaysOnTop(true, 'screen-saver');
  bar.setContentProtection(true);
  // Handle the three static links locally. Never start a navigation, spawn a popup or transfer focus.
  bar.webContents.on('will-navigate', (event) => event.preventDefault());
  bar.webContents.setWindowOpenHandler(({ url }) => {
    if (!closed) {
      if (url === 'https://limea.invalid/stop') setImmediate(controls.stop);
      if (!paused && url === 'https://limea.invalid/pause') controls.pause();
      if (paused && url === 'https://limea.invalid/resume') void controls.resume();
    }
    return { action: 'deny' };
  });
  const lost = () => {
    if (!closed) controls.stop();
  };
  bar.on('closed', lost);
  bar.on('hide', lost);
  bar.on('unresponsive', lost);
  bar.webContents.on('render-process-gone', lost);
  let updating = Promise.resolve();
  let applied: AppearanceTheme | undefined;
  let glass = false;
  function update() {
    updating = updating
      .then(async () => {
        if (closed) return;
        if (applied !== theme) {
          glass = backdrop(bar, theme);
          applied = theme;
        }
        // Install first to keep pause/stop visible during an appearance change.
        const previous = style;
        const tint = glass ? (theme === 'light' ? '68%' : '55%') : '80%';
        style = await bar.webContents.insertCSS(`body {
          --computer-theme: ${theme};
          --computer-state: ${paused ? 'paused' : 'active'};
          --computer-tint: ${tint};
          --desktop-radius: ${glass ? '8px' : '25px'};
        }`);
        if (!closed && previous) await bar.webContents.removeInsertedCSS(previous);
      })
      .catch(lost);
    return updating;
  }
  return {
    async show() {
      await bar.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      loaded = true;
      await update();
      if (closed || parent.isDestroyed()) throw Error('已停止');
      bar.showInactive();
      shown = true;
      if (!parent.isMinimized()) {
        minimized = true;
        parent.minimize();
      }
    },
    live: () =>
      !closed && !parent.isDestroyed() && !bar.isDestroyed() && (!shown || bar.isVisible()),
    /** true 暂时露出主窗供用户回应，false 重新收起。 */
    reveal(value: boolean) {
      if (closed || parent.isDestroyed()) return;
      if (!value && !parent.isMinimized()) {
        minimized = true;
        parent.minimize();
      } else if (value && parent.isMinimized()) parent.restore();
    },
    pause(value: boolean) {
      if (closed || paused === value) return;
      paused = value;
      if (loaded) void update();
    },
    setTheme(value: AppearanceTheme) {
      if (closed || value === theme) return;
      theme = value;
      if (loaded) void update();
    },
    dispose() {
      if (closed) return;
      closed = true;
      if (!bar.isDestroyed()) bar.destroy();
      if (minimized && !parent.isDestroyed() && parent.isMinimized()) parent.restore();
    },
  };
}
