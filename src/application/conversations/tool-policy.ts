import { relative, isAbsolute } from 'node:path';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution, ToolExecutionPolicy } from '../../harness/ports/tool-store.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { CommandError, type ShellSnapshot } from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';

export function permissionModeFor(
  run: RunRecord,
  session: Awaited<ReturnType<ConversationStore['getSession']>>,
) {
  return (
    (session?.workspaceBoundAt != null ? session.permissionMode : run.permissionMode) ?? 'request'
  );
}

type PolicyStore = Pick<ConversationStore, 'getSession' | 'captureToolPolicy'>;
export type CommandPolicy = ToolExecutionPolicy & { shellSnapshot: ShellSnapshot };

export function requireShellSnapshot(snapshot: ShellSnapshot | null | undefined): ShellSnapshot {
  if (!snapshot)
    throw new CommandError('SHELL_UNAVAILABLE', '没有可用的命令解释器，请检查常规设置与权限档位');
  return snapshot;
}

export async function captureExecutionPolicy(
  store: PolicyStore,
  run: RunRecord,
  executionId: string,
  resolveShell?: (mode: PermissionMode) => Promise<ShellSnapshot | null | undefined>,
) {
  // 内置调用保留会话读取的原错误；插件写入口将整个捕获操作映射为存储错误。
  const session = await store.getSession(run.sessionId);
  const mode = permissionModeFor(run, session);
  const snapshot = resolveShell ? requireShellSnapshot(await resolveShell(mode)) : undefined;
  return confirmToolWrite(() =>
    store.captureToolPolicy({
      executionId,
      permissionMode: mode,
      ...(snapshot ? { shellSnapshot: snapshot } : {}),
    }),
  );
}

export async function captureBuiltinToolPolicy(
  store: PolicyStore,
  run: RunRecord,
  execution: ToolExecution,
  resolveCommandShell?: (mode: PermissionMode) => Promise<ShellSnapshot>,
) {
  const policy = await captureExecutionPolicy(
    store,
    run,
    execution.executionId,
    execution.name === 'shell'
      ? (resolveCommandShell ?? (async () => run.shellSnapshot))
      : undefined,
  );
  if (!policy)
    throw new CommandError(
      'COMMAND_POLICY_CHANGED',
      '权限档位刚刚发生变化，本次工具尚未执行，请按最新环境重新生成后续操作',
    );
  return policy;
}

export function isWithinGrant(root: string, path: string) {
  const child = relative(root, path);
  return (
    child === '' ||
    (!isAbsolute(child) && child !== '..' && !child.startsWith('..\\') && !child.startsWith('../'))
  );
}
