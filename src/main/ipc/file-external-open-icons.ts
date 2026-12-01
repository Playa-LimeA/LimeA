import type { App } from 'electron';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { FileExternalOpenIcons } from '../../shared/contracts/files';
import { resolveVSCodeLauncher } from './file-external-open';

export async function loadExternalOpenIcons(app: App): Promise<FileExternalOpenIcons> {
  async function readIcon(path: string, bundle = false) {
    try {
      const info = await stat(path);
      if (bundle ? !info.isDirectory() : !info.isFile()) return undefined;
      const image = await app.getFileIcon(path, { size: 'small' });
      if (image.isEmpty()) return undefined;
      const data = image.resize({ width: 16, height: 16 }).toDataURL();
      return data.startsWith('data:image/png;base64,') && data.length <= 24 * 1024
        ? data
        : undefined;
    } catch {
      return undefined;
    }
  }

  let manager: Promise<string | undefined>;
  let editor: Promise<string | undefined>;
  if (process.platform === 'win32') {
    const root = process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows';
    manager = /^[a-z]:[\\/]/i.test(root)
      ? readIcon(win32.join(root, 'explorer.exe'))
      : Promise.resolve(undefined);
    editor = resolveVSCodeLauncher(app)
      .then((launcher) => (launcher ? readIcon(launcher.command) : undefined))
      .catch(() => undefined);
  } else if (process.platform === 'darwin') {
    manager = readIcon('/System/Library/CoreServices/Finder.app', true);
    editor = readIcon('/Applications/Visual Studio Code.app', true).then(
      (icon) =>
        icon ?? readIcon(posix.join(homedir(), 'Applications/Visual Studio Code.app'), true),
    );
  } else {
    return {};
  }

  const [managerIcon, editorIcon] = await Promise.all([manager, editor]);
  const icons: FileExternalOpenIcons = {};
  if (managerIcon) icons['file-manager'] = managerIcon;
  if (editorIcon) icons.vscode = editorIcon;
  return icons;
}
