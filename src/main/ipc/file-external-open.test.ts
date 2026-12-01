import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openExternalFile, resolveVSCodeLauncher } from './file-external-open.ts';

function desktop() {
  const calls: [string, string][] = [];
  const editorCalls: [string, string[]][] = [];
  return {
    calls,
    editorCalls,
    editor: { command: 'C:\\Programs\\Code.exe', args: [] },
    async startEditor(command: string, args: string[]) {
      editorCalls.push([command, args]);
    },
    shell: {
      async openPath(path: string) {
        calls.push(['directory', path]);
        return '';
      },
      showItemInFolder(path: string) {
        calls.push(['reveal', path]);
      },
    },
  };
}

test('资源管理器用定位动作打开文件，只对目录调用系统默认打开方式', async () => {
  const system = desktop();
  await openExternalFile(
    { path: 'C:\\项目\\测试.cmd', kind: 'file' },
    'file-manager',
    system,
    'win32',
  );
  await openExternalFile({ path: 'C:\\项目', kind: 'directory' }, 'file-manager', system, 'win32');
  assert.deepEqual(system.calls, [
    ['reveal', 'C:\\项目\\测试.cmd'],
    ['directory', 'C:\\项目'],
  ]);
});

test('访达定位工作区目录，即使目录本身是应用包也不会走系统默认打开方式', async () => {
  const system = desktop();
  await openExternalFile(
    { path: '/tmp/Example.app', kind: 'directory' },
    'file-manager',
    system,
    'darwin',
  );
  assert.deepEqual(system.calls, [['reveal', '/tmp/Example.app']]);
});

test('文件和目录原样作为单个参数交给本地编辑器启动器', async () => {
  const system = desktop();
  const paths = [
    { path: 'C:\\目录\\报告 #100%.md', kind: 'file' },
    { path: 'C:\\目录', kind: 'directory' },
    { path: '\\\\host\\share\\报告.md', kind: 'file' },
  ] as const;
  for (const target of paths) await openExternalFile(target, 'vscode', system, 'win32');
  assert.deepEqual(
    system.editorCalls,
    paths.map(({ path }) => ['C:\\Programs\\Code.exe', [path]]),
  );
  assert.deepEqual(system.calls, []);
});

test('优先检查 Windows 常见安装目录，再查系统登记的本地 Code.exe', async () => {
  const inspected: string[] = [];
  const registered = 'D:\\编辑器\\Code.exe';
  const userInstall = 'C:\\Local\\Programs\\Microsoft VS Code\\Code.exe';
  const systemInstall = 'C:\\Program Files\\Microsoft VS Code\\Code.exe';
  const app = {
    async getApplicationInfoForProtocol() {
      return { path: registered };
    },
  };
  const env = { LOCALAPPDATA: 'C:\\Local', ProgramFiles: 'C:\\Program Files' };
  assert.deepEqual(
    await resolveVSCodeLauncher(app, 'win32', env, async (path) => {
      inspected.push(path);
      return path === registered ? path : null;
    }),
    { command: registered, args: [] },
  );
  assert.deepEqual(inspected, [userInstall, systemInstall, registered]);
  assert.equal(
    await resolveVSCodeLauncher(app, 'win32', {}, async () => 'D:\\编辑器\\other.exe'),
    null,
  );
  app.getApplicationInfoForProtocol = async () => ({ path: '\\\\host\\share\\Code.exe' });
  assert.equal(await resolveVSCodeLauncher(app, 'win32', {}, async (path) => path), null);
});

test('macOS 使用固定应用标识，Linux 只查绝对的可执行文件搜索目录', async () => {
  const noSystemQuery = {
    getApplicationInfoForProtocol(): never {
      throw new Error('unexpected system query');
    },
  };
  const fixedApp = await resolveVSCodeLauncher(noSystemQuery, 'darwin');
  const system = desktop();
  await openExternalFile(
    { path: '/tmp/目录', kind: 'directory' },
    'vscode',
    { ...system, editor: fixedApp },
    'darwin',
  );
  assert.deepEqual(system.editorCalls, [
    ['/usr/bin/open', ['-b', 'com.microsoft.VSCode', '--', '/tmp/目录']],
  ]);
  const inspected: string[] = [];
  assert.deepEqual(
    await resolveVSCodeLauncher(
      noSystemQuery,
      'linux',
      { PATH: 'bin::/usr/local/bin:/usr/bin' },
      async (path) => {
        inspected.push(path);
        return path === '/usr/bin/code' ? path : null;
      },
    ),
    { command: '/usr/bin/code', args: [] },
  );
  assert.deepEqual(inspected, ['/usr/local/bin/code', '/usr/bin/code']);
});

test('编辑器缺失或系统启动失败时返回可展示的错误', async () => {
  const system = desktop();
  const file = { path: '/tmp/notes.md', kind: 'file' } as const;
  await assert.rejects(openExternalFile(file, 'vscode', { ...system, editor: null }, 'linux'), {
    code: 'external-app-unavailable',
  });
  assert.deepEqual(system.editorCalls, []);
  system.startEditor = async () => {
    throw new Error('native error contains an absolute path');
  };
  await assert.rejects(openExternalFile(file, 'vscode', system, 'linux'), {
    message: 'external-open-failed',
  });
  system.shell.openPath = async () => 'directory open failed';
  await assert.rejects(
    openExternalFile({ path: '/tmp', kind: 'directory' }, 'file-manager', system, 'linux'),
    {
      code: 'external-open-failed',
    },
  );
});
