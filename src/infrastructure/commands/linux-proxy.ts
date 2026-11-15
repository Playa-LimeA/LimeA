import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  COMMAND_STOP_GRACE_MS,
  CommandError,
  type CommandRecord,
} from '../../shared/contracts/commands.ts';
import {
  BLOCK_FD,
  STATUS_FD,
  VERIFY_TIMEOUT_MS,
  gone,
  launchBwrap,
  signal,
  verifyBwrapGone,
  waitGone,
  type BwrapIdentity,
} from './bwrap-launch.ts';
import { lifecycleArgs } from './bwrap-plan.ts';

// Linux 域名代理的宿主侧生命周期，规则见 docs/commands/sandbox-linux-network-design.md §6、§7。
// 辅助进程、上游的宿主侧 socat 桥及其连接子进程都在独立 PID 命名空间里；清理证据是该命名空间的初始进程已退出。

const READY_TIMEOUT_MS = 10_000;
/** 代理目录放在 /tmp 下并保持短路径，满足 Unix 套接字路径长度上限。 */
const PROXY_PARENT = '/tmp';
const PROXY_PREFIX = 'limea-proxy-';
const proxyDirectory = /^\/tmp\/limea-proxy-[A-Za-z0-9]{6}$/;

const receiptSchema = z
  .object({
    executionId: z.string().min(1).max(192),
    logVersion: z.string().min(1).max(192),
    phase: z.enum(['starting', 'ready', 'finished']),
    childPid: z.number().int().positive(),
    childStart: z.string().regex(/^\d+$/),
    startedAt: z.number().int().nonnegative(),
    directory: z.string().regex(proxyDirectory),
    verified: z.boolean().optional(),
  })
  .strict();
export type ProxyReceipt = z.infer<typeof receiptSchema>;

const receiptPath = (control: string, record: Pick<CommandRecord, 'executionId'>) =>
  posix.join(control, `${record.executionId}.proxy.json`);

export async function readProxyReceipt(
  control: string,
  record: Pick<CommandRecord, 'executionId' | 'logVersion'>,
): Promise<ProxyReceipt | null> {
  try {
    const value = receiptSchema.parse(
      JSON.parse(await readFile(receiptPath(control, record), 'utf8')),
    );
    return value.executionId === record.executionId && value.logVersion === record.logVersion
      ? value
      : null;
  } catch {
    return null;
  }
}

export interface LinuxProxyOptions {
  controlDirectory: string;
  bwrap: string;
  socat: string;
  /** 项目内置并已校验的 ripgrep，只用于通过上游的依赖检查。 */
  ripgrep: string;
  /** 以 Node 模式运行辅助脚本的程序（Electron 主程序或 Node.js）。 */
  node: string;
  hostScript: string;
  environment: NodeJS.ProcessEnv;
  signal: AbortSignal;
}

export interface LinuxProxy {
  socket: string;
  token: string;
  /** 停止代理并核实其 PID 命名空间已结束；可重复调用。 */
  stop(): Promise<boolean>;
}

/** 读取辅助进程输出的第一行就绪信息。 */
function readyLine(stream: Readable, exited: Promise<unknown>, abort: AbortSignal) {
  return new Promise<string | null>((resolve) => {
    let buffer = '';
    const done = (value: string | null) => {
      stream.off('data', onData);
      abort.removeEventListener('abort', onAbort);
      stream.resume();
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const index = buffer.indexOf('\n');
      if (index >= 0) done(buffer.slice(0, index));
      else if (buffer.length > 64 * 1024) done(null);
    };
    const onAbort = () => done(null);
    stream.on('data', onData);
    abort.addEventListener('abort', onAbort, { once: true });
    void exited.then(() => done(null));
    void delay(READY_TIMEOUT_MS, undefined, { ref: false }).then(() => done(null));
  });
}

export async function startLinuxProxy(
  record: Pick<CommandRecord, 'executionId' | 'logVersion'>,
  domains: readonly string[],
  options: LinuxProxyOptions,
): Promise<LinuxProxy> {
  if (options.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
  const directory = await mkdtemp(posix.join(PROXY_PARENT, PROXY_PREFIX));
  const removeDirectory = () => rm(directory, { recursive: true, force: true }).catch(() => {});
  const write = (identity: BwrapIdentity, phase: ProxyReceipt['phase'], verified?: boolean) =>
    writeFile(
      receiptPath(options.controlDirectory, record),
      JSON.stringify({
        executionId: record.executionId,
        logVersion: record.logVersion,
        phase,
        ...identity,
        directory,
        ...(verified === undefined ? {} : { verified }),
      } satisfies ProxyReceipt),
      { mode: 0o600 },
    );
  // 未能证明代理未运行时 launchBwrap 抛出未确认错误，目录与回执保留给重启核对。
  const launched = await launchBwrap({
    bwrap: options.bwrap,
    args: lifecycleArgs(STATUS_FD, BLOCK_FD, '/', [
      options.node,
      options.hostScript,
      JSON.stringify([...new Set(domains)]),
      options.socat,
      options.bwrap,
      options.ripgrep,
    ]),
    // 上游把套接字建在 tmpdir() 下：指向本次代理目录，套接字位置在启动前即可确定。
    environment: { ...options.environment, ELECTRON_RUN_AS_NODE: '1', TMPDIR: directory },
    stdin: 'pipe',
    signal: options.signal,
    // 放行前写回执：辅助进程开始运行时身份已经落盘，就绪前崩溃也能按回执恢复。
    persist: (identity) => write(identity, 'starting'),
    onProvenFailure: async () => {
      await removeDirectory();
      await rm(receiptPath(options.controlDirectory, record), { force: true }).catch(() => {});
    },
    failureMessage: '网络代理在启动前失败，命令未运行',
  });
  const identity: BwrapIdentity = {
    childPid: launched.childPid,
    childStart: launched.childStart,
    startedAt: launched.startedAt,
  };
  launched.child.stderr?.resume();
  let stopped: Promise<boolean> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      launched.child.stdin?.end();
      const settled = await Promise.race([
        launched.exited.then(() => true),
        delay(COMMAND_STOP_GRACE_MS, false, { ref: false }),
      ]);
      if (!settled) {
        // 辅助进程未自行退出：结束初始进程，内核随之结束桥进程及其连接子进程。
        signal(identity.childPid, 'SIGKILL');
        launched.child.kill('SIGKILL');
      }
      const verified = await verifyBwrapGone(identity, VERIFY_TIMEOUT_MS);
      if (verified) await removeDirectory();
      await write(identity, 'finished', verified).catch(() => {});
      return verified;
    })());
  const line = await readyLine(launched.child.stdout!, launched.exited, options.signal);
  let ready: { socket: string; token: string } | null = null;
  try {
    const value = JSON.parse(line ?? 'null') as { socket?: unknown; token?: unknown } | null;
    if (
      typeof value?.socket === 'string' &&
      value.socket.startsWith(directory + '/') &&
      typeof value.token === 'string' &&
      /^[A-Za-z0-9]{16,128}$/.test(value.token)
    )
      ready = { socket: value.socket, token: value.token };
  } catch {
    /* 无法解析的就绪信息按启动失败处理。 */
  }
  if (!ready) {
    const verified = await stop();
    if (!verified)
      throw new CommandError(
        'SPAWN_UNCONFIRMED',
        '网络代理未能就绪，且无法确认其已停止，命令不会自动重放',
      );
    if (options.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
    throw new CommandError('SPAWN_FAILED', '网络代理未能就绪，命令未运行');
  }
  try {
    await write(identity, 'ready');
  } catch {
    const verified = await stop();
    throw new CommandError(
      verified ? 'SPAWN_FAILED' : 'SPAWN_UNCONFIRMED',
      verified ? '无法记录网络代理状态，命令未运行' : '无法确认网络代理状态，命令不会自动重放',
    );
  }
  return { ...ready, stop };
}

/**
 * 应用重启后核对代理：初始进程仍在则强杀并核实，然后删除回执记录的代理目录。
 * 返回 null 表示没有代理回执，true 表示已核实结束，false 表示无法核实。
 */
export async function reconcileLinuxProxy(
  control: string,
  record: Pick<CommandRecord, 'executionId' | 'logVersion'>,
): Promise<boolean | null> {
  const receipt = await readProxyReceipt(control, record);
  if (!receipt) return null;
  if (receipt.phase === 'finished' && receipt.verified === true) return true;
  if (!(await gone(receipt.childPid, receipt.childStart))) {
    signal(receipt.childPid, 'SIGKILL');
    if (!(await waitGone(receipt.childPid, receipt.childStart, VERIFY_TIMEOUT_MS))) return false;
  }
  // 只删除回执记录的这一个目录，不按名称模式批量删除。
  await rm(receipt.directory, { recursive: true, force: true }).catch(() => {});
  await writeFile(
    receiptPath(control, record),
    JSON.stringify({ ...receipt, phase: 'finished', verified: true } satisfies ProxyReceipt),
    { mode: 0o600 },
  ).catch(() => {});
  return true;
}

/** 系统 socat 的位置：优先发行版安装路径，再查 PATH；未安装时为 null。 */
export function linuxSocatPath(
  path = process.env['PATH'] ?? '',
  exists: (file: string) => boolean,
): string | null {
  for (const candidate of [
    '/usr/bin/socat',
    ...path
      .split(':')
      .filter(Boolean)
      .map((dir) => posix.join(dir, 'socat')),
  ])
    if (candidate.startsWith('/') && exists(candidate)) return candidate;
  return null;
}
