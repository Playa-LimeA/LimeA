import { createCommandAuthorization } from './command-authorization.ts';
import { type ApproveTarget, createToolApprovals } from './tool-approval.ts';
import { captureBuiltinToolPolicy, permissionModeFor } from './tool-policy.ts';
import { isPluginToolName } from '../../shared/contracts/tools/plugin.ts';
import { isKnowledgeTool } from '../../shared/contracts/tools/knowledge.ts';
import { BrowserError, isBrowserTool, type BrowserInput } from '../../shared/contracts/browser.ts';
import type { BuiltinToolInput, ToolName } from '../../shared/contracts/tools/tool.ts';
import { AskError } from '../../shared/contracts/tools/ask.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { createFileAuthorization, authorizeFileSearch } from './file-authorization.ts';
import {
  authorizeWebSearch,
  authorizeWebFetch,
  authorizeBrowser,
} from './network-authorization.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { resolveConnectionToolWrite } from '../../infrastructure/connections/connection-operations.ts';

const toolsUsingBaseScope: ReadonlySet<ToolName> = new Set([
  'Ask',
  'PopQuiz',
  'job',
  'Skill',
  'Todo',
  'ContextArchive',
  'Automation',
]);

function builtinAuthorizationInput(
  execution: ToolExecution,
  signal: AbortSignal,
): BuiltinToolInput {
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
  return execution.input as BuiltinToolInput;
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
  const approvals = createToolApprovals(store);
  const { approve } = approvals;
  const files = createFileAuthorization(store, resolveImagePath);
  const commands = createCommandAuthorization(store, assertCommandMode, resolveCommandShell);
  async function authorizeWrite(
    run: RunRecord,
    execution: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
    target: string,
  ): Promise<ToolScope> {
    const session = await confirmToolWrite(() => store.getSession(run.sessionId));
    const mode = permissionModeFor(run, session);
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
        const mode = permissionModeFor(run, session);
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
    modelContext: commands.modelContext,
    async authorize(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope> {
      const base = { workspaceRoot: run.workspaceRoot!, signal, sessionId: run.sessionId };
      const input = builtinAuthorizationInput(execution, signal);
      const { name } = execution;
      if (toolsUsingBaseScope.has(name)) return base;
      const policy = await captureBuiltinToolPolicy(store, run, execution, resolveCommandShell);
      const approveTarget: ApproveTarget = (path, automatic, kind, access) =>
        approve(execution, signal, onPending, path, automatic, kind, access);
      if (name === 'shell') return commands.authorize(run, input, base, policy, approveTarget);
      const admitted = {
        ...run,
        permissionMode: policy.permissionMode,
        ...(policy.shellSnapshot ? { shellSnapshot: policy.shellSnapshot } : {}),
      };
      if (isKnowledgeTool(name)) {
        if (!knowledge) throw new FileReadError('knowledge-unavailable');
        return knowledge.authorize(admitted, execution, signal, approveTarget);
      }
      if (name === 'WebSearch') return authorizeWebSearch(store, admitted, base, approveTarget);
      if (name === 'WebFetch')
        return authorizeWebFetch(store, admitted, input, base, approveTarget);
      if (isBrowserTool(name))
        return authorizeBrowser(
          store,
          browserTarget,
          admitted,
          name,
          input as BrowserInput,
          base,
          approveTarget,
        );
      if (name === 'Glob' || name === 'Grep')
        return authorizeFileSearch(store, admitted, name, input, base, approveTarget);
      return files.authorize(admitted, name, input, base, approveTarget);
    },
    getPendingApproval: approvals.getPendingApproval,
    decide: approvals.decide,
    release(runId: string) {
      files.release(runId);
      commands.release(runId);
    },
  };
}
