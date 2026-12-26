import { app, Menu, type NativeImage, Tray } from 'electron';
import { tHost } from '../i18n/host-i18n';

export function createAppTray(source: NativeImage, open: () => void) {
  const menu = Menu.buildFromTemplate([
    { label: tHost('appMenu.open'), click: open },
    { type: 'separator' },
    { label: tHost('appMenu.quit'), click: () => app.quit() },
  ]);
  if (source.isEmpty()) throw new Error('无法读取托盘图标');

  const resize = (image: NativeImage) =>
    image.resize({ width: process.platform === 'darwin' ? 18 : 24 });
  const tray = new Tray(resize(source));
  try {
    tray.setToolTip(app.getName());
    tray.setContextMenu(menu);
  } catch (error) {
    tray.destroy();
    throw error;
  }
  return {
    setIcon: (image: NativeImage) => tray.setImage(resize(image)),
    dispose: () => tray.destroy(),
  };
}
