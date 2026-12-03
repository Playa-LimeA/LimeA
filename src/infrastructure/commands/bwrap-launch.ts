import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, readdir, readlink } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { CommandError } from '../../shared/contracts/commands.ts';

// bubblewrap 启动握手与进程树核实，命令沙箱与代理沙箱共用，规则见 docs/commands/sandbox-linux-design.md §7.1。
// 外层 bwrap 只是监控进程；整棵树结束的证据是沙箱初始进程（PID 命名空间 1 号进程）在宿主上已退出。

export const STATUS_FD = 3;
export const BLOCK_FD = 4;
const HANDSHAKE_TIMEOUT_MS = 10_000;
export const VERIFY_TIMEOUT_MS = 2_000;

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
export async function gone(pid: number, start: string) {
  const current = await processStart(pid);
  return current === null || current !== start;
}

export async function waitGone(pid: number, start: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await gone(pid, start)) return true;
    if (Date.now() >= until) return false;
    await delay(25, undefined, { ref: false });
  }
}

/** PID 命名空间内除初始进程外的进程，用于先给程序留出收尾时间再结束整棵树。 */
export async function namespaceMembers(namespace: string, init: number) {
  const members: number[] = [];
  for (const name of await readdir('/proc').catch(() => [] as string[])) {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid === init) continue;
    if ((await readlink(`/proc/${pid}/ns/pid`).catch(() => null)) === namespace) members.push(pid);
  }
  return members;
}

export const signal = (pid: number, name: NodeJS.Signals) => {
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

/** 收集 bwrap 自身在放行前打印的错误，帮助诊断挂载或命名空间失败。 */
async function excerpt(stream: Readable | null) {
  if (!stream) return '';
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

export interface BwrapIdentity {
  childPid: number;
  childStart: string;
  startedAt: number;
}

export interface LaunchedBwrap extends BwrapIdentity {
  child: ChildProcess;
  namespace: string | null;
  /** 外层 bwrap 的退出码；启动错误时为 null。 */
  exited: Promise<number | null>;
  outerExited(): boolean;
  /** bwrap 在命令结束后报告的退出码。 */
  reportedExitCode(): number | undefined;
}

export interface LaunchOptions {
  bwrap: string;
  args: string[];
  environment: NodeJS.ProcessEnv;
  /** 标准输入：命令沙箱不接收输入；代理沙箱以关闭标准输入作为停止信号。 */
  stdin: 'ignore' | 'pipe';
  signal: AbortSignal;
  /** 放行前持久化身份；抛错即视为放行前失败。 */
  persist(identity: BwrapIdentity): Promise<void>;
  beforeRelease?(): Promise<void>;
  /** 可证明命令未运行时的收尾（删除临时目录等），在抛出未启动错误前执行。 */
  onProvenFailure?(): Promise<void>;
  failureMessage: string;
}

/**
 * 启动 bwrap，读取初始进程身份并持久化后放行。放行前失败时直接结束初始进程并核实：
 * 能证明未运行抛 SPAWN_FAILED（或取消），否则抛 SPAWN_UNCONFIRMED。
 */
export async function launchBwrap(options: LaunchOptions): Promise<LaunchedBwrap> {
  if (options.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
  const child = spawn(options.bwrap, options.args, {
    cwd: '/',
    env: options.environment,
    stdio: [options.stdin, 'pipe', 'pipe', 'pipe', 'pipe'],
  });
  child.stdin?.on('error', () => {});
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
  // 放行前：等待初始进程身份；程序此时阻塞在 --block-fd，尚未执行。
  while (childPid === undefined) {
    childPid = status.find(childPidOf);
    if (childPid !== undefined) break;
    if (options.signal.aborted) failure = 'cancelled';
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
  let releaseError: unknown;
  if (!failure && childPid !== undefined && childStart) {
    try {
      await options.persist({ childPid, childStart, startedAt });
    } catch {
      failure = 'failed';
    }
    if (!failure && options.beforeRelease) {
      try {
        await options.beforeRelease();
        if (options.signal.aborted) failure = 'cancelled';
      } catch (error) {
        failure = options.signal.aborted ? 'cancelled' : 'failed';
        releaseError = error;
      }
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
    const detail = await excerpt(child.stderr);
    // 身份未知时只有外层在放行前自行退出、且从未输出初始进程，才可证明程序没有执行。
    const proven = outerGone && initGone && (known !== undefined || exitedOnItsOwn);
    if (proven) await options.onProvenFailure?.();
    if (proven && failure === 'cancelled') throw new CommandError('COMMAND_CANCELLED');
    if (proven && releaseError instanceof CommandError) throw releaseError;
    if (proven) throw new CommandError('SPAWN_FAILED', `${options.failureMessage}${detail}`);
    throw new CommandError(
      'SPAWN_UNCONFIRMED',
      '无法确认受限命令的启动或清理状态，命令不会自动重放',
    );
  }
  // 身份已持久化：写入一字节放行。此后的任何失败都不能描述为“未启动”。
  block.end('x');
  return {
    child,
    childPid,
    childStart,
    startedAt,
    namespace,
    exited: exited.promise,
    outerExited: () => outerExited,
    reportedExitCode: () =>
      status.find((value) =>
        Number.isInteger(value['exit-code']) ? (value['exit-code'] as number) : undefined,
      ),
  };
}

/** 先通知命名空间成员收尾，宽限后结束初始进程；内核随之结束命名空间内其余进程。 */
export async function terminateBwrap(launched: LaunchedBwrap, graceMs: number) {
  // PID 命名空间的 1 号进程默认忽略来自外部的 SIGTERM，因此逐个通知其成员。
  if (launched.namespace)
    for (const pid of await namespaceMembers(launched.namespace, launched.childPid))
      signal(pid, 'SIGTERM');
  const settled = await Promise.race([
    launched.exited.then(() => true),
    delay(graceMs, false, { ref: false }),
  ]);
  if (!settled) {
    signal(launched.childPid, 'SIGKILL');
    launched.child.kill('SIGKILL');
  }
}

/** 初始进程退出即整棵树结束；宽限后仍在则强杀并再次核实。 */
export async function verifyBwrapGone(identity: BwrapIdentity, graceMs: number) {
  if (await waitGone(identity.childPid, identity.childStart, graceMs)) return true;
  signal(identity.childPid, 'SIGKILL');
  return waitGone(identity.childPid, identity.childStart, VERIFY_TIMEOUT_MS);
}
