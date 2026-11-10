import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import {
  CommandError,
  shellInputSchema,
  type ShellSnapshot,
  type ShellInput,
} from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import { isWithinGrant } from '../../infrastructure/filesystem/workspace-path.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ApproveTarget } from './tool-approval.ts';
import { type CommandPolicy, permissionModeFor, requireShellSnapshot } from './tool-policy.ts';

/** 设备时间提示：模型没有时钟，用它对齐“今天/明天”等相对时间表达。 */
function deviceTimeNotice(): ModelMessage {
  const now = new Date();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // en-CA 日期格式为 YYYY-MM-DD；en-GB 时刻为 24 小时制 HH:mm:ss。
  const date = now.toLocaleDateString('en-CA', { timeZone });
  const clock = now.toLocaleTimeString('en-GB', { timeZone, hour12: false });
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone }).format(now);
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absMinutes = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(absMinutes / 60)).padStart(2, '0')}:${String(absMinutes % 60).padStart(2, '0')}`;
  return {
    role: 'user',
    content: `Runtime notice (not from the user): Current device time is ${date} ${weekday} ${clock}, time zone ${timeZone} (UTC${offset}). Treat this as the reference for relative expressions like "today" or "tomorrow".`,
  };
}

async function commandGrants(
  store: Pick<ConversationStore, 'listRunScopes'>,
  runId: string,
  root: string,
  cwd: string,
  access: ShellInput['access'],
  full: boolean,
  approve: ApproveTarget,
) {
  const scopes = await store.listRunScopes(runId);
  const directories = [
    ...(access?.directories ?? []),
    ...(!isWithinGrant(root, cwd) ? [{ path: cwd, mode: 'write' as const }] : []),
  ];
  for (const entry of directories) {
    const path = await realpath(resolve(root, entry.path));
    if (!(await stat(path)).isDirectory())
      throw new CommandError('INVALID_SCOPE', '额外授权必须指向现有目录');
    if (
      !full &&
      !isWithinGrant(root, path) &&
      !scopes.some(
        (s) =>
          s.kind === 'directory' &&
          isWithinGrant(s.path, path) &&
          (s.accessMode === 'write' || entry.mode === 'read'),
      )
    ) {
      await approve({ path, automatic: false, kind: 'directory', accessMode: entry.mode });
      scopes.push({ path, kind: 'directory', accessMode: entry.mode });
    }
  }
  for (const domain of access?.domains ?? []) {
    if (!full && !scopes.some((s) => s.kind === 'domain' && s.path === domain)) {
      await approve({ path: domain, automatic: false, kind: 'domain' });
      scopes.push({ path: domain, kind: 'domain', accessMode: 'read' });
    }
  }
  return scopes;
}

export function createCommandAuthorization(
  store: Pick<ConversationStore, 'getSession' | 'listRunScopes'>,
  assertCommandMode?: (mode: PermissionMode) => void,
  resolveCommandShell?: (mode: PermissionMode) => Promise<ShellSnapshot>,
) {
  const commandShells = new Map<string, ShellSnapshot>();
  return {
    async modelContext(run: RunRecord): Promise<readonly ModelMessage[]> {
      // 时间不依赖命令能力，即使没有 shell 也始终注入。
      const timeNotice = deviceTimeNotice();
      if (!resolveCommandShell || !modeAllowsTool(run.conversationMode ?? 'work', 'shell'))
        return [timeNotice];
      const session = await confirmToolWrite(() => store.getSession(run.sessionId));
      const mode = permissionModeFor(run, session);
      try {
        const shell = await resolveCommandShell(mode);
        commandShells.set(run.runId, shell);
        return [
          timeNotice,
          {
            role: 'user',
            content: `Runtime notice (not from the user): Current command environment for the next tool calls: ${shell.name} (${shell.dialect}, ${shell.version}); permission mode: ${mode}. Use this dialect when generating commands. Windows Bash requires full permission. Already admitted commands and pending approvals keep their captured policy. Do not change permissions or reuse old-dialect scripts.`,
          },
        ];
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        commandShells.delete(run.runId);
        return [
          timeNotice,
          {
            role: 'user',
            content: `Runtime notice (not from the user): Commands are currently unavailable in permission mode ${mode}: ${error.code}. Continue without shell if possible; do not bypass the restriction, install a shell, or elevate permissions yourself.`,
          },
        ];
      }
    },
    async authorize(
      run: RunRecord,
      raw: unknown,
      base: ToolScope,
      policy: CommandPolicy,
      approve: ApproveTarget,
    ): Promise<ToolScope> {
      const expected = commandShells.get(run.runId) ?? run.shellSnapshot;
      const actual = requireShellSnapshot(policy.shellSnapshot);
      commandShells.set(run.runId, actual);
      if (
        !expected ||
        expected.id !== actual.id ||
        expected.dialect !== actual.dialect ||
        expected.version !== actual.version ||
        expected.file !== actual.file ||
        JSON.stringify(expected.args) !== JSON.stringify(actual.args)
      )
        throw new CommandError(
          'SHELL_ENVIRONMENT_CHANGED',
          `本次命令尚未执行。用户切换权限或终端后，当前解释器为 ${actual.name}（${actual.dialect}，${actual.version}），权限为 ${policy.permissionMode}。请按此实际方言重新生成命令，不要原样重放旧解释器脚本，也不要自行提高权限。`,
        );
      assertCommandMode?.(policy.permissionMode ?? 'request');
      const input = shellInputSchema.parse(raw);
      if (input.shell && input.shell !== 'auto' && input.shell !== actual.dialect)
        throw new CommandError(
          'SHELL_SELECTION_MISMATCH',
          `本轮已选择 ${actual.name}（${actual.dialect}），不能改用 ${input.shell}；请按所选命令行编写命令并省略 shell 参数`,
        );
      const root = await realpath(base.workspaceRoot);
      const cwd = await realpath(resolve(root, input.cwd ?? '.'));
      if (!(await stat(cwd)).isDirectory())
        throw new CommandError('INVALID_CWD', '命令工作目录必须存在且为目录');
      const full = policy.permissionMode === 'full';
      const scopes = await commandGrants(store, run.runId, root, cwd, input.access, full, approve);
      const hasTemporaryGrants = !full && scopes.some((scope) => scope.kind !== 'browser');
      if (input.run_in_background && hasTemporaryGrants)
        throw new CommandError(
          'BACKGROUND_SCOPE_UNSUPPORTED',
          '本次运行存在临时目录或网络授权，请以前台方式执行；后台任务不能延长临时授权',
        );
      await approve({ path: cwd, automatic: policy.permissionMode !== 'request', kind: 'command' });
      return {
        ...base,
        permissionMode: policy.permissionMode,
        shellSnapshot: actual,
        hasTemporaryGrants,
        readPaths: scopes
          .filter((s) => s.kind === 'file' || s.kind === 'directory')
          .map((s) => s.path),
        writePaths: scopes
          .filter((s) => s.kind === 'directory' && s.accessMode === 'write')
          .map((s) => s.path),
        domains: scopes.filter((s) => s.kind === 'domain').map((s) => s.path),
      };
    },
    release(runId: string) {
      commandShells.delete(runId);
    },
  };
}
