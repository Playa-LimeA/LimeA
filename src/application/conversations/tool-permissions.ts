import { isPluginToolName } from '../../shared/contracts/tools/plugin.ts';
import { isKnowledgeTool } from '../../shared/contracts/tools/knowledge.ts';
import { BrowserError, isBrowserTool, type BrowserInput } from '../../shared/contracts/browser.ts';
import type { BuiltinToolInput } from '../../shared/contracts/tools/tool.ts';
import { AskError } from '../../shared/contracts/tools/ask.ts';
import { randomUUID } from 'node:crypto';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import type { ModelMessage } from 'ai';
import { realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import {
  CommandError,
  shellInputSchema,
  type ShellSnapshot,
} from '../../shared/contracts/commands.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import { resolveSearchTarget } from '../../infrastructure/filesystem/search-path.ts';
import {
  resolveWorkspaceFile,
  resolveWorkspaceTarget,
} from '../../infrastructure/filesystem/workspace-path.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { resolveConnectionToolWrite } from '../../infrastructure/connections/connection-operations.ts';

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

export function createToolPermissions(
  store: ConversationStore,
  assertCommandMode?: (mode: 'request' | 'auto' | 'full') => void,
  resolveCommandShell?: (mode: 'request' | 'auto' | 'full') => Promise<ShellSnapshot>,
  resolveImagePath?: (referenceId: string, sessionId: string) => Promise<string>,
  browserTarget?: (sessionId: string, input: BrowserInput) => Promise<string[]>,
  knowledge?: Pick<
    ReturnType<typeof import('../knowledge/knowledge-service.ts').createKnowledgeService>,
    'authorize'
  >,
) {
  const waiting = new Map<string, () => void>();
  const grants = new Map<string, Set<string>>();
  const commandShells = new Map<string, ShellSnapshot>();
  const inside = (root: string, path: string) => {
    const child = relative(root, path);
    return (
      child === '' ||
      (!isAbsolute(child) &&
        child !== '..' &&
        !child.startsWith('..\\') &&
        !child.startsWith('../'))
    );
  };
  async function approve(
    execution: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
    path: string,
    automatic: boolean,
    kind: NonNullable<ToolApproval['kind']> = 'file',
    accessMode: 'read' | 'write' = 'read',
  ) {
    if (signal.aborted && isBrowserTool(execution.name))
      throw new BrowserError('browser-approval-cancelled');
    if (signal.aborted)
      throw new FileReadError(
        execution.name === 'WebFetch'
          ? 'web-fetch-cancelled'
          : execution.name === 'Glob' || execution.name === 'Grep' || execution.name === 'WebSearch'
            ? 'search-cancelled'
            : accessMode === 'write'
              ? 'file-write-cancelled'
              : 'read-cancelled',
      );
    const approvalId = randomUUID();
    const notification = Promise.withResolvers<void>();
    waiting.set(approvalId, notification.resolve);
    const abort = () => notification.resolve();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const approval = await confirmToolWrite(() =>
        store.createApproval({
          approvalId,
          executionId: execution.executionId,
          path,
          inputJson: JSON.stringify(execution.input),
          automatic,
          kind,
          accessMode,
        }),
      );
      if (approval.status === 'pending' && !signal.aborted) {
        await onPending();
        await notification.promise;
      }
      if (signal.aborted && isBrowserTool(execution.name))
        throw new BrowserError('browser-approval-cancelled');
      if (signal.aborted)
        throw new FileReadError(
          execution.name === 'WebFetch'
            ? 'web-fetch-cancelled'
            : execution.name === 'Glob' ||
                execution.name === 'Grep' ||
                execution.name === 'WebSearch'
              ? 'search-cancelled'
              : accessMode === 'write'
                ? 'file-write-cancelled'
                : 'read-cancelled',
        );
      const saved = await confirmToolWrite(() => store.getApproval(approval.request.approvalId));
      if (
        saved?.status !== 'approved' ||
        saved.path !== path ||
        saved.inputJson !== JSON.stringify(execution.input)
      ) {
        if (kind === 'connection-write')
          throw new FileReadError(
            'connection-write-denied',
            '本次插件操作未获批准，不要更换工具重试同一操作。',
          );
        if (isBrowserTool(execution.name)) throw new BrowserError('browser-approval-denied');
        throw new FileReadError(
          execution.name === 'WebFetch'
            ? 'web-fetch-approval-denied'
            : execution.name === 'Glob' ||
                execution.name === 'Grep' ||
                execution.name === 'WebSearch'
              ? 'search-approval-denied'
              : accessMode === 'write'
                ? 'file-write-approval-denied'
                : 'read-approval-denied',
        );
      }
    } finally {
      waiting.delete(approvalId);
      signal.removeEventListener('abort', abort);
    }
  }
  async function authorizeWrite(
    run: RunRecord,
    execution: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
    target: string,
  ): Promise<ToolScope> {
    const session = await confirmToolWrite(() => store.getSession(run.sessionId));
    const mode =
      (session?.workspaceBoundAt != null ? session.permissionMode : run.permissionMode) ??
      'request';
    const policy = await confirmToolWrite(() =>
      store.captureToolPolicy({ executionId: execution.executionId, permissionMode: mode }),
    );
    if (!policy)
      throw new FileReadError('connection-write-denied', '会话权限已变化，本次操作未执行。');
    await approve(
      execution,
      signal,
      onPending,
      target,
      policy.permissionMode !== 'request',
      'connection-write',
      'write',
    );
    return { workspaceRoot: run.workspaceRoot ?? '', sessionId: run.sessionId, signal };
  }
  return {
    async authorizePluginWrite(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope> {
      return authorizeWrite(run, execution, signal, onPending, execution.name);
    },
    /**
     * 只读与只写插件自身存储的工具：尽力留下策略快照，失败不阻断执行。
     * 写工具仍走 authorizeWrite，保持强制的档位与审批语义。
     */
    async capturePluginPolicy(run: RunRecord, execution: ToolExecution): Promise<void> {
      try {
        const session = await confirmToolWrite(() => store.getSession(run.sessionId));
        const mode =
          (session?.workspaceBoundAt != null ? session.permissionMode : run.permissionMode) ??
          'request';
        await confirmToolWrite(() =>
          store.captureToolPolicy({ executionId: execution.executionId, permissionMode: mode }),
        );
      } catch {
        // 竞态下拿不到策略快照时保持原执行结果，只读工具不因此失败。
      }
    },
    async authorizeConnectionWrite(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope> {
      let operation;
      try {
        operation = resolveConnectionToolWrite(execution.name, execution.input);
      } catch {
        throw new FileReadError(
          'connection-invalid-write',
          '请求尚未发送。请使用声明的操作和参数。',
        );
      }
      return authorizeWrite(
        run,
        execution,
        signal,
        onPending,
        `${operation.method} ${operation.path}`,
      );
    },
    async modelContext(run: RunRecord): Promise<readonly ModelMessage[]> {
      // 时间不依赖命令能力，即使没有 shell 也始终注入。
      const timeNotice = deviceTimeNotice();
      if (!resolveCommandShell || !modeAllowsTool(run.conversationMode ?? 'work', 'shell'))
        return [timeNotice];
      const session = await confirmToolWrite(() => store.getSession(run.sessionId));
      const mode =
        (session?.workspaceBoundAt != null ? session.permissionMode : run.permissionMode) ??
        'request';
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
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope> {
      // sessionId 给只写会话状态的工具（Todo）用：它们不碰磁盘，必须知道写哪个会话。
      const base = { workspaceRoot: run.workspaceRoot!, signal, sessionId: run.sessionId };
      if (signal.aborted && isBrowserTool(execution.name))
        throw new BrowserError('browser-approval-cancelled');
      if (signal.aborted && (execution.name === 'Ask' || execution.name === 'PopQuiz'))
        throw new AskError('ask-cancelled');
      if (signal.aborted)
        throw new FileReadError(
          execution.name === 'Glob' || execution.name === 'Grep'
            ? 'search-cancelled'
            : 'read-cancelled',
        );
      if (!execution.input || isPluginToolName(execution.name))
        throw new FileReadError('read-invalid-input');
      const builtinInput = execution.input as BuiltinToolInput;
      // 这几个工具不碰工作区：Ask 只是提问，job 是查询后台任务，Skill 只读技能包，
      // Todo 只写会话内的待办列表，Automation 只写定时任务定义（管理页可见可删）。
      // 放行时不写审批行，避免每次留一条无用记录。
      if (
        execution.name === 'Ask' ||
        execution.name === 'PopQuiz' ||
        execution.name === 'job' ||
        execution.name === 'Skill' ||
        execution.name === 'Todo' ||
        execution.name === 'ContextArchive' ||
        execution.name === 'Automation'
      )
        return base;
      const session = await store.getSession(run.sessionId);
      const mode =
        (session?.workspaceBoundAt != null ? session.permissionMode : run.permissionMode) ??
        'request';
      const snapshot =
        execution.name === 'shell'
          ? await (resolveCommandShell?.(mode) ?? Promise.resolve(run.shellSnapshot ?? undefined))
          : undefined;
      if (execution.name === 'shell' && !snapshot)
        throw new CommandError(
          'SHELL_UNAVAILABLE',
          '没有可用的命令解释器，请检查常规设置与权限档位',
        );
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
      const expectedShell = commandShells.get(run.runId) ?? run.shellSnapshot;
      run = {
        ...run,
        permissionMode: policy.permissionMode,
        ...(policy.shellSnapshot ? { shellSnapshot: policy.shellSnapshot } : {}),
      };
      if (isKnowledgeTool(execution.name)) {
        if (!knowledge) throw new FileReadError('knowledge-unavailable');
        return knowledge.authorize(run, execution, signal, (path, automatic, kind, access) =>
          approve(execution, signal, onPending, path, automatic, kind, access),
        );
      }
      if (execution.name === 'shell') {
        const expected = expectedShell;
        const actual = policy.shellSnapshot!;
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
        assertCommandMode?.(run.permissionMode ?? 'request');
        const input = shellInputSchema.parse(builtinInput);
        if (
          input.shell &&
          input.shell !== 'auto' &&
          run.shellSnapshot &&
          input.shell !== run.shellSnapshot.dialect
        )
          throw new CommandError(
            'SHELL_SELECTION_MISMATCH',
            `本轮已选择 ${run.shellSnapshot.name}（${run.shellSnapshot.dialect}），不能改用 ${input.shell}；请按所选命令行编写命令并省略 shell 参数`,
          );
        const root = await realpath(base.workspaceRoot);
        const cwd = await realpath(resolve(root, input.cwd ?? '.'));
        if (!(await stat(cwd)).isDirectory())
          throw new CommandError('INVALID_CWD', '命令工作目录必须存在且为目录');
        const scopes = await store.listRunScopes(run.runId);
        const full = run.permissionMode === 'full';
        const directories = [
          ...(input.access?.directories ?? []),
          ...(!inside(root, cwd) ? [{ path: cwd, mode: 'write' as const }] : []),
        ];
        for (const entry of directories) {
          const path = await realpath(resolve(root, entry.path));
          if (!(await stat(path)).isDirectory())
            throw new CommandError('INVALID_SCOPE', '额外授权必须指向现有目录');
          if (
            !full &&
            !inside(root, path) &&
            !scopes.some(
              (s) =>
                s.kind === 'directory' &&
                inside(s.path, path) &&
                (s.accessMode === 'write' || entry.mode === 'read'),
            )
          ) {
            await approve(execution, signal, onPending, path, false, 'directory', entry.mode);
            scopes.push({ path, kind: 'directory', accessMode: entry.mode });
          }
        }
        for (const domain of input.access?.domains ?? []) {
          if (!full && !scopes.some((s) => s.kind === 'domain' && s.path === domain)) {
            await approve(execution, signal, onPending, domain, false, 'domain');
            scopes.push({ path: domain, kind: 'domain', accessMode: 'read' });
          }
        }
        const hasTemporaryGrants = !full && scopes.some((scope) => scope.kind !== 'browser');
        if (input.run_in_background && hasTemporaryGrants)
          throw new CommandError(
            'BACKGROUND_SCOPE_UNSUPPORTED',
            '本次运行存在临时目录或网络授权，请以前台方式执行；后台任务不能延长临时授权',
          );
        await approve(
          execution,
          signal,
          onPending,
          cwd,
          run.permissionMode !== 'request',
          'command',
        );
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
      }
      if (execution.name === 'WebSearch') {
        const plan = run.searchPlan;
        if (plan?.mode !== 'external') throw new FileReadError('search-source-unavailable');
        const origin = new URL(plan.publicConfig.endpoint).origin;
        const scopes = await store.listRunScopes(run.runId);
        const full = policy.permissionMode === 'full';
        if (!full && !scopes.some((s) => s.kind === 'domain' && s.path === origin))
          await approve(execution, signal, onPending, origin, false, 'domain');
        return {
          ...base,
          searchPlan: plan,
          ...(plan.language ? { searchLanguage: plan.language } : {}),
          approvedWebOrigin: origin,
          permissionMode: policy.permissionMode,
          ...(full ? { fullAccess: true } : {}),
        };
      }
      if (isBrowserTool(execution.name)) {
        if (!browserTarget) throw new Error('browser-unavailable');
        const origins = await browserTarget(run.sessionId, builtinInput as BrowserInput);
        const full = policy.permissionMode === 'full';
        const scopes = await store.listRunScopes(run.runId);
        for (const origin of origins) {
          if (!full && !scopes.some((s) => s.kind === 'browser' && s.path === origin))
            await approve(execution, signal, onPending, origin, false, 'browser');
        }
        const mutation =
          execution.name === 'BrowserAct' ||
          (execution.name === 'BrowserNavigate' &&
            'action' in builtinInput &&
            builtinInput.action !== 'goto');
        if (mutation && !full) {
          if (!origins.length) throw new Error('browser-page-origin-required');
          for (const origin of origins) {
            const automatic =
              policy.permissionMode === 'auto' &&
              scopes.some(
                (s) => s.kind === 'browser' && s.path === origin && s.accessMode === 'write',
              );
            await approve(execution, signal, onPending, origin, automatic, 'browser', 'write');
          }
        }
        const updated = await store.listRunScopes(run.runId);
        return {
          ...base,
          permissionMode: policy.permissionMode,
          ...(full ? { fullAccess: true } : {}),
          browserOrigins: [
            ...new Set([
              ...origins,
              ...updated.filter((s) => s.kind === 'browser').map((s) => s.path),
            ]),
          ],
          browserInteractive: mutation,
        };
      }
      if (execution.name === 'WebFetch') {
        if (!('url' in builtinInput) || !builtinInput.url)
          throw new FileReadError('web-fetch-invalid-url');
        let origin: string;
        try {
          const url = new URL(builtinInput.url);
          if (
            (url.protocol !== 'http:' && url.protocol !== 'https:') ||
            !url.hostname ||
            url.username ||
            url.password
          )
            throw new Error('invalid-url');
          origin = url.origin;
        } catch {
          throw new FileReadError('web-fetch-invalid-url');
        }
        const full = policy.permissionMode === 'full';
        const scopes = await store.listRunScopes(run.runId);
        const alreadyApproved = scopes.some(
          (scope) => scope.kind === 'domain' && scope.path === origin,
        );
        if (!full && !alreadyApproved)
          await approve(execution, signal, onPending, origin, false, 'domain');
        return {
          ...base,
          permissionMode: policy.permissionMode,
          ...(full ? { fullAccess: true } : {}),
          approvedWebOrigin: origin,
        };
      }
      if (execution.name === 'Glob' || execution.name === 'Grep') {
        if (!('pattern' in builtinInput)) throw new FileSearchError('search-invalid-pattern');
        const inputPath = builtinInput.path ?? '.';
        const target = await resolveSearchTarget(
          inputPath,
          { ...base, fullAccess: true },
          execution.name === 'Glob',
        );
        let automatic = run.permissionMode === 'full';
        if (!automatic) {
          try {
            await resolveSearchTarget(inputPath, base, execution.name === 'Glob');
            automatic = true;
          } catch (error) {
            if (!(error instanceof FileSearchError) || error.code !== 'search-path-denied')
              throw error;
            const scopes = await store.listRunScopes(run.runId);
            automatic = scopes.some((scope) =>
              scope.kind === 'directory'
                ? inside(scope.path, target.path)
                : scope.kind === 'file' && scope.path === target.path && target.kind === 'file',
            );
          }
        }
        await approve(execution, signal, onPending, target.path, automatic, target.kind, 'read');
        return {
          ...base,
          approvedSearchPath: target.path,
          ...(run.permissionMode === 'full' ? { fullAccess: true } : {}),
        };
      }
      const imageReference =
        execution.name === 'ReadImage' && 'image_ref_id' in builtinInput
          ? builtinInput.image_ref_id
          : undefined;
      const filePath =
        imageReference && resolveImagePath
          ? await resolveImagePath(imageReference, run.sessionId)
          : 'file_path' in builtinInput
            ? builtinInput.file_path
            : undefined;
      if (!filePath) throw new FileReadError('read-invalid-input');
      const isMutation = execution.name === 'Edit' || execution.name === 'Write';
      let automatic = run.permissionMode === 'full';
      let path: string;
      if (isMutation) {
        if (automatic) {
          path = (
            await resolveWorkspaceTarget(base.workspaceRoot, filePath, {
              fullAccess: true,
            })
          ).path;
        } else
          try {
            path = (await resolveWorkspaceTarget(base.workspaceRoot, filePath)).path;
            automatic = run.permissionMode !== 'request';
          } catch (error) {
            if (!(error instanceof FileReadError) || error.code !== 'file-write-path-denied')
              throw error;
            path = (
              await resolveWorkspaceTarget(base.workspaceRoot, filePath, {
                fullAccess: true,
              })
            ).path;
            const scopes = await store.listRunScopes(run.runId);
            const grantKey = `write:${path}`;
            automatic =
              (grants.get(run.runId)?.has(grantKey) ?? false) ||
              scopes.some(
                (scope) =>
                  scope.accessMode === 'write' &&
                  ((scope.kind === 'file' && scope.path === path) ||
                    (scope.kind === 'directory' && inside(scope.path, path))),
              );
          }
      } else if (automatic)
        path = await resolveWorkspaceFile(base.workspaceRoot, filePath, {
          fullAccess: true,
        });
      else
        try {
          path = await resolveWorkspaceFile(base.workspaceRoot, filePath);
          automatic = true;
        } catch (error) {
          if (!(error instanceof FileReadError) || error.code !== 'read-path-denied') throw error;
          path = await resolveWorkspaceFile(base.workspaceRoot, filePath, {
            fullAccess: true,
          });
          const scopes = await store.listRunScopes(run.runId);
          automatic =
            (grants.get(run.runId)?.has(`read:${path}`) ?? false) ||
            scopes.some((scope) => scope.kind === 'directory' && inside(scope.path, path));
        }
      const latestReadSnapshot = isMutation
        ? await confirmToolWrite(() =>
            store.getLatestReadSnapshot({ sessionId: run.sessionId, filePath: path }),
          )
        : undefined;
      if (execution.name === 'Edit' && !latestReadSnapshot)
        throw new FileReadError('file-read-required');
      await approve(
        execution,
        signal,
        onPending,
        path,
        automatic,
        'file',
        isMutation ? 'write' : 'read',
      );
      const allowed = grants.get(run.runId) ?? new Set<string>();
      allowed.add(`${isMutation ? 'write' : 'read'}:${path}`);
      grants.set(run.runId, allowed);
      return {
        ...base,
        approvedFile: path,
        ...(isMutation && latestReadSnapshot !== undefined ? { latestReadSnapshot } : {}),
        ...(run.permissionMode === 'full' ? { fullAccess: true } : { allowedFiles: [path] }),
      };
    },
    async getPendingApproval(approvalId: string) {
      if (!waiting.has(approvalId)) throw new FileReadError('approval-expired');
      const approval = await confirmToolWrite(() => store.getApproval(approvalId));
      if (!approval || approval.status !== 'pending') throw new FileReadError('approval-expired');
      return approval;
    },
    async decide(input: { approvalId: string; approved: boolean }) {
      if (!waiting.has(input.approvalId)) throw new FileReadError('approval-expired');
      const result = await store.decideApproval(input);
      waiting.get(input.approvalId)?.();
      return result;
    },
    release(runId: string) {
      grants.delete(runId);
      commandShells.delete(runId);
    },
  };
}
