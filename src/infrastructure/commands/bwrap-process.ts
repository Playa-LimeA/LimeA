import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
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
  BLOCK_FD,
  STATUS_FD,
  gone,
  launchBwrap,
  terminateBwrap,
  verifyBwrapGone,
  type LaunchedBwrap,
} from './bwrap-launch.ts';
import {
  LINUX_ETC_ENTRIES,
  LINUX_SYSTEM_DIRECTORIES,
  bwrapArgs,
  bwrapMounts,
  type BwrapPlanInput,
} from './bwrap-plan.ts';
import { systemEntries, toolchainMounts, windowsDriveMounts } from './bwrap-toolchain.ts';
import { canonicalWorkspace } from '../filesystem/workspace-path.ts';
import { assertSkillResourceMounts } from './skill-resource-mounts.ts';
import {
  reconcileLinuxProxy,
  startLinuxProxy,
  type LinuxProxy,
  type LinuxProxyOptions,
} from './linux-proxy.ts';

export { processStart } from './bwrap-launch.ts';

async function verifiedProjectFolders(scope: CommandScope): Promise<readonly string[]> {
  const folders = scope.projectRoots ?? [];
  for (const folder of folders)
    if ((await canonicalWorkspace(folder).catch(() => null)) !== folder)
      throw new CommandError('INVALID_SCOPE', '项目文件夹已改变');
  return folders.filter((folder) => folder !== scope.workspaceRoot);
}

// bubblewrap 执行：启动握手、停止与进程树核实，规则见 docs/commands/sandbox-linux-design.md §7.1；
// 受限档位有批准域名时先启动域名代理（docs/commands/sandbox-linux-network-design.md）。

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

/** 域名代理所需的程序与脚本；由驱动在启动时解析。 */
export type BwrapProxyResources = Omit<
  LinuxProxyOptions,
  'controlDirectory' | 'bwrap' | 'environment' | 'signal'
>;

export interface BwrapProcessOptions {
  controlDirectory: string;
  bwrap: string;
  environment: NodeJS.ProcessEnv;
  mode: 'restricted' | 'full';
  /** 缺失时受限档位不能使用域名授权。 */
  proxy?: BwrapProxyResources | null;
}

const proxyUnconfirmed = () =>
  new CommandError('SPAWN_UNCONFIRMED', '无法确认网络代理已停止，命令不会自动重放');

export async function startBwrapProcess(
  record: CommandRecord,
  scope: CommandScope,
  options: BwrapProcessOptions,
): Promise<CommandProcess> {
  const restricted = options.mode === 'restricted';
  const domains = restricted ? [...new Set(scope.domains ?? [])] : [];
  const resources = options.proxy ?? null;
  if (domains.length && !resources)
    throw new CommandError('DOMAIN_SCOPE_UNSUPPORTED', '网络代理不可用，命令未运行');
  const home = homedir();
  const overlay = restricted ? await mkdtemp(join(tmpdir(), 'limea-home-')) : null;
  const removeOverlay = async () => {
    if (overlay) await rm(overlay, { recursive: true, force: true }).catch(() => {});
  };
  let proxy: LinuxProxy | null = null;
  let args: string[];
  try {
    // 代理先于命令沙箱启动；代理失败时由代理模块核实并归类，命令沙箱不会启动。
    if (resources && domains.length)
      proxy = await startLinuxProxy(record, domains, {
        ...resources,
        controlDirectory: options.controlDirectory,
        bwrap: options.bwrap,
        environment: options.environment,
        signal: scope.signal,
      });
    const input: BwrapPlanInput = {
      mode: options.mode,
      shell: record.shell,
      command: record.command,
      cwd: restricted && scope.skillResources ? await realpath(record.cwd) : record.cwd,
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
      writePaths: [
        ...(restricted ? await verifiedProjectFolders(scope) : []),
        ...(scope.writePaths ?? []),
      ],
      home: overlay ? { path: home, overlay } : null,
      statusFd: STATUS_FD,
      blockFd: BLOCK_FD,
      proxy:
        proxy && resources
          ? { socket: proxy.socket, token: proxy.token, socat: resources.socat }
          : null,
    };
    if (restricted && scope.skillResources) {
      const mounts = await Promise.all(
        bwrapMounts(input).map(async (mount) => ({
          ...mount,
          source: await realpath(mount.source),
        })),
      );
      assertSkillResourceMounts(scope.skillResources, mounts, input.cwd);
      args = bwrapArgs(input, mounts);
    } else args = bwrapArgs(input);
  } catch (error) {
    const proxyStopped = proxy ? await proxy.stop() : true;
    if (!proxyStopped) throw proxyUnconfirmed();
    await removeOverlay();
    throw error;
  }
  let launched: LaunchedBwrap;
  try {
    launched = await launchBwrap({
      bwrap: options.bwrap,
      args,
      environment: options.environment,
      stdin: 'ignore',
      signal: scope.signal,
      persist: (identity) =>
        writeFile(
          receiptPath(options.controlDirectory, record),
          JSON.stringify({
            executionId: record.executionId,
            logVersion: record.logVersion,
            phase: 'running',
            mode: options.mode,
            ...identity,
            homeOverlay: overlay,
          } satisfies BwrapReceipt),
          { mode: 0o600 },
        ),
      ...(scope.skillResources?.readRoots.length
        ? { beforeRelease: scope.skillResources.recheck }
        : {}),
      onProvenFailure: async () => {
        // 命令沙箱可证明未运行；代理也须核实已停止，否则整体不能声称未运行。
        if (proxy && !(await proxy.stop())) throw proxyUnconfirmed();
        await removeOverlay();
      },
      failureMessage: '沙箱在执行命令前失败，命令未运行',
    });
  } catch (error) {
    if (proxy) await proxy.stop();
    throw error;
  }
  const { child, childPid: init, childStart: initStart, startedAt } = launched;
  let treeVerified = false;
  let finalized = false;
  const finalize = async (exitCode: number | null) => {
    if (finalized) return treeVerified;
    finalized = true;
    // 主命令退出后外层随即返回，初始进程可能仍在等待后台子进程；以初始进程退出为准，然后停止代理。
    const tree = await verifyBwrapGone(launched, COMMAND_STOP_GRACE_MS);
    const proxyStopped = proxy ? await proxy.stop() : true;
    treeVerified = tree && proxyStopped;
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
        verified: treeVerified,
        exitCode,
      } satisfies BwrapReceipt),
      { mode: 0o600 },
    ).catch(() => {});
    return treeVerified;
  };
  const ended = launched.exited.then(async (code) => {
    const exitCode = launched.reportedExitCode() ?? code;
    const treeExited = await finalize(exitCode);
    return { exitCode, treeExited };
  });
  const stop = async () => {
    if (finalized || launched.outerExited()) return;
    await terminateBwrap(launched, COMMAND_STOP_GRACE_MS);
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
  // 代理先于命令启动、后于命令停止：无法核实代理已结束时不释放执行。
  if ((await reconcileLinuxProxy(control, record)) === false) return null;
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
