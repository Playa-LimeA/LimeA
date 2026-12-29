import { BrowserWindow, screen } from 'electron';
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}body{user-select:none;overflow:hidden;margin:0;background:transparent;color:#fff;font:13px system-ui,"Microsoft YaHei",sans-serif}
main{display:flex;align-items:center;gap:6px;padding:6px 8px 6px 14px;border:1px solid #ffffff33;border-radius:15px;background:#123d34;height:46px}
i{width:8px;height:8px;border-radius:100%;background:#80f2c4;box-shadow:0 0 0 3px #77ffc328}
b{flex:1;margin-left:5px;font-weight:550;white-space:nowrap}
a{padding:6px 11px;border-radius:9px;color:inherit;background:#ffffff20;text-decoration:none;font-weight:550}
a:hover{background:#ffffff38}a.stop{background:#bd382e}a.stop:hover{background:#db4337}
span{display:none}
</style><body><main><i></i><b>LimeA · <em style="font-style:normal">正在控制桌面</em><span>已暂停</span></b>
<a target="_blank" href="https://limea.invalid/pause">暂停</a><a target="_blank" href="https://limea.invalid/resume">继续</a><a target="_blank" class="stop" href="https://limea.invalid/stop">停止</a></main></body></html>`;
export function desktopBar(parent: BrowserWindow, controls: DesktopControls) {
  const area = screen.getDisplayMatching(parent.getBounds()).workArea;
  const width = 366;
  const bar = new BrowserWindow({
    width,
    height: 46,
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
      if (url === 'https://limea.invalid/pause') controls.pause();
      if (url === 'https://limea.invalid/resume') void controls.resume();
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
  return {
    async show() {
      await bar.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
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
    pause(value: boolean) {
      if (closed || paused === value) return;
      paused = value;
      updating = updating
        .then(async () => {
          if (closed) return;
          if (style) await bar.webContents.removeInsertedCSS(style);
          style = undefined;
          if (value && !closed)
            style = await bar.webContents.insertCSS(
              'main{background:#513d25!important}i{background:#ffc769!important}em{display:none!important}span{display:inline!important}',
            );
        })
        .catch(lost);
    },
    dispose() {
      if (closed) return;
      closed = true;
      if (!bar.isDestroyed()) bar.destroy();
      if (minimized && !parent.isDestroyed() && parent.isMinimized()) parent.restore();
    },
  };
}
