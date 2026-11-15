import assert from 'node:assert/strict';
import test from 'node:test';
import { bwrapArgs, bwrapMounts, mergeMounts, type BwrapPlanInput } from './bwrap-plan.ts';

const base: BwrapPlanInput = {
  mode: 'restricted',
  shell: { file: '/usr/bin/bash', args: ['-c'] },
  command: 'echo hi',
  cwd: '/home/u/work',
  workspace: '/home/u/work',
  system: [{ path: '/usr' }, { path: '/bin', symlink: 'usr/bin' }, { path: '/etc/passwd' }],
  toolchains: [],
  readPaths: [],
  writePaths: [],
  home: { path: '/home/u', overlay: '/tmp/limea-home-1' },
  statusFd: 3,
  blockFd: 4,
};
const show = (input: Partial<BwrapPlanInput>) =>
  bwrapMounts({ ...base, ...input }).map((m) =>
    m.source === m.target ? `${m.mode}:${m.target}` : `${m.mode}:${m.target}<=${m.source}`,
  );

test('挂载表：系统只读、家目录覆盖为临时目录、工作区可写，先父后子', () => {
  assert.deepEqual(show({}), [
    'ro:/usr',
    'ro:/etc/passwd',
    'rw:/home/u<=/tmp/limea-home-1',
    'rw:/home/u/work',
  ]);
});

test('挂载表：父目录只读、子目录可写时两项都保留', () => {
  assert.deepEqual(
    show({ workspace: '/usr/local/project', cwd: '/usr/local/project', home: null }),
    ['ro:/usr', 'ro:/etc/passwd', 'rw:/usr/local/project'],
  );
  assert.deepEqual(
    show({
      toolchains: ['/home/u/.nvm/versions/node/v24'],
      writePaths: ['/home/u/.nvm/versions/node/v24/lib'],
    }),
    [
      'ro:/usr',
      'ro:/etc/passwd',
      'rw:/home/u<=/tmp/limea-home-1',
      'rw:/home/u/work',
      'ro:/home/u/.nvm/versions/node/v24',
      'rw:/home/u/.nvm/versions/node/v24/lib',
    ],
  );
});

test('挂载表：只删除权限不高于原样父挂载的冗余子项，覆盖挂载不吞并子项', () => {
  assert.deepEqual(
    mergeMounts([
      { source: '/srv', target: '/srv', mode: 'rw' },
      { source: '/srv/a', target: '/srv/a', mode: 'ro' },
      { source: '/srv/a', target: '/srv/a', mode: 'rw' },
      { source: '/opt', target: '/opt', mode: 'ro' },
      { source: '/opt/x/', target: '/opt/x', mode: 'ro' },
    ]).map((m) => `${m.mode}:${m.target}`),
    ['ro:/opt', 'rw:/srv'],
  );
  // 家目录下的只读工具链不因覆盖挂载可写而被删除。
  assert.ok(show({ toolchains: ['/home/u/.cargo'] }).includes('ro:/home/u/.cargo'));
  // 同一目录既有读又有写授权时只保留读写一项。
  assert.deepEqual(
    show({ home: null, readPaths: ['/srv/d'], writePaths: ['/srv/d'] }).filter((m) =>
      m.includes('/srv'),
    ),
    ['rw:/srv/d'],
  );
});

test('受限参数：断网、握手描述符、符号链接与工作目录', () => {
  const args = bwrapArgs({ ...base, command: 'cat "a b"' });
  assert.deepEqual(args.slice(0, 7), [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--json-status-fd',
    '3',
    '--block-fd',
    '4',
  ]);
  assert.ok(!args.includes('--share-net'));
  const at = (flag: string, value: string) =>
    args.some((item, i) => item === flag && args[i + 2] === value);
  assert.ok(at('--symlink', '/bin'));
  assert.ok(at('--ro-bind', '/usr'));
  assert.ok(at('--bind', '/home/u'));
  assert.ok(args.includes('--dev') && args.includes('--tmpfs'));
  assert.deepEqual(args.slice(-6), [
    '--chdir',
    '/home/u/work',
    '--',
    '/usr/bin/bash',
    '-c',
    'cat "a b"',
  ]);
});

test('完全访问参数：只开 PID 命名空间，文件、设备与网络不受限', () => {
  const args = bwrapArgs({ ...base, mode: 'full' });
  assert.deepEqual(args.slice(0, 11), [
    '--bind',
    '/',
    '/',
    '--dev-bind',
    '/dev',
    '/dev',
    '--proc',
    '/proc',
    '--unshare-pid',
    '--die-with-parent',
    '--new-session',
  ]);
  assert.ok(!args.includes('--unshare-all') && !args.includes('--unshare-net'));
  assert.ok(!args.includes('/tmp/limea-home-1'));
});
