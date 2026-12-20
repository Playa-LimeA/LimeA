import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { CommandProcessDriver } from '../../application/ports/command-process.ts';
import {
  CommandError,
  PROCESS_GROUP_POLICY_VERSION,
  type CommandRecord,
} from '../../shared/contracts/commands.ts';
import { windowsJobScript, windowsCommandLine } from './windows-job.ts';
import { consoleLauncher } from './console-launcher.ts';
import { existsSync } from 'node:fs';
import { MXC_VERSION } from '../../shared/sandbox/mxc-version.ts';
import { startMxcProcess, readMxcReceipt } from './mxc-process.ts';
import {
  startWindowsAclProcess,
  readWindowsAclReceipt,
} from './windows-acl/windows-acl-process.ts';
import { restrictedShellReason } from './shell-support.ts';
import { createWindowsBootReader } from './windows-boot.ts';
import {
  probeWindowsProcess as defaultProbeWindowsProcess,
  type WindowsProcessProbe,
  type WindowsProcessState,
} from './windows-process-probe.ts';
import { reconcileBwrap, startBwrapProcess, type BwrapProxyResources } from './bwrap-process.ts';
import { startProcessGroup } from './process-group.ts';

const LINUX = process.platform === 'linux' && process.arch === 'x64';
const WINDOWS = process.platform === 'win32' && process.arch === 'x64';

function commandText(record: CommandRecord): string {
  if (record.shell.dialect === 'pwsh')
    return `[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); $OutputEncoding=[Console]::OutputEncoding; ${record.command}`;
  return record.command;
}
// 子进程只继承启动工具所需的环境；模型凭证和任意应用环境变量不进入命令环境。
export function commandEnvironment(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of [
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'LANG',
    'LC_ALL',
    'TERM',
    // Linux 用户与工具链布局：bwrap 按这些变量识别 nvm、pyenv、Rust 等安装位置。
    'USER',
    'LOGNAME',
    'SHELL',
    'NVM_DIR',
    'FNM_DIR',
    'VOLTA_HOME',
    'PYENV_ROOT',
    'VIRTUAL_ENV',
    'CARGO_HOME',
    'RUSTUP_HOME',
    'GOROOT',
    'GOPATH',
  ])
    if (process.env[name] !== undefined) result[name] = process.env[name];
  result['NO_COLOR'] = '1';
  return result;
}

type FullReceipt = {
  executionId?: unknown;
  logVersion?: unknown;
  phase?: unknown;
  started?: unknown;
  verified?: unknown;
  exitCode?: unknown;
  startedAt?: unknown;
  pid?: unknown;
  controllerPid?: unknown;
  controllerCreationTime?: unknown;
  childCreationTime?: unknown;
  reason?: unknown;
  errorStep?: unknown;
  errorCode?: unknown;
};

const MAX_WIN32_PID = 0xffffffff;
const FILETIME_PATTERN = /^[1-9]\d{0,18}$/;
const WINDOWS_JOB_IDENTITY_PATTERN = /^windows-job:([1-9]\d{0,9}):([1-9]\d{0,9}):(\d{1,16}):(.+)$/;
const LEGACY_PID_REUSE_MARGIN_MS = 5_000;

function isWin32Pid(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_WIN32_PID
  );
}

function parseWindowsJobIdentity(
  record: CommandRecord,
): { controllerPid: number; commandPid: number } | null {
  if (
    record.permissionMode !== 'full' ||
    record.policyVersion !== 'windows-job-v2' ||
    record.pid === null ||
    typeof record.processIdentity !== 'string'
  )
    return null;
  const match = WINDOWS_JOB_IDENTITY_PATTERN.exec(record.processIdentity);
  if (!match) return null;
  const controllerPid = Number(match[1]);
  const commandPid = Number(match[2]);
  const identityStartedAt = Number(match[3]);
  const identityLogVersion = match[4];
  if (
    !isWin32Pid(controllerPid) ||
    !isWin32Pid(commandPid) ||
    controllerPid === commandPid ||
    commandPid !== record.pid ||
    identityStartedAt !== record.startedAt ||
    identityLogVersion !== record.logVersion
  )
    return null;
  return { controllerPid, commandPid };
}

function isWindowsProcessGone(
  state: WindowsProcessState,
  expectedCreationTime: string | undefined,
  recordStartedAt: number,
): boolean {
  if (state.status === 'gone') return true;
  if (state.status !== 'alive') return false;
  if (expectedCreationTime !== undefined) return state.creationFileTime !== expectedCreationTime;
  return state.creationTimeMs > recordStartedAt + LEGACY_PID_REUSE_MARGIN_MS;
}

async function readFullReceipt(
  controlDirectory: string,
  record: Pick<CommandRecord, 'executionId' | 'logVersion'>,
): Promise<{ kind: 'missing' } | { kind: 'mismatch' } | { kind: 'valid'; receipt: FullReceipt }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      await readFile(join(controlDirectory, record.executionId + '.json'), 'utf8'),
    );
  } catch {
    return { kind: 'missing' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'missing' };
  const receipt = parsed as FullReceipt;
  if (
    (receipt.executionId !== undefined && receipt.executionId !== record.executionId) ||
    (receipt.logVersion !== undefined && receipt.logVersion !== record.logVersion)
  )
    return { kind: 'mismatch' };
  return { kind: 'valid', receipt };
}

function formatFullFailureDetail(receipt: FullReceipt): string {
  if (typeof receipt.errorStep === 'string' && /^[A-Za-z]{1,64}$/.test(receipt.errorStep)) {
    return `（${receipt.errorStep}${typeof receipt.errorCode === 'number' && Number.isInteger(receipt.errorCode) ? `，系统错误 ${receipt.errorCode}` : ''}）`;
  }
  return '';
}

export function createCommandProcessDriver(options: {
  controlDirectory: string;
  mxc?: {
    resources: string;
    hostPath: string;
    srtHelper: string | (() => Promise<string>);
    ready?: () => boolean;
  };
  /** Windows 10 / 无 BaseContainer 时的受限令牌后端；不传 windowsBackend 时默认沿用 mxc。 */
  windowsAcl?: {
    hostPath: string;
    ready?: () => boolean;
  };
  windowsBackend?: () => 'mxc' | 'windows-acl' | null;
  nativeResources?: string;
  readBootTime?: () => Promise<number | null>;
  probeWindowsProcess?: WindowsProcessProbe;
  /** Linux：系统 bwrap 路径与可用性探测结果；不可用时受限档位拒绝，完全访问退回进程组。 */
  linux?: {
    bwrap: string;
    ready: () => boolean;
    /** 域名代理：系统 socat、项目内置 ripgrep 与代理辅助脚本；缺失时受限档位不能使用域名授权。 */
    network?: { socat: () => string | null; ripgrep: () => Promise<string>; hostScript: string };
  };
}): CommandProcessDriver {
  const readBootTime = options.readBootTime ?? createWindowsBootReader();
  const probeProcess = options.probeWindowsProcess ?? defaultProbeWindowsProcess;
  const activeWindowsBackend = (): 'mxc' | 'windows-acl' | null =>
    options.windowsBackend ? options.windowsBackend() : 'mxc';
  /** 解析域名代理所需的程序；任一缺失时命令未运行。 */
  const proxyResources = async (): Promise<BwrapProxyResources> => {
    const network = options.linux?.network;
    const socat = network?.socat();
    if (!network || !socat)
      throw new CommandError('DOMAIN_SCOPE_UNSUPPORTED', '网络代理不可用，命令未运行');
    try {
      return {
        socat: await realpath(socat),
        ripgrep: await network.ripgrep(),
        node: process.execPath,
        hostScript: network.hostScript,
      };
    } catch {
      throw new CommandError('SPAWN_FAILED', '网络代理所需的内置组件不可用，命令未运行');
    }
  };
  return {
    describe(mode) {
      if (LINUX) {
        const sandboxed = options.linux?.ready() === true;
        return {
          policyVersion:
            mode === 'full'
              ? sandboxed
                ? 'bwrap-full:v1'
                : PROCESS_GROUP_POLICY_VERSION
              : 'bwrap:v1',
          environment: {
            path: null,
            account:
              mode === 'full'
                ? sandboxed
                  ? 'current-user'
                  : 'current-user:process-group-cleanup-unverified'
                : 'bwrap:current-user',
            profile: 'enabled',
            profileObserved: 'unknown',
          },
        };
      }
      const backend = activeWindowsBackend();
      if (mode !== 'full' && backend === 'windows-acl') {
        return {
          policyVersion: 'windows-acl:v1',
          environment: {
            path: null,
            account: 'windows-acl:current-user',
            profile: 'enabled',
            profileObserved: 'unknown',
          },
        };
      }
      return {
        policyVersion: mode === 'full' ? 'windows-job-v2' : `mxc:${MXC_VERSION.commit}:v1`,
        environment: {
          path: null,
          account: mode === 'full' ? 'current-user' : 'mxc-base-container:current-user',
          profile: 'enabled',
          profileObserved: 'unknown',
        },
      };
    },
    domainAvailability(mode) {
      if (mode === 'full') return null;
      if (WINDOWS && activeWindowsBackend() === 'windows-acl')
        return '当前 Windows 受限模式仅隔离文件写入与删除，不限制网络访问，无需声明 access.domains；请省略 access.domains 后重新执行。';
      if (!LINUX) return null;
      if (!options.linux?.network)
        return '当前环境的受限命令暂不支持域名授权，命令尚未执行。需要联网时请让用户切换到完全访问，不要换用其他方式绕开。';
      if (!options.linux.network.socat())
        return '受限命令的域名授权需要系统安装 socat（如 apt install socat），命令尚未执行。请告知用户安装，或让用户切换到完全访问，不要换用其他方式绕开。';
      return null;
    },
    availability(mode, shell) {
      if (LINUX) {
        if (mode !== 'full' && options.linux?.ready() !== true)
          return '命令沙箱尚未就绪：请安装 bubblewrap 并确认系统允许非特权用户命名空间';
        if (mode !== 'full' && shell) return restrictedShellReason(shell);
        return null;
      }
      if (!WINDOWS) return '当前平台的命令隔离与进程树停止尚未验收';
      if (mode !== 'full') {
        const backend = activeWindowsBackend();
        if (backend === null) return '命令沙箱尚未就绪，请查看工作区顶部的沙箱状态';
        if (backend === 'windows-acl') {
          if (!options.windowsAcl || !existsSync(options.windowsAcl.hostPath))
            return 'Windows 受限令牌命令资源未就绪，请先构建或重新安装应用';
          if (options.windowsAcl.ready && !options.windowsAcl.ready())
            return '命令沙箱尚未就绪，请查看工作区顶部的沙箱状态';
        } else {
          if (
            !options.mxc ||
            !existsSync(options.mxc.hostPath) ||
            !existsSync(join(options.mxc.resources, 'sdk/dist/v1/index.js'))
          )
            return 'MXC 命令资源未就绪，请先构建或重新安装应用';
          if (options.mxc.ready && !options.mxc.ready())
            return '命令沙箱尚未就绪，请查看工作区顶部的沙箱状态';
        }
        if (shell) return restrictedShellReason(shell);
      }
      return null;
    },
    async reconcile(record) {
      if (LINUX) return reconcileBwrap(options.controlDirectory, record);
      if (record.permissionMode !== 'full') {
        if (record.policyVersion?.startsWith('windows-acl:')) {
          const receipt = await readWindowsAclReceipt(options.controlDirectory, record);
          if (receipt?.phase === 'failed' && receipt.started === false && receipt.verified === true)
            return {
              exitCode: null,
              treeExited: true,
              cleanupVerified: true,
              reason: receipt.code ?? 'SPAWN_FAILED',
            };
          if (record.status === 'unknown' && receipt !== null && receipt.verified !== true) {
            const bootedAt = await readBootTime();
            if (
              bootedAt !== null &&
              Number.isSafeInteger(bootedAt) &&
              bootedAt > Math.max(record.startedAt, record.finishedAt ?? 0, receipt.startedAt) &&
              bootedAt <= Date.now()
            )
              return {
                exitCode: null,
                treeExited: true,
                cleanupVerified: true,
                reason: 'EXECUTION_UNKNOWN_AFTER_SYSTEM_RESTART',
                recovery: {
                  kind: 'system-restart',
                  bootedAt,
                  verifiedAt: Date.now(),
                  executionResult: 'unknown',
                },
              };
          }
          if (receipt?.phase !== 'finished' || receipt.verified !== true || receipt.pid <= 0)
            return null;
          return {
            exitCode: receipt.exitCode ?? null,
            treeExited: true,
            cleanupVerified: true,
            ...(receipt.reason ? { reason: receipt.reason } : {}),
            pid: receipt.pid,
            startedAt: receipt.startedAt,
          };
        }
        const receipt = await readMxcReceipt(options.controlDirectory, record);
        if (receipt?.phase === 'failed' && receipt.started === false && receipt.verified === true)
          return {
            exitCode: null,
            treeExited: true,
            cleanupVerified: true,
            reason: receipt.code ?? 'SPAWN_FAILED',
          };
        if (
          record.status === 'unknown' &&
          record.policyVersion.startsWith(`mxc:${MXC_VERSION.commit}:`) &&
          receipt !== null &&
          receipt.verified !== true
        ) {
          const bootedAt = await readBootTime();
          // 整机重启证明旧进程树与进程范围的安全环境已结束；不声称命令此前未执行。
          if (
            bootedAt !== null &&
            Number.isSafeInteger(bootedAt) &&
            bootedAt > Math.max(record.startedAt, record.finishedAt ?? 0, receipt.startedAt) &&
            bootedAt <= Date.now()
          )
            return {
              exitCode: null,
              treeExited: true,
              cleanupVerified: true,
              reason: 'EXECUTION_UNKNOWN_AFTER_SYSTEM_RESTART',
              recovery: {
                kind: 'system-restart',
                bootedAt,
                verifiedAt: Date.now(),
                executionResult: 'unknown',
              },
            };
        }
        if (receipt?.phase !== 'finished' || receipt.verified !== true || receipt.pid <= 0)
          return null;
        return {
          exitCode: receipt.exitCode ?? null,
          treeExited: true,
          cleanupVerified: true,
          ...(receipt.reason ? { reason: receipt.reason } : {}),
          pid: receipt.pid,
          startedAt: receipt.startedAt,
          ...(receipt.environment
            ? // 宽松空值检查下 zod 推断会把可空字段标成可选，断言回契约类型。
              { environment: receipt.environment as CommandRecord['environment'] }
            : {}),
        };
      }
      const scriptPath = join(options.controlDirectory, record.executionId + '.ps1');
      const loaded = await readFullReceipt(options.controlDirectory, record);
      if (loaded.kind === 'mismatch') return null;
      if (loaded.kind === 'valid') {
        const { receipt } = loaded;
        if (receipt.phase === 'failed' && receipt.started === false && receipt.verified === true) {
          await unlink(scriptPath).catch(() => {});
          return {
            exitCode: null,
            treeExited: true,
            cleanupVerified: true,
            reason: 'SPAWN_FAILED',
          };
        }
        if (receipt.phase === 'finished' && receipt.verified === true) {
          const validPid =
            typeof receipt.pid === 'number' && Number.isSafeInteger(receipt.pid) && receipt.pid > 0;
          const validStartedAt =
            typeof receipt.startedAt === 'number' &&
            Number.isSafeInteger(receipt.startedAt) &&
            receipt.startedAt > 0;
          const validExitCode =
            receipt.exitCode === undefined ||
            receipt.exitCode === null ||
            (typeof receipt.exitCode === 'number' && Number.isSafeInteger(receipt.exitCode));
          const validReason =
            receipt.reason === undefined ||
            (typeof receipt.reason === 'string' && receipt.reason.length <= 128);
          if (!validPid || !validStartedAt || !validExitCode || !validReason) return null;
          const pid = receipt.pid as number;
          const startedAt = receipt.startedAt as number;
          if (record.pid !== null && (pid !== record.pid || startedAt !== record.startedAt))
            return null;
          await unlink(scriptPath).catch(() => {});
          const reason =
            typeof receipt.reason === 'string' && receipt.reason ? receipt.reason : undefined;
          return {
            exitCode: (receipt.exitCode as number | null | undefined) ?? null,
            treeExited: true,
            cleanupVerified: true,
            ...(reason ? { reason } : {}),
            pid,
            startedAt,
          };
        }
        if (receipt.phase === 'running' && receipt.verified !== true) {
          const identity = parseWindowsJobIdentity(record);
          if (
            record.pid !== null &&
            (receipt.pid !== record.pid || receipt.startedAt !== record.startedAt)
          )
            return null;
          if (receipt.controllerPid !== undefined) {
            if (!isWin32Pid(receipt.controllerPid)) return null;
            if (identity && receipt.controllerPid !== identity.controllerPid) return null;
          }
          let controllerCreationTime: string | undefined;
          if (receipt.controllerCreationTime !== undefined) {
            if (
              typeof receipt.controllerCreationTime !== 'string' ||
              !FILETIME_PATTERN.test(receipt.controllerCreationTime)
            )
              return null;
            controllerCreationTime = receipt.controllerCreationTime;
          }
          let childCreationTime: string | undefined;
          if (receipt.childCreationTime !== undefined) {
            if (
              typeof receipt.childCreationTime !== 'string' ||
              !FILETIME_PATTERN.test(receipt.childCreationTime)
            )
              return null;
            childCreationTime = receipt.childCreationTime;
          }
          // windows-job-v2 使用匿名不可继承 Job Object 并开启 KILL_ON_JOB_CLOSE；
          // 写出 running 回执说明纳管已生效，只读核实控制器与目标子进程均已退出即可确认内核已收掉作业树。
          if (
            record.status === 'unknown' &&
            identity &&
            (WINDOWS || Boolean(options.probeWindowsProcess))
          ) {
            const [controllerState, childState] = await Promise.all([
              probeProcess(identity.controllerPid),
              probeProcess(identity.commandPid),
            ]);
            const controllerGone = isWindowsProcessGone(
              controllerState,
              controllerCreationTime,
              record.startedAt,
            );
            const childGone = isWindowsProcessGone(childState, childCreationTime, record.startedAt);
            if (controllerGone && childGone) {
              await unlink(scriptPath).catch(() => {});
              return {
                exitCode: null,
                treeExited: true,
                cleanupVerified: true,
                reason: 'EXECUTION_UNKNOWN_CONTROLLER_EXITED',
              };
            }
          }
        }
      }
      if (
        record.status === 'unknown' &&
        (loaded.kind === 'missing' || loaded.receipt.verified !== true)
      ) {
        const bootedAt = await readBootTime();
        const receiptStartedAt =
          loaded.kind === 'valid' &&
          typeof loaded.receipt.startedAt === 'number' &&
          Number.isSafeInteger(loaded.receipt.startedAt) &&
          loaded.receipt.startedAt > 0
            ? loaded.receipt.startedAt
            : 0;
        if (
          bootedAt !== null &&
          Number.isSafeInteger(bootedAt) &&
          bootedAt > Math.max(record.startedAt, record.finishedAt ?? 0, receiptStartedAt) &&
          bootedAt <= Date.now()
        ) {
          await unlink(scriptPath).catch(() => {});
          return {
            exitCode: null,
            treeExited: true,
            cleanupVerified: true,
            reason: 'EXECUTION_UNKNOWN_AFTER_SYSTEM_RESTART',
            recovery: {
              kind: 'system-restart',
              bootedAt,
              verifiedAt: Date.now(),
              executionResult: 'unknown',
            },
          };
        }
      }
      return null;
    },
    async start(record, scope) {
      if (LINUX) {
        const env = commandEnvironment();
        const sandboxed = options.linux?.ready() === true;
        if (record.permissionMode !== 'full' && !sandboxed)
          // 受限档位不降级为普通执行。
          throw new CommandError('SANDBOX_SCOPE_UNVERIFIED', '命令沙箱尚未就绪');
        if (!sandboxed) return startProcessGroup(record, scope, env);
        const mode = record.permissionMode === 'full' ? 'full' : 'restricted';
        return startBwrapProcess(record, scope, {
          controlDirectory: options.controlDirectory,
          bwrap: options.linux!.bwrap,
          environment: env,
          mode,
          proxy: mode === 'restricted' && scope.domains?.length ? await proxyResources() : null,
        });
      }
      // 未实测的原生隔离/进程组组合不开放，不以普通执行替代。
      if (!WINDOWS)
        throw new CommandError('PLATFORM_UNVERIFIED', '当前平台的命令隔离与进程树停止尚未验收');
      let executable = record.shell.file,
        args = [...record.shell.args, commandText(record)];
      const env = commandEnvironment();
      const cleanup = async () => true;
      if (record.permissionMode !== 'full') {
        if (record.policyVersion?.startsWith('windows-acl:')) {
          if (!options.windowsAcl || (options.windowsAcl.ready && !options.windowsAcl.ready()))
            throw new CommandError('SANDBOX_SCOPE_UNVERIFIED', '命令沙箱尚未就绪');
          return startWindowsAclProcess(record, scope, {
            controlDirectory: options.controlDirectory,
            hostPath: options.windowsAcl.hostPath,
            environment: env,
          });
        }
        if (!options.mxc || (options.mxc.ready && !options.mxc.ready()))
          throw new CommandError('SANDBOX_SCOPE_UNVERIFIED', '命令沙箱尚未就绪');
        const helper = options.mxc.srtHelper;
        const srtHelper = typeof helper === 'function' ? await helper() : helper;
        return startMxcProcess(record, scope, {
          ...options.mxc,
          srtHelper,
          controlDirectory: options.controlDirectory,
          environment: env,
        });
      }
      if (scope.signal.aborted) {
        await cleanup();
        throw new CommandError('COMMAND_CANCELLED');
      }
      if (record.shell.dialect === 'cmd') {
        const resources =
          options.nativeResources ??
          (options.mxc ? join(options.mxc.resources, '..', 'command-native') : undefined);
        if (!resources) throw new CommandError('COMMAND_NATIVE_RESOURCES_INVALID');
        executable = await consoleLauncher(resources);
        args = [record.shell.file, windowsCommandLine(record.shell.file, args, true)];
      }
      const statusPath = join(options.controlDirectory, `${record.executionId}.json`);
      const scriptPath = join(options.controlDirectory, `${record.executionId}.ps1`);
      const helper = join(
        process.env['SystemRoot'] ?? 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      );
      const script = windowsJobScript(
        executable,
        args,
        record.cwd,
        statusPath,
        false,
        record.deadlineAt === null ? 0 : record.deadlineAt - record.startedAt,
      );
      await writeFile(scriptPath, script, { flag: 'wx', mode: 0o600 });
      const child = spawn(
        helper,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', scriptPath],
        { cwd: record.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      child.stdin.on('error', () => {});
      const ended = Promise.withResolvers<{
        exitCode: number | null;
        treeExited: boolean;
        reason?: string;
      }>();
      let closed = false;
      child.once('error', () => {
        closed = true;
        ended.resolve({ exitCode: null, treeExited: false });
      });
      child.once('close', (code) => {
        void (async () => {
          closed = true;
          let treeExited = false;
          let actual = code;
          let reason: string | undefined;
          try {
            const status = JSON.parse(await readFile(statusPath, 'utf8')) as {
              verified?: boolean;
              exitCode?: number;
              started?: boolean;
              reason?: string;
            };
            treeExited = status.verified === true;
            actual = status.exitCode ?? code;
            reason = status.reason || undefined;
          } catch {
            /* 无回执不能证明进程树已经停止。 */
          }
          ended.resolve({ exitCode: actual, treeExited, ...(reason ? { reason } : {}) });
        })();
      });
      // 预留错误处理器在等待 spawn 之前，避免 spawn 失败成为未捕获异常。
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      }).catch(async (error) => {
        await cleanup();
        throw error;
      });
      let startedAt = Date.now();
      let received = false;
      let commandPid = 0;
      let failedBeforeStart = false;
      let failureDetail = '';
      const stopOnAbort = () => {
        if (!child.stdin.writableEnded) child.stdin.end('stop\n');
      };
      scope.signal.addEventListener('abort', stopOnAbort, { once: true });
      try {
        for (let attempt = 0; attempt < 400; attempt++) {
          if (scope.signal.aborted) stopOnAbort();
          try {
            const receipt = JSON.parse(await readFile(statusPath, 'utf8'));
            if (
              (receipt.phase === 'running' || receipt.phase === 'finished') &&
              receipt.startedAt &&
              Number.isSafeInteger(receipt.pid) &&
              receipt.pid > 0
            ) {
              startedAt = receipt.startedAt;
              commandPid = receipt.pid;
              received = true;
              break;
            }
            if (receipt.phase === 'failed') {
              failedBeforeStart = receipt.started === false;
              if (
                typeof receipt.errorStep === 'string' &&
                /^[A-Za-z]{1,64}$/.test(receipt.errorStep)
              ) {
                failureDetail = `（${receipt.errorStep}${Number.isInteger(receipt.errorCode) ? `，系统错误 ${receipt.errorCode}` : ''}）`;
              }
              break;
            }
          } catch {}
          if (closed) break;
          await delay(25);
        }
      } finally {
        scope.signal.removeEventListener('abort', stopOnAbort);
      }
      if (!received) {
        if (!child.stdin.writableEnded) child.stdin.end('stop\n');
        const proof = await Promise.race([ended.promise, delay(10000, undefined, { ref: false })]);
        await cleanup();
        if (proof !== undefined && proof.treeExited) {
          const finalLoaded = await readFullReceipt(options.controlDirectory, record);
          const confirmedUnstarted =
            finalLoaded.kind === 'valid' &&
            finalLoaded.receipt.phase === 'failed' &&
            finalLoaded.receipt.started === false &&
            finalLoaded.receipt.verified === true;
          if (confirmedUnstarted || (failedBeforeStart && finalLoaded.kind !== 'mismatch')) {
            if (!failureDetail && finalLoaded.kind === 'valid')
              failureDetail = formatFullFailureDetail(finalLoaded.receipt);
            await unlink(scriptPath).catch(() => {});
            if (scope.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
            throw new CommandError('SPAWN_FAILED', `原生执行器确认命令未能启动${failureDetail}`);
          }
        }
        throw new CommandError('SPAWN_UNCONFIRMED', '命令启动或进程树状态未能确认，请核对执行记录');
      }
      return {
        startedAt,
        pid: commandPid,
        identity: `windows-job:${child.pid}:${commandPid}:${startedAt}:${record.logVersion}`,
        stdout: child.stdout,
        stderr: child.stderr,
        ended: ended.promise,
        async stop() {
          if (closed) return;
          if (!child.stdin.writableEnded) child.stdin.end('stop\n');
          const confirmed = await Promise.race([
            ended.promise.then(() => true),
            delay(10_000, false, { ref: false }),
          ]);
          if (!confirmed) child.kill();
        },
        async cleanup() {
          const result = await cleanup();
          await unlink(scriptPath).catch(() => {});
          return result;
        },
      };
    },
  };
}
