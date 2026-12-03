import assert from 'node:assert/strict';
import test from 'node:test';
import { join, resolve } from 'node:path';
import {
  PROXY_LAUNCHER,
  PROXY_SOCKET_TARGET,
  bwrapArgs,
  bwrapMounts,
  mergeMounts,
  type BwrapPlanInput,
} from './bwrap-plan.ts';
import { linuxSocatPath } from './linux-proxy.ts';
import { assertSkillResourceMounts } from './skill-resource-mounts.ts';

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

test('最终挂载只允许确切的当前技能只读副本，普通挂载不能带入暂存树', () => {
  const home = resolve('sandbox-home');
  const reservedRoot = join(home, 'skill-staging');
  const current = join(reservedRoot, 'current');
  const read = { source: current, target: current, mode: 'ro' as const };
  const overlay = { source: resolve('empty-overlay'), target: home, mode: 'rw' as const };
  const workspace = {
    source: resolve('workspace'),
    target: resolve('workspace'),
    mode: 'rw' as const,
  };
  const resources = { reservedRoot, readRoots: [current], recheck: async () => {} };
  const siblings = join(reservedRoot, 'sibling');

  assert.doesNotThrow(() => assertSkillResourceMounts(resources, [read, overlay, workspace]));
  assert.doesNotThrow(() =>
    assertSkillResourceMounts({ ...resources, readRoots: [] }, [overlay, workspace]),
  );
  for (const mount of [
    { ...read, mode: 'rw' as const },
    { ...read, source: home, target: home },
    { ...read, source: home, target: resolve('aliased-parent') },
    { ...read, source: siblings, target: siblings },
    { ...read, target: resolve('aliased-skill') },
    { ...read, source: resolve('aliased-overlay'), target: siblings },
  ])
    assert.throws(() => assertSkillResourceMounts(resources, [read, mount]), {
      code: 'INVALID_SCOPE',
    });
  assert.throws(() => assertSkillResourceMounts(resources, [overlay]), { code: 'INVALID_SCOPE' });
  assert.throws(() => assertSkillResourceMounts(resources, [read, overlay], current), {
    code: 'INVALID_SCOPE',
  });
});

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

test('域名代理：只读挂载套接字、设置代理变量，启动器以位置参数接收用户命令', () => {
  const proxy = {
    socket: '/tmp/limea-proxy-abc123/s.sock',
    token: 'a'.repeat(32),
    socat: '/usr/bin/socat',
  };
  const command = `curl "https://example.test/$(id)" ; echo '$1'`;
  const args = bwrapArgs({ ...base, command, proxy });
  const at = (flag: string, value: string) =>
    args.some((item, index) => item === flag && args[index + 1] === value);
  assert.ok(at('--ro-bind', proxy.socket) && args.includes(PROXY_SOCKET_TARGET));
  assert.ok(args.includes('--unshare-all') && !args.includes('--share-net'));
  // socat 位于已挂载的 /usr 下，不重复挂载。
  assert.ok(!at('--ro-bind', '/usr/bin/socat'));
  const env = Object.fromEntries(
    args.flatMap((item, index) =>
      item === '--setenv' ? [[args[index + 1], args[index + 2]]] : [],
    ),
  );
  assert.equal(env['HTTPS_PROXY'], `http://srt:${proxy.token}@127.0.0.1:3128`);
  assert.equal(env['NO_PROXY'], 'localhost,127.0.0.1,::1');
  const tail = args.slice(args.indexOf('--') + 1);
  assert.deepEqual(tail, [
    '/bin/sh',
    '-c',
    PROXY_LAUNCHER,
    'limea-net',
    '/usr/bin/socat',
    '/usr/bin/bash',
    '-c',
    command,
  ]);
  // 启动器是固定文本，不含用户命令与令牌。
  assert.ok(!PROXY_LAUNCHER.includes('example.test') && !PROXY_LAUNCHER.includes(proxy.token));
  assert.match(PROXY_LAUNCHER, /0100007F:0C38 00000000:0000 0A/);
  assert.match(PROXY_LAUNCHER, /exec "\$@"$/);
});

test('域名代理：socat 不在系统目录时单独只读挂载；无代理时参数与阶段一相同', () => {
  const proxy = {
    socket: '/tmp/limea-proxy-abc123/s.sock',
    token: 'b'.repeat(32),
    socat: '/opt/socat/bin/socat',
  };
  const args = bwrapArgs({ ...base, proxy });
  assert.ok(args.some((item, index) => item === '--ro-bind' && args[index + 1] === proxy.socat));
  const plain = bwrapArgs(base);
  assert.deepEqual(bwrapArgs({ ...base, proxy: null }), plain);
  assert.ok(!plain.includes('--setenv') && !plain.includes(PROXY_SOCKET_TARGET));
});

test('socat 位置：优先系统路径，其次 PATH，未安装为 null', () => {
  assert.equal(
    linuxSocatPath('/opt/bin', (file) => file === '/usr/bin/socat'),
    '/usr/bin/socat',
  );
  assert.equal(
    linuxSocatPath('rel:/opt/bin', (file) => file === '/opt/bin/socat'),
    '/opt/bin/socat',
  );
  assert.equal(
    linuxSocatPath('/opt/bin', () => false),
    null,
  );
});
