import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { CommandProcess } from '../../application/ports/command-process.ts';
import {
  COMMAND_STOP_GRACE_MS,
  CommandError,
  type CommandRecord,
  type CommandScope,
} from '../../shared/contracts/commands.ts';

// Linux 完全访问在 bwrap 不可用时的退回：独立进程组。程序可以用 setsid 或二次 fork 脱离进程组，
// 因此进程组退出不能证明所有后代已结束，清理状态一律保持未知（docs/commands/sandbox-linux-design.md §7.2）。

export const PROCESS_GROUP_NOTICE =
  '当前系统未安装可用的 bubblewrap，完全访问以进程组执行，停止与清理只覆盖进程组，脱离进程组的后台进程可能残留。';

export async function startProcessGroup(
  record: CommandRecord,
  scope: CommandScope,
  environment: NodeJS.ProcessEnv,
): Promise<CommandProcess> {
  if (scope.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
  const child = spawn(record.shell.file, [...record.shell.args, record.command], {
    cwd: record.cwd,
    env: environment,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  }).catch(() => {
    throw new CommandError('SPAWN_FAILED', '无法启动命令解释器，命令未运行');
  });
  const pid = child.pid!;
  const ended = new Promise<{ exitCode: number | null; treeExited: boolean }>((resolve) => {
    child.once('exit', (code) => resolve({ exitCode: code, treeExited: false }));
  });
  const group = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      /* 进程组已经为空。 */
    }
  };
  return {
    pid,
    startedAt: Date.now(),
    identity: `process-group:${pid}:${record.logVersion}`,
    stdout: child.stdout!,
    stderr: child.stderr!,
    ended,
    async stop() {
      group('SIGTERM');
      const settled = await Promise.race([
        ended.then(() => true),
        delay(COMMAND_STOP_GRACE_MS, false, { ref: false }),
      ]);
      if (!settled) group('SIGKILL');
    },
    async cleanup() {
      group('SIGKILL');
      return false;
    },
  };
}
