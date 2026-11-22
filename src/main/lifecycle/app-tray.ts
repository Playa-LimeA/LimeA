import { app, Menu, nativeImage, Tray } from 'electron';
import { tHost } from '../i18n/host-i18n';

export function createAppTray(iconPath: string, open: () => void): () => void {
  const menu = Menu.buildFromTemplate([
    { label: tHost('appMenu.open'), click: open },
    { type: 'separator' },
    { label: tHost('appMenu.quit'), click: () => app.quit() },
  ]);
  const source = nativeImage.createFromPath(iconPath);
  if (source.isEmpty()) throw new Error('无法读取托盘图标');

  const icon = source.resize({ width: process.platform === 'darwin' ? 18 : 24 });
  const tray = new Tray(icon);
  try {
    tray.setToolTip(app.getName());
    tray.setContextMenu(menu);
  } catch (error) {
    tray.destroy();
    throw error;
  }
  return () => tray.destroy();
}
