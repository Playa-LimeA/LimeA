import {
  screen,
  type BrowserWindow,
  type HandlerDetails,
  type WindowOpenHandlerResponse,
} from 'electron';
import { resolveWindowPlacement } from './window-placement.ts';

/** 只供游戏中心挂载本地的虚拟电脑。窗口不接收网址，也不加入桌面 IPC 的来源白名单。 */
export function createComputerOpener(owner: BrowserWindow) {
  let current: BrowserWindow | undefined;
  const contents = owner.webContents;
  const dispose = () => {
    if (current && !current.isDestroyed()) current.destroy();
  };
  owner.once('closed', dispose);
  contents.on('render-process-gone', dispose);
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) dispose();
  });
  contents.on('did-create-window', (window) => {
    current = window;
    window.setMenu(null);
    window.webContents.once('render-process-gone', dispose);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
    window.once('closed', () => {
      if (current === window) current = undefined;
    });
  });

  return ({ url, features, postBody }: HandlerDetails): WindowOpenHandlerResponse => {
    if (url !== 'about:blank' || features !== 'popup' || postBody) return { action: 'deny' };
    if (current && !current.isDestroyed()) {
      if (current.isMinimized()) current.restore();
      current.show();
      current.focus();
      return { action: 'deny' };
    }
    const { workArea } = screen.getDisplayMatching(owner.getBounds());
    const { bounds, minWidth, minHeight } = resolveWindowPlacement(undefined, [], workArea);
    const width = Math.min(bounds.width, 1160);
    const height = Math.min(bounds.height, 780);
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        title: 'LimeA',
        frame: true,
        autoHideMenuBar: true,
        backgroundColor: '#f4f2ec',
        x: Math.round(bounds.x + (bounds.width - width) / 2),
        y: Math.round(bounds.y + (bounds.height - height) / 2),
        width,
        height,
        minWidth,
        minHeight,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      },
    };
  };
}
