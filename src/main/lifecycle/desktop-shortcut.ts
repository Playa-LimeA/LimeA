import { lstatSync } from 'node:fs';
import { join, win32 } from 'node:path';
import type { Shell } from 'electron';
import { APP_ICONS, type AppIcon } from '../../shared/contracts/appearance.ts';

// 只同步当前安装的标准桌面入口。其他安装、用户替换过的图标以及链接文件均保留。
export function updateDesktopShortcut(
  shell: Pick<Shell, 'readShortcutLink' | 'writeShortcutLink'>,
  desktop: string,
  executable: string,
  resources: string,
  choice: AppIcon,
) {
  const file = join(desktop, 'LimeA.lnk');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1) return;
  const link = shell.readShortcutLink(file);
  const same = (a: string, b: string) =>
    win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
  const pathFor = (id: AppIcon) => join(resources, 'app-icons', id + '.ico');
  if (!same(link.target, executable) || link.iconIndex) return;
  const current = link.icon || executable;
  const icon = pathFor(choice);
  if (same(current, icon)) return;
  if (!same(current, executable) && !APP_ICONS.some((id) => same(current, pathFor(id)))) return;
  if (!lstatSync(icon, { throwIfNoEntry: false })?.isFile()) return;
  if (!shell.writeShortcutLink(file, 'update', { target: link.target, icon, iconIndex: 0 }))
    throw new Error('无法更新 LimeA 桌面快捷方式图标');
}
