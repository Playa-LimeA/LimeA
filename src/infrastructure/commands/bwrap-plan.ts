import { posix } from 'node:path';

// Linux 命令沙箱的 bubblewrap 参数构造：纯函数，不访问文件系统，便于在任何平台测试。
// 挂载表规则见 docs/commands/sandbox-linux-design.md §4、§4.2。

export interface BwrapMount {
  /** 宿主上的来源路径。 */
  source: string;
  /** 沙箱内的挂载位置。 */
  target: string;
  mode: 'ro' | 'rw';
}

const rank = (mode: BwrapMount['mode']) => (mode === 'rw' ? 1 : 0);
const within = (parent: string, child: string) =>
  child === parent || child.startsWith(parent === '/' ? '/' : parent + '/');
const depth = (path: string) => (path === '/' ? 0 : path.split('/').length - 1);

/**
 * 合并挂载表：同一位置只保留权限最高的一项；子目录与最近的原样挂载父目录来源一致且权限不高于父目录时视为冗余。
 * 父目录只读、子目录可写时两者都保留。来源与位置不同的覆盖挂载（如家目录覆盖为临时目录）不吞并其下的子挂载。
 * 输出按层级先父后子，后挂载的子目录覆盖父目录上的同一位置。
 */
export function mergeMounts(mounts: readonly BwrapMount[]): BwrapMount[] {
  const byTarget = new Map<string, BwrapMount>();
  for (const mount of mounts) {
    const target = posix.normalize(mount.target).replace(/(.)\/+$/, '$1');
    const source = posix.normalize(mount.source).replace(/(.)\/+$/, '$1');
    const current = byTarget.get(target);
    // 同一位置同一来源取读写并集；来源不同时以后出现的为准（调用方把原样授权排在覆盖挂载之后）。
    const mode =
      current?.source === source && rank(current.mode) > rank(mount.mode)
        ? current.mode
        : mount.mode;
    byTarget.set(target, { source, target, mode });
  }
  const sorted = [...byTarget.values()].sort(
    (a, b) => depth(a.target) - depth(b.target) || a.target.localeCompare(b.target),
  );
  const kept: BwrapMount[] = [];
  for (const mount of sorted) {
    const parent = kept.findLast((item) => within(item.target, mount.target));
    const identity = mount.source === mount.target;
    if (
      parent &&
      identity &&
      parent.source === parent.target &&
      rank(mount.mode) <= rank(parent.mode)
    )
      continue;
    kept.push(mount);
  }
  return kept;
}

/** 受限档位只读挂载的系统目录；与应用层出卡时跳过的系统读取目录一致。 */
export const LINUX_SYSTEM_DIRECTORIES = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64'];
/** 运行常见工具所需的最小 /etc 集合；不存在的项跳过。 */
export const LINUX_ETC_ENTRIES = [
  '/etc/alternatives',
  '/etc/bash.bashrc',
  '/etc/ca-certificates',
  '/etc/environment',
  '/etc/group',
  '/etc/host.conf',
  '/etc/hostname',
  '/etc/hosts',
  '/etc/inputrc',
  '/etc/ld.so.cache',
  '/etc/ld.so.conf',
  '/etc/ld.so.conf.d',
  '/etc/locale.alias',
  '/etc/localtime',
  '/etc/login.defs',
  '/etc/mime.types',
  '/etc/nsswitch.conf',
  '/etc/os-release',
  '/etc/passwd',
  '/etc/profile',
  '/etc/profile.d',
  '/etc/protocols',
  '/etc/resolv.conf',
  '/etc/services',
  '/etc/ssl',
  '/etc/subgid',
  '/etc/subuid',
  '/etc/timezone',
  '/etc/zsh',
  '/etc/zshenv',
  '/etc/zshrc',
];

export interface BwrapPlanInput {
  mode: 'restricted' | 'full';
  shell: { file: string; args: readonly string[] };
  command: string;
  cwd: string;
  workspace: string;
  /** 宿主上存在的系统目录与 /etc 条目，及其中为符号链接者的链接目标（如 /bin → usr/bin）。 */
  system: readonly { path: string; symlink?: string }[];
  toolchains: readonly string[];
  readPaths: readonly string[];
  writePaths: readonly string[];
  /** 用户家目录与覆盖它的临时目录；HOME 保持真实路径，内容替换为临时目录。 */
  home: { path: string; overlay: string } | null;
  statusFd: number;
  blockFd: number;
  /** 本次执行的域名代理（只在受限档位且有批准域名时）；见 docs/commands/sandbox-linux-network-design.md §4。 */
  proxy?: BwrapProxy | null;
}

export interface BwrapProxy {
  /** 宿主上代理的 Unix 套接字。 */
  socket: string;
  /** 代理认证令牌，只进入沙箱环境变量。 */
  token: string;
  /** socat 在宿主上的真实路径。 */
  socat: string;
}

/** 沙箱内代理套接字的固定位置与回环监听端口。 */
export const PROXY_SOCKET_TARGET = '/run/limea/proxy.sock';
export const PROXY_PORT = 3128;

/**
 * 沙箱内转发启动器：固定文本，不拼接用户内容。第一个位置参数是 socat，其余是用户 shell 与命令。
 * 等 socat 在回环上监听后 exec 用户 shell，使 PID、退出码与信号语义与无代理时相同。
 */
export const PROXY_LAUNCHER = [
  's=$1; shift',
  `"$s" TCP-LISTEN:${PROXY_PORT},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:${PROXY_SOCKET_TARGET} </dev/null >/dev/null 2>&1 &`,
  'i=0',
  // /proc/net/tcp 中 0100007F:0C38 为 127.0.0.1:3128，状态 0A 为监听。
  `until grep -q ': 0100007F:${PROXY_PORT.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 0A ' /proc/net/tcp 2>/dev/null; do`,
  '  i=$((i + 1))',
  '  [ "$i" -le 250 ] || { echo \'[LimeA sandbox] 网络代理转发未能就绪\' >&2; exit 125; }',
  '  sleep 0.02',
  'done',
  'unset s i',
  'exec "$@"',
].join('\n');

/** 代理环境变量：所有流量经沙箱内转发进入代理；沙箱自己的回环直连。 */
export function proxyEnvironment(token: string): Record<string, string> {
  const url = `http://srt:${token}@127.0.0.1:${PROXY_PORT}`;
  const noProxy = 'localhost,127.0.0.1,::1';
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    // 预先发送基本认证，避免 git 遇到 407 后调用凭据助手。
    GIT_CONFIG_PARAMETERS: "'http.proxyAuthMethod=basic'",
  };
}

/** 只用 PID 命名空间管理生命周期：文件、设备与网络与当前用户一致。 */
export function lifecycleArgs(
  statusFd: number,
  blockFd: number,
  cwd: string,
  argv: readonly string[],
) {
  return [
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
    '--json-status-fd',
    String(statusFd),
    '--block-fd',
    String(blockFd),
    '--chdir',
    cwd,
    '--',
    ...argv,
  ];
}

export function bwrapMounts(input: BwrapPlanInput): BwrapMount[] {
  const identity = (path: string, mode: BwrapMount['mode']) => ({
    source: path,
    target: path,
    mode,
  });
  const mounts = mergeMounts([
    ...input.system.filter((item) => !item.symlink).map((item) => identity(item.path, 'ro')),
    ...(input.home
      ? [{ source: input.home.overlay, target: input.home.path, mode: 'rw' as const }]
      : []),
    ...input.toolchains.map((path) => identity(path, 'ro')),
    ...input.readPaths.map((path) => identity(path, 'ro')),
    ...input.writePaths.map((path) => identity(path, 'rw')),
    identity(input.workspace, 'rw'),
  ]);
  // Mount these last. A read-only socket can still be used for the approved proxy connection.
  const proxy = input.proxy;
  if (proxy) {
    mounts.push({ source: proxy.socket, target: PROXY_SOCKET_TARGET, mode: 'ro' });
    if (!input.system.some((item) => !item.symlink && within(item.path, proxy.socat)))
      mounts.push(identity(proxy.socat, 'ro'));
  }
  return mounts;
}

export function bwrapArgs(input: BwrapPlanInput, mounts?: readonly BwrapMount[]): string[] {
  const argv = [input.shell.file, ...input.shell.args, input.command];
  if (input.mode === 'full')
    // 完全访问只用 PID 命名空间管理生命周期，文件、设备与网络与当前用户一致。
    return lifecycleArgs(input.statusFd, input.blockFd, input.cwd, argv);
  const args = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--json-status-fd',
    String(input.statusFd),
    '--block-fd',
    String(input.blockFd),
  ];
  for (const item of input.system)
    if (item.symlink) args.push('--symlink', item.symlink, item.path);
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp');
  for (const mount of mounts ?? bwrapMounts(input))
    args.push(mount.mode === 'rw' ? '--bind' : '--ro-bind', mount.source, mount.target);
  const proxy = input.proxy;
  if (!proxy) return [...args, '--chdir', input.cwd, '--', ...argv];
  for (const [name, value] of Object.entries(proxyEnvironment(proxy.token)))
    args.push('--setenv', name, value);
  return [
    ...args,
    '--chdir',
    input.cwd,
    '--',
    '/bin/sh',
    '-c',
    PROXY_LAUNCHER,
    'limea-net',
    proxy.socat,
    ...argv,
  ];
}
