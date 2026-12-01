import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { FileBrowserError, type ExternalFileApplication } from '../../shared/contracts/files.ts';
import type { FileExternalOpenTarget } from '../../shared/protocol/backend.ts';

interface VSCodeLauncher {
  command: string;
  args: readonly string[];
}

const vscodeExecutable = 'Code.exe';
const isWindowsVSCodePath = (path: string) =>
  /^[a-z]:[\\/]/i.test(path) && win32.basename(path).toLowerCase() === 'code.exe';

async function inspectExecutable(path: string, platform: NodeJS.Platform): Promise<string | null> {
  try {
    const installed = await realpath(path);
    if (!(await stat(installed)).isFile()) return null;
    if (platform === 'win32') return installed;
    await access(installed, constants.X_OK);
    return path; // 保留系统包装器的调用路径，例如 Snap 的 code 链接。
  } catch {
    return null;
  }
}

export async function resolveVSCodeLauncher(
  app: { getApplicationInfoForProtocol(url: string): Promise<{ path: string }> },
  platform = process.platform,
  env = process.env,
  inspect = inspectExecutable,
): Promise<VSCodeLauncher | null> {
  if (platform === 'darwin')
    return { command: '/usr/bin/open', args: ['-b', 'com.microsoft.VSCode', '--'] };

  if (platform === 'win32') {
    const roots = new Set([
      env['LOCALAPPDATA'] ? win32.join(env['LOCALAPPDATA'], 'Programs') : undefined,
      env['ProgramFiles'],
      env['ProgramW6432'],
      env['ProgramFiles(x86)'],
    ]);
    for (const root of roots) {
      if (!root) continue;
      const candidate = win32.join(root, 'Microsoft VS Code', vscodeExecutable);
      if (!isWindowsVSCodePath(candidate)) continue;
      const installed = await inspect(candidate, platform);
      if (installed && isWindowsVSCodePath(installed)) return { command: installed, args: [] };
    }
    // 系统关联仅用于查找自定义安装位置，打开时直接启动已核对的 Code.exe。
    const associated = await app.getApplicationInfoForProtocol('vscode://').catch(() => null);
    if (associated && isWindowsVSCodePath(associated.path)) {
      const installed = await inspect(associated.path, platform);
      if (installed && isWindowsVSCodePath(installed)) return { command: installed, args: [] };
    }
  }

  if (platform === 'linux') {
    for (const root of new Set(env['PATH']?.split(posix.delimiter))) {
      if (!posix.isAbsolute(root)) continue;
      const installed = await inspect(posix.join(root, 'code'), platform);
      if (installed) return { command: installed, args: [] };
    }
  }
  return null;
}

function launchEditor(command: string, args: string[], platform: NodeJS.Platform): Promise<void> {
  const env = { ...process.env };
  if (platform === 'win32') {
    // 确保 Electron 启动编辑器窗口，避免将传入的文件当作 Node.js 脚本运行。
    for (const name of Object.keys(env)) {
      if (name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[name];
    }
  }
  const child = spawn(command, args, {
    shell: false,
    detached: true,
    stdio: 'ignore',
    // Windows 会用这个选项控制图形编辑器首次显示窗口时的状态。
    windowsHide: false,
    env,
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const watch = setTimeout(() => finish(), 1500);
    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(watch);
      child.unref();
      if (error) reject(error);
      else resolve();
    }
    child.once('error', finish);
    child.once('exit', (code) =>
      finish(code === 0 ? undefined : new FileBrowserError('external-open-failed')),
    );
  });
}

interface DesktopFileOpen {
  editor: VSCodeLauncher | null;
  startEditor?: typeof launchEditor;
  shell: {
    openPath(path: string): Promise<string>;
    showItemInFolder(path: string): void;
  };
}

export async function openExternalFile(
  target: FileExternalOpenTarget,
  application: ExternalFileApplication,
  { editor, startEditor = launchEditor, shell }: DesktopFileOpen,
  platform = process.platform,
): Promise<void> {
  try {
    if (application === 'file-manager') {
      // Finder 的通用打开会执行目录形式的应用包，改用 Finder 专用定位能力。
      if (target.kind === 'file' || platform === 'darwin') {
        shell.showItemInFolder(target.path);
      } else if (await shell.openPath(target.path)) {
        throw new FileBrowserError('external-open-failed');
      }
      return;
    }

    if (!editor) throw new FileBrowserError('external-app-unavailable');
    await startEditor(editor.command, [...editor.args, target.path], platform);
  } catch (error) {
    if (error instanceof FileBrowserError) throw error;
    throw new FileBrowserError('external-open-failed');
  }
}
