import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { verifiedWindowsNativeResource } from '../commands/console-launcher.ts';
import { windowsCommandLine } from '../commands/windows-job.ts';

const STARTUP_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 15_000;
const MAX_CONTROL_BYTES = 2048;

export interface WindowsAgentIdentity {
  launchId: string;
  controllerPid: number;
  controllerCreationTime: string;
  targetPid: number;
  /** Kernel process creation time, as decimal FILETIME ticks. */
  targetCreationTime: string;
}

export interface WindowsAgentExitReceipt {
  launchId: string;
  treeExited: true;
  identity: WindowsAgentIdentity | null;
  released: boolean;
  reason: 'natural' | 'stopped' | 'failed';
  exitCode: number | null;
  diagnostic: { step: string; code: number | null } | null;
}

export type WindowsAgentExit =
  | WindowsAgentExitReceipt
  | {
      launchId: string;
      treeExited: false;
      identity: WindowsAgentIdentity | null;
      reason: 'unknown';
    };

export interface WindowsAgentProcess {
  identity: WindowsAgentIdentity;
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  exited: Promise<WindowsAgentExit>;
  stop(): Promise<WindowsAgentExit>;
}

export interface StartWindowsAgentProcess {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  nativeResources: string;
  controlDirectory: string;
  launchId: string;
  persistIdentity(identity: WindowsAgentIdentity): Promise<void>;
  /** Cancels startup. After startup, callers send protocol cancellation and then call stop(). */
  signal?: AbortSignal;
}

export class WindowsAgentNotStartedError extends Error {
  constructor(options?: ErrorOptions) {
    super('外部进程监管器尚未启动', options);
    this.name = 'WindowsAgentNotStartedError';
  }
}

export class WindowsAgentStartError extends Error {
  readonly exit: WindowsAgentExit;

  constructor(message: string, exit: WindowsAgentExit, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WindowsAgentStartError';
    this.exit = exit;
  }
}

function checkedLaunchId(launchId: string): string {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(launchId))
    throw new Error('外部进程启动标识无效');
  return launchId;
}

function receiptPath(directory: string, launchId: string): string {
  return join(directory, `${checkedLaunchId(launchId)}.agent-exit.json`);
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function number(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function asIdentity(value: unknown, launchId: string): WindowsAgentIdentity | null {
  const candidate = record(value);
  if (!candidate) return null;
  const { controllerPid, controllerCreationTime, targetPid, targetCreationTime } = candidate;
  if (
    candidate['launchId'] !== launchId ||
    !number(controllerPid) ||
    controllerPid <= 0 ||
    typeof controllerCreationTime !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(controllerCreationTime) ||
    !number(targetPid) ||
    targetPid <= 0 ||
    typeof targetCreationTime !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(targetCreationTime)
  )
    return null;
  return { launchId, controllerPid, controllerCreationTime, targetPid, targetCreationTime };
}

function sameIdentity(actual: WindowsAgentIdentity | null, expected: WindowsAgentIdentity) {
  return (
    actual?.launchId === expected.launchId &&
    actual.controllerPid === expected.controllerPid &&
    actual.controllerCreationTime === expected.controllerCreationTime &&
    actual.targetPid === expected.targetPid &&
    actual.targetCreationTime === expected.targetCreationTime
  );
}

export async function readWindowsAgentExit(
  controlDirectory: string,
  launchId: string,
  expectedIdentity?: WindowsAgentIdentity,
): Promise<WindowsAgentExitReceipt | null> {
  const path = receiptPath(controlDirectory, launchId);
  try {
    const file = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(MAX_CONTROL_BYTES + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_CONTROL_BYTES) return null;
      const value = record(JSON.parse(buffer.toString('utf8', 0, bytesRead)));
      if (!value || value['launchId'] !== launchId || value['treeExited'] !== true) return null;
      const { released, reason, exitCode } = value;
      if (
        typeof released !== 'boolean' ||
        (reason !== 'natural' && reason !== 'stopped' && reason !== 'failed') ||
        (exitCode !== null && !number(exitCode))
      )
        return null;
      const identity = value['identity'] === null ? null : asIdentity(value['identity'], launchId);
      if (
        (value['identity'] !== null && !identity) ||
        (released && !identity) ||
        (reason === 'natural' && (!released || !identity))
      )
        return null;
      if (expectedIdentity !== undefined) {
        const checkedIdentity = asIdentity(expectedIdentity, launchId);
        if (!checkedIdentity || !sameIdentity(identity, checkedIdentity)) return null;
      }
      const detail = record(value['diagnostic']);
      const step = detail?.['step'];
      const code = detail?.['code'];
      const diagnostic =
        typeof step === 'string' && /^[A-Za-z]{1,64}$/.test(step) && (code === null || number(code))
          ? { step, code: number(code) ? code : null }
          : null;
      return {
        launchId,
        treeExited: true,
        identity,
        released,
        reason,
        exitCode: number(exitCode) ? exitCode : null,
        diagnostic,
      };
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

function controlPeer(socket: Socket, launchId: string) {
  const identity = Promise.withResolvers<WindowsAgentIdentity | null>();
  const released = Promise.withResolvers<boolean>();
  let buffer = '';
  let receivedIdentity = false;
  const finish = () => {
    identity.resolve(null);
    released.resolve(false);
  };
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    if (receivedIdentity) {
      released.resolve(chunk === 'A');
      if (chunk !== 'A') socket.destroy();
      return;
    }
    buffer += chunk;
    if (Buffer.byteLength(buffer) > MAX_CONTROL_BYTES) return void socket.destroy();
    const newline = buffer.indexOf('\n');
    if (newline < 0) return;
    receivedIdentity = true;
    try {
      const ready = asIdentity(JSON.parse(buffer.slice(0, newline)), launchId);
      identity.resolve(ready);
      if (!ready || newline !== buffer.length - 1) socket.destroy();
    } catch {
      socket.destroy();
    }
    buffer = '';
  });
  socket.on('error', finish);
  socket.once('close', finish);
  return { identity: identity.promise, released: released.promise };
}

export async function startWindowsAgentProcess(
  options: StartWindowsAgentProcess,
): Promise<WindowsAgentProcess> {
  const { args, controlDirectory, cwd, env, executable, nativeResources, signal } = options;
  const { launchId } = options;
  let receipt: string;
  let launcher: string;
  try {
    if (process.platform !== 'win32' || process.arch !== 'x64')
      throw new Error('外部进程监管当前只支持 Windows x64');
    if (![executable, cwd, controlDirectory, nativeResources].every(isAbsolute))
      throw new Error('外部进程监管要求绝对路径');
    receipt = receiptPath(controlDirectory, launchId);
    await mkdir(controlDirectory, { recursive: true });
  } catch (cause) {
    throw new WindowsAgentNotStartedError({ cause });
  }
  try {
    await writeFile(receipt, JSON.stringify({ launchId, treeExited: false }), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (cause) {
    // An existing reservation may belong to a guardian from a previous attempt.
    if (cause instanceof Error && 'code' in cause && cause.code === 'EEXIST')
      throw new WindowsAgentStartError(
        '外部进程启动标识已被占用',
        { launchId, identity: null, treeExited: false, reason: 'unknown' },
        { cause },
      );
    throw new WindowsAgentNotStartedError({ cause });
  }
  let pipeName: string;
  try {
    signal?.throwIfAborted();
    launcher = await verifiedWindowsNativeResource(
      nativeResources,
      'external-agent-launch.exe',
      'external-agent-launch.json',
    );
    pipeName = `LimeA-Agent-${randomUUID()}`;
  } catch (cause) {
    throw new WindowsAgentNotStartedError({ cause });
  }

  let peer: Socket | undefined;
  const connected = Promise.withResolvers<ReturnType<typeof controlPeer> | null>();
  const server = createServer((connection) => {
    if (peer) return void connection.destroy();
    peer = connection;
    server.close();
    connected.resolve(controlPeer(connection, launchId));
  });
  server.on('error', () => connected.resolve(null));
  const abort = Promise.withResolvers<null>();
  const onAbort = () => abort.resolve(null);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const timer = setTimeout(onAbort, STARTUP_TIMEOUT_MS);
  timer.unref();
  const failed = () => new Error('无法确认外部进程已经由宿主接管');
  let launchStarted = false;
  let helper: ChildProcessWithoutNullStreams | undefined;
  let identity: WindowsAgentIdentity | null = null;
  let stop: (() => Promise<WindowsAgentExit>) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(`\\\\.\\pipe\\${pipeName}`, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    if (signal?.aborted) throw signal.reason;
    helper = spawn(
      launcher,
      [executable, windowsCommandLine(executable, args), cwd, pipeName, receipt, launchId],
      {
        env,
        cwd: controlDirectory,
        stdio: ['pipe', 'pipe', 'pipe'],
        // Node's Windows job kills attached children on host death. The guardian needs time to reap
        // its own job and publish a receipt after the host's control pipe closes.
        detached: true,
        windowsHide: true,
      },
    );
    launchStarted = true;
    const running = helper;
    running.stdin.on('error', () => {});
    const unknown = (): WindowsAgentExit => ({
      launchId,
      identity,
      treeExited: false,
      reason: 'unknown',
    });
    const exited = new Promise<WindowsAgentExit>((resolve) => {
      running.once('error', () => resolve(unknown()));
      running.once('close', () => {
        void readWindowsAgentExit(controlDirectory, launchId, identity ?? undefined).then(
          (value) => resolve(value ?? unknown()),
          () => resolve(unknown()),
        );
      });
    });
    void exited.then(() => {
      peer?.destroy();
      server.close();
    });
    const finished = exited.then(() => null);
    let stopping: Promise<WindowsAgentExit> | undefined;
    stop = () =>
      (stopping ??= (async () => {
        peer?.end('S');
        const confirmed = await Promise.race([
          exited,
          delay(STOP_TIMEOUT_MS, null, { ref: false }),
        ]);
        if (confirmed) return confirmed;
        peer?.destroy();
        running.kill();
        return unknown();
      })());
    const control = await Promise.race([connected.promise, finished, abort.promise]);
    if (!control || !peer) throw failed();
    const ready = await Promise.race([control.identity, finished, abort.promise]);
    if (!ready || ready.controllerPid !== running.pid) throw failed();
    identity = ready;
    const persisted = await Promise.race([
      options.persistIdentity(ready).then(() => true),
      finished,
      abort.promise,
    ]);
    if (!persisted || peer.destroyed || signal?.aborted) throw failed();
    peer.write('R');
    const acknowledged = await Promise.race([control.released, finished, abort.promise]);
    if (acknowledged !== true || signal?.aborted) throw failed();
    return {
      identity: ready,
      stdin: running.stdin,
      stdout: running.stdout,
      stderr: running.stderr,
      exited,
      stop,
    };
  } catch (error) {
    helper?.stdout.resume();
    helper?.stderr.resume();
    server.close();
    if (!launchStarted) throw new WindowsAgentNotStartedError({ cause: error });
    const exit = await stop?.();
    throw new WindowsAgentStartError(
      '无法启动受监管的外部进程',
      exit ?? { launchId, identity, treeExited: false, reason: 'unknown' },
      { cause: error },
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
