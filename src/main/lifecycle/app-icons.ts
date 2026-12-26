import { join } from 'node:path';
import { app, nativeImage, shell, type BrowserWindow } from 'electron';
import log from 'electron-log/main';
import type { AppIcon } from '../../shared/contracts/appearance';
import { createAppTray } from './app-tray';
import { updateDesktopShortcut } from './desktop-shortcut';

export function createAppIcons(initial: AppIcon) {
  const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources');
  const windows = new Set<BrowserWindow>();
  let tray: ReturnType<typeof createAppTray> | undefined;

  function load(id: AppIcon) {
    if (id !== 'default') {
      const image = nativeImage.createFromPath(join(root, 'app-icons', id + '.png'));
      if (!image.isEmpty()) return image;
      log.warn('无法读取应用图标，恢复默认图标', id);
    }
    return nativeImage.createFromPath(join(root, 'icon.png'));
  }

  let choice = initial;
  let image = load(initial);
  // 各原生控件独立更新。系统外壳出错不应使已写入的外观设置报保存失败。
  function attempt(action: () => void) {
    try {
      action();
    } catch (error) {
      log.warn('应用图标更新失败', error);
    }
  }

  return {
    getImage: () => image,
    track(window: BrowserWindow) {
      windows.add(window);
      window.once('closed', () => windows.delete(window));
    },
    start(open: () => void) {
      attempt(() => {
        tray = createAppTray(image, open);
      });
      if (choice !== 'default' && !image.isEmpty()) attempt(() => app.dock?.setIcon(image));
    },
    apply(next: AppIcon) {
      if (choice === next) return;
      choice = next;
      image = load(next);
      if (image.isEmpty()) return;
      if (process.platform === 'darwin') {
        attempt(() => app.dock?.setIcon(image));
      } else {
        for (const window of windows) {
          if (!window.isDestroyed()) attempt(() => window.setIcon(image));
        }
      }
      attempt(() => tray?.setIcon(image));
      if (process.platform === 'win32' && app.isPackaged) {
        attempt(() =>
          updateDesktopShortcut(shell, app.getPath('desktop'), process.execPath, root, next),
        );
      }
    },
    dispose() {
      tray?.dispose();
      tray = undefined;
    },
  };
}
