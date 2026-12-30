import { McpError, mcpApprovalTarget, type McpSnapshot } from '../../shared/contracts/mcp.ts';
import { createCommandAuthorization } from './command-authorization.ts';
import type { WorkspacePaths } from '../ports/workspace-paths.ts';
import { type ApproveTarget, createToolApprovals } from './tool-approval.ts';
import {
  captureBuiltinToolPolicy,
  captureExecutionPolicy,
  requireShellSnapshot,
} from './tool-policy.ts';
import { isPluginToolName } from '../../shared/contracts/tools/plugin.ts';
import { isKnowledgeTool } from '../../shared/contracts/tools/knowledge.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { isTeamWebTool } from '../../shared/contracts/team-notice.ts';
import { BrowserError, isBrowserTool, type BrowserInput } from '../../shared/contracts/browser.ts';
import type { BuiltinToolInput, ToolName } from '../../shared/contracts/tools/tool.ts';
import { AskError } from '../../shared/contracts/tools/ask.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { createFileAuthorization, authorizeFileSearch } from './file-authorization.ts';
import {
  authorizeWebSearch,
  approveWebOrigin,
  authorizeWebFetch,
  authorizeBrowser,
} from './network-authorization.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { resolveConnectionToolWrite } from '../connections/providers/connection-operations.ts';
import { join } from 'node:path';
import type { ImageOutputFiles } from '../ports/image-output-files.ts';
import type { SkillResources } from '../skills/skill-resources.ts';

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
  store: ConversationStore &
    Partial<
      Pick<
        import('../ports/team-group-plugin-store.ts').TeamGroupPluginStore,
        'isTeamGroupPluginExecutionActive'
      >
    >,
  /** 授权时的磁盘路径解析，由后台装配注入基础设施实现。 */
  paths: WorkspacePaths,
  assertCommandMode?: (mode: 'request' | 'auto' | 'full', needs?: { domains?: boolean }) => void,
  resolveCommandShell?: (mode: 'request' | 'auto' | 'full') => Promise<ShellSnapshot>,
  resolveImagePath?: (referenceId: string, sessionId: string) => Promise<string>,
  browserTarget?: (sessionId: string, input: BrowserInput) => Promise<string[]>,
  knowledge?: Pick<
    ReturnType<typeof import('../knowledge/knowledge-service.ts').createKnowledgeService>,
    'authorize'
  >,
  imageOutputs?: Pick<ImageOutputFiles, 'plan'>,
  skillResources?: Pick<
    SkillResources,
    'reservedRoot' | 'readableRoot' | 'resolveCommandReadRoot' | 'isProtected' | 'overlapsProtected'
  >,
  describeSandbox?: (mode: PermissionMode) => string | null,
  holdForApproval?: Parameters<typeof createToolApprovals>[1],
) {
  const approvals = createToolApprovals(store, holdForApproval);
  const { approve } = approvals;
  const files = createFileAuthorization(store, paths, resolveImagePath, skillResources);
  const commands = createCommandAuthorization(
    store,
    assertCommandMode,
    resolveCommandShell,
    skillResources,
    describeSandbox,
  );
  async function authorizeWrite(
    run: RunRecord,
    execution: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
    target: string,
  ): Promise<ToolScope> {
    const policy = await confirmToolWrite(() =>
      captureExecutionPolicy(store, run, execution.executionId),
    );
    if (!policy)
      throw new FileReadError('connection-write-denied', '会话权限已变化，本次操作未执行。');
    await approve(execution, signal, onPending, {
      path: target,
      automatic:
        !isTeamDirectSession(run.sessionId) &&
        !isTeamGroupSessionId(run.sessionId) &&
        policy.permissionMode !== 'request',
      kind: 'connection-write',
      accessMode: 'write',
    });
    return { workspaceRoot: run.workspaceRoot ?? '', sessionId: run.sessionId, signal };
  }
  return {
    async authorizeMcp(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      pending: () => Promise<void>,
      snapshot: McpSnapshot,
    ): Promise<ToolScope> {
      const policy = await confirmToolWrite(() =>
        captureExecutionPolicy(store, run, execution.executionId),
      );
      if (!policy) throw new McpError('mcp-approval-denied');
      await approve(execution, signal, pending, {
        path: mcpApprovalTarget(snapshot),
        automatic: policy.permissionMode === 'full' || snapshot.readOnly,
        kind: 'mcp-tool',
        accessMode: snapshot.readOnly ? 'read' : 'write',
      });
      return { workspaceRoot: run.workspaceRoot ?? '', sessionId: run.sessionId, signal };
    },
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
        await captureExecutionPolicy(store, run, execution.executionId);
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
      definition?: import('../../harness/ports/tool.ts').ToolDefinition,
    ): Promise<ToolScope> {
      const input = builtinAuthorizationInput(execution, signal);
      const { name } = execution;
      const teamWeb = isTeamDirectSession(run.sessionId) && isTeamWebTool(name);
      const base = {
        workspaceRoot: teamWeb ? '' : run.workspaceRoot!,
        signal,
        sessionId: run.sessionId,
      };
      if (toolsUsingBaseScope.has(name)) return base;
      const projectScope = run.projectRoots ? { ...base, projectRoots: run.projectRoots } : base;
      const policy = await captureBuiltinToolPolicy(store, run, execution, resolveCommandShell);
      if (teamWeb && policy.permissionMode !== 'request')
        throw new FileReadError('team-tools-unavailable');
      const approveTarget: ApproveTarget = (target) =>
        approve(execution, signal, onPending, target);
      const admitted = {
        ...run,
        permissionMode: policy.permissionMode,
        ...(policy.shellSnapshot ? { shellSnapshot: policy.shellSnapshot } : {}),
      };
      if (isKnowledgeTool(name)) {
        if (!knowledge) throw new FileReadError('knowledge-unavailable');
        return knowledge.authorize(
          admitted,
          execution,
          signal,
          (path, automatic, kind, accessMode) => {
            if (
              skillResources &&
              ((kind === 'directory' && skillResources.overlapsProtected(path)) ||
                (kind === 'file' && skillResources.isProtected(path)))
            )
              throw new FileReadError('read-path-denied');
            return approveTarget({ path, automatic, kind, accessMode });
          },
        );
      }
      if (name === 'shell') {
        if (run.projectRoots?.length === 0)
          throw new FileReadError(
            'workspace-invalid',
            '这个会话的主要文件夹已从项目移除，请在项目中开启新会话',
          );
        const commandPolicy = {
          ...policy,
          shellSnapshot: requireShellSnapshot(policy.shellSnapshot),
        };
        return commands.authorize(run, input, projectScope, commandPolicy, approveTarget);
      }
      if (name === 'GenerateImage') {
        const generationOrigin = definition?.generationAuthorization?.origin;
        if (!generationOrigin) throw new FileReadError('image-config-changed');
        const outputPath = 'outputPath' in input ? input.outputPath : undefined;
        if ((outputPath && !run.workspaceRoot) || run.projectRoots?.length === 0)
          throw new FileReadError('workspace-invalid');
        const target =
          run.workspaceRoot && imageOutputs
            ? await imageOutputs.plan(run.workspaceRoot, execution.executionId, outputPath)
            : undefined;
        if (target) {
          if (skillResources?.isProtected(join(target.root, target.path)))
            throw new FileReadError('file-write-path-denied');
          await approveTarget({
            path: join(target.root, target.path),
            automatic: policy.permissionMode !== 'request',
            kind: 'file',
            accessMode: 'write',
          });
        }
        return {
          ...base,
          workspaceRoot: run.workspaceRoot ?? '',
          ...(target ? { imageOutputTarget: target } : {}),
          ...(await approveWebOrigin(store, admitted, generationOrigin, approveTarget)),
        };
      }
      if (name === 'WebSearch') return authorizeWebSearch(store, admitted, base, approveTarget);
      if (isBrowserTool(name))
        return authorizeBrowser({
          store,
          browserTarget,
          run: admitted,
          name,
          input: input as BrowserInput,
          base,
          approve: approveTarget,
        });
      if (name === 'WebFetch')
        return authorizeWebFetch(store, admitted, input, base, approveTarget);
      if (run.projectRoots?.length === 0)
        throw new FileReadError(
          'workspace-invalid',
          '这个会话的主要文件夹已从项目移除，请在项目中开启新会话',
        );
      if (name === 'Glob' || name === 'Grep')
        return authorizeFileSearch(
          store,
          paths,
          admitted,
          name,
          input,
          projectScope,
          approveTarget,
          skillResources,
        );
      return files.authorize(admitted, name, input, projectScope, approveTarget);
    },
    approve,
    getPendingApproval: approvals.getPendingApproval,
    decide: approvals.decide,
    release(runId: string) {
      files.release(runId);
      commands.release(runId);
    },
  };
}
