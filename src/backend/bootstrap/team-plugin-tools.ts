import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { teamCanCallAfterRead, teamCanCallPlugin } from '../../shared/contracts/team-notice.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import { applyConnectionToolPolicy } from './connection-tool-policy.ts';
import type { PluginRunContext } from '@limea/plugin-api';

export interface TeamPluginToolDeps {
  tools: {
    pluginIdOf(name: string): string | undefined;
    definitions(context: PluginRunContext, townActor?: null): ToolDefinition[];
    requiresWriteApproval(name: string): boolean;
    validateInput(name: string, input: unknown): void;
  };
  isTeamDirectAllowed(pluginId: string): boolean;
  hasTeamReadResult(runId: string): Promise<boolean>;
  permissions: {
    authorizeConnectionWrite(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope>;
    authorizePluginWrite(
      run: RunRecord,
      execution: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
    ): Promise<ToolScope>;
    capturePluginPolicy(run: RunRecord, execution: ToolExecution): Promise<void>;
  };
}

/** 团队私聊投影与授权共用同一准入判定，并在审批结束后执行前再次核对开关。 */
export function createTeamPluginToolGate(deps: TeamPluginToolDeps) {
  const canUse = (
    run: Pick<RunRecord, 'requestKey' | 'inputMessageId'>,
    toolName: string,
  ): boolean => {
    const pluginId = deps.tools.pluginIdOf(toolName);
    return Boolean(
      pluginId &&
      teamCanCallPlugin(run.requestKey, run.inputMessageId, deps.isTeamDirectAllowed(pluginId)),
    );
  };

  return {
    canUse,
    project(
      run: Pick<
        RunRecord,
        'runId' | 'sessionId' | 'conversationMode' | 'requestKey' | 'inputMessageId'
      >,
    ): ToolDefinition[] {
      const context = {
        runId: run.runId,
        sessionId: run.sessionId,
        mode: run.conversationMode ?? 'chat',
      } as const;
      return applyConnectionToolPolicy(
        deps.tools.definitions(context, null).filter((tool) => canUse(run, tool.name)),
      );
    },
    async authorize(
      run: RunRecord,
      record: ToolExecution,
      signal: AbortSignal,
      pending: () => Promise<void>,
    ): Promise<ToolScope> {
      const assertStillAllowed = async () => {
        if (
          !canUse(run, record.name) ||
          (!teamCanCallAfterRead(record.name) && (await deps.hasTeamReadResult(run.runId)))
        )
          throw new FileReadError('team-tools-unavailable');
      };
      await assertStillAllowed();
      if (isConnectionWriteTool(record.name)) {
        const scope = await deps.permissions.authorizeConnectionWrite(run, record, signal, pending);
        await assertStillAllowed();
        return scope;
      }
      if (deps.tools.requiresWriteApproval(record.name)) {
        deps.tools.validateInput(record.name, record.input);
        const scope = await deps.permissions.authorizePluginWrite(run, record, signal, pending);
        await assertStillAllowed();
        return scope;
      }
      await deps.permissions.capturePluginPolicy(run, record);
      await assertStillAllowed();
      return { workspaceRoot: '', signal };
    },
  };
}
