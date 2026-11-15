import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { CommandProcess } from '../../application/ports/command-process.ts';
import {
  COMMAND_STOP_GRACE_MS,
  CommandError,
  type CommandRecord,
  type CommandScope,
} from '../../shared/contracts/commands.ts';
import {
  LINUX_ETC_ENTRIES,
  LINUX_SYSTEM_DIRECTORIES,
  bwrapArgs,
  type BwrapPlanInput,
} from './bwrap-plan.ts';
import { systemEntries, toolchainMounts, windowsDriveMounts } from './bwrap-toolchain.ts';

// bubblewrap 执行：启动握手、停止与进程树核实，规则见 docs/commands/sandbox-linux-design.md §7.1。
// 外层 bwrap 只是监控进程；整棵树结束的证据是沙箱初始进程（PID 命名空间 1 号进程）在宿主上已退出。

const STATUS_FD = 3;
const BLOCK_FD = 4;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const VERIFY_TIMEOUT_MS = 2_000;

const receiptSchema = z
  .object({
    executionId: z.string().min(1).max(192),
    logVersion: z.string().min(1).max(192),
    phase: z.enum(['running', 'finished', 'failed']),
    mode: z.enum(['restricted', 'full']),
    childPid: z.number().int().positive(),
    childStart: z.string().regex(/^\d+$/),
    startedAt: z.number().int().nonnegative(),
    homeOverlay: z.string().max(4096).nullable(),
    verified: z.boolean().optional(),
    exitCode: z.number().int().nullable().optional(),
  })
  .strict();
export type BwrapReceipt = z.infer<typeof receiptSchema>;

const receiptPath = (control: string, record: Pick<CommandRecord, 'executionId'>) =>
  join(control, `${record.executionId}.bwrap.json`);

export async function readBwrapReceipt(
  control: string,
  record: Pick<CommandRecord, 'executionId' | 'logVersion'>,
): Promise<BwrapReceipt | null> {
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

/** /proc/<pid>/stat 的启动时间（系统启动后的时钟节拍）；进程不存在时为 null。 */
export async function processStart(pid: number): Promise<string | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    // comm 字段可含空格与括号，从最后一个右括号之后开始数：state 为第 3 字段，starttime 为第 22 字段。
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[19] ?? null;
  } catch {
    return null;
  }
}

/** 同一 PID 已不存在或启动时间已改变，即原进程已退出（僵尸进程尚未回收时仍视为存在）。 */
async function gone(pid: number, start: string) {
  const current = await processStart(pid);
  return current === null || current !== start;
}

async function waitGone(pid: number, start: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await gone(pid, start)) return true;
    if (Date.now() >= until) return false;
    await delay(25, undefined, { ref: false });
  }
}

/** PID 命名空间内除初始进程外的进程，用于先给命令留出收尾时间再结束整棵树。 */
async function namespaceMembers(namespace: string, init: number) {
  const members: number[] = [];
  for (const name of await readdir('/proc').catch(() => [] as string[])) {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid === init) continue;
    if ((await readlink(`/proc/${pid}/ns/pid`).catch(() => null)) === namespace) members.push(pid);
  }
  return members;
}

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name);
  } catch {
    /* 已退出或无权发送时由核实步骤决定结果。 */
  }
};

/** 逐行解析 --json-status-fd 输出的 JSON 对象。 */
function statusReader(stream: Readable) {
  let buffer = '';
  const objects: Record<string, unknown>[] = [];
  const waiters = new Set<() => void>();
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      try {
        if (line) objects.push(JSON.parse(line));
      } catch {
        /* 无法解析的行不作为身份证据。 */
      }
    }
    for (const wake of waiters) wake();
  });
  stream.on('error', () => {});
  return {
    find<T>(pick: (value: Record<string, unknown>) => T | undefined): T | undefined {
      for (const value of objects) {
        const found = pick(value);
        if (found !== undefined) return found;
      }
      return undefined;
    },
    changed: () =>
      new Promise<void>((resolve) => {
        const wake = () => {
          waiters.delete(wake);
          resolve();
        };
        waiters.add(wake);
      }),
  };
}

export interface BwrapProcessOptions {
  controlDirectory: string;
  bwrap: string;
  environment: NodeJS.ProcessEnv;
  mode: 'restricted' | 'full';
}

/** 收集 bwrap 自身在放行前打印的错误，帮助诊断挂载或命名空间失败。 */
async function excerpt(stream: Readable) {
  let text = '';
  const done = new Promise<void>((resolve) => {
    stream.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
    });
    stream.once('end', resolve);
    stream.once('error', () => resolve());
  });
  await Promise.race([done, delay(500, undefined, { ref: false })]);
  const line = text
    .split('\n')
    .find((item) => item.startsWith('bwrap:'))
    ?.slice(0, 200);
  return line ? `（${line}）` : '';
}

export async function startBwrapProcess(
  record: CommandRecord,
  scope: CommandScope,
  options: BwrapProcessOptions,
): Promise<CommandProcess> {
  const restricted = options.mode === 'restricted';
  const home = homedir();
  const overlay = restricted ? await mkdtemp(join(tmpdir(), 'limea-home-')) : null;
  const removeOverlay = async () => {
    if (overlay) await rm(overlay, { recursive: true, force: true }).catch(() => {});
  };
  let child: ChildProcess;
  try {
    const input: BwrapPlanInput = {
      mode: options.mode,
      shell: record.shell,
      command: record.command,
      cwd: record.cwd,
      workspace: scope.workspaceRoot,
      system: restricted
        ? await systemEntries(
            [...LINUX_SYSTEM_DIRECTORIES, ...LINUX_ETC_ENTRIES],
            LINUX_SYSTEM_DIRECTORIES,
          )
        : [],
      toolchains: restricted
        ? await toolchainMounts({
            path: (options.environment['PATH'] ?? '').split(delimiter).filter(Boolean),
            home,
            workspace: scope.workspaceRoot,
            environment: options.environment,
            systemDirectories: LINUX_SYSTEM_DIRECTORIES,
            excluded: await windowsDriveMounts(),
          })
        : [],
      readPaths: scope.readPaths ?? [],
      writePaths: scope.writePaths ?? [],
      home: overlay ? { path: home, overlay } : null,
      statusFd: STATUS_FD,
      blockFd: BLOCK_FD,
    };
    if (scope.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
    child = spawn(options.bwrap, bwrapArgs(input), {
      cwd: '/',
      env: options.environment,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    await removeOverlay();
    throw error;
  }
  const status = statusReader(child.stdio[STATUS_FD] as Readable);
  const block = child.stdio[BLOCK_FD] as Writable;
  block.on('error', () => {});
  const exited = Promise.withResolvers<number | null>();
  let outerExited = false;
  child.once('error', () => {
    outerExited = true;
    exited.resolve(null);
  });
  child.once('exit', (code) => {
    outerExited = true;
    exited.resolve(code);
  });

  const childPidOf = (value: Record<string, unknown>) =>
    Number.isSafeInteger(value['child-pid']) && (value['child-pid'] as number) > 0
      ? (value['child-pid'] as number)
      : undefined;
  let childPid: number | undefined;
  let childStart: string | null = null;
  let namespace: string | null = null;
  const handshakeDeadline = Date.now() + HANDSHAKE_TIMEOUT_MS;
  let failure: 'cancelled' | 'failed' | null = null;
  // 放行前：等待初始进程身份；命令此时阻塞在 --block-fd，尚未执行。
  while (childPid === undefined) {
    childPid = status.find(childPidOf);
    if (childPid !== undefined) break;
    if (scope.signal.aborted) failure = 'cancelled';
    else if (outerExited || Date.now() >= handshakeDeadline) failure = 'failed';
    if (failure) break;
    await Promise.race([status.changed(), exited.promise, delay(50, undefined, { ref: false })]);
  }
  if (childPid !== undefined && !failure) {
    childStart = await processStart(childPid);
    namespace = await readlink(`/proc/${childPid}/ns/pid`).catch(() => null);
    if (!childStart) failure = 'failed';
  }
  const startedAt = Date.now();
  if (!failure && childPid !== undefined && childStart) {
    try {
      await writeFile(
        receiptPath(options.controlDirectory, record),
        JSON.stringify({
          executionId: record.executionId,
          logVersion: record.logVersion,
          phase: 'running',
          mode: options.mode,
          childPid,
          childStart,
          startedAt,
          homeOverlay: overlay,
        } satisfies BwrapReceipt),
        { mode: 0o600 },
      );
    } catch {
      failure = 'failed';
    }
  }
  if (failure || childPid === undefined || !childStart) {
    // 放行前失败：只杀外层不会结束阻塞中的初始进程（实测），必须直接结束初始进程并核实。
    const known = childPid;
    // 记录强杀前外层是否已自行退出：只有这种情况能证明身份未知的沙箱从未进入放行。
    const exitedOnItsOwn = outerExited;
    if (known !== undefined) signal(known, 'SIGKILL');
    child.kill('SIGKILL');
    const outerGone = await Promise.race([
      exited.promise.then(() => true),
      delay(VERIFY_TIMEOUT_MS, false, { ref: false }),
    ]);
    const initGone =
      known === undefined ||
      childStart === null ||
      (await waitGone(known, childStart, VERIFY_TIMEOUT_MS));
    const detail = await excerpt(child.stderr!);
    // 身份未知时只有外层在放行前自行退出、且从未输出初始进程，才可证明命令没有执行。
    const proven = outerGone && initGone && (known !== undefined || exitedOnItsOwn);
    if (proven) await removeOverlay();
    if (proven && failure === 'cancelled') throw new CommandError('COMMAND_CANCELLED');
    if (proven) throw new CommandError('SPAWN_FAILED', `沙箱在执行命令前失败，命令未运行${detail}`);
    throw new CommandError(
      'SPAWN_UNCONFIRMED',
      '无法确认受限命令的启动或清理状态，命令不会自动重放',
    );
  }
  // 身份已持久化：写入一字节放行命令。此后的任何失败都不能描述为“未启动”。
  block.end('x');
  const init = childPid;
  const initStart = childStart;
  let treeVerified = false;
  let finalized = false;
  const finalize = async (exitCode: number | null) => {
    if (finalized) return treeVerified;
    finalized = true;
    // 主命令退出后外层随即返回，初始进程可能仍在等待后台子进程；以初始进程退出为准。
    let verified = await waitGone(init, initStart, COMMAND_STOP_GRACE_MS);
    if (!verified) {
      signal(init, 'SIGKILL');
      verified = await waitGone(init, initStart, VERIFY_TIMEOUT_MS);
    }
    treeVerified = verified;
    await writeFile(
      receiptPath(options.controlDirectory, record),
      JSON.stringify({
        executionId: record.executionId,
        logVersion: record.logVersion,
        phase: 'finished',
        mode: options.mode,
        childPid: init,
        childStart: initStart,
        startedAt,
        homeOverlay: overlay,
        verified,
        exitCode,
      } satisfies BwrapReceipt),
      { mode: 0o600 },
    ).catch(() => {});
    return verified;
  };
  const ended = exited.promise.then(async (code) => {
    const reported = status.find((value) =>
      Number.isInteger(value['exit-code']) ? (value['exit-code'] as number) : undefined,
    );
    const exitCode = reported ?? code;
    const treeExited = await finalize(exitCode);
    return { exitCode, treeExited };
  });
  const stop = async () => {
    if (finalized || outerExited) return;
    // 先让命令自行收尾：PID 命名空间的 1 号进程默认忽略来自外部的 SIGTERM，因此逐个通知其成员。
    if (namespace)
      for (const pid of await namespaceMembers(namespace, init)) signal(pid, 'SIGTERM');
    const settled = await Promise.race([
      exited.promise.then(() => true),
      delay(COMMAND_STOP_GRACE_MS, false, { ref: false }),
    ]);
    if (!settled) {
      // 结束初始进程时内核会结束并等待命名空间内其余进程。
      signal(init, 'SIGKILL');
      child.kill('SIGKILL');
    }
    await Promise.race([ended, delay(10_000, undefined, { ref: false })]);
  };
  return {
    pid: init,
    startedAt,
    identity: `bwrap:${child.pid}:${init}:${initStart}:${record.logVersion}`,
    stdout: child.stdout!,
    stderr: child.stderr!,
    ended,
    stop,
    async cleanup() {
      const verified = await ended.then((value) => value.treeExited).catch(() => false);
      if (verified) await removeOverlay();
      return verified;
    },
  };
}

/** 应用重启后核对：初始进程已退出即可证明进程树已结束；结果是否已生效仍未知。 */
export async function reconcileBwrap(
  control: string,
  record: CommandRecord,
): Promise<{
  exitCode: number | null;
  treeExited: boolean;
  cleanupVerified: boolean;
  reason?: string;
  pid?: number;
  startedAt?: number;
} | null> {
  const receipt = await readBwrapReceipt(control, record);
  if (!receipt) return null;
  if (receipt.phase === 'finished' && receipt.verified === true)
    return {
      exitCode: receipt.exitCode ?? null,
      treeExited: true,
      cleanupVerified: true,
      pid: receipt.childPid,
      startedAt: receipt.startedAt,
    };
  if (!(await gone(receipt.childPid, receipt.childStart))) return null;
  if (receipt.homeOverlay)
    await rm(receipt.homeOverlay, { recursive: true, force: true }).catch(() => {});
  return {
    exitCode: null,
    treeExited: true,
    cleanupVerified: true,
    reason: 'EXECUTION_UNKNOWN_PROCESS_TREE_GONE',
    pid: receipt.childPid,
    startedAt: receipt.startedAt,
  };
}

/** 系统 bwrap 的位置：优先发行版安装路径，再查 PATH；不随应用分发。 */
export function linuxBwrapPath(path = process.env['PATH'] ?? ''): string {
  for (const candidate of [
    '/usr/bin/bwrap',
    ...path
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, 'bwrap')),
  ])
    if (candidate.startsWith('/') && existsSync(candidate)) return candidate;
  return '/usr/bin/bwrap';
}

/** 启动探测：执行一次最小 bwrap 命令，区分未安装与系统禁止非特权用户命名空间。 */
export function probeBwrap(bwrap: string): Promise<'ready' | 'missing' | 'denied'> {
  return new Promise((resolve) => {
    execFile(
      bwrap,
      ['--ro-bind', '/', '/', '--unshare-all', '--die-with-parent', '--', '/bin/true'],
      { timeout: 10_000 },
      (error) => {
        if (!error) resolve('ready');
        else resolve((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'denied');
      },
    );
  });
}
