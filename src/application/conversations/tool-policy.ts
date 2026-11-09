import { relative, isAbsolute } from 'node:path';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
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

export async function captureBuiltinToolPolicy(
  store: Pick<ConversationStore, 'getSession' | 'captureToolPolicy'>,
  run: RunRecord,
  execution: ToolExecution,
  resolveCommandShell?: (mode: PermissionMode) => Promise<ShellSnapshot>,
) {
  const session = await store.getSession(run.sessionId);
  const mode = permissionModeFor(run, session);
  const snapshot =
    execution.name === 'shell'
      ? await (resolveCommandShell?.(mode) ?? Promise.resolve(run.shellSnapshot ?? undefined))
      : undefined;
  if (execution.name === 'shell' && !snapshot)
    throw new CommandError('SHELL_UNAVAILABLE', '没有可用的命令解释器，请检查常规设置与权限档位');
  const policy = await confirmToolWrite(() =>
    store.captureToolPolicy({
      executionId: execution.executionId,
      permissionMode: mode,
      ...(snapshot ? { shellSnapshot: snapshot } : {}),
    }),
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
