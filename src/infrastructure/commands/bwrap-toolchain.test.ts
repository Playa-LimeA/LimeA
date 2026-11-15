import assert from 'node:assert/strict';
import test from 'node:test';
import { posix } from 'node:path';
import { toolchainMounts, windowsDriveMounts, type ToolchainFs } from './bwrap-toolchain.ts';

/** 内存文件系统：目录以 / 结尾，符号链接写作 '-> 目标'，其余为文件内容。 */
function memory(tree: Record<string, string>): ToolchainFs {
  const resolve = (path: string, depth = 0): string | null => {
    if (depth > 16) return null;
    const parts = path.split('/').filter(Boolean);
    let current = '/';
    for (const part of parts) {
      const next = posix.join(current, part);
      const value = tree[next] ?? tree[next + '/'];
      if (value === undefined) return null;
      if (value.startsWith('-> ')) {
        const target = resolve(posix.resolve(current, value.slice(3)), depth + 1);
        if (!target) return null;
        current = target;
      } else current = next;
    }
    return current;
  };
  return {
    realpath: async (path) => resolve(path),
    async kind(path) {
      if (tree[path + '/'] !== undefined) return 'directory';
      const value = tree[path];
      if (value === undefined) return null;
      return value.startsWith('-> ') ? 'symlink' : 'file';
    },
    async list(path) {
      const prefix = path.endsWith('/') ? path : path + '/';
      return Object.keys(tree)
        .filter((key) => key.startsWith(prefix) && key !== prefix)
        .map((key) => key.slice(prefix.length).replace(/\/$/, ''))
        .filter((name) => !name.includes('/'));
    },
    async read(path) {
      const value = tree[path];
      return value === undefined || value.startsWith('-> ') ? null : value;
    },
  };
}

const dirs = (...paths: string[]) => Object.fromEntries(paths.map((p) => [p + '/', '']));
const base = {
  home: '/home/u',
  workspace: '/home/u/work',
  environment: {},
  systemDirectories: ['/usr', '/bin'],
};

test('nvm、fnm、volta 挂载完整安装前缀', async () => {
  const fs = memory({
    ...dirs(
      '/home',
      '/home/u',
      '/home/u/.nvm',
      '/home/u/.nvm/versions',
      '/home/u/.nvm/versions/node',
      '/home/u/.nvm/versions/node/v24',
      '/home/u/.nvm/versions/node/v24/bin',
      '/home/u/.local',
      '/home/u/.local/share',
      '/home/u/.local/share/fnm',
      '/home/u/.local/share/fnm/node-versions',
      '/home/u/.local/share/fnm/node-versions/v22',
      '/home/u/.local/share/fnm/node-versions/v22/installation',
      '/home/u/.local/share/fnm/node-versions/v22/installation/bin',
      '/home/u/.volta',
      '/home/u/.volta/bin',
    ),
  });
  assert.deepEqual(
    await toolchainMounts(
      {
        ...base,
        path: [
          '/home/u/.nvm/versions/node/v24/bin',
          '/home/u/.local/share/fnm/node-versions/v22/installation/bin',
          '/home/u/.volta/bin',
        ],
      },
      fs,
    ),
    [
      '/home/u/.nvm/versions/node/v24',
      '/home/u/.local/share/fnm/node-versions/v22/installation',
      '/home/u/.volta',
    ],
  );
});

test('Python 虚拟环境挂载前缀与 pyvenv.cfg 指向的基础解释器；pyenv 与 Rust、Go 按布局', async () => {
  const fs = memory({
    ...dirs(
      '/home',
      '/home/u',
      '/srv',
      '/srv/venv',
      '/srv/venv/bin',
      '/home/u/.pyenv',
      '/home/u/.pyenv/versions',
      '/home/u/.pyenv/versions/3.13',
      '/home/u/.pyenv/versions/3.13/bin',
      '/home/u/.pyenv/shims',
      '/home/u/.cargo',
      '/home/u/.cargo/bin',
      '/home/u/.rustup',
      '/opt',
      '/opt/go',
      '/opt/go/bin',
      '/opt/go/pkg',
      '/opt/go/pkg/tool',
    ),
    '/srv/venv/pyvenv.cfg': 'home = /home/u/.pyenv/versions/3.13/bin\nversion = 3.13\n',
    '/opt/go/bin/go': 'elf',
  });
  assert.deepEqual(
    await toolchainMounts(
      {
        ...base,
        path: ['/srv/venv/bin', '/home/u/.pyenv/shims', '/home/u/.cargo/bin', '/opt/go/bin'],
      },
      fs,
    ),
    ['/srv/venv', '/home/u/.pyenv', '/home/u/.cargo', '/home/u/.rustup', '/opt/go'],
  );
});

test('未识别的 bin 只挂目录本身：~/.local/bin、~/bin 与自定义目录不扩大到上级', async () => {
  const fs = memory({
    ...dirs(
      '/home',
      '/home/u',
      '/home/u/.local',
      '/home/u/.local/bin',
      '/home/u/bin',
      '/srv',
      '/srv/tools',
      '/srv/tools/bin',
    ),
    '/home/u/.local/share-secret.txt': 'x',
    '/home/u/notes.txt': 'x',
    '/srv/tools/data.db': 'x',
  });
  const mounts = await toolchainMounts(
    { ...base, path: ['/home/u/.local/bin', '/home/u/bin', '/srv/tools/bin'] },
    fs,
  );
  assert.deepEqual(mounts, ['/home/u/.local/bin', '/home/u/bin', '/srv/tools/bin']);
  for (const unrelated of ['/home/u/.local', '/home/u', '/srv/tools'])
    assert.ok(!mounts.includes(unrelated), unrelated);
});

test('未识别目录中的符号链接：指向已知布局挂其前缀，否则只挂目标文件；系统目录、工作区与家目录不挂', async () => {
  const fs = memory({
    ...dirs(
      '/home',
      '/home/u',
      '/home/u/.local',
      '/home/u/.local/bin',
      '/home/u/.nvm',
      '/home/u/.nvm/versions',
      '/home/u/.nvm/versions/node',
      '/home/u/.nvm/versions/node/v24',
      '/home/u/.nvm/versions/node/v24/bin',
      '/srv',
      '/srv/apps',
      '/home/u/work',
      '/home/u/work/bin',
      '/usr',
      '/usr/local',
      '/usr/local/bin',
    ),
    '/home/u/.local/bin/npx': '-> /home/u/.nvm/versions/node/v24/bin/npx',
    '/home/u/.nvm/versions/node/v24/bin/npx': 'js',
    '/home/u/.local/bin/tool': '-> /srv/apps/tool',
    '/srv/apps/tool': 'elf',
    '/srv/apps/secret.txt': 'x',
  });
  assert.deepEqual(
    await toolchainMounts(
      {
        ...base,
        path: [
          '/home/u/.local/bin',
          '/usr/local/bin',
          '/home/u/work/bin',
          '/home/u',
          'relative/bin',
        ],
      },
      fs,
    ),
    ['/home/u/.local/bin', '/home/u/.nvm/versions/node/v24', '/srv/apps/tool'],
  );
});

test('WSL 的 Windows 盘不作为工具链挂载也不扫描', async () => {
  const fs = memory({
    ...dirs('/mnt', '/mnt/c', '/mnt/c/Windows', '/mnt/c/Windows/System32', '/srv', '/srv/bin'),
  });
  assert.deepEqual(
    await toolchainMounts(
      { ...base, path: ['/mnt/c/Windows/System32', '/srv/bin'], excluded: ['/mnt/c'] },
      fs,
    ),
    ['/srv/bin'],
  );
});

test('从 /proc/mounts 识别 drvfs 与 9p 挂载点，处理转义空格', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'limea-mounts-'));
  const file = join(dir, 'mounts');
  await writeFile(
    file,
    [
      '/dev/sdd / ext4 rw 0 0',
      String.raw`C:\134 /mnt/c 9p rw,dirsync,aname=drvfs 0 0`,
      String.raw`D:\134 /mnt/my\040drive drvfs rw 0 0`,
      'proc /proc proc rw 0 0',
    ].join('\n'),
  );
  try {
    assert.deepEqual(await windowsDriveMounts(file), ['/mnt/c', '/mnt/my drive']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
