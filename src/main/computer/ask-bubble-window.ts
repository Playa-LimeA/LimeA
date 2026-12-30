import { BrowserWindow, globalShortcut, screen } from 'electron';
import type { AppearanceTheme } from '../../shared/contracts/appearance.ts';
import type { BubbleDeps } from './ask-bubble.ts';

const palettes: Record<AppearanceTheme, string> = {
  dark: '--bg:#23232b;--fg:#f2f2f5;--dim:#a6a6b3;--line:#3b3b47;--on:#3a3a55',
  light: '--bg:#ffffff;--fg:#1d1d22;--dim:#63636e;--line:#dcdce3;--on:#e7e8ff',
  scrapbook: '--bg:#fbf6ea;--fg:#2f2a55;--dim:#6d6790;--line:#d8cfb8;--on:#e6e0f7',
};
const page = (
  theme: AppearanceTheme,
  body: string,
) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>LimeA Question</title><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>
:root{${palettes[theme]}}
body{margin:0;height:100vh;box-sizing:border-box;overflow:auto;padding:14px;background:var(--bg);color:var(--fg);border:1px solid var(--line);user-select:none;font:13px "Segoe UI Variable","Microsoft YaHei UI",system-ui,sans-serif;overflow-wrap:anywhere}
header{font-size:12px;color:var(--dim)}p{margin:6px 0 10px;font-size:14px}
a{display:flex;gap:10px;align-items:center;margin-top:6px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;color:inherit;text-decoration:none}
a:hover,a.on{background:var(--on)}
kbd{flex:none;font:11px Consolas,monospace;color:var(--dim);border:1px solid var(--line);border-radius:4px;padding:2px 5px}
b{font-weight:600}small{display:block;color:var(--dim)}.other{border-style:dashed;color:var(--dim)}footer{margin-top:8px;font-size:12px;color:var(--dim)}
</style><body>${body}</body></html>`;

/** 右下角置顶气泡：不抢焦点，不进截图，不带脚本与预加载。 */
export function bubbleDeps(theme: AppearanceTheme, parent: BrowserWindow | null): BubbleDeps {
  return {
    shortcuts: {
      register: (key, action) => globalShortcut.register(key, action),
      unregister: (key) => globalShortcut.unregister(key),
    },
    open(events) {
      const area = (
        parent && !parent.isDestroyed()
          ? screen.getDisplayMatching(parent.getBounds())
          : screen.getPrimaryDisplay()
      ).workArea;
      const width = 380;
      const win = new BrowserWindow({
        width,
        height: 200,
        show: false,
        frame: false,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        resizable: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: 'limea-desktop-indicator',
          javascript: false,
        },
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setContentProtection(true);
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      win.webContents.setWindowOpenHandler(({ url }) => {
        const prefix = 'https://limea.invalid/';
        if (url.startsWith(prefix)) setImmediate(events.click, url.slice(prefix.length));
        return { action: 'deny' };
      });
      let closed = false;
      const lost = () => {
        if (!closed) events.lost();
      };
      win.on('closed', lost);
      win.on('unresponsive', lost);
      win.webContents.on('render-process-gone', lost);
      let latest = 0;
      return {
        render(body, wanted) {
          const height = Math.min(wanted, area.height - 32);
          win.setBounds({
            width,
            height,
            x: area.x + area.width - width - 16,
            y: area.y + area.height - height - 16,
          });
          const version = ++latest;
          win
            .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page(theme, body)))
            .then(() => {
              if (!closed && version === latest) win.showInactive();
            })
            // 被下一题的加载打断不算失败。
            .catch(() => {
              if (version === latest) lost();
            });
        },
        dispose() {
          if (closed) return;
          closed = true;
          if (!win.isDestroyed()) win.destroy();
        },
      };
    },
  };
}
