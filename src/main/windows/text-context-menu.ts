import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import { tHost } from '../i18n/host-i18n';

export function attachTextContextMenu(window: BrowserWindow): void {
  // 页面自定义菜单取消默认事件后，Electron 不会派发这个事件。
  window.webContents.on('context-menu', (_event, params) => {
    const { canCopy, canCut, canPaste, canSelectAll } = params.editFlags;
    if (!params.isEditable && (!params.selectionText || !canCopy)) return;

    const copy: MenuItemConstructorOptions = {
      role: 'copy',
      label: tHost('appMenu.copy'),
      enabled: canCopy,
    };
    const items: MenuItemConstructorOptions[] = params.isEditable
      ? [
          { role: 'cut', label: tHost('appMenu.cut'), enabled: canCut },
          copy,
          { role: 'paste', label: tHost('appMenu.paste'), enabled: canPaste },
          { type: 'separator' },
          { role: 'selectAll', label: tHost('appMenu.selectAll'), enabled: canSelectAll },
        ]
      : [copy];

    Menu.buildFromTemplate(items).popup({
      window,
      ...(params.frame && { frame: params.frame }),
      x: params.x,
      y: params.y,
      sourceType: params.menuSourceType,
    });
  });
}
