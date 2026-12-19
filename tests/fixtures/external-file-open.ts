import { mkdir, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import type { ElectronApplication } from 'playwright';

export type FileOpenCall =
  | ['directory' | 'reveal', string]
  | ['editor', command: string, args: string[], windowsHide: boolean];
export type FileOpenProbe = { calls: FileOpenCall[]; failEditorLaunch: boolean };

export async function prepareEditorExecutable(profile: string) {
  if (process.platform === 'darwin') return { executable: '/usr/bin/open' };
  const localAppData = join(profile, 'editor-data');
  const executable =
    process.platform === 'win32'
      ? join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe')
      : join(profile, 'bin', 'code');
  await mkdir(dirname(executable), { recursive: true });
  await writeFile(executable, '', { mode: 0o755 });
  return {
    executable,
    environment:
      process.platform === 'win32'
        ? { LOCALAPPDATA: localAppData }
        : { PATH: [dirname(executable), process.env.PATH].filter(Boolean).join(delimiter) },
  };
}

export async function observeExternalFileCalls(
  application: ElectronApplication,
  executable: string,
) {
  await application.evaluate(
    ({ app, nativeImage, shell }, { executable, editorName }) => {
      const probe: FileOpenProbe = { calls: [], failEditorLaunch: false };
      Object.defineProperty(globalThis, 'fileOpenProbe', { value: probe });
      shell.openPath = async (path) => {
        probe.calls.push(['directory', path]);
        return '';
      };
      shell.showItemInFolder = (path) => {
        probe.calls.push(['reveal', path]);
      };

      const childProcess = process.getBuiltinModule('node:child_process');
      const { EventEmitter } = process.getBuiltinModule('node:events');
      const { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
      const { basename } = process.getBuiltinModule('node:path');
      if (process.platform === 'win32') {
        const getFileIcon = app.getFileIcon.bind(app);
        app.getFileIcon = async (path, options) => {
          const name = basename(path).toLowerCase();
          const color =
            name === 'explorer.exe'
              ? [0, 165, 255, 255]
              : name === editorName
                ? [255, 120, 0, 255]
                : null;
          return color
            ? nativeImage.createFromBitmap(Buffer.from(color), { width: 1, height: 1 })
            : getFileIcon(path, options);
        };
      }
      const spawn = childProcess.spawn;
      childProcess.spawn = ((command: string, ...parameters: unknown[]) => {
        const argv = Array.isArray(parameters[0]) ? (parameters[0] as string[]) : [];
        const editorCommand =
          process.platform === 'darwin'
            ? command === executable && argv[0] === '-b' && argv[1] === 'com.microsoft.VSCode'
            : basename(command).toLowerCase() === editorName;
        if (!editorCommand) return Reflect.apply(spawn, childProcess, [command, ...parameters]);
        const options = parameters[1] as { windowsHide?: boolean } | undefined;
        probe.calls.push(['editor', command, argv, options?.windowsHide ?? false]);
        const child = Object.assign(new EventEmitter(), { unref() {} });
        process.nextTick(() => {
          if (probe.failEditorLaunch) {
            child.emit(
              'error',
              Object.assign(new Error('editor launch failed'), { code: 'EACCES' }),
            );
          } else {
            child.emit('spawn');
            setImmediate(() => child.emit('exit', 0, null));
          }
        });
        return child;
      }) as typeof childProcess.spawn;
      syncBuiltinESMExports();
    },
    { executable, editorName: basename(executable).toLowerCase() },
  );
}

export function waitForExternalFileCalls(application: ElectronApplication, count: number) {
  return application.evaluate(async (_, count) => {
    const probe = (globalThis as typeof globalThis & { fileOpenProbe: FileOpenProbe })
      .fileOpenProbe;
    const deadline = Date.now() + 5000;
    while (probe.calls.length < count && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    return probe.calls;
  }, count);
}
